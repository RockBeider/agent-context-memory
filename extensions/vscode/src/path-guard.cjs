/**
 * extensions/vscode/src/path-guard.cjs
 *
 * 웹뷰에서 전달된 rootDir / relPath를 열린 워크스페이스 폴더 범위로 제한하는 경로 가드.
 * vscode 모듈에 의존하지 않으므로 Node 단독으로 테스트할 수 있다.
 */

const fs = require('fs');
const path = require('path');

function realpathSafe(p) {
  try {
    return fs.realpathSync.native(p);
  } catch (_) {
    return null;
  }
}

function normalizeForCompare(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * child가 parent와 같거나 그 하위 경로인지 판정한다.
 */
function isInside(parent, child) {
  if (!parent || !child) return false;
  const rel = path.relative(normalizeForCompare(parent), normalizeForCompare(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isPlainString(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !value.includes('\0');
}

/**
 * 워크스페이스 폴더 목록을 실제 경로(realpath)로 정규화한다.
 */
function normalizeWorkspaceFolders(workspaceFolders) {
  const out = [];
  for (const folder of Array.isArray(workspaceFolders) ? workspaceFolders : []) {
    if (!isPlainString(folder)) continue;
    const real = realpathSafe(path.resolve(folder));
    if (real && !out.some((f) => normalizeForCompare(f) === normalizeForCompare(real))) out.push(real);
  }
  return out;
}

/**
 * rootDir이 열린 워크스페이스 폴더(또는 그 하위)인지 검증한다. 미지정이면 첫 워크스페이스 폴더를 사용한다.
 * @returns {{ ok: true, rootDir: string } | { ok: false, reason: string }}
 */
function resolveAllowedRoot(rawRoot, workspaceFolders) {
  const folders = normalizeWorkspaceFolders(workspaceFolders);
  if (rawRoot === undefined || rawRoot === null || rawRoot === '') {
    return folders[0] ? { ok: true, rootDir: folders[0] } : { ok: false, reason: 'no_workspace' };
  }
  if (!isPlainString(rawRoot)) return { ok: false, reason: 'invalid_path' };
  const real = realpathSafe(path.resolve(rawRoot));
  if (!real) return { ok: false, reason: 'not_found' };
  if (!folders.some((f) => isInside(f, real))) return { ok: false, reason: 'outside_workspace' };
  return { ok: true, rootDir: real };
}

/**
 * rootDir 기준 상대 경로(relPath)를 검증한다. 절대 경로·상위 이동(..)·심볼릭 링크 탈출을 거부한다.
 * @returns {{ ok: true, filePath: string, isDirectory: boolean } | { ok: false, reason: string }}
 */
function resolveWorkspaceFile(rootDir, relPath) {
  if (!isPlainString(rootDir) || !isPlainString(relPath)) return { ok: false, reason: 'invalid_path' };
  const trimmed = relPath.trim();
  if (path.isAbsolute(trimmed) || /^[A-Za-z]:/.test(trimmed) || /^[\\/]{2}/.test(trimmed)) {
    return { ok: false, reason: 'absolute_path' };
  }
  if (trimmed.split(/[\\/]+/).includes('..')) return { ok: false, reason: 'traversal' };
  const realRoot = realpathSafe(rootDir);
  if (!realRoot) return { ok: false, reason: 'not_found' };
  const target = path.resolve(realRoot, trimmed);
  if (!isInside(realRoot, target)) return { ok: false, reason: 'traversal' };
  const real = realpathSafe(target);
  if (!real) return { ok: false, reason: 'not_found' };
  if (!isInside(realRoot, real)) return { ok: false, reason: 'symlink_escape' };
  let isDirectory = false;
  try {
    isDirectory = fs.statSync(real).isDirectory();
  } catch (_) {
    return { ok: false, reason: 'not_found' };
  }
  return { ok: true, filePath: real, isDirectory };
}

/**
 * 경로 목록 중 열린 워크스페이스 폴더 범위에 있는 항목만 남긴다.
 */
function isWithinWorkspaces(candidate, workspaceFolders) {
  if (!isPlainString(candidate)) return false;
  const real = realpathSafe(path.resolve(candidate)) || path.resolve(candidate);
  return normalizeWorkspaceFolders(workspaceFolders).some((f) => isInside(f, real));
}

module.exports = {
  isInside,
  normalizeWorkspaceFolders,
  resolveAllowedRoot,
  resolveWorkspaceFile,
  isWithinWorkspaces,
};
