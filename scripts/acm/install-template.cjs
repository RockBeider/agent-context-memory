#!/usr/bin/env node
/**
 * scripts/acm/install-template.cjs
 *
 * Installs and initializes Agent Context Memory (ACM) templates in a target project.
 * Supports English ('en', default) and Korean ('ko') template overlays and CLI output.
 *
 * Usage:
 *   node scripts/acm/install-template.cjs [target-directory] [--force] [--lang=en|ko] [--rule-file=<files>]
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawnSync } = require('child_process');
const { resolveGitExecutable, checkGitEnvironment, printGitNotice } = require('./check-git.cjs');
const {
  isInteractiveTerminal,
  loadClack,
  scanPresetRules,
  resolveInstallTargets,
  resolveTargetRuleFiles,
  syncComposedGovernanceDoc,
  applyGovernanceRules,
  checkRuleContentDrift,
  injectRuleToFile,
  getLocalRuleGitignoreEntries,
} = require('./sync-agent-rules.cjs');
const { parseAgentFlag, inferAgentsFromRuleFiles } = require('./agent-profiles.cjs');
const { resolveRuleProfileFromProject } = require('./rule-composer.cjs');
const {
  ACM_MANIFEST,
  getGitignoreEntries,
  buildGitignoreTemplate,
  isSelfAcmRepository,
} = require('./acm-manifest.cjs');
const {
  isNodeSqliteAvailable,
  normalizeStorageProvider,
  getConfigPath,
  resolveConfigPath,
  getMetaPath,
  resolveMetaPath,
  loadConfig,
  saveConfig,
} = require('./storage/config.cjs');
const { createMemoryStore } = require('./storage/memory-store.cjs');
const { importMarkdownToStore, projectTasksToMarkdown } = require('./storage/markdown-bridge.cjs');
const {
  DEFAULT_LANGUAGE,
  normalizeLanguage,
  parseLangFlag,
  resolveLanguage,
  createTranslator,
  t,
} = require('./i18n.cjs');
const {
  detectBackupFormatFromPath,
  formatBytes,
  parseBackupTimestamp,
  discoverLocalBackups,
  readBackupEntriesFromPath,
  readBackupEntriesFromBuffer,
  inspectBackupEntries,
  restoreBackupEntriesToProject,
} = require('./backup-archive.cjs');
const {
  DEFAULT_BACKUP_BRANCH,
  DEFAULT_BACKUP_REMOTE,
  isValidRefName,
  discoverGitBackups,
  readGitBackupBuffer,
} = require('./backup-git.cjs');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const TEMPLATE_DIR = path.join(ROOT_DIR, 'acm-template');

const LANGUAGE_OPTIONS = [
  {
    value: 'en',
    label: t('install.langOptionEnLabel', {}, 'en'),
    hint: t('install.langOptionEnHint', {}, 'en'),
  },
  {
    value: 'ko',
    label: t('install.langOptionKoLabel', {}, 'ko'),
    hint: t('install.langOptionKoHint', {}, 'ko'),
  },
];

function printUsage(lang = DEFAULT_LANGUAGE) {
  console.log(t('install.usage', {}, lang));
}

function promptLanguageFallback(options = {}) {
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
    rl.question(t('install.langPromptFallback'), (answer) => {
      const trimmed = String(answer || '').trim();
      if (!trimmed || trimmed === '1') {
        return finish('en');
      }
      if (trimmed === '2') {
        return finish('ko');
      }
      finish(normalizeLanguage(trimmed) || DEFAULT_LANGUAGE);
    });
  });
}

/**
 * Prompts the user to select English (default) or Korean when installing interactively.
 * Returns null if cancelled via Ctrl+C.
 *
 * @param {object} [options={}]
 * @returns {Promise<'en'|'ko'|null>}
 */
async function promptLanguage(options = {}) {
  const clack = options.useClack === false ? null : await loadClack();
  if (!clack) {
    return promptLanguageFallback(options);
  }

  const ioOpts = {};
  if (options.input) ioOpts.input = options.input;
  if (options.output) ioOpts.output = options.output;

  const selected = await clack.select({
    message: t('install.langPromptMessage'),
    options: LANGUAGE_OPTIONS,
    initialValue: DEFAULT_LANGUAGE,
    ...ioOpts,
  });

  if (clack.isCancel(selected)) {
    return null;
  }
  return normalizeLanguage(selected) || DEFAULT_LANGUAGE;
}

function getStorageOptions(lang = DEFAULT_LANGUAGE) {
  return [
    {
      value: 'sqlite',
      label: t('install.storageOptionSqliteLabel', {}, lang),
      hint: t('install.storageOptionSqliteHint', {}, lang),
    },
    {
      value: 'markdown',
      label: t('install.storageOptionMarkdownLabel', {}, lang),
      hint: t('install.storageOptionMarkdownHint', {}, lang),
    },
  ];
}

function promptStorageFallback(options = {}) {
  const lang = options.lang || DEFAULT_LANGUAGE;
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
    rl.question(t('install.storagePromptFallback', {}, lang), (answer) => {
      const trimmed = String(answer || '').trim();
      if (!trimmed || trimmed === '1') {
        return finish('sqlite');
      }
      if (trimmed === '2') {
        return finish('markdown');
      }
      finish(normalizeStorageProvider(trimmed) || 'sqlite');
    });
  });
}

/**
 * Prompts the user to select local SQLite (recommended) or legacy Markdown storage.
 * Returns null if cancelled via Ctrl+C.
 *
 * @param {object} [options={}]
 * @returns {Promise<'sqlite'|'markdown'|null>}
 */
async function promptStorageProvider(options = {}) {
  const lang = options.lang || DEFAULT_LANGUAGE;
  const clack = options.useClack === false ? null : await loadClack();
  if (!clack) {
    return promptStorageFallback(options);
  }

  const ioOpts = {};
  if (options.input) ioOpts.input = options.input;
  if (options.output) ioOpts.output = options.output;

  const selected = await clack.select({
    message: t('install.storagePromptMessage', {}, lang),
    options: getStorageOptions(lang),
    initialValue: 'sqlite',
    ...ioOpts,
  });

  if (clack.isCancel(selected)) {
    return null;
  }
  return normalizeStorageProvider(selected) || 'sqlite';
}

function formatBackupSourceLabel(backup, tr) {
  if (backup && backup.source === 'git') {
    return tr('install.backupSourceGit', { branch: backup.branch || DEFAULT_BACKUP_BRANCH });
  }
  return tr('install.backupSourceLocal');
}

function formatBackupDate(createdAt) {
  if (!createdAt) return '';
  return String(createdAt).slice(0, 19).replace('T', ' ');
}

function discoverAllBackups(targetDir, options = {}) {
  const backupBranch = options.backupBranch || DEFAULT_BACKUP_BRANCH;
  const backupRemote = options.backupRemote || DEFAULT_BACKUP_REMOTE;
  const localBackups = discoverLocalBackups(targetDir);
  const gitBackups = discoverGitBackups(targetDir, {
    branch: backupBranch,
    remote: backupRemote,
    fetchRemote: Boolean(options.fetchRemote),
  });

  const combined = [...localBackups, ...gitBackups];
  combined.sort((a, b) => {
    const ta = parseBackupTimestamp(a.name) || a.mtimeMs || 0;
    const tb = parseBackupTimestamp(b.name) || b.mtimeMs || 0;
    if (tb !== ta) return tb - ta;
    if (a.source !== b.source) return a.source === 'local' ? -1 : 1;
    return String(b.name || '').localeCompare(String(a.name || ''));
  });
  return combined;
}

function loadBackupForRestore(targetDir, descriptor, lang = DEFAULT_LANGUAGE) {
  const tr = createTranslator(lang);
  try {
    let entries;
    if (descriptor.source === 'git') {
      const buf = readGitBackupBuffer(targetDir, descriptor);
      entries = readBackupEntriesFromBuffer(buf, descriptor.format);
    } else {
      entries = readBackupEntriesFromPath(descriptor.fullPath, descriptor.format);
    }
    const inspected = inspectBackupEntries(entries);
    return { descriptor, entries, inspected };
  } catch (err) {
    throw new Error(tr('install.backupInvalid', { name: descriptor.name, detail: err.message }));
  }
}

function resolveRestoreSelection(targetDir, restoreSpec, options = {}) {
  const lang = options.lang || DEFAULT_LANGUAGE;
  const tr = createTranslator(lang);
  const backupBranch = options.backupBranch || DEFAULT_BACKUP_BRANCH;
  const backupRemote = options.backupRemote || DEFAULT_BACKUP_REMOTE;

  if (restoreSpec === true || String(restoreSpec).trim().toLowerCase() === 'latest') {
    const all = discoverAllBackups(targetDir, { backupBranch, backupRemote, fetchRemote: true });
    if (all.length === 0) {
      throw new Error(
        tr('install.backupNotFound', { spec: restoreSpec === true ? 'latest' : String(restoreSpec) })
      );
    }
    return loadBackupForRestore(targetDir, all[0], lang);
  }

  const specStr = String(restoreSpec || '').trim();
  const lowerSpec = specStr.toLowerCase();

  if (lowerSpec === 'local') {
    const locals = discoverLocalBackups(targetDir);
    if (locals.length === 0) {
      throw new Error(tr('install.backupNotFound', { spec: specStr }));
    }
    return loadBackupForRestore(targetDir, locals[0], lang);
  }

  if (lowerSpec === 'git') {
    const gitList = discoverGitBackups(targetDir, {
      branch: backupBranch,
      remote: backupRemote,
      fetchRemote: true,
    });
    if (gitList.length === 0) {
      throw new Error(tr('install.backupNotFound', { spec: specStr }));
    }
    return loadBackupForRestore(targetDir, gitList[0], lang);
  }

  const candidatePaths = path.isAbsolute(specStr)
    ? [specStr]
    : [path.resolve(targetDir, specStr), path.resolve(process.cwd(), specStr)];

  for (const candidate of candidatePaths) {
    if (fs.existsSync(candidate)) {
      const fmt = detectBackupFormatFromPath(candidate);
      if (!fmt) {
        throw new Error(
          tr('install.backupInvalid', { name: specStr, detail: 'Unsupported backup format' })
        );
      }
      const stat = fs.statSync(candidate);
      return loadBackupForRestore(
        targetDir,
        {
          source: 'local',
          name: path.basename(candidate),
          fullPath: candidate,
          format: fmt,
          sizeBytes: stat.isDirectory() ? 0 : stat.size,
          mtimeMs: stat.mtimeMs,
        },
        lang
      );
    }
  }

  const all = discoverAllBackups(targetDir, { backupBranch, backupRemote, fetchRemote: true });
  const matched = all.find((b) => {
    const noExt = b.name.replace(/(\.tar\.gz|\.tgz|\.zip)$/i, '');
    return b.name === specStr || noExt === specStr;
  });
  if (!matched) {
    throw new Error(tr('install.backupNotFound', { spec: specStr }));
  }
  return loadBackupForRestore(targetDir, matched, lang);
}

