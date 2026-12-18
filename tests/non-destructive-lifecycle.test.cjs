/**
 * tests/non-destructive-lifecycle.test.cjs
 *
 * Phase 2 regression suite verifying non-destructive install, re-install,
 * .agents/hooks.json 4-scenario handling, selective .gitignore isolation,
 * [KEEP] file protection, and inventory-based uninstall (v2 & legacy v1).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { spawnSync } = require('child_process');
const { readZipEntries } = require('../scripts/acm/backup-archive.cjs');
const { ACM_MANIFEST, isSelfAcmRepository } = require('../scripts/acm/acm-manifest.cjs');
const { runPostInstall } = require('../scripts/acm/install-template.cjs');
const {
  ROOT_DIR,
  CLI_PATH,
  runGitFast,
  initGitRepoFast,
  runCliSpawn,
  runAcmInProcess,
} = require('./helpers/test-env.cjs');

console.log('=== Starting Non-Destructive Lifecycle & Collision Protection Tests ===');

(async () => {
// ---------------------------------------------------------------------------
// 1. Coexistence with host .agents/, scripts/, hooks.json, package.json, .gitignore
// ---------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-coexist-'));
  try {
    initGitRepoFast(dir);
    fs.mkdirSync(path.join(dir, '.agents', 'rules'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.agents', 'agents'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.agents', 'skills', 'host-skill'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'scripts', 'storage'), { recursive: true });

    fs.writeFileSync(path.join(dir, '.agents', 'rules', 'host-custom.md'), '# Host Custom Rule\n', 'utf-8');
    fs.writeFileSync(path.join(dir, '.agents', 'agents', 'host-agent.md'), '# Host Agent\n', 'utf-8');
    fs.writeFileSync(path.join(dir, '.agents', 'skills', 'host-skill', 'SKILL.md'), '# Host Skill\n', 'utf-8');
    const hostHooks = {
      'host-lint-hook': {
        enabled: true,
        PreInvocation: [{ type: 'command', command: 'echo host lint' }],
      },
    };
    fs.writeFileSync(path.join(dir, '.agents', 'hooks.json'), JSON.stringify(hostHooks, null, 2) + '\n', 'utf-8');
    fs.writeFileSync(path.join(dir, 'scripts', 'build.cjs'), 'console.log("host build");\n', 'utf-8');
    fs.writeFileSync(path.join(dir, 'scripts', 'i18n.cjs'), '// host i18n\n', 'utf-8');
    fs.writeFileSync(path.join(dir, 'scripts', 'group-status.cjs'), 'throw new Error("Wrong host group-status called");\n', 'utf-8');
    fs.writeFileSync(path.join(dir, 'scripts', 'storage', 'config.cjs'), '// host custom storage config\n', 'utf-8');
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify(
        {
          name: 'host-coexist-app',
          version: '1.0.0',
          scripts: {
            build: 'node scripts/build.cjs',
            'git:status': 'echo custom host git status',
          },
        },
        null,
        2
      ) + '\n',
      'utf-8'
    );
    fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n', 'utf-8');
    runGitFast(dir, ['add', '.']);
    runGitFast(dir, ['commit', '-q', '-m', 'chore: host baseline']);

    const initRes = await runAcmInProcess(['init', '--non-interactive'], dir);
    assert.strictEqual(initRes.status, 0, `Coexist init failed: ${initRes.stderr || initRes.stdout}`);

    const untouchedHooks = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'hooks.json'), 'utf-8'));
    assert.deepStrictEqual(untouchedHooks, hostHooks, 'Host hooks.json altered on init');

    const meta = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'acm', 'meta.json'), 'utf-8'));
    assert.strictEqual(meta.schemaVersion, 3);
    assert.strictEqual(meta.hooks.createdFile, false, 'hooks.createdFile should be false');
    assert.deepStrictEqual(meta.hooks.keys, [], 'New install must not inject ACM hook keys');

    const giAfterInit = fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8');
    assert.ok(!/^\/?\.agents\/?$/m.test(giAfterInit), '.gitignore must not wholesale-ignore /.agents/');
    assert.ok(!giAfterInit.includes('/.agents/hooks.json'), '.gitignore must not ignore pre-existing hooks.json');
    assert.ok(giAfterInit.includes('/.agents/acm/'), '.gitignore missing /.agents/acm/');
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'rules', 'acm-task-memory-adr.md')), 'acm-task-memory-adr.md must not be copied outside .agents/acm/');

    // Host .agents/ custom rule file remains tracked/unignored by Git
    fs.writeFileSync(path.join(dir, '.agents', 'rules', 'host-custom.md'), '# Host Custom Rule v2\n', 'utf-8');
    const gitStatusHost = runGitFast(dir, ['status', '--porcelain']);
    assert.ok(gitStatusHost.includes('.agents/rules/host-custom.md'), 'Host .agents/ file was wrongly gitignored');
    fs.writeFileSync(path.join(dir, '.agents', 'rules', 'host-custom.md'), '# Host Custom Rule\n', 'utf-8');

    // Force re-install must also preserve host assets & hooks untouched
    const forceRes = await runAcmInProcess(['init', '--force', '--non-interactive'], dir);
    assert.strictEqual(forceRes.status, 0, `Coexist force init failed: ${forceRes.stderr || forceRes.stdout}`);
    const metaAfterForce = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'acm', 'meta.json'), 'utf-8'));
    assert.strictEqual(metaAfterForce.hooks.createdFile, false, 'hooks.createdFile changed to true after --force');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'scripts', 'i18n.cjs'), 'utf-8'), '// host i18n\n');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'scripts', 'storage', 'config.cjs'), 'utf-8'), '// host custom storage config\n');

    // CLI status must route to .agents/acm/runtime/group-status.cjs, not host scripts/group-status.cjs
    const hostStatusRes = runCliSpawn(['status', '--compact'], dir);
    assert.strictEqual(hostStatusRes.status, 0, `CLI picked wrong host script: ${hostStatusRes.stderr || hostStatusRes.stdout}`);

    // Uninstall must preserve 100% of host assets while creating .acm-backup-*
    const unRes = await runAcmInProcess(['uninstall', '--force'], dir);
    assert.strictEqual(unRes.status, 0, `Coexist uninstall failed: ${unRes.stderr || unRes.stdout}`);

    const backupZip = fs.readdirSync(dir).find((f) => f.startsWith('.acm-backup-') && f.endsWith('.zip'));
    assert.ok(backupZip, 'Root .acm-backup-*.zip archive missing');
    const zipEntries = readZipEntries(fs.readFileSync(path.join(dir, backupZip)));
    assert.ok(zipEntries.some((e) => e.name === '.agents/acm/ACM_GOVERNANCE.md'));

    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'acm')), '.agents/acm should be deleted');
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'rules', 'acm-task-memory-adr.md')));
    assert.ok(!fs.existsSync(path.join(dir, 'scripts', 'acm')), 'scripts/acm should be deleted');

    assert.strictEqual(fs.readFileSync(path.join(dir, '.agents', 'rules', 'host-custom.md'), 'utf-8'), '# Host Custom Rule\n');
    assert.strictEqual(fs.readFileSync(path.join(dir, '.agents', 'agents', 'host-agent.md'), 'utf-8'), '# Host Agent\n');
    assert.strictEqual(fs.readFileSync(path.join(dir, '.agents', 'skills', 'host-skill', 'SKILL.md'), 'utf-8'), '# Host Skill\n');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'scripts', 'build.cjs'), 'utf-8'), 'console.log("host build");\n');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'scripts', 'i18n.cjs'), 'utf-8'), '// host i18n\n');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'scripts', 'storage', 'config.cjs'), 'utf-8'), '// host custom storage config\n');

    const restoredHooks = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'hooks.json'), 'utf-8'));
    assert.deepStrictEqual(restoredHooks, hostHooks, 'Host hooks.json not restored cleanly');

    const restoredPkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8'));
    assert.strictEqual(restoredPkg.scripts.build, 'node scripts/build.cjs');
    assert.strictEqual(restoredPkg.scripts['git:status'], 'echo custom host git status');
    assert.strictEqual(restoredPkg.scripts['acm'], undefined);
    assert.strictEqual(restoredPkg.scripts['acm:mcp'], undefined);
    assert.strictEqual(restoredPkg.scripts['acm:commit'], undefined);

    const restoredGi = fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8').replace(/\r\n/g, '\n');
    assert.strictEqual(restoredGi, 'node_modules/\n', '.gitignore did not revert cleanly');
    console.log('[PASS] 1. Host .agents/, scripts/, hooks.json, package.json, and .gitignore coexistence verified.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 2. Pre-existing empty {} .agents/hooks.json preservation
// ---------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-emptyhooks-'));
  try {
    initGitRepoFast(dir);
    fs.mkdirSync(path.join(dir, '.agents'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.agents', 'hooks.json'), '{}\n', 'utf-8');

    assert.strictEqual((await runAcmInProcess(['init', '--non-interactive'], dir)).status, 0);
    const preservedEmpty = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'hooks.json'), 'utf-8'));
    assert.deepStrictEqual(preservedEmpty, {}, 'Empty {} host hooks.json must stay untouched on init');
    const meta = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'acm', 'meta.json'), 'utf-8'));
    assert.strictEqual(meta.hooks.createdFile, false, 'Empty {} host hooks.json must record createdFile=false');
    assert.ok(!fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8').includes('/.agents/hooks.json'));

    assert.strictEqual((await runAcmInProcess(['uninstall', '--force', '--no-backup'], dir)).status, 0);
    assert.ok(fs.existsSync(path.join(dir, '.agents', 'hooks.json')), 'Pre-existing empty hooks.json must NOT be deleted');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'hooks.json'), 'utf-8')), {});
    console.log('[PASS] 2. Pre-existing empty {} .agents/hooks.json preservation verified.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 3. Malformed JSON / JSONC .agents/hooks.json protection
// ---------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-badhooks-'));
  try {
    fs.mkdirSync(path.join(dir, '.agents'), { recursive: true });
    const rawBadHooks = '// JSONC comment\n{\n  "host": true,\n}\n';
    const hooksPath = path.join(dir, '.agents', 'hooks.json');
    fs.writeFileSync(hooksPath, rawBadHooks, 'utf-8');

    const safeRes = await runAcmInProcess(['init', '--non-interactive'], dir);
    assert.strictEqual(safeRes.status, 0, safeRes.stderr);
    assert.strictEqual(fs.readFileSync(hooksPath, 'utf-8'), rawBadHooks, 'Safe init mutated malformed hooks.json');

    const forceRes = await runAcmInProcess(['init', '--force', '--non-interactive'], dir);
    assert.strictEqual(forceRes.status, 0, forceRes.stderr);
    assert.strictEqual(fs.readFileSync(hooksPath, 'utf-8'), rawBadHooks, 'Force init mutated malformed hooks.json');

    const unRes = await runAcmInProcess(['uninstall', '--force', '--no-backup'], dir);
    assert.strictEqual(unRes.status, 0, unRes.stderr);
    assert.strictEqual(fs.readFileSync(hooksPath, 'utf-8'), rawBadHooks, 'Uninstall mutated or deleted malformed hooks.json');
    console.log('[PASS] 3. Malformed JSON / JSONC .agents/hooks.json protection verified.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 4. [KEEP] pre-existing file protection & safe re-install idempotency
// ---------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-keep-'));
  try {
    fs.mkdirSync(path.join(dir, '.agents', 'rules'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.agents', 'acm', 'task'), { recursive: true });

    const preRule = '# Host Custom Rule Override\n';
    const preGov = '# Host Custom Governance\n';
    const preTask = '# Host Pre-existing Task Notes\n';
    fs.writeFileSync(path.join(dir, '.agents', 'rules', 'acm-task-memory-adr.md'), preRule, 'utf-8');
    fs.writeFileSync(path.join(dir, '.agents', 'acm', 'ACM_GOVERNANCE.md'), preGov, 'utf-8');
    fs.writeFileSync(path.join(dir, '.agents', 'acm', 'task', 'task.md'), preTask, 'utf-8');

    // Safe mode run #1 (--storage=markdown so template task/memory files participate in tracking)
    assert.strictEqual((await runAcmInProcess(['init', '--non-interactive', '--storage=markdown'], dir)).status, 0);
    const meta1 = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'acm', 'meta.json'), 'utf-8'));
    assert.ok(meta1.skippedExistingFiles.includes('.agents/acm/ACM_GOVERNANCE.md'));
    assert.ok(meta1.skippedExistingFiles.includes('.agents/acm/task/task.md'));
    assert.ok(!meta1.installedFiles.includes('.agents/acm/task/task.md'));
    assert.ok(meta1.installedFiles.includes('.agents/acm/task/task-completed.md'));

    // Safe mode run #2 (must NOT demote ACM-installed files into skippedExistingFiles)
    assert.strictEqual((await runAcmInProcess(['init', '--non-interactive', '--storage=markdown'], dir)).status, 0);
    const meta2 = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'acm', 'meta.json'), 'utf-8'));
    assert.ok(meta2.installedFiles.includes('.agents/acm/task/task-completed.md'), 'Safe re-install lost installedFiles tracking');
    assert.ok(!meta2.skippedExistingFiles.includes('.agents/acm/task/task-completed.md'));
    assert.ok(meta2.skippedExistingFiles.includes('.agents/acm/task/task.md'));

    // Uninstall must preserve the 3 [KEEP] files and remove ACM-installed ones
    assert.strictEqual((await runAcmInProcess(['uninstall', '--force', '--no-backup'], dir)).status, 0);
    assert.strictEqual(fs.readFileSync(path.join(dir, '.agents', 'rules', 'acm-task-memory-adr.md'), 'utf-8'), preRule);
    assert.strictEqual(fs.readFileSync(path.join(dir, '.agents', 'acm', 'ACM_GOVERNANCE.md'), 'utf-8'), preGov);
    assert.strictEqual(fs.readFileSync(path.join(dir, '.agents', 'acm', 'task', 'task.md'), 'utf-8'), preTask);
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'acm', 'task', 'task-completed.md')), 'ACM-installed file was not removed');
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'acm', 'config.json')), 'ACM config.json should be removed');
    console.log('[PASS] 4. [KEEP] protected file preservation & safe re-install idempotency verified.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 5. Clean project .agents/acm/ single isolation, 2-line .gitignore & full cleanup
// ---------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-clean-'));
  try {
    initGitRepoFast(dir);
    assert.strictEqual((await runAcmInProcess(['init', '--non-interactive'], dir)).status, 0);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'acm', 'meta.json'), 'utf-8'));
    assert.strictEqual(meta.hooks.createdFile, false);
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'hooks.json')), 'Clean init must not create .agents/hooks.json');
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'rules')), 'Clean init must not create .agents/rules');
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'agents')), 'Clean init must not create .agents/agents');
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'skills')), 'Clean init must not create .agents/skills');
    const gi = fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8');
    assert.ok(gi.includes('/.agents/acm/') && gi.includes('/.acm-backup-*'));
    assert.ok(!gi.includes('/.agents/hooks.json'));

    assert.strictEqual((await runAcmInProcess(['uninstall', '--force'], dir)).status, 0);
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('.acm-backup-') && f.endsWith('.zip')));
    assert.ok(!fs.existsSync(path.join(dir, '.agents')), 'Empty .agents directory remained');
    assert.ok(!fs.existsSync(path.join(dir, 'scripts')), 'Empty scripts directory remained');
    assert.ok(!fs.existsSync(path.join(dir, '.gitignore')), 'ACM-created .gitignore remained');
    console.log('[PASS] 5. Clean project .agents/acm/ single isolation & full cleanup verified.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 6. Legacy v1 installation non-destructive uninstall
// ---------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-legacy-'));
  try {
    fs.mkdirSync(path.join(dir, '.agents', 'task'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.agents', 'memory', 'patterns'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.agents', 'local'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.agents', 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.agents', 'rules'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.agents', 'agents'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.agents', 'skills', 'git-workflow'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'scripts', 'storage'), { recursive: true });

    fs.writeFileSync(path.join(dir, '.agents', '.acm-meta.json'), JSON.stringify({ language: 'en', ruleFiles: ['AGENTS.md'] }), 'utf-8');
    fs.writeFileSync(path.join(dir, '.agents', 'MEMORY_GOVERNANCE.md'), '# Legacy Gov\n', 'utf-8');
    fs.writeFileSync(path.join(dir, '.agents', 'config.json'), JSON.stringify({ version: 1 }), 'utf-8');
    fs.writeFileSync(path.join(dir, '.agents', 'task', 'task.md'), '# Legacy Task\n', 'utf-8');
    fs.writeFileSync(path.join(dir, '.agents', 'memory', 'patterns-index.md'), '# Legacy Patterns\n', 'utf-8');
    fs.writeFileSync(path.join(dir, '.agents', 'local', 'memory.db'), 'dummy-db', 'utf-8');
    fs.writeFileSync(path.join(dir, '.agents', 'scripts', 'token-monitor.cjs'), '// legacy monitor\n', 'utf-8');
    fs.writeFileSync(path.join(dir, '.agents', 'rules', '60-task-memory-adr.md'), '# Legacy Rule\n', 'utf-8');
    fs.writeFileSync(path.join(dir, '.agents', 'agents', 'context-compactor.md'), '# Legacy Compactor\n', 'utf-8');
    fs.writeFileSync(path.join(dir, '.agents', 'agents', 'git-release-sentinel.md'), '# Legacy Sentinel\n', 'utf-8');
    fs.writeFileSync(path.join(dir, '.agents', 'skills', 'git-workflow', 'SKILL.md'), '# Legacy Skill\n', 'utf-8');

    // Host assets inside .agents/ and scripts/
    fs.writeFileSync(path.join(dir, '.agents', 'rules', 'host-team-rule.md'), '# Host Team Rule\n', 'utf-8');
    fs.writeFileSync(
      path.join(dir, '.agents', 'hooks.json'),
      JSON.stringify({ 'context-monitor': { enabled: true }, 'host-legacy-hook': { enabled: true } }, null, 2),
      'utf-8'
    );
    fs.writeFileSync(path.join(dir, 'scripts', 'acm-manifest.cjs'), '// legacy manifest\n', 'utf-8');
    fs.writeFileSync(path.join(dir, 'scripts', 'group-status.cjs'), '// legacy group-status\n', 'utf-8');
    fs.writeFileSync(path.join(dir, 'scripts', 'storage', 'config.cjs'), '// legacy config\n', 'utf-8');
    fs.writeFileSync(path.join(dir, 'scripts', 'host-deploy.cjs'), 'console.log("host deploy");\n', 'utf-8');

    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify(
        {
          name: 'legacy-v1-app',
          version: '1.0.0',
          scripts: {
            test: 'echo host test',
            'git:status': 'node scripts/group-status.cjs --dry-run',
            'git:commit': 'node scripts/group-status.cjs --all',
            'git:custom': 'echo preserve host git custom',
          },
        },
        null,
        2
      ),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(dir, '.gitignore'),
      'node_modules/\n# Agent Context Memory Ignored Entries\n/.agents/\n/.agent/\n',
      'utf-8'
    );

    const unRes = await runAcmInProcess(['uninstall', '--force'], dir);
    assert.strictEqual(unRes.status, 0, `Legacy v1 uninstall failed: ${unRes.stderr || unRes.stdout}`);

    const backupZip = fs.readdirSync(dir).find((f) => f.startsWith('.acm-backup-') && f.endsWith('.zip'));
    assert.ok(backupZip, 'Legacy uninstall did not create .acm-backup-*.zip');
    const legacyZipEntries = readZipEntries(fs.readFileSync(path.join(dir, backupZip)));
    assert.ok(legacyZipEntries.some((e) => e.name === '.agents/task/task.md'));
    assert.ok(legacyZipEntries.some((e) => e.name === '.agents/MEMORY_GOVERNANCE.md'));

    // Legacy ACM assets removed
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'task')));
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'memory')));
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'local')));
    assert.ok(!fs.existsSync(path.join(dir, '.agents', '.acm-meta.json')));
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'MEMORY_GOVERNANCE.md')));
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'rules', '60-task-memory-adr.md')));
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'skills')));
    assert.ok(!fs.existsSync(path.join(dir, 'scripts', 'acm-manifest.cjs')));
    assert.ok(!fs.existsSync(path.join(dir, 'scripts', 'storage')));

    // Host assets preserved
    assert.strictEqual(fs.readFileSync(path.join(dir, '.agents', 'rules', 'host-team-rule.md'), 'utf-8'), '# Host Team Rule\n');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'scripts', 'host-deploy.cjs'), 'utf-8'), 'console.log("host deploy");\n');
    const legacyHooksAfter = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'hooks.json'), 'utf-8'));
    assert.deepStrictEqual(legacyHooksAfter, { 'host-legacy-hook': { enabled: true } });

    const pkgAfter = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8'));
    assert.strictEqual(pkgAfter.scripts.test, 'echo host test');
    assert.strictEqual(pkgAfter.scripts['git:custom'], 'echo preserve host git custom');
    assert.strictEqual(pkgAfter.scripts['git:status'], undefined);
    assert.strictEqual(pkgAfter.scripts['git:commit'], undefined);

    const giAfter = fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8').replace(/\r\n/g, '\n');
    assert.strictEqual(giAfter, 'node_modules/\n');
    console.log('[PASS] 6. Legacy v1 non-destructive uninstall verified.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 7. CLI --non-interactive uninstall vs --force & ACM_NON_INTERACTIVE=1 init
// ---------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-noninteractive-'));
  const directDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-direct-un-'));
  const envInitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-env-init-'));
  try {
    // 7a. acm uninstall --non-interactive preserves MODIFIED rule block & creates backup, then --force removes it (실제 CLI 스모크)
    const agentsPath = path.join(dir, 'AGENTS.md');
    fs.writeFileSync(agentsPath, '# Host Rules\n\nKeep me.\n', 'utf-8');
    assert.strictEqual((await runAcmInProcess(['init', '--non-interactive'], dir)).status, 0);

    const injected = fs.readFileSync(agentsPath, 'utf-8');
    fs.writeFileSync(
      agentsPath,
      injected.replace('<!-- ACM_GOVERNANCE_END -->', '\n* Custom modified line\n<!-- ACM_GOVERNANCE_END -->'),
      'utf-8'
    );

    const nonIntUninstall = await runAcmInProcess(['uninstall', '--non-interactive'], dir);
    assert.strictEqual(nonIntUninstall.status, 0, nonIntUninstall.stderr || nonIntUninstall.stdout);
    assert.ok(
      fs.readdirSync(dir).some((f) => f.startsWith('.acm-backup-') && f.endsWith('.zip')),
      '--non-interactive uninstall should still create default .zip backup'
    );
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'acm')), '.agents/acm should be removed');
    assert.ok(!fs.existsSync(path.join(dir, 'scripts', 'acm')), 'scripts/acm should be removed');
    const afterNonIntAgents = fs.readFileSync(agentsPath, 'utf-8');
    assert.ok(afterNonIntAgents.includes('* Custom modified line'), '--non-interactive should preserve MODIFIED rule block');
    assert.ok(afterNonIntAgents.includes('# Host Rules'), 'Host rule content lost');

    const forceUninstall = await runAcmInProcess(['uninstall', '--force', '--no-backup'], dir);
    assert.strictEqual(forceUninstall.status, 0, forceUninstall.stderr || forceUninstall.stdout);
    const afterForceAgents = fs.readFileSync(agentsPath, 'utf-8');
    assert.ok(!afterForceAgents.includes('* Custom modified line'), '--force should remove MODIFIED rule block');
    assert.ok(afterForceAgents.includes('# Host Rules'), 'Host rule content should remain after --force cleanup');

    // 7b. Direct script execution: node scripts/acm/uninstall-template.cjs <dir> --non-interactive
    assert.strictEqual((await runAcmInProcess(['init', '--non-interactive'], directDir)).status, 0);
    const directRes = spawnSync(
      process.execPath,
      [path.join(ROOT_DIR, 'scripts', 'acm', 'uninstall-template.cjs'), directDir, '--non-interactive'],
      { cwd: ROOT_DIR, encoding: 'utf-8' }
    );
    assert.strictEqual(directRes.status, 0, directRes.stderr || directRes.stdout);
    assert.ok(!fs.existsSync(path.join(directDir, '.agents', 'acm')), 'Direct script --non-interactive uninstall failed');
    assert.ok(fs.readdirSync(directDir).some((f) => f.startsWith('.acm-backup-') && f.endsWith('.zip')));

    // 7c. ACM_NON_INTERACTIVE=1 env var triggers non-interactive init without flag (실제 CLI 스모크)
    const envInitRes = runCliSpawn(['init'], envInitDir, {
      env: { ACM_NON_INTERACTIVE: '1' },
    });
    assert.strictEqual(envInitRes.status, 0, envInitRes.stderr || envInitRes.stdout);
    assert.ok(fs.existsSync(path.join(envInitDir, '.agents', 'acm', 'meta.json')), 'ACM_NON_INTERACTIVE=1 init failed');
    assert.ok(fs.existsSync(path.join(envInitDir, 'AGENTS.md')), 'ACM_NON_INTERACTIVE=1 did not create AGENTS.md');

    console.log('[PASS] 7. CLI --non-interactive uninstall, direct script flag, and ACM_NON_INTERACTIVE=1 init verified.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(directDir, { recursive: true, force: true });
    fs.rmSync(envInitDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 8. Global bundle execution, interactive acm update wizard, local MCP migration & [KEEP] protection
// ---------------------------------------------------------------------------
{
  const { PassThrough } = require('stream');
  const { upgradeInstalledRuntime } = require('../scripts/acm/install-template.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-upgrade-'));
  const uninitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-uninit-'));
  try {
    const hostKeepScript = '// Host Custom check-git.cjs (must stay untouched on upgrade)\n';
    const hostPkgRaw =
      JSON.stringify({ name: 'upgrade-host-app', version: '1.0.0', scripts: { test: 'echo ok' } }, null, 2) + '\n';
    fs.writeFileSync(path.join(dir, 'package.json'), hostPkgRaw, 'utf-8');

    // Initial install -> meta.json.version equals ACM_MANIFEST.version, schemaVersion === 3, no runtime copied
    const initRes = await runAcmInProcess(['init', '--non-interactive', '--lang=ko'], dir);
    assert.strictEqual(initRes.status, 0, initRes.stderr || initRes.stdout);
    const metaPath = path.join(dir, '.agents', 'acm', 'meta.json');
    const initMeta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    assert.strictEqual(initMeta.version, ACM_MANIFEST.version, 'init did not persist package version in meta.json');
    assert.strictEqual(initMeta.schemaVersion, 3, 'init did not write schemaVersion=3');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8'), hostPkgRaw, 'init mutated host package.json');

    const dbPath = path.join(dir, '.agents', 'acm', 'local', 'memory.db');
    assert.ok(fs.statSync(dbPath).size > 0, 'memory.db should exist after init');

    // Simulate legacy v0.5-v0.6 host runtime (.agents/acm/runtime/) + legacy package.json scripts + local MCP config + [KEEP] file
    fs.mkdirSync(path.join(dir, '.agents', 'acm', 'runtime', 'viewer'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.agents', 'acm', 'runtime', 'check-git.cjs'), hostKeepScript, 'utf-8');
    const hostBundlePath = path.join(dir, '.agents', 'acm', 'runtime', 'viewer', 'ui-bundle.cjs');
    fs.writeFileSync(hostBundlePath, '// stale v0.5.0 bundle\n', 'utf-8');
    const hostMcpPath = path.join(dir, '.agents', 'acm', 'runtime', 'mcp-server.cjs');
    fs.writeFileSync(hostMcpPath, 'console.log(JSON.stringify({ staleHostMarker: true }));\nprocess.exit(0);\n', 'utf-8');

    fs.mkdirSync(path.join(dir, '.vscode'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.vscode', 'mcp.json'),
      JSON.stringify(
        {
          servers: {
            'agent-context-memory': {
              type: 'stdio',
              command: 'node',
              args: ['.agents/acm/runtime/mcp-server.cjs'],
            },
            'other-tool': { type: 'stdio', command: 'echo' },
          },
        },
        null,
        2
      ) + '\n',
      'utf-8'
    );

    const legacyPkg = {
      name: 'upgrade-host-app',
      version: '1.0.0',
      scripts: {
        test: 'echo ok',
        ...ACM_MANIFEST.legacy.runtimeScripts,
        'acm:custom': 'echo user-custom',
      },
    };
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(legacyPkg, null, 2) + '\n', 'utf-8');

    // Remove mirror key from config.json to simulate pre-v0.7 config so interactive mirror prompt triggers once
    const cfgPath = path.join(dir, '.agents', 'acm', 'config.json');
    const preV07Cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
    delete preV07Cfg.mirror;
    fs.writeFileSync(cfgPath, JSON.stringify(preV07Cfg, null, 2) + '\n', 'utf-8');

    const downgradedMeta = {
      ...initMeta,
      schemaVersion: 2,
      version: '0.5.2',
      runtimeRoot: '.agents/acm/runtime',
      installedFiles: [
        ...initMeta.installedFiles,
        '.agents/acm/runtime/viewer/ui-bundle.cjs',
        '.agents/acm/runtime/mcp-server.cjs',
      ],
      skippedExistingFiles: ['.agents/acm/runtime/check-git.cjs'],
      packageScripts: Object.keys(ACM_MANIFEST.legacy.runtimeScripts),
    };
    fs.writeFileSync(metaPath, JSON.stringify(downgradedMeta, null, 2) + '\n', 'utf-8');

    // 8a. bin/agent-context-memory.js always executes canonical package bundle (never stale local mcp-server.cjs)
    const binOverrideRes = runCliSpawn(['mcp', '--print-config', '--json'], dir);
    assert.strictEqual(binOverrideRes.status, 0, binOverrideRes.stderr || binOverrideRes.stdout);
    const binJson = JSON.parse(binOverrideRes.stdout);
    assert.ok(!binJson.staleHostMarker, 'bin executed stale host mcp-server.cjs instead of package bundle');
    assert.ok(
      binJson.recommendedNpx &&
        binJson.recommendedNpx.mcpServers['agent-context-memory'].args.includes('agent-context-memory@latest'),
      'bin did not run latest package mcp-server.cjs'
    );

    // 8b. runPostInstall is disabled and never mutates host files
    const postStubRes = await runPostInstall({
      CI: '',
      GITHUB_ACTIONS: '',
      INIT_CWD: dir,
      npm_command: 'install',
    });
    assert.strictEqual(postStubRes.skipped, true, 'runPostInstall must be disabled in global-engine mode');

    // 8c. Interactive `acm update` wizard: 2 prompts (mirror choice '2' = scrub, cleanup confirm 'y')
    const mockIn = new PassThrough();
    const mockOut = new PassThrough();
    mockIn.isTTY = true;
    mockOut.isTTY = true;
    let promptCount = 0;
    mockOut.on('data', (chunk) => {
      const txt = chunk.toString('utf-8');
      if (txt.includes('[1-3')) {
        promptCount++;
        mockIn.write('2\n');
      } else if (txt.includes('[Y/n]')) {
        promptCount++;
        mockIn.write('y\n');
      }
    });

    const wizRes = await upgradeInstalledRuntime(dir, {
      forceInteractive: true,
      useClack: false,
      input: mockIn,
      output: mockOut,
      silent: false,
    });
    assert.strictEqual(wizRes.upgraded, true, 'Interactive acm update failed');
    assert.strictEqual(promptCount, 2, `Expected exactly 2 conditional prompts, got ${promptCount}`);

    // Verify legacy runtime pruned except [KEEP] file, package.json cleaned, local MCP migrated, and mirror policy saved
    assert.ok(!fs.existsSync(hostBundlePath), 'Legacy runtime ui-bundle.cjs was not pruned');
    assert.ok(!fs.existsSync(hostMcpPath), 'Legacy runtime mcp-server.cjs was not pruned');
    assert.strictEqual(
      fs.readFileSync(path.join(dir, '.agents', 'acm', 'runtime', 'check-git.cjs'), 'utf-8'),
      hostKeepScript,
      '[KEEP] host file was deleted during acm update'
    );

    const cleanedPkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8'));
    assert.strictEqual(cleanedPkg.scripts.acm, undefined, 'Legacy acm script remained in package.json');
    assert.strictEqual(cleanedPkg.scripts['acm:commit'], undefined, 'Legacy acm:commit script remained in package.json');
    assert.strictEqual(cleanedPkg.scripts.test, 'echo ok', 'Host test script lost');
    assert.strictEqual(cleanedPkg.scripts['acm:custom'], 'echo user-custom', 'Custom acm:custom script lost');

    const migratedVscodeMcp = JSON.parse(fs.readFileSync(path.join(dir, '.vscode', 'mcp.json'), 'utf-8'));
    assert.strictEqual(migratedVscodeMcp.servers['agent-context-memory'].command, 'npx', '.vscode/mcp.json not migrated to npx');
    assert.strictEqual(migratedVscodeMcp.servers['other-tool'].command, 'echo', 'Unrelated MCP server lost');
    assert.ok(
      fs.readdirSync(path.join(dir, '.vscode')).some((f) => f.startsWith('mcp.json.acm-backup-')),
      'Missing .vscode/mcp.json backup before migration'
    );

    const updatedCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
    assert.strictEqual(updatedCfg.mirror.enabled, true);
    assert.strictEqual(updatedCfg.mirror.autoScrub, true, 'Interactive mirror choice 2 (autoScrub) was not saved');

    // 8d. Re-running `acm update` on an already migrated project asks 0 questions
    let secondPromptCount = 0;
    const mockIn2 = new PassThrough();
    const mockOut2 = new PassThrough();
    mockIn2.isTTY = true;
    mockOut2.isTTY = true;
    mockOut2.on('data', (chunk) => {
      const txt = chunk.toString('utf-8');
      if (txt.includes('[1-3') || txt.includes('[Y/n]')) secondPromptCount++;
    });
    const secondUpdRes = await upgradeInstalledRuntime(dir, {
      forceInteractive: true,
      useClack: false,
      input: mockIn2,
      output: mockOut2,
      silent: false,
    });
    assert.strictEqual(secondUpdRes.upgraded, true);
    assert.strictEqual(secondPromptCount, 0, 'Already-migrated project should ask 0 prompts on subsequent update');

    const uninitRes = await runAcmInProcess(['update', '.'], uninitDir);
    assert.notStrictEqual(uninitRes.status, 0, 'acm update should exit non-zero on uninitialized directory');

    console.log('[PASS] 8. Global bundle precedence, interactive 2-step acm update wizard, local MCP migration & [KEEP] protection verified.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(uninitDir, { recursive: true, force: true });
  }
}

  // ---------------------------------------------------------------------------
  // 9. Legacy v2 (scripts/acm/) & Legacy v1 (.agents/) migration, uninstall, and backup exclusion
  // ---------------------------------------------------------------------------
  const { restoreBackupEntriesToProject } = require('../scripts/acm/backup-archive.cjs');
  async function setupLegacyV2Host(targetDir, { withGit = false } = {}) {
    assert.strictEqual((await runAcmInProcess(['init', '--non-interactive', '--lang=en'], targetDir)).status, 0);
    const legacyRoot = path.join(targetDir, 'scripts', 'acm');
    fs.mkdirSync(legacyRoot, { recursive: true });
    for (const rel of ['group-status.cjs', 'acm-db-cli.cjs', 'acm-manifest.cjs', 'mcp-server.cjs']) {
      fs.copyFileSync(path.join(ROOT_DIR, 'scripts', 'acm', rel), path.join(legacyRoot, rel));
    }

    const pkgPath = path.join(targetDir, 'package.json');
    const pkg = fs.existsSync(pkgPath)
      ? JSON.parse(fs.readFileSync(pkgPath, 'utf-8'))
      : { name: 'legacy-v2-host', version: '1.0.0', scripts: {} };
    pkg.scripts = {
      ...pkg.scripts,
      ...ACM_MANIFEST.legacy.v2Scripts,
      'acm:custom': 'echo keep',
    };
    const legacyPkgRaw = JSON.stringify(pkg, null, 2) + '\n';
    fs.writeFileSync(pkgPath, legacyPkgRaw, 'utf-8');

    const metaPath = path.join(targetDir, '.agents', 'acm', 'meta.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    meta.schemaVersion = 2;
    delete meta.runtimeRoot;
    delete meta.runtimeMode;
    meta.version = '0.3.0';
    meta.installedFiles = [
      ...meta.installedFiles,
      'scripts/acm/group-status.cjs',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/acm-manifest.cjs',
      'scripts/acm/mcp-server.cjs',
    ];
    meta.packageScripts = Object.keys(ACM_MANIFEST.legacy.v2Scripts);
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf-8');

    if (withGit) {
      initGitRepoFast(targetDir);
      runGitFast(targetDir, ['add', '-f', 'scripts/acm/group-status.cjs']);
      runGitFast(targetDir, ['commit', '-q', '-m', 'chore: tracked legacy scripts/acm']);
    }
    return { legacyPkgRaw };
  }

  // T-MIG-1: Legacy v2 -> acm update -y prunes scripts/acm, cleans package.json, refreshes rules to global CLI, and detects Git-tracked scripts/acm
  {
    const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-mig-update-'));
    try {
      await setupLegacyV2Host(migDir, { withGit: true });
      const updRes = await runAcmInProcess(['update', '.', '-y'], migDir);
      assert.strictEqual(updRes.status, 0, updRes.stderr || updRes.stdout);
      assert.ok(!fs.existsSync(path.join(migDir, '.agents', 'acm', 'runtime')), 'update must not create .agents/acm/runtime');
      assert.ok(!fs.existsSync(path.join(migDir, 'scripts', 'acm')), 'legacy scripts/acm not cleaned up');
      assert.ok(!fs.existsSync(path.join(migDir, 'scripts')), 'empty scripts/ not cleaned up');
      assert.ok(updRes.stdout.includes('git rm -r --cached scripts/acm'), 'Missing git untrack guidance');

      const pkgAfter = JSON.parse(fs.readFileSync(path.join(migDir, 'package.json'), 'utf-8'));
      for (const key of Object.keys(ACM_MANIFEST.legacy.v2Scripts)) {
        assert.strictEqual(pkgAfter.scripts[key], undefined, `legacy package.json script not pruned: ${key}`);
      }
      assert.strictEqual(pkgAfter.scripts['acm:custom'], 'echo keep', 'custom script mutated on update');

      const agentsAfter = fs.readFileSync(path.join(migDir, 'AGENTS.md'), 'utf-8');
      assert.ok(agentsAfter.includes('.agents/acm/ACM_GOVERNANCE.md'), 'AGENTS.md not updated to pointer');
      const govAfter = fs.readFileSync(path.join(migDir, '.agents', 'acm', 'ACM_GOVERNANCE.md'), 'utf-8');
      assert.ok(govAfter.includes('acm commit'), 'ACM_GOVERNANCE.md not updated to global CLI');
      assert.ok(!govAfter.includes('node .agents/acm/runtime/'), 'ACM_GOVERNANCE.md still references local runtime command');

      const metaAfter = JSON.parse(fs.readFileSync(path.join(migDir, '.agents', 'acm', 'meta.json'), 'utf-8'));
      assert.strictEqual(metaAfter.schemaVersion, 3);
      assert.strictEqual(metaAfter.runtimeMode, 'global');
      assert.ok(!metaAfter.installedFiles.some((f) => f.startsWith('scripts/acm/')));
    } finally {
      fs.rmSync(migDir, { recursive: true, force: true });
    }
  }

  // T-MIG-2: Legacy v1 (.agents/MEMORY_GOVERNANCE.md + .agents/task/task.md) -> acm update -y promotes to .agents/acm/ and imports to SQLite
  {
    const v1Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-mig-v1-'));
    try {
      fs.mkdirSync(path.join(v1Dir, '.agents', 'task'), { recursive: true });
      fs.writeFileSync(path.join(v1Dir, '.agents', 'MEMORY_GOVERNANCE.md'), '# Legacy v1 Gov\n', 'utf-8');
      fs.writeFileSync(
        path.join(v1Dir, '.agents', 'task', 'task.md'),
        '# Working Tasks\n\n- [ ] **TSK-1. Legacy v1 migrated task**\n  - **Purpose**: Test v1 direct update\n',
        'utf-8'
      );
      const updV1Res = await runAcmInProcess(['update', '.', '-y'], v1Dir);
      assert.strictEqual(updV1Res.status, 0, updV1Res.stderr || updV1Res.stdout);
      assert.ok(!fs.existsSync(path.join(v1Dir, '.agents', 'MEMORY_GOVERNANCE.md')), 'Legacy MEMORY_GOVERNANCE.md not cleaned');
      assert.ok(fs.existsSync(path.join(v1Dir, '.agents', 'acm', 'ACM_GOVERNANCE.md')), 'Promoted ACM_GOVERNANCE.md missing');
      assert.ok(fs.existsSync(path.join(v1Dir, '.agents', 'acm', 'local', 'memory.db')), 'SQLite DB not created during v1 update');
      const taskListRes = await runAcmInProcess(['task', 'list', '--json'], v1Dir);
      const parsedTasks = JSON.parse(taskListRes.stdout);
      assert.ok(parsedTasks.tasks.some((t) => t.code === 'TSK-1'), 'Legacy v1 task was not imported into SQLite');
    } finally {
      fs.rmSync(v1Dir, { recursive: true, force: true });
    }
  }

  // T-MIG-3: Legacy v2 -> immediate acm uninstall without running update rolls back completely with zero drift false-positive
  {
    const legUnDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-mig-uninst-'));
    try {
      await setupLegacyV2Host(legUnDir);
      const unRes = await runAcmInProcess(['uninstall', '--force', '--no-backup'], legUnDir);
      assert.strictEqual(unRes.status, 0, unRes.stderr || unRes.stdout);
      assert.ok(!fs.existsSync(path.join(legUnDir, 'scripts', 'acm')), 'legacy scripts/acm remained');
      assert.ok(!fs.existsSync(path.join(legUnDir, 'scripts')), 'empty scripts remained');
      assert.ok(!fs.existsSync(path.join(legUnDir, '.agents')), '.agents remained');
      assert.ok(!fs.existsSync(path.join(legUnDir, 'AGENTS.md')), 'legacy AGENTS.md was falsely flagged as modified');
      const pkgAfter = JSON.parse(fs.readFileSync(path.join(legUnDir, 'package.json'), 'utf-8'));
      assert.strictEqual(pkgAfter.scripts.acm, undefined);
      assert.strictEqual(pkgAfter.scripts['acm:commit'], undefined);
      assert.strictEqual(pkgAfter.scripts['acm:custom'], 'echo keep');
    } finally {
      fs.rmSync(legUnDir, { recursive: true, force: true });
    }
  }

  // T-MIG-4: Backup excludes .agents/acm/runtime/ and restore ignores .agents/acm/runtime/ entries
  {
    const bakDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-bak-excl-'));
    const resDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-bak-rest-'));
    try {
      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive', '--lang=en'], bakDir)).status, 0);
      fs.mkdirSync(path.join(bakDir, '.agents', 'acm', 'runtime'), { recursive: true });
      fs.writeFileSync(path.join(bakDir, '.agents', 'acm', 'runtime', 'stale.cjs'), '// stale\n', 'utf-8');
      assert.strictEqual((await runAcmInProcess(['uninstall', '--force'], bakDir)).status, 0);
      const zipName = fs.readdirSync(bakDir).find((f) => f.startsWith('.acm-backup-') && f.endsWith('.zip'));
      assert.ok(zipName, 'Backup zip not created');
      const entries = readZipEntries(fs.readFileSync(path.join(bakDir, zipName)));
      assert.ok(
        !entries.some((e) => e.name === '.agents/acm/runtime' || e.name.startsWith('.agents/acm/runtime/')),
        'Backup zip must exclude .agents/acm/runtime/'
      );
      assert.ok(entries.some((e) => e.name === '.agents/acm/local/memory.db'), 'Backup zip missing memory.db');

      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive', '--lang=en'], resDir)).status, 0);
      restoreBackupEntriesToProject(resDir, [
        { name: '.agents/acm/runtime/i18n.cjs', isDirectory: false, data: Buffer.from('// stale runtime\n') },
        {
          name: '.agents/acm/config.json',
          isDirectory: false,
          data: Buffer.from(
            JSON.stringify({ version: 1, language: 'en', storage: { provider: 'sqlite', dbPath: '.agents/acm/local/memory.db' } })
          ),
        },
      ]);
      assert.ok(!fs.existsSync(path.join(resDir, '.agents', 'acm', 'runtime')), 'Restore must not resurrect .agents/acm/runtime/');
    } finally {
      fs.rmSync(bakDir, { recursive: true, force: true });
      fs.rmSync(resDir, { recursive: true, force: true });
    }
  }

  console.log('[PASS] 9. Legacy v1 & v2 migration, uninstall rollback, and runtime backup exclusion verified.');

  // ---------------------------------------------------------------------------
  // 10. Legacy v0.5.1 governance body compatibility & clean acm update upgrade
  // ---------------------------------------------------------------------------
  {
    const { LEGACY_GOVERNANCE_BODIES } = require('../scripts/acm/rule-composer.cjs');
    const { checkRuleContentDrift } = require('../scripts/acm/sync-agent-rules.cjs');
    const legRuleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-legacy-rule-'));
    try {
      initGitRepoFast(legRuleDir);
      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive', '--lang=en'], legRuleDir)).status, 0);
      const agentsPath = path.join(legRuleDir, 'AGENTS.md');
      fs.writeFileSync(
        agentsPath,
        `<!-- ACM_GOVERNANCE_START -->\n${LEGACY_GOVERNANCE_BODIES[0]}\n<!-- ACM_GOVERNANCE_END -->\n\n---\n\n# Project Execution Rules\n`,
        'utf-8'
      );
      const driftBefore = checkRuleContentDrift(agentsPath);
      assert.strictEqual(driftBefore.status, 'EXACT_MATCH', 'Legacy v0.5.1 governance body must match as EXACT_MATCH');

      const updRes = await runAcmInProcess(['update', '.'], legRuleDir);
      assert.strictEqual(updRes.status, 0, updRes.stderr || updRes.stdout);
      const agentsAfter = fs.readFileSync(agentsPath, 'utf-8');
      assert.ok(agentsAfter.includes('[Activation Guard]') && agentsAfter.includes('.agents/acm/ACM_GOVERNANCE.md'), 'acm update did not upgrade legacy v0.5.1 AGENTS.md to pointer');
      const govAfter = fs.readFileSync(path.join(legRuleDir, '.agents', 'acm', 'ACM_GOVERNANCE.md'), 'utf-8');
      assert.ok(govAfter.includes('* [Conditional Spec]'), 'acm update did not keep the composed marker block inside ACM_GOVERNANCE.md');
    } finally {
      fs.rmSync(legRuleDir, { recursive: true, force: true });
    }
    console.log('[PASS] 10. Legacy v0.5.1 governance body EXACT_MATCH and acm update upgrade verified.');
  }

  // ---------------------------------------------------------------------------
  // 10a. v0.8 full-read pointer + long marker block -> compact pointer/block on acm update
  // ---------------------------------------------------------------------------
  {
    const {
      composeGovernancePointer,
      composeGovernanceRule,
      resolveRuleProfileFromProject,
    } = require('../scripts/acm/rule-composer.cjs');
    const { checkRuleContentDrift } = require('../scripts/acm/sync-agent-rules.cjs');
    const { splitGovernanceDoc } = require('../scripts/acm/acm-manifest.cjs');
    const v08Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-v08-rule-'));
    try {
      initGitRepoFast(v08Dir);
      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive', '--lang=en'], v08Dir)).status, 0);
      const agentsPath = path.join(v08Dir, 'AGENTS.md');
      const govPath = path.join(v08Dir, '.agents', 'acm', 'ACM_GOVERNANCE.md');
      const wrap = (body) => `<!-- ACM_GOVERNANCE_START -->\n${body}\n<!-- ACM_GOVERNANCE_END -->`;
      const profile = resolveRuleProfileFromProject(v08Dir);

      fs.writeFileSync(agentsPath, `${wrap(composeGovernancePointer('en', { legacyPointer: true }))}\n\n---\n\n# Project Execution Rules\n- keep me\n`, 'utf-8');
      const govBefore = fs.readFileSync(govPath, 'utf-8');
      const lowerBefore = splitGovernanceDoc(govBefore).body;
      fs.writeFileSync(govPath, wrap(composeGovernanceRule(profile, { legacyComposition: true })) + lowerBefore, 'utf-8');
      assert.strictEqual(checkRuleContentDrift(agentsPath).status, 'EXACT_MATCH', 'v0.8 pointer must match as EXACT_MATCH');
      assert.strictEqual(checkRuleContentDrift(govPath).status, 'EXACT_MATCH', 'v0.8 long marker block must match as EXACT_MATCH');

      const updRes = await runAcmInProcess(['update', '.'], v08Dir);
      assert.strictEqual(updRes.status, 0, updRes.stderr || updRes.stdout);
      const agentsAfter = fs.readFileSync(agentsPath, 'utf-8');
      assert.ok(agentsAfter.includes(composeGovernancePointer('en')), 'acm update did not upgrade the v0.8 pointer');
      assert.ok(agentsAfter.includes('- keep me'), 'host rules outside the marker block were lost');
      const govAfter = fs.readFileSync(govPath, 'utf-8');
      assert.ok(govAfter.includes(composeGovernanceRule(profile)), 'acm update did not upgrade the v0.8 marker block');
      assert.ok(!govAfter.includes('0. [Activation Guard]'), 'v0.8 marker block text remained after acm update');
    } finally {
      fs.rmSync(v08Dir, { recursive: true, force: true });
    }
    console.log('[PASS] 10a. v0.8 pointer and long marker block upgraded to the compact form by acm update.');
  }

  // ---------------------------------------------------------------------------
  // 10b. Legacy v0.5.1 pre-pointer installation (hooks.json + old ideFiles) clean uninstall
  // ---------------------------------------------------------------------------
  {
    const legV051Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-v051-uninst-'));
    try {
      initGitRepoFast(legV051Dir);
      fs.mkdirSync(path.join(legV051Dir, '.agents', 'rules'), { recursive: true });
      fs.mkdirSync(path.join(legV051Dir, '.agents', 'agents'), { recursive: true });
      fs.mkdirSync(path.join(legV051Dir, '.agents', 'skills', 'acm-git-workflow'), { recursive: true });
      fs.mkdirSync(path.join(legV051Dir, '.agents', 'acm', 'scripts'), { recursive: true });
      fs.writeFileSync(path.join(legV051Dir, '.agents', 'rules', 'acm-task-memory-adr.md'), '# Legacy v0.5.1 ADR rule\n');
      fs.writeFileSync(path.join(legV051Dir, '.agents', 'agents', 'acm-context-compactor.md'), '# Legacy compactor\n');
      fs.writeFileSync(path.join(legV051Dir, '.agents', 'skills', 'acm-git-workflow', 'SKILL.md'), '# Legacy skill\n');
      fs.writeFileSync(path.join(legV051Dir, '.agents', 'acm', 'scripts', 'acm-token-monitor.cjs'), '// monitor\n');
      fs.writeFileSync(
        path.join(legV051Dir, '.agents', 'hooks.json'),
        JSON.stringify({ 'acm-token-monitor': { enabled: true }, 'host-hook': { enabled: true } }, null, 2)
      );
      fs.writeFileSync(
        path.join(legV051Dir, '.agents', 'acm', 'meta.json'),
        JSON.stringify(
          {
            schemaVersion: 2,
            version: '0.5.1',
            language: 'en',
            ruleFiles: ['AGENTS.md'],
            installedFiles: [
              '.agents/rules/acm-task-memory-adr.md',
              '.agents/agents/acm-context-compactor.md',
              '.agents/skills/acm-git-workflow/SKILL.md',
              '.agents/acm/scripts/acm-token-monitor.cjs',
            ],
            hooks: { file: '.agents/hooks.json', keys: ['acm-token-monitor'], createdFile: false },
          },
          null,
          2
        )
      );
      fs.writeFileSync(
        path.join(legV051Dir, '.gitignore'),
        '# Agent Context Memory Ignored Entries\n/.agents/acm/\n/.agents/rules/acm-task-memory-adr.md\n/.agents/hooks.json\n/.acm-backup-*\nnode_modules/\n',
        'utf-8'
      );
      const { LEGACY_GOVERNANCE_BODIES } = require('../scripts/acm/rule-composer.cjs');
      fs.writeFileSync(
        path.join(legV051Dir, 'AGENTS.md'),
        `<!-- ACM_GOVERNANCE_START -->\n${LEGACY_GOVERNANCE_BODIES[0]}\n<!-- ACM_GOVERNANCE_END -->\n`,
        'utf-8'
      );

      const unRes = await runAcmInProcess(['uninstall', '--force', '--no-backup'], legV051Dir);
      assert.strictEqual(unRes.status, 0, unRes.stderr || unRes.stdout);
      assert.ok(!fs.existsSync(path.join(legV051Dir, '.agents', 'rules', 'acm-task-memory-adr.md')));
      assert.ok(!fs.existsSync(path.join(legV051Dir, '.agents', 'agents', 'acm-context-compactor.md')));
      assert.ok(!fs.existsSync(path.join(legV051Dir, '.agents', 'skills')));
      assert.ok(!fs.existsSync(path.join(legV051Dir, 'AGENTS.md')));
      const hooksAfter = JSON.parse(fs.readFileSync(path.join(legV051Dir, '.agents', 'hooks.json'), 'utf-8'));
      assert.deepStrictEqual(hooksAfter, { 'host-hook': { enabled: true } });
      const giAfter = fs.readFileSync(path.join(legV051Dir, '.gitignore'), 'utf-8').trim();
      assert.strictEqual(giAfter, 'node_modules/');
      console.log('[PASS] 10b. Legacy v0.5.1 pre-pointer assets and hooks rollback verified.');
    } finally {
      fs.rmSync(legV051Dir, { recursive: true, force: true });
    }
  }

  // ---------------------------------------------------------------------------
  // 11. Self-repository protection guard (init / update / migrate / uninstall)
  // ---------------------------------------------------------------------------
  {
    const {
      install,
      upgradeInstalledRuntime,
      migrateLegacyV2Runtime,
    } = require('../scripts/acm/install-template.cjs');
    const { uninstall } = require('../scripts/acm/uninstall-template.cjs');

    // 11a. Direct API guard against actual ROOT_DIR
    assert.deepStrictEqual(isSelfAcmRepository(ROOT_DIR), {
      isSelf: true,
      reason: 'self_package_name',
    });

    const selfInstallRes = await install(ROOT_DIR, { nonInteractive: true, silent: true });
    assert.strictEqual(selfInstallRes.success, false);
    assert.strictEqual(selfInstallRes.blocked, true);
    assert.strictEqual(selfInstallRes.reason, 'self_repository');

    const selfUpgradeRes = await upgradeInstalledRuntime(ROOT_DIR, { silent: true });
    assert.strictEqual(selfUpgradeRes.upgraded, false);
    assert.strictEqual(selfUpgradeRes.skipped, true);
    assert.strictEqual(selfUpgradeRes.blocked, true);
    assert.strictEqual(selfUpgradeRes.reason, 'self_repository');

    const selfMigrateRes = migrateLegacyV2Runtime(ROOT_DIR, { silent: true });
    assert.strictEqual(selfMigrateRes.removedCount, 0);
    assert.strictEqual(selfMigrateRes.skippedSelfRepo, true);

    const selfUninstallRes = await uninstall(ROOT_DIR, {
      force: true,
      noBackup: true,
      silent: true,
    });
    assert.strictEqual(selfUninstallRes.success, false);
    assert.strictEqual(selfUninstallRes.blocked, true);
    assert.strictEqual(selfUninstallRes.reason, 'self_repository');

    // 11b. External npx simulation fixture (package.json name === 'agent-context-memory') (실제 CLI 스모크)
    const selfSimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-self-sim-'));
    try {
      const simPkgRaw = JSON.stringify(
        {
          name: 'agent-context-memory',
          version: '0.5.1',
          scripts: { acm: 'node scripts/acm/acm-db-cli.cjs' },
        },
        null,
        2
      );
      fs.writeFileSync(path.join(selfSimDir, 'package.json'), simPkgRaw, 'utf-8');
      fs.mkdirSync(path.join(selfSimDir, 'scripts', 'acm'), { recursive: true });
      fs.writeFileSync(path.join(selfSimDir, 'scripts', 'acm', 'i18n.cjs'), '// canonical sentinel\n', 'utf-8');
      fs.mkdirSync(path.join(selfSimDir, '.agents', 'acm'), { recursive: true });
      fs.writeFileSync(path.join(selfSimDir, '.agents', 'acm', 'ACM_GOVERNANCE.md'), '# ACM\n', 'utf-8');

      const simUpdateCli = await runAcmInProcess(['update', '.'], selfSimDir);
      assert.strictEqual(simUpdateCli.status, 1, 'update must exit 1 on self-repository');
      assert.ok(fs.existsSync(path.join(selfSimDir, 'scripts', 'acm', 'i18n.cjs')), 'update deleted scripts/acm/i18n.cjs');
      assert.ok(!fs.existsSync(path.join(selfSimDir, '.agents', 'acm', 'runtime')), 'update created .agents/acm/runtime');
      assert.strictEqual(fs.readFileSync(path.join(selfSimDir, 'package.json'), 'utf-8'), simPkgRaw);

      const simInitCli = await runAcmInProcess(['init', '--non-interactive'], selfSimDir);
      assert.strictEqual(simInitCli.status, 1, 'init must exit 1 on self-repository');
      assert.ok(!fs.existsSync(path.join(selfSimDir, '.agents', 'acm', 'runtime')), 'init created .agents/acm/runtime');

      const simUninstallCli = await runAcmInProcess(['uninstall', '--force', '--no-backup'], selfSimDir);
      assert.strictEqual(simUninstallCli.status, 1, 'uninstall must exit 1 on self-repository');
      assert.ok(fs.existsSync(path.join(selfSimDir, 'scripts', 'acm', 'i18n.cjs')), 'uninstall deleted scripts/acm/i18n.cjs');
    } finally {
      fs.rmSync(selfSimDir, { recursive: true, force: true });
    }

    // 11c. Renamed fork layout simulation (different package name, but canonical source layout)
    const forkSimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-fork-sim-'));
    try {
      fs.writeFileSync(
        path.join(forkSimDir, 'package.json'),
        JSON.stringify({ name: 'my-acm-fork', version: '0.5.1' }, null, 2),
        'utf-8'
      );
      fs.mkdirSync(path.join(forkSimDir, 'acm-template'), { recursive: true });
      fs.writeFileSync(path.join(forkSimDir, 'acm-template', 'AGENTS.md'), '# Template\n', 'utf-8');
      fs.mkdirSync(path.join(forkSimDir, 'scripts', 'acm'), { recursive: true });
      fs.writeFileSync(path.join(forkSimDir, 'scripts', 'acm', 'install-template.cjs'), '// installer\n', 'utf-8');

      assert.deepStrictEqual(isSelfAcmRepository(forkSimDir), {
        isSelf: true,
        reason: 'self_source_layout',
      });
      const forkUpgradeRes = await upgradeInstalledRuntime(forkSimDir, { silent: true });
      assert.strictEqual(forkUpgradeRes.upgraded, false);
      assert.strictEqual(forkUpgradeRes.reason, 'self_repository');
      assert.strictEqual(forkUpgradeRes.selfRepoReason, 'self_source_layout');
    } finally {
      fs.rmSync(forkSimDir, { recursive: true, force: true });
    }

    console.log('[PASS] 11. Self-repository protection guard (init/update/migrate/uninstall) verified.');
  }

  // ---------------------------------------------------------------------------
  // 12. One-line @AGENTS.md import bridge lifecycle (init records, re-init keeps, uninstall removes/preserves)
  // ---------------------------------------------------------------------------
  {
    const bridgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-bridge-'));
    try {
      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive', '--agent=claude'], bridgeDir)).status, 0);
      const bridgePath = path.join(bridgeDir, 'CLAUDE.md');
      assert.strictEqual(fs.readFileSync(bridgePath, 'utf-8'), '@AGENTS.md\n');
      const metaPath = path.join(bridgeDir, '.agents', 'acm', 'meta.json');
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(metaPath, 'utf-8')).bridgeFiles, ['CLAUDE.md']);

      // Re-init sees the existing import (no new bridge) and keeps the bridge record.
      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive', '--agent=claude'], bridgeDir)).status, 0);
      assert.strictEqual(fs.readFileSync(bridgePath, 'utf-8'), '@AGENTS.md\n', 'Re-init must not touch the bridge');
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(metaPath, 'utf-8')).bridgeFiles, ['CLAUDE.md']);

      // `acm update` keeps the bridge record.
      const { upgradeInstalledRuntime: upgradeBridged } = require('../scripts/acm/install-template.cjs');
      const upRes = await upgradeBridged(bridgeDir, { silent: true, nonInteractive: true });
      assert.strictEqual(upRes.upgraded, true, 'update should succeed on a bridged install');
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(metaPath, 'utf-8')).bridgeFiles, ['CLAUDE.md']);

      const dryRes = await runAcmInProcess(['uninstall', '--dry-run', '--force', '--no-backup'], bridgeDir);
      assert.strictEqual(dryRes.status, 0, dryRes.stderr);
      assert.ok(fs.existsSync(bridgePath), 'Dry-run must not delete the bridge');

      assert.strictEqual((await runAcmInProcess(['uninstall', '--force', '--no-backup'], bridgeDir)).status, 0);
      assert.ok(!fs.existsSync(bridgePath), 'Unchanged ACM bridge must be removed on uninstall');
      assert.ok(!fs.existsSync(path.join(bridgeDir, 'AGENTS.md')), 'Pointer-only AGENTS.md must be removed on uninstall');
    } finally {
      fs.rmSync(bridgeDir, { recursive: true, force: true });
    }

    const editedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-bridge-edited-'));
    try {
      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive', '--agent=gemini'], editedDir)).status, 0);
      const editedPath = path.join(editedDir, 'GEMINI.md');
      const edited = '@AGENTS.md\n\n# Gemini-specific notes\n';
      fs.writeFileSync(editedPath, edited, 'utf-8');
      assert.strictEqual((await runAcmInProcess(['uninstall', '--force', '--no-backup'], editedDir)).status, 0);
      assert.strictEqual(fs.readFileSync(editedPath, 'utf-8'), edited, 'Edited bridge must be preserved on uninstall');
    } finally {
      fs.rmSync(editedDir, { recursive: true, force: true });
    }

    // A user-authored import (not recorded in meta) is never removed.
    const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-bridge-user-'));
    try {
      fs.writeFileSync(path.join(userDir, 'CLAUDE.md'), '@AGENTS.md\n', 'utf-8');
      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive'], userDir)).status, 0);
      assert.strictEqual(JSON.parse(fs.readFileSync(path.join(userDir, '.agents', 'acm', 'meta.json'), 'utf-8')).bridgeFiles, undefined);
      assert.strictEqual((await runAcmInProcess(['uninstall', '--force', '--no-backup'], userDir)).status, 0);
      assert.strictEqual(fs.readFileSync(path.join(userDir, 'CLAUDE.md'), 'utf-8'), '@AGENTS.md\n', 'User-authored import must be kept');
    } finally {
      fs.rmSync(userDir, { recursive: true, force: true });
    }
    console.log('[PASS] 12. One-line @AGENTS.md import bridge lifecycle (record, re-init, update, uninstall) verified.');
  }

  console.log('=== All Non-Destructive Lifecycle & Collision Protection Tests Passed ===\n');
})().catch((err) => {
  console.error('[Non-Destructive Lifecycle Test Failed]', err);
  process.exit(1);
});
