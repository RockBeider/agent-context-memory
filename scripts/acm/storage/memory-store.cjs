/**
 * scripts/storage/memory-store.cjs
 *
 * StorageProvider registry and unified MemoryStore factory.
 * Future online DB/cloud adapters (Turso, Postgres, Gist, etc.) plug in via registerProvider().
 */

const path = require('path');
const { loadConfig } = require('./config.cjs');
const { isAcmWorkspace, registerWorkspace } = require('./workspace-registry.cjs');
const { t } = require('../i18n.cjs');
const { SqliteProvider } = require('./sqlite-provider.cjs');
const { MarkdownProvider } = require('./markdown-provider.cjs');
const { projectTasksToMarkdown } = require('./markdown-bridge.cjs');
const { syncToMirror, syncMarkdownMirrorIfStale } = require('./shadow-mirror.cjs');

const providerRegistry = new Map();

function registerProvider(name, factory) {
  if (!name || typeof factory !== 'function') {
    throw new Error(t('storage.invalidProviderReg'));
  }
  providerRegistry.set(String(name).trim().toLowerCase(), factory);
}

registerProvider('sqlite', (rootDir, opts) => new SqliteProvider(rootDir, opts));
registerProvider('markdown', (rootDir, opts) => new MarkdownProvider(rootDir, opts));

/**
 * Automatically projects read-only .agents/task/*.md views on SQLite store mutations.
 */
function attachMarkdownProjection(rootDir, provider, defaultOptions = {}) {
  const origUpsertTask = provider.upsertTask.bind(provider);
  const origCompleteTask = provider.completeTask.bind(provider);
  const origDeleteTask = typeof provider.deleteTask === 'function' ? provider.deleteTask.bind(provider) : null;
  const origImportSnapshot = provider.importSnapshot.bind(provider);
  const origCompact = typeof provider.compact === 'function' ? provider.compact.bind(provider) : null;

  provider.upsertTask = (input, opts = {}) => {
    const result = origUpsertTask(input, opts);
    if (!opts.skipProjection) {
      projectTasksToMarkdown(rootDir, provider, { lang: opts.lang || defaultOptions.lang });
    }
    return result;
  };

  provider.completeTask = (idOrCode, commitSha, opts = {}) => {
    const result = origCompleteTask(idOrCode, commitSha, opts);
    if (!opts.skipProjection) {
      projectTasksToMarkdown(rootDir, provider, { lang: opts.lang || defaultOptions.lang });
    }
    return result;
  };

  if (origDeleteTask) {
    provider.deleteTask = (idOrCode, opts = {}) => {
      const result = origDeleteTask(idOrCode, opts);
      if (!opts.skipProjection) {
        projectTasksToMarkdown(rootDir, provider, { lang: opts.lang || defaultOptions.lang });
      }
      return result;
    };
  }

  provider.importSnapshot = (snapshot, strategy = 'merge', opts = {}) => {
    const result = origImportSnapshot(snapshot, strategy);
    if (!opts.skipProjection) {
      projectTasksToMarkdown(rootDir, provider, { lang: opts.lang || defaultOptions.lang });
    }
    return result;
  };

  if (origCompact) {
    provider.compact = (opts = {}) => {
      const result = origCompact(opts);
      if (!opts.dryRun && !opts.skipProjection) {
        projectTasksToMarkdown(rootDir, provider, { lang: opts.lang || defaultOptions.lang });
      }
      return result;
    };
  }

  if (typeof provider.archiveTasks === 'function') {
    const origArchiveTasks = provider.archiveTasks.bind(provider);
    provider.archiveTasks = (idsOrCodes, opts = {}) => {
      const result = origArchiveTasks(idsOrCodes, opts);
      if (!opts.skipProjection) {
        projectTasksToMarkdown(rootDir, provider, { lang: opts.lang || defaultOptions.lang });
      }
      return result;
    };
  }

  if (typeof provider.reorderSubtasks === 'function') {
    const origReorderSubtasks = provider.reorderSubtasks.bind(provider);
    provider.reorderSubtasks = (parentIdOrCode, spec, opts = {}) => {
      const result = origReorderSubtasks(parentIdOrCode, spec, opts);
      if (!opts.skipProjection) {
        projectTasksToMarkdown(rootDir, provider, { lang: opts.lang || defaultOptions.lang });
      }
      return result;
    };
  }

  return provider;
}

/**
 * 원본 저장소(SQLite/Markdown) 쓰기 연산 종료 시 재진입 깊이 가드를 적용해
 * 최외곽에서 1회만 외부 섀도 미러 스냅샷을 비차단(non-fatal) 기록한다.
 */
