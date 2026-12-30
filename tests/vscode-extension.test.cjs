/**
 * tests/vscode-extension.test.cjs
 *
 * VS Code 확장(extensions/vscode/) 회귀 스위트. vscode 모듈 없이 Node 단독으로 실행한다.
 *   1) 매니페스트 무결성  2) .vscodeignore  3) path-guard  4) message-router
 *   5) 백엔드(In-Process / Worker)  6) 확장 빌드  7) npm/dist 배포 격리  8) VSIX 파일 목록(vsce 설치 시)
 *   9) Marketplace / Open VSX 게시 메타데이터 및 release-vscode 워크플로
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { spawnSync } = require('child_process');

const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');

const ROOT_DIR = path.resolve(__dirname, '..');
const EXT_DIR = path.join(ROOT_DIR, 'extensions', 'vscode');
const RUNTIME_SRC = path.join(ROOT_DIR, 'scripts', 'acm');

const { isInside, resolveAllowedRoot, resolveWorkspaceFile, isWithinWorkspaces } = require(
  path.join(EXT_DIR, 'src', 'path-guard.cjs')
);
const {
  createMessageRouter,
  MAX_AGENT_PROMPT_LENGTH,
  RPC_METHOD_NOT_FOUND,
  RPC_INVALID_PARAMS,
  RPC_SERVER_ERROR,
} = require(path.join(EXT_DIR, 'src', 'message-router.cjs'));
const {
  buildClaudeCodeUriComponents,
  isVsCodeProper,
  createAgentSessionLauncher,
  CLAUDE_SIDEBAR_COMMAND,
  CHAT_OPEN_COMMAND,
  CHAT_NEW_COMMAND,
} = require(path.join(EXT_DIR, 'src', 'agent-session.cjs'));
const { canWatch, createScreen, loadTerminal, markLaunch } = require(path.join(EXT_DIR, 'src', 'terminal-ready.cjs'));
const {
  VIEWER_COMMAND_METHOD,
  VIEWER_COMMANDS,
  createCommandChannel,
  routeViewerCommand,
} = require(path.join(EXT_DIR, 'src', 'viewer-commands.cjs'));
const { selectBackend, resolveRuntimeDir } = require(path.join(EXT_DIR, 'src', 'backend', 'index.cjs'));
const { createInProcessBackend } = require(path.join(EXT_DIR, 'src', 'backend', 'in-process.cjs'));
const { createWorkerBackend, probeNode } = require(path.join(EXT_DIR, 'src', 'backend', 'worker.cjs'));

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf-8'));
const MARKETPLACE_PUBLISHER = 'agent-context-memory';
const MARKETPLACE_CATEGORIES = new Set([
  'AI',
  'Azure',
  'Chat',
  'Data Science',
  'Debuggers',
  'Education',
  'Extension Packs',
  'Formatters',
  'Keymaps',
  'Language Packs',
  'Linters',
  'Machine Learning',
  'Notebooks',
  'Other',
  'Programming Languages',
  'SCM Providers',
  'Snippets',
  'Testing',
  'Themes',
  'Visualization',
]);
const toPosix = (p) => String(p).replace(/\\/g, '/');

function seedSqliteWorkspace(dir, title) {
  saveConfig(dir, { storage: { provider: 'sqlite', markdownProjection: false }, language: 'en' });
  const store = createMemoryStore(dir, { lang: 'en', skipProjection: true });
  try {
    return store.upsertTask({ title, status: 'todo', purpose: 'VS Code extension backend smoke test' });
  } finally {
    if (typeof store.close === 'function') store.close();
  }
}

function testManifest() {
  const pkg = readJson(path.join(EXT_DIR, 'package.json'));
  const rootPkg = readJson(path.join(ROOT_DIR, 'package.json'));
  const extensionJs = fs.readFileSync(path.join(EXT_DIR, 'extension.js'), 'utf-8');
  const sidebarSrc = fs.readFileSync(path.join(EXT_DIR, 'src', 'sidebar-provider.cjs'), 'utf-8');

  assert.strictEqual(pkg.version, rootPkg.version, 'Extension version must match root package version');
  assert.ok(pkg.publisher && pkg.name, 'publisher/name required');
  assert.strictEqual(pkg.license, 'MIT');
  assert.ok(pkg.repository && /agent-context-memory/.test(pkg.repository.url), 'repository required (avoids vsce prompt)');
  assert.ok(pkg.engines && /^\^1\.\d+\.\d+$/.test(pkg.engines.vscode), 'engines.vscode required');
  assert.ok(fs.existsSync(path.join(EXT_DIR, pkg.main)), `main entry missing: ${pkg.main}`);

  const viewContainers = pkg.contributes.viewsContainers.activitybar;
  assert.strictEqual(viewContainers.length, 1);
  for (const c of viewContainers) {
    assert.ok(fs.existsSync(path.join(EXT_DIR, c.icon)), `activity bar icon missing: ${c.icon}`);
  }
  const views = pkg.contributes.views[viewContainers[0].id];
  assert.ok(Array.isArray(views) && views.length === 1, 'Exactly one webview view expected');
  assert.strictEqual(views[0].type, 'webview');
  const sidebarViewId = (sidebarSrc.match(/VIEW_ID\s*=\s*'([^']+)'/) || [])[1];
  assert.strictEqual(views[0].id, sidebarViewId, 'contributes.views id must match sidebar-provider VIEW_ID');
  // onView/onCommand 활성화 이벤트는 VS Code 1.74+가 contributes 선언에서 자동 생성하므로 중복 선언하지 않는다.
  assert.deepStrictEqual(pkg.activationEvents, []);

  const declared = new Set(pkg.contributes.commands.map((c) => c.command));
  const registered = new Set([...extensionJs.matchAll(/registerCommand\(\s*'([^']+)'/g)].map((m) => m[1]));
  assert.deepStrictEqual([...declared].sort(), [...registered].sort(), 'Declared and registered commands differ');
  for (const items of Object.values(pkg.contributes.menus || {})) {
    for (const item of items) {
      assert.ok(declared.has(item.command), `Menu references undeclared command: ${item.command}`);
    }
  }

  // 뷰 제목줄 새 작업(+) 아이콘: 맨 앞(navigation@0)에 두고 신뢰된 워크스페이스에서만 노출한다.
  const newTaskCmd = pkg.contributes.commands.find((c) => c.command === 'acm.newTask');
  assert.ok(newTaskCmd, 'acm.newTask command must be declared');
  assert.strictEqual(newTaskCmd.icon, '$(add)');
  assert.strictEqual(newTaskCmd.enablement, 'isWorkspaceTrusted');
  const viewTitle = pkg.contributes.menus['view/title'];
  const newTaskMenu = viewTitle.find((m) => m.command === 'acm.newTask');
  assert.ok(newTaskMenu, 'acm.newTask must be in view/title');
  assert.strictEqual(newTaskMenu.group, 'navigation@0');
  assert.ok(/view == acm\.viewer/.test(newTaskMenu.when) && /isWorkspaceTrusted/.test(newTaskMenu.when));
  const navOrder = viewTitle
    .filter((m) => /^navigation@\d+$/.test(m.group))
    .sort((a, b) => Number(a.group.split('@')[1]) - Number(b.group.split('@')[1]))
    .map((m) => m.command);
  assert.deepStrictEqual(navOrder, ['acm.newTask', 'acm.refresh', 'acm.openInEditor']);
  assert.ok(extensionJs.includes('editorPanels.show(sidebar.getViewState())'));
  assert.ok(sidebarSrc.includes('current?.attachment.getViewState()'));
  const paletteNewTask = (pkg.contributes.menus.commandPalette || []).find((m) => m.command === 'acm.newTask');
  assert.ok(paletteNewTask && /isWorkspaceTrusted/.test(paletteNewTask.when));

  assert.strictEqual(pkg.capabilities.untrustedWorkspaces.supported, 'limited');
  assert.strictEqual(pkg.capabilities.virtualWorkspaces, false);
  const props = pkg.contributes.configuration.properties;
  assert.strictEqual(props['acm.nodePath'].scope, 'machine', 'acm.nodePath must be machine-scoped');
  assert.deepStrictEqual(props['acm.backend'].enum, ['auto', 'inProcess', 'worker']);

  assert.ok(/--no-dependencies/.test(pkg.scripts.package), 'package script must use --no-dependencies');
  assert.ok(/scripts\/build\.cjs/.test(pkg.scripts['vscode:prepublish']), 'vscode:prepublish must run build');
  assert.ok(pkg.devDependencies && /^\d+\.\d+\.\d+$/.test(pkg.devDependencies['@vscode/vsce']), 'vsce must be pinned');
  assert.ok(!pkg.dependencies || Object.keys(pkg.dependencies).length === 0, 'Extension must stay dependency-free');
  assert.ok(fs.existsSync(path.join(EXT_DIR, 'README.md')), 'Extension README.md required');

  console.log('[PASS] 1. Extension manifest integrity verified.');
}

function testVscodeIgnore() {
  const rules = fs
    .readFileSync(path.join(EXT_DIR, '.vscodeignore'), 'utf-8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  for (const required of ['scripts/**', 'node_modules/**', '*.vsix']) {
    assert.ok(rules.includes(required), `.vscodeignore missing: ${required}`);
  }
  for (const rule of rules) {
    assert.ok(!/^(dist|media|src)(\/|$)/.test(rule), `.vscodeignore must not exclude runtime dir: ${rule}`);
    assert.ok(
      !/^(extension\.js|LICENSE|README\.md|CHANGELOG\.md|package\.json)$/.test(rule),
      `.vscodeignore excludes ${rule}`
    );
  }
  console.log('[PASS] 2. .vscodeignore packaging rules verified.');
}

function testPathGuard(tmpBase) {
  const ws = path.join(tmpBase, 'ws');
  const outside = path.join(tmpBase, 'outside');
  fs.mkdirSync(path.join(ws, 'sub'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(ws, 'sub', 'a.txt'), 'a');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 's');

  assert.ok(isInside(ws, path.join(ws, 'sub')));
  assert.ok(!isInside(ws, outside));

  const def = resolveAllowedRoot(undefined, [ws]);
  assert.ok(def.ok && isInside(ws, def.rootDir) && isInside(def.rootDir, ws), 'Default root must be first folder');
  assert.strictEqual(resolveAllowedRoot(undefined, []).reason, 'no_workspace');
  assert.ok(resolveAllowedRoot(path.join(ws, 'sub'), [ws]).ok);
  assert.strictEqual(resolveAllowedRoot(outside, [ws]).reason, 'outside_workspace');
  assert.strictEqual(resolveAllowedRoot(path.join(ws, 'missing'), [ws]).reason, 'not_found');
  assert.strictEqual(resolveAllowedRoot('a\0b', [ws]).reason, 'invalid_path');

  assert.ok(resolveWorkspaceFile(ws, 'sub/a.txt').ok);
  assert.strictEqual(resolveWorkspaceFile(ws, 'sub').isDirectory, true);
  assert.strictEqual(resolveWorkspaceFile(ws, '../outside/secret.txt').reason, 'traversal');
  assert.strictEqual(resolveWorkspaceFile(ws, 'sub/../../outside/secret.txt').reason, 'traversal');
  assert.strictEqual(resolveWorkspaceFile(ws, path.join(outside, 'secret.txt')).reason, 'absolute_path');
  assert.strictEqual(resolveWorkspaceFile(ws, 'C:/Windows/win.ini').reason, 'absolute_path');
  assert.strictEqual(resolveWorkspaceFile(ws, '//server/share/x').reason, 'absolute_path');
  assert.strictEqual(resolveWorkspaceFile(ws, 'nope.txt').reason, 'not_found');

  assert.ok(isWithinWorkspaces(path.join(ws, 'sub'), [ws]));
  assert.ok(!isWithinWorkspaces(outside, [ws]));

  let linked = false;
  try {
    fs.symlinkSync(outside, path.join(ws, 'escape'), 'junction');
    linked = true;
  } catch (err) {
    console.log(`[SKIP] 3. Symlink escape case skipped (cannot create link: ${err.code || err.message}).`);
  }
  if (linked) {
    assert.strictEqual(resolveWorkspaceFile(ws, 'escape/secret.txt').reason, 'symlink_escape');
    assert.strictEqual(resolveAllowedRoot(path.join(ws, 'escape'), [ws]).reason, 'outside_workspace');
  }

  console.log('[PASS] 3. path-guard traversal / absolute / symlink isolation verified.');
}

async function testMessageRouter(tmpBase) {
  const ws = path.join(tmpBase, 'router-ws');
  const outside = path.join(tmpBase, 'router-outside');
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(ws, 'note.md'), '# note');

  let trusted = false;
  const calls = [];
  const opened = [];
  const backend = {
    async callTool(name, args) {
      calls.push({ name, args });
      if (args.action === 'detail' && args.idOrCode === 'linked') {
        return { structuredContent: { item: { uid: 'linked', status: 'todo', code: 'TSK-1', sessions: [
          { agent: 'codex', sessionId: 's1', command: 'codex resume s1', available: false },
          { agent: 'codex', sessionId: '--help', command: '', available: false },
        ] } } };
      }
      if (args.action === 'workspaces') {
        return {
          content: [],
          structuredContent: {
            activeRootDir: outside,
            workspaces: [
              { path: ws, active: false },
              { path: outside, active: true },
            ],
          },
        };
      }
      return { content: [], structuredContent: { ok: true, action: args.action } };
    },
  };
  const externalOpened = [];
  const agentOpened = [];
  const resumed = [];
  let codexFailure;
  const router = createMessageRouter({
    getBackend: async () => backend,
    host: {
      getWorkspaceFolders: () => [ws],
      isTrusted: () => trusted,
      getHostContext: () => ({ trusted }),
      openFile: async (filePath) => opened.push(filePath),
      saveExport: async () => ({ ok: true }),
      copyText: async () => {},
      openInEditor: async () => {},
      openExternal: async (url) => {
        externalOpened.push(url);
        return true;
      },
      listAgentSessions: async () => [
        { id: 'claude-code', label: 'Claude Code', available: false },
        { id: 'vscode-chat', label: 'VS Code Chat', available: true },
        { id: 'codex-cli', label: 'Codex CLI', available: true },
        { id: 'evil-agent', label: 'Evil', available: true },
      ],
      openAgentSession: async (agent, text) => {
        agentOpened.push({ agent, text });
        if (agent === 'codex' && codexFailure) return { ok: false, reason: codexFailure };
        return agent === 'claude-code' ? { ok: false, reason: 'not_installed' } : { ok: true };
      },
      listSessionOpeners: () => ['codex', 'evil-agent'],
      resumeAgentSession: (root, session, target) => {
        resumed.push([root, session.sessionId, target]);
        return { ok: true };
      },
    },
  });
  let seq = 0;
  const rpc = (method, params) => router.handle({ jsonrpc: '2.0', id: ++seq, method, params });
  const viewer = (args) => rpc('tools/call', { name: 'acm_viewer_data', arguments: args });

  assert.strictEqual(await router.handle({ jsonrpc: '2.0', method: 'acm/ready' }), null, 'Notifications ignored');
  assert.strictEqual(await router.handle({ method: 'acm/ready', id: 1 }), null, 'Non JSON-RPC ignored');
  assert.strictEqual((await rpc('acm/evil')).error.code, RPC_METHOD_NOT_FOUND);
  assert.ok((await rpc('acm/ready')).result.capabilities);

  assert.strictEqual(
    (await rpc('tools/call', { name: 'acm_task_delete', arguments: {} })).error.code,
    RPC_INVALID_PARAMS,
    'Only acm_viewer_data may be called'
  );
  assert.strictEqual((await viewer({ action: 'drop_db' })).error.code, RPC_INVALID_PARAMS);

  const read = await viewer({ action: 'overview' });
  assert.ok(read.result, 'Read action must pass in untrusted workspace');
  assert.ok(isInside(ws, calls[calls.length - 1].args.rootDir), 'rootDir must default to workspace');

  const before = calls.length;
  const blockedTranscript = await viewer({ action: 'detail', payload: { transcript: { sessionId: 'test' } } });
  assert.equal(blockedTranscript.error.code, RPC_SERVER_ERROR);
  for (const action of ['session_archive', 'task_upsert', 'task_delete', 'task_complete', 'task_archive', 'task_reorder', 'task_commit', 'compact', 'cloud_setup', 'cloud_auth_status', 'cloud_logout', 'cloud_push', 'cloud_pull', 'cloud_profile']) {
    const res = await viewer({ action, payload: {} });
    assert.strictEqual(res.error && res.error.code, RPC_SERVER_ERROR, `${action} must be blocked when untrusted`);
  }
  for (const action of ['cloud_setup', 'cloud_auth_status', 'cloud_logout', 'cloud_profile']) {
    assert.strictEqual((await viewer({ action, payload: { dryRun: true } })).error.code, RPC_SERVER_ERROR);
  }
  assert.strictEqual(calls.length, before, 'Blocked writes must not reach the backend');
  assert.ok((await viewer({ action: 'cloud_projects' })).result);
  assert.ok((await viewer({ action: 'cloud_profiles' })).result, 'Profile list is a read action');
  for (const action of ['cloud_push', 'cloud_pull']) {
    assert.ok((await viewer({ action, payload: { dryRun: true } })).result);
    assert.strictEqual((await viewer({ action, payload: { dryRun: 'true' } })).error.code, RPC_SERVER_ERROR);
  }
  assert.ok((await viewer({ action: 'compact', payload: { dryRun: true } })).result, 'compact dryRun is read-only');

  assert.strictEqual((await viewer({ action: 'overview', rootDir: outside })).error.code, RPC_INVALID_PARAMS);

  const wsRes = await viewer({ action: 'workspaces' });
  const listed = wsRes.result.structuredContent.workspaces.map((w) => w.path);
  assert.deepStrictEqual(listed, [ws], 'Workspaces outside the open folders must be filtered');
  assert.strictEqual(wsRes.result.structuredContent.activeRootDir, ws);

  trusted = true;
  for (const action of ['cloud_push', 'cloud_pull', 'cloud_setup', 'cloud_auth_status', 'cloud_logout', 'cloud_profile']) {
    assert.ok((await viewer({ action, payload: { dryRun: false } })).result);
  }
  assert.ok((await viewer({ action: 'task_upsert', payload: { title: 'x' } })).result, 'Writes allowed when trusted');

  assert.deepStrictEqual((await rpc('acm/openFile', { relPath: '../x' })).result, { ok: false, reason: 'traversal' });
  assert.deepStrictEqual((await rpc('acm/openFile', { rootDir: outside, relPath: 'a' })).result, {
    ok: false,
    reason: 'outside_workspace',
  });
  assert.deepStrictEqual((await rpc('acm/openFile', { relPath: 'note.md' })).result, { ok: true });
  assert.strictEqual(opened.length, 1);
  assert.strictEqual((await rpc('acm/copyText', { text: 'x'.repeat(1024 * 1024 + 1) })).result.reason, 'too_large');

  assert.strictEqual((await rpc('acm/ready')).result.capabilities.openExternal, true);
  const commitUrl = 'https://github.com/o/r/commit/4c83eb4';
  assert.deepStrictEqual((await rpc('acm/openExternal', { url: commitUrl })).result, { ok: true });
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'https://user:tok@github.com/o/r', 'not a url', '']) {
    assert.deepStrictEqual(
      (await rpc('acm/openExternal', { url: bad })).result,
      { ok: false, reason: 'invalid_url' },
      `openExternal must reject ${bad || '(empty)'}`
    );
  }
  assert.deepStrictEqual(externalOpened, [commitUrl], 'Only the valid http(s) URL may reach the host');

  // 에이전트 새 세션: 허용 목록·빈 값·길이·Workspace Trust 가드 후 호스트 위임
  assert.deepStrictEqual(
    (await rpc('acm/ready')).result.capabilities.agentSessions,
    [
      { id: 'claude-code', label: 'Claude Code', available: false },
      { id: 'vscode-chat', label: 'VS Code Chat', available: true },
      { id: 'codex-cli', label: 'Codex CLI', available: true },
    ],
    'Unknown agents must be filtered from capabilities'
  );
  const agentRpc = (params) => rpc('acm/openAgentSession', params).then((r) => r.result);
  assert.deepStrictEqual(await agentRpc({ agent: 'evil-agent', text: 'x' }), { ok: false, reason: 'unsupported_agent' });
  assert.deepStrictEqual(await agentRpc({ agent: 'vscode-chat', text: '   ' }), { ok: false, reason: 'empty' });
  assert.deepStrictEqual(
    await agentRpc({ agent: 'vscode-chat', text: 'x'.repeat(MAX_AGENT_PROMPT_LENGTH + 1) }),
    { ok: false, reason: 'too_large' }
  );
  trusted = false;
  assert.deepStrictEqual(await agentRpc({ agent: 'vscode-chat', text: 'Run TSK-1' }), { ok: false, reason: 'untrusted' });
  trusted = true;
  assert.strictEqual(agentOpened.length, 0, 'Rejected agent requests must not reach the host');
  assert.deepStrictEqual(await agentRpc({ agent: 'vscode-chat', text: 'Run TSK-1' }), { ok: true });
  assert.deepStrictEqual(await agentRpc({ agent: 'claude-code', text: 'Run TSK-1' }), {
    ok: false,
    reason: 'not_installed',
  });
  assert.deepStrictEqual(agentOpened.map((a) => a.agent), ['vscode-chat', 'claude-code']);
  const launchCalls = [];
  backend.launchRequest = args => {
    launchCalls.push(args);
    return { token: 'private-token', hash: 'private-hash' };
  };
  const launch = { agent: 'codex', text: 'Run TSK-1', taskUid: 'linked', rootDir: ws };
  assert.equal((await agentRpc({ ...launch, taskUid: 'unknown' })).ok, false);
  assert.equal((await agentRpc({ ...launch, text: 'Run TSK-2' })).ok, false);
  assert.ok((await rpc('acm/openAgentSession', { ...launch, rootDir: outside })).error);
  assert.equal(launchCalls.length, 0);
  const openedResult = await agentRpc(launch);
  assert.equal(openedResult.ok, true);
  assert.doesNotMatch(JSON.stringify(openedResult), /private/);
  assert.equal(agentOpened.at(-1).text, 'Run TSK-1\nprivate-token');
  assert.ok((await agentRpc({ ...launch, agent: 'codex-cli' })).ok);
  assert.strictEqual(agentOpened.at(-1).agent, 'codex-cli');
  assert.strictEqual(launchCalls.at(-1).agent, 'codex');
  for (codexFailure of ['existing_draft', 'sidebar_unavailable']) {
    assert.deepStrictEqual(await agentRpc(launch), { ok: false, reason: codexFailure });
    assert.strictEqual(launchCalls.at(-1).revoke, 'private-hash');
  }
  codexFailure = undefined;
  assert.equal((await agentRpc({ ...launch, agent: 'claude-code' })).ok, false);
  assert.equal(launchCalls.at(-1).revoke, 'private-hash');
  const request = { agent: 'codex', sessionId: 's1', taskUid: 'linked', rootDir: ws };
  const resume = async params => (await rpc('acm/resumeAgentSession', params)).result;
  trusted = false;
  assert.equal((await resume(request)).reason, 'untrusted');
  trusted = true;
  assert.equal((await resume({ ...request, sessionId: 's2' })).ok, false);
  assert.equal((await resume({ ...request, taskUid: 'other' })).ok, false);
  assert.equal((await resume(request)).ok, true);
  assert.equal((await resume({ ...request, sessionId: '--help' })).ok, false);
  assert.equal((await resume({ ...request, target: 'terminal' })).ok, true);
  assert.deepEqual(resumed, [[ws, 's1', 'ide'], [ws, 's1', 'terminal']]);
  assert.deepEqual((await rpc('acm/ready')).result.capabilities.sessionOpeners, ['codex']);

  const bareRouter = createMessageRouter({
    getBackend: async () => backend,
    host: { getWorkspaceFolders: () => [ws], isTrusted: () => true, getHostContext: () => ({}) },
  });
  const bareReady = await bareRouter.handle({ jsonrpc: '2.0', id: 1, method: 'acm/ready' });
  assert.deepStrictEqual(bareReady.result.capabilities.agentSessions, [], 'Hosts without launcher expose no agents');
  const bareOpen = await bareRouter.handle({
    jsonrpc: '2.0',
    id: 2,
    method: 'acm/openAgentSession',
    params: { agent: 'claude-code', text: 'x' },
  });
  assert.deepStrictEqual(bareOpen.result, { ok: false, reason: 'unsupported' });

  console.log('[PASS] 4. message-router allowlist, Workspace Trust gate and rootDir guard verified.');
}

/**
 * Claude Code 확장(v2.1.x) URI 핸들러의 prompt 파싱 규칙을 그대로 재현한다.
 * handleUri가 받는 query(디코딩된 Uri.query 구성요소)에서 prompt 값을 꺼내 %XX를 디코딩한다.
 */
