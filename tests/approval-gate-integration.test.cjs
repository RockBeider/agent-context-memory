/**
 * tests/approval-gate-integration.test.cjs
 *
 * 커밋 승인과 상태 전환 통합 회귀 스위트(TSK-CSPV4E).
 * {Git, 비Git} x {SQLite, Markdown} 격리 작업 공간마다 네 진입점을 같은 시나리오로 실행한다.
 *   - cli     : 실제 CLI 실행 파일(bin/agent-context-memory.js) — acm commit, task update, task complete
 *   - mcp     : MCP 도구 — acm_task_upsert, acm_task_complete
 *   - mcp-app : MCP 앱 데이터 브리지 — acm_viewer_data(task_commit, task_upsert, task_complete)
 *   - http    : 뷰어 HTTP 서버 — /api/tasks/commit, /api/tasks, /api/tasks/complete
 * 시나리오:
 *   1. 진행 중 작업의 개별 커밋 거부
 *   2. 필수값(Purpose·Results·Targets)이 빠진 ready의 개별·일괄 커밋 거부
 *   3. 무단 직접 완료 거부(done 직접 지정, 승인·사유 없는 완료, ready가 아닌 작업의 커밋 완료 주장)
 *   4. 정상 ready 커밋 성공(acm commit 개별·일괄, 이미 만든 커밋 SHA로 commit 유형 완료) — Git 전용
 *   5. 승인과 사유를 갖춘 수동 완료 성공
 * 거부는 종료 코드·API 응답(오류 코드 포함)을 확인하고 실행 전후 HEAD, 인덱스 전체, 저장된 상태·SHA·완료 유형이
 * 바뀌지 않았는지 대조한다. 성공은 기록된 SHA·완료 유형과 커밋 내용, 무관한 스테이징 보존을 확인한다.
 * 시나리오마다 별도 임시 작업 공간을 쓰므로 환경·시나리오를 동시에 실행한다(CLI는 비동기 자식 프로세스로 띄운다).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const assert = require('assert');
const { spawn } = require('child_process');

const { initGitRepoFast, runGitFast, CLI_PATH, FAST_GIT_ENV } = require('./helpers/test-env.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { startViewerServer } = require('../scripts/acm/ui-viewer.cjs');
const mcp = require('../scripts/acm/mcp-server.cjs');

console.log('=== Starting Approval Gate Integration Tests ===');

const ENVIRONMENTS = [
  { name: 'git/sqlite', git: true, provider: 'sqlite' },
  { name: 'git/markdown', git: true, provider: 'markdown' },
  { name: 'non-git/sqlite', git: false, provider: 'sqlite' },
  { name: 'non-git/markdown', git: false, provider: 'markdown' },
];

const NOT_READY_RE = /only \[Ready\] tasks can be committed/;
const MISSING_RESULTS_RE = /missing required element\(s\): results/;
const PRECHECK_RE = /pre-commit check failed/;
const CLI_NON_GIT_RE = /Non-Git environment detected; skipping Git commit/;
const VIEWER_NON_GIT_RE = /Git/;

const tempDirs = [];
let rpcId = 1;

// ---------------------------------------------------------------------------
// 작업 공간과 상태 캡처
// ---------------------------------------------------------------------------

async function createWorkspace(env, label) {
  const slug = `${env.name.replace('/', '-')}-${label}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `acm-approval-${slug}-`));
  tempDirs.push(dir);
  if (env.git) {
    initGitRepoFast(dir, { branch: 'main' });
    fs.writeFileSync(path.join(dir, '.gitignore'), '.agents/\n');
    fs.writeFileSync(path.join(dir, 'base.txt'), 'base\n');
    runGitFast(dir, ['add', '.']);
    runGitFast(dir, ['commit', '-q', '-m', 'chore: init']);
  }
  saveConfig(dir, {
    storage: env.provider === 'sqlite' ? { provider: 'sqlite', markdownProjection: false } : { provider: env.provider },
    language: 'en',
  });
  const ws = {
    env,
    dir,
    ctx: mcp.createToolContext({ rootDir: dir }),
    srv: await startViewerServer(dir, { port: 0, lang: 'en' }),
  };
  ws.adapters = createAdapters(ws);
  return ws;
}

function withStore(dir, fn) {
  const store = createMemoryStore(dir, { lang: 'en', skipProjection: true });
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

function addTask(ws, input, options = {}) {
  return withStore(ws.dir, (s) => s.upsertTask(input, options));
}

function writeFile(ws, file, content = `${file}\n`) {
  fs.writeFileSync(path.join(ws.dir, file), content);
}

function stageUnrelated(ws, file) {
  writeFile(ws, file, 'unrelated staged change\n');
  if (ws.env.git) runGitFast(ws.dir, ['add', file]);
}

function readTaskState(store, code) {
  const task = store.getTask(code);
  return {
    status: task.status,
    commitSha: task.commitSha || null,
    completionType: task.completionType || null,
    completionReason: task.completionReason || null,
  };
}

function taskState(ws, code) {
  return withStore(ws.dir, (s) => readTaskState(s, code));
}

/**
 * HEAD 커밋 SHA. 동기 git 호출을 줄이려고 .git의 HEAD·브랜치 ref 파일을 직접 읽고, 없으면 git으로 확인한다.
 */
