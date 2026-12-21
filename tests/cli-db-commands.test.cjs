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

    // Complete task: a SHA that is not a commit in this Git repository is rejected (state unchanged),
    // while an approved manual completion with a reason keeps the SHA as a reference.
    const badShaRes = await runAcmInProcess(['task', 'complete', taskCode, '--sha=deadbeef', '--json'], workDir);
    assert.strictEqual(badShaRes.status, 1, badShaRes.stdout);
    assert.strictEqual(JSON.parse(badShaRes.stderr.trim().split('\n').pop()).code, 'TASK_COMPLETION_SHA_NOT_FOUND');
    const completeRes = await runAcmInProcess(
      ['task', 'complete', taskCode, '--sha=deadbeef', '--type=manual', '--reason=CLI lifecycle fixture', '--approved', '--json'],
      workDir
    );
    assert.strictEqual(completeRes.status, 0, completeRes.stderr);
    const completedTask = JSON.parse(completeRes.stdout).task;
    assert.strictEqual(completedTask.status, 'done');
    assert.strictEqual(completedTask.commitSha, 'deadbeef');
    assert.strictEqual(completedTask.completionType, 'manual');
    assert.strictEqual(completedTask.completionReason, 'CLI lifecycle fixture');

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
    assert.strictEqual(
      (
        await runAcmInProcess(
          ['task', 'complete', delDoneCode, '--sha=cafe1234', '--type=manual', '--reason=cleanup fixture', '--approved', '--json'],
          workDir
        )
      ).status,
      0
    );
    const delDupCode = JSON.parse(
      (await runAcmInProcess(['task', 'add', '--title=CLI Done Delete Target', '--status=paused', '--json'], workDir)).stdout
    ).task.code;

    const listSugRes = await runAcmInProcess(['task', 'list', '--json', '--lang=en'], workDir);
    assert.strictEqual(listSugRes.status, 0);
    const listSugJson = JSON.parse(listSugRes.stdout);
    assert.ok(Array.isArray(listSugJson.cleanupSuggestions));
    assert.ok(listSugJson.cleanupSuggestions.some((s) => s.code === delPausedEmptyCode && s.reasonCode === 'empty_paused'));
    assert.ok(listSugJson.cleanupSuggestions.some((s) => s.code === delDupCode && s.reasonCode === 'duplicate_or_superseded'));

    const listText = await runAcmInProcess(['task', 'list', '--lang=en'], workDir);
    assert.strictEqual(listText.status, 0);
    assert.ok(listText.stdout.includes('task show ' + delDoneCode));
    assert.ok(!listText.stdout.includes('--sha=cafe123'));
    assert.ok(!listText.stdout.includes('task delete ' + delDupCode));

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

  // -------------------------------------------------------------------------
  // 8. Language switch: config show/get/set language, byte-identical round trip, dry-run,
  //    MODIFIED preservation, ACM_LANG warning, projection relabel, update precedence, self-repo guard
  // -------------------------------------------------------------------------
  {
    const noEnv = { env: { ACM_LANG: null } };
    const langDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-cli-lang-'));
    const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(langDir, rel), 'utf-8'));
    const readText = (rel) => fs.readFileSync(path.join(langDir, rel), 'utf-8');
    const acm = (args, opts = noEnv) => runAcmInProcess(args, langDir, opts);
    try {
      fs.writeFileSync(path.join(langDir, 'AGENTS.md'), '# Host Rules\n\nkeep me\n', 'utf-8');
      assert.strictEqual((await acm(['init', '--non-interactive', '--lang=ko'])).status, 0);
      const govRel = '.agents/acm/ACM_GOVERNANCE.md';
      const metaRel = '.agents/acm/meta.json';
      const snapshot = {
        agents: readText('AGENTS.md'),
        gov: readText(govRel),
        meta: readText(metaRel),
      };

      // show / get
      const showRes = await acm(['config', 'show', '--json']);
      assert.strictEqual(showRes.status, 0, showRes.stderr);
      const showJson = JSON.parse(showRes.stdout);
      assert.strictEqual(showJson.effectiveLanguage, 'ko');
      assert.strictEqual(showJson.languageSource, 'config');
      assert.ok((await acm(['config', 'show'])).stdout.includes('language                   : ko (source: config)'));
      const getJson = JSON.parse((await acm(['config', 'get', 'language', '--json'])).stdout);
      assert.deepStrictEqual(
        { value: getJson.value, source: getJson.source, stored: getJson.stored },
        { value: 'ko', source: 'config', stored: 'ko' }
      );

      // dry-run writes nothing
      const dryRes = await acm(['config', 'set', 'language', 'en', '--dry-run', '--json']);
      assert.strictEqual(dryRes.status, 0, dryRes.stderr);
      const dryJson = JSON.parse(dryRes.stdout);
      assert.strictEqual(dryJson.dryRun, true);
      assert.ok(dryJson.plan.pointers.update.includes('AGENTS.md'), 'dry-run plan should schedule AGENTS.md');
      assert.strictEqual(dryJson.plan.governance.top, 'update');
      assert.strictEqual(readText('AGENTS.md'), snapshot.agents, 'dry-run modified AGENTS.md');
      assert.strictEqual(readText(govRel), snapshot.gov, 'dry-run modified ACM_GOVERNANCE.md');
      assert.strictEqual(readJson('.agents/acm/config.json').language, 'ko', 'dry-run modified config.json');

      // ko -> en
      const enRes = await acm(['config', 'set', 'language', 'english', '--json']);
      assert.strictEqual(enRes.status, 0, enRes.stderr);
      assert.strictEqual(JSON.parse(enRes.stdout).value, 'en', 'language alias "english" should normalize to en');
      assert.strictEqual(readJson('.agents/acm/config.json').language, 'en');
      assert.strictEqual(readJson(metaRel).language, 'en', 'meta.json language was not mirrored');
      assert.ok(readText('AGENTS.md').includes('# Agent Context Memory (ACM) Pointer'), 'AGENTS.md pointer not English');
      assert.ok(readText('AGENTS.md').includes('keep me'), 'host content outside the marker block was lost');
      assert.ok(readText(govRel).includes('* [Conditional Spec]'), 'governance top block not English');
      assert.ok(
        readText(govRel).includes('# Agent Context Memory Governance Rules (Canonical Spec)') &&
          !readText(govRel).includes('정본'),
        'governance lower body (Canonical Spec) not swapped to English'
      );
      assert.strictEqual(JSON.parse(enRes.stdout).plan.governance.body, 'update');

      // en -> ko restores every file byte-for-byte (self-inverse switch)
      assert.strictEqual((await acm(['config', 'set', 'language', 'ko'])).status, 0);
      assert.strictEqual(readText('AGENTS.md'), snapshot.agents, 'AGENTS.md not byte-identical after ko->en->ko');
      assert.strictEqual(readText(govRel), snapshot.gov, 'ACM_GOVERNANCE.md not byte-identical after ko->en->ko');
      assert.strictEqual(readText(metaRel), snapshot.meta, 'meta.json not byte-identical after ko->en->ko');

      // same-language set is a no-op
      assert.strictEqual((await acm(['config', 'set', 'language', 'ko'])).status, 0);
      assert.strictEqual(readText('AGENTS.md'), snapshot.agents, 'same-language set rewrote AGENTS.md');

      // invalid value
      const badRes = await acm(['config', 'set', 'language', 'fr']);
      assert.strictEqual(badRes.status, 1, 'invalid language value should fail');
      assert.strictEqual(readJson('.agents/acm/config.json').language, 'ko');

      // ACM_LANG overriding the new value is reported
      const envRes = await acm(['config', 'set', 'language', 'en', '--json'], { env: { ACM_LANG: 'ko' } });
      assert.strictEqual(JSON.parse(envRes.stdout).envOverride, true, 'ACM_LANG override warning missing');
      assert.strictEqual((await acm(['config', 'set', 'language', 'ko'])).status, 0);

      // user-modified pointer block is preserved
      const customAgents = readText('AGENTS.md').replace(
        '<!-- ACM_GOVERNANCE_END -->',
        '- [Team Custom] keep this line\n<!-- ACM_GOVERNANCE_END -->'
      );
      fs.writeFileSync(path.join(langDir, 'AGENTS.md'), customAgents, 'utf-8');
      const keepJson = JSON.parse((await acm(['config', 'set', 'language', 'en', '--json'])).stdout);
      assert.ok(keepJson.plan.pointers.preserve.includes('AGENTS.md'), 'MODIFIED AGENTS.md should be preserved');
      assert.strictEqual(readText('AGENTS.md'), customAgents, 'MODIFIED AGENTS.md was rewritten');
      fs.writeFileSync(path.join(langDir, 'AGENTS.md'), snapshot.agents, 'utf-8');
      assert.strictEqual((await acm(['config', 'set', 'language', 'ko'])).status, 0);

      // lower body: fingerprint recorded at install, edited body preserved, recorded-hash body swapped,
      // and a customized top block does not block the body switch
      const {
        splitGovernanceDoc,
        hashGovernanceDocBody,
        getGovernanceDocBody,
      } = require('../scripts/acm/acm-manifest.cjs');
      assert.strictEqual(
        JSON.parse(snapshot.meta).governanceBodyHash,
        hashGovernanceDocBody(getGovernanceDocBody('ko')),
        'acm init must record governanceBodyHash in meta.json'
      );
      const govPath = path.join(langDir, govRel);
      const editedGov = readText(govRel) + '\n## 7. Team Addendum\n- keep this section\n';
      fs.writeFileSync(govPath, editedGov, 'utf-8');
      const editedJson = JSON.parse((await acm(['config', 'set', 'language', 'en', '--json'])).stdout);
      assert.strictEqual(editedJson.plan.governance.body, 'preserve', 'edited lower body must be preserved');
      const afterEdited = splitGovernanceDoc(readText(govRel));
      assert.ok(afterEdited.head.includes('* [Conditional Spec]'), 'top block should still switch');
      assert.strictEqual(afterEdited.body, splitGovernanceDoc(editedGov).body, 'edited lower body was rewritten');

      // simulate a body ACM wrote itself (recorded fingerprint) -> provably unmodified -> swapped
      const recordedBody = '\n\n---\n\n# Custom canonical body written by ACM\n';
      fs.writeFileSync(govPath, afterEdited.head + recordedBody, 'utf-8');
      const metaObj = readJson(metaRel);
      metaObj.governanceBodyHash = hashGovernanceDocBody(recordedBody);
      fs.writeFileSync(path.join(langDir, metaRel), JSON.stringify(metaObj, null, 2) + '\n', 'utf-8');
      // customize the top block at the same time: body must still switch independently
      fs.writeFileSync(
        govPath,
        readText(govRel).replace('<!-- ACM_GOVERNANCE_END -->', '6. [Team Rule]\n<!-- ACM_GOVERNANCE_END -->'),
        'utf-8'
      );
      const recJson = JSON.parse((await acm(['config', 'set', 'language', 'ko', '--json'])).stdout);
      assert.strictEqual(recJson.plan.governance.top, 'preserve');
      assert.strictEqual(recJson.plan.governance.body, 'update');
      assert.ok(readText(govRel).includes('6. [Team Rule]'), 'customized top block must be preserved');
      assert.strictEqual(
        hashGovernanceDocBody(splitGovernanceDoc(readText(govRel)).body),
        hashGovernanceDocBody(getGovernanceDocBody('ko')),
        'recorded-hash lower body should be swapped to the ko template'
      );
      assert.strictEqual(readJson(metaRel).governanceBodyHash, hashGovernanceDocBody(getGovernanceDocBody('ko')));
      fs.writeFileSync(govPath, snapshot.gov, 'utf-8');

      // markdown projection is regenerated in the new language
      assert.strictEqual((await acm(['task', 'add', 'Language projection probe'])).status, 0);
      assert.strictEqual((await acm(['config', 'set', 'storage.markdownProjection', 'true'])).status, 0);
      const taskMd = '.agents/acm/task/task.md';
      assert.strictEqual((await acm(['config', 'set', 'language', 'ko'])).status, 0);
      assert.ok(readText(taskMd).includes('상태 전이'), 'task.md projection not regenerated in ko');
      assert.strictEqual((await acm(['config', 'set', 'language', 'en'])).status, 0);
      assert.ok(readText(taskMd).includes('Status Flow'), 'task.md projection not regenerated in en');
      assert.ok(readText(taskMd).includes('Language projection probe'), 'projected task content lost');
      assert.strictEqual((await acm(['config', 'set', 'storage.markdownProjection', 'false'])).status, 0);

      // acm update: config.json (canonical) wins over a stale meta.json, and --lang is persisted
      const cfgPath = path.join(langDir, '.agents', 'acm', 'config.json');
      const cfgObj = readJson('.agents/acm/config.json');
      cfgObj.language = 'ko';
      fs.writeFileSync(cfgPath, JSON.stringify(cfgObj, null, 2) + '\n', 'utf-8');
      assert.strictEqual(readJson(metaRel).language, 'en');

      // hand-edited config.json: config show / get / status warn that rule files and meta.json lag behind
      const driftKeys = (drift) => drift.rules.map((r) => `${r.file}#${r.part}:${r.lang}`).sort();
      const drift = JSON.parse((await acm(['config', 'show', '--json'])).stdout).languageDrift;
      assert.strictEqual(drift.mismatch, true, 'hand-edited config.language should be reported as drift');
      assert.strictEqual(drift.expected, 'ko');
      assert.deepStrictEqual(
        { lang: drift.meta.lang, mismatch: drift.meta.mismatch },
        { lang: 'en', mismatch: true },
        'stale meta.json language should be reported'
      );
      assert.deepStrictEqual(driftKeys(drift), [
        '.agents/acm/ACM_GOVERNANCE.md#governance:en',
        '.agents/acm/ACM_GOVERNANCE.md#spec:en',
        'AGENTS.md#pointer:en',
      ]);
      assert.strictEqual(drift.command, 'acm config set language ko');
      const showText = (await acm(['config', 'show'])).stdout;
      assert.ok(showText.includes('규칙 파일 언어가 config.json(language: ko)과 다릅니다'), 'config show warning missing');
      assert.ok(showText.includes('acm config set language ko'), 'config show should print the sync command');
      assert.strictEqual(
        JSON.parse((await acm(['config', 'get', 'language', '--json'])).stdout).languageDrift.mismatch,
        true,
        'config get language --json should carry languageDrift'
      );
      const statusRes = await acm(['status', '--compact']);
      assert.ok(
        statusRes.stdout.includes('규칙 파일 언어가 config.json(language: ko)과 다릅니다'),
        `acm status warning missing:\n${statusRes.stdout}\n${statusRes.stderr}`
      );
      // user-modified blocks are never reported (a language sync would not rewrite them anyway)
      const agentsBeforeCustom = readText('AGENTS.md');
      fs.writeFileSync(
        path.join(langDir, 'AGENTS.md'),
        agentsBeforeCustom.replace('<!-- ACM_GOVERNANCE_END -->', '- [Team Custom]\n<!-- ACM_GOVERNANCE_END -->'),
        'utf-8'
      );
      const customDrift = JSON.parse((await acm(['config', 'show', '--json'])).stdout).languageDrift;
      assert.ok(!driftKeys(customDrift).some((k) => k.startsWith('AGENTS.md')), 'MODIFIED AGENTS.md was reported');
      fs.writeFileSync(path.join(langDir, 'AGENTS.md'), agentsBeforeCustom, 'utf-8');

      assert.strictEqual((await acm(['update', '--non-interactive'])).status, 0);
      assert.strictEqual(readJson(metaRel).language, 'ko', 'acm update let stale meta.json override config.json');
      const syncedDrift = JSON.parse((await acm(['config', 'show', '--json'])).stdout).languageDrift;
      assert.strictEqual(syncedDrift.mismatch, false, `drift should clear after acm update: ${JSON.stringify(syncedDrift)}`);
      assert.ok(
        !(await acm(['config', 'show'])).stdout.includes('규칙 파일 언어가'),
        'config show must not warn once rules match config'
      );
      // a hand-edited non-language setting changes the composed top block; it is not a language drift
      const projCfg = readJson('.agents/acm/config.json');
      projCfg.storage.markdownProjection = true;
      fs.writeFileSync(cfgPath, JSON.stringify(projCfg, null, 2) + '\n', 'utf-8');
      assert.strictEqual(
        JSON.parse((await acm(['config', 'show', '--json'])).stdout).languageDrift.mismatch,
        false,
        'profile-only drift must not be reported as a language mismatch'
      );
      projCfg.storage.markdownProjection = false;
      fs.writeFileSync(cfgPath, JSON.stringify(projCfg, null, 2) + '\n', 'utf-8');

      assert.ok(readText('AGENTS.md').includes('열람 규칙'), 'acm update did not re-sync pointer to config language');
      assert.strictEqual((await acm(['update', '--non-interactive', '--lang=en'])).status, 0);
      assert.strictEqual(readJson('.agents/acm/config.json').language, 'en', 'update --lang was not persisted');
      assert.strictEqual(readJson(metaRel).language, 'en');

      // An install from an older release (legacy body, no recorded fingerprint) is refreshed by acm update
      const oldTpl = spawnSync('git', ['show', '03ecd54:acm-template/.agents/acm/ACM_GOVERNANCE.md'], {
        cwd: ROOT_DIR,
        encoding: 'utf-8',
      });
      if (oldTpl.status === 0 && oldTpl.stdout) {
        const {
          splitGovernanceDoc: splitDoc,
          hashGovernanceDocBody: hashBody,
          getGovernanceDocBody: tplBody,
        } = require('../scripts/acm/acm-manifest.cjs');
        const legacyBody = splitDoc(oldTpl.stdout).body;
        assert.notStrictEqual(hashBody(legacyBody), hashBody(tplBody('en')), 'fixture must be an older body');
        const govFile = path.join(langDir, govRel);
        fs.writeFileSync(govFile, splitDoc(readText(govRel)).head + legacyBody, 'utf-8');
        const legacyMeta = readJson(metaRel);
        delete legacyMeta.governanceBodyHash;
        fs.writeFileSync(path.join(langDir, metaRel), JSON.stringify(legacyMeta, null, 2) + '\n', 'utf-8');
        assert.strictEqual((await acm(['update', '--non-interactive'])).status, 0);
        assert.strictEqual(
          hashBody(splitDoc(readText(govRel)).body),
          hashBody(tplBody('en')),
          'legacy release lower body was not refreshed by acm update'
        );
        assert.strictEqual(readJson(metaRel).governanceBodyHash, hashBody(tplBody('en')));
      } else {
        console.log('  [SKIP] git history unavailable: legacy body refresh check skipped.');
      }

      // default language when nothing is stored
      const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-cli-lang-empty-'));
      try {
        const defJson = JSON.parse(
          (await runAcmInProcess(['config', 'get', 'language', '--json'], emptyDir, noEnv)).stdout
        );
        assert.deepStrictEqual({ value: defJson.value, source: defJson.source }, { value: 'en', source: 'default' });
      } finally {
        fs.rmSync(emptyDir, { recursive: true, force: true });
      }

      // ACM package repository itself: plan touches no rule file
      const { planLanguageSync } = require('../scripts/acm/sync-agent-rules.cjs');
      const selfPlan = planLanguageSync(ROOT_DIR, { lang: 'ko' });
      assert.strictEqual(selfPlan.selfRepo, true);
      assert.strictEqual(selfPlan.governance.top, 'skip');
      assert.strictEqual(selfPlan.pointers.update.length, 0);
      // ...and its English canonical sources are never reported as drifting from a ko config
      const { detectRuleLanguageDrift } = require('../scripts/acm/sync-agent-rules.cjs');
      const selfDrift = detectRuleLanguageDrift(ROOT_DIR, { lang: 'ko' });
      assert.strictEqual(selfDrift.selfRepo, true);
      assert.strictEqual(selfDrift.rules.length, 0, 'self-repo rule sources must not be reported');
    } finally {
      fs.rmSync(langDir, { recursive: true, force: true });
    }
    console.log('[PASS] 8. Language switch (show/get/set, round trip, dry-run, MODIFIED, projection, update) verified.');
  }

  // 9. acm task reorder (positional, --order, --move --before/--after/--index, --reset, --json)
  {
    const reorderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-cli-reorder-'));
    try {
      const noEnv = { ACM_GLOBAL_HOME: path.join(reorderDir, '.global') };
      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive', '--lang=en', '--storage=sqlite'], reorderDir, noEnv)).status, 0);
      const p = JSON.parse((await runAcmInProcess(['task', 'add', 'CLI Parent', '--status=in_progress', '--json'], reorderDir, noEnv)).stdout).task;
      const a = JSON.parse((await runAcmInProcess(['task', 'add', 'Sub A', `--parent=${p.code}`, '--json'], reorderDir, noEnv)).stdout).task;
      const b = JSON.parse((await runAcmInProcess(['task', 'add', 'Sub B', `--parent=${p.code}`, '--json'], reorderDir, noEnv)).stdout).task;
      const c = JSON.parse((await runAcmInProcess(['task', 'add', 'Sub C', `--parent=${p.code}`, '--json'], reorderDir, noEnv)).stdout).task;

      const r1 = await runAcmInProcess(['task', 'reorder', p.code, c.code, a.code, b.code, '--json'], reorderDir, noEnv);
      assert.strictEqual(r1.status, 0);
      assert.deepStrictEqual(JSON.parse(r1.stdout).subtasks.map((s) => s.code), [c.code, a.code, b.code]);

      const r2 = await runAcmInProcess(['task', 'reorder', p.code, `--order=${b.code},${c.code},${a.code}`, '--json'], reorderDir, noEnv);
      assert.strictEqual(r2.status, 0);
      assert.deepStrictEqual(JSON.parse(r2.stdout).subtasks.map((s) => s.code), [b.code, c.code, a.code]);

      const r3 = await runAcmInProcess(['task', 'reorder', p.code, `--move=${a.code}`, '--index=1', '--json'], reorderDir, noEnv);
      assert.strictEqual(r3.status, 0);
      assert.deepStrictEqual(JSON.parse(r3.stdout).subtasks.map((s) => s.code), [a.code, b.code, c.code]);

      const r4 = await runAcmInProcess(['task', 'reorder', p.code, `--move=${c.code}`, `--before=${b.code}`, '--json'], reorderDir, noEnv);
      assert.strictEqual(r4.status, 0);
      assert.deepStrictEqual(JSON.parse(r4.stdout).subtasks.map((s) => s.code), [a.code, c.code, b.code]);

      const showJson = JSON.parse((await runAcmInProcess(['task', 'show', p.code, '--json'], reorderDir, noEnv)).stdout);
      assert.deepStrictEqual(showJson.subtasks.map((s) => s.code), [a.code, c.code, b.code]);

      const listText = (await runAcmInProcess(['task', 'list'], reorderDir, noEnv)).stdout;
      assert.ok(listText.indexOf(a.code) < listText.indexOf(c.code) && listText.indexOf(c.code) < listText.indexOf(b.code));

      const rReset = await runAcmInProcess(['task', 'reorder', p.code, '--reset', '--json'], reorderDir, noEnv);
      assert.strictEqual(rReset.status, 0);
      const resetPayload = JSON.parse(rReset.stdout);
      assert.strictEqual(resetPayload.reset, true);
      assert.ok(resetPayload.subtasks.every((s) => s.sortOrder === null));
      console.log('[PASS] 9. acm task reorder CLI subcommand and list/show order verified.');
    } finally {
      fs.rmSync(reorderDir, { recursive: true, force: true });
    }
  }

  console.log('=== All Phase 2 DB CLI & Installer Storage UI Tests Passed (0 errors) ===\n');
}

runTests().catch((err) => {
  console.error('[TEST FAILED]', err);
  process.exit(1);
});
