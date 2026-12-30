/**
 * scripts/acm/ide-plugin-sync.cjs
 *
 * Antigravity 플러그인 및 VS Code / Cursor / Claude Code / Windsurf용
 * ACM MCP 설정 비파괴 동기화 엔진.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { ACM_MANIFEST } = require('./acm-manifest.cjs');
const { createTranslator, resolveLanguage } = require('./i18n.cjs');

const SUPPORTED_IDES = ['antigravity', 'vscode', 'cursor', 'claude', 'windsurf'];

const ACM_NPX_STDIO_ENTRY = {
  command: 'npx',
  args: ['-y', 'agent-context-memory@latest', 'mcp'],
};

const ACM_VSCODE_STDIO_ENTRY = {
  type: 'stdio',
  command: 'npx',
  args: ['-y', 'agent-context-memory@latest', 'mcp'],
};

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function resolveHomeDir(options = {}) {
  if (options.homeDir && typeof options.homeDir === 'string' && options.homeDir.trim()) {
    return path.resolve(options.homeDir.trim());
  }
  if (process.env.ACM_IDE_HOME && process.env.ACM_IDE_HOME.trim()) {
    return path.resolve(process.env.ACM_IDE_HOME.trim());
  }
  return os.homedir();
}

function formatBackupStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours()
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function backupFileIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const backupPath = `${filePath}.acm-backup-${formatBackupStamp()}.json`;
  fs.copyFileSync(filePath, backupPath);
  return backupPath;
}

/**
 * Parses an existing JSON config safely, runs mutator(obj), and writes back unless dryRun.
 * Never overwrites malformed/non-object JSON files.
 */
function mergeJsonConfig(filePath, mutator, { dryRun = false } = {}) {
  const existed = fs.existsSync(filePath);
  let baseObj = {};

  if (existed) {
    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const parsed = raw.trim() ? JSON.parse(raw) : {};
      if (!isPlainObject(parsed)) {
        return {
          status: 'parse_error',
          filePath,
          error: 'Root JSON value must be a plain object',
        };
      }
      baseObj = parsed;
    } catch (err) {
      return {
        status: 'parse_error',
        filePath,
        error: err.message,
      };
    }
  }

  const nextObj = mutator({ ...baseObj });
  if (dryRun) {
    return {
      status: 'dry_run',
      filePath,
      existed,
      preview: nextObj,
    };
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(nextObj, null, 2) + '\n', 'utf-8');
  return {
    status: existed ? 'updated' : 'created',
    filePath,
    existed,
  };
}

function syncAntigravity({ homeDir, dedupeGlobal = false, dryRun = false }) {
  const geminiConfigDir = path.join(homeDir, '.gemini', 'config');
  const pluginDir = path.join(geminiConfigDir, 'plugins', 'agent-context-memory');
  const pluginJsonPath = path.join(pluginDir, 'plugin.json');
  const pluginMcpPath = path.join(pluginDir, 'mcp_config.json');
  const globalMcpPath = path.join(geminiConfigDir, 'mcp_config.json');

  const pluginRes = mergeJsonConfig(
    pluginJsonPath,
    (obj) => ({
      ...obj,
      name: 'agent-context-memory',
      version: ACM_MANIFEST.version,
      description:
        'Agent Context Memory (ACM) MCP server and interactive IDE sidebar viewer (tasks, patterns, ADRs, cloud sync).',
    }),
    { dryRun }
  );

  const mcpRes = mergeJsonConfig(
    pluginMcpPath,
    (obj) => {
      const mcpServers = isPlainObject(obj.mcpServers) ? { ...obj.mcpServers } : {};
      mcpServers['agent-context-memory'] = { ...ACM_NPX_STDIO_ENTRY };
      return { ...obj, mcpServers };
    },
    { dryRun }
  );

  let duplicateGlobalDetected = false;
  let globalDedupeStatus = null;
  let globalBackupPath = null;

  if (fs.existsSync(globalMcpPath)) {
    try {
      const parsedGlobal = JSON.parse(fs.readFileSync(globalMcpPath, 'utf-8'));
      if (
        isPlainObject(parsedGlobal) &&
        isPlainObject(parsedGlobal.mcpServers) &&
        Object.prototype.hasOwnProperty.call(parsedGlobal.mcpServers, 'agent-context-memory')
      ) {
        duplicateGlobalDetected = true;
        if (dedupeGlobal) {
          if (dryRun) {
            globalDedupeStatus = 'dry_run';
          } else {
            globalBackupPath = backupFileIfExists(globalMcpPath);
            const nextServers = { ...parsedGlobal.mcpServers };
            delete nextServers['agent-context-memory'];
            const nextGlobal = { ...parsedGlobal, mcpServers: nextServers };
            fs.writeFileSync(globalMcpPath, JSON.stringify(nextGlobal, null, 2) + '\n', 'utf-8');
            globalDedupeStatus = 'deduped';
          }
        }
      }
    } catch (err) {
      if (dedupeGlobal) {
        globalDedupeStatus = 'parse_error';
      }
    }
  }

  const status =
    pluginRes.status === 'parse_error' || mcpRes.status === 'parse_error'
      ? 'parse_error'
      : dryRun
        ? 'dry_run'
        : pluginRes.status === 'created'
          ? 'created'
          : 'updated';

  return {
    ide: 'antigravity',
    status,
    files: [pluginJsonPath, pluginMcpPath],
    pluginResult: pluginRes,
    mcpResult: mcpRes,
    duplicateGlobalDetected,
    globalConfigPath: globalMcpPath,
    globalDedupeStatus,
    globalBackupPath,
  };
}

