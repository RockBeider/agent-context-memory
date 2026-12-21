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
 *   - codex / gemini-cli : 전용 터미널에서 사용자가 입력 준비를 확인한 뒤 채운다.
 * 전송은 모든 경로에서 사용자가 직접 한다.
 * 선택 경로·위치 설정값·사이드바 명령 실패 사유·URI 폴백 여부는 주입받은 log('ACM Memory' 출력 채널)에 남긴다
 * (프롬프트 본문은 남기지 않고 길이만 기록한다).
 */

const CLAUDE_CODE_EXTENSION_ID = 'anthropic.claude-code';
const CLAUDE_SIDEBAR_COMMAND = 'claude-vscode.sidebar.open';
const CHAT_OPEN_COMMAND = 'workbench.action.chat.open';
const CHAT_NEW_COMMAND = 'workbench.action.chat.newChat';

const path = require('node:path');
const runtime = require('./backend/index.cjs').resolveRuntimeDir(path.join(__dirname, '..'));
const { containsLaunch } = require(path.join(runtime, 'session-launch.cjs'));
const { findExecutable, sessionProducts, sessionLabel } = require(path.join(runtime, 'session-adapters.cjs'));
const AGENT_SESSION_IDS = Object.freeze(sessionProducts);
const AGENT_LABELS = Object.freeze(Object.fromEntries(sessionProducts.map(id => [id, sessionLabel(id)])));
const programs = new Map([['codex', 'codex'], ['gemini-cli', 'gemini']]);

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

function describeError(err) {
  return err && err.message ? err.message : String(err);
}

/**
 * @param {object} vscodeApi `require('vscode')` 또는 동일 형태의 테스트 더블
 * @param {{ log?: (msg: string) => void }} [options] log: 진단 로그 출력 함수(기본: 기록 안 함)
 */
