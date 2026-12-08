/**
 * scripts/acm/acm-manifest.cjs
 *
 * Single Source of Truth manifest for Agent Context Memory (ACM) installed,
 * owned, and injected assets. Shared by install-template.cjs and uninstall-template.cjs.
 */

const fs = require('fs');
const path = require('path');
const { normalizeLanguage, DEFAULT_LANGUAGE } = require('./i18n.cjs');
const {
  DEFAULT_RULE_PROFILE,
  composeGovernancePointer,
  composeGovernanceRule,
  getAllValidGovernanceBodies,
} = require('./rule-composer.cjs');

/**
 * Resolves the ACM package version only when reading ACM's own package.json (never host package.json).
 */
function resolveAcmVersion() {
  const fallback = '0.6.0';
  try {
    const pkgPath = path.resolve(__dirname, '..', '..', 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      if (pkg && pkg.name === 'agent-context-memory' && typeof pkg.version === 'string' && pkg.version.trim()) {
        return pkg.version.trim();
      }
    }
  } catch (_) {
    // Fallback when running inside a host project where package.json belongs to the host
  }
  return fallback;
}

const EXPECTED_GOVERNANCE_EN = composeGovernanceRule({
  ...DEFAULT_RULE_PROFILE,
  lang: 'en',
});

const EXPECTED_GOVERNANCE_KO = composeGovernanceRule({
  ...DEFAULT_RULE_PROFILE,
  lang: 'ko',
});

const EXPECTED_POINTER_EN = composeGovernancePointer('en');
const EXPECTED_POINTER_KO = composeGovernancePointer('ko');

const RUNTIME_RELATIVE_FILES = [
  'i18n.cjs',
  'locales/en.cjs',
  'locales/ko.cjs',
  'audit-push.cjs',
  'check-git.cjs',
  'group-status.cjs',
  'smart-pull.cjs',
  'rule-composer.cjs',
  'agent-profiles.cjs',
  'sync-agent-rules.cjs',
  'acm-manifest.cjs',
  'backup-archive.cjs',
  'backup-git.cjs',
  'uninstall-template.cjs',
  'acm-db-cli.cjs',
  'mcp-server.cjs',
  'ide-plugin-sync.cjs',
  'cli-viewer.cjs',
  'ui-viewer.cjs',
  'viewer/read-model.cjs',
  'viewer/ui-bundle.cjs',
  'viewer/ui-template.cjs',
  'storage/id-utils.cjs',
  'storage/config.cjs',
  'storage/workspace-registry.cjs',
  'storage/memory-store.cjs',
  'storage/sqlite-provider.cjs',
  'storage/markdown-bridge.cjs',
  'storage/markdown-provider.cjs',
  'storage/secret-scrubber.cjs',
  'storage/git-orphan-sync.cjs',
  'storage/task-hygiene.cjs',
  'cloud-cli.cjs',
  'cloud/credentials.cjs',
  'cloud/project-identity.cjs',
  'cloud/merge-engine.cjs',
  'cloud/bundle-engine.cjs',
  'cloud/provider-registry.cjs',
  'cloud/providers/local-folder.cjs',
  'cloud/providers/github-vault.cjs',
  'cloud/cloud-sync.cjs',
];

const LEGACY_RUNTIME_SCRIPTS = {
  acm: 'node .agents/acm/runtime/acm-db-cli.cjs',
  'acm:mcp': 'node .agents/acm/runtime/mcp-server.cjs',
  'acm:view': 'node .agents/acm/runtime/cli-viewer.cjs',
  'acm:ui': 'node .agents/acm/runtime/ui-viewer.cjs',
  'acm:status': 'node .agents/acm/runtime/group-status.cjs --dry-run',
  'acm:summary': 'node .agents/acm/runtime/group-status.cjs --compact',
  'acm:commit': 'node .agents/acm/runtime/group-status.cjs --all',
  'acm:pull': 'node .agents/acm/runtime/smart-pull.cjs',
  'acm:resolve': 'node .agents/acm/runtime/smart-pull.cjs --resolve',
  'acm:audit-push': 'node .agents/acm/runtime/audit-push.cjs',
  'acm:cloud': 'node .agents/acm/runtime/cloud-cli.cjs',
};

