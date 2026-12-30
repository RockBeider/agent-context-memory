const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { scrubText } = require('./storage/secret-scrubber.cjs');
const { checkpoint } = require('./storage/checkpoints.cjs');

const HEADER = 128 * 1024;
const WINDOW = 1024 * 1024 - HEADER;
const RESPONSE = 128 * 1024;
const CURSOR = /^(\d{1,16}):(\d{1,16}):([01]):([a-f0-9]{64})$/;
const decoder = new TextDecoder('utf8', { fatal: true });

function resolveSource({ agent, sessionId, transcriptPath: file }) {
  const home = os.homedir();
  const roots = {
    codex: path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'sessions'),
    'claude-code': path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects'),
    'gemini-cli': path.join(home, '.gemini', 'tmp'),
  };
  if (!Object.hasOwn(roots, agent)) return { status: 'unsupported' };
  if (!file) return { status: 'unavailable' };
  const root = roots[agent];
  if (!path.isAbsolute(file) || !path.isAbsolute(root) || file.includes('\0') ||
      file.split(/[\\/]/).includes('..') || !/^[\w-][\w.-]{0,199}$/.test(sessionId)) return { status: 'denied' };
  if (process.platform === 'win32' && (file.startsWith('\\\\') || root.startsWith('\\\\'))) return { status: 'denied' };
  const relative = path.relative(root, file);
  if (path.isAbsolute(relative) || relative.startsWith('..') || relative.includes(':')) return { status: 'denied' };
  const name = path.basename(file);
  if (!name.endsWith('.jsonl')) return { status: 'unsupported' };
  if (agent === 'codex' && !(name.startsWith('rollout-') && name.endsWith('-' + sessionId + '.jsonl')) ||
      agent === 'claude-code' && name !== sessionId + '.jsonl' ||
      agent === 'gemini-cli' && path.basename(path.dirname(file)) !== 'chats') return { status: 'denied' };
  const real = fs.realpathSync(file);
  if (path.relative(file, real) !== '' || path.relative(root, fs.realpathSync(root)) !== '') {
    return { status: 'denied' };
  }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) return { status: 'denied' };
  return { file: real, stat };
}

