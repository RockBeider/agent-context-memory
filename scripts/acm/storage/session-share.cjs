const { checkpoint } = require('./checkpoints.cjs');
const { sanitize } = require('./handoff.cjs');
const { digest } = require('./session-retention.cjs');

const allowed = ['requirements', 'decisions', 'failures', 'completed', 'verification', 'remaining', 'next', 'excerpt'];

function share(store, id, { fields, review, confirm }) {
  if (!Array.isArray(fields) || !fields.length || fields.some(k => !allowed.includes(k))) {
    throw Error('공유할 요약 항목을 선택하세요.');
  }
  const current = checkpoint(store, id);
  const summary = current.checkpoints[0];
  if (!summary) throw Error('체크포인트가 없습니다.');
  const sessionIds = new Set(store.listTaskSessions(id).map(row => row.sessionId).filter(s => s && s.length >= 6));
  if (summary.sessionId) sessionIds.add(summary.sessionId);
  const data = {};
  for (const key of new Set(fields)) {
    if (!summary[key]) continue;
    if (/-----BEGIN .*PRIVATE KEY/.test(summary[key])) continue;
    data[key] = sanitize(summary[key])
      .replace(/(?:[A-Za-z]:[\\/]|\\\\|\/|~[\\/])\S+/g, '[PATH]')
      .replace(/\b(?:bearer\s+\S+|[\w-]*(?:token|key|passw(?:or)?d|secret)[\w-]*\s*[:=].*)/gi, '[REDACTED]')
      .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, '[ID]');
    for (const sessionId of sessionIds) data[key] = data[key].replaceAll(sessionId, '[ID]');
  }
  if (!Object.keys(data).length) throw Error('선택한 항목이 비어 있습니다.');
  const token = digest(JSON.stringify([current.taskCode, current.version, data]));
  if (!confirm) return { preview: data, review: token };
  if (review !== token || confirm !== true) throw Error('최신 공유 미리보기를 다시 확인하세요.');
  return { approved: data };
}

module.exports = { share };
