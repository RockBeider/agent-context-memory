const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ROOT_DIR, runCliSpawn } = require('./helpers/test-env.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { selectedProducts, detectSessionProducts, installSessionHooks } = require('../scripts/acm/session-adapters.cjs');
const { report } = require('../scripts/acm/session-hook.cjs');
const { launchRequest, parseLaunch } = require('../scripts/acm/session-launch.cjs');
const { describeSessions } = require('../scripts/acm/session-adapters.cjs');
const { getViewerItemDetail, listViewerItems, buildViewerSnapshot, searchViewerItems } = require('../scripts/acm/viewer/read-model.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-session-'));
const root = path.join(tmp, 'project');
const homeDir = path.join(tmp, 'home');
let store;
try {
  const installed = path.join(tmp, 'installed');
  fs.mkdirSync(installed);
  const init = runCliSpawn(['init', '--agent=codex', '--non-interactive', '--no-restore-backup'], installed);
  assert.equal(init.status, 0, init.stderr);
  const hooks = JSON.parse(fs.readFileSync(path.join(installed, '.codex/hooks.json'))).hooks;
  assert.match(hooks.PostToolUse[0].hooks[0].command, /hook codex$/);
  assert.ok(hooks.SessionEnd);
  assert.ok(hooks.UserPromptSubmit);
  assert.ok(!fs.existsSync(path.join(installed, '.gemini/settings.json')));
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(homeDir, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '');
  const opts = { agentDetection: 'auto', homeDir, env: {} };
  assert.deepEqual(selectedProducts(root, opts), []);
  assert.ok(detectSessionProducts(root, opts).host.has('codex'));
  assert.deepEqual(selectedProducts(root, { ...opts, env: { CODEX_THREAD_ID: 'x' } }), ['codex']);
  assert.deepEqual(selectedProducts(root, { ...opts, agent: 'cursor' }), []);
  fs.mkdirSync(path.join(root, '.claude'));
  const settings = path.join(root, '.claude/settings.local.json');
  const original = { hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: 'existing' }] }] } };
  fs.writeFileSync(settings, JSON.stringify(original));
  assert.deepEqual(selectedProducts(root, opts), ['claude-code']);
  const products = selectedProducts(root, { agent: 'claude,codex,gemini' });
  assert.equal(installSessionHooks(root, products).changed.length, 3);
  assert.deepEqual(installSessionHooks(root, products).changed, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings)).hooks.PostToolUse[0], original.hooks.PostToolUse[0]);
  fs.writeFileSync(settings, 'invalid');
  assert.equal(installSessionHooks(root, products).skipped.length, 1);
  assert.equal(fs.readFileSync(settings, 'utf8'), 'invalid');

  saveConfig(root, { storage: { provider: 'sqlite' } });
  store = createMemoryStore(root, { skipWorkspaceRegistry: true, skipMirror: true, skipProjection: true });
  const first = store.upsertTask({ title: '첫 작업', status: 'in_progress' });
  const second = store.upsertTask({ title: '두 번째 작업', status: 'in_progress' });
  const pending = store.upsertTask({ title: '대기 작업' });
  // 기존 스키마에서 재개방할 때 기존 태스크가 유지되어야 한다.
  store.db.exec('DROP TABLE task_sessions; DROP TABLE sessions;');
  store.close();
  store.open();
  assert.equal(store.getTask(first.code).uid, first.uid);
  const cli = { session_id: 'same-id', cwd: root, hook_event_name: 'PostToolUse', tool_name: 'Bash',
    tool_input: { command: 'acm task update ' + first.code + ' --status=in_progress' },
    tool_response: { stdout: 'private-text' }, transcript_path: path.join(root, 'private.jsonl') };
  const run = input => spawnSync(process.execPath, [path.join(ROOT_DIR, 'bin/agent-context-memory.js'), 'hook', 'codex'],
    { cwd: root, input: JSON.stringify(input), encoding: 'utf8' });
  assert.equal(run(cli).stdout.trim(), '{}');
  assert.equal(store.listTaskSessions(first.code).length, 1);
  assert.ok(report('codex', cli, root));
  assert.equal(store.listTaskSessions(first.code).length, 1);
  assert.equal(report('codex', { ...cli, tool_response: { exit_code: 1 } }, root), false);
  assert.equal(report('codex', { ...cli, cwd: homeDir }, root), false);
  const mcp = id => ({ ...cli, tool_name: 'mcp__acm__acm_task_upsert', tool_input: { idOrCode: id, status: 'in_progress' } });
  assert.equal(report('codex', mcp(pending.code), root), false);
  assert.ok(report('codex', mcp(second.code), root));
  assert.ok(store.listTaskSessions(first.uid)[0].endedAt);
  assert.ok(report('codex', cli, root));
  assert.ok(report('claude-code', mcp(first.code), root));
  assert.ok(report('gemini-cli', { ...cli, hook_event_name: 'AfterTool', tool_name: 'run_shell_command' }, root));
  assert.equal(store.listTaskSessions(first.uid).length, 4);
  store.upsertTask({ code: first.code, status: 'paused' });
  assert.ok(store.listTaskSessions(first.uid).every(s => s.endedAt));
  store.upsertTask({ code: first.code, status: 'in_progress' });
  assert.ok(report('codex', cli, root));
  const end = { session_id: cli.session_id, hook_event_name: 'SessionEnd' };
  assert.ok(report('codex', end, root));
  assert.equal(report('codex', end, root), false);
  assert.ok(store.listTaskSessions(first.uid).filter(s => s.agent === 'codex').every(s => s.endedAt));
  const snapshot = store.exportSnapshot();
  const detail = getViewerItemDetail(root, { kind: 'task', idOrCode: first.code });
  assert.equal(detail.sessions.length, 3);
  assert.equal(detail.sessions.find(s => s.agent === 'codex').intervals.length, 3);
  assert.ok(detail.sessions.every(s => s.missingTranscript));
  assert.doesNotMatch(JSON.stringify(detail.sessions), /private\.jsonl|cwd|transcriptPath/);
  assert.deepEqual(detail.sessions.map(s => s.command).sort(),
    ['claude --resume same-id', 'codex resume same-id', 'gemini --resume same-id']);
  const rows = store.listTaskSessions(first.code);
  assert.ok(describeSessions(rows, () => true).every(s => s.available));
  assert.ok(describeSessions(rows, () => false).every(s => !s.available));
  assert.equal(describeSessions([{ agent: 'codex', sessionId: '--help' }], () => true)[0].command, '');
  const listed = listViewerItems(root, { tab: 'tasks' }).items.find(i => i.uid === first.uid);
  assert.equal(listed.sessionSummary.count, 3);
  const hit = searchViewerItems(root, { kind: 'task', query: first.code }).items.find(i => i.uid === first.uid);
  assert.equal(hit.sessionSummary.count, 3);
  assert.doesNotMatch(JSON.stringify(listed), /same-id|private\.jsonl/);
  assert.doesNotMatch(JSON.stringify(buildViewerSnapshot(root)), /same-id|private\.jsonl|sessionSummary/);
  assert.doesNotMatch(JSON.stringify(snapshot), /same-id|private-text|private\.jsonl/);
  store.importSnapshot(snapshot, 'replace');
  assert.equal(store.listTaskSessions(first.uid).length, 5);
  store.importSnapshot({ ...snapshot, tasks: [second] }, 'replace');
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 1);
  store.importSnapshot({ ...snapshot, workspaceId: 'another' }, 'replace');
  assert.deepEqual(store.listTaskSessions(second.code), []);
  const task = store.upsertTask({ title: '제출 전 대기' });
  const other = store.upsertTask({ title: '연결 충돌' });
  const issue = (agent = 'codex', taskUid = task.uid) => launchRequest({ agent, taskUid, rootDir: root });
  const submit = (ticket, session_id = 'fresh') => ({
    session_id, cwd: root, hook_event_name: 'UserPromptSubmit', prompt: '실행\n' + ticket.token,
  });
  const ticket = issue();
  assert.equal(ticket.hash, parseLaunch(ticket.token).hash);
  assert.equal(parseLaunch(ticket.token + ' ' + ticket.token), null);
  assert.equal(parseLaunch('형식 [acm-launch:TSK-X:nonce]\n' + ticket.token).hash, ticket.hash);
  assert.equal(parseLaunch('일반 프롬프트'), null);
  assert.equal(parseLaunch(ticket.token.slice(0, -2) + ']'), null);
  assert.equal(report('codex', submit(ticket), installed), false);
  assert.equal(report('claude-code', submit(ticket), root), false);
  assert.equal(report('codex', submit({ token: ticket.token.replace(task.code, other.code) }), root), false);
  assert.equal(JSON.stringify(store.exportSnapshot()).includes(ticket.hash), false);
  assert.equal(JSON.stringify(store.db.prepare('SELECT * FROM session_launches').all()).includes(ticket.token.split(':')[2].slice(0,-1)), false);
  assert.ok(report('codex', submit(ticket), root));
  assert.equal(store.getTask(task.uid).status, 'todo');
  store.upsertTask({ code: task.code, title: '제출 후 대기' });
  assert.equal(store.listTaskSessions(task.uid)[0].endedAt, null);
  assert.equal(report('codex', submit(ticket, 'replay'), root), false);
  assert.equal(report('codex', submit(issue('codex', other.uid)), root), false);
  assert.ok(report('codex', submit(issue()), root));
  store.upsertTask({ code: task.code, status: 'in_progress' });
  assert.ok(report('codex', { ...mcp(task.code), session_id: 'fresh' }, root));
  assert.equal(store.listTaskSessions(task.uid).length, 1);
  const expired = issue();
  store.db.prepare('UPDATE session_launches SET expires_at=0 WHERE hash=?').run(expired.hash);
  assert.equal(report('codex', submit(expired), root), false);
  const revoked = issue();
  assert.ok(launchRequest({ rootDir: root, revoke: revoked.hash }));
  assert.equal(report('codex', submit(revoked), root), false);
  assert.ok(report('claude-code', submit(issue('claude-code')), root));
  assert.ok(report('gemini-cli', { ...submit(issue('gemini-cli')), hook_event_name: 'BeforeAgent' }, root));
  assert.ok(report('vscode-chat', submit(issue('vscode-chat')), root));
  assert.ok(report('vscode-chat', { sessionId: 'copilot', cwd: root, prompt: issue('vscode-chat').token }, root));
  assert.deepEqual(installSessionHooks(root, ['vscode-chat']).changed, ['.github/hooks/acm.json']);
  assert.deepEqual(installSessionHooks(root, ['vscode-chat']).changed, []);
  const retry = issue();
  store.db.exec("CREATE TRIGGER fail_launch BEFORE DELETE ON session_launches BEGIN SELECT RAISE(ABORT,'rollback'); END;");
  assert.throws(() => report('codex', submit(retry, 'retry'), root), /rollback/);
  assert.ok(!store.listTaskSessions(task.uid).some(s => s.sessionId === 'retry'));
  store.db.exec('DROP TRIGGER fail_launch');
  assert.ok(report('codex', submit(retry, 'retry'), root));
  // 두 개의 실제 hook 프로세스에 같은 토큰을 동시에 제출한다.
  const race = spawnSync(process.execPath, ['-e', [
    "const payload=JSON.parse(require('fs').readFileSync(0,'utf8'));",
    "for(const session_id of ['race1','race2']){",
    "const child=require('child_process').spawn(process.execPath,[process.argv[1],'hook','codex']);",
    "child.stdin.end(JSON.stringify({...payload,session_id}));",
    "child.on('exit',code=>{if(code)process.exitCode=1});}",
  ].join(''), path.join(ROOT_DIR, 'bin/agent-context-memory.js')], { cwd: root, input: JSON.stringify(submit(issue())) });
  assert.equal(race.status, 0);
  assert.equal(store.listTaskSessions(task.uid).filter(s => s.sessionId.startsWith('race')).length, 1);
  store.upsertTask({ code: other.code, status: 'paused' });
  assert.ok(report('codex', submit(issue('codex', other.uid), 'paused'), root));
  assert.equal(store.getTask(other.uid).status, 'paused');
  const stale = issue('codex', other.uid);
  store.upsertTask({ code: other.code, status: 'ready', purpose: '상태 검증', results: ['확인'], targets: ['test'] });
  assert.equal(report('codex', submit(stale, 'stale'), root), false);
  assert.equal(issue('codex', other.uid), null);
  const anotherRoot = path.join(tmp, 'another');
  fs.mkdirSync(anotherRoot);
  saveConfig(anotherRoot, { storage: { provider: 'sqlite', dbPath: store.dbPath } });
  const bound = issue();
  assert.equal(report('codex', { ...submit(bound), cwd: anotherRoot }, anotherRoot), false);
  assert.ok(report('codex', submit(bound), root));
  console.log('세션 연결, 제품 감지, 설정 보존 및 복원 격리 검증 통과');
} finally {
  store?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
