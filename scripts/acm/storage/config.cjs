/**
 * scripts/acm/storage/config.cjs
 *
 * Loads and saves Agent Context Memory (ACM) storage and sync configuration (.agents/acm/config.json).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { normalizeLanguage, t } = require('../i18n.cjs');
const { getAcmHomeDir } = require('../cloud/credentials.cjs');

const RETENTION_KEYS = [
  'doneTaskFtsDays',
  'doneTaskProjectionLimit',
  'syncLogMaxRows',
  'stalePatternDays',
  'tombstoneRetentionDays',
];

const MIN_VIEWER_REFRESH_SEC = 5;
const MAX_VIEWER_REFRESH_SEC = 300;
const DEFAULT_VIEWER_REFRESH_SEC = 15;
// 뷰어 목록의 초기 표시 건수(listInitialSize)와 더보기 1회당 추가 건수(listPageSize) 허용 범위.
const MIN_VIEWER_LIST_SIZE = 10;
const MAX_VIEWER_LIST_SIZE = 1000;
const DEFAULT_VIEWER_LIST_SIZE = 100;
const VIEWER_LIST_SIZE_KEYS = ['listInitialSize', 'listPageSize'];

const MIN_MIRROR_MAX_HISTORY = 1;
const MAX_MIRROR_MAX_HISTORY = 20;
const DEFAULT_MIRROR_MAX_HISTORY = 3;

const DEFAULT_CONFIG = {
  version: 1,
  storage: {
    provider: 'sqlite',
    dbPath: '.agents/acm/local/memory.db',
    markdownProjection: false,
  },
  retention: {
    doneTaskFtsDays: 90,
    doneTaskProjectionLimit: 50,
    syncLogMaxRows: 100,
    stalePatternDays: 180,
    tombstoneRetentionDays: 90,
  },
  sync: {
    mode: 'git-orphan',
    branch: 'acm-memory',
    remote: 'origin',
    autoScrub: true,
    shareCompletedTasks: true,
  },
  online: {
    provider: null,
    projectId: null,
    autoScrub: true,
    includeCustomConfig: false,
    customConfigPaths: [],
    githubVault: {
      repo: null,
      branch: 'main',
    },
    localFolder: {
      path: null,
    },
    googleDrive: {
      account: null,
    },
  },
  viewer: {
    autoRefreshIntervalSec: DEFAULT_VIEWER_REFRESH_SEC,
    listInitialSize: DEFAULT_VIEWER_LIST_SIZE,
    listPageSize: DEFAULT_VIEWER_LIST_SIZE,
  },
  mirror: {
    enabled: true,
    dir: null,
    autoScrub: false,
    maxHistory: 3,
  },
};

const SENSITIVE_ONLINE_KEYS = new Set([
  'token',
  'accesstoken',
  'refreshtoken',
  'refresh_token',
  'access_token',
  'idtoken',
  'id_token',
  'password',
  'secret',
  'clientsecret',
  'client_secret',
  'credentials',
  'apikey',
  'pat',
]);

function stripSensitiveOnlineFields(obj) {
  if (!isPlainObject(obj)) return {};
  const cleaned = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE_ONLINE_KEYS.has(String(k).toLowerCase())) {
      continue;
    }
    if (isPlainObject(v)) {
      cleaned[k] = stripSensitiveOnlineFields(v);
    } else if (v !== undefined) {
      cleaned[k] = clonePlain(v);
    }
  }
  return cleaned;
}

/**
 * Normalizes the online sync configuration object and strips accidental secret fields.
 */
