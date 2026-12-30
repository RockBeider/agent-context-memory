const fs = require('node:fs');
const path = require('node:path');
const { gzipSync, gunzipSync } = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { policy, withArchive, digest, usage, plan, remove, prune, MiB } = require('./session-retention.cjs');

const CHUNK = 256 * 1024;

function linked(store, args) {
  const task = typeof args.idOrCode === 'string' && store.getTask(args.idOrCode);
  const session = task && !task.deletedAt && store.listTaskSessions(task.uid)
    .find(s => s.agent === args.agent && s.sessionId === args.sessionId);
  if (!session) throw Error('연결된 태스크와 세션을 확인하세요.');
  return { task, session };
}

function withFile(file, stat, fn) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const current = fs.fstatSync(fd);
    if (!current.isFile() || current.nlink !== 1 || current.ino !== stat.ino || current.dev !== stat.dev ||
        path.relative(file, fs.realpathSync(file))) throw Error('원본 경로가 변경되었습니다.');
    const result = fn(fd, current);
    const after = fs.fstatSync(fd);
    if (after.size !== current.size || after.mtimeMs !== current.mtimeMs) throw Error('원본이 변경되었습니다. 다시 시도하세요.');
    return result;
  } finally { fs.closeSync(fd); }
}

function collect(store, task, session, kind, name, put) {
  const stream = (fd, stat) => {
    const buf = Buffer.alloc(CHUNK);
    for (let offset = 0; offset < stat.size; offset += CHUNK) {
      const count = Math.min(CHUNK, stat.size - offset);
      if (fs.readSync(fd, buf, 0, count, offset) !== count) throw Error('원본이 변경되었습니다.');
      put(buf.subarray(0, count));
    }
  };
  if (kind === 'transcript') {
    const { resolveSource, readPage } = require('../session-transcript.cjs');
    const source = resolveSource(session);
    if (!source.file) throw Error('보관 가능한 원문이 없습니다.');
    return withFile(source.file, source.stat, (fd, stat) => {
      const page = readPage(fd, stat, session, task, { limit: 1, search: '', caseSensitive: false });
      if (!['available', 'partial'].includes(page.status) || !page.messages.length) throw Error('원문 형식을 확인하세요.');
      stream(fd, stat);
    });
  }
  if (!name || typeof name !== 'string' || name.length > 300 || path.isAbsolute(name) ||
      /[:\\\0]/.test(name) || name.split('/').some(part => !part || part.startsWith('.')) ||
      !require('../session-files.cjs').history(store, task.uid).some(row =>
        row.path === name && row.agent === session.agent && row.sessionId === session.sessionId && row.confidence === 'confirmed')) {
    throw Error('세션에서 변경을 확인한 프로젝트 파일을 선택하세요.');
  }
  const root = fs.realpathSync(store.rootDir);
  const file = path.resolve(root, name);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || path.relative(file, fs.realpathSync(file))) throw Error('일반 파일만 보관할 수 있습니다.');
  if (kind === 'artifact') return withFile(file, stat, stream);
  const patch = execFileSync('git', ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', 'HEAD', '--', name],
    { cwd: root, maxBuffer: 8 * MiB, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  for (let i = 0; i < patch.length; i += CHUNK) put(patch.subarray(i, i + CHUNK));
}

function save(store, db, config, args) {
  const { task, session } = linked(store, args);
  const kind = args.kind || 'transcript';
  if (!config.targets.includes(kind)) throw Error('현재 보관 정책에서 허용하지 않는 대상입니다.');
  const name = kind === 'transcript' ? '' : args.file;
  if (typeof name !== 'string') throw Error('프로젝트 파일 경로를 입력하세요.');
  const keys = [task.uid, session.agent, session.sessionId, kind, name];
  db.prepare('DELETE FROM copies WHERE task=? AND agent=? AND session=? AND kind=? AND name=?').run(...keys);
  const id = db.prepare('INSERT INTO copies(task,agent,session,kind,name,created,size) VALUES(?,?,?,?,?,?,0)')
    .run(...keys, Date.now()).lastInsertRowid;
  const insert = db.prepare('INSERT OR IGNORE INTO objects(hash,data) VALUES(?,?)');
  const ref = db.prepare('INSERT INTO chunks(copy,seq,hash) VALUES(?,?,?)');
  const seen = new Set();
  let size = 0, seq = 0, own = 0;
  collect(store, task, session, kind, name, chunk => {
    const hash = digest(chunk);
    const compressed = gzipSync(chunk);
    if (!seen.has(hash)) own += compressed.length;
    seen.add(hash);
    if (own > config.maxMiB * MiB) throw Error('사본이 보관 한도를 초과합니다.');
    insert.run(hash, compressed);
    ref.run(id, seq++, hash);
    size += chunk.length;
  });
  if (!size) throw Error('보관할 내용이 없습니다.');
  db.prepare('UPDATE copies SET size=? WHERE id=?').run(size, id);
  prune(db);
  let removed = 0;
  if (config.overflow === 'oldest') {
    const pending = plan(db, config, null, id);
    remove(db, pending.items);
    removed = pending.items.length;
  }
  const bytes = usage(db);
  if (bytes > config.maxMiB * MiB) throw Error('프로젝트 보관 한도 초과로 수집을 중단했습니다.');
  return { saved: true, id, size, bytes, removed };
}

function reader(db, row) {
  const fetch = db.prepare('SELECT hash,data FROM chunks JOIN objects USING(hash) WHERE copy=? AND seq=?');
  return (start, length) => {
    const out = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
      const offset = start + done;
      const seq = Math.floor(offset / CHUNK);
      const obj = fetch.get(row.id, seq);
      const raw = gunzipSync(obj.data, { maxOutputLength: CHUNK });
      if (digest(raw) !== obj.hash || raw.length !== Math.min(CHUNK, row.size - seq * CHUNK)) throw Error('보관본 손상');
      done += raw.copy(out, done, offset % CHUNK);
    }
    return out;
  };
}

