/**
 * tests/search-response.test.cjs
 *
 * 검색 응답의 요약과 토큰 예산 회귀 스위트(TSK-PZ3PQN).
 * - MCP acm_search 기본 응답은 요약이고 detail=full이면 전체 기록을 돌려준다(ADR 포함).
 * - 실제로 보낸 문자열 전체가 예산을 넘지 않고, 빠진 건수를 omittedByBudget으로 표시한다.
 * - 검색어가 코드·제목·요약에 없을 때만 match를 붙인다.
 * - 전역·전 프로젝트 검색과 Markdown 저장소에서도 같게 동작한다.
 * - CLI --json의 기본 출력은 전체 기록을 유지하고, store.search()의 반환값은 바뀌지 않는다.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-search-response-'));
const prevAcmHome = process.env.ACM_HOME;
process.env.ACM_HOME = path.join(tmpRoot, 'acm-home');

const { initGitRepoFast, runAcmInProcess } = require('./helpers/test-env.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { openGlobalStore } = require('../scripts/acm/storage/global-store.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { estimateTokens, buildSearchResponse } = require('../scripts/acm/search-response.cjs');
const mcp = require('../scripts/acm/mcp-server.cjs');

console.log('=== Starting Search Response Tests ===');

let rpcId = 1;

function makeWorkspace(name, provider = 'sqlite') {
  const dir = path.join(tmpRoot, name);
  initGitRepoFast(dir, { branch: 'main', remoteUrl: `https://github.com/acm/${name}.git` });
  saveConfig(dir, { storage: { provider, markdownProjection: false }, language: 'en' });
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

async function search(dir, args) {
  const resp = await mcp.handleJsonRpcMessage(
    {
      jsonrpc: '2.0',
      id: rpcId++,
      method: 'tools/call',
      params: { name: 'acm_search', arguments: { ...args, rootDir: dir } },
    },
    mcp.createToolContext({ rootDir: dir })
  );
  const text = resp.result.content[0].text;
  return { text, body: JSON.parse(text), isError: Boolean(resp.result.isError) };
}

const LONG = 'needle 응답 크기를 확인하는 긴 설명입니다. '.repeat(30);

function seed(store) {
  const tasks = [];
  for (let i = 0; i < 6; i++) {
    tasks.push(
      store.upsertTask({
        title: `Search sample ${i}`,
        status: 'in_progress',
        purpose: LONG,
        results: [`src/file-${i}.js: ${LONG}`],
        targets: [`src/file-${i}.js`],
      })
    );
  }
  const hidden = store.upsertTask({
    title: 'Unrelated title',
    status: 'todo',
    purpose: 'Nothing to see here',
    results: [`${'filler '.repeat(20)}buriedword ${'tail '.repeat(60)}`],
  });
  const pattern = store.upsertPattern({
    title: 'Retry helper',
    summary: 'Short pattern summary',
    symptom: 'patternsymptom appears',
    solution: 'Back off',
  });
  const adr = store.upsertAdr({
    title: 'Storage choice',
    summary: 'Short decision summary',
    context: 'adrcontext explains why',
    decision: 'Use SQLite',
    impact: 'No server',
  });
  return { tasks, hidden, pattern, adr };
}

/** 예산을 바꿔 가며 응답 전체 크기, 건수 합계, 순위 유지를 확인한다. */
async function assertBudgets(dir, args, total, budgets) {
  const all = (await search(dir, args)).body.results.map((r) => r.code);
  assert.strictEqual(all.length, total);
  for (const tokenBudget of budgets) {
    const { text, body } = await search(dir, { ...args, tokenBudget });
    const label = `${JSON.stringify(args)} budget=${tokenBudget}`;
    assert.ok(estimateTokens(text) <= tokenBudget, `${label}: response took ${estimateTokens(text)}`);
    assert.strictEqual(body.count, body.results.length, label);
    assert.strictEqual(body.count + (body.omittedByBudget || 0), total, label);
    const codes = body.results.map((r) => r.code);
    assert.deepStrictEqual(codes, all.filter((code) => codes.includes(code)), `${label}: rank order`);
  }
}

