/**
 * tests/knowledge-usage.test.cjs
 *
 * 패턴·ADR 활용 기록 회귀 스위트(TSK-KND46M).
 * - 검색 노출, 추천 노출, 상세 열람을 구분해 기록하고 예산으로 빠진 항목과 뷰어 열람은 세지 않는다.
 * - 활용 기록은 updatedAt, 스냅샷, 미러 체크섬을 바꾸지 않는다.
 * - 기록에 실패해도 검색, 열람, 상태 전환은 성공한다.
 * - retention.stalePatternDays로 오래 열람하지 않은 패턴을 판정한다.
 * - 활용 테이블이 없는 기존 DB와 Markdown 저장소에서도 동작한다.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-knowledge-usage-'));
const prevAcmHome = process.env.ACM_HOME;
process.env.ACM_HOME = path.join(tmpRoot, 'acm-home');

const { initGitRepoFast, runAcmInProcess } = require('./helpers/test-env.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { SqliteProvider } = require('../scripts/acm/storage/sqlite-provider.cjs');
const { openGlobalStore } = require('../scripts/acm/storage/global-store.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { computeSnapshotChecksum } = require('../scripts/acm/storage/shadow-mirror.cjs');
const { summarizeKnowledgeUsage } = require('../scripts/acm/knowledge-advisor.cjs');
const viewer = require('../scripts/acm/viewer/read-model.cjs');
const mcp = require('../scripts/acm/mcp-server.cjs');

console.log('=== Starting Knowledge Usage Tests ===');

const DAY = 86400000;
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

async function call(dir, name, args = {}) {
  const resp = await mcp.handleJsonRpcMessage(
    { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: { ...args, rootDir: dir } } },
    mcp.createToolContext({ rootDir: dir })
  );
  assert.ok(!resp.result.isError, resp.result.content[0].text);
  return JSON.parse(resp.result.content[0].text);
}

async function cli(dir, ...args) {
  const res = await runAcmInProcess(args, dir);
  assert.strictEqual(res.status, 0, res.stderr || res.stdout);
  return res.stdout;
}

/** [검색 노출, 추천 노출, 상세 열람] */
function counts(dir, record) {
  const usage = withStore(dir, (store) => store.getKnowledgeUsage().byUid.get(record.uid));
  return usage ? [usage.searchCount, usage.suggestCount, usage.openCount] : [0, 0, 0];
}

function seed(store) {
  return {
    pattern: store.upsertPattern({ title: 'Retry helper backoff', summary: 'needle summary', solution: 'Back off' }),
    big: store.upsertPattern({ title: `needle ${'x'.repeat(3000)}`, summary: 'large' }),
    adr: store.upsertAdr({ title: 'Storage engine choice', summary: 'needle decision', decision: 'Use SQLite' }),
    task: store.upsertTask({ title: 'needle task', status: 'todo' }),
  };
}

const snapshotOf = (dir) =>
  withStore(dir, (store) => {
    const { exportedAt, ...rest } = store.exportSnapshot({ includeDeleted: true });
    return rest;
  });