function promptBackupRestoreFallback(backups, options = {}) {
  const lang = options.lang || DEFAULT_LANGUAGE;
  const tr = createTranslator(lang);
  const listLines = backups
    .map((b, idx) => {
      const src = formatBackupSourceLabel(b, tr);
      const dt = formatBackupDate(b.createdAt);
      return `    ${idx + 1}: ${b.name} (${src}, ${b.format}, ${formatBytes(b.sizeBytes)}${dt ? `, ${dt}` : ''})`;
    })
    .join('\n');

  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: options.input || process.stdin,
      output: options.output || process.stdout,
    });
    let answered = false;
    rl.on('SIGINT', () => {
      answered = true;
      rl.close();
      resolve(null);
    });
    rl.question(tr('install.backupPromptFallback', { list: listLines, count: backups.length }), (answer) => {
      answered = true;
      rl.close();
      const trimmed = String(answer || '').trim();
      if (!trimmed || trimmed === '1') {
        return resolve(backups[0]);
      }
      if (trimmed === '0') {
        return resolve(false);
      }
      const num = Number(trimmed);
      if (Number.isInteger(num) && num >= 1 && num <= backups.length) {
        return resolve(backups[num - 1]);
      }
      resolve(false);
    });
    rl.on('close', () => {
      if (!answered) resolve(null);
    });
  });
}

/**
 * Prompts the user to restore an existing backup or start fresh.
 * Returns selected backup descriptor, false for fresh install, or null on cancel.
 */
async function promptBackupRestore(backups = [], options = {}) {
  if (!Array.isArray(backups) || backups.length === 0) {
    return false;
  }
  const lang = options.lang || DEFAULT_LANGUAGE;
  const tr = createTranslator(lang);
  const clack = options.useClack === false ? null : await loadClack();
  if (!clack) {
    return promptBackupRestoreFallback(backups, options);
  }

  const ioOpts = {};
  if (options.input) ioOpts.input = options.input;
  if (options.output) ioOpts.output = options.output;

  const selectOptions = backups.map((b, idx) => ({
    value: String(idx),
    label: tr('install.backupOptionRestoreLabel', { name: b.name }),
    hint: tr('install.backupOptionRestoreHint', {
      source: formatBackupSourceLabel(b, tr),
      format: b.format,
      size: formatBytes(b.sizeBytes),
      date: formatBackupDate(b.createdAt) || '-',
    }),
  }));
  selectOptions.push({
    value: '__fresh__',
    label: tr('install.backupOptionFreshLabel'),
    hint: tr('install.backupOptionFreshHint'),
  });

  const selected = await clack.select({
    message: tr('install.backupPromptMessage'),
    options: selectOptions,
    initialValue: '0',
    ...ioOpts,
  });

  if (clack.isCancel(selected)) {
    return null;
  }
  if (selected === '__fresh__') {
    return false;
  }
  const idx = Number(selected);
  return backups[idx] || false;
}

function toPosixRel(targetRoot, fullPath) {
  return path.relative(targetRoot, fullPath).replace(/\\/g, '/');
}

function normPosix(relPath) {
  return String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^v/i, '');
  const match = trimmed.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/**
 * Compares two semver strings. Returns 1 if a > b, -1 if a < b, 0 if equal, or null if invalid.
 */
function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  const preA = pa.prerelease;
  const preB = pb.prerelease;
  if (preA.length === 0 && preB.length === 0) return 0;
  if (preA.length === 0) return 1;
  if (preB.length === 0) return -1;

  const len = Math.max(preA.length, preB.length);
  for (let i = 0; i < len; i++) {
    if (i >= preA.length) return -1;
    if (i >= preB.length) return 1;
    const idA = preA[i];
    const idB = preB[i];
    if (idA === idB) continue;
    const numA = /^\d+$/.test(idA);
    const numB = /^\d+$/.test(idB);
    if (numA && numB) {
      return Number(idA) > Number(idB) ? 1 : -1;
    }
    if (numA !== numB) {
      return numA ? -1 : 1;
    }
    return idA < idB ? -1 : 1;
  }
  return 0;
}

/**
 * Reads the ACM version currently installed in targetDir without executing host scripts.
 */
function readInstalledAcmVersion(targetDir, prevMeta = null) {
  if (prevMeta && typeof prevMeta.version === 'string' && prevMeta.version.trim()) {
    return prevMeta.version.trim();
  }
  const manifestPaths = [
    path.join(path.resolve(targetDir), '.agents', 'acm', 'runtime', 'acm-manifest.cjs'),
    path.join(path.resolve(targetDir), 'scripts', 'acm', 'acm-manifest.cjs'),
    path.join(path.resolve(targetDir), 'scripts', 'acm-manifest.cjs'),
  ];
  for (const manifestPath of manifestPaths) {
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const content = fs.readFileSync(manifestPath, 'utf-8');
      const match = content.match(
        /const\s+fallback\s*=\s*['"]([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)['"]/
      );
      if (match && match[1]) {
        return match[1];
      }
    } catch (_) {
      // Ignore unreadable host manifest
    }
  }
  return null;
}

function ensureInventoryStats(stats) {
  if (!Array.isArray(stats.createdFiles)) stats.createdFiles = [];
  if (!Array.isArray(stats.overwrittenFiles)) stats.overwrittenFiles = [];
  if (!Array.isArray(stats.skippedFiles)) stats.skippedFiles = [];
}

/**
 * Copies template files to dest in a single pass, resolving locale overrides when lang !== 'en'.
 * Never copies root AGENTS.md (injected via syncAgentRules), acm-template/locales/,
 * or .agents/hooks.json (merged non-destructively via syncHooksJson).
 */
function copyTemplateForLocale(src, dest, lang, force, stats, silent = false, options = {}) {
  const entries = fs.readdirSync(src, { withFileTypes: true });
  if (entries.length === 0) {
    return;
  }

  ensureInventoryStats(stats);
  const tr = createTranslator(lang);
  const skipMarkdownScaffold = Boolean(options.skipMarkdownScaffold);

  for (const entry of entries) {
    // AGENTS.md is injected per target rule file; locales/ holds internal template overlays only
    if (src === TEMPLATE_DIR && (entry.name === 'AGENTS.md' || entry.name === 'locales')) {
      continue;
    }

    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    const relFromTemplate = path.relative(TEMPLATE_DIR, srcPath).replace(/\\/g, '/');

    if (relFromTemplate === '.agents/hooks.json') {
      continue;
    }

    if (
      skipMarkdownScaffold &&
      (relFromTemplate === '.agents/acm/task' ||
        relFromTemplate.startsWith('.agents/acm/task/') ||
        relFromTemplate === '.agents/acm/memory' ||
        relFromTemplate.startsWith('.agents/acm/memory/'))
    ) {
      continue;
    }

    if (!fs.existsSync(dest)) {
      fs.mkdirSync(dest, { recursive: true });
    }

    if (entry.isDirectory()) {
      copyTemplateForLocale(srcPath, destPath, lang, force, stats, silent, options);
    } else {
      let effectiveSrcPath = srcPath;
      if (lang && lang !== DEFAULT_LANGUAGE) {
        const localeOverride = path.join(TEMPLATE_DIR, 'locales', lang, relFromTemplate);
        if (fs.existsSync(localeOverride)) {
          effectiveSrcPath = localeOverride;
        }
      }

      const relDest = path.relative(stats.targetRoot, destPath);
      const relPosix = toPosixRel(stats.targetRoot, destPath);
      const exists = fs.existsSync(destPath);
      if (exists && !force) {
        stats.skipped++;
        stats.skippedFiles.push(relPosix);
        if (!silent) {
          console.log(tr('install.copyKeep', { file: relDest }));
        }
      } else {
        fs.copyFileSync(effectiveSrcPath, destPath);
        if (exists) {
          stats.overwritten++;
          stats.overwrittenFiles.push(relPosix);
          if (!silent) {
            console.log(tr('install.copyOverwrite', { file: relDest }));
          }
        } else {
          stats.created++;
          stats.createdFiles.push(relPosix);
          if (!silent) {
            console.log(tr('install.copyCreate', { file: relDest }));
          }
        }
      }
    }
  }
}

/**
 * Copies ACM-owned runtime scripts listed in ACM_MANIFEST.files from package scripts/acm/
 * into the isolated host runtime directory (.agents/acm/runtime/).
 */
function copyRuntimeScriptsFromManifest(targetDir, lang, force, stats, silent = false) {
  ensureInventoryStats(stats);
  const tr = createTranslator(lang);

  for (const fileMeta of ACM_MANIFEST.files) {
    const srcRel = fileMeta.src || fileMeta.path;
    const srcPath = path.resolve(ROOT_DIR, srcRel);
    const destPath = path.resolve(targetDir, fileMeta.path);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`Missing ACM runtime script in package bundle: ${srcRel}`);
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });

    const relDest = path.relative(stats.targetRoot, destPath);
    const relPosix = toPosixRel(stats.targetRoot, destPath);
    const exists = fs.existsSync(destPath);
    if (exists && !force) {
      stats.skipped++;
      stats.skippedFiles.push(relPosix);
      if (!silent) {
        console.log(tr('install.copyKeep', { file: relDest }));
      }
    } else {
      fs.copyFileSync(srcPath, destPath);
      if (exists) {
        stats.overwritten++;
        stats.overwrittenFiles.push(relPosix);
        if (!silent) {
          console.log(tr('install.copyOverwrite', { file: relDest }));
        }
      } else {
        stats.created++;
        stats.createdFiles.push(relPosix);
        if (!silent) {
          console.log(tr('install.copyCreate', { file: relDest }));
        }
      }
    }
  }
}