function parseClaudeCodePrompt(query) {
  const m = /(?:^|&)prompt=(.*?)(?=&(?:session|windowId)=|$)/s.exec(query);
  if (!m) return undefined;
  const t = m[1];
  return (t.includes(' ') ? t : t.replaceAll('+', ' ')).replace(/%[0-9a-f]{2}(?:%[89ab][0-9a-f])*/gi, (r) => {
    try {
      return decodeURIComponent(r);
    } catch (_) {
      return r;
    }
  });
}

function createFakeVscode({
  appName = 'Visual Studio Code',
  claudeInstalled = true,
  commands,
  disableAI = false,
  claudeLocation,
  failCommand = '',
} = {}) {
  const calls = { openExternal: [], executeCommand: [] };
  const api = {
    env: {
      appName,
      uriScheme: appName.startsWith('Visual Studio Code') ? 'vscode' : 'antigravity',
      openExternal: async (uri) => {
        calls.openExternal.push(uri);
        return true;
      },
    },
    Uri: { from: (components) => ({ ...components }) },
    extensions: {
      getExtension: (id) => (claudeInstalled && id === 'anthropic.claude-code' ? { id } : undefined),
    },
    workspace: {
      getConfiguration: (section) => ({
        get: (key) => {
          if (section === 'chat' && key === 'disableAIFeatures') return disableAI;
          if (section === 'claudeCode' && key === 'preferredLocation') return claudeLocation;
          return undefined;
        },
      }),
    },
    commands: {
      getCommands: async () =>
        commands || [CHAT_OPEN_COMMAND, CHAT_NEW_COMMAND, CLAUDE_SIDEBAR_COMMAND, 'editor.action.format'],
      executeCommand: async (...args) => {
        if (args[0] === failCommand) throw new Error(`${failCommand} failed`);
        calls.executeCommand.push(args);
      },
    },
  };
  return { api, calls };
}

