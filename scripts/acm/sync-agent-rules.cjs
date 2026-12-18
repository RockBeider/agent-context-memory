/**
 * scripts/sync-agent-rules.cjs
 *
 * Scans existing AI coding agent rule files (CLAUDE.md, GEMINI.md, AGENTS.md, .cursorrules, etc.),
 * prompts the user when none are detected, idempotently injects/syncs ACM governance blocks,
 * and safely strips them during uninstall with drift detection.
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const {
  ACM_MANIFEST,
  getGovernancePointerSnippet,
  getFullGovernanceSnippet,
  getAllGovernanceBodies,
  splitGovernanceDoc,
  getGovernanceDocBody,
  hashGovernanceDocBody,
  isCanonicalGovernanceDocBody,
} = require('./acm-manifest.cjs');
const { resolveRuleProfileFromProject, isAcmSelfRepository } = require('./rule-composer.cjs');
const {
  AGENT_PROFILES,
  BRIDGE_FILE_CONTENT,
  detectAgentSignals,
  planPointerTargets,
  hasAgentsMdImport,
  parseAgentFlag,
  inferAgentsFromRuleFiles,
} = require('./agent-profiles.cjs');
const { resolveMetaPath, writeFileAtomic, updateMetaFields } = require('./storage/config.cjs');
const {
  t,
  createTranslator,
  resolveLanguage,
  normalizeLanguage,
  DEFAULT_LANGUAGE,
  SUPPORTED_LANGUAGES,
} = require('./i18n.cjs');

const AGENT_RULE_ADAPTERS = [
  {
    path: 'AGENTS.md',
    format: 'markdown',
    localOnly: false,
  },
  {
    path: 'CLAUDE.md',
    format: 'markdown',
    localOnly: false,
  },
  {
    path: 'CLAUDE.local.md',
    format: 'markdown',
    localOnly: true,
  },
  {
    path: 'GEMINI.md',
    format: 'markdown',
    localOnly: false,
  },
  {
    path: '.agents/rules/acm-governance.md',
    format: 'frontmatter',
    localOnly: true,
    frontmatter: [
      '---',
      'trigger: always_on',
      'description: Agent Context Memory (ACM) workspace governance rules',
      '---',
    ].join('\n'),
  },
  {
    path: '.cursor/rules/acm-governance.mdc',
    format: 'frontmatter',
    localOnly: false,
    dirHints: ['.cursor/rules', '.cursor'],
    legacyCounterpart: '.cursorrules',
    frontmatter: [
      '---',
      'description: Agent Context Memory (ACM) workspace governance rules',
      'alwaysApply: true',
      '---',
    ].join('\n'),
  },
  {
    path: '.cursorrules',
    format: 'markdown',
    localOnly: false,
    legacy: true,
  },
  {
    path: '.windsurf/rules/acm-governance.md',
    format: 'frontmatter',
    localOnly: false,
    dirHints: ['.windsurf/rules', '.windsurf'],
    legacyCounterpart: '.windsurfrules',
    frontmatter: [
      '---',
      'trigger: always_on',
      'description: Agent Context Memory (ACM) workspace governance rules',
      '---',
    ].join('\n'),
  },
  {
    path: '.windsurfrules',
    format: 'markdown',
    localOnly: false,
    legacy: true,
  },
  {
    path: '.github/copilot-instructions.md',
    format: 'markdown',
    localOnly: false,
  },
  {
    path: '.clinerules',
    format: 'markdown',
    localOnly: false,
  },
];

const PRESET_RULE_FILES = [
  'CLAUDE.md',
  'CLAUDE.local.md',
  'GEMINI.md',
  'AGENTS.md',
  '.agents/rules/acm-governance.md',
  '.cursor/rules/acm-governance.mdc',
  '.cursorrules',
  '.windsurf/rules/acm-governance.md',
  '.windsurfrules',
  '.github/copilot-instructions.md',
  '.clinerules',
];

function getRuleFileOptions(lang = DEFAULT_LANGUAGE) {
  return [
    { value: 'AGENTS.md', label: 'AGENTS.md', hint: t('rules.optAgentsHint', {}, lang) },
    { value: 'CLAUDE.md', label: 'CLAUDE.md', hint: t('rules.optClaudeHint', {}, lang) },
    { value: 'GEMINI.md', label: 'GEMINI.md', hint: t('rules.optGeminiHint', {}, lang) },
    { value: '.clinerules', label: '.clinerules', hint: t('rules.optClineHint', {}, lang) },
    { value: 'CLAUDE.local.md', label: 'CLAUDE.local.md', hint: t('rules.optClaudeLocalHint', {}, lang) },
    {
      value: '.agents/rules/acm-governance.md',
      label: '.agents/rules/acm-governance.md',
      hint: t('rules.optAntigravityLocalHint', {}, lang),
    },
    {
      value: '.cursor/rules/acm-governance.mdc',
      label: '.cursor/rules/acm-governance.mdc',
      hint: t('rules.optCursorMdcHint', {}, lang),
    },
    {
      value: '.windsurf/rules/acm-governance.md',
      label: '.windsurf/rules/acm-governance.md',
      hint: t('rules.optWindsurfRulesHint', {}, lang),
    },
    {
      value: '.github/copilot-instructions.md',
      label: '.github/copilot-instructions.md',
      hint: t('rules.optCopilotHint', {}, lang),
    },
    {
      value: '__custom__',
      label: t('rules.optCustomLabel', {}, lang),
      hint: t('rules.optCustomHint', {}, lang),
    },
  ];
}

const RULE_FILE_OPTIONS = getRuleFileOptions(DEFAULT_LANGUAGE);

/**
 * Safely imports pure-ESM @clack/prompts inside CJS.
 * Returns null if unavailable so the built-in readline fallback takes over cleanly.
 */
async function loadClack() {
  try {
    return await import('@clack/prompts');
  } catch (_) {
    return null;
  }
}

function isEnvTruthy(value) {
  const norm = String(value || '').trim().toLowerCase();
  return norm === '1' || norm === 'true';
}

/**
 * Determines whether the current session can safely run interactive terminal prompts.
 * Respects explicit flags, CI/agent non-interactive env vars, and TTY capabilities.
 *
 * @param {object} [options={}]
 * @returns {boolean}
 */
function isInteractiveTerminal(options = {}) {
  if (options.nonInteractive) {
    return false;
  }
  if (typeof options.isInteractive === 'boolean') {
    return options.isInteractive;
  }
  if (options.forceInteractive) {
    return true;
  }
  const env = options.env || process.env;
  if (
    isEnvTruthy(env.ACM_NON_INTERACTIVE) ||
    isEnvTruthy(env.CI) ||
    isEnvTruthy(env.GITHUB_ACTIONS) ||
    String(env.TERM || '').trim().toLowerCase() === 'dumb'
  ) {
    return false;
  }
  const inStream = options.input || process.stdin;
  const outStream = options.output || process.stdout;
  return Boolean(inStream && inStream.isTTY && outStream && outStream.isTTY);
}

