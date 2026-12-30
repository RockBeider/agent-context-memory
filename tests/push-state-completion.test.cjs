/**
 * tests/push-state-completion.test.cjs
 *
 * acm commit 밖의 commit 유형 완료(CLI acm task complete --sha, MCP acm_task_complete, 뷰어 완료)도
 * acm commit과 같은 초기 push_state 판정(resolveInitialPushState)을 적용하는지 검증한다.
 * - 원격 있음: commit 유형 완료는 pending(커밋 완료·푸시 대기)으로 기록되고, 푸시 후 판정에서 pushed로 전환된다.
 * - 원격 없음: commit 유형 완료는 null(즉시 완료)로 기록된다.
 * - manual·parent 완료는 push_state를 설정하지 않는다.
 * - Markdown 저장소는 push 추적이 없으므로 commit 완료 후에도 push_state가 없다(acm commit Markdown 경로와 같음).
 * - SQLite 상태의 Markdown 투영은 커밋 완료 태스크를 오류 없이 출력한다.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const { initGitRepoFast, runGitFast, runAcmInProcess } = require('./helpers/test-env.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { projectTasksToMarkdown } = require('../scripts/acm/storage/markdown-bridge.cjs');
const { reconcilePushState, clearPushStateCache } = require('../scripts/acm/push-state.cjs');
const { completeViewerTask, listViewerItems } = require('../scripts/acm/viewer/read-model.cjs');
const mcp = require('../scripts/acm/mcp-server.cjs');

console.log('=== Starting Push State Completion Tests ===');

const tempDirs = [];

function makeWorkspace(prefix, { remote = false, provider = 'sqlite' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `acm-push-complete-${prefix}-`));
  tempDirs.push(root);
  const dir = path.join(root, 'work');
  let remoteUrl = null;
  if (remote) {
    remoteUrl = path.join(root, 'remote.git');
    fs.mkdirSync(remoteUrl, { recursive: true });
    runGitFast(remoteUrl, ['init', '-q', '--bare']);
  }
  initGitRepoFast(dir, { branch: 'main', ...(remoteUrl ? { remoteUrl } : {}) });
  fs.writeFileSync(path.join(dir, '.gitignore'), '.agents/\n');
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base\n');
  runGitFast(dir, ['add', '.']);
  runGitFast(dir, ['commit', '-q', '-m', 'chore: init']);
  if (remote) runGitFast(dir, ['push', '-q', '-u', 'origin', 'main']);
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

function addTask(dir, input) {
  return withStore(dir, (s) => s.upsertTask(input));
}

function addReadyTask(dir, title, file) {
  return addTask(dir, {
    title,
    status: 'ready',
    purpose: `${title} purpose`,
    results: [`${file}: changed`],
    targets: [file],
  });
}

function commitFile(dir, file) {
  fs.writeFileSync(path.join(dir, file), `${file}\n`);
  runGitFast(dir, ['add', file]);
  runGitFast(dir, ['commit', '-q', '-m', `feat: ${file}`]);
  return runGitFast(dir, ['rev-parse', 'HEAD']);
}

function pushStateOf(dir, code) {
  return withStore(dir, (s) => {
    const task = s.getTask(code);
    return { status: task.status, completionType: task.completionType || null, pushState: task.pushState || null };
  });
}

function lastJson(text) {
  return JSON.parse(String(text).trim());
}

async function callMcpComplete(dir, args, id) {
  const ctx = mcp.createToolContext({ rootDir: dir });
  const response = await mcp.handleJsonRpcMessage(
    {
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'acm_task_complete', arguments: { ...args, rootDir: dir } },
    },
    ctx
  );
  const result = response.result;
  assert.ok(!result.isError, JSON.stringify(result));
  return JSON.parse(result.content[0].text);
}

async function run() {
  // ---------------------------------------------------------------------------
  // 1. 원격 있음: CLI·MCP·뷰어의 commit 유형 완료는 pending, 푸시 후 pushed로 전환
  // ---------------------------------------------------------------------------
  {
    const dir = makeWorkspace('remote', { remote: true });

    const cliTask = addReadyTask(dir, 'CLI commit', 'cli.txt');
    const cliSha = commitFile(dir, 'cli.txt');
    const cliJson = await runAcmInProcess(['task', 'complete', cliTask.code, `--sha=${cliSha}`, '--json'], dir);
    assert.strictEqual(cliJson.status, 0, cliJson.stderr);
    assert.strictEqual(lastJson(cliJson.stdout).task.pushState, 'pending');
    assert.deepStrictEqual(pushStateOf(dir, cliTask.code), {
      status: 'done',
      completionType: 'commit',
      pushState: 'pending',
    });

    // 텍스트 출력은 acm commit과 같은 '커밋 완료(푸시 대기)' 안내를 덧붙인다.
    const cliTextTask = addReadyTask(dir, 'CLI commit text', 'cli-text.txt');
    const cliTextSha = commitFile(dir, 'cli-text.txt');
    const cliText = await runAcmInProcess(['task', 'complete', cliTextTask.code, `--sha=${cliTextSha}`], dir);
    assert.strictEqual(cliText.status, 0, cliText.stderr);
    assert.ok(cliText.stdout.includes(`[Committed] ${cliTextTask.code}`), cliText.stdout);

    const mcpTask = addReadyTask(dir, 'MCP commit', 'mcp.txt');
    const mcpSha = commitFile(dir, 'mcp.txt');
    const mcpResult = await callMcpComplete(dir, { idOrCode: mcpTask.code, commitSha: mcpSha }, 1);
    assert.strictEqual(mcpResult.completionType, 'commit');
    assert.strictEqual(mcpResult.task.pushState, 'pending');

    const viewerTask = addReadyTask(dir, 'Viewer commit', 'viewer.txt');
    const viewerSha = commitFile(dir, 'viewer.txt');
    const viewerResult = completeViewerTask(
      dir,
      { idOrCode: viewerTask.code, confirm: true, commitSha: viewerSha },
      { lang: 'en' }
    );
    assert.strictEqual(viewerResult.task.completionType, 'commit');
    assert.strictEqual(viewerResult.task.pushState, 'pending');
    assert.strictEqual(viewerResult.task.statusLabel, 'Committed');

    const codes = [cliTask.code, cliTextTask.code, mcpTask.code, viewerTask.code].sort();
    const unpushed = listViewerItems(dir, { tab: 'tasks', status: 'unpushed', lang: 'en' });
    assert.deepStrictEqual(unpushed.items.map((it) => it.code).sort(), codes);
    console.log('[PASS] CLI, MCP and viewer commit completions record pending push state when a remote exists');

    // manual·parent 완료는 원격이 있어도 push_state를 설정하지 않는다.
    const manualTask = addTask(dir, { title: 'Manual', status: 'in_progress' });
    const manualJson = await runAcmInProcess(
      ['task', 'complete', manualTask.code, '--reason=Research only', '--approved', '--json'],
      dir
    );
    assert.strictEqual(manualJson.status, 0, manualJson.stderr);
    assert.deepStrictEqual(pushStateOf(dir, manualTask.code), {
      status: 'done',
      completionType: 'manual',
      pushState: null,
    });
    const parent = addTask(dir, { title: 'Parent', status: 'in_progress' });
    const child = addTask(dir, { title: 'Child', status: 'in_progress', parentCode: parent.code });
    await callMcpComplete(dir, { idOrCode: child.code, approved: true, reason: 'Child verified' }, 2);
    const parentResult = await callMcpComplete(dir, { idOrCode: parent.code, approved: true }, 3);
    assert.strictEqual(parentResult.completionType, 'parent');
    assert.strictEqual(parentResult.task.pushState, null);
    console.log('[PASS] manual and parent completions leave push state unset');

    // 푸시 전 판정은 변화 없음 → 푸시 후 모두 pushed로 전환
    clearPushStateCache();
    const before = withStore(dir, (s) => reconcilePushState(dir, s, { force: true }));
    assert.strictEqual(before.error, null);
    assert.strictEqual(before.pushed.length, 0);
    runGitFast(dir, ['push', '-q', 'origin', 'main']);
    const after = withStore(dir, (s) => reconcilePushState(dir, s, { force: true }));
    assert.strictEqual(after.error, null);
    assert.deepStrictEqual(after.pushed.map((p) => p.code).sort(), codes);
    for (const code of codes) {
      assert.strictEqual(pushStateOf(dir, code).pushState, 'pushed', `${code} must be pushed`);
    }
    assert.strictEqual(pushStateOf(dir, manualTask.code).pushState, null);

    // SQLite 상태의 Markdown 투영은 완료 태스크를 오류 없이 출력한다.
    const { completedFile } = withStore(dir, (s) => projectTasksToMarkdown(dir, s, { lang: 'en', fullExport: true }));
    const completedMd = fs.readFileSync(completedFile, 'utf-8');
    for (const code of codes) assert.ok(completedMd.includes(code), `${code} must be projected`);
    console.log('[PASS] committed tasks switch to pushed after push and project to Markdown');
  }

  // ---------------------------------------------------------------------------
  // 2. 원격 없음: commit 유형 완료는 즉시 완료(null)
  // ---------------------------------------------------------------------------
  {
    const dir = makeWorkspace('no-remote');
    const task = addReadyTask(dir, 'Local commit', 'local.txt');
    const sha = commitFile(dir, 'local.txt');
    const cli = await runAcmInProcess(['task', 'complete', task.code, `--sha=${sha}`], dir);
    assert.strictEqual(cli.status, 0, cli.stderr);
    assert.ok(!cli.stdout.includes('[Committed]'), cli.stdout);
    assert.deepStrictEqual(pushStateOf(dir, task.code), {
      status: 'done',
      completionType: 'commit',
      pushState: null,
    });
    console.log('[PASS] commit completion without a remote is done immediately');
  }

  // ---------------------------------------------------------------------------
  // 3. Markdown 저장소: push 추적이 없으므로 commit 완료 후에도 push_state 없음
  // ---------------------------------------------------------------------------
  {
    const dir = makeWorkspace('markdown', { remote: true, provider: 'markdown' });
    const task = addReadyTask(dir, 'Markdown commit', 'md.txt');
    const sha = commitFile(dir, 'md.txt');
    const completed = withStore(dir, (s) =>
      s.completeTask(task.code, sha, { lang: 'en', enforceCompletionPolicy: true, completion: {} })
    );
    assert.strictEqual(completed.status, 'done');
    assert.strictEqual(completed.completionType, 'commit');
    assert.ok(!completed.pushState, 'markdown provider does not track push state');
    const reconcile = withStore(dir, (s) => reconcilePushState(dir, s, { force: true }));
    assert.strictEqual(reconcile.skipped, 'unsupported');
    console.log('[PASS] markdown provider commit completion keeps no push state, same as acm commit');
  }
}

run()
  .then(() => {
    console.log('=== Push State Completion Tests Passed ===');
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    clearPushStateCache();
    for (const dir of tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (_) {
        // ignore
      }
    }
  });
