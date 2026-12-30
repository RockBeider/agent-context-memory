/**
 * tests/commit-conflict-check.test.cjs
 *
 * 커밋 충돌 마커 판정 회귀 스위트(TSK-KFB9WP).
 * 일반 인덱스 경로와 임시 인덱스 경로(디스크에 남기는 git rm --cached)에서 각각 확인한다.
 * - 일반 변경, 줄 끝 공백·Markdown 줄바꿈 등 공백 문제는 커밋을 막지 않는다.
 * - 실제 충돌 마커는 COMMIT_CONFLICT_MARKERS로 막고, 인덱스는 커밋 직전 상태를 유지한다.
 * - 파일 내용의 "leftover conflict marker" 문자열(+ 줄 끝 공백)은 충돌로 오인하지 않는다.
 *   .gitattributes의 whitespace 속성이 공백 검사를 다시 켜도 마찬가지다.
 * - 검사 명령 실패는 COMMIT_CHECK_FAILED로 막는다(검사 실행기를 바꿔 끼워 같은 프로세스에서 재현).
 * - 일괄 사전 검사도 같은 판정을 쓴다.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const { initGitRepoFast, runGitFast } = require('./helpers/test-env.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const {
  previewTaskCommit,
  executeTaskCommit,
  setConflictCheckRunnerForTest,
} = require('../scripts/acm/group-status.cjs');

console.log('=== Starting Commit Conflict Check Tests ===');

const tempDirs = [];
const KEEP_FILE = 'keep.txt';

const CONFLICT_CONTENT = '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> feature\n';
// 줄 끝 공백, Markdown 줄바꿈(두 칸), 탭 앞 공백, 공백만 있는 줄, 파일 끝 빈 줄
const WHITESPACE_CONTENT = '# Notes\n\nfirst line  \nsecond line\t\n  \tindented\n   \nlast\n\n\n';
// Git 진단처럼 보이는 일반 문자열 + 줄 끝 공백
const MARKER_STRING_CONTENT =
  'Git prints "leftover conflict marker" for real markers. \nnote.txt:1: leftover conflict marker \n+leftover conflict marker  \n';

function makeRepo(prefix, { tempIndex = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `acm-conflict-check-${prefix}-`));
  tempDirs.push(dir);
  initGitRepoFast(dir, { branch: 'main' });
  fs.writeFileSync(path.join(dir, '.gitignore'), '.agents/\n');
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base\n');
  fs.writeFileSync(path.join(dir, KEEP_FILE), 'keep\n');
  runGitFast(dir, ['add', '.']);
  runGitFast(dir, ['commit', '-q', '-m', 'chore: init']);
  saveConfig(dir, { storage: { provider: 'sqlite', markdownProjection: false }, language: 'en' });
  if (tempIndex) {
    // 디스크에는 남기고 추적만 끊는다. 무시 목록에 넣어 미추적 항목으로 다시 잡히지 않게 한다.
    fs.appendFileSync(path.join(dir, '.git', 'info', 'exclude'), `\n${KEEP_FILE}\n`);
    runGitFast(dir, ['rm', '-q', '--cached', KEEP_FILE]);
  }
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

function addReady(dir, title, targets) {
  return withStore(dir, (s) =>
    s.upsertTask({
      title,
      status: 'ready',
      purpose: `${title} purpose`,
      results: targets.map((t) => `${t}: changed`),
      targets,
    })
  );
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

function snapshot(dir, codes) {
  return {
    head: head(dir),
    index: runGitFast(dir, ['ls-files', '-s']),
    staged: runGitFast(dir, ['diff', '--cached', '--name-status']),
    tasks: codes.map((code) => ({ code, ...taskState(dir, code) })),
  };
}

function commitPaths(dir, sha) {
  return runGitFast(dir, ['show', '--name-status', '--pretty=format:', sha])
    .split('\n')
    .map((l) => l.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .sort();
}

/** 대상 파일 하나(임시 인덱스 경로면 keep.txt 추적 해제 포함)를 ready 작업으로 만든다. */
function prepare(prefix, mode, file, content) {
  const tempIndex = mode === 'temp';
  const dir = makeRepo(`${prefix}-${mode}`, { tempIndex });
  fs.writeFileSync(path.join(dir, file), content);
  const targets = tempIndex ? [file, KEEP_FILE] : [file];
  const task = addReady(dir, `${prefix} ${mode}`, targets);
  return { dir, task, tempIndex };
}

