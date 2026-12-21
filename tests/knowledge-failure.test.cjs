/**
 * tests/knowledge-failure.test.cjs
 *
 * 지식 검색 실패 구분과 stale 오진단 방지 회귀 스위트(TSK-GKPPKR).
 * 저장소의 search·listPatterns·listAdrs·listTasks에 예외를 주입해 확인한다.
 * - 정상 빈 결과는 경고하지 않고, 정상 추천은 그대로 유지한다.
 * - 패턴·ADR 검색 일부 실패: 성공한 쪽 추천을 유지하고 status 'partial'과 원인을 알린다.
 * - 전체 실패: status 'failed'와 원인을 알리고, 태스크 상태 전환은 성공한다.
 * - 목록 조회 실패: 이미 기록된 태스크를 기록 후보로 잘못 추천하지 않고(unknown), 원인을 알린다.
 * - 정체 진단: 패턴·ADR 목록 실패는 stale이 아니라 unknown(오진단 방지), 태스크 목록 실패도 ok가 아니라
 *   unknown(미진단 방지)으로 표시한다.
 * - CLI(task update, stats)와 MCP(acm_task_upsert, acm_status)가 같은 상태와 원인을 전달한다.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const { initGitRepoFast, runAcmInProcess } = require('./helpers/test-env.cjs');
const ka = require('../scripts/acm/knowledge-advisor.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { SqliteProvider } = require('../scripts/acm/storage/sqlite-provider.cjs');
const { createTranslator } = require('../scripts/acm/i18n.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const mcp = require('../scripts/acm/mcp-server.cjs');

console.log('=== Starting Knowledge Failure Tests ===');

const tempDirs = [];
const tr = createTranslator('en');
let rpcId = 1;

function makeWorkspace(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `acm-knowledge-fail-${prefix}-`));
  tempDirs.push(dir);
  initGitRepoFast(dir, { branch: 'main' });
  saveConfig(dir, { storage: { provider: 'sqlite', markdownProjection: false }, language: 'en' });
  return dir;
}

function openStore(dir) {
  return createMemoryStore(dir, { lang: 'en', skipProjection: true });
}

/** 스토어 인스턴스의 메서드를 예외를 던지도록 바꾼다. fail(args)가 true일 때만 실패한다. */
function inject(store, method, fail = () => true) {
  const original = store[method].bind(store);
  store[method] = (...args) => {
    if (fail(...args)) throw new Error(`injected ${method} failure`);
    return original(...args);
  };
}

/** 같은 프로세스에서 도는 CLI·MCP용: SqliteProvider 프로토타입 메서드에 예외를 주입한다. */
async function withPrototypeFailure(method, fail, fn) {
  const original = SqliteProvider.prototype[method];
  SqliteProvider.prototype[method] = function patched(...args) {
    if (fail(...args)) throw new Error(`injected ${method} failure`);
    return original.apply(this, args);
  };
  try {
    return await fn();
  } finally {
    SqliteProvider.prototype[method] = original;
  }
}

const patternSearchOnly = (_query, opts) => Boolean(opts && opts.kind === 'pattern');
const always = () => true;

async function callTool(dir, name, args) {
  const ctx = mcp.createToolContext({ rootDir: dir });
  const resp = await mcp.handleJsonRpcMessage(
    { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: { ...args, rootDir: dir } } },
    ctx
  );
  const result = resp.result;
  return { isError: Boolean(result.isError), body: JSON.parse(result.content[0].text) };
}

/** 제목 키워드가 겹치는 패턴 하나와 ADR 하나. */
function seedKnowledge(store) {
  const pattern = store.upsertPattern({
    title: 'Windows console encoding retry helper',
    category: 'Platform',
    summary: 'Retry console writes after switching the Windows code page.',
    tags: ['windows', 'encoding'],
  });
  const adr = store.upsertAdr({
    title: 'Windows console encoding policy',
    date: '2026-01-01',
    summary: 'Always write UTF-8 to the Windows console.',
    decision: 'Set the code page before writing.',
  });
  return { pattern, adr };
}

const RELATED_TITLE = 'Windows console encoding cleanup';

