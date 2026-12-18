/**
 * scripts/acm/agent-profiles.cjs
 *
 * 2-track AI agent profile registry, layered agent signal detection (runtime env > project
 * directory > host traces), and minimal pointer/bridge placement planner.
 * Leaf module: uses only built-in fs/path so rule-composer.cjs, acm-manifest.cjs,
 * and sync-agent-rules.cjs can share it without circular imports.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ACM_RULE_START_MARKER = '<!-- ACM_GOVERNANCE_START -->';

const KNOWN_ACM_RULE_FILES_IN_DOT_AGENTS = new Set([
  'acm-task-memory-adr.md',
  '60-task-memory-adr.md',
  'acm-governance.md',
]);

const KNOWN_ACM_HOOK_KEYS = new Set(['acm-token-monitor', 'context-monitor']);

const AGENT_PROFILES = Object.freeze({
  standard: Object.freeze({
    id: 'standard',
    track: 'standard',
    ruleFile: 'AGENTS.md',
    aliases: Object.freeze([
      'standard',
      'generic',
      'agents',
      'antigravity',
      'codex',
      'cursor',
      'windsurf',
      'copilot',
    ]),
  }),
  claude: Object.freeze({
    id: 'claude',
    track: 'dedicated',
    ruleFile: 'CLAUDE.md',
    aliases: Object.freeze(['claude', 'claude-code']),
  }),
  gemini: Object.freeze({
    id: 'gemini',
    track: 'dedicated',
    ruleFile: 'GEMINI.md',
    aliases: Object.freeze(['gemini', 'gemini-cli']),
  }),
  cline: Object.freeze({
    id: 'cline',
    track: 'dedicated',
    ruleFile: '.clinerules',
    aliases: Object.freeze(['cline', 'roo', 'roocode', 'roo-code']),
  }),
});

const EXPLICIT_ADAPTER_ALIASES = Object.freeze({
  'claude-local': { agentId: 'claude', ruleFile: 'CLAUDE.local.md' },
  'antigravity-local': { agentId: 'standard', ruleFile: '.agents/rules/acm-governance.md' },
  'cursor-mdc': { agentId: 'standard', ruleFile: '.cursor/rules/acm-governance.mdc' },
  'windsurf-rules': { agentId: 'standard', ruleFile: '.windsurf/rules/acm-governance.md' },
  'copilot-instructions': { agentId: 'standard', ruleFile: '.github/copilot-instructions.md' },
});

const AGENT_ALIASES = (() => {
  const map = new Map();
  for (const profile of Object.values(AGENT_PROFILES)) {
    for (const alias of profile.aliases) {
      map.set(alias, { agentId: profile.id, ruleFile: null });
    }
  }
  for (const [alias, spec] of Object.entries(EXPLICIT_ADAPTER_ALIASES)) {
    map.set(alias, spec);
  }
  return map;
})();

const SUPPORTED_AGENT_TOKENS = Object.freeze([
  ...Object.keys(AGENT_PROFILES),
  'antigravity',
  'codex',
  'cursor',
  'windsurf',
  'copilot',
  'roo',
  'generic',
  ...Object.keys(EXPLICIT_ADAPTER_ALIASES),
]);

function normPosix(relPath) {
  return String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function safeStat(fsImpl, fullPath) {
  try {
    if (!fsImpl.existsSync(fullPath)) return null;
    return typeof fsImpl.statSync === 'function' ? fsImpl.statSync(fullPath) : null;
  } catch (_) {
    return null;
  }
}

function safeIsFile(fsImpl, fullPath) {
  const st = safeStat(fsImpl, fullPath);
  if (st) return st.isFile();
  return Boolean(fsImpl.existsSync(fullPath));
}

function safeIsDir(fsImpl, fullPath) {
  const st = safeStat(fsImpl, fullPath);
  return Boolean(st && st.isDirectory());
}

function safeReadUtf8(fsImpl, fullPath) {
  try {
    return fsImpl.readFileSync(fullPath, 'utf-8');
  } catch (_) {
    return '';
  }
}

function safeReaddirNames(fsImpl, fullPath) {
  try {
    if (!safeIsDir(fsImpl, fullPath)) return [];
    return fsImpl.readdirSync(fullPath);
  } catch (_) {
    return [];
  }
}

function hasHostDotAgentsRules(fsImpl, resolvedDir) {
  const rulesDir = path.join(resolvedDir, '.agents', 'rules');
  const entries = safeReaddirNames(fsImpl, rulesDir);
  return entries.some((name) => !KNOWN_ACM_RULE_FILES_IN_DOT_AGENTS.has(String(name)));
}

function hasHostDotAgentsHooks(fsImpl, resolvedDir) {
  const hooksPath = path.join(resolvedDir, '.agents', 'hooks.json');
  if (!safeIsFile(fsImpl, hooksPath)) return false;
  const raw = safeReadUtf8(fsImpl, hooksPath);
  if (!raw.trim()) return true;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return true;
    }
    const keys = Object.keys(parsed);
    if (keys.length === 0) return true;
    return keys.some((k) => !KNOWN_ACM_HOOK_KEYS.has(k));
  } catch (_) {
    return true;
  }
}

function collectExistingAcmRuleFiles(fsImpl, resolvedDir) {
  const candidates = [
    'AGENTS.md',
    'CLAUDE.md',
    'CLAUDE.local.md',
    'GEMINI.md',
    '.clinerules',
    '.agents/rules/acm-governance.md',
    '.cursor/rules/acm-governance.mdc',
    '.cursorrules',
    '.windsurf/rules/acm-governance.md',
    '.windsurfrules',
    '.github/copilot-instructions.md',
  ];
  const found = [];
  for (const rel of candidates) {
    const full = path.join(resolvedDir, rel);
    if (!safeIsFile(fsImpl, full)) continue;
    const text = safeReadUtf8(fsImpl, full);
    if (text.includes(ACM_RULE_START_MARKER)) {
      found.push(rel);
    }
  }
  return found;
}

/**
 * Probes root-level fixed project paths (non-recursive O(1)) to identify active AI agent profiles.
 * Returns status: 'single' | 'multiple' | 'none' | 'unreadable'.
 */
