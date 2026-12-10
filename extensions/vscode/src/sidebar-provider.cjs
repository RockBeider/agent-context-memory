/**
 * extensions/vscode/src/sidebar-provider.cjs
 *
 * Activity Bar 'ACM Memory' 컨테이너의 사이드바 웹뷰 (주 화면).
 * retainContextWhenHidden을 쓰지 않고, 숨김/재표시 시 상태는 웹뷰 state(viewer-src)로 복원한다.
 */

const vscode = require('vscode');

const VIEW_ID = 'acm.viewer';

function createSidebarProvider(viewerHost) {
  return {
    /**
     * @param {vscode.WebviewView} webviewView
     */
    resolveWebviewView(webviewView) {
      const attachment = viewerHost.attach(webviewView.webview, { surface: 'sidebar' });
      webviewView.onDidDispose(() => attachment.dispose());
    },
  };
}

function registerSidebar(context, viewerHost) {
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, createSidebarProvider(viewerHost))
  );
}

module.exports = { registerSidebar, VIEW_ID };