async function run() {
  // 1. 세 가지 활용 구분과 동기화 대상 불변
  {
    const dir = makeWorkspace('usage-mcp');
    const { pattern, big, adr, task } = withStore(dir, seed);
    const before = snapshotOf(dir);

    const budgeted = await call(dir, 'acm_search', { query: 'needle', tokenBudget: 600 });
    assert.strictEqual(budgeted.omittedByBudget, 1);
    assert.deepStrictEqual(counts(dir, pattern), [1, 0, 0]);
    assert.deepStrictEqual(counts(dir, adr), [1, 0, 0]);
    assert.deepStrictEqual(counts(dir, big), [0, 0, 0], 'a hit dropped by the budget is not counted');
    assert.deepStrictEqual(counts(dir, task), [0, 0, 0], 'tasks are not counted');

    await call(dir, 'acm_search', { query: adr.code, kind: 'adr', detail: 'full' });
    assert.deepStrictEqual(counts(dir, adr), [2, 0, 1], 'detail=full also counts as an open');

    const got = await call(dir, 'acm_pattern_get', { idOrCode: pattern.code });
    assert.strictEqual(got.pattern.accessCount, 1);
    assert.ok(got.pattern.lastAccessedAt);
    assert.strictEqual(got.pattern.updatedAt, pattern.updatedAt);
    assert.deepStrictEqual(counts(dir, pattern), [1, 0, 1]);

    // 전 프로젝트 검색도 현재 프로젝트 기록만 센다.
    const all = await call(dir, 'acm_search', { query: 'needle', searchScope: 'all' });
    assert.ok(all.results.some((r) => r.code === pattern.code && r.source === 'project'));
    assert.deepStrictEqual(counts(dir, pattern), [2, 0, 1]);

    const after = snapshotOf(dir);
    assert.deepStrictEqual(after, before, 'usage never reaches the snapshot');
    assert.strictEqual(computeSnapshotChecksum(after), computeSnapshotChecksum(before));

    // 추천 노출
    const started = await call(dir, 'acm_task_upsert', { title: 'Retry helper backoff tuning', status: 'in_progress' });
    assert.deepStrictEqual(started.knowledgeHints.related.map((r) => r.code), [pattern.code]);
    assert.deepStrictEqual(counts(dir, pattern), [2, 1, 1], 'the lookup behind a suggestion is not a search hit');
  }
  console.log('[PASS] MCP counts search hits, suggestions and opens without touching synced data');

  // 2. CLI와 stats
  {
    const dir = makeWorkspace('usage-cli');
    const { pattern, big, adr } = withStore(dir, seed);

    await cli(dir, 'search', 'needle');
    assert.deepStrictEqual(counts(dir, pattern), [1, 0, 0]);
    await cli(dir, 'search', 'needle', '--json');
    assert.deepStrictEqual(counts(dir, pattern), [2, 0, 0], 'the default full JSON is not an open');
    await cli(dir, 'search', 'needle', '--json', '--detail=full');
    assert.deepStrictEqual(counts(dir, pattern), [3, 0, 1]);
    const shown = JSON.parse(await cli(dir, 'pattern', 'show', pattern.code, '--json'));
    assert.strictEqual(shown.accessCount, 2);
    await cli(dir, 'adr', 'show', adr.code);
    assert.deepStrictEqual(counts(dir, adr), [3, 0, 2]);
    await cli(dir, 'task', 'add', 'Storage engine choice review', '--status=in_progress');
    assert.deepStrictEqual(counts(dir, adr), [3, 1, 2]);

    const { knowledgeUsage } = JSON.parse(await cli(dir, 'stats', '--json'));
    assert.deepStrictEqual(knowledgeUsage.patterns, { total: 2, search: 6, suggest: 0, open: 3, neverOpened: 0 });
    assert.deepStrictEqual(knowledgeUsage.adrs, { total: 1, search: 3, suggest: 1, open: 2, neverOpened: 0 });
    assert.strictEqual(knowledgeUsage.stalePatternDays, 180);
    assert.deepStrictEqual(knowledgeUsage.stalePatterns, []);
    assert.match(await cli(dir, 'stats'), /search hits=9, suggestions=1, detail opens=5/);

    const status = await call(dir, 'acm_status');
    assert.strictEqual(status.knowledgeUsage, undefined, 'acm_status stays small');

    // 뷰어는 값을 보여 주기만 한다.
    const detail = viewer.getViewerItemDetail(dir, { kind: 'pattern', idOrCode: pattern.code });
    assert.deepStrictEqual([detail.usage.search, detail.usage.suggest, detail.usage.open], [3, 0, 2]);
    assert.ok(detail.usage.lastOpenAt);
    const listed = viewer.listViewerItems(dir, { tab: 'adrs' }).items[0];
    assert.deepStrictEqual([listed.usage.search, listed.usage.suggest, listed.usage.open], [3, 1, 2]);
    const found = viewer.searchViewerItems(dir, { query: 'needle' }).items;
    assert.strictEqual(found.find((i) => i.kind === 'task').usage, undefined);
    assert.strictEqual(found.find((i) => i.code === big.code).usage.open, 1);
    assert.deepStrictEqual(counts(dir, pattern), [3, 0, 2], 'viewer reads are not counted');
  }
  console.log('[PASS] CLI counts usage, stats summarizes it and the viewer only displays it');

  // 3. 전역 패턴
  {
    const dir = makeWorkspace('usage-global');
    const gs = openGlobalStore({ lang: 'en' });
    let globalPattern;
    try {
      globalPattern = gs.upsertPattern({ title: 'Global rule', summary: 'globalneedle', scope: 'global' });
    } finally {
      gs.close();
    }
    const res = await call(dir, 'acm_search', { query: 'globalneedle', searchScope: 'global' });
    assert.strictEqual(res.count, 1);
    await call(dir, 'acm_pattern_get', { idOrCode: globalPattern.code });
    assert.strictEqual(withStore(dir, (store) => store.getKnowledgeUsage().byUid.size), 0);
    const item = viewer.getViewerItemDetail(dir, { kind: 'pattern', idOrCode: globalPattern.code, scope: 'global' });
    assert.strictEqual(item.usage, undefined);
  }
  console.log('[PASS] global patterns are left out');

  // 4. 기록 실패
  {
    const dir = makeWorkspace('usage-failure');
    const { pattern, adr } = withStore(dir, seed);
    const original = SqliteProvider.prototype.recordKnowledgeUsage;
    let attempts = 0;
    SqliteProvider.prototype.recordKnowledgeUsage = () => {
      attempts += 1;
      throw new Error('disk full');
    };
    try {
      assert.strictEqual((await call(dir, 'acm_search', { query: 'needle' })).count, 4);
      assert.strictEqual((await call(dir, 'acm_pattern_get', { idOrCode: pattern.code })).pattern.code, pattern.code);
      const started = await call(dir, 'acm_task_upsert', { title: 'Retry helper backoff', status: 'in_progress' });
      assert.strictEqual(started.knowledgeHints.related.length, 1);
      assert.strictEqual(started.knowledgeHints.failures, undefined);
      await cli(dir, 'search', 'needle');
      await cli(dir, 'adr', 'show', adr.code);
      assert.strictEqual(attempts, 5);
    } finally {
      SqliteProvider.prototype.recordKnowledgeUsage = original;
    }
  }
  console.log('[PASS] a failed usage write never breaks the command');

  // 5. 오래된 패턴 판정
  {
    const dir = makeWorkspace('usage-stale');
    withStore(dir, (store) => {
      const { pattern, big } = seed(store);
      const start = Date.parse('2026-01-01T00:00:00.000Z');
      const at = (days) => new Date(start + days * DAY).toISOString();
      store._setMeta('knowledge_usage_since', at(0));
      store.db.prepare('UPDATE patterns SET updated_at = ?').run(at(-400));
      const stale = (days, staleDays = 180) =>
        summarizeKnowledgeUsage(store, { staleDays, now: start + days * DAY })
          .stalePatterns.map((p) => p.code)
          .sort();
      const both = [pattern.code, big.code].sort();

      assert.deepStrictEqual(stale(179), [], 'time before tracking started does not count');
      assert.deepStrictEqual(stale(180), both);
      assert.deepStrictEqual(stale(5000, -1), [], '-1 turns the check off');

      store.recordKnowledgeUsage('search', [{ kind: 'pattern', code: pattern.code }]);
      assert.deepStrictEqual(stale(180), both, 'a search hit alone does not keep a pattern fresh');
      store.recordKnowledgeUsage('open', [{ kind: 'pattern', code: pattern.code }]);
      store.db.prepare('UPDATE knowledge_usage SET last_open_at = ?').run(at(100));
      assert.deepStrictEqual(stale(279), [big.code]);
      assert.deepStrictEqual(stale(280), both);
      store.db.prepare('UPDATE patterns SET updated_at = ? WHERE uid = ?').run(at(200), big.uid);
      assert.deepStrictEqual(stale(280), [pattern.code], 'an edit keeps a pattern fresh');
    });
    withStore(dir, (store) => store._setMeta('knowledge_usage_since', '2020-01-01T00:00:00.000Z'));
    await cli(dir, 'config', 'set', 'retention.stalePatternDays', '0');
    assert.match(await cli(dir, 'stats'), /2 pattern\(s\) not opened or edited for 0\+ days/);
  }
  console.log('[PASS] stalePatternDays flags patterns by last open, edit and tracking start');

  // 6. 기존 DB, 복원, Markdown 저장소
  {
    const dir = makeWorkspace('usage-legacy');
    const { pattern } = withStore(dir, seed);
    withStore(dir, (store) => {
      store.db.exec("DROP TABLE knowledge_usage; DELETE FROM meta WHERE key = 'knowledge_usage_since';");
    });
    await call(dir, 'acm_pattern_get', { idOrCode: pattern.code });
    assert.deepStrictEqual(counts(dir, pattern), [0, 0, 1]);

    withStore(dir, (store) => {
      const { since } = store.getKnowledgeUsage();
      assert.ok(Date.parse(since));
      const own = store.exportSnapshot();
      store.importSnapshot(own, 'replace');
      assert.strictEqual(store.getKnowledgeUsage().byUid.size, 1, 'restoring the same workspace keeps usage');
      store.importSnapshot({ ...own, workspaceId: 'other' }, 'replace');
      assert.strictEqual(store.getKnowledgeUsage().byUid.size, 0, 'another workspace starts over');
    });

    const md = makeWorkspace('usage-md', 'markdown');
    withStore(md, seed);
    assert.ok((await call(md, 'acm_search', { query: 'needle' })).count > 0);
    assert.strictEqual(JSON.parse(await cli(md, 'stats', '--json')).knowledgeUsage, null);
    assert.ok(!/L2 Usage/.test(await cli(md, 'stats')));
  }
  console.log('[PASS] existing databases, restores and markdown storage work');
}

run()
  .then(() => console.log('=== Knowledge Usage Tests Passed ==='))
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    if (prevAcmHome === undefined) delete process.env.ACM_HOME;
    else process.env.ACM_HOME = prevAcmHome;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });
