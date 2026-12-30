/**
 * extensions/vscode/src/backend/in-process.cjs
 *
 * 확장 호스트 프로세스 안에서 ACM MCP 도구 디스패처(handleJsonRpcMessage)를 직접 호출하는 백엔드.
 */

const path = require('path');

/**
 * @param {object} opts
 * @param {string} opts.runtimeDir ACM 런타임(scripts/acm 사본) 디렉터리
 * @param {string} opts.defaultRoot 기본 워크스페이스 루트
 * @param {() => string[]} opts.getWorkspaceFolders roots/list 대체 공급자
 */
function createInProcessBackend({ runtimeDir, defaultRoot, getWorkspaceFolders }) {
  const mcp = require(path.join(runtimeDir, 'mcp-server.cjs'));
  if (typeof mcp.createToolContext !== 'function' || typeof mcp.handleJsonRpcMessage !== 'function') {
    throw new Error('ACM runtime is missing createToolContext/handleJsonRpcMessage exports.');
  }
  const ctx = mcp.createToolContext({
    rootDir: defaultRoot,
    explicitLang: null,
    clientSupportsRoots: true,
    fetchClientRoots: async () => getWorkspaceFolders(),
  });
  let seq = 0;

  return {
    kind: 'inProcess',
    launchRequest(args) {
      return require(path.join(runtimeDir, 'session-launch.cjs')).launchRequest(args);
    },
    async callTool(name, args) {
      seq += 1;
      const resp = await mcp.handleJsonRpcMessage(
        { jsonrpc: '2.0', id: seq, method: 'tools/call', params: { name, arguments: args || {} } },
        ctx
      );
      if (!resp) throw new Error('Empty response from ACM tool dispatcher');
      if (resp.error) {
        const err = new Error(resp.error.message || 'ACM tool call failed');
        err.code = resp.error.code;
        throw err;
      }
      return resp.result;
    },
    /**
     * `acm export`와 동일한 경로(acm-db-cli)로 스냅샷 파일을 생성한다.
     */
    async runExport({ format, rootDir, outPath }) {
      const { runDbCli } = require(path.join(runtimeDir, 'acm-db-cli.cjs'));
      const code = await runDbCli(['export', `--format=${format}`, `--out=${outPath}`], rootDir);
      if (code !== 0) throw new Error(`acm export exited with code ${code}`);
    },
    dispose() {},
  };
}

module.exports = { createInProcessBackend };
