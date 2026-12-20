/**
 * tests/commit-subtask-guard.test.cjs
 *
 * 미완료 하위 태스크가 남은 부모 태스크의 완료 처리 차단(TSK-HNV67H) 회귀 스위트.
 * - 저장소: completeTask / upsertTask(done 전환)의 TASK_OPEN_SUBTASKS, 동기화(skipValidation) 경로 허용
 * - 커밋: acm commit --all / --commit=, 뷰어·MCP 커밋(previewTaskCommit / executeTaskCommit)은
 *   git 커밋 전에 차단하고, 같은 배치의 Ready 하위 태스크는 부모보다 먼저 커밋한다.
 * - 진입점: CLI task update/complete(--json), MCP acm_task_complete / acm_task_upsert, 뷰어 완료 API
 * - Ready 전환: 차단 없이 경고(warnings)만 반환한다.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const {
  initGitRepoFast,
  runGitFast,
  runGroupStatusDirect,
  runAcmInProcess,
} = require('./helpers/test-env.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { previewTaskCommit, executeTaskCommit } = require('../scripts/acm/group-status.cjs');
const { completeViewerTask, upsertViewerTask } = require('../scripts/acm/viewer/read-model.cjs');
const mcp = require('../scripts/acm/mcp-server.cjs');

console.log('=== Starting Commit Subtask Guard Tests ===');

const OPEN_SUBTASKS = 'TASK_OPEN_SUBTASKS';
const tempDirs = [];

function makeRepo(prefix, provider = 'sqlite') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `acm-subguard-${prefix}-`));
  tempDirs.push(dir);
  initGitRepoFast(dir, { branch: 'main' });
  fs.writeFileSync(path.join(dir, '.gitignore'), '.agents/\n');
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base\n');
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

function readyInput(title, file, extra = {}) {
  return {
    title,
    status: 'ready',
    purpose: `${title} purpose`,
    results: [`${file}: changed`],
    targets: [file],
    ...extra,
  };
}

function addReady(dir, title, file, extra = {}) {
  fs.writeFileSync(path.join(dir, file), `${title}\n`);
  return withStore(dir, (s) => s.upsertTask(readyInput(title, file, extra)));
}

function addChild(dir, parentCode, title, status = 'todo') {
  return withStore(dir, (s) => s.upsertTask({ title, status, parentCode }, { skipValidation: true }));
}

function statusOf(dir, code) {
  return withStore(dir, (s) => s.getTask(code).status);
}

function head(dir) {
  return runGitFast(dir, ['rev-parse', 'HEAD']);
}

function dirtyFiles(dir) {
  return runGitFast(dir, ['status', '--porcelain=v1', '-uall'])
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

function expectOpenSubtasks(fn, childCodes, label) {
  let caught = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `${label}: expected TASK_OPEN_SUBTASKS error`);
  assert.strictEqual(caught.code, OPEN_SUBTASKS, `${label}: unexpected error ${caught.code} ${caught.message}`);
  assert.deepStrictEqual([...caught.openSubtasks].sort(), [...childCodes].sort(), `${label}: openSubtasks`);
  for (const code of childCodes) {
    assert.ok(caught.message.includes(code), `${label}: message must list ${code}`);
  }
  return caught;
}

async function run() {
  // ---------------------------------------------------------------------------
  // 1. 저장소: completeTask / upsertTask(done) 차단, 동기화 경로 허용
  // ---------------------------------------------------------------------------
  {
    const dir = makeRepo('store');
    const parent = withStore(dir, (s) => s.upsertTask({ title: 'Store parent', status: 'in_progress' }));
    const child = addChild(dir, parent.code, 'Store child');
    const deletedChild = addChild(dir, parent.code, 'Deleted child');
    withStore(dir, (s) => s.deleteTask(deletedChild.code));

    withStore(dir, (s) => {
      expectOpenSubtasks(() => s.completeTask(parent.code, 'abc1234'), [child.code], 'store completeTask');
      expectOpenSubtasks(
        () => s.upsertTask({ uid: parent.uid, status: 'done' }),
        [child.code],
        'store upsert done'
      );
      expectOpenSubtasks(
        () => s.upsertTask({ uid: parent.uid, status: 'done' }, { skipValidation: true, enforceSubtaskGuard: true }),
        [child.code],
        'store upsert done (skipValidation + enforceSubtaskGuard)'
      );
    });
    assert.strictEqual(statusOf(dir, parent.code), 'in_progress', 'blocked parent must keep its status');

    // 동기화·가져오기(skipValidation)는 원격 상태를 그대로 반영해야 하므로 차단하지 않는다.
    const synced = withStore(dir, (s) => s.upsertTask({ title: 'Synced parent', status: 'in_progress' }));
    addChild(dir, synced.code, 'Synced child');
    withStore(dir, (s) => s.upsertTask({ uid: synced.uid, status: 'done' }, { skipValidation: true }));
    assert.strictEqual(statusOf(dir, synced.code), 'done', 'sync path (skipValidation) must not be blocked');

    // 하위 태스크가 모두 done이면 완료할 수 있다.
    withStore(dir, (s) => s.completeTask(child.code, 'abc1234'));
    withStore(dir, (s) => s.completeTask(parent.code, 'abc1234'));
    assert.strictEqual(statusOf(dir, parent.code), 'done');
    console.log('[PASS] store blocks completing a parent with open subtasks; sync path and finished children pass');
  }

  // Markdown 저장소도 동일하게 차단한다.
  {
    const dir = makeRepo('md', 'markdown');
    const store = createMemoryStore(dir, { lang: 'en' });
    try {
      const parent = store.upsertTask({ title: 'Md parent', status: 'in_progress' });
      const child = store.upsertTask({ title: 'Md child', status: 'todo', parentCode: parent.code });
      expectOpenSubtasks(() => store.completeTask(parent.code, null), [child.code], 'markdown completeTask');
      expectOpenSubtasks(() => store.upsertTask({ uid: parent.uid, code: parent.code, status: 'done' }), [child.code], 'markdown upsert done');
      store.completeTask(child.code, null);
      assert.strictEqual(store.completeTask(parent.code, null).status, 'done');
    } finally {
      store.close();
    }
    console.log('[PASS] markdown provider blocks completing a parent with open subtasks');
  }

  // ---------------------------------------------------------------------------
  // 2. 커밋: 하위 태스크 없음 / 미완료 하위 태스크 / 연결 해제 / 하위 태스크 done
  // ---------------------------------------------------------------------------
  {
    const dir = makeRepo('commit');

    // 2-1. 하위 태스크가 없으면 그대로 커밋·완료된다.
    const solo = addReady(dir, 'Solo task', 'solo.txt');
    const soloRes = executeTaskCommit(dir, { idOrCode: solo.code, mode: 'single', lang: 'en' });
    assert.strictEqual(soloRes.ok, true, JSON.stringify(soloRes));
    assert.strictEqual(statusOf(dir, solo.code), 'done');
    console.log('[PASS] task without subtasks commits and completes');

    // 2-2. 미완료 하위 태스크가 있으면 미리보기·단일 커밋·--commit=·--all 모두 git 커밋 전에 차단된다.
    const parent = addReady(dir, 'Guarded parent', 'parent.txt');
    const child = addChild(dir, parent.code, 'Open child', 'todo');
    const other = addReady(dir, 'Unrelated ready', 'other.txt');
    const before = head(dir);
    const dirtyBefore = dirtyFiles(dir);

    const preview = previewTaskCommit(dir, { idOrCode: parent.code, mode: 'single', lang: 'en' });
    assert.strictEqual(preview.canCommit, false, JSON.stringify(preview));
    assert.strictEqual(preview.reason, 'open_subtasks');
    assert.deepStrictEqual(preview.openSubtasks, [child.code]);
    assert.ok(String(preview.blockedMessage || '').includes(child.code), 'preview must carry a localized message');

    const single = executeTaskCommit(dir, { idOrCode: parent.code, mode: 'single', lang: 'en' });
    assert.strictEqual(single.ok, false, JSON.stringify(single));
    assert.deepStrictEqual(single.committed, []);
    assert.ok(single.error.includes(child.code), single.error);

    const previewAll = previewTaskCommit(dir, { mode: 'all', lang: 'en' });
    assert.strictEqual(previewAll.canCommit, false, JSON.stringify(previewAll));
    assert.strictEqual(previewAll.reason, 'open_subtasks');
    assert.deepStrictEqual(previewAll.blocked, [{ code: parent.code, openSubtasks: [child.code] }]);

    const all = executeTaskCommit(dir, { mode: 'all', lang: 'en' });
    assert.strictEqual(all.ok, false, JSON.stringify(all));
    assert.deepStrictEqual(all.committed, [], '--all must not commit anything when a parent is blocked');

    const cliAll = runGroupStatusDirect(['--all'], dir);
    assert.strictEqual(cliAll.status, 1, cliAll.stdout + cliAll.stderr);
    assert.ok((cliAll.stdout + cliAll.stderr).includes(child.code));
    const cliOne = runGroupStatusDirect([`--commit=${parent.code}`], dir);
    assert.strictEqual(cliOne.status, 1, cliOne.stdout + cliOne.stderr);
    assert.ok((cliOne.stdout + cliOne.stderr).includes(child.code));

    assert.strictEqual(head(dir), before, 'no git commit may be created while blocked');
    assert.deepStrictEqual(dirtyFiles(dir), dirtyBefore, 'working tree must stay untouched');
    assert.strictEqual(statusOf(dir, parent.code), 'ready');
    assert.strictEqual(statusOf(dir, other.code), 'ready');
    console.log('[PASS] open subtasks block preview, single commit, --commit= and --all before any git commit');

    // 2-3. 후속 과제로 분리(--parent=none)하면 커밋할 수 있다.
    const detach = await runAcmInProcess(['task', 'update', child.code, '--parent=none'], dir);
    assert.strictEqual(detach.status, 0, detach.stderr);
    const afterDetach = executeTaskCommit(dir, { idOrCode: parent.code, mode: 'single', lang: 'en' });
    assert.strictEqual(afterDetach.ok, true, JSON.stringify(afterDetach));
    assert.strictEqual(statusOf(dir, parent.code), 'done');
    assert.strictEqual(statusOf(dir, child.code), 'todo');
    console.log('[PASS] detaching the follow-up subtask (--parent=none) unblocks the parent commit');

    // 2-4. 하위 태스크가 모두 done이면 커밋할 수 있다.
    const parent2 = addReady(dir, 'Parent with done child', 'parent2.txt');
    const child2 = addChild(dir, parent2.code, 'Finished child', 'in_progress');
    withStore(dir, (s) => s.completeTask(child2.code, null));
    const res2 = executeTaskCommit(dir, { idOrCode: parent2.code, mode: 'single', lang: 'en' });
    assert.strictEqual(res2.ok, true, JSON.stringify(res2));
    assert.strictEqual(statusOf(dir, parent2.code), 'done');
    console.log('[PASS] parent whose subtasks are all done commits normally');

    // 정리: 남은 Unrelated ready 커밋
    assert.strictEqual(executeTaskCommit(dir, { idOrCode: other.code, mode: 'single', lang: 'en' }).ok, true);
  }

  // ---------------------------------------------------------------------------
  // 3. 같은 배치(--all)의 Ready 하위 태스크는 부모보다 먼저 커밋된다.
  // ---------------------------------------------------------------------------
  {
    const dir = makeRepo('batch');
    const parent = addReady(dir, 'Batch parent', 'p.txt');
    const child = addReady(dir, 'Batch child', 'c.txt', { parentCode: parent.code });
    const res = runGroupStatusDirect(['--all'], dir);
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.strictEqual(statusOf(dir, parent.code), 'done');
    assert.strictEqual(statusOf(dir, child.code), 'done');
    const subjects = runGitFast(dir, ['log', '--format=%s', '-2']).split('\n');
    assert.ok(subjects[0].includes(parent.code), `parent must be committed last: ${subjects.join(' | ')}`);
    assert.ok(subjects[1].includes(child.code), `child must be committed first: ${subjects.join(' | ')}`);

    // 뷰어·MCP 일괄 커밋도 같은 순서로 처리한다.
    const p2 = addReady(dir, 'Viewer batch parent', 'p2.txt');
    const c2 = addReady(dir, 'Viewer batch child', 'c2.txt', { parentCode: p2.code });
    const previewAll = previewTaskCommit(dir, { mode: 'all', lang: 'en' });
    assert.strictEqual(previewAll.canCommit, true, JSON.stringify(previewAll));
    assert.deepStrictEqual(previewAll.readyGroups.map((g) => g.code), [c2.code, p2.code]);
    const all = executeTaskCommit(dir, { mode: 'all', lang: 'en' });
    assert.strictEqual(all.ok, true, JSON.stringify(all));
    assert.deepStrictEqual(all.committed.map((c) => c.code), [c2.code, p2.code]);
    console.log('[PASS] ready subtasks in the same --all batch are committed before their parent');
  }

  // ---------------------------------------------------------------------------
  // 4. 진입점: CLI / MCP / 뷰어
  // ---------------------------------------------------------------------------
  {
    const dir = makeRepo('entry');
    const parent = withStore(dir, (s) => s.upsertTask({ title: 'Entry parent', status: 'in_progress' }));
    const child = addChild(dir, parent.code, 'Entry child');

    // CLI: --skip-validation으로도 우회할 수 없고, --json은 오류 코드와 하위 태스크 목록을 포함한다.
    for (const args of [
      ['task', 'update', parent.code, '--status=done', '--skip-validation', '--json'],
      ['task', 'complete', parent.code, '--json'],
    ]) {
      const res = await runAcmInProcess(args, dir);
      assert.strictEqual(res.status, 1, `${args.join(' ')}: ${res.stdout}${res.stderr}`);
      const payload = JSON.parse(res.stderr.trim().split('\n').pop());
      assert.strictEqual(payload.ok, false);
      assert.strictEqual(payload.code, OPEN_SUBTASKS, res.stderr);
      assert.deepStrictEqual(payload.openSubtasks, [child.code]);
    }

    // CLI: ready 전환은 막지 않고 경고만 한다.
    const readyCli = await runAcmInProcess(
      ['task', 'update', parent.code, '--status=ready', '--purpose=Entry purpose', '--result=done', '--target=entry.txt', '--json'],
      dir
    );
    assert.strictEqual(readyCli.status, 0, readyCli.stderr);
    const readyJson = JSON.parse(readyCli.stdout);
    assert.strictEqual(readyJson.task.status, 'ready');
    assert.strictEqual(readyJson.warnings[0].code, OPEN_SUBTASKS);
    assert.deepStrictEqual(readyJson.warnings[0].openSubtasks, [child.code]);
    const readyText = await runAcmInProcess(['task', 'update', parent.code, '--status=ready'], dir);
    assert.strictEqual(readyText.status, 0, readyText.stderr);
    assert.ok((readyText.stdout + readyText.stderr).includes(child.code), 'text output must show the warning');
    console.log('[PASS] CLI blocks done transitions (even with --skip-validation) and only warns on ready');

    // MCP
    const ctx = mcp.createToolContext({ rootDir: dir });
    const callTool = async (name, args, id) =>
      (await mcp.handleJsonRpcMessage(
        { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: { ...args, rootDir: dir } } },
        ctx
      )).result;
    const mcpComplete = await callTool('acm_task_complete', { idOrCode: parent.code }, 1);
    assert.strictEqual(mcpComplete.isError, true, JSON.stringify(mcpComplete));
    assert.ok(mcpComplete.content[0].text.includes(child.code));
    const mcpDone = await callTool('acm_task_upsert', { idOrCode: parent.code, status: 'done', skipValidation: true }, 2);
    assert.strictEqual(mcpDone.isError, true, JSON.stringify(mcpDone));
    withStore(dir, (s) => s.upsertTask({ uid: parent.uid, status: 'in_progress' }));
    const mcpReady = await callTool('acm_task_upsert', { idOrCode: parent.code, status: 'ready' }, 3);
    assert.ok(!mcpReady.isError, JSON.stringify(mcpReady));
    const mcpReadyBody = mcpReady.structuredContent || JSON.parse(mcpReady.content[0].text);
    assert.strictEqual(mcpReadyBody.task.status, 'ready');
    assert.strictEqual(mcpReadyBody.warnings[0].code, OPEN_SUBTASKS);
    console.log('[PASS] MCP acm_task_complete / acm_task_upsert block done and warn on ready');

    // 뷰어
    expectOpenSubtasks(
      () => completeViewerTask(dir, { idOrCode: parent.code, confirm: true }, { lang: 'en' }),
      [child.code],
      'viewer complete'
    );
    withStore(dir, (s) => s.upsertTask({ uid: parent.uid, status: 'in_progress' }));
    const viewerReady = upsertViewerTask(dir, { idOrCode: parent.code, status: 'ready' }, { lang: 'en' });
    assert.strictEqual(viewerReady.task.status, 'ready');
    assert.strictEqual(viewerReady.warnings[0].code, OPEN_SUBTASKS);
    assert.ok(viewerReady.warnings[0].message.includes(child.code));
    const viewerOther = upsertViewerTask(dir, { idOrCode: child.code, title: 'Entry child renamed' }, { lang: 'en' });
    assert.strictEqual(viewerOther.warnings, undefined, 'no warning without a ready transition');
    console.log('[PASS] viewer complete API blocks and viewer ready transition returns a warning');
  }
}

run()
  .then(() => {
    console.log('=== Commit Subtask Guard Tests Passed ===');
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
