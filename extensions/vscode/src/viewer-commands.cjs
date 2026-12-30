/**
 * extensions/vscode/src/viewer-commands.cjs
 *
 * 뷰 제목줄 등 확장 명령을 웹뷰(viewer-src)에 `acm/command` 알림으로 전달하는 계층.
 * - 웹뷰별 명령 채널: 웹뷰가 `acm/ready`로 연결을 마치기 전에는 명령을 1건으로 합쳐 보류하고, 연결 후 1회 전달한다.
 * - 대상 선택: 에이전트 위치 설정(Claude Code claudeCode.preferredLocation)을 우선 따르고,
 *   정해져 있지 않으면 에디터 패널이 열려 있으면 패널, 없으면 사이드바에서 실행한다.
 * vscode 모듈에 의존하지 않으므로 Node 단독으로 테스트할 수 있다.
 */

const VIEWER_COMMAND_METHOD = 'acm/command';
const VIEWER_COMMANDS = new Set(['newTask']);

/**
 * 웹뷰 1개에 대한 명령 채널을 만든다.
 * @param {(method: string, params: object) => void} post 웹뷰로 JSON-RPC 알림을 보내는 함수
 */
function createCommandChannel(post) {
  let ready = false;
  let pending = null;
  let pendingView = null;

  function deliver(name) {
    post(VIEWER_COMMAND_METHOD, { name });
  }

  return {
    /** 웹뷰가 `acm/ready`를 보내 연결을 마쳤을 때 호출한다. 보류 명령이 있으면 1회 전달한다. */
    markReady() {
      ready = true;
      if (pendingView) {
        post('acm/restoreView', pendingView);
        pendingView = null;
      }
      if (pending) {
        const name = pending;
        pending = null;
        deliver(name);
      }
    },
    /** 웹뷰 문서가 다시 로드되거나 숨겨져 수신 준비가 풀렸을 때 호출한다. */
    reset() {
      ready = false;
    },
    isReady: () => ready,
    restoreView(view) {
      if (!['tasks', 'patterns', 'adrs', 'archive'].includes(view?.tab)) return;
      if (ready) post('acm/restoreView', view);
      else pendingView = view;
    },
    /**
     * 명령을 전달하거나, 준비 전이면 보류한다(여러 번 호출돼도 1건으로 합친다).
     * @returns {boolean} 허용된 명령이면 true
     */
    run(name) {
      if (!VIEWER_COMMANDS.has(name)) return false;
      if (ready) {
        deliver(name);
      } else {
        pending = name;
      }
      return true;
    },
    dispose() {
      pendingView = null;
      ready = false;
      pending = null;
    },
  };
}

const VIEWER_LOCATIONS = new Set(['editor', 'sidebar']);

/** 에이전트 위치 설정 조회 결과를 검증한다. 조회 실패·알 수 없는 값은 null(기본 규칙 폴백). */
function readPreferredLocation(getPreferredLocation) {
  if (typeof getPreferredLocation !== 'function') return null;
  try {
    const pref = getPreferredLocation();
    return pref && VIEWER_LOCATIONS.has(pref.location) ? pref : null;
  } catch (_) {
    return null;
  }
}

/**
 * 뷰어 명령을 실행할 웹뷰를 고른다.
 *   1) 에이전트 위치 설정이 정해져 있으면 그대로 따른다: 'sidebar'면 사이드바, 'editor'면 에디터 패널(없으면 새로 연다).
 *   2) 정해져 있지 않으면 기본 규칙: 에디터 패널이 열려 있으면 패널, 없으면 사이드바.
 * @param {string} name 명령 이름(VIEWER_COMMANDS)
 * @param {object} deps
 * @param {() => boolean} deps.isTrusted Workspace Trust 여부
 * @param {{ isOpen(): boolean, runCommand(name: string): (void|Promise<void>) }} deps.editor
 *   runCommand는 패널이 없으면 새로 연 뒤 명령을 전달한다.
 * @param {{ runCommand(name: string): (void|Promise<void>) }} deps.sidebar
 * @param {() => ({ agent: string, location: 'editor'|'sidebar' } | null)} [deps.getPreferredLocation]
 *   에이전트 위치 설정(agent-session.cjs getPreferredViewerLocation)
 * @param {() => void} [deps.onUntrusted] 신뢰되지 않은 워크스페이스 안내
 * @returns {Promise<{ ok: boolean, target?: 'editor'|'sidebar', source?: 'agent'|'default', agent?: string, reason?: string }>}
 */
async function routeViewerCommand(name, { isTrusted, editor, sidebar, getPreferredLocation, onUntrusted }) {
  if (!VIEWER_COMMANDS.has(name)) return { ok: false, reason: 'unsupported_command' };
  if (!isTrusted()) {
    if (typeof onUntrusted === 'function') onUntrusted();
    return { ok: false, reason: 'untrusted' };
  }
  const pref = readPreferredLocation(getPreferredLocation);
  if (pref) {
    await (pref.location === 'editor' ? editor : sidebar).runCommand(name);
    return { ok: true, target: pref.location, source: 'agent', agent: pref.agent };
  }
  if (editor && editor.isOpen()) {
    await editor.runCommand(name);
    return { ok: true, target: 'editor', source: 'default' };
  }
  await sidebar.runCommand(name);
  return { ok: true, target: 'sidebar', source: 'default' };
}

module.exports = {
  VIEWER_COMMAND_METHOD,
  VIEWER_COMMANDS,
  createCommandChannel,
  routeViewerCommand,
};
