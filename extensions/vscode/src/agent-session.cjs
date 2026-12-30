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
 *   - codex : 로컬 Windows에서 Codex 확장의 새 대화를 열고 포커스된 빈 입력창만 채운다.
 *   - codex-cli / gemini-cli : 전용 터미널에서 빈 입력창이 준비되면 채운다(terminal-ready.cjs).
 *                   확인할 수 없으면 사용자가 버튼을 눌러 채운다.
 * 전송은 모든 경로에서 사용자가 직접 한다.
 * 태스크에 연결된 기존 세션은 확장의 URI 핸들러로 열고(resume), 확장이 없으면 터미널에서 재개한다.
 *   - claude-code : <uriScheme>://anthropic.claude-code/open?session=<UUID>
 *   - codex       : <uriScheme>://openai.chatgpt/local/<UUID>
 * 선택 경로·위치 설정값·사이드바 명령 실패 사유·URI 폴백 여부는 주입받은 log('ACM Memory' 출력 채널)에 남긴다
 * (프롬프트 본문은 남기지 않고 길이만 기록한다).
 */

const CLAUDE_CODE_EXTENSION_ID = 'anthropic.claude-code';
const CLAUDE_SIDEBAR_COMMAND = 'claude-vscode.sidebar.open';
const CODEX_EXTENSION_ID = 'openai.chatgpt';
const CHAT_OPEN_COMMAND = 'workbench.action.chat.open';
const CHAT_NEW_COMMAND = 'workbench.action.chat.newChat';

const path = require('node:path');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const runtime = require('./backend/index.cjs').resolveRuntimeDir(path.join(__dirname, '..'));
const { containsLaunch } = require(path.join(runtime, 'session-launch.cjs'));
const { canWatch, markLaunch, waitForInput } = require('./terminal-ready.cjs');
const { findExecutable, sessionProducts, sessionLabel } = require(path.join(runtime, 'session-adapters.cjs'));
const AGENT_SESSION_IDS = Object.freeze([...sessionProducts, 'codex-cli']);
const AGENT_LABELS = Object.freeze({
  ...Object.fromEntries(sessionProducts.map(id => [id, sessionLabel(id)])),
  'codex-cli': 'Codex CLI',
});
const programs = new Map([['codex', 'codex'], ['gemini-cli', 'gemini']]);
const TERMINAL_CONFIRM_MS = 10 * 60 * 1000; // 세션 연결 토큰의 유효시간

// 프롬프트와 일회용 토큰은 표준 입력으로만 전달한다. 키 입력이나 클립보드를 사용하지 않는다.
async function fillCodexSidebar(text, signal) {
  const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const operation = execFile(shell, [
    '-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'codex-sidebar.ps1'),
    '-IdeProcessId', String(process.ppid),
  ], { windowsHide: true, timeout: 11000, signal });
  operation.child.stdin.on('error', () => {}).end(text, 'utf8');
  return (await operation).stdout.trim();
}

// IDE에 포함된 Windows용 Codex는 공유 서버에 필요한 패키지 파일이 없을 수 있다.
// 실제 실행할 CLI가 독립 실행 옵션을 제공할 때만 사용한다.
async function supportsNoDaemon({ shellPath, shellArgs, cwd }) {
  try {
    const { stdout } = await execFile(shellPath, [...shellArgs, '--help'], {
      cwd, windowsHide: true, timeout: 5000,
    });
    return /^\s*--no-daemon(?:\s|$)/m.test(stdout);
  } catch {
    return false;
  }
}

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

const SESSION_LINKS = new Map([
  ['claude-code', { extension: CLAUDE_CODE_EXTENSION_ID, build: id => ({ path: '/open', query: 'session=' + id }) }],
  ['codex', { extension: CODEX_EXTENSION_ID, build: id => ({ path: '/local/' + id, query: '' }) }],
]);

/**
 * 기존 세션을 여는 확장 URI 구성요소. 두 확장 모두 세션 ID로 UUID를 쓰며,
 * 형식이 다르면 확장이 아무 반응 없이 무시할 수 있으므로 URI를 만들지 않는다.
 */
function buildSessionUriComponents(uriScheme, agent, sessionId) {
  const link = SESSION_LINKS.get(agent);
  if (!link || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(sessionId))) return null;
  return { scheme: String(uriScheme || 'vscode'), authority: link.extension, ...link.build(sessionId) };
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
 * @param {{ log?: Function, locate?: Function, fillCodex?: Function | null, readyOptions?: object }} [options]
 *   readyOptions는 입력 준비 대기 시간(timeoutMs, settleMs)을 바꾸는 테스트용 값이다.
 */
