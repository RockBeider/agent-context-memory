/**
 * tests/ready-warnings.test.cjs
 *
 * Ready 필수값 차단과 비차단 경고 회귀 스위트(TSK-Y7V7PQ).
 * - 차단: Purpose·Results·Targets 누락과 공백뿐인 입력은 ready 전환을 막는다(SQLite·Markdown).
 * - 경고(전환은 허용):
 *   - 파일 귀속이 명확한 Results("<Target 경로>: 설명")가 한 파일에 5개를 넘으면 그 파일과 개수를 알린다.
 *     자유 텍스트와 Targets 밖의 경로는 귀속을 추정하지 않는다.
 *   - Git 변경과 맞는 Target이 하나도 없으면 경로와 사유를 알린다. 삭제, 이름 변경 전후 경로, 디렉터리, glob,
 *     공유 파일은 일치로 보고, 이미 커밋된 경로는 일치하지 않는다. 비Git에서는 Git 매칭을 생략한다.
 * - CLI(task add/update), MCP acm_task_upsert, 뷰어 저장 응답이 같은 경고를 전달하고,
 *   ready 상태에서 Results·Targets를 바꾸지 않은 저장에는 경고하지 않는다.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const { initGitRepoFast, runGitFast, runAcmInProcess } = require('./helpers/test-env.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { assessReadyWarnings } = require('../scripts/acm/group-status.cjs');
const { upsertViewerTask } = require('../scripts/acm/viewer/read-model.cjs');
const mcp = require('../scripts/acm/mcp-server.cjs');

console.log('=== Starting Ready Warnings Tests ===');

const tempDirs = [];
let rpcId = 1;
const RESULTS_CODE = 'READY_RESULTS_PER_FILE';
const TARGETS_CODE = 'READY_TARGETS_NO_GIT_CHANGE';

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `acm-ready-warn-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

function writeFile(dir, file, content) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
}

/** 커밋된 파일 위에 수정·삭제·이름 변경·디렉터리 변경을 만든 저장소. committed.txt는 변경 없음. */
function makeRepo(prefix, provider = 'sqlite') {
  const dir = makeTempDir(prefix);
  initGitRepoFast(dir, { branch: 'main' });
  writeFile(dir, '.gitignore', '.agents/\n');
  for (const file of ['a.txt', 'gone.txt', 'old.txt', 'shared.txt', 'committed.txt', 'dir/x.txt', 'dir/y.txt']) {
    writeFile(dir, file, `${file} v0\n`);
  }
  runGitFast(dir, ['add', '.']);
  runGitFast(dir, ['commit', '-q', '-m', 'chore: init']);
  writeFile(dir, 'a.txt', 'a v1\n');
  fs.unlinkSync(path.join(dir, 'gone.txt'));
  runGitFast(dir, ['mv', 'old.txt', 'new.txt']);
  writeFile(dir, 'shared.txt', 'shared v1\n');
  writeFile(dir, 'dir/x.txt', 'x v1\n');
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

function readyTask(targets, results = targets.map((t) => `${t}: changed`)) {
  return { code: 'TSK-TEST01', status: 'ready', purpose: 'p', targets, results };
}

function warn(dir, targets, results) {
  return assessReadyWarnings(dir, readyTask(targets, results), { lang: 'en' });
}

function codes(warnings) {
  return (warnings || []).map((w) => w.code).sort();
}

function numbered(prefix, count) {
  return Array.from({ length: count }, (_, i) => `${prefix} result ${i + 1}`);
}

function expectThrow(fn, pattern, label) {
  let caught = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `${label}: expected an error`);
  assert.ok(pattern.test(String(caught.message)), `${label}: ${caught.message}`);
}

async function callMcp(dir, name, args) {
  const ctx = mcp.createToolContext({ rootDir: dir });
  const resp = await mcp.handleJsonRpcMessage(
    { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: { ...args, rootDir: dir } } },
    ctx
  );
  const result = resp.result;
  return { isError: Boolean(result.isError), body: JSON.parse(result.content[0].text) };
}

