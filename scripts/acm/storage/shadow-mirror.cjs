/**
 * scripts/acm/storage/shadow-mirror.cjs
 *
 * 프로젝트 외부(~/.acm/mirrors/<projectId>/, ACM_HOME 및 mirror.dir 지원)에
 * 프로젝트 메모리 원본(SQLite/Markdown)을 원자적 JSON 스냅샷으로 미러링하고
 * 폴더 삭제 후 자동 복구·이력 로테이션·무결성 검증·정리를 담당한다.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const {
  DEFAULT_CONFIG,
  DEFAULT_MIRROR_MAX_HISTORY,
  MIN_MIRROR_MAX_HISTORY,
  MAX_MIRROR_MAX_HISTORY,
  loadConfig,
  normalizeRetentionConfig,
  normalizeOnlineConfig,
  normalizeViewerConfig,
  normalizeMirrorConfig,
  resolveMirrorBaseDir,
  resolveExternalDbBaseDir,
} = require('./config.cjs');
const { scrubRecords } = require('./secret-scrubber.cjs');
const { isAcmWorkspace, isIdeInternalOrPluginDir } = require('./workspace-registry.cjs');
const {
  normalizeGitRemoteUrl,
  slugifyName,
  isValidProjectId,
  getGitOriginUrl,
} = require('../cloud/project-identity.cjs');

const MIRROR_SCHEMA_VERSION = 1;
const SNAPSHOT_FILENAME = 'snapshot.json';
const MANIFEST_FILENAME = 'manifest.json';
const HISTORY_DIRNAME = 'history';

let historySeq = 0;

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/**
 * OS별 경로 키를 정규화한다(Windows는 대소문자 비구분 소문자화).
 */
function normalizePathKey(dirPath) {
  const resolved = path.resolve(String(dirPath || process.cwd())).replace(/\\/g, '/');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * 대상 경로가 OS 임시 디렉터리(os.tmpdir()) 내부인지 판별한다.
 */
function isTempDirectoryPath(dirPath) {
  try {
    const tmpRoot = normalizePathKey(os.tmpdir());
    const target = normalizePathKey(dirPath);
    if (target === tmpRoot) return true;
    const prefix = tmpRoot.endsWith('/') ? tmpRoot : `${tmpRoot}/`;
    return target.startsWith(prefix);
  } catch (_) {
    return false;
  }
}

/**
 * candidatePath가 baseDir 하위 경로인지 검증하여 Path Traversal을 차단한다.
 */
function isPathInsideDir(baseDir, candidatePath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const rel = path.relative(resolvedBase, resolvedCandidate);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * 명시적 미러 출력 경로(ACM_HOME 또는 config.mirror.dir)가 지정되었는지 확인한다.
 */
function hasExplicitMirrorTarget(config, env = process.env) {
  const hasAcmHome = Boolean(env && typeof env.ACM_HOME === 'string' && env.ACM_HOME.trim());
  const hasMirrorDir = Boolean(
    config && config.mirror && typeof config.mirror.dir === 'string' && config.mirror.dir.trim()
  );
  return hasAcmHome || hasMirrorDir;
}

/**
 * 자동 미러링 실행 가능 여부와 건너뜀 사유를 판별한다.
 */
function shouldAutoMirror(rootDir, config = null, options = {}) {
  const env = options.env || process.env;
  if (String(env.ACM_DISABLE_MIRROR || '').trim() === '1') {
    return { enabled: false, reason: 'env_disabled' };
  }
  if (options.skipMirror === true) {
    return { enabled: false, reason: 'option_skipped' };
  }

  const resolvedRoot = path.resolve(rootDir || process.cwd());
  if (config && config.mirror && config.mirror.enabled === false) {
    return { enabled: false, reason: 'config_disabled' };
  }
  if (!options.allowUninitialized && !isAcmWorkspace(resolvedRoot)) {
    return { enabled: false, reason: 'uninitialized_workspace' };
  }
  if (isIdeInternalOrPluginDir(resolvedRoot)) {
    return { enabled: false, reason: 'ide_internal_dir' };
  }
  if (!options.allowTemp && !hasExplicitMirrorTarget(config, env) && isTempDirectoryPath(resolvedRoot)) {
    return { enabled: false, reason: 'temp_dir_isolated' };
  }
  return { enabled: true, reason: null };
}

/**
 * 결정적 미러 프로젝트 식별자(projectId)를 산출한다.
 * 우선순위: config.online.projectId -> 정규화 Git origin 해시 -> 비-Git 정규화 절대경로 해시
 */
function resolveMirrorProjectId(rootDir, config = null) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const normalizedPathKey = normalizePathKey(resolvedRoot);
  const originUrl = getGitOriginUrl(resolvedRoot);
  const normalizedRemote = originUrl ? normalizeGitRemoteUrl(originUrl) : null;

  const configured = config && config.online && config.online.projectId;
  if (typeof configured === 'string' && isValidProjectId(configured)) {
    return {
      projectId: configured.trim(),
      source: 'config',
      normalizedRemote: normalizedRemote || null,
      normalizedPathKey,
    };
  }

  if (normalizedRemote) {
    const segments = normalizedRemote.split('/').filter(Boolean);
    const baseName = segments.length > 0 ? segments[segments.length - 1] : path.basename(resolvedRoot);
    const hash = crypto.createHash('sha256').update(normalizedRemote).digest('hex').slice(0, 8);
    return {
      projectId: `${slugifyName(baseName)}-${hash}`,
      source: 'git-remote',
      normalizedRemote,
      normalizedPathKey,
    };
  }

  const dirSlug = slugifyName(path.basename(resolvedRoot));
  const pathHash = crypto.createHash('sha256').update(normalizedPathKey).digest('hex').slice(0, 8);
  return {
    projectId: `${dirSlug}-${pathHash}`,
    source: 'local-path',
    normalizedRemote: null,
    normalizedPathKey,
  };
}

/**
 * projectId 유효성 및 Path Traversal을 검증한 뒤 미러 디렉터리 경로 묶음을 반환한다.
 */
function getMirrorProjectDir(projectId, config = null, env = process.env) {
  const cleanedId = String(projectId || '').trim();
  if (!isValidProjectId(cleanedId)) {
    throw new Error(`Invalid mirror projectId: "${projectId}"`);
  }
  const baseDir = resolveMirrorBaseDir(config, env);
  const mirrorDir = path.resolve(baseDir, cleanedId);
  if (!isPathInsideDir(baseDir, mirrorDir)) {
    throw new Error(`Unsafe mirror path outside base directory: "${projectId}"`);
  }
  return {
    baseDir,
    mirrorDir,
    snapshotPath: path.join(mirrorDir, SNAPSHOT_FILENAME),
    manifestPath: path.join(mirrorDir, MANIFEST_FILENAME),
    historyDir: path.join(mirrorDir, HISTORY_DIRNAME),
  };
}

function sleepSyncMs(ms) {
  try {
    const sab = new SharedArrayBuffer(4);
    Atomics.wait(new Int32Array(sab), 0, 0, ms);
  } catch (_) {}
}

/**
 * 임시 파일 작성 후 원자적 rename으로 JSON 파일을 저장하고 디렉터리/파일 권한을 격리한다.
 */
function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch (_) {}

  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const payload = JSON.stringify(data, null, 2) + '\n';

  try {
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf-8', mode: 0o600 });
    const maxAttempts = process.platform === 'win32' ? 3 : 1;
    let renamed = false;
    let lastErr = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        renamed = true;
        break;
      } catch (err) {
        lastErr = err;
        const code = err && err.code;
        if (
          attempt < maxAttempts &&
          (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')
        ) {
          sleepSyncMs(15 * attempt);
          continue;
        }
        throw err;
      }
    }
    if (!renamed && lastErr) {
      throw lastErr;
    }
    try {
      fs.chmodSync(filePath, 0o600);
    } catch (_) {}
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch (_) {}
    }
    throw err;
  }
}

