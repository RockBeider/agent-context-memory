/**
 * tests/task-completion-policy.test.cjs
 *
 * 태스크 상태 전환과 수동 완료 조건 회귀 스위트(TSK-EEX2QB).
 * - 일반 등록·수정(CLI task add/update, MCP acm_task_upsert, 뷰어 upsert, 저장소 기본값)으로 done을 지정하면
 *   사용자 skipValidation과 무관하게 거부되고 기존 상태가 유지된다. 내부 복원 경로(skipValidation)는 허용된다.
 * - 사용자 완료(CLI task complete, MCP acm_task_complete, 뷰어 완료 API)는 완료 유형별 조건을 검사한다.
 *   commit: Git + ready·3요소 + 실제 커밋 SHA / manual: 승인 + 사유 / parent: 하위 모두 완료 + 승인.
 *   거부 시 코드와 이유를 돌려주고 상태·SHA·완료 유형을 바꾸지 않는다. 완료 유형과 사유를 기록한다.
 * - acm commit 자동 완료는 commit 유형으로 기록한다.
 * - 호환성: SQLite·Markdown 저장, 스냅샷 내보내기·가져오기, 레거시 스냅샷, 스키마 마이그레이션,
 *   클라우드 병합 지문(레거시 레코드 불변), 재오픈 시 완료 정보 초기화.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const { initGitRepoFast, runGitFast, runGroupStatusDirect, runAcmInProcess } = require('./helpers/test-env.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { completeViewerTask, upsertViewerTask } = require('../scripts/acm/viewer/read-model.cjs');
const { recordContentFingerprint } = require('../scripts/acm/cloud/merge-engine.cjs');
const mcp = require('../scripts/acm/mcp-server.cjs');

console.log('=== Starting Task Completion Policy Tests ===');

const tempDirs = [];

function makeWorkspace(prefix, { git = true, provider = 'sqlite' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `acm-completion-${prefix}-`));
  tempDirs.push(dir);
  if (git) {
    initGitRepoFast(dir, { branch: 'main' });
    fs.writeFileSync(path.join(dir, '.gitignore'), '.agents/\n');
    fs.writeFileSync(path.join(dir, 'base.txt'), 'base\n');
    runGitFast(dir, ['add', '.']);
    runGitFast(dir, ['commit', '-q', '-m', 'chore: init']);
  }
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

function addTask(dir, input, options = {}) {
  return withStore(dir, (s) => s.upsertTask(input, options));
}

function readyInput(title, file) {
  return { title, status: 'ready', purpose: `${title} purpose`, results: [`${file}: changed`], targets: [file] };
}

function stateOf(dir, code) {
  return withStore(dir, (s) => {
    const task = s.getTask(code);
    return task
      ? {
          status: task.status,
          commitSha: task.commitSha || null,
          completionType: task.completionType || null,
          completionReason: task.completionReason || null,
        }
      : null;
  });
}

function commitFile(dir, file, content) {
  fs.writeFileSync(path.join(dir, file), content);
  runGitFast(dir, ['add', file]);
  runGitFast(dir, ['commit', '-q', '-m', `feat: ${file}`]);
  return runGitFast(dir, ['rev-parse', 'HEAD']);
}

function expectCode(fn, code, label) {
  let caught = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `${label}: expected ${code}`);
  assert.strictEqual(caught.code, code, `${label}: got ${caught.code} ${caught.message}`);
  return caught;
}

/** 저장소에서 직접 완료를 시도하고 거부 코드와 상태 보존을 함께 확인한다. */
function expectCompletionRejected(dir, code, sha, completion, errorCode, label) {
  const before = stateOf(dir, code);
  const err = expectCode(
    () => withStore(dir, (s) => s.completeTask(code, sha, { lang: 'en', enforceCompletionPolicy: true, completion })),
    errorCode,
    label
  );
  assert.deepStrictEqual(stateOf(dir, code), before, `${label}: state must be unchanged`);
  return err;
}

function lastJsonLine(text) {
  return JSON.parse(String(text).trim().split('\n').pop());
}

