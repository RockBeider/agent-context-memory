/**
 * tests/commit-type.test.cjs
 *
 * acm commit --commit=<TSK-X>의 --type·--scope 검증(TSK-W2FPK6).
 * - 지정한 쪽만 바꾸고 나머지는 추정값을 유지하며, 미리보기와 실제 커밋의 제목이 같다.
 * - 잘못된 값이나 쓸 수 없는 명령이면 HEAD, 인덱스, 작업 트리, 태스크를 바꾸지 않고 1로 끝난다.
 */

const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');

const { setup, runScenarios } = require('./helpers/shared-file-repo.cjs');
const { runGroupStatusDirect } = require('./helpers/test-env.cjs');

const CLI = path.resolve(__dirname, '..', 'bin', 'agent-context-memory.js');

function repo(name) {
  const e = setup('commit-type-' + name);
  const snapshot = () => ({
    head: e.git('rev-parse', 'HEAD'),
    index: e.git('ls-files', '-s'),
    worktree: e.git('status', '--porcelain') + e.git('diff'),
    tasks: e.withStore((s) => s.db.prepare('SELECT * FROM tasks ORDER BY code').all().map((r) => ({ ...r }))),
    joins: e.withStore((s) => s.listCommitJoins()),
  });
  const engine = (...args) => {
    const run = runGroupStatusDirect(args, e.dir);
    return { ...run, text: run.stdout + run.stderr };
  };
  return {
    ...e,
    engine,
    subject: () => e.git('log', '-1', '--format=%s').trim(),
    refused: (reason, ...args) => {
      const before = snapshot();
      const run = engine(...args);
      assert.strictEqual(run.status, 1, `${args.join(' ')}: ${run.text}`);
      assert.match(run.stderr, reason);
      assert.deepStrictEqual(snapshot(), before, `${args.join(' ')} must not change anything`);
      return run;
    },
    ready: (title, file) => {
      const code = e.task(title, [file]);
      e.status(code, 'ready');
      e.write(file, `${title}\n`);
      return code;
    },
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
  if (peerStatus) e.status(b, peerStatus);
  return { ...e, a, b };
}

runScenarios('Commit Type', {
  'the given type and scope replace only their inferred part'() {
    const e = repo('single');
    // [파일, 옵션, 기대 접두사]. README.md는 docs, b.txt는 범위 없음으로 추정한다.
    const cases = [
      ['README.md', [], 'feat(docs)'],
      ['README.md', ['--type=fix'], 'fix(docs)'],
      ['README.md', ['--scope=scripts'], 'feat(scripts)'],
      ['README.md', ['--type=fix', '--scope=core/api'], 'fix(core/api)'],
      ['b.txt', [], 'feat'],
      ['b.txt', ['--type=revert'], 'revert'],
      ['b.txt', ['--scope=scripts'], 'feat(scripts)'],
    ];
    cases.forEach(([file, options, prefix], i) => {
      const title = `login: step ${i}`;
      const code = e.ready(title, file);
      const args = [`--commit=${code}`, ...options];
      const preview = e.engine(...args, '--dry-run');
      assert.strictEqual(preview.status, 0, preview.text);
      const run = e.engine(...args);
      assert.strictEqual(run.status, 0, run.text);
      const subject = `${prefix}: [${code}] ${title}`;
      assert.strictEqual(e.subject(), subject);
      assert.ok(preview.stdout.includes(subject), preview.stdout);
      assert.ok(run.stdout.includes(subject), run.stdout);
      assert.ok(e.git('log', '-1', '--format=%b').includes(`- Purpose: ${title}`), 'the body must be kept');
      assert.strictEqual(e.state(code).status, 'done');
    });
  },

  'letters in the task code do not affect the inferred type'() {
    const e = repo('code');
    // 코드에 유형 키워드(cd, perf, adr)가 들어 있어도 제목만 보고 추정한다.
    for (const code of ['TSK-CDFZ14', 'TSK-PERF22', 'TSK-KADR22']) {
      e.withStore((s) => s.upsertTask({ code, title: 'login', status: 'ready', targets: ['b.txt'], purpose: 'login', results: ['b.txt: login'] }));
      e.write('b.txt', `${code}\n`);
      const run = e.engine(`--commit=${code}`);
      assert.strictEqual(run.status, 0, run.text);
      assert.strictEqual(e.subject(), `feat: [${code}] login`);
    }
  },

  'the CLI passes the options through'() {
    const e = repo('cli');
    const code = e.ready('login', 'b.txt');
    const cli = (...args) => spawnSync(process.execPath, [CLI, 'commit', ...args], { cwd: e.dir, encoding: 'utf-8' });
    assert.strictEqual(cli('--type=fix').status, 1);
    assert.strictEqual(e.state(code).status, 'ready');
    const run = cli(`--commit=${code}`, '--type=fix', '--scope=core');
    assert.strictEqual(run.status, 0, run.stdout + run.stderr);
    assert.strictEqual(e.subject(), `fix(core): [${code}] login`);
  },

  'invalid values and unsupported commands change nothing'() {
    const e = repo('invalid');
    const code = `--commit=${e.ready('login', 'b.txt')}`;
    for (const args of [
      ['--all', '--type=fix'], ['--all', '--scope=core'], ['--type=fix'], [code, '--all', '--type=fix'],
      [code, '--type='], [code, '--type', 'fix'], [code, '--scope='], [code, '--scope'], [code, '--type=fix', '--scope='],
    ]) e.refused(/need a value and work only with --commit/, ...args);
    for (const type of ['fxi', 'Fix', 'fix!', 'constructor']) e.refused(/Unsupported commit type/, code, `--type=${type}`);
    for (const scope of ['a b', 'a)b', '-a', 'a\nb', '스크립트']) e.refused(/Invalid commit scope/, code, `--scope=${scope}`);
  },

  'a bundle keeps the options in the suggested commands'() {
    const e = crossed('bundle', 'ready');
    const label = ['--type=fix', '--scope=core'];
    const alone = e.refused(/--with=/, `--commit=${e.a}`, ...label);
    assert.ok(alone.stderr.includes(`--commit=${e.a} ${label.join(' ')} --with=${e.b}`), alone.stderr);
    const args = [`--commit=${e.a}`, ...label, `--with=${e.b}`];
    const held = e.refused(/--approve=/, ...args);
    const [, approval] = new RegExp(`${args.join(' ').replace(/[()]/g, '')} --approve=([0-9a-f]{12})`).exec(held.stderr) || [];
    assert.ok(approval, held.stderr);
    const run = e.engine(...args, `--approve=${approval}`);
    assert.strictEqual(run.status, 0, run.text);
    assert.strictEqual(e.subject(), `fix(core): [${e.a}][${e.b}] first / second`);
    assert.deepStrictEqual([e.state(e.a).status, e.state(e.b).status], ['done', 'done']);
  },

  'handing the commit over rejects the options and never suggests them'() {
    const e = crossed('join');
    const alone = e.refused(/--with=/, `--commit=${e.a}`, '--type=fix');
    assert.ok(alone.stderr.includes(`--commit=${e.a} --with=${e.b}`) && !alone.stderr.includes('--type'), alone.stderr);
    e.refused(/does not create a commit/, `--commit=${e.a}`, `--with=${e.b}`, '--type=fix');
    e.withStore((s) => s.setCommitJoin(e.a, e.b));
    e.refused(/does not create a commit/, `--commit=${e.a}`, '--with=none', '--scope=core');
  },
});