const START_MARKER = ACM_MANIFEST.governanceRules.startMarker;
const END_MARKER = ACM_MANIFEST.governanceRules.endMarker;
const EXPECTED_BODY = ACM_MANIFEST.governanceRules.expectedBody;
const GOVERNANCE_SNIPPET = getFullGovernanceSnippet(DEFAULT_LANGUAGE);
const POINTER_SNIPPET = getGovernancePointerSnippet(DEFAULT_LANGUAGE);

/**
 * Normalizes line endings and trailing whitespace for reliable text comparison.
 */
function normalizeText(text) {
  if (!text) return '';
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim();
}

function getRuleAdapterForPath(filePath) {
  const norm = String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return null;
  for (const adapter of AGENT_RULE_ADAPTERS) {
    if (norm === adapter.path || norm.endsWith(`/${adapter.path}`)) {
      return adapter;
    }
  }
  return null;
}

function getLocalRuleGitignoreEntries(targetFiles = []) {
  const entries = [];
  const list = Array.isArray(targetFiles) ? targetFiles : [];
  for (const rel of list) {
    const relNorm = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
    const adapter = AGENT_RULE_ADAPTERS.find((item) => item.path === relNorm);
    if (adapter && adapter.localOnly) {
      entries.push(`/${adapter.path}`);
    }
  }
  return Array.from(new Set(entries));
}

function isExistingDirectory(fullPath) {
  try {
    return fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory();
  } catch (_) {
    return false;
  }
}

/**
 * Scans targetDir for preset AI agent rule files and modern IDE rule directories.
 * @param {string} targetDir
 * @returns {string[]}
 */
function scanPresetRules(targetDir) {
  const detected = [];
  for (const file of PRESET_RULE_FILES) {
    const fullPath = path.join(targetDir, file);
    if (fs.existsSync(fullPath)) {
      detected.push(file);
    }
  }

  for (const adapter of AGENT_RULE_ADAPTERS) {
    if (!Array.isArray(adapter.dirHints) || adapter.dirHints.length === 0) {
      continue;
    }
    if (detected.includes(adapter.path)) {
      continue;
    }
    if (adapter.legacyCounterpart && detected.includes(adapter.legacyCounterpart)) {
      continue;
    }
    const hasDirHint = adapter.dirHints.some((relDir) =>
      isExistingDirectory(path.join(targetDir, relDir))
    );
    if (hasDirHint) {
      detected.push(adapter.path);
    }
  }

  return detected;
}

/**
 * Idempotently injects or updates the ACM governance marker block inside a rule file.
 * Defaults to lightweight entry pointer ('pointer'); pass mode: 'full' for .agents/acm/ACM_GOVERNANCE.md.
 * @param {string} filePath
 * @param {object} [options={}]
 * @returns {{ file: string, created: boolean, updated: boolean }}
 */
function injectRuleToFile(filePath, options = {}) {
  const lang = options.lang || (options.profile && options.profile.lang) || DEFAULT_LANGUAGE;
  const mode = options.mode === 'full' ? 'full' : 'pointer';
  const snippet =
    mode === 'full'
      ? getFullGovernanceSnippet(lang, options.profile || null)
      : getGovernancePointerSnippet(lang);
  const adapter = getRuleAdapterForPath(filePath);
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  if (!fs.existsSync(filePath)) {
    const initialContent =
      adapter && adapter.frontmatter
        ? `${adapter.frontmatter}\n\n${snippet}\n`
        : `${snippet}\n`;
    fs.writeFileSync(filePath, initialContent, 'utf-8');
    return { file: filePath, created: true, updated: false };
  }

  const content = fs.readFileSync(filePath, 'utf-8');
  const startIndex = content.indexOf(START_MARKER);
  const endIndex = content.indexOf(END_MARKER);

  if (startIndex !== -1 && endIndex !== -1) {
    const before = content.slice(0, startIndex).trimEnd();
    const after = content.slice(endIndex + END_MARKER.length).trimStart();
    // `after` keeps the file's original ending; appending another '\n' would grow the file on every re-sync.
    const newContent = (before ? before + '\n\n' : '') + snippet + (after ? '\n\n' + after : '\n');
    if (newContent === content) {
      return { file: filePath, created: false, updated: false };
    }
    writeFileAtomic(filePath, newContent);
    return { file: filePath, created: false, updated: true };
  }

  const frontmatterMatch = content.match(/^(---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$))/);
  if (frontmatterMatch) {
    const fm = frontmatterMatch[1].trimEnd();
    const rest = content.slice(frontmatterMatch[1].length).trimStart();
    const newContent = `${fm}\n\n${snippet}${rest ? `\n\n---\n\n${rest}` : ''}\n`;
    writeFileAtomic(filePath, newContent);
    return { file: filePath, created: false, updated: true };
  }

  const newContent = snippet + '\n\n---\n\n' + content.trimStart();
  writeFileAtomic(filePath, newContent);
  return { file: filePath, created: false, updated: true };
}

/**
 * Inspects a rule file to verify whether the ACM governance block matches any official canonical template.
 * @param {string} filePath
 * @returns {{ status: 'NOT_EXISTS' | 'NOT_FOUND' | 'EXACT_MATCH' | 'MODIFIED', actualBody?: string, expectedBody: string }}
 */
function checkRuleContentDrift(filePath) {
  if (!fs.existsSync(filePath)) {
    return { status: 'NOT_EXISTS', expectedBody: EXPECTED_BODY };
  }

  const content = fs.readFileSync(filePath, 'utf-8');
  const startIndex = content.indexOf(START_MARKER);
  const endIndex = content.indexOf(END_MARKER);

  if (startIndex === -1 || endIndex === -1 || endIndex <= startIndex) {
    return { status: 'NOT_FOUND', expectedBody: EXPECTED_BODY };
  }

  const actualRaw = content.slice(startIndex + START_MARKER.length, endIndex);
  const normalizedActual = normalizeText(actualRaw);
  const matchedExpected = getAllGovernanceBodies().find(
    (body) => normalizeText(body) === normalizedActual
  );

  if (matchedExpected) {
    return { status: 'EXACT_MATCH', actualBody: actualRaw, expectedBody: matchedExpected };
  }

  return { status: 'MODIFIED', actualBody: actualRaw, expectedBody: EXPECTED_BODY };
}

/**
 * Prompts the user interactively for confirmation.
 */
function promptConfirm(questionText, options = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: options.input || process.stdin,
      output: options.output || process.stdout,
    });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      rl.close();
      resolve(value);
    };
    rl.on('SIGINT', () => finish(false));
    rl.on('close', () => finish(false));
    rl.question(questionText, (answer) => {
      const trimmed = String(answer || '').trim().toLowerCase();
      finish(trimmed === 'y' || trimmed === 'yes');
    });
  });
}

