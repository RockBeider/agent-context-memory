const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { archive } = require('../scripts/acm/storage/session-archive.cjs');
const { checkpoint } = require('../scripts/acm/storage/checkpoints.cjs');
const { withArchive, policy } = require('../scripts/acm/storage/session-retention.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-retention-'));
saveConfig(root, { storage: { provider: 'sqlite' } });
const store = createMemoryStore(root, { skipProjection: true, skipMirror: true, skipWorkspaceRegistry: true });
try {
  const task = store.upsertTask({ title: '보존', status: 'in_progress' });
  const file = path.join(root, 'result.txt');
  const git = (...args) => execFileSync('git', args, { cwd: root, windowsHide: true });
  git('init', '-q');
  fs.writeFileSync(file, 'old');
  git('add', 'result.txt');
  git('-c', 'user.name=ACM', '-c', 'user.email=acm@example.com', 'commit', '-qm', '기준');
  fs.writeFileSync(file, 'new');
  const save = (sessionId, kind = 'artifact', name = 'result.txt') => archive(store, {
    action: 'save', idOrCode: task.code, agent: 'codex', sessionId, kind, file: name,
  });
  for (const sessionId of ['a', 'b']) {
    store.reportSession({ agent: 'codex', sessionId, source: 'cli', cwd: root, taskId: task.code });
    store.db.exec("INSERT INTO session_events(link,observed,evidence) SELECT max(id),'now','tool' FROM task_sessions;" +
      "INSERT INTO session_files(event,path,action,confidence,ranges,overlap) VALUES(last_insert_rowid(),'result.txt','modify','confirmed','[]',0)");
  }
  const set = config => archive(store, { action: 'policy', policy: config });
  assert.throws(() => policy({ mode: 'custom', days: -5, targets: ['artifact'] }));
  assert.throws(() => policy({ mode: 'full', targets: ['bad'] }));
  assert.equal(archive(store).policy.mode, 'balanced');
  assert.throws(() => save('a', 'artifact', '../result.txt'));
  assert.throws(() => save('a', 'artifact', 'unlinked.txt'));
  assert.equal(save('a', 'patch').saved, true);
  const bytes = save('a').bytes;
  assert.equal(save('b').bytes, bytes);
  const deletion = { action: 'delete', agent: 'codex', sessionId: 'a' };
  const preview = archive(store, deletion);
  assert.ok(preview.freed > 0 && preview.freed < bytes);
  archive(store, { ...deletion, review: preview.review, confirm: true });
  assert.equal(archive(store).bytes, bytes - preview.freed);
  const custom = { mode: 'custom', maxMiB: 1, days: 3, targets: ['artifact'] };
  set(custom);
  assert.throws(() => save('a', 'patch'));
  fs.writeFileSync(file, randomBytes(600000));
  save('a');
  fs.writeFileSync(file, randomBytes(600000));
  assert.throws(() => save('b'), /한도/);
  assert.equal(archive(store).items.length, 2);
  set({ ...custom, overflow: 'oldest' });
  assert.equal(save('b').removed, 1);
  assert.equal(archive(store).items[0].session, 'b');
  const status = archive(store);
  assert.throws(() => withArchive(store, true, db => {
    db.exec('DELETE FROM copies');
    throw Error('중단');
  }), /중단/);
  assert.deepEqual(archive(store), status);
  const child = spawnSync(process.execPath, ['-e',
    "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);db.exec('BEGIN IMMEDIATE;DELETE FROM copies');process.exit(7)",
    path.join(root, '.agents/acm/local/archives/sessions.db')], { windowsHide: true });
  assert.equal(child.status, 7);
  assert.deepEqual(archive(store), status);
  withArchive(store, true, db => db.exec('UPDATE copies SET created=1'));
  const clean = { action: 'cleanup' };
  const pending = archive(store, clean);
  assert.equal(pending.items.length, 1);
  set({ mode: 'light' });
  assert.throws(() => archive(store, { ...clean, confirm: true, review: pending.review }));
  assert.equal(archive(store).items.length, 1);
  assert.throws(() => save('a'));
  checkpoint(store, task.uid, { patch: { expectedVersion: 0, next: '유지', excerpt: '제외' } });
  const result = archive(store, { ...clean, confirm: true, review: archive(store, clean).review });
  assert.equal(result.removed, 1);
  assert.equal(archive(store).bytes, 0);
  const latest = checkpoint(store, task.uid).checkpoints[0];
  assert.equal(latest.next, '유지');
  assert.equal(latest.excerpt, undefined);
  assert.equal(fs.statSync(file).size, 600000);
  console.log('중복, 공유 참조, 용량, 기간, 모드 전환 및 복구 검증 완료');
} finally {
  store.close();
  fs.rmSync(root, { recursive: true, force: true });
}
