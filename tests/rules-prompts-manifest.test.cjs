/**
 * tests/rules-prompts-manifest.test.cjs
 *
 * Fast-tier verification suite for:
 * - Distribution manifest, package.json, LICENSE, EN/KO template parity & locale key parity
 * - @clack/prompts interactive TTY multiselect/select/confirm & readline EOF safety
 * - Composable governance rule matrix, Activation Guard, multi-agent adapters, and 2-track detection
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');
const { PassThrough } = require('stream');
const {
  ROOT_DIR,
  initGitRepoFast,
  runCliSpawn,
  runAcmInProcess,
  driveTtyPrompt,
} = require('./helpers/test-env.cjs');

console.log('=== Starting ACM Rules, Prompts, Locale & Manifest Fast Tests ===');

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
  'scripts/acm/search-response.cjs',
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
  'scripts/acm/storage/shadow-mirror.cjs',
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
  'scripts/acm/cloud/diff-engine.cjs',
  'scripts/acm/cloud/bundle-engine.cjs',
  'scripts/acm/cloud/provider-registry.cjs',
  'scripts/acm/cloud/google-client.cjs',
  'scripts/acm/cloud/google-oauth.cjs',
  'scripts/acm/cloud/providers/local-folder.cjs',
  'scripts/acm/cloud/providers/github-vault.cjs',
  'scripts/acm/cloud/providers/google-drive.cjs',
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

// 문서에 적은 MCP 도구와 테스트 스위트 수를 실제 값과 대조한다.
{
  const read = (rel) => fs.readFileSync(path.join(ROOT_DIR, rel), 'utf-8');
  const tools = require('../scripts/acm/mcp-server.cjs').TOOLS.map((tool) => tool.name).sort();
  const toolCounts = (text) => [...text.matchAll(/(\d+) (?:MCP )?tools\b|(\d+)개 (?:MCP )?도구/gi)].map((m) => Number(m[1] || m[2]));
  for (const rel of ['.agents/acm/ACM_GOVERNANCE.md', 'acm-template/.agents/acm/ACM_GOVERNANCE.md', 'acm-template/locales/ko/.agents/acm/ACM_GOVERNANCE.md']) {
    const line = read(rel).split(/\r?\n/).find((l) => /\*\*\d+(?: tools|개 도구)\*\*/.test(l));
    assert.ok(line, `MCP tool list missing: ${rel}`);
    assert.deepStrictEqual(line.match(/acm_[a-z_]+/g).sort(), tools, `MCP tool list is out of date: ${rel}`);
  }
  const suites = fs.readdirSync(path.join(ROOT_DIR, 'tests')).filter((f) => f.endsWith('.test.cjs'));
  const runner = read('tests/run-tests.cjs');
  for (const suite of suites) assert.ok(runner.includes(`'tests/${suite}'`), `suite is not registered in run-tests.cjs: ${suite}`);
  for (const rel of ['README.md', 'README.ko.md', 'docs/assets/stats-light.svg', 'docs/assets/stats-dark.svg']) {
    const badges = read(rel).match(/\b\d+\/\d+(?=(?: Test Suites| 테스트 스위트|<\/text>))/g) || [];
    assert.ok(badges.length > 0, `test suite badge missing: ${rel}`);
    for (const badge of badges) assert.strictEqual(badge, `${suites.length}/${suites.length}`, `test suite badge is out of date: ${rel}`);
  }
  for (const rel of ['README.md', 'README.ko.md', 'docs/assets/stats-light.svg', 'docs/assets/stats-dark.svg',
    'acm-template/.agents/acm/ACM_GOVERNANCE.md', 'acm-template/locales/ko/.agents/acm/ACM_GOVERNANCE.md']) {
    const counts = toolCounts(read(rel));
    assert.ok(counts.length > 0 && counts.every((n) => n === tools.length), `MCP tool count is out of date: ${rel} (${counts})`);
  }
  console.log('[PASS] Documented MCP tools and test suite counts match the code.');
}