/**
 * Safely strips the ACM governance marker block from a rule file.
 * @param {string} filePath
 * @param {object} [options={}]
 * @returns {Promise<{ file: string, status: 'SKIPPED' | 'PRESERVED' | 'CLEANED' | 'REMOVED_FILE', detail?: string }>}
 */
async function removeRuleFromFile(filePath, options = {}) {
  const force = Boolean(options.force);
  const lang = options.lang || DEFAULT_LANGUAGE;
  const tr = createTranslator(lang);
  const isInteractive = isInteractiveTerminal(options);

  if (!fs.existsSync(filePath)) {
    return { file: filePath, status: 'SKIPPED', detail: tr('rules.detailNotExists') };
  }

  const driftResult = checkRuleContentDrift(filePath);

  if (driftResult.status === 'NOT_FOUND') {
    return { file: filePath, status: 'SKIPPED', detail: tr('rules.detailNoMarker') };
  }

  if (driftResult.status === 'MODIFIED' && !force) {
    const relName = path.basename(filePath);
    console.log(tr('rules.driftWarn', { file: relName }));
    if (isInteractive) {
      const confirmed = await promptConfirm(tr('rules.driftPrompt'), {
        input: options.input,
        output: options.output,
      });
      if (!confirmed) {
        console.log(tr('rules.driftPreservedUser', { file: relName }));
        return { file: filePath, status: 'PRESERVED', detail: tr('rules.detailUserDeclined') };
      }
    } else {
      console.log(tr('rules.driftPreservedNonInteractive'));
      return { file: filePath, status: 'PRESERVED', detail: tr('rules.detailNonInteractiveSafe') };
    }
  }

  return stripMarkerBlockFromFile(filePath, tr);
}

/**
 * Removes the ACM marker block (and its separator) from a rule file, deleting the file when nothing
 * but default frontmatter remains. Callers are responsible for drift checks.
 */
function stripMarkerBlockFromFile(filePath, tr) {
  const content = fs.readFileSync(filePath, 'utf-8');
  const startIndex = content.indexOf(START_MARKER);
  const endIndex = content.indexOf(END_MARKER);

  let before = content.slice(0, startIndex);
  let after = content.slice(endIndex + END_MARKER.length);

  after = after.replace(/^\s*---\s*(\r?\n)?/, '');
  const beforeTrimmed = before.replace(/\r\n/g, '\n').trimEnd();
  const isPureYamlFrontmatter =
    /^---\n[\s\S]*?\n---$/.test(beforeTrimmed) &&
    (beforeTrimmed.match(/^---$/gm) || []).length === 2;
  if (!isPureYamlFrontmatter) {
    before = before.replace(/(\r?\n)?\s*---\s*$/, '');
  }

  const remaining = (before.trimEnd() + (after.trim() ? '\n\n' + after.trimStart() : '')).trim();
  const adapter = getRuleAdapterForPath(filePath);
  const onlyDefaultFrontmatter =
    adapter &&
    adapter.frontmatter &&
    normalizeText(remaining) === normalizeText(adapter.frontmatter);

  if (!remaining || onlyDefaultFrontmatter) {
    fs.unlinkSync(filePath);
    return { file: filePath, status: 'REMOVED_FILE', detail: tr('rules.detailRemovedEmpty') };
  }

  fs.writeFileSync(filePath, remaining + '\n', 'utf-8');
  return { file: filePath, status: 'CLEANED', detail: tr('rules.detailCleaned') };
}

/**
 * Built-in readline fallback when @clack/prompts cannot be loaded.
 * @param {string} [lang=DEFAULT_LANGUAGE]
 * @param {object} [options={}]
 * @returns {Promise<string[] | null>}
 */
function promptCustomRuleFileFallback(lang = DEFAULT_LANGUAGE, options = {}) {
  const tr = createTranslator(lang);
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: options.input || process.stdin,
      output: options.output || process.stdout,
    });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      rl.close();
      resolve(value);
    };
    rl.on('SIGINT', () => finish(null));
    rl.on('close', () => finish(null));

    if (!options.silent) {
      console.log(options.fallbackNotice || tr('rules.fallbackNoRules'));
      console.log(tr('rules.fallbackExamples'));
    }
    rl.question(tr('rules.fallbackPrompt'), (answer) => {
      const trimmed = String(answer || '').trim();
      if (!trimmed) {
        const defaults =
          Array.isArray(options.initialValues) && options.initialValues.length > 0
            ? options.initialValues
            : ['AGENTS.md'];
        return finish(defaults);
      }
      const files = trimmed
        .split(',')
        .map((f) => f.trim())
        .filter((f) => f.length > 0);
      finish(files.length > 0 ? files : ['AGENTS.md']);
    });
  });
}

/**
 * Prompts for AI agent rule file selection via @clack/prompts multiselect when detection is ambiguous,
 * missing, or unreadable. Returns null if the user cancels (e.g. Ctrl+C).
 * @param {object} [options={}]
 * @returns {Promise<string[] | null>}
 */
async function promptCustomRuleFile(options = {}) {
  const lang = options.lang || DEFAULT_LANGUAGE;
  const tr = createTranslator(lang);
  const clack = options.useClack === false ? null : await loadClack();
  if (!clack) {
    return promptCustomRuleFileFallback(lang, options);
  }

  const ioOpts = {};
  if (options.input) ioOpts.input = options.input;
  if (options.output) ioOpts.output = options.output;

  if (!options.silent) {
    clack.log.info(options.noticeMessage || tr('rules.clackNoRules'), ioOpts);
  }

  const ruleOptions = getRuleFileOptions(lang);
  const allowedOptionValues = new Set(ruleOptions.map((opt) => opt.value));
  const rawInitials =
    Array.isArray(options.initialValues) && options.initialValues.length > 0
      ? options.initialValues.filter((val) => allowedOptionValues.has(val))
      : [];
  const initialValues = rawInitials.length > 0 ? rawInitials : ['AGENTS.md'];

  const selected = await clack.multiselect({
    message: tr('rules.clackSelectPrompt'),
    options: ruleOptions,
    initialValues,
    required: true,
    ...ioOpts,
  });

  if (clack.isCancel(selected)) {
    return null;
  }

  const resolvedFiles = selected.filter((item) => item !== '__custom__');

  if (selected.includes('__custom__')) {
    const customInput = await clack.text({
      message: tr('rules.clackCustomPrompt'),
      placeholder: '.github/copilot-instructions.md',
      validate: (value) => {
        if (!value || !value.trim()) {
          return tr('rules.clackCustomRequired');
        }
        return undefined;
      },
      ...ioOpts,
    });

    if (clack.isCancel(customInput)) {
      return null;
    }

    const customList = String(customInput)
      .split(',')
      .map((f) => f.trim())
      .filter(Boolean);
    resolvedFiles.push(...customList);
  }

  const uniqueFiles = Array.from(new Set(resolvedFiles));
  return uniqueFiles.length > 0 ? uniqueFiles : ['AGENTS.md'];
}