/** 연결된 세션: 확장이 있으면 CLI 없이 URI로 열고, 쓸 수 없을 때만 터미널로 재개한다. */
async function testResumeInIde() {
  const sessionId = '01a29daa-a7d4-75c2-9fbf-628fb2fdc338';
  const { api, calls } = createFakeVscode({ appName: 'Antigravity' });
  const installed = new Set(['anthropic.claude-code', 'openai.chatgpt']);
  const sent = [], logs = [];
  api.workspace.isTrusted = true;
  api.extensions.getExtension = id => (installed.has(id) ? { id } : undefined);
  api.window = { createTerminal: () => ({ show() {}, sendText: text => sent.push(text) }) };
  const launcher = createAgentSessionLauncher(api, { log: message => logs.push(message) });
  const resume = (agent, extra, target) => launcher.resume('.', { agent, sessionId, available: false, ...extra }, target);

  assert.deepEqual(launcher.listSessionOpeners(), ['claude-code', 'codex']);
  for (const agent of ['claude-code', 'codex']) {
    assert.deepEqual(await resume(agent), { ok: true, location: 'ide' });
  }
  assert.deepEqual(calls.openExternal, [
    { scheme: 'antigravity', authority: 'anthropic.claude-code', path: '/open', query: 'session=' + sessionId },
    { scheme: 'antigravity', authority: 'openai.chatgpt', path: '/local/' + sessionId, query: '' },
  ]);
  assert.equal(sent.length, 0);

  // 터미널을 직접 고르거나, 확장이 지원하지 않는 제품·ID이면 URI를 쓰지 않는다.
  const available = true;
  assert.deepEqual(await resume('codex', { available }, 'terminal'), { ok: true, location: 'terminal' });
  assert.equal((await resume('gemini-cli', { available })).location, 'terminal');
  assert.equal((await resume('claude-code', { available, sessionId: 'not-a-uuid' })).location, 'terminal');
  assert.equal((await resume('codex', { sessionId: 'a/../b' })).reason, 'unsupported_session');
  assert.equal(calls.openExternal.length, 2);
  assert.deepEqual(sent, ['codex resume ' + sessionId, 'gemini --resume ' + sessionId, 'claude --resume not-a-uuid']);

  // 취소는 존중하고, 호출 실패는 CLI가 있을 때만 터미널로 대체한다.
  api.env.openExternal = async () => false;
  assert.equal((await resume('codex', { available })).reason, 'host_declined');
  assert.equal(sent.length, 3);
  api.env.openExternal = async () => { throw new Error('private'); };
  assert.equal((await resume('codex')).reason, 'cli_unavailable');
  assert.equal((await resume('codex', { available })).location, 'terminal');
  api.env.openExternal = async () => { api.workspace.isTrusted = false; throw new Error('private'); };
  assert.equal((await resume('codex', { available })).reason, 'untrusted');
  assert.equal(sent.length, 4);
  api.workspace.isTrusted = true;
  installed.clear();
  assert.deepEqual(launcher.listSessionOpeners(), []);
  assert.equal((await resume('claude-code')).reason, 'cli_unavailable');
  assert.ok(!logs.join(' ').includes(sessionId) && !logs.join(' ').includes('private'));
}

