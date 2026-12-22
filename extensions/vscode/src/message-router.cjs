/**
 * extensions/vscode/src/message-router.cjs
 *
 * 웹뷰(viewer-src, mode:vscode) ↔ 확장 호스트 JSON-RPC 2.0 요청 라우터.
 * 메서드·액션 허용 목록, Workspace Trust 쓰기 차단, rootDir/relPath 경로 가드를 적용한 뒤
 * 백엔드(In-Process / Worker) 또는 호스트 API(파일 열기·저장·클립보드·에디터 패널·에이전트 새 세션)로 위임한다.
 * vscode 모듈에 의존하지 않으며 호스트 기능은 host 객체로 주입받는다.
 */

const {
  resolveAllowedRoot,
  resolveWorkspaceFile,
  isWithinWorkspaces,
} = require('./path-guard.cjs');

const RPC_METHOD_NOT_FOUND = -32601;
const RPC_INVALID_PARAMS = -32602;
const RPC_SERVER_ERROR = -32000;

const VIEWER_TOOL = 'acm_viewer_data';
const READ_ACTIONS = new Set([
  'overview',
  'items',
  'search',
  'detail',
  'workspaces',
  'cloud_status',
  'cloud_projects',
  'cloud_profiles',
  'task_commit_preview',
]);
const WRITE_ACTIONS = new Set([
  'session_archive', 'task_upsert', 'task_delete', 'task_complete', 'task_archive', 'task_reorder', 'compact', 'task_commit',
  'cloud_push', 'cloud_pull', 'cloud_setup', 'cloud_auth_status', 'cloud_logout', 'cloud_profile',
]);
const MAX_COPY_TEXT_LENGTH = 1024 * 1024;
const MAX_EXTERNAL_URL_LENGTH = 2048;
const MAX_AGENT_PROMPT_LENGTH = 32 * 1024;
const { AGENT_SESSION_IDS, containsLaunch } = require('./agent-session.cjs');
const allowedAgents = new Set(AGENT_SESSION_IDS);

class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * compact 및 동기화 액션은 dryRun 미리보기만 읽기로 취급한다.
 */
function isWriteAction(action, args) {
  if (['compact', 'cloud_push', 'cloud_pull'].includes(action)) {
    return !(isPlainObject(args.payload) && args.payload.dryRun === true);
  }
  return WRITE_ACTIONS.has(action);
}

/**
 * @param {object} deps
 * @param {() => Promise<{ callTool(name: string, args: object): Promise<object> }>} deps.getBackend
 * @param {object} deps.host
 * @param {() => string[]} deps.host.getWorkspaceFolders
 * @param {() => boolean} deps.host.isTrusted
 * @param {() => object} deps.host.getHostContext
 * @param {(filePath: string, isDirectory: boolean) => Promise<void>} deps.host.openFile
 * @param {(opts: { format: 'json'|'html', rootDir: string }) => Promise<object>} deps.host.saveExport
 * @param {(text: string) => Promise<void>} deps.host.copyText
 * @param {(url: string) => Promise<boolean>} deps.host.openExternal
 * @param {(viewState: object) => Promise<void>} deps.host.openInEditor
 * @param {() => Promise<Array<{ id: string, label: string, available: boolean }>>} [deps.host.listAgentSessions]
 * @param {(agent: string, text: string, rootDir?: string) => Promise<object>} [deps.host.openAgentSession]
 * @param {() => string[]} [deps.host.listSessionOpeners] 기존 세션을 IDE에서 열 수 있는 에이전트 ID
 * @param {(rootDir: string, session: object, target: 'ide'|'terminal') => Promise<object>} [deps.host.resumeAgentSession]
 * @param {(msg: string) => void} [deps.log]
 */