function detectProjectAgents(targetDir, options = {}) {
  const fsImpl = options.fsImpl || fs;
  const resolvedDir = path.resolve(targetDir || process.cwd());

  try {
    if (typeof fsImpl.accessSync === 'function' && fs.constants && fs.constants.R_OK !== undefined) {
      fsImpl.accessSync(resolvedDir, fs.constants.R_OK);
    }
    if (typeof fsImpl.readdirSync === 'function') {
      fsImpl.readdirSync(resolvedDir);
    }
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return {
        status: 'none',
        agents: [],
        ruleFiles: [],
        existingAcmRuleFiles: [],
        signals: {},
      };
    }
    return {
      status: 'unreadable',
      agents: [],
      ruleFiles: [],
      existingAcmRuleFiles: [],
      signals: {},
      error: err ? err.message : 'Unreadable target directory',
    };
  }

  const signals = {};
  const agents = [];
  const ruleFiles = [];

  // Dedicated Track: Claude Code
  const hasClaudeMd = safeIsFile(fsImpl, path.join(resolvedDir, 'CLAUDE.md'));
  const hasClaudeLocalMd = safeIsFile(fsImpl, path.join(resolvedDir, 'CLAUDE.local.md'));
  const hasClaudeDir = safeIsDir(fsImpl, path.join(resolvedDir, '.claude'));
  if (hasClaudeMd || hasClaudeLocalMd || hasClaudeDir) {
    const claudeSignals = [];
    if (hasClaudeMd) claudeSignals.push('CLAUDE.md');
    if (hasClaudeLocalMd) claudeSignals.push('CLAUDE.local.md');
    if (hasClaudeDir) claudeSignals.push('.claude/');
    signals.claude = claudeSignals;
    agents.push('claude');
    const localHasMarker =
      hasClaudeLocalMd &&
      safeReadUtf8(fsImpl, path.join(resolvedDir, 'CLAUDE.local.md')).includes(ACM_RULE_START_MARKER);
    const mainHasMarker =
      hasClaudeMd &&
      safeReadUtf8(fsImpl, path.join(resolvedDir, 'CLAUDE.md')).includes(ACM_RULE_START_MARKER);
    const useClaudeLocal =
      (!hasClaudeMd && hasClaudeLocalMd) || (localHasMarker && !mainHasMarker);
    ruleFiles.push(useClaudeLocal ? 'CLAUDE.local.md' : 'CLAUDE.md');
  }

  // Dedicated Track: Gemini CLI
  const hasGeminiMd = safeIsFile(fsImpl, path.join(resolvedDir, 'GEMINI.md'));
  const hasGeminiDir = safeIsDir(fsImpl, path.join(resolvedDir, '.gemini'));
  if (hasGeminiMd || hasGeminiDir) {
    const geminiSignals = [];
    if (hasGeminiMd) geminiSignals.push('GEMINI.md');
    if (hasGeminiDir) geminiSignals.push('.gemini/');
    signals.gemini = geminiSignals;
    agents.push('gemini');
    ruleFiles.push('GEMINI.md');
  }

  // Dedicated Track: Cline / Roo Code
  const hasClineEntry = Boolean(safeStat(fsImpl, path.join(resolvedDir, '.clinerules')));
  const hasRooDir = safeIsDir(fsImpl, path.join(resolvedDir, '.roo'));
  if (hasClineEntry || hasRooDir) {
    const clineSignals = [];
    if (hasClineEntry) clineSignals.push('.clinerules');
    if (hasRooDir) clineSignals.push('.roo/');
    signals.cline = clineSignals;
    agents.push('cline');
    if (!safeIsDir(fsImpl, path.join(resolvedDir, '.clinerules'))) {
      ruleFiles.push('.clinerules');
    } else {
      ruleFiles.push('.clinerules/acm-governance.md');
    }
  }

  // Standard AGENTS.md Track (Antigravity, Codex, Cursor, Windsurf, Copilot, AGENTS.md)
  const standardSignals = [];
  const standardFileChecks = [
    'AGENTS.md',
    '.cursorrules',
    '.windsurfrules',
    '.github/copilot-instructions.md',
  ];
  for (const rel of standardFileChecks) {
    if (safeIsFile(fsImpl, path.join(resolvedDir, rel))) {
      standardSignals.push(rel);
    }
  }
  const standardDirChecks = [
    '.cursor',
    '.cursor/rules',
    '.windsurf',
    '.windsurf/rules',
    '.github/instructions',
    '.agents/workflows',
    '.kiro',
    '.grok',
  ];
  for (const rel of standardDirChecks) {
    if (safeIsDir(fsImpl, path.join(resolvedDir, rel))) {
      standardSignals.push(`${rel}/`);
    }
  }
  if (hasHostDotAgentsRules(fsImpl, resolvedDir)) {
    standardSignals.push('.agents/rules/');
  }
  if (hasHostDotAgentsHooks(fsImpl, resolvedDir)) {
    standardSignals.push('.agents/hooks.json');
  }

  if (standardSignals.length > 0) {
    signals.standard = standardSignals;
    agents.push('standard');
    ruleFiles.push('AGENTS.md');
  }

  const existingAcmRuleFiles = collectExistingAcmRuleFiles(fsImpl, resolvedDir);
  const uniqueAgents = Array.from(new Set(agents));
  const uniqueRuleFiles = Array.from(new Set(ruleFiles));

  let status = 'none';
  if (uniqueAgents.length === 1) {
    status = 'single';
  } else if (uniqueAgents.length > 1) {
    status = 'multiple';
  }

  return {
    status,
    agents: uniqueAgents,
    ruleFiles: uniqueRuleFiles,
    existingAcmRuleFiles,
    signals,
  };
}

