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
  resolveStoragePath,
  resolveDbPath,
  isExternalDbPath,
} = require('./storage/config.cjs');
const { createMemoryStore } = require('./storage/memory-store.cjs');
const {
  findMatchingMirrors,
  loadMirrorSnapshot,
  syncToMirror,
  listAllMirrors,
} = require('./storage/shadow-mirror.cjs');
const { resolveExternalDbOption } = require('./storage/global-store.cjs');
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
  if (backup && backup.source === 'mirror') {
    return tr('install.backupSourceMirror');
  }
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
  const mirrorBackups = findMatchingMirrors(targetDir, {
    allowTemp: Boolean(options.allowTempMirror),
  });
  const gitBackups = discoverGitBackups(targetDir, {
    branch: backupBranch,
    remote: backupRemote,
    fetchRemote: Boolean(options.fetchRemote),
  });

  const combined = [...localBackups, ...mirrorBackups, ...gitBackups];
  combined.sort((a, b) => {
    const ta = parseBackupTimestamp(a.name) || a.mtimeMs || 0;
    const tb = parseBackupTimestamp(b.name) || b.mtimeMs || 0;
    if (tb !== ta) return tb - ta;
    if (a.source !== b.source) {
      if (a.source === 'local') return -1;
      if (b.source === 'local') return 1;
      if (a.source === 'mirror') return -1;
      if (b.source === 'mirror') return 1;
    }
    return String(b.name || '').localeCompare(String(a.name || ''));
  });
  return combined;
}

