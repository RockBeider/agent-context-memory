/**
 * tests/commit-ready-gate.test.cjs
 *
 * 모든 커밋 경로의 Ready Gate 회귀 스위트(TSK-CVQBE5).
 * - 인덱스 변경·sharedOnly 자동 완료 직전에 원본 태스크를 다시 읽어 ready 상태와 Purpose·Results·Targets를 검증한다.
 * - 진행 중 작업의 개별 커밋, 검증을 건너뛰고 저장한 불완전한 ready, 태스크 미연결 그룹의 커밋은
 *   CLI(--commit= / --all)·API(previewTaskCommit / executeTaskCommit)·뷰어(commitViewerTask)에서 모두 거부되고
 *   HEAD·인덱스·DB 상태가 그대로 유지된다.
 * - 일괄 커밋은 첫 커밋 전에 전체 후보를 검사하고, 하나라도 실패하면 아무것도 커밋하지 않는다.
 * - 정상 ready 커밋은 성공하고 전체 SHA가 기록된다(SQLite·Markdown).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const { initGitRepoFast, runGitFast, runGroupStatusDirect } = require('./helpers/test-env.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { previewTaskCommit, executeTaskCommit } = require('../scripts/acm/group-status.cjs');
const { commitViewerTask, previewViewerTaskCommit } = require('../scripts/acm/viewer/read-model.cjs');

console.log('=== Starting Commit Ready Gate Tests ===');

const tempDirs = [];

function makeRepo(prefix, provider = 'sqlite') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `acm-readygate-${prefix}-`));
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

function writeFile(dir, file, content) {
  fs.writeFileSync(path.join(dir, file), content);
}

function addTask(dir, input, options = {}) {
  return withStore(dir, (s) => s.upsertTask(input, options));
}

function completeReady(title, file) {
  return { title, status: 'ready', purpose: `${title} purpose`, results: [`${file}: changed`], targets: [file] };
}

function taskState(dir, code) {
  return withStore(dir, (s) => {
    const task = s.getTask(code);
    return { status: task.status, commitSha: task.commitSha || null };
  });
}

/** HEAD, 인덱스(스테이징 포함 전체 엔트리), 지정 태스크 상태를 한 번에 캡처한다. */
function snapshot(dir, codes) {
  return {
    head: runGitFast(dir, ['rev-parse', 'HEAD']),
    index: runGitFast(dir, ['ls-files', '-s']),
    staged: runGitFast(dir, ['diff', '--cached', '--name-only']),
    tasks: codes.map((code) => ({ code, ...taskState(dir, code) })),
  };
}

function assertUnchanged(dir, before, label) {
  const codes = before.tasks.map((item) => item.code);
  assert.deepStrictEqual(snapshot(dir, codes), before, `${label}: HEAD/index/DB must stay unchanged`);
}

function expectThrow(fn, pattern, label) {
  let caught = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `${label}: expected an error`);
  if (pattern) assert.ok(pattern.test(caught.message), `${label}: unexpected message ${caught.message}`);
  return caught;
}

