const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const hash = data => require('node:crypto').createHash('sha256').update(data).digest('hex');
const excluded = /(?:^|\/)(?:\.|node_modules(?:\/|$)|tmp\/|temp\/|coverage\/|__pycache__\/|id_(?:rsa|ed25519)|[^/]*(?:secret|credential|password|token|private[_-]?key))|\.(?:pem|key|pfx|p12|env|log|tmp|bak|swp|db|sqlite|jsonl)$|~$|[\x00-\x1f:\\]/i;
const allowed = p => p && p.length <= 300 && !excluded.test(p) && !path.isAbsolute(p) &&
  !/(^|\/)(?:auth|passwd|api[_-]?key|config\.local|keystore|ssh|certs?)(?:[./_-]|$)|\.(?:crt|der|jks|kdbx|p8|ppk|cache|temp)$/i.test(p);

function git(root, args, input) {
  const r = spawnSync('git', ['--no-optional-locks', '--literal-pathspecs', ...args], {
    cwd: root, input, windowsHide: true, encoding: 'utf8', maxBuffer: 512 * 1024, timeout: 1500,
  });
  return r.status === 0 ? r.stdout : null;
}

const isSha = v => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v);

// 구간은 기준 커밋의 파일 내용으로 식별하므로 커밋이 달라도 그 파일이 같으면 이전 기록이 유효하다.
// [커밋, 경로] 목록을 한 번에 조회해 '커밋:경로' -> 내용 ID로 돌려준다. 커밋에 없는 파일은 'missing'이고,
// 확인하지 못한 항목은 넣지 않는다. 커밋 자체는 '커밋' -> SHA로 넣는다.
function contentIds(root, pairs) {
  const ids = new Map();
  const revisions = [...new Set(pairs.map(([revision]) => revision))];
  if (!revisions.length) return ids;
  const names = [...revisions.map(r => r + '^{commit}'), ...pairs.map(([r, p]) => r + ':' + p)];
  const lines = git(root, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], names.join('\n') + '\n')?.trimEnd().split('\n');
  if (lines?.length !== names.length) return ids;
  revisions.forEach((r, i) => { if (lines[i].endsWith(' commit')) ids.set(r, lines[i].split(' ')[0]); });
  pairs.forEach(([r, p], i) => {
    const line = lines[revisions.length + i];
    if (!ids.has(r)) return;
    if (line.endsWith(' missing')) ids.set(r + ':' + p, 'missing');
    else if (line.endsWith(' blob')) ids.set(r + ':' + p, line.split(' ')[0]);
  });
  return ids;
}

function snapshot(root) {
  const files = Object.create(null);
  let count = 0, bytes = 0;
  function add(p, status) {
    if (!allowed(p)) return;
    if (++count > 512) throw Error('경로 한도');
    const full = path.join(root, p);
    const stat = fs.lstatSync(full, { throwIfNoEntry: false });
    if (!stat) {
      files[p] = { value: 'deleted', status };
      return;
    }
    if (!stat.isFile() || fs.realpathSync(full) !== full) return;
    if (stat.size > 1024 * 1024 || (bytes += stat.size) > 8388608) throw Error('파일 한도');
    files[p] = { value: hash(fs.readFileSync(full)), status };
  }
  const prefix = git(root, ['rev-parse', '--show-prefix']);
  if (prefix != null) {
    // 중첩 프로젝트에서 상위 저장소 경로를 수집하지 않는다.
    if (prefix.trim()) return null;
    const revision = git(root, ['rev-parse', '--verify', 'HEAD'])?.trim() || 'unborn';
    const status = git(root, ['status', '--porcelain=v1', '-z', '--no-renames', '-uall']);
    if (status == null) return null;
    for (const line of status.split('\0')) if (line) add(line.slice(3), line.slice(0, 2));
    return { revision, files };
  }
  if (fs.existsSync(path.join(root, '.git'))) return null;
  let visited = 0;
  function walk(dir) {
    for (const item of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const p = dir + item.name;
      if (++visited > 2048 || p.length > 300) throw Error('탐색 한도');
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) {
        if (allowed(p + '/') && !fs.existsSync(path.join(root, p, '.git'))) walk(p + '/');
      } else if (item.isFile()) add(p, '');
    }
  }
  walk('');
  return { revision: null, files };
}