function computeSnapshotChecksum(payload) {
  const canonical = {
    tasks: Array.isArray(payload && payload.tasks) ? payload.tasks : [],
    patterns: Array.isArray(payload && payload.patterns) ? payload.patterns : [],
    adrs: Array.isArray(payload && payload.adrs) ? payload.adrs : [],
    configSnapshot: payload && payload.configSnapshot ? payload.configSnapshot : null,
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function buildSafeConfigSnapshot(config = {}) {
  const src = isPlainObject(config) ? config : {};
  const storageSrc = isPlainObject(src.storage) ? src.storage : {};
  const syncSrc = isPlainObject(src.sync) ? src.sync : {};

  const safe = {
    version: Number(src.version) || 1,
    storage: {
      provider: storageSrc.provider || DEFAULT_CONFIG.storage.provider,
      dbPath: storageSrc.dbPath || DEFAULT_CONFIG.storage.dbPath,
      markdownProjection: Boolean(storageSrc.markdownProjection),
    },
    retention: normalizeRetentionConfig(src.retention),
    sync: {
      mode: syncSrc.mode || DEFAULT_CONFIG.sync.mode,
      branch: syncSrc.branch || DEFAULT_CONFIG.sync.branch,
      remote: syncSrc.remote || DEFAULT_CONFIG.sync.remote,
      autoScrub: syncSrc.autoScrub !== undefined ? Boolean(syncSrc.autoScrub) : DEFAULT_CONFIG.sync.autoScrub,
      shareCompletedTasks:
        syncSrc.shareCompletedTasks !== undefined
          ? Boolean(syncSrc.shareCompletedTasks)
          : DEFAULT_CONFIG.sync.shareCompletedTasks,
    },
    online: normalizeOnlineConfig(src.online),
    viewer: normalizeViewerConfig(src.viewer),
    mirror: normalizeMirrorConfig(src.mirror),
  };

  if (typeof src.language === 'string' && src.language.trim()) {
    safe.language = src.language.trim();
  }
  if (typeof src.author === 'string' && src.author.trim()) {
    safe.author = src.author.trim();
  }
  return safe;
}

function readValidatedSnapshotFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { valid: false, data: null, error: 'Snapshot file not found' };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    if (!raw || !raw.trim()) {
      return { valid: false, data: null, error: 'Empty snapshot file' };
    }
    const parsed = JSON.parse(raw);
    if (
      !isPlainObject(parsed) ||
      !Array.isArray(parsed.tasks) ||
      !Array.isArray(parsed.patterns) ||
      !Array.isArray(parsed.adrs)
    ) {
      return { valid: false, data: null, error: 'Malformed snapshot structure' };
    }
    if (typeof parsed.sha256 === 'string' && parsed.sha256.trim()) {
      const actual = computeSnapshotChecksum(parsed);
      if (actual !== parsed.sha256.trim()) {
        return { valid: false, data: null, error: 'Snapshot checksum mismatch' };
      }
    }
    return { valid: true, data: parsed, error: null };
  } catch (err) {
    return { valid: false, data: null, error: err.message };
  }
}