async function run() {
  const dir = makeWorkspace('proj-alpha');
  const seeded = withStore(dir, seed);

  // 1. 기본 요약과 detail=full
  {
    const { text, body } = await search(dir, { query: 'needle' });
    assert.strictEqual(body.detail, 'summary');
    assert.strictEqual(body.count, 6);
    assert.strictEqual(body.omittedByBudget, undefined, 'omittedByBudget is left out when nothing was dropped');
    const [first] = body.results;
    assert.deepStrictEqual(Object.keys(first), ['kind', 'code', 'title', 'status', 'updatedAt', 'summary']);
    assert.strictEqual(first.status, 'in_progress');
    assert.match(first.updatedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.strictEqual(first.summary.length, 200);
    assert.ok(first.summary.endsWith('…'));

    const full = await search(dir, { query: 'needle', detail: 'full' });
    assert.strictEqual(full.body.detail, 'full');
    const expected = withStore(dir, (store) => store.search('needle', { limit: 10 }));
    assert.deepStrictEqual(
      full.body.results,
      JSON.parse(JSON.stringify(expected)),
      'full keeps the store result unchanged'
    );
    assert.ok(text.length < full.text.length / 3, 'summary is much smaller than full');

    const invalid = await search(dir, { query: 'needle', detail: 'everything' });
    assert.strictEqual(invalid.isError, true);
    assert.match(invalid.body.error, /everything/);
  }
  console.log('[PASS] summary is the default and detail=full returns complete records');

  // 2. match와 ADR 전체 조회
  {
    const hidden = (await search(dir, { query: 'buriedword' })).body.results;
    assert.strictEqual(hidden.length, 1);
    assert.match(hidden[0].match, /^results: …\S+ (filler )+buriedword tail/);
    assert.ok(hidden[0].match.length <= 'results: …'.length + 120);

    const pattern = (await search(dir, { query: 'patternsymptom' })).body.results[0];
    assert.strictEqual(pattern.code, seeded.pattern.code);
    assert.strictEqual(pattern.status, undefined, 'only tasks have a status');
    assert.strictEqual(pattern.match, 'symptom: patternsymptom appears');

    const adr = (await search(dir, { query: 'adrcontext' })).body.results[0];
    assert.strictEqual(adr.match, 'context: adrcontext explains why');
    const visible = (await search(dir, { query: 'Storage adrcontext' })).body.results[0];
    assert.strictEqual(visible.match, undefined, 'no match when a query word is already visible');

    const adrFull = (await search(dir, { query: seeded.adr.code, kind: 'adr', detail: 'full' })).body;
    assert.strictEqual(adrFull.count, 1);
    assert.strictEqual(adrFull.results[0].record.context, 'adrcontext explains why');
    assert.strictEqual(adrFull.results[0].record.decision, 'Use SQLite');
  }
  console.log('[PASS] match explains hidden hits and an ADR can be read in full by code');

  // 3. 예산
  {
    await assertBudgets(dir, { query: 'needle' }, 6, [100, 200, 300, 500, 1000, 5000]);
    await assertBudgets(dir, { query: 'needle', detail: 'full' }, 6, [100, 1000, 2000, 5000, 20000]);

    const tiny = await search(dir, { query: 'needle', tokenBudget: 1 });
    assert.deepStrictEqual(tiny.body.results, []);
    assert.strictEqual(tiny.body.omittedByBudget, 6);
    assert.ok(estimateTokens(tiny.text) <= 60, `empty response took ${estimateTokens(tiny.text)}`);

    // 큰 항목만 건너뛰고 뒤에 있는 작은 항목은 담는다.
    const hit = (code, size) => ({ kind: 'pattern', code, title: 'x'.repeat(size), record: {} });
    const skipped = buildSearchResponse({}, [hit('P-A', 10), hit('P-B', 5000), hit('P-C', 10)], {
      query: 'x',
      detail: 'summary',
      tokenBudget: 300,
    });
    assert.deepStrictEqual(skipped.results.map((r) => r.code), ['P-A', 'P-C']);
    assert.strictEqual(skipped.omittedByBudget, 1);
  }
  console.log('[PASS] the whole response stays within tokenBudget');

  // 4. 전역·전 프로젝트 검색
  {
    const gs = openGlobalStore({ lang: 'en' });
    let globalCode;
    try {
      globalCode = gs.upsertPattern({ title: 'Global needle rule', summary: 'Shared needle', scope: 'global' }).code;
    } finally {
      gs.close();
    }
    const beta = makeWorkspace('proj-beta');
    const betaTask = withStore(beta, (store) =>
      store.upsertTask({ title: 'Beta needle work', status: 'in_progress', purpose: LONG })
    );

    const globalOnly = (await search(dir, { query: 'needle', searchScope: 'global' })).body;
    assert.strictEqual(globalOnly.detail, 'summary');
    assert.deepStrictEqual(
      globalOnly.results.map((r) => [r.code, r.source, r.projectId, r.projectName, r.record]),
      [[globalCode, 'global', 'global', 'global', undefined]]
    );

    const args = { query: 'needle', searchScope: 'all', limit: 20 };
    const all = (await search(dir, args)).body;
    assert.strictEqual(all.count, 8);
    const mirrored = all.results.find((r) => r.code === betaTask.code);
    assert.strictEqual(mirrored.source, 'mirror');
    assert.ok(mirrored.projectId && mirrored.projectName);
    assert.ok(all.results.some((r) => r.source === 'project'));
    await assertBudgets(dir, args, 8, [200, 500, 1000, 5000]);
    await assertBudgets(dir, { ...args, detail: 'full' }, 8, [200, 2000, 5000]);
    await assertBudgets(dir, { query: 'needle', includeGlobal: true }, 7, [200, 500, 1000]);

    const full = (await search(dir, { ...args, detail: 'full' })).body;
    assert.strictEqual(full.results.find((r) => r.code === betaTask.code).record.purpose, betaTask.purpose);
  }
  console.log('[PASS] global and cross-project scopes return sources and respect the budget');

  // 5. Markdown 저장소
  {
    const md = makeWorkspace('proj-md', 'markdown');
    const mdSeeded = withStore(md, seed);
    const body = (await search(md, { query: 'needle' })).body;
    assert.strictEqual(body.count, 6);
    assert.ok(body.results.every((r) => r.record === undefined && r.summary && r.updatedAt));
    await assertBudgets(md, { query: 'needle' }, 6, [100, 300, 1000]);
    await assertBudgets(md, { query: 'needle', detail: 'full' }, 6, [100, 2000]);
    const adr = (await search(md, { query: mdSeeded.adr.code, kind: 'adr', detail: 'full' })).body;
    assert.strictEqual(adr.results[0].record.decision, 'Use SQLite');
  }
  console.log('[PASS] markdown storage behaves the same');

  // 6. CLI
  {
    const cli = async (...args) => {
      const res = await runAcmInProcess(['search', ...args], dir);
      assert.strictEqual(res.status, 0, res.stderr);
      return res.stdout;
    };
    const base = JSON.parse(await cli('needle', '--json'));
    assert.deepStrictEqual(Object.keys(base), ['provider', 'query', 'count', 'results'], 'default shape is unchanged');
    assert.deepStrictEqual(
      base.results,
      JSON.parse(JSON.stringify(withStore(dir, (store) => store.search('needle', { limit: 10 }))))
    );

    for (const flag of ['--detail=summary', '--detail summary']) {
      const summary = JSON.parse(await cli('needle', '--json', ...flag.split(' ')));
      assert.strictEqual(summary.detail, 'summary');
      assert.strictEqual(summary.count, 6);
      assert.strictEqual(summary.results[0].record, undefined);
    }

    for (const extra of [[], ['--detail=summary'], ['--all-projects', '--limit=20']]) {
      const total = JSON.parse(await cli('needle', '--json', ...extra)).count;
      const out = await cli('needle', '--json', '--budget=2000', ...extra);
      assert.ok(estimateTokens(out) <= 2000, `CLI ${extra} took ${estimateTokens(out)}`);
      const body = JSON.parse(out);
      assert.ok(body.count >= 1);
      assert.strictEqual(body.count + (body.omittedByBudget || 0), total);
    }

    const plain = await cli('needle');
    assert.strictEqual(plain.split('\n').filter((l) => l.startsWith('- ')).length, 6);
    assert.ok(!plain.includes('token budget'));
    const limited = await cli('needle', '--budget=70');
    assert.ok(estimateTokens(limited) <= 70, `CLI text took ${estimateTokens(limited)}`);
    const shown = limited.split('\n').filter((l) => l.startsWith('- ')).length;
    assert.ok(shown >= 1 && shown < 6, `shown ${shown}`);
    assert.ok(limited.includes(`(${6 - shown} more match(es) left out by the token budget.)`));
    assert.ok((await cli('zzz-no-such-word', '--budget=70')).includes('No matching records found'));

    const bad = await runAcmInProcess(['search', 'needle', '--detail=everything', '--json'], dir);
    assert.strictEqual(bad.status, 1);
    assert.match(bad.stderr, /everything/);
  }
  console.log('[PASS] CLI keeps full JSON by default and applies --budget to the real output');
}

run()
  .then(() => {
    console.log('=== Search Response Tests Passed ===');
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    if (prevAcmHome === undefined) delete process.env.ACM_HOME;
    else process.env.ACM_HOME = prevAcmHome;
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5 });
    } catch (_) {
      // ignore
    }
  });