async function testAgentSession(tmpBase) {
  {
    const { api, calls } = createFakeVscode({ appName: 'Antigravity' });
    api.workspace.isTrusted = true;
    api.extensions.getExtension = id => id === 'openai.chatgpt' ? { id } : undefined;
    const inputs = [], sent = [], logs = [];
    let blur, outcome = 'filled';
    api.window = {
      state: { focused: true },
      onDidChangeWindowState(fn) {
        blur = () => fn({ focused: false });
        return { dispose() { blur = null; } };
      },
      createTerminal: () => ({ show() {}, sendText: (...args) => sent.push(args) }),
      showInformationMessage: async (_, fill) => fill,
    };
    const options = {
      locate: program => program === 'codex' ? path.resolve(program) : null,
      log: message => logs.push(message),
      fillCodex: async (text, signal) => {
        inputs.push(text);
        if (outcome === 'blur') {
          blur();
          assert.ok(signal.aborted);
          throw new Error(text);
        }
        return outcome;
      },
    };
    const launcher = createAgentSessionLauncher(api, options);
    assert.deepStrictEqual((await launcher.listAgents()).map(a => a.id), ['claude-code', 'codex', 'codex-cli']);
    const onlySidebar = createAgentSessionLauncher(api, { ...options, locate: () => null });
    assert.deepStrictEqual((await onlySidebar.listAgents()).map(a => a.id), ['claude-code', 'codex']);
    const prompt = 'private 한글 + & %\n둘째 줄';
    const open = () => launcher.open('codex', prompt, ROOT_DIR);
    assert.deepStrictEqual(await open(), { ok: true, location: 'sidebar' });
    assert.deepStrictEqual(calls.executeCommand, [['chatgpt.newChat']]);
    assert.deepStrictEqual(inputs, [prompt]);
    assert.strictEqual(blur, null);
    outcome = 'draft';
    assert.strictEqual((await open()).reason, 'existing_draft');
    outcome = 'blur';
    assert.strictEqual((await open()).reason, 'sidebar_unavailable');
    assert.strictEqual(blur, null);
    api.window.state.focused = false;
    assert.strictEqual((await open()).reason, 'sidebar_unavailable');
    api.window.state.focused = true;
    api.workspace.isTrusted = false;
    assert.strictEqual((await open()).reason, 'untrusted');
    assert.strictEqual(inputs.length, 3);
    assert.strictEqual(sent.length + calls.openExternal.length, 0);
    assert.doesNotMatch(logs.join(' '), /private/);
    api.workspace.isTrusted = true;
    assert.ok((await launcher.open('codex-cli', prompt, ROOT_DIR)).ok);
    assert.deepStrictEqual(sent, [[prompt.replace('\n', ' '), false]]);
    api.env.remoteName = 'ssh-remote';
    assert.deepStrictEqual((await onlySidebar.listAgents()).map(a => a.id), ['claude-code']);
  }
  {
    const { api } = createFakeVscode();
    api.workspace.isTrusted = true;
    const sent = [];
    const terminals = [];
    api.window = {
      createTerminal(options) {
        assert.ok(!JSON.stringify(options).includes('private'));
        const terminal = { options, show() {}, sendText: (...args) => sent.push(args) };
        terminals.push(terminal);
        return terminal;
      },
      showInformationMessage: async (_, fill) => fill,
    };
    const launcher = createAgentSessionLauncher(api, { locate: program => path.resolve(program) });
    assert.deepEqual((await launcher.listAgents()).map(a => a.id).sort(),
      require('../scripts/acm/session-adapters.cjs').sessionProducts.slice().sort());
    for (const agent of ['codex', 'gemini-cli']) {
      assert.ok((await launcher.open(agent, 'private\r\ntext\x1b', ROOT_DIR)).ok);
      assert.deepEqual(sent.at(-1), ['private text ', false]);
    }
    if (process.platform === 'win32') {
      // 실제 cmd.exe에서 공백이 있는 경로와 일반 경로를 모두 실행한다.
      for (const [name, agent, supportsFlag] of [
        ['codex.cmd', 'codex', false],
        ['Codex CLI.cmd', 'codex', true],
        ['Gemini CLI.bat', 'gemini-cli', true],
      ]) {
        const file = path.join(tmpBase, name);
        // 내장 CLI는 도움말을 표시해도 백그라운드 서버로 시작하면 종료될 수 있다.
        const standalone = agent === 'codex' && supportsFlag;
        fs.writeFileSync(file, [
          '@echo off',
          'if "%1"=="--help" (',
          supportsFlag ? '  echo   --no-daemon' : '  echo   --version',
          '  exit /b 0',
          ')',
          standalone ? 'if not "%1"=="--no-daemon" exit /b 1' : 'if not "%1"=="" exit /b 1',
          'echo ready',
          '',
        ].join('\r\n'));
        const batch = createAgentSessionLauncher(api, { locate: () => file });
        assert.ok((await batch.open(agent, 'private', ROOT_DIR)).ok);
        const { shellPath, shellArgs } = terminals.at(-1).options;
        assert.deepStrictEqual(shellArgs, ['/d', '/c', file, ...(standalone ? ['--no-daemon'] : [])]);
        const probe = spawnSync(shellPath, shellArgs, { encoding: 'utf8', timeout: 5000 });
        assert.strictEqual(probe.status, 0, probe.stderr);
        assert.strictEqual(probe.stdout.trim(), 'ready');
      }
      const unsafe = createAgentSessionLauncher(api, { locate: () => path.join(tmpBase, 'a&b.cmd') });
      assert.strictEqual((await unsafe.open('codex', 'private', ROOT_DIR)).reason, 'unsupported_path');
    }

    // 확인 대기 중 대상 터미널을 닫으면 늦게 누른 알림으로 프롬프트가 입력되지 않는다.
    let confirm, close, notify;
    const waiting = new Promise(resolve => { notify = resolve; });
    api.window.showInformationMessage = (_, fill) => new Promise(resolve => {
      confirm = () => resolve(fill);
      notify();
    });
    api.window.onDidCloseTerminal = fn => {
      close = fn;
      return { dispose() { close = null; } };
    };
    const before = sent.length;
    const pending = launcher.open('codex', 'private', ROOT_DIR);
    await waiting;
    close(terminals.at(-1));
    assert.strictEqual((await pending).ok, false);
    assert.strictEqual(close, null);
    confirm();
    await Promise.resolve();
    assert.strictEqual(sent.length, before);
  }
  const commands = [];
  const launcher = createAgentSessionLauncher({
    workspace: { isTrusted: true },
    window: { createTerminal: () => ({ show() {}, sendText: text => commands.push(text) }) },
  });
  for (const agent of ['codex', 'claude-code', 'gemini-cli']) {
    assert.ok((await launcher.resume('.', { agent, sessionId: 'safe-id', available: true })).ok);
    assert.ok(!(await launcher.resume('.', { agent, sessionId: 'id;other', available: true })).ok);
    assert.equal((await launcher.resume('.', { agent, sessionId: 'safe-id', available: false })).reason, 'cli_unavailable');
  }
  assert.deepEqual(commands, ['codex resume safe-id', 'claude --resume safe-id', 'gemini --resume safe-id']);
  await testResumeInIde();
  const samples = [
    'ACM 태스크 TSK-VD4007 ("VS Code VSIX 뷰어") 작업을 진행해줘.\n- 목적: a+b & c=d %20 100%\n\n끝',
    'no-spaces+plus&session=fake',
    'Proceed with ACM task TSK-1 ("x").',
  ];
  for (const prompt of samples) {
    const c = buildClaudeCodeUriComponents('vscode', prompt);
    assert.deepStrictEqual([c.scheme, c.authority, c.path], ['vscode', 'anthropic.claude-code', '/open']);
    assert.ok(!/[&\s]/.test(c.query.slice('prompt='.length)), 'prompt value must be fully percent-encoded');
    assert.strictEqual(parseClaudeCodePrompt(c.query), prompt, 'Claude Code must recover the exact prompt');
  }
  assert.strictEqual(buildClaudeCodeUriComponents('cursor', 'x').scheme, 'cursor', 'IDE uriScheme must be used');

  assert.strictEqual(isVsCodeProper('Visual Studio Code'), true);
  assert.strictEqual(isVsCodeProper('Visual Studio Code - Insiders'), true);
  for (const fork of ['Cursor', 'Antigravity', 'VSCodium', '']) {
    assert.strictEqual(isVsCodeProper(fork), false, `${fork || '(empty)'} must not expose VS Code Chat`);
  }

  // VS Code 본체 + Claude Code 설치
  {
    const { api, calls } = createFakeVscode();
    const launcher = createAgentSessionLauncher(api);
    assert.deepStrictEqual(await launcher.listAgents(), [
      { id: 'claude-code', label: 'Claude Code', available: true },
      { id: 'vscode-chat', label: 'VS Code Chat', available: true },
    ]);
    assert.deepStrictEqual(await launcher.open('claude-code', 'Run TSK-1'), { ok: true, location: 'panel' });
    assert.strictEqual(calls.executeCommand.length, 0, 'Default panel location must use the URI handler only');
    assert.deepStrictEqual(calls.openExternal[0], {
      scheme: 'vscode',
      authority: 'anthropic.claude-code',
      path: '/open',
      query: 'prompt=Run%20TSK-1',
    });
    assert.deepStrictEqual(await launcher.open('vscode-chat', 'Run TSK-1'), { ok: true });
    assert.deepStrictEqual(calls.executeCommand, [
      [CHAT_OPEN_COMMAND],
      [CHAT_NEW_COMMAND],
      [CHAT_OPEN_COMMAND, { mode: 'agent', query: 'Run TSK-1', isPartialQuery: true }],
    ]);
    assert.deepStrictEqual(await launcher.open('cline', 'x'), { ok: false, reason: 'unsupported_agent' });
  }

  // claudeCode.preferredLocation = sidebar: 사이드바 명령으로 새 세션, 명령 부재·실패 시 URI 폴백
  {
    const { api, calls } = createFakeVscode({ claudeLocation: 'sidebar' });
    const launcher = createAgentSessionLauncher(api);
    assert.strictEqual(launcher.getClaudePreferredLocation(), 'sidebar');
    assert.deepStrictEqual(await launcher.open('claude-code', 'Run TSK-1'), { ok: true, location: 'sidebar' });
    assert.deepStrictEqual(calls.executeCommand, [[CLAUDE_SIDEBAR_COMMAND, { prompt: 'Run TSK-1' }]]);
    assert.strictEqual(calls.openExternal.length, 0, 'Sidebar path must not also open an editor tab');
  }
  for (const opts of [
    { claudeLocation: 'sidebar', commands: [CHAT_OPEN_COMMAND, CHAT_NEW_COMMAND] },
    { claudeLocation: 'sidebar', failCommand: CLAUDE_SIDEBAR_COMMAND },
  ]) {
    const { api, calls } = createFakeVscode(opts);
    const res = await createAgentSessionLauncher(api).open('claude-code', 'Run TSK-1');
    assert.deepStrictEqual(res, { ok: true, location: 'panel' }, `URI fallback expected for ${JSON.stringify(opts)}`);
    assert.strictEqual(calls.openExternal.length, 1);
  }
  {
    const { api } = createFakeVscode({ claudeLocation: 'panel' });
    assert.strictEqual(createAgentSessionLauncher(api).getClaudePreferredLocation(), 'panel');
  }

  // 진단 로그: 선택 경로·preferredLocation 값·사이드바 실패 사유·URI 폴백 여부를 기록하고 프롬프트 본문은 남기지 않는다
  {
    const secret = 'Run TSK-1 secret-prompt-body';
    const runWithLog = async (opts, agent, mutate) => {
      const logs = [];
      const { api } = createFakeVscode(opts);
      if (mutate) mutate(api);
      const res = await createAgentSessionLauncher(api, { log: (m) => logs.push(m) }).open(agent, secret);
      assert.ok(logs.length > 0, `diagnostic log expected for ${agent} ${JSON.stringify(opts)}`);
      assert.ok(logs.every((m) => m.startsWith('[agent-session] ')), 'log lines must carry the [agent-session] prefix');
      assert.ok(!logs.some((m) => m.includes('secret-prompt-body')), 'prompt body must not be logged');
      return { res, text: logs.join('\n') };
    };

    let out = await runWithLog({}, 'claude-code');
    assert.match(out.text, /claudeCode\.preferredLocation=undefined -> panel/);
    assert.match(out.text, new RegExp(`promptLength=${secret.length}`));
    assert.match(out.text, /opened via URI handler \(vscode:\/\/anthropic\.claude-code\/open\) -> editor tab/);
    assert.doesNotMatch(out.text, /falling back/);

    out = await runWithLog({ claudeLocation: 'sidebar' }, 'claude-code');
    assert.match(out.text, /claudeCode\.preferredLocation="sidebar" -> sidebar/);
    assert.match(out.text, /opened via claude-vscode\.sidebar\.open -> sidebar/);
    assert.doesNotMatch(out.text, /URI handler/);

    out = await runWithLog({ claudeLocation: 'sidebar', commands: [CHAT_OPEN_COMMAND, CHAT_NEW_COMMAND] }, 'claude-code');
    assert.match(out.text, /unavailable \(command_missing\); falling back to URI handler/);
    assert.match(out.text, /opened via URI handler/);

    out = await runWithLog({ claudeLocation: 'sidebar', failCommand: CLAUDE_SIDEBAR_COMMAND }, 'claude-code');
    assert.match(out.text, /unavailable \(command_failed\); falling back to URI handler/);

    out = await runWithLog({}, 'claude-code', (api) => {
      api.env.openExternal = async () => false;
    });
    assert.deepStrictEqual(out.res, { ok: false, reason: 'host_declined' });
    assert.match(out.text, /URI handler declined by host/);

    out = await runWithLog({ claudeInstalled: false }, 'claude-code');
    assert.match(out.text, /open claude-code: not installed/);

    out = await runWithLog({}, 'vscode-chat');
    assert.match(out.text, /open vscode-chat: workbench\.action\.chat\.open -> workbench\.action\.chat\.newChat/);
    assert.match(out.text, /vscode-chat: opened new chat session/);

    out = await runWithLog({ appName: 'Antigravity' }, 'vscode-chat');
    assert.match(out.text, /open vscode-chat: unavailable \(appName="Antigravity"/);

    out = await runWithLog({}, 'cline');
    assert.match(out.text, /open "cline": unsupported agent/);

    // log 함수가 throw해도 세션 열기는 영향받지 않는다
    const { api } = createFakeVscode();
    const res = await createAgentSessionLauncher(api, {
      log: () => {
        throw new Error('output channel disposed');
      },
    }).open('claude-code', 'x');
    assert.deepStrictEqual(res, { ok: true, location: 'panel' });
  }

  // 포크 IDE + Claude Code 미설치: Claude Code는 비활성 노출, VS Code Chat은 숨김
  {
    const { api, calls } = createFakeVscode({ appName: 'Antigravity', claudeInstalled: false });
    const launcher = createAgentSessionLauncher(api);
    assert.deepStrictEqual(await launcher.listAgents(), [
      { id: 'claude-code', label: 'Claude Code', available: false },
    ]);
    assert.deepStrictEqual(await launcher.open('claude-code', 'x'), { ok: false, reason: 'not_installed' });
    assert.deepStrictEqual(await launcher.open('vscode-chat', 'x'), { ok: false, reason: 'not_installed' });
    assert.strictEqual(calls.openExternal.length + calls.executeCommand.length, 0);
  }

  // VS Code 본체여도 AI 기능 비활성화 또는 채팅 명령 부재 시 VS Code Chat 숨김
  for (const opts of [{ disableAI: true }, { commands: [CHAT_OPEN_COMMAND] }]) {
    const { api } = createFakeVscode(opts);
    const ids = (await createAgentSessionLauncher(api).listAgents()).map((a) => a.id);
    assert.deepStrictEqual(ids, ['claude-code'], `VS Code Chat must be hidden for ${JSON.stringify(opts)}`);
  }

  console.log('[PASS] 4-b. Agent session launcher (Claude Code URI / VS Code Chat commands) verified.');
}

/** 터미널 CLI의 입력 준비 감지: 실제 VS Code·Antigravity IDE에서 녹화한 시작 출력으로 판정과 자동 채우기를 확인한다. */
async function testTerminalReady(tmpBase) {
  const startups = readJson(path.join(__dirname, 'fixtures', 'terminal-startup.json'));

  // 출력 조각마다 빈 입력창으로 판정하는지(1) 확인한다. 질문 화면이 뜨기 직전에도 빈 입력창이 잠깐 보인다.
  const expected = {
    'vscode-codex-ready': '0000110',
    'antigravity-codex-ready': '000110',
    'codex-slow-start': '00001',
    'vscode-codex-sandbox-question': '00000',
    'antigravity-codex-sandbox-question': '000',
    'codex-login': '0',
    'codex-config-error': '0',
    'vscode-gemini-ready': '00001110',
    'antigravity-gemini-ready': '0001110',
    'vscode-gemini-ide-question': '00001110',
    'antigravity-gemini-ide-question': '0001110',
    'gemini-login': '000000',
    'gemini-trust-question': '000100',
    'gemini-terminal-question': '000100',
  };
  assert.deepStrictEqual(Object.keys(startups).sort(), Object.keys(expected).sort());
  for (const [name, startup] of Object.entries(startups)) {
    const screen = createScreen(loadTerminal(), startup);
    let states = '';
    for (const chunk of startup.chunks) {
      await screen.write(chunk, startup);
      states += Number(screen.isReady(startup.agent));
    }
    screen.dispose();
    assert.strictEqual(states, expected[name], name);
  }

  // 녹화에 없는 화면: 커서를 맨 앞으로 옮긴 초안, 입력창 아래에 함께 보이는 질문 상자.
  const extra = [
    ['antigravity-codex-ready', '\x1b[1mdraft\x1b[22m'],
    ['antigravity-gemini-ready', '\x1b[15;1H│ ● 1. Yes'],
  ];
  for (const [name, data] of extra) {
    const startup = startups[name];
    const screen = createScreen(loadTerminal(), startup);
    for (const chunk of startup.chunks.slice(0, startup.filledAt)) await screen.write(chunk, startup);
    assert.ok(screen.isReady(startup.agent), name);
    await screen.write(`\x1b7${data}\x1b8`, startup);
    assert.strictEqual(screen.isReady(startup.agent), false, name);
    screen.dispose();
  }

  const SETTLE = 60;
  const tick = ms => new Promise(resolve => setTimeout(resolve, ms));
  /** 녹화한 출력을 내보내는 가짜 터미널로 자동 채우기 전체 흐름을 실행한다. */
  const start = (name, { timeoutMs = 2000, size, chunks, choose } = {}) => {
    const startup = startups[name];
    const { api } = createFakeVscode({ appName: 'Antigravity' });
    const sent = [], buttons = [], logs = [], listeners = { start: new Set(), close: new Set() };
    let push, cancel, terminal;
    const queue = [];
    const on = set => fn => {
      set.add(fn);
      return { dispose: () => set.delete(fn) };
    };
    api.workspace.isTrusted = true;
    api.ProgressLocation = { Notification: 15 };
    api.window = {
      createTerminal(options) {
        terminal = {
          options, show() {}, sendText: (...args) => sent.push(args),
          dimensions: size === null ? undefined : { columns: startup.columns, rows: startup.rows },
        };
        return terminal;
      },
      onDidStartTerminalShellExecution: on(listeners.start),
      onDidCloseTerminal: on(listeners.close),
      withProgress: (options, task) => task({}, { onCancellationRequested(fn) { cancel = fn; return { dispose() {} }; } }),
      showInformationMessage: (_, fill) => new Promise(resolve => buttons.push(() => resolve(fill))),
    };
    const launcher = createAgentSessionLauncher(api, {
      locate: program => path.resolve(program), log: message => logs.push(message), readyOptions: { timeoutMs, settleMs: SETTLE },
    });
    const result = launcher.open(startup.agent, 'private\nprompt', ROOT_DIR);
    const write = data => {
      queue.push(data);
      push?.();
    };
    async function* read() {
      for (;;) {
        while (queue.length) yield queue.shift();
        await new Promise(resolve => { push = resolve; });
      }
    }
    const begin = async () => {
      for (let i = 0; !listeners.start.size && i < 700; i++) await tick(10);
      // 다른 터미널의 실행은 무시해야 한다.
      for (const fn of [...listeners.start]) fn({ terminal: {}, execution: { read: () => { throw new Error('other'); } } });
      for (const fn of [...listeners.start]) fn({ terminal, execution: { read } });
      for (const chunk of chunks || startup.chunks.slice(0, startup.filledAt)) write(chunk);
    };
    return {
      result, begin, sent, buttons, logs, listeners, write, api,
      cancel: () => cancel(),
      close() {
        terminal.exitStatus = { code: 1 };
        for (const fn of [...listeners.close]) fn(terminal);
      },
    };
  };
  const filled = [['private prompt', false]];
  const waitForButton = async run => {
    for (let i = 0; !run.buttons.length && i < 200; i++) await tick(10);
    assert.strictEqual(run.buttons.length, 1, 'manual button expected');
  };

  const cases = [
    // 정상 시작: 버튼 없이 한 번만 채우고 전송하지 않는다.
    ...['vscode-codex-ready', 'antigravity-codex-ready', 'vscode-gemini-ready', 'antigravity-gemini-ready'].map(name => async () => {
      const run = start(name);
      await run.begin();
      assert.deepStrictEqual(await run.result, { ok: true });
      for (const chunk of startups[name].chunks) run.write(chunk);
      await tick(SETTLE * 2);
      assert.deepStrictEqual(run.sent, filled, name);
      assert.strictEqual(run.buttons.length + run.listeners.start.size + run.listeners.close.size, 0);
      assert.doesNotMatch(run.logs.join(' '), /private/);
    }),
    // 준비 지연: 초기화가 끝날 때까지 채우지 않는다.
    async () => {
      const { chunks } = startups['codex-slow-start'];
      const run = start('codex-slow-start', { chunks: chunks.slice(0, -1) });
      await run.begin();
      await tick(SETTLE * 3);
      assert.strictEqual(run.sent.length, 0);
      run.write(chunks.at(-1));
      assert.ok((await run.result).ok);
      assert.deepStrictEqual(run.sent, filled);
    },
    // 질문·로그인 화면: 자동으로 채우지 않고 버튼을 보여주며, 버튼으로 한 번만 채운다.
    ...['vscode-codex-sandbox-question', 'antigravity-gemini-ide-question', 'gemini-trust-question', 'gemini-login', 'codex-login'].map(name => async () => {
      const run = start(name, { timeoutMs: 400 });
      await run.begin();
      await waitForButton(run);
      assert.strictEqual(run.sent.length, 0, name);
      run.buttons[0]();
      assert.ok((await run.result).ok);
      assert.deepStrictEqual(run.sent, filled, name);
    }),
    // 버튼이 나온 뒤 입력창이 준비돼도 자동으로 채우지 않는다.
    async () => {
      const { chunks } = startups['codex-slow-start'];
      const run = start('codex-slow-start', { chunks: chunks.slice(0, -1), timeoutMs: 150 });
      await run.begin();
      await waitForButton(run);
      run.write(chunks.at(-1));
      await tick(SETTLE * 3);
      assert.strictEqual(run.sent.length, 0);
      run.close();
      assert.strictEqual((await run.result).reason, 'cancelled');
    },
    // 사용자가 먼저 입력한 초안이 있으면 채우지 않는다.
    ...['antigravity-codex-ready', 'vscode-gemini-ready'].map(name => async () => {
      const run = start(name, { chunks: startups[name].chunks, timeoutMs: 400 });
      await run.begin();
      await waitForButton(run);
      assert.strictEqual(run.sent.length, 0, name);
      run.close();
      await run.result;
    }),
    // 기다리는 동안 터미널이 닫히면 버튼도 보여주지 않는다.
    async () => {
      const run = start('antigravity-codex-ready');
      await run.begin();
      run.close();
      assert.strictEqual((await run.result).reason, 'cancelled');
      await tick(SETTLE * 2);
      assert.strictEqual(run.sent.length + run.buttons.length, 0);
    },
    // 입력창이 나오기 전에 닫혀도 제한 시간까지 기다리지 않고 바로 끝낸다.
    async () => {
      const run = start('codex-login', { timeoutMs: 60000 });
      await run.begin();
      run.close();
      assert.strictEqual((await run.result).reason, 'cancelled');
      assert.strictEqual(run.buttons.length, 0);
    },
    // 알림에서 취소하거나 터미널 크기를 알 수 없으면 바로 버튼을 보여준다.
    ...[{}, { size: null }].map(options => async () => {
      const run = start('codex-slow-start', { chunks: [startups['codex-slow-start'].chunks[0]], ...options });
      await run.begin();
      if (options.size !== null) run.cancel();
      await waitForButton(run);
      run.close();
      await run.result;
      assert.strictEqual(run.sent.length, 0);
    }),
    // 기다리는 동안 워크스페이스 신뢰가 해제되면 채우지 않는다.
    async () => {
      const run = start('antigravity-gemini-ready');
      await run.begin();
      run.api.workspace.isTrusted = false;
      assert.strictEqual((await run.result).reason, 'cancelled');
      assert.strictEqual(run.sent.length, 0);
    },
  ];
  // 끝나지 않는 Promise만 남으면 Node가 종료 코드 0으로 끝나므로 경우마다 제한 시간을 둔다.
  await Promise.all(cases.map(async (run, index) => {
    let timer;
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`terminal case ${index} did not finish`)), 10000);
    });
    try {
      await Promise.race([run(), limit]);
    } finally {
      clearTimeout(timer);
    }
  }));

  // 출력을 읽는 API가 없는 IDE는 실행 방식을 바꾸지 않는다.
  assert.strictEqual(canWatch({ window: {} }, 'codex'), false);
  assert.strictEqual(markLaunch({}, 'C:\\a&b\\codex.cmd', [], 'win32'), null);

  // 실제 셸에서 신호를 먼저 내보내고, 공백이 있는 경로의 CLI를 인자와 종료 코드까지 그대로 실행한다.
  const dir = path.join(tmpBase, 'marked launch');
  fs.mkdirSync(dir, { recursive: true });
  const windows = process.platform === 'win32';
  const file = path.join(dir, windows ? 'Codex CLI.cmd' : 'codex');
  fs.writeFileSync(file, windows ? '@echo off\r\necho ready %1\r\nexit /b 3\r\n' : '#!/bin/sh\necho "ready $1"\nexit 3\n', { mode: 0o755 });
  const { shellPath, shellArgs, env } = markLaunch({ name: 'x' }, file, ['--no-daemon']);
  const probe = spawnSync(shellPath, windows ? [shellArgs] : shellArgs, {
    encoding: 'utf8', timeout: 5000, env: { ...process.env, ...env }, windowsVerbatimArguments: true,
  });
  const program = path.parse(file).name.replace(' ', '');
  assert.match(probe.stdout, new RegExp('^\\x1b\\]633;A\\x07\\x1b\\]633;B\\x07\\x1b\\]633;E;' + program + '\\x07\\x1b\\]633;C\\x07ready "?--no-daemon"?\\s*$'));
  assert.strictEqual(probe.status, 3);

  console.log('[PASS] 4-c. Terminal input readiness detection and one-time prompt fill verified.');
}

