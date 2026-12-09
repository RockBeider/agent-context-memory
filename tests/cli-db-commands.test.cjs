/**
 * tests/cli-db-commands.test.cjs
 *
 * Phase 2 (TSK-21): E2E verification for ACM DB CLI commands (task, pattern, adr, search, migrate, export, import)
 * and interactive/non-interactive installer storage provider selection.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { PassThrough } = require('stream');
const { spawnSync } = require('child_process');
const {
  ROOT_DIR,
  initGitRepoFast,
  runGitFast,
  runCliSpawn,
  runAcmInProcess,
  driveTtyPrompt,
} = require('./helpers/test-env.cjs');
const { promptStorageProvider } = require('../scripts/acm/install-template.cjs');

console.log('=== Starting Phase 2 DB CLI & Installer Storage UI E2E Tests ===');

async function runTests() {
  // -------------------------------------------------------------------------
  // 1. promptStorageProvider interactive TTY (Clack select) + Ctrl+C cancel
  // -------------------------------------------------------------------------
  const createMockTTY = () => {
    const input = new PassThrough();
    const output = new PassThrough();
    input.isTTY = true;
    input.setRawMode = () => input;
    output.isTTY = true;
    return { input, output };
  };

  {
    const { input, output } = createMockTTY();
    const stopDrive = driveTtyPrompt(input, output, ['\x1b[B', '\r']);
    const chosen = await promptStorageProvider({ input, output, lang: 'en' });
    stopDrive();
    assert.strictEqual(chosen, 'markdown', `Expected second option markdown, got: ${chosen}`);
  }
  {
    const { input, output } = createMockTTY();
    const stopDrive = driveTtyPrompt(input, output, ['\r']);
    const chosen = await promptStorageProvider({ input, output, lang: 'ko' });
    stopDrive();
    assert.strictEqual(chosen, 'sqlite', `Expected default option sqlite, got: ${chosen}`);
  }
  {
    const { input, output } = createMockTTY();
    const stopDrive = driveTtyPrompt(input, output, ['\x03']);
    const chosen = await promptStorageProvider({ input, output, lang: 'en' });
    stopDrive();
    assert.strictEqual(chosen, null, 'Ctrl+C cancel in promptStorageProvider did not return null');
  }
  console.log('[PASS] 1. Interactive storage provider prompt (sqlite, markdown, Ctrl+C) verified.');

  // -------------------------------------------------------------------------
  // 2. init --storage=markdown vs invalid --storage + pre-existing MD auto-migration
  // -------------------------------------------------------------------------
  const mdInitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-cli-mdinit-'));
  try {
    // 실제 CLI 스모크: 잘못된 --storage 플래그 종료 코드 1 확인
    const badRes = runCliSpawn(['init', '--storage=invalid-db', '--non-interactive'], mdInitDir);
    assert.strictEqual(badRes.status, 1, 'Invalid --storage should fail with exit code 1');

    const mdRes = await runAcmInProcess(['init', '--storage=markdown', '--non-interactive'], mdInitDir);
    assert.strictEqual(mdRes.status, 0, `init --storage=markdown failed: ${mdRes.stderr || mdRes.stdout}`);
    const mdCfg = JSON.parse(fs.readFileSync(path.join(mdInitDir, '.agents', 'acm', 'config.json'), 'utf-8'));
    assert.strictEqual(mdCfg.storage.provider, 'markdown');
    assert.ok(!fs.existsSync(path.join(mdInitDir, '.agents', 'acm', 'local', 'memory.db')), 'memory.db should not exist in markdown mode');

    // Add a real task in markdown mode, then run init --storage=sqlite (without --force) to verify auto-migration
    const taskMdPath = path.join(mdInitDir, '.agents', 'acm', 'task', 'task.md');
    const origTask = fs.readFileSync(taskMdPath, 'utf-8');
    fs.writeFileSync(
      taskMdPath,
      origTask.replace(
        '(No active tasks)',
        [
          '- [In Progress] **TSK-1. Existing markdown task before sqlite init**',
          '  - **Purpose**: Verify init --storage=sqlite auto-imports existing markdown records.',
          '  - **Results**:',
          '    - `src/app.js`: prepared baseline',
          '  - **Targets**: `src/app.js`',
        ].join('\n')
      ),
      'utf-8'
    );

    const upgradeRes = await runAcmInProcess(['init', '--storage=sqlite', '--non-interactive'], mdInitDir);
    assert.strictEqual(upgradeRes.status, 0, `upgrade init failed: ${upgradeRes.stderr || upgradeRes.stdout}`);

    const listUpgrade = await runAcmInProcess(['task', 'list', '--json'], mdInitDir);
    assert.strictEqual(listUpgrade.status, 0, listUpgrade.stderr);
    const parsedUpgrade = JSON.parse(listUpgrade.stdout);
    assert.strictEqual(parsedUpgrade.provider, 'sqlite');
    assert.strictEqual(parsedUpgrade.count, 1);
    assert.strictEqual(parsedUpgrade.tasks[0].code, 'TSK-1');
  } finally {
    fs.rmSync(mdInitDir, { recursive: true, force: true });
  }
  console.log('[PASS] 2. --storage=markdown, invalid flag rejection, and existing MD auto-migration verified.');

  // -------------------------------------------------------------------------
  // 3~7. Full DB CLI lifecycle: task, pattern, adr, search, migrate, export/import, ko, uninstall
  // -------------------------------------------------------------------------
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-cli-db-'));
  try {
    initGitRepoFast(workDir);
    fs.writeFileSync(path.join(workDir, 'package.json'), JSON.stringify({ name: 'cli-db-app', version: '1.0.0' }, null, 2));
    fs.writeFileSync(path.join(workDir, 'README.md'), '# CLI DB App\n');
    runGitFast(workDir, ['add', '.']);
    runGitFast(workDir, ['commit', '-q', '-m', 'chore: init']);

    const initRes = await runAcmInProcess(['init', '--non-interactive'], workDir);
    assert.strictEqual(initRes.status, 0, `Default init failed: ${initRes.stderr || initRes.stdout}`);
    const initCfg = JSON.parse(fs.readFileSync(path.join(workDir, '.agents', 'acm', 'config.json'), 'utf-8'));
    assert.strictEqual(initCfg.storage.provider, 'sqlite');
    assert.strictEqual(initCfg.storage.markdownProjection, false, 'Default sqlite init should set markdownProjection=false');
    assert.ok(!fs.existsSync(path.join(workDir, '.agents', 'acm', 'task', 'task.md')), 'Default sqlite init must not create task.md');

    // 실제 CLI 스모크: Subcommand help delegation
    const taskHelpRes = runCliSpawn(['task', '--help'], workDir);
    assert.strictEqual(taskHelpRes.status, 0);
    assert.ok(taskHelpRes.stdout.includes('acm task'), 'task --help should print task subcommand help');

    // 2.5 acm id command validation
    const idTskRes = await runAcmInProcess(['id', '--json'], workDir);
    assert.strictEqual(idTskRes.status, 0, idTskRes.stderr);
    const idTskOut = JSON.parse(idTskRes.stdout);
    assert.ok(/^TSK-[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/.test(idTskOut.code));

    const idPatRes = await runAcmInProcess(['id', 'pattern', '--count=3', '--json'], workDir);
    assert.strictEqual(idPatRes.status, 0, idPatRes.stderr);
    const idPatOut = JSON.parse(idPatRes.stdout);
    assert.strictEqual(idPatOut.codes.length, 3);
    assert.strictEqual(new Set(idPatOut.codes).size, 3);
    assert.ok(idPatOut.codes.every((c) => /^P-[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/.test(c)));

    const idAdrRes = await runAcmInProcess(['id', 'adr', '--json'], workDir);
    assert.strictEqual(idAdrRes.status, 0, idAdrRes.stderr);
    assert.ok(/^LOG-[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/.test(JSON.parse(idAdrRes.stdout).code));

    assert.strictEqual(runCliSpawn(['id', 'unknown'], workDir).status, 1, 'Invalid id kind should fail');
    assert.strictEqual((await runAcmInProcess(['id', 'task', '--count=99'], workDir)).status, 1, 'Out-of-range --count should fail');

    // 3. task add / list / show / update (--stdin multiline quotes/backticks/Korean) / lease / complete
    const addTaskRes = await runAcmInProcess(['task', 'add', 'Implement DB CLI', '--purpose', 'Build CLI entrypoints', '--json'], workDir);
    assert.strictEqual(addTaskRes.status, 0, addTaskRes.stderr);
    const addedTask = JSON.parse(addTaskRes.stdout).task;
    const taskCode = addedTask.code;
    assert.ok(/^TSK-[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/.test(taskCode));
    assert.strictEqual(addedTask.owner, '', 'Default task owner should be empty');

    // Ready without 3 elements must fail
    const badReadyRes = await runAcmInProcess(['task', 'update', taskCode, '--status=ready'], workDir);
    assert.strictEqual(badReadyRes.status, 1, 'task update --status=ready without results/targets should fail');

    // 실제 CLI 스모크: --stdin JSON update with quotes, newlines, backticks, Korean (OS 파이프 검증)
    const stdinPayload = JSON.stringify({
      status: 'ready',
      purpose: '한글 목적과 "따옴표", `백틱` 포함 테스트',
      results: [
        'scripts/acm-db-cli.cjs: 구현 완료 ("안전 이스케이프")',
        'tests/cli-db-commands.test.cjs: 검증 완료',
      ],
      targets: ['scripts/acm-db-cli.cjs', 'tests/cli-db-commands.test.cjs'],
    });
    const stdinUpdateRes = runCliSpawn(['task', 'update', taskCode, '--stdin', '--json'], workDir, {
      input: stdinPayload,
    });
    assert.strictEqual(stdinUpdateRes.status, 0, stdinUpdateRes.stderr);
    const updatedTask = JSON.parse(stdinUpdateRes.stdout).task;
    assert.strictEqual(updatedTask.status, 'ready');
    assert.ok(updatedTask.purpose.includes('`백틱`'), 'Backtick/Korean stdin preservation failed');
    assert.strictEqual(updatedTask.results.length, 2);

    // Exact code and 4-char prefix lookup in task show
    const showTaskRes = await runAcmInProcess(['task', 'show', taskCode.slice(4, 8), '--json'], workDir);
    assert.strictEqual(showTaskRes.status, 0, showTaskRes.stderr);
    assert.strictEqual(JSON.parse(showTaskRes.stdout).code, taskCode);

    // Lease acquire / contention / release
    const leaseOk = await runAcmInProcess(['task', 'lease', taskCode, '--owner=agent-a', '--json'], workDir);
    assert.strictEqual(leaseOk.status, 0, leaseOk.stderr);
    assert.strictEqual(JSON.parse(leaseOk.stdout).acquired, true);

    const leaseBusy = await runAcmInProcess(['task', 'lease', taskCode, '--owner=agent-b', '--json'], workDir);
    assert.strictEqual(leaseBusy.status, 1, 'Contended lease should exit with code 1');
    assert.strictEqual(JSON.parse(leaseBusy.stdout).acquired, false);
    assert.strictEqual(JSON.parse(leaseBusy.stdout).holder, 'agent-a');

    const leaseRel = await runAcmInProcess(['task', 'lease', taskCode, '--owner=agent-a', '--release', '--json'], workDir);
    assert.strictEqual(leaseRel.status, 0);
    assert.strictEqual(JSON.parse(leaseRel.stdout).released, true);

    // Complete task
    const completeRes = await runAcmInProcess(['task', 'complete', taskCode, '--sha=deadbeef', '--json'], workDir);
    assert.strictEqual(completeRes.status, 0, completeRes.stderr);
    const completedTask = JSON.parse(completeRes.stdout).task;
    assert.strictEqual(completedTask.status, 'done');
    assert.strictEqual(completedTask.commitSha, 'deadbeef');

    // Default sqlite mode must NOT generate task.md or task-completed.md automatically
    assert.ok(!fs.existsSync(path.join(workDir, '.agents', 'acm', 'task', 'task.md')), 'task.md should not exist when markdownProjection is false');
    assert.ok(!fs.existsSync(path.join(workDir, '.agents', 'acm', 'task', 'task-completed.md')), 'task-completed.md should not exist when markdownProjection is false');

    // Enabling storage.markdownProjection=true should immediately project existing SQLite DB tasks
    const enableProjRes = await runAcmInProcess(['config', 'set', 'storage.markdownProjection', 'true', '--json'], workDir);
    assert.strictEqual(enableProjRes.status, 0, enableProjRes.stderr);
    const projectedDone = fs.readFileSync(path.join(workDir, '.agents', 'acm', 'task', 'task-completed.md'), 'utf-8');
    assert.ok(projectedDone.includes(taskCode) && projectedDone.includes('deadbeef'), 'Opt-in task-completed.md projection missing');
    assert.strictEqual((await runAcmInProcess(['config', 'set', 'storage.markdownProjection', 'false', '--json'], workDir)).status, 0);

    // 4. pattern add / list / show / supersedes
    const pat1Res = await runAcmInProcess(
      [
        'pattern',
        'add',
        'PowerShell Escaping Guard',
        '--category=Windows/CLI',
        '--summary=Use --stdin JSON for complex payloads',
        '--symptom=Quotes break CLI args in PowerShell',
        '--solution=Pass structured JSON via --stdin',
        '--file=scripts/acm-db-cli.cjs',
        '--tag=powershell',
        '--tag=stdin',
        '--json',
      ],
      workDir
    );
    assert.strictEqual(pat1Res.status, 0, pat1Res.stderr);
    const pat1 = JSON.parse(pat1Res.stdout).pattern;
    assert.ok(/^P-[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/.test(pat1.code));
    assert.strictEqual(pat1.author, '', 'Default pattern author should be empty');

    const pat2Res = await runAcmInProcess(
      [
        'pattern',
        'add',
        'PowerShell Escaping Guard v2',
        `--supersedes=${pat1.code}`,
        '--summary=Use --stdin JSON or MCP tool calls',
        '--solution=Prefer --stdin or stdio MCP for multiline text',
        '--file=scripts/acm-db-cli.cjs',
        '--json',
      ],
      workDir
    );
    assert.strictEqual(pat2Res.status, 0, pat2Res.stderr);
    const pat2 = JSON.parse(pat2Res.stdout).pattern;
    assert.strictEqual(pat2.version, 2);

    const patListRes = await runAcmInProcess(['pattern', 'list', '--json'], workDir);
    assert.strictEqual(JSON.parse(patListRes.stdout).count, 1, 'Superseded pattern should be hidden by default');

    const patShowRes = await runAcmInProcess(['pattern', 'show', pat2.code.slice(2, 6), '--json'], workDir);
    assert.strictEqual(patShowRes.status, 0, patShowRes.stderr);
    assert.strictEqual(JSON.parse(patShowRes.stdout).version, 2);

    // 5. adr add / list / show
    const adrAddRes = await runAcmInProcess(
      [
        'adr',
        'add',
        'Adopt CLI DB Interface',
        '--date=2026-11-23',
        '--summary=Add acm-db-cli over MemoryStore',
        '--area=scripts/acm-db-cli.cjs',
        `--task=${taskCode}`,
        '--context=Agents need structured DB access',
        '--decision=Expose task/pattern/adr/search/migrate CLI',
        '--impact=Safe cross-platform mutations',
        '--json',
      ],
      workDir
    );
    assert.strictEqual(adrAddRes.status, 0, adrAddRes.stderr);
    const adr1 = JSON.parse(adrAddRes.stdout).adr;
    assert.ok(/^LOG-[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/.test(adr1.code));

    const adrListRes = await runAcmInProcess(['adr', 'list', '--json'], workDir);
    assert.strictEqual(JSON.parse(adrListRes.stdout).count, 1);
    const adrShowRes = await runAcmInProcess(['adr', 'show', adr1.code, '--json'], workDir);
    assert.strictEqual(JSON.parse(adrShowRes.stdout).title, 'Adopt CLI DB Interface');

    // 6. search
    const searchRes = await runAcmInProcess(['search', 'scripts/acm-db-cli.cjs', '--limit=5', '--json'], workDir);
    assert.strictEqual(searchRes.status, 0, searchRes.stderr);
    const searchOut = JSON.parse(searchRes.stdout);
    assert.ok(searchOut.count >= 2, 'Expected FTS5 search to match task and pattern');

    const koSearchRes = await runAcmInProcess(['search', '백틱', '--kind=task', '--json'], workDir);
    assert.strictEqual(koSearchRes.status, 0);
    assert.strictEqual(JSON.parse(koSearchRes.stdout).count, 1);

    // 7. export json & md + migrate dry-run & real roundtrip + import strategies
    const snapshotFile = path.join(workDir, 'backup-snapshot.json');
    const expJsonRes = await runAcmInProcess(['export', '--format=json', `--out=${snapshotFile}`, '--json'], workDir);
    assert.strictEqual(expJsonRes.status, 0, expJsonRes.stderr);
    assert.ok(fs.existsSync(snapshotFile), 'Snapshot JSON file not written');

    const expMdDir = path.join(workDir, 'exported-md-view');
    const expMdRes = await runAcmInProcess(['export', '--format=md', `--out=${expMdDir}`, '--json'], workDir);
    assert.strictEqual(expMdRes.status, 0, expMdRes.stderr);
    assert.ok(fs.existsSync(path.join(expMdDir, '.agents', 'acm', 'memory', 'patterns-index.md')));

    // migrate --to=markdown --dry-run (config must remain sqlite)
    const migDryMd = await runAcmInProcess(['migrate', '--to=markdown', '--dry-run', '--json'], workDir);
    assert.strictEqual(migDryMd.status, 0, migDryMd.stderr);
    assert.strictEqual(JSON.parse(migDryMd.stdout).dryRun, true);
    assert.strictEqual(
      JSON.parse(fs.readFileSync(path.join(workDir, '.agents', 'acm', 'config.json'), 'utf-8')).storage.provider,
      'sqlite'
    );

    // migrate --to=markdown
    const migRealMd = await runAcmInProcess(['migrate', '--to=markdown', '--json'], workDir);
    assert.strictEqual(migRealMd.status, 0, migRealMd.stderr);
    assert.strictEqual(
      JSON.parse(fs.readFileSync(path.join(workDir, '.agents', 'acm', 'config.json'), 'utf-8')).storage.provider,
      'markdown'
    );
    assert.ok(fs.existsSync(path.join(workDir, '.agents', 'acm', 'memory', 'project-changelog.md')));

    // Verify Markdown provider works via CLI (task add + import skip/replace)
    const mdAddRes = await runAcmInProcess(['task', 'add', 'Markdown mode task', '--json'], workDir);
    assert.strictEqual(mdAddRes.status, 0, mdAddRes.stderr);
    const mdTaskCode = JSON.parse(mdAddRes.stdout).task.code;
    assert.ok(/^TSK-[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/.test(mdTaskCode));

    const mdImportSkip = await runAcmInProcess(['import', snapshotFile, '--strategy=skip', '--json'], workDir);
    assert.strictEqual(mdImportSkip.status, 0, mdImportSkip.stderr);
    assert.ok(JSON.parse(mdImportSkip.stdout).skipped >= 1, 'import --strategy=skip should skip existing records');

    // migrate --to=sqlite --dry-run & real
    const migDrySql = await runAcmInProcess(['migrate', '--to=sqlite', '--dry-run', '--json'], workDir);
    assert.strictEqual(migDrySql.status, 0, migDrySql.stderr);
    assert.strictEqual(JSON.parse(migDrySql.stdout).to, 'sqlite');

    const migRealSql = await runAcmInProcess(['migrate', '--to=sqlite', '--json'], workDir);
    assert.strictEqual(migRealSql.status, 0, migRealSql.stderr);
    assert.strictEqual(
      JSON.parse(fs.readFileSync(path.join(workDir, '.agents', 'acm', 'config.json'), 'utf-8')).storage.provider,
      'sqlite'
    );

    const postRoundtripList = await runAcmInProcess(['task', 'list', '--all', '--json'], workDir);
    assert.strictEqual(postRoundtripList.status, 0);
    const postTasks = JSON.parse(postRoundtripList.stdout).tasks;
    assert.ok(postTasks.some((item) => item.code === taskCode && item.status === 'done'));
    assert.ok(postTasks.some((item) => item.code === mdTaskCode));

    // import --strategy=replace in sqlite mode
    const sqlReplace = await runAcmInProcess(['import', snapshotFile, '--strategy=replace', '--json'], workDir);
    assert.strictEqual(sqlReplace.status, 0, sqlReplace.stderr);
    const afterReplace = JSON.parse((await runAcmInProcess(['task', 'list', '--all', '--json'], workDir)).stdout).tasks;
    assert.strictEqual(afterReplace.length, 1, 'import --strategy=replace should restore exact snapshot task count');

    // Korean output verification
    const koListRes = await runAcmInProcess(['task', 'list', '--all', '--lang=ko'], workDir);
    assert.strictEqual(koListRes.status, 0);
    assert.ok(koListRes.stdout.includes('[태스크]'), 'Korean CLI header missing');

    // Task deletion guard + explicit --yes confirmation + non-revert notice + cleanup suggestions
    const delTodoCode = JSON.parse(
      (await runAcmInProcess(['task', 'add', '--title=CLI Delete Todo', '--status=todo', '--json'], workDir)).stdout
    ).task.code;
    const delProgCode = JSON.parse(
      (await runAcmInProcess(['task', 'add', '--title=CLI Protected InProgress', '--status=in_progress', '--json'], workDir)).stdout
    ).task.code;
    const delReadyCode = JSON.parse(
      (await runAcmInProcess(['task', 'add', '--title=CLI Protected Ready', '--status=todo', '--json'], workDir)).stdout
    ).task.code;
    assert.strictEqual(
      (
        await runAcmInProcess(['task', 'update', delReadyCode, '--stdin', '--json'], workDir, {
          input: JSON.stringify({ status: 'ready', purpose: 'Guard test', results: ['Done'], targets: ['a.js'] }),
        })
      ).status,
      0
    );
    const delPausedEmptyCode = JSON.parse(
      (await runAcmInProcess(['task', 'add', '--title=CLI Paused Empty Candidate', '--status=paused', '--json'], workDir)).stdout
    ).task.code;
    const delDoneCode = JSON.parse(
      (await runAcmInProcess(['task', 'add', '--title=CLI Done Delete Target', '--status=todo', '--json'], workDir)).stdout
    ).task.code;
    assert.strictEqual((await runAcmInProcess(['task', 'complete', delDoneCode, '--sha=cafe1234', '--json'], workDir)).status, 0);
    const delDupCode = JSON.parse(
      (await runAcmInProcess(['task', 'add', `--title=Duplicate of ${delDoneCode}`, '--status=paused', '--json'], workDir)).stdout
    ).task.code;

    const listSugRes = await runAcmInProcess(['task', 'list', '--json', '--lang=en'], workDir);
    assert.strictEqual(listSugRes.status, 0);
    const listSugJson = JSON.parse(listSugRes.stdout);
    assert.ok(Array.isArray(listSugJson.cleanupSuggestions));
    assert.ok(listSugJson.cleanupSuggestions.some((s) => s.code === delPausedEmptyCode && s.reasonCode === 'empty_paused'));
    assert.ok(listSugJson.cleanupSuggestions.some((s) => s.code === delDupCode && s.reasonCode === 'duplicate_or_superseded'));

    const statsSugRes = await runAcmInProcess(['stats', '--json', '--lang=en'], workDir);
    assert.strictEqual(statsSugRes.status, 0);
    assert.ok(JSON.parse(statsSugRes.stdout).cleanupSuggestions.length >= 2);
    const statsTextRes = await runAcmInProcess(['stats', '--lang=ko'], workDir);
    assert.strictEqual(statsTextRes.status, 0);
    assert.ok(statsTextRes.stdout.includes('[정리 제안]'));

    const blockProgRes = await runAcmInProcess(['task', 'delete', delProgCode, '--yes', '--json', '--lang=en'], workDir);
    assert.strictEqual(blockProgRes.status, 1);
    const blockReadyRes = await runAcmInProcess(['task', 'delete', delReadyCode, '--yes', '--json', '--lang=en'], workDir);
    assert.strictEqual(blockReadyRes.status, 1);

    const noYesRes = await runAcmInProcess(['task', 'delete', delPausedEmptyCode, '--json', '--lang=en'], workDir);
    assert.strictEqual(noYesRes.status, 1);
    const noYesErr = JSON.parse(noYesRes.stderr);
    assert.strictEqual(noYesErr.requiresConfirmation, true);
    assert.strictEqual(noYesErr.deleted, false);
    assert.ok(/not reverted/i.test(noYesErr.notice));

    const delPausedOk = await runAcmInProcess(['task', 'delete', delPausedEmptyCode, '--yes', '--json', '--lang=en'], workDir);
    assert.strictEqual(delPausedOk.status, 0, delPausedOk.stderr);
    const delPausedJson = JSON.parse(delPausedOk.stdout);
    assert.strictEqual(delPausedJson.deleted, true);
    assert.ok(/not reverted/i.test(delPausedJson.notice));
    assert.strictEqual((await runAcmInProcess(['task', 'show', delPausedEmptyCode, '--json'], workDir)).status, 1);

    const delTodoOk = await runAcmInProcess(['task', 'rm', delTodoCode, '--yes', '--lang=ko'], workDir);
    assert.strictEqual(delTodoOk.status, 0, delTodoOk.stderr);
    assert.ok(/원복되지/.test(delTodoOk.stdout));

    const delDoneOk = await runAcmInProcess(['task', 'delete', delDoneCode, '--yes', '--json', '--lang=en'], workDir);
    assert.strictEqual(delDoneOk.status, 0, delDoneOk.stderr);
    assert.strictEqual(JSON.parse(delDoneOk.stdout).task.status, 'done');

    // Parent-subtask CLI (--parent, --group, tree output, show, detach)
    const pRootRes = await runAcmInProcess(
      ['task', 'add', '--title', 'Epic Migration', '--group', 'Migration', '--status', 'in_progress', '--json'],
      workDir
    );
    assert.strictEqual(pRootRes.status, 0, pRootRes.stderr);
    const pRootCode = JSON.parse(pRootRes.stdout).task.code;

    const pSub1Res = await runAcmInProcess(
      ['task', 'add', '--title', 'Phase 1 Schema', '--parent', pRootCode, '--group', 'Migration', '--json'],
      workDir
    );
    assert.strictEqual(pSub1Res.status, 0, pSub1Res.stderr);
    const pSub1 = JSON.parse(pSub1Res.stdout).task;
    assert.strictEqual(pSub1.parentCode, pRootCode);

    const listByParentRes = await runAcmInProcess(
      ['task', 'list', '--parent', pRootCode, '--json'],
      workDir
    );
    assert.strictEqual(listByParentRes.status, 0, listByParentRes.stderr);
    assert.strictEqual(JSON.parse(listByParentRes.stdout).count, 1);

    const listByGroupRes = await runAcmInProcess(
      ['task', 'list', '--group', 'Migration', '--json'],
      workDir
    );
    assert.strictEqual(listByGroupRes.status, 0, listByGroupRes.stderr);
    assert.strictEqual(JSON.parse(listByGroupRes.stdout).count, 2);

    const listTreeTextRes = await runAcmInProcess(['task', 'list', '--lang=en'], workDir);
    assert.strictEqual(listTreeTextRes.status, 0, listTreeTextRes.stderr);
    assert.ok(listTreeTextRes.stdout.includes('[0/1]') && listTreeTextRes.stdout.includes('└─'));

    const showParentText = await runAcmInProcess(['task', 'show', pRootCode], workDir);
    assert.strictEqual(showParentText.status, 0, showParentText.stderr);
    assert.ok(showParentText.stdout.includes('Subtasks') && showParentText.stdout.includes(pSub1.code));

    const detachCliRes = await runAcmInProcess(
      ['task', 'update', pSub1.code, '--parent', 'none', '--json'],
      workDir
    );
    assert.strictEqual(detachCliRes.status, 0, detachCliRes.stderr);
    assert.strictEqual(JSON.parse(detachCliRes.stdout).task.parentCode, null);

    // Uninstall removes .agents/acm/runtime/* and .agents/ (no EBUSY lock) and leaves no scripts/acm/
    const unRes = await runAcmInProcess(['uninstall', '--force', '--no-backup'], workDir);
    assert.strictEqual(unRes.status, 0, `uninstall failed: ${unRes.stderr || unRes.stdout}`);
    assert.ok(!fs.existsSync(path.join(workDir, '.agents')), '.agents directory remained after uninstall');
    assert.ok(!fs.existsSync(path.join(workDir, 'scripts', 'acm')), 'scripts/acm remained after uninstall');
    assert.ok(!fs.existsSync(path.join(workDir, 'scripts')), 'empty scripts directory remained after uninstall');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  // Node 22 SQLite ExperimentalWarning suppression regression check
  {
    const configPath = path.join(ROOT_DIR, 'scripts', 'acm', 'storage', 'config.cjs');
    const sqliteWarnScript = [
      `const { loadNodeSqlite } = require(${JSON.stringify(configPath)});`,
      'const sqlite = loadNodeSqlite();',
      'if (!sqlite || typeof sqlite.DatabaseSync !== "function") process.exit(2);',
      'process.emitWarning("SQLite is an experimental feature and might change at any time", "ExperimentalWarning");',
      'console.error(JSON.stringify({ ok: false, requiresConfirmation: true }, null, 2));',
    ].join('\n');
    const sqliteWarnRes = spawnSync(process.execPath, ['-e', sqliteWarnScript], {
      cwd: ROOT_DIR,
      encoding: 'utf-8',
    });
    assert.strictEqual(sqliteWarnRes.status, 0, sqliteWarnRes.stderr);
    const parsedErr = JSON.parse(sqliteWarnRes.stderr);
    assert.strictEqual(parsedErr.requiresConfirmation, true);

    const otherWarnScript = [
      `const { loadNodeSqlite } = require(${JSON.stringify(configPath)});`,
      'loadNodeSqlite();',
      'process.emitWarning("Non-SQLite experimental feature", "ExperimentalWarning");',
    ].join('\n');
    const otherWarnRes = spawnSync(process.execPath, ['-e', otherWarnScript], {
      cwd: ROOT_DIR,
      encoding: 'utf-8',
    });
    assert.strictEqual(otherWarnRes.status, 0, otherWarnRes.stderr);
    assert.ok(
      /Non-SQLite experimental feature/.test(otherWarnRes.stderr),
      `Expected non-SQLite ExperimentalWarning to pass through, got: ${otherWarnRes.stderr}`
    );
  }

  // -------------------------------------------------------------------------
  // 7. Config & storage migration auto-resyncs .agents/acm/ACM_GOVERNANCE.md while keeping entry pointer & MODIFIED safe
  // -------------------------------------------------------------------------
  {
    const ruleSyncDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-cli-rulesync-'));
    try {
      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive', '--lang=en'], ruleSyncDir)).status, 0);
      const agentsPath = path.join(ruleSyncDir, 'AGENTS.md');
      const govPath = path.join(ruleSyncDir, '.agents', 'acm', 'ACM_GOVERNANCE.md');
      const initialPointer = fs.readFileSync(agentsPath, 'utf-8');
      assert.ok(initialPointer.includes('.agents/acm/ACM_GOVERNANCE.md'), 'AGENTS.md should contain pointer');
      assert.ok(fs.readFileSync(govPath, 'utf-8').includes('markdownProjection: false'));

      assert.strictEqual((await runAcmInProcess(['config', 'set', 'storage.markdownProjection', 'true', '--json'], ruleSyncDir)).status, 0);
      assert.ok(
        fs.readFileSync(govPath, 'utf-8').includes('markdownProjection: true'),
        'ACM_GOVERNANCE.md did not auto-resync on storage.markdownProjection=true'
      );
      assert.strictEqual(
        fs.readFileSync(agentsPath, 'utf-8'),
        initialPointer,
        'AGENTS.md entry pointer should stay untouched when storage config changes'
      );

      assert.strictEqual((await runAcmInProcess(['migrate', '--to=markdown'], ruleSyncDir)).status, 0);
      const mdGov = fs.readFileSync(govPath, 'utf-8');
      assert.ok(
        mdGov.includes('storage.provider: markdown') && mdGov.includes('patterns-index.md'),
        'ACM_GOVERNANCE.md did not auto-resync on migrate --to=markdown'
      );

      fs.writeFileSync(
        govPath,
        mdGov.replace('<!-- ACM_GOVERNANCE_END -->', '\n6. [User Custom Rule]\n<!-- ACM_GOVERNANCE_END -->'),
        'utf-8'
      );
      assert.strictEqual((await runAcmInProcess(['migrate', '--to=sqlite'], ruleSyncDir)).status, 0);
      assert.ok(
        fs.readFileSync(govPath, 'utf-8').includes('[User Custom Rule]'),
        'User-modified governance block in ACM_GOVERNANCE.md was overwritten on migrate --to=sqlite'
      );
    } finally {
      fs.rmSync(ruleSyncDir, { recursive: true, force: true });
    }
    console.log('[PASS] 7. Config/migration rule auto-resync and MODIFIED protection verified.');
  }

  console.log('=== All Phase 2 DB CLI & Installer Storage UI Tests Passed (0 errors) ===\n');
}

runTests().catch((err) => {
  console.error('[TEST FAILED]', err);
  process.exit(1);
});