function normalizeOnlineConfig(rawOnline) {
  const src = stripSensitiveOnlineFields(isPlainObject(rawOnline) ? rawOnline : {});
  const rawProvider = typeof src.provider === 'string' ? src.provider.trim().toLowerCase() : '';
  const rawProjectId = typeof src.projectId === 'string' ? src.projectId.trim() : '';
  const rawPaths = Array.isArray(src.customConfigPaths) ? src.customConfigPaths : [];
  const customConfigPaths = Array.from(
    new Set(
      rawPaths
        .map((p) => String(p || '').trim().replace(/\\/g, '/').replace(/^\.\//, ''))
        .filter(Boolean)
    )
  );

  const gvSrc = isPlainObject(src.githubVault) ? src.githubVault : {};
  const gvRepo = typeof gvSrc.repo === 'string' && gvSrc.repo.trim() ? gvSrc.repo.trim() : null;
  const gvBranch =
    typeof gvSrc.branch === 'string' && gvSrc.branch.trim() ? gvSrc.branch.trim() : 'main';

  const lfSrc = isPlainObject(src.localFolder) ? src.localFolder : {};
  const lfPath = typeof lfSrc.path === 'string' && lfSrc.path.trim() ? lfSrc.path.trim() : null;

  const gdSrc = isPlainObject(src.googleDrive) ? src.googleDrive : {};
  const gdAccount =
    typeof gdSrc.account === 'string' && gdSrc.account.trim() ? gdSrc.account.trim() : null;

  const normalized = {
    ...src,
    provider: rawProvider || null,
    projectId: rawProjectId || null,
    autoScrub: src.autoScrub !== false,
    includeCustomConfig: Boolean(src.includeCustomConfig),
    customConfigPaths,
    githubVault: {
      repo: gvRepo,
      branch: gvBranch,
    },
    localFolder: {
      path: lfPath,
    },
    googleDrive: {
      account: gdAccount,
    },
  };
  return normalized;
}

/**
 * Validates a retention policy integer value (must be an integer >= -1).
 */
function validateRetentionValue(key, rawValue) {
  if (!RETENTION_KEYS.includes(key)) {
    return { valid: false, value: null, error: `Unknown retention key: ${key}` };
  }
  if (rawValue === null || rawValue === undefined || typeof rawValue === 'boolean') {
    return { valid: false, value: null, error: `Invalid integer value for ${key}` };
  }
  const str = typeof rawValue === 'string' ? rawValue.trim() : String(rawValue);
  if (!/^-?[0-9]+$/.test(str)) {
    return { valid: false, value: null, error: `Invalid integer value for ${key}: ${rawValue}` };
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num < -1) {
    return { valid: false, value: null, error: `${key} must be an integer >= -1` };
  }
  return { valid: true, value: num, error: null };
}

/**
 * Normalizes a retention config object, falling back to DEFAULT_CONFIG.retention for missing or invalid fields.
 */
function normalizeRetentionConfig(rawRetention) {
  const src = isPlainObject(rawRetention) ? rawRetention : {};
  const normalized = {};
  for (const key of RETENTION_KEYS) {
    const check = validateRetentionValue(key, src[key]);
    normalized[key] = check.valid ? check.value : DEFAULT_CONFIG.retention[key];
  }
  return normalized;
}

/**
 * Validates the viewer auto-refresh polling interval in seconds (integer in [5, 300]).
 */
function validateViewerRefreshIntervalSec(rawValue) {
  if (rawValue === null || rawValue === undefined || typeof rawValue === 'boolean') {
    return { valid: false, value: null, error: 'Invalid integer value for viewer.autoRefreshIntervalSec' };
  }
  const str = typeof rawValue === 'string' ? rawValue.trim() : String(rawValue);
  if (!/^[0-9]+$/.test(str)) {
    return {
      valid: false,
      value: null,
      error: `Invalid integer value for viewer.autoRefreshIntervalSec: ${rawValue}`,
    };
  }
  const num = Number(str);
  if (
    !Number.isSafeInteger(num) ||
    num < MIN_VIEWER_REFRESH_SEC ||
    num > MAX_VIEWER_REFRESH_SEC
  ) {
    return {
      valid: false,
      value: null,
      error: `viewer.autoRefreshIntervalSec must be an integer between ${MIN_VIEWER_REFRESH_SEC} and ${MAX_VIEWER_REFRESH_SEC}`,
    };
  }
  return { valid: true, value: num, error: null };
}

/**
 * Validates a viewer list size (`viewer.listInitialSize` / `viewer.listPageSize`, integer in [10, 1000]).
 */
function validateViewerListSize(key, rawValue) {
  const name = `viewer.${key}`;
  if (!VIEWER_LIST_SIZE_KEYS.includes(key)) {
    return { valid: false, value: null, error: `Unknown viewer list size key: ${name}` };
  }
  if (rawValue === null || rawValue === undefined || typeof rawValue === 'boolean') {
    return { valid: false, value: null, error: `Invalid integer value for ${name}` };
  }
  const str = typeof rawValue === 'string' ? rawValue.trim() : String(rawValue);
  if (!/^[0-9]+$/.test(str)) {
    return { valid: false, value: null, error: `Invalid integer value for ${name}: ${rawValue}` };
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num < MIN_VIEWER_LIST_SIZE || num > MAX_VIEWER_LIST_SIZE) {
    return {
      valid: false,
      value: null,
      error: `${name} must be an integer between ${MIN_VIEWER_LIST_SIZE} and ${MAX_VIEWER_LIST_SIZE}`,
    };
  }
  return { valid: true, value: num, error: null };
}

/**
 * Normalizes the viewer config object, falling back to defaults on missing/invalid fields.
 */
function normalizeViewerConfig(rawViewer) {
  const src = isPlainObject(rawViewer) ? rawViewer : {};
  const check = validateViewerRefreshIntervalSec(src.autoRefreshIntervalSec);
  const out = {
    autoRefreshIntervalSec: check.valid ? check.value : DEFAULT_VIEWER_REFRESH_SEC,
  };
  for (const key of VIEWER_LIST_SIZE_KEYS) {
    const sizeCheck = validateViewerListSize(key, src[key]);
    out[key] = sizeCheck.valid ? sizeCheck.value : DEFAULT_VIEWER_LIST_SIZE;
  }
  return out;
}

/**
 * 섀도 미러 이력 보관 개수(mirror.maxHistory: 1~20 범위 정수)를 검증한다.
 */
function validateMirrorMaxHistory(rawValue) {
  if (rawValue === null || rawValue === undefined || typeof rawValue === 'boolean') {
    return { valid: false, value: null, error: 'Invalid integer value for mirror.maxHistory' };
  }
  const str = typeof rawValue === 'string' ? rawValue.trim() : String(rawValue);
  if (!/^[0-9]+$/.test(str)) {
    return {
      valid: false,
      value: null,
      error: `Invalid integer value for mirror.maxHistory: ${rawValue}`,
    };
  }
  const num = Number(str);
  if (
    !Number.isSafeInteger(num) ||
    num < MIN_MIRROR_MAX_HISTORY ||
    num > MAX_MIRROR_MAX_HISTORY
  ) {
    return {
      valid: false,
      value: null,
      error: `mirror.maxHistory must be an integer between ${MIN_MIRROR_MAX_HISTORY} and ${MAX_MIRROR_MAX_HISTORY}`,
    };
  }
  return { valid: true, value: num, error: null };
}

/**
 * 섀도 미러 사용자 지정 디렉터리(mirror.dir) 값을 검증하고 기본값 키워드를 null로 정규화한다.
 */
function validateMirrorDir(rawValue) {
  if (rawValue === null || rawValue === undefined) {
    return { valid: true, value: null, error: null };
  }
  if (typeof rawValue !== 'string') {
    return { valid: false, value: null, error: 'mirror.dir must be a string path or null' };
  }
  if (rawValue.includes('\0')) {
    return { valid: false, value: null, error: 'mirror.dir must not contain NUL characters' };
  }
  const trimmed = rawValue.trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || lower === 'null' || lower === 'default' || lower === 'auto') {
    return { valid: true, value: null, error: null };
  }
  return { valid: true, value: trimmed, error: null };
}

/**
 * 선행 ~ 경로 표기를 현재 사용자 홈 디렉터리로 확장한다.
 */
function expandHomePath(rawPath) {
  const str = String(rawPath || '').trim();
  if (str === '~') {
    return os.homedir();
  }
  if (str.startsWith('~/') || str.startsWith('~\\')) {
    return path.join(os.homedir(), str.slice(2));
  }
  return path.resolve(str);
}

/**
 * 저장소 경로(~ 홈 확장 및 프로젝트 루트 기준 상대/절대 경로)를 해석한다.
 */
function resolveStoragePath(rootDir, rawPath) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const str = String(rawPath || '').trim();
  if (!str) {
    return path.resolve(resolvedRoot, DEFAULT_CONFIG.storage.dbPath);
  }
  if (str === '~' || str.startsWith('~/') || str.startsWith('~\\')) {
    return expandHomePath(str);
  }
  return path.resolve(resolvedRoot, str);
}

