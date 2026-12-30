/**
 * tests/commit-completion-failure.test.cjs
 *
 * 커밋은 만들어졌지만 태스크를 완료로 기록하지 못한 경우의 회귀 테스트(TSK-WB7G0E).
 * DB 트리거로 완료 전환만 실패시켜 단건·일괄·묶음 커밋, 재실행, status, MCP, 뷰어의 알림과 복구를 확인한다.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { base, setup, runScenarios } = require('./helpers/shared-file-repo.cjs');
const { runGroupStatusDirect } = require('./helpers/test-env.cjs');
const { getUnrecordedCommits, executeTaskCommit } = require('../scripts/acm/group-status.cjs');
const { commitViewerTask } = require('../scripts/acm/viewer/read-model.cjs');
const { structuredTaskErrorFields } = require('../scripts/acm/storage/task-hygiene.cjs');

const CLI = path.resolve(__dirname, '..', 'bin', 'agent-context-memory.js');

function repo(name) {
  const e = setup('completion-' + name);
  const sql = (text) => e.withStore((s) => s.db.exec(text));
  const head = () => e.git('rev-parse', 'HEAD').trim();
  return {
    ...e,
    head,
    commits: () => Number(e.git('rev-list', '--count', 'HEAD')),
    ready: (title, file) => {
      const code = e.task(title, [file]);
      e.status(code, 'ready');
      e.write(file, `${title}\n`);
      return code;
    },
    breakDone: (code = null) =>
      sql(`CREATE TRIGGER fail_done BEFORE UPDATE ON tasks WHEN NEW.status = 'done' AND OLD.status <> 'done'
        ${code ? `AND NEW.code = '${code}'` : ''} BEGIN SELECT RAISE(ABORT, 'injected failure'); END;`),
    repairDb: () => sql('DROP TRIGGER fail_done'),
    engine: (...args) => runGroupStatusDirect(args, e.dir),
    cli: (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: e.dir, encoding: 'utf-8' }),
    found: () => getUnrecordedCommits(e.dir, { lang: 'en' }).map((f) => [f.code, f.commitSha]),
  };
}

const recovery = (code, sha) => `acm task complete ${code} --sha=${sha}`;

runScenarios('Commit Completion Failure', {
  'single commit reports the failure and can be recovered'() {
    const e = repo('single');
    const code = e.ready('fix login', 'b.txt');
    const before = e.commits();
    e.breakDone();

    const run = e.cli('commit', `--commit=${code}`);
    const sha = e.head();
    assert.strictEqual(run.status, 1, run.stdout + run.stderr);
    assert.ok(run.stderr.includes('injected failure') && run.stderr.includes(recovery(code, sha)), run.stderr);
    assert.strictEqual(e.commits(), before + 1, 'the commit must be kept');
    assert.deepStrictEqual(e.state(code), { status: 'ready', sha: null });

    for (const args of [[`--commit=${code}`], ['--all']]) {
      const again = e.engine(...args);
      assert.strictEqual(again.status, 1, `${args}: a rerun must not look successful`);
      assert.ok(again.stderr.includes(recovery(code, sha)), again.stderr);
    }
    assert.strictEqual(e.commits(), before + 1, 'a rerun must not commit again');

    for (const args of [[], ['--compact']]) {
      const status = e.engine('--dry-run', ...args);
      assert.strictEqual(status.status, 0);
      assert.ok(status.stdout.includes(recovery(code, sha)), status.stdout);
    }

    e.repairDb();
    assert.deepStrictEqual(e.found(), [[code, sha]]);
    const fixed = e.cli('task', 'complete', code, `--sha=${sha}`);
    assert.strictEqual(fixed.status, 0, fixed.stderr);
    assert.deepStrictEqual(e.state(code), { status: 'done', sha });
    assert.deepStrictEqual(e.found(), []);
    assert.strictEqual(e.engine('--all').status, 0, 'nothing is left to report');
  },

  'successful commits stay unchanged'() {
    const e = repo('success');
    const code = e.ready('fix login', 'b.txt');
    const run = e.engine(`--commit=${code}`);
    assert.strictEqual(run.status, 0, run.stderr);
    assert.ok(!/Not Recorded|task complete/.test(run.stdout + run.stderr), run.stdout + run.stderr);
    assert.deepStrictEqual(e.state(code), { status: 'done', sha: e.head() });
  },

  'batch commit stops and excludes the committed task from the retry'() {
    const e = repo('batch');
    const codes = ['one', 'two', 'three'].map((n) => e.ready(`task ${n}`, `${n}.txt`));
    const before = e.commits();
    e.breakDone();
    const result = executeTaskCommit(e.dir, { mode: 'all', lang: 'en' });
    const [first] = result.committed;
    const rest = codes.filter((c) => c !== first.code);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.code, 'TASK_COMPLETION_FAILED');
    assert.strictEqual(result.committed.length, 1);
    assert.deepStrictEqual(result.unrecorded.map((u) => [u.code, u.sha]), [[first.code, e.head()]]);
    assert.deepStrictEqual(result.pending.map((p) => p.code).sort(), [...rest].sort());
    assert.deepStrictEqual([...result.retry.codes].sort(), [...rest].sort());
    assert.ok(result.error.includes(recovery(first.code, e.head())), result.error);
    assert.strictEqual(e.commits(), before + 1);

    const cli = e.engine('--all');
    assert.strictEqual(cli.status, 1);
    assert.ok(/could not be recorded as done \(step 1 of 2\)/.test(cli.stderr), cli.stderr);
    assert.strictEqual(e.commits(), before + 2, 'the committed task must not be committed again');

    e.repairDb();
    for (const [code, sha] of e.found()) assert.strictEqual(e.cli('task', 'complete', code, `--sha=${sha}`).status, 0);
    assert.strictEqual(e.engine('--all').status, 0);
    assert.strictEqual(e.commits(), before + 3);
    assert.ok(codes.every((c) => e.state(c).status === 'done'));
  },

  'bundled commit records the other members'() {
    const e = repo('bundle');
    const [a, b] = ['first', 'second'].map((t) => e.task(t));
    e.link(a, 's1');
    e.edit('s1', 2, 'first');
    e.link(b, 's2');
    e.edit('s2', 2, 'second');
    [a, b].forEach((c) => e.status(c, 'ready'));
    const { approval } = e.refused(a, /./, { withCode: b });
    assert.ok(approval, 'the overlap must be approvable');
    e.breakDone(b);
    const result = e.commit(a, { withCode: b, approve: approval });
    assert.strictEqual(result.ok, false);
    assert.deepStrictEqual(result.unrecorded.map((u) => u.code), [b]);
    assert.deepStrictEqual(e.state(a), { status: 'done', sha: e.head() });
    e.repairDb();
    assert.deepStrictEqual(e.found(), [[b, e.head()]], 'the bundle subject carries every task code');
  },

  'viewer and API report the failure with the recovery command'() {
    const e = repo('viewer');
    const code = e.ready('fix login', 'b.txt');
    e.breakDone();
    let error = null;
    try {
      commitViewerTask(e.dir, { idOrCode: code, confirm: true }, { lang: 'en' });
    } catch (err) {
      error = err;
    }
    assert.ok(error, 'the viewer must not report success');
    const body = structuredTaskErrorFields(error);
    assert.strictEqual(body.code, 'TASK_COMPLETION_FAILED');
    assert.deepStrictEqual(body.unrecorded.map((u) => [u.code, u.sha]), [[code, e.head()]]);
    assert.strictEqual(body.committed.length, 1);
    assert.ok(error.message.includes(recovery(code, e.head())));
  },

  'acm_status lists unrecorded commits only when found'() {
    const e = repo('mcp');
    const code = e.ready('fix login', 'b.txt');
    const status = () => {
      const input = [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'acm_status', arguments: { rootDir: e.dir } } },
      ].map((m) => JSON.stringify(m)).join('\n') + '\n';
      const out = spawnSync(process.execPath, [CLI, 'mcp'], { cwd: e.dir, encoding: 'utf-8', input }).stdout;
      const reply = out.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.id === 2);
      return JSON.parse(reply.result.content[0].text);
    };
    assert.ok(!('unrecordedCommits' in status()));
    e.breakDone();
    assert.strictEqual(e.engine(`--commit=${code}`).status, 1);
    assert.deepStrictEqual(status().unrecordedCommits.map((u) => [u.code, u.commitSha]), [[code, e.head()]]);
  },

  'earlier commits of a task are not mistaken for unrecorded ones'() {
    const e = repo('earlier');
    const old = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const manual = (subject, date) => {
      const res = spawnSync('git', ['commit', '-qam', subject], {
        cwd: e.dir,
        env: { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date },
      });
      assert.strictEqual(res.status, 0);
    };
    // 일부만 먼저 커밋했고 남은 변경이 있다.
    const partial = e.ready('partial', 'b.txt');
    manual(`feat: [${partial}] part 1`, old);
    e.write('b.txt', base + 'part 2\n');
    assert.deepStrictEqual(e.found(), []);
    // 남은 변경까지 커밋하면 기록이 필요한 상태다.
    manual(`feat: [${partial}] part 2`, new Date(Date.now() + 1000).toISOString());
    assert.deepStrictEqual(e.found(), [[partial, e.head()]]);
    e.withStore((s) => s.completeTask(partial, e.head()));

    // 완료했다가 재개해 다시 ready로 바꾼 태스크. 저장된 SHA의 커밋은 이미 기록된 것이다.
    e.status(partial, 'in_progress');
    e.status(partial, 'ready');
    assert.strictEqual(e.state(partial).status, 'ready');
    assert.deepStrictEqual(e.found(), []);

    // 진행 중인 태스크와 코드가 비슷할 뿐인 커밋은 대상이 아니다.
    const open = e.task('open', ['a.txt']);
    e.write('a.txt', 'open\n');
    manual(`feat: [${open}] wip`, new Date(Date.now() + 2000).toISOString());
    assert.deepStrictEqual(e.found(), []);
    assert.ok(fs.existsSync(path.join(e.dir, '.agents')));
  },
});
