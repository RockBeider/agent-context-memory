/**
 * tests/e2e-git-lifecycle.test.cjs
 *
 * E2E verification suite for:
 * - Regression guards (C1 temp-index rm --cached, L1 .gitignore preservation)
 * - Korean (--lang=ko) i18n setup, drift-free uninstall, and postinstall ACM_LANG=ko
 * - group-status non-interactive CLI & self-repo hooks.json nested execution
 * - Parent .git monorepo subfolder installation, commit, smart-pull, and audit-push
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
  runGroupStatusDirect,
  runAcmInProcess,
} = require('./helpers/test-env.cjs');
const { install: runInstallApi, runPostInstall } = require('../scripts/acm/install-template.cjs');

console.log('=== Starting ACM Git Lifecycle, Regression, i18n & Monorepo E2E Tests ===');

async function runTests() {
  // 1. Regression suite (C1 temp-index rm --cached, L1 .gitignore preservation)
  console.log('[Stage 9] Regression verification (C1, L1)');

  const regDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-reg-c1-'));
  try {
    initGitRepoFast(regDir);
    fs.mkdirSync(path.join(regDir, 'rules'), { recursive: true });
    fs.mkdirSync(path.join(regDir, '.agents', 'task'), { recursive: true });
    fs.writeFileSync(path.join(regDir, '.gitignore'), '.agents/\n');
    fs.writeFileSync(path.join(regDir, 'rules', 'MEM.md'), 'v1\n');
    fs.writeFileSync(path.join(regDir, '.agents', 'task', 'task.md'), '# Task\n');
    fs.writeFileSync(path.join(regDir, '.agents', 'task', 'task-completed.md'), '# Comp\n\n---\n(No completed tasks archived yet)\n');
    runGitFast(regDir, ['add', '-f', '.']);
    runGitFast(regDir, ['commit', '-q', '-m', 'chore: init']);

    const l1Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-reg-l1-'));
    try {
      initGitRepoFast(l1Dir);
      fs.writeFileSync(path.join(l1Dir, '.gitignore'), '.agents/\n');
      const l1Init = await runAcmInProcess(['init', '--force', '--non-interactive'], l1Dir);
      assert.strictEqual(l1Init.status, 0, 'L1 init failed');
      const l1Un = await runAcmInProcess(['uninstall', '--force', '--no-backup'], l1Dir);
      assert.strictEqual(l1Un.status, 0, 'L1 uninstall failed');
      assert.ok(fs.existsSync(path.join(l1Dir, '.gitignore')), 'L1 existing user .gitignore deleted unexpectedly');
    } finally {
      fs.rmSync(l1Dir, { recursive: true, force: true });
    }

    fs.writeFileSync(path.join(regDir, '.gitignore'), '/.agents/task/\n');
    runGitFast(regDir, ['rm', '-r', '--cached', '.agents/task']);
    runGitFast(regDir, ['mv', 'rules/MEM.md', '.agents/MEM.md']);
    fs.writeFileSync(path.join(regDir, '.agents', 'MEM.md'), 'v2\n');
    fs.mkdirSync(path.join(regDir, '.agents', 'rules'), { recursive: true });
    fs.writeFileSync(path.join(regDir, '.agents', 'rules', '60.md'), 'rule\n');

    fs.writeFileSync(
      path.join(regDir, '.agents', 'task', 'task.md'),
      [
        '# Task Master',
        '- **ID Rule**: (Latest Done: `None`, Active: `TSK-1, TSK-2`, Next: `TSK-3`)',
        '## 1. Active Tasks',
        '- [Ready] **TSK-1. Commit RM and untracked files**',
        '  - **Purpose**: Verify RM and new file commit',
        '  - **Results**:',
        '    - `.agents/MEM.md`: moved and modified',
        '  - **Targets**: `.agents/MEM.md`, `.agents/rules/`',
        '- [Ready] **TSK-2. Commit task untracking and gitignore**',
        '  - **Purpose**: Verify git rm --cached isolated commit',
        '  - **Results**:',
        '    - `.gitignore`: root anchoring',
        '  - **Targets**: `.gitignore`, `.agents/task/task.md`, `.agents/task/task-completed.md`',
      ].join('\n'),
      'utf-8'
    );

    const regCommitRes = runGroupStatusDirect(['--all'], regDir);
    assert.strictEqual(regCommitRes.status, 0, `C1 commit failed: ${regCommitRes.stderr || regCommitRes.stdout}`);

    const regPostStatus = runGitFast(regDir, ['status', '--porcelain=v1', '-uall']);
    assert.strictEqual(regPostStatus, '', `C1 working tree not clean:\n${regPostStatus}`);
    const trackedTaskFiles = runGitFast(regDir, ['ls-files', '.agents/task']);
    assert.strictEqual(trackedTaskFiles, '', 'C1 .agents/task/ re-tracked into Git');
    assert.ok(fs.existsSync(path.join(regDir, '.agents', 'task', 'task.md')), 'C1 local task.md deleted');
  } finally {
    fs.rmSync(regDir, { recursive: true, force: true });
  }
  console.log('[PASS] Regression checks (C1, L1) passed.');

  // 2. Korean (--lang=ko) setup -> drift-free uninstall -> postinstall ACM_LANG=ko
  console.log('[Stage 10] i18n --lang=ko lifecycle and postinstall ACM_LANG=ko');
  const koDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-ko-e2e-'));
  try {
    initGitRepoFast(koDir);
    fs.writeFileSync(path.join(koDir, 'package.json'), JSON.stringify({ name: 'ko-app', version: '1.0.0', scripts: {} }, null, 2));
    fs.writeFileSync(path.join(koDir, 'README.md'), '# Korean E2E\n');

    const koInitRes = await runAcmInProcess(['init', '--lang=ko', '--force', '--non-interactive'], koDir);
    assert.strictEqual(koInitRes.status, 0, `Korean init failed: ${koInitRes.stderr || koInitRes.stdout}`);
    assert.ok(!fs.existsSync(path.join(koDir, 'locales')), 'locales/ directory leaked into Korean host project');

    const koMeta = JSON.parse(fs.readFileSync(path.join(koDir, '.agents', 'acm', 'meta.json'), 'utf-8'));
    assert.strictEqual(koMeta.language, 'ko', 'meta.json did not persist language=ko');

    const koCfg = JSON.parse(fs.readFileSync(path.join(koDir, '.agents', 'acm', 'config.json'), 'utf-8'));
    assert.strictEqual(koCfg.storage.provider, 'sqlite');
    assert.strictEqual(koCfg.storage.markdownProjection, false);
    assert.ok(fs.existsSync(path.join(koDir, '.agents', 'acm', 'local', 'memory.db')), 'Korean sqlite DB missing');
    assert.ok(!fs.existsSync(path.join(koDir, '.agents', 'acm', 'task', 'task.md')), 'Korean default sqlite init should not create task.md');

    const koAgents = fs.readFileSync(path.join(koDir, 'AGENTS.md'), 'utf-8');
    assert.ok(koAgents.includes('[활성화 가드]'), 'Korean AGENTS.md Activation Guard missing');
    assert.ok(koAgents.includes('.agents/acm/ACM_GOVERNANCE.md'), 'Korean AGENTS.md pointer missing');
    const koGov = fs.readFileSync(path.join(koDir, '.agents', 'acm', 'ACM_GOVERNANCE.md'), 'utf-8');
    assert.ok(koGov.includes('[3계층 메모리 & 불변 ID]'), 'Korean ACM_GOVERNANCE.md composed block not injected');

    // Uninstall without --lang flag: must auto-detect ko from .agents/acm/meta.json and cleanly remove Korean AGENTS.md (EXACT_MATCH)
    const koUninstallRes = await runAcmInProcess(['uninstall', '--force', '--no-backup'], koDir);
    assert.strictEqual(koUninstallRes.status, 0, `Korean uninstall failed: ${koUninstallRes.stderr || koUninstallRes.stdout}`);
    assert.ok(koUninstallRes.stdout.includes('제거 및 롤백이 완료되었습니다'), 'Korean uninstall output missing');
    assert.ok(!fs.existsSync(path.join(koDir, 'AGENTS.md')), 'Korean AGENTS.md should be cleanly removed via EXACT_MATCH drift check');

    // Verify postinstall respects ACM_LANG=ko (pure sqlite default + opt-in --markdown-projection check)
    const koPostRes = await runPostInstall({
      CI: '',
      GITHUB_ACTIONS: '',
      INIT_CWD: koDir,
      npm_command: 'install',
      npm_config_global: '',
      ACM_SKIP_POSTINSTALL: '',
      ACM_LANG: 'ko',
    });
    assert.strictEqual(koPostRes.skipped, false, 'Korean postinstall failed');
    assert.ok(
      fs.readFileSync(path.join(koDir, 'AGENTS.md'), 'utf-8').includes('[활성화 가드]'),
      'postinstall with ACM_LANG=ko did not install Korean AGENTS.md'
    );
    assert.ok(!fs.existsSync(path.join(koDir, '.agents', 'acm', 'task', 'task.md')), 'Korean postinstall should not create task.md by default');

    // Opt-in --markdown-projection with --lang=ko copies Korean task.md template
    const koOptInRes = await runAcmInProcess(
      ['init', '--lang=ko', '--force', '--non-interactive', '--markdown-projection'],
      koDir
    );
    assert.strictEqual(koOptInRes.status, 0, 'Korean opt-in markdown-projection init failed');
    assert.ok(
      fs.readFileSync(path.join(koDir, '.agents', 'acm', 'task', 'task.md'), 'utf-8').includes('(현재 진행 중인 활성 작업 없음)'),
      'Korean opt-in --markdown-projection did not copy Korean task.md'
    );
  } finally {
    fs.rmSync(koDir, { recursive: true, force: true });
  }
  console.log('[PASS] i18n EN/KO lifecycle, drift-free uninstall, and ACM_LANG=ko postinstall verified.');

  // 3. group-status non-interactive CLI & self-repo hooks.json nested execution
  console.log('[Stage 12] group-status non-interactive CLI and self-repo hooks.json nested verification');
  const hookAndStatusDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-hook-status-'));
  const emptyHookDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-hook-empty-'));
  const createdStateFiles = [];
  try {
    initGitRepoFast(hookAndStatusDir);
    fs.writeFileSync(path.join(hookAndStatusDir, 'README.md'), '# Hook Test\n', 'utf-8');
    runGitFast(hookAndStatusDir, ['add', '.']);
    runGitFast(hookAndStatusDir, ['commit', '-q', '-m', 'init']);

    await runInstallApi(hookAndStatusDir, { nonInteractive: true, noRestoreBackup: true, lang: 'en' });
    fs.writeFileSync(path.join(hookAndStatusDir, 'README.md'), '# Hook Test Dirty\n', 'utf-8');

    const gsNonInt = spawnSync(
      process.execPath,
      [path.join(hookAndStatusDir, '.agents', 'acm', 'runtime', 'group-status.cjs'), '--non-interactive'],
      { cwd: hookAndStatusDir, encoding: 'utf-8', shell: false, env: { ...process.env, ...FAST_GIT_ENV } }
    );
    assert.strictEqual(gsNonInt.status, 0, `group-status --non-interactive failed: ${gsNonInt.stderr || gsNonInt.stdout}`);

    const gsEnvNonInt = spawnSync(
      process.execPath,
      [path.join(hookAndStatusDir, '.agents', 'acm', 'runtime', 'group-status.cjs')],
      {
        cwd: hookAndStatusDir,
        env: { ...process.env, ...FAST_GIT_ENV, ACM_NON_INTERACTIVE: '1' },
        encoding: 'utf-8',
        shell: false,
      }
    );
    assert.strictEqual(gsEnvNonInt.status, 0, `group-status ACM_NON_INTERACTIVE=1 failed: ${gsEnvNonInt.stderr || gsEnvNonInt.stdout}`);

    // Self-repo hooks.json command works from nested a/b/c subdir and detects sqlite-only vs markdown mode
    assert.ok(!fs.existsSync(path.join(hookAndStatusDir, '.agents', 'hooks.json')), 'Host init must not create .agents/hooks.json');
    fs.copyFileSync(
      path.join(ROOT_DIR, '.agents', 'hooks.json'),
      path.join(hookAndStatusDir, '.agents', 'hooks.json')
    );
    fs.mkdirSync(path.join(hookAndStatusDir, '.agents', 'acm', 'scripts'), { recursive: true });
    fs.copyFileSync(
      path.join(ROOT_DIR, '.agents', 'acm', 'scripts', 'acm-token-monitor.cjs'),
      path.join(hookAndStatusDir, '.agents', 'acm', 'scripts', 'acm-token-monitor.cjs')
    );
    const hooksJson = JSON.parse(fs.readFileSync(path.join(hookAndStatusDir, '.agents', 'hooks.json'), 'utf-8'));
    const hookCmd = hooksJson['acm-token-monitor'].PreInvocation[0].command;
    const hookScriptMatch = hookCmd.match(/^node\s+-e\s+"([\s\S]+)"$/);
    assert.ok(hookScriptMatch, `Unexpected hooks.json command format: ${hookCmd}`);
    const hookInlineScript = hookScriptMatch[1].replace(/\\"/g, '"');
    const nestedDir = path.join(hookAndStatusDir, 'a', 'b', 'c');
    fs.mkdirSync(nestedDir, { recursive: true });

    const sqliteTranscript = path.join(hookAndStatusDir, 'transcript-sqlite.jsonl');
    fs.writeFileSync(sqliteTranscript, Buffer.alloc(600 * 1024, 'a'));
    const crypto = require('crypto');
    createdStateFiles.push(
      path.join(os.tmpdir(), `acm_token_monitor_${crypto.createHash('md5').update(sqliteTranscript).digest('hex').slice(0, 12)}.json`)
    );

    // First run verifies actual shell: true command invocation from hooks.json
    const hookSqliteRes = spawnSync(hookCmd, {
      cwd: nestedDir,
      input: JSON.stringify({ transcriptPath: sqliteTranscript }),
      encoding: 'utf-8',
      shell: true,
    });
    assert.strictEqual(hookSqliteRes.status, 0, `hooks.json command failed in nested dir: ${hookSqliteRes.stderr}`);
    const hookSqliteOut = JSON.parse(hookSqliteRes.stdout.trim());
    assert.ok(
      hookSqliteOut.injectSteps &&
        hookSqliteOut.injectSteps[0].ephemeralMessage.includes('acm_task_upsert') &&
        !hookSqliteOut.injectSteps[0].ephemeralMessage.includes('updating task.md'),
      `Expected sqlite-only hook message, got: ${hookSqliteRes.stdout}`
    );

    // Switch to ko + markdown mode and verify markdown alert branch without spawning cmd.exe
    fs.writeFileSync(
      path.join(hookAndStatusDir, '.agents', 'acm', 'config.json'),
      JSON.stringify({ version: 1, language: 'ko', storage: { provider: 'markdown', markdownProjection: false } }),
      'utf-8'
    );
    const mdTranscript = path.join(hookAndStatusDir, 'transcript-md.jsonl');
    fs.writeFileSync(mdTranscript, Buffer.alloc(600 * 1024, 'b'));
    createdStateFiles.push(
      path.join(os.tmpdir(), `acm_token_monitor_${crypto.createHash('md5').update(mdTranscript).digest('hex').slice(0, 12)}.json`)
    );
    const hookMdRes = spawnSync(process.execPath, ['-e', hookInlineScript], {
      cwd: nestedDir,
      input: JSON.stringify({ transcriptPath: mdTranscript }),
      encoding: 'utf-8',
      shell: false,
    });
    assert.strictEqual(hookMdRes.status, 0, `hooks.json markdown command failed: ${hookMdRes.stderr}`);
    const hookMdOut = JSON.parse(hookMdRes.stdout.trim());
    assert.ok(
      hookMdOut.injectSteps && hookMdOut.injectSteps[0].ephemeralMessage.includes('/태스크(task.md)'),
      `Expected Korean markdown hook message, got: ${hookMdRes.stdout}`
    );

    // Running hooks.json command in directory without ACM must exit 0 with valid JSON ({})
    const hookEmptyRes = spawnSync(process.execPath, ['-e', hookInlineScript], {
      cwd: emptyHookDir,
      input: JSON.stringify({}),
      encoding: 'utf-8',
      shell: false,
    });
    assert.strictEqual(hookEmptyRes.status, 0, `hooks.json empty fallback failed: ${hookEmptyRes.stderr}`);
    assert.doesNotThrow(() => JSON.parse(hookEmptyRes.stdout.trim()), 'hooks.json fallback must emit valid JSON');
  } finally {
    for (const sf of createdStateFiles) {
      try {
        if (fs.existsSync(sf)) fs.unlinkSync(sf);
      } catch (_) {}
    }
    fs.rmSync(hookAndStatusDir, { recursive: true, force: true });
    fs.rmSync(emptyHookDir, { recursive: true, force: true });
  }
  console.log('[PASS] group-status non-interactive and self-repo hooks.json verified.');

  // 4. Monorepo / parent .git directory support (repo/.git with ACM in repo/apps/web)
  console.log('[Stage 13] Parent .git monorepo subfolder installation, commit, smart-pull, and audit-push');
  const parentGitRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-parent-git-'));
  try {
    initGitRepoFast(parentGitRepo);
    fs.writeFileSync(path.join(parentGitRepo, 'README.md'), '# Monorepo Root\n', 'utf-8');
    runGitFast(parentGitRepo, ['add', 'README.md']);
    runGitFast(parentGitRepo, ['commit', '-q', '-m', 'chore: monorepo root init']);

    const webDir = path.join(parentGitRepo, 'apps', 'web');
    fs.mkdirSync(path.join(webDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(webDir, 'package.json'),
      JSON.stringify({ name: 'web-app', version: '1.0.0', private: true }, null, 2) + '\n',
      'utf-8'
    );

    const subInit = await runAcmInProcess(['init', '--non-interactive', '--no-restore-backup', '--lang=en'], webDir);
    assert.strictEqual(subInit.status, 0, `Subfolder init failed: ${subInit.stderr || subInit.stdout}`);
    assert.ok(!fs.existsSync(path.join(webDir, 'scripts')), 'Subfolder init must not create scripts/');
    const monorepoGitStatus = runGitFast(parentGitRepo, ['status', '--porcelain']);
    assert.ok(
      !monorepoGitStatus.includes('.agents/acm/runtime'),
      `Runtime leaked into parent git status: ${monorepoGitStatus}`
    );

    fs.writeFileSync(path.join(webDir, 'src', 'feature.js'), 'export const feature = true;\n', 'utf-8');
    const addSubTask = await runAcmInProcess(['task', 'add', '--stdin', '--json'], webDir, {
      input: JSON.stringify({
        title: 'Add web feature under parent .git',
        status: 'ready',
        purpose: 'Verify group-status handles subproject targets under parent .git.',
        results: ['`src/feature.js`: Added web feature module'],
        targets: ['src/feature.js'],
      }),
    });
    assert.strictEqual(addSubTask.status, 0, addSubTask.stderr || addSubTask.stdout);
    const subTaskCode = JSON.parse(addSubTask.stdout).task.code;

    const subCommit = spawnSync(
      process.execPath,
      [path.join(webDir, '.agents', 'acm', 'runtime', 'group-status.cjs'), '--all'],
      { cwd: webDir, encoding: 'utf-8', shell: false, env: { ...process.env, ...FAST_GIT_ENV } }
    );
    assert.strictEqual(subCommit.status, 0, `Parent .git group-status --all failed: ${subCommit.stderr || subCommit.stdout}`);
    const lastCommitFiles = runGitFast(parentGitRepo, ['log', '-1', '--name-only', '--pretty=format:']);
    assert.ok(
      lastCommitFiles.includes('apps/web/src/feature.js'),
      `Expected apps/web/src/feature.js in commit, got:\n${lastCommitFiles}`
    );

    const showSubTask = await runAcmInProcess(['task', 'show', subTaskCode, '--json'], webDir);
    assert.strictEqual(showSubTask.status, 0, showSubTask.stderr);
    const subTaskAfter = JSON.parse(showSubTask.stdout);
    assert.strictEqual(subTaskAfter.status, 'done');
    assert.ok(subTaskAfter.commitSha, 'commitSha missing for parent .git commit');

    // Verify smart-pull --resolve detects MERGE_HEAD in parent .git
    const headSha = runGitFast(parentGitRepo, ['rev-parse', 'HEAD']);
    const mergeHeadFile = path.join(parentGitRepo, '.git', 'MERGE_HEAD');
    fs.writeFileSync(mergeHeadFile, `${headSha}\n`, 'utf-8');
    try {
      const resolveRes = spawnSync(
        process.execPath,
        [path.join(webDir, '.agents', 'acm', 'runtime', 'smart-pull.cjs'), '--resolve', '--dry-run'],
        { cwd: webDir, encoding: 'utf-8', shell: false }
      );
      assert.strictEqual(resolveRes.status, 0, resolveRes.stderr || resolveRes.stdout);
      assert.ok(
        resolveRes.stdout.includes('already resolved') || resolveRes.stdout.includes('Quality Gates'),
        `smart-pull --resolve failed to detect parent .git/MERGE_HEAD: ${resolveRes.stdout}`
      );
    } finally {
      if (fs.existsSync(mergeHeadFile)) fs.unlinkSync(mergeHeadFile);
    }

    // Verify audit-push works cleanly and detects temp script under subproject
    const subAuditPass = spawnSync(
      process.execPath,
      [path.join(webDir, '.agents', 'acm', 'runtime', 'audit-push.cjs')],
      { cwd: webDir, encoding: 'utf-8', shell: false }
    );
    assert.strictEqual(subAuditPass.status, 0, `audit-push under parent .git failed: ${subAuditPass.stderr || subAuditPass.stdout}`);

    fs.mkdirSync(path.join(webDir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(webDir, 'scripts', 'temp-debug.cjs'), 'console.log("temp");\n', 'utf-8');
    runGitFast(parentGitRepo, ['add', 'apps/web/scripts/temp-debug.cjs']);
    const subAuditBlock = spawnSync(
      process.execPath,
      [path.join(webDir, '.agents', 'acm', 'runtime', 'audit-push.cjs')],
      { cwd: webDir, encoding: 'utf-8', shell: false }
    );
    assert.strictEqual(subAuditBlock.status, 1, 'audit-push must block staged subproject scripts/temp-*.cjs');
    runGitFast(parentGitRepo, ['reset', 'HEAD', '--', 'apps/web/scripts/temp-debug.cjs']);
    fs.rmSync(path.join(webDir, 'scripts'), { recursive: true, force: true });
    console.log('[PASS] Parent .git monorepo subfolder installation, commit, smart-pull, and audit-push verified.');
  } finally {
    fs.rmSync(parentGitRepo, { recursive: true, force: true });
  }

  console.log('=== All ACM Git Lifecycle, Regression, i18n & Monorepo E2E Tests Passed ===\n');
}

runTests().catch((err) => {
  console.error('[TEST FAILED]', err);
  process.exit(1);
});