/**
 * 전역 공통 패턴 저장소 루트 디렉터리(~/.acm/global, ACM_HOME 지원)를 반환한다.
 */
function resolveGlobalStoreDir(env = process.env) {
  return path.join(getAcmHomeDir(env), 'global');
}

/**
 * 프로젝트 외부 SQLite DB 기본 디렉터리(~/.acm/projects, ACM_HOME 지원)를 반환한다.
 */
function resolveExternalDbBaseDir(env = process.env) {
  return path.join(getAcmHomeDir(env), 'projects');
}

/**
 * 지정된 DB 경로가 프로젝트 루트 외부에 위치하는지 판별한다.
 */
function isExternalDbPath(rootDir, dbPath) {
  if (!dbPath || typeof dbPath !== 'string' || !dbPath.trim()) return false;
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const resolvedDb = resolveStoragePath(resolvedRoot, dbPath);
  const rel = path.relative(resolvedRoot, resolvedDb);
  return Boolean(!rel || rel.startsWith('..') || path.isAbsolute(rel));
}

/**
 * storage.dbPath / --external-db 경로 문자열 유효성과 예약 키워드를 검증한다.
 */
function validateDbPath(rawValue) {
  if (typeof rawValue !== 'string') {
    return { valid: false, mode: null, value: null, error: 'storage.dbPath must be a non-empty string' };
  }
  if (rawValue.includes('\0')) {
    return { valid: false, mode: null, value: null, error: 'storage.dbPath must not contain NUL characters' };
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return { valid: false, mode: null, value: null, error: 'storage.dbPath cannot be empty' };
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'default' || lower === 'local') {
    return { valid: true, mode: 'default', value: DEFAULT_CONFIG.storage.dbPath, error: null };
  }
  if (lower === 'external' || lower === 'auto-external') {
    return { valid: true, mode: 'external', value: null, error: null };
  }
  const normalizedSlashes = trimmed.replace(/\\/g, '/');
  if (/(^|\/)\.git(\/|$)/i.test(normalizedSlashes)) {
    return { valid: false, mode: null, value: null, error: 'storage.dbPath must not point inside .git/' };
  }
  return { valid: true, mode: 'custom', value: trimmed, error: null };
}