function createAgentSessionLauncher(vscodeApi, { log, locate = findExecutable } = {}) {
  const api = vscodeApi;
  const trace = (msg) => {
    if (typeof log !== 'function') return;
    try {
      log(`[agent-session] ${msg}`);
    } catch (_) {}
  };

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
  function readClaudePreferredLocation() {
    try {
      const raw = api.workspace.getConfiguration('claudeCode').get('preferredLocation');
      return { raw, location: raw === 'sidebar' ? 'sidebar' : 'panel' };
    } catch (err) {
      return { raw: undefined, location: 'panel', error: describeError(err) };
    }
  }

  function getClaudePreferredLocation() {
    return readClaudePreferredLocation().location;
  }

  /**
   * 뷰 제목줄 명령(새 작업 등)을 실행할 ACM 웹뷰 위치를 에이전트의 위치 설정으로 정한다.
   * 에이전트를 순서대로 확인해 처음 결정되는 값을 쓴다. 현재 위치 설정을 가진 에이전트는 Claude Code뿐이며
   * (VS Code 기본 채팅은 별도 위치 설정이 없다), 설치되어 있고 값이 'sidebar' / 'panel'일 때만 결정한다.
   * @returns {{ agent: string, location: 'sidebar'|'editor', setting: string, value: string } | null}
   *   결정할 수 없으면 null(호출부가 기본 규칙으로 폴백)
   */
  function getPreferredViewerLocation() {
    if (!hasClaudeCode()) return null;
    const { raw } = readClaudePreferredLocation();
    if (raw !== 'sidebar' && raw !== 'panel') return null;
    return {
      agent: 'claude-code',
      location: raw === 'sidebar' ? 'sidebar' : 'editor',
      setting: 'claudeCode.preferredLocation',
      value: raw,
    };
  }

  /**
   * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
   */
  async function openClaudeCodeInSidebar(text) {
    try {
      const commands = await api.commands.getCommands(true);
      if (!(commands || []).includes(CLAUDE_SIDEBAR_COMMAND)) return { ok: false, reason: 'command_missing' };
      await api.commands.executeCommand(CLAUDE_SIDEBAR_COMMAND, { prompt: String(text || '') });
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: 'command_failed' };
    }
  }

  async function openClaudeCodeViaUri(text) {
    const uri = api.Uri.from(buildClaudeCodeUriComponents(api.env.uriScheme, text));
    let opened;
    try {
      opened = await api.env.openExternal(uri);
    } catch (err) {
      trace('claude-code: URI handler failed');
      return { ok: false, reason: 'host_failed' };
    }
    if (opened === false) {
      trace(`claude-code: URI handler declined by host (${uri.scheme}://${CLAUDE_CODE_EXTENSION_ID}/open)`);
      return { ok: false, reason: 'host_declined' };
    }
    trace(`claude-code: opened via URI handler (${uri.scheme}://${CLAUDE_CODE_EXTENSION_ID}/open) -> editor tab`);
    return { ok: true, location: 'panel' };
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
    if (api.window?.createTerminal && api.window?.showInformationMessage) {
      for (const [id, program] of programs) {
        if (locate(program)) agents.push({ id, label: AGENT_LABELS[id], available: true });
      }
    }
    return agents;
  }

  /**
   * @returns {Promise<{ ok: true } | { ok: false, reason: string, error?: string }>}
   */
  async function open(agent, text, rootDir) {
    if (programs.has(agent)) {
      if (!rootDir || !api.workspace.isTrusted) return { ok: false, reason: 'untrusted' };
      const file = locate(programs.get(agent));
      if (!file) return { ok: false, reason: 'not_installed' };
      // 전용 프로세스가 끝나면 셸로 복귀하지 않는다. 프롬프트는 실행 인자에 넣지 않는다.
      const options = { name: 'ACM · ' + AGENT_LABELS[agent], cwd: rootDir, shellPath: file, shellArgs: [] };
      if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
        if (/["%!\r\n&|<>^]/.test(file)) return { ok: false, reason: 'unsupported_path' };
        options.shellPath = path.join(process.env.SystemRoot, 'System32', 'cmd.exe');
        options.shellArgs = ['/d', '/c', '"' + file + '"'];
      }
      const terminal = api.window.createTerminal(options);
      terminal.show();
      const ko = api.env.language?.startsWith('ko');
      const fill = ko ? '프롬프트 채우기' : 'Fill prompt';
      const message = ko ? '터미널에서 에이전트 입력창이 준비되면 프롬프트를 채우세요.' :
        'Wait for the agent input in the terminal before filling the prompt.';
      if (await api.window.showInformationMessage(message, fill) !== fill ||
          !api.workspace.isTrusted || terminal.exitStatus) return { ok: false, reason: 'cancelled' };
      terminal.show();
      terminal.sendText(text.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, ' '), false);
      return { ok: true };
    }
    const promptLength = String(text || '').length;
    if (agent === 'claude-code') {
      if (!hasClaudeCode()) {
        trace(`open claude-code: not installed (${CLAUDE_CODE_EXTENSION_ID} extension not found)`);
        return { ok: false, reason: 'not_installed' };
      }
      const pref = readClaudePreferredLocation();
      trace(
        `open claude-code: claudeCode.preferredLocation=${JSON.stringify(pref.raw)} -> ${pref.location}` +
          `${pref.error ? ` (config read failed: ${pref.error})` : ''}, promptLength=${promptLength}`
      );
      if (pref.location === 'sidebar') {
        const sidebar = await openClaudeCodeInSidebar(text);
        if (sidebar.ok) {
          trace(`claude-code: opened via ${CLAUDE_SIDEBAR_COMMAND} -> sidebar`);
          return { ok: true, location: 'sidebar' };
        }
        trace(`claude-code: ${CLAUDE_SIDEBAR_COMMAND} unavailable (${sidebar.reason}); falling back to URI handler`);
      }
      return openClaudeCodeViaUri(text);
    }
    if (agent === 'vscode-chat') {
      if (!(await hasVsCodeChat())) {
        trace(`open vscode-chat: unavailable (appName=${JSON.stringify(api.env && api.env.appName)}, AI features disabled or chat commands missing)`);
        return { ok: false, reason: 'not_installed' };
      }
      trace(`open vscode-chat: ${CHAT_OPEN_COMMAND} -> ${CHAT_NEW_COMMAND} -> ${CHAT_OPEN_COMMAND}(mode=agent), promptLength=${promptLength}`);
      try {
        // 채팅 뷰를 먼저 드러낸 뒤 새 대화로 전환하고, 입력창에만 프롬프트를 채운다.
        await api.commands.executeCommand(CHAT_OPEN_COMMAND);
        await api.commands.executeCommand(CHAT_NEW_COMMAND);
        await api.commands.executeCommand(CHAT_OPEN_COMMAND, {
          mode: 'agent',
          query: String(text || ''),
          isPartialQuery: true,
        });
      } catch (err) {
        trace('vscode-chat: chat command failed');
        return { ok: false, reason: 'host_failed' };
      }
      trace('vscode-chat: opened new chat session');
      return { ok: true };
    }
    trace(`open ${JSON.stringify(String(agent).slice(0, 64))}: unsupported agent`);
    return { ok: false, reason: 'unsupported_agent' };
  }

  function resume(rootDir, session) {
    if (!vscodeApi.workspace.isTrusted) return { ok: false, reason: 'untrusted' };
    // 웹뷰가 전달한 명령문은 실행하지 않는다. 허용한 제품과 단일 인자만 사용한다.
    const prefix = new Map([
      ['claude-code', 'claude --resume'], ['codex', 'codex resume'], ['gemini-cli', 'gemini --resume'],
    ]).get(session.agent);
    if (!prefix || !session.available || typeof session.sessionId !== 'string' ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(session.sessionId) ||
        (session.agent === 'gemini-cli' && /^(latest|\d+)$/i.test(session.sessionId))) {
      return { ok: false, reason: 'unsupported_session' };
    }
    const terminal = vscodeApi.window.createTerminal({ name: 'ACM · ' + session.agent, cwd: rootDir });
    terminal.show();
    terminal.sendText(prefix + ' ' + session.sessionId, true);
    return { ok: true };
  }

  return { listAgents, open, resume, hasClaudeCode, hasVsCodeChat, getClaudePreferredLocation, getPreferredViewerLocation };
}

module.exports = {
  containsLaunch,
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