function uniqueList(list) {
  return Array.from(new Set((Array.isArray(list) ? list : []).filter(Boolean)));
}

function formatAgentSignals(signalMap) {
  return Object.entries(signalMap || {})
    .map(([agent, list]) => `${agent}: ${(list || []).join(', ')}`)
    .join('; ');
}

/** Entry file an agent actually reads; AGENTS.md readers (standard, cline) map to AGENTS.md. */
function entryFilesForAgents(agents) {
  return uniqueList(
    (Array.isArray(agents) ? agents : []).map((agentId) =>
      agentId === 'claude' || agentId === 'gemini' ? AGENT_PROFILES[agentId].ruleFile : 'AGENTS.md'
    )
  );
}

/**
 * Resolves installation rule targets and canonical agent IDs.
 * Order: --rule-file (literal) > --agent (planned) > layered detection
 * (runtime env R > project directory P > host traces H). Detected agent sets are placed via
 * planPointerTargets(): one AGENTS.md pointer plus one-line `@AGENTS.md` bridges for agents
 * that do not read AGENTS.md. R/P conflicts apply P ∪ R; prompts remain only for multiple,
 * missing, or unreadable project signals. Returns null if the user cancels interactive selection.
 * Result: { ruleFiles, bridgeFiles, dedupeFiles, agents, detection, signals, source }.
 */
async function resolveInstallTargets(targetDir, options = {}) {
  const silent = Boolean(options.silent);
  const lang = options.lang || resolveLanguage(targetDir);
  const tr = createTranslator(lang);

  if (options.ruleFile) {
    const targetFiles = Array.isArray(options.ruleFile)
      ? options.ruleFile.map((f) => String(f || '').trim()).filter(Boolean)
      : typeof options.ruleFile === 'string'
        ? options.ruleFile
            .split(',')
            .map((f) => f.trim())
            .filter(Boolean)
        : [];
    if (targetFiles.length > 0) {
      return {
        ruleFiles: Array.from(new Set(targetFiles)),
        bridgeFiles: [],
        dedupeFiles: [],
        agents: inferAgentsFromRuleFiles(targetFiles),
        detection: null,
        signals: null,
        source: 'rule-file',
      };
    }
  }

  const resolvedRoot = path.resolve(targetDir || process.cwd());

  if (options.agent) {
    const parsed = parseAgentFlag(options.agent);
    if (!parsed.ok) {
      throw new Error(
        tr('cli.unsupportedAgent', {
          agent: parsed.invalid,
          supported: parsed.supported.join(', '),
        })
      );
    }
    const plan = planPointerTargets(parsed.plannedAgents, resolvedRoot);
    return {
      ruleFiles: uniqueList([...plan.pointerFiles, ...parsed.explicitRuleFiles]),
      bridgeFiles: plan.bridgeFiles,
      dedupeFiles: plan.dedupeFiles,
      agents: parsed.agents,
      detection: null,
      signals: null,
      source: 'agent-flag',
    };
  }

  const signals = detectAgentSignals(targetDir, options);
  const detection = signals.project;
  const runtimeAgents = signals.runtime.agents;
  const hostAgents = signals.host.agents;

  const buildPlanned = (agents, source, baseFiles = []) => {
    const plan = planPointerTargets(agents, resolvedRoot);
    return {
      ruleFiles: uniqueList([...baseFiles, ...plan.pointerFiles]),
      bridgeFiles: plan.bridgeFiles,
      dedupeFiles: plan.dedupeFiles,
      agents: uniqueList([...inferAgentsFromRuleFiles(baseFiles), ...agents]),
      detection,
      signals,
      source,
    };
  };
  const announce = (resolved) => {
    if (silent) return resolved;
    if (resolved.source === 'detected-runtime' || resolved.source === 'detected-union') {
      console.log(
        tr(resolved.source === 'detected-runtime' ? 'rules.autoScanRuntime' : 'rules.autoScanUnion', {
          runtime: runtimeAgents.join(', '),
          signals: formatAgentSignals(signals.runtime.signals),
          project: detection.agents.join(', ') || '-',
        })
      );
    }
    console.log(
      tr('rules.autoScanDetected', {
        count: resolved.ruleFiles.length,
        files: resolved.ruleFiles.join(', '),
      })
    );
    if (resolved.bridgeFiles.length > 0) {
      console.log(tr('rules.autoScanBridges', { files: resolved.bridgeFiles.join(', ') }));
    }
    return resolved;
  };

  // 1. Single project profile without a runtime signal: current behavior with minimal placement.
  if (detection.status === 'single' && runtimeAgents.length === 0) {
    if (
      detection.agents[0] === 'standard' &&
      !fs.existsSync(path.join(resolvedRoot, 'AGENTS.md')) &&
      detection.existingAcmRuleFiles.length > 0
    ) {
      return announce({
        ruleFiles: [...detection.existingAcmRuleFiles],
        bridgeFiles: [],
        dedupeFiles: [],
        agents: detection.agents,
        detection,
        signals,
        source: 'detected-single',
      });
    }
    return announce(buildPlanned(detection.agents, 'detected-single'));
  }

  // 2. Runtime signal with zero or one project profile: apply P ∪ R without prompting.
  //    Bridges keep the union cheap, so even interactive sessions skip the selection prompt.
  if (runtimeAgents.length > 0 && (detection.status === 'single' || detection.status === 'none')) {
    let source = 'detected-runtime';
    if (detection.status === 'single') {
      source = runtimeAgents.every((a) => detection.agents.includes(a)) ? 'detected-single' : 'detected-union';
    }
    const baseFiles = detection.status === 'none' ? detection.existingAcmRuleFiles : [];
    return announce(buildPlanned(uniqueList([...detection.agents, ...runtimeAgents]), source, baseFiles));
  }

  const isInteractive = isInteractiveTerminal(options);

  // 3. Unreadable project directory in non-interactive mode: trust the runtime executor when present.
  if (detection.status === 'unreadable' && runtimeAgents.length > 0 && !isInteractive) {
    return announce(buildPlanned(runtimeAgents, 'detected-runtime'));
  }

  if (isInteractive) {
    let noticeMessage = tr('rules.clackNoRules');
    let fallbackNotice = tr('rules.fallbackNoRules');
    let initialValues = ['AGENTS.md'];

    if (detection.status === 'multiple') {
      noticeMessage = tr('rules.clackMultipleDetected', {
        files: detection.ruleFiles.join(', '),
      });
      fallbackNotice = tr('rules.fallbackMultiple', {
        files: detection.ruleFiles.join(', '),
      });
      initialValues = uniqueList([...detection.ruleFiles, ...entryFilesForAgents(runtimeAgents)]);
    } else if (detection.status === 'unreadable') {
      noticeMessage = tr('rules.clackUnreadable', {
        error: detection.error || 'IO error',
      });
      fallbackNotice = tr('rules.fallbackUnreadable', {
        error: detection.error || 'IO error',
      });
      const hinted = entryFilesForAgents([...runtimeAgents, ...hostAgents]);
      if (hinted.length > 0) initialValues = hinted;
    } else if (hostAgents.length > 0) {
      noticeMessage = tr('rules.clackHostDetected', { agents: hostAgents.join(', ') });
      initialValues = entryFilesForAgents(hostAgents);
    }

    const selected = await promptCustomRuleFile({
      ...options,
      lang,
      initialValues,
      noticeMessage,
      fallbackNotice,
    });
    if (selected === null) {
      return null;
    }
    return {
      ruleFiles: selected,
      bridgeFiles: [],
      dedupeFiles: [],
      agents: inferAgentsFromRuleFiles(selected),
      detection,
      signals,
      source: 'prompt',
    };
  }

  const baseFiles =
    detection.existingAcmRuleFiles.length > 0 ? [...detection.existingAcmRuleFiles] : ['AGENTS.md'];

  // 4. Multiple project profiles in non-interactive mode: conservative fallback ∪ runtime executor.
  if (runtimeAgents.length > 0) {
    return announce(buildPlanned(runtimeAgents, 'detected-union', baseFiles));
  }

  if (detection.existingAcmRuleFiles.length > 0) {
    if (!silent) {
      console.log(
        tr('rules.autoScanDetected', {
          count: baseFiles.length,
          files: baseFiles.join(', '),
        })
      );
    }
    return {
      ruleFiles: baseFiles,
      bridgeFiles: [],
      dedupeFiles: [],
      agents: inferAgentsFromRuleFiles(baseFiles),
      detection,
      signals,
      source: 'preserved-existing',
    };
  }

  if (!silent) {
    if (detection.status === 'multiple') {
      console.log(
        tr('rules.autoFallbackMultiple', {
          files: detection.ruleFiles.join(', '),
        })
      );
    } else if (detection.status === 'unreadable') {
      console.log(tr('rules.autoFallbackUnreadable'));
    } else {
      console.log(tr('rules.autoFallbackDefault'));
      if (hostAgents.length > 0) {
        console.log(tr('rules.hostHint', { agents: hostAgents.join(', ') }));
      }
    }
  }
  return {
    ruleFiles: ['AGENTS.md'],
    bridgeFiles: [],
    dedupeFiles: [],
    agents: ['standard'],
    detection,
    signals,
    source: 'fallback-non-interactive',
  };
}