/**
 * 섀도 미러 루트 디렉터리(config.mirror.dir 우선, 미지정 시 ~/.acm/mirrors)를 해석한다.
 */
function resolveMirrorBaseDir(config = null, env = process.env) {
  const rawDir = config && config.mirror ? config.mirror.dir : null;
  if (typeof rawDir === 'string' && rawDir.trim()) {
    return expandHomePath(rawDir.trim());
  }
  return path.join(getAcmHomeDir(env), 'mirrors');
}

/**
 * Normalizes the shadow mirror configuration object (~/.acm/mirrors/<projectId>/).
 */
function normalizeMirrorConfig(rawMirror) {
  const src = isPlainObject(rawMirror) ? rawMirror : {};
  const enabled = typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_CONFIG.mirror.enabled;
  const dirCheck = validateMirrorDir(src.dir);
  const autoScrub = typeof src.autoScrub === 'boolean' ? src.autoScrub : DEFAULT_CONFIG.mirror.autoScrub;
  const historyCheck = validateMirrorMaxHistory(src.maxHistory);
  return {
    enabled,
    dir: dirCheck.valid ? dirCheck.value : null,
    autoScrub,
    maxHistory: historyCheck.valid ? historyCheck.value : DEFAULT_MIRROR_MAX_HISTORY,
  };
}