function message(row, session) {
  let role, content;
  if (session.agent === 'codex') {
    if (row.type !== 'response_item' || row.payload?.type !== 'message') return null;
    ({ role, content } = row.payload);
  } else if (session.agent === 'claude-code') {
    if (row.sessionId !== session.sessionId || row.isMeta || row.isSidechain ||
        row.type !== row.message?.role) return null;
    ({ role, content } = row.message);
  } else {
    role = row.type === 'gemini' ? 'assistant' : row.type;
    content = row.content;
  }
  if (role !== 'user' && role !== 'assistant') return null;
  if (Array.isArray(content)) {
    content = content.filter(part => typeof part?.text === 'string' && !part.thought &&
      (session.agent === 'gemini-cli' ? !part.type : session.agent === 'codex'
        ? part.type === (role === 'user' ? 'input_text' : 'output_text') : part.type === 'text'))
      .map(part => part.text).join('\n');
  }
  if (typeof content !== 'string' || !content.trim() ||
      /^\s*(?:<environment_context>|<permissions instructions>|<turn_aborted>|# AGENTS\.md instructions for )/.test(content)) return null;
  if (session.transcriptPath) content = content.replaceAll(session.transcriptPath, '[REDACTED]');
  const text = /-----BEGIN .*PRIVATE KEY/.test(content) ? '[REDACTED]' :
    scrubText(content).text.replace(/(?:[\w-]{0,64}(?:password|passwd|secret|api[_-]?key|token|authorization)["']?\s*[:=]\s*|Bearer\s+).+$/gim,
      '[REDACTED]');
  const timestamp = typeof row.timestamp === 'string' && /^\d{4}-\d\d-\d\dT[\d:.+Z-]{8,30}$/.test(row.timestamp)
    ? row.timestamp : null;
  return { role, timestamp, text };
}

function readBytes(fd, start, length) {
  if (typeof fd === 'function') return fd(start, length);
  const buf = Buffer.alloc(length);
  if (fs.readSync(fd, buf, 0, length, start) !== length) throw Error('파일 변경');
  return buf;
}

// 커서는 페이지 위치만 가리킨다. 매번 태스크 연결과 원본을 다시 검증한다.
function readPage(fd, stat, session, task, { limit, search, caseSensitive, cursor }) {
  if (!stat.size) return { status: cursor ? 'changed' : 'pending' };
  const head = readBytes(fd, 0, Math.min(HEADER, stat.size));
  const newline = head.indexOf(10);
  if (session.agent !== 'claude-code') {
    if (newline < 0 && stat.size > HEADER) return { status: 'unsupported' };
    let meta;
    try { meta = JSON.parse(decoder.decode(newline < 0 ? head : head.subarray(0, newline))); }
    catch { return { status: newline < 0 ? 'pending' : 'unsupported' }; }
    const id = session.agent === 'codex' ? meta?.type === 'session_meta' && meta.payload?.id : meta?.sessionId;
    if (!id) return { status: 'unsupported' };
    if (id !== session.sessionId) return { status: 'denied' };
  }
  const fingerprint = (size, end, skipping) => createHash('sha256').update(JSON.stringify([
    task.uid, session.agent, session.sessionId, stat.dev, stat.ino, stat.birthtimeMs, size, end, skipping, search, caseSensitive,
  ])).update(head.subarray(0, size)).digest('hex');
  let size = stat.size, end = size, skipping = 0;
  if (cursor !== undefined) {
    const parts = CURSOR.exec(cursor);
    [size, end, skipping] = parts.slice(1, 4).map(Number);
    if (!end || end > size || size > stat.size || parts[4] !== fingerprint(size, end, skipping)) return { status: 'changed' };
  }
  const start = Math.max(0, end - WINDOW);
  const data = readBytes(fd, start, end - start);
  const messages = [];
  const warnings = new Set();
  const fold = s => caseSensitive ? s : s.toLowerCase();
  const needle = fold(search);
  let pos = data.length, used = 0, recognized = false;
  while (pos > 0) {
    const stop = pos - Number(data[pos - 1] === 10);
    const prev = stop ? data.lastIndexOf(10, stop - 1) : -1;
    if (prev < 0 && start) {
      // 경계를 걸친 레코드는 다음 창에서 다시 읽고 창보다 큰 레코드만 건너뛴다.
      if (pos === data.length) {
        skipping = 1;
        warnings.add('oversized');
        pos = 0;
      }
      break;
    }
    const line = prev + 1;
    if (skipping) { skipping = 0; pos = line; continue; }
    if (stop === line) { pos = line; continue; }
    let item;
    try {
      const row = JSON.parse(decoder.decode(data.subarray(line, stop)));
      if (session.agent === 'codex' && ['response_item', 'event_msg', 'turn_context'].includes(row?.type) ||
          session.agent === 'claude-code' && row?.sessionId === session.sessionId && ['user', 'assistant'].includes(row.type)) {
        recognized = true;
      }
      item = message(row, session);
    } catch {
      warnings.add(start + pos === size && pos === stop ? 'pending' : 'malformed');
    }
    if (item) {
      recognized = true;
      const index = fold(item.text).indexOf(needle);
      if (index >= 0) {
        if (Buffer.byteLength(item.text) > 8192) {
          const offset = Math.max(0, index - 512);
          item.text = Buffer.from(item.text.slice(offset, offset + 8192)).subarray(0, 8192)
            .toString('utf8').replace(/^\uFFFD|\uFFFD$/g, '');
          item.truncated = true;
        }
        const bytes = Buffer.byteLength(JSON.stringify(item));
        if (used + bytes > RESPONSE - 2048) break;
        used += bytes;
        messages.push(item);
      }
    }
    pos = line;
    if (messages.length === limit) break;
  }
  end = start + pos;
  const nextCursor = end ? [size, end, skipping, fingerprint(size, end, skipping)].join(':') : null;
  let status = end || warnings.size ? 'partial' : 'available';
  if (!recognized && !end && !cursor) {
    const metadataOnly = session.agent !== 'claude-code' && (newline < 0 || newline === stat.size - 1);
    status = warnings.has('pending') || metadataOnly ? 'pending' : 'unsupported';
  }
  return { status, messages, hasMore: !!end, nextCursor, warnings: [...warnings] };
}

function transcript(store, id, options = {}) {
  const { agent, sessionId, limit = 30, search = '', caseSensitive = false, cursor } = options;
  if (!store.db || typeof id !== 'string' || !id.trim() || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      typeof search !== 'string' || search.length > 256 || typeof caseSensitive !== 'boolean' ||
      (cursor !== undefined && (typeof cursor !== 'string' || !CURSOR.test(cursor))) ||
      (agent !== undefined && typeof agent !== 'string') || (sessionId !== undefined && typeof sessionId !== 'string')) {
    throw Error('SQLite 태스크와 원문 조회 옵션을 확인하세요.');
  }
  const task = store.getTask(id);
  if (!task || task.deletedAt) throw Error('태스크를 찾을 수 없습니다.');
  const base = { taskCode: task.code, source: 'local', messages: [], hasMore: false, nextCursor: null, warnings: [] };
  const rows = store.listTaskSessions(task.uid).filter(s =>
    (agent === undefined || agent === s.agent) && (sessionId === undefined || sessionId === s.sessionId));
  const unique = [...new Map(rows.map(s => [JSON.stringify([s.agent, s.sessionId]), s])).values()];
  if (!unique.length && (agent !== undefined || sessionId !== undefined)) return { ...base, status: 'denied' };
  if (unique.length > 1) return { ...base, status: 'select',
    sessions: unique.slice(0, 100).map(({ agent, sessionId }) => ({ agent, sessionId })) };
  let result = { status: 'unavailable' };
  let fd;
  try {
    if (unique.length) {
      const source = resolveSource(unique[0]);
      if (source.status) result = source;
      else {
        fd = fs.openSync(source.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.dev !== source.stat.dev || stat.ino !== source.stat.ino ||
            fs.realpathSync(source.file) !== source.file) return { ...base, status: 'denied' };
        result = readPage(fd, stat, unique[0], task, { limit, search, caseSensitive, cursor });
        if (fs.fstatSync(fd).size < stat.size) result = { status: 'changed' };
      }
    }
  } catch (err) {
    result = { status: err.code === 'ENOENT' ? 'missing' : 'denied' };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  if (unique.length && ['missing', 'pending', 'unavailable', 'unsupported'].includes(result.status)) {
    try {
      const archived = require('./storage/session-archive.cjs').readArchived(store, task, unique[0],
        (read, stat) => readPage(read, stat, unique[0], task, { limit, search, caseSensitive, cursor }));
      if (archived) return { ...base, ...archived, source: 'archive' };
    } catch { result.warnings = ['archiveError']; }
  }
  if (['missing', 'pending', 'unsupported', 'unavailable', 'denied'].includes(result.status)) {
    result.checkpoint = checkpoint(store, task.uid).checkpoints[0] || null;
  }
  return { ...base, ...result };
}

module.exports = { transcript, resolveSource, readPage };
