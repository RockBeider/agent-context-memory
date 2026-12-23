const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const hash = data => require('node:crypto').createHash('sha256').update(data).digest('hex');
const excluded = /(?:^|\/)(?:\.|node_modules(?:\/|$)|tmp\/|temp\/|coverage\/|__pycache__\/|id_(?:rsa|ed25519)|[^/]*(?:secret|credential|password|token|private[_-]?key))|\.(?:pem|key|pfx|p12|env|log|tmp|bak|swp|db|sqlite|jsonl)$|~$|[\x00-\x1f:\\]/i;
const allowed = p => p && p.length <= 300 && !excluded.test(p) && !path.isAbsolute(p) &&
  !/(^|\/)(?:auth|passwd|api[_-]?key|config\.local|keystore|ssh|certs?)(?:[./_-]|$)|\.(?:crt|der|jks|kdbx|p8|ppk|cache|temp)$/i.test(p);

function git(root, args) {
  const r = spawnSync('git', ['--no-optional-locks', '--literal-pathspecs', ...args], {
    cwd: root, windowsHide: true, encoding: 'utf8', maxBuffer: 512 * 1024, timeout: 1500,
  });
  return r.status === 0 ? r.stdout : null;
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

function hunks(root, revision, p) {
  if (!revision || revision === 'unborn') return [];
  const output = git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '-U0', revision, '--', p]);
  return parseRanges(output);
}

function parseRanges(output) {
  if (!output) return [];
  const parts = output.split(/^@@ /m).slice(1);
  if (parts.length > 32) return null;
  return parts.map(part => {
    const [, start, size = '1', target, length = '1'] = /^-(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(part);
    return { start: +start, size: +size, target: +target, length: +length, hash: hash(start + ':' + part.slice(part.indexOf('\n'))) };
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
    // 최초 연결 때 이미 있던 변경 구간은 이후 작업의 근거에서 제외한다.
    if (next.revision && old?.revision !== next.revision) {
      for (const [p, row] of Object.entries(next.files).filter(([, f]) => !/^(?:\?\?|A)/.test(f.status)).slice(0, 8)) {
        row.ranges = hunks(root, next.revision, p) || [];
      }
    }
    if (old && old.revision === next.revision) {
      const input = payload.tool_input;
      const raw = input?.file_path ?? input?.path ?? input?.absolute_path;
      const relative = p => path.relative(root, path.resolve(cwd, p)).split(path.sep).join('/');
      const hint = typeof raw === 'string' ? relative(raw) : '';
      const read = /^(read|read_file)$/i.test(payload.tool_name);
      const write = /^(write|edit|multiedit|write_file|replace|delete_file)$/i.test(payload.tool_name);
      const written = new Set(payload.tool_name === 'apply_patch' ? patchPaths(payload).map(relative) : write ? [hint] : []);
      const paths = new Set([...Object.keys(old.files), ...Object.keys(next.files)]);
      if (read && allowed(hint)) {
        const full = path.join(root, hint);
        if (fs.existsSync(full) && fs.realpathSync(full) === full && fs.statSync(full).isFile() &&
            (!next.revision || next.files[hint] || git(root, ['ls-files', '--error-unmatch', '--', hint]) != null)) paths.add(hint);
      }
      for (const p of paths) {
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
        const direct = written.has(p) && action !== 'reference';
        const ranges = action === 'reference' ? before?.ranges || [] :
          next.revision && !fresh(after) && changes.length < 8 ? hunks(root, next.revision, p) : [];
        if (after) after.ranges = ranges || [];
        const prior = before?.ranges || [];
        const delta = (ranges || []).filter(a => !prior.some(b => a.hash === b.hash));
        // 이번 변경으로 사라졌거나 새 구간과 겹치는 이전 구간
        const replaced = prior.filter(b => !ranges?.some(a => a.hash === b.hash) || delta.some(a => intersects(a, b)));
        const overlap = !!(action !== 'reference' && next.revision && before && (!prior.length || !delta.length || replaced.length));
        changes.push({ p, before, after, action, direct, overlap, delta, replaced });
        if (changes.length >= 64) break;
      }
    }
    const state = JSON.stringify(next);
    if (Buffer.byteLength(state) > 262144) return;
    store._runInTx(() => {
      const current = db.prepare('SELECT state FROM task_sessions LEFT JOIN session_baselines ON link=id WHERE id=? AND ended_at IS NULL').get(link.id);
      if (!current || current.state !== link.state) return;
      db.prepare('INSERT OR REPLACE INTO session_baselines VALUES(?,?)').run(link.id, state);
      db.exec('DELETE FROM session_baselines WHERE link NOT IN (SELECT link FROM session_baselines ORDER BY link DESC LIMIT 32)');
      for (const { p, before, after, action, direct, overlap, delta, replaced } of changes) {
        const ref = action === 'reference';
        const other = db.prepare('SELECT f.event,f.ranges,f.confidence,e.revision FROM session_files f JOIN session_events e ON e.id=f.event ' +
          'JOIN task_sessions t ON t.id=e.link WHERE f.path=? AND t.id<>? AND (t.ended_at IS NULL OR ' +
          't.ended_at >= (SELECT started_at FROM task_sessions WHERE id=?) OR e.revision=?) AND f.action<>?')
          .all(p, link.id, link.id, next.revision, 'reference');
        // 다른 세션이 이미 보고한 구간을 이번 도구 실행의 변경으로 중복 귀속하지 않는다.
        const known = new Set(other.filter(r => r.revision === next.revision && r.confidence === 'confirmed')
          .flatMap(r => JSON.parse(r.ranges).map(h => h.hash)));
        const owned = delta.filter(h => !known.has(h.hash));
        if (delta.length && !owned.length && !direct) continue;
        const mine = new Set(db.prepare("SELECT f.ranges FROM session_files f JOIN session_events e ON e.id=f.event WHERE e.link=? " +
          "AND f.path=? AND e.revision=? AND f.confidence='confirmed' AND f.action<>'reference'").all(link.id, p, next.revision)
          .flatMap(r => JSON.parse(r.ranges).map(h => h.hash)));
        // 앞선 구간이 이 작업 구간이나 다른 세션에 모두 확정 귀속되어 있으면 새 단일 구간도 구분할 수 있다.
        const isolated = owned.length === 1 && (before?.ranges || []).every(h => known.has(h.hash) || mine.has(h.hash));
        // 직접 편집이 이 작업 구간에서 확정된 구간만 덮었다면 충돌이 아닌 재수정이다.
        const reedit = direct && isolated && replaced.length > 0 && replaced.every(h => mine.has(h.hash) && !known.has(h.hash));
        let conflict = (overlap && !reedit) || (delta.length > 0 && !owned.length);
        if (!ref) for (const row of other) {
          const prior = JSON.parse(row.ranges);
          if (owned.length && prior.length && !owned.some(a => prior.some(b => intersects(a, b)))) continue;
          conflict = true;
          db.prepare("UPDATE session_files SET confidence='unknown', overlap=1 WHERE event=?").run(row.event);
        }
        if (ref && db.prepare("SELECT 1 FROM session_files f JOIN session_events e ON e.id=f.event WHERE link=? AND path=? AND action='reference'").get(link.id, p)) continue;
        const confidence = ref ? 'confirmed' : conflict ? 'unknown' :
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

module.exports = { observe, history, parseRanges, intersects };