function computeRecordCounts(snapshot) {
  const tasksArr = Array.isArray(snapshot && snapshot.tasks) ? snapshot.tasks : [];
  const patternsArr = Array.isArray(snapshot && snapshot.patterns) ? snapshot.patterns : [];
  const adrsArr = Array.isArray(snapshot && snapshot.adrs) ? snapshot.adrs : [];

  const liveTasks = tasksArr.filter((item) => item && !item.deletedAt);
  const doneTasks = liveTasks.filter((item) => item.status === 'done').length;
  const activeTasks = liveTasks.length - doneTasks;
  const livePatterns = patternsArr.filter((item) => item && !item.deletedAt);
  const liveAdrs = adrsArr.filter((item) => item && !item.deletedAt);

  return {
    tasks: liveTasks.length,
    activeTasks,
    doneTasks,
    patterns: livePatterns.length,
    adrs: liveAdrs.length,
    total: liveTasks.length + livePatterns.length + liveAdrs.length,
  };
}

function scanMaxMdMtime(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let maxMtime = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch (_) {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    try {
      if (entry.isDirectory()) {
        const sub = scanMaxMdMtime(full);
        if (sub > maxMtime) maxMtime = sub;
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        const st = fs.statSync(full);
        if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
      }
    } catch (_) {}
  }
  return maxMtime;
}

/**
 * Markdown 모드에서 작업·지식 파일(.agents/acm/task, memory 및 레거시 경로)의 최신 mtimeMs를 산출한다.
 */
function computeMarkdownSourceMtimeMs(rootDir) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const candidates = [
    path.join(resolvedRoot, '.agents', 'acm', 'task'),
    path.join(resolvedRoot, '.agents', 'acm', 'memory'),
    path.join(resolvedRoot, '.agents', 'task'),
    path.join(resolvedRoot, '.agents', 'memory'),
  ];
  let maxMtime = 0;
  for (const dir of candidates) {
    const mtime = scanMaxMdMtime(dir);
    if (mtime > maxMtime) maxMtime = mtime;
  }
  return maxMtime;
}