// Governance lower-body fingerprints: registry format + "previous release body is still recognized" guard
{
  const {
    LEGACY_GOVERNANCE_DOC_BODY_HASHES,
    GOVERNANCE_DOC_TEMPLATE_PATHS,
    splitGovernanceDoc,
    getGovernanceDocBody,
    hashGovernanceDocBody,
    isCanonicalGovernanceDocBody,
  } = require('../scripts/acm/acm-manifest.cjs');
  assert.ok(LEGACY_GOVERNANCE_DOC_BODY_HASHES.length > 0, 'legacy governance body hash registry is empty');
  assert.ok(
    LEGACY_GOVERNANCE_DOC_BODY_HASHES.every((h) => /^[0-9a-f]{64}$/.test(h)),
    'legacy governance body hashes must be lowercase SHA-256 hex'
  );
  assert.strictEqual(
    new Set(LEGACY_GOVERNANCE_DOC_BODY_HASHES).size,
    LEGACY_GOVERNANCE_DOC_BODY_HASHES.length,
    'legacy governance body hashes must be unique'
  );
  for (const lang of ['en', 'ko']) {
    const body = getGovernanceDocBody(lang);
    assert.ok(body && body.includes('Canonical Spec'), `template lower body missing for ${lang}`);
    assert.ok(isCanonicalGovernanceDocBody(body), `current ${lang} template body must be canonical`);
    assert.ok(
      isCanonicalGovernanceDocBody(body.replace(/\n/g, '\r\n') + '  \n'),
      `${lang} body fingerprint must ignore CRLF/trailing whitespace`
    );
    assert.ok(!isCanonicalGovernanceDocBody(`${body}\n- [Team Custom] extra rule\n`), `edited ${lang} body must not be canonical`);
    assert.ok(isCanonicalGovernanceDocBody('custom', hashGovernanceDocBody('custom')), 'recorded hash must be honored');
  }

  // Guard: the body shipped in the last commit (HEAD) must stay recognized after a template edit,
  // i.e. whoever changes the template lower body must append the previous hash to the registry.
  const { spawnSync } = require('child_process');
  for (const [lang, absPath] of Object.entries(GOVERNANCE_DOC_TEMPLATE_PATHS)) {
    const rel = path.relative(ROOT_DIR, absPath).replace(/\\/g, '/');
    const res = spawnSync('git', ['show', `HEAD:${rel}`], { cwd: ROOT_DIR, encoding: 'utf-8' });
    if (res.status !== 0 || !res.stdout) {
      console.log(`[SKIP] git HEAD lookup unavailable for ${rel}; legacy hash guard skipped.`);
      continue;
    }
    const headParts = splitGovernanceDoc(res.stdout);
    if (!headParts) continue;
    assert.ok(
      isCanonicalGovernanceDocBody(headParts.body),
      `HEAD ${lang} template lower body (${hashGovernanceDocBody(headParts.body)}) is not recognized: ` +
        'append it to LEGACY_GOVERNANCE_DOC_BODY_HASHES in scripts/acm/acm-manifest.cjs'
    );
  }
  console.log('[PASS] Governance lower-body fingerprint registry and HEAD-release guard verified.');
}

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

