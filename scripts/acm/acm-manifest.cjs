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
  const fallback = '0.9.0';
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
  'push-state.cjs',
  'group-status.cjs',
  'partial-commit.cjs',
  'smart-pull.cjs',
  'rule-composer.cjs',
  'agent-profiles.cjs',
  'session-adapters.cjs',
  'session-hook.cjs',
  'session-hooks-cli.cjs',
  'session-files.cjs',
  'session-launch.cjs',
  'sync-agent-rules.cjs',
  'acm-manifest.cjs',
  'backup-archive.cjs',
  'backup-git.cjs',
  'uninstall-template.cjs',
  'acm-db-cli.cjs',
  'token-stats.cjs',
  'knowledge-advisor.cjs',
  'task-relations.cjs',
  'search-response.cjs',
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
  'storage/checkpoints.cjs',
  'storage/handoff.cjs',
  'storage/session-retention.cjs',
  'storage/session-archive.cjs',
  'storage/session-share.cjs',
  'session-transcript.cjs',
  'storage/markdown-bridge.cjs',
  'storage/markdown-provider.cjs',
  'storage/secret-scrubber.cjs',
  'storage/git-orphan-sync.cjs',
  'storage/task-hygiene.cjs',
  'cloud-cli.cjs',
  'cloud/credentials.cjs',
  'cloud/project-identity.cjs',
  'cloud/merge-engine.cjs',
  'cloud/diff-engine.cjs',
  'cloud/bundle-engine.cjs',
  'cloud/provider-registry.cjs',
  'cloud/google-client.cjs',
  'cloud/google-oauth.cjs',
  'cloud/providers/local-folder.cjs',
  'cloud/providers/github-vault.cjs',
  'cloud/providers/google-drive.cjs',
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

// ---------------------------------------------------------------------------
// ACM_GOVERNANCE.md lower body (Canonical Spec below the marker block)
// ---------------------------------------------------------------------------

const GOVERNANCE_DOC_TEMPLATE_PATHS = {
  en: path.join(__dirname, '..', '..', 'acm-template', '.agents', 'acm', 'ACM_GOVERNANCE.md'),
  ko: path.join(__dirname, '..', '..', 'acm-template', 'locales', 'ko', '.agents', 'acm', 'ACM_GOVERNANCE.md'),
};

/**
 * SHA-256 hashes (normalized text) of every lower body ACM shipped before `meta.json.governanceBodyHash`
 * existed, in both languages. Installs from those releases carry no recorded hash, so these frozen
 * fingerprints are the only proof that their lower body is still an unmodified ACM original.
 * When the template lower body changes, append the previous hash here
 * (tests/rules-prompts-manifest.test.cjs enforces this against git history).
 */
