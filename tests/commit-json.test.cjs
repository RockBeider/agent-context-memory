/**
 * tests/commit-json.test.cjs
 *
 * acm commit --json과 상태·푸시 점검 문구 검증(TSK-S3N4TC).
 * - 표준 출력은 JSON 하나뿐이고, 대상과 종료 코드는 일반 출력과 같다.
 * - 인자가 잘못되었거나 커밋이 거부되면 HEAD, 인덱스, 작업 트리, 태스크를 바꾸지 않는다.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { setup, runScenarios } = require('./helpers/shared-file-repo.cjs');

const CLI = path.resolve(__dirname, '..', 'bin', 'agent-context-memory.js');

function run(cwd, ...args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf-8' });
  return { ...r, text: r.stdout + r.stderr };
}

/** 표준 출력 전체가 JSON 하나인지, ok와 종료 코드가 맞는지 확인하고 결과를 돌려준다. */
function commitJson(cwd, ...args) {
  const r = run(cwd, 'commit', ...args, '--json');
  let result;
  assert.doesNotThrow(() => { result = JSON.parse(r.stdout); }, `${args.join(' ')}: ${r.text}`);
  assert.strictEqual(r.status, result.ok ? 0 : 1, `${args.join(' ')}: ${r.text}`);
  if (!result.ok) assert.ok(result.error, r.text);
  return result;
}

function repo(name) {
  const e = setup('commit-json-' + name);
  const snapshot = () => ({
    head: e.git('rev-parse', 'HEAD'),
    index: e.git('ls-files', '-s'),
    worktree: e.git('status', '--porcelain') + e.git('diff'),
    tasks: e.withStore((s) => s.db.prepare('SELECT * FROM tasks ORDER BY code').all().map((r) => ({ ...r }))),
  });
  return {
    ...e,
    json: (...args) => commitJson(e.dir, ...args),
    text: (...args) => run(e.dir, 'commit', ...args),
    unchanged: (fn) => {
      const before = snapshot();
      const result = fn();
      assert.deepStrictEqual(snapshot(), before, 'nothing must change');
      return result;
    },
    ready: (title, file) => {
      const code = e.task(title, [file]);
      e.status(code, 'ready');
      e.write(file, `${title}\n`);
      return code;
    },
    subject: () => e.git('log', '-1', '--format=%s').trim(),
  };
}

