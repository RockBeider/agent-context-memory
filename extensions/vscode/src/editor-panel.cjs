/**
 * extensions/vscode/src/editor-panel.cjs
 *
 * '에디터에서 열기' 보조 명령용 단일 인스턴스 WebviewPanel (넓은 화면 보기).
 */

const vscode = require('vscode');

const PANEL_TYPE = 'acm.editor';
const VALID_TABS = ['tasks', 'patterns', 'adrs', 'archive'];

function createEditorPanelManager({ extensionUri, viewerHost }) {
  let panel = null;
  let attachment = null;

  /**
   * 패널이 없으면 생성하고, 있으면 앞으로 가져온다.
   * @param {object} [viewState]
   */
  function show(viewState = {}) {
    if (panel) {
      attachment.restoreView(viewState);
      panel.reveal(panel.viewColumn || vscode.ViewColumn.Active);
      return;
    }
    const initialTab = VALID_TABS.includes(viewState.tab) ? viewState.tab : 'tasks';
    panel = vscode.window.createWebviewPanel(PANEL_TYPE, 'ACM Memory', vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')],
    });
    panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'acm-activity.svg');
    attachment = viewerHost.attach(panel.webview, { surface: 'editor', initialTab });
    attachment.restoreView(viewState);
    const ownAttachment = attachment;
    // 다른 탭에 가려지면 웹뷰 문서가 해제되므로, 다시 보일 때 acm/ready를 받을 때까지 명령을 보류한다.
    const viewStateSub = panel.onDidChangeViewState((e) => {
      if (!e.webviewPanel.visible) ownAttachment.resetReady();
    });
    panel.onDidDispose(() => {
      viewStateSub.dispose();
      ownAttachment.dispose();
      panel = null;
      attachment = null;
    });
  }

  function isOpen() {
    return Boolean(panel && attachment);
  }

  /**
   * 패널을 앞으로 가져온 뒤(없으면 새로 연다) 뷰어 명령(새 작업 등)을 전달한다.
   * 새로 연 패널은 웹뷰가 acm/ready를 보낼 때까지 명령 채널이 보류했다가 전달한다.
   * @param {string} name
   */
  function runCommand(name) {
    if (!panel || !attachment) show({});
    if (!panel || !attachment) return;
    attachment.runCommand(name);
    panel.reveal(panel.viewColumn || vscode.ViewColumn.Active, false);
  }

  function dispose() {
    if (panel) panel.dispose();
  }

  return { show, isOpen, runCommand, dispose };
}

module.exports = { createEditorPanelManager, PANEL_TYPE };
