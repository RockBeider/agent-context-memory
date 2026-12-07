/**
 * tests/e2e-install.test.cjs
 *
 * Agent Context Memory integration, packaging, EN/KO i18n, and Git E2E test suite.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');
const { spawnSync } = require('child_process');
const {
  ROOT_DIR,
  FAST_GIT_ENV,
  initGitRepoFast,
  runGitFast,
  runCliSpawn,
  runGroupStatusDirect,
  runAcmInProcess,
} = require('./helpers/test-env.cjs');
const { ACM_MANIFEST } = require('../scripts/acm/acm-manifest.cjs');

console.log('=== Starting Agent Context Memory E2E & Git Lifecycle Verification Tests ===');

const normalizeEol = (s) => s.replace(/\r\n/g, '\n');

// Git E2E lifecycle simulation
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-git-e2e-'));
console.log(`\n[Setup] Created temporary Git host project: ${tempDir}`);

async function runTests() {
  try {
    // 4-1. Initialize Git repo and baseline commit
    initGitRepoFast(tempDir);

    fs.writeFileSync(
      path.join(tempDir, 'package.json'),
      JSON.stringify({ name: 'dummy-git-app', version: '1.0.0', scripts: {} }, null, 2)
    );
    fs.writeFileSync(path.join(tempDir, 'README.md'), '# Dummy Git App\n');
    runGitFast(tempDir, ['add', '.']);
    runGitFast(tempDir, ['commit', '-q', '-m', 'chore: initial commit']);
    console.log('[PASS] Git repository initialized with baseline commit.');

    // 4-2. Implicit init CLI execution (English default)
    console.log('[Stage 1] Implicit init CLI (--force --non-interactive, English default)');
    const initRes = runCliSpawn(['--force', '--non-interactive'], tempDir);
    assert.strictEqual(initRes.status, 0, `Implicit init failed: ${initRes.stderr || initRes.stdout}`);
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents', 'acm', 'task', 'task.md')), 'Default sqlite init should not create .agents/acm/task/task.md');
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents', 'acm', 'memory', 'patterns-index.md')), 'Default sqlite init should not create .agents/acm/memory/patterns-index.md');
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents', 'rules')), 'Host init should not create .agents/rules');
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents', 'agents')), 'Host init should not create .agents/agents');
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents', 'skills')), 'Host init should not create .agents/skills');
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents', 'hooks.json')), 'Host init should not create .agents/hooks.json');
    assert.ok(fs.existsSync(path.join(tempDir, '.agents', 'acm', 'ACM_GOVERNANCE.md')), '.agents/acm/ACM_GOVERNANCE.md missing');
    assert.ok(fs.existsSync(path.join(tempDir, '.agents', 'acm', 'runtime', 'i18n.cjs')), '.agents/acm/runtime/i18n.cjs missing');
    assert.ok(fs.existsSync(path.join(tempDir, '.agents', 'acm', 'runtime', 'locales', 'en.cjs')), '.agents/acm/runtime/locales/en.cjs missing');
    for (const fileMeta of ACM_MANIFEST.files) {
      const hostScriptPath = path.join(tempDir, fileMeta.path);
      assert.ok(fs.existsSync(hostScriptPath), `Host missing manifest script: ${fileMeta.path}`);
      const expectedScript = normalizeEol(fs.readFileSync(path.join(ROOT_DIR, fileMeta.src || fileMeta.path), 'utf-8'));
      const actualScript = normalizeEol(fs.readFileSync(hostScriptPath, 'utf-8'));
      assert.strictEqual(actualScript, expectedScript, `Host copied script mismatch: ${fileMeta.path}`);
    }
    assert.ok(!fs.existsSync(path.join(tempDir, 'rules')), 'Legacy rules/ folder created at host root');
    assert.ok(!fs.existsSync(path.join(tempDir, 'locales')), 'Template locales/ leaked into host root');
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents', 'locales')), 'Template locales/ leaked into host .agents');
    assert.ok(fs.existsSync(path.join(tempDir, 'AGENTS.md')), 'AGENTS.md missing');

    const rootAgentsContent = fs.readFileSync(path.join(tempDir, 'AGENTS.md'), 'utf-8');
    assert.ok(rootAgentsContent.includes('[Activation Guard]'), 'Default AGENTS.md missing Activation Guard');
    assert.ok(rootAgentsContent.includes('.agents/acm/ACM_GOVERNANCE.md'), 'Default AGENTS.md missing pointer to ACM_GOVERNANCE.md');
    assert.ok(!rootAgentsContent.includes('[3-Tier Memory & Immutable IDs]'), 'Default AGENTS.md should contain pointer only, not full rules');
    const rootGovContent = fs.readFileSync(path.join(tempDir, '.agents', 'acm', 'ACM_GOVERNANCE.md'), 'utf-8');
    assert.ok(rootGovContent.includes('[3-Tier Memory & Immutable IDs]'), '.agents/acm/ACM_GOVERNANCE.md missing composed governance block');

    const metaObj = JSON.parse(fs.readFileSync(path.join(tempDir, '.agents', 'acm', 'meta.json'), 'utf-8'));
    assert.strictEqual(metaObj.schemaVersion, 2, 'meta.json schemaVersion should be 2');
    assert.strictEqual(metaObj.language, 'en', 'meta.json language should default to en');
    assert.strictEqual(metaObj.storageProvider, 'sqlite', 'meta.json storageProvider should default to sqlite');
    assert.strictEqual(metaObj.ruleMode, 'pointer', 'meta.json ruleMode should be pointer');
    assert.deepStrictEqual(metaObj.agents, ['standard'], 'meta.json agents should default to ["standard"]');
    assert.ok(Array.isArray(metaObj.installedFiles) && metaObj.installedFiles.length > 0, 'meta.json installedFiles missing');
    assert.ok(Array.isArray(metaObj.skippedExistingFiles), 'meta.json skippedExistingFiles missing');
    assert.strictEqual(metaObj.hooks && metaObj.hooks.createdFile, false, 'meta.json hooks.createdFile should be false');
    assert.deepStrictEqual(metaObj.hooks && metaObj.hooks.keys, [], 'meta.json hooks.keys should be empty');
    assert.ok(Array.isArray(metaObj.packageScripts) && metaObj.packageScripts.includes('acm:commit'), 'meta.json packageScripts missing acm:commit');
    assert.ok(metaObj.packageScripts.includes('acm'), 'meta.json packageScripts missing acm');
    assert.ok(metaObj.packageScripts.includes('acm:mcp'), 'meta.json packageScripts missing acm:mcp');
    assert.ok(metaObj.packageScripts.includes('acm:view'), 'meta.json packageScripts missing acm:view');
    assert.ok(metaObj.packageScripts.includes('acm:ui'), 'meta.json packageScripts missing acm:ui');

    const cfgObj = JSON.parse(fs.readFileSync(path.join(tempDir, '.agents', 'acm', 'config.json'), 'utf-8'));
    assert.strictEqual(cfgObj.storage.provider, 'sqlite', '.agents/acm/config.json storage.provider should default to sqlite');
    assert.strictEqual(cfgObj.storage.markdownProjection, false, '.agents/acm/config.json storage.markdownProjection should default to false');
    assert.ok(fs.existsSync(path.join(tempDir, '.agents', 'acm', 'local', 'memory.db')), '.agents/acm/local/memory.db missing');

    const gitignoreContent = fs.readFileSync(path.join(tempDir, '.gitignore'), 'utf-8');
    assert.ok(!/^\/?\.agents\/?$/m.test(gitignoreContent), '.gitignore must not wholesale-ignore /.agents/');
    assert.ok(gitignoreContent.includes('/.agents/acm/'), '/.agents/acm/ missing in .gitignore');
    assert.ok(!gitignoreContent.includes('/.agents/rules/acm-task-memory-adr.md'), 'IDE rule entry should not be added to .gitignore');
    assert.ok(!gitignoreContent.includes('/.agents/hooks.json'), '/.agents/hooks.json should not be added to .gitignore');
    assert.ok(gitignoreContent.includes('/.acm-backup-*'), '/.acm-backup-* missing in .gitignore');
    assert.ok(!/^\/\.acm-backup-\*\/$/m.test(gitignoreContent), 'Legacy /.acm-backup-*/ should be replaced by /.acm-backup-*');

    const injectedPkg = JSON.parse(fs.readFileSync(path.join(tempDir, 'package.json'), 'utf-8'));
    assert.strictEqual(injectedPkg.scripts['acm'], 'node .agents/acm/runtime/acm-db-cli.cjs', 'acm script missing');
    assert.strictEqual(injectedPkg.scripts['acm:mcp'], 'node .agents/acm/runtime/mcp-server.cjs', 'acm:mcp script missing');
    assert.strictEqual(injectedPkg.scripts['acm:view'], 'node .agents/acm/runtime/cli-viewer.cjs', 'acm:view script missing');
    assert.strictEqual(injectedPkg.scripts['acm:ui'], 'node .agents/acm/runtime/ui-viewer.cjs', 'acm:ui script missing');
    assert.ok(injectedPkg.scripts['acm:status'], 'acm:status script missing');
    assert.ok(injectedPkg.scripts['acm:commit'], 'acm:commit script missing');

    assert.ok(!fs.existsSync(path.join(tempDir, 'scripts', 'acm')), 'Host scripts/acm/ must not be created');
    assert.ok(fs.existsSync(path.join(tempDir, '.agents', 'acm', 'runtime', 'acm-db-cli.cjs')), 'Host .agents/acm/runtime/acm-db-cli.cjs missing');
    const gitStatusAfterInit = runGitFast(tempDir, ['status', '--porcelain']);
    assert.ok(!gitStatusAfterInit.includes('.agents/acm/runtime'), 'Runtime scripts leaked into git status');
    assert.ok(!gitStatusAfterInit.includes('scripts/acm'), 'Legacy scripts/acm leaked into git status');

    const localDbCliRes = spawnSync(
      process.execPath,
      [path.join(tempDir, '.agents', 'acm', 'runtime', 'acm-db-cli.cjs'), 'stats', '--json'],
      { cwd: tempDir, encoding: 'utf-8', shell: false, env: { ...process.env, ...FAST_GIT_ENV } }
    );
    assert.strictEqual(localDbCliRes.status, 0, `Host local acm-db-cli.cjs stats failed: ${localDbCliRes.stderr || localDbCliRes.stdout}`);
    const localStats = JSON.parse(localDbCliRes.stdout);
    assert.strictEqual(localStats.ok, true, 'Host local acm-db-cli.cjs stats returned ok != true');
    console.log('[PASS] English default init, locale overlay isolation, .gitignore, and package.json scripts verified.');

    // 4-3. check-git diagnostics
    console.log('[Stage 2] check-git verification');
    const checkGitRes = await runAcmInProcess(['check-git'], tempDir);
    assert.strictEqual(checkGitRes.status, 0, `check-git failed: ${checkGitRes.stderr || checkGitRes.stdout}`);
    assert.ok(
      checkGitRes.stdout.includes('Git repository integration active') || checkGitRes.stdout.includes('detected'),
      'check-git English notice missing'
    );
    console.log('[PASS] check-git diagnostic verified.');

    // 4-4. status --compact & sample exclusion
    console.log('[Stage 3] status --compact verification');
    const statusRes = runGroupStatusDirect(['--compact'], tempDir);
    assert.strictEqual(statusRes.status, 0, `status failed: ${statusRes.stderr || statusRes.stdout}`);
    assert.ok(statusRes.stdout.includes('[Task-Centric Commit Status]'), 'Compact status header missing');
    assert.ok(!statusRes.stdout.includes('TSK-SAMPLE'), 'Sample task (TSK-SAMPLE) leaked into parser results');
    console.log('[PASS] status --compact and sample isolation verified.');

    // 4-5. Commit safety gate when no [Ready] task exists
    console.log('[Stage 4-1] Commit blocked when no [Ready] task is registered');
    const blockedCommitRes = runGroupStatusDirect(['--all'], tempDir);
    assert.strictEqual(blockedCommitRes.status, 1, 'Commit was not blocked when no [Ready] task exists');
    assert.ok(
      (blockedCommitRes.stderr || blockedCommitRes.stdout).includes('[Ready]'),
      '[Ready] guidance message missing on blocked commit'
    );
    console.log('[PASS] Commit safety gate verified.');

    // 4-6. Register TSK-1 [Ready] in SQLite DB, commit, and verify DB-only completion (no MD files written)
    console.log('[Stage 4-2] Register TSK-1 [Ready] via DB CLI, commit, and verify SQLite completion');
    const addTsk1Res = await runAcmInProcess(['task', 'add', '--stdin', '--json'], tempDir, {
      input: JSON.stringify({
        code: 'TSK-1',
        groupName: 'ACM Onboarding',
        title: 'Initial ACM onboarding and governance scripts',
        status: 'ready',
        purpose: 'Introduce Agent Context Memory governance and automation scripts.',
        results: [
          '`AGENTS.md`: Injected ACM governance guardrails',
          '`package.json`: Added ACM scripts',
        ],
        targets: ['package.json', 'AGENTS.md', '.gitignore'],
      }),
    });
    assert.strictEqual(addTsk1Res.status, 0, `task add TSK-1 failed: ${addTsk1Res.stderr || addTsk1Res.stdout}`);

    const commitRes = runCliSpawn(['commit'], tempDir);
    assert.strictEqual(commitRes.status, 0, `commit failed: ${commitRes.stderr || commitRes.stdout}`);
    const postStatus = runGitFast(tempDir, ['status', '--porcelain']);
    assert.strictEqual(postStatus, '', `Working tree not clean after commit: ${postStatus}`);

    const showTsk1Res = await runAcmInProcess(['task', 'show', 'TSK-1', '--json'], tempDir);
    assert.strictEqual(showTsk1Res.status, 0, showTsk1Res.stderr);
    const doneTsk1 = JSON.parse(showTsk1Res.stdout);
    const tsk1HeadSha = runGitFast(tempDir, ['rev-parse', '--short', 'HEAD']);
    assert.strictEqual(doneTsk1.status, 'done', 'TSK-1 was not marked done in SQLite after commit');
    assert.strictEqual(doneTsk1.commitSha, tsk1HeadSha, 'TSK-1 commitSha mismatch in SQLite');
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents', 'acm', 'task', 'task.md')), 'task.md must not be created when markdownProjection=false');
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents', 'acm', 'task', 'task-completed.md')), 'task-completed.md must not be created when markdownProjection=false');
    console.log('[PASS] Legacy sequential atomic commit, clean tree, and SQLite DB archival verified.');

    // 4-6b. Short-ID task commit via --commit=<prefix> and SQLite archival
    console.log('[Stage 4-3] Register TSK-K7M29A [Ready], commit via --commit=K7M2 prefix, and verify SQLite archival');
    fs.writeFileSync(path.join(tempDir, 'shortid-feature.txt'), 'short-id commit test\n', 'utf-8');
    const addShortRes = await runAcmInProcess(['task', 'add', '--stdin', '--json'], tempDir, {
      input: JSON.stringify({
        code: 'TSK-K7M29A',
        title: 'Short-ID prefix targeted commit verification',
        status: 'ready',
        purpose: 'Verify short-id commit header and prefix selection in group-status.cjs.',
        results: ['`shortid-feature.txt`: Added test artifact for short-id commit'],
        targets: ['shortid-feature.txt'],
      }),
    });
    assert.strictEqual(addShortRes.status, 0, `task add TSK-K7M29A failed: ${addShortRes.stderr || addShortRes.stdout}`);

    const shortCommitRes = runGroupStatusDirect(['--commit=K7M2'], tempDir);
    assert.strictEqual(shortCommitRes.status, 0, `short-id prefix commit failed: ${shortCommitRes.stderr || shortCommitRes.stdout}`);
    assert.ok(shortCommitRes.stdout.includes('[TSK-K7M29A]'), 'Commit header missing [TSK-K7M29A]');
    assert.strictEqual(runGitFast(tempDir, ['status', '--porcelain']), '');

    const showShortRes = await runAcmInProcess(['task', 'show', 'K7M2', '--json'], tempDir);
    assert.strictEqual(showShortRes.status, 0, showShortRes.stderr);
    const doneShort = JSON.parse(showShortRes.stdout);
    assert.strictEqual(doneShort.code, 'TSK-K7M29A');
    assert.strictEqual(doneShort.status, 'done');
    assert.ok(doneShort.commitSha, 'TSK-K7M29A commitSha missing in SQLite');
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents', 'acm', 'task', 'task-completed.md')), 'task-completed.md must not exist when markdownProjection=false');
    console.log('[PASS] Short-ID atomic commit (--commit=K7M2) and SQLite DB archival verified.');

    // 4-7. Uninstall --force verification (backup archive details covered in backup-restore.test.cjs)
    console.log('[Stage 5] uninstall --force rollback verification');
    const uninstallRes = runCliSpawn(['uninstall', '--force', '--no-backup'], tempDir);
    assert.strictEqual(uninstallRes.status, 0, `uninstall failed: ${uninstallRes.stderr || uninstallRes.stdout}`);
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents')), '.agents directory was not removed');
    assert.ok(!fs.existsSync(path.join(tempDir, 'scripts')), 'empty scripts directory was not removed');
    assert.ok(!fs.existsSync(path.join(tempDir, 'AGENTS.md')), 'AGENTS.md was not removed');
    const pkgAfterUninstall = JSON.parse(fs.readFileSync(path.join(tempDir, 'package.json'), 'utf-8'));
    assert.strictEqual(pkgAfterUninstall.scripts && pkgAfterUninstall.scripts['acm:commit'], undefined, 'acm:commit script was not removed');
    console.log('[PASS] Uninstall --force rollback verified.');

    // 4-8. npm postinstall auto-initialization and 4 safety guards
    console.log('[Stage 6] npm postinstall hook and safety guards verification');
    const { runPostInstall } = require('../scripts/acm/install-template.cjs');

    const selfGuardRes = await runPostInstall({ INIT_CWD: ROOT_DIR });
    assert.strictEqual(selfGuardRes.skipped, true, 'Self-repo postinstall guard failed');

    const execGuardRes = await runPostInstall({
      CI: '',
      GITHUB_ACTIONS: '',
      INIT_CWD: tempDir,
      npm_command: 'exec',
    });
    assert.strictEqual(execGuardRes.skipped, true, 'npx exec guard failed');
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents')), 'postinstall ran under npm_command=exec');

    const ciGuardRes = await runPostInstall({
      CI: 'true',
      INIT_CWD: tempDir,
      npm_command: 'install',
    });
    assert.strictEqual(ciGuardRes.skipped, true, 'CI=true guard failed');
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents')), 'postinstall ran under CI=true');

    const npmCiGuardRes = await runPostInstall({
      CI: '',
      GITHUB_ACTIONS: '',
      INIT_CWD: tempDir,
      npm_command: 'ci',
    });
    assert.strictEqual(npmCiGuardRes.skipped, true, 'npm ci guard failed');
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents')), 'postinstall ran under npm_command=ci');

    const beforePostinstallPkg = fs.readFileSync(path.join(tempDir, 'package.json'), 'utf-8');
    const postInstallRes = spawnSync(
      process.execPath,
      [path.join(ROOT_DIR, 'scripts', 'acm', 'install-template.cjs'), '--postinstall'],
      {
        cwd: ROOT_DIR,
        env: {
          ...process.env,
          CI: '',
          GITHUB_ACTIONS: '',
          INIT_CWD: tempDir,
          npm_command: 'install',
          npm_config_global: '',
          ACM_SKIP_POSTINSTALL: '',
          ACM_LANG: '',
        },
        encoding: 'utf-8',
      }
    );
    assert.strictEqual(postInstallRes.status, 0, `postinstall failed: ${postInstallRes.stderr || postInstallRes.stdout}`);
    assert.ok(fs.existsSync(path.join(tempDir, '.agents', 'acm', 'local', 'memory.db')), 'postinstall missing memory.db');
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents', 'acm', 'task', 'task.md')), 'Default postinstall should not create task.md');
    const postCfg = JSON.parse(fs.readFileSync(path.join(tempDir, '.agents', 'acm', 'config.json'), 'utf-8'));
    assert.strictEqual(postCfg.storage.provider, 'sqlite');
    assert.strictEqual(postCfg.storage.markdownProjection, false);
    assert.ok(fs.existsSync(path.join(tempDir, '.agents', 'acm', 'ACM_GOVERNANCE.md')), 'postinstall missing ACM_GOVERNANCE.md');
    assert.ok(fs.existsSync(path.join(tempDir, 'AGENTS.md')), 'postinstall missing AGENTS.md');
    assert.ok(
      fs.readFileSync(path.join(tempDir, 'AGENTS.md'), 'utf-8').includes('[Activation Guard]'),
      'Default postinstall should initialize English AGENTS.md'
    );
    const afterPostinstallPkg = fs.readFileSync(path.join(tempDir, 'package.json'), 'utf-8');
    assert.strictEqual(afterPostinstallPkg, beforePostinstallPkg, 'postinstall mutated host package.json');

    const alreadyInstalledRes = await runPostInstall({
      CI: '',
      GITHUB_ACTIONS: '',
      INIT_CWD: tempDir,
      npm_command: 'install',
    });
    assert.strictEqual(alreadyInstalledRes.skipped, true, 'Already-installed guard failed');
    console.log('[PASS] postinstall guards, English default init, and host package.json protection verified.');

    // 4-10. Custom rule file rollback (.acm-meta.json) and shared/directory matching commits
    console.log('[Stage 8] Custom rule rollback and shared/root-isolated task commit verification');
    const customDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-custom-rule-'));
    try {
      initGitRepoFast(customDir);

      fs.mkdirSync(path.join(customDir, '.github'), { recursive: true });
      fs.mkdirSync(path.join(customDir, 'nested'), { recursive: true });
      fs.writeFileSync(path.join(customDir, 'AGENTS.md'), '# Root Agents\n');
      fs.writeFileSync(path.join(customDir, 'nested', 'AGENTS.md'), '# Nested Agents\n');
      fs.writeFileSync(path.join(customDir, 'package.json'), JSON.stringify({ name: 'custom-app', version: '1.0.0' }, null, 2));
      fs.writeFileSync(path.join(customDir, '.gitignore'), 'node_modules/\n\ndist/\n');
      fs.writeFileSync(path.join(customDir, '.github', 'copilot-instructions.md'), '# Existing Copilot Rule\n');
      runGitFast(customDir, ['add', '.']);
      runGitFast(customDir, ['commit', '-q', '-m', 'chore: init']);

      const customInitRes = await runAcmInProcess(
        ['init', '--force', '--non-interactive', '--rule-file=.github/copilot-instructions.md,AGENTS.md'],
        customDir
      );
      assert.strictEqual(customInitRes.status, 0, `Custom rule init failed: ${customInitRes.stderr || customInitRes.stdout}`);
      const metaPath = path.join(customDir, '.agents', 'acm', 'meta.json');
      assert.ok(fs.existsSync(metaPath), '.agents/acm/meta.json missing');

      const injectedCopilot = fs.readFileSync(path.join(customDir, '.github', 'copilot-instructions.md'), 'utf-8');
      assert.ok(injectedCopilot.includes('ACM_GOVERNANCE_START'), 'Governance block missing in custom rule file');

      const customUninstallRes = await runAcmInProcess(['uninstall', '--force', '--no-backup'], customDir);
      assert.strictEqual(customUninstallRes.status, 0, `Custom rule uninstall failed: ${customUninstallRes.stderr || customUninstallRes.stdout}`);
      const restoredCopilot = fs.readFileSync(path.join(customDir, '.github', 'copilot-instructions.md'), 'utf-8');
      assert.ok(!restoredCopilot.includes('ACM_GOVERNANCE_START'), 'Governance block remained after custom uninstall');
      assert.ok(restoredCopilot.includes('# Existing Copilot Rule'), 'User content damaged in custom rule file');
      const restoredGitignore = fs.readFileSync(path.join(customDir, '.gitignore'), 'utf-8').replace(/\r\n/g, '\n');
      assert.strictEqual(restoredGitignore, 'node_modules/\n\ndist/\n', 'Existing .gitignore blank line structure damaged');

      const customMdInitRes = await runAcmInProcess(
        ['init', '--force', '--non-interactive', '--markdown-projection'],
        customDir
      );
      assert.strictEqual(customMdInitRes.status, 0, customMdInitRes.stderr || customMdInitRes.stdout);
      fs.writeFileSync(path.join(customDir, 'AGENTS.md'), '# Root Agents Updated\n');
      fs.writeFileSync(path.join(customDir, 'nested', 'AGENTS.md'), '# Nested Agents Updated\n');
      fs.writeFileSync(path.join(customDir, 'shared.txt'), 'v1\n');
      runGitFast(customDir, ['add', 'nested/AGENTS.md']);

      const taskPath = path.join(customDir, '.agents', 'acm', 'task', 'task.md');
      const baseTaskMd = fs.readFileSync(taskPath, 'utf-8');
      const dualTaskMd = baseTaskMd.replace(
        '(No active tasks)',
        [
          '- [Ready] **TSK-1. Root and shared file updates**',
          '  - **Purpose**: Verify root AGENTS.md isolation and shared.txt tracking with TSK-2',
          '  - **Results**:',
          '    - `AGENTS.md`, `shared.txt`: updated contents',
          '  - **Targets**: `AGENTS.md`, `shared.txt`, `scripts`, `.gitignore`, `package.json`',
          '- [Ready] **TSK-2. Shared trailing task archive verification**',
          '  - **Purpose**: Verify auto-archive of a trailing task sharing shared.txt with TSK-1',
          '  - **Results**:',
          '    - `shared.txt`: verified shared link',
          '  - **Targets**: `shared.txt`',
        ].join('\n')
      );
      fs.writeFileSync(taskPath, dualTaskMd, 'utf-8');

      const dualCommitRes = runGroupStatusDirect(['--all'], customDir);
      assert.strictEqual(dualCommitRes.status, 0, `Dual/shared task commit failed: ${dualCommitRes.stderr || dualCommitRes.stdout}`);

      const afterDualStatus = runGitFast(customDir, ['status', '--porcelain']);
      assert.ok(afterDualStatus.includes('nested/AGENTS.md'), 'nested/AGENTS.md was wrongly matched by root AGENTS.md');

      const dualHeadSha = runGitFast(customDir, ['rev-parse', '--short', 'HEAD']);
      const showDualTsk1 = await runAcmInProcess(['task', 'show', 'TSK-1', '--json'], customDir);
      assert.strictEqual(showDualTsk1.status, 0, showDualTsk1.stderr);
      const dualDoneTsk1 = JSON.parse(showDualTsk1.stdout);
      assert.strictEqual(dualDoneTsk1.status, 'done', 'TSK-1 status should be done in SQLite');
      assert.strictEqual(dualDoneTsk1.commitSha, dualHeadSha, 'TSK-1 commitSha mismatch in SQLite');
      assert.ok(dualDoneTsk1.completedAt, 'TSK-1 completedAt missing in SQLite');

      const afterDualTaskMd = fs.readFileSync(taskPath, 'utf-8');
      assert.ok(afterDualTaskMd.includes('(No active tasks)'), 'Projected task.md did not clear active tasks');
      assert.ok(afterDualTaskMd.includes('Latest Done: `TSK-'), 'Projected task.md Latest Done meta not updated');

      const afterDualCompleted = fs.readFileSync(path.join(customDir, '.agents', 'acm', 'task', 'task-completed.md'), 'utf-8');
      assert.ok(afterDualCompleted.includes('**TSK-1.'), 'TSK-1 archive missing');
      assert.ok(afterDualCompleted.includes('**TSK-2.'), 'Shared trailing task TSK-2 archive missing');
      assert.ok(afterDualCompleted.includes(`(Commit: \`${dualHeadSha}\`)`), 'Projected task-completed.md commit SHA missing');
      console.log('[PASS] Custom rule rollback, .gitignore preservation, root isolation, and shared task archive verified.');
    } finally {
      fs.rmSync(customDir, { recursive: true, force: true });
    }

    console.log('=== All integrity and Git E2E tests passed (0 errors) ===\n');
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
      console.log(`[Cleanup] Removed temporary Git test directory: ${tempDir}`);
    } catch (_) {}
  }
}

runTests().catch((err) => {
  console.error('[TEST FAILED]', err);
  process.exit(1);
});