const SQLITE_WARNING_FILTER_INSTALLED = Symbol.for('acm.sqliteWarningFilterInstalled');

/**
 * Node.js 22 내장 SQLite 실험적 기능 경고(ExperimentalWarning)인지 판별한다.
 */
function isSqliteExperimentalWarning(warning, optionsOrType) {
  const message =
    typeof warning === 'string'
      ? warning
      : warning && typeof warning.message === 'string'
        ? warning.message
        : '';
  const typeOrName =
    typeof optionsOrType === 'string'
      ? optionsOrType
      : optionsOrType && (optionsOrType.type || optionsOrType.name)
        ? optionsOrType.type || optionsOrType.name
        : warning && warning.name
          ? warning.name
          : '';
  return typeOrName === 'ExperimentalWarning' && /SQLite is an experimental feature/i.test(message);
}

/**
 * 내장 node:sqlite 로드 시 발생하는 ExperimentalWarning만 선택적으로 억제한다.
 * 다른 경고(DeprecationWarning 등)는 기존 리스너로 그대로 전달한다.
 */
function suppressSqliteExperimentalWarning() {
  if (process[SQLITE_WARNING_FILTER_INSTALLED]) return;
  process[SQLITE_WARNING_FILTER_INSTALLED] = true;

  const existing = process.rawListeners('warning').slice();
  if (existing.length === 0) return;

  process.removeAllListeners('warning');
  for (const rawListener of existing) {
    const isOnce = typeof rawListener.listener === 'function';
    const targetFn = isOnce ? rawListener.listener : rawListener;
    const wrapped = function filteredWarningListener(warning, ...rest) {
      if (isSqliteExperimentalWarning(warning)) return;
      if (isOnce) {
        process.removeListener('warning', wrapped);
      }
      return targetFn.apply(this, [warning, ...rest]);
    };
    process.on('warning', wrapped);
  }
}

/**
 * SQLite 실험적 경고를 억제한 상태로 내장 node:sqlite 모듈을 로드한다.
 */
function loadNodeSqlite() {
  suppressSqliteExperimentalWarning();
  const originalEmitWarning = process.emitWarning;
  process.emitWarning = function filteredEmitWarning(warning, ...args) {
    if (isSqliteExperimentalWarning(warning, args[0])) {
      return;
    }
    return originalEmitWarning.apply(this, [warning, ...args]);
  };
  try {
    const sqlite = require('node:sqlite');
    if (sqlite && typeof sqlite.DatabaseSync === 'function') {
      return sqlite;
    }
    return null;
  } catch (_) {
    return null;
  } finally {
    process.emitWarning = originalEmitWarning;
  }
}

/**
 * Checks whether the current Node.js runtime provides built-in node:sqlite (DatabaseSync).
 */
function isNodeSqliteAvailable() {
  return Boolean(loadNodeSqlite());
}

/**
 * Returns the path to .agents/acm/config.json within the project root.
 */
function getConfigPath(rootDir) {
  return path.join(path.resolve(rootDir), '.agents', 'acm', 'config.json');
}

/**
 * Returns the legacy path to .agents/config.json within the project root.
 */
function getLegacyConfigPath(rootDir) {
  return path.join(path.resolve(rootDir), '.agents', 'config.json');
}

/**
 * Resolves the effective config.json path (namespaced .agents/acm/config.json first, then legacy .agents/config.json).
 */