function loadBackupForRestore(targetDir, descriptor, lang = DEFAULT_LANGUAGE) {
  const tr = createTranslator(lang);
  try {
    if (descriptor && descriptor.source === 'mirror') {
      const loaded = loadMirrorSnapshot(descriptor.projectId, { env: process.env });
      const configSnapshot = loaded.snapshot && loaded.snapshot.configSnapshot ? loaded.snapshot.configSnapshot : null;
      return {
        descriptor,
        isMirror: true,
        mirrorSnapshot: loaded.snapshot,
        mirrorManifest: loaded.manifest,
        recoveredFromHistory: Boolean(loaded.recoveredFromHistory),
        inspected: {
          storageProvider:
            (configSnapshot && configSnapshot.storage && configSnapshot.storage.provider) ||
            (loaded.snapshot && loaded.snapshot.storageProvider) ||
            'sqlite',
          language:
            (configSnapshot && configSnapshot.language) ||
            (loaded.manifest && loaded.manifest.language) ||
            null,
          counts: loaded.counts,
          scrubbed: Boolean(loaded.snapshot && loaded.snapshot.scrubbed),
          fileCount: (loaded.counts && loaded.counts.total) || 0,
        },
      };
    }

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

  const specStrRaw = restoreSpec === true ? 'latest' : String(restoreSpec || '').trim();
  const lowerSpecRaw = specStrRaw.toLowerCase();

  if (lowerSpecRaw === 'mirror' || lowerSpecRaw.startsWith('mirror:')) {
    const explicitId = lowerSpecRaw.startsWith('mirror:') ? specStrRaw.slice('mirror:'.length).trim() : '';
    let matchedMirror = null;
    if (explicitId) {
      const allMirrors = listAllMirrors();
      const found = allMirrors.find((m) => m.projectId === explicitId);
      if (found) {
        matchedMirror = {
          ...found,
          source: 'mirror',
          name: `mirror:${found.projectId}`,
          format: 'mirror',
          createdAt: found.updatedAt,
          mtimeMs: found.updatedAt ? Date.parse(found.updatedAt) || 0 : 0,
        };
      } else {
        matchedMirror = {
          source: 'mirror',
          projectId: explicitId,
          name: `mirror:${explicitId}`,
          format: 'mirror',
          sizeBytes: 0,
          mtimeMs: 0,
        };
      }
    } else {
      const matched = findMatchingMirrors(targetDir, { allowTemp: true });
      matchedMirror = matched[0] || null;
    }
    if (!matchedMirror) {
      throw new Error(tr('install.backupNotFound', { spec: specStrRaw }));
    }
    return loadBackupForRestore(targetDir, matchedMirror, lang);
  }

  if (restoreSpec === true || lowerSpecRaw === 'latest') {
    const all = discoverAllBackups(targetDir, {
      backupBranch,
      backupRemote,
      fetchRemote: true,
      allowTempMirror: true,
    });
    if (all.length === 0) {
      throw new Error(
        tr('install.backupNotFound', { spec: restoreSpec === true ? 'latest' : String(restoreSpec) })
      );
    }
    return loadBackupForRestore(targetDir, all[0], lang);
  }

  const specStr = specStrRaw;
  const lowerSpec = lowerSpecRaw;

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
  const { selectedProducts, installSessionHooks } = require('./session-adapters.cjs');
  const sessionProducts = selectedProducts(targetDir, options);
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
  const resolvedExternalDbPath = options.externalDbInfo ? options.externalDbInfo.dbPath : null;
  const existedExternalDbBefore = Boolean(
    resolvedExternalDbPath && fs.existsSync(resolvedExternalDbPath)
  );
  const hasExplicitExternalDbOverride = Boolean(resolvedExternalDbPath);
  const desiredStorage = options.storageProvider || (isNodeSqliteAvailable() ? 'sqlite' : 'markdown');
  const configPath = resolveConfigPath(targetDir);
  const hasExistingConfig = fs.existsSync(configPath);
  const baseExisting = hasExistingConfig ? loadConfig(targetDir) : null;
  const preserveExistingConfig =
    hasExistingConfig &&
    !force &&
    !options.explicitStorage &&
    !hasExplicitExternalDbOverride &&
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

  let pkgResult = {
    addedCount: 0,
    migratedCount: 0,
    addedKeys: [],
    migratedKeys: [],
    managedKeys: [],
    skipped: true,
  };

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
    console.log(tr(options.gitInstalled ? 'install.gitignoreNonRepo' : 'install.gitignoreNoGit'));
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

  const restoredMirrorCfg =
    options.restorePlan &&
    options.restorePlan.isMirror &&
    options.restorePlan.mirrorSnapshot &&
    options.restorePlan.mirrorSnapshot.configSnapshot
      ? options.restorePlan.mirrorSnapshot.configSnapshot
      : null;

  const restoredCfg =
    restoreResult && restoreResult.restoredConfig
      ? restoreResult.restoredConfig
      : restoredMirrorCfg;
  const configBase = restoredCfg ? { ...restoredCfg, ...(baseExisting || {}) } : baseExisting;
  const effectiveProjectionSetting =
    typeof options.markdownProjection === 'boolean'
      ? options.markdownProjection
      : restoredCfg && restoredCfg.storage && typeof restoredCfg.storage.markdownProjection === 'boolean'
        ? restoredCfg.storage.markdownProjection
        : targetMarkdownProjection;

  const hasExplicitMirrorOverride =
    typeof options.mirror === 'boolean' || typeof options.scrub === 'boolean';
  const baseMirror = (configBase && configBase.mirror) || {};
  const nextMirror = {
    ...baseMirror,
    ...(typeof options.mirror === 'boolean' ? { enabled: options.mirror } : {}),
    ...(typeof options.scrub === 'boolean' ? { autoScrub: options.scrub } : {}),
  };

  let effectiveConfig;
  if (
    preserveExistingConfig &&
    !restoreResult &&
    !restoredMirrorCfg &&
    !hasExplicitMirrorOverride &&
    !hasExplicitExternalDbOverride
  ) {
    effectiveConfig = baseExisting;
  } else {
    effectiveConfig = saveConfig(targetDir, {
      ...(configBase || {}),
      language: lang,
      storage: {
        ...((configBase && configBase.storage) || {}),
        provider: targetStorage,
        dbPath:
          resolvedExternalDbPath ||
          (configBase && configBase.storage && configBase.storage.dbPath) ||
          '.agents/acm/local/memory.db',
        markdownProjection: effectiveProjectionSetting,
      },
      ...(hasExplicitMirrorOverride || (configBase && configBase.mirror) ? { mirror: nextMirror } : {}),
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
    bridgeFiles: options.bridgeFiles,
    dedupeFiles: options.dedupeFiles,
  });
  const createdBridgeFiles = (ruleResult.bridgeActions || [])
    .filter((action) => action.created)
    .map((action) => normPosix(action.relFile));
  const dedupedRuleFiles = new Set(
    (ruleResult.dedupeActions || []).map((action) => normPosix(action.relFile))
  );

  const effectiveStorage = (effectiveConfig.storage && effectiveConfig.storage.provider) || desiredStorage;
  const effectiveMarkdownProjection = Boolean(
    effectiveConfig.storage && effectiveConfig.storage.markdownProjection
  );
  let migratedCounts = { tasks: 0, completedTasks: 0, patterns: 0, adrs: 0 };
  let mirrorRestoreResult = null;
  if (options.restorePlan && options.restorePlan.isMirror && options.restorePlan.mirrorSnapshot) {
    const store = createMemoryStore(targetDir, {
      config: effectiveConfig,
      lang,
      skipProjection: true,
      skipMirror: true,
    });
    try {
      const importCounts = store.importSnapshot(options.restorePlan.mirrorSnapshot, 'replace', {
        lang,
        skipMirror: true,
      });
      if (effectiveStorage === 'sqlite' && effectiveMarkdownProjection) {
        projectTasksToMarkdown(targetDir, store, { lang });
      }
      mirrorRestoreResult = {
        projectId: options.restorePlan.descriptor.projectId,
        recoveredFromHistory: Boolean(options.restorePlan.recoveredFromHistory),
        scrubbed: Boolean(options.restorePlan.mirrorSnapshot.scrubbed),
        counts: importCounts,
        restoredCount:
          (importCounts.tasks || 0) + (importCounts.patterns || 0) + (importCounts.adrs || 0),
      };
      if (!silent) {
        console.log(
          tr('install.mirrorRestored', {
            projectId: mirrorRestoreResult.projectId,
            tasks: importCounts.tasks || 0,
            patterns: importCounts.patterns || 0,
            adrs: importCounts.adrs || 0,
          })
        );
      }
    } finally {
      store.close();
    }
  } else if (effectiveStorage === 'sqlite' && isNodeSqliteAvailable()) {
    const prevLocalDbPath =
      baseExisting && baseExisting.storage && baseExisting.storage.provider === 'sqlite'
        ? resolveDbPath(targetDir, baseExisting)
        : null;
    const store = createMemoryStore(targetDir, {
      config: effectiveConfig,
      lang,
      skipProjection: true,
      skipMirror: true,
    });
    try {
      const dbStats = store.getStats();
      if (
        resolvedExternalDbPath &&
        !existedExternalDbBefore &&
        prevLocalDbPath &&
        path.resolve(prevLocalDbPath) !== path.resolve(resolvedExternalDbPath) &&
        fs.existsSync(prevLocalDbPath)
      ) {
        const prevStore = createMemoryStore(targetDir, {
          config: baseExisting,
          lang,
          skipProjection: true,
          skipMirror: true,
        });
        let prevSnap;
        try {
          prevSnap = prevStore.exportSnapshot({ includeDeleted: true });
        } finally {
          prevStore.close();
        }
        store.importSnapshot(prevSnap, 'merge');
      } else if (
        dbStats.tasks.total === 0 &&
        dbStats.patterns.total === 0 &&
        dbStats.adrs.total === 0
      ) {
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
      if (resolvedExternalDbPath && !silent) {
        if (existedExternalDbBefore) {
          console.log(tr('install.externalDbReconnected', { path: resolvedExternalDbPath }));
        } else {
          console.log(tr('install.externalDbConfigured', { path: resolvedExternalDbPath }));
        }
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

    const mergedRuleFiles = Array.from(new Set([...existingRuleFiles, ...targetRuleFiles])).filter(
      (rel) => !dedupedRuleFiles.has(normPosix(rel))
    );
    const existingBridgeFiles = Array.isArray(prevMeta && prevMeta.bridgeFiles) ? prevMeta.bridgeFiles : [];
    const mergedBridgeFiles = Array.from(new Set([...existingBridgeFiles, ...createdBridgeFiles]));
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

    const sessionHooks = { ...prevMeta?.sessionHooks };
    if (effectiveStorage === 'sqlite') {
      stats.sessionHooks = installSessionHooks(targetDir, sessionProducts, sessionHooks);
    }
    fs.mkdirSync(path.dirname(metaPath), { recursive: true });
    fs.writeFileSync(
      metaPath,
      JSON.stringify(
        {
          schemaVersion: ACM_MANIFEST.schemaVersion,
          version: ACM_MANIFEST.version,
          runtimeMode: 'global',
          runtimeRoot: null,
          language: lang,
          ...(govSyncResult && (govSyncResult.body === 'UPDATED' || govSyncResult.body === 'UNCHANGED')
            ? { governanceBodyHash: govSyncResult.bodyHash }
            : {}),
          storageProvider: effectiveStorage,
          sessionHooks,
          agents: mergedAgents,
          ruleMode: 'pointer',
          ruleFiles: mergedRuleFiles,
          ...(mergedBridgeFiles.length > 0 ? { bridgeFiles: mergedBridgeFiles } : {}),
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
          ...(options.restorePlan && !options.restorePlan.isMirror
            ? {
                restoredFromBackup: {
                  source: options.restorePlan.descriptor.source,
                  name: options.restorePlan.descriptor.name,
                  format: options.restorePlan.descriptor.format,
                  restoredCount: restoreResult ? restoreResult.restoredCount : 0,
                },
              }
            : {}),
          ...(mirrorRestoreResult
            ? {
                restoredFromMirror: {
                  projectId: mirrorRestoreResult.projectId,
                  recoveredFromHistory: mirrorRestoreResult.recoveredFromHistory,
                  scrubbed: mirrorRestoreResult.scrubbed,
                  counts: mirrorRestoreResult.counts,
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

  // 미러 기능이 활성화된 경우 초기 스냅샷 시딩(빈 덮어쓰기 보호 적용)
  if (effectiveConfig && effectiveConfig.mirror && effectiveConfig.mirror.enabled !== false) {
    try {
      const seedStore = createMemoryStore(targetDir, {
        config: effectiveConfig,
        lang,
        skipProjection: true,
        skipMirror: true,
      });
      try {
        syncToMirror(targetDir, seedStore, {
          config: effectiveConfig,
          lang,
          allowEmptyOverwrite: false,
          force: Boolean(mirrorRestoreResult),
        });
      } finally {
        seedStore.close();
      }
    } catch (_) {}
  }

  return {
    stats,
    hooksResult,
    govSyncResult,
    ruleResult,
    pkgResult,
    gitignoreResult,
    storageProvider: effectiveStorage,
    dbPath: effectiveConfig && effectiveConfig.storage ? effectiveConfig.storage.dbPath : null,
    isExternalDb: Boolean(
      effectiveConfig &&
        effectiveConfig.storage &&
        effectiveConfig.storage.provider === 'sqlite' &&
        isExternalDbPath(targetDir, effectiveConfig.storage.dbPath)
    ),
    existedExternalDbBefore,
    markdownProjection: effectiveMarkdownProjection,
    migratedCounts,
    restoreResult,
    mirrorRestoreResult,
  };
}

function codexNoticeFor(targetDir, sessionHooks, tr) {
  if (!sessionHooks) return null;
  const { codexApprovalNotice } = require('./session-adapters.cjs');
  return codexApprovalNotice(targetDir, tr, { changed: sessionHooks.changed.includes('.codex/hooks.json') });
}

function buildNextStepsLines(
  targetDir,
  targetRuleFiles,
  hasGit,
  lang = DEFAULT_LANGUAGE,
  storageProvider = 'sqlite',
  markdownProjection = false,
  sessionHooks = null,
  gitInstalled = false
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
    lines.push(tr(gitInstalled ? 'install.nextNonRepoNote' : 'install.nextNoGitNote'));
  }
  const codexNotice = codexNoticeFor(targetDir, sessionHooks, tr);
  if (codexNotice) lines.push(codexNotice);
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
  const clack = isInteractive && options.useClack !== false ? await loadClack() : null;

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

  const hasExternalDb =
    options.externalDb !== undefined &&
    options.externalDb !== null &&
    options.externalDb !== false;
  if (hasExternalDb) {
    const errLang = normalizeLanguage(options.lang) || resolveLanguage(targetDir);
    if (explicitStorage === 'markdown' || storageProvider === 'markdown') {
      throw new Error(t('install.externalDbMarkdownConflict', {}, errLang));
    }
    if (!isNodeSqliteAvailable()) {
      throw new Error(t('storage.sqliteRequired', { version: process.version }, errLang));
    }
    if (!explicitStorage) {
      explicitStorage = 'sqlite';
    }
    storageProvider = 'sqlite';
  }
  const existingCfgForExt = fs.existsSync(resolveConfigPath(targetDir))
    ? loadConfig(targetDir)
    : null;
  const externalDbInfo = hasExternalDb
    ? resolveExternalDbOption(targetDir, options.externalDb, {
        config: existingCfgForExt,
        cwd: process.cwd(),
      })
    : null;

  let restorePlan = null;
  let mirrorOption = options.mirror;
  let scrubOption = options.scrub;
  const effectiveRestoreSpec =
    options.restoreBackup ||
    (options.restoreMirror === true
      ? 'mirror'
      : typeof options.restoreMirror === 'string' && options.restoreMirror.trim()
        ? `mirror:${options.restoreMirror.trim()}`
        : null);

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

    if (effectiveRestoreSpec && !options.noRestoreBackup) {
      restorePlan = resolveRestoreSelection(targetDir, effectiveRestoreSpec, {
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
        allowTempMirror: Boolean(process.env.ACM_HOME),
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

    if (
      typeof mirrorOption !== 'boolean' &&
      typeof scrubOption !== 'boolean' &&
      !isAlreadyInstalled &&
      !(restorePlan && restorePlan.isMirror)
    ) {
      const pickedMirror = await promptMirrorPolicy({ ...options, ...ioOpts, lang, useClack: true });
      if (pickedMirror === null) {
        clack.cancel(tr('install.cancelled'), ioOpts);
        return { success: false, cancelled: true };
      }
      mirrorOption = pickedMirror.enabled;
      scrubOption = pickedMirror.autoScrub;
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
      clack.log.warn(tr(gitStatus.denied ? 'install.gitDenied' : 'install.gitMissing'), ioOpts);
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
    } else if (resolvedTargets.source === 'detected-runtime' || resolvedTargets.source === 'detected-union') {
      clack.log.success(
        tr(
          resolvedTargets.source === 'detected-runtime'
            ? 'install.detectedRuntimeAgent'
            : 'install.detectedUnionAgents',
          {
            agents: resolvedAgents.join(', '),
            files: targetRuleFiles.join(', '),
          }
        ),
        ioOpts
      );
    }
    if (Array.isArray(resolvedTargets.bridgeFiles) && resolvedTargets.bridgeFiles.length > 0) {
      clack.log.info(
        tr('install.bridgeFilesPlanned', { files: resolvedTargets.bridgeFiles.join(', ') }),
        ioOpts
      );
    }

    const spin = clack.spinner(ioOpts);
    spin.start(tr('install.spinnerStart'));
    const {
      stats,
      pkgResult,
      storageProvider: finalStorage,
      dbPath: finalDbPath,
      isExternalDb: finalIsExternalDb,
      existedExternalDbBefore: finalExistedExtDb,
      markdownProjection: finalProjection,
      migratedCounts,
      restoreResult,
      mirrorRestoreResult,
    } = executeInstallSteps(targetDir, targetRuleFiles, hasGit, force, true, {
      ...options,
      gitInstalled: gitStatus.available,
      mirror: mirrorOption,
      scrub: scrubOption,
      lang,
      agents: resolvedAgents,
      selectionSource: resolvedTargets.source,
      bridgeFiles: resolvedTargets.bridgeFiles,
      dedupeFiles: resolvedTargets.dedupeFiles,
      storageProvider,
      explicitStorage: Boolean(explicitStorage),
      externalDbInfo,
      restorePlan,
    });
    spin.stop(tr('install.spinnerStop'));

    if (externalDbInfo) {
      clack.log.info(
        tr(
          finalExistedExtDb ? 'install.externalDbReconnected' : 'install.externalDbConfigured',
          { path: externalDbInfo.dbPath }
        ),
        ioOpts
      );
    }

    const migratedTotal =
      migratedCounts.tasks +
      migratedCounts.completedTasks +
      migratedCounts.patterns +
      migratedCounts.adrs;
    if (migratedTotal > 0) {
      clack.log.info(tr('install.storageMigrated', migratedCounts).trim(), ioOpts);
    }

    const restoreSummaryLine =
      restorePlan && mirrorRestoreResult
        ? `\n${tr('install.summaryMirrorRestored', {
            projectId: mirrorRestoreResult.projectId,
            tasks: mirrorRestoreResult.counts.tasks || 0,
            patterns: mirrorRestoreResult.counts.patterns || 0,
            adrs: mirrorRestoreResult.counts.adrs || 0,
          })}`
        : restorePlan && restoreResult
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
      buildNextStepsLines(targetDir, targetRuleFiles, hasGit, lang, finalStorage, finalProjection, stats.sessionHooks, gitStatus.available).join('\n'),
      tr('install.nextStepsTitle'),
      ioOpts
    );
    clack.outro(tr('install.outro'), ioOpts);

    return {
      success: true,
      lang,
      storageProvider: finalStorage,
      dbPath: finalDbPath,
      isExternalDb: finalIsExternalDb,
      stats,
      gitAvailable: hasGit,
      agents: resolvedAgents,
      ruleFiles: targetRuleFiles,
      restoredFromBackup: restorePlan ? restorePlan.descriptor : null,
      mirrorRestored: mirrorRestoreResult || null,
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
  if (effectiveRestoreSpec && !options.noRestoreBackup) {
    restorePlan = resolveRestoreSelection(targetDir, effectiveRestoreSpec, {
      lang,
      backupBranch,
      backupRemote,
    });
  } else if (isInteractive && !options.noRestoreBackup && !isAlreadyInstalled) {
    const detectedBackups = discoverAllBackups(targetDir, {
      backupBranch,
      backupRemote,
      fetchRemote: true,
      allowTempMirror: Boolean(process.env.ACM_HOME),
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
      allowTempMirror: Boolean(process.env.ACM_HOME),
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

  if (
    isInteractive &&
    typeof mirrorOption !== 'boolean' &&
    typeof scrubOption !== 'boolean' &&
    !isAlreadyInstalled &&
    !(restorePlan && restorePlan.isMirror)
  ) {
    const pickedMirror = await promptMirrorPolicy({ ...options, lang, useClack: false });
    if (pickedMirror === null) {
      return { success: false, cancelled: true };
    }
    mirrorOption = pickedMirror.enabled;
    scrubOption = pickedMirror.autoScrub;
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

  const {
    stats,
    storageProvider: finalStorage,
    dbPath: finalDbPath,
    isExternalDb: finalIsExternalDb,
    markdownProjection: finalProjection,
    mirrorRestoreResult,
  } = executeInstallSteps(
    targetDir,
    targetRuleFiles,
    hasGit,
    force,
    false,
    {
      ...options,
      gitInstalled: gitStatus.available,
      mirror: mirrorOption,
      scrub: scrubOption,
      lang,
      agents: resolvedAgents,
      selectionSource: resolvedTargets.source,
      bridgeFiles: resolvedTargets.bridgeFiles,
      dedupeFiles: resolvedTargets.dedupeFiles,
      storageProvider,
      explicitStorage: Boolean(explicitStorage),
      externalDbInfo,
      restorePlan,
    }
  );

  console.log('\n=======================================================');
  console.log(tr('install.bannerComplete'));
  console.log('=======================================================\n');
  console.log(tr('install.nextStepsHeading'));
  buildNextStepsLines(targetDir, targetRuleFiles, hasGit, lang, finalStorage, finalProjection, stats.sessionHooks, gitStatus.available).forEach((line, idx) => {
    console.log(`  ${idx === 0 && targetDir !== process.cwd() ? '1.' : '-'} ${line}`);
  });
  console.log('=======================================================\n');

  return {
    success: true,
    lang,
    storageProvider: finalStorage,
    dbPath: finalDbPath,
    isExternalDb: finalIsExternalDb,
    stats,
    gitAvailable: hasGit,
    agents: resolvedAgents,
    ruleFiles: targetRuleFiles,
    restoredFromBackup: restorePlan ? restorePlan.descriptor : null,
    mirrorRestored: mirrorRestoreResult || null,
  };
}

function getMirrorPolicyOptions(lang = DEFAULT_LANGUAGE) {
  return [
    {
      value: 'enabled_raw',
      label: t('install.mirrorOptionRawLabel', {}, lang),
      hint: t('install.mirrorOptionRawHint', {}, lang),
    },
    {
      value: 'enabled_scrub',
      label: t('install.mirrorOptionScrubLabel', {}, lang),
      hint: t('install.mirrorOptionScrubHint', {}, lang),
    },
    {
      value: 'disabled',
      label: t('install.mirrorOptionDisabledLabel', {}, lang),
      hint: t('install.mirrorOptionDisabledHint', {}, lang),
    },
  ];
}

function mapMirrorPolicyChoice(choice) {
  if (choice === 'enabled_scrub') {
    return { enabled: true, autoScrub: true };
  }
  if (choice === 'disabled') {
    return { enabled: false, autoScrub: false };
  }
  return { enabled: true, autoScrub: false };
}

function promptMirrorPolicyFallback(options = {}) {
  const lang = options.lang || DEFAULT_LANGUAGE;
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: options.input || process.stdin,
      output: options.output || process.stdout,
    });
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      rl.close();
      resolve(val);
    };
    rl.on('SIGINT', () => finish(null));
    rl.on('close', () => finish(null));
    rl.question(t('install.mirrorPromptFallback', {}, lang), (answer) => {
      const trimmed = String(answer || '').trim();
      if (!trimmed || trimmed === '1') return finish(mapMirrorPolicyChoice('enabled_raw'));
      if (trimmed === '2') return finish(mapMirrorPolicyChoice('enabled_scrub'));
      if (trimmed === '3') return finish(mapMirrorPolicyChoice('disabled'));
      finish(mapMirrorPolicyChoice('enabled_raw'));
    });
  });
}

async function promptMirrorPolicy(options = {}) {
  const lang = options.lang || DEFAULT_LANGUAGE;
  const clack = options.useClack === false ? null : await loadClack();
  if (!clack) {
    return promptMirrorPolicyFallback(options);
  }
  const ioOpts = {};
  if (options.input) ioOpts.input = options.input;
  if (options.output) ioOpts.output = options.output;

  const selected = await clack.select({
    message: t('install.mirrorPromptMessage', {}, lang),
    options: getMirrorPolicyOptions(lang),
    initialValue: 'enabled_raw',
    ...ioOpts,
  });
  if (clack.isCancel(selected)) {
    return null;
  }
  return mapMirrorPolicyChoice(selected);
}

function promptUpdateCleanupConfirmFallback(options = {}) {
  const lang = options.lang || DEFAULT_LANGUAGE;
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: options.input || process.stdin,
      output: options.output || process.stdout,
    });
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      rl.close();
      resolve(val);
    };
    rl.on('SIGINT', () => finish(null));
    rl.on('close', () => finish(null));
    rl.question(t('install.updateCleanupConfirmFallback', {}, lang), (answer) => {
      const trimmed = String(answer || '').trim().toLowerCase();
      if (!trimmed || trimmed === 'y' || trimmed === 'yes') return finish(true);
      if (trimmed === 'n' || trimmed === 'no') return finish(false);
      finish(true);
    });
  });
}

async function promptUpdateCleanupConfirm(options = {}) {
  const lang = options.lang || DEFAULT_LANGUAGE;
  const clack = options.useClack === false ? null : await loadClack();
  if (!clack) {
    return promptUpdateCleanupConfirmFallback(options);
  }
  const ioOpts = {};
  if (options.input) ioOpts.input = options.input;
  if (options.output) ioOpts.output = options.output;

  const confirmed = await clack.confirm({
    message: t('install.updateCleanupConfirmMessage', {}, lang),
    initialValue: true,
    ...ioOpts,
  });
  if (clack.isCancel(confirmed)) {
    return null;
  }
  return Boolean(confirmed);
}

function collectFilesRecursive(dirPath, rootDir) {
  const out = [];
  if (!fs.existsSync(dirPath)) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(full, rootDir));
    } else if (entry.isFile()) {
      out.push(toPosixRel(rootDir, full));
    }
  }
  return out;
}

function hasLocalRuntimeMcpArg(serverObj) {
  if (!isPlainObject(serverObj)) return false;
  const args = Array.isArray(serverObj.args) ? serverObj.args : [];
  const cmd = typeof serverObj.command === 'string' ? serverObj.command : '';
  const combined = [cmd, ...args.map((a) => String(a || ''))].join(' ').replace(/\\/g, '/');
  return (
    combined.includes('.agents/acm/runtime/mcp-server.cjs') ||
    combined.includes('scripts/acm/mcp-server.cjs') ||
    combined.includes('scripts/mcp-server.cjs')
  );
}

function inspectLegacyCleanupPlan(resolvedTarget, installedSet, skippedSet, isV1Only) {
  const runtimeDirFiles = collectFilesRecursive(
    path.join(resolvedTarget, '.agents', 'acm', 'runtime'),
    resolvedTarget
  );
  const legacyRuntimeCandidates = Array.from(
    new Set([
      ...runtimeDirFiles,
      ...((ACM_MANIFEST.legacy && ACM_MANIFEST.legacy.runtimeScriptFiles) || []).map(normPosix),
      ...Array.from(installedSet).filter((r) => normPosix(r).startsWith('.agents/acm/runtime/')),
    ])
  );

  const legacyV2Candidates = Array.from(
    new Set([
      ...((ACM_MANIFEST.legacy && ACM_MANIFEST.legacy.v2ScriptFiles) || []).map(normPosix),
      ...Array.from(installedSet).filter((r) => normPosix(r).startsWith('scripts/acm/')),
    ])
  );

  const hasV1ScriptManifest = fs.existsSync(path.join(resolvedTarget, 'scripts', 'acm-manifest.cjs'));
  const legacyV1ScriptCandidates = hasV1ScriptManifest
    ? ((ACM_MANIFEST.legacy && ACM_MANIFEST.legacy.scriptFiles) || []).map(normPosix)
    : Array.from(installedSet).filter(
        (r) => normPosix(r).startsWith('scripts/') && !normPosix(r).startsWith('scripts/acm/')
      );

  const allRuntimeCandidates = Array.from(
    new Set([...legacyRuntimeCandidates, ...legacyV2Candidates, ...legacyV1ScriptCandidates])
  );

  const runtimeFilesToDelete = allRuntimeCandidates.filter((rel) => {
    if (!rel || skippedSet.has(rel)) return false;
    const full = path.resolve(resolvedTarget, rel);
    return fs.existsSync(full) && fs.statSync(full).isFile();
  });

  const legacyPkgKeys = [];
  const pkgPath = path.join(resolvedTarget, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      if (pkg && isPlainObject(pkg.scripts)) {
        const legacyRuntimeScripts = (ACM_MANIFEST.legacy && ACM_MANIFEST.legacy.runtimeScripts) || {};
        const legacyV2Scripts = (ACM_MANIFEST.legacy && ACM_MANIFEST.legacy.v2Scripts) || {};
        const legacyV1Scripts = (ACM_MANIFEST.legacy && ACM_MANIFEST.legacy.scripts) || {};
        const allKnown = new Set([
          ...Object.keys(legacyRuntimeScripts),
          ...Object.keys(legacyV2Scripts),
          ...Object.keys(legacyV1Scripts),
        ]);
        for (const key of allKnown) {
          if (!pkg.scripts[key]) continue;
          const cur = String(pkg.scripts[key]).trim();
          const matchRuntime =
            Boolean(legacyRuntimeScripts[key]) && cur === String(legacyRuntimeScripts[key]).trim();
          const matchV2 = Boolean(legacyV2Scripts[key]) && cur === String(legacyV2Scripts[key]).trim();
          const matchV1 = Boolean(legacyV1Scripts[key]) && cur === String(legacyV1Scripts[key]).trim();
          if (matchRuntime || matchV2 || matchV1) {
            legacyPkgKeys.push(key);
          }
        }
      }
    } catch (_) {}
  }

  const localMcpFiles = [];
  const mcpChecks = [
    { rel: '.vscode/mcp.json', key: 'servers', vscode: true },
    { rel: '.mcp.json', key: 'mcpServers', vscode: false },
    { rel: '.cursor/mcp.json', key: 'mcpServers', vscode: false },
  ];
  for (const item of mcpChecks) {
    const full = path.join(resolvedTarget, item.rel);
    if (!fs.existsSync(full)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf-8'));
      const container = parsed && isPlainObject(parsed[item.key]) ? parsed[item.key] : null;
      if (container && hasLocalRuntimeMcpArg(container['agent-context-memory'])) {
        localMcpFiles.push(item);
      }
    } catch (_) {}
  }

  const hooksRel = '.agents/hooks.json';
  const hooksFull = path.join(resolvedTarget, hooksRel);
  let hasLegacyHooks = false;
  if (fs.existsSync(hooksFull)) {
    try {
      const rawHooks = fs.readFileSync(hooksFull, 'utf-8');
      const parsedHooks = JSON.parse(rawHooks);
      if (isPlainObject(parsedHooks)) {
        for (const hk of ['acm-token-monitor', 'context-monitor']) {
          if (parsedHooks[hk]) {
            const serialized = JSON.stringify(parsedHooks[hk]).replace(/\\/g, '/');
            if (
              serialized.includes('.agents/acm/runtime/') ||
              serialized.includes('scripts/acm/') ||
              serialized.includes('.agents/scripts/token-monitor.cjs')
            ) {
              hasLegacyHooks = true;
            }
          }
        }
      }
    } catch (_) {}
  }

  const hasV1Layout =
    Boolean(isV1Only) ||
    fs.existsSync(path.join(resolvedTarget, '.agents', 'MEMORY_GOVERNANCE.md')) ||
    fs.existsSync(path.join(resolvedTarget, '.agents', 'task')) ||
    fs.existsSync(path.join(resolvedTarget, '.agents', 'memory'));

  const mcpAndHookNames = [
    ...localMcpFiles.map((m) => m.rel),
    ...(hasLegacyHooks ? [hooksRel] : []),
  ];

  const totalItems =
    runtimeFilesToDelete.length +
    legacyPkgKeys.length +
    mcpAndHookNames.length +
    (hasV1Layout ? 1 : 0);

  return {
    allRuntimeCandidates,
    runtimeFilesToDelete,
    legacyPkgKeys,
    localMcpFiles,
    hasLegacyHooks,
    mcpAndHookNames,
    hasV1Layout,
    totalItems,
  };
}

function formatMigrationStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours()
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function promoteV1LayoutToAcm(resolvedTarget, skippedSet, tr, silent) {
  let promoted = false;
  const dirPairs = [
    ['.agents/task', '.agents/acm/task'],
    ['.agents/memory', '.agents/acm/memory'],
    ['.agents/local', '.agents/acm/local'],
  ];
  for (const [srcRel, dstRel] of dirPairs) {
    const srcDir = path.join(resolvedTarget, srcRel);
    if (!fs.existsSync(srcDir)) continue;
    const files = collectFilesRecursive(srcDir, srcDir);
    for (const relInside of files) {
      const srcFull = path.join(srcDir, relInside);
      const dstFull = path.join(resolvedTarget, dstRel, relInside);
      if (!fs.existsSync(dstFull)) {
        fs.mkdirSync(path.dirname(dstFull), { recursive: true });
        fs.copyFileSync(srcFull, dstFull);
        promoted = true;
      }
      const rootRel = toPosixRel(resolvedTarget, srcFull);
      if (!skippedSet.has(rootRel)) {
        try {
          fs.unlinkSync(srcFull);
        } catch (_) {}
      }
    }
    const walkDirs = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walkDirs(path.join(dir, e.name));
      }
      try {
        if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
      } catch (_) {}
    };
    walkDirs(srcDir);
  }

  for (const legacyRel of ((ACM_MANIFEST.legacy && ACM_MANIFEST.legacy.files) || []).map(normPosix)) {
    if (skippedSet.has(legacyRel)) continue;
    const full = path.join(resolvedTarget, legacyRel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      try {
        fs.unlinkSync(full);
        promoted = true;
      } catch (_) {}
    }
  }

  if (promoted && !silent) {
    console.log(tr('install.v1Promoted'));
  }
  return promoted;
}

/**
 * Non-destructively migrates and updates an ACM-initialized host project (v1, early v2, or v2.1)
 * to the lightweight global-engine architecture with conditional minimal interactive prompts.
 */
async function upgradeInstalledRuntime(targetDir = '.', options = {}) {
  const force = Boolean(options.force);
  const silent = Boolean(options.silent);
  const skipPackageJsonUpdate = Boolean(options.skipPackageJsonUpdate);
  const resolvedTarget = path.resolve(process.cwd(), targetDir);

  const isV2Initialized =
    fs.existsSync(path.join(resolvedTarget, '.agents', 'acm', 'ACM_GOVERNANCE.md')) ||
    fs.existsSync(path.join(resolvedTarget, '.agents', 'acm', 'meta.json')) ||
    fs.existsSync(path.join(resolvedTarget, '.agents', 'acm', 'config.json'));

  const isV1Initialized =
    fs.existsSync(path.join(resolvedTarget, '.agents', 'MEMORY_GOVERNANCE.md')) ||
    fs.existsSync(path.join(resolvedTarget, '.agents', 'task', 'task.md')) ||
    fs.existsSync(path.join(resolvedTarget, '.agents', '.acm-meta.json'));

  const stats = {
    created: 0,
    overwritten: 0,
    skipped: 0,
    removedRuntime: 0,
    removedScripts: 0,
    migratedMcpConfigs: 0,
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

  if (!isV2Initialized && !isV1Initialized) {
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

  // Language precedence for persisted state: explicit --lang > config.json (canonical) > meta.json (mirror).
  // meta.json must never revert a language changed via `acm config set language`.
  const explicitUpdateLang = normalizeLanguage(options.lang) || null;
  let storedConfigLang = null;
  try {
    const earlyCfgPath = resolveConfigPath(resolvedTarget);
    if (fs.existsSync(earlyCfgPath)) {
      const earlyRaw = JSON.parse(fs.readFileSync(earlyCfgPath, 'utf-8'));
      storedConfigLang = normalizeLanguage(earlyRaw && earlyRaw.language) || null;
    }
  } catch (_) {
    storedConfigLang = null;
  }
  const effectiveLang = resolveLanguage(
    resolvedTarget,
    explicitUpdateLang ||
      storedConfigLang ||
      (prevMeta && normalizeLanguage(prevMeta.language)) ||
      null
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

  const resolvedCfgPath = resolveConfigPath(resolvedTarget);
  const hasExistingConfig = fs.existsSync(resolvedCfgPath);
  let rawParsedConfig = null;
  if (hasExistingConfig) {
    try {
      rawParsedConfig = JSON.parse(fs.readFileSync(resolvedCfgPath, 'utf-8'));
    } catch (_) {
      rawParsedConfig = null;
    }
  }
  const hasExplicitMirrorKey = Boolean(rawParsedConfig && isPlainObject(rawParsedConfig.mirror));
  const baseLoadedConfig = hasExistingConfig ? loadConfig(resolvedTarget) : null;

  const isV1Only = !isV2Initialized && isV1Initialized;
  const plan = inspectLegacyCleanupPlan(resolvedTarget, installedSet, skippedSet, isV1Only);
  const isInteractive = !silent && !force && isInteractiveTerminal(options);

  let chosenStorage =
    (options.storage && normalizeStorageProvider(options.storage)) ||
    (baseLoadedConfig && baseLoadedConfig.storage && baseLoadedConfig.storage.provider) ||
    (isV1Only ? (isNodeSqliteAvailable() ? null : 'markdown') : isNodeSqliteAvailable() ? 'sqlite' : 'markdown');

  const hasExternalDbOpt =
    options.externalDb !== undefined &&
    options.externalDb !== null &&
    options.externalDb !== false;
  if (hasExternalDbOpt) {
    if (chosenStorage === 'markdown') {
      throw new Error(tr('install.externalDbMarkdownConflict'));
    }
    if (!isNodeSqliteAvailable()) {
      throw new Error(tr('storage.sqliteRequired', { version: process.version }));
    }
    chosenStorage = 'sqlite';
  }
  const externalDbInfo = hasExternalDbOpt
    ? resolveExternalDbOption(resolvedTarget, options.externalDb, {
        config: baseLoadedConfig,
        cwd: process.cwd(),
      })
    : null;

  if (!chosenStorage) {
    if (isInteractive) {
      const pickedStorage = await promptStorageProvider({ ...options, lang: effectiveLang });
      if (!pickedStorage) {
        if (!silent) console.log(tr('install.updateCancelled'));
        return { upgraded: false, cancelled: true, skipped: true, fromVersion, toVersion, stats };
      }
      chosenStorage = pickedStorage;
    } else {
      chosenStorage = isNodeSqliteAvailable() ? 'sqlite' : 'markdown';
    }
  }

  let mirrorDecision = null;
  if (typeof options.mirror === 'boolean' || typeof options.scrub === 'boolean') {
    const curMirror = (baseLoadedConfig && baseLoadedConfig.mirror) || {};
    mirrorDecision = {
      enabled: typeof options.mirror === 'boolean' ? options.mirror : curMirror.enabled !== false,
      autoScrub: typeof options.scrub === 'boolean' ? options.scrub : Boolean(curMirror.autoScrub),
    };
  } else if (!hasExplicitMirrorKey) {
    if (isInteractive) {
      const pickedMirror = await promptMirrorPolicy({ ...options, lang: effectiveLang });
      if (!pickedMirror) {
        if (!silent) console.log(tr('install.updateCancelled'));
        return { upgraded: false, cancelled: true, skipped: true, fromVersion, toVersion, stats };
      }
      mirrorDecision = pickedMirror;
    } else {
      mirrorDecision = { enabled: true, autoScrub: false };
    }
  }

  if (plan.totalItems > 0 && isInteractive) {
    console.log(tr('install.updateCleanupPreviewHeader'));
    if (plan.hasV1Layout) {
      console.log(tr('install.updateCleanupPreviewV1'));
    }
    if (plan.runtimeFilesToDelete.length > 0) {
      console.log(tr('install.updateCleanupPreviewRuntime', { count: plan.runtimeFilesToDelete.length }));
    }
    if (!skipPackageJsonUpdate && plan.legacyPkgKeys.length > 0) {
      console.log(tr('install.updateCleanupPreviewPkg', { keys: plan.legacyPkgKeys.join(', ') }));
    }
    if (plan.mcpAndHookNames.length > 0) {
      console.log(tr('install.updateCleanupPreviewMcp', { files: plan.mcpAndHookNames.join(', ') }));
    }
    const confirmed = await promptUpdateCleanupConfirm({ ...options, lang: effectiveLang });
    if (!confirmed) {
      console.log(tr('install.updateCancelled'));
      return { upgraded: false, cancelled: true, skipped: true, fromVersion, toVersion, stats };
    }
  }

  if (!silent) {
    console.log(
      tr('install.updateStart', {
        dir: resolvedTarget,
        from: fromVersion || 'unknown',
        to: toVersion,
      })
    );
  }

  for (const rel of skippedSet) {
    if (fs.existsSync(path.resolve(resolvedTarget, rel))) {
      stats.skipped++;
      stats.skippedFiles.push(rel);
    }
  }

  if (plan.hasV1Layout) {
    promoteV1LayoutToAcm(resolvedTarget, skippedSet, tr, silent);
    const govPath = path.join(resolvedTarget, '.agents', 'acm', 'ACM_GOVERNANCE.md');
    if (!fs.existsSync(govPath)) {
      const tplGov =
        effectiveLang === 'ko'
          ? path.join(TEMPLATE_DIR, 'locales', 'ko', '.agents', 'acm', 'ACM_GOVERNANCE.md')
          : path.join(TEMPLATE_DIR, '.agents', 'acm', 'ACM_GOVERNANCE.md');
      if (fs.existsSync(tplGov)) {
        fs.mkdirSync(path.dirname(govPath), { recursive: true });
        fs.copyFileSync(tplGov, govPath);
        installedSet.add('.agents/acm/ACM_GOVERNANCE.md');
        stats.created++;
        stats.createdFiles.push('.agents/acm/ACM_GOVERNANCE.md');
      }
    }
  }

  const stamp = formatMigrationStamp();
  const { ACM_NPX_STDIO_ENTRY, ACM_VSCODE_STDIO_ENTRY } = require('./ide-plugin-sync.cjs');
  for (const item of plan.localMcpFiles) {
    const full = path.join(resolvedTarget, item.rel);
    try {
      const raw = fs.readFileSync(full, 'utf-8');
      const parsed = JSON.parse(raw);
      fs.writeFileSync(`${full}.acm-backup-${stamp}.json`, raw, 'utf-8');
      parsed[item.key] = isPlainObject(parsed[item.key]) ? { ...parsed[item.key] } : {};
      parsed[item.key]['agent-context-memory'] = item.vscode
        ? { ...ACM_VSCODE_STDIO_ENTRY }
        : { ...ACM_NPX_STDIO_ENTRY };
      fs.writeFileSync(full, JSON.stringify(parsed, null, 2) + '\n', 'utf-8');
      stats.migratedMcpConfigs++;
      if (!silent) {
        console.log(tr('install.localMcpMigrated', { file: item.rel }));
      }
    } catch (_) {}
  }

  if (plan.hasLegacyHooks) {
    const hooksFull = path.join(resolvedTarget, '.agents', 'hooks.json');
    try {
      const raw = fs.readFileSync(hooksFull, 'utf-8');
      const parsed = JSON.parse(raw);
      fs.writeFileSync(`${hooksFull}.acm-backup-${stamp}.json`, raw, 'utf-8');
      delete parsed['acm-token-monitor'];
      delete parsed['context-monitor'];
      if (Object.keys(parsed).length === 0) {
        fs.unlinkSync(hooksFull);
      } else {
        fs.writeFileSync(hooksFull, JSON.stringify(parsed, null, 2) + '\n', 'utf-8');
      }
      stats.migratedMcpConfigs++;
      if (!silent) {
        console.log(tr('install.localMcpMigrated', { file: '.agents/hooks.json' }));
      }
    } catch (_) {}
  }

  let trackedLegacyV2Count = 0;
  if (plan.runtimeFilesToDelete.some((r) => r.startsWith('scripts/acm/'))) {
    try {
      const gitRes = spawnSync(resolveGitExecutable(), ['ls-files', '--', 'scripts/acm'], {
        cwd: resolvedTarget,
        encoding: 'utf-8',
        shell: false,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      if (!gitRes.error && gitRes.status === 0 && gitRes.stdout && gitRes.stdout.trim()) {
        trackedLegacyV2Count = gitRes.stdout.trim().split(/\r?\n/).filter(Boolean).length;
      }
    } catch (_) {}
  }

  const candidateCleanupDirs = new Set();
  for (const rel of plan.allRuntimeCandidates) {
    if (!skippedSet.has(rel)) {
      installedSet.delete(rel);
    }
  }
  for (const rel of plan.runtimeFilesToDelete) {
    const full = path.resolve(resolvedTarget, rel);
    try {
      fs.unlinkSync(full);
      stats.removedRuntime++;
    } catch (_) {}

    let cur = path.dirname(full);
    while (cur && cur !== resolvedTarget) {
      const relCur = toPosixRel(resolvedTarget, cur);
      if (
        relCur !== '.agents/acm/runtime' &&
        !relCur.startsWith('.agents/acm/runtime/') &&
        relCur !== 'scripts' &&
        !relCur.startsWith('scripts/acm')
      ) {
        break;
      }
      candidateCleanupDirs.add(cur);
      cur = path.dirname(cur);
    }
  }
  candidateCleanupDirs.add(path.resolve(resolvedTarget, '.agents', 'acm', 'runtime'));
  candidateCleanupDirs.add(path.resolve(resolvedTarget, 'scripts', 'acm'));
  const sortedCleanupDirs = Array.from(candidateCleanupDirs).sort((a, b) => b.length - a.length);
  for (const dirPath of sortedCleanupDirs) {
    if (!fs.existsSync(dirPath)) continue;
    try {
      if (fs.readdirSync(dirPath).length === 0) {
        fs.rmdirSync(dirPath);
      }
    } catch (_) {}
  }

  if (!silent && stats.removedRuntime > 0) {
    console.log(tr('install.legacyRuntimePruned', { count: stats.removedRuntime }));
    if (trackedLegacyV2Count > 0) {
      console.log(tr('install.legacyV2GitTrackedHint', { count: trackedLegacyV2Count }));
    }
  }

  const prevPackageScripts = Array.isArray(prevMeta && prevMeta.packageScripts)
    ? prevMeta.packageScripts
    : [];
  let remainingPackageScripts = [...prevPackageScripts];
  if (!skipPackageJsonUpdate && plan.legacyPkgKeys.length > 0) {
    const pkgPath = path.join(resolvedTarget, 'package.json');
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      if (pkg && isPlainObject(pkg.scripts)) {
        for (const key of plan.legacyPkgKeys) {
          delete pkg.scripts[key];
          stats.removedScripts++;
        }
        fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');
        const removedSet = new Set(plan.legacyPkgKeys);
        remainingPackageScripts = prevPackageScripts.filter((k) => !removedSet.has(k));
        if (!silent) {
          console.log(tr('install.legacyPkgPruned', { count: stats.removedScripts }));
        }
      }
    } catch (_) {}
  }

  const prevDbPathResolved =
    baseLoadedConfig && chosenStorage === 'sqlite'
      ? resolveDbPath(resolvedTarget, baseLoadedConfig)
      : path.resolve(resolvedTarget, '.agents/acm/local/memory.db');
  const nextDbPathValue = externalDbInfo
    ? externalDbInfo.dbPath
    : (baseLoadedConfig && baseLoadedConfig.storage && baseLoadedConfig.storage.dbPath) ||
      '.agents/acm/local/memory.db';
  const nextDbPathResolved = resolveStoragePath(resolvedTarget, nextDbPathValue);

  let externalMigrationSnapshot = null;
  if (
    externalDbInfo &&
    chosenStorage === 'sqlite' &&
    isNodeSqliteAvailable() &&
    path.resolve(prevDbPathResolved) !== path.resolve(nextDbPathResolved) &&
    fs.existsSync(prevDbPathResolved) &&
    !fs.existsSync(nextDbPathResolved)
  ) {
    const prevStore = createMemoryStore(resolvedTarget, {
      config: {
        ...(baseLoadedConfig || {}),
        storage: {
          ...((baseLoadedConfig && baseLoadedConfig.storage) || {}),
          provider: 'sqlite',
          dbPath: prevDbPathResolved,
          markdownProjection: false,
        },
      },
      lang: effectiveLang,
      skipProjection: true,
      skipMirror: true,
    });
    try {
      externalMigrationSnapshot = prevStore.exportSnapshot({ includeDeleted: true });
    } finally {
      prevStore.close();
    }
  }

  const effectiveConfig = saveConfig(resolvedTarget, {
    ...(baseLoadedConfig || {}),
    language: explicitUpdateLang || (baseLoadedConfig && baseLoadedConfig.language) || effectiveLang,
    storage: {
      ...((baseLoadedConfig && baseLoadedConfig.storage) || {}),
      provider: chosenStorage,
      dbPath: nextDbPathValue,
      markdownProjection: Boolean(
        baseLoadedConfig && baseLoadedConfig.storage && baseLoadedConfig.storage.markdownProjection
      ),
    },
    mirror: {
      ...((baseLoadedConfig && baseLoadedConfig.mirror) || {}),
      ...(mirrorDecision || {}),
    },
  });

  if (externalMigrationSnapshot && externalDbInfo) {
    const destStore = createMemoryStore(resolvedTarget, {
      config: effectiveConfig,
      lang: effectiveLang,
      skipProjection: true,
      skipMirror: true,
    });
    try {
      const migCounts = destStore.importSnapshot(externalMigrationSnapshot, 'merge');
      if (!silent) {
        console.log(
          tr('install.externalDbMigrated', {
            from: prevDbPathResolved,
            to: nextDbPathResolved,
            tasks: migCounts.tasks || 0,
            patterns: migCounts.patterns || 0,
            adrs: migCounts.adrs || 0,
          })
        );
      }
    } finally {
      destStore.close();
    }
  } else if (externalDbInfo && !silent) {
    console.log(tr('install.externalDbConfigured', { path: nextDbPathResolved }));
  }

  if (isV1Only && chosenStorage === 'sqlite' && isNodeSqliteAvailable()) {
    const store = createMemoryStore(resolvedTarget, {
      config: effectiveConfig,
      lang: effectiveLang,
      skipProjection: true,
    });
    try {
      const dbStats = store.getStats();
      if (dbStats.tasks.total === 0 && dbStats.patterns.total === 0 && dbStats.adrs.total === 0) {
        const migratedCounts = importMarkdownToStore(resolvedTarget, store);
        const totalMigrated =
          migratedCounts.tasks +
          migratedCounts.completedTasks +
          migratedCounts.patterns +
          migratedCounts.adrs;
        if (totalMigrated > 0 && !silent) {
          console.log(tr('install.storageMigrated', migratedCounts));
        }
      }
    } finally {
      store.close();
    }
  }

  const existingRuleFiles =
    Array.isArray(prevMeta && prevMeta.ruleFiles) && prevMeta.ruleFiles.length > 0
      ? prevMeta.ruleFiles
      : scanPresetRules(resolvedTarget);
  const updateProfile = resolveRuleProfileFromProject(resolvedTarget, {
    config: effectiveConfig,
    lang: effectiveLang,
  });
  const govSyncResult = syncComposedGovernanceDoc(resolvedTarget, {
    profile: updateProfile,
    force,
    skipIfProtected: skippedSet.has('.agents/acm/ACM_GOVERNANCE.md') && !force,
  });
  for (const relRule of existingRuleFiles) {
    const fullRulePath = path.resolve(resolvedTarget, relRule);
    if (!fs.existsSync(fullRulePath)) continue;
    const drift = checkRuleContentDrift(fullRulePath);
    if (drift.status === 'EXACT_MATCH') {
      injectRuleToFile(fullRulePath, {
        lang: effectiveLang,
        profile: updateProfile,
        mode: 'pointer',
      });
    } else if (drift.status === 'MODIFIED' && !silent) {
      const lines = fs.readFileSync(fullRulePath, 'utf-8').split(/\r?\n/);
      const staleIdx = lines.findIndex(
        (l) => l.includes('.agents/acm/runtime/') || l.includes('scripts/acm/')
      );
      if (staleIdx !== -1) {
        console.log(
          tr('install.customRuleLegacyPathHint', {
            file: relRule,
            line: staleIdx + 1,
          })
        );
      }
    }
  }
  const govFull = path.join(resolvedTarget, '.agents', 'acm', 'ACM_GOVERNANCE.md');
  if (!silent && fs.existsSync(govFull)) {
    const govDrift = checkRuleContentDrift(govFull);
    if (govDrift.status === 'MODIFIED') {
      const lines = fs.readFileSync(govFull, 'utf-8').split(/\r?\n/);
      const staleIdx = lines.findIndex(
        (l) => l.includes('.agents/acm/runtime/') || l.includes('scripts/acm/')
      );
      if (staleIdx !== -1) {
        console.log(
          tr('install.customRuleLegacyPathHint', {
            file: '.agents/acm/ACM_GOVERNANCE.md',
            line: staleIdx + 1,
          })
        );
      }
    }
  }

  const nextMeta = {
    ...(prevMeta && isPlainObject(prevMeta) ? prevMeta : {}),
    schemaVersion: ACM_MANIFEST.schemaVersion,
    version: toVersion,
    runtimeMode: 'global',
    runtimeRoot: null,
    language: effectiveLang,
    governanceBodyHash:
      govSyncResult && (govSyncResult.body === 'UPDATED' || govSyncResult.body === 'UNCHANGED')
        ? govSyncResult.bodyHash
        : (prevMeta && prevMeta.governanceBodyHash) || undefined,
    storageProvider: chosenStorage,
    agents:
      prevMeta && Array.isArray(prevMeta.agents) && prevMeta.agents.length > 0
        ? prevMeta.agents
        : inferAgentsFromRuleFiles(existingRuleFiles),
    ruleMode: 'pointer',
    ruleFiles: existingRuleFiles,
    ...(Array.isArray(prevMeta && prevMeta.bridgeFiles) && prevMeta.bridgeFiles.length > 0
      ? { bridgeFiles: prevMeta.bridgeFiles }
      : {}),
    installedFiles: Array.from(installedSet),
    skippedExistingFiles: Array.from(skippedSet),
    packageScripts: remainingPackageScripts,
  };

  nextMeta.sessionHooks = { ...prevMeta?.sessionHooks };
  if (chosenStorage === 'sqlite') {
    const { selectedProducts, installSessionHooks } = require('./session-adapters.cjs');
    stats.sessionHooks = installSessionHooks(resolvedTarget, selectedProducts(resolvedTarget, options), nextMeta.sessionHooks);
  }
  fs.mkdirSync(path.dirname(metaPath), { recursive: true });
  fs.writeFileSync(metaPath, JSON.stringify(nextMeta, null, 2) + '\n', 'utf-8');

  try {
    const { syncExistingIdePlugins } = require('./ide-plugin-sync.cjs');
    syncExistingIdePlugins({ rootDir: resolvedTarget, lang: effectiveLang, silent });
  } catch (_) {
    // Non-fatal: host update must succeed even if IDE plugin sync fails
  }

  let mirrorSeeded = null;
  if (effectiveConfig && effectiveConfig.mirror && effectiveConfig.mirror.enabled !== false) {
    try {
      const seedStore = createMemoryStore(resolvedTarget, {
        config: effectiveConfig,
        lang: effectiveLang,
        skipProjection: true,
        skipMirror: true,
      });
      try {
        const seedRes = syncToMirror(resolvedTarget, seedStore, {
          config: effectiveConfig,
          lang: effectiveLang,
          allowEmptyOverwrite: false,
        });
        if (seedRes && seedRes.ok && !seedRes.skipped) {
          mirrorSeeded = {
            projectId: seedRes.projectId,
            mirrorDir: seedRes.mirrorDir,
            counts: seedRes.counts,
            scrubbed: seedRes.scrubbed,
          };
          if (!silent) {
            console.log(
              tr('install.mirrorSeeded', {
                projectId: seedRes.projectId,
                dir: seedRes.mirrorDir,
              })
            );
          }
        }
      } finally {
        seedStore.close();
      }
    } catch (_) {
      // Non-fatal: mirror seeding failure must not block update completion
    }
  }

  if (!silent) {
    console.log(
      tr('install.updateDone', {
        removedRuntime: stats.removedRuntime,
        removedScripts: stats.removedScripts,
        skipped: stats.skipped,
        to: toVersion,
      })
    );
  }

  if (!silent) {
    const codexNotice = codexNoticeFor(resolvedTarget, stats.sessionHooks, tr);
    if (codexNotice) console.log(codexNotice);
  }

  return {
    upgraded: true,
    skipped: false,
    fromVersion,
    toVersion,
    mirror: effectiveConfig.mirror,
    mirrorSeeded,
    storageProvider: chosenStorage,
    dbPath: effectiveConfig.storage ? effectiveConfig.storage.dbPath : null,
    isExternalDb: Boolean(
      effectiveConfig.storage &&
        effectiveConfig.storage.provider === 'sqlite' &&
        isExternalDbPath(resolvedTarget, effectiveConfig.storage.dbPath)
    ),
    stats,
  };
}

/**
 * Legacy npm postinstall hook stub: automatic host file mutation during `npm install`
 * is permanently disabled in global-engine mode to follow standard npm package hygiene.
 */
async function runPostInstall() {
  return {
    skipped: true,
    reason: 'postinstall automatic host initialization is disabled in global-engine mode',
  };
}

function parseInstallCliArgs(args = []) {
  const positionals = [];
  let force = false;
  let nonInteractive = false;
  let ruleFile = null;
  let agent = null;
  let storage = null;
  let externalDb = null;
  let markdownProjection;
  let mirror;
  let scrub;
  let restoreBackup = null;
  let restoreMirror = null;
  let noRestoreBackup = false;
  let backupBranch = null;
  let backupRemote = null;

  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i] || '');
    if (arg === '--force' || arg === '-f') {
      force = true;
    } else if (arg === '--non-interactive' || arg === '--yes' || arg === '-y') {
      nonInteractive = true;
    } else if (arg === '--mirror') {
      mirror = true;
    } else if (arg === '--no-mirror') {
      mirror = false;
    } else if (arg === '--scrub') {
      scrub = true;
    } else if (arg === '--no-scrub') {
      scrub = false;
    } else if (arg === '--no-restore-backup') {
      noRestoreBackup = true;
    } else if (arg.startsWith('--restore-mirror=')) {
      const val = arg.slice('--restore-mirror='.length).trim();
      restoreMirror = val || true;
    } else if (arg === '--restore-mirror') {
      const next = args[i + 1] ? String(args[i + 1]) : '';
      if (next && !next.startsWith('-')) {
        restoreMirror = next;
        i += 1;
      } else {
        restoreMirror = true;
      }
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
    } else if (arg.startsWith('--external-db=')) {
      const val = arg.slice('--external-db='.length).trim();
      externalDb = val || true;
    } else if (arg === '--external-db') {
      const next = args[i + 1] ? String(args[i + 1]) : '';
      if (
        next &&
        !next.startsWith('-') &&
        (/\.(db|sqlite|sqlite3)$/i.test(next) || next.startsWith('~/') || next.startsWith('~\\'))
      ) {
        externalDb = next;
        i += 1;
      } else {
        externalDb = true;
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
    externalDb,
    markdownProjection,
    mirror,
    scrub,
    restoreBackup,
    restoreMirror,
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
    externalDb,
    markdownProjection,
    mirror,
    scrub,
    restoreBackup,
    restoreMirror,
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
      externalDb,
      markdownProjection,
      mirror,
      scrub,
      restoreBackup,
      restoreMirror,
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
  getMirrorPolicyOptions,
  promptMirrorPolicy,
  promptUpdateCleanupConfirm,
  inspectLegacyCleanupPlan,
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