/**
 * Resolves the target AI agent rule files for the project.
 * Returns null if the user cancels interactive selection.
 */
async function resolveTargetRuleFiles(targetDir, options = {}) {
  const resolved = await resolveInstallTargets(targetDir, options);
  return resolved ? resolved.ruleFiles : null;
}

/**
 * Synchronizes the composed modular governance block inside .agents/acm/ACM_GOVERNANCE.md.
 * Preserves user-modified (MODIFIED) blocks unless force=true.
 */
function syncComposedGovernanceDoc(targetDir, options = {}) {
  const resolvedRoot = path.resolve(targetDir || process.cwd());
  const govRel = '.agents/acm/ACM_GOVERNANCE.md';
  const govPath = path.join(resolvedRoot, '.agents', 'acm', 'ACM_GOVERNANCE.md');
  if (!fs.existsSync(govPath)) {
    return { status: 'NOT_EXISTS', file: govRel };
  }
  if (options.skipIfProtected) {
    return { status: 'SKIPPED_PROTECTED', file: govRel };
  }

  const profile = options.profile || resolveRuleProfileFromProject(resolvedRoot, options);
  const drift = checkRuleContentDrift(govPath);
  let status;
  if (drift.status === 'MODIFIED' && !options.force) {
    status = 'PRESERVED';
  } else {
    injectRuleToFile(govPath, {
      lang: profile.lang,
      profile,
      mode: 'full',
    });
    status = drift.status === 'NOT_FOUND' ? 'INJECTED' : 'UPDATED';
  }
  // The lower body is judged independently of the top block: a customized top block must not
  // block the body language switch, and vice versa.
  const body = syncGovernanceDocBody(resolvedRoot, govPath, profile.lang);
  return { status, file: govRel, profile, body: body.status, bodyHash: body.hash };
}

function readRecordedGovernanceBodyHash(resolvedRoot) {
  const { meta } = readRuleTargetsFromMeta(resolvedRoot);
  return meta && typeof meta.governanceBodyHash === 'string' ? meta.governanceBodyHash : null;
}

/**
 * Classifies the lower body (Canonical Spec after the marker block) of ACM_GOVERNANCE.md against
 * the target language template without writing.
 * @returns {{ action: 'update'|'unchanged'|'preserve'|'skip', hash: string|null, targetHash: string|null }}
 */
function classifyGovernanceDocBody(resolvedRoot, govPath, lang) {
  if (!fs.existsSync(govPath)) return { action: 'skip', hash: null, targetHash: null };
  const parts = splitGovernanceDoc(fs.readFileSync(govPath, 'utf-8'));
  const targetBody = getGovernanceDocBody(lang);
  if (!parts || targetBody === null) return { action: 'skip', hash: null, targetHash: null };
  const hash = hashGovernanceDocBody(parts.body);
  const targetHash = hashGovernanceDocBody(targetBody);
  if (hash === targetHash) return { action: 'unchanged', hash, targetHash };
  const recorded = readRecordedGovernanceBodyHash(resolvedRoot);
  return {
    action: isCanonicalGovernanceDocBody(parts.body, recorded) ? 'update' : 'preserve',
    hash,
    targetHash,
  };
}

/**
 * Replaces the lower body with the target language template only when it is provably an unmodified
 * ACM original (recorded hash, current template, or frozen legacy hash). User-edited bodies are never
 * touched, even with --force. Keeps the file's existing line-ending style so switching back restores
 * the original bytes, and records the written fingerprint in meta.json.
 */
function syncGovernanceDocBody(resolvedRoot, govPath, lang) {
  const verdict = classifyGovernanceDocBody(resolvedRoot, govPath, lang);
  if (verdict.action === 'skip') return { status: 'SKIPPED', hash: null };
  if (verdict.action === 'preserve') return { status: 'PRESERVED', hash: verdict.hash };
  if (verdict.action === 'update') {
    const content = fs.readFileSync(govPath, 'utf-8');
    const parts = splitGovernanceDoc(content);
    // Keep the existing separator after the marker and the file's line-ending style; swap only the text.
    const leading = parts.body.match(/^\s*/)[0];
    let nextBody = getGovernanceDocBody(lang).replace(/^\s+/, '');
    if (parts.body.includes('\r\n')) {
      nextBody = nextBody.replace(/\n/g, '\r\n');
    }
    writeFileAtomic(govPath, parts.head + leading + nextBody);
  }
  updateMetaFields(resolvedRoot, { governanceBodyHash: verdict.targetHash });
  return { status: verdict.action === 'update' ? 'UPDATED' : 'UNCHANGED', hash: verdict.targetHash };
}

