const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { resolveGitExecutable } = require('./check-git.cjs');
const { parseRanges, intersects, contentIds, isSha } = require('./session-files.cjs');

// 보류 사유(reason)는 groupStatus.partialHold의 로케일 키와 같다.
function hold(reason, file) {
  return Object.assign(Error(reason + ': ' + file), { holds: [{ reason, file }] });
}

function ensure(ok, file, reason) {
  if (!ok) throw hold(reason, file);
}

function evidence(store) {
  if (!store.db) return []; // Markdown 저장소에는 세션 이력이 없다.
  return alignRevisions(store.rootDir, dropCommitted(store.rootDir, store.db.prepare(
    'SELECT t.code, t.status, ts.session_key, f.path, f.ranges, f.confidence, f.overlap, f.previous, f.current, e.revision, e.evidence ' +
    'FROM session_files f JOIN session_events e ON e.id=f.event JOIN task_sessions ts ON ts.id=e.link ' +
    "JOIN tasks t ON t.uid=ts.task_uid WHERE f.action<>'reference' ORDER BY e.id DESC"
  ).all()));
}

// 기준 커밋이 달라도 그 파일의 내용이 같으면 구간을 그대로 비교할 수 있으므로 기준 커밋을 하나로 맞춘다.
// 내용이 다르거나 Git으로 확인하지 못한 기록은 그대로 두어 이후 검사에서 보류한다.
function alignRevisions(root, rows) {
  rows = rows.map(r => ({ ...r, origin: r.revision })); // 실제로 기록된 커밋
  const open = rows.filter(r => r.status !== 'done' && isSha(r.revision));
  if (!open.length) return rows;
  const key = r => r.revision + ':' + r.path;
  const ids = contentIds(root, [...new Map(open.flatMap(r => [[key(r), [r.revision, r.path]], ['HEAD:' + r.path, ['HEAD', r.path]]])).values()]);
  const bases = new Map(); // 경로와 내용 -> 대표 커밋. 현재 HEAD와 같으면 HEAD, 아니면 가장 최근 기록의 커밋
  const aligned = new Map();
  for (const r of open) {
    const id = ids.get(key(r));
    if (!id || id === 'missing') continue;
    const content = id + ':' + r.path;
    if (!bases.has(content)) bases.set(content, ids.get('HEAD:' + r.path) === id ? ids.get('HEAD') : r.revision);
    aligned.set(key(r), bases.get(content));
  }
  // 완료된 작업의 기록은 미완료 기록과 같은 커밋에 있던 것만 함께 옮겨 겹침 판정을 유지한다.
  return rows.map(r => (aligned.has(key(r)) ? { ...r, revision: aligned.get(key(r)) } : r));
}

// 미완료 작업의 기록이라도 당시 파일 내용 전체가 이후 커밋에 그대로 들어갔으면 남은 변경이 아니므로 근거에서 뺀다.
// 내용이 조금이라도 다르거나 Git으로 확인하지 못하면 기록을 유지한다.
function dropCommitted(root, rows) {
  const open = rows.filter(r => r.status !== 'done' && /^[a-f0-9]{40,64}$/.test(r.revision) && /^[a-f0-9]{64}$/.test(r.current));
  if (!open.length) return rows;
  const git = (args, input) => {
    const r = spawnSync(resolveGitExecutable(), ['--no-optional-locks', ...args], {
      cwd: root, input, windowsHide: true, maxBuffer: 67108864, stdio: ['pipe', 'pipe', 'ignore'],
    });
    return r.status === 0 ? r.stdout : null;
  };
  const paths = new Set(open.map(r => r.path));
  const blobs = new Map(); // 기준 커밋 -> 경로 -> 이후 커밋된 blob
  for (const revision of new Set(open.map(r => r.revision))) {
    const found = new Map();
    const log = git(['log', '--format=', '--raw', '--no-abbrev', '--no-renames', '-z', revision + '..HEAD'])?.toString('utf8') || '';
    for (const [, oid, file] of log.matchAll(/:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) [AMT]\0([^\0]+)/g)) {
      if (paths.has(file)) found.set(file, (found.get(file) || new Set()).add(oid));
    }
    blobs.set(revision, found);
  }
  const oids = [...new Set(open.flatMap(r => [...blobs.get(r.revision).get(r.path) || []]))];
  const data = oids.length ? git(['cat-file', '--batch'], oids.join('\n') + '\n') : null;
  if (!data) return rows;
  const digest = value => createHash('sha256').update(value).digest('hex');
  const hashes = new Map();
  for (let at = 0; at < data.length;) {
    const end = data.indexOf(10, at);
    const [oid, , size] = data.toString('latin1', at, end).split(' ');
    const body = data.subarray(end + 1, end + 1 + Number(size));
    // 작업 트리는 자동 줄바꿈 변환으로 CRLF일 수 있다.
    hashes.set(oid, [digest(body), digest(Buffer.from(body.toString('latin1').replace(/\r?\n/g, '\r\n'), 'latin1'))]);
    at = end + 2 + Number(size);
  }
  // 최신순이므로 커밋된 내용이 나온 뒤의 같은 세션·작업 기록은 그 내용에 이미 반영된 과거 기록이다.
  const settled = new Set();
  return rows.filter(r => {
    const key = JSON.stringify([r.code, r.session_key, r.path]);
    if (r.status !== 'done' && !settled.has(key) &&
        [...blobs.get(r.revision)?.get(r.path) || []].some(oid => hashes.get(oid)?.includes(r.current))) settled.add(key);
    return !settled.has(key);
  });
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