function createMessageRouter({ getBackend, host, log = () => {} }) {
  function requireRoot(rawRoot) {
    const res = resolveAllowedRoot(rawRoot, host.getWorkspaceFolders());
    if (!res.ok) {
      throw new RpcError(RPC_INVALID_PARAMS, `rootDir rejected (${res.reason})`);
    }
    return res.rootDir;
  }

  function filterWorkspaces(structured) {
    if (!isPlainObject(structured) || !Array.isArray(structured.workspaces)) return structured;
    const folders = host.getWorkspaceFolders();
    const workspaces = structured.workspaces.filter((w) => w && isWithinWorkspaces(w.path, folders));
    const activeRootDir = isWithinWorkspaces(structured.activeRootDir, folders)
      ? structured.activeRootDir
      : (workspaces.find((w) => w.active) || workspaces[0] || {}).path || '';
    return { ...structured, workspaces, activeRootDir };
  }

  async function handleToolsCall(params) {
    if (!isPlainObject(params) || params.name !== VIEWER_TOOL) {
      throw new RpcError(RPC_INVALID_PARAMS, `Only ${VIEWER_TOOL} is allowed from the webview`);
    }
    const args = isPlainObject(params.arguments) ? { ...params.arguments } : {};
    const action = String(args.action || '').trim();
    if (!READ_ACTIONS.has(action) && !WRITE_ACTIONS.has(action)) {
      throw new RpcError(RPC_INVALID_PARAMS, `Viewer action not allowed: "${action}"`);
    }
    if ((isWriteAction(action, args) || (action === 'detail' && args.payload?.transcript !== undefined)) && !host.isTrusted()) {
      throw new RpcError(RPC_SERVER_ERROR, 'Workspace is not trusted: the ACM viewer is read-only.');
    }
    args.action = action;
    args.rootDir = requireRoot(args.rootDir);

    const backend = await getBackend();
    const result = await backend.callTool(VIEWER_TOOL, args);
    if (action === 'workspaces' && isPlainObject(result) && isPlainObject(result.structuredContent)) {
      return { ...result, structuredContent: filterWorkspaces(result.structuredContent) };
    }
    return result;
  }

  async function handleOpenFile(params) {
    if (!isPlainObject(params)) throw new RpcError(RPC_INVALID_PARAMS, 'Invalid params');
    let rootDir;
    try {
      rootDir = requireRoot(params.rootDir);
    } catch (_) {
      return { ok: false, reason: 'outside_workspace' };
    }
    const file = resolveWorkspaceFile(rootDir, params.relPath);
    if (!file.ok) return { ok: false, reason: file.reason };
    await host.openFile(file.filePath, file.isDirectory);
    return { ok: true };
  }

  async function handleExport(params) {
    const p = isPlainObject(params) ? params : {};
    const format = p.format === 'html' ? 'html' : 'json';
    const rootDir = requireRoot(p.rootDir);
    const res = await host.saveExport({ format, rootDir });
    return isPlainObject(res) ? res : { ok: true };
  }

  async function handleCopyText(params) {
    const text = isPlainObject(params) && typeof params.text === 'string' ? params.text : '';
    if (!text) return { ok: false, reason: 'empty' };
    if (text.length > MAX_COPY_TEXT_LENGTH) return { ok: false, reason: 'too_large' };
    await host.copyText(text);
    return { ok: true };
  }

  /**
   * 웹뷰가 요청한 외부 링크(원격 커밋 페이지 등)를 기본 브라우저로 연다.
   * http/https만 허용하고 자격 증명이 포함된 URL은 거부한다.
   */
  async function handleOpenExternal(params) {
    const raw = isPlainObject(params) && typeof params.url === 'string' ? params.url.trim() : '';
    if (!raw || raw.length > MAX_EXTERNAL_URL_LENGTH) return { ok: false, reason: 'invalid_url' };
    let parsed;
    try {
      parsed = new URL(raw);
    } catch (_) {
      return { ok: false, reason: 'invalid_url' };
    }
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) {
      return { ok: false, reason: 'invalid_url' };
    }
    const opened = await host.openExternal(parsed.toString());
    return opened === false ? { ok: false, reason: 'host_declined' } : { ok: true };
  }

  async function handleOpenInEditor(params) {
    const viewState = isPlainObject(params) && isPlainObject(params.viewState) ? params.viewState : {};
    await host.openInEditor(viewState);
    return { ok: true };
  }

  async function listAgentSessions() {
    if (typeof host.listAgentSessions !== 'function') return [];
    try {
      const list = await host.listAgentSessions();
      return Array.isArray(list)
        ? list
            .filter((a) => isPlainObject(a) && allowedAgents.has(a.id))
            .map((a) => ({ id: a.id, label: String(a.label || a.id), available: a.available === true }))
        : [];
    } catch (err) {
      log(`[router] agent session probe failed: ${err && err.message ? err.message : err}`);
      return [];
    }
  }

  /**
   * 태스크 실행 프롬프트를 선택한 에이전트의 새 세션으로 연다.
   * 대상 에이전트는 허용 목록으로 고정하고, 실제 열기 대상(URI·명령)은 호스트가 결정한다.
   */
  async function handleOpenAgentSession(params) {
    const p = isPlainObject(params) ? params : {};
    const agent = typeof p.agent === 'string' ? p.agent : '';
    if (!allowedAgents.has(agent)) return { ok: false, reason: 'unsupported_agent' };
    const text = typeof p.text === 'string' ? p.text : '';
    if (!text.trim()) return { ok: false, reason: 'empty' };
    if (text.length > MAX_AGENT_PROMPT_LENGTH) return { ok: false, reason: 'too_large' };
    if (!host.isTrusted()) return { ok: false, reason: 'untrusted' };
    if (typeof host.openAgentSession !== 'function') return { ok: false, reason: 'unsupported' };
    if (containsLaunch(text)) return { ok: false, reason: 'invalid_prompt' };
    // 구버전 뷰어에는 발급하지 않는다.
    if (p.taskUid === undefined && p.rootDir === undefined) return host.openAgentSession(agent, text);
    const rootDir = requireRoot(p.rootDir);
    if (typeof p.taskUid !== 'string' || !p.taskUid) return { ok: false, reason: 'invalid_task' };
    const backend = await getBackend();
    const result = await backend.callTool(VIEWER_TOOL, {
      action: 'detail', scope: 'project', kind: 'task', idOrCode: p.taskUid, rootDir,
    });
    const task = result?.structuredContent?.item;
    if (task?.uid !== p.taskUid || !['todo', 'paused', 'in_progress'].includes(task.status) ||
        text.match(/\bTSK-[A-Z0-9]+\b/)?.[0] !== task.code) return { ok: false, reason: 'invalid_task' };
    if (p.handoff === true) {
      const fresh = await backend.callTool(VIEWER_TOOL, {
        action: 'detail', scope: 'project', kind: 'task', idOrCode: task.uid, rootDir, payload: { handoff: true },
      });
      if (fresh?.structuredContent?.item?.prompt !== text) return { ok: false, reason: 'stale_handoff' };
    }
    // Codex 사이드바와 터미널 모두 같은 제품의 제출 hook으로 연결한다.
    const args = { rootDir, taskUid: task.uid, agent: agent === 'codex-cli' ? 'codex' : agent };
    let ticket;
    let opened = false;
    try {
      if (!host.isTrusted()) return { ok: false, reason: 'untrusted' };
      ticket = await backend.launchRequest(args);
      if (p.handoff === true && !ticket) return { ok: false, reason: 'invalid_task' };
      if (!host.isTrusted()) return { ok: false, reason: 'untrusted' };
      const res = await host.openAgentSession(agent, ticket ? text + '\n' + ticket.token : text, rootDir);
      opened = res?.ok === true;
      if (!opened && agent === 'codex' && ['existing_draft', 'sidebar_unavailable'].includes(res?.reason)) {
        return { ok: false, reason: res.reason };
      }
      return { ok: opened, reason: opened ? undefined : 'launch_failed' };
    } catch {
      return { ok: false, reason: 'launch_failed' };
    } finally {
      if (ticket && !opened) {
        try { await backend.launchRequest({ ...args, revoke: ticket.hash }); } catch { /* 만료 시 정리 */ }
      }
    }
  }

  async function dispatch(method, params) {
    switch (method) {
      case 'acm/resumeAgentSession': {
        if (!host.isTrusted()) return { ok: false, reason: 'untrusted' };
        if (!host.resumeAgentSession || !isPlainObject(params) || !params.taskUid) {
          return { ok: false, reason: 'unsupported' };
        }
        const rootDir = requireRoot(params.rootDir);
        const backend = await getBackend();
        const result = await backend.callTool(VIEWER_TOOL, {
          action: 'detail', scope: 'project', kind: 'task', idOrCode: params.taskUid, rootDir,
        });
        const item = result?.structuredContent?.item;
        const session = item?.uid === params.taskUid && item.sessions?.find(s =>
          s.agent === params.agent && s.sessionId === params.sessionId && s.command);
        if (!session || !host.isTrusted()) return { ok: false, reason: 'unavailable' };
        // CLI와 확장 중 무엇으로 열 수 있는지는 호스트가 판단한다.
        return host.resumeAgentSession(requireRoot(rootDir), session, params.target === 'terminal' ? 'terminal' : 'ide');
      }
      case 'acm/ready':
        return {
          capabilities: {
            openFile: true,
            export: true,
            openInEditor: true,
            openExternal: true,
            agentSessions: await listAgentSessions(),
            sessionOpeners: (host.listSessionOpeners?.() || []).filter(id => allowedAgents.has(id)),
          },
          hostContext: host.getHostContext(),
        };
      case 'tools/call':
        return handleToolsCall(params);
      case 'acm/openFile':
        return handleOpenFile(params);
      case 'acm/export':
        return handleExport(params);
      case 'acm/copyText':
        return handleCopyText(params);
      case 'acm/openInEditor':
        return handleOpenInEditor(params);
      case 'acm/openExternal':
        return handleOpenExternal(params);
      case 'acm/openAgentSession':
        return handleOpenAgentSession(params);
      default:
        throw new RpcError(RPC_METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  }

  /**
   * 웹뷰 메시지 1건을 처리해 JSON-RPC 응답을 돌려준다. 알림·비정상 메시지는 null.
   */
  async function handle(msg) {
    if (!isPlainObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return null;
    if (msg.id === undefined || msg.id === null) return null;
    const id = msg.id;
    try {
      const result = await dispatch(msg.method, msg.params);
      return { jsonrpc: '2.0', id, result: result === undefined ? {} : result };
    } catch (err) {
      const code = err && typeof err.code === 'number' ? err.code : RPC_SERVER_ERROR;
      const message = err && err.message ? String(err.message) : 'Internal error';
      if (code === RPC_SERVER_ERROR) log(`[router] ${msg.method} failed: ${message}`);
      return { jsonrpc: '2.0', id, error: { code, message } };
    }
  }

  return { handle };
}

module.exports = {
  createMessageRouter,
  READ_ACTIONS,
  WRITE_ACTIONS,
  MAX_AGENT_PROMPT_LENGTH,
  RPC_METHOD_NOT_FOUND,
  RPC_INVALID_PARAMS,
  RPC_SERVER_ERROR,
};