function readJsonSilent(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    if (!raw || !raw.trim()) return null;
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function listHistoryFiles(mirrorDir) {
  const historyDir = path.join(mirrorDir, HISTORY_DIRNAME);
  if (!fs.existsSync(historyDir)) return [];
  let entries = [];
  try {
    entries = fs.readdirSync(historyDir, { withFileTypes: true });
  } catch (_) {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
    const fullPath = path.join(historyDir, entry.name);
    try {
      const st = fs.statSync(fullPath);
      files.push({
        name: entry.name,
        fullPath,
        sizeBytes: st.size,
        mtimeMs: st.mtimeMs,
      });
    } catch (_) {}
  }
  files.sort((a, b) => b.name.localeCompare(a.name));
  return files;
}

function formatHistoryTimestamp(date = new Date()) {
  const pad2 = (n) => String(n).padStart(2, '0');
  const pad3 = (n) => String(n).padStart(3, '0');
  return (
    `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}` +
    `T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}` +
    `${pad3(date.getUTCMilliseconds())}`
  );
}

function rotateHistorySnapshot(paths, maxHistory) {
  if (!fs.existsSync(paths.snapshotPath)) return 0;
  const currentCheck = readValidatedSnapshotFile(paths.snapshotPath);
  if (!currentCheck.valid || !currentCheck.data) {
    return listHistoryFiles(paths.mirrorDir).length;
  }

  const limit = Math.min(
    MAX_MIRROR_MAX_HISTORY,
    Math.max(MIN_MIRROR_MAX_HISTORY, Number(maxHistory) || DEFAULT_MIRROR_MAX_HISTORY)
  );
  historySeq = (historySeq + 1) % 10000;
  const seqStr = String(historySeq).padStart(4, '0');
  const fileName = `snapshot-${formatHistoryTimestamp()}-${seqStr}.json`;
  const destPath = path.join(paths.historyDir, fileName);

  writeJsonAtomic(destPath, currentCheck.data);

  const historyFiles = listHistoryFiles(paths.mirrorDir);
  if (historyFiles.length > limit) {
    for (const stale of historyFiles.slice(limit)) {
      try {
        fs.unlinkSync(stale.fullPath);
      } catch (_) {}
    }
  }
  return Math.min(historyFiles.length, limit);
}

/**
 * 프로젝트 원본 스토어의 스냅샷을 ~/.acm/mirrors/<projectId>/에 원자적으로 동기화한다.
 */
function syncToMirror(rootDir, store, options = {}) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const config = options.config || loadConfig(resolvedRoot);
  const env = options.env || process.env;

  if (!options.explicit && !options.force) {
    const guard = shouldAutoMirror(resolvedRoot, config, options);
    if (!guard.enabled) {
      return { ok: true, skipped: true, reason: guard.reason };
    }
  } else if (
    config &&
    config.mirror &&
    config.mirror.enabled === false &&
    !options.allowDisabled &&
    !options.force
  ) {
    return { ok: true, skipped: true, reason: 'config_disabled' };
  }

  const identity = resolveMirrorProjectId(resolvedRoot, config);
  const paths = getMirrorProjectDir(identity.projectId, config, env);

  const rawSnapshot = store.exportSnapshot({ includeDeleted: true });
  const configSnapshot = buildSafeConfigSnapshot(config);
  const autoScrub =
    typeof options.autoScrub === 'boolean'
      ? options.autoScrub
      : Boolean(config && config.mirror && config.mirror.autoScrub);

  let tasks = Array.isArray(rawSnapshot && rawSnapshot.tasks) ? rawSnapshot.tasks : [];
  let patterns = Array.isArray(rawSnapshot && rawSnapshot.patterns) ? rawSnapshot.patterns : [];
  let adrs = Array.isArray(rawSnapshot && rawSnapshot.adrs) ? rawSnapshot.adrs : [];
  let redactedCount = 0;
  const redactedTypesSet = new Set();

  if (autoScrub) {
    const scrubTasks = scrubRecords(tasks);
    const scrubPatterns = scrubRecords(patterns);
    const scrubAdrs = scrubRecords(adrs);
    tasks = scrubTasks.records;
    patterns = scrubPatterns.records;
    adrs = scrubAdrs.records;
    redactedCount = scrubTasks.redactedCount + scrubPatterns.redactedCount + scrubAdrs.redactedCount;
    for (const t of [...scrubTasks.types, ...scrubPatterns.types, ...scrubAdrs.types]) {
      redactedTypesSet.add(t);
    }
  }

  const redactedTypes = Array.from(redactedTypesSet);
  const counts = computeRecordCounts({ tasks, patterns, adrs });
  const existingManifest = readJsonSilent(paths.manifestPath);
  const existingSnapshotCheck = fs.existsSync(paths.snapshotPath)
    ? readValidatedSnapshotFile(paths.snapshotPath)
    : { valid: false, data: null };

  if (counts.total === 0 && !options.allowEmptyOverwrite && !options.force) {
    const prevTotalFromManifest =
      existingManifest && existingManifest.counts ? Number(existingManifest.counts.total) || 0 : 0;
    const prevTotalFromSnap =
      existingSnapshotCheck.valid && existingSnapshotCheck.data
        ? computeRecordCounts(existingSnapshotCheck.data).total
        : 0;
    if (Math.max(prevTotalFromManifest, prevTotalFromSnap) > 0) {
      return {
        ok: true,
        skipped: true,
        reason: 'empty_overwrite_protected',
        projectId: identity.projectId,
        mirrorDir: paths.mirrorDir,
      };
    }
  }

  const storageProvider =
    (store && store.providerName) ||
    (configSnapshot.storage && configSnapshot.storage.provider) ||
    'sqlite';
  const sourceMtimeMs =
    storageProvider === 'markdown' ? computeMarkdownSourceMtimeMs(resolvedRoot) : Date.now();
  const sha256 = computeSnapshotChecksum({ tasks, patterns, adrs, configSnapshot });

  if (
    !options.force &&
    existingManifest &&
    existingManifest.sha256 === sha256 &&
    Boolean(existingManifest.scrubbed) === Boolean(autoScrub) &&
    existingManifest.normalizedPathKey === identity.normalizedPathKey &&
    existingSnapshotCheck.valid
  ) {
    if (
      storageProvider === 'markdown' &&
      sourceMtimeMs > (Number(existingManifest.sourceMtimeMs) || 0)
    ) {
      writeJsonAtomic(paths.manifestPath, {
        ...existingManifest,
        sourceMtimeMs,
      });
    }
    return {
      ok: true,
      unchanged: true,
      projectId: identity.projectId,
      identitySource: identity.source,
      mirrorDir: paths.mirrorDir,
      snapshotPath: paths.snapshotPath,
      manifestPath: paths.manifestPath,
      scrubbed: autoScrub,
      redactedCount,
      redactedTypes,
      counts,
      sha256,
      updatedAt: existingManifest.updatedAt || null,
      historyCount: listHistoryFiles(paths.mirrorDir).length,
    };
  }

  const nowIso = new Date().toISOString();
  const snapshotPayload = {
    schemaVersion: MIRROR_SCHEMA_VERSION,
    projectId: identity.projectId,
    exportedAt: nowIso,
    storageProvider,
    scrubbed: autoScrub,
    redactedCount,
    redactedTypes,
    sha256,
    configSnapshot,
    workspaceId: (rawSnapshot && rawSnapshot.workspaceId) || '',
    meta: (rawSnapshot && rawSnapshot.meta) || {},
    tasks,
    patterns,
    adrs,
  };

  const maxHistory =
    config && config.mirror && Number.isInteger(config.mirror.maxHistory)
      ? config.mirror.maxHistory
      : DEFAULT_MIRROR_MAX_HISTORY;
  const rotatedBefore = listHistoryFiles(paths.mirrorDir).length;
  const historyCount = rotateHistorySnapshot(paths, maxHistory);
  writeJsonAtomic(paths.snapshotPath, snapshotPayload);

  const manifestPayload = {
    schemaVersion: MIRROR_SCHEMA_VERSION,
    projectId: identity.projectId,
    projectName: path.basename(resolvedRoot) || identity.projectId,
    projectPath: resolvedRoot,
    normalizedPathKey: identity.normalizedPathKey,
    normalizedRemote: identity.normalizedRemote || null,
    identitySource: identity.source,
    storageProvider,
    language:
      (configSnapshot && configSnapshot.language) ||
      (typeof options.lang === 'string' && options.lang.trim()) ||
      null,
    sourceMtimeMs,
    scrubbed: autoScrub,
    redactedCount,
    redactedTypes,
    sha256,
    counts,
    updatedAt: nowIso,
    historyCount,
  };
  writeJsonAtomic(paths.manifestPath, manifestPayload);

  return {
    ok: true,
    unchanged: false,
    projectId: identity.projectId,
    identitySource: identity.source,
    mirrorDir: paths.mirrorDir,
    snapshotPath: paths.snapshotPath,
    manifestPath: paths.manifestPath,
    scrubbed: autoScrub,
    redactedCount,
    redactedTypes,
    counts,
    sha256,
    updatedAt: nowIso,
    historyCount,
    rotatedHistory: historyCount > rotatedBefore || (rotatedBefore >= maxHistory && existingSnapshotCheck.valid),
  };
}

/**
 * Markdown 모드 스토어 오픈 시 파일 mtime과 manifest.sourceMtimeMs를 비교하여
 * 외부 IDE에서 수기 편집된 Markdown 변경분을 자동 미러링한다.
 */