async function run() {
  // ---------------------------------------------------------------------------
  // 1. 일반 등록·수정을 통한 done 지정 차단 (모든 진입점, SQLite)
  // ---------------------------------------------------------------------------
  {
    const dir = makeWorkspace('direct-done');
    const todo = addTask(dir, { title: 'Direct done target', status: 'in_progress' });

    const cliAdd = await runAcmInProcess(['task', 'add', '--title=Created as done', '--status=done', '--json'], dir);
    assert.strictEqual(cliAdd.status, 1, cliAdd.stdout);
    assert.strictEqual(lastJsonLine(cliAdd.stderr).code, 'TASK_DONE_TRANSITION_BLOCKED');
    assert.strictEqual(
      withStore(dir, (s) => s.listTasks({ includeDone: true }).filter((t) => t.title === 'Created as done').length),
      0,
      'no task may be created as done'
    );

    const cliUpdate = await runAcmInProcess(
      ['task', 'update', todo.code, '--status=done', '--skip-validation', '--json'],
      dir
    );
    assert.strictEqual(cliUpdate.status, 1, cliUpdate.stdout);
    assert.strictEqual(lastJsonLine(cliUpdate.stderr).code, 'TASK_DONE_TRANSITION_BLOCKED');
    assert.strictEqual(stateOf(dir, todo.code).status, 'in_progress');

    const ctx = mcp.createToolContext({ rootDir: dir });
    const callTool = async (name, args, id) =>
      (
        await mcp.handleJsonRpcMessage(
          { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: { ...args, rootDir: dir } } },
          ctx
        )
      ).result;
    const mcpDone = await callTool('acm_task_upsert', { idOrCode: todo.code, status: 'done', skipValidation: true }, 1);
    assert.strictEqual(mcpDone.isError, true, JSON.stringify(mcpDone));
    assert.strictEqual(JSON.parse(mcpDone.content[0].text).code, 'TASK_DONE_TRANSITION_BLOCKED');
    assert.strictEqual(stateOf(dir, todo.code).status, 'in_progress');

    assert.throws(() => upsertViewerTask(dir, { idOrCode: todo.code, status: 'done' }, { lang: 'en' }), /done/i);

    // 저장소 기본값도 막고, 내부 복원 경로(skipValidation)만 허용한다.
    expectCode(
      () => addTask(dir, { uid: todo.uid, status: 'done' }),
      'TASK_DONE_TRANSITION_BLOCKED',
      'store upsert default'
    );
    expectCode(
      () => addTask(dir, { uid: todo.uid, status: 'done' }, { skipValidation: true, enforceLifecycleGuard: true }),
      'TASK_DONE_TRANSITION_BLOCKED',
      'store upsert with user skipValidation'
    );
    assert.strictEqual(stateOf(dir, todo.code).status, 'in_progress');
    const restored = addTask(dir, { title: 'Restored done', status: 'done', commitSha: 'abc1234' }, { skipValidation: true });
    assert.strictEqual(restored.status, 'done', 'internal restore path keeps done');

    // 이미 완료된 태스크의 다른 필드 수정은 막지 않는다.
    const retitle = await runAcmInProcess(['task', 'update', restored.code, '--title=Restored done renamed', '--json'], dir);
    assert.strictEqual(retitle.status, 0, retitle.stderr);
    assert.strictEqual(JSON.parse(retitle.stdout).task.status, 'done');
    console.log('[PASS] direct done via CLI add/update, MCP upsert, viewer and store default is blocked; restore path allowed');
  }

  // ---------------------------------------------------------------------------
  // 2. commit 유형: Git + ready·3요소 + 실제 커밋 SHA
  // ---------------------------------------------------------------------------
  {
    const dir = makeWorkspace('commit');
    const sha = commitFile(dir, 'feature.txt', 'feature\n');

    const wip = addTask(dir, { title: 'WIP', status: 'in_progress', targets: ['feature.txt'] });
    expectCompletionRejected(dir, wip.code, sha, {}, 'TASK_COMPLETION_REQUIRES_READY', 'commit while in_progress');

    const incomplete = addTask(
      dir,
      { title: 'Incomplete', status: 'ready', purpose: 'p', targets: ['feature.txt'] },
      { skipValidation: true }
    );
    const incErr = expectCompletionRejected(
      dir,
      incomplete.code,
      sha,
      {},
      'TASK_COMPLETION_REQUIRES_READY',
      'commit while ready is incomplete'
    );
    assert.deepStrictEqual(incErr.missing, ['results']);

    const ready = addTask(dir, readyInput('Ready', 'feature.txt'));
    expectCompletionRejected(dir, ready.code, 'deadbeef', {}, 'TASK_COMPLETION_SHA_NOT_FOUND', 'unknown SHA');
    expectCompletionRejected(dir, ready.code, '--output=x', {}, 'TASK_COMPLETION_SHA_NOT_FOUND', 'option-like SHA');
    expectCompletionRejected(dir, ready.code, null, { type: 'commit' }, 'TASK_COMPLETION_SHA_REQUIRED', 'commit without SHA');
    expectCompletionRejected(dir, ready.code, sha, { type: 'merged' }, 'TASK_COMPLETION_INVALID_TYPE', 'invalid type');

    const cliOk = await runAcmInProcess(['task', 'complete', ready.code, `--sha=${sha.slice(0, 7)}`, '--json'], dir);
    assert.strictEqual(cliOk.status, 0, cliOk.stderr);
    assert.deepStrictEqual(stateOf(dir, ready.code), {
      status: 'done',
      commitSha: sha,
      completionType: 'commit',
      completionReason: null,
    });
    expectCompletionRejected(dir, ready.code, sha, {}, 'TASK_ALREADY_DONE', 'already done');
    console.log('[PASS] commit completion requires ready + 3 elements + an existing commit and records the full SHA');
  }

  // ---------------------------------------------------------------------------
  // 3. manual 유형: 승인 + 사유 (CLI·MCP·뷰어)
  // ---------------------------------------------------------------------------
  {
    const dir = makeWorkspace('manual');
    const research = addTask(dir, { title: 'Research', status: 'in_progress' });
    expectCompletionRejected(dir, research.code, null, {}, 'TASK_COMPLETION_APPROVAL_REQUIRED', 'manual without approval');
    expectCompletionRejected(
      dir,
      research.code,
      null,
      { approved: true },
      'TASK_COMPLETION_REASON_REQUIRED',
      'manual without reason'
    );
    expectCompletionRejected(
      dir,
      research.code,
      null,
      { approved: true, reason: '   ' },
      'TASK_COMPLETION_REASON_REQUIRED',
      'manual with blank reason'
    );

    const cliNoApproval = await runAcmInProcess(['task', 'complete', research.code, '--reason=done', '--json'], dir);
    assert.strictEqual(cliNoApproval.status, 1);
    assert.strictEqual(lastJsonLine(cliNoApproval.stderr).code, 'TASK_COMPLETION_APPROVAL_REQUIRED');
    const cliOk = await runAcmInProcess(
      ['task', 'complete', research.code, '--reason=Research summarized for the user', '--approved', '--json'],
      dir
    );
    assert.strictEqual(cliOk.status, 0, cliOk.stderr);
    assert.deepStrictEqual(stateOf(dir, research.code), {
      status: 'done',
      commitSha: null,
      completionType: 'manual',
      completionReason: 'Research summarized for the user',
    });
    const shown = await runAcmInProcess(['task', 'show', research.code], dir);
    assert.ok(shown.stdout.includes('Completion: manual (Research summarized for the user)'), shown.stdout);

    // MCP
    const mcpTask = addTask(dir, { title: 'MCP manual', status: 'todo' });
    const ctx = mcp.createToolContext({ rootDir: dir });
    const callTool = async (args, id) =>
      (
        await mcp.handleJsonRpcMessage(
          {
            jsonrpc: '2.0',
            id,
            method: 'tools/call',
            params: { name: 'acm_task_complete', arguments: { ...args, rootDir: dir } },
          },
          ctx
        )
      ).result;
    const mcpNoReason = await callTool({ idOrCode: mcpTask.code, approved: true }, 1);
    assert.strictEqual(mcpNoReason.isError, true);
    assert.strictEqual(JSON.parse(mcpNoReason.content[0].text).code, 'TASK_COMPLETION_REASON_REQUIRED');
    assert.strictEqual(stateOf(dir, mcpTask.code).status, 'todo');
    const mcpOk = await callTool({ idOrCode: mcpTask.code, approved: true, reason: 'Verified with the user' }, 2);
    assert.ok(!mcpOk.isError, JSON.stringify(mcpOk));
    assert.strictEqual(stateOf(dir, mcpTask.code).completionType, 'manual');

    // 뷰어: confirm이 승인이고, 사유가 필요하다. 사유와 함께 준 SHA는 참조로 보존한다.
    const viewerTask = addTask(dir, { title: 'Viewer manual', status: 'paused' });
    assert.throws(
      () => completeViewerTask(dir, { idOrCode: viewerTask.code, confirm: true }, { lang: 'en' }),
      /reason/i
    );
    assert.strictEqual(stateOf(dir, viewerTask.code).status, 'paused');
    const viewerOk = completeViewerTask(
      dir,
      { idOrCode: viewerTask.code, confirm: true, reason: 'Superseded by another task', commitSha: 'feed123' },
      { lang: 'en' }
    );
    assert.strictEqual(viewerOk.task.completionType, 'manual');
    assert.strictEqual(viewerOk.task.completionReason, 'Superseded by another task');
    assert.strictEqual(viewerOk.task.commitSha, 'feed123');
    console.log('[PASS] manual completion requires approval and a reason on CLI, MCP and viewer, and records both');
  }

  // ---------------------------------------------------------------------------
  // 4. parent 유형: 하위 모두 완료 + 승인
  // ---------------------------------------------------------------------------
  {
    const dir = makeWorkspace('parent');
    const parent = addTask(dir, { title: 'Parent', status: 'in_progress' });
    const child = addTask(dir, { title: 'Child', status: 'in_progress', parentCode: parent.code });
    expectCompletionRejected(dir, parent.code, null, { approved: true }, 'TASK_OPEN_SUBTASKS', 'parent with open child');
    withStore(dir, (s) =>
      s.completeTask(child.code, null, {
        lang: 'en',
        enforceCompletionPolicy: true,
        completion: { approved: true, reason: 'child verified' },
      })
    );
    expectCompletionRejected(dir, parent.code, null, {}, 'TASK_COMPLETION_APPROVAL_REQUIRED', 'parent without approval');
    const cliOk = await runAcmInProcess(['task', 'complete', parent.code, '--approved', '--json'], dir);
    assert.strictEqual(cliOk.status, 0, cliOk.stderr);
    assert.deepStrictEqual(stateOf(dir, parent.code), {
      status: 'done',
      commitSha: null,
      completionType: 'parent',
      completionReason: null,
    });

    const single = addTask(dir, { title: 'Single', status: 'in_progress' });
    expectCompletionRejected(
      dir,
      single.code,
      null,
      { type: 'parent', approved: true },
      'TASK_COMPLETION_NOT_PARENT',
      'parent type without subtasks'
    );
    console.log('[PASS] parent completion requires done subtasks and approval');
  }

  // ---------------------------------------------------------------------------
  // 5. 비Git 수동 완료
  // ---------------------------------------------------------------------------
  {
    const dir = makeWorkspace('nongit', { git: false });
    const task = addTask(dir, readyInput('Non-Git work', 'doc.md'));
    const noFlags = await runAcmInProcess(['task', 'complete', task.code, '--json'], dir);
    assert.strictEqual(noFlags.status, 1);
    assert.strictEqual(lastJsonLine(noFlags.stderr).code, 'TASK_COMPLETION_APPROVAL_REQUIRED');
    const commitType = await runAcmInProcess(['task', 'complete', task.code, '--type=commit', '--sha=abc1234', '--json'], dir);
    assert.strictEqual(lastJsonLine(commitType.stderr).code, 'TASK_COMPLETION_GIT_UNAVAILABLE');
    const shaNoReason = await runAcmInProcess(['task', 'complete', task.code, '--sha=abc1234', '--approved', '--json'], dir);
    assert.strictEqual(lastJsonLine(shaNoReason.stderr).code, 'TASK_COMPLETION_REASON_REQUIRED');
    assert.strictEqual(stateOf(dir, task.code).status, 'ready');
    const ok = await runAcmInProcess(
      ['task', 'complete', task.code, '--reason=Reviewed by the user (Non-Git)', '--approved', '--json'],
      dir
    );
    assert.strictEqual(ok.status, 0, ok.stderr);
    assert.deepStrictEqual(stateOf(dir, task.code), {
      status: 'done',
      commitSha: null,
      completionType: 'manual',
      completionReason: 'Reviewed by the user (Non-Git)',
    });
    console.log('[PASS] non-Git completion is manual only and needs approval and a reason');
  }

  // ---------------------------------------------------------------------------
  // 6. acm commit은 commit 유형으로 기록하고, 재오픈 시 완료 정보를 초기화한다
  // ---------------------------------------------------------------------------
  {
    const dir = makeWorkspace('acm-commit');
    fs.writeFileSync(path.join(dir, 'auto.txt'), 'auto\n');
    const task = addTask(dir, readyInput('Auto', 'auto.txt'));
    const res = runGroupStatusDirect(['--all'], dir);
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    const state = stateOf(dir, task.code);
    assert.strictEqual(state.completionType, 'commit');
    assert.strictEqual(state.commitSha, runGitFast(dir, ['rev-parse', 'HEAD']));

    const reopened = await runAcmInProcess(['task', 'update', task.code, '--status=in_progress', '--json'], dir);
    assert.strictEqual(reopened.status, 0, reopened.stderr);
    const reopenedState = stateOf(dir, task.code);
    assert.strictEqual(reopenedState.status, 'in_progress');
    assert.strictEqual(reopenedState.completionType, null, 'reopen clears the completion type');
    assert.strictEqual(reopenedState.completionReason, null);
    console.log('[PASS] acm commit records the commit type and reopening clears completion info');
  }

  // ---------------------------------------------------------------------------
  // 7. Markdown 저장소: 차단·기록·재조회(task-completed.md 왕복)
  // ---------------------------------------------------------------------------
  {
    const dir = makeWorkspace('markdown', { provider: 'markdown' });
    const task = addTask(dir, { title: 'MD research', status: 'in_progress' });
    expectCode(
      () => addTask(dir, { uid: task.uid, code: task.code, status: 'done' }),
      'TASK_DONE_TRANSITION_BLOCKED',
      'markdown upsert done'
    );
    expectCompletionRejected(dir, task.code, null, { approved: true }, 'TASK_COMPLETION_REASON_REQUIRED', 'markdown manual');
    withStore(dir, (s) =>
      s.completeTask(task.code, null, {
        lang: 'en',
        enforceCompletionPolicy: true,
        completion: { approved: true, reason: 'Markdown research done' },
      })
    );
    // 새 저장소 인스턴스로 다시 읽어도 완료 유형·사유가 남는다.
    assert.deepStrictEqual(stateOf(dir, task.code), {
      status: 'done',
      commitSha: null,
      completionType: 'manual',
      completionReason: 'Markdown research done',
    });
    const completedMd = fs.readFileSync(path.join(dir, '.agents', 'acm', 'task', 'task-completed.md'), 'utf-8');
    assert.ok(completedMd.includes('**Completion**: manual'), completedMd);
    assert.ok(completedMd.includes('**Completion Reason**: Markdown research done'), completedMd);
    console.log('[PASS] markdown provider blocks direct done and round-trips completion type and reason');
  }

  // ---------------------------------------------------------------------------
  // 8. 호환성: 스냅샷 왕복, 레거시 스냅샷, 스키마 마이그레이션, 클라우드 병합 지문
  // ---------------------------------------------------------------------------
  {
    const src = makeWorkspace('snap-src');
    const manual = addTask(src, { title: 'Snapshot manual', status: 'todo' });
    withStore(src, (s) =>
      s.completeTask(manual.code, null, {
        lang: 'en',
        enforceCompletionPolicy: true,
        completion: { approved: true, reason: 'Snapshot reason' },
      })
    );
    const snapshot = withStore(src, (s) => s.exportSnapshot());

    const dst = makeWorkspace('snap-dst', { git: false });
    withStore(dst, (s) => s.importSnapshot(snapshot, 'merge'));
    assert.deepStrictEqual(stateOf(dst, manual.code), {
      status: 'done',
      commitSha: null,
      completionType: 'manual',
      completionReason: 'Snapshot reason',
    });

    // 레거시(필드 없는) 스냅샷도 done을 그대로 복원한다.
    const legacy = JSON.parse(JSON.stringify(snapshot));
    for (const t of legacy.tasks) {
      delete t.completionType;
      delete t.completionReason;
      t.uid = `${t.uid}-legacy`;
      t.code = 'TSK-LEG001';
    }
    const legacyDst = makeWorkspace('snap-legacy', { git: false });
    withStore(legacyDst, (s) => s.importSnapshot(legacy, 'merge'));
    assert.deepStrictEqual(stateOf(legacyDst, 'TSK-LEG001'), {
      status: 'done',
      commitSha: null,
      completionType: null,
      completionReason: null,
    });

    // Markdown → SQLite 가져오기도 완료 정보를 옮긴다.
    const mdSrc = makeWorkspace('snap-md', { provider: 'markdown', git: false });
    const mdTask = addTask(mdSrc, { title: 'MD snapshot', status: 'todo' });
    withStore(mdSrc, (s) =>
      s.completeTask(mdTask.code, null, {
        lang: 'en',
        enforceCompletionPolicy: true,
        completion: { approved: true, reason: 'MD snapshot reason' },
      })
    );
    const mdSnapshot = withStore(mdSrc, (s) => s.exportSnapshot());
    const mdDst = makeWorkspace('snap-md-dst', { git: false });
    withStore(mdDst, (s) => s.importSnapshot(mdSnapshot, 'merge'));
    assert.strictEqual(stateOf(mdDst, mdTask.code).completionType, 'manual');
    assert.strictEqual(stateOf(mdDst, mdTask.code).completionReason, 'MD snapshot reason');

    // 스키마 마이그레이션: 컬럼이 없는 기존 DB를 열면 컬럼을 추가하고 기존 완료 레코드를 유지한다.
    const migrate = makeWorkspace('migrate', { git: false });
    const old = addTask(migrate, { title: 'Old done', status: 'done', commitSha: 'abc1234' }, { skipValidation: true });
    const sqlite = require('node:sqlite');
    const dbPath = path.join(migrate, '.agents', 'acm', 'local', 'memory.db');
    const raw = new sqlite.DatabaseSync(dbPath);
    raw.exec('ALTER TABLE tasks DROP COLUMN completion_type; ALTER TABLE tasks DROP COLUMN completion_reason;');
    raw.close();
    assert.deepStrictEqual(stateOf(migrate, old.code), {
      status: 'done',
      commitSha: 'abc1234',
      completionType: null,
      completionReason: null,
    });

    // 클라우드 병합 지문: 완료 정보가 없는 레거시 레코드의 지문은 바뀌지 않고, 값이 있으면 반영된다.
    const base = { code: 'TSK-FP0001', title: 'fp', status: 'done', commitSha: 'abc1234' };
    assert.strictEqual(
      recordContentFingerprint('task', { ...base, completionType: null, completionReason: null }),
      recordContentFingerprint('task', base)
    );
    assert.notStrictEqual(
      recordContentFingerprint('task', { ...base, completionType: 'manual', completionReason: 'r' }),
      recordContentFingerprint('task', base)
    );
    console.log('[PASS] snapshot export/import, legacy snapshots, schema migration and merge fingerprints stay compatible');
  }
}

run()
  .then(() => {
    console.log('=== Task Completion Policy Tests Passed ===');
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