/**
 * Non-destructively creates or merges ACM hook keys into .agents/hooks.json.
 * Handles 4 scenarios:
 * 1) Missing -> creates file (createdFile: true)
 * 2) Existing valid JSON with host hooks -> preserves host hooks and merges ACM key(s) (createdFile: false)
 * 3) Existing empty JSON {} -> merges ACM key(s) while retaining createdFile: false
 * 4) Malformed JSON / JSONC / non-object root -> warns and leaves original bytes untouched
 */
function syncHooksJson(targetDir, options = {}) {
  const force = Boolean(options.force);
  const silent = Boolean(options.silent);
  const lang = options.lang || DEFAULT_LANGUAGE;
  const stats = options.stats || null;
  const prevHooksMeta = options.prevHooksMeta || null;
  const tr = createTranslator(lang);

  const hooksRel = (ACM_MANIFEST.hooks && ACM_MANIFEST.hooks.file) || '.agents/hooks.json';
  const tplHooksPath = path.join(TEMPLATE_DIR, hooksRel);
  const tplHooks = JSON.parse(fs.readFileSync(tplHooksPath, 'utf-8'));
  const targetHooksPath = path.resolve(targetDir, hooksRel);

  const prevKeys = Array.isArray(prevHooksMeta && prevHooksMeta.keys) ? prevHooksMeta.keys : [];
  const prevCreatedFile =
    prevHooksMeta && typeof prevHooksMeta.createdFile === 'boolean' ? prevHooksMeta.createdFile : null;

  if (!fs.existsSync(targetHooksPath)) {
    fs.mkdirSync(path.dirname(targetHooksPath), { recursive: true });
    fs.writeFileSync(targetHooksPath, JSON.stringify(tplHooks, null, 2) + '\n', 'utf-8');
    const keys = Object.keys(tplHooks);
    if (stats) stats.created++;
    if (!silent) {
      console.log(tr('install.hooksCreated', { file: hooksRel, keys: keys.join(', ') }));
    }
    return {
      status: 'CREATED',
      file: hooksRel,
      keys,
      createdFile: true,
    };
  }

  let parsedExisting;
  try {
    parsedExisting = JSON.parse(fs.readFileSync(targetHooksPath, 'utf-8'));
    if (!isPlainObject(parsedExisting)) {
      throw new Error('Root JSON value must be a plain object');
    }
  } catch (_) {
    if (stats) stats.skipped++;
    if (!silent) {
      console.warn(tr('install.hooksParseError', { file: hooksRel }));
    }
    return {
      status: 'PARSE_ERROR',
      file: hooksRel,
      keys: [...prevKeys],
      createdFile: prevCreatedFile !== null ? prevCreatedFile : false,
    };
  }

  const merged = { ...parsedExisting };
  const syncedKeys = [];
  let changed = false;

  for (const [hookKey, hookVal] of Object.entries(tplHooks)) {
    const hasKey = Object.prototype.hasOwnProperty.call(parsedExisting, hookKey);
    if (!hasKey || force) {
      merged[hookKey] = hookVal;
      syncedKeys.push(hookKey);
      changed = true;
    }
  }

  const ownedKeys = Array.from(new Set([...prevKeys, ...syncedKeys]));
  const createdFile = prevCreatedFile !== null ? prevCreatedFile : false;

  if (changed) {
    fs.writeFileSync(targetHooksPath, JSON.stringify(merged, null, 2) + '\n', 'utf-8');
    if (stats) stats.overwritten++;
    if (!silent) {
      console.log(tr('install.hooksMerged', { file: hooksRel, keys: syncedKeys.join(', ') }));
    }
    return {
      status: 'MERGED',
      file: hooksRel,
      keys: ownedKeys,
      createdFile,
    };
  }

  if (stats) stats.skipped++;
  if (!silent) {
    console.log(tr('install.hooksKept', { file: hooksRel }));
  }
  return {
    status: 'KEPT',
    file: hooksRel,
    keys: ownedKeys,
    createdFile,
  };
}

function updateTargetPackageJson(targetDir, silent = false, lang = DEFAULT_LANGUAGE, options = {}) {
  const tr = createTranslator(lang);
  const pkgPath = path.join(targetDir, 'package.json');
  const acmScripts = ACM_MANIFEST.packageJson.scripts;
  const legacyV2Scripts = (ACM_MANIFEST.legacy && ACM_MANIFEST.legacy.v2Scripts) || {};
  const createIfMissing = options.createIfMissing !== false;
  const pkgExisted = fs.existsSync(pkgPath);

  let pkg = {};
  if (pkgExisted) {
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
    } catch (_) {
      if (!silent) {
        console.warn(tr('install.pkgParseWarn'));
      }
      return {
        addedCount: 0,
        migratedCount: 0,
        addedKeys: [],
        migratedKeys: [],
        managedKeys: [],
        skipped: true,
      };
    }
  } else {
    if (!createIfMissing) {
      return {
        addedCount: 0,
        migratedCount: 0,
        addedKeys: [],
        migratedKeys: [],
        managedKeys: [],
        skipped: true,
      };
    }
    pkg = {
      name: path.basename(targetDir),
      version: '0.1.0',
      private: true,
    };
  }

  pkg.scripts = pkg.scripts || {};
  let addedCount = 0;
  let migratedCount = 0;
  const addedKeys = [];
  const migratedKeys = [];
  const managedKeys = [];
  for (const [key, cmd] of Object.entries(acmScripts)) {
    if (!pkg.scripts[key]) {
      pkg.scripts[key] = cmd;
      addedCount++;
      addedKeys.push(key);
      managedKeys.push(key);
    } else if (
      legacyV2Scripts[key] &&
      String(pkg.scripts[key]).trim() === String(legacyV2Scripts[key]).trim()
    ) {
      pkg.scripts[key] = cmd;
      migratedCount++;
      migratedKeys.push(key);
      managedKeys.push(key);
    } else if (String(pkg.scripts[key]).trim() === String(cmd).trim()) {
      managedKeys.push(key);
    }
  }

  if (!pkgExisted || addedCount > 0 || migratedCount > 0) {
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');
  }
  if (!silent) {
    console.log(tr('install.pkgSynced', { count: addedCount }));
    if (migratedCount > 0) {
      console.log(tr('install.pkgMigrated', { count: migratedCount }));
    }
  }
  return { addedCount, migratedCount, addedKeys, migratedKeys, managedKeys, skipped: false };
}

function hasLegacyV2PackageScripts(targetDir) {
  const pkgPath = path.join(path.resolve(targetDir), 'package.json');
  if (!fs.existsSync(pkgPath)) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
    if (!pkg || !isPlainObject(pkg.scripts)) return false;
    const legacyValues = new Set(
      Object.values((ACM_MANIFEST.legacy && ACM_MANIFEST.legacy.v2Scripts) || {}).map((v) =>
        String(v).trim()
      )
    );
    return Object.values(pkg.scripts).some((val) => {
      const str = String(val || '').trim();
      return legacyValues.has(str) || str.includes('scripts/acm/');
    });
  } catch (_) {
    return false;
  }
}

/**
 * Cleans up legacy v2 runtime files under scripts/acm/ while preserving [KEEP] host files
 * and reporting any Git-tracked legacy files or local MCP configs for user follow-up.
 */