async function run() {
  // ---------------------------------------------------------------------------
  // 1. 정상 빈 결과와 정상 추천
  // ---------------------------------------------------------------------------
  const dir = makeWorkspace('direct');
  {
    const store = openStore(dir);
    try {
      const plain = store.upsertTask({ title: 'Viewer card sort order', status: 'in_progress' });
      assert.strictEqual(ka.buildTransitionHints(store, plain, 'todo'), null, 'empty search: no hints, no warning');
      const plainReady = { ...plain, status: 'ready', purpose: 'Sort cards', results: ['ui.js: sort'], targets: ['ui.js'] };
      assert.strictEqual(ka.buildTransitionHints(store, plainReady, 'in_progress'), null, 'no candidate: no hints');

      const { pattern, adr } = seedKnowledge(store);
      const task = store.upsertTask({ title: RELATED_TITLE, status: 'in_progress' });
      const hints = ka.buildTransitionHints(store, task, 'todo');
      assert.deepStrictEqual(hints.related.map((r) => r.code).sort(), [pattern.code, adr.code].sort());
      assert.strictEqual(hints.failures, undefined, 'normal recommendation has no failures');
      assert.ok(!ka.formatHintLines(hints, tr).some((l) => l.includes('[L2 Warning]')), 'no warning line');
      assert.strictEqual(ka.serializeHints(hints).status, undefined);
    } finally {
      store.close();
    }
  }
  console.log('[PASS] empty results stay silent and normal recommendations are kept');

  // ---------------------------------------------------------------------------
  // 2. 검색 일부 실패·전체 실패
  // ---------------------------------------------------------------------------
  {
    const store = openStore(dir);
    try {
      const task = store.getTask(store.listTasks({}).find((t) => t.title === RELATED_TITLE).code);
      inject(store, 'search', patternSearchOnly);
      const partial = ka.buildTransitionHints(store, task, 'todo');
      assert.strictEqual(partial.status, 'partial');
      assert.deepStrictEqual(partial.related.map((r) => r.kind), ['adr'], 'ADR recommendation is kept');
      assert.deepStrictEqual(
        partial.failures.map((f) => [f.source, f.operation]),
        [['patterns', 'search']]
      );
      const partialLines = ka.formatHintLines(partial, tr);
      assert.ok(partialLines.some((l) => l.startsWith('[Related Knowledge]')), partialLines.join('\n'));
      assert.ok(
        partialLines.some((l) => l.includes('Part of the knowledge lookup failed (pattern search): injected search failure')),
        partialLines.join('\n')
      );
      const serialized = ka.serializeHints(partial);
      assert.strictEqual(serialized.status, 'partial');
      assert.strictEqual(serialized.failures.length, 1);
    } finally {
      store.close();
    }

    const store2 = openStore(dir);
    try {
      const task = store2.listTasks({}).find((t) => t.title === RELATED_TITLE);
      inject(store2, 'search', always);
      const failed = ka.buildTransitionHints(store2, task, 'todo');
      assert.strictEqual(failed.status, 'failed');
      assert.deepStrictEqual(failed.related, []);
      assert.deepStrictEqual(failed.failures.map((f) => f.source), ['patterns', 'adrs']);
      assert.ok(
        ka.formatHintLines(failed, tr).some((l) => l.includes('The knowledge lookup failed (pattern search, ADR search)')),
        'total failure warning'
      );
    } finally {
      store2.close();
    }
  }
  console.log('[PASS] partial and total search failures are reported, keeping the valid recommendation');

  // ---------------------------------------------------------------------------
  // 3. 목록 조회 실패 시 기록 후보를 잘못 추천하지 않는다
  // ---------------------------------------------------------------------------
  {
    const store = openStore(dir);
    try {
      const task = store.upsertTask({
        title: 'Pager hang root cause',
        status: 'ready',
        purpose: 'Root cause: the pager blocked spawned git; fix the hang.',
        results: ['check-git.cjs: force GIT_PAGER=cat'],
        targets: ['scripts/check-git.cjs'],
      });
      // 이미 패턴에 연결된 태스크: 정상이면 패턴 후보가 아니다.
      store.upsertPattern({ title: 'Pager hang', summary: 's', tags: [task.code] });
      assert.strictEqual(ka.buildTransitionHints(store, task, 'in_progress'), null, 'linked task is not a candidate');
      assert.strictEqual(ka.assessTaskInStore(store, task.code), null);

      inject(store, 'listPatterns');
      const hints = ka.buildTransitionHints(store, task, 'in_progress');
      assert.strictEqual(hints.candidates.pattern.candidate, false, 'unknown link: not recommended');
      assert.strictEqual(hints.candidates.pattern.unknown, true);
      assert.strictEqual(hints.status, 'partial');
      assert.deepStrictEqual(hints.failures.map((f) => [f.source, f.operation]), [['patterns', 'list']]);
      assert.ok(!ka.formatHintLines(hints, tr).some((l) => l.startsWith('[L2 Candidate]')), 'no candidate line');
      assert.strictEqual(ka.serializeHints(hints).candidates.pattern.unknown, true);
      assert.strictEqual(ka.assessTaskInStore(store, task.code), null, 'commit-time hint does not recommend either');
    } finally {
      store.close();
    }

    // ADR 목록만 실패하면 패턴 후보 판정은 유지된다.
    const store2 = openStore(dir);
    try {
      const fresh = store2.upsertTask({
        title: 'Retry loop root cause',
        status: 'ready',
        purpose: 'Root cause: the retry loop never reset; fix the regression.',
        results: ['retry.cjs: reset the counter'],
        targets: ['scripts/retry.cjs'],
      });
      inject(store2, 'listAdrs');
      const hints = ka.buildTransitionHints(store2, fresh, 'in_progress');
      assert.strictEqual(hints.candidates.pattern.candidate, true, 'valid pattern candidate is kept');
      assert.strictEqual(hints.candidates.adr.unknown, true);
      const lines = ka.formatHintLines(hints, tr);
      assert.ok(lines.some((l) => l.startsWith('[L2 Candidate]')), lines.join('\n'));
      assert.ok(lines.some((l) => l.includes('(ADR list)')), lines.join('\n'));
    } finally {
      store2.close();
    }
  }
  console.log('[PASS] list failures mark the candidate judgment unknown instead of recommending a recorded task');

  // ---------------------------------------------------------------------------
  // 4. 정체 진단: 오진단·미진단 방지
  // ---------------------------------------------------------------------------
  {
    const hdir = makeWorkspace('health');
    const store = openStore(hdir);
    try {
      for (let i = 0; i < 3; i++) {
        const t = store.upsertTask({ title: `Feature ${i}`, status: 'ready', purpose: 'p', results: ['r'], targets: ['a.js'] });
        store.completeTask(t.code, `abc${i}`);
      }
      // 완료 이후 패턴을 기록했으므로 정상이면 정체가 아니다.
      await new Promise((resolve) => setTimeout(resolve, 5));
      store.upsertPattern({ title: 'Recorded after the tasks', summary: 's' });
      const ok = ka.summarizeKnowledgeHealth(store, { threshold: 1 });
      assert.strictEqual(ok.status, 'ok');
      assert.strictEqual(ok.stale, false);
      assert.deepStrictEqual(ok.failures, []);

      inject(store, 'listPatterns');
      const unknown = ka.summarizeKnowledgeHealth(store, { threshold: 1 });
      assert.strictEqual(unknown.status, 'unknown', 'pattern list failure is unknown');
      assert.strictEqual(unknown.stale, false, 'not misdiagnosed as stale');
      assert.strictEqual(unknown.doneSinceLastKnowledge, null);
      assert.strictEqual(unknown.patterns, null);
      assert.strictEqual(unknown.doneTasks, 3, 'readable counts are kept');
      const lines = ka.formatHealthLines(unknown, tr);
      assert.deepStrictEqual(lines.length, 1);
      assert.ok(lines[0].includes('L2 Knowledge: unknown - could not read pattern list (injected listPatterns failure)'), lines[0]);
      assert.ok(!lines.some((l) => l.includes('[L2 Warning]')), 'no stale warning');
    } finally {
      store.close();
    }

    const sdir = makeWorkspace('health-stale');
    const store2 = openStore(sdir);
    try {
      for (let i = 0; i < 2; i++) {
        const t = store2.upsertTask({ title: `Feature ${i}`, status: 'ready', purpose: 'p', results: ['r'], targets: ['a.js'] });
        store2.completeTask(t.code, `def${i}`);
      }
      assert.strictEqual(ka.summarizeKnowledgeHealth(store2, { threshold: 1 }).status, 'stale', 'normally stale');
      inject(store2, 'listTasks');
      const unknown = ka.summarizeKnowledgeHealth(store2, { threshold: 1 });
      assert.strictEqual(unknown.status, 'unknown', 'task list failure is unknown, not ok');
      assert.deepStrictEqual(unknown.failures.map((f) => [f.source, f.operation]), [['tasks', 'list']]);
      assert.ok(ka.formatHealthLines(unknown, tr)[0].includes('could not read task list'));
    } finally {
      store2.close();
    }
  }
  console.log('[PASS] health is unknown (not stale, not ok) when knowledge or task lists cannot be read');

  // ---------------------------------------------------------------------------
  // 5. CLI·MCP 전달: 전환은 성공하고 상태와 원인을 알린다
  // ---------------------------------------------------------------------------
  {
    const ws = makeWorkspace('surfaces');
    const store = openStore(ws);
    let a;
    let b;
    let c;
    try {
      seedKnowledge(store);
      a = store.upsertTask({ title: RELATED_TITLE, status: 'todo' });
      b = store.upsertTask({ title: `${RELATED_TITLE} via MCP`, status: 'todo' });
      c = store.upsertTask({ title: `${RELATED_TITLE} text`, status: 'todo' });
    } finally {
      store.close();
    }

    await withPrototypeFailure('search', patternSearchOnly, async () => {
      const res = await runAcmInProcess(['task', 'update', a.code, '--status=in_progress', '--json'], ws);
      assert.strictEqual(res.status, 0, res.stdout + res.stderr);
      const body = JSON.parse(res.stdout);
      assert.strictEqual(body.task.status, 'in_progress', 'transition succeeds');
      assert.strictEqual(body.knowledgeHints.status, 'partial');
      assert.deepStrictEqual(body.knowledgeHints.related.map((r) => r.kind), ['adr']);
      assert.strictEqual(body.knowledgeHints.failures[0].source, 'patterns');

      const text = await runAcmInProcess(['task', 'update', c.code, '--status=in_progress'], ws);
      assert.strictEqual(text.status, 0, text.stdout + text.stderr);
      assert.ok(text.stdout.includes('Part of the knowledge lookup failed (pattern search)'), text.stdout);
    });
    console.log('[PASS] CLI task update reports a partial search failure and keeps the transition');

    await withPrototypeFailure('search', always, async () => {
      const res = await callTool(ws, 'acm_task_upsert', { idOrCode: b.code, status: 'in_progress' });
      assert.strictEqual(res.isError, false, JSON.stringify(res.body));
      assert.strictEqual(res.body.task.status, 'in_progress');
      assert.strictEqual(res.body.knowledgeHints.status, 'failed');
      assert.ok(res.body.knowledgeHints.message.includes('The knowledge lookup failed'), res.body.knowledgeHints.message);
    });
    console.log('[PASS] MCP acm_task_upsert reports a total search failure and keeps the transition');

    await withPrototypeFailure('listPatterns', always, async () => {
      const status = await callTool(ws, 'acm_status', {});
      assert.strictEqual(status.isError, false, JSON.stringify(status.body));
      assert.ok(status.body.knowledgeHealth, 'acm_status includes unknown health');
      assert.strictEqual(status.body.knowledgeHealth.status, 'unknown');
      assert.ok(status.body.knowledgeHealth.message.includes('could not read pattern list'));

      const stats = await runAcmInProcess(['stats', '--json'], ws);
      assert.strictEqual(stats.status, 0, stats.stdout + stats.stderr);
      assert.strictEqual(JSON.parse(stats.stdout).knowledgeHealth.status, 'unknown');
    });
    const normalStatus = await callTool(ws, 'acm_status', {});
    assert.strictEqual(normalStatus.body.knowledgeHealth, undefined, 'healthy status stays silent');
    console.log('[PASS] MCP acm_status and CLI stats report unknown knowledge health');
  }
}

run()
  .then(() => {
    console.log('=== Knowledge Failure Tests Passed ===');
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