const LEGACY_V2_SCRIPTS = {
  acm: 'node scripts/acm/acm-db-cli.cjs',
  'acm:mcp': 'node scripts/acm/mcp-server.cjs',
  'acm:view': 'node scripts/acm/cli-viewer.cjs',
  'acm:ui': 'node scripts/acm/ui-viewer.cjs',
  'acm:status': 'node scripts/acm/group-status.cjs --dry-run',
  'acm:summary': 'node scripts/acm/group-status.cjs --compact',
  'acm:commit': 'node scripts/acm/group-status.cjs --all',
  'acm:pull': 'node scripts/acm/smart-pull.cjs',
  'acm:resolve': 'node scripts/acm/smart-pull.cjs --resolve',
  'acm:audit-push': 'node scripts/acm/audit-push.cjs',
  'acm:cloud': 'node scripts/acm/cloud-cli.cjs',
};

const ACM_MANIFEST = {
  version: resolveAcmVersion(),
  schemaVersion: 3,

  runtime: {
    mode: 'global',
    sourceDir: 'scripts/acm',
    targetDir: null,
    legacyRuntimeDir: '.agents/acm/runtime',
    legacyV2Dir: 'scripts/acm',
  },

  // 1. ACM-owned directories (backed up and removed on uninstall)
  directories: [
    {
      path: '.agents/acm',
      description: 'Agent Context Memory isolated governance, task, memory, and local DB workspace',
      backupRequired: true,
    },
  ],

  // 2. ACM-deployed individual runtime files (empty in v0.7+ global-engine architecture)
  files: [],

  // 2b. ACM-owned IDE discovery files inside shared .agents/ subdirectories (empty: isolated inside .agents/acm/)
  ideFiles: [],

  // 2c. Shared IDE hooks file and ACM-owned hook key(s) (legacyKeys retained for clean uninstall)
  hooks: {
    file: '.agents/hooks.json',
    keys: [],
    legacyKeys: ['acm-token-monitor', 'context-monitor'],
  },

  // 3. .gitignore managed entries (selective isolation under .agents/)
  gitignore: {
    headerComment: '# Agent Context Memory Ignored Entries',
    entries: ['/.agents/acm/', '/.acm-backup-*'],
    hooksEntry: '/.agents/hooks.json',
    legacyEntries: [
      '/.agents/',
      '/.agent/',
      '/.agents_backup_*/',
      '/.acm-backup-*/',
      '/.agents/rules/acm-task-memory-adr.md',
      '/.agents/agents/acm-context-compactor.md',
      '/.agents/agents/acm-git-release-sentinel.md',
      '/.agents/skills/acm-git-workflow/',
      '/.agents/hooks.json',
    ],
    template: '# Agent Context Memory Ignored Entries\n/.agents/acm/\n/.acm-backup-*\n',
  },

  // 4. AI agent rule file injection and drift detection spec
  governanceRules: {
    startMarker: '<!-- ACM_GOVERNANCE_START -->',
    endMarker: '<!-- ACM_GOVERNANCE_END -->',
    snippetTitle: '# Context Memory & Execution Guardrails (STRICT)',
    expectedBody: EXPECTED_GOVERNANCE_EN,
    expectedBodies: {
      en: EXPECTED_GOVERNANCE_EN,
      ko: EXPECTED_GOVERNANCE_KO,
    },
    expectedPointerBodies: {
      en: EXPECTED_POINTER_EN,
      ko: EXPECTED_POINTER_KO,
    },
  },

  // 5. package.json injected scripts spec (empty in global-engine mode; host package.json stays unpolluted)
  packageJson: {
    scripts: {},
  },

  // 6. Legacy v1, early v2 (scripts/acm/), and v2.1 (.agents/acm/runtime/) assets for non-destructive migration & rollback
  legacy: {
    directories: ['.agents/task', '.agents/memory', '.agents/local'],
    runtimeDir: '.agents/acm/runtime',
    runtimeScriptFiles: RUNTIME_RELATIVE_FILES.map((rel) => `.agents/acm/runtime/${rel}`),
    runtimeScripts: LEGACY_RUNTIME_SCRIPTS,
    ideFiles: [
      '.agents/rules/acm-task-memory-adr.md',
      '.agents/agents/acm-context-compactor.md',
      '.agents/agents/acm-git-release-sentinel.md',
      '.agents/skills/acm-git-workflow/SKILL.md',
      '.agents/acm/scripts/acm-token-monitor.cjs',
    ],
    files: [
      '.agents/MEMORY_GOVERNANCE.md',
      '.agents/config.json',
      '.agents/.acm-meta.json',
      '.agents/scripts/token-monitor.cjs',
      '.agents/rules/60-task-memory-adr.md',
      '.agents/agents/context-compactor.md',
      '.agents/agents/git-release-sentinel.md',
      '.agents/skills/git-workflow/SKILL.md',
    ],
    v2ScriptFiles: RUNTIME_RELATIVE_FILES.map((rel) => `scripts/acm/${rel}`),
    v2Scripts: LEGACY_V2_SCRIPTS,
    scriptFiles: [
      'scripts/i18n.cjs',
      'scripts/locales/en.cjs',
      'scripts/locales/ko.cjs',
      'scripts/audit-push.cjs',
      'scripts/check-git.cjs',
      'scripts/group-status.cjs',
      'scripts/smart-pull.cjs',
      'scripts/sync-agent-rules.cjs',
      'scripts/acm-manifest.cjs',
      'scripts/uninstall-template.cjs',
      'scripts/acm-db-cli.cjs',
      'scripts/mcp-server.cjs',
      'scripts/storage/id-utils.cjs',
      'scripts/storage/config.cjs',
      'scripts/storage/memory-store.cjs',
      'scripts/storage/sqlite-provider.cjs',
      'scripts/storage/markdown-bridge.cjs',
      'scripts/storage/markdown-provider.cjs',
      'scripts/storage/secret-scrubber.cjs',
      'scripts/storage/git-orphan-sync.cjs',
    ],
    scripts: {
      'git:status': 'node scripts/group-status.cjs --dry-run',
      'git:summary': 'node scripts/group-status.cjs --compact',
      'git:commit': 'node scripts/group-status.cjs --all',
      'git:pull': 'node scripts/smart-pull.cjs',
      'git:resolve': 'node scripts/smart-pull.cjs --resolve',
      'git:audit-push': 'node scripts/audit-push.cjs',
    },
  },
};