function syncMarkdownMirrorIfStale(rootDir, store, options = {}) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const config = options.config || loadConfig(resolvedRoot);
  const env = options.env || process.env;
  const guard = shouldAutoMirror(resolvedRoot, config, options);
  if (!guard.enabled) {
    return { synced: false, reason: guard.reason };
  }

  const sourceMtimeMs = computeMarkdownSourceMtimeMs(resolvedRoot);
  if (sourceMtimeMs <= 0) {
    return { synced: false, reason: 'no_markdown_files' };
  }

  const identity = resolveMirrorProjectId(resolvedRoot, config);
  const paths = getMirrorProjectDir(identity.projectId, config, env);
  const existingManifest = readJsonSilent(paths.manifestPath);

  if (existingManifest && sourceMtimeMs <= (Number(existingManifest.sourceMtimeMs) || 0)) {
    return { synced: false, reason: 'up_to_date' };
  }

  const result = syncToMirror(resolvedRoot, store, {
    ...options,
    config,
    allowEmptyOverwrite: false,
  });
  return { synced: Boolean(result && result.ok && !result.skipped), result };
}

/**
 * 미러 스냅샷을 SHA-256 검증과 함께 로드하며, 손상 시 history/ 최신 정상본으로 자동 폴백한다.
 */
function loadMirrorSnapshot(projectId, options = {}) {
  const paths = getMirrorProjectDir(projectId, options.config || null, options.env || process.env);
  if (!fs.existsSync(paths.mirrorDir)) {
    throw new Error(`Shadow mirror not found for projectId: ${projectId}`);
  }

  const manifest = readJsonSilent(paths.manifestPath);
  if (options.historyFile) {
    const rawName = String(options.historyFile).trim();
    if (!rawName || rawName.includes('/') || rawName.includes('\\') || rawName.includes('..')) {
      throw new Error(`Invalid mirror history filename: ${options.historyFile}`);
    }
    const histPath = path.resolve(paths.historyDir, rawName);
    if (!isPathInsideDir(paths.historyDir, histPath) || !fs.existsSync(histPath)) {
      throw new Error(`Mirror history file not found: ${rawName}`);
    }
    const check = readValidatedSnapshotFile(histPath);
    if (!check.valid) {
      throw new Error(`Corrupted mirror history snapshot (${rawName}): ${check.error}`);
    }
    return {
      projectId: paths.mirrorDir ? path.basename(paths.mirrorDir) : projectId,
      mirrorDir: paths.mirrorDir,
      snapshot: check.data,
      manifest,
      counts: computeRecordCounts(check.data),
      recoveredFromHistory: true,
      recoveredFromFile: rawName,
    };
  }

  const primaryCheck = readValidatedSnapshotFile(paths.snapshotPath);
  if (primaryCheck.valid) {
    return {
      projectId: path.basename(paths.mirrorDir),
      mirrorDir: paths.mirrorDir,
      snapshot: primaryCheck.data,
      manifest,
      counts: computeRecordCounts(primaryCheck.data),
      recoveredFromHistory: false,
      recoveredFromFile: null,
    };
  }

  const historyFiles = listHistoryFiles(paths.mirrorDir);
  for (const hist of historyFiles) {
    const histCheck = readValidatedSnapshotFile(hist.fullPath);
    if (histCheck.valid) {
      return {
        projectId: path.basename(paths.mirrorDir),
        mirrorDir: paths.mirrorDir,
        snapshot: histCheck.data,
        manifest,
        counts: computeRecordCounts(histCheck.data),
        recoveredFromHistory: true,
        recoveredFromFile: hist.name,
      };
    }
  }

  throw new Error(
    `Shadow mirror snapshot is missing or corrupted for "${projectId}": ${primaryCheck.error || 'unknown error'}`
  );
}

/**
 * ~/.acm/mirrors/ 하위의 모든 프로젝트 미러 목록과 상태를 조회한다.
 */
function listAllMirrors(options = {}) {
  const baseDir = resolveMirrorBaseDir(options.config || null, options.env || process.env);
  if (!fs.existsSync(baseDir)) {
    return [];
  }

  let entries = [];
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch (_) {
    return [];
  }

  const items = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidProjectId(entry.name)) continue;
    const projectId = entry.name;
    const mirrorDir = path.join(baseDir, projectId);
    const snapshotPath = path.join(mirrorDir, SNAPSHOT_FILENAME);
    const manifestPath = path.join(mirrorDir, MANIFEST_FILENAME);

    const manifest = readJsonSilent(manifestPath);
    const snapCheck = readValidatedSnapshotFile(snapshotPath);
    const historyFiles = listHistoryFiles(mirrorDir);
    let healthy = snapCheck.valid;
    if (!healthy && historyFiles.length > 0) {
      healthy = historyFiles.some((h) => readValidatedSnapshotFile(h.fullPath).valid);
    }

    if (!manifest && !snapCheck.valid && historyFiles.length === 0) {
      continue;
    }

    const counts =
      (manifest && manifest.counts) ||
      (snapCheck.valid ? computeRecordCounts(snapCheck.data) : { tasks: 0, patterns: 0, adrs: 0, total: 0 });
    const projectPath = (manifest && manifest.projectPath) || null;
    const pathExists = Boolean(projectPath && fs.existsSync(projectPath));
    let sizeBytes = 0;
    try {
      if (fs.existsSync(snapshotPath)) sizeBytes += fs.statSync(snapshotPath).size;
      if (fs.existsSync(manifestPath)) sizeBytes += fs.statSync(manifestPath).size;
      for (const h of historyFiles) sizeBytes += h.sizeBytes;
    } catch (_) {}

    const updatedAt =
      (manifest && manifest.updatedAt) ||
      (snapCheck.valid && snapCheck.data && snapCheck.data.exportedAt) ||
      '';

    items.push({
      projectId,
      projectName: (manifest && manifest.projectName) || projectId,
      projectPath,
      normalizedPathKey: (manifest && manifest.normalizedPathKey) || (projectPath ? normalizePathKey(projectPath) : null),
      normalizedRemote: (manifest && manifest.normalizedRemote) || null,
      identitySource: (manifest && manifest.identitySource) || null,
      storageProvider:
        (manifest && manifest.storageProvider) ||
        (snapCheck.valid && snapCheck.data && snapCheck.data.storageProvider) ||
        'sqlite',
      language: (manifest && manifest.language) || null,
      scrubbed: Boolean(
        manifest && manifest.scrubbed !== undefined
          ? manifest.scrubbed
          : snapCheck.valid && snapCheck.data && snapCheck.data.scrubbed
      ),
      redactedCount: Number(manifest && manifest.redactedCount) || 0,
      sourceMtimeMs: Number(manifest && manifest.sourceMtimeMs) || 0,
      counts,
      updatedAt,
      historyCount: historyFiles.length,
      sizeBytes,
      healthy,
      pathExists,
      mirrorDir,
    });
  }

  items.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return items;
}

