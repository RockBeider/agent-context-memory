/**
 * scripts/acm/cloud/providers/google-drive.cjs
 *
 * Google Drive appDataFolder(앱 전용 숨김 공간, scope drive.appdata)를 동기화 저장소로 사용하는 Provider 구현체.
 * - 논리 경로: projects/<projectId>/head.json + projects/<projectId>/<파일명>.rev-N
 *   (appDataFolder 루트에 평면 저장하고 이름/appProperties로 식별해 폴더 생성 경합을 없앤다)
 * - 쓰기 순서: 새 revision 파일 업로드 -> head.json의 직전 version 재확인 -> head.json만 갱신(단일 커밋 지점)
 * - 충돌 감지: head.json revision/version이 읽은 시점과 다르면 업로드분을 정리하고 CONFLICT
 * - maxHistory를 초과한 과거 revision 파일은 head 갱신 후 정리(실패해도 동기화 결과에는 영향 없음)
 * - 401: 토큰 1회 강제 갱신 후 재시도 / 403(rate limit)·429·5xx: 지수 백오프 최대 3회
 */

const crypto = require('crypto');
const { isValidProjectId, isProfileId } = require('../project-identity.cjs');

const DEFAULT_API_BASE_URL = 'https://www.googleapis.com/drive/v3';
const DEFAULT_UPLOAD_BASE_URL = 'https://www.googleapis.com/upload/drive/v3';
const DEFAULT_MAX_HISTORY = 5;
const MAX_RETRIES = 3;
const MULTIPART_MAX_BYTES = 4 * 1024 * 1024;
const HEAD_FILE_NAME = 'head.json';
const HEAD_SCHEMA = 'acm-gdrive-head';
const FILE_FIELDS = 'id,name,version,createdTime,modifiedTime,size,appProperties';
const RATE_LIMIT_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded']);
const PAYLOAD_NAME_RE = /^[A-Za-z0-9._-]+$/;

function driveError(message, code, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.provider = 'google-drive';
  Object.assign(err, extra);
  return err;
}