function migrateLegacyV2Runtime(targetDir, options = {}) {
  const resolvedTarget = path.resolve(targetDir);
  if (isSelfAcmRepository(resolvedTarget).isSelf) {
    return { removedCount: 0, trackedCount: 0, hadMcpScript: false, skippedSelfRepo: true };
  }
  const installedSet = options.installedSet instanceof Set ? options.installedSet : new Set();
  const skippedSet = options.skippedSet instanceof Set ? options.skippedSet : new Set();
  const silent = Boolean(options.silent);
  const lang = options.lang || DEFAULT_LANGUAGE;
  const tr = createTranslator(lang);

  const legacyV2Files =
    ACM_MANIFEST.legacy && Array.isArray(ACM_MANIFEST.legacy.v2ScriptFiles)
      ? ACM_MANIFEST.legacy.v2ScriptFiles
      : [];
  const metaLegacyFiles = Array.from(installedSet).filter((rel) =>
    normPosix(rel).startsWith('scripts/acm/')
  );
  const candidates = Array.from(
    new Set(
      [...legacyV2Files, ...metaLegacyFiles]
        .map(normPosix)
        .filter((rel) => rel.startsWith('scripts/acm/'))
    )
  );

  const existingDeletables = candidates.filter((rel) => {
    if (skippedSet.has(rel)) return false;
    const fullPath = path.resolve(resolvedTarget, rel);
    return fs.existsSync(fullPath) && fs.statSync(fullPath).isFile();
  });

  for (const rel of candidates) {
    if (!skippedSet.has(rel)) {
      installedSet.delete(rel);
    }
  }

  let trackedCount = 0;
  let hadMcpScript = false;

  if (existingDeletables.length > 0) {
    try {
      const gitRes = spawnSync(resolveGitExecutable(), ['ls-files', '--', 'scripts/acm'], {
        cwd: resolvedTarget,
        encoding: 'utf-8',
        shell: false,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      if (!gitRes.error && gitRes.status === 0 && gitRes.stdout && gitRes.stdout.trim()) {
        trackedCount = gitRes.stdout
          .trim()
          .split(/\r?\n/)
          .filter(Boolean).length;
      }
    } catch (_) {}

    hadMcpScript = existingDeletables.includes('scripts/acm/mcp-server.cjs');

    const candidateDirs = new Set();
    const scriptsRoot = path.resolve(resolvedTarget, 'scripts');
    for (const rel of existingDeletables) {
      const fullPath = path.resolve(resolvedTarget, rel);
      try {
        fs.unlinkSync(fullPath);
      } catch (_) {}

      let cur = path.dirname(fullPath);
      while (cur && cur !== resolvedTarget) {
        const relCur = toPosixRel(resolvedTarget, cur);
        if (relCur !== 'scripts' && !relCur.startsWith('scripts/acm')) {
          break;
        }
        candidateDirs.add(cur);
        if (cur === scriptsRoot) break;
        cur = path.dirname(cur);
      }
    }

    candidateDirs.add(path.resolve(resolvedTarget, 'scripts', 'acm'));
    candidateDirs.add(scriptsRoot);
    const sortedDirs = Array.from(candidateDirs).sort((a, b) => b.length - a.length);
    for (const dirPath of sortedDirs) {
      if (!fs.existsSync(dirPath)) continue;
      try {
        if (fs.readdirSync(dirPath).length === 0) {
          fs.rmdirSync(dirPath);
        }
      } catch (_) {}
    }

    if (!silent) {
      console.log(tr('install.legacyV2Migrated', { count: existingDeletables.length }));
      if (trackedCount > 0) {
        console.log(tr('install.legacyV2GitTrackedHint', { count: trackedCount }));
      }
      if (hadMcpScript) {
        console.log(tr('install.legacyV2McpHint'));
      }
    }
  } else {
    const legacyAcmDir = path.resolve(resolvedTarget, 'scripts', 'acm');
    if (fs.existsSync(legacyAcmDir)) {
      try {
        if (fs.readdirSync(legacyAcmDir).length === 0) {
          fs.rmdirSync(legacyAcmDir);
        }
      } catch (_) {}
    }
  }

  return {
    removedCount: existingDeletables.length,
    trackedCount,
    hadMcpScript,
  };
}

function updateGitIgnore(targetDir, silent = false, lang = DEFAULT_LANGUAGE, options = {}) {
  const tr = createTranslator(lang);
  const gitignorePath = path.join(targetDir, '.gitignore');
  const includeHooks = Boolean(options && options.includeHooks);
  const baseEntries = getGitignoreEntries({ includeHooks });
  const extraEntries = Array.isArray(options && options.extraEntries)
    ? options.extraEntries.filter(Boolean)
    : [];
  const entries = Array.from(new Set([...baseEntries, ...extraEntries]));
  const baseTemplate = buildGitignoreTemplate({ includeHooks });
  const missingTemplateExtras = extraEntries.filter((e) => !baseEntries.includes(e));
  const template =
    missingTemplateExtras.length > 0
      ? `${baseTemplate}${missingTemplateExtras.join('\n')}\n`
      : baseTemplate;

  if (!fs.existsSync(gitignorePath)) {
    fs.writeFileSync(gitignorePath, template, 'utf-8');
    if (!silent) {
      console.log(tr('install.gitignoreCreated', { entries: entries.join(', ') }));
    }
    return { created: true, appended: false, exists: false, entries, addedEntries: entries };
  }

  const normIgnore = (s) => s.trim().replace(/^\//, '').replace(/\/$/, '');
  const content = fs.readFileSync(gitignorePath, 'utf-8');
  const lines = content.split(/\r?\n/);
  const missingEntries = entries.filter((entry) => {
    const cleanEntry = normIgnore(entry);
    return !lines.some((line) => normIgnore(line) === cleanEntry);
  });

  if (missingEntries.length === 0) {
    if (!silent) {
      console.log(tr('install.gitignorePreserved', { entries: entries.join(', ') }));
    }
    return { created: false, appended: false, exists: true, entries, addedEntries: [] };
  }

  const needsNewline = content.length > 0 && !content.endsWith('\n') && !content.endsWith('\r');
  const appendContent = (needsNewline ? '\n' : '') + missingEntries.join('\n') + '\n';
  fs.appendFileSync(gitignorePath, appendContent, 'utf-8');
  if (!silent) {
    console.log(tr('install.gitignoreAppended', { entries: missingEntries.join(', ') }));
  }
  return { created: false, appended: true, exists: false, entries, addedEntries: missingEntries };
}

function executeInstallSteps(targetDir, targetRuleFiles, hasGit, force, silent, options = {}) {
  const lang = options.lang || DEFAULT_LANGUAGE;
  const tr = createTranslator(lang);
  const stats = {
    created: 0,
    overwritten: 0,
    skipped: 0,
    createdFiles: [],
    overwrittenFiles: [],
    skippedFiles: [],
    targetRoot: targetDir,
  };
  const skipPackageJsonUpdate = Boolean(options.skipPackageJsonUpdate);

  // Pre-read existing metadata before any template files are copied or overwritten
  const metaPath = getMetaPath(targetDir);
  const readMetaPath = resolveMetaPath(targetDir);
  let prevMeta = null;
  if (fs.existsSync(readMetaPath)) {
    try {
      prevMeta = JSON.parse(fs.readFileSync(readMetaPath, 'utf-8'));
    } catch (_) {
      prevMeta = null;
    }
  }

  const agentsDir = path.join(targetDir, '.agents');
  const desiredStorage = options.storageProvider || (isNodeSqliteAvailable() ? 'sqlite' : 'markdown');
  const configPath = resolveConfigPath(targetDir);
  const hasExistingConfig = fs.existsSync(configPath);
  const baseExisting = hasExistingConfig ? loadConfig(targetDir) : null;
  const preserveExistingConfig =
    hasExistingConfig &&
    !force &&
    !options.explicitStorage &&
    options.markdownProjection === undefined;

  const targetStorage = preserveExistingConfig
    ? (baseExisting.storage && baseExisting.storage.provider) || desiredStorage
    : options.explicitStorage
      ? desiredStorage
      : (hasExistingConfig && !force && baseExisting.storage && baseExisting.storage.provider) ||
        desiredStorage;

  const targetMarkdownProjection = preserveExistingConfig
    ? Boolean(baseExisting.storage && baseExisting.storage.markdownProjection)
    : typeof options.markdownProjection === 'boolean'
      ? options.markdownProjection
      : baseExisting && baseExisting.storage && typeof baseExisting.storage.markdownProjection === 'boolean'
        ? baseExisting.storage.markdownProjection
        : false;

  const skipMarkdownScaffold = targetStorage === 'sqlite' && !targetMarkdownProjection;

  if (!silent) console.log(tr('install.step2Copy'));
  copyTemplateForLocale(TEMPLATE_DIR, targetDir, lang, force, stats, silent, { skipMarkdownScaffold });
  copyRuntimeScriptsFromManifest(targetDir, lang, force, stats, silent);
  const prevHooksMeta =
    prevMeta && prevMeta.hooks && Array.isArray(prevMeta.hooks.keys) && prevMeta.hooks.keys.length > 0
      ? prevMeta.hooks
      : null;
  const hooksResult = {
    status: 'DISABLED',
    file: (ACM_MANIFEST.hooks && ACM_MANIFEST.hooks.file) || '.agents/hooks.json',
    keys: prevHooksMeta ? [...prevHooksMeta.keys] : [],
    createdFile: prevHooksMeta ? Boolean(prevHooksMeta.createdFile) : false,
  };
  if (!silent) {
    console.log(
      tr('install.step2Stats', {
        created: stats.created,
        overwritten: stats.overwritten,
        skipped: stats.skipped,
      })
    );
  }

  let pkgResult = { addedCount: 0, addedKeys: [], managedKeys: [], skipped: true };
  if (skipPackageJsonUpdate) {
    if (!silent) {
      console.log(tr('install.pkgPostinstallSkip'));
    }
  } else {
    if (!silent) console.log(tr('install.pkgSyncStart'));
    pkgResult = updateTargetPackageJson(targetDir, silent, lang);
  }

  let gitignoreResult = {
    created: false,
    appended: false,
    exists: false,
    entries: [],
    addedEntries: [],
    skipped: !hasGit,
  };
  if (hasGit) {
    if (!silent) console.log(tr('install.gitignoreGitDetected'));
    gitignoreResult = updateGitIgnore(targetDir, silent, lang, {
      includeHooks: false,
      extraEntries: getLocalRuleGitignoreEntries(targetRuleFiles),
    });
  } else if (!silent) {
    console.log(tr('install.gitignoreNoGit'));
  }

  let restoreResult = null;
  if (options.restorePlan && Array.isArray(options.restorePlan.entries)) {
    restoreResult = restoreBackupEntriesToProject(targetDir, options.restorePlan.entries);
    if (!silent) {
      const d = options.restorePlan.descriptor;
      console.log(
        tr('install.backupRestored', {
          count: restoreResult.restoredCount,
          name: d.name,
          source: formatBackupSourceLabel(d, tr),
        })
      );
    }
  }

  const restoredCfg = restoreResult && restoreResult.restoredConfig ? restoreResult.restoredConfig : null;
  const configBase = restoredCfg ? { ...restoredCfg, ...(baseExisting || {}) } : baseExisting;
  const effectiveProjectionSetting =
    typeof options.markdownProjection === 'boolean'
      ? options.markdownProjection
      : restoredCfg && restoredCfg.storage && typeof restoredCfg.storage.markdownProjection === 'boolean'
        ? restoredCfg.storage.markdownProjection
        : targetMarkdownProjection;

  let effectiveConfig;
  if (preserveExistingConfig && !restoreResult) {
    effectiveConfig = baseExisting;
  } else {
    effectiveConfig = saveConfig(targetDir, {
      ...(configBase || {}),
      language: lang,
      storage: {
        ...((configBase && configBase.storage) || {}),
        provider: targetStorage,
        dbPath:
          (configBase && configBase.storage && configBase.storage.dbPath) ||
          '.agents/acm/local/memory.db',
        markdownProjection: effectiveProjectionSetting,
      },
    });
  }

  const ruleProfile = resolveRuleProfileFromProject(targetDir, {
    config: effectiveConfig,
    lang,
    hasGit,
  });
  if (!silent) {
    console.log(tr('install.step3Rules'));
  }
  const govProtected = !force && stats.skippedFiles.includes('.agents/acm/ACM_GOVERNANCE.md');
  const govSyncResult = syncComposedGovernanceDoc(targetDir, {
    profile: ruleProfile,
    force,
    skipIfProtected: govProtected,
  });
  const ruleResult = applyGovernanceRules(targetDir, targetRuleFiles, {
    silent,
    lang,
    profile: ruleProfile,
    mode: 'pointer',
  });

  const effectiveStorage = (effectiveConfig.storage && effectiveConfig.storage.provider) || desiredStorage;
  const effectiveMarkdownProjection = Boolean(
    effectiveConfig.storage && effectiveConfig.storage.markdownProjection
  );
  let migratedCounts = { tasks: 0, completedTasks: 0, patterns: 0, adrs: 0 };
  if (effectiveStorage === 'sqlite' && isNodeSqliteAvailable()) {
    const store = createMemoryStore(targetDir, { config: effectiveConfig, lang, skipProjection: true });
    try {
      const dbStats = store.getStats();
      if (dbStats.tasks.total === 0 && dbStats.patterns.total === 0 && dbStats.adrs.total === 0) {
        migratedCounts = importMarkdownToStore(targetDir, store);
        const migratedTotal =
          migratedCounts.tasks +
          migratedCounts.completedTasks +
          migratedCounts.patterns +
          migratedCounts.adrs;
        if (migratedTotal > 0 && !silent) {
          console.log(tr('install.storageMigrated', migratedCounts));
        }
      } else if (effectiveMarkdownProjection) {
        projectTasksToMarkdown(targetDir, store, { lang });
      }
    } finally {
      store.close();
    }
  }

  if (fs.existsSync(agentsDir)) {
    const existingRuleFiles = Array.isArray(prevMeta && prevMeta.ruleFiles) ? prevMeta.ruleFiles : [];
    const existingAgents = Array.isArray(prevMeta && prevMeta.agents) ? prevMeta.agents : [];
    const existingCreatedGitignore =
      prevMeta && typeof prevMeta.createdGitignore === 'boolean' ? prevMeta.createdGitignore : null;

    const mergedRuleFiles = Array.from(new Set([...existingRuleFiles, ...targetRuleFiles]));
    const resolvedAgents =
      Array.isArray(options.agents) && options.agents.length > 0
        ? options.agents
        : inferAgentsFromRuleFiles(targetRuleFiles);
    const mergedAgents = Array.from(new Set([...existingAgents, ...resolvedAgents]));
    const createdGitignore =
      existingCreatedGitignore !== null ? existingCreatedGitignore : Boolean(gitignoreResult.created);

    const installedSet = new Set(
      Array.isArray(prevMeta && prevMeta.installedFiles)
        ? prevMeta.installedFiles.map(normPosix).filter(Boolean)
        : []
    );
    const skippedSet = new Set(
      Array.isArray(prevMeta && prevMeta.skippedExistingFiles)
        ? prevMeta.skippedExistingFiles.map(normPosix).filter(Boolean)
        : []
    );

    for (const rel of [...stats.createdFiles, ...stats.overwrittenFiles].map(normPosix)) {
      if (!rel) continue;
      installedSet.add(rel);
      skippedSet.delete(rel);
    }
    for (const rel of stats.skippedFiles.map(normPosix)) {
      if (!rel) continue;
      if (!installedSet.has(rel)) {
        skippedSet.add(rel);
      }
    }

    const prevGitignoreEntries = Array.isArray(prevMeta && prevMeta.gitignoreEntries)
      ? prevMeta.gitignoreEntries
      : [];
    const mergedGitignoreEntries = hasGit
      ? Array.from(new Set([...prevGitignoreEntries, ...(gitignoreResult.entries || [])]))
      : [...prevGitignoreEntries];

    const prevPackageScripts = Array.isArray(prevMeta && prevMeta.packageScripts)
      ? prevMeta.packageScripts
      : [];
    const mergedPackageScripts = Array.from(
      new Set([...prevPackageScripts, ...(pkgResult.managedKeys || [])])
    );

    if (!skipPackageJsonUpdate || !hasLegacyV2PackageScripts(targetDir)) {
      migrateLegacyV2Runtime(targetDir, {
        installedSet,
        skippedSet,
        silent,
        lang,
      });
    }

    fs.mkdirSync(path.dirname(metaPath), { recursive: true });
    fs.writeFileSync(
      metaPath,
      JSON.stringify(
        {
          schemaVersion: 2,
          version: ACM_MANIFEST.version,
          runtimeRoot: ACM_MANIFEST.runtime.targetDir,
          language: lang,
          storageProvider: effectiveStorage,
          agents: mergedAgents,
          ruleMode: 'pointer',
          ruleFiles: mergedRuleFiles,
          createdGitignore,
          installedFiles: Array.from(installedSet),
          skippedExistingFiles: Array.from(skippedSet),
          hooks: {
            file: hooksResult.file,
            keys: hooksResult.keys,
            createdFile: Boolean(hooksResult.createdFile),
          },
          gitignoreEntries: mergedGitignoreEntries,
          packageScripts: mergedPackageScripts,
          ...(options.restorePlan
            ? {
                restoredFromBackup: {
                  source: options.restorePlan.descriptor.source,
                  name: options.restorePlan.descriptor.name,
                  format: options.restorePlan.descriptor.format,
                  restoredCount: restoreResult ? restoreResult.restoredCount : 0,
                },
              }
            : {}),
        },
        null,
        2
      ) + '\n',
      'utf-8'
    );
  }

  return {
    stats,
    hooksResult,
    govSyncResult,
    ruleResult,
    pkgResult,
    gitignoreResult,
    storageProvider: effectiveStorage,
    markdownProjection: effectiveMarkdownProjection,
    migratedCounts,
    restoreResult,
  };
}

function buildNextStepsLines(
  targetDir,
  targetRuleFiles,
  hasGit,
  lang = DEFAULT_LANGUAGE,
  storageProvider = 'sqlite',
  markdownProjection = false
) {
  const tr = createTranslator(lang);
  const lines = [];
  if (targetDir !== process.cwd()) {
    lines.push(tr('install.nextCd', { dir: targetDir }));
  }
  if (storageProvider !== 'sqlite' || markdownProjection) {
    lines.push(tr('install.nextTask'));
  }
  if (storageProvider === 'sqlite') {
    lines.push(tr('install.nextDbTip'));
  }
  lines.push(tr('install.nextRules', { files: targetRuleFiles.join(', ') }));
  if (hasGit) {
    lines.push(tr('install.nextGitStatus'));
  } else {
    lines.push(tr('install.nextNonGitNote'));
  }
  return lines;
}

async function install(targetPath = '.', options = {}) {
  const force = Boolean(options.force);
  const targetDir = path.resolve(process.cwd(), targetPath);

  if (options.lang !== undefined && options.lang !== null) {
    const normExplicit = normalizeLanguage(options.lang);
    if (!normExplicit) {
      throw new Error(t('cli.unsupportedLang', { lang: options.lang }, resolveLanguage(targetDir)));
    }
  }

  if (options.agent !== undefined && options.agent !== null && !options.ruleFile) {
    const parsedAgent = parseAgentFlag(options.agent);
    if (!parsedAgent.ok) {
      const errLang = normalizeLanguage(options.lang) || resolveLanguage(targetDir);
      throw new Error(
        t(
          'cli.unsupportedAgent',
          { agent: parsedAgent.invalid, supported: parsedAgent.supported.join(', ') },
          errLang
        )
      );
    }
  }

  const selfCheck = isSelfAcmRepository(targetDir);
  if (selfCheck.isSelf) {
    const guardLang = normalizeLanguage(options.lang) || resolveLanguage(targetDir);
    if (!options.silent) {
      console.error(t('install.selfRepoBlocked', { dir: targetDir }, guardLang));
    }
    return {
      success: false,
      blocked: true,
      reason: 'self_repository',
      selfRepoReason: selfCheck.reason,
    };
  }

  let explicitStorage = null;
  if (options.storage !== undefined && options.storage !== null && options.storage !== '') {
    explicitStorage = normalizeStorageProvider(options.storage);
    if (!explicitStorage) {
      throw new Error(
        t(
          'cli.unsupportedStorage',
          { storage: options.storage },
          normalizeLanguage(options.lang) || resolveLanguage(targetDir)
        )
      );
    }
    if (explicitStorage === 'sqlite' && !isNodeSqliteAvailable()) {
      throw new Error(
        t(
          'storage.sqliteRequired',
          { version: process.version },
          normalizeLanguage(options.lang) || resolveLanguage(targetDir)
        )
      );
    }
  }

  if (!fs.existsSync(TEMPLATE_DIR)) {
    const fallbackLang = normalizeLanguage(options.lang) || DEFAULT_LANGUAGE;
    console.error(t('install.missingTemplateDir', { dir: TEMPLATE_DIR }, fallbackLang));
    process.exit(1);
  }

  const backupBranch = options.backupBranch
    ? String(options.backupBranch).trim()
    : DEFAULT_BACKUP_BRANCH;
  const backupRemote = options.backupRemote
    ? String(options.backupRemote).trim()
    : DEFAULT_BACKUP_REMOTE;
  if (!isValidRefName(backupBranch)) {
    throw new Error(
      t('uninstall.invalidBackupRef', { ref: backupBranch }, normalizeLanguage(options.lang) || DEFAULT_LANGUAGE)
    );
  }
  if (!isValidRefName(backupRemote)) {
    throw new Error(
      t('uninstall.invalidBackupRef', { ref: backupRemote }, normalizeLanguage(options.lang) || DEFAULT_LANGUAGE)
    );
  }

  const isAlreadyInstalled =
    fs.existsSync(path.join(targetDir, '.agents', 'acm', 'ACM_GOVERNANCE.md')) ||
    fs.existsSync(path.join(targetDir, '.agents', 'acm', 'meta.json'));

  const isInteractive = isInteractiveTerminal(options);
  const clack = isInteractive ? await loadClack() : null;

  let lang = null;
  if (options.lang) {
    lang = normalizeLanguage(options.lang);
  } else if (process.env.ACM_LANG) {
    lang = normalizeLanguage(process.env.ACM_LANG) || DEFAULT_LANGUAGE;
  }

  let storageProvider = explicitStorage;
  if (!storageProvider && process.env.ACM_STORAGE) {
    const envStorage = normalizeStorageProvider(process.env.ACM_STORAGE);
    if (envStorage) {
      storageProvider = envStorage === 'sqlite' && !isNodeSqliteAvailable() ? 'markdown' : envStorage;
    }
  }

  let restorePlan = null;

  if (clack) {
    const ioOpts = {};
    if (options.input) ioOpts.input = options.input;
    if (options.output) ioOpts.output = options.output;

    clack.intro('Agent Context Memory (ACM)', ioOpts);

    if (!lang) {
      lang = await promptLanguage({ ...options, ...ioOpts });
      if (lang === null) {
        clack.cancel('Installation cancelled. / 설치가 취소되었습니다.', ioOpts);
        return { success: false, cancelled: true };
      }
    }

    const tr = createTranslator(lang);

    if (options.restoreBackup && !options.noRestoreBackup) {
      restorePlan = resolveRestoreSelection(targetDir, options.restoreBackup, {
        lang,
        backupBranch,
        backupRemote,
      });
      clack.log.info(
        tr('install.backupSelected', {
          name: restorePlan.descriptor.name,
          source: formatBackupSourceLabel(restorePlan.descriptor, tr),
        }),
        ioOpts
      );
    } else if (!options.noRestoreBackup && !isAlreadyInstalled) {
      const detectedBackups = discoverAllBackups(targetDir, {
        backupBranch,
        backupRemote,
        fetchRemote: true,
      });
      if (detectedBackups.length > 0) {
        const chosenBackup = await promptBackupRestore(detectedBackups, {
          ...options,
          ...ioOpts,
          lang,
          useClack: true,
        });
        if (chosenBackup === null) {
          clack.cancel(tr('install.cancelled'), ioOpts);
          return { success: false, cancelled: true };
        }
        if (chosenBackup) {
          restorePlan = loadBackupForRestore(targetDir, chosenBackup, lang);
        }
      }
    }

    if (!storageProvider && restorePlan && restorePlan.inspected && restorePlan.inspected.storageProvider) {
      const inferred = normalizeStorageProvider(restorePlan.inspected.storageProvider);
      if (inferred === 'sqlite' && !isNodeSqliteAvailable()) {
        clack.log.warn(tr('install.storageFallbackMarkdownWarn', { version: process.version }), ioOpts);
        storageProvider = 'markdown';
      } else if (inferred) {
        storageProvider = inferred;
      }
    }

    if (!storageProvider) {
      if (isNodeSqliteAvailable()) {
        storageProvider = await promptStorageProvider({ ...options, ...ioOpts, lang, useClack: true });
        if (storageProvider === null) {
          clack.cancel(tr('install.cancelled'), ioOpts);
          return { success: false, cancelled: true };
        }
      } else {
        clack.log.warn(tr('install.storageFallbackMarkdownWarn', { version: process.version }), ioOpts);
        storageProvider = 'markdown';
      }
    }

    clack.log.info(
      tr('install.targetAndMode', {
        targetDir,
        mode: force ? tr('install.modeForce') : tr('install.modeSafe'),
      }),
      ioOpts
    );

    const gitStatus = checkGitEnvironment(targetDir);
    const hasGit = Boolean(gitStatus.available && gitStatus.isRepo);
    if (hasGit) {
      clack.log.success(tr('install.gitEnabled', { version: gitStatus.version }), ioOpts);
    } else if (gitStatus.available) {
      clack.log.warn(tr('install.gitNonRepo', { version: gitStatus.version }), ioOpts);
    } else {
      clack.log.warn(tr('install.gitMissing'), ioOpts);
    }

    const resolvedTargets = await resolveInstallTargets(targetDir, { ...options, lang, silent: true });
    if (resolvedTargets === null) {
      clack.cancel(tr('install.cancelled'), ioOpts);
      return { success: false, cancelled: true };
    }
    const targetRuleFiles = resolvedTargets.ruleFiles;
    const resolvedAgents = resolvedTargets.agents;

    if (resolvedTargets.source === 'rule-file') {
      clack.log.info(tr('install.specifiedRuleFiles', { files: targetRuleFiles.join(', ') }), ioOpts);
    } else if (resolvedTargets.source === 'agent-flag') {
      clack.log.info(
        tr('install.specifiedAgents', {
          agents: resolvedAgents.join(', '),
          files: targetRuleFiles.join(', '),
        }),
        ioOpts
      );
    } else if (resolvedTargets.source === 'detected-single') {
      clack.log.success(
        tr('install.detectedSingleAgent', {
          agents: resolvedAgents.join(', '),
          files: targetRuleFiles.join(', '),
        }),
        ioOpts
      );
    }

    const spin = clack.spinner(ioOpts);
    spin.start(tr('install.spinnerStart'));
    const {
      stats,
      pkgResult,
      storageProvider: finalStorage,
      markdownProjection: finalProjection,
      migratedCounts,
      restoreResult,
    } = executeInstallSteps(targetDir, targetRuleFiles, hasGit, force, true, {
      ...options,
      lang,
      agents: resolvedAgents,
      storageProvider,
      explicitStorage: Boolean(explicitStorage),
      restorePlan,
    });
    spin.stop(tr('install.spinnerStop'));

    const migratedTotal =
      migratedCounts.tasks +
      migratedCounts.completedTasks +
      migratedCounts.patterns +
      migratedCounts.adrs;
    if (migratedTotal > 0) {
      clack.log.info(tr('install.storageMigrated', migratedCounts).trim(), ioOpts);
    }

    const restoreSummaryLine =
      restorePlan && restoreResult
        ? `\n${tr('install.summaryBackupRestored', {
            name: restorePlan.descriptor.name,
            source: formatBackupSourceLabel(restorePlan.descriptor, tr),
            count: restoreResult.restoredCount,
          })}`
        : '';

    clack.log.step(
      tr('install.summary', {
        created: stats.created,
        overwritten: stats.overwritten,
        skipped: stats.skipped,
        files: targetRuleFiles.join(', '),
        addedCount: pkgResult.addedCount,
      }) +
        `\n${tr('install.summaryStorage', { storage: finalStorage })}` +
        restoreSummaryLine,
      ioOpts
    );

    clack.note(
      buildNextStepsLines(targetDir, targetRuleFiles, hasGit, lang, finalStorage, finalProjection).join('\n'),
      tr('install.nextStepsTitle'),
      ioOpts
    );
    clack.outro(tr('install.outro'), ioOpts);

    return {
      success: true,
      lang,
      storageProvider: finalStorage,
      stats,
      gitAvailable: hasGit,
      agents: resolvedAgents,
      ruleFiles: targetRuleFiles,
      restoredFromBackup: restorePlan ? restorePlan.descriptor : null,
    };
  }

  if (!lang) {
    if (isInteractive) {
      lang = await promptLanguage({ ...options, useClack: false });
      if (lang === null) {
        return { success: false, cancelled: true };
      }
    } else {
      lang = DEFAULT_LANGUAGE;
    }
  }

  const tr = createTranslator(lang);

  let detectedBackupHintMsg = null;
  if (options.restoreBackup && !options.noRestoreBackup) {
    restorePlan = resolveRestoreSelection(targetDir, options.restoreBackup, {
      lang,
      backupBranch,
      backupRemote,
    });
  } else if (isInteractive && !options.noRestoreBackup && !isAlreadyInstalled) {
    const detectedBackups = discoverAllBackups(targetDir, {
      backupBranch,
      backupRemote,
      fetchRemote: true,
    });
    if (detectedBackups.length > 0) {
      const chosenBackup = await promptBackupRestore(detectedBackups, {
        ...options,
        lang,
        useClack: false,
      });
      if (chosenBackup === null) {
        return { success: false, cancelled: true };
      }
      if (chosenBackup) {
        restorePlan = loadBackupForRestore(targetDir, chosenBackup, lang);
      }
    }
  } else if (!isInteractive && !options.noRestoreBackup && !isAlreadyInstalled && !options.skipPackageJsonUpdate) {
    const detectedBackups = discoverAllBackups(targetDir, {
      backupBranch,
      backupRemote,
      fetchRemote: false,
    });
    if (detectedBackups.length > 0) {
      const latest = detectedBackups[0];
      detectedBackupHintMsg = tr('install.backupDetectedHint', {
        count: detectedBackups.length,
        name: latest.name,
        source: formatBackupSourceLabel(latest, tr),
      });
    }
  }

  if (!storageProvider && restorePlan && restorePlan.inspected && restorePlan.inspected.storageProvider) {
    const inferred = normalizeStorageProvider(restorePlan.inspected.storageProvider);
    if (inferred === 'sqlite' && !isNodeSqliteAvailable()) {
      console.warn(tr('install.storageFallbackMarkdownWarn', { version: process.version }));
      storageProvider = 'markdown';
    } else if (inferred) {
      storageProvider = inferred;
    }
  }

  if (!storageProvider) {
    if (isInteractive && isNodeSqliteAvailable()) {
      storageProvider = await promptStorageProvider({ ...options, lang, useClack: false });
      if (storageProvider === null) {
        return { success: false, cancelled: true };
      }
    } else {
      storageProvider = isNodeSqliteAvailable() ? 'sqlite' : 'markdown';
    }
  }

  console.log('=======================================================');
  console.log(tr('install.bannerStart'));
  console.log(tr('install.bannerSource', { dir: TEMPLATE_DIR }));
  console.log(tr('install.bannerTarget', { dir: targetDir }));
  console.log(tr('install.bannerLang', { lang }));
  console.log(tr('install.bannerStorage', { storage: storageProvider }));
  console.log(tr('install.bannerMode', { mode: force ? tr('install.modeForce') : tr('install.modeSafe') }));
  if (options.agent) {
    console.log(tr('install.bannerAgent', { agent: options.agent }));
  }
  if (options.ruleFile) {
    console.log(tr('install.bannerRule', { ruleFile: options.ruleFile }));
  }
  console.log('=======================================================\n');

  if (restorePlan) {
    console.log(
      tr('install.backupSelected', {
        name: restorePlan.descriptor.name,
        source: formatBackupSourceLabel(restorePlan.descriptor, tr),
      })
    );
  } else if (detectedBackupHintMsg) {
    console.log(detectedBackupHintMsg);
  }

  const gitStatus = checkGitEnvironment(targetDir);
  const hasGit = printGitNotice(gitStatus, lang);

  console.log(tr('install.step1Scan'));
  const resolvedTargets = await resolveInstallTargets(targetDir, { ...options, lang });
  if (resolvedTargets === null) {
    console.log(tr('install.cancelledCli'));
    return { success: false, cancelled: true };
  }
  const targetRuleFiles = resolvedTargets.ruleFiles;
  const resolvedAgents = resolvedTargets.agents;

  const { stats, storageProvider: finalStorage, markdownProjection: finalProjection } = executeInstallSteps(
    targetDir,
    targetRuleFiles,
    hasGit,
    force,
    false,
    {
      ...options,
      lang,
      agents: resolvedAgents,
      storageProvider,
      explicitStorage: Boolean(explicitStorage),
      restorePlan,
    }
  );

  console.log('\n=======================================================');
  console.log(tr('install.bannerComplete'));
  console.log('=======================================================\n');
  console.log(tr('install.nextStepsHeading'));
  buildNextStepsLines(targetDir, targetRuleFiles, hasGit, lang, finalStorage, finalProjection).forEach((line, idx) => {
    console.log(`  ${idx === 0 && targetDir !== process.cwd() ? '1.' : '-'} ${line}`);
  });
  console.log('=======================================================\n');

  return {
    success: true,
    lang,
    storageProvider: finalStorage,
    stats,
    gitAvailable: hasGit,
    agents: resolvedAgents,
    ruleFiles: targetRuleFiles,
    restoredFromBackup: restorePlan ? restorePlan.descriptor : null,
  };
}

/**
 * Non-destructively upgrades ACM-owned runtime scripts (scripts/acm/**) in an already
 * initialized v2 host project while preserving [KEEP] skippedExistingFiles and user data.
 */
function upgradeInstalledRuntime(targetDir = '.', options = {}) {
  const force = Boolean(options.force);
  const silent = Boolean(options.silent);
  const skipPackageJsonUpdate = Boolean(options.skipPackageJsonUpdate);
  const resolvedTarget = path.resolve(process.cwd(), targetDir);

  const isV2Initialized =
    fs.existsSync(path.join(resolvedTarget, '.agents', 'acm', 'ACM_GOVERNANCE.md')) ||
    fs.existsSync(path.join(resolvedTarget, '.agents', 'acm', 'meta.json'));

  const stats = {
    created: 0,
    overwritten: 0,
    skipped: 0,
    createdFiles: [],
    overwrittenFiles: [],
    skippedFiles: [],
    targetRoot: resolvedTarget,
  };

  const selfCheck = isSelfAcmRepository(resolvedTarget);
  if (selfCheck.isSelf) {
    const guardLang = resolveLanguage(resolvedTarget, normalizeLanguage(options.lang) || null);
    if (!silent) {
      console.error(t('install.selfRepoBlocked', { dir: resolvedTarget }, guardLang));
    }
    return {
      upgraded: false,
      skipped: true,
      blocked: true,
      reason: 'self_repository',
      selfRepoReason: selfCheck.reason,
      fromVersion: ACM_MANIFEST.version,
      toVersion: ACM_MANIFEST.version,
      stats,
    };
  }

  if (!isV2Initialized) {
    return {
      upgraded: false,
      skipped: true,
      reason: 'not_initialized',
      fromVersion: null,
      toVersion: ACM_MANIFEST.version,
      stats,
    };
  }

  const metaPath = getMetaPath(resolvedTarget);
  const readMetaPath = resolveMetaPath(resolvedTarget);
  let prevMeta = null;
  if (fs.existsSync(readMetaPath)) {
    try {
      prevMeta = JSON.parse(fs.readFileSync(readMetaPath, 'utf-8'));
    } catch (_) {
      prevMeta = null;
    }
  }

  const effectiveLang = resolveLanguage(
    resolvedTarget,
    normalizeLanguage(options.lang) || (prevMeta && prevMeta.language) || null
  );
  const tr = createTranslator(effectiveLang);
  const fromVersion = readInstalledAcmVersion(resolvedTarget, prevMeta);
  const toVersion = ACM_MANIFEST.version;

  const installedSet = new Set(
    Array.isArray(prevMeta && prevMeta.installedFiles)
      ? prevMeta.installedFiles.map(normPosix).filter(Boolean)
      : []
  );
  const skippedSet = new Set(
    Array.isArray(prevMeta && prevMeta.skippedExistingFiles)
      ? prevMeta.skippedExistingFiles.map(normPosix).filter(Boolean)
      : []
  );

  if (!silent) {
    console.log(
      tr('install.updateStart', {
        dir: resolvedTarget,
        from: fromVersion || 'unknown',
        to: toVersion,
      })
    );
  }

  for (const fileMeta of ACM_MANIFEST.files) {
    const relPosix = normPosix(fileMeta.path);
    const srcRel = fileMeta.src || fileMeta.path;
    const srcPath = path.resolve(ROOT_DIR, srcRel);
    const destPath = path.resolve(resolvedTarget, fileMeta.path);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`Missing ACM runtime script in package bundle: ${srcRel}`);
    }

    const relDest = path.relative(resolvedTarget, destPath);
    if (!force && skippedSet.has(relPosix)) {
      stats.skipped++;
      stats.skippedFiles.push(relPosix);
      if (!silent) {
        console.log(tr('install.copyKeep', { file: relDest }));
      }
      continue;
    }

    const exists = fs.existsSync(destPath);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.copyFileSync(srcPath, destPath);
    installedSet.add(relPosix);
    skippedSet.delete(relPosix);

    if (exists) {
      stats.overwritten++;
      stats.overwrittenFiles.push(relPosix);
      if (!silent) {
        console.log(tr('install.copyOverwrite', { file: relDest }));
      }
    } else {
      stats.created++;
      stats.createdFiles.push(relPosix);
      if (!silent) {
        console.log(tr('install.copyCreate', { file: relDest }));
      }
    }
  }

  const prevPackageScripts = Array.isArray(prevMeta && prevMeta.packageScripts)
    ? prevMeta.packageScripts
    : [];
  let mergedPackageScripts = [...prevPackageScripts];

  if (!skipPackageJsonUpdate) {
    const pkgResult = updateTargetPackageJson(resolvedTarget, silent, effectiveLang, {
      createIfMissing: false,
    });
    mergedPackageScripts = Array.from(
      new Set([...prevPackageScripts, ...(pkgResult.managedKeys || [])])
    );

    migrateLegacyV2Runtime(resolvedTarget, {
      installedSet,
      skippedSet,
      silent,
      lang: effectiveLang,
    });

    const ruleFiles = Array.isArray(prevMeta && prevMeta.ruleFiles) ? prevMeta.ruleFiles : [];
    const updateProfile = resolveRuleProfileFromProject(resolvedTarget, { lang: effectiveLang });
    syncComposedGovernanceDoc(resolvedTarget, {
      profile: updateProfile,
      force,
      skipIfProtected: skippedSet.has('.agents/acm/ACM_GOVERNANCE.md') && !force,
    });
    for (const relRule of ruleFiles) {
      const fullRulePath = path.resolve(resolvedTarget, relRule);
      if (!fs.existsSync(fullRulePath)) continue;
      const drift = checkRuleContentDrift(fullRulePath);
      if (drift.status === 'EXACT_MATCH') {
        injectRuleToFile(fullRulePath, {
          lang: effectiveLang,
          profile: updateProfile,
          mode: 'pointer',
        });
      }
    }
  } else if (hasLegacyV2PackageScripts(resolvedTarget)) {
    if (!silent) {
      console.log(tr('install.postinstallLegacyScriptsNotice'));
    }
  } else {
    migrateLegacyV2Runtime(resolvedTarget, {
      installedSet,
      skippedSet,
      silent,
      lang: effectiveLang,
    });
  }

  const nextMeta = {
    ...(prevMeta && isPlainObject(prevMeta) ? prevMeta : {}),
    schemaVersion: 2,
    version: toVersion,
    runtimeRoot: ACM_MANIFEST.runtime.targetDir,
    language: (prevMeta && prevMeta.language) || effectiveLang,
    agents:
      (prevMeta && Array.isArray(prevMeta.agents) && prevMeta.agents.length > 0
        ? prevMeta.agents
        : inferAgentsFromRuleFiles((prevMeta && prevMeta.ruleFiles) || [])),
    ruleMode: 'pointer',
    installedFiles: Array.from(installedSet),
    skippedExistingFiles: Array.from(skippedSet),
    packageScripts: mergedPackageScripts,
  };

  fs.mkdirSync(path.dirname(metaPath), { recursive: true });
  fs.writeFileSync(metaPath, JSON.stringify(nextMeta, null, 2) + '\n', 'utf-8');

  try {
    const { syncExistingIdePlugins } = require('./ide-plugin-sync.cjs');
    syncExistingIdePlugins({ rootDir: resolvedTarget, lang: effectiveLang, silent });
  } catch (_) {
    // Non-fatal: host runtime upgrade must succeed even if IDE plugin sync fails
  }

  if (!silent) {
    console.log(
      tr('install.updateDone', {
        created: stats.created,
        overwritten: stats.overwritten,
        skipped: stats.skipped,
        to: toVersion,
      })
    );
  }

  return {
    upgraded: true,
    skipped: false,
    fromVersion,
    toVersion,
    stats,
  };
}

/**
 * Runs automatic host initialization from npm postinstall unless guarded out.
 */
async function runPostInstall(env = process.env) {
  const skipEnv = String(env.ACM_SKIP_POSTINSTALL || '').toLowerCase();
  if (skipEnv === '1' || skipEnv === 'true') {
    return { skipped: true, reason: 'ACM_SKIP_POSTINSTALL enabled' };
  }

  const ciEnv = String(env.CI || '').toLowerCase();
  if (ciEnv === 'true' || ciEnv === '1' || String(env.GITHUB_ACTIONS || '').toLowerCase() === 'true') {
    return { skipped: true, reason: 'CI environment detected' };
  }

  if (env.npm_command === 'ci') {
    return { skipped: true, reason: 'npm ci clean install detected' };
  }

  if (env.npm_config_global === 'true') {
    return { skipped: true, reason: 'Global npm install detected' };
  }

  if (env.npm_command === 'exec' || env.npm_lifecycle_event === 'npx') {
    return { skipped: true, reason: 'npx/exec invocation detected (handled by CLI binary)' };
  }

  const initCwd = env.INIT_CWD;
  if (!initCwd) {
    return { skipped: true, reason: 'INIT_CWD not set' };
  }

  const resolvedInitCwd = path.resolve(initCwd);
  const resolvedRootDir = path.resolve(ROOT_DIR);

  if (resolvedInitCwd === resolvedRootDir) {
    return { skipped: true, reason: 'Self-repository root directory detected' };
  }

  if (isSelfAcmRepository(resolvedInitCwd).isSelf) {
    return { skipped: true, reason: 'Target package.json belongs to agent-context-memory' };
  }

  if (
    fs.existsSync(path.join(resolvedInitCwd, '.agents', 'acm', 'ACM_GOVERNANCE.md')) ||
    fs.existsSync(path.join(resolvedInitCwd, '.agents', 'acm', 'meta.json')) ||
    fs.existsSync(path.join(resolvedInitCwd, '.agents', 'MEMORY_GOVERNANCE.md'))
  ) {
    const isV2 =
      fs.existsSync(path.join(resolvedInitCwd, '.agents', 'acm', 'ACM_GOVERNANCE.md')) ||
      fs.existsSync(path.join(resolvedInitCwd, '.agents', 'acm', 'meta.json'));
    if (isV2) {
      const readMetaPath = resolveMetaPath(resolvedInitCwd);
      let prevMeta = null;
      if (fs.existsSync(readMetaPath)) {
        try {
          prevMeta = JSON.parse(fs.readFileSync(readMetaPath, 'utf-8'));
        } catch (_) {
          prevMeta = null;
        }
      }
      const installedVersion = readInstalledAcmVersion(resolvedInitCwd, prevMeta);
      const cmp = installedVersion ? compareSemver(ACM_MANIFEST.version, installedVersion) : null;
      if (cmp !== null && cmp > 0) {
        const upgradeLang = resolveLanguage(
          resolvedInitCwd,
          normalizeLanguage(env.ACM_LANG) || null
        );
        const tr = createTranslator(upgradeLang);
        try {
          console.log(
            tr('install.postinstallUpgradeStart', {
              from: installedVersion,
              to: ACM_MANIFEST.version,
            })
          );
          const result = upgradeInstalledRuntime(resolvedInitCwd, {
            force: false,
            silent: false,
            lang: upgradeLang,
            skipPackageJsonUpdate: true,
          });
          return {
            skipped: false,
            upgraded: true,
            fromVersion: installedVersion,
            toVersion: ACM_MANIFEST.version,
            result,
          };
        } catch (err) {
          console.warn(tr('install.postinstallWarn', { message: err.message }));
          return { skipped: true, reason: err.message, error: err };
        }
      }
    }
    return { skipped: true, reason: 'ACM is already initialized in target project' };
  }

  const postInstallLang = normalizeLanguage(env.ACM_LANG) || DEFAULT_LANGUAGE;
  const tr = createTranslator(postInstallLang);

  try {
    console.log(tr('install.postinstallStart'));
    const res = await install(resolvedInitCwd, {
      force: false,
      nonInteractive: true,
      skipPackageJsonUpdate: true,
      lang: postInstallLang,
    });
    return { skipped: false, result: res };
  } catch (err) {
    // Warn and exit cleanly so postinstall never breaks host npm install
    console.warn(tr('install.postinstallWarn', { message: err.message }));
    return { skipped: true, reason: err.message, error: err };
  }
}

function parseInstallCliArgs(args = []) {
  const positionals = [];
  let force = false;
  let nonInteractive = false;
  let ruleFile = null;
  let agent = null;
  let storage = null;
  let markdownProjection;
  let restoreBackup = null;
  let noRestoreBackup = false;
  let backupBranch = null;
  let backupRemote = null;

  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i] || '');
    if (arg === '--force' || arg === '-f') {
      force = true;
    } else if (arg === '--non-interactive') {
      nonInteractive = true;
    } else if (arg === '--no-restore-backup') {
      noRestoreBackup = true;
    } else if (arg.startsWith('--restore-backup=')) {
      const val = arg.slice('--restore-backup='.length);
      restoreBackup = val || true;
    } else if (arg === '--restore-backup') {
      const next = args[i + 1] ? String(args[i + 1]) : '';
      if (
        next &&
        !next.startsWith('-') &&
        (next === 'latest' ||
          next === 'local' ||
          next === 'git' ||
          next.startsWith('.acm-backup-') ||
          next.endsWith('.zip') ||
          next.endsWith('.tar.gz') ||
          next.endsWith('.tgz'))
      ) {
        restoreBackup = next;
        i += 1;
      } else {
        restoreBackup = true;
      }
    } else if (arg.startsWith('--backup-branch=')) {
      backupBranch = arg.slice('--backup-branch='.length);
    } else if (arg === '--backup-branch') {
      if (args[i + 1] && !String(args[i + 1]).startsWith('-')) {
        backupBranch = String(args[i + 1]);
        i += 1;
      } else {
        backupBranch = '';
      }
    } else if (arg.startsWith('--backup-remote=')) {
      backupRemote = arg.slice('--backup-remote='.length);
    } else if (arg === '--backup-remote') {
      if (args[i + 1] && !String(args[i + 1]).startsWith('-')) {
        backupRemote = String(args[i + 1]);
        i += 1;
      } else {
        backupRemote = '';
      }
    } else if (arg === '--markdown-projection') {
      markdownProjection = true;
    } else if (arg === '--no-markdown-projection') {
      markdownProjection = false;
    } else if (arg.startsWith('--rule-file=')) {
      ruleFile = arg.slice('--rule-file='.length);
    } else if (arg === '--rule-file' || arg === '-r') {
      if (args[i + 1] && !String(args[i + 1]).startsWith('-')) {
        ruleFile = String(args[i + 1]);
        i += 1;
      }
    } else if (arg.startsWith('--agent=')) {
      agent = arg.slice('--agent='.length);
    } else if (arg === '--agent' || arg === '-a') {
      if (args[i + 1] && !String(args[i + 1]).startsWith('-')) {
        agent = String(args[i + 1]);
        i += 1;
      } else {
        agent = '';
      }
    } else if (arg.startsWith('--storage=')) {
      storage = arg.slice('--storage='.length);
    } else if (arg === '--storage') {
      if (args[i + 1] && !String(args[i + 1]).startsWith('-')) {
        storage = String(args[i + 1]);
        i += 1;
      } else {
        storage = '';
      }
    } else if (arg.startsWith('--lang=') || arg.startsWith('-l=')) {
      // Parsed by parseLangFlag
    } else if (arg === '--lang' || arg === '-l') {
      if (args[i + 1] && !String(args[i + 1]).startsWith('-')) {
        i += 1;
      }
    } else if (!arg.startsWith('-')) {
      positionals.push(arg);
    }
  }

  return {
    force,
    nonInteractive,
    ruleFile,
    agent,
    storage,
    markdownProjection,
    restoreBackup,
    noRestoreBackup,
    backupBranch,
    backupRemote,
    targetArg: positionals[0] || '.',
  };
}

