/**
 * scripts/acm/cloud/providers/local-folder.cjs
 *
 * OneDrive / Google Drive 데스크톱 / iCloud / Dropbox 등 OS 로컬 동기화 폴더를
 * 온라인 저장소로 사용하는 Provider 구현체.
 * 임시 파일 + rename 원자적 교체, SHA-256 검증용 매니페스트, history 롤링 백업을 지원한다.
 */

const fs = require('fs');
const path = require('path');
const { createZipBuffer, writeZipArchive } = require('../../backup-archive.cjs');
const { lineageOf } = require('../bundle-engine.cjs');
const { isValidProjectId, isProfileId } = require('../project-identity.cjs');
const { acquireFolderLock } = require('../folder-lock.cjs');

const SLOT_FILES = ['manifest.json', 'config-shared.json', 'memory-snapshot.json', 'custom-config.zip', 'history'];

function conflict(message, extra = {}) {
  return Object.assign(new Error(message), { code: 'CONFLICT', ...extra });
}


function readManifestStrict(manifestPath, projectId) {
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch (err) {
    throw Object.assign(new Error(`Corrupt remote manifest.json for "${projectId}": ${err.message}`), { code: 'INVALID_MANIFEST' });
  }
}

function withIdentity(profile, manifest) {
  // 내부 조건 검증용 식별자. 열거되지 않으므로 공개 출력(JSON, 객체 펼침)에는 나타나지 않는다.
  return Object.defineProperty(profile, 'identity', {
    value: { revision: profile.revision, lineage: manifest ? lineageOf(manifest) : null },
    enumerable: false,
  });
}

