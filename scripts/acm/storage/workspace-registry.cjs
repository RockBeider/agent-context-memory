/**
 * scripts/acm/storage/workspace-registry.cjs
 *
 * 프로젝트 외부(~/.acm/workspaces.json, ACM_HOME 지원)에 최근 사용한 ACM 워크스페이스 목록을
 * 영속 저장·조회·정리한다. 전역 IDE 플러그인(cwd가 플러그인 폴더로 고정되고 roots/list가 없는 환경)에서
 * 마지막 활성 프로젝트 설정을 자동 복원하기 위한 경량 레지스트리.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { getAcmHomeDir, writeJsonAtomicSecure } = require('../cloud/credentials.cjs');

const MAX_REGISTERED_WORKSPACES = 30;
const WRITE_THROTTLE_MS = 30000;

const IDE_INTERNAL_PATH_PATTERNS = [
  /(^|\/)\.gemini\/config\/plugins(\/|$)/,
  /(^|\/)\.gemini\/antigravity(\/|$)/,
  /(^|\/)\.codeium\/windsurf(\/|$)/,
  /(^|\/)\.claude\/plugins(\/|$)/,
  /(^|\/)\.cursor\/extensions(\/|$)/,
  /(^|\/)\.vscode\/extensions(\/|$)/,
];

const recentWriteTimestamps = new Map();

function normalizeWorkspaceKey(dirPath) {
  const resolved = path.resolve(dirPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Checks whether a directory contains ACM initialization markers.
 */
function isAcmWorkspace(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return false;
  try {
    const resolved = path.resolve(dirPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return false;
    const markers = [
      path.join(resolved, '.agents', 'acm', 'config.json'),
      path.join(resolved, '.agents', 'acm', 'ACM_GOVERNANCE.md'),
      path.join(resolved, '.agents', 'acm', 'local', 'memory.db'),
      path.join(resolved, '.agents', 'acm', 'meta.json'),
      path.join(resolved, '.agents', 'acm', 'task', 'task.md'),
      path.join(resolved, '.agents', 'MEMORY_GOVERNANCE.md'),
      path.join(resolved, '.agents', 'task', 'task.md'),
    ];
    return markers.some((m) => fs.existsSync(m));
  } catch (_) {
    return false;
  }
}

/**
 * Checks whether a directory is an IDE plugin/extension or internal config directory.
 */
function isIdeInternalOrPluginDir(dirPath) {
  if (!dirPath || typeof dirPath !== 'string' || !dirPath.trim()) return false;
  try {
    const resolved = path.resolve(dirPath.trim());
    const norm = resolved.replace(/\\/g, '/').toLowerCase();
    if (IDE_INTERNAL_PATH_PATTERNS.some((re) => re.test(norm))) {
      return true;
    }
    if (
      fs.existsSync(path.join(resolved, 'plugin.json')) &&
      fs.existsSync(path.join(resolved, 'mcp_config.json'))
    ) {
      return true;
    }
    return false;
  } catch (_) {
    return false;
  }
}

function getWorkspaceRegistryPath(env = process.env) {
  return path.join(getAcmHomeDir(env), 'workspaces.json');
}

function isTempDirectoryPath(dirPath) {
  try {
    const tmpRoot = path.resolve(os.tmpdir());
    const target = path.resolve(dirPath);
    const tmpKey = normalizeWorkspaceKey(tmpRoot);
    const targetKey = normalizeWorkspaceKey(target);
    if (targetKey === tmpKey) return true;
    const prefix = tmpKey.endsWith(path.sep) ? tmpKey : tmpKey + path.sep;
    return targetKey.startsWith(prefix);
  } catch (_) {
    return false;
  }
}

function parseRegistryEntries(rawEntries) {
  if (!Array.isArray(rawEntries)) return { entries: [], pruned: false };
  const seen = new Set();
  const entries = [];
  let pruned = false;

  for (const raw of rawEntries) {
    const rawPath =
      typeof raw === 'string'
        ? raw
        : raw && typeof raw === 'object' && typeof raw.path === 'string'
          ? raw.path
          : '';
    if (!rawPath || !rawPath.trim()) {
      pruned = true;
      continue;
    }

    let resolved;
    try {
      resolved = path.resolve(rawPath.trim());
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        pruned = true;
        continue;
      }
    } catch (_) {
      pruned = true;
      continue;
    }

    const initialized = isAcmWorkspace(resolved);
    if (isIdeInternalOrPluginDir(resolved) && !initialized) {
      pruned = true;
      continue;
    }

    const key = normalizeWorkspaceKey(resolved);
    if (seen.has(key)) {
      pruned = true;
      continue;
    }
    seen.add(key);

    const lastUsedAt =
      raw && typeof raw === 'object' && typeof raw.lastUsedAt === 'string' && raw.lastUsedAt.trim()
        ? raw.lastUsedAt.trim()
        : '';

    entries.push({
      path: resolved,
      name:
        raw && typeof raw === 'object' && typeof raw.name === 'string' && raw.name.trim()
          ? raw.name.trim()
          : path.basename(resolved) || resolved,
      lastUsedAt,
    });
  }

  entries.sort((a, b) => String(b.lastUsedAt || '').localeCompare(String(a.lastUsedAt || '')));
  if (entries.length > MAX_REGISTERED_WORKSPACES) {
    entries.length = MAX_REGISTERED_WORKSPACES;
    pruned = true;
  }

  return { entries, pruned };
}