async function run() {
  // ---------------------------------------------------------------------------
  // 1. 진행 중 태스크의 개별 커밋 차단 (SQLite)
  // ---------------------------------------------------------------------------
  {
    const dir = makeRepo('inprogress');
    writeFile(dir, 'wip.txt', 'wip\n');
    const wip = addTask(dir, { title: 'WIP', status: 'in_progress', targets: ['wip.txt'] });
    // 무관한 스테이징이 있어도 보존되어야 한다.
    writeFile(dir, 'unrelated.txt', 'staged\n');
    runGitFast(dir, ['add', 'unrelated.txt']);
    const before = snapshot(dir, [wip.code]);

    const cli = runGroupStatusDirect([`--commit=${wip.code}`], dir);
    assert.strictEqual(cli.status, 1, cli.stdout + cli.stderr);
    assert.ok(cli.stderr.includes(wip.code) && /only \[Ready\] tasks can be committed/.test(cli.stderr), cli.stderr);
    assertUnchanged(dir, before, 'CLI --commit= in_progress');

    const api = executeTaskCommit(dir, { idOrCode: wip.code, mode: 'single', lang: 'en' });
    assert.strictEqual(api.ok, false);
    assert.deepStrictEqual(api.committed, []);
    assertUnchanged(dir, before, 'executeTaskCommit single in_progress');

    const viewerErr = expectThrow(
      () => commitViewerTask(dir, { idOrCode: wip.code, confirm: true }, { lang: 'en' }),
      /only \[Ready\] tasks can be committed/,
      'viewer commit in_progress'
    );
    assert.strictEqual(viewerErr.statusCode, 400);
    assertUnchanged(dir, before, 'viewer commit in_progress');
    console.log('[PASS] in_progress task cannot be committed via CLI --commit=, API or viewer (HEAD/index/DB unchanged)');
  }

  // ---------------------------------------------------------------------------
  // 2. 검증을 건너뛰고 저장한 불완전한 ready 차단 (모든 경로)
  // ---------------------------------------------------------------------------
  {
    const dir = makeRepo('incomplete');
    writeFile(dir, 'inc.txt', 'incomplete\n');
    // 공백뿐인 Purpose, 비어 있는 Results
    const inc = addTask(
      dir,
      { title: 'Incomplete', status: 'ready', purpose: '   ', results: ['  '], targets: ['inc.txt'] },
      { skipValidation: true }
    );
    const before = snapshot(dir, [inc.code]);

    const cliOne = runGroupStatusDirect([`--commit=${inc.code}`], dir);
    assert.strictEqual(cliOne.status, 1, cliOne.stdout + cliOne.stderr);
    assert.ok(/missing required element\(s\): purpose, results/.test(cliOne.stderr), cliOne.stderr);
    assertUnchanged(dir, before, 'CLI --commit= incomplete ready');

    const cliAll = runGroupStatusDirect(['--all'], dir);
    assert.strictEqual(cliAll.status, 1, cliAll.stdout + cliAll.stderr);
    assert.ok(cliAll.stderr.includes('pre-commit check failed') && cliAll.stderr.includes(inc.code), cliAll.stderr);
    assertUnchanged(dir, before, 'CLI --all incomplete ready');

    const previewOne = previewTaskCommit(dir, { idOrCode: inc.code, mode: 'single', lang: 'en' });
    assert.strictEqual(previewOne.canCommit, false);
    assert.strictEqual(previewOne.reason, 'ready_incomplete');
    assert.deepStrictEqual(previewOne.missing, ['purpose', 'results']);
    const previewAll = previewTaskCommit(dir, { mode: 'all', lang: 'en' });
    assert.strictEqual(previewAll.canCommit, false);
    assert.strictEqual(previewAll.reason, 'precheck_failed');
    assert.strictEqual(previewAll.precheckBlocked[0].reason, 'TASK_READY_INCOMPLETE');

    const apiOne = executeTaskCommit(dir, { idOrCode: inc.code, mode: 'single', lang: 'en' });
    assert.strictEqual(apiOne.ok, false);
    assert.strictEqual(apiOne.code, 'TASK_READY_INCOMPLETE', JSON.stringify(apiOne));
    const apiAll = executeTaskCommit(dir, { mode: 'all', lang: 'en' });
    assert.strictEqual(apiAll.ok, false);
    assert.strictEqual(apiAll.code, 'COMMIT_PRECHECK_FAILED', JSON.stringify(apiAll));
    assert.strictEqual(apiAll.blocked[0].code, inc.code);
    assertUnchanged(dir, before, 'executeTaskCommit incomplete ready');

    expectThrow(
      () => previewViewerTaskCommit(dir, { idOrCode: inc.code }, { lang: 'en' }),
      /missing required element/,
      'viewer preview incomplete ready'
    );
    const viewerErr = expectThrow(
      () => commitViewerTask(dir, { idOrCode: inc.code, confirm: true }, { lang: 'en' }),
      /missing required element/,
      'viewer commit incomplete ready'
    );
    assert.strictEqual(viewerErr.statusCode, 400);
    expectThrow(
      () => commitViewerTask(dir, { mode: 'all', confirm: true }, { lang: 'en' }),
      /pre-commit check failed/,
      'viewer commit all incomplete ready'
    );
    assertUnchanged(dir, before, 'viewer commit incomplete ready');
    console.log('[PASS] incomplete ready (skipValidation) is blocked on CLI, API, preview and viewer paths');
  }

  // ---------------------------------------------------------------------------
  // 3. 일괄 커밋 사전 검사: 정상 후보가 있어도 하나라도 실패하면 아무것도 커밋하지 않는다
  // ---------------------------------------------------------------------------
  {
    const dir = makeRepo('batch');
    writeFile(dir, 'good.txt', 'good\n');
    writeFile(dir, 'bad.txt', 'bad\n');
    const good = addTask(dir, completeReady('Good', 'good.txt'));
    const bad = addTask(dir, { title: 'Bad', status: 'ready', purpose: 'p', targets: ['bad.txt'] }, { skipValidation: true });
    const before = snapshot(dir, [good.code, bad.code]);

    const cliAll = runGroupStatusDirect(['--all'], dir);
    assert.strictEqual(cliAll.status, 1, cliAll.stdout + cliAll.stderr);
    assert.ok(cliAll.stderr.includes(bad.code) && !cliAll.stderr.includes(good.code), cliAll.stderr);
    assertUnchanged(dir, before, 'CLI --all mixed batch');

    const apiAll = executeTaskCommit(dir, { mode: 'all', lang: 'en' });
    assert.strictEqual(apiAll.ok, false);
    assert.strictEqual(apiAll.code, 'COMMIT_PRECHECK_FAILED');
    assert.deepStrictEqual(apiAll.committed, []);
    assertUnchanged(dir, before, 'executeTaskCommit all mixed batch');

    // 문제를 고치면 두 태스크 모두 커밋되고 SHA가 기록된다.
    addTask(dir, { uid: bad.uid, results: ['bad.txt: changed'] });
    const fixed = runGroupStatusDirect(['--all'], dir);
    assert.strictEqual(fixed.status, 0, fixed.stdout + fixed.stderr);
    for (const code of [good.code, bad.code]) {
      const state = taskState(dir, code);
      assert.strictEqual(state.status, 'done', `${code} must be done`);
      assert.ok(/^[0-9a-f]{40}$/.test(state.commitSha), `${code} must record a full SHA`);
      assert.strictEqual(runGitFast(dir, ['cat-file', '-t', state.commitSha]), 'commit');
    }
    assert.strictEqual(taskState(dir, bad.code).commitSha, runGitFast(dir, ['rev-parse', 'HEAD']));
    console.log('[PASS] batch pre-check commits nothing when one candidate fails, and commits all once fixed');
  }

  // ---------------------------------------------------------------------------
  // 4. 태스크 미연결 그룹(보조 버킷)과 sharedOnly 그룹
  // ---------------------------------------------------------------------------
  {
    const dir = makeRepo('unlinked');
    writeFile(dir, 'loose.txt', 'loose\n');
    const before = snapshot(dir, []);
    const cli = runGroupStatusDirect(['--commit=1'], dir);
    assert.strictEqual(cli.status, 1, cli.stdout + cli.stderr);
    assert.ok(/not linked to a \[Ready\] task/.test(cli.stderr), cli.stderr);
    assertUnchanged(dir, before, 'CLI --commit=<aux group>');

    // 같은 파일을 Targets로 가진 두 ready 태스크: 먼저 매칭된 태스크가 파일을 독점하지 않고
    // 공유 경로의 두 태스크 모두 구간 검증 대상이다.
    writeFile(dir, 'shared.txt', 'shared\n');
    const owner = addTask(dir, completeReady('Owner', 'shared.txt'));
    const sharer = addTask(
      dir,
      { title: 'Sharer', status: 'ready', purpose: 'p', results: [], targets: ['shared.txt'] },
      { skipValidation: true }
    );
    const beforeShared = snapshot(dir, [owner.code, sharer.code]);
    const preview = previewTaskCommit(dir, { idOrCode: sharer.code, mode: 'single', lang: 'en' });
    assert.strictEqual(preview.sharedOnly, false, JSON.stringify(preview));
    assert.strictEqual(preview.reason, 'ready_incomplete');
    const sharedCli = runGroupStatusDirect([`--commit=${sharer.code}`], dir);
    assert.strictEqual(sharedCli.status, 1, sharedCli.stdout + sharedCli.stderr);
    assertUnchanged(dir, beforeShared, 'CLI --commit=<incomplete sharedOnly>');

    // 필수 항목이 완전해도 귀속 증거가 없으면 파일 전체를 커밋할 수 없다.
    const ownerCommit = runGroupStatusDirect([`--commit=${owner.code}`], dir);
    assert.strictEqual(ownerCommit.status, 1, ownerCommit.stdout + ownerCommit.stderr);
    assertUnchanged(dir, beforeShared, 'CLI --commit=<owner>');
    assert.strictEqual(taskState(dir, owner.code).status, 'ready');
    assert.strictEqual(taskState(dir, sharer.code).status, 'ready', 'incomplete sharer must not be auto-completed');
    console.log('[PASS] unlinked groups and incomplete sharedOnly groups are never committed or auto-completed');
  }

  // ---------------------------------------------------------------------------
  // 5. 분류 이후 상태가 바뀐 경우(커밋 직전 재조회)와 정상 단건 커밋의 SHA 기록
  // ---------------------------------------------------------------------------
  {
    const dir = makeRepo('recheck');
    writeFile(dir, 'late.txt', 'late\n');
    const late = addTask(dir, completeReady('Late', 'late.txt'));
    const preview = previewTaskCommit(dir, { idOrCode: late.code, mode: 'single', lang: 'en' });
    assert.strictEqual(preview.canCommit, true, JSON.stringify(preview));
    // 미리보기 이후 진행 중으로 되돌리면 실행 시점에 다시 읽어 거부한다.
    addTask(dir, { uid: late.uid, status: 'in_progress' });
    const before = snapshot(dir, [late.code]);
    const api = executeTaskCommit(dir, { idOrCode: late.code, mode: 'single', lang: 'en' });
    assert.strictEqual(api.ok, false);
    assertUnchanged(dir, before, 'status changed after preview');

    addTask(dir, { uid: late.uid, status: 'ready' });
    const ok = executeTaskCommit(dir, { idOrCode: late.code, mode: 'single', lang: 'en' });
    assert.strictEqual(ok.ok, true, JSON.stringify(ok));
    const state = taskState(dir, late.code);
    assert.strictEqual(state.status, 'done');
    assert.strictEqual(state.commitSha, runGitFast(dir, ['rev-parse', 'HEAD']));
    assert.ok(state.commitSha.startsWith(ok.committed[0].sha));
    console.log('[PASS] eligibility is re-read right before the commit, and a normal ready commit records the SHA');
  }

  // ---------------------------------------------------------------------------
  // 6. Markdown 저장소: task.md를 다시 읽어 동일하게 판정한다
  // ---------------------------------------------------------------------------
  {
    const dir = makeRepo('markdown', 'markdown');
    writeFile(dir, 'md-wip.txt', 'wip\n');
    writeFile(dir, 'md-inc.txt', 'inc\n');
    writeFile(dir, 'md-ok.txt', 'ok\n');
    const wip = addTask(dir, { title: 'MD WIP', status: 'in_progress', targets: ['md-wip.txt'] });
    const inc = addTask(
      dir,
      { title: 'MD Incomplete', status: 'ready', purpose: 'p', targets: ['md-inc.txt'] },
      { skipValidation: true }
    );
    const okTask = addTask(dir, completeReady('MD Ok', 'md-ok.txt'));
    const before = snapshot(dir, [wip.code, inc.code, okTask.code]);

    const wipCli = runGroupStatusDirect([`--commit=${wip.code}`], dir);
    assert.strictEqual(wipCli.status, 1, wipCli.stdout + wipCli.stderr);
    const incCli = runGroupStatusDirect([`--commit=${inc.code}`], dir);
    assert.strictEqual(incCli.status, 1, incCli.stdout + incCli.stderr);
    assert.ok(/missing required element\(s\): results/.test(incCli.stderr), incCli.stderr);
    const allCli = runGroupStatusDirect(['--all'], dir);
    assert.strictEqual(allCli.status, 1, allCli.stdout + allCli.stderr);
    assertUnchanged(dir, before, 'markdown blocked paths');

    const okCli = runGroupStatusDirect([`--commit=${okTask.code}`], dir);
    assert.strictEqual(okCli.status, 0, okCli.stdout + okCli.stderr);
    const okState = taskState(dir, okTask.code);
    assert.strictEqual(okState.status, 'done');
    assert.ok(okState.commitSha && runGitFast(dir, ['rev-parse', 'HEAD']).startsWith(okState.commitSha.slice(0, 7)));
    assert.strictEqual(taskState(dir, wip.code).status, 'in_progress');
    assert.strictEqual(taskState(dir, inc.code).status, 'ready');
    console.log('[PASS] markdown provider applies the same Ready Gate and commits a complete ready task');
  }
}

run()
  .then(() => {
    console.log('=== Commit Ready Gate Tests Passed ===');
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
