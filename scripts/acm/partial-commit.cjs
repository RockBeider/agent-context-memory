const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseRanges, intersects } = require('./session-files.cjs');

// 보류 사유(reason)는 groupStatus.partialHold의 로케일 키와 같다.
function hold(reason, file) {
  return Object.assign(Error(reason + ': ' + file), { holds: [{ reason, file }] });
}

function ensure(ok, file, reason) {
  if (!ok) throw hold(reason, file);
}

function evidence(store) {
  if (!store.db) return []; // Markdown 저장소에는 세션 이력이 없다.
  return store.db.prepare(
    'SELECT t.code, ts.session_key, f.path, f.ranges, f.confidence, f.overlap, e.revision ' +
    'FROM session_files f JOIN session_events e ON e.id=f.event JOIN task_sessions ts ON ts.id=e.link ' +
    "JOIN tasks t ON t.uid=ts.task_uid WHERE f.action<>'reference' ORDER BY e.id DESC"
  ).all();
}

// 원본 줄 번호 기준으로 재구성한다. 오프셋 추측이나 유사한 문맥 검색을 허용하지 않는다.
function compose(base, ranges, file) {
  const lines = base.match(/[^\n]*\n|[^\n]+$/g) || [];
  const ordered = [...new Map(ranges.map(h => [h.hash, h])).values()].sort((a, b) => a.start - b.start);
  let cursor = 0;
  const out = [];
  for (const h of ordered) {
    const offset = h.size ? h.start - 1 : h.start;
    ensure(offset >= cursor && offset + h.size <= lines.length, file, 'changed');
    out.push(lines.slice(cursor, offset).join(''), h.text);
    cursor = offset + h.size;
  }
  return out.join('') + lines.slice(cursor).join('');
}

function prepare(root, bin, file, rows, code) {
  const git = (...args) => execFileSync(bin, ['--literal-pathspecs', ...args], {
    cwd: root, encoding: 'utf8', maxBuffer: 2097152, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = rows.find(r => r.code === code)?.revision;
  ensure(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base), file, 'noEvidence');
  try { git('merge-base', '--is-ancestor', base, 'HEAD'); }
  catch { throw hold('base', file); }
  const entry = git('ls-tree', base, '--', file);
  ensure(entry, file, 'newFile');
  const mode = entry.split(' ')[0];
  ensure(/^100(644|755)$/.test(mode) && git('ls-files', '-s', '--', file).startsWith(mode + ' '), file, 'unsupported');
  const original = git('cat-file', 'blob', base + ':' + file);
  ensure(!/[\0\uFFFD]/.test(original), file, 'unsupported');
  function changes(...args) {
    const patch = git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '-U0', ...args, '--', file);
    if (!patch) return [];
    const ranges = parseRanges(patch);
    ensure(ranges?.length && !/^(?:old mode|new mode|deleted file|new file|\\ )/m.test(patch) &&
      !/[\0\uFFFD]/.test(patch), file, 'unsupported');
    return patch.split(/^@@ /m).slice(1).map((part, i) => {
      const text = part.split('\n').slice(1).filter(line => line.startsWith('+')).map(line => line.slice(1) + '\n').join('');
      return { ...ranges[i], text };
    });
  }
  const work = changes(base);
  const head = changes(base, 'HEAD');
  const staged = changes('--cached', base);
  const current = git('cat-file', 'blob', 'HEAD:' + file);
  const index = git('cat-file', 'blob', ':' + file);
  ensure(compose(original, head, file) === current && compose(original, staged, file) === index, file, 'unsupported');
  const live = work.filter(h => !head.some(prev => prev.hash === h.hash));
  ensure(head.every(h => work.some(w => w.hash === h.hash) && staged.some(s => s.hash === h.hash)), file, 'changed');
  const selected = [];
  const expected = rows.filter(r => r.code === code && r.revision === base);
  ensure(expected.every(r => r.confidence === 'confirmed' && !r.overlap), file, 'unclear');
  // 최신순 기록에서 같은 세션이 더 늦게 확정한 구간이 덮은 과거 구간은 대체된 것으로 본다.
  ensure(expected.every((r, i) => JSON.parse(r.ranges).every(c => live.some(h => h.hash === c.hash) ||
    expected.slice(0, i).some(n => n.session_key === r.session_key && JSON.parse(n.ranges).some(h => intersects(h, c))))), file, 'changed');
  for (const h of live) {
    const claims = rows.filter(r => r.revision === base && JSON.parse(r.ranges).some(c => c.hash === h.hash));
    ensure(claims.length && claims.every(r => r.confidence === 'confirmed' && !r.overlap &&
      r.code === claims[0].code && r.session_key === claims[0].session_key), file, 'unclear');
    if (claims[0].code === code) selected.push(h);
  }
  ensure(selected.length, file, 'noEvidence');
  for (const h of selected) for (const s of staged) {
    if (s.hash !== h.hash) ensure(s.start + s.size < h.start || h.start + h.size < s.start, file, 'staged');
  }
  return { file, mode, content: compose(original, head.concat(selected), file),
    index: compose(original, staged.concat(selected), file),
    ranges: selected.map(({ start, size, length }) => ({ start, size, length })) };
}

function stage(root, bin, env, plans, field = 'content') {
  for (const plan of plans) {
    const opts = { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] };
    const oid = execFileSync(bin, ['hash-object', '-w', '--stdin'], { ...opts, input: plan[field] }).trim();
    execFileSync(bin, ['update-index', '--cacheinfo', plan.mode, oid, plan.file], opts);
  }
}

// 실제 인덱스의 복사본에 승인된 구간만 반영하고 훅이 성공하면 교체한다.
function commit(root, bin, preparePlans, files, message, check) {
  const run = (env, args, input) => execFileSync(bin, ['--literal-pathspecs', ...args], {
    cwd: root, env: { ...process.env, ...env }, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const index = path.resolve(root, run({}, ['rev-parse', '--git-path', 'index']).trim());
  const lock = index + '.lock';
  const temp = index + '.acm-' + require('node:crypto').randomUUID();
  const env = { GIT_INDEX_FILE: temp };
  const pending = { GIT_INDEX_FILE: lock };
  let installed = false;
  fs.copyFileSync(index, lock, fs.constants.COPYFILE_EXCL);
  try {
    const plans = preparePlans();
    const rest = files.filter(p => !plans.some(f => f.file === p));
    ensure(!run({}, ['ls-files', '-u']), 'index', 'staged');
    run(env, ['read-tree', 'HEAD']);
    if (rest.length) {
      for (const p of rest) {
        ensure(!run({}, ['diff', '--cached', '--name-only', '--', p]) ||
          !run({}, ['diff', '--name-only', '--', p]), p, 'staged');
      }
      run(env, ['add', '--', ...rest]);
      run(pending, ['add', '--', ...rest]);
    }
    stage(root, bin, env, plans);
    stage(root, bin, pending, plans, 'index');
    const result = check(files, env);
    if (result.failed || result.found) throw Error(result.detail);
    run(env, ['commit', '-F', '-'], message);
    fs.renameSync(lock, index);
    installed = true;
  } finally {
    fs.rmSync(temp, { force: true });
    if (!installed) fs.rmSync(lock, { force: true });
  }
}

module.exports = { evidence, hold, prepare, stage, commit };