function escapeQueryValue(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  return Buffer.from(String(value === undefined || value === null ? '' : value), 'utf-8');
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function parseRefVersion(ref) {
  const m = String(ref || '').match(/@v(\d+)$/);
  return m ? m[1] : null;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class GoogleDriveProvider {
  constructor(options = {}) {
    this.name = 'google-drive';
    this.auth = options.auth || null;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.apiBaseUrl = String(options.apiBaseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
    this.uploadBaseUrl = String(options.uploadBaseUrl || DEFAULT_UPLOAD_BASE_URL).replace(/\/+$/, '');
    this.maxHistory =
      Number.isInteger(options.maxHistory) && options.maxHistory > 0 ? options.maxHistory : DEFAULT_MAX_HISTORY;
    this.retryBaseMs = Number.isFinite(Number(options.retryBaseMs)) ? Math.max(0, Number(options.retryBaseMs)) : 500;
    this.sleep = typeof options.sleepImpl === 'function' ? options.sleepImpl : defaultSleep;
    this.account = null;
  }

  // ------------------------------------------------------------------
  // HTTP layer
  // ------------------------------------------------------------------

  async _getToken(forceRefresh = false) {
    if (!this.auth || typeof this.auth.getAccessToken !== 'function') {
      throw driveError('Google Drive authorization is required', 'AUTH_REQUIRED', { reason: 'missing_auth' });
    }
    return this.auth.getAccessToken({ forceRefresh });
  }

  _retryDelayMs(attempt, res) {
    const retryAfter = res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null;
    const retryAfterSec = Number(retryAfter);
    if (Number.isFinite(retryAfterSec) && retryAfterSec >= 0) {
      return Math.min(retryAfterSec * 1000, 30000);
    }
    const base = this.retryBaseMs * Math.pow(2, attempt);
    return base + Math.floor(Math.random() * (this.retryBaseMs || 1));
  }

  /**
   * 공통 요청기. 반환: { status, headers, buffer }
   * - 401: Access Token을 1회 강제 갱신 후 재시도, 그래도 401이면 AUTH_REQUIRED
   * - 429, 403(rate limit), 5xx: 백오프 후 최대 MAX_RETRIES회 재시도
   */
  async request(method, url, { body = null, headers = {}, okStatuses = null } = {}) {
    if (typeof this.fetchImpl !== 'function') {
      throw new Error('Global fetch API is unavailable in this Node.js runtime');
    }
    let refreshedOnce = false;
    let retries = 0;
    let token = await this._getToken(false);

    for (;;) {
      const fetchOpts = {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...headers },
      };
      if (body !== null && body !== undefined) fetchOpts.body = body;
      const res = await this.fetchImpl(url, fetchOpts);
      const buffer = Buffer.from(await res.arrayBuffer());

      if (res.ok || (okStatuses && okStatuses.includes(res.status))) {
        return { status: res.status, headers: res.headers, buffer };
      }

      let parsed = null;
      try {
        parsed = buffer.length ? JSON.parse(buffer.toString('utf-8')) : null;
      } catch (_) {
        parsed = null;
      }
      const apiErr = parsed && parsed.error && typeof parsed.error === 'object' ? parsed.error : null;
      const reason =
        apiErr && Array.isArray(apiErr.errors) && apiErr.errors[0] && apiErr.errors[0].reason
          ? String(apiErr.errors[0].reason)
          : apiErr && apiErr.status
            ? String(apiErr.status)
            : null;
      const message = (apiErr && apiErr.message) || res.statusText || `HTTP ${res.status}`;

      if (res.status === 401 && !refreshedOnce) {
        refreshedOnce = true;
        token = await this._getToken(true);
        continue;
      }

      const retryable =
        res.status === 429 ||
        res.status >= 500 ||
        (res.status === 403 && reason && RATE_LIMIT_REASONS.has(reason));
      if (retryable && retries < MAX_RETRIES) {
        const delay = this._retryDelayMs(retries, res);
        retries += 1;
        await this.sleep(delay);
        continue;
      }

      const shortUrl = String(url).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
      const err = driveError(`Google Drive API ${method} ${shortUrl} failed (${res.status}): ${message}`, 'GDRIVE_API_ERROR', {
        status: res.status,
        reason,
      });
      if (res.status === 401) err.code = 'AUTH_REQUIRED';
      else if (res.status === 404) err.code = 'GDRIVE_NOT_FOUND';
      else if (res.status === 429 || (res.status === 403 && reason && RATE_LIMIT_REASONS.has(reason))) {
        err.code = 'GDRIVE_RATE_LIMITED';
      } else if (res.status === 403) err.code = 'GDRIVE_FORBIDDEN';
      throw err;
    }
  }

  async _json(method, url, opts = {}) {
    const res = await this.request(method, url, opts);
    if (!res.buffer.length) return {};
    try {
      return JSON.parse(res.buffer.toString('utf-8'));
    } catch (_) {
      throw driveError(`Google Drive API returned invalid JSON for ${method}`, 'GDRIVE_API_ERROR');
    }
  }

  // ------------------------------------------------------------------
  // Drive primitives
  // ------------------------------------------------------------------

  async _listFiles(q) {
    const files = [];
    let pageToken = null;
    do {
      const params = new URLSearchParams({
        spaces: 'appDataFolder',
        q,
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        pageSize: '1000',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const data = await this._json('GET', `${this.apiBaseUrl}/files?${params.toString()}`);
      if (Array.isArray(data.files)) files.push(...data.files);
      pageToken = data.nextPageToken || null;
    } while (pageToken);
    return files;
  }

  async _getFileMeta(fileId) {
    return this._json('GET', `${this.apiBaseUrl}/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(FILE_FIELDS)}`);
  }

  async _download(fileId) {
    const res = await this.request('GET', `${this.apiBaseUrl}/files/${encodeURIComponent(fileId)}?alt=media`);
    return res.buffer;
  }

  async _deleteFile(fileId) {
    await this.request('DELETE', `${this.apiBaseUrl}/files/${encodeURIComponent(fileId)}`, { okStatuses: [404] });
  }

  async _createFile(name, appProperties, data, mimeType = 'application/octet-stream') {
    const buf = toBuffer(data);
    const metadata = { name, parents: ['appDataFolder'], appProperties, mimeType };
    const fieldsQs = `fields=${encodeURIComponent(FILE_FIELDS)}`;

    if (buf.length <= MULTIPART_MAX_BYTES) {
      const boundary = `acm-${crypto.randomBytes(12).toString('hex')}`;
      const body = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
            `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
          'utf-8'
        ),
        buf,
        Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8'),
      ]);
      return this._json('POST', `${this.uploadBaseUrl}/files?uploadType=multipart&${fieldsQs}`, {
        body,
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      });
    }

    // 4MiB 초과 파일은 Resumable 업로드(세션 생성 -> 단일 PUT)로 전송한다.
    const init = await this.request('POST', `${this.uploadBaseUrl}/files?uploadType=resumable&${fieldsQs}`, {
      body: JSON.stringify(metadata),
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(buf.length),
      },
    });
    const location = init.headers && typeof init.headers.get === 'function' ? init.headers.get('location') : null;
    if (!location) {
      throw driveError('Google Drive resumable upload session URL is missing', 'GDRIVE_API_ERROR');
    }
    return this._json('PUT', location, {
      body: buf,
      headers: { 'Content-Type': mimeType },
    });
  }

  async _updateFileContent(fileId, data, mimeType = 'application/json') {
    return this._json(
      'PATCH',
      `${this.uploadBaseUrl}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=${encodeURIComponent(FILE_FIELDS)}`,
      { body: toBuffer(data), headers: { 'Content-Type': mimeType } }
    );
  }

  // ------------------------------------------------------------------
  // Head helpers
  // ------------------------------------------------------------------

  _assertProjectId(projectId) {
    if (!isValidProjectId(projectId)) {
      throw driveError(`Invalid projectId: "${projectId}"`, 'INVALID_PROJECT_ID');
    }
  }

  _prefix(projectId) {
    this._assertProjectId(projectId);
    if (!this.profileId) return `projects/${projectId}/`;
    if (!isProfileId(this.profileId)) throw driveError('잘못된 프로필 ID', 'INVALID_PROFILE');
    return `projects/${projectId}/profiles/${this.profileId}/`;
  }

  _headName(projectId) {
    return this._prefix(projectId) + HEAD_FILE_NAME;
  }

  _blobName(projectId, relName, revision) {
    return `${this._prefix(projectId)}${relName}.rev-${revision}`;
  }

  async _projectFiles(projectId) {
    this._assertProjectId(projectId);
    return this._listFiles(`appProperties has { key='acmProjectId' and value='${escapeQueryValue(projectId)}' } and 'appDataFolder' in parents and trashed = false`);
  }

  async listProfiles(projectId) {
    const prefix = `projects/${projectId}/profiles/`;
    const files = await this._projectFiles(projectId);
    const current = await this._readHead(projectId);
    const profiles = [{ id: 'default', displayName: 'Default', revision: current?.head.revision || 0 }];
    for (const file of files) {
      if (!file.name.startsWith(prefix)) continue;
      const match = /^([^/]+)\/profile\.json$/.exec(file.name.slice(prefix.length));
      if (!match || !isProfileId(match[1])) continue;
      const { displayName } = JSON.parse(await this._download(file.id));
      const head = this._pickCanonicalHead(files.filter(f => f.name === prefix + match[1] + '/head.json'));
      const revision = head ? this._parseHead(await this._download(head.id), projectId).revision : 0;
      profiles.push({ id: match[1], displayName, revision });
    }
    return profiles;
  }

  async saveProfile(projectId, displayName, create) {
    const name = this._prefix(projectId) + 'profile.json';
    const data = Buffer.from(JSON.stringify({ displayName }));
    const file = (await this._projectFiles(projectId)).find(f => f.name === name);
    if (create && !file) {
      return this._createFile(name, { acmProjectId: projectId, acmKind: 'profile' }, data, 'application/json');
    }
    if (!create && file) return this._updateFileContent(file.id, data);
    throw this._conflict(projectId, '프로필이 변경되었습니다.');
  }

  _ownsFile(projectId, file) {
    const prefix = this._prefix(projectId);
    return file.name.startsWith(prefix) && !file.name.slice(prefix.length).includes('/');
  }

  async clearProfile(projectId, remove) {
    const files = (await this._projectFiles(projectId)).filter(f => this._ownsFile(projectId, f));
    for (const kind of remove && this.profileId ? ['head', 'blob', 'profile'] : ['head', 'blob']) {
      for (const file of files) {
        if (file.appProperties.acmKind === kind) await this._deleteFile(file.id);
      }
    }
  }

  /**
   * 동시 최초 생성 경합으로 head.json이 복수 존재하면 가장 먼저 생성된 파일(동률이면 id 순)을 정본으로 본다.
   */
  _pickCanonicalHead(heads) {
    if (!Array.isArray(heads) || heads.length === 0) return null;
    return heads
      .slice()
      .sort(
        (a, b) =>
          String(a.createdTime || '').localeCompare(String(b.createdTime || '')) ||
          String(a.id).localeCompare(String(b.id))
      )[0];
  }

  async _listHeads(projectId) {
    const q = [
      `name = '${escapeQueryValue(this._headName(projectId))}'`,
      `'appDataFolder' in parents`,
      'trashed = false',
    ].join(' and ');
    return this._listFiles(q);
  }

  async _findHead(projectId) {
    return this._pickCanonicalHead(await this._listHeads(projectId));
  }

  _parseHead(buf, projectId) {
    let head;
    try {
      head = JSON.parse(buf.toString('utf-8'));
    } catch (err) {
      throw driveError(`Corrupt remote head.json for "${projectId}": ${err.message}`, 'INVALID_MANIFEST');
    }
    if (!head || head.kind !== HEAD_SCHEMA || !head.manifest || typeof head.manifest !== 'object' || !head.files) {
      throw driveError(`Invalid remote head.json for "${projectId}"`, 'INVALID_MANIFEST');
    }
    return head;
  }

  async _readHead(projectId) {
    const meta = await this._findHead(projectId);
    if (!meta) return null;
    const head = this._parseHead(await this._download(meta.id), projectId);
    return { meta, head };
  }

  // ------------------------------------------------------------------
  // Provider interface
  // ------------------------------------------------------------------

  async getAccount() {
    try {
      const data = await this._json('GET', `${this.apiBaseUrl}/about?fields=${encodeURIComponent('user(emailAddress,displayName)')}`);
      const user = (data && data.user) || {};
      this.account = user.emailAddress ? String(user.emailAddress) : user.displayName ? String(user.displayName) : null;
    } catch (err) {
      if (err && err.code === 'AUTH_REQUIRED') throw err;
      this.account = null;
    }
    return this.account;
  }

  async testConnection() {
    const params = new URLSearchParams({ spaces: 'appDataFolder', pageSize: '1', fields: 'files(id)' });
    await this._json('GET', `${this.apiBaseUrl}/files?${params.toString()}`);
    const account = await this.getAccount();
    return { ok: true, account };
  }

  async listProjects() {
    const q = [
      `appProperties has { key='acmKind' and value='head' }`,
      `'appDataFolder' in parents`,
      'trashed = false',
    ].join(' and ');
    const files = await this._listFiles(q);
    const byProject = new Map();
    for (const f of files) {
      const pid = f && f.appProperties && f.appProperties.acmProjectId;
      if (!pid || !isValidProjectId(pid) || f.name !== `projects/${pid}/${HEAD_FILE_NAME}`) continue;
      if (!byProject.has(pid)) byProject.set(pid, []);
      byProject.get(pid).push(f);
    }

    const projects = [];
    for (const [pid, heads] of byProject) {
      const meta = this._pickCanonicalHead(heads);
      try {
        const head = this._parseHead(await this._download(meta.id), pid);
        const manifest = head.manifest;
        projects.push({
          projectId: manifest.projectId || pid,
          revision: Number(manifest.revision) || 0,
          storageProvider: manifest.storageProvider || null,
          updatedAt: manifest.updatedAt || null,
          machineName: manifest.machineName || null,
          includeCustomConfig: Boolean(manifest.includeCustomConfig),
          counts: manifest.counts || null,
        });
      } catch (err) {
        if (err && err.code === 'AUTH_REQUIRED') throw err;
      }
    }
    projects.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return projects;
  }

  async readProject(projectId) {
    this._assertProjectId(projectId);
    // head 조회와 revision 파일 다운로드 사이에 다른 PC가 정리(cleanup)를 수행한 경우를 대비해 1회 재시도한다.
    for (let attempt = 0; attempt < 2; attempt++) {
      const current = await this._readHead(projectId);
      if (!current) return null;
      const { meta, head } = current;
      const filesMap = {};
      try {
        for (const [relName, entry] of Object.entries(head.files)) {
          if (!PAYLOAD_NAME_RE.test(relName) || relName === 'manifest.json' || !entry || !entry.id) continue;
          filesMap[relName] = await this._download(entry.id);
        }
      } catch (err) {
        if (err && err.code === 'GDRIVE_NOT_FOUND' && attempt === 0) continue;
        throw err;
      }
      filesMap['manifest.json'] = Buffer.from(JSON.stringify(head.manifest, null, 2) + '\n', 'utf-8');
      return {
        manifest: head.manifest,
        filesMap,
        ref: `rev-${Number(head.revision) || 0}@v${meta.version}`,
      };
    }
    return null;
  }

  async _discardUploads(uploaded) {
    for (const entry of uploaded) {
      try {
        await this._deleteFile(entry.id);
      } catch (_) {}
    }
  }

  _conflict(projectId, detail, remoteRevision = null) {
    const err = driveError(`Remote revision conflict for "${projectId}": ${detail}`, 'CONFLICT');
    if (remoteRevision !== null) err.remoteRevision = remoteRevision;
    return err;
  }

  async writeProject(projectId, filesMap, options = {}) {
    this._assertProjectId(projectId);
    if (this.profileId && !(await this._projectFiles(projectId)).some(f => f.name === this._prefix(projectId) + 'profile.json')) {
      throw driveError('삭제된 프로필에는 저장할 수 없습니다.', 'PROFILE_NOT_FOUND');
    }
    const { manifest, expectedRevision = null, expectedRefSha = null, force = false } = options;
    if (!manifest || typeof manifest !== 'object') {
      throw driveError('Manifest is required for writeProject', 'INVALID_MANIFEST');
    }
    const revision = Number(manifest.revision) || 0;

    // 1. 현재 head 상태 확인 및 Optimistic Lock 검증
    const current = await this._readHead(projectId);
    const currentRevision = current ? Number(current.head.revision) || 0 : null;
    if (!force) {
      if (current && (expectedRevision === null || expectedRevision === undefined)) {
        throw this._conflict(projectId, `remote created concurrently (rev ${currentRevision})`, currentRevision);
      }
      if (!current && expectedRevision !== null && expectedRevision !== undefined) {
        throw this._conflict(projectId, `expected rev ${expectedRevision}, remote head is missing`);
      }
      if (current && Number(expectedRevision) !== currentRevision) {
        throw this._conflict(projectId, `expected rev ${expectedRevision}, found ${currentRevision}`, currentRevision);
      }
      const expectedVersion = parseRefVersion(expectedRefSha);
      if (current && expectedVersion && String(current.meta.version) !== expectedVersion) {
        throw this._conflict(projectId, `head.json changed (v${expectedVersion} -> v${current.meta.version})`, currentRevision);
      }
    }

    // 2. 새 revision 파일 업로드 (head 갱신 전까지 다른 PC에는 보이지 않음)
    const uploaded = [];
    const headFiles = {};
    try {
      const names = Object.keys(filesMap).filter((k) => k !== 'manifest.json').sort();
      for (const relName of names) {
        if (!PAYLOAD_NAME_RE.test(relName)) {
          throw driveError(`Invalid payload file name: "${relName}"`, 'INVALID_PAYLOAD_NAME');
        }
        const buf = toBuffer(filesMap[relName]);
        const storedName = this._blobName(projectId, relName, revision);
        const created = await this._createFile(storedName, {
          acmProjectId: projectId,
          acmKind: 'blob',
          acmRev: String(revision),
          acmName: relName,
        }, buf);
        uploaded.push(created);
        headFiles[relName] = {
          id: created.id,
          name: storedName,
          sha256: sha256Hex(buf),
          sizeBytes: buf.length,
        };
      }
    } catch (err) {
      await this._discardUploads(uploaded);
      throw err;
    }

    // 3. 직전 head version 재확인 (업로드 중 다른 PC가 head를 갱신했으면 업로드분 폐기 후 CONFLICT)
    try {
      if (current) {
        const latest = await this._getFileMeta(current.meta.id);
        if (!force && String(latest.version) !== String(current.meta.version)) {
          throw this._conflict(projectId, `head.json changed during upload (v${current.meta.version} -> v${latest.version})`);
        }
      } else if (!force) {
        const heads = await this._listHeads(projectId);
        if (heads.length > 0) {
          throw this._conflict(projectId, 'remote head was created during upload');
        }
      }
    } catch (err) {
      await this._discardUploads(uploaded);
      throw err;
    }

    // 4. head.json 갱신 (단일 커밋 지점)
    const headDoc = {
      kind: HEAD_SCHEMA,
      schemaVersion: 1,
      projectId,
      revision,
      updatedAt: new Date().toISOString(),
      manifest,
      files: headFiles,
    };
    const headBuf = Buffer.from(JSON.stringify(headDoc, null, 2) + '\n', 'utf-8');
    let headMeta;
    try {
      if (current) {
        headMeta = await this._updateFileContent(current.meta.id, headBuf);
      } else {
        headMeta = await this._createFile(this._headName(projectId), {
          acmProjectId: projectId,
          acmKind: 'head',
        }, headBuf, 'application/json');
        // 최초 생성 경합: 정본(가장 먼저 생성된 head)이 아니면 자신의 head/업로드분을 철회한다.
        const heads = await this._listHeads(projectId);
        const canonical = this._pickCanonicalHead(heads);
        if (canonical && canonical.id !== headMeta.id) {
          await this._discardUploads([headMeta, ...uploaded]);
          throw this._conflict(projectId, 'another machine created the remote head first');
        }
      }
    } catch (err) {
      if (err && err.code !== 'CONFLICT') {
        await this._discardUploads(uploaded);
      }
      throw err;
    }

    // 5. maxHistory를 초과한 과거 revision 정리 (실패는 무시)
    let cleaned = 0;
    try {
      cleaned = await this._cleanupOldRevisions(projectId, revision, headFiles);
    } catch (_) {}

    return {
      ok: true,
      ref: `rev-${revision}@v${headMeta && headMeta.version !== undefined ? headMeta.version : '0'}`,
      revision,
      cleaned,
    };
  }

  /**
   * 현재 revision 기준 maxHistory개(현재 포함)보다 오래된 revision 파일을 삭제한다.
   * 현재 head가 참조하는 파일과 아직 head에 반영되지 않은 최신/진행 중 업로드는 건드리지 않는다.
   */
  async _cleanupOldRevisions(projectId, revision, headFiles) {
    const keepIds = new Set(Object.values(headFiles).map((f) => f.id));
    const minKeepRev = revision - this.maxHistory + 1;
    const q = [
      `appProperties has { key='acmProjectId' and value='${escapeQueryValue(projectId)}' }`,
      `appProperties has { key='acmKind' and value='blob' }`,
      `'appDataFolder' in parents`,
      'trashed = false',
    ].join(' and ');
    const files = await this._listFiles(q);
    let cleaned = 0;
    for (const f of files) {
      if (!f || keepIds.has(f.id) || !this._ownsFile(projectId, f)) continue;
      const rev = Number(f.appProperties && f.appProperties.acmRev);
      if (!Number.isFinite(rev) || rev >= minKeepRev) continue;
      try {
        await this._deleteFile(f.id);
        cleaned += 1;
      } catch (err) {
        if (err && err.code === 'AUTH_REQUIRED') throw err;
      }
    }
    return cleaned;
  }
}

module.exports = {
  GoogleDriveProvider,
  DEFAULT_MAX_HISTORY,
  HEAD_SCHEMA,
};
