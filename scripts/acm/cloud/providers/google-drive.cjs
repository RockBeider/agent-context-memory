/**
 * scripts/acm/cloud/providers/google-drive.cjs
 *
 * Google Drive appDataFolder(앱 전용 숨김 공간, scope drive.appdata)를 동기화 저장소로 사용하는 Provider 구현체.
 * 저장 구조 schema 2 (불변 커밋 체인):
 * - 범위(scope): projects/<projectId>/ (기본 프로필) 또는 projects/<projectId>/profiles/<profileId>/
 *   appDataFolder 루트에 평면 저장하고 이름/appProperties로 식별한다.
 * - 루트 커밋 ID: 프로필은 profile.json(appProperties.acmRoot), 기본 프로필은 anchor.json.
 *   동시 생성으로 여러 개가 생기면 가장 먼저 생성된 파일(동률이면 id 순)이 정본이고 나머지는 분기(fork)다.
 * - 커밋: 각 커밋은 미리 발급한(files.generateIds, space=appDataFolder) 다음 커밋 ID(nextCommitId)를 담는다.
 *   push·초기화·삭제는 모두 그 예약 ID로 다음 커밋 생성을 경쟁하고, Drive는 이미 사용된 ID의 생성을 409로
 *   거부하므로 정확히 하나만 성공한다(조건부 변경). 응답이 유실되면 appProperties.acmWriter 토큰으로 승자를 판정한다.
 * - 페이로드: blob2 파일(예약 ID). 커밋 파일은 수정·삭제하지 않고, 페이로드만 명시한 ID로 정리한다.
 * - tip-hint.json: 최신 커밋 위치 힌트. 프로젝트·범위·루트 소속을 검증하고, 손상되면 루트부터 다시 탐색한다.
 * - 레거시(schema 1) head.json과 그 blob은 읽기 전용이며 수정·삭제하지 않는다. 커밋의 legacySeen에 마지막으로
 *   반영한 {headId, version}을 기록해, 이후 구버전 PC가 head.json을 갱신하면 분기로 감지한다.
 * - 해소되지 않은 분기가 있으면 초기화·삭제를 PROFILE_FORKED로 거부한다. push가 분기 스냅샷을 병합한 뒤
 *   분기의 다음 예약 ID에 merged 커밋을 만들어 봉인한다(봉인 실패 시 분기는 미해소로 남고 중복 병합하지 않는다).
 * - 401: 토큰 1회 강제 갱신 후 재시도 / 403(rate limit)·429·5xx: 지수 백오프 최대 3회
 */

const crypto = require('crypto');
const { isValidProjectId, isProfileId } = require('../project-identity.cjs');
const { lineageOf } = require('../bundle-engine.cjs');

const DEFAULT_API_BASE_URL = 'https://www.googleapis.com/drive/v3';
const DEFAULT_UPLOAD_BASE_URL = 'https://www.googleapis.com/upload/drive/v3';
const DEFAULT_MAX_HISTORY = 5;
const MAX_RETRIES = 3;
const MULTIPART_MAX_BYTES = 4 * 1024 * 1024;
const HEAD_FILE_NAME = 'head.json';
const HEAD_SCHEMA = 'acm-gdrive-head';
const ANCHOR_FILE_NAME = 'anchor.json';
const PROFILE_FILE_NAME = 'profile.json';
const HINT_FILE_NAME = 'tip-hint.json';
const COMMIT_SCHEMA = 'acm-gdrive-commit';
const ANCHOR_SCHEMA = 'acm-gdrive-anchor';
const HINT_SCHEMA = 'acm-gdrive-tip-hint';
const DRIVE_SCHEMA_VERSION = 2;
const COMMIT_TYPES = new Set(['data', 'reset', 'deleted', 'merged']);
const MAX_CHAIN_HOPS = 100000;
const FILE_FIELDS = 'id,name,version,createdTime,modifiedTime,size,appProperties';
const RATE_LIMIT_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded']);
const PAYLOAD_NAME_RE = /^[A-Za-z0-9._-]+$/;
const DRIVE_ID_RE = /^[A-Za-z0-9_-]+$/;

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

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 가장 먼저 생성된 파일(동률이면 id 순)이 앞에 오도록 정렬한다. */
function sortCanonical(files) {
  return (Array.isArray(files) ? files : [])
    .slice()
    .sort(
      (a, b) =>
        String(a.createdTime || '').localeCompare(String(b.createdTime || '')) ||
        String(a.id).localeCompare(String(b.id))
    );
}

function rootOf(file) {
  const root = file && file.appProperties && file.appProperties.acmRoot;
  return typeof root === 'string' && DRIVE_ID_RE.test(root) ? root : null;
}

function sameLegacy(a, b) {
  return Boolean(a && b && a.headId === b.headId && String(a.version) === String(b.version));
}

/** 요청이 서버에 반영됐는지 알 수 없는 실패(네트워크 오류, 응답 유실, 5xx, 읽을 수 없는 응답 본문)인가. */
function isIndeterminate(err) {
  if (!err) return false;
  if (err.code === 'AUTH_REQUIRED' || err.code === 'GDRIVE_RATE_LIMITED') return false;
  if (err.status === undefined || err.status === null) return true;
  return Number(err.status) >= 500;
}