function resolveConfigPath(rootDir) {
  const newPath = getConfigPath(rootDir);
  if (fs.existsSync(newPath)) return newPath;
  const legacyPath = getLegacyConfigPath(rootDir);
  if (fs.existsSync(legacyPath)) return legacyPath;
  return newPath;
}

/**
 * Returns the path to .agents/acm/meta.json within the project root.
 */
function getMetaPath(rootDir) {
  return path.join(path.resolve(rootDir), '.agents', 'acm', 'meta.json');
}

/**
 * Returns the legacy path to .agents/.acm-meta.json within the project root.
 */
function getLegacyMetaPath(rootDir) {
  return path.join(path.resolve(rootDir), '.agents', '.acm-meta.json');
}

/**
 * Resolves the effective metadata path (namespaced .agents/acm/meta.json first, then legacy .agents/.acm-meta.json).
 */
function resolveMetaPath(rootDir) {
  const newPath = getMetaPath(rootDir);
  if (fs.existsSync(newPath)) return newPath;
  const legacyPath = getLegacyMetaPath(rootDir);
  if (fs.existsSync(legacyPath)) return legacyPath;
  return newPath;
}

/**
 * Writes a text file atomically (temp file in the same directory + rename) so readers
 * never observe a half-written file.
 *
 * @param {string} filePath
 * @param {string} content
 */
function writeFileAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf-8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (_) {}
    throw err;
  }
}

/**
 * Validates a user-supplied language value ('en' | 'ko' and their aliases).
 *
 * @param {*} rawValue
 * @returns {{ valid: boolean, value: 'en'|'ko'|null }}
 */
function validateLanguageValue(rawValue) {
  const norm = normalizeLanguage(rawValue);
  return norm ? { valid: true, value: norm } : { valid: false, value: null };
}

/**
 * Shallow-patches selected top-level fields of an existing meta.json (namespaced or legacy)
 * while preserving every other field. Never creates meta.json when it does not exist.
 *
 * @param {string} rootDir
 * @param {object} patch
 * @returns {{ status: 'NOT_EXISTS'|'INVALID'|'UNCHANGED'|'UPDATED', path: string, changed: string[] }}
 */
function updateMetaFields(rootDir, patch = {}) {
  const metaPath = resolveMetaPath(rootDir);
  if (!fs.existsSync(metaPath)) {
    return { status: 'NOT_EXISTS', path: metaPath, changed: [] };
  }
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
  } catch (_) {
    return { status: 'INVALID', path: metaPath, changed: [] };
  }
  if (!isPlainObject(meta)) {
    return { status: 'INVALID', path: metaPath, changed: [] };
  }
  const changed = [];
  for (const [key, value] of Object.entries(patch || {})) {
    if (value === undefined) continue;
    if (meta[key] !== value) {
      meta[key] = value;
      changed.push(key);
    }
  }
  if (changed.length === 0) {
    return { status: 'UNCHANGED', path: metaPath, changed };
  }
  writeFileAtomic(metaPath, JSON.stringify(meta, null, 2) + '\n');
  return { status: 'UPDATED', path: metaPath, changed };
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function clonePlain(value) {
  if (Array.isArray(value)) return value.map(clonePlain);
  if (isPlainObject(value)) {
    const copy = {};
    for (const [k, v] of Object.entries(value)) {
      copy[k] = clonePlain(v);
    }
    return copy;
  }
  return value;
}

function deepMerge(base, override) {
  const result = clonePlain(base);
  if (!isPlainObject(override)) return result;

  for (const [key, val] of Object.entries(override)) {
    if (isPlainObject(val) && isPlainObject(result[key])) {
      result[key] = deepMerge(result[key], val);
    } else if (val !== undefined) {
      result[key] = clonePlain(val);
    }
  }
  return result;
}

/**
 * Loads the project's ACM configuration.
 * Legacy host projects without config.json automatically resolve to 'markdown'
 * when no local SQLite database exists, preserving 100% backward compatibility.
 *
 * @param {string} rootDir
 * @returns {object}
 */