function head(ws) {
  const gitDir = path.join(ws.dir, '.git');
  const headRef = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf-8').trim();
  if (!headRef.startsWith('ref: ')) return headRef;
  const refPath = path.join(gitDir, ...headRef.slice('ref: '.length).split('/'));
  return fs.existsSync(refPath) ? fs.readFileSync(refPath, 'utf-8').trim() : runGitFast(ws.dir, ['rev-parse', 'HEAD']);
}

/** HEAD, 인덱스 전체(모든 엔트리의 모드·blob·경로이므로 스테이징 변경을 포함), 지정 태스크의 상태·SHA·완료 유형을 캡처한다. */
function capture(ws, codes) {
  const git = ws.env.git;
  return {
    head: git ? head(ws) : null,
    index: git ? runGitFast(ws.dir, ['ls-files', '-s']) : null,
    tasks: withStore(ws.dir, (s) => codes.map((code) => ({ code, ...readTaskState(s, code) }))),
  };
}

function commitPaths(ws, sha) {
  return runGitFast(ws.dir, ['show', '--name-only', '--pretty=format:', sha])
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .sort();
}

// ---------------------------------------------------------------------------
// 진입점 어댑터: 각 응답을 { ok, code, message, body }로 정규화한다
// ---------------------------------------------------------------------------

/** 실제 CLI 실행 파일을 비동기 자식 프로세스로 실행한다(다른 환경의 시나리오와 동시에 진행할 수 있게). */
function runCliAsync(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd,
      shell: false,
      env: { ...process.env, ...FAST_GIT_ENV },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf-8');
    child.stderr.setEncoding('utf-8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end();
  });
}

function fromCli(res) {
  const stderr = String(res.stderr || '');
  let body = null;
  try {
    body = JSON.parse(stderr.trim().split('\n').pop());
  } catch (_) {
    body = null;
  }
  return {
    ok: res.status === 0,
    exitCode: res.status,
    code: body && typeof body.code === 'string' ? body.code : null,
    message: `${res.stdout || ''}\n${stderr}`,
    body,
  };
}

function fromMcp(result) {
  if (result && result.isError) {
    const body = JSON.parse(result.content[0].text);
    return { ok: false, code: body.code || null, message: body.error || '', body };
  }
  return { ok: true, code: null, message: '', body: result ? result.structuredContent || null : null };
}

function requestJson(srv, route, body) {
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
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (_) {
            json = null;
          }
          resolve({ status: res.statusCode, json, text });
        });
      }
    );
    req.on('error', reject);
    req.end(payload);
  });
}

function fromHttp(res) {
  const body = res.json || {};
  return {
    ok: res.status === 200 && body.ok !== false,
    httpStatus: res.status,
    code: typeof body.code === 'string' ? body.code : null,
    message: body.error || res.text,
    body,
  };
}

function cliCompleteFlags(req) {
  const flags = [];
  if (req.sha) flags.push(`--sha=${req.sha}`);
  if (req.type) flags.push(`--type=${req.type}`);
  if (req.reason !== undefined) flags.push(`--reason=${req.reason}`);
  if (req.approved) flags.push('--approved');
  return flags;
}

function viewerCompletePayload(code, req) {
  return {
    idOrCode: code,
    confirm: req.approved === true,
    ...(req.reason !== undefined ? { reason: req.reason } : {}),
    ...(req.sha ? { commitSha: req.sha } : {}),
    ...(req.type ? { completionType: req.type } : {}),
  };
}

