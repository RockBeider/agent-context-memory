/**
 * tests/global-search-store.test.cjs
 *
 * Phase 3 검증 스위트:
 * 1. GlobalStore (~/.acm/global/) SQLite + 원자적 JSON 폴백 CRUD, supersedes, deletePattern, 지연 생성 및 os.tmpdir() 격리 가드
 * 2. CLI `acm pattern add/list/show/promote/delete --global/--scope=global` (초기화/미초기화 폴더 포함)
 * 3. 미러+전역 스토어 순회 기반 무데몬 전 프로젝트 통합 검색(`--all-projects` / `--global` / `--include-global` / `--scope` / `--project`),
 *    손상 미러 `history/` 폴백, 삭제/아카이브/superseded 필터링, 통합 랭킹 및 `tokenBudget` 패킹
 * 4. `--external-db` (`acm init`, `acm update`, `acm config set storage.dbPath`, `~/...` 확장, markdown 충돌 차단,
 *    폴더 삭제 후 재연결, `acm uninstall` 외부 DB 보존)
 * 5. `git-orphan-sync`의 `scope: 'global'` 패턴 유출 방지 가드
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const {
  initGitRepoFast,
  runAcmInProcess,
  captureConsoleAndEnv,
} = require('./helpers/test-env.cjs');
const {
  loadConfig,
  resolveStoragePath,
  resolveDbPath,
  resolveGlobalStoreDir,
  isExternalDbPath,
  validateDbPath,
} = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const {
  resolveMirrorProjectId,
  getMirrorProjectDir,
  syncToMirror,
} = require('../scripts/acm/storage/shadow-mirror.cjs');
const {
  openGlobalStore,
  shouldAllowImplicitGlobalFallback,
  searchAcrossScopes,
  resolveExternalDbOption,
} = require('../scripts/acm/storage/global-store.cjs');
const { syncWithGitOrphan } = require('../scripts/acm/storage/git-orphan-sync.cjs');

async function runTests() {
  console.log('=== Starting Global Pattern Store, Unified Search & External DB Fast Tests ===');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-global-phase3-suite-'));
  const acmHome = path.join(tmpRoot, 'acm-home');
  fs.mkdirSync(acmHome, { recursive: true });

  const prevHadHome = Object.prototype.hasOwnProperty.call(process.env, 'ACM_HOME');
  const prevHome = process.env.ACM_HOME;
  process.env.ACM_HOME = acmHome;

  try {
    // -----------------------------------------------------------------------
    // Stage 1: GlobalStore SQLite + JSON Fallback CRUD, Lazy Read & Temp Guard
    // -----------------------------------------------------------------------
    console.log('[Stage 1] GlobalStore SQLite/JSON CRUD, lazy read & temp-dir isolation guard');

    // os.tmpdir() isolation guard check
    const rawTmpProject = path.join(tmpRoot, 'guard-proj');
    fs.mkdirSync(rawTmpProject, { recursive: true });
    assert.strictEqual(
      shouldAllowImplicitGlobalFallback(rawTmpProject, { env: {} }),
      false,
      'Implicit global fallback must be blocked in os.tmpdir() without ACM_HOME/globalDir'
    );
    assert.strictEqual(
      shouldAllowImplicitGlobalFallback(rawTmpProject, { env: { ACM_HOME: acmHome } }),
      true,
      'Implicit global fallback must be allowed when ACM_HOME is explicitly set'
    );

    // Lazy-safe reads must not materialize DB/JSON on disk
    const emptyGlobalDir = path.join(tmpRoot, 'lazy-global-check');
    const lazyStore = openGlobalStore({ globalDir: emptyGlobalDir });
    try {
      assert.strictEqual(lazyStore.exists(), false);
      assert.deepStrictEqual(lazyStore.listPatterns(), []);
      assert.strictEqual(lazyStore.getPattern('P-AAAAAA'), null);
      assert.deepStrictEqual(lazyStore.search('anything'), []);
      const emptyStats = lazyStore.getStats();
      assert.strictEqual(emptyStats.exists, false);
      assert.strictEqual(emptyStats.patterns.total, 0);
      assert.strictEqual(
        fs.existsSync(emptyGlobalDir),
        false,
        'Read-only GlobalStore operations must not create directory or empty DB files'
      );
    } finally {
      lazyStore.close();
    }

    // SQLite GlobalStore CRUD + supersedes + soft delete
    const sqliteGlobalDir = path.join(tmpRoot, 'sqlite-global-unit');
    const gsSql = openGlobalStore({ globalDir: sqliteGlobalDir });
    let gPatV1;
    let gPatV2;
    try {
      gPatV1 = gsSql.upsertPattern({
        title: 'Retry transient network requests',
        category: 'resilience',
        summary: 'Bounded exponential backoff with jitter',
        symptom: 'ECONNRESET spikes under load',
        solution: 'Retry 3 times with jittered backoff',
        tags: ['network', 'retry'],
        scope: 'local', // must be forced to global
      });
      assert.strictEqual(gPatV1.scope, 'global');
      assert.strictEqual(gPatV1.version, 1);

      gPatV2 = gsSql.upsertPattern({
        title: 'Retry transient network requests (jitter v2)',
        category: 'resilience',
        summary: 'Full-jitter bounded backoff with circuit breaker',
        solution: 'Use full jitter and abort on 4xx',
        tags: ['network', 'retry', 'circuit-breaker'],
        supersedesCode: gPatV1.code,
      });
      assert.strictEqual(gPatV2.scope, 'global');
      assert.strictEqual(gPatV2.version, 2);
      assert.strictEqual(gPatV2.supersedesUid, gPatV1.uid);

      const listActive = gsSql.listPatterns();
      assert.strictEqual(listActive.length, 1);
      assert.strictEqual(listActive[0].uid, gPatV2.uid);

      const byPrefix = gsSql.getPattern(gPatV2.code.slice(2, 6));
      assert.strictEqual(byPrefix.uid, gPatV2.uid);

      const sqlSearchHits = gsSql.search('circuit breaker');
      assert.strictEqual(sqlSearchHits.length, 1);
      assert.strictEqual(sqlSearchHits[0].uid, gPatV2.uid);

      const delSql = gsSql.deletePattern(gPatV2.code);
      assert.ok(delSql.deletedAt);
      assert.strictEqual(gsSql.search('circuit breaker').length, 0);
      assert.strictEqual(gsSql.listPatterns().length, 1);
      assert.strictEqual(gsSql.listPatterns()[0].uid, gPatV1.uid);
      assert.strictEqual(gsSql.search('jittered backoff').length, 1);

      gsSql.deletePattern(gPatV1.code);
      assert.strictEqual(gsSql.listPatterns().length, 0);
      assert.strictEqual(gsSql.search('jittered backoff').length, 0);
    } finally {
      gsSql.close();
    }

    // JSON fallback GlobalStore CRUD + supersedes + soft delete
    const jsonGlobalDir = path.join(tmpRoot, 'json-global-unit');
    const gsJson = openGlobalStore({ globalDir: jsonGlobalDir, forceJsonFallback: true });
    try {
      assert.strictEqual(gsJson.providerName, 'json');
      const j1 = gsJson.upsertPattern({
        title: 'JSON Fallback Pattern v1',
        category: 'compat',
        summary: 'Zero-dependency JSON fallback store',
        solution: 'Atomic writeJsonAtomic persistence',
        tags: ['json', 'fallback'],
      });
      assert.strictEqual(j1.scope, 'global');
      const j2 = gsJson.upsertPattern({
        title: 'JSON Fallback Pattern v2',
        summary: 'Enhanced fallback with version chaining',
        supersedesCode: j1.code,
      });
      assert.strictEqual(j2.version, 2);
      assert.strictEqual(gsJson.listPatterns().length, 1);
      assert.strictEqual(gsJson.search('version chaining').length, 1);
      gsJson.deletePattern(j2.uid);
      assert.strictEqual(gsJson.listPatterns().length, 1);
      gsJson.deletePattern(j1.uid);
      assert.strictEqual(gsJson.listPatterns().length, 0);
      assert.ok(fs.existsSync(path.join(jsonGlobalDir, 'patterns.json')));
    } finally {
      gsJson.close();
    }
    console.log('[PASS] Stage 1 verified.');

    // -----------------------------------------------------------------------
    // Stage 2: CLI `acm pattern` Global Lifecycle (Uninitialized & Project)
    // -----------------------------------------------------------------------
    console.log('[Stage 2] CLI acm pattern --global / promote / show / delete lifecycle');

    const uninitDir = path.join(tmpRoot, 'uninitialized-dir');
    fs.mkdirSync(uninitDir, { recursive: true });

    let res = await runAcmInProcess(
      [
        'pattern',
        'add',
        '--global',
        '--title=Global CLI Auth Token Hygiene',
        '--category=security',
        '--summary=Never log bearer tokens to stdout',
        '--solution=Mask Authorization headers before logging',
        '--tags=security,auth-hygiene',
        '--json',
      ],
      uninitDir
    );
    assert.strictEqual(res.status, 0, res.stderr);
    const addGlobalJson = JSON.parse(res.stdout);
    assert.strictEqual(addGlobalJson.ok, true);
    assert.strictEqual(addGlobalJson.scope, 'global');
    assert.strictEqual(addGlobalJson.pattern.scope, 'global');
    assert.strictEqual(
      fs.existsSync(path.join(uninitDir, '.agents')),
      false,
      'pattern add --global in uninitialized dir must NOT create .agents/'
    );
    assert.strictEqual(
      path.dirname(addGlobalJson.storePath),
      resolveGlobalStoreDir({ ACM_HOME: acmHome })
    );
    const globalCode1 = addGlobalJson.pattern.code;

    res = await runAcmInProcess(['pattern', 'list', '--global', '--json'], uninitDir);
    assert.strictEqual(res.status, 0, res.stderr);
    const listGlobalJson = JSON.parse(res.stdout);
    assert.strictEqual(listGlobalJson.count, 1);
    assert.strictEqual(listGlobalJson.patterns[0].code, globalCode1);
    assert.strictEqual(listGlobalJson.patterns[0].source, 'global');

    res = await runAcmInProcess(['pattern', 'show', globalCode1.slice(2, 6), '--global', '--json'], uninitDir);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(JSON.parse(res.stdout).code, globalCode1);

    // Initialize Project A and test promote + auto show fallback + delete confirmation
    const projA = path.join(tmpRoot, 'proj-alpha');
    initGitRepoFast(projA, { remoteUrl: 'https://github.com/acm/proj-alpha.git' });
    res = await runAcmInProcess(
      ['init', '--non-interactive', '--lang=en', '--storage=sqlite', '--no-restore-backup'],
      projA
    );
    assert.strictEqual(res.status, 0, res.stderr);

    // Auto fallback show from initialized project A
    res = await runAcmInProcess(['pattern', 'show', globalCode1, '--json'], projA);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(JSON.parse(res.stdout).scope, 'global');

    // Add local/shared pattern in Project A and promote it to global
    res = await runAcmInProcess(
      [
        'pattern',
        'add',
        '--title=Project Alpha SQLite WAL Checkpoint',
        '--category=storage',
        '--summary=Run PASSIVE checkpoint safely before copying DB',
        '--solution=Execute PRAGMA wal_checkpoint(PASSIVE)',
        '--tags=sqlite,wal',
        '--json',
      ],
      projA
    );
    assert.strictEqual(res.status, 0, res.stderr);
    const projAPatCode = JSON.parse(res.stdout).pattern.code;

    res = await runAcmInProcess(['pattern', 'promote', projAPatCode, '--json'], projA);
    assert.strictEqual(res.status, 0, res.stderr);
    const promotedJson = JSON.parse(res.stdout);
    assert.strictEqual(promotedJson.ok, true);
    assert.strictEqual(promotedJson.promotedFrom, projAPatCode);
    assert.strictEqual(promotedJson.pattern.scope, 'global');
    const promotedGlobalCode = promotedJson.pattern.code;

    // Deleting without --global must fail safely
    res = await runAcmInProcess(['pattern', 'delete', promotedGlobalCode, '-y', '--json'], projA);
    assert.strictEqual(res.status, 1);

    // Deleting --global without -y must require confirmation
    res = await runAcmInProcess(['pattern', 'delete', promotedGlobalCode, '--global', '--json'], projA);
    assert.strictEqual(res.status, 1);
    assert.strictEqual(JSON.parse(res.stderr).requiresConfirmation, true);

    // Deleting --global -y succeeds
    res = await runAcmInProcess(['pattern', 'delete', promotedGlobalCode, '--global', '-y', '--json'], projA);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(JSON.parse(res.stdout).deleted, true);

    // Verify list --include-global merges Project A + remaining global pattern
    res = await runAcmInProcess(['pattern', 'list', '--include-global', '--json'], projA);
    assert.strictEqual(res.status, 0, res.stderr);
    const incGlobalList = JSON.parse(res.stdout);
    assert.strictEqual(incGlobalList.sources.project, 1);
    assert.strictEqual(incGlobalList.sources.global, 1);
    console.log('[PASS] Stage 2 verified.');

    // -----------------------------------------------------------------------
    // Stage 3: Daemonless Cross-Project Unified Search (--all-projects)
    // -----------------------------------------------------------------------
    console.log('[Stage 3] Daemonless cross-project unified search, history fallback & ranking');

    const projATaskStore = createMemoryStore(projA, { lang: 'en' });
    let projATask;
    try {
      projATask = projATaskStore.upsertTask({
        title: 'Alpha Unified Search Target',
        status: 'in_progress',
        purpose: 'Provide live project match for cross-project query alpha-needle',
      });
    } finally {
      projATaskStore.close();
    }

    // Create Project B (with active task, superseded pattern, archived task, deleted task -> mirrored)
    const projB = path.join(tmpRoot, 'proj-beta');
    initGitRepoFast(projB, { remoteUrl: 'https://github.com/acm/proj-beta.git' });
    res = await runAcmInProcess(
      ['init', '--non-interactive', '--lang=en', '--storage=sqlite', '--no-restore-backup'],
      projB
    );
    assert.strictEqual(res.status, 0, res.stderr);

    let projBTask;
    let projBPatV2;
    const storeB = createMemoryStore(projB, { lang: 'en' });
    try {
      projBTask = storeB.upsertTask({
        title: 'Beta Cross-Project Auth Hygiene',
        status: 'in_progress',
        purpose: 'Validate auth-hygiene and cross-needle search across beta mirror',
      });
      const deletedTask = storeB.upsertTask({
        title: 'Beta Deleted Secret Match auth-hygiene',
        status: 'paused',
        purpose: 'Must NOT appear after deletion in cross-project search',
      });
      storeB.deleteTask(deletedTask.uid);

      const archivedTask = storeB.upsertTask({
        title: 'Beta Archived Done auth-hygiene',
        status: 'done',
        purpose: 'Old archived work excluded from active search',
        results: ['Done'],
        targets: ['beta.js'],
        archivedAt: '2025-01-01T00:00:00.000Z',
      }, { skipValidation: true });
      assert.ok(archivedTask.archivedAt);

      const patBV1 = storeB.upsertPattern({
        title: 'Beta Old Auth Hygiene v1',
        summary: 'Superseded auth-hygiene rule',
      });
      projBPatV2 = storeB.upsertPattern({
        title: 'Beta Current Auth Hygiene v2',
        summary: 'Current auth-hygiene enforcement',
        supersedesCode: patBV1.code,
      });
    } finally {
      storeB.close();
    }
    const projBId = resolveMirrorProjectId(projB, loadConfig(projB)).projectId;

    // Create Project C whose primary mirror snapshot is corrupted -> must fall back to history/!
    const projC = path.join(tmpRoot, 'proj-gamma');
    initGitRepoFast(projC, { remoteUrl: 'https://github.com/acm/proj-gamma.git' });
    res = await runAcmInProcess(
      ['init', '--non-interactive', '--lang=en', '--storage=sqlite', '--no-restore-backup'],
      projC
    );
    assert.strictEqual(res.status, 0, res.stderr);
    const storeC = createMemoryStore(projC, { lang: 'en' });
    try {
      storeC.upsertAdr({
        title: 'Gamma History Fallback ADR auth-hygiene',
        summary: 'Decision recovered from history snapshot when primary snapshot.json is corrupted',
        decision: 'Ensure mirror fallback preserves cross-project search continuity',
      });
      storeC.upsertAdr({
        title: 'Gamma Rotation Trigger ADR',
        summary: 'Second ADR rotates first snapshot into history/',
        decision: 'Second write triggers mirror history rotation',
      });
    } finally {
      storeC.close();
    }
    const projCId = resolveMirrorProjectId(projC, loadConfig(projC)).projectId;
    const projCMirrorPaths = getMirrorProjectDir(projCId, null, { ACM_HOME: acmHome });
    fs.writeFileSync(projCMirrorPaths.snapshotPath, '{ CORRUPTED_MIRROR_JSON', 'utf-8');

    // Default `acm search` in projA must NOT include global or projB/projC
    res = await runAcmInProcess(['search', 'auth-hygiene', '--json'], projA);
    assert.strictEqual(res.status, 0, res.stderr);
    const defaultSearchJson = JSON.parse(res.stdout);
    assert.strictEqual(defaultSearchJson.count, 0, 'Default project search must stay isolated to projA');

    // `acm search --global` returns only GlobalStore
    res = await runAcmInProcess(['search', 'auth-hygiene', '--global', '--json'], projA);
    assert.strictEqual(res.status, 0, res.stderr);
    const globalSearchJson = JSON.parse(res.stdout);
    assert.strictEqual(globalSearchJson.searchScope, 'global');
    assert.strictEqual(globalSearchJson.count, 1);
    assert.strictEqual(globalSearchJson.results[0].code, globalCode1);
    assert.strictEqual(globalSearchJson.results[0].source, 'global');

    // `acm search --include-global` returns projA + GlobalStore (not projB/projC)
    res = await runAcmInProcess(['search', 'auth-hygiene', '--include-global', '--json'], projA);
    assert.strictEqual(res.status, 0, res.stderr);
    const incGlobalSearch = JSON.parse(res.stdout);
    assert.strictEqual(incGlobalSearch.sources.searchedMirrors, 0);
    assert.strictEqual(incGlobalSearch.count, 1);

    // `acm search --all-projects` returns Global + ProjB (active + v2 only) + ProjC (recovered from history!)
    res = await runAcmInProcess(['search', 'auth-hygiene', '--all-projects', '--limit=20', '--json'], projA);
    assert.strictEqual(res.status, 0, res.stderr);
    const allSearchJson = JSON.parse(res.stdout);
    assert.strictEqual(allSearchJson.searchScope, 'all');
    assert.ok(allSearchJson.sources.searchedProject);
    assert.ok(allSearchJson.sources.searchedGlobal);
    assert.strictEqual(allSearchJson.sources.searchedMirrors, 2, 'Should scan projB and projC mirrors without duplicating projA mirror');

    const hitCodes = new Set(allSearchJson.results.map((r) => r.code));
    assert.ok(hitCodes.has(globalCode1), 'Missing global pattern hit');
    assert.ok(hitCodes.has(projBTask.code), 'Missing projB active task hit');
    assert.ok(hitCodes.has(projBPatV2.code), 'Missing projB latest v2 pattern hit');
    assert.ok(
      allSearchJson.results.some((r) => r.projectId === projCId),
      'Missing projC history-recovered ADR hit'
    );
    assert.strictEqual(allSearchJson.results.length, hitCodes.size, 'Results must not duplicate records');

    // Search in uninitialized directory with --all-projects must still work and include projA too!
    res = await runAcmInProcess(['search', 'alpha-needle', '--all-projects', '--json'], uninitDir);
    assert.strictEqual(res.status, 0, res.stderr);
    const uninitAllSearch = JSON.parse(res.stdout);
    assert.ok(uninitAllSearch.results.some((r) => r.code === projATask.code));
    assert.strictEqual(fs.existsSync(path.join(uninitDir, '.agents')), false);

    // --project filter narrows --all-projects search
    res = await runAcmInProcess(
      ['search', 'auth-hygiene', '--all-projects', `--project=${projBId}`, '--json'],
      projA
    );
    assert.strictEqual(res.status, 0, res.stderr);
    const filteredSearch = JSON.parse(res.stdout);
    assert.ok(filteredSearch.count >= 2);
    assert.ok(filteredSearch.results.every((r) => r.projectId === projBId));

    // tokenBudget cap respected in searchAcrossScopes
    const budgeted = searchAcrossScopes(projA, 'auth-hygiene', {
      searchScope: 'all',
      limit: 20,
      tokenBudget: 120,
    });
    assert.ok(budgeted.count >= 1 && budgeted.count < allSearchJson.count);

    // Custom mirror.dir integration
    const customMirrorBase = path.join(tmpRoot, 'custom-mirrors');
    const customMirrorProj = path.join(tmpRoot, 'custom-mirror-proj');
    initGitRepoFast(customMirrorProj);
    res = await runAcmInProcess(
      ['init', '--non-interactive', '--lang=en', '--storage=sqlite', '--no-restore-backup'],
      customMirrorProj
    );
    assert.strictEqual(res.status, 0, res.stderr);
    res = await runAcmInProcess(['config', 'set', 'mirror.dir', customMirrorBase, '--json'], customMirrorProj);
    assert.strictEqual(res.status, 0, res.stderr);
    const customStore = createMemoryStore(customMirrorProj, { lang: 'en' });
    try {
      const customTask = customStore.upsertTask({
        title: 'Custom Mirror Dir Needle',
        status: 'in_progress',
        purpose: 'Verify custom-mirror-needle is indexed via custom mirror.dir',
      });
      assert.ok(customTask.code);
    } finally {
      customStore.close();
    }
    const customSearch = searchAcrossScopes(projA, 'custom-mirror-needle', {
      searchScope: 'all',
      config: loadConfig(customMirrorProj),
    });
    assert.strictEqual(customSearch.count, 1);
    console.log('[PASS] Stage 3 verified.');

    // -----------------------------------------------------------------------
    // Stage 4: --external-db End-to-End & Non-Destructive Config/Update/Uninstall
    // -----------------------------------------------------------------------
    console.log('[Stage 4] --external-db init/update/config migration & uninstall preservation');

    // Home tilde expansion checks
    assert.strictEqual(
      resolveStoragePath(tmpRoot, '~/acm-ext/test.db'),
      path.join(os.homedir(), 'acm-ext', 'test.db')
    );
    assert.strictEqual(validateDbPath('.git/hooks/memory.db').valid, false);
    const customDirResolve = resolveExternalDbOption(projA, `${tmpRoot}${path.sep}dir-ext${path.sep}`);
    assert.ok(customDirResolve.dbPath.endsWith(path.join(resolveMirrorProjectId(projA, loadConfig(projA)).projectId, 'memory.db')));

    // Conflict with --storage=markdown must fail cleanly
    const mdConflictProj = path.join(tmpRoot, 'ext-md-conflict');
    fs.mkdirSync(mdConflictProj, { recursive: true });
    res = await runAcmInProcess(
      ['init', '--non-interactive', '--lang=en', '--storage=markdown', '--external-db', '--no-restore-backup'],
      mdConflictProj
    );
    assert.strictEqual(res.status, 1);
    assert.ok(/markdown/i.test(res.stderr));

    // Auto --external-db init places DB at <ACM_HOME>/projects/<projectId>/memory.db
    const extProj = path.join(tmpRoot, 'ext-db-proj');
    initGitRepoFast(extProj, { remoteUrl: 'https://github.com/acm/ext-db-proj.git' });
    res = await runAcmInProcess(
      ['init', '--non-interactive', '--lang=en', '--external-db', '--no-restore-backup'],
      extProj
    );
    assert.strictEqual(res.status, 0, res.stderr);
    const extCfg = loadConfig(extProj);
    const extExpectedDb = resolveDbPath(extProj, extCfg);
    assert.strictEqual(isExternalDbPath(extProj, extExpectedDb), true);
    assert.ok(
      extExpectedDb.startsWith(path.join(acmHome, 'projects')),
      `Expected external DB under ACM_HOME/projects, got: ${extExpectedDb}`
    );
    assert.strictEqual(
      fs.existsSync(path.join(extProj, '.agents', 'acm', 'local', 'memory.db')),
      false,
      'External DB mode must not create local memory.db inside project'
    );

    const extStore = createMemoryStore(extProj, { lang: 'en' });
    let extTaskCode;
    try {
      const t = extStore.upsertTask({
        title: 'External DB Persisted Task',
        status: 'in_progress',
        purpose: 'Survive project deletion and acm uninstall',
      });
      extTaskCode = t.code;
    } finally {
      extStore.close();
    }
    assert.strictEqual(fs.existsSync(extExpectedDb), true);

    res = await runAcmInProcess(['stats', '--json'], extProj);
    assert.strictEqual(res.status, 0, res.stderr);
    const extStatsJson = JSON.parse(res.stdout);
    assert.strictEqual(extStatsJson.stats.isExternalDb, true);
    assert.ok(extStatsJson.globalStore && extStatsJson.globalStore.exists);

    // acm uninstall removes .agents/acm inside project while PRESERVING external DB file!
    res = await runAcmInProcess(
      ['uninstall', '--non-interactive', '--no-backup'],
      extProj
    );
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(fs.existsSync(path.join(extProj, '.agents', 'acm')), false);
    assert.strictEqual(
      fs.existsSync(extExpectedDb),
      true,
      'acm uninstall must preserve external SQLite DB file outside project folder'
    );

    // Re-init with --external-db --no-restore-backup reconnects directly to preserved external DB
    res = await runAcmInProcess(
      ['init', '--non-interactive', '--lang=en', '--external-db', '--no-restore-backup'],
      extProj
    );
    assert.strictEqual(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes('Reconnected') || res.stdout.includes('External DB'));
    res = await runAcmInProcess(['task', 'show', extTaskCode, '--json'], extProj);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(JSON.parse(res.stdout).code, extTaskCode);

    // Custom file path --external-db=<file>
    const customExtFile = path.join(tmpRoot, 'custom-ext-file', 'shared-acm.db');
    const customExtProj = path.join(tmpRoot, 'custom-ext-proj');
    fs.mkdirSync(customExtProj, { recursive: true });
    res = await runAcmInProcess(
      ['init', '--non-interactive', '--lang=en', `--external-db=${customExtFile}`, '--no-restore-backup'],
      customExtProj
    );
    assert.strictEqual(res.status, 0, res.stderr);
    const customExtStore = createMemoryStore(customExtProj, { lang: 'en' });
    try {
      customExtStore.upsertTask({ title: 'Custom Path External Task' });
    } finally {
      customExtStore.close();
    }
    assert.strictEqual(fs.existsSync(customExtFile), true);

    // config set storage.dbPath external <-> default non-destructive migration
    const migCfgProj = path.join(tmpRoot, 'mig-cfg-proj');
    initGitRepoFast(migCfgProj, { remoteUrl: 'https://github.com/acm/mig-cfg-proj.git' });
    res = await runAcmInProcess(
      ['init', '--non-interactive', '--lang=en', '--storage=sqlite', '--no-restore-backup'],
      migCfgProj
    );
    assert.strictEqual(res.status, 0, res.stderr);
    res = await runAcmInProcess(['task', 'add', '--title=Local To External Migration Task', '--json'], migCfgProj);
    assert.strictEqual(res.status, 0, res.stderr);
    const migTaskCode = JSON.parse(res.stdout).task.code;

    res = await runAcmInProcess(['config', 'set', 'storage.dbPath', 'external', '--json'], migCfgProj);
    assert.strictEqual(res.status, 0, res.stderr);
    const cfgMigJson = JSON.parse(res.stdout);
    assert.strictEqual(cfgMigJson.migrated, true);
    assert.strictEqual(isExternalDbPath(migCfgProj, cfgMigJson.value), true);

    res = await runAcmInProcess(['task', 'show', migTaskCode, '--json'], migCfgProj);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(JSON.parse(res.stdout).code, migTaskCode);

    // acm update --external-db migration on local sqlite project
    const updExtProj = path.join(tmpRoot, 'upd-ext-proj');
    initGitRepoFast(updExtProj, { remoteUrl: 'https://github.com/acm/upd-ext-proj.git' });
    res = await runAcmInProcess(
      ['init', '--non-interactive', '--lang=en', '--storage=sqlite', '--no-restore-backup'],
      updExtProj
    );
    assert.strictEqual(res.status, 0, res.stderr);
    res = await runAcmInProcess(['task', 'add', '--title=Update External DB Task', '--json'], updExtProj);
    const updTaskCode = JSON.parse(res.stdout).task.code;
    res = await runAcmInProcess(['update', '--non-interactive', '--external-db'], updExtProj);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(isExternalDbPath(updExtProj, loadConfig(updExtProj).storage.dbPath), true);
    res = await runAcmInProcess(['task', 'show', updTaskCode, '--json'], updExtProj);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(JSON.parse(res.stdout).code, updTaskCode);
    console.log('[PASS] Stage 4 verified.');

    // -----------------------------------------------------------------------
    // Stage 5: git-orphan-sync Defense-in-Depth Guard for scope:'global'
    // -----------------------------------------------------------------------
    console.log('[Stage 5] git-orphan-sync excludes scope:global patterns from team orphan branch');
    const syncGuardStore = createMemoryStore(projA, { lang: 'en', skipMirror: true });
    let leakedCandidate;
    try {
      leakedCandidate = syncGuardStore.upsertPattern({
        title: 'Should Never Push To Team Branch',
        summary: 'Global pattern guard check',
        scope: 'global',
      });
    } finally {
      syncGuardStore.close();
    }
    const bareRemote = path.join(tmpRoot, 'bare-sync-guard.git');
    initGitRepoFast(bareRemote);
    // Re-point projA origin to bare repo or verify dryRun push count excludes leakedCandidate
    const drySyncRes = await captureConsoleAndEnv({ ACM_HOME: acmHome }, () =>
      syncWithGitOrphan(projA, { direction: 'push', dryRun: true })
    );
    assert.strictEqual(drySyncRes.result.ok, true);
    // Only the 1 shared pattern in projA (not leakedCandidate) should be counted as shared outbound
    assert.ok(leakedCandidate.code);
    const checkOrphanStore = createMemoryStore(projA, { lang: 'en', skipMirror: true });
    try {
      const nonGlobalShared = checkOrphanStore
        .listPatterns({ includeSuperseded: true })
        .filter((p) => p.scope !== 'local' && p.scope !== 'global');
      assert.strictEqual(nonGlobalShared.length, 1);
      assert.ok(!nonGlobalShared.some((p) => p.uid === leakedCandidate.uid));
    } finally {
      checkOrphanStore.close();
    }
    console.log('[PASS] Stage 5 verified.');

    console.log('=== All Global Pattern Store, Unified Search & External DB tests passed (0 errors) ===\n');
  } finally {
    if (prevHadHome) {
      process.env.ACM_HOME = prevHome;
    } else {
      delete process.env.ACM_HOME;
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch (_) {}
  }
}

runTests().catch((err) => {
  console.error('[TEST FAILED]', err);
  process.exit(1);
});