function resolveVscodeGlobalPath(homeDir) {
  if (process.platform === 'win32') {
    const appData =
      process.env.ACM_IDE_HOME || !process.env.APPDATA
        ? path.join(homeDir, 'AppData', 'Roaming')
        : process.env.APPDATA;
    return path.join(appData, 'Code', 'User', 'mcp.json');
  }
  if (process.platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'Code', 'User', 'mcp.json');
  }
  return path.join(homeDir, '.config', 'Code', 'User', 'mcp.json');
}

function syncVscode({ rootDir, homeDir, scope = 'project', dryRun = false }) {
  const effScope = scope === 'global' ? 'global' : 'project';
  const targetPath =
    effScope === 'global'
      ? resolveVscodeGlobalPath(homeDir)
      : path.join(rootDir, '.vscode', 'mcp.json');

  const res = mergeJsonConfig(
    targetPath,
    (obj) => {
      const servers = isPlainObject(obj.servers) ? { ...obj.servers } : {};
      servers['agent-context-memory'] = { ...ACM_VSCODE_STDIO_ENTRY };
      return { ...obj, servers };
    },
    { dryRun }
  );

  return {
    ide: 'vscode',
    scope: effScope,
    status: res.status,
    files: [targetPath],
    error: res.error || null,
  };
}

function syncMcpServersJsonIde(ide, targetPath, effScope, dryRun) {
  const res = mergeJsonConfig(
    targetPath,
    (obj) => {
      const mcpServers = isPlainObject(obj.mcpServers) ? { ...obj.mcpServers } : {};
      mcpServers['agent-context-memory'] = { ...ACM_NPX_STDIO_ENTRY };
      return { ...obj, mcpServers };
    },
    { dryRun }
  );

  return {
    ide,
    scope: effScope,
    status: res.status,
    files: [targetPath],
    error: res.error || null,
  };
}

function parseIdeTargets(ideSpec, lang) {
  const tr = createTranslator(lang);
  if (!ideSpec || !String(ideSpec).trim()) {
    return ['antigravity'];
  }
  const tokens = String(ideSpec)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) {
    return ['antigravity'];
  }
  if (tokens.includes('all')) {
    return [...SUPPORTED_IDES];
  }
  const out = [];
  for (const token of tokens) {
    if (!SUPPORTED_IDES.includes(token)) {
      throw new Error(
        tr('mcp.syncInvalidIde', {
          ide: token,
          supported: SUPPORTED_IDES.join(', '),
        })
      );
    }
    if (!out.includes(token)) {
      out.push(token);
    }
  }
  return out;
}

/**
 * Synchronizes ACM MCP / plugin configuration across selected IDEs non-destructively.
 */
