/**
 * tests/commit-dry-run.test.cjs
 *
 * --commit·--all과 함께 쓴 --dry-run(--status)이 아무것도 바꾸지 않는지 확인하는 회귀 스위트(TSK-H5ZHWN).
 * - HEAD, 인덱스, 작업 트리, 태스크, 함께 커밋 대기(--with 등록·해제)가 그대로여야 한다.
 * - 대상, 파일, 커밋 메시지, 보류 사유를 보여 주고, 종료 코드는 이어서 실행한 실제 명령과 같아야 한다.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { setup, runScenarios } = require('./helpers/shared-file-repo.cjs');
const { runGroupStatusDirect } = require('./helpers/test-env.cjs');

const CLI = path.resolve(__dirname, '..', 'bin', 'agent-context-memory.js');
const CONFLICT = '<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> other\n';

function repo(name) {
  const e = setup('dry-run-' + name);
  const snapshot = () => ({
    head: e.git('rev-parse', 'HEAD'),
    index: e.git('ls-files', '-s'),
    staged: e.git('diff', '--cached'),
    worktree: e.git('status', '--porcelain') + e.git('diff'),
    tasks: e.withStore((s) => s.db.prepare('SELECT * FROM tasks ORDER BY code').all().map((r) => ({ ...r }))),
    joins: e.withStore((s) => s.listCommitJoins()),
    temp: fs.readdirSync(path.join(e.dir, '.git')).filter((f) => f.startsWith('temp-acm')),
  });
  const engine = (...args) => runGroupStatusDirect(args, e.dir);
  const dry = (status, ...args) => {
    const before = snapshot();
    const run = engine(...args, '--dry-run');
    assert.deepStrictEqual(snapshot(), before, `${args.join(' ')} --dry-run must not change anything`);
    assert.strictEqual(run.status, status, run.stdout + run.stderr);
    return { ...run, text: run.stdout + run.stderr };
  };
  return {
    ...e,
    snapshot,
    engine,
    dry,
    // 보류되는 경우: 미리보기와 실제 실행이 모두 1로 끝나고, 실제 실행도 아무것도 바꾸지 않는다.
    held: (reason, ...args) => {
      const run = dry(1, ...args);
      assert.match(run.stderr, reason);
      const before = snapshot();
      const real = engine(...args);
      assert.strictEqual(real.status, 1, real.stdout + real.stderr);
      assert.match(real.stderr, reason);
      assert.deepStrictEqual(snapshot(), before);
      return run;
    },
    ready: (title, file, text = `${title}\n`) => {
      const code = e.task(title, [file]);
      e.status(code, 'ready');
      e.write(file, text);
      return code;
    },
    subjects: (count) => e.git('log', `-${count}`, '--reverse', '--format=%s').trim().split('\n'),
  };
}

// a와 b가 a.txt의 같은 줄을 차례로 고쳐 나눌 수 없다.
function crossed(name, peerStatus) {
  const e = repo(name);
  const [a, b] = [e.task('first'), e.task('second')];
  e.link(a);
  e.edit(a, 1, 'A');
  e.link(b);
  e.edit(b, 1, 'AB');
  e.status(a, 'ready');
  if (peerStatus === 'ready') e.status(b, 'ready');
  return { ...e, a, b };
}

const approvalOf = (run) => /--approve=([0-9a-f]{12})/.exec(run.text)?.[1];

runScenarios('Commit Dry Run', {
  'single commit shows the target, files and message, then commits the same'() {
    const e = repo('single');
    const code = e.ready('fix login', 'b.txt');
    e.write('c.txt', 'staged\n');
    e.git('add', 'c.txt');
    const run = e.dry(0, `--commit=${code}`);
    assert.ok(run.stdout.includes('[Preview] 1 task(s)') && run.stdout.includes('fix login'), run.stdout);
    assert.ok(run.stdout.includes('b.txt') && !run.stdout.includes('c.txt'), run.stdout);
    assert.ok(run.stdout.includes('[Dry-Run Complete]'), run.stdout);

    const before = e.snapshot();
    const [position] = /\[Group (\d+)\](?=.*fix login)/.exec(e.engine('--dry-run').stdout).slice(1);
    for (const args of [['--dry-run', `--commit=${code}`], [`--commit=${code}`, '--status'], [`--commit=${position}`, '--dry-run']]) {
      const other = e.engine(...args);
      assert.strictEqual(other.status, 0, other.stderr);
      assert.ok(other.stdout.includes('b.txt'), other.stdout);
    }
    const cli = spawnSync(process.execPath, [CLI, 'commit', `--commit=${code}`, '--dry-run'], { cwd: e.dir, encoding: 'utf-8' });
    assert.strictEqual(cli.status, 0, cli.stderr);
    assert.deepStrictEqual(e.snapshot(), before);

    assert.strictEqual(e.engine(`--commit=${code}`).status, 0);
    assert.ok(run.stdout.includes(e.subjects(1)[0]), 'the previewed message must be the committed one');
    assert.strictEqual(e.state(code).status, 'done');
  },

  'batch commit shows every task in order and the files left out'() {
    const e = repo('batch');
    const parent = e.ready('parent work', 'one.txt');
    const child = e.ready('child work', 'two.txt');
    e.withStore((s) => s.upsertTask({ code: child, parentCode: parent }));
    e.write('stray.txt', 'stray\n');
    const run = e.dry(0, '--all');
    assert.ok(run.stdout.includes('[Preview] 2 task(s)'), run.stdout);
    assert.match(run.stdout, /Left Out\] 1 file\(s\)[^\n]*\n  - stray\.txt/);
    assert.strictEqual(e.engine('--all').status, 0);
    const [first, second] = e.subjects(2);
    assert.ok(first.includes(child) && second.includes(parent));
    const at = [first, second].map((s) => run.stdout.indexOf(s));
    assert.ok(at[0] >= 0 && at[1] > at[0], 'the preview must list the messages in commit order');
  },

  'a shared file is previewed by line range, or held when it cannot be split'() {
    const e = repo('shared');
    const [a, b] = [e.task('top'), e.task('bottom')];
    e.link(a);
    e.edit(a, 1, 'A');
    e.link(b);
    e.edit(b, 9, 'B');
    [a, b].forEach((c) => e.status(c, 'ready'));
    const run = e.dry(0, '--all');
    assert.match(run.stdout, /a\.txt\n {5}L1  -1 \+1\n/);
    assert.match(run.stdout, /a\.txt\n {5}L9  -1 \+1\n/);
    assert.strictEqual(e.engine('--all').status, 0);
    assert.ok([a, b].every((c) => e.state(c).status === 'done'));

    [e.ready('owner', 'b.txt'), e.ready('follower', 'b.txt')].forEach((c) => e.held(/no confirmed change ranges/, `--commit=${c}`));
    e.held(/no confirmed change ranges/, '--all');
  },

  'holds are reported with the same exit code as the real run'() {
    const e = repo('holds');
    const open = e.task('still open', ['b.txt']);
    e.write('b.txt', 'open\n');
    e.held(/not committed|Not committed|Blocked/i, `--commit=${open}`);
    e.held(/No \[Ready\] task/, '--all');
    e.held(/No matching/i, '--commit=TSK-ZZZZZZ');

    const bad = e.ready('conflicted', 'bad.txt', CONFLICT);
    const good = e.ready('good', 'good.txt');
    const single = e.held(/bad\.txt/, `--commit=${bad}`);
    assert.ok(single.stdout.includes('conflicted') && single.stderr.includes('[On Hold]'), single.text);
    const batch = e.held(/bad\.txt/, '--all');
    assert.ok(batch.stdout.includes(good) && batch.stdout.includes('good.txt'), 'the plan is shown with the reason');
    e.write('bad.txt', 'fixed\n');

    e.withStore((s) => s.upsertTask({ code: open, parentCode: good }));
    e.held(new RegExp(open), `--commit=${good}`);
    e.held(new RegExp(open), '--all');
  },

  '--with and --approve do not register, release or commit'() {
    const e = crossed('join');
    const { a, b } = e;
    const pair = [`--commit=${a}`, `--with=${b}`];
    e.held(new RegExp(`--with=${b}`), `--commit=${a}`);
    const approval = approvalOf(e.held(/--approve=/, ...pair));
    assert.ok(approval);
    e.held(/approval code does not match/, ...pair, '--approve=000000000000');
    const register = e.dry(0, ...pair, `--approve=${approval}`);
    assert.ok(register.stdout.includes(`recorded to go into the commit of ${b}`), register.stdout);
    assert.ok(!register.stdout.includes('Generated Commit Message'), 'no commit is created when handing over');
    e.held(/not waiting/, `--commit=${a}`, '--with=none');

    assert.strictEqual(e.engine(...pair, `--approve=${approval}`).status, 0);
    const joined = [[a, b]];
    const joins = () => e.withStore((s) => s.listCommitJoins().map((j) => [j.code, j.targetCode]));
    assert.deepStrictEqual(joins(), joined);
    e.held(/waiting to be committed together/, `--commit=${a}`);
    const release = e.dry(0, `--commit=${a}`, '--with=none');
    assert.match(release.stdout, /Nothing has been released yet/);
    assert.deepStrictEqual(joins(), joined);

    // 상대가 준비되면 일괄 커밋에서 빠지고, 승인한 단건 커밋만 두 작업을 함께 커밋한다.
    e.status(b, 'ready');
    const all = e.dry(1, '--all');
    assert.ok(all.stdout.includes(`acm commit --commit=${b}`), all.stdout);
    const review = approvalOf(e.held(/--approve=/, `--commit=${b}`));
    const together = e.dry(0, `--commit=${b}`, `--approve=${review}`);
    assert.strictEqual(e.engine(`--commit=${b}`, `--approve=${review}`).status, 0);
    assert.ok(together.stdout.includes(e.subjects(1)[0]), together.stdout);
    assert.deepStrictEqual([e.state(a).status, e.state(b).status, joins()], ['done', 'done', []]);
  },

  'releasing works after its preview'() {
    const e = crossed('release');
    e.withStore((s) => s.setCommitJoin(e.a, e.b));
    e.dry(0, `--commit=${e.a}`, '--with=none');
    assert.strictEqual(e.engine(`--commit=${e.a}`, '--with=none').status, 0);
    assert.deepStrictEqual(e.snapshot().joins, []);
  },

  'bundling two ready tasks shows both and commits once'() {
    const e = crossed('bundle', 'ready');
    const args = [`--commit=${e.a}`, `--with=${e.b}`];
    const approval = approvalOf(e.held(/--approve=/, ...args));
    const run = e.dry(0, ...args, `--approve=${approval}`);
    assert.strictEqual(e.engine(...args, `--approve=${approval}`).status, 0);
    const [subject] = e.subjects(1);
    assert.ok(subject.includes(`[${e.a}][${e.b}]`) && run.stdout.includes(subject), run.stdout);
    e.held(/need a value/, '--all', `--with=${e.b}`);
  },

  'a clean tree exits like the real run'() {
    const e = repo('clean');
    const code = e.ready('fix login', 'b.txt');
    e.withStore((s) => s.db.exec(`CREATE TRIGGER fail_done BEFORE UPDATE ON tasks WHEN NEW.status = 'done' AND OLD.status <> 'done'
      BEGIN SELECT RAISE(ABORT, 'injected failure'); END;`));
    assert.strictEqual(e.engine(`--commit=${code}`).status, 1);
    // 완료로 기록되지 않은 커밋이 있으면 미리보기도 성공으로 끝나지 않는다.
    for (const arg of [`--commit=${code}`, '--all']) e.held(/acm task complete/, arg);
    e.withStore((s) => s.db.exec('DROP TRIGGER fail_done'));
    e.withStore((s) => s.completeTask(code, e.git('rev-parse', 'HEAD').trim()));
    e.dry(0, '--all');
    assert.strictEqual(e.engine('--all').status, 0);
  },
});