function expectCommitted({ dir, task, tempIndex }, file, label) {
  const before = head(dir);
  const res = executeTaskCommit(dir, { idOrCode: task.code, mode: 'single', lang: 'en' });
  assert.strictEqual(res.ok, true, `${label}: commit must succeed\n${res.error || ''}`);
  const sha = head(dir);
  assert.notStrictEqual(sha, before, `${label}: HEAD must advance`);
  const expected = [`A ${file}`, ...(tempIndex ? [`D ${KEEP_FILE}`] : [])].sort();
  assert.deepStrictEqual(commitPaths(dir, sha), expected, `${label}: committed paths`);
  if (tempIndex) {
    assert.ok(fs.existsSync(path.join(dir, KEEP_FILE)), `${label}: untracked file stays on disk`);
  }
  assert.strictEqual(taskState(dir, task.code).status, 'done', `${label}: task archived`);
}

function expectBlocked({ dir, task, tempIndex }, code, label) {
  const before = snapshot(dir, [task.code]);
  const res = executeTaskCommit(dir, { idOrCode: task.code, mode: 'single', lang: 'en' });
  assert.strictEqual(res.ok, false, `${label}: commit must be blocked`);
  assert.strictEqual(res.code, code, `${label}: error code\n${res.error}`);
  // 임시 인덱스 경로는 실제 인덱스를 바꾸기 전에 멈추고, 일반 경로는 대상의 스테이징을 되돌린다.
  assert.strictEqual(res.indexState, tempIndex ? 'unchanged' : 'restored', `${label}: index state`);
  assert.deepStrictEqual(snapshot(dir, [task.code]), before, `${label}: HEAD/index/task must stay unchanged`);
  assert.strictEqual(taskState(dir, task.code).status, 'ready', `${label}: task stays ready`);
  return res;
}

function withRunner(runner, fn) {
  const previous = setConflictCheckRunnerForTest(runner);
  try {
    return fn();
  } finally {
    setConflictCheckRunnerForTest(previous);
  }
}

const failingRunners = [
  {
    name: 'git exits 128',
    runner: () => ({ status: 128, stdout: '', stderr: 'fatal: simulated check failure\n' }),
    detail: 'simulated check failure',
  },
  {
    name: 'spawn error',
    runner: () => ({ status: null, stdout: '', stderr: '', error: new Error('spawn simulated ENOENT') }),
    detail: 'spawn simulated ENOENT',
  },
  {
    name: 'runner throws',
    runner: () => {
      throw new Error('simulated runner crash');
    },
    detail: 'simulated runner crash',
  },
  {
    name: 'problems reported without readable diagnostics',
    runner: () => ({ status: 2, stdout: 'garbled output\n', stderr: '' }),
    detail: 'garbled output',
  },
];