/**
 * Injects or updates governance pointer rules (or explicit mode) in all target files.
 */
function applyGovernanceRules(targetDir, targetFiles, options = {}) {
  const silent = Boolean(options.silent);
  const lang = options.lang || (options.profile && options.profile.lang) || resolveLanguage(targetDir);
  const profile = options.profile || null;
  const mode = options.mode === 'full' ? 'full' : 'pointer';
  const tr = createTranslator(lang);
  const actions = [];
  for (const relFile of targetFiles) {
    const fullPath = path.resolve(targetDir, relFile);
    const result = injectRuleToFile(fullPath, { lang, profile, mode });
    const relResult = path.relative(targetDir, fullPath);
    actions.push({ ...result, relFile: relResult });
    if (!silent) {
      if (result.created) {
        console.log(tr('rules.ruleCreated', { file: relResult }));
      } else {
        console.log(tr('rules.ruleSynced', { file: relResult }));
      }
    }
  }

  // One-line `@AGENTS.md` bridges for agents that do not read AGENTS.md natively.
  // Only absent files are created so a user's own entry file is never overwritten.
  const bridgeActions = [];
  for (const relFile of uniqueList(options.bridgeFiles)) {
    const fullPath = path.resolve(targetDir, relFile);
    const relResult = path.relative(targetDir, fullPath);
    if (fs.existsSync(fullPath)) {
      bridgeActions.push({ file: fullPath, relFile: relResult, bridge: true, created: false });
      continue;
    }
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, BRIDGE_FILE_CONTENT, 'utf-8');
    bridgeActions.push({ file: fullPath, relFile: relResult, bridge: true, created: true });
    if (!silent) {
      console.log(tr('rules.bridgeCreated', { file: relResult }));
    }
  }

  // An entry file that imports AGENTS.md must not also carry its own pointer (double load).
  const dedupeActions = [];
  const agentsMdHasPointer = targetFiles.some((f) => normalizeRelPath(f) === 'AGENTS.md');
  if (agentsMdHasPointer) {
    for (const relFile of uniqueList(options.dedupeFiles)) {
      const fullPath = path.resolve(targetDir, relFile);
      if (!fs.existsSync(fullPath)) continue;
      if (!hasAgentsMdImport(fs.readFileSync(fullPath, 'utf-8'))) continue;
      if (checkRuleContentDrift(fullPath).status !== 'EXACT_MATCH') continue;
      const result = stripMarkerBlockFromFile(fullPath, tr);
      const relResult = path.relative(targetDir, fullPath);
      dedupeActions.push({ ...result, relFile: relResult, deduped: true });
      if (!silent) {
        console.log(tr('rules.pointerDeduped', { file: relResult }));
      }
    }
  }

  let governanceDoc = null;
  if (options.syncGovernanceDoc) {
    governanceDoc = syncComposedGovernanceDoc(targetDir, {
      profile,
      force: Boolean(options.force),
      skipIfProtected: Boolean(options.skipGovIfProtected),
    });
  }
  return { files: targetFiles, actions, bridgeActions, dedupeActions, governanceDoc };
}

function normalizeRelPath(relPath) {
  return String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Re-syncs .agents/acm/ACM_GOVERNANCE.md (composed rules) and unmodified (EXACT_MATCH)
 * entry rule files (pointer) with the project's current composed profile.
 * User-modified (MODIFIED) blocks are preserved untouched.
 */
function syncRulesFromCurrentConfig(targetDir, options = {}) {
  const resolvedRoot = path.resolve(targetDir || process.cwd());
  const profile = options.profile || resolveRuleProfileFromProject(resolvedRoot, options);
  // The ACM package repository keeps the canonical (English) governance sources; never rewrite
  // them from a host-style config change (e.g. config.language set inside the self-repo).
  if (!options.allowSelfRepo && isAcmSelfRepository(resolvedRoot)) {
    return { updated: [], preserved: [], skipped: [], profile, governanceDoc: null, selfRepo: true };
  }
  const metaPath = resolveMetaPath(resolvedRoot);
  let targetFiles = [];
  let govProtectedInMeta = false;
  if (fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      if (meta && Array.isArray(meta.ruleFiles)) {
        targetFiles = meta.ruleFiles.filter(Boolean);
      }
      if (meta && Array.isArray(meta.skippedExistingFiles)) {
        govProtectedInMeta = meta.skippedExistingFiles.includes('.agents/acm/ACM_GOVERNANCE.md');
      }
    } catch (_) {}
  }
  if (targetFiles.length === 0) {
    targetFiles = scanPresetRules(resolvedRoot);
  }

  const governanceDoc = syncComposedGovernanceDoc(resolvedRoot, {
    profile,
    force: Boolean(options.force),
    skipIfProtected: Boolean(options.skipGovIfProtected || (govProtectedInMeta && !options.force)),
  });

  const updated = [];
  const unchanged = [];
  const preserved = [];
  const skipped = [];
  const tr = createTranslator(profile.lang);
  const silent = Boolean(options.silent);

  for (const relFile of targetFiles) {
    const fullPath = path.resolve(resolvedRoot, relFile);
    if (!fs.existsSync(fullPath)) {
      skipped.push(relFile);
      continue;
    }
    const drift = checkRuleContentDrift(fullPath);
    if (drift.status === 'EXACT_MATCH') {
      const res = injectRuleToFile(fullPath, { lang: profile.lang, profile, mode: 'pointer' });
      if (res.updated || res.created) {
        updated.push(relFile);
      } else {
        unchanged.push(relFile);
      }
      if (!silent) {
        console.log(tr('rules.ruleSynced', { file: relFile }));
      }
    } else if (drift.status === 'MODIFIED') {
      preserved.push(relFile);
    } else {
      skipped.push(relFile);
    }
  }

  return { updated, unchanged, preserved, skipped, profile, governanceDoc };
}

function extractMarkerBody(text) {
  const src = String(text || '');
  const startIndex = src.indexOf(START_MARKER);
  const endIndex = src.indexOf(END_MARKER);
  if (startIndex === -1 || endIndex === -1 || endIndex <= startIndex) return null;
  return src.slice(startIndex + START_MARKER.length, endIndex);
}

function readRuleTargetsFromMeta(resolvedRoot) {
  const metaPath = resolveMetaPath(resolvedRoot);
  const out = { meta: null, metaPath, ruleFiles: [], govProtected: false };
  if (!fs.existsSync(metaPath)) return out;
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
      out.meta = meta;
      if (Array.isArray(meta.ruleFiles)) out.ruleFiles = meta.ruleFiles.filter(Boolean);
      if (Array.isArray(meta.skippedExistingFiles)) {
        out.govProtected = meta.skippedExistingFiles.includes('.agents/acm/ACM_GOVERNANCE.md');
      }
    }
  } catch (_) {}
  return out;
}