const LEGACY_GOVERNANCE_DOC_BODY_HASHES = Object.freeze([
  // MCP 도구 목록을 18개로 바로잡기 전 영문·한글 본문 (9e7361e)
  '543b3136a49294b9d0faaa703decf48830154d1b77647f6ab9397405a4485280',
  '842f1b0ab4bab9679fb9ff8748ccfcd3fb08151458cd4c1c7455594eb02023f6',
  // 에이전트 샌드박스와 커밋 유형·범위 지정 규칙 추가 전 영문·한글 본문 (84e0f20)
  '6cbdbd3ff692d1fc0287ecc58963b247a6628e5627a709d826a6e9e4eb197b6a',
  'fe357379485112044224432d3c81a060fcd81ff6d49f16a901ec8dd033cb3409',
  // 진행 중인 태스크와 함께 커밋하는 규칙 추가 전 영문·한글 본문 (00d571e)
  '709b9f3132c5b39c5c4162880c19921c1a9d7a61133793b8cf8d0eb0692d70d4',
  'c4cfe7bed60640c8d6a445e6d7012a92b85f04e568ffa8a1e4b292bbbd029c3e',
  // 보류된 공유 파일의 승인 규칙 추가 전 영문·한글 본문 (307b136)
  '87aeac3c59a858c1413e30c76e4431238929dc369480b06fdb6769a4eb9ffd37',
  '374ab193930b494b8c79f213eecfcd810183e056b3e43cca562f4e884305558d',
  // 완료 여부와 커밋 여부를 함께 묻기 전 영문·한글 본문 (01952dd)
  '8aa37dd98615e8b680f92321f73c37987fbcb0b5b04374d452bcbe27d4441145',
  '303a0825e0a2657b7560ee786314fbb53a9f31d57abec157d325f4a3fb58a354',
  // 연관 기록 안내 추가 전 영문·한글 본문
  'b6bc312ff3ea43184185b2b2a083c874aafea49609f1543c841cf9e9e9049946',
  '68b9ffb13a490f341557000e8a29ba68bd2673796275e9bb3531c3bb8f1013d2',
  // 비Git 수동 완료의 사유·승인 요건(§2.4) 명시 전 영문·한글 본문 (2574add)
  '11be33647848b12432dd2bd6809efab22ae90feb0ff6d2e3fec0d5281b037a00',
  '86acf51d23fe3bbf820b83581beedd6a505ac9088b82f44180c2ae5cc364fc96',
  // 주제별 그룹 재사용 기준 도입 전 영문·한글 본문
  'feaf3bf6dec6c040488af079f34ec03fd68e33090530551668065ac65c9a6d9a',
  '0ec81fc202dde297d0a66a608c0a339638534ee56249bf9c43ab2df768bbdd20',
  // en: lower body after the marker block
  '3a9e081f27de06213febf6d3f7566b25beb2e47ad547237bbc493403a1a9611c', // e202f7f (계획 상세화 전)
  '287b01e521d13879119221e53435246bfb9a04653f5f88b84d511d833e0013f8', // 4538cf2 (before native reporting)
  'f977e384102c5c7ad2267b1b303d122cd8511164a3693c2e4d9c801a72186da1', // 2026-12-18 (30d801b)
  '94cb6bd4ad7adf0608cb138ddf9c64684018bef99d75fc3b8337074f88ff9e92', // 2026-12-15 (bd0108b)
  'ac2dd76beecf09bb5a2a7abe04dc59fb5bcca8ddb03cd9742b20bada15eae431', // 2026-12-11 (716bdef)
  '8c13f2f6bb45f21187cbacd633778a3a9e38c4cd293e40e6ca26816138f0eefe', // 2026-12-10 (74d1b1f)
  'be779b53dfebc2d973fb2e79c534bae9863def36e09234ebbc731839adffdd2c', // 2026-12-10 (9fd5b91)
  '4b1ac3b253808b3aa9ea4ec56f096b5f116ff79eaf0e9ff26f5a869208e3b892', // 2026-12-09 (6dcbba0)
  'ca1706ddf09eb01339d7ca58fd77cb24faae34c8d0e1dfa9347d9c27f4d1a0a5', // 2026-12-08 (03ecd54)
  '650dd64880aa3440e322c6cf8ff33cc6f2c686b45f16fcd067414b47661be431', // 2026-12-07 (f5aa49f)
  // en: pre-marker spec files, as left after `acm update` injected the marker block above them
  'e319fc5017e8d5adebf633bc1cb791340be3750c00e03679d5ae78a7e9542a99', // 2026-12-02 (59778ad)
  '5d9523f19bbe62bca31c6d982fdb46f5abbb03ce2a6c400e69451d026c47212d', // 2026-12-01 (1a68dc0)
  'e6892366365d438dd843df85d2cfebe59ed517a56bc02f0403daf000272b1c23', // 2026-11-30 (d6360b7)
  'b055a4d84d9316809649e4a324cffc033415f8877893a38d190790b2762ce97e', // 2026-11-26 (d4b7f29)
  'f05c2c7aeb0ab1610bc95fa2437f163ecb059e100cad72b5d2ad6a918141fb4f', // 2026-11-25 (d66abe0)
  // ko: lower body after the marker block
  '729f6b9d75f5407dfafa95357a0ae606a109ce5fd01f084eb220140f474ea275', // e202f7f (계획 상세화 전)
  '52da3be8ab6626e832d347e34c2ce592873dea599526b8f875f8b135dc0c977f', // 4538cf2 (before native reporting)
  '0371c55bc99fecd3239f7ba407d19accbc440f6f13a09fdf8d4242fdaf041494', // 2026-12-18 (30d801b)
  '57a9d08de4751708af890dfd7c508dc175ef36da0977e3c1dd2625428013c580', // 2026-12-15 (bd0108b)
  '15a110ef87ef339677e0c172beeabf29d746232727c0dfb54db305091bcb6a34', // 2026-12-11 (716bdef)
  '67926aeec2b57e3ce9a463c700a3756293b8035cac1cbe93cccd4597dad315d5', // 2026-12-10 (74d1b1f)
  '557525be1bc93167c46e916ac4b1d9939f8dbe3860cf443fe9178671766071cf', // 2026-12-10 (9fd5b91)
  'a499a6c8b0a7f7bace3571757580b153afb5b95fcb35a163373b877aa12e820e', // 2026-12-09 (6dcbba0)
  'ebf1f06bed3ad0251a3f5174af3829ff628454985f20489a009211c601e4be3e', // 2026-12-08 (03ecd54)
  '31a89cf4d5fbeaff6510524b774f94183aa2bc092ea46d4215ab5267e0bb8312', // 2026-12-07 (f5aa49f)
  // ko: pre-marker spec files, as left after `acm update` injected the marker block above them
  '8d9a0effd317ef6ca2377fffb149b9319c8e0f6b1f455e63035dff1c137b6e30', // 2026-12-02 (59778ad)
  '6bdb69d599e40511d4750285e7eadfdcc2b58d2675ad5935e1992a7d0358757a', // 2026-12-01 (1a68dc0)
  '005987617fb2ce85c3dbddf9138190bab8de64ba2d86b4dd3f800c5ebdeec319', // 2026-11-30 (d6360b7)
  '423b798abefbc89c22131698b4aab24663d3e3cc750c64d292f245a81c7e4f46', // 2026-11-26 (d4b7f29)
  '92b7f8bf54dc9bfd9156613a42c5550c892a6ada1026c3ef5bc595226c359f77', // 2026-11-25 (d66abe0)
]);

