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
const { isValidProjectId, isProfileId } = require('../project-identity.cjs');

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
    function revision(dir) {
      const manifest = path.join(dir, 'manifest.json');
      return fs.existsSync(manifest) ? Number(JSON.parse(fs.readFileSync(manifest, 'utf8')).revision) || 0 : 0;
    }
    const profiles = [{ id: 'default', displayName: 'Default', revision: revision(project) }];
    if (!fs.existsSync(base)) return profiles;
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory() || !isProfileId(entry.name)) continue;
      const dir = path.join(base, entry.name);
      const meta = path.join(dir, 'profile.json');
      if (!fs.existsSync(meta)) continue;
      profiles.push({
        id: entry.name,
        displayName: JSON.parse(fs.readFileSync(meta, 'utf8')).displayName,
        revision: revision(dir),
      });
    }
    return profiles;
  }

  async saveProfile(projectId, displayName, create) {
    const dir = this._getProjectDir(projectId);
    if (create) {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      fs.mkdirSync(dir);
    }
    const meta = path.join(dir, 'profile.json');
    if (!create && !fs.existsSync(meta)) throw new Error('프로필이 삭제되었습니다.');
    writeBufferAtomic(meta, JSON.stringify({ displayName }));
  }

  async clearProfile(projectId, remove) {
    const dir = this._getProjectDir(projectId);
    for (const name of ['manifest.json', 'config-shared.json', 'memory-snapshot.json', 'custom-config.zip', 'history']) {
      fs.rmSync(path.join(dir, name), { recursive: name === 'history', force: true });
    }
    if (remove && this.profileId) {
      fs.unlinkSync(path.join(dir, 'profile.json'));
      if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
    }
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

  async writeProject(projectId, filesMap, options = {}) {
    const projectDir = this._getProjectDir(projectId);
    const { manifest, expectedRevision = null, force = false } = options;
    await this.testConnection();
    if (this.profileId && !fs.existsSync(path.join(projectDir, 'profile.json'))) {
      throw Object.assign(new Error('삭제된 프로필에는 저장할 수 없습니다.'), { code: 'PROFILE_NOT_FOUND' });
    }
    fs.mkdirSync(projectDir, { recursive: true });

    const manifestPath = path.join(projectDir, 'manifest.json');
    let existingManifest = null;
    if (fs.existsSync(manifestPath)) {
      try {
        existingManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      } catch (_) {
        existingManifest = null;
      }
    }

    if (
      existingManifest &&
      !force &&
      expectedRevision !== null &&
      expectedRevision !== undefined &&
      Number(existingManifest.revision) !== Number(expectedRevision)
    ) {
      const err = new Error(
        `Remote revision conflict for "${projectId}": expected ${expectedRevision}, found ${existingManifest.revision}`
      );
      err.code = 'CONFLICT';
      err.remoteRevision = Number(existingManifest.revision);
      throw err;
    }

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