function run() {
  for (const mode of ['normal', 'temp']) {
    // 1. 일반 변경
    expectCommitted(prepare('plain', mode, 'plain.txt', 'hello\nworld\n'), 'plain.txt', `[${mode}] plain change`);
    console.log(`[PASS] [${mode}] a plain change commits`);

    // 2. 줄 끝 공백·Markdown 줄바꿈 등 공백 문제
    expectCommitted(prepare('ws', mode, 'notes.md', WHITESPACE_CONTENT), 'notes.md', `[${mode}] whitespace`);
    console.log(`[PASS] [${mode}] trailing whitespace and Markdown line breaks do not block the commit`);

    // 3. 실제 충돌 마커
    {
      const ctx = prepare('conflict', mode, 'conflict.txt', CONFLICT_CONTENT);
      const res = expectBlocked(ctx, 'COMMIT_CONFLICT_MARKERS', `[${mode}] real conflict`);
      assert.ok(res.error.includes('conflict.txt:1: leftover conflict marker'), res.error);
      assert.ok(res.error.includes('conflict.txt:5: leftover conflict marker'), res.error);
      console.log(`[PASS] [${mode}] real conflict markers block the commit and keep the index`);
    }

    // 4. "leftover conflict marker" 문자열 + 줄 끝 공백
    expectCommitted(
      prepare('marker-string', mode, 'note.txt', MARKER_STRING_CONTENT),
      'note.txt',
      `[${mode}] marker string`
    );
    {
      // .gitattributes(whitespace 속성)가 공백 검사를 다시 켜서 Git이 해당 줄 내용을 "+"로 출력해도 통과한다.
      const ctx = prepare('marker-attr', mode, 'note.txt', MARKER_STRING_CONTENT);
      fs.writeFileSync(path.join(ctx.dir, '.git', 'info', 'attributes'), '* whitespace=trailing-space,space-before-tab\n');
      expectCommitted(ctx, 'note.txt', `[${mode}] marker string with whitespace attribute`);
    }
    console.log(`[PASS] [${mode}] the plain text "leftover conflict marker" with trailing spaces is not a conflict`);

    // 5. 검사 명령 실패
    for (const failing of failingRunners) {
      const ctx = prepare(`check-fail`, mode, 'plain.txt', 'hello\n');
      const res = withRunner(failing.runner, () => expectBlocked(ctx, 'COMMIT_CHECK_FAILED', `[${mode}] ${failing.name}`));
      assert.ok(res.error.includes('Could not check the commit targets for conflict markers'), res.error);
      assert.ok(res.error.includes(failing.detail), `[${mode}] ${failing.name}: detail\n${res.error}`);
      // 실행기를 되돌리면 같은 작업이 커밋된다.
      expectCommitted(ctx, 'plain.txt', `[${mode}] ${failing.name} retry`);
    }
    console.log(`[PASS] [${mode}] a failing check command blocks the commit as COMMIT_CHECK_FAILED`);
  }

  // 6. 일괄 사전 검사
  {
    const dir = makeRepo('batch-pass');
    fs.writeFileSync(path.join(dir, 'notes.md'), WHITESPACE_CONTENT);
    fs.writeFileSync(path.join(dir, 'note.txt'), MARKER_STRING_CONTENT);
    const A = addReady(dir, 'Batch whitespace', ['notes.md']);
    const B = addReady(dir, 'Batch marker string', ['note.txt']);
    const preview = previewTaskCommit(dir, { mode: 'all', lang: 'en' });
    assert.ok(!preview.blockedMessage, `batch preview must not be blocked\n${preview.blockedMessage || ''}`);
    const res = executeTaskCommit(dir, { mode: 'all', lang: 'en' });
    assert.strictEqual(res.ok, true, res.error);
    assert.deepStrictEqual(res.committed.map((c) => c.code).sort(), [A.code, B.code].sort());
    console.log('[PASS] batch pre-check passes whitespace and the plain marker string');
  }
  {
    const dir = makeRepo('batch-fail');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n');
    const A = addReady(dir, 'Batch A', ['a.txt']);
    const B = addReady(dir, 'Batch B', ['b.txt']);
    const before = snapshot(dir, [A.code, B.code]);
    withRunner(failingRunners[0].runner, () => {
      const preview = previewTaskCommit(dir, { mode: 'all', lang: 'en' });
      assert.ok(
        String(preview.blockedMessage || '').includes('could not check the commit targets for conflict markers'),
        `batch preview must report the failed check\n${JSON.stringify(preview)}`
      );
      const res = executeTaskCommit(dir, { mode: 'all', lang: 'en' });
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.code, 'COMMIT_PRECHECK_FAILED');
      assert.deepStrictEqual(res.committed, []);
      assert.deepStrictEqual(
        res.blocked.map((b) => [b.code, b.reason]).sort(),
        [
          [A.code, 'COMMIT_CHECK_FAILED'],
          [B.code, 'COMMIT_CHECK_FAILED'],
        ].sort()
      );
      assert.ok(res.error.includes('simulated check failure'), res.error);
    });
    assert.deepStrictEqual(snapshot(dir, [A.code, B.code]), before, 'batch check failure: nothing changes');
    const retry = executeTaskCommit(dir, { mode: 'all', lang: 'en' });
    assert.strictEqual(retry.ok, true, retry.error);
    console.log('[PASS] batch pre-check blocks every candidate when the check command fails');
  }
}

try {
  run();
  console.log('=== Commit Conflict Check Tests Passed ===');
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  setConflictCheckRunnerForTest(null);
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      // ignore
    }
  }
}