function loadConfig(rootDir) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const newConfigPath = getConfigPath(resolvedRoot);
  const legacyConfigPath = getLegacyConfigPath(resolvedRoot);
  const configPath = resolveConfigPath(resolvedRoot);
  const isLegacyConfig = configPath === legacyConfigPath && fs.existsSync(legacyConfigPath);

  if (fs.existsSync(configPath)) {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    } catch (err) {
      throw new Error(t('storage.invalidConfigJson', { path: configPath, message: err.message }));
    }
    const merged = deepMerge(DEFAULT_CONFIG, parsed);
    merged.retention = normalizeRetentionConfig(merged.retention);
    merged.online = normalizeOnlineConfig(merged.online);
    merged.viewer = normalizeViewerConfig(merged.viewer);
    merged.mirror = normalizeMirrorConfig(merged.mirror);
    if (
      isLegacyConfig &&
      (!parsed || !parsed.storage || !parsed.storage.dbPath) &&
      !fs.existsSync(path.resolve(resolvedRoot, DEFAULT_CONFIG.storage.dbPath)) &&
      fs.existsSync(path.resolve(resolvedRoot, '.agents/local/memory.db'))
    ) {
      merged.storage.dbPath = '.agents/local/memory.db';
    }
    if (parsed && parsed.language !== undefined) {
      const normLang = normalizeLanguage(parsed.language);
      if (normLang) {
        merged.language = normLang;
      } else {
        delete merged.language;
      }
    }
    if (parsed && typeof parsed.author === 'string' && parsed.author.trim()) {
      merged.author = parsed.author.trim();
    } else {
      delete merged.author;
    }
    Object.defineProperty(merged, 'explicit', { value: true, enumerable: false });
    Object.defineProperty(merged, 'configPath', { value: configPath, enumerable: false });
    return merged;
  }

  const fallbackConfig = deepMerge(DEFAULT_CONFIG, {});
  const defaultDbFullPath = path.resolve(resolvedRoot, DEFAULT_CONFIG.storage.dbPath);
  const legacyDbRelPath = '.agents/local/memory.db';
  const legacyDbFullPath = path.resolve(resolvedRoot, legacyDbRelPath);
  if (fs.existsSync(defaultDbFullPath)) {
    // Namespaced SQLite DB exists
  } else if (fs.existsSync(legacyDbFullPath)) {
    fallbackConfig.storage.dbPath = legacyDbRelPath;
  } else {
    fallbackConfig.storage.provider = 'markdown';
  }
  Object.defineProperty(fallbackConfig, 'explicit', { value: false, enumerable: false });
  Object.defineProperty(fallbackConfig, 'configPath', { value: newConfigPath, enumerable: false });
  return fallbackConfig;
}

/**
 * Saves configuration to .agents/config.json.
 *
 * @param {string} rootDir
 * @param {object} config
 * @returns {object}
 */
function saveConfig(rootDir, config = {}) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const configPath = getConfigPath(resolvedRoot);
  const merged = deepMerge(DEFAULT_CONFIG, config);
  const sanitized = {
    version: merged.version,
    storage: {
      provider: merged.storage.provider,
      dbPath: merged.storage.dbPath,
      markdownProjection: Boolean(merged.storage.markdownProjection),
    },
    retention: normalizeRetentionConfig(merged.retention),
    sync: {
      mode: merged.sync.mode,
      branch: merged.sync.branch,
      remote: merged.sync.remote,
      autoScrub: Boolean(merged.sync.autoScrub),
      shareCompletedTasks: Boolean(merged.sync.shareCompletedTasks),
    },
    online: normalizeOnlineConfig(merged.online),
    viewer: normalizeViewerConfig(merged.viewer),
    mirror: normalizeMirrorConfig(merged.mirror),
  };

  const explicitLang = normalizeLanguage(config.language || merged.language);
  if (explicitLang) {
    sanitized.language = explicitLang;
  }

  const rawAuthor = config.author !== undefined ? config.author : merged.author;
  if (typeof rawAuthor === 'string' && rawAuthor.trim()) {
    sanitized.author = rawAuthor.trim();
  }

  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(sanitized, null, 2) + '\n', 'utf-8');
  Object.defineProperty(sanitized, 'explicit', { value: true, enumerable: false });
  Object.defineProperty(sanitized, 'configPath', { value: configPath, enumerable: false });
  return sanitized;
}