// ---------------------------------------------------------------------------
// Layered agent signals: runtime environment (R/T1) > project directory (P) > host traces (H/T4)
// ---------------------------------------------------------------------------

const AGENTS_MD = 'AGENTS.md';
const BRIDGE_IMPORT_LINE = '@AGENTS.md';
const BRIDGE_FILE_CONTENT = `${BRIDGE_IMPORT_LINE}\n`;

/**
 * Dedicated-track agents that do not load AGENTS.md natively but expand `@path` imports
 * in their own entry file. Every other profile (standard, cline) reads AGENTS.md directly.
 */
const BRIDGE_ENTRY_FILES = Object.freeze({
  claude: 'CLAUDE.md',
  gemini: 'GEMINI.md',
});

const AGENT_DETECTION_MODES = Object.freeze(['auto', 'project']);

/** Executor agents export these variables to the commands they run. */
const RUNTIME_EXECUTOR_ENV = Object.freeze([
  { key: 'CLAUDECODE', agent: 'claude' },
  { key: 'CLAUDE_CODE_ENTRYPOINT', agent: 'claude' },
  { key: 'GEMINI_CLI', agent: 'gemini' },
  { key: 'CODEX_CI', agent: 'standard' },
  { key: 'CODEX_SANDBOX', agent: 'standard' },
  { key: 'CODEX_THREAD_ID', agent: 'standard' },
  { key: 'CURSOR_AGENT', agent: 'standard' },
  { key: 'COPILOT_CLI', agent: 'standard' },
  { key: 'COPILOT_AGENT', agent: 'standard' },
]);