const governanceDocBodyCache = new Map();

function normalizeGovernanceDocText(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim();
}

/**
 * Splits an ACM_GOVERNANCE.md document at the end marker.
 *
 * @param {string} content
 * @returns {{ head: string, body: string }|null} null when the marker block is missing
 */
function splitGovernanceDoc(content) {
  const { endMarker } = ACM_MANIFEST.governanceRules;
  const src = String(content || '');
  const endIndex = src.indexOf(endMarker);
  if (endIndex === -1) return null;
  const cut = endIndex + endMarker.length;
  return { head: src.slice(0, cut), body: src.slice(cut) };
}

/**
 * Returns the current canonical lower body (text after the end marker, LF line endings)
 * of the packaged ACM_GOVERNANCE.md template for a language, or null if unavailable.
 *
 * @param {string} [lang='en']
 * @returns {string|null}
 */
function getGovernanceDocBody(lang = DEFAULT_LANGUAGE) {
  const norm = normalizeLanguage(lang) || DEFAULT_LANGUAGE;
  if (governanceDocBodyCache.has(norm)) return governanceDocBodyCache.get(norm);
  let body = null;
  try {
    const parts = splitGovernanceDoc(fs.readFileSync(GOVERNANCE_DOC_TEMPLATE_PATHS[norm], 'utf-8'));
    body = parts ? parts.body.replace(/\r\n/g, '\n') : null;
  } catch (_) {
    body = null;
  }
  governanceDocBodyCache.set(norm, body);
  return body;
}

/**
 * Line-ending/whitespace-insensitive SHA-256 fingerprint of a lower body.
 *
 * @param {string} bodyText
 * @returns {string}
 */
function hashGovernanceDocBody(bodyText) {
  return require('crypto')
    .createHash('sha256')
    .update(normalizeGovernanceDocText(bodyText), 'utf-8')
    .digest('hex');
}

/**
 * True when a lower body is provably an unmodified ACM original: it matches the hash ACM recorded
 * when writing it, a current packaged template (any language), or a frozen legacy release hash.
 *
 * @param {string} bodyText
 * @param {string|null} [recordedHash=null] meta.json governanceBodyHash
 * @returns {boolean}
 */
function isCanonicalGovernanceDocBody(bodyText, recordedHash = null) {
  const hash = hashGovernanceDocBody(bodyText);
  if (recordedHash && hash === recordedHash) return true;
  for (const lang of ['en', 'ko']) {
    const tpl = getGovernanceDocBody(lang);
    if (tpl !== null && hashGovernanceDocBody(tpl) === hash) return true;
  }
  return LEGACY_GOVERNANCE_DOC_BODY_HASHES.includes(hash);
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
  GOVERNANCE_DOC_TEMPLATE_PATHS,
  LEGACY_GOVERNANCE_DOC_BODY_HASHES,
  splitGovernanceDoc,
  getGovernanceDocBody,
  hashGovernanceDocBody,
  isCanonicalGovernanceDocBody,
  getGitignoreEntries,
  buildGitignoreTemplate,
  isSelfAcmRepository,
  detectLegacyHostInstallation,
};