async function run() {
  // ---------------------------------------------------------------------------
  // 1. 필수값 누락과 공백뿐인 입력은 ready 전환을 막는다
  // ---------------------------------------------------------------------------
  for (const provider of ['sqlite', 'markdown']) {
    const dir = makeRepo(`block-${provider}`, provider);
    const base = { title: 'Blocked', status: 'ready', purpose: 'p', results: ['a.txt: changed'], targets: ['a.txt'] };
    const cases = [
      ['missing purpose', { purpose: undefined }],
      ['blank purpose', { purpose: '   \t ' }],
      ['missing results', { results: undefined }],
      ['blank results', { results: ['  ', '', '\t'] }],
      ['blank results string', { results: '   ' }],
      ['missing targets', { targets: undefined }],
      ['blank targets', { targets: [' ', '``', ''] }],
    ];
    for (const [label, patch] of cases) {
      const input = { ...base, ...patch };
      for (const key of Object.keys(patch)) if (patch[key] === undefined) delete input[key];
      expectThrow(
        () => withStore(dir, (s) => s.upsertTask(input, { lang: 'en' })),
        /requires all 3 elements/,
        `[${provider}] ${label}`
      );
    }
    // 기존 태스크를 공백 입력으로 ready 전환하는 것도 막는다.
    const todo = withStore(dir, (s) => s.upsertTask({ title: 'Later', status: 'todo' }, { lang: 'en' }));
    expectThrow(
      () =>
        withStore(dir, (s) =>
          s.upsertTask({ code: todo.code, status: 'ready', purpose: ' ', results: [' '], targets: [' '] }, { lang: 'en' })
        ),
      /Missing: purpose, results, targets/,
      `[${provider}] blank transition`
    );
    assert.strictEqual(withStore(dir, (s) => s.getTask(todo.code).status), 'todo');
  }
  console.log('[PASS] missing or whitespace-only Purpose/Results/Targets block the ready transition (SQLite, Markdown)');

  const dir = makeRepo('assess');

  // ---------------------------------------------------------------------------
  // 2. 파일 귀속이 명확한 Results만 파일별로 센다
  // ---------------------------------------------------------------------------
  {
    const six = warn(dir, ['a.txt'], numbered('a.txt:', 6));
    assert.deepStrictEqual(codes(six), [RESULTS_CODE]);
    assert.strictEqual(six[0].file, 'a.txt');
    assert.strictEqual(six[0].count, 6);
    assert.ok(six[0].message.includes('6 Results are attributed to a.txt'), six[0].message);

    assert.deepStrictEqual(codes(warn(dir, ['a.txt'], numbered('a.txt:', 5))), [], 'five results are allowed');

    const backticked = [...numbered('`a.txt`:', 3), ...numbered('a.txt:', 3)];
    assert.deepStrictEqual(codes(warn(dir, ['a.txt'], backticked)), [RESULTS_CODE], 'backticked paths count');

    const freeText = [
      'Updated a.txt handling',
      'a.txt now handles retries',
      'note: a.txt was cleaned up',
      'Refactored the loader in a.txt',
      'Summary: changed a.txt',
      'Fixed a.txt edge case',
    ];
    assert.deepStrictEqual(codes(warn(dir, ['a.txt'], freeText)), [], 'free text is not attributed');

    assert.deepStrictEqual(
      codes(warn(dir, ['a.txt'], numbered('other.txt:', 6))),
      [],
      'paths outside the Targets are not attributed'
    );
    assert.deepStrictEqual(
      codes(warn(dir, ['a.txt', 'shared.txt'], [...numbered('a.txt:', 3), ...numbered('shared.txt:', 3)])),
      [],
      'six results over two files'
    );

    const dirTarget = warn(dir, ['dir/'], numbered('dir/x.txt:', 6));
    assert.deepStrictEqual(codes(dirTarget), [RESULTS_CODE], 'files under a directory target are attributed');
    assert.strictEqual(dirTarget[0].file, 'dir/x.txt');

    const twoFiles = warn(dir, ['a.txt', 'shared.txt'], [...numbered('a.txt:', 6), ...numbered('shared.txt:', 7)]);
    assert.deepStrictEqual(
      twoFiles.map((w) => [w.file, w.count]).sort(),
      [
        ['a.txt', 6],
        ['shared.txt', 7],
      ],
      'one warning per file'
    );
  }
  console.log('[PASS] only Results attributed to a Target path are counted, and more than 5 per file warns');

  // ---------------------------------------------------------------------------
  // 3. Git 변경과 맞는 Target이 하나도 없을 때만 경고한다
  // ---------------------------------------------------------------------------
  {
    const noWarn = [
      ['modified file', ['a.txt']],
      ['deleted file', ['gone.txt']],
      ['rename (new path)', ['new.txt']],
      ['rename (old path)', ['old.txt']],
      ['directory with slash', ['dir/']],
      ['directory without slash', ['dir']],
      ['glob', ['dir/*.txt']],
      ['shared file', ['shared.txt']],
      ['committed path mixed with a changed one', ['committed.txt', 'a.txt']],
    ];
    for (const [label, targets] of noWarn) {
      assert.deepStrictEqual(codes(warn(dir, targets)), [], `${label}: no warning`);
    }

    const committed = warn(dir, ['committed.txt']);
    assert.deepStrictEqual(codes(committed), [TARGETS_CODE], 'already committed path warns');
    assert.deepStrictEqual(committed[0].targets, ['committed.txt']);
    assert.ok(committed[0].message.includes('none of the Targets matches a Git change (committed.txt)'), committed[0].message);

    assert.deepStrictEqual(codes(warn(dir, ['*.md', 'missing/'])), [TARGETS_CODE], 'unmatched glob and directory warn');
    assert.deepStrictEqual(codes(warn(dir, ['dir/y.txt'])), [TARGETS_CODE], 'unchanged file in a changed directory warns');

    // 공유 파일: 두 태스크가 같은 변경 파일을 가리켜도 둘 다 일치로 본다.
    withStore(dir, (s) => {
      s.upsertTask({ title: 'Owner', status: 'ready', purpose: 'p', results: ['shared.txt: x'], targets: ['shared.txt'] });
    });
    assert.deepStrictEqual(codes(warn(dir, ['shared.txt'])), [], 'shared with another ready task');
  }
  console.log('[PASS] Targets warn only when none matches a Git change (deletion, rename, directory, glob, shared, committed)');

  // ---------------------------------------------------------------------------
  // 4. 비Git에서는 Git 매칭을 생략한다(Results 경고는 유지)
  // ---------------------------------------------------------------------------
  {
    const nonGit = makeTempDir('nongit');
    saveConfig(nonGit, { storage: { provider: 'sqlite', markdownProjection: false }, language: 'en' });
    assert.deepStrictEqual(codes(warn(nonGit, ['nothing-here.txt'])), [], 'no Git matching outside Git');
    assert.deepStrictEqual(codes(warn(nonGit, ['a.txt'], numbered('a.txt:', 6))), [RESULTS_CODE]);
  }
  console.log('[PASS] non-Git workspaces skip the Git matching but keep the Results warning');

  // ---------------------------------------------------------------------------
  // 5. CLI, MCP, 뷰어가 경고를 전달하고 전환은 성공한다
  // ---------------------------------------------------------------------------
  {
    const ws = makeRepo('surfaces');
    const results = numbered('a.txt:', 6).map((r) => `--result=${r}`);

    const add = await runAcmInProcess(
      ['task', 'add', 'CLI ready', '--status=ready', '--purpose=p', ...results, '--target=a.txt', '--target=committed.txt', '--json'],
      ws
    );
    assert.strictEqual(add.status, 0, add.stdout + add.stderr);
    const addBody = JSON.parse(add.stdout);
    assert.strictEqual(addBody.task.status, 'ready');
    assert.deepStrictEqual(codes(addBody.warnings), [RESULTS_CODE]);

    const addText = await runAcmInProcess(
      ['task', 'add', 'CLI text', '--status=ready', '--purpose=p', '--result=committed.txt: x', '--target=committed.txt'],
      ws
    );
    assert.strictEqual(addText.status, 0, addText.stdout + addText.stderr);
    assert.ok(addText.stdout.includes('none of the Targets matches a Git change (committed.txt)'), addText.stdout);

    // in_progress -> ready 전환 시 경고, 이후 제목만 바꾸면 경고하지 않는다.
    const todo = withStore(ws, (s) =>
      s.upsertTask({ title: 'CLI update', status: 'in_progress', purpose: 'p', results: ['x: y'], targets: ['committed.txt'] })
    );
    const toReady = await runAcmInProcess(['task', 'update', todo.code, '--status=ready', '--json'], ws);
    assert.strictEqual(toReady.status, 0, toReady.stdout + toReady.stderr);
    const toReadyBody = JSON.parse(toReady.stdout);
    assert.strictEqual(toReadyBody.task.status, 'ready');
    assert.deepStrictEqual(codes(toReadyBody.warnings), [TARGETS_CODE]);

    const retitle = await runAcmInProcess(['task', 'update', todo.code, '--title=Renamed', '--json'], ws);
    assert.strictEqual(retitle.status, 0, retitle.stdout + retitle.stderr);
    assert.strictEqual(JSON.parse(retitle.stdout).warnings, undefined, 'no re-check without Results/Targets change');

    const retarget = await runAcmInProcess(['task', 'update', todo.code, '--target=a.txt', '--json'], ws);
    assert.strictEqual(JSON.parse(retarget.stdout).warnings, undefined, 'fixed targets clear the warning');
    console.log('[PASS] CLI task add/update report Ready warnings and keep the transition');

    const mcpRes = await callMcp(ws, 'acm_task_upsert', {
      title: 'MCP ready',
      status: 'ready',
      purpose: 'p',
      results: numbered('a.txt:', 6),
      targets: ['committed.txt'],
    });
    assert.strictEqual(mcpRes.isError, false, JSON.stringify(mcpRes.body));
    assert.strictEqual(mcpRes.body.task.status, 'ready');
    assert.deepStrictEqual(codes(mcpRes.body.warnings), [TARGETS_CODE]);
    const mcpOk = await callMcp(ws, 'acm_task_upsert', {
      title: 'MCP clean',
      status: 'ready',
      purpose: 'p',
      results: ['a.txt: changed'],
      targets: ['a.txt'],
    });
    assert.strictEqual(mcpOk.body.warnings, undefined, 'clean ready task has no warnings');
    console.log('[PASS] MCP acm_task_upsert reports Ready warnings');

    const viewer = upsertViewerTask(
      ws,
      { title: 'Viewer ready', status: 'ready', purpose: 'p', results: numbered('a.txt:', 6), targets: ['a.txt'] },
      { lang: 'en' }
    );
    assert.strictEqual(viewer.ok, true);
    assert.deepStrictEqual(codes(viewer.warnings), [RESULTS_CODE]);
    console.log('[PASS] viewer task save reports Ready warnings');
  }
}

run()
  .then(() => {
    console.log('=== Ready Warnings Tests Passed ===');
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const d of tempDirs) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch (_) {
        // ignore
      }
    }
  });