function createAgentSessionLauncher(vscodeApi, {
  log, locate = findExecutable, fillCodex = process.platform === 'win32' ? fillCodexSidebar : null, readyOptions,
} = {}) {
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

  function hasCodexSidebar() {
    return Boolean(fillCodex && !api.env.remoteName && api.extensions?.getExtension(CODEX_EXTENSION_ID));
  }

  async function openCodexSidebar(text) {
    if (!api.window.state.focused) return { ok: false, reason: 'sidebar_unavailable' };
    const controller = new AbortController();
    const subscription = api.window.onDidChangeWindowState(state => {
      if (!state.focused) controller.abort();
    });
    try {
      // newChat 명령이 사이드바를 열고 새 대화로 이동한다. 명령 자체는 본문을 받지 않는다.
      await api.commands.executeCommand('chatgpt.newChat');
      if (!api.workspace.isTrusted || !api.window.state.focused || controller.signal.aborted) {
        return { ok: false, reason: 'sidebar_unavailable' };
      }
      const result = await fillCodex(text, controller.signal);
      if (result === 'filled') {
        trace('codex: sidebar prompt verified');
        return { ok: true, location: 'sidebar' };
      }
      trace(result === 'draft' ? 'codex: sidebar has a draft' : 'codex: sidebar input not verified');
      return { ok: false, reason: result === 'draft' ? 'existing_draft' : 'sidebar_unavailable' };
    } catch {
      trace('codex: sidebar launch failed');
      return { ok: false, reason: 'sidebar_unavailable' };
    } finally {
      subscription.dispose();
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
    const sidebar = hasCodexSidebar();
    if (sidebar) agents.push({ id: 'codex', label: AGENT_LABELS.codex, available: true });
    if (api.window?.createTerminal && api.window?.showInformationMessage) {
      for (const [id, program] of programs) {
        const button = id === 'codex' && sidebar ? 'codex-cli' : id;
        if (locate(program)) agents.push({ id: button, label: AGENT_LABELS[button], available: true });
      }
    }
    return agents;
  }

  async function confirmTerminalInput(terminal, message, fill) {
    if (terminal.exitStatus) return false;
    let timer, subscription;
    try {
      const cancelled = new Promise(resolve => {
        timer = setTimeout(resolve, TERMINAL_CONFIRM_MS);
        subscription = api.window.onDidCloseTerminal?.(closed => {
          if (closed === terminal) resolve();
        });
      });
      const choice = await Promise.race([api.window.showInformationMessage(message, fill), cancelled]);
      return choice === fill && api.workspace.isTrusted && !terminal.exitStatus;
    } finally {
      clearTimeout(timer);
      subscription?.dispose();
    }
  }

  /** 빈 입력창을 기다린다. 알림에서 취소하면 바로 직접 채우는 버튼으로 넘어간다. */
  async function detectTerminalInput(terminal, agent, ko) {
    const wait = token => waitForInput(api, terminal, agent, { ...readyOptions, token });
    if (!api.window.withProgress) return wait();
    return api.window.withProgress({
      location: api.ProgressLocation.Notification,
      cancellable: true,
      title: ko ? '터미널의 입력창이 준비되면 프롬프트를 채웁니다. 취소하면 직접 채울 수 있습니다.' :
        'The prompt will be filled when the terminal input is ready. Cancel to fill it yourself.',
    }, (_, token) => wait(token));
  }

  /**
   * @returns {Promise<{ ok: true } | { ok: false, reason: string, error?: string }>}
   */
  async function open(agent, text, rootDir) {
    if (agent === 'codex' && hasCodexSidebar()) {
      if (!rootDir || !api.workspace.isTrusted) return { ok: false, reason: 'untrusted' };
      return openCodexSidebar(text);
    }
    if (agent === 'codex-cli') agent = 'codex';
    if (programs.has(agent)) {
      if (!rootDir || !api.workspace.isTrusted) return { ok: false, reason: 'untrusted' };
      const file = locate(programs.get(agent));
      if (!file) return { ok: false, reason: 'not_installed' };
      // 전용 프로세스가 끝나면 셸로 복귀하지 않는다. 프롬프트는 실행 인자에 넣지 않는다.
      const options = { name: 'ACM · ' + AGENT_LABELS[agent], cwd: rootDir, shellPath: file, shellArgs: [] };
      if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
        if (/["%!\r\n&|<>^]/.test(file)) return { ok: false, reason: 'unsupported_path' };
        options.shellPath = path.join(process.env.SystemRoot, 'System32', 'cmd.exe');
        // node-pty가 공백 경로를 인용한다. 수동 따옴표는 역슬래시와 함께 cmd.exe로 전달된다.
        options.shellArgs = ['/d', '/c', file];
      }
      if (process.platform === 'win32' && agent === 'codex') {
        if (await supportsNoDaemon(options)) options.shellArgs.push('--no-daemon');
        if (!api.workspace.isTrusted) return { ok: false, reason: 'untrusted' };
        trace(`open codex: noDaemon=${options.shellArgs.includes('--no-daemon')}`);
      }
      const marked = canWatch(api, agent) &&
        markLaunch(options, file, options.shellArgs.includes('--no-daemon') ? ['--no-daemon'] : []);
      const terminal = api.window.createTerminal(marked || options);
      terminal.show();
      const ko = api.env.language?.startsWith('ko');
      const detected = Boolean(marked) && await detectTerminalInput(terminal, agent, ko);
      trace(`open ${agent}: input ${detected ? 'ready' : marked ? 'not detected' : 'detection unavailable'}`);
      const fill = ko ? '프롬프트 채우기' : 'Fill prompt';
      const message = ko ? '터미널에서 에이전트 입력창이 준비되면 프롬프트를 채우세요.' :
        'Wait for the agent input in the terminal before filling the prompt.';
      if (detected ? !api.workspace.isTrusted : !await confirmTerminalInput(terminal, message, fill)) {
        return { ok: false, reason: 'cancelled' };
      }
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

  /** 기존 세션을 IDE에서 열 수 있는 에이전트 ID 목록(해당 확장이 설치된 경우). */
  function listSessionOpeners() {
    return [...SESSION_LINKS].filter(([, link]) => {
      try {
        return Boolean(api.extensions?.getExtension(link.extension));
      } catch {
        return false;
      }
    }).map(([agent]) => agent);
  }

  /**
   * 연결된 세션을 연다. target이 'terminal'이 아니면 확장을 먼저 사용하고, 쓸 수 없을 때 터미널로 재개한다.
   * @returns {Promise<{ ok: true, location: 'ide'|'terminal' } | { ok: false, reason: string }>}
   */
  async function resume(rootDir, session, target = 'ide') {
    if (!vscodeApi.workspace.isTrusted) return { ok: false, reason: 'untrusted' };
    // 웹뷰가 전달한 명령문은 실행하지 않는다. 허용한 제품과 단일 인자만 사용한다.
    const prefix = new Map([
      ['claude-code', 'claude --resume'], ['codex', 'codex resume'], ['gemini-cli', 'gemini --resume'],
    ]).get(session.agent);
    if (!prefix || typeof session.sessionId !== 'string' ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(session.sessionId) ||
        (session.agent === 'gemini-cli' && /^(latest|\d+)$/i.test(session.sessionId))) {
      return { ok: false, reason: 'unsupported_session' };
    }
    const link = target !== 'terminal' && listSessionOpeners().includes(session.agent) &&
      buildSessionUriComponents(api.env.uriScheme, session.agent, session.sessionId);
    if (link) {
      try {
        // false는 사용자가 IDE의 확인 창에서 취소한 경우를 포함하므로 터미널을 대신 열지 않는다.
        if (await api.env.openExternal(api.Uri.from(link)) === false) {
          trace(`resume ${session.agent}: URI handler declined by host`);
          return { ok: false, reason: 'host_declined' };
        }
        trace(`resume ${session.agent}: requested via URI handler`);
        return { ok: true, location: 'ide' };
      } catch {
        trace(`resume ${session.agent}: URI handler failed`);
      }
      if (!vscodeApi.workspace.isTrusted) return { ok: false, reason: 'untrusted' };
    }
    if (!session.available) return { ok: false, reason: 'cli_unavailable' };
    const terminal = vscodeApi.window.createTerminal({ name: 'ACM · ' + session.agent, cwd: rootDir });
    terminal.show();
    terminal.sendText(prefix + ' ' + session.sessionId, true);
    return { ok: true, location: 'terminal' };
  }

  return { listAgents, listSessionOpeners, open, resume, hasClaudeCode, hasVsCodeChat, getClaudePreferredLocation, getPreferredViewerLocation };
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
  buildSessionUriComponents,
  isVsCodeProper,
  createAgentSessionLauncher,
};