function hunks(root, revision, p, removed) {
  if (!revision || revision === 'unborn') return [];
  const output = git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '-U0', revision, '--', p]);
  return parseRanges(output, removed);
}

// 구간은 DB에 저장되므로 본문을 담지 않는다. 삭제된 줄이 필요하면 removed(Map)로 따로 받는다.
function parseRanges(output, removed) {
  if (!output) return [];
  const parts = output.split(/^@@ /m).slice(1);
  if (parts.length > 32) return null;
  return parts.map(part => {
    const [, start, size = '1', target, length = '1'] = /^-(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(part);
    const body = part.slice(part.indexOf('\n'));
    const range = { start: +start, size: +size, target: +target, length: +length, hash: hash(start + ':' + body) };
    removed?.set(range.hash, body.split('\n').filter(l => l[0] === '-').map(l => l.slice(1).replace(/\r$/, '')));
    return range;
  });
}

function intersects(a, b) {
  return a.start < b.start + Math.max(1, b.size) && b.start < a.start + Math.max(1, a.size);
}

// Codex는 편집 경로를 별도 필드가 아닌 패치 본문의 머리글로 전달한다. 본문 줄은 +, -, 공백으로 시작한다.
function patchPaths({ tool_input: input, tool_response: response }) {
  if (typeof input?.command !== 'string' || (typeof response === 'string' && !/^Exit code: 0\b/.test(response))) return [];
  return [...input.command.matchAll(/^\*\*\* (?:(?:Update|Add|Delete) File|Move to): (.+?)\r?$/gm)].slice(0, 64).map(m => m[1]);
}

// NotebookEdit는 패치 대신 편집 전후의 파일 전문을 보고한다. 앞뒤의 같은 줄을 덜어내 한 블록으로 만든다.
function wholeFileBlock(original, updated) {
  const split = text => text.replace(/\r?\n$/, '').split(/\r?\n/);
  const past = split(original), now = split(updated);
  const limit = Math.min(past.length, now.length);
  let head = 0, tail = 0;
  while (head < limit && past[head] === now[head]) head++;
  while (tail < limit - head && past.at(-1 - tail) === now.at(-1 - tail)) tail++;
  if (head === past.length && head === now.length) return [];
  // 셀처럼 비슷한 줄이 반복되면 Git은 같은 추가·삭제를 더 위쪽에 표시할 수 있다. 그 범위까지 문맥에 넣는다.
  const slide = lines => {
    const end = lines.length - tail;
    let k = 0;
    while (end > head && k < head && lines[head - 1 - k] === lines[end - 1 - k]) k++;
    return k;
  };
  const from = Math.max(head - 1 - Math.max(slide(past), slide(now)), 0);
  return [{ at: from + 1, lines: [
    ...now.slice(from, head).map(l => ' ' + l),
    ...past.slice(head, past.length - tail).map(l => '-' + l),
    ...now.slice(head, now.length - tail).map(l => '+' + l),
    ...now.slice(now.length - tail).slice(0, 1).map(l => ' ' + l),
  ] }];
}

// 보고된 편집 결과와 현재 파일이 다르면 그 사이 다른 변경이 섞였으므로 직접 편집의 근거로 쓰지 않는다.
function intact(file, response) {
  const lf = text => text.replace(/\r\n/g, '\n');
  return typeof response?.updated_file !== 'string' ||
    (fs.existsSync(file) && lf(fs.readFileSync(file, 'utf8')) === lf(response.updated_file));
}

// 편집 도구가 보고한 한 파일의 변경 줄. at은 새 파일의 시작 줄 번호이며 Codex 패치에는 없다.
function patchBlocks({ tool_name: tool, tool_input: input, tool_response: response }, isTarget) {
  let blocks = [];
  if (tool === 'apply_patch') {
    let active = false;
    for (const line of input.command.split(/\r?\n/)) {
      const [, kind, name] = /^\*\*\* (?:(\w+) File: (.+)|.*)$/.exec(line) || [];
      if (line.startsWith('*** ')) {
        if (kind) active = kind === 'Update' && isTarget(name);
        if (kind || line === '*** End Patch') blocks.push({ lines: [] });
      } else if (active) {
        if (line.startsWith('@@')) blocks.push({ lines: [] });
        else blocks.at(-1).lines.push(line || ' ');
      }
    }
    blocks = blocks.filter(b => b.lines.length);
  } else if (Array.isArray(response?.structuredPatch)) {
    blocks = response.structuredPatch.map(h => ({ at: h.newStart, lines: h.lines.filter(l => l[0] !== '\\').map(l => l.replace(/\r$/, '')) }));
  } else if (typeof response?.original_file === 'string' && typeof response.updated_file === 'string') {
    blocks = wholeFileBlock(response.original_file, response.updated_file);
  }
  return blocks.every(b => b.lines.every(l => /^[ +-]/.test(l))) ? blocks : [];
}

// Claude Code는 structuredPatch의 앞쪽 탭을 공백 두 칸으로 바꿔 전달한다. 실제 파일과 편집 원문으로 탭을 복원하고,
// 복원 결과가 전달받은 줄과 맞지 않으면 그대로 돌려준다.
function restoreTabs(blocks, text, { old_string: before, new_string: after, replace_all: all }) {
  if (!/^\t/m.test(text) || typeof before !== 'string' || !after) return blocks;
  const plain = l => l.replace(/^\t+/, tabs => '  '.repeat(tabs.length));
  const lines = text.split(/\r?\n/);
  const view = lines.map(plain);
  return blocks.map(block => {
    const now = block.lines.filter(l => l[0] !== '-').map(l => plain(l.slice(1)));
    const past = block.lines.filter(l => l[0] !== '+').map(l => plain(l.slice(1)));
    const fits = i => now.every((l, k) => view[i + k] === l);
    const found = fits(block.at - 1) ? [block.at - 1] : view.flatMap((_, i) => (fits(i) ? [i] : []));
    if (found.length !== 1) return block;
    const current = lines.slice(found[0], found[0] + now.length);
    const parts = current.join('\n').split(after.replace(/\r\n/g, '\n'));
    if (parts.length < 2 || (parts.length > 2 && !all)) return block;
    const original = parts.join(before.replace(/\r\n/g, '\n')).split('\n');
    if (original.length !== past.length || original.some((l, i) => plain(l) !== past[i])) return block;
    let i = 0, k = 0;
    return { at: block.at, lines: block.lines.map(l => {
      if (l[0] === '-') return '-' + original[i++];
      if (l[0] === ' ') i++;
      return l[0] + current[k++];
    }) };
  });
}

// 이번 편집만 되돌린 내용을 기준 커밋과 구간별로 비교한다. 편집 위치를 하나로 특정할 수 없으면 null이다.
// touched: 이번 편집이 닿은 구간, proven: 그중 이번 편집과 mine(이 작업의 확정 구간)만으로 만들어진 구간
function attribute({ text, ranges, removed, blocks }, mine) {
  const raw = text.match(/[^\n]*\n|[^\n]+$/g) || [];
  const lines = raw.map(l => l.replace(/\r?\n$/, ''));
  const added = new Set(), deleted = new Map(), spans = [];
  let from = 0;
  for (const block of blocks) {
    const now = block.lines.filter(l => l[0] !== '-').map(l => l.slice(1));
    const fits = i => i >= from && i + now.length <= lines.length && now.every((l, k) => lines[i + k] === l);
    if (!now.length) return null;
    let at = fits(block.at - 1) ? block.at - 1 : -1;
    if (at < 0) {
      for (let i = 0; i + now.length <= lines.length; i++) {
        if (!now.every((l, k) => lines[i + k] === l)) continue;
        if (at >= 0) return null;
        at = i;
      }
      if (at < from) return null;
    }
    spans.push([at, at + now.length]);
    for (const l of block.lines) {
      if (l[0] === '-') deleted.set(at, [...deleted.get(at) || [], l.slice(1)]);
      else if (l[0] === '+') added.add(at++);
      else at++;
    }
    from = at;
  }
  // 새 파일의 [a, b) 줄을 편집 전 내용으로 되돌린다.
  const revert = (a, b, source = lines, wrap = l => l) => {
    const out = [];
    for (let i = a; i <= b; i++) {
      out.push(...(deleted.get(i) || []).map(wrap));
      if (i < b && !added.has(i)) out.push(source[i]);
    }
    return out;
  };
  const same = (a, b) => a.length === b.length && a.every((l, i) => l === b[i]);
  const first = h => h.length ? h.target - 1 : h.target;
  const last = h => first(h) + h.length;
  const touched = new Set(), proven = new Set();
  // Git과 편집 도구가 같은 변경의 경계를 다르게 잡을 수 있어 편집 범위 전체를 먼저 비교한다.
  for (let [a, b] of spans) {
    let inside, size;
    do {
      size = b - a;
      inside = ranges.filter(h => first(h) <= b && last(h) >= a);
      a = Math.min(a, ...inside.map(first));
      b = Math.max(b, ...inside.map(last));
    } while (b - a !== size);
    const base = [];
    for (let i = a; i <= b; i++) {
      for (const h of inside) if (first(h) === i) base.push(...removed.get(h.hash));
      if (i < b && !inside.some(h => i >= first(h) && i < last(h))) base.push(lines[i]);
    }
    if (same(revert(a, b), base)) for (const h of inside) touched.add(h.hash) && proven.add(h.hash);
  }
  for (const h of ranges) {
    const a = first(h), b = last(h);
    let hit = false;
    for (let i = a; i <= b; i++) hit ||= deleted.has(i) || (i < b && added.has(i));
    if (!hit || proven.has(h.hash)) continue;
    touched.add(h.hash);
    const past = revert(a, b), base = removed.get(h.hash);
    let head = 0, tail = 0;
    while (head < Math.min(past.length, base.length) && past[head] === base[head]) head++;
    while (tail < Math.min(past.length, base.length) - head && past.at(-1 - tail) === base.at(-1 - tail)) tail++;
    const minus = base.slice(head, base.length - tail), plus = past.slice(head, past.length - tail);
    const start = (h.size ? h.start : h.start + 1) + head - (minus.length ? 0 : 1);
    const body = [...minus.map(l => '-' + l), ...plus.map(l => '+' + l)].map(l => l + '\n').join('');
    if (same(past, base) || mine.has(hash(start + ':\n' + body))) proven.add(h.hash);
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return { touched, proven, before: hash(revert(0, lines.length, raw, l => l + eol).join('')) };
}

function observe(store, event, cwd, payload) {
  try {
    const db = store.db;
    const link = db.prepare('SELECT t.id, b.state FROM task_sessions t JOIN sessions s ON s.id=t.session_key ' +
      'LEFT JOIN session_baselines b ON b.link=t.id WHERE s.agent=? AND s.session_id=? AND t.ended_at IS NULL')
      .get(event.agent, event.sessionId);
    if (!link) return;
    const root = fs.realpathSync(store.rootDir);
    const next = snapshot(root);
    if (!next) return;
    const old = link.state && JSON.parse(link.state);
    const changes = [];
    const paths = new Set([...Object.keys(old?.files || {}), ...Object.keys(next.files)]);
    // HEAD가 이동했어도 두 커밋에서 내용이 같은 파일은 이전 상태와 이어서 비교한다.
    const comparable = old && old.revision !== next.revision && isSha(old.revision) && isSha(next.revision);
    const ids = comparable ? contentIds(root, [...paths].flatMap(p => [[old.revision, p], [next.revision, p]])) : new Map();
    const kept = p => !!old && (old.revision === next.revision ||
      (ids.has(old.revision + ':' + p) && ids.get(old.revision + ':' + p) === ids.get(next.revision + ':' + p)));
    // 최초 연결 때 이미 있던 변경 구간과 커밋으로 기준 내용이 바뀐 파일의 구간은 이후 작업의 근거에서 제외한다.
    if (next.revision && old?.revision !== next.revision) {
      for (const [p, row] of Object.entries(next.files).filter(([p, f]) => !kept(p) && !/^(?:\?\?|A)/.test(f.status)).slice(0, 8)) {
        row.ranges = hunks(root, next.revision, p) || [];
      }
    }
    if (old && (old.revision === next.revision || comparable)) {
      const input = payload.tool_input;
      const raw = input?.file_path ?? input?.path ?? input?.absolute_path ?? input?.notebook_path;
      const relative = p => path.relative(root, path.resolve(cwd, p)).split(path.sep).join('/');
      const hint = typeof raw === 'string' ? relative(raw) : '';
      const read = /^(read|read_file)$/i.test(payload.tool_name);
      const write = /^(write|edit|multiedit|notebookedit|write_file|replace|delete_file)$/i.test(payload.tool_name);
      const written = new Set(payload.tool_name === 'apply_patch' ? patchPaths(payload).map(relative) : write ? [hint] : []);
      // 읽기, 태스크 전환, 세션 종료는 파일을 바꾸지 않는다. 이때 발견한 변경은 다른 작업의 것이므로 기준 상태에만 반영한다.
      const passive = read || event.ended || event.source === 'mcp';
      let skipped = 0;
      if (read && allowed(hint) && old.revision === next.revision) {
        const full = path.join(root, hint);
        if (fs.existsSync(full) && fs.realpathSync(full) === full && fs.statSync(full).isFile() &&
            (!next.revision || next.files[hint] || git(root, ['ls-files', '--error-unmatch', '--', hint]) != null)) paths.add(hint);
      }
      for (const p of paths) {
        if (!kept(p)) continue;
        const before = Object.hasOwn(old.files, p) ? old.files[p] : undefined;
        const after = next.files[p];
        const ref = read && p === hint;
        if (before?.value === after?.value && !ref) {
          if (after) after.ranges = before.ranges;
          continue;
        }
        const fresh = row => row && /^(?:\?\?|A)/.test(row.status);
        const action = before?.value === after?.value ? 'reference'
          : after?.value === 'deleted' || (!after && (!next.revision || fresh(before))) ? 'delete'
          : (!before && (!next.revision || fresh(after))) || before?.value === 'deleted' ? 'create' : 'modify';
        if (passive && action !== 'reference') {
          if (after) after.ranges = (next.revision && !fresh(after) && ++skipped <= 8 && hunks(root, next.revision, p)) || [];
          continue;
        }
        const direct = written.has(p) && action !== 'reference' && intact(path.join(root, p), payload.tool_response);
        const removed = direct ? new Map() : undefined;
        const ranges = action === 'reference' ? before?.ranges || [] :
          next.revision && !fresh(after) && changes.length < 8 ? hunks(root, next.revision, p, removed) : [];
        if (after) after.ranges = ranges || [];
        let proof;
        if (direct && ranges?.length && after?.value.length === 64) {
          const data = fs.readFileSync(path.join(root, p));
          const text = data.toString('utf8');
          const blocks = restoreTabs(patchBlocks(payload, name => relative(name) === p), text, input);
          // 구간을 읽는 사이 파일이 바뀌었으면 증명에 쓰지 않는다.
          if (blocks.length && hash(data) === after.value) proof = { text, ranges, removed, blocks };
        }
        const prior = before?.ranges || [];
        const delta = (ranges || []).filter(a => !prior.some(b => a.hash === b.hash));
        // 이번 변경으로 사라졌거나 새 구간과 겹치는 이전 구간
        const replaced = prior.filter(b => !ranges?.some(a => a.hash === b.hash) || delta.some(a => intersects(a, b)));
        const overlap = !!(action !== 'reference' && next.revision && before && (!prior.length || !delta.length || replaced.length));
        changes.push({ p, before, after, action, direct, overlap, delta, replaced, proof });
        if (changes.length >= 64) break;
      }
    }
    const state = JSON.stringify(next);
    if (Buffer.byteLength(state) > 262144) return;
    // 변경된 경로의 이전 기록 중 기준 커밋이 다른 것은 그 커밋의 파일 내용이 지금 기준과 같은지 확인한다.
    const revisions = db.prepare('SELECT DISTINCT e.revision FROM session_files f JOIN session_events e ON e.id=f.event ' +
      "WHERE f.path=? AND f.action<>'reference'");
    const pairs = !isSha(next.revision) ? [] : changes.flatMap(({ p }) => {
      const others = revisions.all(p).map(r => r.revision).filter(r => r !== next.revision && isSha(r));
      return others.length ? [next.revision, ...others].map(r => [r, p]) : [];
    });
    const recorded = contentIds(root, pairs);
    // 다른 커밋에서 남긴 기록은 파일 내용이 같고 그 변경이 아직 남아 있을 때만 인정한다. 이미 되돌린 변경이 새 작업을
    // 막지 않게 하며, 완료된 작업의 기록은 이미 커밋된 변경일 수 있어 제외한다. 남아 있는지 알 수 없으면 인정한다.
    const current = (r, { p, before, after }) => {
      if (r.revision === next.revision) return true;
      const id = recorded.get(r.revision + ':' + p);
      if (r.status === 'done' || !id || id !== recorded.get(next.revision + ':' + p)) return false;
      const prior = before?.ranges || [], own = JSON.parse(r.ranges);
      if (before && (!prior.length || !own.length)) return true;
      // 이 세션을 시작하기 전에 끝난 세션은 직전 관찰 이후의 변경을 만들 수 없다.
      return own.some(h => [...prior, ...(r.live && after?.ranges) || []].some(l => l.hash === h.hash));
    };
    store._runInTx(() => {
      const latest = db.prepare('SELECT state FROM task_sessions LEFT JOIN session_baselines ON link=id WHERE id=? AND ended_at IS NULL').get(link.id);
      if (!latest || latest.state !== link.state) return;
      db.prepare('INSERT OR REPLACE INTO session_baselines VALUES(?,?)').run(link.id, state);
      db.exec('DELETE FROM session_baselines WHERE link NOT IN (SELECT link FROM session_baselines ORDER BY link DESC LIMIT 32)');
      for (const change of changes) {
        const { p, before, after, action, direct, overlap, delta, replaced, proof } = change;
        const ref = action === 'reference';
        // 같은 세션이 다른 작업에 다녀와 연결이 새로 생겨도 같은 작업의 기록은 자기 것으로 본다.
        const past = db.prepare('SELECT f.event,f.ranges,f.confidence,e.revision,k.status,(t.session_key=c.session_key AND t.task_uid=c.task_uid) own, ' +
          '(t.ended_at IS NULL OR t.ended_at >= c.started_at) live ' +
          'FROM session_files f JOIN session_events e ON e.id=f.event JOIN task_sessions t ON t.id=e.link JOIN task_sessions c ON c.id=? ' +
          'LEFT JOIN tasks k ON k.uid=t.task_uid WHERE f.path=? AND f.action<>?')
          .all(link.id, p, 'reference').filter(r => r.live || current(r, change));
        const other = past.filter(r => !r.own);
        const confirmed = rows => new Set(rows.filter(r => current(r, change) && r.confidence === 'confirmed')
          .flatMap(r => JSON.parse(r.ranges).map(h => h.hash)));
        // 다른 세션이 이미 보고한 구간을 이번 도구 실행의 변경으로 중복 귀속하지 않는다.
        const known = confirmed(other);
        const mine = confirmed(past.filter(r => r.own));
        const edit = proof && attribute(proof, new Set([...mine].filter(h => !known.has(h))));
        const owned = edit ? proof.ranges.filter(h => edit.touched.has(h.hash)) : delta.filter(h => !known.has(h.hash));
        if (delta.length && !owned.length && !direct) continue;
        // 앞선 구간이 이 작업 구간이나 다른 세션에 모두 확정 귀속되어 있으면 새 단일 구간도 구분할 수 있다.
        const isolated = owned.length === 1 && (before?.ranges || []).every(h => known.has(h.hash) || mine.has(h.hash));
        // 직접 편집이 이 작업 구간에서 확정된 구간만 덮었다면 충돌이 아닌 재수정이다.
        const covered = replaced.length > 0 && replaced.every(h => mine.has(h.hash) && !known.has(h.hash));
        const reedit = direct && isolated && covered;
        // 편집 위치를 찾았으면 닿은 구간이 모두 증명되거나, 직전 관찰 이후 이 편집만 있었고 자기 구간만 덮었을 때 확정한다.
        const settled = !!edit && owned.length > 0 &&
          (owned.every(h => edit.proven.has(h.hash)) || (covered && edit.before === before?.value));
        let conflict = edit ? overlap && !settled : (overlap && !reedit) || (delta.length > 0 && !owned.length);
        if (!ref) for (const row of other) {
          const prior = JSON.parse(row.ranges);
          if (owned.length && prior.length && !owned.some(a => prior.some(b => intersects(a, b)))) continue;
          conflict = true;
          db.prepare("UPDATE session_files SET confidence='unknown', overlap=1 WHERE event=?").run(row.event);
        }
        if (ref && db.prepare("SELECT 1 FROM session_files f JOIN session_events e ON e.id=f.event WHERE link=? AND path=? AND action='reference'").get(link.id, p)) continue;
        const confidence = ref ? 'confirmed' : conflict ? 'unknown' : edit ? (settled ? 'confirmed' : 'estimated') :
          direct && (isolated || (!other.length && !(next.revision && before) && delta.length <= 1)) ? 'confirmed' : 'estimated';
        const evidence = [direct || ref ? 'hook' : '', next.revision ? 'git' : '',
          before?.value?.length === 64 || after?.value?.length === 64 ? 'sha256' : ''].filter(Boolean).join('+');
        const id = db.prepare('INSERT INTO session_events(link, observed, evidence, revision) VALUES(?,?,?,?)')
          .run(link.id, new Date().toISOString(), evidence, next.revision).lastInsertRowid;
        db.prepare('INSERT INTO session_files VALUES(?,?,?,?,?,?,?,?)').run(id, p, action, confidence,
          before?.value || null, after?.value || null, JSON.stringify(owned), +conflict);
        if (!ref && action !== 'delete' && (/^(dist|build|out|artifacts)\//i.test(p) || /\.(pdf|png|zip|docx|xlsx|pptx)$/i.test(p)))
          db.prepare('INSERT INTO session_artifacts VALUES(?,?)').run(id, 'output');
      }
      db.exec('DELETE FROM session_events WHERE id NOT IN (SELECT id FROM session_events ORDER BY id DESC LIMIT 2048)');
    });
  } catch {
    if (process.env.ACM_DEBUG_HOOK === '1') console.error('파일 이력 수집을 건너뛰었습니다.');
  }
}

function history(store, uid) {
  if (!store.listTaskSessions) return [];
  return store.db.prepare('SELECT s.agent, s.session_id AS sessionId, t.started_at AS startedAt, e.observed, e.evidence, ' +
    'f.path, f.action, f.confidence, f.overlap, a.kind AS artifact FROM task_sessions t JOIN sessions s ON s.id=t.session_key ' +
    'JOIN session_events e ON e.link=t.id JOIN session_files f ON f.event=e.id LEFT JOIN session_artifacts a ON a.event=e.id ' +
    'WHERE t.task_uid=? ORDER BY e.id DESC LIMIT 100').all(uid);
}

module.exports = { observe, history, parseRanges, intersects, contentIds, isSha };