async function testBackends(tmpBase) {
  const ws = path.join(tmpBase, 'backend-ws');
  fs.mkdirSync(ws, { recursive: true });
  const task = seedSqliteWorkspace(ws, 'VSIX Backend Probe Task');
  const { report } = require('../scripts/acm/session-hook.cjs');
  const original = require('../scripts/acm/session-launch.cjs').launchRequest({ rootDir: ws, agent: 'codex', taskUid: task.uid });
  assert.ok(report('codex', { hook_event_name: 'UserPromptSubmit', cwd: ws,
    session_id: 'original', prompt: original.token }, ws));
  const initial = createMemoryStore(ws, { skipProjection: true });
  try {
    require('../scripts/acm/storage/checkpoints.cjs').checkpoint(initial, task.uid, {
      patch: { expectedVersion: 0, agent: 'codex', sessionId: 'original', next: '회귀 검증' },
    });
  } finally { initial.close(); }
  const getWorkspaceFolders = () => [ws];
  async function checkLaunch(backend) {
    let delivered;
    const router = createMessageRouter({
      getBackend: async () => backend,
      host: { isTrusted: () => true, getWorkspaceFolders, openAgentSession(agent, text) {
        delivered = text;
        return { ok: true };
      } },
    });
    const response = await router.handle({ jsonrpc: '2.0', id: 1, method: 'acm/openAgentSession',
      params: { rootDir: ws, agent: 'codex', taskUid: task.uid, text: '실행 ' + task.code } });
    assert.ok(response.result?.ok, JSON.stringify(response));
    const launch = require('../scripts/acm/session-launch.cjs').parseLaunch(delivered);
    assert.equal(launch.code, task.code);
    assert.ok(await backend.launchRequest({ rootDir: ws, revoke: launch.hash }));
    assert.equal(await backend.launchRequest({ rootDir: ws, revoke: launch.hash }), false);
    const detail = await backend.callTool('acm_viewer_data', {
      action: 'detail', scope: 'project', kind: 'task', idOrCode: task.uid, rootDir: ws, payload: { handoff: true },
    });
    const prompt = detail.structuredContent.item.prompt;
    assert.match(prompt, /회귀 검증/);
    const transfer = text => router.handle({ jsonrpc: '2.0', id: 2, method: 'acm/openAgentSession',
      params: { rootDir: ws, agent: 'claude-code', taskUid: task.uid, handoff: true, text } });
    assert.equal((await transfer(prompt + ' 변조')).result.reason, 'stale_handoff');
    assert.ok((await transfer(prompt)).result.ok);
    assert.ok(delivered.startsWith(prompt));
    const event = { session_id: 'new-' + backend.kind, cwd: ws, hook_event_name: 'UserPromptSubmit', prompt: delivered };
    assert.ok(report('claude-code', event, ws));
    assert.equal(report('claude-code', event, ws), false);
    const after = createMemoryStore(ws, { skipProjection: true });
    try {
      const linked = after.listTaskSessions(task.uid);
      assert.ok(linked.some(row => row.sessionId === 'original'));
      assert.ok(linked.some(row => row.sessionId === event.session_id));
      assert.equal(after.getTask(task.uid).status, task.status);
    } finally { after.close(); }
  }

  const fakeExt = path.join(tmpBase, 'fake-ext');
  fs.mkdirSync(path.join(fakeExt, 'dist', 'acm'), { recursive: true });
  fs.writeFileSync(path.join(fakeExt, 'dist', 'acm', 'mcp-server.cjs'), '');
  assert.strictEqual(resolveRuntimeDir(fakeExt), path.join(fakeExt, 'dist', 'acm'), 'Packaged runtime preferred');
  assert.strictEqual(
    toPosix(resolveRuntimeDir(path.join(ROOT_DIR, 'extensions', 'no-such-ext'))),
    toPosix(RUNTIME_SRC),
    'Falls back to repository scripts/acm during development'
  );
  assert.throws(() => resolveRuntimeDir(path.join(tmpBase, 'a', 'b', 'c')), /ACM runtime not found/);

  // 병렬 테스트 부하(npm test concurrency=5)에서는 Node 콜드 스타트가 기본 5초를 넘길 수 있어 여유 있는 타임아웃을 주입한다.
  const probe = probeNode(process.execPath, { timeoutMs: 60000 });
  assert.ok(
    probe.ok && probe.version === process.versions.node,
    `probeNode must accept current Node: ${JSON.stringify(probe)}`
  );
  assert.strictEqual(probeNode(path.join(tmpBase, 'no-such-node')).ok, false);

  const assertItems = (result, label) => {
    assert.ok(result && Array.isArray(result.content), `${label}: missing content`);
    const text = result.content.map((c) => c.text || '').join('\n');
    assert.ok(text.includes('VSIX Backend Probe Task'), `${label}: seeded task not listed`);
  };

  const inProc = createInProcessBackend({ runtimeDir: RUNTIME_SRC, defaultRoot: ws, getWorkspaceFolders });
  try {
    assert.strictEqual(inProc.kind, 'inProcess');
    await checkLaunch(inProc);
    assertItems(await inProc.callTool('acm_viewer_data', { action: 'items', tab: 'tasks', rootDir: ws }), 'inProcess');
    const overview = await inProc.callTool('acm_viewer_data', { action: 'overview', rootDir: ws });
    assert.strictEqual(overview.structuredContent.provider, 'sqlite');
  } finally {
    inProc.dispose();
  }

  const worker = createWorkerBackend({
    runtimeDir: RUNTIME_SRC,
    defaultRoot: ws,
    nodePath: process.execPath,
    getWorkspaceFolders,
    requestTimeoutMs: 60000,
  });
  try {
    assert.strictEqual(worker.kind, 'worker');
    await checkLaunch(worker);
    assertItems(await worker.callTool('acm_viewer_data', { action: 'items', tab: 'tasks', rootDir: ws }), 'worker');
  } finally {
    worker.dispose();
  }

  assert.throws(
    () =>
      selectBackend({
        extensionDir: EXT_DIR,
        mode: 'worker',
        nodePath: path.join(tmpBase, 'no-such-node'),
        defaultRoot: ws,
        getWorkspaceFolders,
      }),
    /ACM worker needs Node\.js/
  );

  const auto = selectBackend({
    extensionDir: EXT_DIR,
    mode: 'auto',
    nodePath: process.execPath,
    defaultRoot: ws,
    getWorkspaceFolders,
  });
  try {
    assert.strictEqual(auto.info.hostSqlite, true, 'Test runtime (Node >= 22.13) provides node:sqlite');
    assert.strictEqual(auto.backend.kind, 'inProcess', 'auto prefers in-process when node:sqlite is available');
    assert.strictEqual(auto.info.reason, 'extension host provides node:sqlite');
  } finally {
    auto.backend.dispose();
  }

  console.log('[PASS] 5. Backend runtime resolution, in-process / worker calls and auto selection verified.');
}