function createAdapters(ws) {
  const cli = async (args) => fromCli(await runCliAsync(args, ws.dir));
  const callTool = async (name, args) => {
    const resp = await mcp.handleJsonRpcMessage(
      { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: { ...args, rootDir: ws.dir } } },
      ws.ctx
    );
    return fromMcp(resp.result);
  };
  const viewerData = (action, payload) => callTool('acm_viewer_data', { action, payload });
  const post = async (route, body) => fromHttp(await requestJson(ws.srv, route, body));

  return [
    {
      name: 'cli',
      commit: (code) => cli(['commit', `--commit=${code}`]),
      commitAll: () => cli(['commit', '--all']),
      setDone: (code) => cli(['task', 'update', code, '--status=done', '--json']),
      complete: (code, req) => cli(['task', 'complete', code, ...cliCompleteFlags(req), '--json']),
    },
    {
      name: 'mcp',
      commit: null,
      commitAll: null,
      setDone: (code) => callTool('acm_task_upsert', { idOrCode: code, status: 'done' }),
      complete: (code, req) =>
        callTool('acm_task_complete', {
          idOrCode: code,
          ...(req.sha ? { commitSha: req.sha } : {}),
          ...(req.type ? { completionType: req.type } : {}),
          ...(req.reason !== undefined ? { reason: req.reason } : {}),
          ...(req.approved ? { approved: true } : {}),
        }),
    },
    {
      name: 'mcp-app',
      commit: (code) => viewerData('task_commit', { mode: 'single', idOrCode: code, confirm: true }),
      commitAll: () => viewerData('task_commit', { mode: 'all', confirm: true }),
      setDone: (code) => viewerData('task_upsert', { idOrCode: code, status: 'done' }),
      complete: (code, req) => viewerData('task_complete', viewerCompletePayload(code, req)),
    },
    {
      name: 'http',
      commit: (code) => post('/api/tasks/commit', { mode: 'single', idOrCode: code, confirm: true }),
      commitAll: () => post('/api/tasks/commit', { mode: 'all', confirm: true }),
      setDone: (code) => post('/api/tasks', { idOrCode: code, status: 'done' }),
      complete: (code, req) => post('/api/tasks/complete', viewerCompletePayload(code, req)),
    },
  ];
}

async function closeWorkspace(ws) {
  if (ws && ws.srv) await ws.srv.close();
}

/**
 * 거부를 기대하는 호출: 응답이 실패이고 기대한 코드·문구를 담는지, 실행 전후 HEAD·인덱스·저장 상태가 같은지 확인한다.
 * expect.ok === true는 비Git CLI 커밋처럼 안내만 하고 아무것도 바꾸지 않는 경로(종료 코드 0)에 쓴다.
 */
async function expectNoChange(ws, codes, label, run, expect = {}) {
  const before = capture(ws, codes);
  const res = await run();
  const detail = `${label}\n${res.message}`;
  assert.strictEqual(res.ok, Boolean(expect.ok), `${label}: unexpected ok=${res.ok}\n${res.message}`);
  if (expect.code !== undefined) assert.strictEqual(res.code, expect.code, `${detail}\n(code ${res.code})`);
  if (expect.message) assert.ok(expect.message.test(res.message), detail);
  if (expect.httpStatus) assert.strictEqual(res.httpStatus, expect.httpStatus, detail);
  if (expect.check) expect.check(res);
  assert.deepStrictEqual(capture(ws, codes), before, `${label}: HEAD/index/stored state must stay unchanged`);
  return res;
}

/** 진입점별 커밋 거부 기대값. CLI 커밋은 구조화 코드 대신 문구와 종료 코드로, 나머지는 오류 코드로 판정한다. */
function commitRejection(ws, adapter, { code, message, missing, blockedCode }) {
  if (!ws.env.git) {
    return adapter.name === 'cli'
      ? { ok: true, message: CLI_NON_GIT_RE }
      : { message: VIEWER_NON_GIT_RE, ...(adapter.name === 'http' ? { httpStatus: 400 } : {}) };
  }
  if (adapter.name === 'cli') return { message };
  return {
    code,
    ...(adapter.name === 'http' ? { httpStatus: 400 } : {}),
    check: (res) => {
      if (missing) assert.deepStrictEqual(res.body.missing, missing, `${adapter.name}: missing elements`);
      if (blockedCode) {
        assert.ok(Array.isArray(res.body.blocked), `${adapter.name}: blocked list expected`);
        assert.strictEqual(res.body.blocked[0].code, blockedCode, `${adapter.name}: blocked task`);
      }
    },
  };
}

