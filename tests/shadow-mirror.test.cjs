/**
 * tests/shadow-mirror.test.cjs
 *
 * Phase 2 외부 섀도 미러링(~/.acm/mirrors/) 및 폴더 삭제 자동 복구 엔진 검증 스위트:
 * 1. 결정적 projectId 산출(config / Git origin / 비-Git 정규화 경로 해시) 및 Path Traversal 차단
 * 2. SQLite 및 Markdown 양 백엔드 자동 미러링(재진입 1회 쓰기, compact, MD mtime 수기 편집 자동 감지)
 * 3. 3축 autoScrub(mirror/online/sync + --scrub/--no-scrub) 독립 제어 및 config set 연동
 * 4. 이력 로테이션(maxHistory), SHA-256 무결성 검증, 스냅샷 손상 시 history/ 자동 폴백, 빈 덮어쓰기 보호
 * 5. 프로젝트 폴더 삭제 후 acm init 자동 복구(Git 다른 경로 재클론, 비-Git 동일 경로 재생성, 대화형 복원)
 * 6. 대화형 init 미러 정책 선택 및 acm update 최초 미러 시딩(Initial Seeding)
 * 7. acm uninstall 기본 미러 보존 vs --purge-mirror / --dry-run / 대화형 삭제 확인
 * 8. acm config show/get/set 및 acm mirror status|list|sync|restore|purge CLI
 * 9. os.tmpdir() 격리 가드(ACM_HOME/mirror.dir 미지정 시 호스트 ~/.acm 미오염)
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { PassThrough } = require('stream');
const {
  initGitRepoFast,
  runAcmInProcess,
  runCliSpawn,
  captureConsoleAndEnv,
  driveTtyPrompt,
} = require('./helpers/test-env.cjs');
const {
  loadConfig,
  saveConfig,
  validateMirrorMaxHistory,
  validateMirrorDir,
  resolveMirrorBaseDir,
} = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const {
  resolveMirrorProjectId,
  getMirrorProjectDir,
  shouldAutoMirror,
  syncToMirror,
  loadMirrorSnapshot,
  listAllMirrors,
  findMatchingMirrors,
  inspectMirrorStatus,
  purgeMirror,
} = require('../scripts/acm/storage/shadow-mirror.cjs');
const { install } = require('../scripts/acm/install-template.cjs');
const { uninstall } = require('../scripts/acm/uninstall-template.cjs');

function createMockTTY() {
  const input = new PassThrough();
  const output = new PassThrough();
  input.isTTY = true;
  input.setRawMode = () => input;
  output.isTTY = true;
  return { input, output };
}

async function runTests() {
  console.log('=== Starting Shadow Mirror & Auto-Recovery Fast Tests ===');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-shadow-mirror-suite-'));
  const acmHome = path.join(tmpRoot, 'acm-home');
  fs.mkdirSync(acmHome, { recursive: true });

  const prevHadHome = Object.prototype.hasOwnProperty.call(process.env, 'ACM_HOME');
  const prevHome = process.env.ACM_HOME;
  process.env.ACM_HOME = acmHome;

  try {
    // -----------------------------------------------------------------------
    // 1. Config validation, deterministic projectId & Path Traversal guards
    // -----------------------------------------------------------------------
    console.log('[Stage 1] Mirror config validation, deterministic projectId & Path Traversal guards');
    assert.strictEqual(validateMirrorMaxHistory(3).valid, true);
    assert.strictEqual(validateMirrorMaxHistory('20').value, 20);
    assert.strictEqual(validateMirrorMaxHistory(0).valid, false);
    assert.strictEqual(validateMirrorMaxHistory(21).valid, false);
    assert.strictEqual(validateMirrorMaxHistory('abc').valid, false);

    assert.strictEqual(validateMirrorDir('default').value, null);
    assert.strictEqual(validateMirrorDir('').value, null);
    assert.strictEqual(validateMirrorDir('/tmp/my-mirrors').value, '/tmp/my-mirrors');
    assert.strictEqual(validateMirrorDir('bad\0dir').valid, false);

    assert.throws(() => getMirrorProjectDir('../escape', null, { ACM_HOME: acmHome }), /Invalid mirror projectId/);
    assert.throws(() => getMirrorProjectDir('foo/bar', null, { ACM_HOME: acmHome }), /Invalid mirror projectId/);

    const nonGitA = path.join(tmpRoot, 'nongit-deterministic');
    fs.mkdirSync(nonGitA, { recursive: true });
    const id1 = resolveMirrorProjectId(nonGitA, null);
    const id2 = resolveMirrorProjectId(nonGitA, null);
    assert.strictEqual(id1.source, 'local-path');
    assert.strictEqual(id1.projectId, id2.projectId, 'Non-Git path projectId must be deterministic across deletions');

    const gitRepoA = path.join(tmpRoot, 'git-clone-a');
    initGitRepoFast(gitRepoA, { remoteUrl: 'https://github.com/Example/Shadow-Test.git' });
    const gitRepoB = path.join(tmpRoot, 'git-clone-b');
    initGitRepoFast(gitRepoB, { remoteUrl: 'git@github.com:example/shadow-test.git' });
    const gidA = resolveMirrorProjectId(gitRepoA, null);
    const gidB = resolveMirrorProjectId(gitRepoB, null);
    assert.strictEqual(gidA.source, 'git-remote');
    assert.strictEqual(gidA.projectId, gidB.projectId, 'Normalized HTTPS and SSH origins must resolve to identical mirror projectId');

    // os.tmpdir() isolation guard when neither ACM_HOME nor mirror.dir is set
    const isoCheck = shouldAutoMirror(
      nonGitA,
      { mirror: { enabled: true, dir: null } },
      { env: {}, allowUninitialized: true }
    );
    assert.strictEqual(isoCheck.enabled, false);
    assert.strictEqual(isoCheck.reason, 'temp_dir_isolated');
    assert.strictEqual(findMatchingMirrors(nonGitA, { env: {} }).length, 0);
    console.log('[PASS] Stage 1 verified.');

    // -----------------------------------------------------------------------
    // 2. SQLite auto-mirror, re-entrancy single write & autoScrub:false default
    // -----------------------------------------------------------------------
    console.log('[Stage 2] SQLite auto-mirroring, re-entrancy guard & default raw autoScrub:false');
    const sqliteProj = path.join(tmpRoot, 'sqlite-proj');
    initGitRepoFast(sqliteProj, { remoteUrl: 'https://github.com/acm/sqlite-mirror-proj.git' });
    let res = await runAcmInProcess(
      ['init', '--non-interactive', '--lang=en', '--storage=sqlite', '--no-restore-backup'],
      sqliteProj
    );
    assert.strictEqual(res.status, 0, res.stderr);

    const cfgAfterInit = loadConfig(sqliteProj);
    assert.strictEqual(cfgAfterInit.mirror.enabled, true);
    assert.strictEqual(cfgAfterInit.mirror.autoScrub, false);
    assert.strictEqual(resolveMirrorBaseDir(cfgAfterInit), path.join(acmHome, 'mirrors'));

    const fakeSecretToken = 'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz123456';
    const store = createMemoryStore(sqliteProj, { lang: 'en' });
    try {
      const createdTask = store.upsertTask({
        title: 'Mirror Task One',
        status: 'in_progress',
        purpose: `Verify raw local mirror preserves token ${fakeSecretToken}`,
        results: ['scripts/acm/storage/shadow-mirror.cjs'],
        targets: ['scripts/acm/storage/shadow-mirror.cjs'],
      });
      store.upsertPattern({
        title: 'Shadow Mirror Pattern',
        category: 'storage',
        summary: 'Atomic JSON snapshot pattern',
        symptom: 'Local .agents deleted',
        solution: 'Restore from ~/.acm/mirrors/',
      });
      store.upsertAdr({
        title: 'Shadow Mirror Format ADR',
        summary: 'Use snapshot.json + manifest.json',
        context: 'WAL safety and MD compatibility',
        decision: 'JSON snapshot with SHA-256',
        impact: 'Zero-daemon recovery',
      });
      store.completeTask(createdTask.code, 'abc1234', { lang: 'en' });

      // importSnapshot calls upsertTask/upsertPattern/upsertAdr internally; re-entrancy guard must write history at most once
      const statusBeforeImport = inspectMirrorStatus(sqliteProj);
      const shaBeforeImport = statusBeforeImport.manifest.sha256;
      const exportOrig = store.exportSnapshot.bind(store);
      let mirrorExportCalls = 0;
      store.exportSnapshot = (...args) => {
        mirrorExportCalls += 1;
        return exportOrig(...args);
      };
      store.importSnapshot(
        {
          tasks: [
            { title: 'Imported Batch T1', status: 'todo' },
            { title: 'Imported Batch T2', status: 'todo' },
            { title: 'Imported Batch T3', status: 'todo' },
          ],
          patterns: [],
          adrs: [],
        },
        'merge'
      );
      store.exportSnapshot = exportOrig;
      const statusAfterImport = inspectMirrorStatus(sqliteProj);
      assert.strictEqual(
        mirrorExportCalls,
        1,
        'importSnapshot must trigger mirror export/sync exactly once via mirrorDepth guard'
      );
      assert.notStrictEqual(statusAfterImport.manifest.sha256, shaBeforeImport);
    } finally {
      store.close();
    }

    const sqliteId = resolveMirrorProjectId(sqliteProj, cfgAfterInit).projectId;
    const loadedRaw = loadMirrorSnapshot(sqliteId);
    assert.strictEqual(loadedRaw.snapshot.scrubbed, false);
    assert.strictEqual(loadedRaw.counts.tasks >= 4, true);
    assert.strictEqual(loadedRaw.counts.patterns, 1);
    assert.strictEqual(loadedRaw.counts.adrs, 1);
    assert.ok(
      loadedRaw.snapshot.tasks.some((t) => String(t.purpose || '').includes(fakeSecretToken)),
      'Default mirror.autoScrub:false must preserve full raw text for lossless local recovery'
    );
    console.log('[PASS] Stage 2 verified.');

    // -----------------------------------------------------------------------
    // 3. 3-Axis autoScrub control, history rotation & corrupted fallback
    // -----------------------------------------------------------------------
    console.log('[Stage 3] 3-axis autoScrub controls, maxHistory rotation, corruption fallback & empty-overwrite protection');
    // 3a. Case-by-case scrubbing on manual sync (--scrub / --no-scrub)
    res = await runAcmInProcess(['mirror', 'sync', '--scrub', '--json'], sqliteProj);
    assert.strictEqual(res.status, 0, res.stderr);
    const scrubSyncJson = JSON.parse(res.stdout);
    assert.strictEqual(scrubSyncJson.scrubbed, true);
    assert.ok(scrubSyncJson.redactedCount >= 1, 'Explicit --scrub must redact token in mirror copy');
    const loadedScrubbed = loadMirrorSnapshot(sqliteId);
    assert.ok(
      !loadedScrubbed.snapshot.tasks.some((t) => String(t.purpose || '').includes(fakeSecretToken)),
      'Scrubbed mirror must not contain raw secret token'
    );
    // Original local SQLite DB must stay untouched!
    const verifyLocalStore = createMemoryStore(sqliteProj, { skipMirror: true });
    try {
      const localTasks = verifyLocalStore.listTasks({ includeDone: true });
      assert.ok(
        localTasks.some((t) => String(t.purpose || '').includes(fakeSecretToken)),
        'Scrubbing mirror must never alter original local DB records'
      );
    } finally {
      verifyLocalStore.close();
    }

    // Restore un-scrubbed mirror with --no-scrub
    res = await runAcmInProcess(['mirror', 'sync', '--no-scrub', '--json'], sqliteProj);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(JSON.parse(res.stdout).scrubbed, false);

    // 3b. Verify config set sync.autoScrub & mirror.autoScrub=true immediate re-scrub
    res = await runAcmInProcess(['config', 'set', 'sync.autoScrub', 'false', '--json'], sqliteProj);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(JSON.parse(res.stdout).value, false);

    res = await runAcmInProcess(['config', 'set', 'mirror.maxHistory', '2', '--json'], sqliteProj);
    assert.strictEqual(res.status, 0, res.stderr);

    // Trigger 3 more updates to verify history rotation caps at maxHistory=2
    const rotStore = createMemoryStore(sqliteProj, { lang: 'en' });
    try {
      rotStore.upsertTask({ title: 'Rotate 1', status: 'todo' });
      rotStore.upsertTask({ title: 'Rotate 2', status: 'todo' });
      rotStore.upsertTask({ title: 'Rotate 3', status: 'todo' });
    } finally {
      rotStore.close();
    }
    const rotStatus = inspectMirrorStatus(sqliteProj);
    assert.ok(rotStatus.history.length <= 2, `history count should be <= 2, got ${rotStatus.history.length}`);

    // Test corrupted snapshot.json -> automatic fallback to history/
    const mirrorPaths = getMirrorProjectDir(sqliteId, loadConfig(sqliteProj));
    const originalSnapshotRaw = fs.readFileSync(mirrorPaths.snapshotPath, 'utf-8');
    fs.writeFileSync(mirrorPaths.snapshotPath, '{CORRUPTED_JSON', 'utf-8');
    const fallbackLoaded = loadMirrorSnapshot(sqliteId);
    assert.strictEqual(fallbackLoaded.recoveredFromHistory, true);
    assert.ok(fallbackLoaded.counts.total > 0);
    // Restore valid snapshot for subsequent tests
    fs.writeFileSync(mirrorPaths.snapshotPath, originalSnapshotRaw, 'utf-8');

    // Empty overwrite protection: syncing an empty in-memory mock store without allowEmptyOverwrite must skip
    const emptyMockStore = {
      providerName: 'sqlite',
      exportSnapshot: () => ({ tasks: [], patterns: [], adrs: [] }),
    };
    const emptyGuardRes = syncToMirror(sqliteProj, emptyMockStore, {
      config: loadConfig(sqliteProj),
      allowEmptyOverwrite: false,
    });
    assert.strictEqual(emptyGuardRes.skipped, true);
    assert.strictEqual(emptyGuardRes.reason, 'empty_overwrite_protected');

    // config set mirror.autoScrub true immediately re-scrubs active mirror
    res = await runAcmInProcess(['config', 'set', 'mirror.autoScrub', 'true', '--json'], sqliteProj);
    assert.strictEqual(res.status, 0, res.stderr);
    const reScrubbedSnap = loadMirrorSnapshot(sqliteId);
    assert.strictEqual(reScrubbedSnap.snapshot.scrubbed, true);
    // Switch back to autoScrub:false and re-sync raw for lossless recovery tests
    await runAcmInProcess(['config', 'set', 'mirror.autoScrub', 'false', '--json'], sqliteProj);
    await runAcmInProcess(['mirror', 'sync', '--no-scrub', '--json'], sqliteProj);
    console.log('[PASS] Stage 3 verified.');

    // -----------------------------------------------------------------------
    // 4. Folder deletion & cross-path Git clone auto-recovery via acm init
    // -----------------------------------------------------------------------
    console.log('[Stage 4] Folder deletion & cross-path Git re-clone recovery via acm init');
    fs.rmSync(sqliteProj, { recursive: true, force: true });
    assert.strictEqual(fs.existsSync(sqliteProj), false);

    // Re-clone to a completely different path with same normalized remote
    const reClonedProj = path.join(tmpRoot, 'sqlite-proj-relocated-on-new-disk');
    initGitRepoFast(reClonedProj, { remoteUrl: 'git@github.com:acm/sqlite-mirror-proj.git' });
    const discoveredInNewDir = findMatchingMirrors(reClonedProj);
    assert.strictEqual(discoveredInNewDir.length, 1);
    assert.strictEqual(discoveredInNewDir[0].projectId, sqliteId);
    assert.strictEqual(discoveredInNewDir[0].matchReason, 'projectId');

    res = await runAcmInProcess(
      ['init', '--non-interactive', '--restore-backup=mirror', '--no-backup'],
      reClonedProj
    );
    assert.strictEqual(res.status, 0, res.stderr);
    const restoredGitStore = createMemoryStore(reClonedProj, { skipMirror: true });
    try {
      const tasks = restoredGitStore.listTasks({ includeDone: true });
      const patterns = restoredGitStore.listPatterns();
      const adrs = restoredGitStore.listAdrs();
      assert.ok(tasks.some((t) => t.title === 'Mirror Task One'));
      assert.ok(tasks.some((t) => String(t.purpose || '').includes(fakeSecretToken)));
      assert.strictEqual(patterns.length, 1);
      assert.strictEqual(adrs.length, 1);
    } finally {
      restoredGitStore.close();
    }
    const restoredMeta = JSON.parse(
      fs.readFileSync(path.join(reClonedProj, '.agents', 'acm', 'meta.json'), 'utf-8')
    );
    assert.strictEqual(restoredMeta.restoredFromMirror.projectId, sqliteId);
    console.log('[PASS] Stage 4 verified.');

    // -----------------------------------------------------------------------
    // 5. Markdown mode mtime manual edit auto-sync + non-Git deletion recovery
    // -----------------------------------------------------------------------
    console.log('[Stage 5] Markdown mode mtime edit detection & non-Git folder deletion recovery');
    const mdProj = path.join(tmpRoot, 'nongit-md-proj');
    fs.mkdirSync(mdProj, { recursive: true });
    res = await runAcmInProcess(
      ['init', '--non-interactive', '--lang=ko', '--storage=markdown', '--no-restore-backup'],
      mdProj
    );
    assert.strictEqual(res.status, 0, res.stderr);

    const mdStore = createMemoryStore(mdProj, { lang: 'ko' });
    let manualMdTaskCode;
    try {
      const t = mdStore.upsertTask({ title: 'Markdown Initial Task', status: 'todo' });
      manualMdTaskCode = t.code;
      mdStore.upsertPattern({
        title: 'MD Pattern',
        category: 'markdown',
        summary: 'MD manual edit check',
      });
    } finally {
      mdStore.close();
    }

    // Simulate user hand-editing task.md directly in IDE with newer mtime
    const taskMdPath = path.join(mdProj, '.agents', 'acm', 'task', 'task.md');
    const prevTaskMd = fs.readFileSync(taskMdPath, 'utf-8');
    fs.writeFileSync(
      taskMdPath,
      prevTaskMd.replace('Markdown Initial Task', 'Markdown Hand-Edited Title'),
      'utf-8'
    );
    const futureTime = new Date(Date.now() + 5000);
    fs.utimesSync(taskMdPath, futureTime, futureTime);

    // Opening Markdown store detects newer mtime and refreshes mirror automatically
    const mdReopen = createMemoryStore(mdProj, { lang: 'ko' });
    mdReopen.close();

    const mdId = resolveMirrorProjectId(mdProj, loadConfig(mdProj)).projectId;
    const mdSnap = loadMirrorSnapshot(mdId);
    assert.ok(
      mdSnap.snapshot.tasks.some((t) => t.code === manualMdTaskCode && t.title === 'Markdown Hand-Edited Title'),
      'Markdown manual file edit must auto-sync to shadow mirror when store opens'
    );

    // Delete entire non-Git project folder, recreate empty dir at same path, recover interactively!
    fs.rmSync(mdProj, { recursive: true, force: true });
    fs.mkdirSync(mdProj, { recursive: true });
    const { input: ttyIn, output: ttyOut } = createMockTTY();
    ttyOut.on('data', (chunk) => {
      const txt = chunk.toString('utf-8');
      if (txt.includes('(default: 1):') || txt.includes('[1-')) {
        ttyIn.write('1\n');
      }
    });
    const ttyRes = await captureConsoleAndEnv({ ACM_HOME: acmHome }, async () => {
      return await install(mdProj, {
        nonInteractive: false,
        forceInteractive: true,
        useClack: false,
        ruleFile: 'AGENTS.md',
        input: ttyIn,
        output: ttyOut,
      });
    });
    assert.strictEqual(ttyRes.result.success, true);
    assert.ok(ttyRes.result.mirrorRestored && ttyRes.result.mirrorRestored.projectId === mdId);
    const mdAfterRecovery = createMemoryStore(mdProj, { skipMirror: true });
    try {
      const recoveredTasks = mdAfterRecovery.listTasks({ includeDone: true });
      assert.ok(recoveredTasks.some((t) => t.title === 'Markdown Hand-Edited Title'));
    } finally {
      mdAfterRecovery.close();
    }
    console.log('[PASS] Stage 5 verified.');

    // -----------------------------------------------------------------------
    // 6. Legacy acm update Initial Seeding & interactive init mirror policy
    // -----------------------------------------------------------------------
    console.log('[Stage 6] Legacy acm update Initial Seeding & interactive init mirror policy');
    const legacyProj = path.join(tmpRoot, 'legacy-seed-proj');
    fs.mkdirSync(legacyProj, { recursive: true });
    await runAcmInProcess(
      ['init', '--non-interactive', '--lang=en', '--storage=sqlite', '--no-mirror', '--no-restore-backup'],
      legacyProj
    );
    const legStore = createMemoryStore(legacyProj, { skipMirror: true });
    try {
      legStore.upsertTask({ title: 'Legacy Seeded Task', status: 'todo' });
    } finally {
      legStore.close();
    }
    // Remove mirror key to simulate pre-Phase1 config, then run `acm update -y`
    const legCfg = JSON.parse(
      fs.readFileSync(path.join(legacyProj, '.agents', 'acm', 'config.json'), 'utf-8')
    );
    delete legCfg.mirror;
    fs.writeFileSync(
      path.join(legacyProj, '.agents', 'acm', 'config.json'),
      JSON.stringify(legCfg, null, 2) + '\n',
      'utf-8'
    );
    res = await runAcmInProcess(['update', '-y'], legacyProj);
    assert.strictEqual(res.status, 0, res.stderr);
    const legId = resolveMirrorProjectId(legacyProj, loadConfig(legacyProj)).projectId;
    const legSnap = loadMirrorSnapshot(legId);
    assert.ok(legSnap.snapshot.tasks.some((t) => t.title === 'Legacy Seeded Task'));

    // Interactive init with mirror policy selection (#2: enabled_scrub)
    const interactiveNewProj = path.join(tmpRoot, 'interactive-mirror-choice');
    fs.mkdirSync(interactiveNewProj, { recursive: true });
    const tty2 = createMockTTY();
    tty2.output.on('data', (chunk) => {
      const txt = chunk.toString('utf-8');
      if (txt.includes('[1-3')) {
        tty2.input.write('2\n');
      } else if (txt.includes('(default: 1):') || txt.includes('(기본값: 1):')) {
        tty2.input.write('1\n');
      }
    });
    const initIntRes = await captureConsoleAndEnv({ ACM_HOME: acmHome }, async () => {
      return await install(interactiveNewProj, {
        nonInteractive: false,
        forceInteractive: true,
        useClack: false,
        noRestoreBackup: true,
        ruleFile: 'AGENTS.md',
        input: tty2.input,
        output: tty2.output,
      });
    });
    assert.strictEqual(initIntRes.result.success, true);
    const intCfg = loadConfig(interactiveNewProj);
    assert.strictEqual(intCfg.mirror.enabled, true);
    assert.strictEqual(intCfg.mirror.autoScrub, true);

    // Verify interactive uninstall promptPurgeMirrorConfirm deletes mirror when answered 'y'
    const intUnTty = createMockTTY();
    intUnTty.output.on('data', (chunk) => {
      const txt = chunk.toString('utf-8');
      if (txt.includes('(y/N):')) {
        intUnTty.input.write('y\n');
      } else if (txt.includes('(Y/n):')) {
        intUnTty.input.write('n\n');
      }
    });
    const intId = resolveMirrorProjectId(interactiveNewProj, intCfg).projectId;
    assert.ok(fs.existsSync(path.join(acmHome, 'mirrors', intId, 'snapshot.json')));
    const intUnRes = await captureConsoleAndEnv({ ACM_HOME: acmHome }, async () => {
      return await uninstall(interactiveNewProj, {
        nonInteractive: false,
        forceInteractive: true,
        useClack: false,
        input: intUnTty.input,
        output: intUnTty.output,
      });
    });
    assert.strictEqual(intUnRes.result.success, true);
    assert.strictEqual(intUnRes.result.stats.mirrorPurged, true);
    assert.strictEqual(fs.existsSync(path.join(acmHome, 'mirrors', intId)), false);
    console.log('[PASS] Stage 6 verified.');

    // -----------------------------------------------------------------------
    // 7. acm mirror CLI subcommands & custom mirror.dir
    // -----------------------------------------------------------------------
    console.log('[Stage 7] acm mirror status|list|sync|restore|purge & custom mirror.dir');
    res = await runAcmInProcess(['mirror', 'list', '--json'], reClonedProj);
    assert.strictEqual(res.status, 0, res.stderr);
    const listJson = JSON.parse(res.stdout);
    assert.ok(listJson.count >= 3);

    res = await runAcmInProcess(['mirror', 'status', '--json'], reClonedProj);
    assert.strictEqual(res.status, 0, res.stderr);
    const statusJson = JSON.parse(res.stdout);
    assert.strictEqual(statusJson.exists, true);
    assert.strictEqual(statusJson.healthy, true);

    // Custom mirror.dir test
    const customMirrorBase = path.join(tmpRoot, 'custom-mirror-dir');
    res = await runAcmInProcess(['config', 'set', 'mirror.dir', customMirrorBase, '--json'], reClonedProj);
    assert.strictEqual(res.status, 0, res.stderr);
    res = await runAcmInProcess(['mirror', 'sync', '--json'], reClonedProj);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.ok(fs.existsSync(path.join(customMirrorBase, sqliteId, 'snapshot.json')));

    // Restore from specific history file
    const histFiles = inspectMirrorStatus(reClonedProj).history;
    if (histFiles.length > 0) {
      res = await runAcmInProcess(
        ['mirror', 'restore', `--history=${histFiles[0].name}`, '--strategy=merge', '--dry-run', '--json'],
        reClonedProj
      );
      assert.strictEqual(res.status, 0, res.stderr);
      assert.strictEqual(JSON.parse(res.stdout).recoveredFromHistory, true);
    }

    // Purge safety gate without -y fails in non-interactive mode
    res = await runAcmInProcess(['mirror', 'purge', '--json'], reClonedProj);
    assert.strictEqual(res.status, 1);

    // Purge with --dry-run preserves mirror, then -y deletes it
    res = await runAcmInProcess(['mirror', 'purge', '--dry-run', '--json'], reClonedProj);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.ok(fs.existsSync(path.join(customMirrorBase, sqliteId, 'snapshot.json')));
    res = await runAcmInProcess(['mirror', 'purge', '-y', '--json'], reClonedProj);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(fs.existsSync(path.join(customMirrorBase, sqliteId)), false);
    // Reset mirror.dir back to default null
    await runAcmInProcess(['config', 'set', 'mirror.dir', 'null', '--json'], reClonedProj);
    console.log('[PASS] Stage 7 verified.');

    // -----------------------------------------------------------------------
    // 8. acm uninstall: default preserve vs --purge-mirror & bin spawn smoke
    // -----------------------------------------------------------------------
    console.log('[Stage 8] acm uninstall default mirror preservation vs --purge-mirror & bin CLI smoke');
    // 8a. Default uninstall preserves external mirror
    res = await runAcmInProcess(['uninstall', '--non-interactive', '--no-backup'], mdProj);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.ok(
      fs.existsSync(path.join(acmHome, 'mirrors', mdId, 'snapshot.json')),
      'Default uninstall must preserve external shadow mirror'
    );
    assert.ok(res.stdout.includes('--purge-mirror'));

    // 8b. Re-install via --restore-mirror, then uninstall --dry-run --purge-mirror (preserves), then real --purge-mirror (deletes)
    res = await runAcmInProcess(
      ['init', '--non-interactive', '--restore-mirror', '--no-mirror'],
      mdProj
    );
    assert.strictEqual(res.status, 0, res.stderr);

    const dryPurgeRes = await captureConsoleAndEnv({ ACM_HOME: acmHome }, async () => {
      return await uninstall(mdProj, {
        nonInteractive: true,
        noBackup: true,
        dryRun: true,
        purgeMirror: true,
      });
    });
    assert.strictEqual(dryPurgeRes.result.success, true);
    assert.strictEqual(dryPurgeRes.result.stats.mirrorAction, 'dry_purge');
    assert.ok(fs.existsSync(path.join(acmHome, 'mirrors', mdId, 'snapshot.json')));

    // Real uninstall --purge-mirror via spawned bin CLI
    const spawnPurge = runCliSpawn(
      ['uninstall', '--non-interactive', '--no-backup', '--purge-mirror'],
      mdProj,
      { env: { ACM_HOME: acmHome } }
    );
    assert.strictEqual(spawnPurge.status, 0, spawnPurge.stderr);
    assert.strictEqual(
      fs.existsSync(path.join(acmHome, 'mirrors', mdId)),
      false,
      'uninstall --purge-mirror must remove external shadow mirror'
    );

    // Real `acm mirror list` via spawned bin CLI
    const spawnMirror = runCliSpawn(['mirror', 'list', '--json'], reClonedProj, {
      env: { ACM_HOME: acmHome },
    });
    assert.strictEqual(spawnMirror.status, 0, spawnMirror.stderr);
    assert.strictEqual(JSON.parse(spawnMirror.stdout).ok, true);

    // Purge remaining mirrors cleanly
    const purgeAllRes = purgeMirror(null, { all: true, env: { ACM_HOME: acmHome } });
    assert.strictEqual(purgeAllRes.ok, true);
    console.log('[PASS] Stage 8 verified.');
  } finally {
    if (prevHadHome) process.env.ACM_HOME = prevHome;
    else delete process.env.ACM_HOME;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log('=== All Shadow Mirror & Auto-Recovery Fast Tests Passed! ===');
}

runTests().catch((err) => {
  console.error('[Shadow Mirror Test Error]', err);
  process.exit(1);
});
