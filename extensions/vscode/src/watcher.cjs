/**
 * extensions/vscode/src/watcher.cjs
 *
 * 워크스페이스별 ACM 저장소(.agents/acm) 변경을 감시해 웹뷰에 acm/dataChanged를 디바운스 브로드캐스트한다.
 */

const vscode = require('vscode');

const DEBOUNCE_MS = 300;
const RELEVANT_PATH = /[\\/]\.agents[\\/]acm[\\/](local[\\/]memory\.db(-wal|-shm|-journal)?|config\.json|task[\\/][^\\/]+\.md|memory[\\/].+\.md)$/i;

function createAcmWatcher({ broadcast, log = () => {} }) {
  /** @type {vscode.FileSystemWatcher[]} */
  let watchers = [];
  let timer = null;
  let lastPath = '';

  function schedule(uri) {
    const fsPath = uri && uri.fsPath ? uri.fsPath : '';
    if (!RELEVANT_PATH.test(fsPath)) return;
    lastPath = fsPath;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      broadcast('acm/dataChanged', { reason: 'fs', path: lastPath });
    }, DEBOUNCE_MS);
  }

  function disposeWatchers() {
    for (const w of watchers) w.dispose();
    watchers = [];
  }

  /**
   * 현재 워크스페이스 폴더 기준으로 감시자를 다시 만든다.
   */
  function refresh() {
    disposeWatchers();
    for (const folder of vscode.workspace.workspaceFolders || []) {
      if (folder.uri.scheme !== 'file') continue;
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(folder, '.agents/acm/**/*')
      );
      watcher.onDidChange(schedule);
      watcher.onDidCreate(schedule);
      watcher.onDidDelete(schedule);
      watchers.push(watcher);
    }
    log(`[watcher] watching ${watchers.length} workspace folder(s)`);
  }

  return {
    refresh,
    dispose() {
      if (timer) clearTimeout(timer);
      disposeWatchers();
    },
  };
}

module.exports = { createAcmWatcher, RELEVANT_PATH };