function readRawRegistry(registryPath) {
  try {
    if (!fs.existsSync(registryPath)) return [];
    const raw = fs.readFileSync(registryPath, 'utf-8');
    if (!raw || !raw.trim()) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.workspaces)) {
      return parsed.workspaces;
    }
  } catch (_) {
    // Ignore malformed or unreadable workspace registry silently
  }
  return [];
}

/**
 * Loads recently used ACM workspaces from ~/.acm/workspaces.json (latest first).
 * Missing/deleted directories and uninitialized IDE plugin paths are automatically pruned.
 */
function loadRegisteredWorkspaces(options = {}) {
  const env = options.env || process.env;
  const registryPath = getWorkspaceRegistryPath(env);
  const rawEntries = readRawRegistry(registryPath);
  const { entries, pruned } = parseRegistryEntries(rawEntries);

  if (pruned && options.prune !== false && fs.existsSync(registryPath)) {
    try {
      writeJsonAtomicSecure(registryPath, {
        version: 1,
        updatedAt: new Date().toISOString(),
        workspaces: entries,
      });
    } catch (_) {
      // Non-blocking best-effort prune
    }
  }

  if (options.detailed === true) {
    return entries;
  }
  return entries.map((entry) => entry.path);
}

/**
 * Persists a valid workspace directory to ~/.acm/workspaces.json (best-effort, non-blocking).
 */
function registerWorkspace(dirPath, options = {}) {
  const env = options.env || process.env;
  if (String(env.ACM_DISABLE_WORKSPACE_REGISTRY || '').trim() === '1') {
    return false;
  }
  if (!dirPath || typeof dirPath !== 'string' || !dirPath.trim()) {
    return false;
  }

  let resolved;
  try {
    resolved = path.resolve(dirPath.trim());
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return false;
    }
  } catch (_) {
    return false;
  }

  const initialized = isAcmWorkspace(resolved);
  if (isIdeInternalOrPluginDir(resolved) && !initialized) {
    return false;
  }
  if (options.requireInitialized !== false && !initialized) {
    return false;
  }

  const hasExplicitHome = Boolean(env && typeof env.ACM_HOME === 'string' && env.ACM_HOME.trim());
  if (!hasExplicitHome && !options.allowTemp && isTempDirectoryPath(resolved)) {
    return false;
  }

  const registryPath = getWorkspaceRegistryPath(env);
  const targetKey = normalizeWorkspaceKey(resolved);
  const throttleKey = `${normalizeWorkspaceKey(registryPath)}::${targetKey}`;
  const nowMs = Date.now();
  const prevMs = recentWriteTimestamps.get(throttleKey) || 0;
  if (options.force !== true && nowMs - prevMs < WRITE_THROTTLE_MS && fs.existsSync(registryPath)) {
    return true;
  }

  try {
    const rawEntries = readRawRegistry(registryPath);
    const { entries } = parseRegistryEntries(rawEntries);
    const filtered = entries.filter((entry) => normalizeWorkspaceKey(entry.path) !== targetKey);
    const nextEntries = [
      {
        path: resolved,
        name: path.basename(resolved) || resolved,
        lastUsedAt: new Date(nowMs).toISOString(),
      },
      ...filtered,
    ].slice(0, MAX_REGISTERED_WORKSPACES);

    writeJsonAtomicSecure(registryPath, {
      version: 1,
      updatedAt: new Date(nowMs).toISOString(),
      workspaces: nextEntries,
    });
    recentWriteTimestamps.set(throttleKey, nowMs);
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = {
  MAX_REGISTERED_WORKSPACES,
  getWorkspaceRegistryPath,
  normalizeWorkspaceKey,
  isAcmWorkspace,
  isIdeInternalOrPluginDir,
  loadRegisteredWorkspaces,
  registerWorkspace,
};
