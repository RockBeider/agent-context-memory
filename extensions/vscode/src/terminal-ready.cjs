/**
 * extensions/vscode/src/terminal-ready.cjs
 *
 * 전용 터미널에서 실행한 에이전트 CLI의 빈 입력창이 준비됐는지 판정한다.
 *   - markLaunch   : CLI 실행 전에 셸 통합 신호(OSC 633)를 내보내 IDE가 터미널 출력을 확장에 전달하게 한다.
 *   - waitForInput : 출력을 가상 화면에 재생하고, 빈 입력창이 일정 시간 유지되면 true를 돌려준다.
 * CLI는 빈 입력창을 잠깐 보여준 뒤 로그인·신뢰·설정 질문으로 바꾸므로 한 번 보인 것만으로는 준비로 보지 않는다.
 * 확신할 수 없으면 항상 false이며, 호출부는 사용자가 직접 채우는 버튼을 보여준다.
 */

const path = require('node:path');

const READY_TIMEOUT_MS = 30 * 1000;
// Gemini CLI의 IDE 연결 질문은 IDE 프로세스를 찾은 뒤에 나타나 더 오래 기다린다.
const SETTLE_MS = Object.freeze({ codex: 3000, 'gemini-cli': 5000 });

/** VSIX에는 빌드가 복사한 파일을, 저장소에서는 개발 의존성을 쓴다. */
function loadTerminal() {
  for (const id of [path.join(__dirname, '..', 'dist', 'xterm-headless.cjs'), '@xterm/headless']) {
    try {
      return require(id).Terminal;
    } catch (_) {}
  }
  return null;
}

/**
 * 실행 옵션에 셸 통합 신호를 더한다. CLI가 끝나면 터미널도 끝나는 동작은 그대로다.
 * @returns {object | null} 안전하게 바꿀 수 없으면 null
 */
function markLaunch(options, file, args, platform = process.platform) {
  const marker = ['A', 'B', 'E;' + path.parse(file).name.replace(/[^\w.-]/g, ''), 'C']
    .map(part => `\x1b]633;${part}\x07`).join('');
  if (platform !== 'win32') {
    return { ...options, shellPath: '/bin/sh', shellArgs: ['-c', 'printf %s "$1"; shift; exec "$@"', 'acm', marker, file, ...args] };
  }
  if ([file, ...args].some(value => /["%!\r\n&|<>^]/.test(value))) return null;
  return {
    ...options,
    env: { ...options.env, ACM_TERMINAL_MARKER: marker },
    shellPath: path.join(process.env.SystemRoot, 'System32', 'cmd.exe'),
    // 문자열 인자는 node-pty가 다시 인용하지 않는다. /s는 바깥 따옴표만 벗긴다.
    shellArgs: `/d /s /c "<nul set /p "=%ACM_TERMINAL_MARKER%" & call ${[file, ...args].map(value => `"${value}"`).join(' ')}"`,
  };
}

const READY = {
  // 커서가 "› " 바로 뒤에 있고 나머지는 흐린 안내 문구뿐이어야 한다. 질문 화면은 커서를 숨긴다.
  codex({ lines, buffer, cursorVisible }) {
    if (!cursorVisible || buffer.cursorX !== 2 || !lines[buffer.cursorY]?.startsWith('› ')) return false;
    const row = buffer.getLine(buffer.baseY + buffer.cursorY);
    let hint = false;
    for (let x = 2; x < row.length; x++) {
      const cell = row.getCell(x);
      if (!cell.getChars().trim()) continue;
      if (!cell.isDim()) return false;
      hint = true;
    }
    // 초기화가 끝나기 전에는 입력창 아래에 단축키 안내만 있고 모델 표시줄이 없다.
    const below = lines.slice(buffer.cursorY + 1).filter(line => /[^\s─]/.test(line));
    return hint && below.length >= 2;
  },
  // 안내 문구가 있는 입력창 바로 아래가 테두리이고, 그 아래에 질문 상자가 없어야 한다.
  'gemini-cli'({ lines }) {
    const at = lines.findLastIndex(line => /^\s*>\s+Type your message or @path\/to\/file\s*$/.test(line));
    return at >= 0 && /^\s*[▀─]+\s*$/.test(lines[at + 1] || '') && !lines.slice(at + 1).some(line => /[│╭╰●]/.test(line));
  },
};

/** 터미널 출력을 재생하는 가상 화면. 크기가 실제 터미널과 같아야 줄 위치가 맞는다. */
function createScreen(Terminal, { columns, rows }) {
  const terminal = new Terminal({ cols: columns, rows, allowProposedApi: true, scrollback: 100 });
  let cursorVisible = true;
  for (const final of ['h', 'l']) {
    terminal.parser.registerCsiHandler({ prefix: '?', final }, params => {
      if (params.includes(25)) cursorVisible = final === 'h';
      return false;
    });
  }
  return {
    write(data, size) {
      if (size.columns !== terminal.cols || size.rows !== terminal.rows) terminal.resize(size.columns, size.rows);
      return new Promise(resolve => terminal.write(data, resolve));
    },
    isReady(agent) {
      if (!terminal.modes.bracketedPasteMode) return false;
      const buffer = terminal.buffer.active;
      const lines = Array.from({ length: terminal.rows }, (_, y) => buffer.getLine(buffer.baseY + y)?.translateToString(true) || '');
      return READY[agent]({ lines, buffer, cursorVisible });
    },
    dispose: () => terminal.dispose(),
  };
}

/** 출력을 읽는 API(VS Code 1.93+)와 가상 화면을 모두 쓸 수 있는지 확인한다. */
function canWatch(api, agent) {
  return Boolean(READY[agent] && api.window.onDidStartTerminalShellExecution && loadTerminal());
}

/**
 * 빈 입력창이 settleMs 동안 유지되면 true. 시간 초과, 취소, 터미널 종료, 판정 불가는 false.
 * @param {{ timeoutMs?: number, settleMs?: number, token?: object }} [options] token은 VS Code CancellationToken
 */
function waitForInput(api, terminal, agent, { timeoutMs = READY_TIMEOUT_MS, settleMs = SETTLE_MS[agent], token } = {}) {
  return new Promise(resolve => {
    const subscriptions = [];
    let screen, settle, done = false;
    const finish = ready => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      clearTimeout(settle);
      for (const subscription of subscriptions) subscription?.dispose();
      screen?.dispose();
      resolve(ready && !terminal.exitStatus);
    };
    const timeout = setTimeout(finish, timeoutMs, false);

    async function watch(execution) {
      for await (const data of execution.read()) {
        // 공식 타입에는 없는 속성이라 없으면 판정하지 않는다.
        const size = terminal.dimensions;
        if (done || !size) return;
        screen ??= createScreen(loadTerminal(), size);
        await screen.write(data, size);
        if (done) return;
        if (!screen.isReady(agent)) {
          clearTimeout(settle);
          settle = undefined;
        } else {
          settle ??= setTimeout(finish, settleMs, true);
        }
      }
    }

    let started = false;
    subscriptions.push(
      api.window.onDidStartTerminalShellExecution(event => {
        if (event.terminal !== terminal || started) return;
        started = true;
        watch(event.execution).catch(() => {}).then(() => finish(false));
      }),
      api.window.onDidCloseTerminal?.(closed => {
        if (closed === terminal) finish(false);
      }),
      token?.onCancellationRequested(() => finish(false)),
    );
  });
}

module.exports = { READY_TIMEOUT_MS, SETTLE_MS, loadTerminal, markLaunch, createScreen, canWatch, waitForInput };