async function main() {
  const args = process.argv.slice(2);
  const { lang: parsedLang, invalid: invalidLang } = parseLangFlag(args);

  if (invalidLang !== null) {
    console.error(t('cli.unsupportedLang', { lang: invalidLang }, DEFAULT_LANGUAGE));
    process.exit(1);
  }

  if (args.includes('--help') || args.includes('-h')) {
    printUsage(parsedLang || DEFAULT_LANGUAGE);
    process.exit(0);
  }

  if (args.includes('--postinstall')) {
    await runPostInstall();
    process.exit(0);
  }

  const {
    force,
    nonInteractive,
    ruleFile,
    agent,
    storage,
    markdownProjection,
    restoreBackup,
    noRestoreBackup,
    backupBranch,
    backupRemote,
    targetArg,
  } = parseInstallCliArgs(args);

  try {
    const res = await install(targetArg, {
      force,
      ruleFile,
      agent,
      storage,
      markdownProjection,
      restoreBackup,
      noRestoreBackup,
      backupBranch,
      backupRemote,
      nonInteractive,
      lang: parsedLang,
    });
    if (res && res.reason === 'self_repository') {
      process.exit(1);
    }
  } catch (err) {
    console.error(t('cli.installException', {}, parsedLang || DEFAULT_LANGUAGE), err.message);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  LANGUAGE_OPTIONS,
  promptLanguage,
  normalizeStorageProvider,
  getStorageOptions,
  promptStorageProvider,
  discoverAllBackups,
  promptBackupRestore,
  compareSemver,
  readInstalledAcmVersion,
  upgradeInstalledRuntime,
  migrateLegacyV2Runtime,
  install,
  runPostInstall,
  syncHooksJson,
  updateGitIgnore,
  printUsage,
};