function testBuild() {
  const res = spawnSync(process.execPath, [path.join(EXT_DIR, 'scripts', 'build.cjs')], {
    cwd: ROOT_DIR,
    encoding: 'utf-8',
    timeout: 180000,
  });
  assert.strictEqual(res.status, 0, `build.cjs failed:\n${res.stdout}\n${res.stderr}`);

  for (const rel of ['dist/acm/mcp-server.cjs', 'dist/acm/viewer/ui-template.cjs', 'media/viewer.js', 'media/viewer.css', 'LICENSE']) {
    assert.ok(fs.existsSync(path.join(EXT_DIR, rel)), `Build output missing: ${rel}`);
  }
  assert.strictEqual(
    fs.readFileSync(path.join(EXT_DIR, 'LICENSE'), 'utf-8'),
    fs.readFileSync(path.join(ROOT_DIR, 'LICENSE'), 'utf-8'),
    'LICENSE must be copied from repository root'
  );
  assert.ok(!fs.existsSync(path.join(EXT_DIR, 'dist', 'acm', 'node_modules')), 'Runtime copy must not carry node_modules');
  const { createToolContext } = require(path.join(EXT_DIR, 'dist', 'acm', 'mcp-server.cjs'));
  assert.strictEqual(typeof createToolContext, 'function', 'Packaged runtime must export createToolContext');
  assert.strictEqual(
    toPosix(resolveRuntimeDir(EXT_DIR)),
    toPosix(path.join(EXT_DIR, 'dist', 'acm')),
    'Built extension must resolve packaged runtime'
  );

  console.log('[PASS] 6. Extension build (runtime copy, webview assets, LICENSE) verified.');
}