function readArchived(store, task, session, read) {
  return withArchive(store, false, db => {
    const row = db?.prepare("SELECT * FROM copies WHERE task=? AND agent=? AND session=? AND kind='transcript'")
      .get(task.uid, session.agent, session.sessionId);
    if (!row) return null;
    if (!Number.isSafeInteger(row.size) || row.size < 1) throw Error('보관본 크기를 확인하세요.');
    return read(reader(db, row), { size: row.size, birthtimeMs: row.created, dev: 'archive', ino: row.id });
  });
}

function archive(store, args = {}) {
  const { action = 'status', confirm, review } = args;
  if (action === 'share') return require('./session-share.cjs').share(store, args.idOrCode, args);
  if (action === 'policy' && args.policy !== undefined && (typeof args.policy?.mode !== 'string' ||
      Object.keys(args.policy).some(k => !['mode', 'maxMiB', 'days', 'targets', 'overflow'].includes(k)))) {
    throw Error('보관 정책과 모드를 확인하세요.');
  }
  const write = action === 'save' || action === 'policy' && !!args.policy ||
    ['delete', 'cleanup'].includes(action) && confirm === true;
  return withArchive(store, write, (db, config) => {
    switch (action) {
      case 'policy':
        if (args.policy) {
          config = policy(args.policy);
          db.prepare('INSERT OR REPLACE INTO settings VALUES(1,?)').run(JSON.stringify(config));
        }
        return { policy: config };
      case 'status': {
        const items = db?.prepare('SELECT * FROM copies ORDER BY created DESC').all() || [];
        return { policy: config, bytes: usage(db), items };
      }
      case 'save': return save(store, db, config, args);
      case 'cleanup':
      case 'delete': {
        if (action === 'delete' && (!args.agent || !args.sessionId)) throw Error('에이전트와 세션 ID가 필요합니다.');
        const pending = plan(db, config, action === 'delete'
          ? row => row.agent === args.agent && row.session === args.sessionId : null);
        if (confirm !== true) return pending;
        if (review !== pending.review) throw Error('최신 정리 대상과 용량을 다시 확인하세요.');
        remove(db, pending.items);
        return { removed: pending.items.length, freed: pending.freed };
      }
      default: throw Error('보관 명령을 확인하세요.');
    }
  });
}

function autoArchive(store, event) {
  if (!event.ended) return;
  const config = archive(store, { action: 'policy' }).policy;
  if (!config.targets.includes('transcript')) return;
  const row = store.db.prepare('SELECT t.task_uid uid FROM task_sessions t JOIN sessions s ON s.id=t.session_key ' +
    'WHERE s.agent=? AND s.session_id=? ORDER BY t.id DESC LIMIT 1').get(event.agent, event.sessionId);
  if (row) archive(store, { action: 'save', idOrCode: row.uid, agent: event.agent, sessionId: event.sessionId });
}

function viewerArchive(root, args) {
  const store = require('./memory-store.cjs').createMemoryStore(root, { skipProjection: true });
  try { return { ok: true, result: archive(store, args) }; }
  finally { store.close(); }
}

module.exports = { archive, readArchived, autoArchive, viewerArchive };
