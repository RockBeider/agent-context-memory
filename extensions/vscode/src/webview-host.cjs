/**
 * extensions/vscode/src/webview-host.cjs
 *
 * 사이드바(WebviewView)와 에디터 탭(WebviewPanel)이 공유하는 웹뷰 연결 계층:
 * nonce CSP HTML 렌더링, 메시지 라우터 연결, 호스트 API(파일 열기·내보내기·클립보드·에이전트 새 세션) 구현,
 * 브로드캐스트, 웹뷰별 뷰어 명령(acm/command) 전달.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vscode = require('vscode');
const { createMessageRouter } = require('./message-router.cjs');
const { createAgentSessionLauncher } = require('./agent-session.cjs');
const { createCommandChannel } = require('./viewer-commands.cjs');
const { normalizeWorkspaceFolders } = require('./path-guard.cjs');

function createNonce() {
  return crypto.randomBytes(24).toString('base64');
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function resolveLang() {
  return String(vscode.env.language || '').toLowerCase().startsWith('ko') ? 'ko' : 'en';
}

/**
 * @param {object} services extension.js에서 생성한 공용 서비스
 */
function createViewerHost(services) {
  const { extensionUri, log } = services;
  const mediaUri = vscode.Uri.joinPath(extensionUri, 'media');
  /** @type {Set<{ webview: vscode.Webview, render: () => void }>} */
  const live = new Set();
  // 에이전트 새 세션 선택 경로·위치 설정·폴백 사유를 'ACM Memory' 출력 채널에 남긴다.
  const agentSessions = createAgentSessionLauncher(vscode, { log });

  function renderFallbackHtml(message) {
    return `<!DOCTYPE html><html><head><meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'" /></head>
<body style="font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 12px;">
<p><strong>ACM Memory</strong></p><p>${escapeHtml(message)}</p></body></html>`;
  }

  function renderHtml(webview, { surface, initialTab }) {
    const scriptPath = path.join(mediaUri.fsPath, 'viewer.js');
    const stylePath = path.join(mediaUri.fsPath, 'viewer.css');
    if (!fs.existsSync(scriptPath) || !fs.existsSync(stylePath)) {
      return renderFallbackHtml(
        'Viewer assets are missing. Run "node extensions/vscode/scripts/build.cjs" and reload the window.'
      );
    }
    let runtimeDir;
    try {
      runtimeDir = services.getRuntimeDir();
    } catch (err) {
      return renderFallbackHtml(err.message);
    }
    const { renderVsCodeWebviewHtml } = require(path.join(runtimeDir, 'viewer', 'ui-template.cjs'));
    return renderVsCodeWebviewHtml({
      lang: resolveLang(),
      readOnly: !vscode.workspace.isTrusted,
      surface,
      initialTab,
      hostLabel: vscode.env.appName || 'VS Code',
      cspSource: webview.cspSource,
      nonce: createNonce(),
      scriptUri: webview.asWebviewUri(vscode.Uri.joinPath(mediaUri, 'viewer.js')).toString(),
      styleUri: webview.asWebviewUri(vscode.Uri.joinPath(mediaUri, 'viewer.css')).toString(),
    });
  }

  function getHostContext() {
    const folders = services.getWorkspaceFolders();
    // 서버 응답(workspaces[].path)과 같은 표기를 쓰도록 실제 경로(realpath)로 정규화한다.
    // VS Code fsPath는 드라이브 문자가 소문자(d:\)라 그대로 보내면 선택상자 값이 옵션과 어긋난다.
    const realFolders = normalizeWorkspaceFolders(folders);
    return {
      locale: vscode.env.language || 'en',
      activeRootDir: realFolders[0] || folders[0] || '',
      readOnly: !vscode.workspace.isTrusted,
    };
  }

  async function openFile(filePath, isDirectory) {
    const uri = vscode.Uri.file(filePath);
    if (isDirectory) {
      await vscode.commands.executeCommand('revealInExplorer', uri);
      return;
    }
    await vscode.window.showTextDocument(uri, { preview: true });
  }

  async function saveExport({ format, rootDir }) {
    const ext = format === 'html' ? 'html' : 'json';
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(rootDir, `acm-snapshot.${ext}`)),
      filters: ext === 'html' ? { HTML: ['html'] } : { JSON: ['json'] },
      saveLabel: 'Export',
    });
    if (!target) return { ok: true, canceled: true };
    const backend = await services.getBackend();
    await backend.runExport({ format: ext, rootDir, outPath: target.fsPath });
    return { ok: true, path: target.fsPath };
  }

  /**
   * 웹뷰 1개에 HTML·라우터를 연결한다.
   * @returns {vscode.Disposable}
   */
  function attach(webview, { surface, initialTab = 'tasks' }) {
    webview.options = { enableScripts: true, localResourceRoots: [mediaUri] };
    const render = () => {
      webview.html = renderHtml(webview, { surface, initialTab });
    };
    const router = createMessageRouter({
      getBackend: services.getBackend,
      log,
      host: {
        getWorkspaceFolders: services.getWorkspaceFolders,
        isTrusted: () => vscode.workspace.isTrusted,
        getHostContext,
        openFile,
        saveExport,
        copyText: (text) => vscode.env.clipboard.writeText(text),
        openExternal: (url) => vscode.env.openExternal(vscode.Uri.parse(url, true)),
        openInEditor: (viewState) => services.openInEditor(viewState),
        listAgentSessions: () => agentSessions.listAgents(),
        openAgentSession: (agent, text, rootDir) => agentSessions.open(agent, text, rootDir),
        listSessionOpeners: () => agentSessions.listSessionOpeners(),
        resumeAgentSession: (rootDir, session, target) => agentSessions.resume(rootDir, session, target),
      },
    });
    const channel = createCommandChannel((method, params) => {
      webview.postMessage({ jsonrpc: '2.0', method, params: params || {} });
    });
    const entry = {
      webview,
      render: () => {
        channel.reset();
        render();
      },
    };
    live.add(entry);
    let viewState = {};
    const sub = webview.onDidReceiveMessage(async (msg) => {
      if (surface === 'sidebar' && msg?.jsonrpc === '2.0' && msg.method === 'acm/viewState') {
        if (['tasks', 'patterns', 'adrs', 'archive'].includes(msg.params?.tab)) {
          viewState = msg.params;
        }
        return;
      }
      const resp = await router.handle(msg);
      if (resp) webview.postMessage(resp);
      // 웹뷰가 연결(acm/ready)을 마친 뒤에만 보류 중인 뷰어 명령을 전달한다.
      if (resp && !resp.error && msg && msg.method === 'acm/ready') channel.markReady();
    });
    entry.render();
    const disposable = new vscode.Disposable(() => {
      live.delete(entry);
      sub.dispose();
      channel.dispose();
    });
    disposable.restoreView = (view) => channel.restoreView(view);
    disposable.getViewState = () => viewState;
    /** 뷰어 명령(acm/command)을 이 웹뷰에 전달한다. 연결 전이면 보류한다. */
    disposable.runCommand = (name) => channel.run(name);
    /** 웹뷰가 숨겨져 문서가 해제될 때 호출한다(retainContextWhenHidden 미사용). */
    disposable.resetReady = () => channel.reset();
    return disposable;
  }

  function broadcast(method, params) {
    for (const { webview } of live) {
      webview.postMessage({ jsonrpc: '2.0', method, params: params || {} });
    }
  }

  function rerenderAll() {
    for (const { render } of live) render();
  }

  return { attach, broadcast, rerenderAll, getHostContext };
}

module.exports = { createViewerHost };