function withIdentity(entry, identity) {
  Object.defineProperty(entry, 'identity', { value: identity, enumerable: false });
  return entry;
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
  async request(method, url, { body = null, headers = {}, okStatuses = null, retryServerErrors = true } = {}) {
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
        (retryServerErrors && res.status >= 500) ||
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

  async _listNamed(name) {
    return this._listFiles(`name = '${escapeQueryValue(name)}' and 'appDataFolder' in parents and trashed = false`);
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

  /** appDataFolder 전용 파일 ID를 미리 발급한다(files.generateIds, space=appDataFolder). */
  async _generateIds(count) {
    const ids = [];
    while (ids.length < count) {
      const n = Math.min(1000, count - ids.length);
      const params = new URLSearchParams({ count: String(n), space: 'appDataFolder', type: 'files' });
      const data = await this._json('GET', `${this.apiBaseUrl}/files/generateIds?${params.toString()}`);
      const got = Array.isArray(data.ids) ? data.ids.map(String) : [];
      if (got.length !== n || got.some((id) => !DRIVE_ID_RE.test(id))) {
        throw driveError('Google Drive generateIds returned an unexpected result', 'GDRIVE_API_ERROR');
      }
      ids.push(...got);
    }
    return ids;
  }

  async _createFile(name, appProperties, data, mimeType = 'application/octet-stream', fileId = null) {
    const buf = toBuffer(data);
    const metadata = { name, parents: ['appDataFolder'], appProperties, mimeType };
    if (fileId) metadata.id = fileId;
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
        // 예약 생성의 5xx는 _createReserved에서 먼저 실제 생성 여부를 조회한다.
        retryServerErrors: !fileId,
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
      retryServerErrors: !fileId,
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

  _outcomeUnknown(fileId, cause) {
    return driveError(
      `Google Drive could not confirm whether reserved file ${fileId} was created`,
      'GDRIVE_OUTCOME_UNKNOWN',
      { cause }
    );
  }

  /**
   * 예약 ID로 파일을 만든다. 같은 ID를 다른 요청이 먼저 만들었으면 Drive가 409로 거부한다.
   * 반환: { status: 'mine' | 'lost', meta }
   * - 409 또는 결과 불명(네트워크 오류, 5xx, 응답 유실): 해당 ID를 조회해 acmWriter 토큰으로 승자를 판정한다.
   *   조회 결과 파일이 없으면 같은 ID로 1회 다시 만들고, 조회조차 실패하면 GDRIVE_OUTCOME_UNKNOWN.
   * - 그 밖의 400/403/404: 예약 ID가 받아들여지지 않은 것으로 보고 GDRIVE_RESERVED_ID_REJECTED(실패 처리, 대체 경로 없음).
   */
  async _createReserved(fileId, name, appProperties, data, mimeType = 'application/octet-stream') {
    if (typeof fileId !== 'string' || !DRIVE_ID_RE.test(fileId)) {
      throw driveError('A reserved Drive file ID is required', 'GDRIVE_RESERVED_ID_REJECTED');
    }
    const token = crypto.randomBytes(16).toString('hex');
    const props = { ...appProperties, acmWriter: token };
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const meta = await this._createFile(name, props, data, mimeType, fileId);
        if (!meta || meta.id !== fileId) {
          throw driveError(`Google Drive ignored reserved file id ${fileId}`, 'GDRIVE_RESERVED_ID_REJECTED');
        }
        return { status: 'mine', meta };
      } catch (err) {
        // 첫 요청이 반영됐을 수 있으므로 재시도 거부만으로 미생성을 확정할 수 없다.
        if (lastErr && !isIndeterminate(err) && Number(err.status) !== 409) {
          throw this._outcomeUnknown(fileId, err);
        }
        if (err && err.code === 'GDRIVE_RESERVED_ID_REJECTED') throw err;
        if (!(err && Number(err.status) === 409) && !isIndeterminate(err)) {
          if (err && [400, 403, 404].includes(Number(err.status)) && err.code !== 'GDRIVE_RATE_LIMITED') {
            throw driveError(
              `Google Drive rejected reserved file id ${fileId} (${err.status})`,
              'GDRIVE_RESERVED_ID_REJECTED',
              { status: err.status, reason: err.reason || null, cause: err }
            );
          }
          throw err;
        }
        lastErr = err;
      }
      let meta;
      try {
        meta = await this._getFileMeta(fileId);
      } catch (err) {
        if (err && err.code === 'GDRIVE_NOT_FOUND' && Number(lastErr && lastErr.status) !== 409) continue;
        throw this._outcomeUnknown(fileId, err);
      }
      const writer = meta && meta.appProperties ? meta.appProperties.acmWriter : null;
      if (!writer) throw this._outcomeUnknown(fileId, lastErr);
      return { status: writer === token ? 'mine' : 'lost', meta };
    }
    throw this._outcomeUnknown(fileId, lastErr);
  }

  async _discard(fileIds) {
    let removed = 0;
    for (const id of fileIds) {
      try {
        await this._deleteFile(id);
        removed += 1;
      } catch (err) {
        if (err && err.code === 'AUTH_REQUIRED') throw err;
      }
    }
    return removed;
  }

  // ------------------------------------------------------------------
  // Scope / chain helpers
  // ------------------------------------------------------------------

  _assertProjectId(projectId) {
    if (!isValidProjectId(projectId)) {
      throw driveError(`Invalid projectId: "${projectId}"`, 'INVALID_PROJECT_ID');
    }
  }

  _scopePrefix(projectId, profileId) {
    this._assertProjectId(projectId);
    if (!profileId) return `projects/${projectId}/`;
    if (!isProfileId(profileId)) throw driveError('잘못된 프로필 ID', 'INVALID_PROFILE');
    return `projects/${projectId}/profiles/${profileId}/`;
  }

  _prefix(projectId) {
    return this._scopePrefix(projectId, this.profileId);
  }

  _conflict(projectId, detail, remoteRevision = null, extra = {}) {
    const err = driveError(`Remote revision conflict for "${projectId}": ${detail}`, 'CONFLICT', extra);
    if (remoteRevision !== null) err.remoteRevision = remoteRevision;
    return err;
  }

  _profileNotFound() {
    return driveError('삭제된 프로필에는 저장할 수 없습니다.', 'PROFILE_NOT_FOUND');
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

  async _readCommitDoc(fileId) {
    let buf;
    try {
      buf = await this._download(fileId);
    } catch (err) {
      if (err && err.code === 'GDRIVE_NOT_FOUND') return null;
      throw err;
    }
    try {
      return JSON.parse(buf.toString('utf-8'));
    } catch (_) {
      return { corrupt: true };
    }
  }

  _validCommit(doc, { projectId, prefix, rootId, id }) {
    return Boolean(
      doc &&
        !doc.corrupt &&
        doc.kind === COMMIT_SCHEMA &&
        doc.schemaVersion === DRIVE_SCHEMA_VERSION &&
        doc.id === id &&
        doc.projectId === projectId &&
        doc.scope === prefix &&
        doc.rootCommitId === rootId &&
        COMMIT_TYPES.has(doc.type) &&
        Number.isInteger(doc.gen) &&
        doc.gen >= 1 &&
        typeof doc.nextCommitId === 'string' &&
        DRIVE_ID_RE.test(doc.nextCommitId) &&
        doc.nextCommitId !== id
    );
  }

  /** 루트(또는 검증된 시작 커밋)부터 nextCommitId를 따라가 마지막 커밋(tip)과 비어 있는 다음 예약 ID(slot)를 찾는다. */
  async _walk(projectId, prefix, rootId, start) {
    let tip = start || null;
    let id = tip ? tip.nextCommitId : rootId;
    for (let hop = 0; hop < MAX_CHAIN_HOPS; hop++) {
      const doc = await this._readCommitDoc(id);
      if (!doc) return { tip, slot: id };
      if (
        !this._validCommit(doc, { projectId, prefix, rootId, id }) ||
        doc.gen !== (tip ? tip.gen + 1 : 1) ||
        (doc.parentId || null) !== (tip ? tip.id : null)
      ) {
        throw driveError(`Corrupt remote commit chain for "${projectId}" (${id})`, 'INVALID_MANIFEST');
      }
      tip = doc;
      id = doc.nextCommitId;
    }
    throw driveError(`Remote commit chain is too long for "${projectId}"`, 'INVALID_MANIFEST');
  }

  /** tip-hint.json을 검증해 탐색 시작 커밋을 고른다. 소속이 다르거나 손상됐으면 null(루트부터 탐색). */
  async _hintStart(projectId, prefix, rootId) {
    let best = null;
    try {
      for (const file of await this._listNamed(prefix + HINT_FILE_NAME)) {
        let hint;
        try {
          hint = JSON.parse((await this._download(file.id)).toString('utf-8'));
        } catch (err) {
          if (err && err.code === 'AUTH_REQUIRED') throw err;
          continue;
        }
        if (
          !hint ||
          hint.kind !== HINT_SCHEMA ||
          hint.projectId !== projectId ||
          hint.scope !== prefix ||
          hint.rootCommitId !== rootId ||
          typeof hint.commitId !== 'string' ||
          !DRIVE_ID_RE.test(hint.commitId)
        ) {
          continue;
        }
        const commit = await this._readCommitDoc(hint.commitId);
        if (!this._validCommit(commit, { projectId, prefix, rootId, id: hint.commitId }) || commit.gen !== hint.gen) continue;
        if (!best || commit.gen > best.gen) best = commit;
      }
    } catch (err) {
      if (err && err.code === 'AUTH_REQUIRED') throw err;
      return null;
    }
    return best;
  }

  async _writeHint(s, doc) {
    const hint = {
      kind: HINT_SCHEMA,
      projectId: s.projectId,
      scope: s.prefix,
      rootCommitId: s.root,
      commitId: doc.id,
      gen: doc.gen,
    };
    const buf = Buffer.from(JSON.stringify(hint) + '\n', 'utf-8');
    const existing = sortCanonical(await this._listNamed(s.prefix + HINT_FILE_NAME));
    if (existing.length > 0) {
      await this._updateFileContent(existing[0].id, buf);
    } else {
      await this._createFile(s.prefix + HINT_FILE_NAME, { acmProjectId: s.projectId, acmKind: 'tip-hint' }, buf, 'application/json');
    }
  }

  /**
   * 범위(scope)의 현재 상태를 해석한다.
   * 반환: { projectId, prefix, isProfile, profileFiles, profileFile, root, tip, slot, forks, unresolved, legacy, legacyDiverged }
   */
  async _resolve(projectId, prefix = this._prefix(projectId)) {
    const isProfile = prefix !== `projects/${projectId}/`;
    const s = {
      projectId,
      prefix,
      isProfile,
      profileFiles: [],
      profileFile: null,
      root: null,
      tip: null,
      slot: null,
      forks: [],
      unresolved: [],
      legacy: null,
      legacyDiverged: false,
    };
    let candidates = [];
    if (isProfile) {
      s.profileFiles = sortCanonical(
        (await this._listNamed(prefix + PROFILE_FILE_NAME)).filter((f) => f.appProperties && f.appProperties.acmProjectId === projectId)
      );
      s.profileFile = s.profileFiles[0] || null;
    }
    if (s.profileFile && rootOf(s.profileFile)) {
      candidates = s.profileFiles.map(rootOf).filter(Boolean);
    } else {
      const anchors = sortCanonical(
        (await this._listNamed(prefix + ANCHOR_FILE_NAME)).filter((f) => f.appProperties && f.appProperties.acmProjectId === projectId)
      );
      candidates = anchors.map(rootOf).filter(Boolean);
    }
    candidates = candidates.filter((id, i) => candidates.indexOf(id) === i);
    s.root = candidates[0] || null;

    if (s.root) {
      const start = await this._hintStart(projectId, prefix, s.root);
      const walked = await this._walk(projectId, prefix, s.root, start);
      s.tip = walked.tip;
      s.slot = walked.slot;
      if (s.tip && s.tip.type === 'merged') {
        // 다른 PC가 이 루트를 분기로 보고 봉인했다(목록 조회 지연). 정본 목록이 일치할 때까지 쓰지 않는다.
        throw this._conflict(projectId, 'remote root was merged into another root; retry later');
      }
      for (const rootId of candidates.slice(1)) {
        const fork = await this._walk(projectId, prefix, rootId, null);
        s.forks.push({ rootId, tip: fork.tip, slot: fork.slot });
      }
    }

    const legacyMeta = sortCanonical(await this._listNamed(prefix + HEAD_FILE_NAME))[0] || null;
    if (legacyMeta) {
      s.legacy = { meta: legacyMeta, seen: { headId: legacyMeta.id, version: String(legacyMeta.version) }, head: null };
      if (!s.tip) s.legacy.head = this._parseHead(await this._download(legacyMeta.id), projectId);
    }

    const sealed = (s.tip && s.tip.sealedForks) || {};
    s.unresolved = s.forks.filter((f) => f.tip && f.tip.type === 'data' && sealed[f.rootId] !== f.slot);
    s.legacyDiverged = Boolean(s.tip && s.legacy && !sameLegacy(s.legacy.seen, s.tip.legacySeen));
    return s;
  }

  _current(s) {
    if (s.tip) {
      if (s.tip.type === 'data') {
        return {
          exists: true,
          revision: Number(s.tip.revision) || 0,
          lineage: lineageOf(s.tip.manifest),
          manifest: s.tip.manifest,
          files: s.tip.files || {},
        };
      }
      return { exists: false, revision: 0, lineage: null, deleted: s.tip.type === 'deleted' };
    }
    if (s.legacy && s.legacy.head) {
      const head = s.legacy.head;
      return {
        exists: true,
        revision: Number(head.revision) || 0,
        lineage: lineageOf(head.manifest),
        manifest: head.manifest,
        files: head.files || {},
      };
    }
    return { exists: false, revision: 0, lineage: null };
  }

  /** 낙관적 잠금용 참조. 커밋 체인은 다음 예약 ID, 아직 이전 전인 레거시는 head 버전을 쓴다. */
  _refOf(s) {
    if (s.tip) return `c:${s.slot}`;
    if (s.legacy && s.legacy.head) return `rev-${Number(s.legacy.head.revision) || 0}@v${s.legacy.meta.version}`;
    return s.root ? `c:${s.slot}` : null;
  }

  _identityOf(s) {
    const cur = this._current(s);
    return { ref: this._refOf(s), revision: cur.revision, lineage: cur.exists ? cur.lineage : null };
  }

  _assertWritable(s) {
    if (s.isProfile && !s.profileFile) throw this._profileNotFound();
    if (s.tip && s.tip.type === 'deleted') throw this._profileNotFound();
  }

  _assertNotForked(s) {
    if (s.unresolved.length > 0 || s.legacyDiverged) {
      throw driveError(
        `Remote data for "${s.projectId}" has unmerged forks; run push to merge them first`,
        'PROFILE_FORKED',
        { forks: s.unresolved.length, legacyDiverged: s.legacyDiverged }
      );
    }
  }

  _checkExpected(s, { expectedRevision, expectedLineage, expectedRefSha }) {
    const cur = this._current(s);
    const hasExpected = expectedRevision !== null && expectedRevision !== undefined;
    if (cur.exists && !hasExpected) {
      throw this._conflict(s.projectId, `remote created concurrently (rev ${cur.revision})`, cur.revision);
    }
    if (!cur.exists && hasExpected) {
      throw this._conflict(s.projectId, `expected rev ${expectedRevision}, remote is empty (reset)`, null, { remoteReset: true });
    }
    if (cur.exists && expectedLineage !== undefined && expectedLineage !== null && cur.lineage !== expectedLineage) {
      throw this._conflict(s.projectId, 'remote lineage changed (reset and rewritten)', cur.revision, { remoteReset: true });
    }
    if (cur.exists && Number(expectedRevision) !== cur.revision) {
      throw this._conflict(s.projectId, `expected rev ${expectedRevision}, found ${cur.revision}`, cur.revision);
    }
    const ref = this._refOf(s);
    if (expectedRefSha && ref !== expectedRefSha) {
      throw this._conflict(s.projectId, `remote changed (${expectedRefSha} -> ${ref})`, cur.revision);
    }
  }

  _checkIdentity(s, expected) {
    if (!expected) return;
    const cur = this._current(s);
    if (expected.ref !== undefined && expected.ref !== null) {
      if (this._refOf(s) !== expected.ref) throw this._conflict(s.projectId, 'profile changed', cur.revision);
      return;
    }
    if (expected.revision !== undefined && expected.revision !== null && Number(expected.revision) !== cur.revision) {
      throw this._conflict(s.projectId, `expected rev ${expected.revision}, found ${cur.revision}`, cur.revision);
    }
    if (expected.lineage !== undefined && (cur.exists ? cur.lineage : null) !== expected.lineage) {
      throw this._conflict(s.projectId, 'profile lineage changed', cur.revision);
    }
  }

  /** 루트가 없는 범위(기본 프로필 또는 rootCommitId가 없는 구버전 profile.json)에 anchor.json을 만든다. */
  async _ensureRoot(s) {
    const [rootId] = await this._generateIds(1);
    const doc = {
      kind: ANCHOR_SCHEMA,
      schemaVersion: DRIVE_SCHEMA_VERSION,
      projectId: s.projectId,
      scope: s.prefix,
      rootCommitId: rootId,
      createdAt: new Date().toISOString(),
    };
    await this._createFile(
      s.prefix + ANCHOR_FILE_NAME,
      { acmProjectId: s.projectId, acmKind: 'anchor', acmRoot: rootId },
      Buffer.from(JSON.stringify(doc, null, 2) + '\n', 'utf-8'),
      'application/json'
    );
    // 동시에 만든 anchor가 있으면 정본(가장 먼저 생성된 것)을 따른다. 나머지는 비어 있는 분기로 남고 push가 봉인한다.
    const resolved = await this._resolve(s.projectId, s.prefix);
    if (!resolved.root || !resolved.slot) {
      throw this._conflict(s.projectId, 'anchor is not visible yet; retry later');
    }
    return resolved;
  }

  _commitBase(s, type, nextCommitId, extra = {}) {
    return {
      kind: COMMIT_SCHEMA,
      schemaVersion: DRIVE_SCHEMA_VERSION,
      type,
      id: s.slot,
      gen: s.tip ? s.tip.gen + 1 : 1,
      parentId: s.tip ? s.tip.id : null,
      rootCommitId: s.root,
      nextCommitId,
      scope: s.prefix,
      projectId: s.projectId,
      createdAt: new Date().toISOString(),
      legacySeen: s.tip ? s.tip.legacySeen || null : s.legacy ? s.legacy.seen : null,
      sealedForks: { ...((s.tip && s.tip.sealedForks) || {}) },
      ...extra,
    };
  }

  async _publishCommit(s, doc) {
    return this._createReserved(
      doc.id,
      `${s.prefix}commit-${doc.gen}.json`,
      { acmProjectId: s.projectId, acmKind: 'commit', acmGen: String(doc.gen) },
      Buffer.from(JSON.stringify(doc, null, 2) + '\n', 'utf-8'),
      'application/json'
    );
  }

  /** 예약 ID 경쟁에서 진 경우 승자 커밋을 보고 오류를 고른다. */
  async _lostError(s, cur) {
    let winner = null;
    try {
      winner = await this._readCommitDoc(s.slot);
    } catch (err) {
      if (err && err.code === 'AUTH_REQUIRED') throw err;
    }
    if (winner && winner.type === 'deleted') return this._profileNotFound();
    const remoteRevision = winner && winner.type === 'data' ? Number(winner.revision) || 0 : 0;
    const reset =
      Boolean(winner) &&
      (winner.type === 'reset' || (winner.type === 'data' && cur.exists && lineageOf(winner.manifest) !== cur.lineage));
    return this._conflict(s.projectId, `commit slot ${s.slot} was taken by another writer`, remoteRevision, reset ? { remoteReset: true } : {});
  }

  _payloadIds(doc) {
    if (!doc) return [];
    const own = doc.type === 'data' ? Object.values(doc.files || {}).map((f) => f && f.id).filter(Boolean) : [];
    const recent = (doc.recent || []).flatMap((e) => (e && Array.isArray(e.blobIds) ? e.blobIds : []));
    return [...own, ...recent];
  }

  async _downloadFiles(doc) {
    const filesMap = {};
    for (const [relName, entry] of Object.entries(doc.files || {})) {
      if (!PAYLOAD_NAME_RE.test(relName) || relName === 'manifest.json' || !entry || !entry.id) continue;
      filesMap[relName] = await this._download(entry.id);
    }
    filesMap['manifest.json'] = Buffer.from(JSON.stringify(doc.manifest, null, 2) + '\n', 'utf-8');
    return filesMap;
  }

  /** 병합을 마친(또는 병합할 데이터가 없는) 분기에 merged 커밋을 만들어 봉인한다. 실패해도 분기는 미해소로 남을 뿐이다. */
  async _sealForks(s, doc) {
    for (const fork of s.forks) {
      if (fork.tip && fork.tip.type === 'merged') continue;
      if (fork.tip && fork.tip.type === 'data' && doc.sealedForks[fork.rootId] !== fork.slot) continue;
      try {
        const [nextId] = await this._generateIds(1);
        const seal = {
          kind: COMMIT_SCHEMA,
          schemaVersion: DRIVE_SCHEMA_VERSION,
          type: 'merged',
          id: fork.slot,
          gen: fork.tip ? fork.tip.gen + 1 : 1,
          parentId: fork.tip ? fork.tip.id : null,
          rootCommitId: fork.rootId,
          nextCommitId: nextId,
          scope: s.prefix,
          projectId: s.projectId,
          createdAt: new Date().toISOString(),
          mergedInto: { rootCommitId: s.root, commitId: doc.id },
        };
        await this._publishCommit(s, seal);
      } catch (err) {
        if (err && err.code === 'AUTH_REQUIRED') throw err;
      }
    }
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

  async listProfiles(projectId) {
    this._assertProjectId(projectId);
    const base = await this._resolve(projectId, this._scopePrefix(projectId, null));
    const profiles = [
      withIdentity({ id: 'default', displayName: 'Default', revision: this._current(base).revision }, this._identityOf(base)),
    ];
    const prefix = `projects/${projectId}/profiles/`;
    const files = await this._listFiles(
      [
        `appProperties has { key='acmProjectId' and value='${escapeQueryValue(projectId)}' }`,
        `appProperties has { key='acmKind' and value='profile' }`,
        `'appDataFolder' in parents`,
        'trashed = false',
      ].join(' and ')
    );
    const ids = [];
    for (const file of files) {
      if (!file.name.startsWith(prefix)) continue;
      const match = /^([^/]+)\/profile\.json$/.exec(file.name.slice(prefix.length));
      if (match && isProfileId(match[1]) && !ids.includes(match[1])) ids.push(match[1]);
    }
    for (const id of ids) {
      const s = await this._resolve(projectId, this._scopePrefix(projectId, id));
      if (!s.profileFile || (s.tip && s.tip.type === 'deleted')) continue;
      const { displayName } = JSON.parse(await this._download(s.profileFile.id));
      profiles.push(withIdentity({ id, displayName, revision: this._current(s).revision }, this._identityOf(s)));
    }
    return profiles;
  }

  /** 프로필 생성(rootCommitId 발급) 또는 이름 변경(내부 메타데이터 보존). */
  async saveProfile(projectId, displayName, create) {
    const prefix = this._prefix(projectId);
    const name = prefix + PROFILE_FILE_NAME;
    const files = sortCanonical(
      (await this._listNamed(name)).filter((f) => f.appProperties && f.appProperties.acmProjectId === projectId)
    );
    if (create) {
      if (files.length > 0) {
        // 삭제 커밋은 끝났지만 profile.json 정리가 실패해 남은 경우에만 새로 만든다.
        const s = await this._resolve(projectId, prefix);
        if (!(s.tip && s.tip.type === 'deleted')) throw this._conflict(projectId, '프로필이 변경되었습니다.');
        await this._discard(files.map((f) => f.id));
      }
      const [rootId] = await this._generateIds(1);
      const doc = { displayName, rootCommitId: rootId, schemaVersion: DRIVE_SCHEMA_VERSION };
      return this._createFile(
        name,
        { acmProjectId: projectId, acmKind: 'profile', acmRoot: rootId },
        Buffer.from(JSON.stringify(doc)),
        'application/json'
      );
    }
    if (files.length === 0) throw driveError('프로필을 찾을 수 없습니다.', 'PROFILE_NOT_FOUND');
    let doc = {};
    try {
      doc = JSON.parse((await this._download(files[0].id)).toString('utf-8')) || {};
    } catch (err) {
      if (err && err.code === 'GDRIVE_NOT_FOUND') throw driveError('프로필을 찾을 수 없습니다.', 'PROFILE_NOT_FOUND');
      if (err && err.code) throw err;
      doc = {};
    }
    const rootId = rootOf(files[0]);
    const next = { ...doc, displayName };
    if (rootId && !next.rootCommitId) next.rootCommitId = rootId;
    try {
      return await this._updateFileContent(files[0].id, Buffer.from(JSON.stringify(next)));
    } catch (err) {
      if (err && err.code === 'GDRIVE_NOT_FOUND') throw driveError('프로필을 찾을 수 없습니다.', 'PROFILE_NOT_FOUND');
      throw err;
    }
  }

  /**
   * 초기화(remove=false) 또는 프로필 삭제(remove=true). 다음 예약 ID에 reset/deleted 커밋을 만드는 것이 단일 커밋 지점이다.
   * options.expected: { ref } 또는 { revision, lineage } — 다르면 CONFLICT, 분기가 있으면 PROFILE_FORKED.
   */
  async clearProfile(projectId, remove, options = {}) {
    const expected = options.expected || null;
    let s = await this._resolve(projectId);
    this._assertWritable(s);
    this._checkIdentity(s, expected);
    this._assertNotForked(s);
    const removeProfile = Boolean(remove && s.isProfile);
    if (!removeProfile && !this._current(s).exists) return { revision: 0, changed: false };
    if (!s.root) {
      s = await this._ensureRoot(s);
      this._assertWritable(s);
      this._checkIdentity(s, expected);
      this._assertNotForked(s);
    }
    const cur = this._current(s);
    const [nextId] = await this._generateIds(1);
    const doc = this._commitBase(s, removeProfile ? 'deleted' : 'reset', nextId, {
      revision: 0,
      previousRevision: cur.revision,
      recent: [],
    });
    if (s.legacy && !s.tip) doc.legacySeen = s.legacy.seen;
    const res = await this._publishCommit(s, doc);
    if (res.status === 'lost') throw await this._lostError(s, cur);

    try {
      await this._writeHint(s, doc);
    } catch (err) {
      if (err && err.code === 'AUTH_REQUIRED') throw err;
    }
    // 초기화된 데이터의 페이로드만 명시한 ID로 정리한다(커밋·레거시 파일은 그대로 둔다).
    const cleaned = await this._discard(this._payloadIds(s.tip));
    if (removeProfile) await this._discard(s.profileFiles.map((f) => f.id));
    return { revision: cur.revision, changed: true, cleaned };
  }

  async listProjects() {
    const byKind = (kind) =>
      this._listFiles([`appProperties has { key='acmKind' and value='${kind}' }`, `'appDataFolder' in parents`, 'trashed = false'].join(' and '));
    const files = [...(await byKind('anchor')), ...(await byKind('head'))];
    const pids = [];
    for (const f of files) {
      const pid = f && f.appProperties && f.appProperties.acmProjectId;
      if (!pid || !isValidProjectId(pid)) continue;
      if (f.name !== `projects/${pid}/${ANCHOR_FILE_NAME}` && f.name !== `projects/${pid}/${HEAD_FILE_NAME}`) continue;
      if (!pids.includes(pid)) pids.push(pid);
    }

    const projects = [];
    for (const pid of pids) {
      try {
        const cur = this._current(await this._resolve(pid, this._scopePrefix(pid, null)));
        if (!cur.exists) continue;
        const manifest = cur.manifest;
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
    // 상태 해석과 페이로드 다운로드 사이에 다른 PC가 정리(cleanup)를 수행한 경우를 대비해 1회 재시도한다.
    for (let attempt = 0; attempt < 2; attempt++) {
      let s;
      let filesMap;
      try {
        s = await this._resolve(projectId);
        const cur = this._current(s);
        if (!cur.exists) return null;
        filesMap = await this._downloadFiles({ files: cur.files, manifest: cur.manifest });
      } catch (err) {
        if (err && err.code === 'GDRIVE_NOT_FOUND' && attempt === 0) continue;
        throw err;
      }
      const cur = this._current(s);
      const result = { manifest: cur.manifest, filesMap, ref: this._refOf(s) };
      Object.defineProperty(result, 'identity', { value: this._identityOf(s), enumerable: false });
      return result;
    }
    return null;
  }

  /** push가 병합해야 할 분기(해소되지 않은 anchor 분기, 구버전 PC가 갱신한 레거시 head)의 스냅샷. */
  async readForks(projectId) {
    const s = await this._resolve(projectId);
    const forks = [];
    for (const fork of s.unresolved) {
      forks.push({
        key: `root:${fork.rootId}@${fork.slot}`,
        kind: 'fork',
        revision: Number(fork.tip.revision) || 0,
        manifest: fork.tip.manifest,
        filesMap: await this._downloadFiles(fork.tip),
      });
    }
    if (s.legacyDiverged) {
      const head = this._parseHead(await this._download(s.legacy.meta.id), projectId);
      forks.push({
        key: `legacy:${s.legacy.meta.id}@v${s.legacy.meta.version}`,
        kind: 'legacy',
        revision: Number(head.revision) || 0,
        manifest: head.manifest,
        filesMap: await this._downloadFiles(head),
      });
    }
    return forks;
  }

  /** 상태 표시용 저장 구조 정보(추가 필드). */
  async inspect(projectId) {
    const s = await this._resolve(projectId);
    return {
      driveSchema: s.root ? DRIVE_SCHEMA_VERSION : s.legacy ? 1 : null,
      forks: s.unresolved.length,
      legacyDiverged: s.legacyDiverged,
    };
  }

  async writeProject(projectId, filesMap, options = {}) {
    this._assertProjectId(projectId);
    const {
      manifest,
      expectedRevision = null,
      expectedLineage,
      expectedRefSha = null,
      force = false,
      mergedForks = [],
    } = options;
    if (!manifest || typeof manifest !== 'object') {
      throw driveError('Manifest is required for writeProject', 'INVALID_MANIFEST');
    }
    const revision = Number(manifest.revision) || 0;
    const names = Object.keys(filesMap).filter((k) => k !== 'manifest.json').sort();
    for (const relName of names) {
      if (!PAYLOAD_NAME_RE.test(relName)) {
        throw driveError(`Invalid payload file name: "${relName}"`, 'INVALID_PAYLOAD_NAME');
      }
    }
    const expectation = { expectedRevision, expectedLineage, expectedRefSha };

    // 1. 현재 상태 확인 및 낙관적 잠금 검증(최종 판정은 예약 ID 생성)
    let s = await this._resolve(projectId);
    this._assertWritable(s);
    if (!force) this._checkExpected(s, expectation);
    if (!s.root) {
      s = await this._ensureRoot(s);
      this._assertWritable(s);
      if (!force) this._checkExpected(s, expectation);
    }
    const cur = this._current(s);

    // 2. 페이로드 업로드(예약 ID). 커밋이 가리키기 전까지 다른 PC에는 보이지 않는다.
    const ids = await this._generateIds(names.length + 1);
    const nextId = ids.pop();
    const gen = s.tip ? s.tip.gen + 1 : 1;
    const files = {};
    const blobIds = [];
    try {
      for (let i = 0; i < names.length; i++) {
        const relName = names[i];
        const buf = toBuffer(filesMap[relName]);
        blobIds.push(ids[i]);
        const res = await this._createReserved(
          ids[i],
          `${s.prefix}${relName}.c${gen}`,
          { acmProjectId: projectId, acmKind: 'blob2', acmName: relName },
          buf
        );
        if (res.status !== 'mine') {
          throw driveError(`Reserved payload id ${ids[i]} was used by another writer`, 'GDRIVE_RESERVED_ID_REJECTED');
        }
        files[relName] = { id: ids[i], sha256: sha256Hex(buf), sizeBytes: buf.length };
      }
    } catch (err) {
      // 아직 어떤 커밋도 가리키지 않는 자신의 예약 ID이므로 명시 삭제해도 안전하다.
      await this._discard(blobIds);
      throw err;
    }

    // 3. 커밋 문서 구성: 병합한 분기·레거시 버전을 같은 커밋에 기록해 원자적으로 해소한다.
    let legacySeen = s.tip ? s.tip.legacySeen || null : s.legacy ? s.legacy.seen : null;
    if (force && s.legacy) legacySeen = s.legacy.seen;
    const sealedForks = { ...((s.tip && s.tip.sealedForks) || {}) };
    for (const key of Array.isArray(mergedForks) ? mergedForks : []) {
      let m = /^legacy:([A-Za-z0-9_-]+)@v(\d+)$/.exec(String(key));
      if (m) {
        legacySeen = { headId: m[1], version: m[2] };
        continue;
      }
      m = /^root:([A-Za-z0-9_-]+)@([A-Za-z0-9_-]+)$/.exec(String(key));
      if (m) sealedForks[m[1]] = m[2];
    }
    const previous = s.tip && s.tip.type === 'data'
      ? [{ id: s.tip.id, blobIds: Object.values(s.tip.files || {}).map((f) => f && f.id).filter(Boolean) }, ...(s.tip.recent || [])]
      : s.tip
        ? s.tip.recent || []
        : [];
    const keep = Math.max(0, this.maxHistory - 1);
    const doc = this._commitBase(s, 'data', nextId, {
      revision,
      manifest,
      files,
      recent: previous.slice(0, keep),
      legacySeen,
      sealedForks,
    });

    // 4. 예약 ID에 커밋 생성(단일 커밋 지점)
    let res;
    try {
      res = await this._publishCommit(s, doc);
    } catch (err) {
      // 커밋 생성 여부가 불명확하면 페이로드를 지우지 않는다(이미 공개됐을 수 있다).
      if (!(err && err.code === 'GDRIVE_OUTCOME_UNKNOWN')) await this._discard(blobIds);
      throw err;
    }
    if (res.status === 'lost') {
      await this._discard(blobIds);
      throw await this._lostError(s, cur);
    }

    // 5. 후처리(실패해도 결과에는 영향 없음): 힌트 갱신, 병합한 분기 봉인, maxHistory 밖 페이로드 정리
    try {
      await this._writeHint(s, doc);
    } catch (err) {
      if (err && err.code === 'AUTH_REQUIRED') throw err;
    }
    await this._sealForks(s, doc);
    let cleaned = 0;
    try {
      cleaned = await this._discard(previous.slice(keep).flatMap((e) => (e && Array.isArray(e.blobIds) ? e.blobIds : [])));
    } catch (_) {}

    return { ok: true, ref: `c:${nextId}`, revision, cleaned };
  }
}

module.exports = {
  GoogleDriveProvider,
  DEFAULT_MAX_HISTORY,
  HEAD_SCHEMA,
  COMMIT_SCHEMA,
  DRIVE_SCHEMA_VERSION,
};