/**
 * Returns selective .gitignore entries, conditionally including /.agents/hooks.json
 * only when ACM created .agents/hooks.json itself.
 *
 * @param {object} [options={}]
 * @param {boolean} [options.includeHooks=false]
 * @returns {string[]}
 */
function getGitignoreEntries({ includeHooks = false } = {}) {
  const base = Array.isArray(ACM_MANIFEST.gitignore.entries)
    ? [...ACM_MANIFEST.gitignore.entries]
    : [];
  const hooksEntry = ACM_MANIFEST.gitignore.hooksEntry;
  if (!includeHooks || !hooksEntry) {
    return base;
  }
  const backupIdx = base.indexOf('/.acm-backup-*');
  if (backupIdx === -1) {
    return [...base, hooksEntry];
  }
  return [...base.slice(0, backupIdx), hooksEntry, ...base.slice(backupIdx)];
}

/**
 * Builds the default .gitignore block with optional /.agents/hooks.json entry.
 *
 * @param {object} [options={}]
 * @param {boolean} [options.includeHooks=false]
 * @returns {string}
 */
function buildGitignoreTemplate({ includeHooks = false } = {}) {
  const entries = getGitignoreEntries({ includeHooks });
  return `${ACM_MANIFEST.gitignore.headerComment}\n${entries.join('\n')}\n`;
}

