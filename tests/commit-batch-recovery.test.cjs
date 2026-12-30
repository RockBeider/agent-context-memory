/**
 * tests/commit-batch-recovery.test.cjs
 *
 * 일괄 커밋 사전 검사와 실패 시 인덱스 보존 회귀 스위트(TSK-TTF6ZM).
 * - 사전 검사 실패: 첫 커밋 전에 전체 후보의 충돌 마커를 임시 인덱스에서 검사한다. 두 번째 후보에 충돌 마커가 있으면
 *   아무것도 커밋하지 않고 HEAD·인덱스·저장 상태를 그대로 둔다(CLI --all, 미리보기, API, 뷰어, MCP 앱, HTTP).
 * - 실행 중 실패: pre-commit 훅이 두 번째 작업을 거부하면 첫 작업의 커밋은 남기고, 실패 작업의 대상 경로만
 *   커밋 직전 인덱스 상태(부분 스테이징·삭제·새 파일 포함)로 되돌리며, 무관한 스테이징과 미처리 작업은 그대로 둔다.
 *   성공 SHA, 실패 작업·원인·인덱스 상태, 미처리 작업, 재시도 범위를 CLI·API·뷰어·MCP 앱·HTTP에 전달한다.
 *   원인을 해결하고 다시 실행하면 남은 작업이 커밋된다.
 * - 단건 커밋도 실행 중 실패하면 인덱스를 되돌린다.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const assert = require('assert');

const { initGitRepoFast, runGitFast, runGroupStatusDirect } = require('./helpers/test-env.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { previewTaskCommit, executeTaskCommit } = require('../scripts/acm/group-status.cjs');
const { commitViewerTask, previewViewerTaskCommit } = require('../scripts/acm/viewer/read-model.cjs');
const { startViewerServer } = require('../scripts/acm/ui-viewer.cjs');
const mcp = require('../scripts/acm/mcp-server.cjs');

console.log('=== Starting Commit Batch Recovery Tests ===');

const tempDirs = [];
let rpcId = 1;

function makeRepo(prefix, provider = 'sqlite') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `acm-batch-recovery-${prefix}-`));
  tempDirs.push(dir);
  initGitRepoFast(dir, { branch: 'main' });
  fs.writeFileSync(path.join(dir, '.gitignore'), '.agents/\n');
  for (const file of ['a.txt', 'b.txt', 'c.txt', 'old.txt']) {
    fs.writeFileSync(path.join(dir, file), `${file} v0\n`);
  }
  runGitFast(dir, ['add', '.']);
  runGitFast(dir, ['commit', '-q', '-m', 'chore: init']);
  saveConfig(dir, {
    storage: provider === 'sqlite' ? { provider: 'sqlite', markdownProjection: false } : { provider },
    language: 'en',
  });
  return dir;
}

function withStore(dir, fn) {
  const store = createMemoryStore(dir, { lang: 'en', skipProjection: true });
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

function addReady(dir, title, targets, code = undefined) {
  return withStore(dir, (s) =>
    s.upsertTask({
      ...(code ? { code } : {}),
      title,
      status: 'ready',
      purpose: `${title} purpose`,
      results: targets.map((t) => `${t}: changed`),
      targets,
    })
  );
}

function writeFile(dir, file, content) {
  fs.writeFileSync(path.join(dir, file), content);
}

function taskState(dir, code) {
  return withStore(dir, (s) => {
    const task = s.getTask(code);
    return { status: task.status, commitSha: task.commitSha || null };
  });
}

function head(dir) {
  return runGitFast(dir, ['rev-parse', 'HEAD']);
}

function indexOf(dir, files) {
  return runGitFast(dir, ['ls-files', '-s', '--', ...files]);
}

function snapshot(dir, codes) {
  return {
    head: head(dir),
    index: runGitFast(dir, ['ls-files', '-s']),
    tasks: codes.map((code) => ({ code, ...taskState(dir, code) })),
  };
}

function assertUnchanged(dir, before, label) {
  const codes = before.tasks.map((t) => t.code);
  assert.deepStrictEqual(snapshot(dir, codes), before, `${label}: HEAD/index/stored state must stay unchanged`);
}

function commitPaths(dir, sha) {
  return runGitFast(dir, ['show', '--name-status', '--pretty=format:', sha])
    .split('\n')
    .map((l) => l.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .sort();
}

/** 스테이징된 경로에 b.txt가 있으면 커밋을 거부하는 pre-commit 훅. */
function installRejectingHook(dir) {
  const hookPath = path.join(dir, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(
    hookPath,
    '#!/bin/sh\nif git diff --cached --name-only | grep -q "^b.txt$"; then\n  echo "pre-commit: b.txt is not allowed" >&2\n  exit 1\nfi\nexit 0\n'
  );
  fs.chmodSync(hookPath, 0o755);
  return hookPath;
}

function expectThrow(fn, label) {
  let caught = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `${label}: expected an error`);
  return caught;
}

async function callViewerData(dir, action, payload) {
  const ctx = mcp.createToolContext({ rootDir: dir });
  const resp = await mcp.handleJsonRpcMessage(
    {
      jsonrpc: '2.0',
      id: rpcId++,
      method: 'tools/call',
      params: { name: 'acm_viewer_data', arguments: { action, payload, rootDir: dir } },
    },
    ctx
  );
  const result = resp.result;
  return { isError: Boolean(result.isError), body: JSON.parse(result.content[0].text) };
}