const firm = r => r.confidence === 'confirmed' && !r.overlap;
// 커밋에 넣는 구간, 사용자 승인이 필요한 구간, 승인으로도 풀 수 없는 구간
const INCLUDED = ['own', 'estimated', 'bundled', 'joined', 'reassigned'];
const REVIEWED = ['estimated', 'bundled', 'joined', 'reassigned', 'left'];
const HELD = ['unrecorded', 'session', 'crossed'];

// 구간 하나의 귀속을 판정한다. at은 기준 커밋이 같은 기록, stale은 기준 커밋이 다른 기록이다.
function judge(h, at, stale, codes, targets) {
  const claims = at.filter(r => r.ranges.some(c => c.hash === h.hash));
  if (!claims.length) return { kind: 'unrecorded', tasks: [] };
  const [first] = claims;
  if (claims.every(r => firm(r) && r.code === first.code && r.session_key === first.session_key)) {
    return { kind: codes.includes(first.code) ? 'own' : 'other', tasks: [first.code] };
  }
  // 덮인 이전 기록까지 봐야 다른 작업의 구간을 다시 고친 경우를 단독 기록으로 오인하지 않는다.
  // 다른 커밋에서 기록된 구간은 겹침이 관찰되지 않았다면 이 변경 전에 이미 되돌린 것이다.
  const covered = claims.some(r => r.overlap || r.confidence === 'unknown');
  const near = at.filter(r => claims.includes(r) || ((covered || claims.some(c => c.origin === r.origin)) &&
    r.ranges.some(c => c.hash === h.hash || intersects(c, h))));
  const tasks = [...new Set(near.map(r => r.code))];
  const foreign = r => r.session_key !== first.session_key;
  const distant = near.some(r => r.confidence === 'unknown') ? stale.filter(r => foreign(r) && r.status !== 'done') : [];
  if (near.some(foreign) || distant.length) {
    // 겹친 작업을 모두 함께 커밋하면 누구의 변경인지 나눌 필요가 없다.
    const joined = codes.length > 1 && [...near, ...distant].every(r => codes.includes(r.code));
    return { kind: joined ? 'joined' : 'session', tasks };
  }
  if (tasks.length > 1) return { kind: tasks.every(c => codes.includes(c)) ? 'bundled' : tasks.some(c => codes.includes(c)) ? 'crossed' : 'left', tasks };
  if (codes.includes(tasks[0])) return { kind: 'estimated', tasks };
  return { kind: near.every(r => r.confidence === 'estimated') && !targets.includes(tasks[0]) ? 'reassigned' : 'left', tasks };
}

