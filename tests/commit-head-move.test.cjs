/**
 * tests/commit-head-move.test.cjs
 *
 * HEAD가 이동한 뒤에도 유효한 공유 파일 변경 기록의 회귀 스위트(TSK-NG2CP1).
 * - 다른 파일만 커밋됐으면 이전 커밋에서 남긴 확정 구간과 이동 직후의 첫 수정을 인정한다.
 * - 그 파일이 커밋됐거나 다른 세션과 겹치면 계속 보류한다.
 * - 이미 되돌린 변경의 옛 기록은 새 작업을 막지 않는다.
 */

const assert = require('assert');
const { base, line, setup, runScenarios } = require('./helpers/shared-file-repo.cjs');

const scenarios = {
  // 확정 구간을 남긴 뒤 HEAD가 이동하고 다른 작업이 연결되거나(linked), 먼저 연결된 작업이 바로 수정한다(first).
  split() {
    for (const order of ['linked', 'first']) {
      const e = setup('split-' + order);
      const a = e.task('첫 작업'), b = e.task('둘째 작업');
      if (order === 'first') e.link(b);
      e.link(a);
      e.edit(a, 1, 'A');
      const own = e.read();
      e.move();
      if (order === 'linked') e.link(b);
      e.edit(b, 9, 'B');
      const both = e.read();
      assert.deepEqual([e.rows(a), e.rows(b)], [['confirmed'], ['confirmed']], order);
      e.status(a, 'ready');
      e.move();
      const result = e.commit(a);
      assert.ok(result.ok, order + ': ' + JSON.stringify(result));
      assert.equal(e.git('show', 'HEAD:a.txt'), own, order);
      assert.equal(e.read(), both, order);
      e.status(b, 'ready');
      assert.ok(e.commit(b).ok, order);
      assert.equal(e.git('show', 'HEAD:a.txt'), both, order);
    }
  },
  // 자기 구간의 재수정과 떨어진 추가 수정은 확정을 유지한다.
  rework() {
    const e = setup('rework');
    const a = e.task('첫 작업'), b = e.task('둘째 작업');
    e.link(a);
    e.edit(a, 1, 'A');
    e.move();
    e.link(a, 'second-session');
    e.link(a);
    e.edit(a, 1, 'AA');
    e.move();
    e.edit(a, 5, 'A5');
    assert.deepEqual(e.rows(a), ['confirmed', 'confirmed', 'confirmed']);
    const own = e.read();
    e.link(b);
    e.edit(b, 9, 'B');
    e.status(a, 'ready');
    const result = e.commit(a);
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(e.git('show', 'HEAD:a.txt'), own);
  },
  // 같은 세션이 이어 고친 두 작업은 HEAD가 이동해도 묶어서 커밋할 수 있다.
  bundle() {
    const e = setup('bundle');
    const a = e.task('첫 작업'), b = e.task('둘째 작업');
    e.link(a, 'same');
    e.edit('same', 1, 'A');
    e.status(a, 'ready');
    e.move();
    e.link(b, 'same');
    e.edit('same', 1, 'AB');
    e.status(b, 'ready');
    const { approval } = e.refused(a, /bundled tasks edited in turn/, { withCode: b });
    const result = e.commit(a, { withCode: b, approve: approval });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(e.git('show', 'HEAD:a.txt'), line(base, 1, 'AB'));
  },
  // 구간 기록이 없는 파일도 해시가 이어지면 HEAD 이동과 관계없이 전체를 승인할 수 있다.
  whole() {
    const e = setup('whole');
    const spread = (tag) => Array.from({ length: 80 }, (_, i) => (i % 2 ? 'k' + i : tag + i)).join('\n') + '\n';
    e.write('a.txt', spread('v'));
    e.git('commit', '-qam', '긴 파일');
    const a = e.task('첫 작업');
    e.task('둘째 작업');
    e.link(a);
    e.shell(a, spread('w'));
    e.move();
    e.status(a, 'ready');
    const { approval } = e.refused(a, /a\.txt: whole file/);
    const result = e.commit(a, { approve: approval });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(e.git('show', 'HEAD:a.txt'), spread('w'));
  },
  // 사이에 그 파일이 커밋됐거나 다른 세션과 같은 줄이 겹치면 계속 보류한다.
  held() {
    const e = setup('committed');
    const a = e.task('첫 작업'), b = e.task('둘째 작업');
    e.link(a);
    e.edit(a, 1, 'A');
    e.write('a.txt', line(base, 5, 'C'));
    e.git('commit', '-qam', '같은 파일');
    e.write('a.txt', line(line(base, 5, 'C'), 1, 'A'));
    e.link(b);
    e.edit(b, 9, 'B');
    e.status(a, 'ready');
    e.refused(a, /not recorded for any task/);

    const f = setup('overlap');
    const c = f.task('첫 작업'), d = f.task('둘째 작업');
    f.link(c);
    f.edit(c, 1, 'C');
    f.send(c, { hook_event_name: 'SessionEnd' });
    f.move();
    f.link(d);
    f.edit(d, 1, 'D');
    f.status(d, 'ready');
    f.refused(d, /overlaps a change from another session/);
  },
  // 되돌린 변경의 옛 기록은 HEAD가 이동한 뒤 새 작업의 확정, 승인, 커밋을 막지 않는다.
  reverted() {
    const e = setup('reverted');
    const a = e.task('되돌린 작업'), b = e.task('직접 편집');
    e.link(a);
    e.edit(a, 1, 'A');
    e.write('a.txt', base);
    e.send(a, { hook_event_name: 'SessionEnd' });
    e.move();
    e.link(b);
    e.edit(b, 1, 'B');
    assert.deepEqual(e.rows(b), ['confirmed']);
    e.status(b, 'ready');
    const result = e.commit(b);
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(e.git('show', 'HEAD:a.txt'), line(base, 1, 'B'));

    const f = setup('reverted-shell');
    const x = f.task('되돌린 작업'), y = f.task('셸 작업');
    f.link(x);
    f.edit(x, 1, 'X');
    f.write('a.txt', base);
    f.send(x, { hook_event_name: 'SessionEnd' });
    f.move();
    f.link(y);
    f.shell(y, line(base, 1, 'Y'));
    f.status(y, 'ready');
    const { approval } = f.refused(y, /indirect evidence only/);
    assert.ok(f.commit(y, { approve: approval }).ok);
    assert.equal(f.git('show', 'HEAD:a.txt'), line(base, 1, 'Y'));
  },
};

runScenarios('Commit HEAD Move', scenarios);
