/**
 * extensions/vscode/extension.js
 *
 * ACM Memory Viewer 진입점: 서비스 구성, 사이드바·에디터 패널·명령·감시자 등록만 담당한다.
 */

const vscode = require('vscode');
const { selectBackend, resolveRuntimeDir } = require('./src/backend/index.cjs');
const { createViewerHost } = require('./src/webview-host.cjs');
const { registerSidebar } = require('./src/sidebar-provider.cjs');
const { createEditorPanelManager } = require('./src/editor-panel.cjs');
const { createAcmWatcher } = require('./src/watcher.cjs');
const { routeViewerCommand } = require('./src/viewer-commands.cjs');
const { createAgentSessionLauncher } = require('./src/agent-session.cjs');

function getWorkspaceFolders() {
  return (vscode.workspace.workspaceFolders || [])
    .filter((folder) => folder.uri.scheme === 'file')
    .map((folder) => folder.uri.fsPath);
}

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
  const output = vscode.window.createOutputChannel('ACM Memory');
  const log = (msg) => output.appendLine(`[${new Date().toISOString()}] ${msg}`);
  context.subscriptions.push(output);

  /** @type {{ backend: object, info: object } | null} */
  let selected = null;

  function resetBackend(reason) {
    if (selected) {
      log(`[backend] reset: ${reason}`);
      try {
        selected.backend.dispose();
      } catch (_) {}
      selected = null;
    }
  }

  const services = {
    extensionUri: context.extensionUri,
    log,
    getWorkspaceFolders,
    getRuntimeDir: () => resolveRuntimeDir(context.extensionUri.fsPath),
    async getBackend() {
      if (!selected) {
        const folders = getWorkspaceFolders();
        if (!folders.length) {
          throw new Error('Open a workspace folder to use the ACM viewer.');
        }
        const cfg = vscode.workspace.getConfiguration('acm');
        selected = selectBackend({
          extensionDir: context.extensionUri.fsPath,
          mode: cfg.get('backend', 'auto'),
          nodePath: cfg.get('nodePath', 'node') || 'node',
          defaultRoot: folders[0],
          getWorkspaceFolders,
          log,
        });
      }
      return selected.backend;
    },
    openInEditor: (viewState) => editorPanels.show(viewState),
  };

  const viewerHost = createViewerHost(services);
  const editorPanels = createEditorPanelManager({ extensionUri: context.extensionUri, viewerHost });
  const watcher = createAcmWatcher({ broadcast: viewerHost.broadcast, log });
  watcher.refresh();

  const sidebar = registerSidebar(context, viewerHost);

  // 새 작업 등 뷰어 명령의 실행 위치는 에이전트 위치 설정(claudeCode.preferredLocation)을 우선 따른다.
  const agentSessions = createAgentSessionLauncher(vscode);

  context.subscriptions.push(
    vscode.commands.registerCommand('acm.newTask', () =>
      routeViewerCommand('newTask', {
        isTrusted: () => vscode.workspace.isTrusted,
        editor: editorPanels,
        sidebar,
        getPreferredLocation: () => agentSessions.getPreferredViewerLocation(),
        onUntrusted: () =>
          vscode.window.showInformationMessage(
            'ACM Memory is read-only in an untrusted workspace. Trust the workspace to add tasks.'
          ),
      })
        .then((res) => {
          if (!res || !res.ok) return;
          log(
            `[command] acm.newTask -> ${res.target}` +
              (res.source === 'agent' ? ` (agent setting: ${res.agent})` : ' (default: editor tab if open, else sidebar)')
          );
        })
        .catch((err) => log(`[command] acm.newTask failed: ${err && err.message ? err.message : err}`))
    ),
    vscode.commands.registerCommand('acm.openInEditor', () => editorPanels.show(sidebar.getViewState())),
    vscode.commands.registerCommand('acm.refresh', () => viewerHost.rerenderAll()),
    vscode.commands.registerCommand('acm.showBackendInfo', async () => {
      try {
        await services.getBackend();
        output.appendLine(JSON.stringify(selected.info, null, 2));
      } catch (err) {
        output.appendLine(`[backend] unavailable: ${err.message}`);
      }
      output.show(true);
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      resetBackend('workspace folders changed');
      watcher.refresh();
      viewerHost.rerenderAll();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('acm.backend') || e.affectsConfiguration('acm.nodePath')) {
        resetBackend('configuration changed');
      }
      if (e.affectsConfiguration('chat.disableAIFeatures')) {
        viewerHost.rerenderAll();
      }
    }),
    // Claude Code 등 에이전트 확장 설치·제거 시 웹뷰를 다시 그려 새 세션 버튼 가용성을 갱신한다.
    vscode.extensions.onDidChange(() => viewerHost.rerenderAll()),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      viewerHost.broadcast('acm/hostContext', viewerHost.getHostContext());
    }),
    { dispose: () => watcher.dispose() },
    { dispose: () => editorPanels.dispose() },
    { dispose: () => resetBackend('extension deactivated') }
  );

  log(`[activate] ACM Memory Viewer activated (host Node ${process.versions.node})`);
}

function deactivate() {}

module.exports = { activate, deactivate };