/** IDE host hints, used only when no executor variable is present. */
const IDE_HOST_PATH_ENV_KEYS = Object.freeze([
  'VSCODE_CODE_CACHE_PATH',
  'VSCODE_CWD',
  'VSCODE_IPC_HOOK',
  'VSCODE_GIT_ASKPASS_NODE',
  '__CFBundleIdentifier',
]);
const IDE_HOST_PRODUCT_TOKENS = Object.freeze(['antigravity', 'windsurf', 'cursor']);

const HOST_TRACE_PATHS = Object.freeze([
  { rel: '.claude', agent: 'claude', type: 'dir' },
  { rel: '.claude.json', agent: 'claude', type: 'file' },
  { rel: '.gemini', agent: 'gemini', type: 'dir' },
  { rel: '.codex', agent: 'standard', type: 'dir' },
  { rel: '.cursor', agent: 'standard', type: 'dir' },
  { rel: '.codeium/windsurf', agent: 'standard', type: 'dir' },
  { rel: '.antigravity', agent: 'standard', type: 'dir' },
  { rel: '.kiro', agent: 'standard', type: 'dir' },
  { rel: '.grok', agent: 'standard', type: 'dir' },
]);
const HOST_EXTENSION_DIRS = Object.freeze([
  '.vscode/extensions',
  '.cursor/extensions',
  '.windsurf/extensions',
  '.antigravity/extensions',
  '.antigravity-ide/extensions',
]);
const HOST_EXTENSION_PREFIXES = Object.freeze([
  { prefix: 'saoudrizwan.claude-dev', agent: 'cline' },
  { prefix: 'rooveterinaryinc.roo-cline', agent: 'cline' },
]);

function isEnvSet(value) {
  if (value === undefined || value === null) return false;
  const v = String(value).trim().toLowerCase();
  return v !== '' && v !== '0' && v !== 'false';
}

function createSignalCollector() {
  const agents = [];
  const signals = {};
  return {
    agents,
    signals,
    add(agent, signal) {
      if (!agents.includes(agent)) agents.push(agent);
      if (!signals[agent]) signals[agent] = [];
      if (!signals[agent].includes(signal)) signals[agent].push(signal);
    },
  };
}

