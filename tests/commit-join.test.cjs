/**
 * tests/commit-join.test.cjs
 *
 * 나눌 수 없는 공유 파일의 커밋을 진행 중인 작업에 넘겨 함께 커밋하는 회귀 스위트(TSK-X2HYHH).
 * - 보류 안내 -> 확인 후 대기 등록 -> 상대 작업의 커밋에서 한 커밋으로 완료
 * - 대기 중인 작업은 일괄 커밋에서 빠지고 다른 작업을 막지 않는다.
 * - 상대가 보류·삭제·단독 완료되면 대기를 풀고 알린다.
 * - 기록이 없는 변경과 묶음 밖 작업의 변경은 계속 보류한다.
 */

const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');
const { runGroupStatusDirect } = require('./helpers/test-env.cjs');
const { base, line, setup, runScenarios } = require('./helpers/shared-file-repo.cjs');
const { previewTaskCommit, executeTaskCommit } = require('../scripts/acm/group-status.cjs');
const { commitViewerTask, previewViewerTaskCommit, listViewerItems, getViewerItemDetail } = require('../scripts/acm/viewer/read-model.cjs');
const { releasedJoinWarnings } = require('../scripts/acm/task-relations.cjs');

const joins = (e) => e.withStore((s) => s.listCommitJoins().map((j) => [j.code, j.targetCode]));
const all = (e) => executeTaskCommit(e.dir, { mode: 'all', lang: 'en' });
const preview = (e, code, options = {}) => previewTaskCommit(e.dir, { idOrCode: code, lang: 'en', ...options });

// 다른 세션의 a와 b가 a.txt 1행을 차례로 고친다. a는 b.txt가 아닌 단독 파일 own.txt도 가진다.
function crossed(name) {
  const e = setup('join-' + name);
  const a = e.task('먼저 끝난 작업', ['a.txt', 'own.txt']), b = e.task('진행 중인 작업');
  e.link(a);
  e.edit(a, 1, 'A');
  e.write('own.txt', 'own\n');
  e.link(b);
  e.edit(b, 1, 'AB');
  e.status(a, 'ready');
  return { ...e, a, b };
}

function joined(name) {
  const e = crossed(name);
  const { approval } = e.refused(e.a, /overlap/, { withCode: e.b });
  const result = e.commit(e.a, { withCode: e.b, approve: approval });
  assert.ok(result.ok, JSON.stringify(result));
  return e;
}