runScenarios('Commit JSON', {
  'a single commit returns the result and applies type and scope'() {
    const e = repo('single');
    const code = e.ready('login', 'b.txt');
    e.write('misc.txt', 'x\n');
    const args = [`--commit=${code}`, '--type=fix', '--scope=core'];
    const preview = e.unchanged(() => e.json(...args, '--dry-run'));
    const subject = `fix(core): [${code}] login`;
    assert.deepStrictEqual([preview.ok, preview.mode, preview.dryRun, preview.committed], [true, 'single', true, []]);
    assert.strictEqual(preview.groups[0].message.header, subject);
    assert.deepStrictEqual(preview.groups[0].files.map((f) => f.file), ['b.txt']);
    const done = e.json(...args);
    assert.deepStrictEqual([done.ok, done.mode, done.dryRun, done.preservedFiles], [true, 'single', false, ['misc.txt']]);
    assert.deepStrictEqual(done.committed.map((c) => [c.code, c.header]), [[code, subject]]);
    assert.ok(e.git('rev-parse', 'HEAD').startsWith(done.committed[0].sha));
    assert.strictEqual(e.subject(), subject);
    assert.strictEqual(e.state(code).status, 'done');
  },

  '--json without a target commits every ready task like acm commit'() {
    const e = repo('all');
    const codes = [e.ready('first', 'a.txt'), e.ready('second', 'b.txt')];
    const open = e.task('open', ['c.txt']);
    e.write('c.txt', 'open\n');
    const preview = e.unchanged(() => e.json('--dry-run'));
    assert.deepStrictEqual([preview.mode, preview.groups.map((g) => g.code).sort(), preview.preservedFiles], ['all', [...codes].sort(), ['c.txt']]);
    const done = e.json();
    assert.deepStrictEqual([done.ok, done.mode, done.committed.map((c) => c.code).sort()], [true, 'all', [...codes].sort()]);
    assert.deepStrictEqual([...codes, open].map((c) => e.state(c).status), ['done', 'done', 'in_progress']);
  },

  'refusals match the plain output and change nothing'() {
    const e = repo('refused');
    e.write('misc.txt', 'x\n');
    const empty = e.unchanged(() => e.json());
    assert.deepStrictEqual([empty.ok, empty.committed], [false, []]);
    assert.strictEqual(e.text().status, 1);
    const open = e.task('open', ['b.txt']);
    e.write('b.txt', 'open\n');
    for (const args of [[`--commit=${open}`], [`--commit=${open}`, '--dry-run'], ['--commit=TSK-ZZZZZZ'], ['--commit=TSK-ZZZZZZ', '--dry-run'],
      ['--commit='], ['--commit=99'], [`--commit=${open}`, '--with=none'], [`--commit=${open}`, '--with=none', '--dry-run'], ['--all', '--dry-run']]) {
      const { error } = e.unchanged(() => e.json(...args));
      const plain = e.unchanged(() => e.text(...args));
      assert.strictEqual(plain.status, 1, args.join(' '));
      if (args[0] === `--commit=${open}` && !args.includes('--with=none')) assert.match(error, /only \[Ready\] tasks can be committed/);
    }
  },

  'invalid arguments never fall back to committing everything'() {
    const e = repo('args');
    const code = e.ready('login', 'b.txt');
    for (const [reason, ...args] of [
      [/does not accept this argument: TSK/, code], [/does not accept this argument: --commit$/, '--commit'],
      [/does not accept this argument: --commit$/, '--commit', code], [/does not accept this argument: --dryrun/, '--dryrun'],
      [/does not accept this argument: --compact/, '--compact'], [/work only with --commit/, '--type=fix'],
      [/work only with --commit/, '--approve=abc'], [/Unsupported commit type/, `--commit=${code}`, '--type=fxi'],
      [/does not create a commit/, `--commit=${code}`, '--with=none', '--type=fix'],
    ]) assert.match(e.unchanged(() => e.json(...args)).error, reason, args.join(' '));
    assert.match(e.unchanged(() => e.json('--bogus', '--lang=ko')).error, /쓸 수 없는 인자/);
  },

  'a held shared file returns the code needed to approve it'() {
    const e = repo('held');
    const [a, b] = [e.task('first'), e.task('second')];
    e.link(a);
    e.edit(a, 1, 'A');
    e.link(b);
    e.edit(b, 1, 'AB');
    for (const c of [a, b]) e.status(c, 'ready');
    const args = [`--commit=${a}`, `--with=${b}`];
    const held = e.unchanged(() => e.json(...args));
    const [, approval] = /--approve=([0-9a-f]{12})/.exec(held.error) || [];
    assert.ok(approval, held.error);
    const done = e.json(...args, `--approve=${approval}`);
    assert.deepStrictEqual([done.ok, done.committed.length, [...done.committed[0].codes].sort()], [true, 1, [a, b].sort()]);
  },

  'nothing to commit and a non-Git folder are successful skips'() {
    const e = repo('skip');
    for (const args of [[], ['--dry-run']]) {
      const clean = e.json(...args);
      assert.deepStrictEqual([clean.ok, clean.skipped, clean.committed], [true, 'clean_working_tree', []]);
    }
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-commit-json-plain-'));
    try {
      const skipped = commitJson(plain);
      assert.deepStrictEqual([skipped.ok, skipped.skipped], [true, 'non_git']);
      assert.strictEqual(run(plain, 'commit').status, 0);
    } finally {
      fs.rmSync(plain, { recursive: true, force: true });
    }
  },

  'status does not point SQLite users to task.md or missing scripts'() {
    const e = repo('status');
    e.write('misc.txt', 'x\n');
    for (const [lang, title] of [['en', /not registered to a task/], ['ko', /태스크에 등록되지 않은/]]) {
      const { status, stdout } = run(e.dir, 'status', `--lang=${lang}`);
      assert.strictEqual(status, 0);
      assert.match(stdout, title);
      assert.match(stdout, /acm commit --commit=/);
      assert.doesNotMatch(stdout, /task\.md|runtime\/group-status/);
    }
  },

  'audit-push says so when there is no remote to compare with'() {
    const e = repo('audit');
    const audit = (lang) => run(e.dir, 'audit-push', `--lang=${lang}`);
    for (const [lang, notice, synced] of [['en', /no remote branch to compare/, /up to date|Safe to push/], ['ko', /비교할 원격 브랜치가 없어/, /최신 동기화|안심하고/]]) {
      const { status, stdout } = audit(lang);
      assert.strictEqual(status, 0);
      assert.match(stdout, notice);
      assert.doesNotMatch(stdout, synced);
    }
    // 원격이 없어도 스테이징된 파일은 검사한다.
    e.write('debug.log', 'x\n');
    e.git('add', '-f', 'debug.log');
    assert.strictEqual(audit('en').status, 1);
    e.git('rm', '-q', '--cached', 'debug.log');
    fs.rmSync(path.join(e.dir, 'debug.log'));
    // 원격 추적 브랜치가 있으면 기존 문구를 유지한다.
    e.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    assert.match(audit('en').stdout, /against origin\/main[\s\S]*already up to date[\s\S]*Safe to push/);
  },
});