/**
 * Resolves the layered detection mode. `project` disables runtime/host layers (tests, CI determinism).
 * The switch is read from options, then options.env, then process.env, so an explicit empty `env`
 * passed for TTY checks never re-enables layers a test harness turned off.
 */
function resolveAgentDetectionMode(options = {}) {
  const candidates = [
    options.agentDetection,
    options.env && options.env.ACM_AGENT_DETECTION,
    process.env.ACM_AGENT_DETECTION,
  ];
  for (const raw of candidates) {
    if (raw === undefined || raw === null || String(raw).trim() === '') continue;
    const mode = String(raw).trim().toLowerCase();
    return AGENT_DETECTION_MODES.includes(mode) ? mode : 'auto';
  }
  return 'auto';
}

/** Maps an `AI_AGENT` value (e.g. `claude-code_2-1-351_agent`) to a profile ID. */
function mapAiAgentValue(value) {
  const v = String(value || '').trim().toLowerCase();
  if (!v) return null;
  if (v.startsWith('claude')) return 'claude';
  if (v.startsWith('gemini')) return 'gemini';
  if (v.startsWith('cline') || v.startsWith('roo')) return 'cline';
  return 'standard';
}

/**
 * Layer R (T1): identifies the agent executing the current process from its environment.
 * Executor variables win over IDE host hints (e.g. Claude Code running inside Antigravity -> claude).
 * Returns { kind: 'executor' | 'ide-host' | null, agents, signals }.
 */
function detectRuntimeAgents(env = process.env) {
  const source = env || {};
  const executor = createSignalCollector();
  const aiAgent = mapAiAgentValue(source.AI_AGENT);
  if (aiAgent) executor.add(aiAgent, 'AI_AGENT');
  for (const spec of RUNTIME_EXECUTOR_ENV) {
    if (isEnvSet(source[spec.key])) executor.add(spec.agent, spec.key);
  }
  if (executor.agents.length > 0) {
    return { kind: 'executor', agents: executor.agents, signals: executor.signals };
  }

  const host = createSignalCollector();
  if (isEnvSet(source.CURSOR_TRACE_ID)) host.add('standard', 'CURSOR_TRACE_ID');
  for (const key of IDE_HOST_PATH_ENV_KEYS) {
    const val = String(source[key] || '').toLowerCase();
    if (!val) continue;
    const token = IDE_HOST_PRODUCT_TOKENS.find((t) => val.includes(t));
    if (token) host.add('standard', `${key}(${token})`);
  }
  return {
    kind: host.agents.length > 0 ? 'ide-host' : null,
    agents: host.agents,
    signals: host.signals,
  };
}

function resolveHostHomeDir(options = {}) {
  if (options.homeDir) return options.homeDir;
  if (options.env && options.env.ACM_AGENT_HOME) return options.env.ACM_AGENT_HOME;
  if (process.env.ACM_AGENT_HOME) return process.env.ACM_AGENT_HOME;
  try {
    return os.homedir();
  } catch (_) {
    return '';
  }
}

/**
 * Layer H (T4): non-recursive probe of fixed host install traces under the user's home directory.
 * Weak hint only: used to preselect interactive choices, never to auto-apply rules.
 */
function detectHostAgents(homeDir, options = {}) {
  const fsImpl = options.fsImpl || fs;
  const collector = createSignalCollector();
  if (!homeDir) {
    return { agents: [], signals: {} };
  }
  const root = path.resolve(homeDir);
  for (const trace of HOST_TRACE_PATHS) {
    const full = path.join(root, trace.rel);
    const found = trace.type === 'dir' ? safeIsDir(fsImpl, full) : safeIsFile(fsImpl, full);
    if (found) collector.add(trace.agent, `~/${trace.rel}${trace.type === 'dir' ? '/' : ''}`);
  }
  for (const relDir of HOST_EXTENSION_DIRS) {
    const names = safeReaddirNames(fsImpl, path.join(root, relDir));
    for (const rawName of names) {
      const name = String(rawName).toLowerCase();
      const match = HOST_EXTENSION_PREFIXES.find((ext) => name.startsWith(ext.prefix));
      if (match) collector.add(match.agent, `~/${relDir}/${match.prefix}`);
    }
  }
  return { agents: collector.agents, signals: collector.signals };
}