/**
 * Classifies a rule file's marker block against the target composed snippet without writing.
 * @returns {'update'|'unchanged'|'preserve'|'skip'}
 */
function classifyMarkerTarget(fullPath, targetSnippet) {
  const drift = checkRuleContentDrift(fullPath);
  if (drift.status === 'EXACT_MATCH') {
    const targetBody = extractMarkerBody(targetSnippet);
    return normalizeText(drift.actualBody) === normalizeText(targetBody) ? 'unchanged' : 'update';
  }
  if (drift.status === 'MODIFIED') return 'preserve';
  return 'skip';
}

/**
 * Computes (without writing anything) what a language switch would change:
 * meta.json language, the composed governance block, and entry rule pointers.
 * Only canonical (EXACT_MATCH) blocks are scheduled for rewrite; user-modified blocks are preserved.
 *
 * @param {string} targetDir
 * @param {{ lang: string, config?: object }} options
 */
function planLanguageSync(targetDir, options = {}) {
  const resolvedRoot = path.resolve(targetDir || process.cwd());
  const lang = normalizeLanguage(options.lang) || resolveLanguage(resolvedRoot);
  const config = options.config ? { ...options.config, language: lang } : null;
  const profile = resolveRuleProfileFromProject(resolvedRoot, {
    ...(config ? { config } : {}),
    lang,
  });
  const selfRepo = isAcmSelfRepository(resolvedRoot);
  const { meta, metaPath, ruleFiles, govProtected } = readRuleTargetsFromMeta(resolvedRoot);

  const metaFrom = meta && typeof meta.language === 'string' ? normalizeLanguage(meta.language) : null;
  const plan = {
    lang,
    selfRepo,
    profile,
    meta: {
      file: path.relative(resolvedRoot, metaPath).replace(/\\/g, '/'),
      exists: Boolean(meta),
      from: metaFrom,
      action: !meta ? 'skip' : metaFrom === lang ? 'unchanged' : 'update',
    },
    governance: {
      file: '.agents/acm/ACM_GOVERNANCE.md',
      top: 'skip',
      body: 'skip',
    },
    pointers: { update: [], unchanged: [], preserve: [], skip: [] },
  };

  const targetFiles = ruleFiles.length > 0 ? ruleFiles : scanPresetRules(resolvedRoot);
  if (selfRepo) {
    plan.pointers.skip = [...targetFiles];
    return plan;
  }

  const govPath = path.join(resolvedRoot, '.agents', 'acm', 'ACM_GOVERNANCE.md');
  if (fs.existsSync(govPath) && !govProtected) {
    const action = classifyMarkerTarget(govPath, getFullGovernanceSnippet(lang, profile));
    plan.governance.top = action === 'skip' ? 'update' : action; // NOT_FOUND -> composed block is injected
    plan.governance.body = classifyGovernanceDocBody(resolvedRoot, govPath, lang).action;
  }

  const pointerSnippet = getGovernancePointerSnippet(lang);
  for (const relFile of targetFiles) {
    const fullPath = path.resolve(resolvedRoot, relFile);
    if (!fs.existsSync(fullPath)) {
      plan.pointers.skip.push(relFile);
      continue;
    }
    plan.pointers[classifyMarkerTarget(fullPath, pointerSnippet)].push(relFile);
  }
  return plan;
}

/**
 * Applies a plan from planLanguageSync(): mirrors the language into meta.json and re-syncs the
 * composed governance doc plus unmodified entry pointers. Never touches user-modified blocks,
 * memory data, or (in the ACM package repository) any rule file.
 */
function applyLanguageSync(targetDir, plan, options = {}) {
  const resolvedRoot = path.resolve(targetDir || process.cwd());
  const meta =
    plan.meta.action === 'update'
      ? updateMetaFields(resolvedRoot, { language: plan.lang })
      : { status: plan.meta.action === 'skip' ? 'NOT_EXISTS' : 'UNCHANGED', changed: [] };
  if (plan.selfRepo) {
    return { lang: plan.lang, selfRepo: true, meta, rules: null };
  }
  const rules = syncRulesFromCurrentConfig(resolvedRoot, {
    profile: plan.profile,
    silent: true,
    force: Boolean(options.force),
  });
  return { lang: plan.lang, selfRepo: false, meta, rules };
}

// Canonical ACM texts are either English or Korean: the Korean ones carry hundreds of Hangul syllables,
// the English ones only a handful (e.g. the `/태스크` prefix). Used only when no exact template matches
// (an older release or a profile that changed since), never on user-modified text.
const HANGUL_LANGUAGE_THRESHOLD = 30;

function guessCanonicalTextLanguage(text) {
  const count = (String(text || '').match(/[가-힣]/g) || []).length;
  return count >= HANGUL_LANGUAGE_THRESHOLD ? 'ko' : 'en';
}

/**
 * Language of an unmodified (EXACT_MATCH) marker block, or null when the block is missing or user-modified.
 */
function detectMarkerBlockLanguage(fullPath, snippetForLang) {
  const drift = checkRuleContentDrift(fullPath);
  if (drift.status !== 'EXACT_MATCH') return null;
  const actual = normalizeText(drift.actualBody);
  for (const lang of SUPPORTED_LANGUAGES) {
    if (actual === normalizeText(extractMarkerBody(snippetForLang(lang)))) return lang;
  }
  return guessCanonicalTextLanguage(drift.actualBody);
}

/**
 * Language of the ACM_GOVERNANCE.md lower body (Canonical Spec), or null when it is missing or user-modified.
 */
function detectGovernanceDocBodyLanguage(resolvedRoot, govPath) {
  const parts = splitGovernanceDoc(fs.readFileSync(govPath, 'utf-8'));
  if (!parts || !parts.body.trim()) return null;
  if (!isCanonicalGovernanceDocBody(parts.body, readRecordedGovernanceBodyHash(resolvedRoot))) return null;
  const hash = hashGovernanceDocBody(parts.body);
  for (const lang of SUPPORTED_LANGUAGES) {
    const tpl = getGovernanceDocBody(lang);
    if (tpl !== null && hashGovernanceDocBody(tpl) === hash) return lang;
  }
  return guessCanonicalTextLanguage(parts.body);
}

function readStoredConfigLanguage(resolvedRoot) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(resolvedRoot, '.agents', 'acm', 'config.json'), 'utf-8'));
    return normalizeLanguage(raw && raw.language);
  } catch (_) {
    return null;
  }
}