function syncProjectHooks(root, options, targets) {
  const { loadConfig, resolveMetaPath, getConfigPath, updateMetaFields } = require('./storage/config.cjs');
  const { selectedProducts, installSessionHooks } = require('./session-adapters.cjs');
  const metaPath = resolveMetaPath(root);
  if (!fs.existsSync(getConfigPath(root)) || !fs.existsSync(metaPath) ||
      loadConfig(root).storage.provider !== 'sqlite') return;
  const stat = fs.lstatSync(metaPath);
  if (!stat.isFile() || stat.nlink !== 1) return;
  let meta;
  try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { return; }
  if (!isPlainObject(meta)) return;
  const ownership = { ...meta.sessionHooks };
  const products = new Set(selectedProducts(root, options));
  if (options.ide === 'vscode' && targets.includes('vscode')) products.add('vscode-chat');
  if (options.ide === 'claude' && targets.includes('claude')) products.add('claude-code');
  const result = installSessionHooks(root, products, ownership, { dryRun: options.dryRun });
  if (!options.dryRun && result.changed.length) updateMetaFields(root, { sessionHooks: ownership });
  return result;
}

function syncIdePlugins(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const homeDir = resolveHomeDir(options);
  const lang = resolveLanguage(rootDir, options.lang || null);
  const dryRun = Boolean(options.dryRun);
  const dedupeGlobal = Boolean(options.dedupeGlobal);
  const targets = parseIdeTargets(options.ide, lang);

  const results = [];
  for (const ide of targets) {
    if (ide === 'antigravity') {
      results.push(syncAntigravity({ homeDir, dedupeGlobal, dryRun }));
    } else if (ide === 'vscode') {
      results.push(
        syncVscode({
          rootDir,
          homeDir,
          scope: options.scope || 'project',
          dryRun,
        })
      );
    } else if (ide === 'cursor') {
      const effScope = options.scope === 'project' ? 'project' : 'global';
      const targetPath =
        effScope === 'project'
          ? path.join(rootDir, '.cursor', 'mcp.json')
          : path.join(homeDir, '.cursor', 'mcp.json');
      results.push(syncMcpServersJsonIde('cursor', targetPath, effScope, dryRun));
    } else if (ide === 'claude') {
      const effScope = options.scope === 'global' ? 'global' : 'project';
      const targetPath =
        effScope === 'global'
          ? path.join(homeDir, '.claude.json')
          : path.join(rootDir, '.mcp.json');
      results.push(syncMcpServersJsonIde('claude', targetPath, effScope, dryRun));
    } else if (ide === 'windsurf') {
      const targetPath = path.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json');
      results.push(syncMcpServersJsonIde('windsurf', targetPath, 'global', dryRun));
    }
  }

  const sessionHooks = options.scope !== 'global' && !options.skipProjectHooks
    ? syncProjectHooks(rootDir, options, targets) : undefined;
  return {
    ok: true,
    ...(sessionHooks && { sessionHooks }),
    version: ACM_MANIFEST.version,
    dryRun,
    results,
  };
}

/**
 * Safely updates already-installed Antigravity plugin files during postinstall or `acm update`.
 * Never creates a new plugin directory if the user has not installed it.
 */
function syncExistingIdePlugins(options = {}) {
  const env = options.env || process.env;
  if (
    String(env.ACM_SKIP_PLUGIN_SYNC || '') === '1' ||
    String(env.CI || '').toLowerCase() === 'true' ||
    String(env.GITHUB_ACTIONS || '').toLowerCase() === 'true'
  ) {
    return { skipped: true, reason: 'ci_or_disabled' };
  }

  const homeDir = resolveHomeDir(options);
  const pluginJsonPath = path.join(
    homeDir,
    '.gemini',
    'config',
    'plugins',
    'agent-context-memory',
    'plugin.json'
  );
  if (!fs.existsSync(pluginJsonPath)) {
    return { skipped: true, reason: 'not_installed' };
  }

  const res = syncIdePlugins({
    rootDir: options.rootDir || process.cwd(),
    homeDir,
    ide: 'antigravity',
    dedupeGlobal: false,
    skipProjectHooks: true,
    dryRun: false,
    lang: options.lang || null,
  });
  return { skipped: false, synced: true, ...res };
}

module.exports = {
  SUPPORTED_IDES,
  ACM_NPX_STDIO_ENTRY,
  ACM_VSCODE_STDIO_ENTRY,
  resolveHomeDir,
  mergeJsonConfig,
  syncIdePlugins,
  syncExistingIdePlugins,
};
