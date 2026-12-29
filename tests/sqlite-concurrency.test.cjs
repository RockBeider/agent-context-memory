/**
 * tests/sqlite-concurrency.test.cjs
 *
 * 여러 프로세스가 같은 DB를 동시에 여는 경우의 회귀 테스트(TSK-QX7C2A).
 * - 새 DB: WAL 전환과 테이블 생성이 겹쳐도 실패와 기록 유실이 없다.
 * - 예전 DB: 빠진 열을 한 프로세스만 추가하고 기존 기록을 보존한다.
 * - 잠긴 DB는 풀릴 때까지 기다리고, 잠금이 아닌 오류는 바로 알린다.
 * - 여는 도중 실패하면 되돌리고 연결을 닫아 다시 열 수 있다.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fork } = require('child_process');
const { SqliteProvider } = require('../scripts/acm/storage/sqlite-provider.cjs');
const { loadNodeSqlite } = require('../scripts/acm/storage/config.cjs');

const WORKERS = 4;

const openProvider = (root, dbPath) => new SqliteProvider(root, { dbPath, config: {} });

function runWorker() {
  const { DatabaseSync } = loadNodeSqlite();
  process.on('message', ({ type, root, dbPath, title, holdMs }) => {
    if (type === 'hold') {
      const db = new DatabaseSync(dbPath);
      db.exec('CREATE TABLE IF NOT EXISTS held (id INTEGER); BEGIN EXCLUSIVE; INSERT INTO held VALUES (1);');
      process.send({ held: true });
      setTimeout(() => {
        db.exec('COMMIT');
        db.close();
      }, holdMs);
      return;
    }
    let error = null;
    const provider = openProvider(root, dbPath);
    try {
      provider.open();
      provider.upsertTask({ title, status: 'todo' });
    } catch (err) {
      error = err.message;
    } finally {
      provider.close();
    }
    process.send({ error });
  });
  process.send({ ready: true });
}

const nextMessage = (worker) =>
  new Promise((resolve, reject) => {
    const onExit = (code) => reject(new Error(`worker exited early (${code})`));
    worker.once('exit', onExit);
    worker.once('message', (msg) => {
      worker.off('exit', onExit);
      resolve(msg);
    });
  });

const ask = (worker, msg) => {
  const reply = nextMessage(worker);
  worker.send(msg);
  return reply;
};

/** 모든 워커가 같은 DB를 동시에 열고 태스크를 하나씩 저장한다. 실패한 호출의 오류를 돌려준다. */
async function openTogether(workers, root, dbPath) {
  const replies = await Promise.all(
    workers.map((worker, i) => ask(worker, { type: 'open', root, dbPath, title: `task-${i}` }))
  );
  return replies.map((r) => r.error).filter(Boolean);
}

function readTitles(root, dbPath) {
  const provider = openProvider(root, dbPath);
  try {
    return provider.listTasks({ includeDone: true }).map((t) => t.title).sort();
  } finally {
    provider.close();
  }
}

async function main() {
  const { DatabaseSync } = loadNodeSqlite();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-sqlite-concurrency-'));
  const workers = Array.from({ length: WORKERS }, () => fork(__filename, ['--worker']));
  const expected = workers.map((_, i) => `task-${i}`);
  try {
    await Promise.all(workers.map(nextMessage));

    const freshErrors = [];
    for (let i = 0; i < 100; i++) {
      const dbPath = path.join(root, `fresh-${i}`, 'memory.db');
      const errors = await openTogether(workers, root, dbPath);
      freshErrors.push(...errors);
      if (errors.length === 0) assert.deepStrictEqual(readTitles(root, dbPath), expected, `round ${i}: every task must be stored`);
    }
    assert.deepStrictEqual(freshErrors, [], `${freshErrors.length}/${100 * WORKERS} opens failed on fresh databases`);
    console.log('[PASS] fresh databases opened by 4 processes at once (100 rounds)');

    // 열이 빠진 예전 DB
    const legacyPath = path.join(root, 'legacy.db');
    const seed = openProvider(root, legacyPath);
    seed.open();
    seed.upsertTask({ title: 'existing', status: 'todo' });
    seed.db.exec('ALTER TABLE session_checkpoints DROP COLUMN baseline; ALTER TABLE sync_log DROP COLUMN target;');
    seed.db.exec('PRAGMA journal_mode = DELETE;');
    seed.close();
    for (let i = 0; i < 20; i++) {
      const dbPath = path.join(root, `legacy-${i}.db`);
      fs.copyFileSync(legacyPath, dbPath);
      assert.deepStrictEqual(await openTogether(workers, root, dbPath), [], `legacy round ${i}`);
      assert.deepStrictEqual(readTitles(root, dbPath), ['existing', ...expected]);
      const db = new DatabaseSync(dbPath);
      const count = (table, column) =>
        db.prepare(`PRAGMA table_info(${table})`).all().filter((c) => c.name === column).length;
      const added = [count('session_checkpoints', 'baseline'), count('sync_log', 'target')];
      db.close();
      assert.deepStrictEqual(added, [1, 1], 'missing columns must be added once');
    }
    console.log('[PASS] legacy databases migrated once and kept existing tasks (20 rounds)');

    // WAL 전환 전에 다른 프로세스가 잠근 DB
    const lockedPath = path.join(root, 'locked.db');
    const holdMs = 600;
    await ask(workers[0], { type: 'hold', dbPath: lockedPath, holdMs });
    const started = Date.now();
    const waiting = openProvider(root, lockedPath);
    waiting.open();
    const waited = Date.now() - started;
    const mode = waiting.db.prepare('PRAGMA journal_mode').get().journal_mode;
    waiting.close();
    assert.ok(waited >= holdMs / 2 && waited < 5000, `must wait for the lock, waited ${waited}ms`);
    assert.strictEqual(mode, 'wal');

    // 잠금이 아닌 오류는 재시도하지 않는다.
    const brokenPath = path.join(root, 'broken.db');
    fs.writeFileSync(brokenPath, 'not a database '.repeat(200));
    const brokenStarted = Date.now();
    const broken = openProvider(root, brokenPath);
    assert.throws(() => broken.open(), /not a database/);
    assert.ok(Date.now() - brokenStarted < 2000, 'non-lock errors must fail immediately');
    assert.strictEqual(broken.db, null);
    console.log('[PASS] waits for a locked database and reports other errors immediately');

    // 초기화 실패 후 재시도
    const retryPath = path.join(root, 'retry.db');
    const retry = openProvider(root, retryPath);
    retry._initSchema = function failAfterInit() {
      SqliteProvider.prototype._initSchema.call(this);
      throw new Error('injected init failure');
    };
    assert.throws(() => retry.open(), /injected init failure/);
    assert.strictEqual(retry.db, null, 'failed open must not leave a half-initialized connection');
    const raw = new DatabaseSync(retryPath);
    const tables = raw.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table'").get().c;
    raw.close();
    assert.strictEqual(tables, 0, 'failed initialization must be rolled back');
    delete retry._initSchema;
    retry.upsertTask({ title: 'after retry', status: 'todo' });
    retry.close();
    assert.deepStrictEqual(readTitles(root, retryPath), ['after retry']);
    console.log('[PASS] failed initialization is rolled back and can be retried');
  } finally {
    await Promise.all(
      workers.map((worker) => {
        if (worker.exitCode !== null || !worker.connected) return null;
        const exited = new Promise((resolve) => worker.once('exit', resolve));
        worker.disconnect();
        return exited;
      })
    );
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

if (process.argv.includes('--worker')) {
  runWorker();
} else {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
