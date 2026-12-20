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
  assert.doesNotMatch(JSON.stringify(snapshot), /same-id|private-text|private\.jsonl/);
  store.importSnapshot(snapshot, 'replace');
  assert.equal(store.listTaskSessions(first.uid).length, 5);
  store.importSnapshot({ ...snapshot, tasks: [second] }, 'replace');
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 1);
  store.importSnapshot({ ...snapshot, workspaceId: 'another' }, 'replace');
  assert.deepEqual(store.listTaskSessions(second.code), []);
  console.log('세션 연결, 제품 감지, 설정 보존 및 복원 격리 검증 통과');
} finally {
  store?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
