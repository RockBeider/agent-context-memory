/**
 * extensions/vscode/src/backend/index.cjs
 *
 * 하이브리드 백엔드 선택기: In-Process 우선, node:sqlite 미지원 시 Node Worker 폴백.
 */

const fs = require('fs');
const path = require('path');
const { createInProcessBackend } = require('./in-process.cjs');
const { createWorkerBackend, probeNode, MIN_NODE_VERSION } = require('./worker.cjs');

/**
 * 패키징된 런타임(dist/acm)을 우선 사용하고, 개발 중(빌드 전)에는 저장소의 scripts/acm으로 폴백한다.
 */
function resolveRuntimeDir(extensionDir) {
  const candidates = [
    path.join(extensionDir, 'dist', 'acm'),
    path.resolve(extensionDir, '..', '..', 'scripts', 'acm'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'mcp-server.cjs'))) return dir;
  }
  throw new Error(
    `ACM runtime not found (looked in: ${candidates.join(', ')}). Run "node extensions/vscode/scripts/build.cjs".`
  );
}

/**
 * 모든 워크스페이스가 Markdown 저장소를 쓰는지 확인한다 (이 경우 node:sqlite가 필요 없다).
 */
function allWorkspacesUseMarkdown(runtimeDir, workspaceFolders) {
  if (!workspaceFolders.length) return false;
  try {
    const { loadConfig } = require(path.join(runtimeDir, 'storage', 'config.cjs'));
    return workspaceFolders.every((dir) => {
      const cfg = loadConfig(dir);
      return Boolean(cfg && cfg.storage && cfg.storage.provider === 'markdown');
    });
  } catch (_) {
    return false;
  }
}

function hostSupportsSqlite(runtimeDir) {
  try {
    const { isNodeSqliteAvailable } = require(path.join(runtimeDir, 'storage', 'config.cjs'));
    return Boolean(isNodeSqliteAvailable());
  } catch (_) {
    return false;
  }
}

/**
 * 설정(acm.backend)과 런타임 능력에 따라 백엔드를 생성한다.
 * @returns {{ backend: object, info: object }}
 */
function selectBackend({
  extensionDir,
  mode = 'auto',
  nodePath = 'node',
  defaultRoot,
  getWorkspaceFolders,
  log = () => {},
}) {
  const runtimeDir = resolveRuntimeDir(extensionDir);
  const folders = getWorkspaceFolders();
  const sqliteInHost = hostSupportsSqlite(runtimeDir);
  const markdownOnly = allWorkspacesUseMarkdown(runtimeDir, folders);
  const info = {
    runtimeDir,
    requestedMode: mode,
    hostNodeVersion: process.versions.node,
    hostSqlite: sqliteInHost,
    markdownOnly,
    kind: null,
    workerNode: null,
    reason: '',
  };

  const makeInProcess = () => createInProcessBackend({ runtimeDir, defaultRoot, getWorkspaceFolders });
  const makeWorker = () => {
    const probe = probeNode(nodePath);
    info.workerNode = probe;
    if (!probe.ok) {
      throw new Error(
        `ACM worker needs Node.js >= ${MIN_NODE_VERSION.join('.')} (acm.nodePath="${nodePath}"): ${probe.reason}`
      );
    }
    return createWorkerBackend({ runtimeDir, defaultRoot, nodePath, getWorkspaceFolders, log });
  };

  let backend;
  if (mode === 'inProcess') {
    backend = makeInProcess();
    info.reason = 'forced by acm.backend';
  } else if (mode === 'worker') {
    backend = makeWorker();
    info.reason = 'forced by acm.backend';
  } else if (sqliteInHost || markdownOnly) {
    try {
      backend = makeInProcess();
      info.reason = sqliteInHost ? 'extension host provides node:sqlite' : 'all workspaces use Markdown storage';
    } catch (err) {
      log(`[backend] in-process init failed, falling back to worker: ${err.message}`);
      backend = makeWorker();
      info.reason = `in-process init failed: ${err.message}`;
    }
  } else {
    try {
      backend = makeWorker();
      info.reason = 'extension host lacks node:sqlite';
    } catch (err) {
      // 워커도 불가하면 In-Process로 남겨 Markdown 저장소나 오류 안내라도 제공한다.
      log(`[backend] worker unavailable, using in-process: ${err.message}`);
      backend = makeInProcess();
      info.reason = `worker unavailable (${err.message}); SQLite workspaces may fail to load`;
    }
  }
  info.kind = backend.kind;
  log(`[backend] selected ${backend.kind}: ${info.reason}`);
  return { backend, info };
}

module.exports = { selectBackend, resolveRuntimeDir };