function testDistributionIsolation() {
  const {
    EXCLUDED_DIST_DIRS,
    isInExcludedDistDir,
    getPackageDistributionFiles,
    generateDistributionPackageJson,
  } = require('../scripts/sync-dist-branch.cjs');

  assert.ok(EXCLUDED_DIST_DIRS.includes('extensions/'));
  assert.ok(isInExcludedDistDir('extensions'));
  assert.ok(isInExcludedDistDir('extensions/vscode/package.json'));
  assert.ok(isInExcludedDistDir('./extensions/vscode'));
  assert.ok(!isInExcludedDistDir('scripts/acm/mcp-server.cjs'));

  const distInfo = getPackageDistributionFiles();
  assert.ok(!distInfo.validTargets.some(isInExcludedDistDir), 'dist targets must not include extensions/');

  const rootPkg = readJson(path.join(ROOT_DIR, 'package.json'));
  assert.ok(!rootPkg.files.some((f) => isInExcludedDistDir(f)), 'package.json files must not include extensions/');
  assert.ok(rootPkg.scripts['vscode:package'], 'Root vscode:package script expected');
  const sanitized = JSON.parse(generateDistributionPackageJson(path.join(ROOT_DIR, 'package.json')));
  for (const [name, cmd] of Object.entries(sanitized.scripts || {})) {
    assert.ok(!/^vscode:/.test(name) && !String(cmd).includes('extensions/'), `Source-only script leaked: ${name}`);
  }

  const npmignore = fs.readFileSync(path.join(ROOT_DIR, '.npmignore'), 'utf-8').split(/\r?\n/);
  assert.ok(npmignore.includes('extensions/'), '.npmignore must exclude extensions/');
  const gitignore = fs.readFileSync(path.join(ROOT_DIR, '.gitignore'), 'utf-8').split(/\r?\n/);
  assert.ok(gitignore.includes('*.vsix'), '.gitignore must ignore *.vsix');

  // 고정 문자열 명령이므로 shell 사용이 안전하다 (Windows npm.cmd 실행, DEP0190 회피).
  const pack = spawnSync('npm pack --dry-run --json --ignore-scripts', {
    cwd: ROOT_DIR,
    encoding: 'utf-8',
    shell: true,
    timeout: 120000,
  });
  assert.strictEqual(pack.status, 0, `npm pack --dry-run failed:\n${pack.stderr}`);
  // npm <= 11: [{ files }], npm >= 12: { "<name>": { files } }
  const jsonStart = pack.stdout.search(/^[[{]/m);
  const packed = JSON.parse(pack.stdout.slice(jsonStart));
  const packInfo = Array.isArray(packed) ? packed[0] : Object.values(packed)[0];
  const packedPaths = packInfo.files.map((f) => toPosix(f.path));
  assert.ok(packedPaths.includes('bin/agent-context-memory.js'), 'npm pack sanity check failed');
  const leaked = packedPaths.filter((p) => isInExcludedDistDir(p) || p.endsWith('.vsix'));
  assert.deepStrictEqual(leaked, [], `npm package leaks extension files: ${leaked.join(', ')}`);

  console.log('[PASS] 7. npm package / dist branch isolation of extensions/ verified.');
}

function testVsixFileList() {
  const vsceBin = path.join(EXT_DIR, 'node_modules', '@vscode', 'vsce', 'vsce');
  if (!fs.existsSync(vsceBin)) {
    console.log('[SKIP] 8. VSIX file list skipped (@vscode/vsce not installed in extensions/vscode).');
    return;
  }
  const res = spawnSync(process.execPath, [vsceBin, 'ls', '--no-dependencies'], {
    cwd: EXT_DIR,
    encoding: 'utf-8',
    timeout: 120000,
  });
  assert.strictEqual(res.status, 0, `vsce ls failed:\n${res.stdout}\n${res.stderr}`);
  const files = res.stdout
    .split(/\r?\n/)
    .map((l) => toPosix(l.trim()))
    .filter(Boolean);
  for (const required of [
    'extension.js',
    'package.json',
    'LICENSE',
    'README.md',
    'CHANGELOG.md',
    'media/acm-activity.svg',
    'media/acm-icon.png',
    'media/viewer.js',
    'media/viewer.css',
    'src/codex-sidebar.ps1',
    'src/terminal-ready.cjs',
    'dist/xterm-headless.cjs',
    'src/backend/index.cjs',
    'src/backend/worker.cjs',
    'dist/acm/mcp-server.cjs',
    'dist/acm/viewer/ui-template.cjs',
  ]) {
    assert.ok(files.includes(required), `VSIX missing: ${required}`);
  }
  const forbidden = files.filter((f) =>
    /^(scripts\/|node_modules\/|\.agents\/)|\.vsix$|(^|\/)package-lock\.json$|(^|\/)\.gitignore$/.test(f)
  );
  assert.deepStrictEqual(forbidden, [], `VSIX includes forbidden files: ${forbidden.join(', ')}`);

  console.log(`[PASS] 8. VSIX file list verified (${files.length} files).`);
}

function readPngSize(file) {
  const buf = fs.readFileSync(file);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buf.length > 24 && buf.subarray(0, 8).equals(signature), `Not a PNG file: ${file}`);
  assert.strictEqual(buf.toString('ascii', 12, 16), 'IHDR', `PNG IHDR chunk missing: ${file}`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function testPublishing() {
  const pkg = readJson(path.join(EXT_DIR, 'package.json'));

  assert.ok(!('private' in pkg), 'private must be removed so the extension can be published');
  assert.strictEqual(pkg.publisher, MARKETPLACE_PUBLISHER, 'publisher must match the Marketplace / Open VSX ID');

  assert.ok(/\.png$/i.test(pkg.icon || ''), 'Marketplace icon must be a PNG file');
  const { width, height } = readPngSize(path.join(EXT_DIR, pkg.icon));
  assert.ok(width >= 128 && height >= 128 && width === height, `icon must be square and >= 128px (${width}x${height})`);

  assert.ok(Array.isArray(pkg.categories) && pkg.categories.length > 0, 'categories required');
  for (const c of pkg.categories) {
    assert.ok(MARKETPLACE_CATEGORIES.has(c), `Unknown Marketplace category: ${c}`);
  }
  assert.ok(Array.isArray(pkg.keywords) && pkg.keywords.length > 0, 'keywords required');
  assert.ok(pkg.keywords.length <= 30, 'Marketplace allows at most 30 keywords');
  assert.strictEqual(new Set(pkg.keywords).size, pkg.keywords.length, 'keywords must be unique');

  const changelog = fs.readFileSync(path.join(EXT_DIR, 'CHANGELOG.md'), 'utf-8');
  const escapedVersion = pkg.version.replace(/\./g, '\\.');
  assert.ok(
    new RegExp(`^## \\[${escapedVersion}\\]`, 'm').test(changelog),
    `CHANGELOG.md must have a "## [${pkg.version}]" entry for the current version`
  );

  const ovsxVersion = pkg.devDependencies.ovsx || '';
  assert.ok(/^\d+\.\d+\.\d+$/.test(ovsxVersion), 'ovsx must be pinned');
  const [ovsxMajor, ovsxMinor] = ovsxVersion.split('.').map(Number);
  assert.ok(
    ovsxMajor > 1 || (ovsxMajor === 1 && ovsxMinor >= 2),
    `ovsx ${ovsxVersion} predates --trusted-publishing (needs >= 1.2.0)`
  );
  const vsceScript = pkg.scripts['publish:vsce'] || '';
  for (const flag of ['vsce publish', '--oidc', '--skip-duplicate', '--packagePath']) {
    assert.ok(vsceScript.includes(flag), `publish:vsce must include ${flag}`);
  }
  const ovsxScript = pkg.scripts['publish:ovsx'] || '';
  for (const flag of ['ovsx publish', '--trusted-publishing', '--skip-duplicate', '--packagePath']) {
    assert.ok(ovsxScript.includes(flag), `publish:ovsx must include ${flag}`);
  }

  // Marketplace / Open VSX Trusted Publishing 등록이 이 파일명에 묶여 있으므로 이름을 고정한다.
  const workflow = fs.readFileSync(path.join(ROOT_DIR, '.github', 'workflows', 'release-vscode.yml'), 'utf-8');
  assert.ok(/^\s*id-token:\s*write\s*$/m.test(workflow), 'release-vscode.yml needs id-token: write for OIDC');
  assert.ok(/^\s*contents:\s*read\s*$/m.test(workflow), 'release-vscode.yml must keep contents: read');
  assert.ok(/run publish:vsce/.test(workflow), 'release-vscode.yml must publish via publish:vsce');
  assert.ok(/run publish:ovsx/.test(workflow), 'release-vscode.yml must publish via publish:ovsx');
  assert.ok(!/VSCE_PAT/.test(workflow), 'Marketplace publishing must use Trusted Publishing, not VSCE_PAT');
  // 토큰 환경 변수가 있으면 ovsx가 OIDC 대신 토큰을 쓰므로 워크플로우 어디에도 두지 않는다.
  assert.ok(!/OVSX_PAT/.test(workflow), 'Open VSX publishing must use Trusted Publishing, not OVSX_PAT');
  const ovsxStepStart = workflow.indexOf('Publish to Open VSX');
  assert.ok(ovsxStepStart >= 0, 'release-vscode.yml must have a Publish to Open VSX step');
  const ovsxStep = workflow.slice(ovsxStepStart).split(/\n\s*- name:/)[0];
  assert.ok(!/^\s*if:/m.test(ovsxStep), 'Open VSX step must not be conditionally skipped');

  const distWorkflow = fs.readFileSync(path.join(ROOT_DIR, '.github', 'workflows', 'release-dist.yml'), 'utf-8');
  assert.ok(!/vsce|ovsx/.test(distWorkflow), 'release-dist.yml must not publish the extension');

  console.log('[PASS] 9. Marketplace / Open VSX publishing metadata and workflow verified.');
}

async function testViewerCommands() {
  // 1) 웹뷰 명령 채널: 연결(acm/ready) 전에는 1건으로 합쳐 보류하고, 연결 후 1회만 전달한다.
  const posted = [];
  const channel = createCommandChannel((method, params) => posted.push({ method, params }));
  assert.strictEqual(channel.isReady(), false);
  assert.strictEqual(channel.run('newTask'), true);
  assert.strictEqual(channel.run('newTask'), true);
  assert.strictEqual(channel.run('deleteAll'), false, 'unknown command must be rejected');
  assert.strictEqual(posted.length, 0, 'commands must wait until the webview is ready');
  channel.markReady();
  assert.deepStrictEqual(posted, [{ method: VIEWER_COMMAND_METHOD, params: { name: 'newTask' } }]);
  channel.markReady();
  assert.strictEqual(posted.length, 1, 'pending command must be delivered only once');
  channel.run('newTask');
  assert.strictEqual(posted.length, 2, 'ready channel delivers immediately');
  // 숨김·재렌더로 문서가 해제되면 다시 보류한다.
  channel.reset();
  channel.run('newTask');
  assert.strictEqual(posted.length, 2);
  channel.markReady();
  assert.strictEqual(posted.length, 3);
  channel.reset();
  channel.run('newTask');
  channel.dispose();
  channel.markReady();
  assert.strictEqual(posted.length, 3, 'disposed channel must drop pending commands');
  // 에디터가 준비되기 전에는 최신 화면만 보류하고, 재사용 시에는 즉시 복원한다.
  const views = [];
  const editor = createCommandChannel((method, params) => views.push({ method, params }));
  const target = { tab: 'patterns', query: '검색', selectedUid: 'U1', listTop: 345, returnPath: [{ tab: 'tasks', selectedUid: 'U2', code: 'item2' }] };
  editor.restoreView({ tab: 'tasks' });
  editor.restoreView(target);
  editor.restoreView({});
  assert.strictEqual(views.length, 0);
  editor.markReady();
  editor.markReady();
  assert.deepStrictEqual(views, [{ method: 'acm/restoreView', params: target }]);
  editor.restoreView({ tab: 'adrs' });
  assert.strictEqual(views[1].params.tab, 'adrs');
  editor.reset();
  editor.restoreView(target);
  editor.dispose();
  editor.markReady();
  assert.strictEqual(views.length, 2);
  assert.strictEqual(VIEWER_COMMAND_METHOD, 'acm/command');
  assert.deepStrictEqual([...VIEWER_COMMANDS], ['newTask']);

  // 2) 대상 선택(에이전트 설정 없음): 에디터 패널 우선, 없으면 사이드바. 신뢰되지 않으면 아무 곳에도 보내지 않는다.
  const calls = [];
  let panelOpen = true;
  let trusted = true;
  let untrustedNotices = 0;
  let preferred = null;
  const deps = {
    isTrusted: () => trusted,
    editor: { isOpen: () => panelOpen, runCommand: async (n) => calls.push(['editor', n]) },
    sidebar: { runCommand: async (n) => calls.push(['sidebar', n]) },
    getPreferredLocation: () => (typeof preferred === 'function' ? preferred() : preferred),
    onUntrusted: () => {
      untrustedNotices += 1;
    },
  };
  assert.deepStrictEqual(await routeViewerCommand('newTask', deps), { ok: true, target: 'editor', source: 'default' });
  panelOpen = false;
  assert.deepStrictEqual(await routeViewerCommand('newTask', deps), { ok: true, target: 'sidebar', source: 'default' });
  assert.deepStrictEqual(calls, [
    ['editor', 'newTask'],
    ['sidebar', 'newTask'],
  ]);
  trusted = false;
  panelOpen = true;
  assert.deepStrictEqual(await routeViewerCommand('newTask', deps), { ok: false, reason: 'untrusted' });
  assert.strictEqual(untrustedNotices, 1);
  trusted = true;
  assert.deepStrictEqual(await routeViewerCommand('deleteAll', deps), {
    ok: false,
    reason: 'unsupported_command',
  });
  assert.strictEqual(calls.length, 2, 'untrusted or unknown commands must not reach any webview');

  // 2b) 에이전트 위치 설정이 있으면 패널 열림 여부와 무관하게 설정을 따른다(editor면 닫힌 패널도 연다).
  calls.length = 0;
  preferred = { agent: 'claude-code', location: 'sidebar' };
  panelOpen = true;
  assert.deepStrictEqual(await routeViewerCommand('newTask', deps), {
    ok: true,
    target: 'sidebar',
    source: 'agent',
    agent: 'claude-code',
  });
  preferred = { agent: 'claude-code', location: 'editor' };
  panelOpen = false;
  assert.deepStrictEqual(await routeViewerCommand('newTask', deps), {
    ok: true,
    target: 'editor',
    source: 'agent',
    agent: 'claude-code',
  });
  assert.deepStrictEqual(calls, [
    ['sidebar', 'newTask'],
    ['editor', 'newTask'],
  ]);
  // 알 수 없는 값이나 조회 예외는 기본 규칙으로 폴백한다.
  for (const bad of [{ agent: 'x', location: 'bottom' }, () => {
    throw new Error('config read failed');
  }]) {
    calls.length = 0;
    preferred = bad;
    panelOpen = false;
    assert.deepStrictEqual(await routeViewerCommand('newTask', deps), { ok: true, target: 'sidebar', source: 'default' });
    assert.deepStrictEqual(calls, [['sidebar', 'newTask']]);
  }
  // 신뢰되지 않으면 에이전트 설정이 있어도 보내지 않는다.
  calls.length = 0;
  trusted = false;
  preferred = { agent: 'claude-code', location: 'editor' };
  assert.deepStrictEqual(await routeViewerCommand('newTask', deps), { ok: false, reason: 'untrusted' });
  assert.strictEqual(calls.length, 0);
  trusted = true;

  // 2c) 에이전트 위치 설정 해석: Claude Code 설치 + sidebar/panel일 때만 결정, 그 외는 null(기본 규칙)
  assert.deepStrictEqual(createAgentSessionLauncher(createFakeVscode({ claudeLocation: 'sidebar' }).api).getPreferredViewerLocation(), {
    agent: 'claude-code',
    location: 'sidebar',
    setting: 'claudeCode.preferredLocation',
    value: 'sidebar',
  });
  assert.strictEqual(
    createAgentSessionLauncher(createFakeVscode({ claudeLocation: 'panel' }).api).getPreferredViewerLocation().location,
    'editor'
  );
  for (const opts of [{ claudeLocation: undefined }, { claudeLocation: 'bottom' }, { claudeLocation: 'sidebar', claudeInstalled: false }]) {
    assert.strictEqual(
      createAgentSessionLauncher(createFakeVscode(opts).api).getPreferredViewerLocation(),
      null,
      `no agent location expected for ${JSON.stringify(opts)}`
    );
  }

  // 3) 연결 지점: extension.js가 라우터를 쓰고, 패널·사이드바·웹뷰 호스트가 명령 경로를 노출한다.
  const extensionJs = fs.readFileSync(path.join(EXT_DIR, 'extension.js'), 'utf-8');
  assert.ok(/registerCommand\(\s*'acm\.newTask'[\s\S]*?routeViewerCommand\('newTask'/.test(extensionJs));
  assert.ok(
    /getPreferredLocation: \(\) => agentSessions\.getPreferredViewerLocation\(\)/.test(extensionJs),
    'acm.newTask must follow the agent location setting'
  );
  const panelSrc = fs.readFileSync(path.join(EXT_DIR, 'src', 'editor-panel.cjs'), 'utf-8');
  assert.ok(/return \{ show, isOpen, runCommand, dispose \}/.test(panelSrc));
  assert.ok(
    /function runCommand\(name\) \{\s*if \(!panel \|\| !attachment\) show\(\{\}\);/.test(panelSrc),
    'editor panel must open itself before running a command'
  );
  const sidebarSrc = fs.readFileSync(path.join(EXT_DIR, 'src', 'sidebar-provider.cjs'), 'utf-8');
  assert.ok(/\$\{VIEW_ID\}\.focus/.test(sidebarSrc), 'sidebar must reveal the view before running a command');
  const hostSrc = fs.readFileSync(path.join(EXT_DIR, 'src', 'webview-host.cjs'), 'utf-8');
  assert.ok(/msg\.method === 'acm\/ready'\) channel\.markReady\(\)/.test(hostSrc));

  console.log('[PASS] 5b. View title new task command routing (agent location setting first, then editor panel, then sidebar) verified.');
}

async function runTests() {
  console.log('=== Starting VS Code Extension Tests ===');
  // 확장은 실제 경로를 돌려준다. TEMP가 8.3 짧은 경로(GitHub Windows 러너의 RUNNER~1)여도 같은 표기로 비교한다.
  const tmpBase = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'acm-vscode-ext-')));
  try {
    testManifest();
    testVscodeIgnore();
    testPathGuard(tmpBase);
    await testMessageRouter(tmpBase);
    await testAgentSession(tmpBase);
    await testTerminalReady(tmpBase);
    await testViewerCommands();
    await testBackends(tmpBase);
    testBuild();
    testDistributionIsolation();
    testVsixFileList();
    testPublishing();
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
  console.log('=== All VS Code extension tests passed (0 errors) ===\n');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