/**
 * 대상 프로젝트와 일치하는 외부 섀도 미러를 3단계(projectId -> Git remote -> 정규화 경로)로 탐색한다.
 */
function findMatchingMirrors(targetDir, options = {}) {
  const resolvedTarget = path.resolve(targetDir || process.cwd());
  const config = options.config || null;
  const env = options.env || process.env;

  if (!options.allowTemp && !hasExplicitMirrorTarget(config, env) && isTempDirectoryPath(resolvedTarget)) {
    return [];
  }

  const allMirrors = listAllMirrors({ config, env });
  if (allMirrors.length === 0) return [];

  const identity = resolveMirrorProjectId(resolvedTarget, config);
  const matched = [];

  for (const m of allMirrors) {
    if (!m.healthy) continue;
    let matchScore = 0;
    let matchReason = null;
    if (m.projectId === identity.projectId) {
      matchScore = 100;
      matchReason = 'projectId';
    } else if (identity.normalizedRemote && m.normalizedRemote && m.normalizedRemote === identity.normalizedRemote) {
      matchScore = 90;
      matchReason = 'git-remote';
    } else if (m.normalizedPathKey && m.normalizedPathKey === identity.normalizedPathKey) {
      matchScore = 80;
      matchReason = 'path';
    }

    if (matchScore > 0) {
      const mtimeMs = m.updatedAt ? Date.parse(m.updatedAt) || 0 : 0;
      matched.push({
        ...m,
        source: 'mirror',
        name: `mirror:${m.projectId}`,
        format: 'mirror',
        createdAt: m.updatedAt,
        mtimeMs,
        matchScore,
        matchReason,
      });
    }
  }

  matched.sort((a, b) => {
    if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
  return matched;
}

/**
 * 현재 프로젝트의 섀도 미러 상태 및 이력 정보를 진단한다.
 */
function inspectMirrorStatus(rootDir, options = {}) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const config = options.config || loadConfig(resolvedRoot);
  const env = options.env || process.env;
  const identity = resolveMirrorProjectId(resolvedRoot, config);
  const baseDir = resolveMirrorBaseDir(config, env);
  const paths = getMirrorProjectDir(identity.projectId, config, env);

  const matchedMirrors = findMatchingMirrors(resolvedRoot, {
    config,
    env,
    allowTemp: options.allowTemp !== undefined ? options.allowTemp : true,
  });

  const exactExists = fs.existsSync(paths.mirrorDir) && (fs.existsSync(paths.snapshotPath) || fs.existsSync(paths.manifestPath));
  const targetMirror = exactExists
    ? {
        projectId: identity.projectId,
        mirrorDir: paths.mirrorDir,
      }
    : matchedMirrors[0]
      ? {
          projectId: matchedMirrors[0].projectId,
          mirrorDir: matchedMirrors[0].mirrorDir,
        }
      : null;

  if (!targetMirror) {
    return {
      config: config.mirror,
      baseDir,
      projectId: identity.projectId,
      identitySource: identity.source,
      mirrorDir: paths.mirrorDir,
      exists: false,
      healthy: false,
      manifest: null,
      history: [],
      matchedMirrors,
    };
  }

  const targetPaths = getMirrorProjectDir(targetMirror.projectId, config, env);
  const manifest = readJsonSilent(targetPaths.manifestPath);
  const snapCheck = readValidatedSnapshotFile(targetPaths.snapshotPath);
  const history = listHistoryFiles(targetPaths.mirrorDir);
  const healthy = snapCheck.valid || history.some((h) => readValidatedSnapshotFile(h.fullPath).valid);

  return {
    config: config.mirror,
    baseDir,
    projectId: targetMirror.projectId,
    identitySource: identity.source,
    mirrorDir: targetPaths.mirrorDir,
    exists: true,
    healthy,
    manifest:
      manifest ||
      (snapCheck.valid
        ? {
            projectId: targetMirror.projectId,
            storageProvider: snapCheck.data.storageProvider || 'sqlite',
            scrubbed: Boolean(snapCheck.data.scrubbed),
            redactedCount: Number(snapCheck.data.redactedCount) || 0,
            counts: computeRecordCounts(snapCheck.data),
            updatedAt: snapCheck.data.exportedAt || null,
            sha256: snapCheck.data.sha256 || null,
          }
        : null),
    history,
    matchedMirrors,
  };
}

/**
 * 외부 섀도 미러 스냅샷을 대상 프로젝트 저장소로 복원한다.
 */
function restoreFromMirror(targetDir, projectIdOrSpec = null, options = {}) {
  const resolvedTarget = path.resolve(targetDir || process.cwd());
  const config = options.config || loadConfig(resolvedTarget);
  const env = options.env || process.env;
  const strategy = String(options.strategy || 'merge').trim().toLowerCase();
  if (!['merge', 'skip', 'replace'].includes(strategy)) {
    throw new Error(`Invalid restore strategy: ${options.strategy}`);
  }

  let targetProjectId = null;
  if (typeof projectIdOrSpec === 'string' && projectIdOrSpec.trim()) {
    const cleaned = projectIdOrSpec.trim().replace(/^mirror:/i, '');
    if (!isValidProjectId(cleaned)) {
      throw new Error(`Invalid mirror projectId: "${projectIdOrSpec}"`);
    }
    targetProjectId = cleaned;
  } else {
    const matches = findMatchingMirrors(resolvedTarget, { config, env, allowTemp: true });
    if (matches.length === 0) {
      throw new Error(`No matching shadow mirror found for ${resolvedTarget}`);
    }
    targetProjectId = matches[0].projectId;
  }

  const loaded = loadMirrorSnapshot(targetProjectId, {
    config,
    env,
    historyFile: options.historyFile,
  });

  if (options.dryRun) {
    return {
      ok: true,
      dryRun: true,
      projectId: loaded.projectId,
      mirrorDir: loaded.mirrorDir,
      strategy,
      scrubbed: Boolean(loaded.snapshot.scrubbed),
      redactedCount: Number(loaded.snapshot.redactedCount) || 0,
      recoveredFromHistory: loaded.recoveredFromHistory,
      recoveredFromFile: loaded.recoveredFromFile,
      counts: loaded.counts,
      configSnapshot: loaded.snapshot.configSnapshot || null,
    };
  }

  let store = options.store || null;
  let ownStore = false;
  if (!store) {
    const { createMemoryStore } = require('./memory-store.cjs');
    store = createMemoryStore(resolvedTarget, {
      config,
      lang: options.lang,
      skipProjection: true,
      skipMirror: true,
    });
    ownStore = true;
  }

  let importCounts;
  try {
    importCounts = store.importSnapshot(loaded.snapshot, strategy, {
      lang: options.lang,
      skipMirror: true,
    });
    if (
      store.providerName === 'sqlite' &&
      config.storage &&
      config.storage.markdownProjection !== false
    ) {
      const { projectTasksToMarkdown } = require('./markdown-bridge.cjs');
      projectTasksToMarkdown(resolvedTarget, store, { lang: options.lang });
    }
  } finally {
    if (ownStore && store && typeof store.close === 'function') {
      store.close();
    }
  }

  return {
    ok: true,
    dryRun: false,
    projectId: loaded.projectId,
    mirrorDir: loaded.mirrorDir,
    strategy,
    scrubbed: Boolean(loaded.snapshot.scrubbed),
    redactedCount: Number(loaded.snapshot.redactedCount) || 0,
    recoveredFromHistory: loaded.recoveredFromHistory,
    recoveredFromFile: loaded.recoveredFromFile,
    counts: importCounts,
    configSnapshot: loaded.snapshot.configSnapshot || null,
  };
}

function measureDirSizeBytes(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) total += measureDirSizeBytes(full);
      else if (entry.isFile()) total += fs.statSync(full).size;
    }
  } catch (_) {}
  return total;
}

