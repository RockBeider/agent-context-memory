/**
 * extensions/vscode/src/agent-session.cjs
 *
 * 뷰어 태스크 실행 프롬프트를 IDE 에이전트의 "새 세션"으로 넘기는 런처.
 *   - claude-code : claudeCode.preferredLocation이 'sidebar'면 claude-vscode.sidebar.open({ prompt })로
 *                   사이드바에 새 세션을 열고, 그 외(기본 'panel')이거나 명령이 없거나 실패하면
 *                   URI 핸들러 <uriScheme>://anthropic.claude-code/open?prompt=<encoded>로 에디터 탭을 연다
 *                   (URI 핸들러는 위치 설정과 무관하게 항상 에디터 탭으로 연다)
 *   - vscode-chat : VS Code 기본 채팅(GitHub Copilot Chat) 명령
 *                   workbench.action.chat.newChat → workbench.action.chat.open({ mode:'agent', query, isPartialQuery:true })
 * 두 경로 모두 자동 전송하지 않고 입력창만 채운다. vscode API는 주입받아 단위 테스트가 가능하다.
 */

const CLAUDE_CODE_EXTENSION_ID = 'anthropic.claude-code';
const CLAUDE_SIDEBAR_COMMAND = 'claude-vscode.sidebar.open';
const CHAT_OPEN_COMMAND = 'workbench.action.chat.open';
const CHAT_NEW_COMMAND = 'workbench.action.chat.newChat';

const AGENT_SESSION_IDS = Object.freeze(['claude-code', 'vscode-chat']);
const AGENT_LABELS = Object.freeze({ 'claude-code': 'Claude Code', 'vscode-chat': 'VS Code Chat' });

/**
 * Claude Code URI 구성요소를 만든다. query는 1회 percent-encoding된 형태로 둔다
 * (Claude Code 핸들러는 query의 prompt 값을 %XX 디코딩하므로 공백·+·&·줄바꿈이 원문 그대로 복원된다).
 */
function buildClaudeCodeUriComponents(uriScheme, prompt) {
  return {
    scheme: String(uriScheme || 'vscode'),
    authority: CLAUDE_CODE_EXTENSION_ID,
    path: '/open',
    query: `prompt=${encodeURIComponent(String(prompt || ''))}`,
  };
}

/**
 * VS Code 기본 채팅은 VS Code 본체(Stable/Insiders)에서만 활성화한다.
 * 포크 IDE(Cursor, Antigravity 등)는 같은 명령 ID가 있어도 자체 에이전트로 대체되어 동작이 보장되지 않는다.
 */
function isVsCodeProper(appName) {
  return /^Visual Studio Code\b/.test(String(appName || ''));
}

/**
 * @param {object} vscodeApi `require('vscode')` 또는 동일 형태의 테스트 더블
 */
function createAgentSessionLauncher(vscodeApi) {
  const api = vscodeApi;

  function hasClaudeCode() {
    try {
      return Boolean(api.extensions.getExtension(CLAUDE_CODE_EXTENSION_ID));
    } catch (_) {
      return false;
    }
  }

  /**
   * Claude Code가 열리는 위치 설정('sidebar' | 'panel'). 다른 확장 뷰의 표시 여부는 API로 알 수 없으므로
   * 사용자가 'Open in Side Bar' / 'Open in New Tab'으로 바꾸는 이 설정을 기준으로 삼는다.
   */
  function getClaudePreferredLocation() {
    try {
      return api.workspace.getConfiguration('claudeCode').get('preferredLocation') === 'sidebar'
        ? 'sidebar'
        : 'panel';
    } catch (_) {
      return 'panel';
    }
  }

  async function openClaudeCodeInSidebar(text) {
    try {
      const commands = await api.commands.getCommands(true);
      if (!(commands || []).includes(CLAUDE_SIDEBAR_COMMAND)) return false;
      await api.commands.executeCommand(CLAUDE_SIDEBAR_COMMAND, { prompt: String(text || '') });
      return true;
    } catch (_) {
      return false;
    }
  }

  async function hasVsCodeChat() {
    if (!isVsCodeProper(api.env && api.env.appName)) return false;
    try {
      const chatCfg = api.workspace.getConfiguration('chat');
      if (chatCfg && chatCfg.get('disableAIFeatures') === true) return false;
    } catch (_) {}
    try {
      const commands = await api.commands.getCommands(true);
      const set = new Set(commands || []);
      return set.has(CHAT_OPEN_COMMAND) && set.has(CHAT_NEW_COMMAND);
    } catch (_) {
      return false;
    }
  }

  /**
   * 뷰어에 노출할 에이전트 목록. Claude Code는 미설치여도 비활성 버튼으로 노출하고,
   * VS Code 기본 채팅은 사용 가능할 때만 노출한다.
   * @returns {Promise<Array<{ id: string, label: string, available: boolean }>>}
   */
  async function listAgents() {
    const agents = [{ id: 'claude-code', label: AGENT_LABELS['claude-code'], available: hasClaudeCode() }];
    if (await hasVsCodeChat()) {
      agents.push({ id: 'vscode-chat', label: AGENT_LABELS['vscode-chat'], available: true });
    }
    return agents;
  }

  /**
   * @returns {Promise<{ ok: true } | { ok: false, reason: string, error?: string }>}
   */
  async function open(agent, text) {
    if (agent === 'claude-code') {
      if (!hasClaudeCode()) return { ok: false, reason: 'not_installed' };
      if (getClaudePreferredLocation() === 'sidebar' && (await openClaudeCodeInSidebar(text))) {
        return { ok: true, location: 'sidebar' };
      }
      const uri = api.Uri.from(buildClaudeCodeUriComponents(api.env.uriScheme, text));
      const opened = await api.env.openExternal(uri);
      return opened === false ? { ok: false, reason: 'host_declined' } : { ok: true, location: 'panel' };
    }
    if (agent === 'vscode-chat') {
      if (!(await hasVsCodeChat())) return { ok: false, reason: 'not_installed' };
      // 채팅 뷰를 먼저 드러낸 뒤 새 대화로 전환하고, 입력창에만 프롬프트를 채운다.
      await api.commands.executeCommand(CHAT_OPEN_COMMAND);
      await api.commands.executeCommand(CHAT_NEW_COMMAND);
      await api.commands.executeCommand(CHAT_OPEN_COMMAND, {
        mode: 'agent',
        query: String(text || ''),
        isPartialQuery: true,
      });
      return { ok: true };
    }
    return { ok: false, reason: 'unsupported_agent' };
  }

  return { listAgents, open, hasClaudeCode, hasVsCodeChat, getClaudePreferredLocation };
}

module.exports = {
  AGENT_SESSION_IDS,
  AGENT_LABELS,
  CLAUDE_CODE_EXTENSION_ID,
  CLAUDE_SIDEBAR_COMMAND,
  CHAT_OPEN_COMMAND,
  CHAT_NEW_COMMAND,
  buildClaudeCodeUriComponents,
  isVsCodeProper,
  createAgentSessionLauncher,
};
