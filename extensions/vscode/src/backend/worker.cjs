/**
 * extensions/vscode/src/backend/worker.cjs
 *
 * 시스템 Node.js(>= 22.13)로 ACM stdio MCP 서버(mcp-server.cjs)를 별도 프로세스로 실행하는 폴백 백엔드.
 * 확장 호스트(Electron) 런타임에 node:sqlite가 없을 때 사용한다.
 */

const path = require('path');
const readline = require('readline');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const MIN_NODE_VERSION = [22, 13, 0];
// probeNode는 확장 호스트에서 spawnSync로 실행되므로 블로킹 상한을 짧게 유지한다.
const DEFAULT_PROBE_TIMEOUT_MS = 5000;
const PROTOCOL_VERSION = '2025-06-18';
const MAX_RESTARTS_PER_WINDOW = 3;
const RESTART_WINDOW_MS = 60 * 1000;

function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * nodePath 실행 파일의 버전을 확인한다.
 * @param {string} nodePath
 * @param {object} [opts]
 * @param {number} [opts.timeoutMs] spawnSync 타임아웃(기본 5000ms). 부하가 큰 테스트 환경에서만 늘린다.
 * @returns {{ ok: boolean, version?: string, reason?: string }}
 */
function probeNode(nodePath, opts = {}) {
  const timeoutMs =
    Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_PROBE_TIMEOUT_MS;
  try {
    const res = spawnSync(nodePath, ['-p', 'process.versions.node'], {
      encoding: 'utf-8',
      timeout: timeoutMs,
      windowsHide: true,
    });
    if (res.error || res.status !== 0) {
      let reason = res.error ? res.error.message : `exit ${res.status}`;
      if (res.error && res.error.code === 'ETIMEDOUT') {
        reason = `timed out after ${timeoutMs}ms (${res.error.message})`;
      } else if (!res.error && res.signal) {
        reason = `killed by ${res.signal}`;
      }
      return { ok: false, reason };
    }
    const version = String(res.stdout || '').trim();
    const parts = version.split('.').map((n) => Number(n) || 0);
    if (compareVersions(parts, MIN_NODE_VERSION) < 0) {
      return { ok: false, version, reason: `Node.js ${version} < ${MIN_NODE_VERSION.join('.')}` };
    }
    return { ok: true, version };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

/**
 * @param {object} opts
 * @param {string} opts.runtimeDir ACM 런타임 디렉터리
 * @param {string} opts.defaultRoot 기본 워크스페이스 루트
 * @param {string} opts.nodePath Node.js 실행 파일
 * @param {() => string[]} opts.getWorkspaceFolders roots/list 응답 공급자
 * @param {(msg: string) => void} [opts.log]
 * @param {number} [opts.requestTimeoutMs]
 */
function createWorkerBackend({
  runtimeDir,
  defaultRoot,
  nodePath,
  getWorkspaceFolders,
  log = () => {},
  requestTimeoutMs = 60000,
}) {
  const serverScript = path.join(runtimeDir, 'mcp-server.cjs');
  let child = null;
  let ready = null;
  let seq = 0;
  let disposed = false;
  const pending = new Map();
  const restartTimes = [];

  function rejectAll(err) {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
  }

  function write(msg) {
    if (!child || !child.stdin.writable) throw new Error('ACM worker is not running');
    child.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  function request(method, params, timeoutMs = requestTimeoutMs) {
    return new Promise((resolve, reject) => {
      seq += 1;
      const id = `vscode-${seq}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`ACM worker timeout: ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        write({ jsonrpc: '2.0', id, method, params: params || {} });
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
  }

  function handleLine(line) {
    const trimmed = String(line || '').trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch (_) {
      log(`[worker] non-JSON output: ${trimmed.slice(0, 200)}`);
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    // 서버 → 클라이언트 요청 (roots/list)
    if (typeof msg.method === 'string' && msg.id !== undefined) {
      if (msg.method === 'roots/list') {
        const roots = (getWorkspaceFolders() || []).map((dir) => ({
          uri: pathToFileURL(dir).href,
          name: path.basename(dir),
        }));
        write({ jsonrpc: '2.0', id: msg.id, result: { roots } });
      } else {
        write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
      }
      return;
    }

    if (msg.id !== undefined && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        const err = new Error(msg.error.message || 'ACM worker RPC error');
        err.code = msg.error.code;
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
    }
  }

  function start() {
    const now = Date.now();
    while (restartTimes.length && now - restartTimes[0] > RESTART_WINDOW_MS) restartTimes.shift();
    if (restartTimes.length >= MAX_RESTARTS_PER_WINDOW) {
      return Promise.reject(new Error('ACM worker crashed repeatedly; restart is paused for a minute.'));
    }
    restartTimes.push(now);

    child = spawn(nodePath, [serverScript, `--root=${defaultRoot}`], {
      cwd: defaultRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, ACM_ROOT_DIR: defaultRoot },
    });
    const current = child;
    readline.createInterface({ input: current.stdout, crlfDelay: Infinity }).on('line', handleLine);
    current.stderr.on('data', (chunk) => log(`[worker:stderr] ${String(chunk).trimEnd()}`));
    current.on('error', (err) => {
      log(`[worker] spawn error: ${err.message}`);
      rejectAll(err);
    });
    current.on('exit', (code, signal) => {
      log(`[worker] exited (code=${code}, signal=${signal || ''})`);
      if (child === current) {
        child = null;
        ready = null;
      }
      rejectAll(new Error('ACM worker exited'));
    });

    return request(
      'initialize',
      {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { roots: { listChanged: false } },
        clientInfo: { name: 'acm-vscode-extension', version: '0.8.0' },
      },
      15000
    ).then((res) => {
      write({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
      return res;
    });
  }

  function ensureReady() {
    if (disposed) return Promise.reject(new Error('ACM worker backend disposed'));
    if (!ready) {
      ready = start().catch((err) => {
        ready = null;
        if (child) {
          try {
            child.kill();
          } catch (_) {}
        }
        throw err;
      });
    }
    return ready;
  }

  return {
    kind: 'worker',
    launchRequest(args) {
      return new Promise((resolve, reject) => {
        const proc = spawn(nodePath, [path.join(runtimeDir, 'session-launch.cjs')], {
          cwd: args.rootDir, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, timeout: 15000,
        });
        let output = '';
        proc.on('error', reject);
        proc.stdin.on('error', reject);
        proc.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
        proc.on('close', code => {
          if (code !== 0) return reject(new Error('세션 요청 실패'));
          try { resolve(JSON.parse(output)); } catch { reject(new Error('세션 응답 오류')); }
        });
        proc.stdin.end(JSON.stringify(args));
      });
    },
    async callTool(name, args) {
      await ensureReady();
      return request('tools/call', { name, arguments: args || {} });
    },
    /**
     * `acm export`와 동일한 경로(acm-db-cli)를 시스템 Node로 1회 실행해 스냅샷 파일을 생성한다.
     */
    runExport({ format, rootDir, outPath }) {
      return new Promise((resolve, reject) => {
        const proc = spawn(
          nodePath,
          [path.join(runtimeDir, 'acm-db-cli.cjs'), 'export', `--format=${format}`, `--out=${outPath}`],
          {
            cwd: rootDir,
            stdio: ['ignore', 'ignore', 'pipe'],
            windowsHide: true,
            env: { ...process.env, ACM_ROOT_DIR: rootDir },
          }
        );
        let stderr = '';
        const timer = setTimeout(() => {
          proc.kill();
          reject(new Error('acm export timed out'));
        }, 120000);
        proc.stderr.on('data', (chunk) => {
          stderr += String(chunk);
        });
        proc.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        proc.on('exit', (code) => {
          clearTimeout(timer);
          if (code === 0) resolve();
          else reject(new Error(stderr.trim() || `acm export exited with code ${code}`));
        });
      });
    },
    dispose() {
      disposed = true;
      rejectAll(new Error('ACM worker backend disposed'));
      if (child) {
        try {
          child.stdin.end();
          child.kill();
        } catch (_) {}
        child = null;
      }
    },
  };
}

module.exports = { createWorkerBackend, probeNode, MIN_NODE_VERSION };