runScenarios('Commit Join', {
  // 안내, 등록, 상대의 추가 작업과 HEAD 이동, 함께 커밋까지의 전체 흐름
  flow() {
    const e = crossed('flow');
    const { a, b } = e;
    const held = e.refused(a, /overlaps a change from another session/);
    assert.equal(held.approval, undefined);
    assert.ok(held.error.includes(`acm commit --commit=${a} --with=${b}`), held.error);
    assert.match(held.error, /still in progress/);
    const before = e.git('rev-parse', 'HEAD');
    const { approval } = e.refused(a, /Nothing is committed now/, { withCode: b });
    e.refused(a, /approval code does not match/, { withCode: b, approve: '000000000000' });
    const saved = e.commit(a, { withCode: b, approve: approval });
    assert.deepEqual([saved.ok, saved.committed, saved.joined], [true, [], { code: a, with: b }]);
    assert.equal(e.git('rev-parse', 'HEAD'), before, '넘길 때는 커밋하지 않는다');
    assert.deepEqual([joins(e), e.state(a).status], [[[a, b]], 'ready']);
    e.refused(a, /waiting to be committed together/);

    e.move();
    e.edit(b, 9, 'B');
    e.status(b, 'ready');
    e.refused(a, new RegExp('You can commit now: acm commit --commit=' + b));
    const review = e.refused(b, /overlap/);
    assert.match(review.error, /own\.txt: every change/, '넘긴 작업의 단독 파일도 확인받는다');
    assert.match(review.error, /\+B\n/, '확정된 구간도 확인받는다');
    e.status(b, 'in_progress');
    e.link(b);
    e.edit(b, 5, 'B5');
    e.status(b, 'ready');
    e.refused(b, /approval code does not match/, { approve: review.approval });
    const pv = preview(e, b);
    assert.deepEqual(pv.group.members.map((m) => [m.code, m.files]), [[b, ['a.txt']], [a, ['own.txt', 'a.txt']]].map(([c, f]) => [c, f.sort()]));
    const result = e.commit(b, { approve: pv.precheckBlocked[0].approval });
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual(result.committed[0].codes, [b, a]);
    assert.equal(e.git('show', 'HEAD:a.txt'), e.read());
    assert.equal(e.git('show', 'HEAD:own.txt'), 'own\n');
    assert.ok(e.git('log', '-1', '--format=%s').includes(`[${b}][${a}]`));
    assert.deepEqual([e.state(a).status, e.state(b).status, e.state(a).sha], ['done', 'done', e.state(b).sha]);
    assert.deepEqual(joins(e), []);
  },
  // 대기 중인 작업은 일괄 커밋에서 빠지고, 상대가 ready가 되면 상대도 확인이 필요해 빠진다.
  batch() {
    const e = joined('batch');
    const c = e.task('관계없는 작업', ['b.txt']);
    e.write('b.txt', line(base, 2, 'C'));
    e.status(c, 'ready');
    const first = all(e);
    assert.ok(first.ok, JSON.stringify(first));
    assert.deepEqual([first.committed.map((x) => x.code), first.deferred.map((x) => x.code)], [[c], [e.a]]);
    e.status(e.b, 'ready');
    const pv = previewTaskCommit(e.dir, { mode: 'all', lang: 'en' });
    assert.deepEqual([pv.canCommit, pv.deferred.map((x) => x.code)], [false, [e.a, e.b]]);
    const none = all(e);
    assert.equal(none.ok, false);
    assert.ok(none.error.includes('acm commit --commit=' + e.b), none.error);
    assert.deepEqual([e.state(e.a).status, e.state(e.b).status], ['ready', 'ready']);
    // 대기 중인 하위 작업이 있는 상위 작업도 나머지 작업을 막지 않는다.
    const parent = e.task('상위 작업', ['b.txt']), d = e.task('다른 작업', ['c.txt']);
    e.withStore((s) => s.upsertTask({ code: e.a, parentCode: parent }));
    e.write('b.txt', line(base, 3, 'P'));
    e.write('c.txt', 'c\n');
    e.status(parent, 'ready');
    e.status(d, 'ready');
    const later = all(e);
    assert.ok(later.ok, JSON.stringify(later));
    assert.deepEqual([later.committed.map((x) => x.code), later.deferred.map((x) => x.code)], [[d], [e.a, e.b, parent]]);
  },
  // 상대가 멈추면 풀고 알린다. 넘긴 작업이 다시 열리거나 사용자가 직접 풀어도 같다.
  release() {
    const e = joined('release');
    const { a, b } = e;
    const change = (fn) => e.withStore((s) => { fn(s); return releasedJoinWarnings(s, 'en').map((w) => [w.code, w.taskCode]); });
    const again = () => e.withStore((s) => s.setCommitJoin(a, b));
    const notice = [['COMMIT_JOIN_RELEASED', a]];
    assert.deepEqual(change((s) => s.upsertTask({ code: b, purpose: '설명만 수정' })), []);
    assert.deepEqual(joins(e), [[a, b]]);
    assert.deepEqual(change((s) => s.upsertTask({ code: b, status: 'paused' })), notice);
    assert.deepEqual(joins(e), []);
    e.status(b, 'in_progress');
    assert.deepEqual(joins(e), [], '재개해도 대기가 되살아나지 않는다');
    e.refused(a, new RegExp('--with=' + b));
    again();
    assert.deepEqual(change((s) => s.completeTask(b, null)), notice);
    e.status(b, 'in_progress');
    again();
    assert.deepEqual(change((s) => s.upsertTask({ code: a, status: 'in_progress' })), notice);
    e.status(a, 'ready');
    again();
    assert.deepEqual(change((s) => s.importSnapshot(s.exportSnapshot(), 'replace')), []);
    assert.deepEqual(joins(e), [[a, b]], '같은 작업 공간의 복원은 유효한 대기를 유지한다');
    assert.ok(!JSON.stringify(e.withStore((s) => s.exportSnapshot())).includes('commitWith'), '동기화 대상에 넣지 않는다');
    const cleared = e.commit(a, { withCode: 'none' });
    assert.deepEqual([cleared.ok, cleared.released], [true, { code: a, with: b }]);
    assert.equal(e.commit(a, { withCode: 'none' }).ok, false);
    again();
    e.status(b, 'todo');
    assert.deepEqual(change((s) => s.deleteTask(b)), []);
    assert.deepEqual(joins(e), []);
  },
  // 넘길 수 없는 경우: 따로 커밋 가능, 상위·하위 관계, 이미 넘긴 상대, 진행 중이 아닌 상대
  rejected() {
    const e = setup('join-rejected');
    const a = e.task('첫 작업'), b = e.task('둘째 작업');
    e.link(a);
    e.edit(a, 1, 'A');
    e.link(b);
    e.edit(b, 9, 'B');
    e.status(a, 'ready');
    e.refused(a, /did not edit the same range/, { withCode: b });

    const f = joined('chained');
    const c = f.task('셋째 작업', ['b.txt']);
    f.withStore((s) => {
      const join = (x, y) => () => s.setCommitJoin(x, y, { lang: 'en' });
      s.upsertTask({ code: c, status: 'ready' });
      assert.throws(join(c, f.a), /already belongs/);
      assert.throws(join(c, c), /two different tasks/);
      s.upsertTask({ code: f.b, status: 'ready' });
      assert.throws(join(f.b, c), /already belongs/);
      s.clearCommitJoin(f.a);
      s.upsertTask({ code: c, parentCode: f.a });
      assert.throws(join(c, f.a), /parent and subtask/);
      s.upsertTask({ code: f.b, status: 'paused' });
      assert.throws(join(f.a, f.b), /in progress or ready/);
    });
  },
  // 기록이 없는 변경이나 묶음 밖 작업의 변경이 섞이면 제안도 등록도 하지 않는다.
  held() {
    const e = crossed('unrecorded');
    e.write('a.txt', line(e.read(), 5, 'X'));
    const held = e.refused(e.a, /not recorded for any task/);
    assert.ok(!held.error.includes('--with='), held.error);
    assert.equal(e.refused(e.a, /not recorded for any task/, { withCode: e.b }).approval, undefined);

    const f = crossed('third');
    const c = f.task('셋째 작업');
    f.link(c);
    f.edit(c, 1, 'ABC');
    assert.equal(f.refused(f.a, /overlaps a change from another session/, { withCode: f.b }).approval, undefined);
  },
  // 두 작업이 모두 ready이면 다른 세션끼리 겹쳐도 --with로 바로 함께 커밋한다.
  ready() {
    const e = crossed('ready');
    e.status(e.b, 'ready');
    assert.match(e.refused(e.a, /overlaps/).error, new RegExp('--with=' + e.b));
    const { approval } = e.refused(e.a, /overlap/, { withCode: e.b });
    const result = e.commit(e.a, { withCode: e.b, approve: approval });
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual([e.state(e.a).status, e.state(e.b).status], ['done', 'done']);
  },
  // 구간 기록이 없는 번들을 두 세션이 차례로 여러 번 빌드해도 기록이 이어지면 파일 전체를 함께 커밋한다.
  bundle() {
    const text = (tag) => Array.from({ length: 80 }, (_, i) => (i % 2 ? 'k' + i : tag + i)).join('\n') + '\n';
    for (const broken of [false, true]) {
      const e = setup('join-bundle-' + broken);
      e.write('a.txt', text('v'));
      e.git('commit', '-qam', '번들');
      const a = e.task('첫 작업'), b = e.task('둘째 작업');
      e.link(a);
      e.link(b);
      e.shell(a, text('w'));
      e.shell(a, text('x'));
      if (broken) e.write('a.txt', text('human'));
      if (broken) e.send(b, { tool_name: 'Read', tool_input: { file_path: 'a.txt' } });
      e.shell(b, text('y'));
      e.status(a, 'ready');
      if (broken) {
        assert.ok(!e.refused(a, /a\.txt: /).error.includes('--with='), '기록이 끊기면 제안하지 않는다');
        continue;
      }
      const { approval } = e.refused(a, /a\.txt: whole file/, { withCode: b });
      assert.ok(e.commit(a, { withCode: b, approve: approval }).ok);
      e.move();
      e.shell(b, text('z'));
      e.status(b, 'ready');
      const review = e.refused(b, /a\.txt: whole file/);
      const result = e.commit(b, { approve: review.approval });
      assert.ok(result.ok, JSON.stringify(result));
      assert.equal(e.git('show', 'HEAD:a.txt'), text('z'));
      assert.deepEqual([e.state(a).status, e.state(b).status], ['done', 'done']);
    }
  },
  // 한 작업이 셸로 여러 번 만든 파일도 기록이 이어지면 파일 전체를 승인할 수 있다.
  rebuilt() {
    const text = (tag) => Array.from({ length: 80 }, (_, i) => (i % 2 ? 'k' + i : tag + i)).join('\n') + '\n';
    const e = setup('join-rebuilt');
    e.write('a.txt', text('v'));
    e.git('commit', '-qam', '번들');
    const a = e.task('여러 번 빌드한 작업');
    e.task('같은 파일을 지정한 작업');
    e.link(a);
    for (const tag of ['w', 'x', 'y']) e.shell(a, text(tag));
    e.status(a, 'ready');
    const { approval } = e.refused(a, /a\.txt: whole file/);
    assert.ok(e.commit(a, { approve: approval }).ok);
    assert.equal(e.git('show', 'HEAD:a.txt'), text('y'));
  },
  // 두 작업이 같은 상대에게 넘기면 세 작업을 한 커밋으로 처리한다.
  three() {
    const e = joined('three');
    const c = e.task('셋째 작업');
    e.link(c);
    e.edit(c, 1, 'ABC');
    e.status(c, 'ready');
    const { approval } = e.refused(c, /overlap/, { withCode: e.b });
    assert.ok(e.commit(c, { withCode: e.b, approve: approval }).ok);
    e.status(e.b, 'ready');
    const review = e.refused(e.b, /overlap/);
    const result = e.commit(e.b, { approve: review.approval });
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual([...result.committed[0].codes].sort(), [e.a, e.b, c].sort());
    assert.equal(e.git('show', 'HEAD:a.txt'), line(base, 1, 'ABC'));
    assert.deepEqual([e.a, e.b, c].map((x) => e.state(x).status), ['done', 'done', 'done']);
  },
  // 대기 뒤에 묶음 밖 작업의 변경이 섞이면 함께 커밋도 보류한다.
  mixed() {
    const e = joined('mixed');
    const c = e.task('끼어든 작업');
    e.link(c);
    e.edit(c, 1, 'ABC');
    e.status(e.b, 'ready');
    assert.equal(e.refused(e.b, /overlaps a change from another session/).approval, undefined);
    assert.deepEqual(joins(e), [[e.a, e.b]]);
  },
  // CLI: 등록, 목록과 상세 표시, 일괄 제외, 해제 안내, 직접 해제
  cli() {
    const e = crossed('cli');
    const { a, b } = e;
    const commit = (...args) => {
      const run = runGroupStatusDirect(args, e.dir);
      return [run.status, run.stdout + run.stderr];
    };
    const task = (...args) => {
      const run = spawnSync(process.execPath, [path.join(__dirname, '../scripts/acm/acm-db-cli.cjs'), 'task', ...args], { cwd: e.dir, encoding: 'utf8' });
      return run.stdout + run.stderr;
    };
    const [held, review] = commit('--commit=' + a, '--with=' + b);
    assert.equal(held, 1);
    const [, code] = review.match(/--approve=([0-9a-f]{12})/);
    const [ok, saved] = commit('--commit=' + a, '--with=' + b, '--approve=' + code);
    assert.equal(ok, 0, saved);
    assert.match(saved, /is not committed yet/);
    assert.match(task('list'), new RegExp(a + '.*waiting to commit with ' + b));
    assert.match(task('show', a), new RegExp('CommitWith: ' + b));
    const [batch, skipped] = commit('--all');
    assert.equal(batch, 1);
    assert.match(skipped, new RegExp(a + ': waiting to be committed together with ' + b));
    assert.match(task('update', b, '--status=paused'), /Joint Commit Released/);
    assert.doesNotMatch(task('list'), /waiting to commit with/);
    e.status(b, 'in_progress');
    e.withStore((s) => s.setCommitJoin(a, b));
    assert.equal(commit('--commit=' + a, '--with=none')[0], 0);
    assert.equal(commit('--commit=' + a, '--with=none')[0], 1);
    assert.deepEqual(joins(e), []);
  },
  // 뷰어: 제안, 등록, 표시, 함께 커밋
  viewer() {
    const e = crossed('viewer');
    const { a, b } = e;
    const pv = (code, options = {}) => previewViewerTaskCommit(e.dir, { idOrCode: code, ...options }, { lang: 'en' });
    const run = (code, options = {}) => commitViewerTask(e.dir, { idOrCode: code, confirm: true, ...options }, { lang: 'en' });
    const [held] = pv(a).precheckBlocked;
    assert.deepEqual([held.bundleWith, held.bundleDefers], [b, true]);
    const review = pv(a, { withCode: b });
    assert.equal(review.defersTo, b);
    const { approval } = review.precheckBlocked[0];
    assert.equal(pv(a, { withCode: b, approve: approval }).canCommit, true);
    assert.deepEqual(run(a, { withCode: b, approve: approval }).joined, { code: a, with: b });
    const items = listViewerItems(e.dir, { tab: 'tasks', lang: 'en' }).items;
    assert.equal(items.find((i) => i.code === a).commitWith, b);
    assert.deepEqual(items.find((i) => i.code === b).commitWaiters, [a]);
    assert.equal(getViewerItemDetail(e.dir, { idOrCode: a, lang: 'en' }).commitWith, b);
    assert.deepEqual([pv(a).canCommit, pv(a).commitWith, pv(a).commitWithReady], [false, b, false]);
    assert.deepEqual(run(a, { withCode: 'none' }).released, { code: a, with: b });
    e.withStore((s) => s.setCommitJoin(a, b));
    e.status(b, 'ready');
    assert.equal(pv(a).commitWithReady, true);
    const [last] = pv(b).precheckBlocked;
    assert.deepEqual(run(b, { approve: last.approval }).committed[0].codes, [b, a]);
  },
});