async function runTests() {
  const createMockTTY = () => {
    const input = new PassThrough();
    const output = new PassThrough();
    input.isTTY = true;
    input.setRawMode = () => input;
    output.isTTY = true;
    return { input, output };
  };

  // 4. @clack/prompts interactive multiselect & non-interactive fallback
  console.log('[Stage 1] @clack/prompts interactive multiselect, backup prompts, cancel, and fallback verification');
  const {
    loadClack,
    promptCustomRuleFile,
    resolveTargetRuleFiles,
    resolveInstallTargets,
    isInteractiveTerminal,
    promptConfirm: promptRuleConfirm,
  } = require('../scripts/acm/sync-agent-rules.cjs');
  const {
    install: runInstallApi,
    promptLanguage,
    promptStorageProvider,
    promptBackupRestore,
  } = require('../scripts/acm/install-template.cjs');
  const {
    uninstall: runUninstallApi,
    promptConfirm: promptUninstallConfirm,
    promptBackupConfirm,
    promptBackupTarget,
  } = require('../scripts/acm/uninstall-template.cjs');

  const clack = await loadClack();
  assert.ok(clack && typeof clack.multiselect === 'function', '@clack/prompts dynamic import failed');
  assert.ok(typeof clack.intro === 'function' && typeof clack.spinner === 'function', '@clack/prompts API missing');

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

  // Interactive promptLanguage via mock TTY: default Enter -> 'en', Down+Enter -> 'ko', Ctrl+C -> null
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
  const invalidLangDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-invalid-lang-'));
  try {
    const invalidLangRes = await runAcmInProcess(['init', '--lang=fr', '--non-interactive'], invalidLangDir);
    assert.strictEqual(invalidLangRes.status, 1, 'Invalid --lang=fr should exit with code 1');
  } finally {
    fs.rmSync(invalidLangDir, { recursive: true, force: true });
  }

  console.log('[PASS] @clack/prompts rule multiselect, backup/language prompts, cancel, and fallback verified.');

  // 5. Non-interactive terminal detection, mock TTY uninstall, and readline EOF safety
  console.log('[Stage 2] Non-interactive terminal detection, mock TTY uninstall, and readline EOF safety');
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

  const { promptUserResolution } = require('../scripts/acm/smart-pull.cjs');
  {
    const { input, output } = createMockTTY();
    const p = promptUserResolution('ours', 'theirs', 'src/a.js', 1, { input, output, silent: true });
    input.end();
    assert.strictEqual(await p, null, 'promptUserResolution should return null on EOF');
  }
  console.log('[PASS] Non-interactive terminal detection, mock TTY uninstall, and readline EOF safety verified.');

  // 6. Composable rules matrix, Activation Guard, and multi-agent adapters
  console.log('[Stage 3] Composable rule matrix, Activation Guard, and multi-agent rule adapters');
  const { composeGovernanceRule } = require('../scripts/acm/rule-composer.cjs');
  const { scanPresetRules: scanRulesForAdapters } = require('../scripts/acm/sync-agent-rules.cjs');

  // Compact marker block (v0.9+): working rules only; the Activation Guard lives in the entry pointer.
  const enSqliteOnly = composeGovernanceRule({ lang: 'en', storageProvider: 'sqlite', markdownProjection: false, hasGit: true, cloudEnabled: false });
  assert.ok(!enSqliteOnly.includes('[Activation Guard]'), 'compact block must not repeat the pointer Activation Guard');
  assert.ok(enSqliteOnly.includes('never hand-edit Markdown memory files'));
  assert.ok(enSqliteOnly.includes('* [Conditional Spec]') && enSqliteOnly.includes('* [CLI Quick Reference]'));
  assert.ok(enSqliteOnly.includes('`acm task update TSK-X --status=ready') && enSqliteOnly.includes('`acm commit`'));
  assert.ok(!enSqliteOnly.includes('patterns-index.md'));
  assert.ok(!enSqliteOnly.includes('[Cloud Sync]'));
  // 6번 L2 지식 규칙: 착수 시 관련 지식 확인, ready·커밋 시 후보 판정 후 승인 기반 기록
  assert.ok(enSqliteOnly.includes('6. [L2 Knowledge]') && enSqliteOnly.includes('only after approval'));
  const enPreKnowledge = composeGovernanceRule(
    { lang: 'en', storageProvider: 'sqlite', markdownProjection: false, hasGit: true, cloudEnabled: true },
    { legacyNoKnowledgeLine: true }
  );
  assert.ok(!enPreKnowledge.includes('[L2 Knowledge]') && enPreKnowledge.includes('6. [Cloud Sync]'), 'pre-knowledge block keeps cloud as rule 6');

  const koSqliteProjCloud = composeGovernanceRule({ lang: 'ko', storageProvider: 'sqlite', markdownProjection: true, hasGit: false, cloudEnabled: true });
  assert.ok(!koSqliteProjCloud.includes('[활성화 가드]'));
  assert.ok(koSqliteProjCloud.includes('markdownProjection: true'));
  assert.ok(koSqliteProjCloud.includes('5. [비-Git 완료 게이트]') && !koSqliteProjCloud.includes('acm commit'));
  assert.ok(koSqliteProjCloud.includes('`acm task complete TSK-X`'), 'non-Git CLI reference must use task complete');
  assert.ok(koSqliteProjCloud.includes('6. [L2 지식]'), 'ko block must include the L2 knowledge rule');
  assert.ok(koSqliteProjCloud.includes('7. [클라우드 동기화]') && koSqliteProjCloud.includes('acm_cloud_sync'));
  assert.ok(koSqliteProjCloud.includes('* [조건부 상세 규격]') && koSqliteProjCloud.includes('* [CLI 빠른 참조]'));

  const localRuntime = composeGovernanceRule({ lang: 'en', storageProvider: 'sqlite', hasGit: true, runtimeRoot: 'scripts/acm' });
  assert.ok(localRuntime.includes('`npm run acm -- task list`') && localRuntime.includes('`npm run acm:commit`'));

  const {
    getAllValidGovernanceBodies,
    composeGovernancePointer,
    GOVERNANCE_BLOCK_MAX_LINES,
  } = require('../scripts/acm/rule-composer.cjs');
  const validBodies = new Set(getAllValidGovernanceBodies());
  const govEndMarker = '<!-- ACM_GOVERNANCE_END -->';

  // Every profile's marker block (with its start/end marker lines) fits in the range the pointer tells
  // agents to read, stays far below the full document, and never embeds the literal end marker.
  for (const lang of ['en', 'ko']) {
    for (const [storageProvider, markdownProjection] of [['sqlite', false], ['sqlite', true], ['markdown', false]]) {
      for (const hasGit of [true, false]) {
        for (const cloudEnabled of [false, true]) {
          for (const runtimeRoot of ['global', '.agents/acm/runtime', 'scripts/acm']) {
            const profile = { lang, storageProvider, markdownProjection, hasGit, cloudEnabled, runtimeRoot };
            const body = composeGovernanceRule(profile);
            const tag = JSON.stringify(profile);
            assert.ok(body.split('\n').length + 2 <= GOVERNANCE_BLOCK_MAX_LINES, `marker block exceeds ${GOVERNANCE_BLOCK_MAX_LINES} lines: ${tag}`);
            assert.ok(Buffer.byteLength(body, 'utf-8') <= 3800, `marker block exceeds 3800 bytes: ${tag}`);
            assert.ok(!body.includes(govEndMarker), `marker block must not embed the end marker: ${tag}`);
            assert.ok(validBodies.has(body), `current marker block must be valid: ${tag}`);
            assert.match(body, /네이티브|native planning/);
            assert.match(body, /Markdown 대화|structured Markdown in chat/);
            assert.doesNotMatch(body, /implementation_plan\.md|walkthrough\.md/);
            assert.match(body, /파일·함수별 변경 순서.*기대 결과|file\/function changes in order.*expected results/);
            assert.match(body, /--group/);
            // 완료 보고 시 커밋 여부도 함께 묻고, 동의하면 해당 태스크만 커밋한다. 비-Git에서는 커밋을 묻지 않는다.
            const asksCommit = lang === 'ko' ? '완료 여부와 커밋 여부를 매번 함께 묻고' : 'if complete AND whether to commit now';
            assert.strictEqual(body.includes(asksCommit), hasGit, `commit question must follow Git availability: ${tag}`);
            const commitOne = runtimeRoot === 'global' ? 'acm commit --commit=TSK-X' : 'npm run acm:commit -- --commit=TSK-X';
            assert.strictEqual(body.includes(`\`${commitOne}\``), hasGit, `single-task commit command must follow Git availability: ${tag}`);
            // 유형·범위 지정 안내를 넣기 전 본문도 수정된 규칙으로 오인하지 않는다.
            const beforeLabel = composeGovernanceRule(profile, { legacyCommitLabel: true });
            assert.strictEqual(body.includes('--type'), hasGit, `commit type hint must follow Git availability: ${tag}`);
            assert.ok(!beforeLabel.includes('--type') && validBodies.has(beforeLabel), tag);
            const beforeCommitQuestion = composeGovernanceRule(profile, { legacyCommitQuestion: true });
            assert.ok(beforeCommitQuestion !== body && !beforeCommitQuestion.includes(asksCommit) && validBodies.has(beforeCommitQuestion), tag);
            const beforeLinks = composeGovernanceRule(profile, { legacyLinks: true });
            assert.ok(beforeLinks !== body && validBodies.has(beforeLinks), tag);
            assert.ok(body.includes(lang === 'ko' ? '최대 5건' : 'max 5'), tag);
            const beforeGroups = composeGovernanceRule(profile, { legacyBeforeGroups: true });
            assert.ok(!beforeGroups.includes('--group') && validBodies.has(beforeGroups), tag);
            const brief = composeGovernanceRule(profile, { legacyBriefPlan: true });
            assert.ok(brief !== body && validBodies.has(brief), tag);
            assert.ok(Buffer.byteLength(body) <= Buffer.byteLength(brief), tag);
            const previous = composeGovernanceRule(profile, { legacyReporting: true });
            assert.ok(previous.includes('walkthrough.md') && validBodies.has(previous), `previous execution gate must stay valid: ${tag}`);
            assert.ok(
              validBodies.has(composeGovernanceRule(profile, { legacyNoKnowledgeLine: true })),
              `pre-knowledge-rule compact block must stay valid: ${tag}`
            );
            // Pre-v0.9 long marker blocks must stay EXACT_MATCH so `acm update` upgrades them.
            assert.ok(validBodies.has(composeGovernanceRule(profile, { legacyComposition: true })), `legacy v0.8 block must stay valid: ${tag}`);
          }
        }
      }
    }
    const pointer = composeGovernancePointer(lang);
    assert.ok(pointer.includes(`${GOVERNANCE_BLOCK_MAX_LINES}`) && !pointer.includes(govEndMarker), `${lang} pointer must name the read range without the literal end marker`);
    assert.ok(validBodies.has(composeGovernancePointer(lang, { legacyPointer: true })), `${lang} legacy pointer must stay valid`);
  }

  // google-drive 이전 6번 규칙 본문(legacyCloudLine)도 유효 본문으로 인정되어 drift 오탐이 없어야 한다.
  for (const lang of ['en', 'ko']) {
    for (const runtimeRoot of ['global', 'scripts/acm']) {
      const profile = { lang, storageProvider: 'sqlite', markdownProjection: false, hasGit: true, cloudEnabled: true, runtimeRoot };
      const legacyCloud = composeGovernanceRule(profile, { legacyComposition: true, legacyCloudLine: true });
      assert.ok(!legacyCloud.includes('google-drive'), 'legacy cloud rule must keep the pre-google-drive wording');
      assert.ok(validBodies.has(legacyCloud), `legacy cloud rule body must stay valid (${lang}, ${runtimeRoot})`);
      const legacyCurrentCloud = composeGovernanceRule(profile, { legacyComposition: true });
      assert.ok(legacyCurrentCloud.includes('`google-drive` appDataFolder'), 'v0.8 cloud rule must list the google-drive provider');
      assert.ok(validBodies.has(legacyCurrentCloud), `v0.8 cloud rule body must be valid (${lang}, ${runtimeRoot})`);
    }
  }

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

  // 7. 2-track agent detection, dedicated entry isolation, multiple/unreadable prompts & --agent flag
  console.log('[Stage 4] 2-track agent detection, dedicated isolation, ambiguous prompt, and --agent CLI');
  const { detectProjectAgents, parseAgentFlag } = require('../scripts/acm/agent-profiles.cjs');

  // detectedRule: project detection result (unchanged). pointerRule: file that receives the pointer
  // under single-pointer placement. bridgeRule: one-line `@AGENTS.md` bridge for agents that do not
  // read AGENTS.md (Claude/Gemini without an entry file). AGENTS.md readers (Cline/Roo) use AGENTS.md.
  for (const setupCase of [
    {
      name: 'claude-md',
      prep: (d) => fs.writeFileSync(path.join(d, 'CLAUDE.md'), '# Existing Claude\n', 'utf-8'),
      detectedRule: 'CLAUDE.md',
      pointerRule: 'CLAUDE.md',
      bridgeRule: null,
      expectedAgent: 'claude',
    },
    {
      name: 'claude-dir',
      prep: (d) => fs.mkdirSync(path.join(d, '.claude'), { recursive: true }),
      detectedRule: 'CLAUDE.md',
      pointerRule: 'AGENTS.md',
      bridgeRule: 'CLAUDE.md',
      expectedAgent: 'claude',
    },
    {
      name: 'gemini-md',
      prep: (d) => fs.writeFileSync(path.join(d, 'GEMINI.md'), '# Existing Gemini\n', 'utf-8'),
      detectedRule: 'GEMINI.md',
      pointerRule: 'GEMINI.md',
      bridgeRule: null,
      expectedAgent: 'gemini',
    },
    {
      name: 'cline-dir',
      prep: (d) => fs.mkdirSync(path.join(d, '.roo'), { recursive: true }),
      detectedRule: '.clinerules',
      pointerRule: 'AGENTS.md',
      bridgeRule: null,
      expectedAgent: 'cline',
    },
  ]) {
    const caseDir = fs.mkdtempSync(path.join(os.tmpdir(), `acm-detect-${setupCase.name}-`));
    try {
      setupCase.prep(caseDir);
      const det = detectProjectAgents(caseDir);
      assert.strictEqual(det.status, 'single', `${setupCase.name} expected single detection`);
      assert.deepStrictEqual(det.agents, [setupCase.expectedAgent]);
      assert.deepStrictEqual(det.ruleFiles, [setupCase.detectedRule]);

      const res = await runAcmInProcess(['init', '--non-interactive', '--no-restore-backup'], caseDir);
      assert.strictEqual(res.status, 0, res.stderr || res.stdout);
      if (setupCase.pointerRule !== 'AGENTS.md') {
        assert.ok(!fs.existsSync(path.join(caseDir, 'AGENTS.md')), `${setupCase.name} must NOT create AGENTS.md`);
      }
      assert.ok(!fs.existsSync(path.join(caseDir, '.clinerules')), `${setupCase.name} must NOT create .clinerules`);
      assert.ok(!fs.existsSync(path.join(caseDir, '.agents', 'hooks.json')), `${setupCase.name} must NOT create hooks.json`);
      assert.ok(!fs.existsSync(path.join(caseDir, '.agents', 'rules')), `${setupCase.name} must NOT create .agents/rules`);
      const entryContent = fs.readFileSync(path.join(caseDir, setupCase.pointerRule), 'utf-8');
      assert.ok(entryContent.includes('.agents/acm/ACM_GOVERNANCE.md') && entryContent.includes('[Activation Guard]'));
      assert.ok(!entryContent.includes('[Task Lifecycle & Ready Gate]'), `${setupCase.pointerRule} should contain pointer only`);
      assert.ok(
        fs.readFileSync(path.join(caseDir, '.agents', 'acm', 'ACM_GOVERNANCE.md'), 'utf-8').includes('[Task Lifecycle & Ready Gate]')
      );
      const caseMeta = JSON.parse(fs.readFileSync(path.join(caseDir, '.agents', 'acm', 'meta.json'), 'utf-8'));
      assert.deepStrictEqual(caseMeta.ruleFiles, [setupCase.pointerRule], `${setupCase.name} meta.ruleFiles`);
      assert.ok(caseMeta.agents.includes(setupCase.expectedAgent), `${setupCase.name} meta.agents`);
      if (setupCase.bridgeRule) {
        assert.strictEqual(
          fs.readFileSync(path.join(caseDir, setupCase.bridgeRule), 'utf-8'),
          '@AGENTS.md\n',
          `${setupCase.name} bridge must be a single @AGENTS.md import line`
        );
        assert.deepStrictEqual(caseMeta.bridgeFiles, [setupCase.bridgeRule], `${setupCase.name} meta.bridgeFiles`);
      } else {
        assert.strictEqual(caseMeta.bridgeFiles, undefined, `${setupCase.name} must not record bridge files`);
      }
    } finally {
      fs.rmSync(caseDir, { recursive: true, force: true });
    }
  }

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

  const unreadableMockTarget = path.join(os.tmpdir(), 'acm-unreadable-mock');
  const unreadableDet = detectProjectAgents(unreadableMockTarget, {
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
  const unreadableFallback = await resolveInstallTargets(unreadableMockTarget, {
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

  const agentFlagDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-agent-flag-'));
  try {
    const badAgentRes = runCliSpawn(['init', '--non-interactive', '--agent=nonexistent-ai'], agentFlagDir);
    assert.strictEqual(badAgentRes.status, 1, 'Invalid --agent must exit with status 1');

    const goodAgentRes = await runAcmInProcess(
      ['init', '--non-interactive', '--no-restore-backup', '--agent=claude,gemini'],
      agentFlagDir
    );
    assert.strictEqual(goodAgentRes.status, 0, goodAgentRes.stderr || goodAgentRes.stdout);
    // --agent=claude,gemini on an empty project: one AGENTS.md pointer + two one-line bridges.
    assert.ok(
      fs.readFileSync(path.join(agentFlagDir, 'AGENTS.md'), 'utf-8').includes('[Activation Guard]'),
      '--agent=claude,gemini must place the single pointer in AGENTS.md'
    );
    assert.strictEqual(fs.readFileSync(path.join(agentFlagDir, 'CLAUDE.md'), 'utf-8'), '@AGENTS.md\n');
    assert.strictEqual(fs.readFileSync(path.join(agentFlagDir, 'GEMINI.md'), 'utf-8'), '@AGENTS.md\n');
    const flagMeta = JSON.parse(fs.readFileSync(path.join(agentFlagDir, '.agents', 'acm', 'meta.json'), 'utf-8'));
    assert.deepStrictEqual(flagMeta.ruleFiles, ['AGENTS.md']);
    assert.deepStrictEqual(flagMeta.bridgeFiles, ['CLAUDE.md', 'GEMINI.md']);
    assert.deepStrictEqual(flagMeta.agents, ['claude', 'gemini']);
    assert.deepStrictEqual(parseAgentFlag('antigravity,claude').ruleFiles, ['AGENTS.md', 'CLAUDE.md']);
    assert.deepStrictEqual(parseAgentFlag('cursor-mdc,claude').explicitRuleFiles, ['.cursor/rules/acm-governance.mdc']);
    assert.deepStrictEqual(parseAgentFlag('cursor-mdc,claude').plannedAgents, ['claude']);
  } finally {
    fs.rmSync(agentFlagDir, { recursive: true, force: true });
  }

  // 7b. Layered agent detection (runtime env R > project P > host traces H) and single-pointer placement
  console.log('[Stage 4b] Layered agent detection (R/P/H), P ∪ R union, bridges, and de-duplication');
  const {
    detectRuntimeAgents,
    detectHostAgents,
    planPointerTargets,
    hasAgentsMdImport,
    resolveAgentDetectionMode,
  } = require('../scripts/acm/agent-profiles.cjs');

  // R: AI_AGENT convention first, executor variables beat IDE host hints.
  assert.deepStrictEqual(detectRuntimeAgents({}).agents, []);
  assert.deepStrictEqual(detectRuntimeAgents({ AI_AGENT: 'claude-code_2-1-351_agent' }).agents, ['claude']);
  assert.deepStrictEqual(detectRuntimeAgents({ AI_AGENT: 'codex' }).agents, ['standard']);
  assert.deepStrictEqual(detectRuntimeAgents({ GEMINI_CLI: '1' }).agents, ['gemini']);
  assert.deepStrictEqual(detectRuntimeAgents({ CLAUDECODE: '0' }).agents, [], 'CLAUDECODE=0 must not count');
  const executorOverHost = detectRuntimeAgents({
    CLAUDECODE: '1',
    VSCODE_CODE_CACHE_PATH: 'C:\\Users\\dev\\AppData\\Roaming\\Antigravity IDE\\CachedData',
  });
  assert.strictEqual(executorOverHost.kind, 'executor');
  assert.deepStrictEqual(executorOverHost.agents, ['claude'], 'Claude Code inside Antigravity must resolve to claude only');
  const hostOnly = detectRuntimeAgents({ VSCODE_CODE_CACHE_PATH: '/Users/dev/Library/Application Support/Cursor/CachedData' });
  assert.strictEqual(hostOnly.kind, 'ide-host');
  assert.deepStrictEqual(hostOnly.agents, ['standard']);

  // Detection mode switch: options > options.env > process.env (test harness pins `project`).
  assert.strictEqual(resolveAgentDetectionMode({}), 'project');
  assert.strictEqual(resolveAgentDetectionMode({ env: {} }), 'project', 'empty options.env must not re-enable layers');
  assert.strictEqual(resolveAgentDetectionMode({ agentDetection: 'auto' }), 'auto');

  // H: fixed home traces only.
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-host-home-'));
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-host-empty-'));
  try {
    fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, '.vscode', 'extensions', 'saoudrizwan.claude-dev-3.40.0'), { recursive: true });
    assert.deepStrictEqual(detectHostAgents(fakeHome).agents, ['claude', 'cline']);
    assert.deepStrictEqual(detectHostAgents(emptyHome).agents, []);

    // Import detection ignores fenced code blocks and accepts CRLF.
    assert.ok(hasAgentsMdImport('# Team\r\n@AGENTS.md\r\n'));
    assert.ok(hasAgentsMdImport('@./AGENTS.md'));
    assert.ok(!hasAgentsMdImport('```md\n@AGENTS.md\n```\n'));
    assert.ok(!hasAgentsMdImport('See @AGENTS.md for details'));

    const layered = async (name, prep, extra) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `acm-layered-${name}-`));
      prep(dir);
      const resolved = await resolveInstallTargets(dir, {
        nonInteractive: true,
        silent: true,
        lang: 'en',
        agentDetection: 'auto',
        homeDir: emptyHome,
        env: {},
        ...extra,
      });
      return { dir, resolved };
    };
    const write = (file, content) => (d) => fs.writeFileSync(path.join(d, file), content, 'utf-8');

    // R only (empty project, Claude Code running): AGENTS.md pointer + CLAUDE.md bridge.
    {
      const { dir, resolved } = await layered('r-only', () => {}, { env: { CLAUDECODE: '1' } });
      try {
        assert.strictEqual(resolved.source, 'detected-runtime');
        assert.deepStrictEqual(resolved.ruleFiles, ['AGENTS.md']);
        assert.deepStrictEqual(resolved.bridgeFiles, ['CLAUDE.md']);
        assert.deepStrictEqual(resolved.agents, ['claude']);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }

    // R/P conflict (team AGENTS.md, Claude Code running): P ∪ R via a bridge, no prompt even when interactive.
    for (const interactive of [false, true]) {
      const { dir, resolved } = await layered('conflict', write('AGENTS.md', '# Team Agents\n'), {
        env: { CLAUDECODE: '1' },
        nonInteractive: !interactive,
        isInteractive: interactive,
      });
      try {
        assert.strictEqual(resolved.source, 'detected-union', `conflict interactive=${interactive}`);
        assert.deepStrictEqual(resolved.ruleFiles, ['AGENTS.md']);
        assert.deepStrictEqual(resolved.bridgeFiles, ['CLAUDE.md']);
        assert.deepStrictEqual(resolved.agents, ['standard', 'claude']);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }

    // Multiple P in non-interactive mode: conservative AGENTS.md fallback ∪ R; CLAUDE.md untouched unless R is claude.
    {
      const prep = (d) => {
        write('AGENTS.md', '# Team Agents\n')(d);
        write('CLAUDE.md', '# Team Claude\n')(d);
      };
      const gem = await layered('multi-gemini', prep, { env: { GEMINI_CLI: '1' } });
      try {
        assert.strictEqual(gem.resolved.source, 'detected-union');
        assert.deepStrictEqual(gem.resolved.ruleFiles, ['AGENTS.md']);
        assert.deepStrictEqual(gem.resolved.bridgeFiles, ['GEMINI.md']);
      } finally {
        fs.rmSync(gem.dir, { recursive: true, force: true });
      }
      const cla = await layered('multi-claude', prep, { env: { CLAUDECODE: '1' } });
      try {
        assert.deepStrictEqual(cla.resolved.ruleFiles, ['AGENTS.md', 'CLAUDE.md'], 'existing non-importing CLAUDE.md gets the pointer directly');
        assert.deepStrictEqual(cla.resolved.bridgeFiles, []);
      } finally {
        fs.rmSync(cla.dir, { recursive: true, force: true });
      }
    }

    // H only: never auto-applied in non-interactive mode; preselected in the interactive prompt.
    {
      const { dir, resolved } = await layered('host-only', () => {}, { homeDir: fakeHome });
      try {
        assert.strictEqual(resolved.source, 'fallback-non-interactive');
        assert.deepStrictEqual(resolved.ruleFiles, ['AGENTS.md']);
        assert.deepStrictEqual(resolved.bridgeFiles, []);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      const hostDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-layered-host-prompt-'));
      const { input, output } = createMockTTY();
      const stop = driveTtyPrompt(input, output, ['\r']);
      try {
        const prompted = await resolveInstallTargets(hostDir, {
          input,
          output,
          env: {},
          silent: true,
          lang: 'en',
          agentDetection: 'auto',
          homeDir: fakeHome,
        });
        assert.strictEqual(prompted.source, 'prompt');
        assert.deepStrictEqual(
          [...prompted.ruleFiles].sort(),
          ['AGENTS.md', 'CLAUDE.md'],
          'host traces must preselect claude + AGENTS.md readers'
        );
      } finally {
        stop();
        fs.rmSync(hostDir, { recursive: true, force: true });
      }
    }

    // project mode disables R/H entirely.
    {
      const { dir, resolved } = await layered('project-mode', () => {}, {
        env: { CLAUDECODE: '1' },
        agentDetection: 'project',
        homeDir: fakeHome,
      });
      try {
        assert.strictEqual(resolved.source, 'fallback-non-interactive');
        assert.deepStrictEqual(resolved.bridgeFiles, []);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }

    // Planner: existing import -> no extra file; leftover pointer in an importing entry file -> de-duplicated.
    const planDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-plan-'));
    try {
      fs.writeFileSync(path.join(planDir, 'CLAUDE.md'), '@AGENTS.md\n\n# Claude notes\n', 'utf-8');
      assert.deepStrictEqual(planPointerTargets(['claude'], planDir), {
        pointerFiles: ['AGENTS.md'],
        bridgeFiles: [],
        dedupeFiles: [],
      });
      assert.deepStrictEqual(planPointerTargets(['standard', 'cline'], planDir).pointerFiles, ['AGENTS.md']);

      // Simulate an older install that put a pointer into the importing CLAUDE.md, then re-init via --agent.
      const dupRes = await runAcmInProcess(
        ['init', '--non-interactive', '--no-restore-backup', '--rule-file=CLAUDE.md'],
        planDir
      );
      assert.strictEqual(dupRes.status, 0, dupRes.stderr || dupRes.stdout);
      assert.ok(fs.readFileSync(path.join(planDir, 'CLAUDE.md'), 'utf-8').includes('[Activation Guard]'));
      assert.deepStrictEqual(planPointerTargets(['claude'], planDir).dedupeFiles, ['CLAUDE.md']);
      const dedupRes = await runAcmInProcess(
        ['init', '--non-interactive', '--no-restore-backup', '--agent=claude'],
        planDir
      );
      assert.strictEqual(dedupRes.status, 0, dedupRes.stderr || dedupRes.stdout);
      const claudeAfter = fs.readFileSync(path.join(planDir, 'CLAUDE.md'), 'utf-8');
      assert.ok(!claudeAfter.includes('[Activation Guard]'), 'importing CLAUDE.md must not keep a duplicate pointer');
      assert.ok(claudeAfter.includes('@AGENTS.md') && claudeAfter.includes('# Claude notes'), 'user content must be preserved');
      assert.ok(fs.readFileSync(path.join(planDir, 'AGENTS.md'), 'utf-8').includes('[Activation Guard]'));
    } finally {
      fs.rmSync(planDir, { recursive: true, force: true });
    }

    // CLI end-to-end: runtime env reaches `acm init` through process.env when the layer is enabled.
    const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-layered-cli-'));
    try {
      const cliRes = await runAcmInProcess(['init', '--non-interactive', '--no-restore-backup'], cliDir, {
        env: {
          ACM_AGENT_DETECTION: 'auto',
          ACM_AGENT_HOME: emptyHome,
          AI_AGENT: 'claude-code_test',
          CLAUDECODE: '1',
          CLAUDE_CODE_ENTRYPOINT: null,
          GEMINI_CLI: null,
          CODEX_CI: null,
          CODEX_SANDBOX: null,
          CODEX_THREAD_ID: null,
          CURSOR_AGENT: null,
          COPILOT_CLI: null,
          COPILOT_AGENT: null,
        },
      });
      assert.strictEqual(cliRes.status, 0, cliRes.stderr || cliRes.stdout);
      assert.ok(fs.readFileSync(path.join(cliDir, 'AGENTS.md'), 'utf-8').includes('[Activation Guard]'));
      assert.strictEqual(fs.readFileSync(path.join(cliDir, 'CLAUDE.md'), 'utf-8'), '@AGENTS.md\n');
    } finally {
      fs.rmSync(cliDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(emptyHome, { recursive: true, force: true });
  }

  console.log('[PASS] Composable rule matrix, 2-track detection, isolated pointers, and --agent CLI verified.');

  // 8. smart-pull.cjs conflict resolution & branch validation unit tests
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
  console.log('[PASS] smart-pull branch validation, JSX props merge, and function block merge verified.');
  console.log('=== All Rules, Prompts, Locale & Manifest Tests Passed ===\n');
}

runTests().catch((err) => {
  console.error('[TEST FAILED]', err);
  process.exit(1);
});
