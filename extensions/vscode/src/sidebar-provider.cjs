/**
 * extensions/vscode/src/sidebar-provider.cjs
 *
 * Activity Bar 'ACM Memory' 컨테이너의 사이드바 웹뷰 (주 화면).
 * retainContextWhenHidden을 쓰지 않고, 숨김/재표시 시 상태는 웹뷰 state(viewer-src)로 복원한다.
 * 뷰 제목줄 명령(새 작업 등)은 사이드바를 표시한 뒤 웹뷰 연결이 끝나면 전달한다.
 */

const vscode = require('vscode');

const VIEW_ID = 'acm.viewer';

function createSidebarProvider(viewerHost) {
  /** @type {{ view: vscode.WebviewView, attachment: object } | null} */
  let current = null;
  /** 웹뷰가 아직 만들어지지 않았을 때 보류한 명령(1건으로 합침) */
  let pendingCommand = null;

  const provider = {
    /**
     * @param {vscode.WebviewView} webviewView
     */
    resolveWebviewView(webviewView) {
      const attachment = viewerHost.attach(webviewView.webview, { surface: 'sidebar' });
      current = { view: webviewView, attachment };
      // 숨기면 웹뷰 문서가 해제되므로, 다시 표시되어 acm/ready를 보낼 때까지 명령을 보류한다.
      const visSub = webviewView.onDidChangeVisibility(() => {
        if (!webviewView.visible) attachment.resetReady();
      });
      webviewView.onDidDispose(() => {
        visSub.dispose();
        attachment.dispose();
        if (current && current.view === webviewView) current = null;
      });
      if (pendingCommand) {
        const name = pendingCommand;
        pendingCommand = null;
        attachment.runCommand(name);
      }
    },
  };

  /**
   * 사이드바를 표시하고 뷰어 명령을 실행한다.
   * @param {string} name
   */
  async function runCommand(name) {
    if (current) {
      current.attachment.runCommand(name);
      if (!current.view.visible) current.view.show(false);
      return;
    }
    pendingCommand = name;
    // 웹뷰가 없으면 뷰를 열어 resolveWebviewView를 유도한다.
    await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
  }

  return { provider, runCommand, getViewState: () => current?.attachment.getViewState() || {} };
}

/**
 * @returns {{ runCommand(name: string): Promise<void> }}
 */
function registerSidebar(context, viewerHost) {
  const sidebar = createSidebarProvider(viewerHost);
  context.subscriptions.push(vscode.window.registerWebviewViewProvider(VIEW_ID, sidebar.provider));
  return { runCommand: sidebar.runCommand, getViewState: sidebar.getViewState };
}

module.exports = { registerSidebar, VIEW_ID };
