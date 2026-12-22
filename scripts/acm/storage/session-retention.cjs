const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { loadNodeSqlite } = require('./config.cjs');

const MiB = 1024 * 1024;
const kinds = ['transcript', 'patch', 'artifact'];
const defaults = {
  light: [0, 0, []],
  balanced: [50, 30, ['patch', 'artifact']],
  full: [500, 90, kinds],
  custom: [50, 30, []],
};

function policy(input = {}) {
  const { mode = 'balanced', overflow = 'stop' } = input;
  if (typeof mode !== 'string' || !Object.hasOwn(defaults, mode) || !['stop', 'oldest'].includes(overflow)) throw Error('보관 정책을 확인하세요.');
  const [size, duration, types] = defaults[mode];
  const { maxMiB = size, days = duration, targets = types } = input;
  if (!Number.isInteger(maxMiB) || maxMiB < 0 || maxMiB > 10240 ||
      !Number.isInteger(days) || days < 0 || days > 3650 ||
      !Array.isArray(targets) || targets.some(t => !kinds.includes(t)) ||
      (mode === 'custom' && (!days || !maxMiB || !targets.length)) ||
      (mode !== 'custom' && (maxMiB !== size || days !== duration || JSON.stringify(targets) !== JSON.stringify(types)))) {
    throw Error('사용자 지정은 1~10240 MiB, 1~3650일, 보관 대상이 필요합니다.');
  }
  return { mode, maxMiB, days, targets: [...new Set(targets)], overflow };
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

// 보관 사본은 메모리 DB의 내보내기와 분리한다. 쓰기 전체가 하나의 SQLite 트랜잭션이다.
function withArchive(store, write, fn) {
  if (!store.db || store.providerName !== 'sqlite') throw Error('SQLite 프로젝트가 필요합니다.');
  let dir = fs.realpathSync(store.rootDir);
  for (const part of ['.agents', 'acm', 'local', 'archives']) {
    dir = path.join(dir, part);
    if (write && !fs.existsSync(dir)) {
      try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!stat && !write) return fn(null, policy());
    if (!stat?.isDirectory() || stat.isSymbolicLink() || path.relative(dir, fs.realpathSync(dir))) throw Error('보관 경로가 안전하지 않습니다.');
  }
  const file = path.join(dir, 'sessions.db');
  if (store.dbPath && !path.relative(file, store.dbPath)) throw Error('메모리 DB와 보관 DB를 분리하세요.');
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const stat = fs.lstatSync(file + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.isSymbolicLink())) throw Error('보관 파일 경로를 확인하세요.');
  }
  if (!write && !fs.existsSync(file)) return fn(null, policy());
  // 중단된 트랜잭션의 저널은 SQLite가 최초 접근 시 복구한다.
  const recovery = fs.existsSync(file + '-journal');
  const db = new (loadNodeSqlite().DatabaseSync)(file, { readOnly: !write && !recovery });
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON;');
    if (write) {
      db.exec('PRAGMA auto_vacuum=FULL; PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
      db.exec('CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY, value TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS objects(hash TEXT PRIMARY KEY, data BLOB NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS copies(id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT, agent TEXT, session TEXT,' +
        ' kind TEXT, name TEXT, created INTEGER, size INTEGER, UNIQUE(task,agent,session,kind,name));' +
        'CREATE TABLE IF NOT EXISTS chunks(copy INTEGER REFERENCES copies ON DELETE CASCADE, seq INTEGER,' +
        ' hash TEXT REFERENCES objects, PRIMARY KEY(copy,seq)); CREATE INDEX IF NOT EXISTS ref_hash ON chunks(hash);');
    } else db.exec('BEGIN');
    if (!write && !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings'").get()) {
      db.exec('COMMIT');
      return fn(null, policy());
    }
    const saved = db.prepare('SELECT value FROM settings WHERE id=1').get();
    const result = fn(db, policy(saved ? JSON.parse(saved.value) : {}));
    db.exec('COMMIT');
    return result;
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
}

function usage(db) {
  return db?.prepare('SELECT COALESCE(sum(length(data)),0) AS bytes FROM objects').get().bytes || 0;
}

function prune(db) {
  db.exec('DELETE FROM objects WHERE NOT EXISTS(SELECT 1 FROM chunks WHERE chunks.hash=objects.hash)');
}

// 공유 조각은 마지막 참조가 없어질 때만 회수 용량에 더한다.
function plan(db, config, selected = null, protect = null) {
  const rows = db?.prepare('SELECT * FROM copies ORDER BY created,id').all() || [];
  const counts = new Map((db?.prepare('SELECT hash,count(*) n FROM chunks GROUP BY hash').all() || []).map(r => [r.hash, r.n]));
  const refs = db?.prepare('SELECT c.hash,length(o.data) bytes FROM chunks c JOIN objects o USING(hash) WHERE c.copy=?');
  const cutoff = Date.now() - config.days * 86400000;
  const bytes = usage(db);
  let freed = 0;
  const items = [];
  for (const row of rows) {
    if (row.id === protect) continue;
    if (selected ? !selected(row) : row.created > cutoff && bytes - freed <= config.maxMiB * MiB) continue;
    for (const { hash, bytes: size } of refs.all(row.id)) {
      counts.set(hash, counts.get(hash) - 1);
      if (!counts.get(hash)) freed += size;
    }
    items.push(row);
  }
  return { items, freed, review: digest(JSON.stringify([config, items, freed])) };
}

function remove(db, items) {
  for (const item of items) db.prepare('DELETE FROM copies WHERE id=?').run(item.id);
  prune(db);
}

module.exports = { policy, withArchive, digest, usage, plan, remove, prune, MiB };
