const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { runCliSpawn } = require('./helpers/test-env.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { archive, autoArchive } = require('../scripts/acm/storage/session-archive.cjs');
const { checkpoint } = require('../scripts/acm/storage/checkpoints.cjs');
const { transcript } = require('../scripts/acm/session-transcript.cjs');
const { withArchive } = require('../scripts/acm/storage/session-retention.cjs');
const { collectEntriesFromTargets, restoreBackupEntriesToProject } = require('../scripts/acm/backup-archive.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-archive-'));
const root = path.join(tmp, 'repo');
const home = process.env.CODEX_HOME = path.join(tmp, 'codex');
const file = path.join(home, 'sessions/rollout-date-test.jsonl');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.mkdirSync(root);
saveConfig(root, { storage: { provider: 'sqlite' } });
const store = createMemoryStore(root, { skipProjection: true, skipMirror: true, skipWorkspaceRegistry: true });
async function run() {
  const task = store.upsertTask({ title: '보관', status: 'in_progress' });
  const session = { agent: 'codex', sessionId: 'test' };
  const args = { ...session, idOrCode: task.code };
  store.reportSession({ ...session, cwd: root, taskId: task.code, source: 'cli', transcriptPath: file });
  const raw = '{"type":"session_meta","payload":{"id":"test"}}\n' +
    Array.from({ length: 5000 }, (_, n) => JSON.stringify({ type: 'response_item',
      payload: { type: 'message', role: 'user', content: '비공개 대화 ' + n + '가'.repeat(60) } })).join('\n') + '\n';
  fs.writeFileSync(file, raw);
  const save = () => archive(store, { ...args, action: 'save' });
  autoArchive(store, { ...session, ended: true });
  assert.equal(archive(store).bytes, 0);
  assert.ok(!fs.existsSync(path.join(root, '.agents/acm/local/archives')));
  assert.throws(save, /정책/);
  const cli = runCliSpawn(['archive', 'policy', '--mode=full', '--json'], root);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).policy.mode, 'full');
  autoArchive(store, { ...session, ended: true });
  const before = archive(store);
  assert.equal(before.items.length, 1);
  assert.ok(before.bytes < Buffer.byteLength(raw));
  assert.equal(save().bytes, before.bytes);
  const concurrent = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [require.resolve('../bin/agent-context-memory.js'), 'archive', 'save',
      task.code, '--agent=codex', '--session=test', '--json'], { cwd: root, windowsHide: true });
    let errors = '';
    child.stderr.on('data', chunk => { errors += chunk; });
    child.stdout.resume();
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(Error(errors)));
  });
  await Promise.all([concurrent(), concurrent()]);
  assert.equal(archive(store).bytes, before.bytes);
  assert.equal(archive(store).items.length, 1);
  assert.equal(transcript(store, task.uid, session).source, 'local');
  assert.doesNotMatch(JSON.stringify(store.exportSnapshot()), /비공개 대화|sessions\.db/);
  const { buildPushPayload } = require('../scripts/acm/cloud/bundle-engine.cjs');
  const cloud = buildPushPayload({ projectId: 'local-test', revision: 1, storageProvider: 'sqlite',
    rootDir: root, snapshot: store.exportSnapshot(), config: store.config, includeCustomConfig: true });
  assert.doesNotMatch(Buffer.concat(Object.values(cloud.filesMap)).toString(), /비공개 대화|sessions\.db|local\/archives/);
  const entries = collectEntriesFromTargets(root, ['.agents/acm'], { excludePrefixes: [] });
  assert.ok(!entries.some(e => e.name.includes('local/archives')));
  restoreBackupEntriesToProject(root, [{ name: '.agents/acm/local/archives/sessions.db', data: Buffer.from('bad') }]);
  assert.equal(archive(store).bytes, before.bytes);
  const original = fs.readFileSync(file);
  const prior = archive(store, { ...session, action: 'delete' });
  save();
  assert.throws(() => archive(store, { ...session, action: 'delete', confirm: true, review: prior.review }));
  assert.deepEqual(fs.readFileSync(file), original);
  fs.unlinkSync(file);
  let cursor;
  const results = [];
  do {
    const page = transcript(store, task.uid, { ...session, cursor, search: '비공개 대화 10가' });
    assert.equal(page.source, 'archive');
    results.push(...page.messages);
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(results.length, 1);
  const patch = { expectedVersion: 0, requirements: '검토 /home/private/path', decisions: 'API_KEY=test-private',
    next: '이어받기', excerpt: '선택된 대화', ...session };
  checkpoint(store, task.uid, { patch });
  const share = { action: 'share', idOrCode: task.code, fields: ['requirements', 'decisions'] };
  const preview = archive(store, share);
  assert.doesNotMatch(JSON.stringify(preview), /private|이어받기|선택된 대화|sessionId/);
  assert.throws(() => archive(store, { ...share, fields: ['files'] }));
  const approved = { ...share, confirm: true, review: preview.review };
  assert.deepEqual(archive(store, approved).approved, preview.preview);
  checkpoint(store, task.uid, { patch: { expectedVersion: 1, next: '갱신' } });
  assert.throws(() => archive(store, approved), /미리보기/);
  withArchive(store, true, db => db.exec("UPDATE objects SET data=X'0000'"));
  const broken = transcript(store, task.uid, session);
  assert.deepEqual(broken.warnings, ['archiveError']);
  assert.equal(broken.checkpoint.next, '갱신');
  const deletion = { ...session, action: 'delete' };
  const plan = archive(store, deletion);
  assert.equal(plan.items.length, 1);
  assert.throws(() => archive(store, { ...deletion, confirm: true }));
  assert.equal(archive(store, { ...deletion, confirm: true, review: plan.review }).removed, 1);
  assert.equal(archive(store).bytes, 0);
  assert.equal(checkpoint(store, task.uid).version, 2);
  console.log('압축 조회, 백업 격리, 공유 검토, 손상 복구 검증 완료');
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  store.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