function commitAdapters(ws) {
  return ws.adapters.filter((a) => typeof a.commit === 'function');
}

// ---------------------------------------------------------------------------
// 시나리오
// ---------------------------------------------------------------------------

/** 1. 진행 중 작업의 개별 커밋 거부 */
async function scenarioInProgressCommit(env) {
  const ws = await createWorkspace(env, 'wip');
  try {
    stageUnrelated(ws, 'unrelated.txt');
    for (const adapter of commitAdapters(ws)) {
      const file = `wip-${adapter.name}.txt`;
      writeFile(ws, file);
      const task = addTask(ws, { title: `WIP via ${adapter.name}`, status: 'in_progress', targets: [file] });
      await expectNoChange(
        ws,
        [task.code],
        `[${env.name}] ${adapter.name} commit of an in_progress task`,
        () => adapter.commit(task.code),
        commitRejection(ws, adapter, { code: 'TASK_NOT_READY', message: NOT_READY_RE })
      );
    }
  } finally {
    await closeWorkspace(ws);
  }
}

/** 2. 필수값이 빠진 ready의 개별·일괄 커밋 거부 */
async function scenarioIncompleteReadyCommit(env) {
  const ws = await createWorkspace(env, 'incomplete');
  try {
    stageUnrelated(ws, 'unrelated.txt');
    writeFile(ws, 'good.txt');
    const good = addTask(ws, {
      title: 'Complete ready',
      status: 'ready',
      purpose: 'complete purpose',
      results: ['good.txt: changed'],
      targets: ['good.txt'],
    });
    writeFile(ws, 'incomplete.txt');
    // 검증을 건너뛰고 저장한 불완전한 ready: 공백뿐인 Results
    const inc = addTask(
      ws,
      { title: 'Incomplete ready', status: 'ready', purpose: 'p', results: ['   '], targets: ['incomplete.txt'] },
      { skipValidation: true }
    );
    const codes = [good.code, inc.code];
    for (const adapter of commitAdapters(ws)) {
      await expectNoChange(
        ws,
        codes,
        `[${env.name}] ${adapter.name} commit of an incomplete ready task`,
        () => adapter.commit(inc.code),
        commitRejection(ws, adapter, { code: 'TASK_READY_INCOMPLETE', message: MISSING_RESULTS_RE, missing: ['results'] })
      );
      // 정상 후보가 함께 있어도 일괄 커밋은 첫 커밋 전에 전체를 검사해 아무것도 커밋하지 않는다.
      await expectNoChange(
        ws,
        codes,
        `[${env.name}] ${adapter.name} batch commit with an incomplete ready task`,
        () => adapter.commitAll(),
        commitRejection(ws, adapter, { code: 'COMMIT_PRECHECK_FAILED', message: PRECHECK_RE, blockedCode: inc.code })
      );
    }
  } finally {
    await closeWorkspace(ws);
  }
}