/**
 * Returns the marker-wrapped lightweight entry pointer snippet for the requested language.
 *
 * @param {string} [lang='en']
 * @returns {string}
 */
function getGovernancePointerSnippet(lang = DEFAULT_LANGUAGE) {
  const { startMarker, endMarker } = ACM_MANIFEST.governanceRules;
  const norm = normalizeLanguage(lang) || DEFAULT_LANGUAGE;
  const body = composeGovernancePointer(norm);
  return `${startMarker}\n${body}\n${endMarker}`;
}

/**
 * Returns the full marker-wrapped governance snippet for the requested language and optional profile.
 *
 * @param {string|object} [langOrProfile='en']
 * @param {object|null} [profileOptions=null]
 * @returns {string}
 */
function getFullGovernanceSnippet(langOrProfile = DEFAULT_LANGUAGE, profileOptions = null) {
  const { startMarker, endMarker } = ACM_MANIFEST.governanceRules;
  let profile = null;
  if (langOrProfile && typeof langOrProfile === 'object') {
    profile = { ...DEFAULT_RULE_PROFILE, ...langOrProfile };
  } else {
    const norm = normalizeLanguage(langOrProfile) || DEFAULT_LANGUAGE;
    profile =
      profileOptions && typeof profileOptions === 'object'
        ? { ...DEFAULT_RULE_PROFILE, ...profileOptions, lang: norm }
        : { ...DEFAULT_RULE_PROFILE, lang: norm };
  }
  const body = composeGovernanceRule(profile);
  return `${startMarker}\n${body}\n${endMarker}`;
}

/**
 * Returns all official canonical governance rule bodies across supported profile combinations,
 * languages, and legacy v0.3-v0.5.1 templates so uninstall/migration/update drift checks never false-positive.
 *
 * @returns {string[]}
 */
function getAllGovernanceBodies() {
  return getAllValidGovernanceBodies();
}

/**
 * Detects whether targetDir is the agent-context-memory source repository itself
 * (never false-positives on legacy v2 host projects).
 *
 * @param {string} targetDir
 * @returns {{ isSelf: boolean, reason: 'self_package_name'|'self_source_layout'|null }}
 */
function isSelfAcmRepository(targetDir) {
  if (!targetDir) {
    return { isSelf: false, reason: null };
  }
  const resolvedTarget = path.resolve(targetDir);
  const pkgPath = path.join(resolvedTarget, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      if (pkg && pkg.name === 'agent-context-memory') {
        return { isSelf: true, reason: 'self_package_name' };
      }
    } catch (_) {
      // Ignore malformed target package.json
    }
  }
  if (
    fs.existsSync(path.join(resolvedTarget, 'acm-template', 'AGENTS.md')) &&
    fs.existsSync(path.join(resolvedTarget, 'scripts', 'acm', 'install-template.cjs'))
  ) {
    return { isSelf: true, reason: 'self_source_layout' };
  }
  return { isSelf: false, reason: null };
}

/**
 * Inspects a host project directory for pre-global legacy runtime installations (v1, scripts/acm/, or .agents/acm/runtime/).
 *
 * @param {string} targetDir
 * @returns {{
 *   isSelf: boolean,
 *   isInitialized: boolean,
 *   hasLegacyRuntimeDir: boolean,
 *   hasLegacyV2Dir: boolean,
 *   hasLegacyV1: boolean,
 *   hasLegacyPackageScripts: boolean,
 *   schemaVersion: number|null,
 *   upgradeRecommended: boolean
 * }}
 */