/**
 * Normalizes a storage provider identifier to 'sqlite' or 'markdown', or returns null if invalid.
 *
 * @param {string|null|undefined} raw
 * @returns {'sqlite'|'markdown'|null}
 */
function normalizeStorageProvider(raw) {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).trim().toLowerCase();
  if (!cleaned) return null;
  if (cleaned === 'sqlite' || cleaned === 'db' || cleaned === 'local-db' || cleaned === 'local') {
    return 'sqlite';
  }
  if (cleaned === 'markdown' || cleaned === 'md' || cleaned === 'legacy') {
    return 'markdown';
  }
  return null;
}

/**
 * Resolves the absolute path to the local SQLite database.
 */
function resolveDbPath(rootDir, config) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const cfg = config || loadConfig(resolvedRoot);
  const relOrAbs = (cfg.storage && cfg.storage.dbPath) || DEFAULT_CONFIG.storage.dbPath;
  return resolveStoragePath(resolvedRoot, relOrAbs);
}

/**
 * Resolves the optional author identifier from ACM_AUTHOR or config.json (never auto-reads git user.name).
 */
function resolveDefaultAuthor(config) {
  return String(process.env.ACM_AUTHOR || (config && config.author) || '').trim();
}

/**
 * 같은 폴더인지 비교할 때 쓰는 실제 경로. Windows의 fs.realpathSync는 입력한 대소문자(d:와 D:)를 그대로 돌려주므로
 * 디스크에 저장된 표기를 쓴다. 대소문자를 구분하는 폴더가 있어 소문자로 바꿔 비교하지 않는다.
 */
function realDir(dir) {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    // 실제 표기를 얻지 못하는 드라이브에서는 드라이브 문자만 맞춘다.
    return fs.realpathSync(dir).replace(/^[a-z]:/, (drive) => drive.toUpperCase());
  }
}

module.exports = {
  realDir,
  DEFAULT_CONFIG,
  RETENTION_KEYS,
  MIN_VIEWER_REFRESH_SEC,
  MAX_VIEWER_REFRESH_SEC,
  DEFAULT_VIEWER_REFRESH_SEC,
  MIN_VIEWER_LIST_SIZE,
  MAX_VIEWER_LIST_SIZE,
  DEFAULT_VIEWER_LIST_SIZE,
  VIEWER_LIST_SIZE_KEYS,
  MIN_MIRROR_MAX_HISTORY,
  MAX_MIRROR_MAX_HISTORY,
  DEFAULT_MIRROR_MAX_HISTORY,
  validateRetentionValue,
  normalizeRetentionConfig,
  validateViewerRefreshIntervalSec,
  validateViewerListSize,
  normalizeViewerConfig,
  validateMirrorMaxHistory,
  validateMirrorDir,
  expandHomePath,
  resolveStoragePath,
  resolveGlobalStoreDir,
  resolveExternalDbBaseDir,
  isExternalDbPath,
  validateDbPath,
  resolveMirrorBaseDir,
  normalizeMirrorConfig,
  normalizeOnlineConfig,
  suppressSqliteExperimentalWarning,
  loadNodeSqlite,
  isNodeSqliteAvailable,
  normalizeStorageProvider,
  getConfigPath,
  getLegacyConfigPath,
  resolveConfigPath,
  getMetaPath,
  getLegacyMetaPath,
  resolveMetaPath,
  writeFileAtomic,
  validateLanguageValue,
  updateMetaFields,
  loadConfig,
  saveConfig,
  resolveDbPath,
  resolveDefaultAuthor,
};