/**
 * 특정 프로젝트 또는 전체 섀도 미러를 안전하게 영구 삭제한다(Path Traversal 가드 포함).
 */
function purgeMirror(targetOrProjectId = null, options = {}) {
  const config = options.config || null;
  const env = options.env || process.env;
  const baseDir = resolveMirrorBaseDir(config, env);
  const dryRun = Boolean(options.dryRun);

  if (options.all) {
    if (!fs.existsSync(baseDir)) {
      return { ok: true, dryRun, all: true, purgedCount: 0, removedProjects: [], freedBytes: 0 };
    }
    const all = listAllMirrors({ config, env });
    let freedBytes = 0;
    const removedProjects = [];
    for (const item of all) {
      const paths = getMirrorProjectDir(item.projectId, config, env);
      if (!isPathInsideDir(baseDir, paths.mirrorDir)) continue;
      freedBytes += measureDirSizeBytes(paths.mirrorDir);
      if (!dryRun) {
        fs.rmSync(paths.mirrorDir, { recursive: true, force: true });
      }
      removedProjects.push(item.projectId);
    }
    return {
      ok: true,
      dryRun,
      all: true,
      purgedCount: removedProjects.length,
      removedProjects,
      freedBytes,
    };
  }

  let projectId = null;
  if (typeof targetOrProjectId === 'string' && targetOrProjectId.trim()) {
    const candidate = targetOrProjectId.trim().replace(/^mirror:/i, '');
    if (isValidProjectId(candidate)) {
      const candPaths = getMirrorProjectDir(candidate, config, env);
      if (fs.existsSync(candPaths.mirrorDir)) {
        projectId = candidate;
      }
    }
    if (!projectId) {
      const asPath = path.resolve(targetOrProjectId.trim());
      if (fs.existsSync(asPath) || path.isAbsolute(targetOrProjectId) || targetOrProjectId === '.') {
        const effCfg = config || loadConfig(asPath);
        const matches = findMatchingMirrors(asPath, { config: effCfg, env, allowTemp: true });
        if (matches.length > 0) {
          projectId = matches[0].projectId;
        } else {
          projectId = resolveMirrorProjectId(asPath, effCfg).projectId;
        }
      } else {
        // 존재하지 않는 ID라도 Path Traversal 검증을 거친 projectId로 처리
        getMirrorProjectDir(candidate, config, env);
        projectId = candidate;
      }
    }
  } else {
    const resolvedCwd = path.resolve(process.cwd());
    const effCfg = config || loadConfig(resolvedCwd);
    const matches = findMatchingMirrors(resolvedCwd, { config: effCfg, env, allowTemp: true });
    projectId =
      matches.length > 0 ? matches[0].projectId : resolveMirrorProjectId(resolvedCwd, effCfg).projectId;
  }

  const paths = getMirrorProjectDir(projectId, config, env);
  if (!fs.existsSync(paths.mirrorDir)) {
    return {
      ok: true,
      dryRun,
      purged: false,
      projectId,
      mirrorDir: paths.mirrorDir,
      freedBytes: 0,
    };
  }

  const freedBytes = measureDirSizeBytes(paths.mirrorDir);
  if (!dryRun) {
    fs.rmSync(paths.mirrorDir, { recursive: true, force: true });
  }

  return {
    ok: true,
    dryRun,
    purged: true,
    projectId,
    mirrorDir: paths.mirrorDir,
    freedBytes,
  };
}