function detectLegacyHostInstallation(targetDir) {
  const empty = {
    isSelf: false,
    isInitialized: false,
    hasLegacyRuntimeDir: false,
    hasLegacyV2Dir: false,
    hasLegacyV1: false,
    hasLegacyPackageScripts: false,
    schemaVersion: null,
    upgradeRecommended: false,
  };
  if (!targetDir) return empty;
  const resolvedTarget = path.resolve(targetDir);
  if (!fs.existsSync(resolvedTarget)) return empty;

  if (isSelfAcmRepository(resolvedTarget).isSelf) {
    return { ...empty, isSelf: true };
  }

  const hasV2Gov = fs.existsSync(path.join(resolvedTarget, '.agents', 'acm', 'ACM_GOVERNANCE.md'));
  const metaPath = path.join(resolvedTarget, '.agents', 'acm', 'meta.json');
  const legacyMetaPath = path.join(resolvedTarget, '.agents', '.acm-meta.json');
  const hasConfig = fs.existsSync(path.join(resolvedTarget, '.agents', 'acm', 'config.json'));
  const hasLegacyV1 =
    fs.existsSync(path.join(resolvedTarget, '.agents', 'MEMORY_GOVERNANCE.md')) ||
    fs.existsSync(path.join(resolvedTarget, '.agents', 'task', 'task.md')) ||
    fs.existsSync(path.join(resolvedTarget, 'scripts', 'acm-manifest.cjs'));

  const hasLegacyRuntimeDir = fs.existsSync(path.join(resolvedTarget, '.agents', 'acm', 'runtime'));
  const hasLegacyV2Dir =
    fs.existsSync(path.join(resolvedTarget, 'scripts', 'acm', 'acm-manifest.cjs')) ||
    fs.existsSync(path.join(resolvedTarget, 'scripts', 'acm', 'group-status.cjs')) ||
    fs.existsSync(path.join(resolvedTarget, 'scripts', 'acm', 'acm-db-cli.cjs'));

  let schemaVersion = null;
  const readMeta = fs.existsSync(metaPath) ? metaPath : fs.existsSync(legacyMetaPath) ? legacyMetaPath : null;
  if (readMeta) {
    try {
      const parsed = JSON.parse(fs.readFileSync(readMeta, 'utf-8'));
      if (parsed && Number.isInteger(parsed.schemaVersion)) {
        schemaVersion = parsed.schemaVersion;
      }
    } catch (_) {}
  }

  let hasLegacyPackageScripts = false;
  const pkgPath = path.join(resolvedTarget, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      if (pkg && pkg.scripts && typeof pkg.scripts === 'object') {
        const legacyValues = new Set([
          ...Object.values(LEGACY_RUNTIME_SCRIPTS),
          ...Object.values(LEGACY_V2_SCRIPTS),
          ...Object.values(ACM_MANIFEST.legacy.scripts),
        ]);
        hasLegacyPackageScripts = Object.values(pkg.scripts).some(
          (val) => typeof val === 'string' && legacyValues.has(val.trim())
        );
      }
    } catch (_) {}
  }

  const isInitialized = Boolean(hasV2Gov || readMeta || hasConfig || hasLegacyV1);
  const upgradeRecommended =
    isInitialized &&
    (hasLegacyRuntimeDir ||
      hasLegacyV2Dir ||
      hasLegacyV1 ||
      hasLegacyPackageScripts ||
      (schemaVersion !== null && schemaVersion < ACM_MANIFEST.schemaVersion));

  return {
    isSelf: false,
    isInitialized,
    hasLegacyRuntimeDir,
    hasLegacyV2Dir,
    hasLegacyV1,
    hasLegacyPackageScripts,
    schemaVersion,
    upgradeRecommended,
  };
}

module.exports = {
  RUNTIME_RELATIVE_FILES,
  ACM_MANIFEST,
  CMS_MANIFEST: ACM_MANIFEST,
  getGovernancePointerSnippet,
  getFullGovernanceSnippet,
  getAllGovernanceBodies,
  getGitignoreEntries,
  buildGitignoreTemplate,
  isSelfAcmRepository,
  detectLegacyHostInstallation,
};