/** 3. 무단 직접 완료 거부 */
async function scenarioUnauthorizedCompletion(env) {
  const ws = await createWorkspace(env, 'unauthorized');
  try {
    stageUnrelated(ws, 'unrelated.txt');
    const headSha = env.git ? head(ws) : null;
    for (const adapter of ws.adapters) {
      const task = addTask(ws, { title: `Unauthorized via ${adapter.name}`, status: 'in_progress', targets: ['x.txt'] });
      const ready = addTask(ws, {
        title: `Ready via ${adapter.name}`,
        status: 'ready',
        purpose: 'ready purpose',
        results: ['x.txt: changed'],
        targets: ['x.txt'],
      });
      const codes = [task.code, ready.code];
      const label = (what) => `[${env.name}] ${adapter.name} ${what}`;

      // 일반 등록·수정으로 done을 직접 지정
      for (const target of [task, ready]) {
        await expectNoChange(ws, codes, label(`direct done on ${target.status}`), () => adapter.setDone(target.code), {
          code: 'TASK_DONE_TRANSITION_BLOCKED',
        });
      }
      // 승인 없는 완료(사유만 있음)
      await expectNoChange(
        ws,
        codes,
        label('completion without approval'),
        () => adapter.complete(task.code, { reason: 'Done by the agent' }),
        { code: 'TASK_COMPLETION_APPROVAL_REQUIRED' }
      );
      // 승인은 있으나 사유가 없거나 공백뿐인 수동 완료
      for (const reason of [undefined, '   ']) {
        await expectNoChange(
          ws,
          codes,
          label(`approved completion with ${reason === undefined ? 'no' : 'a blank'} reason`),
          () => adapter.complete(task.code, { approved: true, ...(reason !== undefined ? { reason } : {}) }),
          { code: 'TASK_COMPLETION_REASON_REQUIRED' }
        );
      }
      if (env.git) {
        // ready가 아닌 작업에 실제 커밋 SHA로 commit 유형 완료를 주장(승인이 있어도 커밋 조건은 우회할 수 없다)
        await expectNoChange(
          ws,
          codes,
          label('commit completion of an in_progress task'),
          () => adapter.complete(task.code, { sha: headSha, approved: true }),
          { code: 'TASK_COMPLETION_REQUIRES_READY' }
        );
        // ready여도 저장소에 없는 SHA
        await expectNoChange(
          ws,
          codes,
          label('commit completion with an unknown SHA'),
          () => adapter.complete(ready.code, { sha: 'deadbeef', approved: true }),
          { code: 'TASK_COMPLETION_SHA_NOT_FOUND' }
        );
      } else {
        // 비Git에서는 commit 유형 완료 자체가 불가능하다
        await expectNoChange(
          ws,
          codes,
          label('commit-type completion outside Git'),
          () => adapter.complete(ready.code, { type: 'commit', sha: 'abc1234', approved: true }),
          { code: 'TASK_COMPLETION_GIT_UNAVAILABLE' }
        );
      }
    }
  } finally {
    await closeWorkspace(ws);
  }
}

/** 4. 정상 ready 커밋 성공 (Git 전용) */
async function scenarioReadyCommit(env) {
  const ws = await createWorkspace(env, 'commit');
  try {
    stageUnrelated(ws, 'unrelated.txt');
    const readyInput = (title, file) => ({
      title,
      status: 'ready',
      purpose: `${title} purpose`,
      results: [`${file}: changed`],
      targets: [file],
    });
    const assertCommitted = (task, sha, files, label) => {
      const state = taskState(ws, task.code);
      assert.strictEqual(state.status, 'done', `${label}: status`);
      assert.strictEqual(state.commitSha, sha, `${label}: full SHA recorded`);
      assert.strictEqual(state.completionType, 'commit', `${label}: completion type`);
      assert.deepStrictEqual(commitPaths(ws, sha), files, `${label}: committed paths`);
    };

    for (const adapter of commitAdapters(ws)) {
      const label = `[${env.name}] ${adapter.name}`;
      // 개별 커밋: 대상 파일만 커밋하고 무관한 스테이징은 그대로 둔다.
      const singleFile = `single-${adapter.name}.txt`;
      writeFile(ws, singleFile);
      const single = addTask(ws, readyInput(`Single via ${adapter.name}`, singleFile));
      const beforeHead = head(ws);
      const res = await adapter.commit(single.code);
      assert.strictEqual(res.ok, true, `${label} single commit\n${res.message}`);
      const singleSha = head(ws);
      assert.notStrictEqual(singleSha, beforeHead, `${label}: HEAD must advance`);
      assertCommitted(single, singleSha, [singleFile], `${label} single`);
      assert.strictEqual(runGitFast(ws.dir, ['diff', '--cached', '--name-only']), 'unrelated.txt', `${label}: staging kept`);

      // 일괄 커밋: 모든 ready 후보를 각자 커밋한다.
      const files = [`all-a-${adapter.name}.txt`, `all-b-${adapter.name}.txt`];
      const batch = files.map((file, i) => {
        writeFile(ws, file);
        return addTask(ws, readyInput(`Batch ${i} via ${adapter.name}`, file));
      });
      const resAll = await adapter.commitAll();
      assert.strictEqual(resAll.ok, true, `${label} batch commit\n${resAll.message}`);
      batch.forEach((task, i) => {
        const sha = taskState(ws, task.code).commitSha;
        assert.ok(/^[0-9a-f]{40}$/.test(sha || ''), `${label} batch ${i}: full SHA`);
        assertCommitted(task, sha, [files[i]], `${label} batch ${i}`);
      });
      assert.strictEqual(runGitFast(ws.dir, ['diff', '--cached', '--name-only']), 'unrelated.txt', `${label}: staging kept`);
    }

    // 사용자가 직접 만든 커밋의 SHA로 ready 작업을 commit 유형으로 완료한다(모든 완료 진입점).
    for (const adapter of ws.adapters) {
      const label = `[${env.name}] ${adapter.name} commit-type completion`;
      const file = `manual-commit-${adapter.name}.txt`;
      const task = addTask(ws, readyInput(`Committed via ${adapter.name}`, file));
      writeFile(ws, file);
      // 무관한 스테이징을 섞지 않도록 대상 파일만 커밋한다.
      runGitFast(ws.dir, ['add', file]);
      runGitFast(ws.dir, ['commit', '-q', '-m', `feat: ${file}`, '--', file]);
      const sha = head(ws);
      const beforeIndex = runGitFast(ws.dir, ['ls-files', '-s']);
      // 뷰어·MCP 앱은 모든 완료에 확인을 요구하므로 승인을 함께 보낸다(승인이 커밋 조건을 대신하지는 않는다).
      const res = await adapter.complete(task.code, { sha: sha.slice(0, 7), approved: true });
      assert.strictEqual(res.ok, true, `${label}\n${res.message}`);
      assert.deepStrictEqual(taskState(ws, task.code), {
        status: 'done',
        commitSha: sha,
        completionType: 'commit',
        completionReason: null,
      });
      assert.strictEqual(head(ws), sha, `${label}: completion must not create a commit`);
      assert.strictEqual(runGitFast(ws.dir, ['ls-files', '-s']), beforeIndex, `${label}: index unchanged`);
    }
  } finally {
    await closeWorkspace(ws);
  }
}

