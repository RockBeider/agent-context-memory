/**
 * tests/e2e-install.test.cjs
 *
 * Agent Context Memory integration, packaging, EN/KO i18n, and Git E2E test suite.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');
const { PassThrough } = require('stream');
const { spawnSync } = require('child_process');
const {
  ROOT_DIR,
  CLI_PATH,
  FAST_GIT_ENV,
  initGitRepoFast,
  runGitFast,
  runCliSpawn,
  runAcmInProcess,
  driveTtyPrompt,
} = require('./helpers/test-env.cjs');

console.log('=== Starting Agent Context Memory E2E & Distribution Verification Tests ===');

const { ACM_MANIFEST } = require('../scripts/acm/acm-manifest.cjs');

// 1. Verify required repository & distribution files exist
const requiredFiles = [
  'package.json',
  'README.md',
  'README.ko.md',
  'LICENSE',
  'AGENTS.md',
  'bin/agent-context-memory.js',
  'scripts/acm/i18n.cjs',
  'scripts/acm/locales/en.cjs',
  'scripts/acm/locales/ko.cjs',
  'scripts/acm/install-template.cjs',
  'scripts/acm/uninstall-template.cjs',
  'scripts/acm/acm-manifest.cjs',
  'scripts/acm/backup-archive.cjs',
  'scripts/acm/backup-git.cjs',
  'scripts/acm/acm-db-cli.cjs',
  'scripts/acm/mcp-server.cjs',
  'scripts/acm/cli-viewer.cjs',
  'scripts/acm/ui-viewer.cjs',
  'scripts/acm/viewer/read-model.cjs',
  'scripts/acm/viewer/ui-bundle.cjs',
  'scripts/acm/viewer/ui-template.cjs',
  'scripts/acm/group-status.cjs',
  'scripts/acm/smart-pull.cjs',
  'scripts/acm/audit-push.cjs',
  'scripts/acm/check-git.cjs',
  'scripts/acm/rule-composer.cjs',
  'scripts/acm/agent-profiles.cjs',
  'scripts/acm/sync-agent-rules.cjs',
  'scripts/acm/storage/id-utils.cjs',
  'scripts/acm/storage/config.cjs',
  'scripts/acm/storage/memory-store.cjs',
  'scripts/acm/storage/sqlite-provider.cjs',
  'scripts/acm/storage/markdown-bridge.cjs',
  'scripts/acm/storage/markdown-provider.cjs',
  'scripts/acm/storage/secret-scrubber.cjs',
  'scripts/acm/storage/git-orphan-sync.cjs',
  'scripts/acm/cloud-cli.cjs',
  'scripts/acm/cloud/credentials.cjs',
  'scripts/acm/cloud/project-identity.cjs',
  'scripts/acm/cloud/merge-engine.cjs',
  'scripts/acm/cloud/bundle-engine.cjs',
  'scripts/acm/cloud/provider-registry.cjs',
  'scripts/acm/cloud/providers/local-folder.cjs',
  'scripts/acm/cloud/providers/github-vault.cjs',
  'scripts/acm/cloud/cloud-sync.cjs',
  '.agents/acm/ACM_GOVERNANCE.md',
  'acm-template/AGENTS.md',
  'acm-template/.agents/acm/ACM_GOVERNANCE.md',
  'acm-template/.agents/acm/task/task.md',
  'acm-template/.agents/acm/task/task-completed.md',
  'acm-template/.agents/acm/memory/patterns-index.md',
  'acm-template/.agents/acm/memory/patterns/P-00-sample-pattern.md',
  'acm-template/.agents/acm/memory/project-changelog.md',
  'acm-template/locales/ko/AGENTS.md',
  'acm-template/locales/ko/.agents/acm/ACM_GOVERNANCE.md',
  'acm-template/locales/ko/.agents/acm/task/task.md',
  'acm-template/locales/ko/.agents/acm/task/task-completed.md',
  'acm-template/locales/ko/.agents/acm/memory/patterns-index.md',
  'acm-template/locales/ko/.agents/acm/memory/patterns/P-00-sample-pattern.md',
  'acm-template/locales/ko/.agents/acm/memory/project-changelog.md',
];

for (const rel of requiredFiles) {
  const fullPath = path.join(ROOT_DIR, rel);
  assert.ok(fs.existsSync(fullPath), `Missing required file: ${rel}`);
}
assert.ok(
  !fs.existsSync(path.join(ROOT_DIR, 'rules')),
  'Legacy top-level rules/ directory still exists'
);
assert.ok(
  !fs.existsSync(path.join(ROOT_DIR, 'acm-template/rules')),
  'Legacy acm-template/rules/ directory still exists'
);
assert.ok(
  !fs.existsSync(path.join(ROOT_DIR, 'acm-template/scripts')),
  'Duplicate acm-template/scripts/ directory still exists'
);
assert.ok(
  !fs.existsSync(path.join(ROOT_DIR, 'acm-template/.agents/acm/memory/patterns/P-01-git-pager-freeze-fix.md')),
  'Real numbered pattern file (P-01) leaked into acm-template'
);

const normalizeEol = (s) => s.replace(/\r\n/g, '\n');
for (const fileMeta of ACM_MANIFEST.files) {
  const srcRel = fileMeta.src || fileMeta.path;
  const rootScriptPath = path.join(ROOT_DIR, srcRel);
  assert.ok(fs.existsSync(rootScriptPath), `Missing manifest script in root scripts/acm/: ${srcRel}`);
}

const sharedAgentFiles = [
  'acm/ACM_GOVERNANCE.md',
];
for (const relAgent of sharedAgentFiles) {
  const rootContent = normalizeEol(fs.readFileSync(path.join(ROOT_DIR, '.agents', relAgent), 'utf-8'));
  const tplContent = normalizeEol(fs.readFileSync(path.join(ROOT_DIR, 'acm-template', '.agents', relAgent), 'utf-8'));
  assert.strictEqual(tplContent, rootContent, `.agents mismatch between root and acm-template: ${relAgent}`);
}
for (const obsoleteTplRel of [
  'acm-template/.agents/rules',
  'acm-template/.agents/agents',
  'acm-template/.agents/skills',
  'acm-template/.agents/hooks.json',
  'acm-template/.agents/acm/scripts',
  'acm-template/locales/ko/.agents/rules',
  'acm-template/locales/ko/.agents/agents',
  'acm-template/locales/ko/.agents/skills',
]) {
  assert.ok(!fs.existsSync(path.join(ROOT_DIR, obsoleteTplRel)), `Obsolete IDE asset still exists in acm-template: ${obsoleteTplRel}`);
}

// Verify manifest canonical pointer bodies match EN & KO template AGENTS.md and composed bodies match ACM_GOVERNANCE.md
const tplAgentsEn = normalizeEol(fs.readFileSync(path.join(ROOT_DIR, 'acm-template', 'AGENTS.md'), 'utf-8'));
const tplAgentsKo = normalizeEol(fs.readFileSync(path.join(ROOT_DIR, 'acm-template', 'locales', 'ko', 'AGENTS.md'), 'utf-8'));
assert.ok(
  tplAgentsEn.includes(normalizeEol(ACM_MANIFEST.governanceRules.expectedPointerBodies.en)),
  'acm-template/AGENTS.md does not match expectedPointerBodies.en'
);
assert.ok(
  tplAgentsKo.includes(normalizeEol(ACM_MANIFEST.governanceRules.expectedPointerBodies.ko)),
  'acm-template/locales/ko/AGENTS.md does not match expectedPointerBodies.ko'
);
const tplGovEn = normalizeEol(fs.readFileSync(path.join(ROOT_DIR, 'acm-template', '.agents', 'acm', 'ACM_GOVERNANCE.md'), 'utf-8'));
const tplGovKo = normalizeEol(fs.readFileSync(path.join(ROOT_DIR, 'acm-template', 'locales', 'ko', '.agents', 'acm', 'ACM_GOVERNANCE.md'), 'utf-8'));
assert.ok(
  tplGovEn.includes(normalizeEol(ACM_MANIFEST.governanceRules.expectedBodies.en)),
  'acm-template/.agents/acm/ACM_GOVERNANCE.md does not match expectedBodies.en'
);
assert.ok(
  tplGovKo.includes(normalizeEol(ACM_MANIFEST.governanceRules.expectedBodies.ko)),
  'acm-template/locales/ko/.agents/acm/ACM_GOVERNANCE.md does not match expectedBodies.ko'
);

// Verify locale catalog key parity between en.cjs and ko.cjs
const enCatalog = require('../scripts/acm/locales/en.cjs');
const koCatalog = require('../scripts/acm/locales/ko.cjs');
function collectKeys(obj, prefix = '') {
  const keys = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectKeys(v, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}
assert.deepStrictEqual(collectKeys(koCatalog), collectKeys(enCatalog), 'en.cjs and ko.cjs locale keys are out of sync');
console.log('[PASS] Required files, sample isolation, EN/KO template parity, and 1:1 script sync verified.');

// 2. Verify package.json metadata
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));
assert.strictEqual(pkg.name, 'agent-context-memory', 'package.json name mismatch');
assert.strictEqual(pkg.license, 'MIT', 'package.json license mismatch');
assert.ok(pkg.files.includes('LICENSE'), 'LICENSE missing from package.json files whitelist');
assert.ok(pkg.files.includes('README.ko.md'), 'README.ko.md missing from package.json files whitelist');
assert.ok(pkg.repository, 'repository field missing');
assert.ok(pkg.publishConfig, 'publishConfig field missing');
assert.ok(pkg.dependencies && pkg.dependencies['@clack/prompts'], '@clack/prompts dependency missing');
console.log('[PASS] package.json metadata and dependencies verified.');

// 3. Verify LICENSE integrity
const license = fs.readFileSync(path.join(ROOT_DIR, 'LICENSE'), 'utf-8');
assert.ok(license.includes('MIT License'), 'MIT License text missing from LICENSE');
assert.ok(license.includes('Rock Beider'), 'Author missing from LICENSE');
console.log('[PASS] LICENSE integrity verified.');

// 4. Git E2E lifecycle simulation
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
    const checkGitRes = runCliSpawn(['check-git'], tempDir);
    assert.strictEqual(checkGitRes.status, 0, `check-git failed: ${checkGitRes.stderr || checkGitRes.stdout}`);
    assert.ok(
      checkGitRes.stdout.includes('Git repository integration active') || checkGitRes.stdout.includes('detected'),
      'check-git English notice missing'
    );
    console.log('[PASS] check-git diagnostic verified.');

    // 4-4. status --compact & sample exclusion
    console.log('[Stage 3] status --compact verification');
    const statusRes = runCliSpawn(['status', '--compact'], tempDir);
    assert.strictEqual(statusRes.status, 0, `status failed: ${statusRes.stderr || statusRes.stdout}`);
    assert.ok(statusRes.stdout.includes('[Task-Centric Commit Status]'), 'Compact status header missing');
    assert.ok(!statusRes.stdout.includes('TSK-SAMPLE'), 'Sample task (TSK-SAMPLE) leaked into parser results');
    console.log('[PASS] status --compact and sample isolation verified.');

    // 4-5. Commit safety gate when no [Ready] task exists
    console.log('[Stage 4-1] Commit blocked when no [Ready] task is registered');
    const blockedCommitRes = runCliSpawn(['commit'], tempDir);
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

    const shortCommitRes = runCliSpawn(['commit', '--commit=K7M2'], tempDir);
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

    // 4-7. Uninstall --force verification
    console.log('[Stage 5] uninstall --force rollback verification');
    const uninstallRes = runCliSpawn(['uninstall', '--force'], tempDir);
    assert.strictEqual(uninstallRes.status, 0, `uninstall failed: ${uninstallRes.stderr || uninstallRes.stdout}`);
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents')), '.agents directory was not removed');
    assert.ok(!fs.existsSync(path.join(tempDir, 'scripts')), 'empty scripts directory was not removed');

    const { readZipEntries } = require('../scripts/acm/backup-archive.cjs');
    const files = fs.readdirSync(tempDir);
    const backupZip = files.find((f) => f.startsWith('.acm-backup-') && f.endsWith('.zip'));
    assert.ok(backupZip, 'Uninstall .acm-backup-*.zip archive was not created');
    const backupEntries = readZipEntries(fs.readFileSync(path.join(tempDir, backupZip)));
    assert.ok(
      backupEntries.some((e) => e.name === '.agents/acm/ACM_GOVERNANCE.md'),
      'Backup zip missing .agents/acm/ACM_GOVERNANCE.md'
    );
    console.log(`[PASS] Uninstall rollback and backup archive (${backupZip}) verified.`);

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

    // 4-9. @clack/prompts interactive multiselect & non-interactive fallback
    console.log('[Stage 7] @clack/prompts interactive multiselect, cancel, and fallback verification');
    const { loadClack, promptCustomRuleFile, resolveTargetRuleFiles } = require('../scripts/acm/sync-agent-rules.cjs');

    const clack = await loadClack();
    assert.ok(clack && typeof clack.multiselect === 'function', '@clack/prompts dynamic import failed');
    assert.ok(typeof clack.intro === 'function' && typeof clack.spinner === 'function', '@clack/prompts API missing');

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
      const stop = driveTtyPrompt(input, output, ['\x1b[B', ' ', '\r']);
      try {
        const selectedRules = await promptCustomRuleFile({ input, output, silent: true, lang: 'en' });
        assert.deepStrictEqual(
          selectedRules,
          ['AGENTS.md', 'CLAUDE.md'],
          `Clack multiselect mismatch: ${JSON.stringify(selectedRules)}`
        );
      } finally {
        stop();
      }
    }

    {
      const { input, output } = createMockTTY();
      const stop = driveTtyPrompt(input, output, ['\x03']);
      try {
        const cancelledResult = await promptCustomRuleFile({ input, output, silent: true, lang: 'en' });
        assert.strictEqual(cancelledResult, null, 'Clack cancel did not return null');
      } finally {
        stop();
      }
    }

    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-empty-fallback-'));
    try {
      const fallbackFiles = await resolveTargetRuleFiles(emptyDir, { nonInteractive: true, silent: true });
      assert.deepStrictEqual(fallbackFiles, ['AGENTS.md'], 'Non-interactive fallback to AGENTS.md failed');
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }

    // Mock TTY tests for backup confirm, target select, and restore select prompts
    const { promptBackupConfirm, promptBackupTarget } = require('../scripts/acm/uninstall-template.cjs');
    const { promptBackupRestore } = require('../scripts/acm/install-template.cjs');

    {
      const { input, output } = createMockTTY();
      const stop = driveTtyPrompt(input, output, ['\r']);
      try {
        assert.strictEqual(
          await promptBackupConfirm({ input, output, lang: 'en' }),
          true,
          'promptBackupConfirm default Enter did not select true'
        );
      } finally {
        stop();
      }
    }
    {
      const { input, output } = createMockTTY();
      const stop = driveTtyPrompt(input, output, ['n\r']);
      try {
        assert.strictEqual(
          await promptBackupConfirm({ input, output, lang: 'en' }),
          false,
          'promptBackupConfirm n did not select false'
        );
      } finally {
        stop();
      }
    }
    {
      const { input, output } = createMockTTY();
      const stop = driveTtyPrompt(input, output, ['\x03']);
      try {
        assert.strictEqual(
          await promptBackupConfirm({ input, output, lang: 'en' }),
          null,
          'promptBackupConfirm Ctrl+C did not return null'
        );
      } finally {
        stop();
      }
    }
    {
      const { input, output } = createMockTTY();
      const stop = driveTtyPrompt(input, output, ['\r']);
      try {
        assert.strictEqual(
          await promptBackupTarget({ input, output, lang: 'en', branch: 'acm-backups' }),
          'local',
          'promptBackupTarget default Enter did not select local'
        );
      } finally {
        stop();
      }
    }
    {
      const { input, output } = createMockTTY();
      const stop = driveTtyPrompt(input, output, ['\x1b[B', '\r']);
      try {
        assert.strictEqual(
          await promptBackupTarget({ input, output, lang: 'en', branch: 'acm-backups' }),
          'git',
          'promptBackupTarget Down+Enter did not select git'
        );
      } finally {
        stop();
      }
    }
    {
      const { input, output } = createMockTTY();
      const stop = driveTtyPrompt(input, output, ['\x03']);
      try {
        assert.strictEqual(
          await promptBackupTarget({ input, output, lang: 'en', branch: 'acm-backups' }),
          null,
          'promptBackupTarget Ctrl+C did not return null'
        );
      } finally {
        stop();
      }
    }

    const sampleBackups = [
      {
        source: 'local',
        name: '.acm-backup-20261125_120000.zip',
        format: 'zip',
        sizeBytes: 2048,
        createdAt: '2026-11-25T12:00:00.000Z',
      },
    ];
    {
      const { input, output } = createMockTTY();
      const stop = driveTtyPrompt(input, output, ['\r']);
      try {
        const selected = await promptBackupRestore(sampleBackups, { input, output, lang: 'en' });
        assert.strictEqual(selected && selected.name, sampleBackups[0].name, 'promptBackupRestore default Enter failed');
      } finally {
        stop();
      }
    }
    {
      const { input, output } = createMockTTY();
      const stop = driveTtyPrompt(input, output, ['\x1b[B', '\r']);
      try {
        assert.strictEqual(
          await promptBackupRestore(sampleBackups, { input, output, lang: 'en' }),
          false,
          'promptBackupRestore fresh option did not return false'
        );
      } finally {
        stop();
      }
    }
    {
      const { input, output } = createMockTTY();
      const stop = driveTtyPrompt(input, output, ['\x03']);
      try {
        assert.strictEqual(
          await promptBackupRestore(sampleBackups, { input, output, lang: 'en' }),
          null,
          'promptBackupRestore Ctrl+C did not return null'
        );
      } finally {
        stop();
      }
    }

    console.log('[PASS] @clack/prompts rule multiselect, backup prompts, cancel, and fallback verified.');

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

      const dualCommitRes = runCliSpawn(['commit'], customDir);
      assert.strictEqual(dualCommitRes.status, 0, `Dual/shared task commit failed: ${dualCommitRes.stderr || dualCommitRes.stdout}`);

      const afterDualStatus = runGitFast(customDir, ['status', '--porcelain']);
      assert.ok(afterDualStatus.includes('nested/AGENTS.md'), 'nested/AGENTS.md was wrongly matched by root AGENTS.md');

      const afterDualCompleted = fs.readFileSync(path.join(customDir, '.agents', 'acm', 'task', 'task-completed.md'), 'utf-8');
      assert.ok(afterDualCompleted.includes('**TSK-1.'), 'TSK-1 archive missing');
      assert.ok(afterDualCompleted.includes('**TSK-2.'), 'Shared trailing task TSK-2 archive missing');
      console.log('[PASS] Custom rule rollback, .gitignore preservation, root isolation, and shared task archive verified.');
    } finally {
      fs.rmSync(customDir, { recursive: true, force: true });
    }

    // 4-11. Regression suite (C1 temp-index rm --cached, H1 JSX props, H2 functions, L1 .gitignore preservation, C02 branch validation)
    console.log('[Stage 9] Regression verification (C1, H1/H2, L1, C02)');
    const { tryResolveJsxProps, tryResolveFunctionBlocks, isValidBranchName } = require('../scripts/acm/smart-pull.cjs');
    assert.strictEqual(isValidBranchName('feature/ok-1'), true, 'C02 valid branch rejected');
    assert.strictEqual(isValidBranchName('--upload-pack=evil'), false, 'C02 leading dash branch flag not blocked');
    assert.strictEqual(isValidBranchName('main;whoami'), false, 'C02 invalid branch name not blocked');
    assert.strictEqual(isValidBranchName('main && echo pwn'), false, 'C02 shell metachar branch name not blocked');
    assert.strictEqual(
      tryResolveJsxProps('<Button className="btn primary" onClick={a}>', '<Button className="btn primary" disabled>'),
      '<Button className="btn primary" disabled onClick={a}>',
      'H1 JSX props merge failed'
    );
    assert.strictEqual(
      tryResolveJsxProps('<Button variant="primary">', '<Button variant="secondary">'),
      null,
      'H1 conflicting JSX props should return null'
    );
    assert.strictEqual(
      tryResolveJsxProps('<Button className="btn primary">', '<Button className="btn secondary">'),
      null,
      'H1 conflicting spaced JSX props should return null'
    );
    assert.strictEqual(
      tryResolveFunctionBlocks('if (a) { return 1; }', 'if (b) { return 2; }'),
      null,
      'H2 control flow statement mistaken for method'
    );
    assert.strictEqual(
      tryResolveFunctionBlocks('function foo() { return 1; }', 'function foo() { return 2; }'),
      null,
      'H2 duplicate function name should return null'
    );
    assert.strictEqual(
      tryResolveFunctionBlocks('function foo() {}', 'function bar() {}'),
      'function bar() {}\n\nfunction foo() {}',
      'H2 distinct functions merge failed'
    );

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
        runGitFast(l1Dir, ['add', '.gitignore']);
        runGitFast(l1Dir, ['commit', '-q', '-m', 'init']);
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

      const regCommitRes = runCliSpawn(['commit'], regDir);
      assert.strictEqual(regCommitRes.status, 0, `C1 commit failed: ${regCommitRes.stderr || regCommitRes.stdout}`);

      const regPostStatus = runGitFast(regDir, ['status', '--porcelain=v1', '-uall']);
      assert.strictEqual(regPostStatus, '', `C1 working tree not clean:\n${regPostStatus}`);
      const trackedTaskFiles = runGitFast(regDir, ['ls-files', '.agents/task']);
      assert.strictEqual(trackedTaskFiles, '', 'C1 .agents/task/ re-tracked into Git');
      assert.ok(fs.existsSync(path.join(regDir, '.agents', 'task', 'task.md')), 'C1 local task.md deleted');
    } finally {
      fs.rmSync(regDir, { recursive: true, force: true });
    }
    console.log('[PASS] Regression checks (C1, H1/H2, L1) passed.');

    // 4-12. Stage 10: i18n EN/KO install, interactive promptLanguage, Korean E2E & drift-free uninstall
    console.log('[Stage 10] i18n (EN/KO) interactive promptLanguage, --lang=ko lifecycle, and postinstall ACM_LANG=ko');
    const { promptLanguage } = require('../scripts/acm/install-template.cjs');

    // Interactive promptLanguage via mock TTY: default Enter -> 'en'
    {
      const { input, output } = createMockTTY();
      const stop = driveTtyPrompt(input, output, ['\r']);
      try {
        assert.strictEqual(
          await promptLanguage({ input, output }),
          'en',
          'promptLanguage default Enter did not select en'
        );
      } finally {
        stop();
      }
    }

    // Interactive promptLanguage via mock TTY: Down + Enter -> 'ko'
    {
      const { input, output } = createMockTTY();
      const stop = driveTtyPrompt(input, output, ['\x1b[B', '\r']);
      try {
        assert.strictEqual(
          await promptLanguage({ input, output }),
          'ko',
          'promptLanguage Down+Enter did not select ko'
        );
      } finally {
        stop();
      }
    }

    // Interactive promptLanguage via mock TTY: Ctrl+C -> null
    {
      const { input, output } = createMockTTY();
      const stop = driveTtyPrompt(input, output, ['\x03']);
      try {
        assert.strictEqual(
          await promptLanguage({ input, output }),
          null,
          'promptLanguage Ctrl+C did not return null'
        );
      } finally {
        stop();
      }
    }

    // Invalid --lang rejection
    const invalidLangRes = await runAcmInProcess(['init', '--lang=fr', '--non-interactive'], tempDir);
    assert.strictEqual(invalidLangRes.status, 1, 'Invalid --lang=fr should exit with code 1');

    // Full Korean install -> commit -> auto-detected uninstall
    const koDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-ko-e2e-'));
    try {
      initGitRepoFast(koDir);
      fs.writeFileSync(path.join(koDir, 'package.json'), JSON.stringify({ name: 'ko-app', version: '1.0.0', scripts: {} }, null, 2));
      fs.writeFileSync(path.join(koDir, 'README.md'), '# Korean E2E\n');
      runGitFast(koDir, ['add', '.']);
      runGitFast(koDir, ['commit', '-q', '-m', 'chore: init']);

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

      const koStatusRes = runCliSpawn(['status', '--compact'], koDir);
      assert.strictEqual(koStatusRes.status, 0, 'Korean status --compact failed');
      assert.ok(koStatusRes.stdout.includes('[작업 단위 커밋 현황]'), 'Korean status --compact output expected');

      const koAddRes = await runAcmInProcess(['task', 'add', '--lang=ko', '--stdin', '--json'], koDir, {
        input: JSON.stringify({
          code: 'TSK-1',
          title: '한국어 온보딩 및 거버넌스 반영',
          status: 'ready',
          purpose: '한국어 모드 커밋 및 자동 이관 검증',
          results: ['`AGENTS.md`, `scripts/`: 한국어 템플릿 주입 및 커밋 검증'],
          targets: ['package.json', 'AGENTS.md', '.gitignore', 'scripts/'],
        }),
      });
      assert.strictEqual(koAddRes.status, 0, `Korean task add failed: ${koAddRes.stderr || koAddRes.stdout}`);

      const koCommitRes = runCliSpawn(['commit'], koDir);
      assert.strictEqual(koCommitRes.status, 0, `Korean commit failed: ${koCommitRes.stderr || koCommitRes.stdout}`);
      assert.ok(koCommitRes.stdout.includes('[성공] 커밋 완료!'), 'Korean commit output missing');

      const koShowDone = await runAcmInProcess(['task', 'show', 'TSK-1', '--json'], koDir);
      assert.strictEqual(koShowDone.status, 0, koShowDone.stderr);
      const koDoneObj = JSON.parse(koShowDone.stdout);
      assert.strictEqual(koDoneObj.status, 'done');
      assert.ok(koDoneObj.commitSha, 'Korean SQLite commitSha missing');
      assert.ok(!fs.existsSync(path.join(koDir, '.agents', 'acm', 'task', 'task-completed.md')), 'Korean default sqlite commit should not create task-completed.md');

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
    console.log('[PASS] i18n EN/KO interactive prompt, --lang=ko lifecycle, drift-free uninstall, and ACM_LANG=ko postinstall verified.');

    // 4-14. Stage 12: Non-interactive terminal detection, mock TTY uninstall, and readline EOF safety
    console.log('[Stage 12] Non-interactive terminal detection, mock TTY uninstall, and readline EOF safety');
    const {
      isInteractiveTerminal,
      promptConfirm: promptRuleConfirm,
    } = require('../scripts/acm/sync-agent-rules.cjs');
    const {
      install: runInstallApi,
      promptStorageProvider,
    } = require('../scripts/acm/install-template.cjs');
    const {
      uninstall: runUninstallApi,
      promptConfirm: promptUninstallConfirm,
    } = require('../scripts/acm/uninstall-template.cjs');

    {
      const { input, output } = createMockTTY();
      assert.strictEqual(isInteractiveTerminal({ input, output, env: {} }), true, 'Mock TTY should be interactive');
      assert.strictEqual(
        isInteractiveTerminal({ input, output, env: {}, nonInteractive: true, forceInteractive: true, isInteractive: true }),
        false,
        'nonInteractive must override forceInteractive and isInteractive'
      );
      assert.strictEqual(
        isInteractiveTerminal({ input, output, env: { ACM_NON_INTERACTIVE: '1' } }),
        false,
        'ACM_NON_INTERACTIVE=1 should disable interactive mode'
      );
      assert.strictEqual(
        isInteractiveTerminal({ input, output, env: { CI: 'true' } }),
        false,
        'CI=true should disable interactive mode'
      );
      assert.strictEqual(
        isInteractiveTerminal({ input, output, env: { GITHUB_ACTIONS: 'true' } }),
        false,
        'GITHUB_ACTIONS=true should disable interactive mode'
      );
      assert.strictEqual(
        isInteractiveTerminal({ input, output, env: { TERM: 'dumb' } }),
        false,
        'TERM=dumb should disable interactive mode'
      );
      assert.strictEqual(
        isInteractiveTerminal({ input, output, env: { CI: 'true' }, forceInteractive: true }),
        true,
        'forceInteractive should override CI env when nonInteractive is not set'
      );
    }

    // Mock TTY uninstall with nonInteractive: true skips prompts, creates zip backup, and preserves MODIFIED rule
    const ttyUninstallDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-tty-noninteractive-'));
    try {
      await runInstallApi(ttyUninstallDir, { nonInteractive: true, noRestoreBackup: true, lang: 'en' });
      const agentsPath = path.join(ttyUninstallDir, 'AGENTS.md');
      const agentsContent = fs.readFileSync(agentsPath, 'utf-8');
      fs.writeFileSync(
        agentsPath,
        agentsContent.replace('<!-- ACM_GOVERNANCE_END -->', '\n7. [User Custom Drift]\n<!-- ACM_GOVERNANCE_END -->'),
        'utf-8'
      );

      const { input, output } = createMockTTY();
      const unRes = await runUninstallApi(ttyUninstallDir, {
        nonInteractive: true,
        input,
        output,
        env: {},
      });
      assert.strictEqual(unRes.success, true, 'Mock TTY nonInteractive uninstall should succeed without prompt hang');
      assert.ok(
        unRes.stats.backups.some((b) => b.endsWith('.zip')),
        'Mock TTY nonInteractive uninstall should create default zip backup'
      );
      assert.ok(
        unRes.stats.ruleActions.some((a) => a.status === 'PRESERVED'),
        'nonInteractive uninstall without --force must preserve MODIFIED rule block'
      );
      assert.ok(
        fs.readFileSync(agentsPath, 'utf-8').includes('7. [User Custom Drift]'),
        'Modified AGENTS.md governance block was unexpectedly deleted'
      );
      assert.ok(!fs.existsSync(path.join(ttyUninstallDir, '.agents', 'acm')), '.agents/acm should be removed');
    } finally {
      fs.rmSync(ttyUninstallDir, { recursive: true, force: true });
    }

    // Early EOF (.end()) on all readline fallback prompts resolves cleanly without hanging
    {
      const { input, output } = createMockTTY();
      const p = promptLanguage({ useClack: false, input, output });
      input.end();
      assert.strictEqual(await p, null, 'promptLanguage fallback should return null on EOF');
    }
    {
      const { input, output } = createMockTTY();
      const p = promptStorageProvider({ useClack: false, input, output, lang: 'en' });
      input.end();
      assert.strictEqual(await p, null, 'promptStorageProvider fallback should return null on EOF');
    }
    {
      const { input, output } = createMockTTY();
      const p = promptCustomRuleFile({ useClack: false, input, output, silent: true, lang: 'en' });
      input.end();
      assert.strictEqual(await p, null, 'promptCustomRuleFile fallback should return null on EOF');
    }
    {
      const { input, output } = createMockTTY();
      const p = promptUninstallConfirm('Confirm? ', { input, output });
      input.end();
      assert.strictEqual(await p, false, 'uninstall promptConfirm should return false on EOF');
    }
    {
      const { input, output } = createMockTTY();
      const p = promptRuleConfirm('Confirm? ', { input, output });
      input.end();
      assert.strictEqual(await p, false, 'rules promptConfirm should return false on EOF');
    }

    // smart-pull promptUserResolution EOF safety & group-status non-interactive check
    const { promptUserResolution } = require('../scripts/acm/smart-pull.cjs');
    {
      const { input, output } = createMockTTY();
      const p = promptUserResolution('ours', 'theirs', 'src/a.js', 1, { input, output, silent: true });
      input.end();
      assert.strictEqual(await p, null, 'promptUserResolution should return null on EOF');
    }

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
      const nestedDir = path.join(hookAndStatusDir, 'a', 'b', 'c');
      fs.mkdirSync(nestedDir, { recursive: true });

      const sqliteTranscript = path.join(hookAndStatusDir, 'transcript-sqlite.jsonl');
      fs.writeFileSync(sqliteTranscript, Buffer.alloc(600 * 1024, 'a'));
      const crypto = require('crypto');
      createdStateFiles.push(
        path.join(os.tmpdir(), `acm_token_monitor_${crypto.createHash('md5').update(sqliteTranscript).digest('hex').slice(0, 12)}.json`)
      );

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

      // Switch to ko + markdown mode and verify markdown alert branch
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
      const hookMdRes = spawnSync(hookCmd, {
        cwd: nestedDir,
        input: JSON.stringify({ transcriptPath: mdTranscript }),
        encoding: 'utf-8',
        shell: true,
      });
      assert.strictEqual(hookMdRes.status, 0, `hooks.json markdown command failed: ${hookMdRes.stderr}`);
      const hookMdOut = JSON.parse(hookMdRes.stdout.trim());
      assert.ok(
        hookMdOut.injectSteps && hookMdOut.injectSteps[0].ephemeralMessage.includes('/태스크(task.md)'),
        `Expected Korean markdown hook message, got: ${hookMdRes.stdout}`
      );

      // Running hooks.json command in directory without ACM must exit 0 with valid JSON ({})
      const hookEmptyRes = spawnSync(hookCmd, {
        cwd: emptyHookDir,
        input: JSON.stringify({}),
        encoding: 'utf-8',
        shell: true,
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
    console.log('[PASS] Non-interactive terminal detection, mock TTY uninstall, and readline EOF safety verified.');

    // 4-15. Stage 13: Monorepo / parent .git directory support (repo/.git with ACM in repo/apps/web)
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

    // 4-17. Stage 15: Composable rules matrix, Activation Guard, and multi-agent adapters
    console.log('[Stage 15] Composable rule matrix, Activation Guard, and multi-agent rule adapters');
    const { composeGovernanceRule } = require('../scripts/acm/rule-composer.cjs');
    const { scanPresetRules: scanRulesForAdapters } = require('../scripts/acm/sync-agent-rules.cjs');

    const enSqliteOnly = composeGovernanceRule({ lang: 'en', storageProvider: 'sqlite', markdownProjection: false, hasGit: true, cloudEnabled: false });
    assert.ok(enSqliteOnly.includes('0. [Activation Guard]') && enSqliteOnly.includes('.agents/acm/config.json'));
    assert.ok(enSqliteOnly.includes('never hand-create or hand-edit Markdown memory files'));
    assert.ok(!enSqliteOnly.includes('patterns-index.md'));
    assert.ok(!enSqliteOnly.includes('6. [Cloud Sync]'));

    const koSqliteProjCloud = composeGovernanceRule({ lang: 'ko', storageProvider: 'sqlite', markdownProjection: true, hasGit: false, cloudEnabled: true });
    assert.ok(koSqliteProjCloud.includes('0. [활성화 가드]'));
    assert.ok(koSqliteProjCloud.includes('markdownProjection: true'));
    assert.ok(koSqliteProjCloud.includes('5. [비-Git 완료 게이트]') && !koSqliteProjCloud.includes('npm run acm:commit'));
    assert.ok(koSqliteProjCloud.includes('6. [클라우드 동기화]') && koSqliteProjCloud.includes('acm_cloud_sync'));

    const enMarkdown = composeGovernanceRule({ lang: 'en', storageProvider: 'markdown', markdownProjection: false, hasGit: true, cloudEnabled: false });
    assert.ok(enMarkdown.includes('patterns-index.md') && enMarkdown.includes('ADR Index Map'));

    const adapterDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-multi-agent-'));
    try {
      initGitRepoFast(adapterDir);
      fs.mkdirSync(path.join(adapterDir, '.cursor'), { recursive: true });
      fs.mkdirSync(path.join(adapterDir, '.windsurf'), { recursive: true });
      fs.mkdirSync(path.join(adapterDir, '.github'), { recursive: true });
      fs.mkdirSync(path.join(adapterDir, '.agents', 'rules'), { recursive: true });
      fs.writeFileSync(path.join(adapterDir, '.github', 'copilot-instructions.md'), '# Existing Copilot\n', 'utf-8');
      fs.writeFileSync(path.join(adapterDir, '.agents', 'rules', 'existing-host.md'), '# Host Rule\n', 'utf-8');
      fs.writeFileSync(path.join(adapterDir, 'package.json'), JSON.stringify({ name: 'adapter-app', version: '1.0.0' }, null, 2));

      const scannedAdapters = scanRulesForAdapters(adapterDir);
      assert.ok(scannedAdapters.includes('.cursor/rules/acm-governance.mdc'), 'Failed to detect .cursor/rules/acm-governance.mdc from .cursor/');
      assert.ok(scannedAdapters.includes('.windsurf/rules/acm-governance.md'), 'Failed to detect .windsurf/rules/acm-governance.md from .windsurf/');
      assert.ok(scannedAdapters.includes('.github/copilot-instructions.md'), 'Failed to detect .github/copilot-instructions.md');
      assert.ok(!scannedAdapters.includes('.agents/rules/acm-governance.md'), '.agents/rules/acm-governance.md must not be auto-selected solely from .agents/rules/');

      const multiRuleArg = '.cursor/rules/acm-governance.mdc,.windsurf/rules/acm-governance.md,.github/copilot-instructions.md,CLAUDE.local.md,.agents/rules/acm-governance.md';
      const adapterInitRes = await runAcmInProcess(
        ['init', '--non-interactive', '--no-restore-backup', `--rule-file=${multiRuleArg}`],
        adapterDir
      );
      assert.strictEqual(adapterInitRes.status, 0, adapterInitRes.stderr || adapterInitRes.stdout);

      const cursorMdc = fs.readFileSync(path.join(adapterDir, '.cursor', 'rules', 'acm-governance.mdc'), 'utf-8');
      assert.ok(cursorMdc.startsWith('---') && cursorMdc.includes('alwaysApply: true') && cursorMdc.includes('ACM_GOVERNANCE_START'));
      const windsurfRule = fs.readFileSync(path.join(adapterDir, '.windsurf', 'rules', 'acm-governance.md'), 'utf-8');
      assert.ok(windsurfRule.startsWith('---') && windsurfRule.includes('trigger: always_on') && windsurfRule.includes('ACM_GOVERNANCE_START'));
      const agyLocalRule = fs.readFileSync(path.join(adapterDir, '.agents', 'rules', 'acm-governance.md'), 'utf-8');
      assert.ok(agyLocalRule.startsWith('---') && agyLocalRule.includes('trigger: always_on'));
      assert.ok(fs.existsSync(path.join(adapterDir, 'CLAUDE.local.md')));

      const giAdapter = fs.readFileSync(path.join(adapterDir, '.gitignore'), 'utf-8');
      assert.ok(giAdapter.includes('/CLAUDE.local.md'), 'CLAUDE.local.md not added to .gitignore');
      assert.ok(giAdapter.includes('/.agents/rules/acm-governance.md'), '.agents/rules/acm-governance.md not added to .gitignore');

      const adapterUnRes = await runAcmInProcess(['uninstall', '--force', '--no-backup'], adapterDir);
      assert.strictEqual(adapterUnRes.status, 0, adapterUnRes.stderr || adapterUnRes.stdout);
      assert.ok(!fs.existsSync(path.join(adapterDir, '.cursor', 'rules', 'acm-governance.mdc')), '.cursor/rules/acm-governance.mdc not removed on uninstall');
      assert.ok(!fs.existsSync(path.join(adapterDir, '.windsurf', 'rules', 'acm-governance.md')), '.windsurf/rules/acm-governance.md not removed on uninstall');
      assert.ok(!fs.existsSync(path.join(adapterDir, 'CLAUDE.local.md')), 'CLAUDE.local.md not removed on uninstall');
      assert.ok(!fs.existsSync(path.join(adapterDir, '.agents', 'rules', 'acm-governance.md')), '.agents/rules/acm-governance.md not removed on uninstall');
      const copilotRestored = fs.readFileSync(path.join(adapterDir, '.github', 'copilot-instructions.md'), 'utf-8');
      assert.ok(copilotRestored.includes('# Existing Copilot') && !copilotRestored.includes('ACM_GOVERNANCE_START'));
      if (fs.existsSync(path.join(adapterDir, '.gitignore'))) {
        const giAfterUn = fs.readFileSync(path.join(adapterDir, '.gitignore'), 'utf-8');
        assert.ok(!giAfterUn.includes('/CLAUDE.local.md'));
        assert.ok(!giAfterUn.includes('/.agents/rules/acm-governance.md'));
      }
      console.log('[PASS] Composable rule matrix, Activation Guard, and multi-agent adapters verified.');
    } finally {
      fs.rmSync(adapterDir, { recursive: true, force: true });
    }

    // 4-18. Stage 16: 2-track agent detection, dedicated entry isolation, multiple/unreadable prompts & --agent flag
    console.log('[Stage 16] 2-track agent detection, dedicated isolation, ambiguous prompt, and --agent CLI');
    const { detectProjectAgents, parseAgentFlag } = require('../scripts/acm/agent-profiles.cjs');
    const { resolveInstallTargets } = require('../scripts/acm/sync-agent-rules.cjs');

    // Dedicated track (CLAUDE.md alone, .claude/ alone, GEMINI.md alone, .clinerules alone) never creates AGENTS.md
    for (const setupCase of [
      {
        name: 'claude-md',
        prep: (d) => fs.writeFileSync(path.join(d, 'CLAUDE.md'), '# Existing Claude\n', 'utf-8'),
        expectedRule: 'CLAUDE.md',
        expectedAgent: 'claude',
      },
      {
        name: 'claude-dir',
        prep: (d) => fs.mkdirSync(path.join(d, '.claude'), { recursive: true }),
        expectedRule: 'CLAUDE.md',
        expectedAgent: 'claude',
      },
      {
        name: 'gemini-md',
        prep: (d) => fs.writeFileSync(path.join(d, 'GEMINI.md'), '# Existing Gemini\n', 'utf-8'),
        expectedRule: 'GEMINI.md',
        expectedAgent: 'gemini',
      },
      {
        name: 'cline-dir',
        prep: (d) => fs.mkdirSync(path.join(d, '.roo'), { recursive: true }),
        expectedRule: '.clinerules',
        expectedAgent: 'cline',
      },
    ]) {
      const caseDir = fs.mkdtempSync(path.join(os.tmpdir(), `acm-detect-${setupCase.name}-`));
      try {
        setupCase.prep(caseDir);
        const det = detectProjectAgents(caseDir);
        assert.strictEqual(det.status, 'single', `${setupCase.name} expected single detection`);
        assert.deepStrictEqual(det.agents, [setupCase.expectedAgent]);
        assert.deepStrictEqual(det.ruleFiles, [setupCase.expectedRule]);

        const res = await runAcmInProcess(['init', '--non-interactive', '--no-restore-backup'], caseDir);
        assert.strictEqual(res.status, 0, res.stderr || res.stdout);
        assert.ok(!fs.existsSync(path.join(caseDir, 'AGENTS.md')), `${setupCase.name} must NOT create AGENTS.md`);
        assert.ok(!fs.existsSync(path.join(caseDir, '.agents', 'hooks.json')), `${setupCase.name} must NOT create hooks.json`);
        assert.ok(!fs.existsSync(path.join(caseDir, '.agents', 'rules')), `${setupCase.name} must NOT create .agents/rules`);
        const entryContent = fs.readFileSync(path.join(caseDir, setupCase.expectedRule), 'utf-8');
        assert.ok(entryContent.includes('.agents/acm/ACM_GOVERNANCE.md') && entryContent.includes('[Activation Guard]'));
        assert.ok(!entryContent.includes('[3-Tier Memory & Immutable IDs]'), `${setupCase.expectedRule} should contain pointer only`);
        assert.ok(
          fs.readFileSync(path.join(caseDir, '.agents', 'acm', 'ACM_GOVERNANCE.md'), 'utf-8').includes('[3-Tier Memory & Immutable IDs]')
        );
      } finally {
        fs.rmSync(caseDir, { recursive: true, force: true });
      }
    }

    // Standard track (.cursor/ alone, .github/copilot-instructions.md alone) routes to AGENTS.md pointer only
    for (const stdName of ['.cursor', '.windsurf', '.github/copilot-instructions.md']) {
      const stdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-detect-std-'));
      try {
        if (stdName.endsWith('.md')) {
          fs.mkdirSync(path.join(stdDir, '.github'), { recursive: true });
          fs.writeFileSync(path.join(stdDir, stdName), '# Copilot\n', 'utf-8');
        } else {
          fs.mkdirSync(path.join(stdDir, stdName), { recursive: true });
        }
        const det = detectProjectAgents(stdDir);
        assert.strictEqual(det.status, 'single', `${stdName} expected single standard detection`);
        assert.deepStrictEqual(det.agents, ['standard']);
        assert.deepStrictEqual(det.ruleFiles, ['AGENTS.md']);

        const res = await runAcmInProcess(['init', '--non-interactive', '--no-restore-backup'], stdDir);
        assert.strictEqual(res.status, 0, res.stderr || res.stdout);
        assert.ok(fs.existsSync(path.join(stdDir, 'AGENTS.md')), `${stdName} should apply pointer to AGENTS.md`);
        assert.ok(!fs.existsSync(path.join(stdDir, '.cursor', 'rules', 'acm-governance.mdc')), 'Should not create .cursor/rules/acm-governance.mdc by default');
      } finally {
        fs.rmSync(stdDir, { recursive: true, force: true });
      }
    }

    // Multiple agents (CLAUDE.md + AGENTS.md): interactive prompts pre-checked; non-interactive safely falls back to AGENTS.md
    const multiDetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-detect-multi-'));
    try {
      fs.writeFileSync(path.join(multiDetDir, 'CLAUDE.md'), '# Team Claude\n', 'utf-8');
      fs.writeFileSync(path.join(multiDetDir, 'AGENTS.md'), '# Team Agents\n', 'utf-8');
      const detMulti = detectProjectAgents(multiDetDir);
      assert.strictEqual(detMulti.status, 'multiple');
      assert.ok(detMulti.agents.includes('claude') && detMulti.agents.includes('standard'));

      {
        const { input, output } = createMockTTY();
        const stop = driveTtyPrompt(input, output, ['\r']);
        try {
          const interactiveRes = await resolveInstallTargets(multiDetDir, {
            input,
            output,
            env: {},
            silent: true,
            lang: 'en',
          });
          assert.ok(interactiveRes && interactiveRes.ruleFiles.includes('AGENTS.md') && interactiveRes.ruleFiles.includes('CLAUDE.md'));
          assert.strictEqual(interactiveRes.source, 'prompt');
        } finally {
          stop();
        }
      }

      const nonIntMultiRes = await runAcmInProcess(['init', '--non-interactive', '--no-restore-backup'], multiDetDir);
      assert.strictEqual(nonIntMultiRes.status, 0, nonIntMultiRes.stderr || nonIntMultiRes.stdout);
      assert.strictEqual(fs.readFileSync(path.join(multiDetDir, 'CLAUDE.md'), 'utf-8'), '# Team Claude\n', 'Non-interactive ambiguous fallback must not alter CLAUDE.md');
      assert.ok(fs.readFileSync(path.join(multiDetDir, 'AGENTS.md'), 'utf-8').includes('.agents/acm/ACM_GOVERNANCE.md'));
    } finally {
      fs.rmSync(multiDetDir, { recursive: true, force: true });
    }

    // Unreadable directory: status === 'unreadable', graceful fallback without crash
    const unreadableDet = detectProjectAgents(tempDir, {
      fsImpl: {
        existsSync: () => true,
        readdirSync: () => {
          const err = new Error('EACCES: permission denied');
          err.code = 'EACCES';
          throw err;
        },
      },
    });
    assert.strictEqual(unreadableDet.status, 'unreadable');
    const unreadableFallback = await resolveInstallTargets(tempDir, {
      nonInteractive: true,
      silent: true,
      fsImpl: {
        existsSync: () => true,
        readdirSync: () => {
          const err = new Error('EACCES: permission denied');
          err.code = 'EACCES';
          throw err;
        },
      },
    });
    assert.deepStrictEqual(unreadableFallback.ruleFiles, ['AGENTS.md']);

    // --agent multi-target CLI & invalid --agent guard
    const agentFlagDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-agent-flag-'));
    try {
      const badAgentRes = runCliSpawn(['init', '--non-interactive', '--agent=nonexistent-ai'], agentFlagDir);
      assert.strictEqual(badAgentRes.status, 1, 'Invalid --agent must exit with status 1');

      const goodAgentRes = await runAcmInProcess(
        ['init', '--non-interactive', '--no-restore-backup', '--agent=claude,gemini'],
        agentFlagDir
      );
      assert.strictEqual(goodAgentRes.status, 0, goodAgentRes.stderr || goodAgentRes.stdout);
      assert.ok(fs.existsSync(path.join(agentFlagDir, 'CLAUDE.md')));
      assert.ok(fs.existsSync(path.join(agentFlagDir, 'GEMINI.md')));
      assert.ok(!fs.existsSync(path.join(agentFlagDir, 'AGENTS.md')), '--agent=claude,gemini must not create AGENTS.md');
      assert.deepStrictEqual(parseAgentFlag('antigravity,claude').ruleFiles, ['AGENTS.md', 'CLAUDE.md']);
    } finally {
      fs.rmSync(agentFlagDir, { recursive: true, force: true });
    }

    console.log('[PASS] Composable rule matrix, 2-track detection, isolated pointers, and --agent CLI verified.');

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