/**
 * Read-only check of whether meta.json and the ACM-generated rule files are written in the language
 * config.json declares (e.g. after config.json was edited by hand). Only blocks a language sync would
 * actually rewrite are reported: user-modified blocks, a protected governance doc, and the ACM package
 * repository's own sources are ignored.
 *
 * @param {string} targetDir
 * @param {{ config?: object, lang?: string }} [options] expected language: lang, else config.language,
 *   else the language stored in .agents/acm/config.json
 * @returns {{ expected: string|null, selfRepo: boolean, mismatch: boolean,
 *   meta: { file: string, lang: string|null, mismatch: boolean },
 *   rules: Array<{ file: string, part: 'pointer'|'governance'|'spec', lang: string }>,
 *   command: string|null }}
 */
function detectRuleLanguageDrift(targetDir, options = {}) {
  const resolvedRoot = path.resolve(targetDir || process.cwd());
  const expected =
    normalizeLanguage(options.lang) ||
    (options.config ? normalizeLanguage(options.config.language) : readStoredConfigLanguage(resolvedRoot));
  const selfRepo = isAcmSelfRepository(resolvedRoot);
  const { meta, metaPath, ruleFiles, govProtected } = readRuleTargetsFromMeta(resolvedRoot);
  const metaLang = meta ? normalizeLanguage(meta.language) : null;
  const result = {
    expected: expected || null,
    selfRepo,
    mismatch: false,
    meta: {
      file: path.relative(resolvedRoot, metaPath).replace(/\\/g, '/'),
      lang: metaLang,
      mismatch: false,
    },
    rules: [],
    command: expected ? `acm config set language ${expected}` : null,
  };
  if (!expected) return result;

  result.meta.mismatch = Boolean(metaLang && metaLang !== expected);

  if (!selfRepo) {
    const govRel = '.agents/acm/ACM_GOVERNANCE.md';
    const govPath = path.join(resolvedRoot, '.agents', 'acm', 'ACM_GOVERNANCE.md');
    if (fs.existsSync(govPath) && !govProtected) {
      const profile = resolveRuleProfileFromProject(resolvedRoot, { lang: expected });
      const topLang = detectMarkerBlockLanguage(govPath, (lang) => getFullGovernanceSnippet(lang, profile));
      if (topLang && topLang !== expected) result.rules.push({ file: govRel, part: 'governance', lang: topLang });
      const bodyLang = detectGovernanceDocBodyLanguage(resolvedRoot, govPath);
      if (bodyLang && bodyLang !== expected) result.rules.push({ file: govRel, part: 'spec', lang: bodyLang });
    }
    const targetFiles = ruleFiles.length > 0 ? ruleFiles : scanPresetRules(resolvedRoot);
    for (const relFile of targetFiles) {
      const fullPath = path.resolve(resolvedRoot, relFile);
      if (!fs.existsSync(fullPath)) continue;
      const pointerLang = detectMarkerBlockLanguage(fullPath, getGovernancePointerSnippet);
      if (pointerLang && pointerLang !== expected) {
        result.rules.push({ file: relFile.replace(/\\/g, '/'), part: 'pointer', lang: pointerLang });
      }
    }
  }

  result.mismatch = result.meta.mismatch || result.rules.length > 0;
  return result;
}

/**
 * Human-readable lines for a detectRuleLanguageDrift() result; empty when everything matches.
 *
 * @param {object} drift detectRuleLanguageDrift() result
 * @param {string} [lang] output language
 * @param {{ indent?: string }} [options]
 * @returns {string[]}
 */
function formatRuleLanguageDrift(drift, lang, options = {}) {
  if (!drift || !drift.mismatch) return [];
  const tr = createTranslator(lang);
  const indent = options.indent || '';
  const items = drift.rules.map((r) =>
    tr('rules.langDriftItem', { file: r.file, part: tr(`rules.langDriftPart_${r.part}`), lang: r.lang })
  );
  if (drift.meta.mismatch) {
    items.push(
      tr('rules.langDriftItem', { file: drift.meta.file, part: tr('rules.langDriftPart_meta'), lang: drift.meta.lang })
    );
  }
  return [
    `${indent}${tr('rules.langDriftWarn', { lang: drift.expected })}`,
    ...items.map((item) => `${indent}  - ${item}`),
    `${indent}${tr('rules.langDriftFix', { command: drift.command })}`,
  ];
}

/**
 * Strips governance rules from target files in a project.
 */
async function removeGovernanceRules(targetDir, targetFiles = [], options = {}) {
  const candidates = targetFiles.length > 0 ? targetFiles : PRESET_RULE_FILES;
  const lang = options.lang || resolveLanguage(targetDir);
  const tr = createTranslator(lang);
  const results = [];

  for (const relFile of candidates) {
    const fullPath = path.resolve(targetDir, relFile);
    if (!fs.existsSync(fullPath)) continue;

    const res = await removeRuleFromFile(fullPath, { ...options, lang });
    results.push(res);
    const relResult = path.relative(targetDir, fullPath);

    if (res.status === 'REMOVED_FILE') {
      console.log(tr('uninstall.ruleRemovedFile', { file: relResult }));
    } else if (res.status === 'CLEANED') {
      console.log(tr('uninstall.ruleCleaned', { file: relResult }));
    } else if (res.status === 'PRESERVED') {
      console.log(tr('uninstall.rulePreserved', { file: relResult, detail: res.detail }));
    }
  }

  return results;
}

/**
 * Unified governance rule sync entry point.
 */
async function syncAgentRules(targetDir, options = {}) {
  const resolved = await resolveInstallTargets(targetDir, options);
  if (resolved === null) {
    return { cancelled: true, files: [], actions: [], agents: [] };
  }
  const applied = applyGovernanceRules(targetDir, resolved.ruleFiles, {
    ...options,
    bridgeFiles: resolved.bridgeFiles,
    dedupeFiles: resolved.dedupeFiles,
    syncGovernanceDoc: options.syncGovernanceDoc !== false,
  });
  return { ...applied, agents: resolved.agents, source: resolved.source };
}

module.exports = {
  AGENT_RULE_ADAPTERS,
  PRESET_RULE_FILES,
  RULE_FILE_OPTIONS,
  getRuleFileOptions,
  getRuleAdapterForPath,
  getLocalRuleGitignoreEntries,
  START_MARKER,
  END_MARKER,
  EXPECTED_BODY,
  GOVERNANCE_SNIPPET,
  POINTER_SNIPPET,
  isInteractiveTerminal,
  loadClack,
  normalizeText,
  scanPresetRules,
  injectRuleToFile,
  checkRuleContentDrift,
  promptConfirm,
  removeRuleFromFile,
  stripMarkerBlockFromFile,
  removeGovernanceRules,
  promptCustomRuleFile,
  promptCustomRuleFileFallback,
  resolveInstallTargets,
  resolveTargetRuleFiles,
  syncComposedGovernanceDoc,
  applyGovernanceRules,
  syncRulesFromCurrentConfig,
  planLanguageSync,
  applyLanguageSync,
  detectRuleLanguageDrift,
  formatRuleLanguageDrift,
  syncAgentRules,
};