/**
 * 프로젝트별 결정적 외부 SQLite DB 경로(~/.acm/projects/<projectId>/memory.db)를 산출한다.
 */
function resolveDefaultExternalDbPath(rootDir, config = null, env = process.env) {
  const identity = resolveMirrorProjectId(rootDir, config);
  const baseDir = resolveExternalDbBaseDir(env);
  return {
    projectId: identity.projectId,
    identitySource: identity.source,
    dbPath: path.join(baseDir, identity.projectId, 'memory.db'),
  };
}

/**
 * ~/.acm/mirrors/ 하위를 단일 패스로 순회하며 유효한 미러 스냅샷과 메타데이터를 반환한다.
 * 기본 snapshot.json 손상 시 history/ 최신 정상본으로 자동 폴백한다.
 */
function iterateMirrorSnapshots(options = {}) {
  const baseDir = resolveMirrorBaseDir(options.config || null, options.env || process.env);
  if (!fs.existsSync(baseDir)) {
    return { baseDir, mirrors: [], skippedCount: 0 };
  }

  let entries = [];
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch (_) {
    return { baseDir, mirrors: [], skippedCount: 0 };
  }

  const mirrors = [];
  let skippedCount = 0;

  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidProjectId(entry.name)) continue;
    const projectId = entry.name;
    const mirrorDir = path.join(baseDir, projectId);
    const snapshotPath = path.join(mirrorDir, SNAPSHOT_FILENAME);
    const manifestPath = path.join(mirrorDir, MANIFEST_FILENAME);

    const manifest = readJsonSilent(manifestPath);
    const primaryCheck = readValidatedSnapshotFile(snapshotPath);
    let snapshot = primaryCheck.valid ? primaryCheck.data : null;
    let recoveredFromHistory = false;

    if (!snapshot) {
      const historyFiles = listHistoryFiles(mirrorDir);
      for (const hist of historyFiles) {
        const histCheck = readValidatedSnapshotFile(hist.fullPath);
        if (histCheck.valid && histCheck.data) {
          snapshot = histCheck.data;
          recoveredFromHistory = true;
          break;
        }
      }
      if (!snapshot) {
        if (manifest || fs.existsSync(snapshotPath) || historyFiles.length > 0) {
          skippedCount += 1;
        }
        continue;
      }
    }

    const projectPath = (manifest && manifest.projectPath) || null;
    const normalizedPathKey =
      (manifest && manifest.normalizedPathKey) ||
      (projectPath ? normalizePathKey(projectPath) : null);
    const updatedAt =
      (manifest && manifest.updatedAt) ||
      (snapshot && snapshot.exportedAt) ||
      '';

    mirrors.push({
      projectId,
      projectName: (manifest && manifest.projectName) || projectId,
      projectPath,
      normalizedPathKey,
      normalizedRemote: (manifest && manifest.normalizedRemote) || null,
      storageProvider:
        (manifest && manifest.storageProvider) ||
        (snapshot && snapshot.storageProvider) ||
        'sqlite',
      updatedAt,
      scrubbed: Boolean(
        manifest && manifest.scrubbed !== undefined ? manifest.scrubbed : snapshot.scrubbed
      ),
      recoveredFromHistory,
      manifest,
      snapshot,
    });
  }

  mirrors.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return { baseDir, mirrors, skippedCount };
}

module.exports = {
  MIRROR_SCHEMA_VERSION,
  SNAPSHOT_FILENAME,
  MANIFEST_FILENAME,
  HISTORY_DIRNAME,
  normalizePathKey,
  isTempDirectoryPath,
  isPathInsideDir,
  hasExplicitMirrorTarget,
  shouldAutoMirror,
  resolveMirrorProjectId,
  getMirrorProjectDir,
  writeJsonAtomic,
  resolveDefaultExternalDbPath,
  iterateMirrorSnapshots,
  computeSnapshotChecksum,
  buildSafeConfigSnapshot,
  computeMarkdownSourceMtimeMs,
  computeRecordCounts,
  syncToMirror,
  syncShadowMirror: syncToMirror,
  syncMarkdownMirrorIfStale,
  loadMirrorSnapshot,
  listAllMirrors,
  findMatchingMirrors,
  inspectMirrorStatus,
  restoreFromMirror,
  purgeMirror,
};