/**
 * Collects all three signal layers for installation target resolution.
 */
function detectAgentSignals(targetDir, options = {}) {
  const mode = resolveAgentDetectionMode(options);
  const project = detectProjectAgents(targetDir, options);
  if (mode === 'project') {
    return {
      mode,
      project,
      runtime: { kind: null, agents: [], signals: {} },
      host: { agents: [], signals: {} },
    };
  }
  return {
    mode,
    project,
    runtime: detectRuntimeAgents(options.env || process.env),
    host: detectHostAgents(resolveHostHomeDir(options), { fsImpl: options.hostFsImpl }),
  };
}

function stripFencedCode(text) {
  return String(text || '').replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*\r?$/gm, '');
}

/** True when a rule file imports AGENTS.md via a standalone `@AGENTS.md` / `@./AGENTS.md` line. */
function hasAgentsMdImport(text) {
  return /^[ \t]*@(?:\.\/)?AGENTS\.md[ \t]*\r?$/m.test(stripFencedCode(text));
}

/** True when a file still holds exactly the one-line bridge ACM created. */
function isBridgeFileContent(text) {
  return String(text || '').replace(/\r\n/g, '\n').trim() === BRIDGE_IMPORT_LINE;
}

/**
 * Plans the minimal pointer placement for a set of agents so each agent's loaded context
 * contains the ACM pointer exactly once:
 * - AGENTS.md readers (standard, cline) -> AGENTS.md pointer.
 * - claude/gemini without an entry file -> one-line `@AGENTS.md` bridge + AGENTS.md pointer.
 * - claude/gemini whose entry file already imports AGENTS.md -> AGENTS.md pointer only
 *   (a leftover pointer inside that entry file is scheduled for de-duplication).
 * - claude/gemini with an existing non-importing entry file -> pointer injected there directly
 *   (importing would pull the whole AGENTS.md body into that agent's context).
 * Returns { pointerFiles, bridgeFiles, dedupeFiles }.
 */
function planPointerTargets(agents, targetDir, options = {}) {
  const fsImpl = options.fsImpl || fs;
  const root = path.resolve(targetDir || process.cwd());
  const list = Array.from(new Set((Array.isArray(agents) ? agents : []).filter((a) => AGENT_PROFILES[a])));
  const directFiles = [];
  const bridgeFiles = [];
  const dedupeFiles = [];
  let needsAgentsMd = false;

  for (const agentId of list) {
    const entryRel = BRIDGE_ENTRY_FILES[agentId];
    if (!entryRel) {
      needsAgentsMd = true;
      continue;
    }
    const entryFull = path.join(root, entryRel);
    const hasEntry = safeIsFile(fsImpl, entryFull);
    const entryText = hasEntry ? safeReadUtf8(fsImpl, entryFull) : '';

    if (agentId === 'claude') {
      const localFull = path.join(root, 'CLAUDE.local.md');
      if (safeIsFile(fsImpl, localFull)) {
        const localHasMarker = safeReadUtf8(fsImpl, localFull).includes(ACM_RULE_START_MARKER);
        if (!hasEntry || (localHasMarker && !entryText.includes(ACM_RULE_START_MARKER))) {
          directFiles.push('CLAUDE.local.md');
          continue;
        }
      }
    }

    if (!hasEntry) {
      bridgeFiles.push(entryRel);
      needsAgentsMd = true;
    } else if (hasAgentsMdImport(entryText)) {
      needsAgentsMd = true;
      if (entryText.includes(ACM_RULE_START_MARKER)) dedupeFiles.push(entryRel);
    } else {
      directFiles.push(entryRel);
    }
  }

  const pointerFiles = Array.from(new Set(needsAgentsMd ? [AGENTS_MD, ...directFiles] : directFiles));
  return { pointerFiles, bridgeFiles, dedupeFiles };
}

