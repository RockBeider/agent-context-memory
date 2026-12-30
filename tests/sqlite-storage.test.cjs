/**
 * tests/sqlite-storage.test.cjs
 *
 * Storage abstraction core, node:sqlite + FTS5 engine, and bilingual Markdown bridge
 * verification suite.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { ROOT_DIR } = require('./helpers/test-env.cjs');

const {
  generateUlid,
  generateShortToken,
  generateShortCode,
  generateTaskCode,
  generatePatternCode,
  generateAdrCode,
  formatTaskCode,
  formatPatternCode,
  formatAdrCode,
  parseCodeNumber,
  isSampleCode,
  isShortIdSuffix,
  parseCode,
  normalizeCodeInput,
  compareRecordsByTimeAndCode,
  normalizeTaskStatus,
  toDisplayStatus,
  toMarkdownCheckbox,
} = require('../scripts/acm/storage/id-utils.cjs');
const { DEFAULT_CONFIG, saveConfig, loadConfig } = require('../scripts/acm/storage/config.cjs');
const { resolveLanguage } = require('../scripts/acm/i18n.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { SqliteProvider } = require('../scripts/acm/storage/sqlite-provider.cjs');
const {
  resolveTaskFiles,
  resolveMemoryFiles,
  importMarkdownToStore,
  exportStoreToMarkdown,
  parseTaskMdFile,
  parseTaskCompletedMdFile,
  parsePatternsFromMd,
  parseAdrsFromMd,
} = require('../scripts/acm/storage/markdown-bridge.cjs');
const {
  isTaskDeletable,
  getTaskDeleteNonRevertNotice,
  detectTaskCleanupSuggestions,
} = require('../scripts/acm/storage/task-hygiene.cjs');

console.log('=== Starting ACM Local SQLite Storage & Commit Engine Integration Tests ===');

// ---------------------------------------------------------------------------
// 1. ULID monotonicity, code formatters, and EN/KO bidirectional status mapping
// ---------------------------------------------------------------------------
{
  const ulids = [];
  for (let i = 0; i < 100; i++) {
    ulids.push(generateUlid(1763860000000));
  }
  for (let i = 1; i < ulids.length; i++) {
    assert.strictEqual(ulids[i].length, 26, 'ULID must be 26 characters');
    assert.ok(ulids[i] > ulids[i - 1], `ULID monotonicity failed: ${ulids[i - 1]} >= ${ulids[i]}`);
  }

  assert.strictEqual(formatTaskCode(1), 'TSK-1');
  assert.strictEqual(formatPatternCode(1), 'P-01');
  assert.strictEqual(formatAdrCode(3), 'LOG-03');
  assert.strictEqual(parseCodeNumber('TSK-18', 'TSK'), 18);
  assert.strictEqual(parseCodeNumber('P-02', 'P'), 2);
  assert.strictEqual(parseCodeNumber('LOG-03', 'LOG'), 3);
  assert.strictEqual(parseCodeNumber('TSK-SAMPLE', 'TSK'), null);
  assert.strictEqual(parseCodeNumber('P-00', 'P'), null);
  assert.strictEqual(parseCodeNumber('LOG-00', 'LOG'), null);
  assert.strictEqual(parseCodeNumber('P-02', 'TSK'), null);

  // Short-ID generation, unbiased alpha-first format, bidirectional parseCode & normalizeCodeInput
  const shortRe = /^[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/;
  for (let i = 0; i < 40; i++) {
    const tCode = generateTaskCode();
    const pCode = generatePatternCode();
    const aCode = generateAdrCode();
    assert.ok(/^TSK-[A-Z0-9]{6}$/.test(tCode) && shortRe.test(tCode.slice(4)), `Invalid task short-id: ${tCode}`);
    assert.ok(/^P-[A-Z0-9]{6}$/.test(pCode) && shortRe.test(pCode.slice(2)), `Invalid pattern short-id: ${pCode}`);
    assert.ok(/^LOG-[A-Z0-9]{6}$/.test(aCode) && shortRe.test(aCode.slice(4)), `Invalid adr short-id: ${aCode}`);
    assert.ok(!/[ILOU]/.test(generateShortToken()), 'Short token must exclude I, L, O, U');
  }
  assert.strictEqual(isSampleCode('TSK-SAMPLE'), true);
  assert.strictEqual(isSampleCode('P-00'), true);
  assert.strictEqual(isSampleCode('LOG-00'), true);
  assert.strictEqual(isShortIdSuffix('K7M29A'), true);
  assert.strictEqual(isShortIdSuffix('123456'), false);
  assert.strictEqual(parseCode('tsk-k7m29a', 'TSK').code, 'TSK-K7M29A');
  assert.strictEqual(parseCode('k7m29a', 'TSK').code, 'TSK-K7M29A');
  assert.strictEqual(parseCode('TSK-18', 'TSK').code, 'TSK-18');
  assert.strictEqual(parseCode('1', 'P').code, 'P-01');
  assert.strictEqual(parseCode('TSK-SAMPLE', 'TSK'), null);
  assert.strictEqual(parseCode('P-02', 'TSK'), null);
  assert.deepStrictEqual(normalizeCodeInput('K7M2', 'TSK'), {
    exactCode: null,
    prefixQuery: 'TSK-K7M2',
    parsed: null,
  });
  assert.strictEqual(normalizeCodeInput('24', 'TSK').exactCode, 'TSK-24');
  assert.strictEqual(
    compareRecordsByTimeAndCode(
      { code: 'TSK-2', createdAt: '2026-11-23T00:00:00.000Z', uid: '01A' },
      { code: 'TSK-10', createdAt: '2026-11-23T00:00:00.000Z', uid: '01B' },
      'TSK'
    ) < 0,
    true
  );

  // English variants
  assert.strictEqual(normalizeTaskStatus('Todo'), 'todo');
  assert.strictEqual(normalizeTaskStatus('In Progress'), 'in_progress');
  assert.strictEqual(normalizeTaskStatus('In Progress (Agent: sub-1)'), 'in_progress');
  assert.strictEqual(normalizeTaskStatus('Ready'), 'ready');
  assert.strictEqual(normalizeTaskStatus('Ready to Commit'), 'ready');
  assert.strictEqual(normalizeTaskStatus('Done'), 'done');
  assert.strictEqual(normalizeTaskStatus('Paused'), 'paused');

  // Korean backward-compatible variants
  assert.strictEqual(normalizeTaskStatus('진행 대기'), 'todo');
  assert.strictEqual(normalizeTaskStatus('진행 중'), 'in_progress');
  assert.strictEqual(normalizeTaskStatus('진행 중 (Agent: sub-1)'), 'in_progress');
  assert.strictEqual(normalizeTaskStatus('커밋 대기'), 'ready');
  assert.strictEqual(normalizeTaskStatus('x'), 'done');
  assert.strictEqual(normalizeTaskStatus('완료'), 'done');
  assert.strictEqual(normalizeTaskStatus('보류'), 'paused');

  // Display / checkbox output by locale (default en + explicit ko)
  assert.strictEqual(toDisplayStatus('ready'), 'Ready');
  assert.strictEqual(toDisplayStatus('in_progress'), 'In Progress');
  assert.strictEqual(toDisplayStatus('ready', 'ko'), '커밋 대기');
  assert.strictEqual(toDisplayStatus('in_progress', 'ko'), '진행 중');
  assert.strictEqual(toMarkdownCheckbox('ready'), 'Ready');
  assert.strictEqual(toMarkdownCheckbox('ready', 'ko'), '커밋 대기');
  assert.strictEqual(toMarkdownCheckbox('done'), 'x');
  assert.strictEqual(toMarkdownCheckbox('todo'), ' ');
  console.log('[PASS] 1. ULID monotonicity, code formatters, and EN/KO status mapping verified.');
}

// ---------------------------------------------------------------------------
// 2~5. SqliteProvider CRUD, 3-element validation, pattern versioning, FTS5 BM25, Lease
// ---------------------------------------------------------------------------
{
  const tempDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-sqlite-unit-'));
  let store = null;
  try {
    assert.strictEqual(DEFAULT_CONFIG.storage.markdownProjection, false, 'DEFAULT_CONFIG.storage.markdownProjection should default to false');
    saveConfig(tempDbDir, { storage: { provider: 'sqlite' } });
    assert.strictEqual(loadConfig(tempDbDir).storage.markdownProjection, false, 'Default sqlite config should disable markdownProjection');
    store = createMemoryStore(tempDbDir);
    assert.strictEqual(store.providerName, 'sqlite', 'Failed to select sqlite provider');

    // 2-1. Reject [Ready] missing 3 elements
    assert.throws(
      () => store.upsertTask({ title: 'Incomplete task', status: 'ready', purpose: 'Only purpose' }),
      /Missing:.*results.*targets/i,
      'Transitioning to [Ready] without all 3 elements must throw'
    );

    // 2-2. Task creation with short-id allocation & empty default owner (no git user.name leak)
    const tskShortRe = /^TSK-[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/;
    const patShortRe = /^P-[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/;
    const adrShortRe = /^LOG-[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/;

    const t1 = store.upsertTask({
      title: 'Build SQLite FTS5 index',
      status: 'in_progress',
      purpose: 'Improve local memory search latency.',
      results: ['scripts/storage/sqlite-provider.cjs: Created FTS5 virtual table'],
      targets: ['scripts/storage/sqlite-provider.cjs'],
      createdAt: '2026-11-23T01:00:00.000Z',
    });
    assert.ok(tskShortRe.test(t1.code), `Expected short-id task code, got: ${t1.code}`);
    assert.strictEqual(t1.status, 'in_progress');
    assert.strictEqual(t1.owner, '', 'tasks.owner must stay empty unless explicitly provided');

    const t2 = store.upsertTask({
      title: 'Integrate group-status.cjs atomic commit',
      status: 'ready',
      purpose: 'Enable SQLite atomic commit and auto-archiving.',
      results: ['scripts/group-status.cjs: Added DB store integration'],
      targets: ['scripts/group-status.cjs'],
      createdAt: '2026-11-23T01:01:00.000Z',
    });
    assert.ok(tskShortRe.test(t2.code), `Expected short-id task code, got: ${t2.code}`);
    assert.notStrictEqual(t2.code, t1.code);
    assert.strictEqual(t2.status, 'ready');

    // Unambiguous prefix lookup & ambiguity rejection
    assert.strictEqual(store.getTask(t1.code.slice(4, 8)).uid, t1.uid, 'Short-id 4-char prefix lookup failed');
    store.upsertTask({ code: 'TSK-K7M111', title: 'Prefix collision A', status: 'todo' });
    store.upsertTask({ code: 'TSK-K7M222', title: 'Prefix collision B', status: 'todo' });
    assert.throws(
      () => store.getTask('K7M'),
      /Ambiguous code prefix/i,
      'Ambiguous 3-char prefix lookup must throw'
    );

    // 2-3. ADR creation (short-id) & empty default author
    const adr1 = store.upsertAdr({
      date: '2026-11-23',
      title: 'Switch to local SQLite-first storage',
      summary: 'Adopt node:sqlite and FTS5 as the default local store',
      relatedArea: 'scripts/storage/, scripts/group-status.cjs',
      relatedTaskCode: t1.code,
      branch: 'main',
      context: 'Resolve Markdown parser coupling and collaboration conflicts',
      decision: 'Introduce SQLite canonical store and StorageProvider abstraction',
      impact: 'Faster search and conflict-free collaboration',
      createdAt: '2026-11-23T01:02:00.000Z',
    });
    assert.ok(adrShortRe.test(adr1.code), `Expected short-id ADR code, got: ${adr1.code}`);
    assert.strictEqual(adr1.author, '', 'adrs.author must stay empty by default');
    assert.strictEqual(store.getAdr(adr1.code.slice(4, 8)).uid, adr1.uid);

    // 3. Pattern v1 and superseded v2 chain + selective ACM_AUTHOR / config.author opt-in
    const p1 = store.upsertPattern({
      category: 'Git/Tooling',
      title: 'Prevent Git Pager Freezes v1',
      summary: 'Disable pager when running Git commands',
      symptom: 'git diff hangs in non-interactive shells',
      solution: 'Inject GIT_PAGER=cat environment variable',
      relatedFiles: ['scripts/group-status.cjs'],
      tags: ['git', 'pager'],
      createdAt: '2026-11-23T01:03:00.000Z',
    });
    assert.ok(patShortRe.test(p1.code), `Expected short-id pattern code, got: ${p1.code}`);
    assert.strictEqual(p1.version, 1);
    assert.strictEqual(p1.author, '', 'patterns.author must stay empty by default');

    const prevEnvAuthor = process.env.ACM_AUTHOR;
    process.env.ACM_AUTHOR = 'opt-in-author';
    let p2;
    try {
      p2 = store.upsertPattern({
        supersedesUid: p1.uid,
        category: 'Git/Tooling',
        title: 'Prevent Git Pager Freezes v2 (Extended)',
        summary: 'Enforce GIT_PAGER=cat and --no-pager together',
        symptom: 'Remaining pager subprocess deadlocks on Windows',
        solution: 'Apply GIT_PAGER=cat, PAGER=cat, and --no-pager on all spawns',
        relatedFiles: ['scripts/group-status.cjs', 'scripts/smart-pull.cjs'],
        tags: ['git', 'pager', 'windows'],
        createdAt: '2026-11-23T01:04:00.000Z',
      });
      const tOptInCheck = store.upsertTask({ title: 'Owner stays empty with ACM_AUTHOR' });
      assert.strictEqual(tOptInCheck.owner, '', 'ACM_AUTHOR must never populate tasks.owner');
    } finally {
      if (prevEnvAuthor === undefined) delete process.env.ACM_AUTHOR;
      else process.env.ACM_AUTHOR = prevEnvAuthor;
    }
    assert.ok(patShortRe.test(p2.code), `Expected short-id pattern code, got: ${p2.code}`);
    assert.notStrictEqual(p2.code, p1.code);
    assert.strictEqual(p2.version, 2);
    assert.strictEqual(p2.supersedesUid, p1.uid);
    assert.strictEqual(p2.author, 'opt-in-author', 'patterns.author should accept ACM_AUTHOR opt-in');
    assert.strictEqual(store.getPattern(p2.code.slice(2, 6)).uid, p2.uid);

    const activePatterns = store.listPatterns();
    assert.strictEqual(activePatterns.length, 1, 'Superseded v1 pattern should be excluded by default');
    assert.strictEqual(activePatterns[0].uid, p2.uid);

    const allPatterns = store.listPatterns({ includeSuperseded: true });
    assert.strictEqual(allPatterns.length, 2, 'includeSuperseded should return both v1 and v2');

    // 4. FTS5 BM25 search (special characters, multilingual, kind filter, tokenBudget, superseded exclusion)
    const pagerHits = store.search('pager', { kind: 'pattern' });
    assert.strictEqual(pagerHits.length, 1, 'FTS5 search must exclude superseded v1 and return v2 only');
    assert.strictEqual(pagerHits[0].uid, p2.uid);

    const specialCharHits1 = store.search(t1.code);
    assert.ok(specialCharHits1.some((h) => h.code === t1.code), 'Hyphenated code search failed');

    const specialCharHits2 = store.search('scripts/group-status.cjs');
    assert.ok(specialCharHits2.length >= 2, 'File path FTS5 search failed');

    const specialCharHits3 = store.search(p2.code);
    assert.ok(specialCharHits3.some((h) => h.code === p2.code), 'Pattern code search failed');

    const commitHits = store.search('atomic commit');
    assert.ok(commitHits.some((h) => h.code === t2.code), 'Keyword phrase search failed');

    const budgetHits = store.search('scripts/group-status.cjs', { tokenBudget: 120 });
    const totalPackedTokens = budgetHits.reduce((acc, h) => acc + h.estimatedTokens, 0);
    assert.ok(totalPackedTokens <= 120, `Token budget exceeded: ${totalPackedTokens} > 120`);

    // 4-1. 조사가 붙은 한글 단어는 접두로 찾고, 정확히 일치한 결과를 먼저 둔다.
    {
      const koDir = path.join(tempDbDir, 'ko-search');
      saveConfig(koDir, { storage: { provider: 'sqlite', markdownProjection: false } });
      const ko = createMemoryStore(koDir, { skipProjection: true, skipMirror: true, skipWorkspaceRegistry: true });
      try {
        const add = (title, purpose = '') => ko.upsertTask({ title, purpose }).code;
        const attached = [add('로그인을 재시도하면 실패하는 문제'), add('로그인이 만료된 뒤 갱신'), add('로그인을, 로그인이 로그인은')];
        // 본문이 길면 bm25 순위가 낮지만 정확히 일치하므로 먼저 나와야 한다.
        const exact = add('화면 정리', '로그인 ' + '다른 설명 '.repeat(60));
        const pattern = ko.upsertPattern({ title: '세션에서 로그인만 유지', symptom: 's', solution: 's' }).code;
        const codes = (query, options) => ko.search(query, options).map((h) => h.code);

        const all = codes('로그인');
        assert.strictEqual(all[0], exact, '정확히 일치한 결과가 먼저 나와야 한다');
        assert.deepStrictEqual([...all].sort(), [...attached, exact, pattern].sort(), '조사가 붙은 기록을 중복 없이 모두 찾아야 한다');
        assert.deepStrictEqual(codes('로그인', { limit: 1 }), [exact]);
        assert.strictEqual(codes('로그인', { limit: 3 }).length, 3);
        assert.strictEqual(codes('로그인', { limit: 0, unlimited: true }).length, 5);
        assert.deepStrictEqual(codes('로그인', { kind: 'pattern' }), [pattern]);
        assert.deepStrictEqual(codes('로그인 실패'), [attached[0]], '모든 단어를 포함한 기록만 찾아야 한다');
        assert.deepStrictEqual(codes('"로그인" (만료)'), [attached[1]], '특수문자가 섞여도 찾아야 한다');
        assert.strictEqual(codes('로그인 없는단어').length, 5, '모두 포함한 기록이 없으면 일부 단어로 찾는다');

        // 한 글자는 정확히 일치할 때만 찾고, 영문은 다른 영문 단어로 늘어나지 않는다.
        const [value, , api] = [add('빈 값 처리'), add('값비싼 작업'), add('api 호출'), add('apiary 문서')];
        assert.deepStrictEqual(codes('값'), [value]);
        assert.deepStrictEqual(codes('api'), [api]);

        // 4-2. 영문 단어 바로 뒤에 한글이 붙은 기록도 찾고, 정확히 일치한 결과를 먼저 둔다.
        const dbAttached = [add('DB를 백업'), add('DB가 손상된 문제'), add('db에서 DB를 읽는 순서')];
        const dbExact = add('저장소 정리', 'DB ' + '다른 설명 '.repeat(60));
        const dbPattern = ko.upsertPattern({ title: 'DB용 점검', symptom: 's', solution: 's' }).code;
        add('dbx 도구');
        add('dbx를 설치');
        add('mydb를 연결');
        for (const query of ['DB', 'db', '"DB"', '(DB)']) {
          const found = codes(query);
          assert.strictEqual(found[0], dbExact, query);
          assert.deepStrictEqual([...found].sort(), [...dbAttached, dbExact, dbPattern].sort(), query);
        }
        assert.deepStrictEqual(codes('DB', { limit: 1 }), [dbExact]);
        assert.strictEqual(codes('DB', { limit: 3 }).length, 3);
        assert.strictEqual(codes('DB', { limit: 0, unlimited: true }).length, 5);
        assert.deepStrictEqual(codes('DB', { kind: 'pattern' }), [dbPattern]);
        assert.deepStrictEqual(codes('DB 백업'), [dbAttached[0]], '모든 단어를 포함한 기록만 찾아야 한다');
        assert.deepStrictEqual(codes('손상 DB'), [dbAttached[1]], '한글 검색어와 섞어도 찾아야 한다');
        assert.strictEqual(codes('DB 없는단어').length, 5, '모두 포함한 기록이 없으면 일부 단어로 찾는다');

        const apiAttached = add('API를 호출');
        assert.deepStrictEqual(codes('api'), [api, apiAttached]);
        const file = add('sqlite-provider.cjs를 수정');
        add('sqlite-provider.mjs를 수정');
        assert.deepStrictEqual(codes('sqlite-provider.cjs'), [file]);
        const version = add('v3에서 변경');
        assert.deepStrictEqual(codes('v3'), [version]);
        const count = add('재시도 7 회');
        add('파일 7개');
        assert.deepStrictEqual(codes('7'), [count], '숫자만 있는 검색어는 단위가 붙은 기록으로 늘리지 않는다');

        // 임시 테이블은 DB 파일에 남지 않고, 새로 추가하거나 지운 기록이 바로 반영된다.
        assert.strictEqual(ko.db.prepare("SELECT count(*) AS n FROM main.sqlite_master WHERE name = 'memory_fts_terms'").get().n, 0);
        const late = add('DB처럼 동작');
        assert.ok(codes('DB').includes(late));
        ko.deleteTask(late);
        assert.ok(!codes('DB').includes(late));

        // 색인 단어를 조회하지 못하면 정확히 일치한 결과만 찾는다.
        const { exec } = ko.db;
        ko.db.exec = () => { throw new Error('no temp table'); };
        try {
          assert.deepStrictEqual(codes('DB'), [dbExact]);
        } finally {
          ko.db.exec = exec;
        }
      } finally {
        ko.close();
      }
      const { buildFtsQueries } = require('../scripts/acm/storage/sqlite-provider.cjs');
      assert.deepStrictEqual(buildFtsQueries('로그인 API'), {
        andQuery: '"로그인" AND "API"', orQuery: '"로그인" OR "API"',
        prefixAndQuery: '"로그인"* AND "API"', prefixOrQuery: '"로그인"* OR "API"',
      });
      const attachedTerms = (term) => (term === 'api' ? ['api를', 'api가'] : []);
      assert.strictEqual(buildFtsQueries('로그인 API', attachedTerms).prefixAndQuery, '"로그인"* AND ("API" OR "api를" OR "api가")');
      assert.strictEqual(buildFtsQueries('my.API)', attachedTerms).prefixAndQuery, '("my.API)" OR "my.api를" OR "my.api가")');
      for (const query of ['', '--', '값', 'login fail', 'DB를']) assert.strictEqual(buildFtsQueries(query).prefixAndQuery, null, query);
    }

    // 5. Lease acquire / conflict / release (including prefix lookup)
    const lease1 = store.acquireLease(t1.code.slice(4, 8), 'agent-alpha', 300);
    assert.strictEqual(lease1.acquired, true);

    const leaseConflict = store.acquireLease(t1.code, 'agent-beta', 300);
    assert.strictEqual(leaseConflict.acquired, false);
    assert.strictEqual(leaseConflict.holder, 'agent-alpha');

    const badRelease = store.releaseLease(t1.code, 'agent-beta');
    assert.strictEqual(badRelease.released, false);

    const goodRelease = store.releaseLease(t1.code, 'agent-alpha');
    assert.strictEqual(goodRelease.released, true);

    const leaseAfterRelease = store.acquireLease(t1.code, 'agent-beta', 300);
    assert.strictEqual(leaseAfterRelease.acquired, true);

    console.log('[PASS] 2~5. CRUD, 3-element validation, pattern chain, FTS5 search, and Lease verified.');
  } finally {
    if (store) store.close();
    fs.rmSync(tempDbDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 6. Bilingual Markdown <-> SQLite lossless roundtrip migration & sample exclusion
// ---------------------------------------------------------------------------
{
  const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-md-roundtrip-'));
  const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-md-export-'));
  const koFixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-ko-roundtrip-'));
  const koExportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-ko-export-'));
  let storeA = null;
  let storeB = null;
  let storeKo = null;

  try {
    // 6-1. English Markdown fixture roundtrip + sample exclusion (self-contained fixture)
    const taskDir = path.join(fixtureDir, '.agents', 'acm', 'task');
    const memoryDir = path.join(fixtureDir, '.agents', 'acm', 'memory');
    const patternsDir = path.join(memoryDir, 'patterns');
    fs.mkdirSync(taskDir, { recursive: true });
    fs.mkdirSync(patternsDir, { recursive: true });

    const taskMdPath = path.join(taskDir, 'task.md');
    const origTaskMd = fs.readFileSync(
      path.join(ROOT_DIR, 'acm-template', '.agents', 'acm', 'task', 'task.md'),
      'utf-8'
    );
    const augmentedTaskMd = [
      origTaskMd,
      '',
      '> ```markdown',
      '> - [Ready] **TSK-SAMPLE. (Sample Example) Codeblock sample**',
      '>   - **Purpose**: Ignored sample',
      '>   - **Results**:',
      '>     - `sample.js`: ignored',
      '>   - **Targets**: `sample.js`',
      '> ```',
      '- [In Progress] **TSK-99. Roundtrip test active task**',
      '  - **Purpose**: Verify lossless Markdown -> SQLite -> Markdown roundtrip',
      '  - **Results**:',
      '    - `src/roundtrip.cjs`: bidirectional conversion verified',
      '  - **Targets**: `src/roundtrip.cjs`',
      '- [Ready] **TSK-K7M29A. Short-ID mixed roundtrip active task**',
      '  - **Purpose**: Verify legacy sequential and short-id tasks coexist seamlessly',
      '  - **Results**:',
      '    - `src/shortid.cjs`: mixed roundtrip verified',
      '  - **Targets**: `src/shortid.cjs`',
    ].join('\n');
    fs.writeFileSync(taskMdPath, augmentedTaskMd, 'utf-8');

    const completedTaskMd = [
      '# Agent Context Memory Task Completed Master (Cold Archive)',
      '',
      '> ```markdown',
      '> ## 0. YYYY-MM-DD Tasks',
      '> - [x] **TSK-SAMPLE. (Sample Example) Ignored completed sample** (Commit: `0000000`)',
      '>   - **Purpose**: Ignored sample',
      '>   - **Results**:',
      '>     - `sample.js`: ignored',
      '>   - **Targets**: `sample.js`',
      '> ```',
      '',
      '---',
      '',
      '## 2026-11-23',
      '',
      '- [x] **TSK-17. Template tracking, commit/smart-pull fixes, and governance CI sync** (Commit: `6781614`)',
      '  - **Purpose**: Verify completed task roundtrip preservation including commit SHA',
      '  - **Results**:',
      '    - `scripts/acm/group-status.cjs`: verified archive roundtrip',
      '  - **Targets**: `scripts/acm/group-status.cjs`',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(taskDir, 'task-completed.md'), completedTaskMd, 'utf-8');

    fs.copyFileSync(
      path.join(ROOT_DIR, 'acm-template', '.agents', 'acm', 'memory', 'patterns', 'P-00-sample-pattern.md'),
      path.join(patternsDir, 'P-00-sample-pattern.md')
    );

    fs.writeFileSync(
      path.join(memoryDir, 'patterns-index.md'),
      [
        '# Learned Patterns Index (Lightweight Knowledge Base Index)',
        '',
        '| ID | Category | Summary | File Link |',
        '| :--- | :--- | :--- | :--- |',
        '| P-00 | [Sample Format] | (Sample Example) Ignored pattern template | [P-00-sample-pattern.md](file:///./patterns/P-00-sample-pattern.md) |',
        '| P-01 | Git/Tooling | Prevent Git CLI process freezes from interactive pagers (`PAGER=cat`) | [P-01-git-pager-freeze-fix.md](file:///./patterns/P-01-git-pager-freeze-fix.md) |',
        '| P-02 | VCS Governance | Task-centric atomic commit governance and automated file classification | [P-02-atomic-commit-governance.md](file:///./patterns/P-02-atomic-commit-governance.md) |',
        '',
      ].join('\n'),
      'utf-8'
    );

    fs.writeFileSync(
      path.join(patternsDir, 'P-01-git-pager-freeze-fix.md'),
      [
        '# [P-01] Prevent Git CLI Process Freezes Caused by Interactive Pagers',
        '',
        '- **Date**: 2026-10-19',
        '- **Category**: Git / Tooling',
        '- **Symptom & Root Cause**: In non-interactive agent shells, long `git diff` or `git log` output triggers an interactive pager (`less`, `more`) that deadlocks the subprocess.',
        '- **Solution Pattern**: Inject `GIT_PAGER: \'cat\'` and `PAGER: \'cat\'` into every `child_process` environment and pass `git --no-pager`.',
        '- **Related Files**: `scripts/acm/group-status.cjs`, `scripts/acm/smart-pull.cjs`, `scripts/acm/audit-push.cjs`',
        '',
      ].join('\n'),
      'utf-8'
    );

    fs.writeFileSync(
      path.join(patternsDir, 'P-02-atomic-commit-governance.md'),
      [
        '# [P-02] Task-Centric Atomic Commit Governance & Auto-Classification',
        '',
        '- **Date**: 2026-10-19',
        '- **Category**: VCS Governance',
        '- **Symptom & Root Cause**: Running bulk `git add .` across multi-feature changes mixes unrelated files into one commit, breaking atomic rollbacks.',
        '- **Solution Pattern**: Record `[Ready]` status and 3 elements (`Purpose`, `Results`, `Targets`), then run `node scripts/acm/group-status.cjs --all` to isolate per-task commits.',
        '- **Related Files**: `scripts/acm/group-status.cjs`',
        '',
      ].join('\n'),
      'utf-8'
    );

    fs.writeFileSync(
      path.join(memoryDir, 'project-changelog.md'),
      [
        '# Project Changelog & Architecture Decision Records (ADR)',
        '',
        '## 1. ADR Index Map',
        '',
        '| ID | Date | Architectural Decision Summary | Related Area |',
        '| :--- | :--- | :--- | :--- |',
        '| **LOG-00** | YYYY-MM-DD | [Sample Format] Ignored sample ADR entry | `AGENTS.md`, `src/` |',
        '| **LOG-03** | 2026-11-23 | Switch ACM default language to English (`en`) with install-time EN/KO i18n | `bin/`, `scripts/`, `acm-template/` |',
        '| **LOG-02** | 2026-11-09 | Integrate auto-archiving (`autoCompleteTask`), `[Ready]` safety gate, and `ADR Index Map` | `scripts/acm/group-status.cjs`, `.agents/` |',
        '| **LOG-01** | 2026-10-19 | Introduce Three-Tier Context Memory architecture and task-centric commit engine | `AGENTS.md`, `scripts/acm/group-status.cjs` |',
        '',
        '---',
        '',
        '## 2. Architecture Decision Details',
        '',
        '### [LOG-00] [YYYY-MM-DD] (Sample Format - NOT a real ADR) Architecture Decision Title',
        '',
        '- **Related Commit/Branch**: `init / main`',
        '- **Context & Goal**:',
        '  - Ignored sample context',
        '- **Architectural Decisions**:',
        '  - Ignored sample decision',
        '- **Expected Impact**:',
        '  - Ignored sample impact',
        '',
        '---',
        '',
        '### [LOG-03] [2026-11-23] English Default Conversion & Install-Time EN/KO i18n Architecture',
        '',
        '- **Related Commit/Branch**: `TSK-19` / `main`',
        '- **Context & Goal**:',
        '  - Standardize ACM primary runtime and templates on English (`en`) while preserving Korean (`ko`) support.',
        '- **Architectural Decisions**:',
        '  - Built a zero-dependency CJS i18n core with separated `en` and `ko` catalogs.',
        '- **Expected Impact**:',
        '  - Reduces baseline governance prompt token usage and simplifies global adoption.',
        '',
        '---',
        '',
        '### [LOG-02] [2026-11-09] Production Hardening, ADR Index Map & Unpolluted Template Samples',
        '',
        '- **Related Commit/Branch**: `TSK-14` / `main`',
        '- **Context & Goal**:',
        '  - Upstream unattended task archiving and safe commit gates into ACM core.',
        '- **Architectural Decisions**:',
        '  - Integrated `autoCompleteTask()`, `[Ready]`-only `--all` filtering, and `ADR Index Map`.',
        '- **Expected Impact**:',
        '  - Eliminates manual task archival drift and prevents secondary `.agents/` commits.',
        '',
        '---',
        '',
        '### [LOG-01] [2026-10-19] Three-Tier Context Memory System Introduction',
        '',
        '- **Related Commit/Branch**: `init` / `main`',
        '- **Context & Goal**:',
        '  - Solve context window overflow in long-running AI-assisted projects.',
        '- **Architectural Decisions**:',
        '  - Separated L1 working tasks, L2 sharded knowledge, and L3 cold archive.',
        '- **Expected Impact**:',
        '  - Keeps baseline session token overhead near zero.',
        '',
      ].join('\n'),
      'utf-8'
    );

    saveConfig(fixtureDir, { storage: { provider: 'sqlite', markdownProjection: false } });
    storeA = new SqliteProvider(fixtureDir).open();
    const importRes = importMarkdownToStore(fixtureDir, storeA);
    assert.ok(importRes.tasks >= 1, 'Active task not imported');
    assert.ok(importRes.completedTasks >= 1, 'Completed task not imported');
    assert.ok(importRes.patterns >= 2, 'Patterns (P-01, P-02) not imported');
    assert.ok(importRes.adrs >= 3, 'ADRs (LOG-01..03) not imported');

    const tasksA = storeA.listTasks({ includeDone: true });
    const patternsA = storeA.listPatterns();
    const adrsA = storeA.listAdrs();
    assert.ok(!tasksA.some((t) => t.code.includes('SAMPLE') || t.code === 'TSK-0'), 'Sample task leaked into DB');
    assert.ok(!patternsA.some((p) => p.code === 'P-00'), 'P-00 sample leaked into DB');
    assert.ok(!adrsA.some((a) => a.code === 'LOG-00'), 'LOG-00 sample leaked into DB');

    exportStoreToMarkdown(exportDir, storeA, { lang: 'en' });

    const parsedActive = parseTaskMdFile(path.join(exportDir, '.agents', 'acm', 'task', 'task.md'));
    const parsedDone = parseTaskCompletedMdFile(path.join(exportDir, '.agents', 'acm', 'task', 'task-completed.md'));
    const parsedPatterns = parsePatternsFromMd(exportDir);
    const parsedAdrs = parseAdrsFromMd(exportDir);

    assert.strictEqual(parsedActive.length, tasksA.filter((t) => t.status !== 'done').length);
    assert.strictEqual(parsedDone.length, tasksA.filter((t) => t.status === 'done').length);
    assert.strictEqual(parsedPatterns.length, patternsA.length);
    assert.strictEqual(parsedAdrs.length, adrsA.length);

    storeB = new SqliteProvider(exportDir).open();
    importMarkdownToStore(exportDir, storeB);
    assert.strictEqual(storeB.listTasks({ includeDone: true }).length, tasksA.length);
    assert.strictEqual(storeB.listPatterns().length, patternsA.length);
    assert.strictEqual(storeB.listAdrs().length, adrsA.length);
    assert.strictEqual(storeB.getTask('TSK-17').commitSha, storeA.getTask('TSK-17').commitSha);
    assert.strictEqual(storeB.getTask('K7M2').code, 'TSK-K7M29A');
    assert.strictEqual(storeB.getPattern('P-01').title, storeA.getPattern('P-01').title);
    assert.strictEqual(storeB.getAdr('LOG-02').title, storeA.getAdr('LOG-02').title);

    // 6-2. Korean backward-compatibility Markdown fixture roundtrip
    fs.mkdirSync(path.join(koFixtureDir, '.agents', 'acm', 'task'), { recursive: true });
    fs.mkdirSync(path.join(koFixtureDir, '.agents', 'acm', 'memory', 'patterns'), { recursive: true });
    fs.writeFileSync(
      path.join(koFixtureDir, '.agents', 'acm', 'task', 'task.md'),
      [
        '# Agent Context Memory Task Master (작업 단일 정본)',
        '## 1. 활성 작업 목록 (Active Tasks)',
        '- [커밋 대기] **TSK-5. 한국어 태스크 파싱 호환 검증**',
        '  - **목적**: 기존 한국어 포맷 무손실 적재 검증',
        '  - **수행결과**:',
        '    - `src/ko.cjs`: 한국어 파싱 확인',
        '  - **대상영역**: `src/ko.cjs`',
      ].join('\n'),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(koFixtureDir, '.agents', 'acm', 'task', 'task-completed.md'),
      '# Completed\n\n## 2026-11-20\n\n- [x] **TSK-4. 선행 한국어 작업** (Commit: `abc1234`)\n  - **목적**: 선행 작업\n  - **수행결과**:\n    - `a.js`: 완료\n  - **대상영역**: `a.js`\n',
      'utf-8'
    );
    fs.writeFileSync(
      path.join(koFixtureDir, '.agents', 'acm', 'memory', 'patterns-index.md'),
      '| ID | 카테고리 | 핵심 요약 | 파일 링크 |\n| :--- | :--- | :--- | :--- |\n| P-01 | Git | 한국어 패턴 | [P-01-ko.md](file:///./patterns/P-01-ko.md) |\n',
      'utf-8'
    );
    fs.writeFileSync(
      path.join(koFixtureDir, '.agents', 'acm', 'memory', 'patterns', 'P-01-ko.md'),
      '# [P-01] 한국어 패턴\n\n- **일자**: 2026-11-20\n- **도메인 분류**: Git\n- **증상 및 원인**: 한국어 증상\n- **해결 패턴**: 한국어 해법\n- **연관 파일**: `scripts/ko.cjs`\n',
      'utf-8'
    );
    fs.writeFileSync(
      path.join(koFixtureDir, '.agents', 'acm', 'memory', 'project-changelog.md'),
      [
        '# Changelog',
        '## 1. ADR Index Map',
        '| ID | 일자 | 핵심 아키텍처 결정 요약 | 관련 영역 |',
        '| :--- | :--- | :--- | :--- |',
        '| **LOG-01** | 2026-11-20 | 한국어 ADR 결정 | `scripts/` |',
        '',
        '## 2. ADR 상세 기록',
        '### [LOG-01] [2026-11-20] 한국어 ADR 제목',
        '- **관련 커밋/브랜치**: `TSK-4` / `main`',
        '- **결정 배경 및 목적**:',
        '  - 한국어 배경',
        '- **아키텍처 결정 사항**:',
        '  - 한국어 결정',
        '- **예상 효과**:',
        '  - 한국어 효과',
      ].join('\n'),
      'utf-8'
    );

    saveConfig(koFixtureDir, { language: 'ko', storage: { provider: 'sqlite', markdownProjection: false } });
    storeKo = new SqliteProvider(koFixtureDir).open();
    const koImport = importMarkdownToStore(koFixtureDir, storeKo);
    assert.strictEqual(koImport.tasks, 1);
    assert.strictEqual(koImport.completedTasks, 1);
    assert.strictEqual(koImport.patterns, 1);
    assert.strictEqual(koImport.adrs, 1);
    assert.strictEqual(storeKo.getTask('TSK-5').status, 'ready');
    assert.strictEqual(storeKo.getAdr('LOG-01').decision, '한국어 결정');

    exportStoreToMarkdown(koExportDir, storeKo, { lang: 'ko' });
    const exportedKoTask = fs.readFileSync(path.join(koExportDir, '.agents', 'acm', 'task', 'task.md'), 'utf-8');
    assert.ok(exportedKoTask.includes('- [커밋 대기] **TSK-5.'), 'Korean projection missing [커밋 대기]');
    assert.ok(exportedKoTask.includes('**목적**:'), 'Korean projection missing **목적**');

    console.log('[PASS] 6. Bilingual EN/KO Markdown <-> SQLite lossless roundtrip and sample exclusion verified.');
  } finally {
    if (storeA) storeA.close();
    if (storeB) storeB.close();
    if (storeKo) storeKo.close();
    fs.rmSync(fixtureDir, { recursive: true, force: true });
    fs.rmSync(exportDir, { recursive: true, force: true });
    fs.rmSync(koFixtureDir, { recursive: true, force: true });
    fs.rmSync(koExportDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 8. Legacy .agents/ read fallbacks (config.json, .acm-meta.json, local/memory.db, task/, memory/)
// ---------------------------------------------------------------------------
{
  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-legacy-fallback-'));
  try {
    fs.mkdirSync(path.join(legacyDir, '.agents', 'local'), { recursive: true });
    fs.mkdirSync(path.join(legacyDir, '.agents', 'task'), { recursive: true });
    fs.mkdirSync(path.join(legacyDir, '.agents', 'memory', 'patterns'), { recursive: true });

    fs.writeFileSync(
      path.join(legacyDir, '.agents', 'config.json'),
      JSON.stringify({ version: 1, language: 'ko', storage: { provider: 'sqlite' } }, null, 2),
      'utf-8'
    );
    fs.writeFileSync(path.join(legacyDir, '.agents', 'local', 'memory.db'), '', 'utf-8');
    fs.writeFileSync(path.join(legacyDir, '.agents', 'task', 'task.md'), '# Legacy Task\n', 'utf-8');
    fs.writeFileSync(path.join(legacyDir, '.agents', 'memory', 'patterns-index.md'), '# Legacy Patterns\n', 'utf-8');

    const legacyCfg = loadConfig(legacyDir);
    assert.strictEqual(legacyCfg.explicit, true);
    assert.strictEqual(legacyCfg.storage.provider, 'sqlite');
    assert.strictEqual(legacyCfg.storage.dbPath, '.agents/local/memory.db', 'Legacy config without dbPath should resolve to legacy .agents/local/memory.db when present');
    assert.strictEqual(resolveLanguage(legacyDir), 'ko', 'Legacy .agents/config.json language fallback failed');

    const legacyTaskFiles = resolveTaskFiles(legacyDir);
    assert.strictEqual(legacyTaskFiles.taskFile, path.join(legacyDir, '.agents', 'task', 'task.md'));
    const legacyMemFiles = resolveMemoryFiles(legacyDir);
    assert.strictEqual(legacyMemFiles.patternsIndexFile, path.join(legacyDir, '.agents', 'memory', 'patterns-index.md'));

    // Also verify implicit legacy DB fallback when config.json does not exist
    fs.unlinkSync(path.join(legacyDir, '.agents', 'config.json'));
    fs.writeFileSync(path.join(legacyDir, '.agents', '.acm-meta.json'), JSON.stringify({ language: 'ko' }), 'utf-8');
    const implicitLegacyCfg = loadConfig(legacyDir);
    assert.strictEqual(implicitLegacyCfg.explicit, false);
    assert.strictEqual(implicitLegacyCfg.storage.provider, 'sqlite');
    assert.strictEqual(implicitLegacyCfg.storage.dbPath, '.agents/local/memory.db');
    assert.strictEqual(resolveLanguage(legacyDir), 'ko', 'Legacy .agents/.acm-meta.json language fallback failed');

    console.log('[PASS] 8. Legacy .agents/ read fallbacks verified.');
  } finally {
    fs.rmSync(legacyDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 9. MarkdownProvider owner roundtrip & file-backed lease verification
// ---------------------------------------------------------------------------
{
  assert.strictEqual(normalizeTaskStatus('[Ready (Agent: agent-worker-1)]'), 'ready');
  assert.strictEqual(normalizeTaskStatus('[커밋 대기 (Agent: agent-worker-1)]'), 'ready');
  assert.strictEqual(normalizeTaskStatus('[In Progress (Agent: w1)]'), 'in_progress');
  assert.strictEqual(normalizeTaskStatus('[Paused (Agent: w1)]'), 'paused');

  const mdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-md-owner-lease-'));
  let mdStore = null;
  try {
    saveConfig(mdDir, { language: 'en', storage: { provider: 'markdown' } });
    mdStore = createMemoryStore(mdDir, { lang: 'en' });
    assert.strictEqual(mdStore.providerName, 'markdown');

    const tTodo = mdStore.upsertTask({
      title: 'Markdown todo with owner',
      status: 'todo',
      owner: 'agent-worker-1',
    });
    const tProg = mdStore.upsertTask({
      title: 'Markdown in-progress with owner',
      status: 'in_progress',
      owner: 'agent-worker-2',
    });
    const tReady = mdStore.upsertTask({
      title: 'Markdown ready with owner',
      status: 'ready',
      owner: 'agent-worker-1',
      purpose: 'Verify owner and lease persistence in markdown mode',
      results: ['Updated bridge and provider'],
      targets: ['scripts/acm/storage/markdown-provider.cjs'],
    });

    const { taskFile } = resolveTaskFiles(mdDir);
    const taskMdText = fs.readFileSync(taskFile, 'utf-8');
    assert.ok(taskMdText.includes('[Todo (Agent: agent-worker-1)]'), 'Todo owner missing in task.md');
    assert.ok(taskMdText.includes('[In Progress (Agent: agent-worker-2)]'), 'In Progress owner missing in task.md');
    assert.ok(taskMdText.includes('[Ready (Agent: agent-worker-1)]'), 'Ready owner missing in task.md');

    mdStore.close();
    mdStore = createMemoryStore(mdDir, { lang: 'en' });
    assert.strictEqual(mdStore.getTask(tTodo.code).owner, 'agent-worker-1');
    assert.strictEqual(mdStore.getTask(tProg.code).owner, 'agent-worker-2');
    assert.strictEqual(mdStore.getTask(tReady.code).owner, 'agent-worker-1');
    assert.strictEqual(mdStore.getTask(tReady.code).status, 'ready');

    // Lease acquisition, contention, mismatch rejection, force release, and completeTask cleanup
    const lease1 = mdStore.acquireLease(tReady.code, 'agent-alpha', 300);
    assert.strictEqual(lease1.acquired, true);
    assert.strictEqual(lease1.owner, 'agent-alpha');
    const leasesFile = path.join(mdDir, '.agents', 'acm', 'local', 'leases.json');
    assert.ok(fs.existsSync(leasesFile), 'leases.json should be created on acquireLease');
    assert.strictEqual(mdStore.getTask(tReady.code).leaseOwner, 'agent-alpha');

    const leaseConflict = mdStore.acquireLease(tReady.code, 'agent-beta', 300);
    assert.strictEqual(leaseConflict.acquired, false);
    assert.strictEqual(leaseConflict.holder, 'agent-alpha');

    const badRelease = mdStore.releaseLease(tReady.code, 'agent-beta');
    assert.strictEqual(badRelease.released, false);
    assert.strictEqual(badRelease.holder, 'agent-alpha');

    const forcedRelease = mdStore.releaseLease(tReady.code, 'agent-beta', { force: true });
    assert.strictEqual(forcedRelease.released, true);
    assert.strictEqual(mdStore.getTask(tReady.code).leaseOwner, null);

    const lease2 = mdStore.acquireLease(tReady.code, 'agent-beta', 300);
    assert.strictEqual(lease2.acquired, true);
    mdStore.completeTask(tReady.code, 'deadbeef');
    assert.strictEqual(mdStore.getTask(tReady.code).leaseOwner, null);
    const leasesAfterComplete = JSON.parse(fs.readFileSync(leasesFile, 'utf-8'));
    assert.strictEqual(leasesAfterComplete[tReady.code], undefined, 'completeTask should clear task lease');

    // Korean owner roundtrip + explicit Owner property line parsing
    mdStore.close();
    saveConfig(mdDir, { language: 'ko', storage: { provider: 'markdown' } });
    mdStore = createMemoryStore(mdDir, { lang: 'ko' });
    const tKo = mdStore.upsertTask({
      title: '한글 소유자 테스트',
      status: 'in_progress',
      owner: '에이전트-1',
    });
    assert.ok(fs.readFileSync(taskFile, 'utf-8').includes('[진행 중 (Agent: 에이전트-1)]'));
    assert.strictEqual(mdStore.getTask(tKo.code).owner, '에이전트-1');

    fs.appendFileSync(
      taskFile,
      '- [ ] **TSK-M2K9Q4. Owner property line**\n  - **Owner**: explicit-prop-agent\n',
      'utf-8'
    );
    const parsedWithProp = parseTaskMdFile(taskFile).find((t) => t.code === 'TSK-M2K9Q4');
    assert.ok(parsedWithProp && parsedWithProp.owner === 'explicit-prop-agent', 'Explicit Owner line parsing failed');

    console.log('[PASS] 9. MarkdownProvider owner roundtrip & file-backed lease verified.');
  } finally {
    if (mdStore) mdStore.close();
    fs.rmSync(mdDir, { recursive: true, force: true });
  }
}

// 10. Task deletion policy, soft-delete FTS cleanup, MarkdownProvider deletion & cleanup suggestion engine
{
  const delSqlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-del-sqlite-'));
  const delMdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-del-md-'));
  let delSqlStore = null;
  let delMdStore = null;

  try {
    saveConfig(delSqlDir, {
      ...DEFAULT_CONFIG,
      language: 'en',
      storage: { provider: 'sqlite', markdownProjection: false },
    });
    delSqlStore = createMemoryStore(delSqlDir, { lang: 'en' });

    assert.strictEqual(isTaskDeletable({ status: 'todo' }), true);
    assert.strictEqual(isTaskDeletable({ status: 'paused' }), true);
    assert.strictEqual(isTaskDeletable({ status: 'done' }), true);
    assert.strictEqual(isTaskDeletable({ status: 'in_progress' }), false);
    assert.strictEqual(isTaskDeletable({ status: 'ready' }), false);
    assert.ok(/not reverted/i.test(getTaskDeleteNonRevertNotice('en')));
    assert.ok(/원복되지/.test(getTaskDeleteNonRevertNotice('ko')));

    const todoT = delSqlStore.upsertTask({ title: 'DeleteTargetToken Todo task', status: 'todo' });
    const leaseRes = delSqlStore.acquireLease(todoT.code, 'agent-del', 300);
    assert.strictEqual(leaseRes.acquired, true);

    const progT = delSqlStore.upsertTask({ title: 'InProgress protected task', status: 'in_progress' });
    const readyT = delSqlStore.upsertTask({
      title: 'Ready protected task',
      status: 'ready',
      purpose: 'Protect ready',
      results: ['Verified'],
      targets: ['scripts/acm/storage/sqlite-provider.cjs'],
    });
    const pausedT = delSqlStore.upsertTask({ title: 'Paused empty candidate', status: 'paused' });
    const doneBaseT = delSqlStore.upsertTask({ title: 'Refactor storage token index', status: 'todo' });
    delSqlStore.completeTask(doneBaseT.code, '1af644c1234567');
    const dupPausedT = delSqlStore.upsertTask({
      title: 'REFACTOR storage-token index',
      status: 'paused',
      purpose: 'Refactor storage token index follow-up',
    });

    assert.throws(() => delSqlStore.deleteTask(progT.code, { lang: 'en' }), /Cannot delete task|삭제할 수 없습니다/i);
    assert.throws(() => delSqlStore.deleteTask(readyT.code, { lang: 'en' }), /Cannot delete task|삭제할 수 없습니다/i);

    const visibleForHygiene = delSqlStore.listTasks({ includeDone: true, includeArchived: false });
    const suggestions = detectTaskCleanupSuggestions(visibleForHygiene, { lang: 'en' });
    const dupSug = suggestions.find((s) => s.code === dupPausedT.code);
    const emptySug = suggestions.find((s) => s.code === pausedT.code);
    assert.ok(dupSug && dupSug.reasonCode === 'duplicate_or_superseded', 'Expected duplicate suggestion');
    assert.strictEqual(dupSug.deletable, true);
    assert.strictEqual(dupSug.suggestedCommitSha, null);
    assert.strictEqual(dupSug.relatedUid, doneBaseT.uid);
    assert.deepStrictEqual(dupSug.recommendedActions, ['compare']);
    assert.doesNotMatch(dupSug.reason, /1af644c|delete|pause/i);
    const done = { ...doneBaseT, status: 'done', commitSha: '1af644c1234567' };
    const check = (overrides, options = {}) => detectTaskCleanupSuggestions(
      [done, { ...todoT, status: 'todo', title: '별도 작업', updatedAt: '2026-01-01T00:00:00Z', ...overrides }],
      { now: '2026-01-02T00:00:00Z', lang: 'ko', ...options }
    );
    assert.deepStrictEqual(check({ title: done.code + ' 후속' }), []);
    assert.deepStrictEqual(check({ purpose: done.code + ' 구현을 참고', commitSha: done.commitSha }), []);
    assert.deepStrictEqual(check({ title: done.title + ' 개선' }), []);
    assert.deepStrictEqual(check({ title: done.title, parentUid: done.uid }), []);
    assert.match(check({ title: done.title, status: 'in_progress' })[0].reason, /동일한 제목/);
    for (const status of ['ready', 'done']) {
      assert.deepStrictEqual(check({ title: done.title, status }, { staleDays: 0 }), []);
    }
    for (const status of ['todo', 'paused', 'in_progress']) {
      const days = status === 'in_progress' ? 14 : 30;
      const task = { status, results: ['진행 기록'] };
      const boundary = Date.UTC(2026, 0, 1 + days);
      assert.deepStrictEqual(check(task, { now: new Date(boundary - 1) }), []);
      assert.strictEqual(check(task, { now: new Date(boundary) })[0].reasonCode, 'stale_task');
      assert.strictEqual(check(task, { staleDays: 1 })[0].reasonCode, 'stale_task');
    }
    assert.ok(emptySug && emptySug.reasonCode === 'empty_paused', 'Expected empty_paused suggestion');
    assert.strictEqual(suggestions.some((s) => s.code === doneBaseT.code), false);

    const staleSuggestions = detectTaskCleanupSuggestions(
      [
        {
          uid: 'u-stale',
          code: 'TSK-STALE1',
          title: 'Old stalled in-progress task',
          status: 'in_progress',
          results: ['partial'],
          targets: ['a.js'],
          updatedAt: '2026-01-01T00:00:00.000Z',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      { now: new Date('2026-02-01T00:00:00.000Z'), staleDays: 14, lang: 'en' }
    );
    assert.strictEqual(staleSuggestions.length, 1);
    assert.strictEqual(staleSuggestions[0].reasonCode, 'stale_task');
    assert.strictEqual(staleSuggestions[0].deletable, false);
    assert.deepStrictEqual(staleSuggestions[0].recommendedActions, ['complete', 'pause_then_delete']);

    const delTodo = delSqlStore.deleteTask(todoT.code, { lang: 'en' });
    assert.strictEqual(delTodo.code, todoT.code);
    assert.strictEqual(delSqlStore.getTask(todoT.code), null);
    assert.strictEqual(delSqlStore.search('DeleteTargetToken', { kind: 'task' }).length, 0);

    const delPaused = delSqlStore.deleteTask(pausedT.code, { lang: 'en' });
    assert.strictEqual(delPaused.code, pausedT.code);
    const delDone = delSqlStore.deleteTask(doneBaseT.code, { lang: 'en' });
    assert.strictEqual(delDone.code, doneBaseT.code);
    assert.strictEqual(delSqlStore.listTasks({ includeDone: true }).some((t) => t.code === doneBaseT.code), false);

    // MarkdownProvider deleteTask parity
    saveConfig(delMdDir, {
      ...DEFAULT_CONFIG,
      language: 'en',
      storage: { provider: 'markdown' },
    });
    delMdStore = createMemoryStore(delMdDir, { lang: 'en' });
    const mdTodo = delMdStore.upsertTask({ title: 'MD Todo delete', status: 'todo' });
    const mdProg = delMdStore.upsertTask({ title: 'MD InProgress keep', status: 'in_progress' });
    const mdReady = delMdStore.upsertTask({
      title: 'MD Ready keep',
      status: 'ready',
      purpose: 'Ready purpose',
      results: ['Result 1'],
      targets: ['file.js'],
    });
    const mdPaused = delMdStore.upsertTask({ title: 'MD Paused delete', status: 'paused' });
    const mdDone = delMdStore.upsertTask({ title: 'MD Done delete', status: 'todo' });
    delMdStore.completeTask(mdDone.code, 'abc1234');

    assert.throws(() => delMdStore.deleteTask(mdProg.code, { lang: 'en' }), /Cannot delete task|삭제할 수 없습니다/i);
    assert.throws(() => delMdStore.deleteTask(mdReady.code, { lang: 'en' }), /Cannot delete task|삭제할 수 없습니다/i);

    delMdStore.deleteTask(mdTodo.code, { lang: 'en' });
    delMdStore.deleteTask(mdPaused.code, { lang: 'en' });
    delMdStore.deleteTask(mdDone.code, { lang: 'en' });

    const { taskFile: delMdTaskFile, completedFile: delMdDoneFile } = resolveTaskFiles(delMdDir);
    const remainingActiveCodes = parseTaskMdFile(delMdTaskFile).map((t) => t.code);
    const remainingDoneCodes = parseTaskCompletedMdFile(delMdDoneFile).map((t) => t.code);
    assert.deepStrictEqual(remainingActiveCodes.includes(mdTodo.code), false);
    assert.deepStrictEqual(remainingActiveCodes.includes(mdPaused.code), false);
    assert.deepStrictEqual(remainingActiveCodes.includes(mdProg.code), true);
    assert.deepStrictEqual(remainingActiveCodes.includes(mdReady.code), true);
    assert.deepStrictEqual(remainingDoneCodes.includes(mdDone.code), false);

    console.log('[PASS] 10. Task deletion policy, FTS cleanup, MarkdownProvider deletion, and cleanup suggestion engine verified.');
  } finally {
    if (delSqlStore) delSqlStore.close();
    if (delMdStore) delMdStore.close();
    fs.rmSync(delSqlDir, { recursive: true, force: true });
    fs.rmSync(delMdDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 11. Parent-subtask 1-level hierarchy, validation, detach, snapshot, hygiene
// ---------------------------------------------------------------------------
{
  const hierSqlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-hier-sql-'));
  const hierMdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-hier-md-'));
  let sqlStore = null;
  let sqlRestore = null;
  let mdStore = null;
  try {
    sqlStore = new SqliteProvider(hierSqlDir).open();
    const parent = sqlStore.upsertTask({
      title: 'Feature Auth Refactor',
      status: 'in_progress',
      groupName: 'Auth',
    });
    const phase1 = sqlStore.upsertTask({
      title: 'Feature Auth Refactor Phase 1',
      status: 'todo',
      parentCode: parent.code,
      groupName: 'Auth',
    });
    const phase2 = sqlStore.upsertTask({
      title: 'Feature Auth Refactor Phase 2',
      status: 'in_progress',
      parentUid: parent.uid,
      groupName: 'Auth',
    });

    assert.strictEqual(phase1.parentUid, parent.uid);
    assert.strictEqual(phase1.parentCode, parent.code);
    assert.strictEqual(phase2.parentUid, parent.uid);
    assert.strictEqual(phase2.parentCode, parent.code);

    // Filter by parentCode & groupName
    assert.strictEqual(sqlStore.listTasks({ parentCode: parent.code }).length, 2);
    assert.strictEqual(sqlStore.listTasks({ groupName: 'auth' }).length, 3);

    // 4 validation rules
    assert.throws(
      () => sqlStore.upsertTask({ title: 'Bad parent', parentCode: 'TSK-ZZZZZZ' }, { lang: 'en' }),
      /not found/i
    );
    assert.throws(
      () => sqlStore.upsertTask({ uid: parent.uid, parentCode: parent.code }, { lang: 'en' }),
      /cannot reference itself/i
    );
    assert.throws(
      () => sqlStore.upsertTask({ title: '2-level nest', parentCode: phase1.code }, { lang: 'en' }),
      /1-level/i
    );
    const otherParent = sqlStore.upsertTask({ title: 'Other Root', status: 'todo' });
    assert.throws(
      () => sqlStore.upsertTask({ uid: parent.uid, parentCode: otherParent.code }, { lang: 'en' }),
      /already has active subtasks/i
    );

    // Detach via 'none' and re-attach
    const detached = sqlStore.upsertTask({ uid: phase1.uid, parentCode: 'none' });
    assert.strictEqual(detached.parentUid, null);
    assert.strictEqual(detached.parentCode, null);
    const reattached = sqlStore.upsertTask({ uid: phase1.uid, parentCode: parent.code });
    assert.strictEqual(reattached.parentUid, parent.uid);

    // Hygiene must NOT flag parent or sibling phases as duplicate_or_superseded
    sqlStore.completeTask(phase1.code, 'sha1111');
    const allForHyg = sqlStore.listTasks({ includeDone: true });
    const hygSugs = detectTaskCleanupSuggestions(allForHyg, { lang: 'en' });
    assert.ok(
      !hygSugs.some(
        (s) =>
          s.reasonCode === 'duplicate_or_superseded' &&
          (s.code === parent.code || s.code === phase2.code)
      ),
      'Parent or sibling subtask must not be flagged as duplicate_or_superseded'
    );

    // Active subtask blocks parent deletion
    sqlStore.upsertTask({ uid: parent.uid, status: 'paused' });
    assert.throws(
      () => sqlStore.deleteTask(parent.code, { lang: 'en' }),
      /subtask\(s\) are active/i
    );

    // Snapshot round-trip (reverse order: child before parent)
    const snap = sqlStore.exportSnapshot();
    const reversedSnap = { ...snap, tasks: [...snap.tasks].reverse() };
    const restoreDir = path.join(hierSqlDir, 'restore');
    sqlRestore = new SqliteProvider(restoreDir).open();
    sqlRestore.importSnapshot(reversedSnap, 'replace');
    const restoredP2 = sqlRestore.getTask(phase2.code);
    assert.strictEqual(restoredP2.parentUid, parent.uid);
    assert.strictEqual(restoredP2.parentCode, parent.code);

    // Pause active child, delete parent -> detaches children safely
    sqlStore.upsertTask({ uid: phase2.uid, status: 'paused' });
    const delParentRes = sqlStore.deleteTask(parent.code, { lang: 'en' });
    assert.ok(delParentRes.detachedSubtaskCodes.includes(phase2.code));
    const p2After = sqlStore.getTask(phase2.code);
    assert.strictEqual(p2After.parentUid, null);
    assert.strictEqual(p2After.parentCode, null);

    // MarkdownProvider round-trip & SQLite snapshot import
    const { MarkdownProvider } = require('../scripts/acm/storage/markdown-provider.cjs');
    mdStore = new MarkdownProvider(hierMdDir, { lang: 'ko' }).open();
    mdStore.importSnapshot(snap, 'replace');
    const mdP2 = mdStore.getTask(phase2.code);
    assert.strictEqual(mdP2.parentCode, parent.code);
    assert.strictEqual(mdStore.listTasks({ includeDone: true, parentCode: parent.code }).length, 2);

    mdStore.upsertTask({ code: parent.code, status: 'paused' });
    assert.throws(
      () => mdStore.deleteTask(parent.code, { lang: 'ko' }),
      /하위 서브태스크/i
    );
    mdStore.upsertTask({ code: phase2.code, status: 'paused' });
    const mdDel = mdStore.deleteTask(parent.code, { lang: 'ko' });
    assert.ok(mdDel.detachedSubtaskCodes.includes(phase2.code));
    assert.strictEqual(mdStore.getTask(phase2.code).parentCode, null);

    console.log('[PASS] 11. Parent-subtask hierarchy, validation, detach, snapshot, and hygiene verified.');
  } finally {
    if (sqlStore) sqlStore.close();
    if (sqlRestore) sqlRestore.close();
    if (mdStore) mdStore.close();
    fs.rmSync(hierSqlDir, { recursive: true, force: true });
    fs.rmSync(hierMdDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 12. MarkdownProvider reload order preservation (tasks, subtasks, CLI/MCP, snapshot, reopen, Registered)
// ---------------------------------------------------------------------------
async function runMarkdownOrderTests() {
  const { spawnSync } = require('child_process');
  const { MarkdownProvider } = require('../scripts/acm/storage/markdown-provider.cjs');
  const mcp = require('../scripts/acm/mcp-server.cjs');
  const cliPath = path.join(ROOT_DIR, 'scripts', 'acm', 'acm-db-cli.cjs');

  const runCli = (cwd, args) => {
    const res = spawnSync(process.execPath, [cliPath, ...args], {
      cwd,
      encoding: 'utf-8',
      env: { ...process.env, ACM_ROOT_DIR: cwd },
    });
    assert.strictEqual(res.status, 0, `CLI failed (${args.join(' ')}): ${res.stdout}\n${res.stderr}`);
    return res.stdout;
  };

  const mdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-md-order-'));
  const snapReplaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-md-order-replace-'));
  const snapMergeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-md-order-merge-'));
  let mdStore = null;
  let replaceStore = null;
  let mergeStore = null;
  try {
    saveConfig(mdDir, { language: 'en', storage: { provider: 'markdown' } });
    const { taskFile } = resolveTaskFiles(mdDir);

    // 12-1. 역순 코드 생성 -> 재로드 -> 중간 태스크 상태 수정 -> 신규 태스크 추가 -> 재로드
    mdStore = new MarkdownProvider(mdDir, { lang: 'en' }).open();
    mdStore.upsertTask({ code: 'TSK-ZZZZ01', title: 'First reversed', status: 'todo' });
    mdStore.upsertTask({ code: 'TSK-MMMM02', title: 'Second reversed', status: 'in_progress' });
    mdStore.upsertTask({ code: 'TSK-AAAA03', title: 'Third reversed', status: 'todo' });
    mdStore.close();

    mdStore = new MarkdownProvider(mdDir, { lang: 'en' }).open();
    assert.deepStrictEqual(
      parseTaskMdFile(taskFile).map((t) => t.code),
      ['TSK-ZZZZ01', 'TSK-MMMM02', 'TSK-AAAA03'],
      'task.md must keep creation order after reload with reversed codes'
    );
    assert.deepStrictEqual(
      mdStore.listTasks().map((t) => t.code),
      ['TSK-ZZZZ01', 'TSK-MMMM02', 'TSK-AAAA03'],
      'listTasks must keep task.md order after reload'
    );

    mdStore.upsertTask({
      code: 'TSK-MMMM02',
      status: 'ready',
      purpose: 'Middle task ready transition',
      results: ['Updated middle task'],
      targets: ['scripts/acm/storage/markdown-provider.cjs'],
    });
    mdStore.upsertTask({ code: 'TSK-BBBB04', title: 'Fourth appended', status: 'todo' });
    mdStore.close();

    mdStore = new MarkdownProvider(mdDir, { lang: 'en' }).open();
    const expectedMain = ['TSK-ZZZZ01', 'TSK-MMMM02', 'TSK-AAAA03', 'TSK-BBBB04'];
    assert.deepStrictEqual(parseTaskMdFile(taskFile).map((t) => t.code), expectedMain);
    assert.deepStrictEqual(mdStore.listTasks().map((t) => t.code), expectedMain);

    // 12-2. 부모 아래 역순 코드 하위 태스크 생성 -> 재로드 -> 다른 태스크 수정 -> 재로드 -> CLI/MCP 검증
    mdStore.upsertTask({
      code: 'TSK-YYYY11',
      title: 'Subtask first',
      status: 'todo',
      parentCode: 'TSK-ZZZZ01',
    });
    mdStore.upsertTask({
      code: 'TSK-AAAA12',
      title: 'Subtask second',
      status: 'in_progress',
      parentCode: 'TSK-ZZZZ01',
    });
    mdStore.close();

    mdStore = new MarkdownProvider(mdDir, { lang: 'en' }).open();
    mdStore.upsertTask({ code: 'TSK-BBBB04', title: 'Fourth updated', status: 'in_progress' });
    mdStore.close();

    mdStore = new MarkdownProvider(mdDir, { lang: 'en' }).open();
    const expectedAllActive = [
      'TSK-ZZZZ01',
      'TSK-YYYY11',
      'TSK-AAAA12',
      'TSK-MMMM02',
      'TSK-AAAA03',
      'TSK-BBBB04',
    ];
    const expectedSubs = ['TSK-YYYY11', 'TSK-AAAA12'];
    assert.deepStrictEqual(parseTaskMdFile(taskFile).map((t) => t.code), expectedAllActive);
    assert.deepStrictEqual(
      mdStore.listTasks({ parentCode: 'TSK-ZZZZ01' }).map((t) => t.code),
      expectedSubs
    );

    const listJson = JSON.parse(runCli(mdDir, ['task', 'list', '--json']));
    assert.deepStrictEqual(listJson.tasks.map((t) => t.code), expectedAllActive);
    const listText = runCli(mdDir, ['task', 'list']);
    const listTextCodes = Array.from(listText.matchAll(/\b(TSK-[A-Z0-9]+):/g)).map((m) => m[1]);
    assert.deepStrictEqual(listTextCodes, expectedAllActive, `CLI list text order mismatch:\n${listText}`);

    const showJson = JSON.parse(runCli(mdDir, ['task', 'show', 'TSK-ZZZZ01', '--json']));
    assert.deepStrictEqual(showJson.subtasks.map((t) => t.code), expectedSubs);
    const showText = runCli(mdDir, ['task', 'show', 'TSK-ZZZZ01']);
    const subIdx1 = showText.indexOf('TSK-YYYY11');
    const subIdx2 = showText.indexOf('TSK-AAAA12');
    assert.ok(subIdx1 !== -1 && subIdx2 !== -1 && subIdx1 < subIdx2, `CLI show subtask order mismatch:\n${showText}`);

    const mcpResp = await mcp.handleJsonRpcMessage(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'acm_task_list', arguments: { rootDir: mdDir } },
      },
      mcp.createToolContext({ rootDir: mdDir })
    );
    const mcpBody = JSON.parse(mcpResp.result.content[0].text);
    assert.deepStrictEqual(mcpBody.tasks.map((t) => t.code), expectedAllActive);

    // 12-3. exportSnapshot -> importSnapshot('replace' / 'merge') 왕복 순서 유지
    const snap = mdStore.exportSnapshot();
    saveConfig(snapReplaceDir, { language: 'en', storage: { provider: 'markdown' } });
    replaceStore = new MarkdownProvider(snapReplaceDir, { lang: 'en' }).open();
    replaceStore.importSnapshot(snap, 'replace');
    assert.deepStrictEqual(
      parseTaskMdFile(resolveTaskFiles(snapReplaceDir).taskFile).map((t) => t.code),
      expectedAllActive,
      'importSnapshot(replace) must preserve active task order'
    );
    assert.deepStrictEqual(replaceStore.listTasks().map((t) => t.code), expectedAllActive);

    saveConfig(snapMergeDir, { language: 'en', storage: { provider: 'markdown' } });
    mergeStore = new MarkdownProvider(snapMergeDir, { lang: 'en' }).open();
    mergeStore.upsertTask({ code: 'TSK-WWWW99', title: 'Local existing', status: 'todo' });
    mergeStore.close();
    mergeStore = new MarkdownProvider(snapMergeDir, { lang: 'en' }).open();
    const localCreatedAt = mergeStore.getTask('TSK-WWWW99').createdAt;
    const sameTsSnap = {
      ...snap,
      tasks: snap.tasks.map((task) =>
        task.status !== 'done' ? { ...task, createdAt: localCreatedAt } : task
      ),
    };
    mergeStore.importSnapshot(sameTsSnap, 'merge');
    const expectedMerged = ['TSK-WWWW99', ...expectedAllActive];
    assert.deepStrictEqual(
      parseTaskMdFile(resolveTaskFiles(snapMergeDir).taskFile).map((t) => t.code),
      expectedMerged,
      'importSnapshot(merge) must preserve local and snapshot active order when timestamps match'
    );
    assert.deepStrictEqual(mergeStore.listTasks().map((t) => t.code), expectedMerged);

    // 서로 다른 시각이면 생성 시각 오름차순으로 정렬한다(동일 코드 재정렬 없음).
    const earlierIso = new Date(Date.parse(localCreatedAt) - 60000).toISOString();
    const earlierDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-md-order-earlier-'));
    try {
      saveConfig(earlierDir, { language: 'en', storage: { provider: 'markdown' } });
      const earlierStore = new MarkdownProvider(earlierDir, { lang: 'en' }).open();
      earlierStore.upsertTask({ code: 'TSK-WWWW99', title: 'Local newer', status: 'todo' });
      earlierStore.close();
      const earlierStore2 = new MarkdownProvider(earlierDir, { lang: 'en' }).open();
      earlierStore2.importSnapshot(
        {
          ...snap,
          tasks: snap.tasks.map((task) =>
            task.status !== 'done' ? { ...task, createdAt: earlierIso } : task
          ),
        },
        'merge'
      );
      assert.deepStrictEqual(
        earlierStore2.listTasks().map((t) => t.code),
        [...expectedAllActive, 'TSK-WWWW99'],
        'importSnapshot(merge) must order older active tasks before newer ones'
      );
      earlierStore2.close();
    } finally {
      fs.rmSync(earlierDir, { recursive: true, force: true });
    }

    // 12-4. done -> in_progress 재오픈 태스크는 기존 활성 태스크 끝에 배치된다
    mdStore.upsertTask({ code: 'TSK-DDDD05', title: 'Reopen target', status: 'todo' });
    mdStore.completeTask('TSK-DDDD05', 'deadbeef');
    mdStore.upsertTask({ code: 'TSK-DDDD05', status: 'in_progress' });
    mdStore.close();
    mdStore = new MarkdownProvider(mdDir, { lang: 'en' }).open();
    assert.deepStrictEqual(
      mdStore.listTasks().map((t) => t.code),
      [...expectedAllActive, 'TSK-DDDD05'],
      'reopened task must be placed at the end of active tasks'
    );

    // 12-5. task.md에 Registered 날짜가 섞여 있어도 기록 순서를 유지한다
    const mixedDateContent = [
      '# Agent Context Memory Task Master (Single Source of Truth)',
      '',
      '## 1. Active Tasks',
      '- [ ] **TSK-ZZZZ91. Newer registered first**',
      '  - **Registered**: 2026-12-21',
      '- [ ] **TSK-AAAA92. Older registered second**',
      '  - **Registered**: 2026-11-01',
      '- [ ] **TSK-MMMM93. No registered date third**',
      '',
    ].join('\n');
    fs.writeFileSync(taskFile, mixedDateContent, 'utf-8');
    mdStore.close();
    mdStore = new MarkdownProvider(mdDir, { lang: 'en' }).open();
    assert.deepStrictEqual(
      mdStore.listTasks().map((t) => t.code),
      ['TSK-ZZZZ91', 'TSK-AAAA92', 'TSK-MMMM93'],
      'mixed Registered dates must still preserve task.md record order'
    );

    console.log('[PASS] 12. MarkdownProvider reload order preservation verified (tasks, subtasks, CLI/MCP, snapshot, reopen, Registered).');
  } finally {
    if (mdStore) mdStore.close();
    if (replaceStore) replaceStore.close();
    if (mergeStore) mergeStore.close();
    fs.rmSync(mdDir, { recursive: true, force: true });
    fs.rmSync(snapReplaceDir, { recursive: true, force: true });
    fs.rmSync(snapMergeDir, { recursive: true, force: true });
  }
}

runMarkdownOrderTests()
  .then(() => {
    // 13. Subtask manual sortOrder / reorderSubtasks (SQLite + Markdown + snapshot)
    const dirSql = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-reorder-sql-'));
    const dirRestore = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-reorder-restore-'));
    const dirMd = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-reorder-md-'));
    let s1;
    let s2;
    let md;
    try {
      const { MarkdownProvider } = require('../scripts/acm/storage/markdown-provider.cjs');
      s1 = new SqliteProvider(dirSql, { lang: 'en' }).open();
      const parent = s1.upsertTask({ title: 'Parent Reorder', status: 'in_progress' });
      const other = s1.upsertTask({ title: 'Other Parent', status: 'todo' });
      const c1 = s1.upsertTask({ title: 'Step 1', status: 'todo', parentUid: parent.uid, createdAt: '2026-01-01T01:00:00.000Z' });
      const c2 = s1.upsertTask({ title: 'Step 2', status: 'todo', parentUid: parent.uid, createdAt: '2026-01-01T02:00:00.000Z' });
      const c3 = s1.upsertTask({ title: 'Step 3', status: 'todo', parentUid: parent.uid, createdAt: '2026-01-01T03:00:00.000Z' });
      const foreign = s1.upsertTask({ title: 'Foreign', status: 'todo', parentUid: other.uid });

      assert.strictEqual(c1.sortOrder, null);
      // Full orderedIds
      const r1 = s1.reorderSubtasks(parent.code, { orderedIds: [c3.code, c1.code, c2.code] });
      assert.deepStrictEqual(r1.subtasks.map((t) => t.code), [c3.code, c1.code, c2.code]);
      assert.deepStrictEqual(r1.subtasks.map((t) => t.sortOrder), [0, 1, 2]);
      // listTasks by parent honors sortOrder ASC
      assert.deepStrictEqual(
        s1.listTasks({ parentUid: parent.uid }).map((t) => t.code),
        [c3.code, c1.code, c2.code]
      );
      // Partial orderedIds keeps omitted siblings after
      const r2 = s1.reorderSubtasks(parent.uid, { orderedIds: [c2.code] });
      assert.deepStrictEqual(r2.subtasks.map((t) => t.code), [c2.code, c3.code, c1.code]);
      // moveId with afterId / beforeId / index (1-based)
      assert.deepStrictEqual(
        s1.reorderSubtasks(parent.uid, { moveId: c1.code, beforeId: c3.code }).subtasks.map((t) => t.code),
        [c2.code, c1.code, c3.code]
      );
      assert.deepStrictEqual(
        s1.reorderSubtasks(parent.uid, { moveId: c2.code, afterId: c1.code }).subtasks.map((t) => t.code),
        [c1.code, c2.code, c3.code]
      );
      assert.deepStrictEqual(
        s1.reorderSubtasks(parent.uid, { moveId: c3.code, index: 1 }).subtasks.map((t) => t.code),
        [c3.code, c1.code, c2.code]
      );
      // Adding a new subtask to manually ordered parent appends at MAX+1
      const c4 = s1.upsertTask({ title: 'Step 4', status: 'todo', parentUid: parent.uid });
      assert.strictEqual(c4.sortOrder, 3);
      // Validation errors
      assert.throws(() => s1.reorderSubtasks(parent.uid, { orderedIds: [c1.code, c1.code] }), { code: 'INVALID_SUBTASK_ORDER' });
      assert.throws(() => s1.reorderSubtasks(parent.uid, { orderedIds: [foreign.code] }), { code: 'INVALID_SUBTASK_ORDER' });
      assert.throws(() => s1.reorderSubtasks(parent.uid, { moveId: c1.code, index: 99 }), { code: 'INVALID_SUBTASK_ORDER' });
      assert.throws(() => s1.reorderSubtasks(parent.uid, { moveId: c1.code, beforeId: c1.code }), { code: 'INVALID_SUBTASK_ORDER' });
      assert.throws(() => s1.reorderSubtasks(c1.uid, { reset: true }), { code: 'INVALID_SUBTASK_ORDER' });
      // Snapshot round-trip preserves sortOrder
      const snap = s1.exportSnapshot({ includeDeleted: false });
      s2 = new SqliteProvider(dirRestore, { lang: 'en' }).open();
      s2.importSnapshot(snap, 'replace');
      assert.deepStrictEqual(
        s2.listTasks({ parentCode: parent.code }).map((t) => [t.code, t.sortOrder]),
        [
          [c3.code, 0],
          [c1.code, 1],
          [c2.code, 2],
          [c4.code, 3],
        ]
      );
      // MarkdownProvider supports import + reorder + reset
      md = new MarkdownProvider(dirMd, { lang: 'en' }).open();
      md.importSnapshot(snap, 'replace');
      assert.deepStrictEqual(
        md.listTasks({ parentCode: parent.code }).map((t) => t.code),
        [c3.code, c1.code, c2.code, c4.code]
      );
      const mdMoved = md.reorderSubtasks(parent.code, { moveId: c4.code, index: 2 });
      assert.deepStrictEqual(mdMoved.subtasks.map((t) => t.code), [c3.code, c4.code, c1.code, c2.code]);
      const mdReset = md.reorderSubtasks(parent.code, { reset: true });
      assert.strictEqual(mdReset.reset, true);
      assert.ok(mdReset.subtasks.every((t) => t.sortOrder === null));
      // Detach clears sortOrder
      const detached = s1.upsertTask({ uid: c3.uid, parentUid: null });
      assert.strictEqual(detached.sortOrder, null);
      // Reset clears sortOrder
      const rReset = s1.reorderSubtasks(parent.uid, { reset: true });
      assert.strictEqual(rReset.reset, true);
      assert.ok(rReset.subtasks.every((t) => t.sortOrder === null));
      console.log('[PASS] 13. Subtask manual sortOrder & reorderSubtasks verified (SQLite, Markdown, snapshot).');
    } finally {
      if (s1) s1.close();
      if (s2) s2.close();
      if (md) md.close();
      fs.rmSync(dirSql, { recursive: true, force: true });
      fs.rmSync(dirRestore, { recursive: true, force: true });
      fs.rmSync(dirMd, { recursive: true, force: true });
    }
    console.log('=== All SQLite storage unit & integration tests passed (0 errors) ===\n');
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