function postJson(srv, route, body) {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const url = new URL(`${srv.url}${route}`);
    const req = http.request(
      {
        // 동기 Git 실행으로 이벤트 루프가 오래 멈추면 재사용하려던 유휴 연결이 끊겨 ECONNRESET이 난다.
        agent: false,
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          'X-ACM-Token': srv.sessionToken,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          resolve({ status: res.statusCode, json: JSON.parse(text) });
        });
      }
    );
    req.on('error', reject);
    req.end(payload);
  });
}

/**
 * 실행 중 실패 시나리오: A(a.txt) → B(b.txt 부분 스테이징, old.txt 삭제, b-new.txt 새 파일) → C(c.txt).
 * 무관한 u.txt가 스테이징되어 있고, pre-commit 훅이 b.txt를 거부한다.
 */
function setupRuntimeFailure(prefix, provider = 'sqlite', codes = []) {
  const dir = makeRepo(prefix, provider);
  const A = addReady(dir, 'Task A', ['a.txt'], codes[0]);
  const B = addReady(dir, 'Task B', ['b.txt', 'old.txt', 'b-new.txt'], codes[1]);
  const C = addReady(dir, 'Task C', ['c.txt'], codes[2]);
  writeFile(dir, 'a.txt', 'a v1\n');
  // 부분 스테이징: 인덱스에는 v1, 작업 트리에는 v2
  writeFile(dir, 'b.txt', 'b v1 staged\n');
  runGitFast(dir, ['add', 'b.txt']);
  writeFile(dir, 'b.txt', 'b v2 working tree\n');
  fs.unlinkSync(path.join(dir, 'old.txt'));
  writeFile(dir, 'b-new.txt', 'brand new\n');
  writeFile(dir, 'c.txt', 'c v1\n');
  writeFile(dir, 'u.txt', 'unrelated staged\n');
  runGitFast(dir, ['add', 'u.txt']);
  installRejectingHook(dir);
  const initHead = head(dir);
  const trackedIndex = indexOf(dir, ['b.txt', 'old.txt', 'b-new.txt', 'c.txt', 'u.txt']);
  return { dir, A, B, C, initHead, trackedIndex };
}

/** 실행 중 실패 뒤의 공통 상태: A만 커밋·완료, B·C는 ready, B·C·무관한 경로의 인덱스는 실행 전과 같다. */
function assertRuntimeFailureState(ctx, label, { aCommitted = true } = {}) {
  const { dir, A, B, C, initHead, trackedIndex } = ctx;
  assert.strictEqual(
    indexOf(dir, ['b.txt', 'old.txt', 'b-new.txt', 'c.txt', 'u.txt']),
    trackedIndex,
    `${label}: staging of the failed task (partial staging, deletion, new file), pending task and unrelated path must be restored`
  );
  assert.strictEqual(taskState(dir, B.code).status, 'ready', `${label}: failed task stays ready`);
  assert.strictEqual(taskState(dir, C.code).status, 'ready', `${label}: pending task stays ready`);
  if (aCommitted) {
    const aState = taskState(dir, A.code);
    assert.strictEqual(aState.status, 'done', `${label}: first task committed`);
    assert.strictEqual(aState.commitSha, head(dir), `${label}: HEAD is the first task's commit`);
    assert.strictEqual(runGitFast(dir, ['rev-parse', 'HEAD^']), initHead, `${label}: exactly one new commit`);
    assert.deepStrictEqual(commitPaths(dir, 'HEAD'), ['M a.txt'], `${label}: first commit holds only a.txt`);
  }
  assert.ok(
    !fs.existsSync(path.join(dir, '.git', 'temp-acm-precheck-index')),
    `${label}: pre-check temp index must be removed`
  );
}

function assertBatchIncompleteBody(body, ctx, label) {
  const { A, B, C } = ctx;
  assert.strictEqual(body.code, 'COMMIT_BATCH_INCOMPLETE', `${label}: code`);
  assert.deepStrictEqual(
    body.committed.map((c) => c.code),
    [A.code],
    `${label}: committed list`
  );
  assert.ok(/^[0-9a-f]{7}$/.test(body.committed[0].sha), `${label}: committed SHA`);
  assert.strictEqual(body.failed.code, B.code, `${label}: failed task`);
  assert.strictEqual(body.failed.reason, 'COMMIT_GIT_FAILED', `${label}: failed reason`);
  assert.strictEqual(body.failed.indexState, 'restored', `${label}: index restored`);
  assert.deepStrictEqual(
    body.pending.map((p) => p.code),
    [C.code],
    `${label}: pending list`
  );
  assert.deepStrictEqual(body.retry, { mode: 'all', codes: [B.code, C.code] }, `${label}: retry scope`);
  assert.ok(/pre-commit: b\.txt is not allowed/.test(body.error || body.failed.message || ''), `${label}: hook output`);
}

async function run() {
  for (const scenario of ['missing', 'linked', 'new', 'bundle', 'single', 'batch', 'overlap']) {
    const dir = makeRepo('partial-' + scenario);
    const write = data => fs.writeFileSync(path.join(dir, 'a.txt'), data);
    const git = (...args) => require('child_process').execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).replace(/\r\n/g, '\n');
    const base = 'a\n2\n3\n4\n5\n6\n7\n';
    write(base);
    git('add', 'a.txt');
    git('commit', '-qm', '기준');
    const add = title => withStore(dir, s => s.upsertTask({ title, status: 'in_progress', targets: ['a.txt'],
      purpose: title, results: [title] }));
    const a = add('첫 구간'), b = add('마지막 구간');
    const ready = t => withStore(dir, s => s.upsertTask({ code: t.code, status: 'ready' }));
    const hook = (t, edit = false) => assert.ok(require('../scripts/acm/session-hook.cjs').report('claude-code', {
      session_id: t.code, hook_event_name: 'PostToolUse', cwd: dir, tool_name: edit ? 'Edit' : 'Bash',
      tool_input: edit ? { file_path: 'a.txt' } : { command: 'acm task update ' + t.code + ' --status=in_progress' },
    }, dir));
    if (['missing', 'linked', 'new', 'bundle'].includes(scenario)) {
      const file = scenario === 'new' ? 'new.cjs' : scenario === 'bundle' ? 'scripts/acm/viewer/ui-bundle.cjs' : 'a.txt';
      if (scenario === 'linked') hook(a);
      for (const task of [a, b]) withStore(dir, s => s.upsertTask({ code: task.code, targets: [file], status: 'ready' }));
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), "require('./session-archive.cjs')\n");
      const before = git('rev-parse', 'HEAD');
      const preview = previewTaskCommit(dir, { mode: 'all' });
      const result = executeTaskCommit(dir, { mode: 'all' });
      assert.equal(preview.canCommit, false, JSON.stringify({ preview, result }));
      assert.ok(preview.precheckBlocked.some(item => item.message.includes(file)));
      assert.deepEqual(result.committed, []);
      if (scenario === 'missing') {
        assert.match(runGroupStatusDirect(['--compact'], dir).stderr, /a\.txt/);
        assert.equal(previewViewerTaskCommit(dir, { mode: 'all' }).canCommit, false);
        assert.equal(runGroupStatusDirect(['--all'], dir).status, 1);
        assert.equal((await callViewerData(dir, 'task_commit_preview', { mode: 'all' })).body.canCommit, false);
        assert.equal((await callViewerData(dir, 'task_commit', { mode: 'all', confirm: true })).body.code, 'COMMIT_PRECHECK_FAILED');
        assert.equal(expectThrow(() => commitViewerTask(dir, { mode: 'all', confirm: true }), 'viewer').code, 'COMMIT_PRECHECK_FAILED');
      }
      assert.equal(git('rev-parse', 'HEAD'), before);
      continue;
    }
    hook(a);
    if (scenario === 'batch') hook(b);
    const first = base.replace('a', scenario === 'batch' ? 'A\nextra' : 'A');
    write(first);
    hook(a, true);
    if (scenario !== 'batch') hook(b);
    const registration = "require('./session-archive.cjs')";
    const both = scenario === 'overlap' ? first.replace('A', 'B') : first.replace('7', scenario === 'batch' ? registration : 'B');
    write(both);
    hook(b, true);
    ready(a);
    if (scenario !== 'single') {
      ready(b);
      if (scenario === 'batch') {
        fs.writeFileSync(path.join(dir, 'session-archive.cjs'), 'module.exports = {};\n');
        withStore(dir, s => s.upsertTask({ code: b.code, targets: ['a.txt', 'session-archive.cjs'] }));
      }
      const preview = previewTaskCommit(dir, { mode: 'all' });
      const result = executeTaskCommit(dir, { mode: 'all' });
      if (scenario === 'overlap') {
        assert.equal(preview.canCommit, false);
        assert.equal(result.ok, false);
        assert.equal(git('show', 'HEAD:a.txt'), base);
      } else {
        assert.ok(preview.canCommit, JSON.stringify(preview));
        assert.ok(result.ok, JSON.stringify(result));
        assert.equal(result.committed.length, 2);
        assert.notEqual(result.committed[0].sha, result.committed[1].sha);
        const initial = result.committed[0];
        assert.equal(git('show', initial.sha + ':a.txt'), initial.code === a.code ? first : base.replace('7', registration));
        for (const { sha, code } of result.committed) {
          const files = git('diff', '--name-only', sha + '^', sha).trim().split('\n');
          assert.deepEqual(files, code === b.code ? ['a.txt', 'session-archive.cjs'] : ['a.txt']);
          assert.equal(git('show', sha + ':a.txt').includes(registration), !!git('ls-tree', sha, 'session-archive.cjs'));
        }
        assert.equal(git('show', 'HEAD:a.txt'), both);
        assert.equal(git('show', ':a.txt'), both);
        assert.equal(git('status', '--porcelain'), '');
      }
      continue;
    }
    const staged = base.replace('4', 'S');
    write(staged);
    git('add', 'a.txt');
    write(both.replace('A', 'unknown'));
    const single = { mode: 'single', idOrCode: a.code };
    assert.equal(previewTaskCommit(dir, single).canCommit, false);
    assert.equal(executeTaskCommit(dir, single).ok, false);
    assert.equal(git('show', ':a.txt'), staged);
    write(Buffer.from([0, 1, 2, 3]));
    assert.equal(previewTaskCommit(dir, { mode: 'all' }).canCommit, false);
    write(both.replace('4', 'unstaged'));
    assert.equal(previewTaskCommit(dir, single).canCommit, false);
    write(both);
    const preview = previewTaskCommit(dir, single);
    assert.ok(preview.canCommit, JSON.stringify(preview));
    assert.equal(preview.files[0].ranges.length, 1);
    const reject = path.join(dir, '.git', 'hooks', 'pre-commit');
    fs.writeFileSync(reject, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    assert.equal(executeTaskCommit(dir, single).ok, false);
    assert.equal(git('show', 'HEAD:a.txt'), base);
    assert.equal(git('show', ':a.txt'), staged);
    fs.unlinkSync(reject);
    const result = executeTaskCommit(dir, single);
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(git('show', 'HEAD:a.txt'), first);
    assert.equal(git('show', ':a.txt'), staged.replace('a', 'A'));
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), both);
    ready(b);
    const second = executeTaskCommit(dir, { mode: 'all' });
    assert.ok(second.ok, JSON.stringify(second));
    assert.notEqual(second.committed[0].sha, result.committed[0].sha);
    assert.equal(git('show', 'HEAD:a.txt'), both);
    assert.equal(git('show', ':a.txt'), both.replace('4', 'S'));
  }
  // ---------------------------------------------------------------------------
  // 0. 공유 경로 귀속: 확정 구간만 해당 SHA에 넣고, 나머지는 경로와 사유를 표시하며 보류한다.
  // ---------------------------------------------------------------------------
  {
    const base = 'a\n2\n3\n4\n5\n6\n7\n8\n9\n';
    const setup = (name, provider) => {
      const dir = makeRepo('shared-' + name, provider);
      const git = (...args) => require('child_process').execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).replace(/\r\n/g, '\n');
      writeFile(dir, 'a.txt', base);
      git('add', 'a.txt');
      git('commit', '-qm', '기준');
      const task = (title, targets = ['a.txt']) => withStore(dir, s => s.upsertTask({
        title, status: 'in_progress', targets, purpose: title, results: [targets[0] + ': ' + title] }));
      const status = (t, value) => withStore(dir, s => s.upsertTask({ code: t.code, status: value }));
      const hook = (t, file, session = t.code, structuredPatch) => assert.ok(require('../scripts/acm/session-hook.cjs').report('claude-code', {
        session_id: session, hook_event_name: 'PostToolUse', cwd: dir, tool_name: file ? 'Edit' : 'Bash',
        tool_input: file ? { file_path: file } : { command: 'acm task update ' + t.code + ' --status=in_progress' },
        tool_response: { structuredPatch },
      }, dir));
      const edit = (t, text) => { writeFile(dir, 'a.txt', text); hook(t, 'a.txt'); };
      return { dir, git, task, status, hook, edit };
    };
    const assertHeld = ({ dir, git }, reason, files = ['a.txt']) => {
      writeFile(dir, 'u.txt', 'staged\n');
      git('add', 'u.txt');
      const state = () => [git('rev-parse', 'HEAD'), git('ls-files', '-s'), git('status', '--porcelain'), git('diff')];
      const before = state();
      const preview = previewTaskCommit(dir, { mode: 'all', lang: 'en' });
      const result = executeTaskCommit(dir, { mode: 'all', lang: 'en' });
      assert.equal(preview.canCommit, false, JSON.stringify(preview));
      assert.equal(result.code, 'COMMIT_PRECHECK_FAILED');
      assert.deepEqual(result.blocked, preview.precheckBlocked, '미리보기와 실행의 보류 사유가 같아야 한다');
      assert.deepEqual(result.blocked[0].files, files);
      for (const file of files) assert.ok(result.blocked[0].message.includes(file + ': '), result.blocked[0].message);
      assert.match(result.blocked[0].message, reason);
      assert.deepEqual(state(), before);
    };

    for (const evidence of [false, true]) {
      const e = setup('paused-' + evidence);
      const a = e.task('ready'), b = e.task('paused');
      if (evidence) e.hook(b);
      const text = base.replace('9', 'B');
      if (evidence) e.edit(b, text);
      writeFile(e.dir, 'a.txt', text.replace('a', 'A'));
      e.status(a, 'ready');
      e.status(b, 'paused');
      assertHeld(e, /no confirmed change ranges/);
      // Targets에서 빠져도 다른 작업의 변경 기록이 있으면 보류하고, 기록이 없으면 한 작업으로 커밋한다.
      withStore(e.dir, s => s.upsertTask({ code: b.code, targets: ['b.txt'] }));
      if (evidence) assertHeld(e, /no confirmed change ranges/);
      else assert.ok(executeTaskCommit(e.dir, { mode: 'all' }).ok);
    }
    {
      // 확정 근거가 있는 보류 작업의 구간은 커밋에서 빠지고 작업 트리에 남는다.
      const e = setup('paused-confirmed');
      const a = e.task('ready'), b = e.task('paused');
      e.hook(a);
      e.hook(b);
      const own = base.replace('a', 'A').replace('5', 'A5');
      e.edit(a, base.replace('a', 'A'));
      e.edit(a, own);
      const both = own.replace('9', 'B');
      e.edit(b, both);
      e.status(a, 'ready');
      e.status(b, 'paused');
      const result = executeTaskCommit(e.dir, { mode: 'all' });
      assert.ok(result.ok, JSON.stringify(result));
      assert.equal(e.git('show', 'HEAD:a.txt'), own);
      assert.equal(e.git('show', ':a.txt'), own);
      assert.equal(fs.readFileSync(path.join(e.dir, 'a.txt'), 'utf8'), both);
      assert.equal(taskState(e.dir, b.code).status, 'paused');
    }
    {
      // 같은 세션이 자기 확정 구간을 다시 고치면 최종 내용만 그 작업에 커밋하고 다른 작업의 구간은 남긴다.
      const line = (n, text) => source => source.split('\n').map((l, i) => (i === n - 1 ? text : l)).join('\n');
      const scenarios = {
        twice: [['a', 1, 'A'], ['a', 1, 'AA'], ['b', 9, 'B']],
        thrice: [['a', 1, 'A'], ['a', 1, 'AA'], ['a', 1, 'AAA'], ['b', 9, 'B']],
        between: [['a', 1, 'A'], ['b', 9, 'B'], ['a', 1, 'AA']],
        grown: [['a', 1, 'A'], ['a', 2, 'A2'], ['b', 9, 'B']],
      };
      for (const [name, steps] of Object.entries(scenarios)) {
        const e = setup('re-edit-' + name);
        const t = { a: e.task('첫 작업'), b: e.task('둘째 작업') };
        e.hook(t.a);
        e.hook(t.b);
        let own = base, both = base;
        for (const [who, n, text] of steps) {
          both = line(n, text)(both);
          if (who === 'a') own = line(n, text)(own);
          e.edit(t[who], both);
        }
        writeFile(e.dir, 'u.txt', 'staged\n');
        e.git('add', 'u.txt');
        e.status(t.a, 'ready');
        const result = executeTaskCommit(e.dir, { mode: 'all' });
        assert.ok(result.ok, name + ': ' + JSON.stringify(result));
        assert.equal(e.git('show', 'HEAD:a.txt'), own, name);
        assert.equal(fs.readFileSync(path.join(e.dir, 'a.txt'), 'utf8'), both, name);
        assert.equal(e.git('diff', '--cached', '--name-only').trim(), 'u.txt', name);
        e.status(t.b, 'ready');
        assert.ok(executeTaskCommit(e.dir, { mode: 'all' }).ok, name);
        assert.equal(e.git('show', 'HEAD:a.txt'), both, name);
      }
    }
    {
      // 다른 세션이나 셸이 끼어든 구간, 원래 값으로 되돌린 구간은 계속 보류한다.
      const scenarios = {
        intruded: [['a', 'A'], ['a', 'AA'], ['b', 'B']],
        shell: [['a', 'A'], ['a', 'AA'], ['shell', 'S'], ['a', 'AAA']],
        reverted: [['a', 'A'], ['a', 'a']],
      };
      for (const [name, steps] of Object.entries(scenarios)) {
        const e = setup('re-edit-' + name);
        const a = e.task('첫 작업'), b = e.task('둘째 작업');
        e.hook(a);
        e.hook(b);
        for (const [who, text] of steps) {
          writeFile(e.dir, 'a.txt', base.replace('a', text));
          e.hook(who === 'b' ? b : a, who === 'shell' ? undefined : 'a.txt');
        }
        e.edit(b, fs.readFileSync(path.join(e.dir, 'a.txt'), 'utf8').replace('9', 'B9'));
        e.status(a, 'ready');
        e.status(b, 'ready');
        assertHeld(e, { intruded: /overlaps a change from another session/, shell: /overlaps a change from another session/, reverted: /no confirmed change ranges/ }[name]);
      }
    }
    for (const crossed of [false, true]) {
      // 한 세션이 두 작업을 오가며 편집해도 구간별로 나누고, 다른 작업의 구간을 다시 고친 경우는 보류한다.
      const e = setup('switch-' + crossed);
      const a = e.task('첫 작업'), b = e.task('둘째 작업');
      const edit = (t, text, newStart, ...lines) => {
        writeFile(e.dir, 'a.txt', text);
        e.hook(t, 'a.txt', 'same', [{ newStart, lines }]);
      };
      e.hook(a, undefined, 'same');
      const multi = base.replace('a', 'A').replace('3', 'A3');
      edit(a, multi, 1, '-a', '+A', ' 2', '-3', '+A3', ' 4');
      e.hook(b, undefined, 'same');
      edit(b, multi.replace('9', 'B'), 8, ' 8', '-9', '+B');
      if (crossed) {
        edit(b, multi.replace('9', 'B').replace('A3', 'B3'), 2, ' 2', '-A3', '+B3', ' 4');
        e.status(a, 'ready');
        assertHeld(e, /one session edited this range for several tasks in turn/);
        continue;
      }
      e.hook(a, undefined, 'same');
      const own = multi.replace('A\n', 'AA\n');
      const both = own.replace('9', 'B');
      edit(a, both, 1, '-A', '+AA', ' 2');
      e.status(a, 'ready');
      const result = executeTaskCommit(e.dir, { mode: 'all' });
      assert.ok(result.ok, JSON.stringify(result));
      assert.equal(e.git('show', 'HEAD:a.txt'), own);
      assert.equal(fs.readFileSync(path.join(e.dir, 'a.txt'), 'utf8'), both);
      e.status(b, 'ready');
      assert.ok(executeTaskCommit(e.dir, { mode: 'all' }).ok);
      assert.equal(e.git('show', 'HEAD:a.txt'), both);
    }
    {
      const e = setup('todo');
      const a = e.task('ready');
      const b = e.task('예정');
      e.status(b, 'todo');
      writeFile(e.dir, 'a.txt', base.replace('a', 'A'));
      e.status(a, 'ready');
      assert.ok(executeTaskCommit(e.dir, { mode: 'all' }).ok, '기록이 없는 todo의 예정 경로는 커밋을 막지 않는다');
    }
    {
      const e = setup('directory');
      fs.mkdirSync(path.join(e.dir, 'src'));
      writeFile(e.dir, 'src/x.txt', 'x\n');
      writeFile(e.dir, 'src/y.txt', 'y\n');
      e.git('add', 'src');
      e.git('commit', '-qm', 'src');
      const a = e.task('디렉터리', ['src/']), b = e.task('파일', ['src/x.txt', 'src/y.txt']);
      writeFile(e.dir, 'src/x.txt', 'X\n');
      writeFile(e.dir, 'src/y.txt', 'Y\n');
      e.status(a, 'ready');
      e.status(b, 'ready');
      assertHeld(e, /no confirmed change ranges/, ['src/x.txt', 'src/y.txt']);
    }
    {
      const e = setup('markdown', 'markdown');
      const a = e.task('첫 작업'), b = e.task('둘째 작업');
      writeFile(e.dir, 'a.txt', base.replace('a', 'A').replace('9', 'B'));
      e.status(a, 'ready');
      e.status(b, 'ready');
      assertHeld(e, /no confirmed change ranges/);
    }
    {
      // 미완료 작업의 기록이라도 그 내용이 이미 커밋됐으면 다른 작업의 커밋을 막지 않는다(TSK-YX86WE).
      const bundle = n => 'const BUNDLE = "' + String(n).repeat(200) + '";\n';
      const scenarios = {
        committed: [bundle(1)], // 기록된 내용이 그대로 커밋됨
        superseded: [bundle(1), bundle(2)], // 마지막 내용만 커밋됨
        crlf: [bundle(1).replace(/\n/g, '\r\n')],
        different: [bundle(1)], // 기록과 다른 내용이 커밋됨
        later: [bundle(1)], // 커밋된 뒤 같은 작업이 다시 수정함
      };
      for (const [name, texts] of Object.entries(scenarios)) {
        const e = setup('settled-' + name);
        const a = e.task('기록만 남은 작업', ['b.txt']), b = e.task('새 작업');
        const shell = text => {
          writeFile(e.dir, 'a.txt', text);
          assert.ok(require('../scripts/acm/session-hook.cjs').report('claude-code', {
            session_id: a.code, hook_event_name: 'PostToolUse', cwd: e.dir, tool_name: 'Bash', tool_input: { command: 'build' }, tool_response: {},
          }, e.dir));
        };
        e.hook(a);
        for (const text of texts) shell(text);
        if (name === 'crlf') e.git('config', 'core.autocrlf', 'true');
        if (name === 'different') writeFile(e.dir, 'a.txt', bundle(3));
        e.git('commit', '-qam', '다른 작업의 커밋');
        if (name === 'later') {
          e.hook(a);
          shell(bundle(4));
          shell(bundle(5));
        }
        const text = bundle(9);
        writeFile(e.dir, 'a.txt', text);
        e.status(b, 'ready');
        if (name === 'different' || name === 'later') {
          assertHeld(e, /a\.txt: /);
          continue;
        }
        const result = executeTaskCommit(e.dir, { mode: 'all' });
        assert.ok(result.ok, name + ': ' + JSON.stringify(result));
        assert.equal(e.git('show', 'HEAD:a.txt'), text, name);
        assert.equal(taskState(e.dir, a.code).status, 'in_progress');
      }
    }
    console.log('[PASS] shared paths are split only by confirmed ranges and otherwise held with every path and reason');
  }

  // ---------------------------------------------------------------------------
  // 1. 사전 검사 실패: 두 번째 후보의 충돌 마커 → 아무것도 커밋하지 않음
  // ---------------------------------------------------------------------------
  {
    const dir = makeRepo('precheck');
    const A = addReady(dir, 'Clean A', ['a.txt']);
    const B = addReady(dir, 'Conflicted B', ['b.txt']);
    writeFile(dir, 'a.txt', 'a v1\n');
    writeFile(dir, 'b.txt', '<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> other\n');
    writeFile(dir, 'u.txt', 'unrelated staged\n');
    runGitFast(dir, ['add', 'u.txt']);
    const before = snapshot(dir, [A.code, B.code]);

    const cli = runGroupStatusDirect(['--all'], dir);
    assert.strictEqual(cli.status, 1, cli.stdout + cli.stderr);
    assert.ok(cli.stderr.includes('pre-commit check failed'), cli.stderr);
    assert.ok(cli.stderr.includes(`${B.code}: unresolved conflict marker(s)`), cli.stderr);
    assert.ok(/b\.txt:1: leftover conflict marker/.test(cli.stderr), cli.stderr);
    assert.ok(!cli.stderr.includes(`${A.code}:`), 'clean task must not be reported');
    assert.ok(!cli.stdout.includes('[Executing Commit]'), 'no commit may start');
    assertUnchanged(dir, before, 'CLI --all precheck');

    const preview = previewTaskCommit(dir, { mode: 'all', lang: 'en' });
    assert.strictEqual(preview.canCommit, false);
    assert.strictEqual(preview.reason, 'precheck_failed');
    assert.deepStrictEqual(
      preview.precheckBlocked.map((b) => [b.code, b.reason]),
      [[B.code, 'COMMIT_CONFLICT_MARKERS']]
    );

    const api = executeTaskCommit(dir, { mode: 'all', lang: 'en' });
    assert.strictEqual(api.ok, false);
    assert.strictEqual(api.code, 'COMMIT_PRECHECK_FAILED');
    assert.deepStrictEqual(api.committed, []);
    assert.deepStrictEqual(api.blocked[0].files, ['b.txt']);
    assertUnchanged(dir, before, 'executeTaskCommit all precheck');

    const viewerErr = expectThrow(() => commitViewerTask(dir, { mode: 'all', confirm: true }, { lang: 'en' }), 'viewer');
    assert.strictEqual(viewerErr.code, 'COMMIT_PRECHECK_FAILED');
    assert.strictEqual(viewerErr.blocked[0].reason, 'COMMIT_CONFLICT_MARKERS');

    const app = await callViewerData(dir, 'task_commit', { mode: 'all', confirm: true });
    assert.strictEqual(app.isError, true);
    assert.strictEqual(app.body.code, 'COMMIT_PRECHECK_FAILED');
    assert.strictEqual(app.body.blocked[0].code, B.code);
    assertUnchanged(dir, before, 'viewer/MCP app precheck');
    assert.ok(!fs.existsSync(path.join(dir, '.git', 'temp-acm-precheck-index')), 'pre-check temp index removed');

    // 충돌을 해결하면 두 작업 모두 커밋된다.
    writeFile(dir, 'b.txt', 'resolved\n');
    const fixed = runGroupStatusDirect(['--all'], dir);
    assert.strictEqual(fixed.status, 0, fixed.stdout + fixed.stderr);
    assert.strictEqual(taskState(dir, A.code).status, 'done');
    assert.strictEqual(taskState(dir, B.code).status, 'done');
    assert.strictEqual(runGitFast(dir, ['diff', '--cached', '--name-only']), 'u.txt', 'unrelated staging kept');
    console.log('[PASS] batch pre-check blocks every path before the first commit when a later candidate has conflict markers');
  }

  // ---------------------------------------------------------------------------
  // 2. 실행 중 실패(pre-commit 훅): CLI --all
  // ---------------------------------------------------------------------------
  {
    const ctx = setupRuntimeFailure('runtime-cli');
    const { dir, A, B, C } = ctx;
    const cli = runGroupStatusDirect(['--all'], dir);
    assert.strictEqual(cli.status, 1, cli.stdout + cli.stderr);
    assert.ok(cli.stderr.includes('pre-commit: b.txt is not allowed'), cli.stderr);
    assert.ok(cli.stderr.includes('restored to its state before this commit'), cli.stderr);
    assert.ok(cli.stderr.includes(`The batch commit stopped at ${B.code} (step 2 of 3)`), cli.stderr);
    assert.ok(new RegExp(`- ${A.code} \\(SHA: [0-9a-f]{7}\\)`).test(cli.stderr), cli.stderr);
    assert.ok(cli.stderr.includes(`Failed: ${B.code} (COMMIT_GIT_FAILED)`), cli.stderr);
    assert.ok(cli.stderr.includes(`Not processed (1): ${C.code}`), cli.stderr);
    assert.ok(cli.stderr.includes(`(remaining: ${B.code}, ${C.code})`), cli.stderr);
    assertRuntimeFailureState(ctx, 'CLI --all runtime failure');

    // 원인(훅)을 해결하고 다시 실행하면 남은 작업이 작업 트리 내용으로 커밋된다.
    fs.unlinkSync(path.join(dir, '.git', 'hooks', 'pre-commit'));
    const retry = runGroupStatusDirect(['--all'], dir);
    assert.strictEqual(retry.status, 0, retry.stdout + retry.stderr);
    assert.strictEqual(taskState(dir, B.code).status, 'done');
    assert.strictEqual(taskState(dir, C.code).status, 'done');
    const bSha = taskState(dir, B.code).commitSha;
    assert.deepStrictEqual(commitPaths(dir, bSha), ['A b-new.txt', 'D old.txt', 'M b.txt']);
    assert.strictEqual(runGitFast(dir, ['show', `${bSha}:b.txt`]), 'b v2 working tree');
    assert.strictEqual(runGitFast(dir, ['diff', '--cached', '--name-only']), 'u.txt', 'unrelated staging kept');
    console.log('[PASS] CLI --all stops at a hook failure, restores the failed task staging and reports SHAs, failure, pending and retry scope');
  }

  // ---------------------------------------------------------------------------
  // 3. 실행 중 실패: API·뷰어·MCP 앱·HTTP가 같은 구조화 결과를 전달한다
  // ---------------------------------------------------------------------------
  {
    const apiCtx = setupRuntimeFailure('runtime-api');
    const api = executeTaskCommit(apiCtx.dir, { mode: 'all', lang: 'en' });
    assert.strictEqual(api.ok, false);
    assertBatchIncompleteBody(api, apiCtx, 'executeTaskCommit');
    assert.ok(api.error.includes('Not processed (1)'), api.error);
    assertRuntimeFailureState(apiCtx, 'executeTaskCommit');

    const viewerCtx = setupRuntimeFailure('runtime-viewer');
    const viewerErr = expectThrow(
      () => commitViewerTask(viewerCtx.dir, { mode: 'all', confirm: true }, { lang: 'en' }),
      'viewer runtime failure'
    );
    assert.strictEqual(viewerErr.statusCode, 400);
    assertBatchIncompleteBody({ ...viewerErr, error: viewerErr.message }, viewerCtx, 'commitViewerTask');
    assertRuntimeFailureState(viewerCtx, 'commitViewerTask');

    const appCtx = setupRuntimeFailure('runtime-app');
    const app = await callViewerData(appCtx.dir, 'task_commit', { mode: 'all', confirm: true });
    assert.strictEqual(app.isError, true);
    assertBatchIncompleteBody(app.body, appCtx, 'MCP app');
    assertRuntimeFailureState(appCtx, 'MCP app');

    const httpCtx = setupRuntimeFailure('runtime-http');
    const srv = await startViewerServer(httpCtx.dir, { port: 0, lang: 'en' });
    try {
      const res = await postJson(srv, '/api/tasks/commit', { mode: 'all', confirm: true });
      assert.strictEqual(res.status, 400);
      assertBatchIncompleteBody(res.json, httpCtx, 'HTTP');
    } finally {
      await srv.close();
    }
    assertRuntimeFailureState(httpCtx, 'HTTP');
    console.log('[PASS] API, viewer, MCP app and HTTP report committed SHAs, failed and pending tasks and the retry scope');
  }

  // ---------------------------------------------------------------------------
  // 4. 단건 커밋 실행 중 실패도 인덱스를 되돌린다
  // ---------------------------------------------------------------------------
  {
    const ctx = setupRuntimeFailure('runtime-single');
    const { dir, B, initHead } = ctx;
    const cli = runGroupStatusDirect([`--commit=${B.code}`], dir);
    assert.strictEqual(cli.status, 1, cli.stdout + cli.stderr);
    assert.ok(cli.stderr.includes('restored to its state before this commit'), cli.stderr);
    assert.strictEqual(head(dir), initHead, 'no commit');
    assertRuntimeFailureState(ctx, 'CLI --commit= runtime failure', { aCommitted: false });

    const api = executeTaskCommit(dir, { idOrCode: B.code, mode: 'single', lang: 'en' });
    assert.strictEqual(api.ok, false);
    assert.strictEqual(api.code, 'COMMIT_GIT_FAILED');
    assert.strictEqual(api.indexState, 'restored');
    assert.strictEqual(head(dir), initHead, 'no commit');
    assertRuntimeFailureState(ctx, 'executeTaskCommit single runtime failure', { aCommitted: false });
    console.log('[PASS] a single commit that fails in a hook restores the staging of its targets');
  }

  // ---------------------------------------------------------------------------
  // 5. Markdown 저장소에서도 역순·무작위 코드와 무관하게 생성 순서로 커밋·보존·보고된다
  // ---------------------------------------------------------------------------
  {
    const reversedCodes = ['TSK-ZZZZ01', 'TSK-MMMM02', 'TSK-AAAA03'];
    const ctx = setupRuntimeFailure('runtime-md', 'markdown', reversedCodes);
    const { dir, A, B, C } = ctx;
    const cli = runGroupStatusDirect(['--all'], dir);
    assert.strictEqual(cli.status, 1, cli.stdout + cli.stderr);
    assert.ok(cli.stderr.includes(`(remaining: ${B.code}, ${C.code})`), cli.stderr);
    assertRuntimeFailureState(ctx, 'markdown CLI --all runtime failure');

    // 훅 제거 후 재실행하면 남은 B -> C 순으로 커밋되어 최종 이력이 생성 순서(A -> B -> C)와 일치한다.
    fs.unlinkSync(path.join(dir, '.git', 'hooks', 'pre-commit'));
    const retry = runGroupStatusDirect(['--all'], dir);
    assert.strictEqual(retry.status, 0, retry.stdout + retry.stderr);
    const subjects = runGitFast(dir, ['log', '--reverse', '--format=%s', `${ctx.initHead}..HEAD`])
      .split(/\r?\n/)
      .filter(Boolean);
    assert.strictEqual(subjects.length, 3, `expected 3 commits: ${subjects.join(' | ')}`);
    assert.ok(subjects[0].includes(`[${A.code}]`), `first commit should be A (${A.code}): ${subjects[0]}`);
    assert.ok(subjects[1].includes(`[${B.code}]`), `second commit should be B (${B.code}): ${subjects[1]}`);
    assert.ok(subjects[2].includes(`[${C.code}]`), `third commit should be C (${C.code}): ${subjects[2]}`);

    // 무작위 단축 코드에서도 previewTaskCommit / executeTaskCommit이 생성 순서를 따른다.
    const randDir = makeRepo('runtime-md-random', 'markdown');
    const rA = addReady(randDir, 'Random A', ['a.txt']);
    const rB = addReady(randDir, 'Random B', ['b.txt']);
    const rC = addReady(randDir, 'Random C', ['c.txt']);
    writeFile(randDir, 'a.txt', 'a v1\n');
    writeFile(randDir, 'b.txt', 'b v1\n');
    writeFile(randDir, 'c.txt', 'c v1\n');
    const expectedOrder = [rA.code, rB.code, rC.code];
    const preview = previewTaskCommit(randDir, { mode: 'all', lang: 'en' });
    assert.strictEqual(preview.canCommit, true);
    assert.deepStrictEqual(
      preview.readyGroups.map((g) => g.code),
      expectedOrder,
      'markdown previewTaskCommit must preserve creation order for random codes'
    );
    const execRes = executeTaskCommit(randDir, { mode: 'all', lang: 'en' });
    assert.strictEqual(execRes.ok, true);
    assert.deepStrictEqual(
      execRes.committed.map((c) => c.code),
      expectedOrder,
      'markdown executeTaskCommit must commit in creation order for random codes'
    );
    console.log('[PASS] markdown provider preserves creation order for reversed and random codes during batch commit and recovery');
  }
}

run()
  .then(() => {
    console.log('=== Commit Batch Recovery Tests Passed ===');
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const dir of tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (_) {
        // ignore
      }
    }
  });