function attachShadowMirror(rootDir, provider, config, defaultOptions = {}) {
  let mirrorDepth = 0;

  const runWithMirror = (origFn, args, { allowEmptyOverwrite = false, checkSkip = null } = {}) => {
    mirrorDepth += 1;
    let result;
    let succeeded = false;
    try {
      result = origFn(...args);
      succeeded = true;
    } finally {
      mirrorDepth -= 1;
    }
    if (succeeded && mirrorDepth === 0 && !(checkSkip && checkSkip())) {
      try {
        syncToMirror(rootDir, provider, {
          config,
          lang: defaultOptions.lang,
          allowEmptyOverwrite,
        });
      } catch (err) {
        if (process.env.ACM_DEBUG_MIRROR === '1') {
          console.error('[ACM Mirror Error]', err && err.message ? err.message : err);
        }
      }
    }
    return result;
  };

  if (typeof provider.upsertTask === 'function') {
    const origUpsertTask = provider.upsertTask.bind(provider);
    provider.upsertTask = (input, opts = {}) =>
      runWithMirror(origUpsertTask, [input, opts], {
        checkSkip: () => Boolean(opts && opts.skipMirror),
      });
  }

  if (typeof provider.completeTask === 'function') {
    const origCompleteTask = provider.completeTask.bind(provider);
    provider.completeTask = (idOrCode, commitSha, opts = {}) =>
      runWithMirror(origCompleteTask, [idOrCode, commitSha, opts], {
        checkSkip: () => Boolean(opts && opts.skipMirror),
      });
  }

  if (typeof provider.deleteTask === 'function') {
    const origDeleteTask = provider.deleteTask.bind(provider);
    provider.deleteTask = (idOrCode, opts = {}) =>
      runWithMirror(origDeleteTask, [idOrCode, opts], {
        allowEmptyOverwrite: true,
        checkSkip: () => Boolean(opts && opts.skipMirror),
      });
  }

  if (typeof provider.upsertPattern === 'function') {
    const origUpsertPattern = provider.upsertPattern.bind(provider);
    provider.upsertPattern = (input, opts = {}) =>
      runWithMirror(origUpsertPattern, [input, opts], {
        checkSkip: () => Boolean(opts && opts.skipMirror),
      });
  }

  if (typeof provider.upsertAdr === 'function') {
    const origUpsertAdr = provider.upsertAdr.bind(provider);
    provider.upsertAdr = (input, opts = {}) =>
      runWithMirror(origUpsertAdr, [input, opts], {
        checkSkip: () => Boolean(opts && opts.skipMirror),
      });
  }

  if (typeof provider.importSnapshot === 'function') {
    const origImportSnapshot = provider.importSnapshot.bind(provider);
    provider.importSnapshot = (snapshot, strategy = 'merge', opts = {}) =>
      runWithMirror(origImportSnapshot, [snapshot, strategy, opts], {
        allowEmptyOverwrite: String(strategy || '').toLowerCase() === 'replace',
        checkSkip: () => Boolean(opts && opts.skipMirror),
      });
  }

  if (typeof provider.archiveTasks === 'function') {
    const origArchiveTasks = provider.archiveTasks.bind(provider);
    provider.archiveTasks = (idsOrCodes, opts = {}) =>
      runWithMirror(origArchiveTasks, [idsOrCodes, opts], {
        checkSkip: () => Boolean(opts && opts.skipMirror),
      });
  }

  if (typeof provider.reorderSubtasks === 'function') {
    const origReorderSubtasks = provider.reorderSubtasks.bind(provider);
    provider.reorderSubtasks = (parentIdOrCode, spec, opts = {}) =>
      runWithMirror(origReorderSubtasks, [parentIdOrCode, spec, opts], {
        checkSkip: () => Boolean(opts && opts.skipMirror),
      });
  }

  if (typeof provider.compact === 'function') {
    const origCompact = provider.compact.bind(provider);
    provider.compact = (opts = {}) =>
      runWithMirror(origCompact, [opts], {
        allowEmptyOverwrite: true,
        checkSkip: () => Boolean(opts && (opts.dryRun || opts.skipMirror)),
      });
  }

  return provider;
}

/**
 * Creates and opens a MemoryStore instance matching project configuration (.agents/config.json).
 *
 * @param {string} [rootDir=process.cwd()]
 * @param {object} [options={}]
 * @returns {SqliteProvider|MarkdownProvider}
 */
function createMemoryStore(rootDir = process.cwd(), options = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const config = options.config || loadConfig(resolvedRoot);
  const providerName = String(options.provider || (config.storage && config.storage.provider) || 'markdown')
    .trim()
    .toLowerCase();

  const factory = providerRegistry.get(providerName);
  if (!factory) {
    const registered = Array.from(providerRegistry.keys()).join(', ');
    throw new Error(t('storage.unknownProvider', { name: providerName, supported: registered }));
  }

  const provider = factory(resolvedRoot, { ...options, config });
  if (typeof provider.open === 'function') {
    provider.open();
  }

  if (!options.skipWorkspaceRegistry && isAcmWorkspace(resolvedRoot)) {
    registerWorkspace(resolvedRoot, { requireInitialized: true });
  }

  const shouldProject =
    providerName === 'sqlite' &&
    config.storage &&
    config.storage.markdownProjection !== false &&
    !options.skipProjection;

  if (shouldProject) {
    attachMarkdownProjection(resolvedRoot, provider, options);
  }

  if (!options.skipMirror) {
    if (providerName === 'markdown') {
      try {
        syncMarkdownMirrorIfStale(resolvedRoot, provider, { config, lang: options.lang });
      } catch (err) {
        if (process.env.ACM_DEBUG_MIRROR === '1') {
          console.error('[ACM Mirror Stale Sync Error]', err && err.message ? err.message : err);
        }
      }
    }
    attachShadowMirror(resolvedRoot, provider, config, options);
  }

  return provider;
}

module.exports = {
  registerProvider,
  getRegisteredProviders: () => Array.from(providerRegistry.keys()),
  createMemoryStore,
};