/**
 * Parses --agent=<ids> values into canonical agent IDs and target entry rule file paths.
 * `plannedAgents` lists agents to place via planPointerTargets(); `explicitRuleFiles` lists
 * files named by explicit adapter aliases (e.g. cursor-mdc, claude-local).
 */
function parseAgentFlag(spec) {
  const rawList = Array.isArray(spec)
    ? spec
    : String(spec || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

  if (rawList.length === 0) {
    return {
      ok: false,
      invalid: '',
      agents: [],
      ruleFiles: [],
      supported: [...SUPPORTED_AGENT_TOKENS],
    };
  }

  const agents = [];
  const ruleFiles = [];
  const plannedAgents = [];
  const explicitRuleFiles = [];
  for (const rawToken of rawList) {
    const token = String(rawToken || '').trim().toLowerCase();
    const mapped = AGENT_ALIASES.get(token);
    if (!mapped) {
      return {
        ok: false,
        invalid: rawToken,
        agents: [],
        ruleFiles: [],
        plannedAgents: [],
        explicitRuleFiles: [],
        supported: [...SUPPORTED_AGENT_TOKENS],
      };
    }
    if (!agents.includes(mapped.agentId)) {
      agents.push(mapped.agentId);
    }
    const targetFile = mapped.ruleFile || AGENT_PROFILES[mapped.agentId].ruleFile;
    if (!ruleFiles.includes(targetFile)) {
      ruleFiles.push(targetFile);
    }
    if (mapped.ruleFile) {
      if (!explicitRuleFiles.includes(mapped.ruleFile)) explicitRuleFiles.push(mapped.ruleFile);
    } else if (!plannedAgents.includes(mapped.agentId)) {
      plannedAgents.push(mapped.agentId);
    }
  }

  return {
    ok: true,
    invalid: null,
    agents,
    ruleFiles,
    plannedAgents,
    explicitRuleFiles,
    supported: [...SUPPORTED_AGENT_TOKENS],
  };
}

/**
 * Infers canonical agent IDs from a list of rule file paths for metadata tracking.
 */
function inferAgentsFromRuleFiles(ruleFiles = []) {
  const list = Array.isArray(ruleFiles) ? ruleFiles : [];
  const out = [];
  for (const raw of list) {
    const norm = normPosix(raw);
    if (!norm) continue;
    if (norm === 'CLAUDE.md' || norm === 'CLAUDE.local.md' || norm.endsWith('/CLAUDE.md')) {
      if (!out.includes('claude')) out.push('claude');
    } else if (norm === 'GEMINI.md' || norm.endsWith('/GEMINI.md')) {
      if (!out.includes('gemini')) out.push('gemini');
    } else if (norm === '.clinerules' || norm.startsWith('.clinerules/') || norm.startsWith('.roo/')) {
      if (!out.includes('cline')) out.push('cline');
    } else if (!out.includes('standard')) {
      out.push('standard');
    }
  }
  return out;
}

module.exports = {
  AGENT_PROFILES,
  EXPLICIT_ADAPTER_ALIASES,
  AGENT_ALIASES,
  SUPPORTED_AGENT_TOKENS,
  BRIDGE_ENTRY_FILES,
  BRIDGE_FILE_CONTENT,
  detectProjectAgents,
  detectRuntimeAgents,
  detectHostAgents,
  detectAgentSignals,
  resolveAgentDetectionMode,
  planPointerTargets,
  hasAgentsMdImport,
  isBridgeFileContent,
  parseAgentFlag,
  inferAgentsFromRuleFiles,
};