function writeBufferAtomic(destPath, buffer) {
  const resolvedDest = path.resolve(destPath);
  fs.mkdirSync(path.dirname(resolvedDest), { recursive: true });
  const tmpPath = `${resolvedDest}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    fs.writeFileSync(tmpPath, buffer);
    fs.renameSync(tmpPath, resolvedDest);
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch (_) {}
    }
    throw err;
  }
}

class LocalFolderProvider {
  constructor(options = {}) {
    this.name = 'local-folder';
    if (!options.folderPath || !String(options.folderPath).trim()) {
      const err = new Error('Local sync folder path is required for local-folder provider');
      err.code = 'MISSING_FOLDER';
      throw err;
    }
    this.folderPath = path.resolve(String(options.folderPath).trim());
    this.projectsDir = path.join(this.folderPath, 'projects');
    this.maxHistory = Number.isInteger(options.maxHistory) && options.maxHistory > 0 ? options.maxHistory : 5;
    this.lockTimeoutMs = Number.isFinite(options.lockTimeoutMs) ? options.lockTimeoutMs : undefined;
    this.lockHooks = options.lockHooks || null;
  }

  // 프로젝트 단위 잠금(기본 프로필과 모든 프로필 공용). 프로필 폴더를 지워도 잠금 파일은 남지 않는다.
  async _withLock(projectId, fn) {
    if (!isValidProjectId(projectId)) {
      throw Object.assign(new Error(`Invalid projectId: "${projectId}"`), { code: 'INVALID_PROJECT_ID' });
    }
    const lock = await acquireFolderLock(path.join(this.projectsDir, projectId), {
      timeoutMs: this.lockTimeoutMs,
      hooks: this.lockHooks,
    });
    try {
      return await fn(lock);
    } finally {
      await lock.release();
    }
  }

  _getProjectDir(projectId) {
    if (!isValidProjectId(projectId)) {
      const err = new Error(`Invalid projectId: "${projectId}"`);
      err.code = 'INVALID_PROJECT_ID';
      throw err;
    }
    const dir = path.join(this.projectsDir, projectId);
    if (this.profileId && !isProfileId(this.profileId)) throw new Error('잘못된 프로필 ID');
    const base = path.join(dir, 'profiles');
    const target = this.profileId ? path.join(base, this.profileId) : dir;
    for (const p of [this.projectsDir, dir, base, target]) {
      if (fs.existsSync(p) && fs.lstatSync(p).isSymbolicLink()) throw new Error('프로필 경로에 링크가 있습니다.');
    }
    return target;
  }

  async listProfiles(projectId) {
    const project = this._getProjectDir(projectId);
    const base = path.join(project, 'profiles');
    const read = (dir) => readManifestStrict(path.join(dir, 'manifest.json'), projectId);
    const entry = (profile, manifest) => withIdentity({ ...profile, revision: manifest ? Number(manifest.revision) || 0 : 0 }, manifest);
    const profiles = [entry({ id: 'default', displayName: 'Default' }, read(project))];
    if (!fs.existsSync(base)) return profiles;
    for (const item of fs.readdirSync(base, { withFileTypes: true })) {
      if (!item.isDirectory() || !isProfileId(item.name)) continue;
      const dir = path.join(base, item.name);
      const meta = path.join(dir, 'profile.json');
      if (!fs.existsSync(meta)) continue;
      profiles.push(entry({ id: item.name, displayName: JSON.parse(fs.readFileSync(meta, 'utf8')).displayName }, read(dir)));
    }
    return profiles;
  }

  async saveProfile(projectId, displayName, create) {
    return this._withLock(projectId, async () => {
      const dir = this._getProjectDir(projectId);
      if (create) {
        fs.mkdirSync(path.dirname(dir), { recursive: true });
        fs.mkdirSync(dir);
      }
      const meta = path.join(dir, 'profile.json');
      if (!create && !fs.existsSync(meta)) {
        throw Object.assign(new Error('프로필이 삭제되었습니다.'), { code: 'PROFILE_NOT_FOUND' });
      }
      writeBufferAtomic(meta, JSON.stringify({ displayName }));
    });
  }

  /**
   * 프로필 슬롯을 비우거나(remove=false) 프로필을 삭제한다. expected({revision, lineage})를 주면 잠금 안에서 다시 확인해
   * 그사이 바뀌었으면 CONFLICT, 프로필이 사라졌으면 PROFILE_NOT_FOUND를 던진다. 기본 프로필에는 profile.json이 없다.
   * manifest를 가장 먼저 지운다(커밋 지점). 이후 단계에서 실패해도 결과는 '변경 없음' 또는 'Rev 0'이며 재시도로 정리된다.
   */
  async clearProfile(projectId, remove, options = {}) {
    const { expected } = options;
    return this._withLock(projectId, async (lock) => {
      const dir = this._getProjectDir(projectId);
      const meta = path.join(dir, 'profile.json');
      if (this.profileId && !fs.existsSync(meta)) {
        throw Object.assign(new Error('프로필이 삭제되었습니다.'), { code: 'PROFILE_NOT_FOUND' });
      }
      const manifest = readManifestStrict(path.join(dir, 'manifest.json'), projectId);
      const revision = manifest ? Number(manifest.revision) || 0 : 0;
      if (expected) {
        const lineage = manifest ? lineageOf(manifest) : null;
        if (revision !== Number(expected.revision) || (expected.lineage !== undefined && lineage !== expected.lineage)) {
          throw conflict(`Profile changed for "${projectId}": expected rev ${expected.revision}, found ${revision}`, {
            remoteRevision: revision,
          });
        }
      }
      lock.assert();
      for (const name of SLOT_FILES) {
        fs.rmSync(path.join(dir, name), { recursive: name === 'history', force: true });
      }
      if (remove && this.profileId) {
        lock.assert();
        fs.rmSync(meta, { force: true });
        if (fs.existsSync(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
      }
      return { revision };
    });
  }

  async testConnection() {
    fs.mkdirSync(this.folderPath, { recursive: true });
    const stat = fs.statSync(this.folderPath);
    if (!stat.isDirectory()) {
      const err = new Error(`Not a directory: ${this.folderPath}`);
      err.code = 'INVALID_FOLDER';
      throw err;
    }
    fs.accessSync(this.folderPath, fs.constants.R_OK | fs.constants.W_OK);
    return { ok: true, folderPath: this.folderPath };
  }

  async listProjects() {
    if (!fs.existsSync(this.projectsDir)) {
      return [];
    }
    const entries = fs.readdirSync(this.projectsDir, { withFileTypes: true });
    const projects = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const manifestPath = path.join(this.projectsDir, entry.name, 'manifest.json');
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
        projects.push({
          projectId: manifest.projectId || entry.name,
          revision: Number(manifest.revision) || 0,
          storageProvider: manifest.storageProvider || null,
          updatedAt: manifest.updatedAt || null,
          machineName: manifest.machineName || null,
          includeCustomConfig: Boolean(manifest.includeCustomConfig),
          counts: manifest.counts || null,
        });
      } catch (_) {}
    }
    projects.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return projects;
  }

  async readProject(projectId) {
    const projectDir = this._getProjectDir(projectId);
    const manifestPath = path.join(projectDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      return null;
    }

    const manifestBuf = fs.readFileSync(manifestPath);
    let manifest;
    try {
      manifest = JSON.parse(manifestBuf.toString('utf-8'));
    } catch (err) {
      const parseErr = new Error(`Corrupt remote manifest.json for "${projectId}": ${err.message}`);
      parseErr.code = 'INVALID_MANIFEST';
      throw parseErr;
    }

    const filesMap = {
      'manifest.json': manifestBuf,
    };
    const fileKeys = manifest && manifest.files && typeof manifest.files === 'object'
      ? Object.keys(manifest.files)
      : ['memory-snapshot.json', 'config-shared.json'];

    for (const relName of fileKeys) {
      if (!relName || relName.includes('..') || relName.includes('/') || relName.includes('\\')) {
        continue;
      }
      const filePath = path.join(projectDir, relName);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        filesMap[relName] = fs.readFileSync(filePath);
      }
    }

    return {
      manifest,
      filesMap,
      ref: `rev-${Number(manifest.revision) || 0}`,
    };
  }

  _archivePreviousRevision(projectDir, existingManifest) {
    if (!existingManifest || typeof existingManifest !== 'object') return;
    const revNum = Number(existingManifest.revision) || 0;
    if (revNum <= 0) return;

    const historyDir = path.join(projectDir, 'history');
    fs.mkdirSync(historyDir, { recursive: true });

    const archiveEntries = [];
    const candidateNames = ['manifest.json', ...Object.keys(existingManifest.files || {})];
    for (const name of new Set(candidateNames)) {
      if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) continue;
      const full = path.join(projectDir, name);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        const stat = fs.statSync(full);
        archiveEntries.push({
          name,
          isDirectory: false,
          data: fs.readFileSync(full),
          mtime: stat.mtime,
          mode: stat.mode || 0o644,
        });
      }
    }

    if (archiveEntries.length === 0) return;
    const historyZipPath = path.join(historyDir, `rev-${revNum}.zip`);
    const buf = createZipBuffer(archiveEntries);
    writeBufferAtomic(historyZipPath, buf);

    const historyFiles = fs
      .readdirSync(historyDir)
      .map((name) => {
        const m = name.match(/^rev-(\d+)\.zip$/);
        return m ? { name, rev: Number(m[1]) } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.rev - a.rev);

    for (const stale of historyFiles.slice(this.maxHistory)) {
      try {
        fs.unlinkSync(path.join(historyDir, stale.name));
      } catch (_) {}
    }
  }

  /**
   * 잠금 안에서 기대 상태를 다시 확인한 뒤 쓴다(force 제외).
   * - expectedRevision === null: 새로 만드는 쓰기. manifest가 이미 있으면 CONFLICT
   * - expectedRevision 숫자: manifest가 없으면 초기화된 것(CONFLICT, remoteReset), 리비전이 다르면 CONFLICT
   * - expectedLineage: 같은 리비전이어도 초기화 이후 다시 시작된 데이터면 CONFLICT(remoteReset)
   * - expectedRevision === undefined: 리비전을 검사하지 않는다(내부 생성 경로 호환).
   */
  async writeProject(projectId, filesMap, options = {}) {
    const projectDir = this._getProjectDir(projectId);
    const { manifest, expectedRevision, expectedLineage, force = false } = options;
    await this.testConnection();
    return this._withLock(projectId, async (lock) => {
      if (this.profileId && !fs.existsSync(path.join(projectDir, 'profile.json'))) {
        throw Object.assign(new Error('삭제된 프로필에는 저장할 수 없습니다.'), { code: 'PROFILE_NOT_FOUND' });
      }
      fs.mkdirSync(projectDir, { recursive: true });
      const manifestPath = path.join(projectDir, 'manifest.json');
      let existingManifest = null;
      try {
        existingManifest = readManifestStrict(manifestPath, projectId);
      } catch (err) {
        if (!force) throw err;
      }
      if (!force) this._checkExpected(projectId, existingManifest, expectedRevision, expectedLineage);
      return this._writeLocked(projectId, projectDir, manifestPath, existingManifest, filesMap, manifest, lock);
    });
  }

  _checkExpected(projectId, existing, expectedRevision, expectedLineage) {
    if (expectedRevision === undefined) return;
    if (expectedRevision === null) {
      if (existing) {
        throw conflict(`Remote "${projectId}" was created concurrently (rev ${existing.revision})`, {
          remoteRevision: Number(existing.revision) || 0,
        });
      }
      return;
    }
    if (!existing) {
      throw conflict(`Remote "${projectId}" was reset: expected rev ${expectedRevision}, remote is empty`, {
        remoteReset: true,
      });
    }
    if (expectedLineage !== undefined && lineageOf(existing) !== expectedLineage) {
      throw conflict(`Remote "${projectId}" was reset and rewritten (rev ${existing.revision})`, {
        remoteReset: true,
        remoteRevision: Number(existing.revision) || 0,
      });
    }
    if (Number(existing.revision) !== Number(expectedRevision)) {
      throw conflict(
        `Remote revision conflict for "${projectId}": expected ${expectedRevision}, found ${existing.revision}`,
        { remoteRevision: Number(existing.revision) }
      );
    }
  }

  _writeLocked(projectId, projectDir, manifestPath, existingManifest, filesMap, manifest, lock) {
    lock.assert();
    if (existingManifest) {
      this._archivePreviousRevision(projectDir, existingManifest);
    }

    // manifest.json을 가장 마지막에 교체해 부분 동기화 읽기를 방지한다.
    const nonManifestKeys = Object.keys(filesMap).filter((k) => k !== 'manifest.json').sort();
    for (const relName of nonManifestKeys) {
      const buf = Buffer.isBuffer(filesMap[relName])
        ? filesMap[relName]
        : Buffer.from(String(filesMap[relName] || ''), 'utf-8');
      writeBufferAtomic(path.join(projectDir, relName), buf);
    }

    const customZipPath = path.join(projectDir, 'custom-config.zip');
    if (!filesMap['custom-config.zip'] && fs.existsSync(customZipPath)) {
      try {
        fs.unlinkSync(customZipPath);
      } catch (_) {}
    }

    if (filesMap['manifest.json']) {
      const manifestBuf = Buffer.isBuffer(filesMap['manifest.json'])
        ? filesMap['manifest.json']
        : Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
      lock.assert();
      writeBufferAtomic(manifestPath, manifestBuf);
    }

    return {
      ok: true,
      ref: `rev-${manifest.revision}`,
      revision: Number(manifest.revision),
      folderPath: this.folderPath,
    };
  }
}

module.exports = {
  LocalFolderProvider,
};
