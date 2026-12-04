/**
 * scripts/acm/agent-profiles.cjs
 *
 * 2-track AI agent profile registry and non-recursive project environment detector.
 * Leaf module: uses only built-in fs/path so rule-composer.cjs, acm-manifest.cjs,
 * and sync-agent-rules.cjs can share it without circular imports.
 */

const fs = require('fs');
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

/**
 * Parses --agent=<ids> values into canonical agent IDs and target entry rule file paths.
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
  for (const rawToken of rawList) {
    const token = String(rawToken || '').trim().toLowerCase();
    const mapped = AGENT_ALIASES.get(token);
    if (!mapped) {
      return {
        ok: false,
        invalid: rawToken,
        agents: [],
        ruleFiles: [],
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
  }

  return {
    ok: true,
    invalid: null,
    agents,
    ruleFiles,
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
  detectProjectAgents,
  parseAgentFlag,
  inferAgentsFromRuleFiles,
};
