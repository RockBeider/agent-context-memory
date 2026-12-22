const { scrubText } = require('./secret-scrubber.cjs');
const { resolveGitRefFast } = require('../check-git.cjs');

const fields = ['requirements', 'decisions', 'completed', 'failures', 'verification', 'remaining', 'next'];
const patchSchema = {
  type: 'object', additionalProperties: false, required: ['expectedVersion'],
  properties: {
    expectedVersion: { type: 'integer', minimum: 0 },
    mode: { type: 'string', enum: ['light', 'balanced'] },
    ...Object.fromEntries(fields.map(key => [key, { type: 'string', maxLength: 2048 }])),
    excerpt: { type: 'string', maxLength: 1024 },
    files: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 300 } },
    agent: { type: 'string', maxLength: 64 },
    sessionId: { type: 'string', maxLength: 200 },
  },
};

function clean(value, bytes) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > bytes || value.includes('\0')) {
    throw Error('체크포인트 항목은 ' + bytes + '바이트 이내의 문자열이어야 합니다.');
  }
  const text = scrubText(value.trim().replace(/\r\n?/g, '\n')).text
    .replace(/\b((?:password|passwd|secret|api[_-]?key|token|authorization)["']?\s*[:=]\s*).+$/gim, '$1[REDACTED]');
  if (Buffer.byteLength(text) > bytes || /-----BEGIN .*PRIVATE KEY/.test(text)) throw Error('항목을 정제한 후 다시 저장하세요.');
  return text;
}

function paths(files) {
  if (!Array.isArray(files) || files.length > 20) throw Error('파일 참조는 최대 20개입니다.');
  return [...new Set(files.map(file => {
    const p = clean(file, 300).replace(/\\/g, '/');
    if (!p || p.includes('[REDACTED') || /[:\x00-\x1f]|(^|\/)\.|^\/|\/\/|\/$|(?:secret|password|credential|token|id_rsa)|\.(?:pem|key|env|pfx|p12|db|sqlite|jsonl)$/i.test(p)) {
      throw Error('민감 경로를 제외한 프로젝트 상대 경로만 허용합니다.');
    }
    return p;
  }))].sort();
}

function save(store, uid, patch, previous) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
      Object.keys(patch).some(k => !Object.hasOwn(patchSchema.properties, k))) {
    throw Error('체크포인트 입력 형식이 올바르지 않습니다.');
  }
  const version = previous?.version ?? 0;
  if (patch.expectedVersion !== version) throw Error('최신 체크포인트를 확인하고 expectedVersion=' + version + '으로 갱신하세요.');
  // 보관본을 열 수 없어도 요약은 계속 저장하고 새 발췌는 제외한다.
  let light = true;
  try {
    light = require('./session-retention.cjs').withArchive(store, false, (_, config) => config.mode === 'light');
  } catch { /* 요약만 저장 */ }
  const mode = light ? 'light' : patch.mode === undefined ? previous?.mode ?? 'balanced' : patch.mode;
  if (!['light', 'balanced'].includes(mode)) throw Error('지원하지 않는 체크포인트 모드입니다.');
  const old = previous ? JSON.parse(previous.summary) : {};
  const data = {};
  for (const key of fields) {
    const text = patch[key] === undefined ? old[key] : clean(patch[key], 2048);
    if (text) data[key] = text;
  }
  if (!Object.keys(data).length) throw Error('비어 있는 요약은 저장할 수 없습니다.');
  data.files = patch.files === undefined ? old.files || [] : paths(patch.files);
  const summary = JSON.stringify(data);
  if (Buffer.byteLength(summary) > 24576) throw Error('체크포인트 요약은 24 KiB 이내여야 합니다.');
  const db = store.db;
  let link = null;
  if (patch.agent !== undefined || patch.sessionId !== undefined) {
    const agent = clean(patch.agent, 64);
    const session = clean(patch.sessionId, 200);
    link = db.prepare('SELECT t.id FROM task_sessions t JOIN sessions s ON s.id=t.session_key ' +
      'WHERE t.task_uid=? AND s.agent=? AND s.session_id=? ORDER BY t.id DESC LIMIT 1').get(uid, agent, session)?.id;
    if (!link) throw Error('해당 태스크에 연결된 세션을 찾을 수 없습니다.');
  }
  // 발췌는 명시적으로 받은 내용만 사용하고 경량 전환 시 과거 발췌도 제거한다.
  const excerpt = mode === 'light' ? '' : patch.excerpt === undefined ? previous?.excerpt ?? '' : clean(patch.excerpt, 1024);
  const head = resolveGitRefFast(store.rootDir, 'HEAD');
  const revision = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head) ? head : null;
  const baseline = JSON.stringify(require('./handoff.cjs').capture(store.rootDir, data.files));
  if (previous && previous.summary === summary && previous.excerpt === excerpt && previous.mode === mode &&
      previous.link === link && previous.revision === revision && previous.baseline === baseline) return false;
  if (mode === 'light' && (!light || patch.mode === 'light')) db.prepare("UPDATE session_checkpoints SET excerpt='' WHERE task_uid=?").run(uid);
  db.prepare('INSERT INTO session_checkpoints(task_uid,version,link,created_at,revision,mode,summary,excerpt,baseline) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(uid, version + 1, link, new Date().toISOString(), revision, mode, summary, excerpt, baseline);
  db.prepare('DELETE FROM session_checkpoints WHERE task_uid=? AND version<=?').run(uid, version + 1 - 8);
  return true;
}

function checkpoint(store, id, { patch, limit = 1 } = {}) {
  if (!store.db || !store._runInTx) throw Error('체크포인트는 SQLite 프로젝트에서만 사용할 수 있습니다.');
  if (typeof id !== 'string' || !id.trim() || !Number.isInteger(limit) || limit < 1 || limit > 8) {
    throw Error('태스크 ID와 1~8 범위의 조회 건수를 확인하세요.');
  }
  const run = () => {
    const task = store.getTask(id);
    if (!task || task.deletedAt) throw Error('태스크를 찾을 수 없습니다.');
    const uid = task.uid;
    const select = store.db.prepare('SELECT c.*,s.agent,s.session_id AS sessionId FROM session_checkpoints c ' +
      'LEFT JOIN task_sessions t ON c.link=t.id LEFT JOIN sessions s ON t.session_key=s.id ' +
      'WHERE c.task_uid=? ORDER BY c.version DESC LIMIT ?');
    const saved = patch !== undefined && save(store, uid, patch, select.get(uid, 1));
    const checkpoints = select.all(uid, limit).map(row => ({
      version: row.version, createdAt: row.created_at, revision: row.revision, mode: row.mode,
      ...(row.link ? { agent: row.agent, sessionId: row.sessionId } : {}),
      ...JSON.parse(row.summary), ...(row.excerpt ? { excerpt: row.excerpt } : {}),
    }));
    return { taskCode: task.code, saved, version: checkpoints[0]?.version ?? 0, checkpoints };
  };
  return patch === undefined ? run() : store._runInTx(run);
}

module.exports = { checkpoint, patchSchema, paths };