/** 5. 승인과 사유를 갖춘 수동 완료 성공 */
async function scenarioApprovedManualCompletion(env) {
  const ws = await createWorkspace(env, 'manual');
  try {
    stageUnrelated(ws, 'unrelated.txt');
    for (const adapter of ws.adapters) {
      const label = `[${env.name}] ${adapter.name} approved manual completion`;
      const task = addTask(ws, { title: `Manual via ${adapter.name}`, status: 'in_progress' });
      const reason = `Verified with the user via ${adapter.name}`;
      const before = capture(ws, []);
      const res = await adapter.complete(task.code, { approved: true, reason });
      assert.strictEqual(res.ok, true, `${label}\n${res.message}`);
      assert.deepStrictEqual(taskState(ws, task.code), {
        status: 'done',
        commitSha: null,
        completionType: 'manual',
        completionReason: reason,
      });
      // 수동 완료는 Git을 건드리지 않는다.
      assert.deepStrictEqual(capture(ws, []), before, `${label}: HEAD/index unchanged`);
    }
  } finally {
    await closeWorkspace(ws);
  }
}

async function runEnvironment(env) {
  const scenarios = [
    scenarioInProgressCommit,
    scenarioIncompleteReadyCommit,
    scenarioUnauthorizedCompletion,
    ...(env.git ? [scenarioReadyCommit] : []),
    scenarioApprovedManualCompletion,
  ];
  await settleAll(scenarios.map((scenario) => scenario(env)));
  console.log(
    `[PASS] ${env.name}: in_progress/incomplete commits and unauthorized completions rejected with state kept;` +
      `${env.git ? ' ready commits and commit-type completion succeed;' : ''} approved manual completion succeeds`
  );
}

/** 모든 작업이 끝난 뒤 임시 폴더를 지우도록 allSettled로 기다리고, 나머지 실패는 출력한 뒤 첫 실패를 던진다. */
async function settleAll(promises) {
  const results = await Promise.allSettled(promises);
  const failures = results.filter((r) => r.status === 'rejected').map((r) => r.reason);
  for (const err of failures.slice(1)) console.error(err);
  if (failures.length > 0) throw failures[0];
}

async function run() {
  await settleAll(ENVIRONMENTS.map((env) => runEnvironment(env)));
}

run()
  .then(() => {
    console.log('=== Approval Gate Integration Tests Passed ===');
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
