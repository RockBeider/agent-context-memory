/**
 * tests/commit-approval.test.cjs
 *
 * 보류된 공유 파일 커밋의 해소 회귀 스위트(TSK-G8G6W5).
 * - 표시한 구간과 HEAD에만 유효한 승인 코드(--approve)
 * - 같은 세션이 이어서 고친 두 작업의 묶음 커밋(--with)
 * - 승인으로 풀 수 없는 구간은 HEAD·인덱스·작업 트리를 바꾸지 않고 계속 보류
 * - 뷰어에서 같은 승인·묶음 커밋과 구조화된 보류 구간 제공(TSK-NHPVSZ)
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { execFileSync } = require('child_process');

const { initGitRepoFast, runGroupStatusDirect } = require('./helpers/test-env.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { previewTaskCommit, executeTaskCommit } = require('../scripts/acm/group-status.cjs');
const { commitViewerTask, previewViewerTaskCommit } = require('../scripts/acm/viewer/read-model.cjs');
const { findPushedCommits } = require('../scripts/acm/check-git.cjs');
const { report } = require('../scripts/acm/session-hook.cjs');

console.log('=== Starting Commit Approval Tests ===');

const tempDirs = [];
const base = 'a\n2\n3\n4\n5\n6\n7\n8\n9\n';

function writeFile(dir, file, text) {
  fs.writeFileSync(path.join(dir, file), text);
}

function withStore(dir, fn) {
  const store = createMemoryStore(dir, { lang: 'en', skipProjection: true });
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

function taskState(dir, code) {
  const task = withStore(dir, (s) => s.getTask(code));
  return { status: task.status, sha: task.commitSha || null };
}

function setup(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `acm-commit-approval-${name}-`));
  tempDirs.push(dir);
  initGitRepoFast(dir, { branch: 'main' });
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).replace(/\r\n/g, '\n');
  writeFile(dir, '.gitignore', '.agents/\n');
  for (const file of ['a.txt', 'b.txt', 'c.txt']) writeFile(dir, file, base);
  git('add', '.');
  git('commit', '-qm', '기준');
  saveConfig(dir, { storage: { provider: 'sqlite', markdownProjection: false }, language: 'en' });
  const task = (title, targets = ['a.txt']) => withStore(dir, (s) => s.upsertTask({
    title, status: 'in_progress', targets, purpose: title, results: [targets[0] + ': ' + title] }));
  const status = (t, value) => withStore(dir, (s) => s.upsertTask({ code: t.code, status: value }));
  // file이 없으면 태스크 시작 명령으로 세션을 연결하고, command를 주면 셸 수정(간접 근거)으로 보고한다.
  const hook = (t, file, session = t.code, structuredPatch, command) => assert.ok(report('claude-code', {
    session_id: session, hook_event_name: 'PostToolUse', cwd: dir, tool_name: file ? 'Edit' : 'Bash',
    tool_input: file ? { file_path: file } : { command: command || 'acm task update ' + t.code + ' --status=in_progress' },
    tool_response: { structuredPatch },
  }, dir));
  // 줄 수를 바꾸지 않는 직접 편집. 바뀐 줄을 도구 응답에 함께 전달해 확정 구간으로 기록한다.
  const edit = (t, text, session) => {
    const old = fs.readFileSync(path.join(dir, 'a.txt'), 'utf8').split('\n');
    const patch = text.split('\n').flatMap((l, i) => (l === old[i] ? [] : [{ newStart: i + 1, lines: ['-' + old[i], '+' + l] }]));
    writeFile(dir, 'a.txt', text);
    hook(t, 'a.txt', session, patch);
  };
  const shell = (t, files) => {
    for (const [file, text] of Object.entries(files)) writeFile(dir, file, text);
    hook(t, undefined, undefined, undefined, 'sed -i ...');
  };
  return { dir, git, task, status, hook, edit, shell };
}

function run() {
  const read = (e, file = 'a.txt') => fs.readFileSync(path.join(e.dir, file), 'utf8');
  const preview = (e, t, options = {}) => previewTaskCommit(e.dir, { idOrCode: t.code, lang: 'en', ...options });
  const commit = (e, t, options = {}) => executeTaskCommit(e.dir, { idOrCode: t.code, lang: 'en', ...options });
  // 커밋하지 않고 HEAD, 인덱스, 작업 트리를 그대로 두는지 확인한다.
  const refused = (e, t, options, reason) => {
    const state = () => [e.git('rev-parse', 'HEAD'), e.git('ls-files', '-s'), e.git('status', '--porcelain'), e.git('diff')];
    const before = state();
    const result = commit(e, t, options);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.match(result.error, reason);
    assert.deepEqual(state(), before);
    return result;
  };
  // 셸로 고친 a의 구간과 직접 편집한 b의 구간이 한 파일에 있다.
  const shellCase = (name) => {
    const e = setup('approve-' + name);
    const a = e.task('셸 작업'), b = e.task('편집 작업');
    e.hook(a);
    const own = base.replace('a', 'A');
    e.shell(a, { 'a.txt': own });
    e.hook(b);
    e.edit(b, own.replace('9', 'B'));
    e.status(a, 'ready');
    return { ...e, a, b, own, both: own.replace('9', 'B') };
  };
  {
    const e = shellCase('shell');
    writeFile(e.dir, 'u.txt', 'staged\n');
    e.git('add', 'u.txt');
    const held = refused(e, e.a, {}, /near line 1 \(1 removed, 1 added\) - a change of this task with indirect evidence only/);
    assert.match(held.error, /-a\n\s+\+A\n/, '바뀐 내용을 보여준다');
    assert.ok(held.error.includes(`acm commit --commit=${e.a.code} --approve=${held.approval}`), held.error);
    assert.doesNotMatch(held.error, /\+B/, '확정된 다른 작업의 구간은 확인 대상이 아니다');
    assert.equal(preview(e, e.a).precheckBlocked[0].approval, held.approval, '미리보기와 실행의 승인 코드가 같다');
    refused(e, e.a, { approve: '000000000000' }, /approval code does not match/);

    // 표시한 뒤 파일이나 HEAD가 바뀌면 이전 코드는 쓸 수 없다.
    const rework = (text) => {
      e.status(e.a, 'in_progress');
      e.hook(e.a);
      e.shell(e.a, { 'a.txt': text });
      e.status(e.a, 'ready');
    };
    rework(e.both.replace('A', 'AAA'));
    const changed = refused(e, e.a, { approve: held.approval }, /approval code does not match/);
    assert.notEqual(changed.approval, held.approval);
    rework(e.both);
    const again = refused(e, e.a, {}, /--approve=/).approval;
    e.git('commit', '-q', '--allow-empty', '--only', '-m', '다른 커밋');
    refused(e, e.a, { approve: again }, /approval code does not match/);

    const approval = preview(e, e.a).precheckBlocked[0].approval;
    assert.equal(preview(e, e.a, { approve: approval }).canCommit, true);
    const result = commit(e, e.a, { approve: approval });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(e.git('show', 'HEAD:a.txt'), e.own);
    assert.equal(read(e), e.both);
    assert.equal(e.git('diff', '--cached', '--name-only').trim(), 'u.txt');
    assert.equal(taskState(e.dir, e.b.code).status, 'in_progress');
    e.status(e.b, 'ready');
    refused(e, e.b, { approve: approval }, /No range needs approval/);
    assert.ok(commit(e, e.b).ok, '확정된 나머지 구간은 승인 없이 커밋한다');
    assert.equal(e.git('show', 'HEAD:a.txt'), e.both);
  }
  {
    // CLI: 값과 --commit이 있어야 하고 --all에는 쓸 수 없다.
    const e = shellCase('cli');
    for (const args of [['--all', '--approve=abc'], ['--approve=abc'], ['--commit=' + e.a.code, '--approve='], ['--commit=' + e.a.code, '--with']]) {
      const run = runGroupStatusDirect(args, e.dir);
      assert.equal(run.status, 1, args.join(' '));
      assert.match(run.stderr, /work only with --commit/);
    }
    const held = runGroupStatusDirect(['--commit=' + e.a.code], e.dir);
    assert.equal(held.status, 1);
    const [, code] = (held.stdout + held.stderr).match(/--approve=([0-9a-f]{12})/);
    const run = runGroupStatusDirect(['--commit=' + e.a.code, '--approve=' + code], e.dir);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(e.git('show', 'HEAD:a.txt'), e.own);
  }
  {
    // 같은 세션이 다른 작업의 구간을 다시 고치면 단독 승인은 거절하고, 두 작업을 지정한 묶음만 허용한다.
    const e = setup('bundle');
    const a = e.task('첫 작업'), b = e.task('둘째 작업'), c = e.task('겹치지 않는 작업', ['a.txt', 'c.txt']);
    e.hook(a, undefined, 'same');
    e.edit(a, base.replace('a', 'A'), 'same');
    e.hook(b, undefined, 'same');
    const own = base.replace('a', 'AB');
    e.edit(b, own, 'same');
    e.hook(c);
    const both = own.replace('9', 'C');
    e.edit(c, both);
    e.status(a, 'ready');
    const held = refused(e, a, {}, /one session edited this range for several tasks in turn/);
    assert.equal(held.approval, undefined, '단독 승인 코드는 주지 않는다');
    assert.ok(held.error.includes(`acm commit --commit=${a.code} --with=${b.code}`), held.error);
    refused(e, a, { approve: 'abcdefabcdef' }, /one session edited this range/);
    refused(e, a, { withCode: b.code }, /Nothing is committed now/); // 진행 중인 작업과는 바로 묶지 않고 대기만 등록한다.
    e.status(b, 'ready');
    e.status(c, 'ready');
    refused(e, a, { withCode: c.code }, /one session edited this range|overlaps/);
    assert.equal(commit(e, a, { withCode: a.code }).ok, false);
    const { approval } = refused(e, a, { withCode: b.code }, /bundled tasks edited in turn/);
    refused(e, a, { approve: approval }, /one session edited this range/);
    const result = commit(e, a, { withCode: b.code, approve: approval });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(e.git('show', 'HEAD:a.txt'), own);
    assert.equal(read(e), both);
    const subject = e.git('log', '-1', '--format=%s');
    assert.ok(subject.includes(`[${a.code}][${b.code}]`), subject);
    const [first, second] = [a, b].map(t => taskState(e.dir, t.code));
    assert.deepEqual([first.status, second.status], ['done', 'done']);
    assert.ok(first.sha);
    assert.equal(first.sha, second.sha);
    assert.equal(taskState(e.dir, c.code).status, 'ready');

    // 묶음 커밋을 푸시하면 두 작업 모두 푸시된 것으로 인식한다.
    const remote = path.join(e.dir, '.git', 'remote.git');
    e.git('init', '-q', '--bare', remote);
    e.git('remote', 'add', 'origin', remote);
    e.git('push', '-q', '-u', 'origin', 'main');
    const pending = withStore(e.dir, s => [a, b, c].map(t => s.getTask(t.code)));
    const pushed = JSON.stringify(findPushedCommits(e.dir, pending));
    assert.deepEqual([a, b, c].map(t => pushed.includes(t.code)), [true, true, false], pushed);
  }
  {
    // 이어서 고친 구간이 없는 두 작업은 묶지 않는다.
    const e = shellCase('unneeded');
    e.status(e.b, 'ready');
    refused(e, e.a, { withCode: e.b.code }, /did not edit the same range/);
  }
  for (const targeted of [false, true]) {
    // 다른 작업에 추정으로만 기록된 구간은 그 작업의 Targets에 없을 때만 승인할 수 있다.
    const e = setup('reassign-' + targeted);
    const a = e.task('실제 작업'), b = e.task('추정 작업', targeted ? ['a.txt'] : ['b.txt']);
    e.hook(b);
    e.shell(b, { 'a.txt': base.replace('a', 'A') });
    e.status(a, 'ready');
    if (targeted) {
      assert.equal(refused(e, a, {}, /appears to belong to another task/).approval, undefined);
      continue;
    }
    const { approval } = refused(e, a, {}, /recorded only as an estimate for another task/);
    const result = commit(e, a, { approve: approval });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(e.git('show', 'HEAD:a.txt'), base.replace('a', 'A'));
    assert.equal(taskState(e.dir, b.code).status, 'in_progress');
  }
  {
    // 확정된 다른 작업의 구간, 어디에도 기록이 없는 구간은 승인으로 풀 수 없다.
    const e = setup('no-approval');
    const a = e.task('첫 작업'), b = e.task('둘째 작업', ['b.txt']);
    e.hook(b);
    e.edit(b, base.replace('a', 'B'));
    e.status(a, 'ready');
    assert.equal(refused(e, a, {}, /no confirmed change ranges/).approval, undefined);
    const f = shellCase('unrecorded');
    writeFile(f.dir, 'a.txt', f.both.replace('5', 'X'));
    assert.equal(refused(f, f.a, {}, /not recorded for any task/).approval, undefined);
  }
  {
    // 구간 기록 한도를 넘긴 셸 변경은 해시가 현재 내용까지 이어질 때만 파일 전체를 승인한다.
    const e = setup('whole');
    const names = Array.from({ length: 9 }, (_, i) => `m${i}.txt`);
    for (const n of names) writeFile(e.dir, n, 'old\n');
    e.git('add', '.');
    e.git('commit', '-qm', '파일');
    const a = e.task('실제 작업', names), b = e.task('추정 작업', ['b.txt']);
    e.hook(b);
    e.shell(b, Object.fromEntries(names.map(n => [n, 'new ' + n + '\n'])));
    e.status(a, 'ready');
    const held = refused(e, a, {}, /m8\.txt: whole file \(1 removed, 1 added\) - recorded only as an estimate/);
    writeFile(e.dir, 'm8.txt', 'later\n');
    assert.equal(refused(e, a, { approve: held.approval }, /m8\.txt: no confirmed change ranges/).approval, undefined);
    writeFile(e.dir, 'm8.txt', 'new m8.txt\n');
    const result = commit(e, a, { approve: held.approval });
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual(e.git('show', '--name-only', '--format=', 'HEAD').trim().split('\n'), names);
    assert.equal(e.git('show', 'HEAD:m8.txt'), 'new m8.txt\n');
  }
  const viewerPreview = (e, t, options = {}) => previewViewerTaskCommit(e.dir, { idOrCode: t.code, ...options }, { lang: 'en' });
  const viewerCommit = (e, t, options = {}) => commitViewerTask(e.dir, { idOrCode: t.code, confirm: true, ...options }, { lang: 'en' });
  const viewerRefused = (e, action, reason) => {
    const state = () => [e.git('rev-parse', 'HEAD'), e.git('ls-files', '-s'), e.git('status', '--porcelain'), e.git('diff')];
    const before = state();
    assert.throws(action, (err) => err.statusCode === 400 && reason.test(err.message));
    assert.deepEqual(state(), before);
  };
  {
    // 뷰어: 구조화된 구간을 보여 주고, 승인한 내용과 HEAD가 그대로일 때만 커밋한다.
    const e = shellCase('viewer');
    writeFile(e.dir, 'u.txt', 'staged\n');
    e.git('add', 'u.txt');
    const [held] = viewerPreview(e, e.a).precheckBlocked;
    assert.equal(held.holds.length, 1);
    const { text, ...range } = held.holds[0];
    assert.match(text, /indirect evidence only/);
    assert.deepEqual(range, {
      reason: 'estimated', file: 'a.txt', tasks: [e.a.code], whole: false, line: 1, removed: 1, added: 1, lines: ['-a', '+A'], omitted: 0,
    });
    assert.equal(held.bundleWith, undefined);
    assert.equal(held.approvalMismatch, undefined);
    viewerRefused(e, () => viewerCommit(e, e.a), /indirect evidence only/);
    for (const options of [{ approve: held.approval }, { withCode: e.b.code }]) {
      const body = { mode: 'all', ...options };
      viewerRefused(e, () => previewViewerTaskCommit(e.dir, body, { lang: 'en' }), /only when committing a single task/);
      viewerRefused(e, () => commitViewerTask(e.dir, { ...body, confirm: true }, { lang: 'en' }), /only when committing a single task/);
    }
    e.git('commit', '-q', '--allow-empty', '--only', '-m', '다른 커밋');
    viewerRefused(e, () => viewerCommit(e, e.a, { approve: held.approval }), /approval code does not match/);
    const [stale] = viewerPreview(e, e.a, { approve: held.approval }).precheckBlocked;
    assert.equal(stale.approvalMismatch, true);
    assert.notEqual(stale.approval, held.approval);
    writeFile(e.dir, 'a.txt', e.both.replace('A', 'AAA'));
    viewerRefused(e, () => viewerCommit(e, e.a, { approve: stale.approval }), /not recorded for any task/);
    writeFile(e.dir, 'a.txt', e.both);
    assert.equal(viewerPreview(e, e.a, { approve: stale.approval }).canCommit, true);
    const result = viewerCommit(e, e.a, { approve: stale.approval });
    assert.equal(result.committed[0].codes, undefined);
    assert.equal(e.git('show', 'HEAD:a.txt'), e.own);
    assert.equal(read(e), e.both);
    assert.equal(e.git('diff', '--cached', '--name-only').trim(), 'u.txt');
    assert.equal(taskState(e.dir, e.b.code).status, 'in_progress');
    e.status(e.b, 'ready');
    const [unneeded] = viewerPreview(e, e.b, { approve: stale.approval }).precheckBlocked;
    assert.deepEqual([unneeded.approvalMismatch, unneeded.approval, unneeded.holds], [true, undefined, []]);
  }
  {
    // 뷰어: 묶을 태스크를 제안하고, 진행 중이면 대기 등록을 안내하며, 승인하면 두 태스크를 한 커밋으로 완료한다.
    const e = setup('viewer-bundle');
    const a = e.task('첫 작업'), b = e.task('둘째 작업');
    e.hook(a, undefined, 'same');
    e.edit(a, base.replace('a', 'A'), 'same');
    e.hook(b, undefined, 'same');
    e.edit(b, base.replace('a', 'AB'), 'same');
    e.status(a, 'ready');
    const [crossed] = viewerPreview(e, a).precheckBlocked;
    assert.deepEqual([crossed.bundleWith, crossed.approval, crossed.holds[0].reason], [b.code, undefined, 'crossed']);
    assert.equal(viewerPreview(e, a, { withCode: b.code }).defersTo, b.code);
    viewerRefused(e, () => viewerCommit(e, a, { withCode: b.code }), /Nothing is committed now/);
    e.status(b, 'paused');
    for (const action of [viewerPreview, viewerCommit]) {
      viewerRefused(e, () => action(e, a, { withCode: b.code }), new RegExp(b.code + ' is '));
    }
    e.status(b, 'ready');
    const self = viewerPreview(e, a, { withCode: a.code });
    assert.equal(self.canCommit, false);
    assert.ok(self.blockedMessage.includes(a.code + ' + ' + a.code), self.blockedMessage);
    const [{ approval, bundleWith }] = viewerPreview(e, a, { withCode: b.code }).precheckBlocked;
    assert.equal(bundleWith, undefined);
    const result = viewerCommit(e, a, { withCode: b.code, approve: approval });
    assert.deepEqual(result.committed[0].codes, [a.code, b.code]);
    const [first, second] = [a, b].map(t => taskState(e.dir, t.code));
    assert.deepEqual([first.status, second.status, first.sha], ['done', 'done', second.sha]);
    assert.equal(e.git('rev-list', '--count', 'HEAD').trim(), '2');
  }
  {
    // 뷰어: 다른 세션과 겹친 구간은 단독 승인 없이 함께 커밋할 작업만 제안하고, 긴 구간은 생략한 줄 수를 알린다.
    const e = setup('viewer-limits');
    const a = e.task('첫 작업'), b = e.task('둘째 작업'), c = e.task('긴 작업', ['c.txt']), d = e.task('함께 지정한 작업', ['c.txt']);
    e.hook(a);
    e.edit(a, base.replace('a', 'A'));
    e.hook(b);
    e.edit(b, base.replace('a', 'B'));
    e.status(a, 'ready');
    const [held] = viewerPreview(e, a).precheckBlocked;
    assert.deepEqual([held.holds[0].reason, held.approval, held.bundleWith], ['session', undefined, b.code]);
    e.hook(c);
    e.shell(c, { 'c.txt': base + Array.from({ length: 250 }, (_, i) => 'n' + i + '\x1b[31m\n').join('') });
    e.status(c, 'ready');
    const [long] = viewerPreview(e, c).precheckBlocked;
    assert.ok(long.approval, JSON.stringify(long));
    assert.deepEqual([long.holds[0].added, long.holds[0].lines.length, long.holds[0].omitted], [250, 200, 50]);
    assert.equal(long.holds[0].lines[0], '+n0[31m', '제어 문자를 지운다');
    assert.equal(taskState(e.dir, d.code).status, 'in_progress');
  }
  console.log('[PASS] held ranges are committed only with a matching approval code, and crossed tasks only as an explicit bundle');
}

try {
  run();
  console.log('=== Commit Approval Tests Passed ===');
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