// codes: 함께 커밋할 작업, targets: 이 파일을 Targets로 지정한 미완료 작업
// 승인이 필요한 구간은 review로 돌려주고, 승인으로도 풀 수 없으면 예외로 보류한다. everything이면 확정 구간도 돌려준다.
function prepare(root, bin, file, rows, { codes, targets = [], everything = false }) {
  const git = (...args) => execFileSync(bin, ['--literal-pathspecs', ...args], {
    cwd: root, encoding: 'utf8', maxBuffer: 2097152, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = (rows.find(r => codes.includes(r.code)) || rows[0])?.revision;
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
      const lines = part.split('\n').slice(1);
      const text = lines.filter(line => line.startsWith('+')).map(line => line.slice(1) + '\n').join('');
      return { ...ranges[i], text, lines: lines.filter(line => /^[+-]/.test(line)) };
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
  const at = rows.filter(r => r.revision === base).map(r => ({ ...r, ranges: JSON.parse(r.ranges) }));
  const stale = rows.filter(r => r.revision !== base);
  // 이전 커밋에서 기록했지만 지금은 남아 있지 않은 변경은 확인 대상이 아니다.
  const expected = at.filter(r => codes.includes(r.code)).filter((r, i, own) => r.origin === own[0].origin ||
    r.ranges.some(c => live.some(h => h.hash === c.hash)));
  // 자기 기록에 확정이 아닌 것이 섞여 있으면 확정 구간도 함께 확인받는다.
  const doubtful = !expected.every(firm);
  const judged = live.map(h => {
    const { kind, tasks } = judge(h, at, stale, codes, targets);
    return { ...h, tasks, kind: kind === 'own' && doubtful ? 'estimated' : kind };
  });
  const pick = kinds => judged.filter(h => kinds.includes(h.kind));
  const describe = h => ({ reason: h.kind, file, tasks: h.tasks, line: h.target, removed: h.size, added: h.length, lines: h.lines });
  const selected = pick(INCLUDED);
  if (!selected.length && !pick(HELD).some(h => h.kind !== 'unrecorded')) {
    throw Object.assign(hold('noEvidence', file), { holds: [{ reason: 'noEvidence', file }, ...pick([...HELD, 'left']).map(describe)] });
  }
  // 최신순 기록에서 같은 세션이 더 늦게 고친 구간이 덮었거나, 확인이 필요한 구간으로 남은 과거 구간은 대체된 것으로 본다.
  ensure(expected.every((r, i) => r.ranges.every(c => live.some(h => h.hash === c.hash) ||
    expected.slice(0, i).some(n => (n.session_key === r.session_key || codes.length > 1) && n.ranges.some(h => intersects(h, c))) ||
    // 함께 커밋할 다른 작업이 이 구간을 원래 내용으로 되돌렸다.
    expected.slice(0, i).some(n => n.code !== r.code && n.overlap && !n.ranges.length) ||
    judged.some(h => !['own', 'other'].includes(h.kind) && intersects(h, c)))), file, 'changed');
  const held = pick(HELD);
  if (held.length) throw Object.assign(hold(held[0].kind, file), { holds: held.map(describe) });
  for (const h of selected) for (const s of staged) {
    if (s.hash !== h.hash) ensure(s.start + s.size < h.start || h.start + h.size < s.start, file, 'staged');
  }
  return { file, mode, content: compose(original, head.concat(selected), file),
    index: compose(original, staged.concat(selected), file),
    review: pick(everything ? [...REVIEWED, 'own'] : REVIEWED).map(describe),
    ranges: selected.map(({ start, size, length }) => ({ start, size, length })) };
}

// 구간으로 나눌 수 없는 파일. 한 작업, 또는 함께 커밋할 작업들이 간접 근거로 남긴 기록이 기준 커밋부터 현재 내용까지
// 해시로 이어질 때만 파일 전체를 승인 대상으로 삼는다. 직접 편집 기록은 출처 불명의 변경을 빼고 남기므로 근거로 쓰지 않는다.
function whole(root, bin, file, rows, { codes, targets = [] }) {
  const git = (...args) => execFileSync(bin, ['--literal-pathspecs', ...args], {
    cwd: root, encoding: 'utf8', maxBuffer: 16777216, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const chain = rows.filter(r => r.status !== 'done' || r.revision === rows[0].revision).reverse();
  const [first] = chain;
  if (!first) return null;
  const own = codes.includes(first.code);
  const tasks = [...new Set(chain.map(r => r.code))];
  const joined = codes.length > 1 && tasks.every(c => codes.includes(c));
  if (!joined && ((!own && targets.includes(first.code)) ||
    !chain.every(r => r.code === first.code && r.session_key === first.session_key))) return null;
  // 같은 변경을 여러 세션이 차례로 관찰할 수 있으므로 각 기록은 앞서 기록된 내용 중 하나에서 이어지면 된다.
  // 이전 내용이 없으면 그 세션이 기준 커밋 상태에서 처음 관찰한 것이다.
  const known = new Set(), seen = new Set();
  for (const r of chain) {
    const linked = r.previous ? known.has(r.previous) : !seen.has(r.session_key) || known.has(null);
    if (!linked || r.revision !== first.revision || r.evidence.includes('hook')) return null;
    known.add(r.current);
    seen.add(r.session_key);
  }
  try {
    const full = path.join(root, file);
    const digest = require('node:crypto').createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    if (digest !== chain.at(-1).current || !fs.lstatSync(full).isFile()) return null;
    const blob = rev => git('ls-tree', rev, '--', file);
    if (!blob('HEAD') || blob('HEAD') !== blob(first.revision)) return null;
    const lines = git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '-U0', 'HEAD', '--', file)
      .split(/^@@ .*$/m).slice(1).flatMap(part => part.split('\n').filter(l => /^[+-]/.test(l)));
    const count = sign => lines.filter(l => l[0] === sign).length;
    return { reason: tasks.length > 1 ? 'joined' : own ? 'estimated' : 'reassigned', whole: digest, file, tasks, removed: count('-'), added: count('+'), lines };
  } catch { return null; }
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

module.exports = { evidence, hold, prepare, whole, stage, commit };
