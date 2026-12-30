#!/usr/bin/env node
/**
 * scripts/acm-db-cli.cjs
 *
 * Unified CLI command handler for MemoryStore operations:
 *   task, pattern, adr, search, migrate, export, import
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const {
  DEFAULT_CONFIG,
  isNodeSqliteAvailable,
  normalizeStorageProvider,
  loadConfig,
  saveConfig,
  resolveStoragePath,
  resolveDbPath,
  resolveMetaPath,
  isExternalDbPath,
  validateDbPath,
  resolveDefaultAuthor,
  RETENTION_KEYS,
  validateRetentionValue,
  validateViewerRefreshIntervalSec,
  validateViewerListSize,
  DEFAULT_VIEWER_LIST_SIZE,
  validateMirrorMaxHistory,
  validateMirrorDir,
  resolveMirrorBaseDir,
  validateLanguageValue,
} = require('./storage/config.cjs');
const {
  syncToMirror,
  inspectMirrorStatus,
  listAllMirrors,
  restoreFromMirror,
  purgeMirror,
  resolveDefaultExternalDbPath,
} = require('./storage/shadow-mirror.cjs');
const {
  openGlobalStore,
  shouldAllowImplicitGlobalFallback,
  normalizeSearchScope,
  searchAcrossScopes,
  listPatternsAcrossScopes,
  resolveExternalDbOption,
} = require('./storage/global-store.cjs');
const { isAcmWorkspace } = require('./storage/workspace-registry.cjs');
const { createMemoryStore } = require('./storage/memory-store.cjs');
const {
  generateShortCode,
  toDisplayStatus,
  toTaskDisplayStatus,
  isTaskPushPending,
  hasCustomSubtaskOrder,
  compareSubtasksByOrder,
} = require('./storage/id-utils.cjs');
const { reconcilePushState } = require('./push-state.cjs');
const {
  importMarkdownToStore,
  exportStoreToMarkdown,
  projectTasksToMarkdown,
  parseTaskMdFile,
  parseTaskCompletedMdFile,
  parsePatternsFromMd,
  parseAdrsFromMd,
  resolveTaskFiles,
} = require('./storage/markdown-bridge.cjs');
const {
  isTaskDeletable,
  getTaskDeleteNonRevertNotice,
  detectTaskCleanupSuggestions,
  buildOpenSubtasksWarning,
  OPEN_SUBTASKS_ERROR_CODE,
} = require('./storage/task-hygiene.cjs');

// --json 오류 출력에 코드(·관련 태스크·누락 항목)를 함께 내보내는 태스크 상태 규칙 오류.
const STRUCTURED_TASK_ERROR_CODE_RE = /^TASK_(?:DONE_TRANSITION_BLOCKED|ALREADY_DONE|COMPLETION_[A-Z_]+)$/;
const {
  isInteractiveTerminal,
  syncRulesFromCurrentConfig,
  planLanguageSync,
  applyLanguageSync,
  detectRuleLanguageDrift,
  formatRuleLanguageDrift,
} = require('./sync-agent-rules.cjs');
const {
  parseLangFlag,
  resolveLanguage,
  resolveLanguageWithSource,
  normalizeLanguage,
  createTranslator,
} = require('./i18n.cjs');
const { syncWithGitOrphan } = require('./storage/git-orphan-sync.cjs');
const { buildViewerSnapshot } = require('./viewer/read-model.cjs');
const { buildReadyTaskWarnings } = require('./group-status.cjs');
const { renderViewerHtml } = require('./viewer/ui-template.cjs');
const { runTokenStats, buildTokenReportLines } = require('./token-stats.cjs');
const {
  buildTransitionHints,
  formatHealthLines,
  formatHintLines,
  formatUsageLines,
  openPattern,
  recordSearchUsageAt,
  recordUsage,
  serializeHints,
  summarizeKnowledgeHealth,
  summarizeKnowledgeUsage,
} = require('./knowledge-advisor.cjs');
const { taskRelations, relationLines, attachCommitJoins, releasedJoinWarnings } = require('./task-relations.cjs');
const { normalizeSearchDetail, packWithinBudget, buildSearchResponse } = require('./search-response.cjs');

const VALUE_FLAGS = new Set([
  'mode', 'max-mib', 'types', 'overflow', 'review', 'fields', 'path',
  'lang',
  'reason',
  'type',
  'l',
  'status',
  'title',
  'purpose',
  'group',
  'parent',
  'owner',
  'sha',
  'ttl',
  'category',
  'summary',
  'symptom',
  'solution',
  'supersedes',
  'author',
  'date',
  'area',
  'task',
  'branch',
  'context',
  'decision',
  'impact',
  'kind',
  'limit',
  'agent', 'cursor', 'search',
  'budget',
  'token-budget',
  'detail',
  'query',
  'to',
  'format',
  'out',
  'strategy',
  'remote',
  'count',
  'days',
  'sync-log-max',
  'project',
  'project-id',
  'history',
  'scope',
  'since',
  'until',
  'session',
  'sessions-dir',
  'last',
  'top',
  'weights',
  'order',
  'move',
  'before',
  'after',
  'index',
]);

const ARRAY_PUSH_FLAGS = new Set(['result', 'target', 'file', 'tag']);
const ARRAY_SPLIT_FLAGS = new Set(['results', 'targets', 'files', 'tags']);

const BOOLEAN_FLAGS = new Set([
  'json',
  'all',
  'done',
  'include-superseded',
  'include-deleted',
  'dry-run',
  'stdin',
  'skip-validation',
  'approved',
  'release',
  'pull',
  'push',
  'scrub',
  'no-scrub',
  'no-vacuum',
  'export-archive',
  'global',
  'include-global',
  'all-projects',
  'reset',
  'force',
  'f',
  'yes',
  'y',
  'help',
  'h',
]);

/**
 * Parses CLI arguments into { positionals, flags }.
 * Supports --key=value, --key value, repeatable array flags, and '-' positional stdin marker.
 */
function parseArgs(argv = [], command = '') {
  const positionals = [];
  const flags = {
    results: [],
    targets: [],
    files: [],
    tags: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i] || '');
    if (arg === '-') {
      positionals.push('-');
      continue;
    }

    if (arg === '-h' || arg === '--help') {
      flags.help = true;
      continue;
    }
    if (arg === '-f' || arg === '--force') {
      flags.force = true;
      continue;
    }
    if (arg === '-y' || arg === '--yes') {
      flags.yes = true;
      continue;
    }
    if (arg === '-l') {
      if (argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith('-')) {
        flags.lang = String(argv[i + 1]);
        i += 1;
      }
      continue;
    }
    if (arg.startsWith('-l=')) {
      flags.lang = arg.slice('-l='.length);
      continue;
    }

    if (arg.startsWith('--')) {
      const body = arg.slice(2);
      const eqIdx = body.indexOf('=');
      const rawKey = eqIdx !== -1 ? body.slice(0, eqIdx) : body;
      const key = rawKey.toLowerCase();
      let val = eqIdx !== -1 ? body.slice(eqIdx + 1) : undefined;

      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = val === undefined ? true : val !== 'false' && val !== '0';
        continue;
      }

      if (ARRAY_PUSH_FLAGS.has(key)) {
        if (val === undefined && argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith('-')) {
          val = String(argv[i + 1]);
          i += 1;
        }
        if (val !== undefined) {
          const targetProp = `${key}s`;
          flags[targetProp].push(val);
        }
        continue;
      }

      if (ARRAY_SPLIT_FLAGS.has(key)) {
        if (val === undefined && argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith('-')) {
          val = String(argv[i + 1]);
          i += 1;
        }
        if (val !== undefined) {
          const parts = val
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          flags[key].push(...parts);
        }
        continue;
      }

      if (VALUE_FLAGS.has(key)) {
        if (val === undefined) {
          if (key === 'status' && command === 'sync') {
            val = true;
          } else if (argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith('--')) {
            if (key === 'status' && String(argv[i + 1]).startsWith('-')) {
              val = true;
            } else {
              val = String(argv[i + 1]);
              i += 1;
            }
          } else if (key === 'status') {
            val = true;
          }
        }
        flags[key] = val;
        continue;
      }

      flags[key] = val === undefined ? true : val;
      continue;
    }

    positionals.push(arg);
  }

  return { positionals, flags };
}

let stdinTextOverride = null;

function readJsonFromStdin(tr) {
  const raw = (stdinTextOverride !== null ? stdinTextOverride : fs.readFileSync(0, 'utf-8')).trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(tr('dbCli.invalidJsonStdin', { message: err.message }));
  }
}

function normalizeInputArray(val) {
  if (Array.isArray(val)) return val.map((v) => String(v).trim()).filter(Boolean);
  if (typeof val === 'string' && val.trim()) return [val.trim()];
  return [];
}

function updateMetaStorageProvider(rootDir, providerName) {
  const metaPath = resolveMetaPath(rootDir);
  if (!fs.existsSync(metaPath)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    parsed.storageProvider = providerName;
    fs.writeFileSync(metaPath, JSON.stringify(parsed, null, 2) + '\n', 'utf-8');
  } catch (_) {
    // Ignore malformed meta.json
  }
}

function emitOutput(flags, payload, textLines) {
  if (flags.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  const lines = Array.isArray(textLines) ? textLines : [textLines];
  for (const line of lines) {
    if (line !== undefined && line !== null) {
      console.log(line);
    }
  }
}

function emitError(flags, message, extra = null) {
  if (flags.json) {
    console.error(JSON.stringify({ ok: false, error: message, ...(extra || {}) }));
  } else {
    console.error(message);
  }
}

/**
 * Machine-readable fields of known structured errors (e.g. TASK_OPEN_SUBTASKS) for --json output.
 */
function structuredErrorFields(err) {
  if (err && err.code === OPEN_SUBTASKS_ERROR_CODE) {
    return { code: err.code, taskCode: err.taskCode, openSubtasks: err.openSubtasks || [] };
  }
  if (err && typeof err.code === 'string' && STRUCTURED_TASK_ERROR_CODE_RE.test(err.code)) {
    return {
      code: err.code,
      ...(err.taskCode ? { taskCode: err.taskCode } : {}),
      ...(Array.isArray(err.missing) ? { missing: err.missing } : {}),
    };
  }
  return null;
}

/**
 * Non-blocking warnings after saving a task: a `ready` task with open subtasks cannot be committed yet,
 * and Ready warnings (too many Results attributed to one file, no Target matching a Git change).
 * @param {{ rootDir?: string, previousStatus?: string|null, changed?: boolean }} [ready]
 */
function buildTaskWarningOutput(store, task, lang, ready = null) {
  const warnings = releasedJoinWarnings(store, lang);
  const openSubtasks = buildOpenSubtasksWarning(store, task, lang);
  if (openSubtasks) warnings.push(openSubtasks);
  if (ready && ready.rootDir) {
    warnings.push(
      ...buildReadyTaskWarnings(ready.rootDir, task, {
        previousStatus: ready.previousStatus || null,
        changed: Boolean(ready.changed),
        lang,
      })
    );
  }
  if (warnings.length === 0) return { lines: [], json: {} };
  return { lines: warnings.map((w) => w.message), json: { warnings } };
}

function promptDeleteConfirm(tr) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      rl.close();
      resolve(Boolean(val));
    };
    rl.on('SIGINT', () => finish(false));
    rl.on('close', () => finish(false));
    rl.question(tr('dbCli.taskDeleteConfirmPrompt'), (answer) => {
      const trimmed = String(answer || '').trim().toLowerCase();
      finish(trimmed === 'y' || trimmed === 'yes');
    });
  });
}

/**
 * 상태 전환 시 지식 힌트를 텍스트 줄과 JSON 필드로 만든다(in_progress: 관련 지식, ready: L2 후보).
 */
function buildTaskHintOutput(store, task, previousStatus, tr, lang) {
  const json = task.status === 'in_progress' && previousStatus !== task.status ? taskRelations(store, task) : {};
  const lines = relationLines(json, lang);
  const hints = buildTransitionHints(store, task, previousStatus, json.relatedRecords);
  if (!hints) return { lines, json };
  // 조회 실패가 있으면 관련 지식·후보 줄 뒤에 실패 경고 줄이 붙는다.
  return { lines: [...lines, ...formatHintLines(hints, tr)], json: { ...json, knowledgeHints: serializeHints(hints) } };
}

function buildCleanupSuggestionLines(suggestions, lang, tr) {
  if (!Array.isArray(suggestions) || suggestions.length === 0) return [];
  const lines = ['', tr('dbCli.cleanupSuggestionsHeader', { count: suggestions.length })];
  for (const s of suggestions) {
    lines.push(
      tr('dbCli.cleanupSuggestionItem', {
        code: s.code,
        status: toDisplayStatus(s.status, lang),
        reason: s.reason,
      })
    );
    if (s.recommendedActions.includes('compare')) {
      lines.push(tr('dbCli.cleanupSuggestionCompare', { code: s.code, relatedCode: s.relatedCode }));
      continue;
    }
    lines.push(
      tr(s.deletable ? 'dbCli.cleanupSuggestionActions' : 'dbCli.cleanupSuggestionPauseFirst', {
        code: s.code,
      })
    );
  }
  return lines;
}

async function handleTaskCommand(rootDir, positionals, flags, lang, tr) {
  if (flags.help) {
    console.log(tr('dbCli.taskHelp'));
    return 0;
  }

  const sub = positionals[0] ? String(positionals[0]).toLowerCase() : 'list';
  const validSubs = new Set([
    'checkpoint',
    'handoff',
    'transcript',
    'list',
    'show',
    'add',
    'update',
    'complete',
    'pushed',
    'reorder',
    'delete',
    'rm',
    'remove',
    'lease',
  ]);
  if (!validSubs.has(sub)) {
    emitError(flags, tr('dbCli.unknownSubcommand', { command: 'task', subcommand: sub }));
    return 1;
  }

  const store = createMemoryStore(rootDir, { lang });
  try {
    if (sub === 'transcript') {
      const result = require('./session-transcript.cjs').transcript(store, positionals[1], {
        agent: flags.agent, sessionId: flags.session, search: flags.search, cursor: flags.cursor,
        limit: flags.limit === undefined ? 30 : Number(flags.limit),
        caseSensitive: flags['case-sensitive'] === true || flags['case-sensitive'] === 'true',
      });
      emitOutput(flags, result, JSON.stringify(result, null, 2));
      return 0;
    }
    if (sub === 'handoff') {
      const result = require('./storage/handoff.cjs').handoff(store, positionals[1], lang);
      emitOutput(flags, result, result.prompt);
      return 0;
    }
    if (sub === 'checkpoint') {
      const result = require('./storage/checkpoints.cjs').checkpoint(store, positionals[1], {
        patch: flags.stdin ? readJsonFromStdin(tr) : undefined,
        limit: flags.limit === undefined ? 1 : Number(flags.limit),
      });
      emitOutput(flags, result, JSON.stringify(result, null, 2));
      return 0;
    }
    if (sub === 'list') {
      // 조회 전에 푸시 대기(커밋 완료) 태스크의 원격 반영을 확인한다(비치명).
      reconcilePushState(rootDir, store, { lang });
      const rawStatus = flags.status !== undefined ? String(flags.status).trim().toLowerCase() : '';
      const unpushedOnly = rawStatus === 'unpushed' || rawStatus === 'committed' || rawStatus === '커밋 완료';
      const includeDone = Boolean(
        flags.all || flags.done || flags.status === 'done' || flags.status === '완료' || unpushedOnly
      );
      let tasks = store.listTasks({
        status: unpushedOnly ? 'done' : flags.status,
        includeDone,
        parentCode: flags.parent,
        groupName: flags.group,
      });
      if (unpushedOnly) {
        tasks = tasks.filter((item) => isTaskPushPending(item));
      } else if (!includeDone && !flags.status) {
        // 기본 목록: 푸시 대기 태스크는 아직 끝나지 않은 작업으로 보고 함께 표시한다.
        const pendingDone = store
          .listTasks({ status: 'done', includeDone: true, parentCode: flags.parent, groupName: flags.group })
          .filter((item) => isTaskPushPending(item) && !item.archivedAt);
        tasks = [...tasks, ...pendingDone];
      }
      tasks = attachCommitJoins(store, tasks);
      const joinSuffix = (item) => (item.commitWith ? ` (${tr('dbCli.commitWith', { target: item.commitWith })})` : '');
      const allTasksForHygiene = store.listTasks({ includeDone: true });
      const cleanupSuggestions = detectTaskCleanupSuggestions(allTasksForHygiene, { lang });

      const summaryMap = new Map();
      for (const item of allTasksForHygiene) {
        if (!item || !item.parentUid) continue;
        const entry = summaryMap.get(item.parentUid) || { total: 0, done: 0 };
        entry.total += 1;
        if (item.status === 'done') entry.done += 1;
        summaryMap.set(item.parentUid, entry);
      }

      if (flags.json) {
        const enrichedTasks = tasks.map((t) => {
          const sum = summaryMap.get(t.uid);
          return sum ? { ...t, subtaskSummary: sum } : t;
        });
        emitOutput(flags, {
          provider: store.providerName,
          count: enrichedTasks.length,
          tasks: enrichedTasks,
          cleanupSuggestions,
        });
        return 0;
      }
      console.log(
        tr('dbCli.taskListHeader', { provider: store.providerName, count: tasks.length })
      );
      if (tasks.length === 0) {
        console.log(`  ${tr('dbCli.noResults')}`);
      } else if (!flags.parent) {
        const presentUids = new Set(tasks.map((t) => t.uid));
        const childrenByParent = new Map();
        for (const t of tasks) {
          if (t.parentUid && presentUids.has(t.parentUid)) {
            if (!childrenByParent.has(t.parentUid)) childrenByParent.set(t.parentUid, []);
            childrenByParent.get(t.parentUid).push(t);
          }
        }
        for (const task of tasks) {
          if (task.parentUid && presentUids.has(task.parentUid)) continue;
          const displayStatus = toTaskDisplayStatus(task, lang);
          const sum = summaryMap.get(task.uid);
          const progSuffix = sum ? ` [${sum.done}/${sum.total}]` : '';
          const groupPrefix = task.groupName ? `[${task.groupName}] ` : '';
          const parentSuffix = task.parentCode ? ` (Parent: ${task.parentCode})` : '';
          console.log(`- [${displayStatus}] ${task.code}: ${groupPrefix}${task.title}${progSuffix}${parentSuffix}${joinSuffix(task)}`);
          const subs = childrenByParent.get(task.uid) || [];
          if (hasCustomSubtaskOrder(subs)) {
            subs.sort((a, b) => compareSubtasksByOrder(a, b, false));
          }
          for (const subTask of subs) {
            const subStatus = toTaskDisplayStatus(subTask, lang);
            console.log(`  └─ [${subStatus}] ${subTask.code}: ${subTask.title}${joinSuffix(subTask)}`);
          }
        }
      } else {
        for (const task of tasks) {
          const displayStatus = toTaskDisplayStatus(task, lang);
          const parentSuffix = task.parentCode ? ` (Parent: ${task.parentCode})` : '';
          console.log(`- [${displayStatus}] ${task.code}: ${task.title}${parentSuffix}${joinSuffix(task)}`);
        }
      }
      for (const line of buildCleanupSuggestionLines(cleanupSuggestions, lang, tr)) {
        console.log(line);
      }
      return 0;
    }

    if (sub === 'show') {
      const id = positionals[1] || flags.id;
      if (!id) {
        emitError(flags, tr('dbCli.missingArg', { arg: '<idOrCode>' }));
        return 1;
      }
      const found = store.getTask(id);
      if (!found || found.deletedAt) {
        emitError(flags, tr('dbCli.notFound', { id }));
        return 1;
      }
      const [task] = attachCommitJoins(store, [found]);
      const subtasks = store.listTasks({ includeDone: true, includeArchived: true, parentUid: task.uid });
      const doneSubCount = subtasks.filter((s) => s.status === 'done').length;
      const subtaskSummary =
        subtasks.length > 0 ? { total: subtasks.length, done: doneSubCount } : null;
      const jsonPayload = subtaskSummary
        ? { ...task, subtaskSummary, subtasks }
        : task;
      const lines = [
        `${task.code}: ${task.title} [${toTaskDisplayStatus(task, lang)}]`,
        `  UID       : ${task.uid}`,
        `  Group     : ${task.groupName || '-'}`,
        `  Parent    : ${task.parentCode || '-'}`,
        `  Owner     : ${task.owner || '-'}`,
        `  Purpose   : ${task.purpose || '-'}`,
        `  Results   : ${task.results.length ? task.results.join(' | ') : '-'}`,
        `  Targets   : ${task.targets.length ? task.targets.join(', ') : '-'}`,
        `  Lease     : ${task.leaseOwner ? `${task.leaseOwner} (${task.leaseExpiresAt})` : '-'}`,
        `  CommitSHA : ${task.commitSha || '-'}`,
        `  PushState : ${task.pushState ? `${task.pushState}${task.pushedAt ? ` (${task.pushedAt})` : ''}` : '-'}`,
      ];
      if (task.commitWith) lines.push(`  CommitWith: ${task.commitWith}`);
      if (task.completionType) {
        lines.push(`  Completion: ${task.completionType}${task.completionReason ? ` (${task.completionReason})` : ''}`);
      }
      if (subtasks.length > 0) {
        lines.push(`  Subtasks  : ${doneSubCount}/${subtasks.length}`);
        for (const s of subtasks) {
          lines.push(`    - [${toTaskDisplayStatus(s, lang)}] ${s.code}: ${s.title}`);
        }
      }
      const summary = taskRelations(store, task);
      emitOutput(flags, { ...jsonPayload, ...summary }, [...lines, ...relationLines(summary, lang)]);
      return 0;
    }

    if (sub === 'add') {
      const stdinData = flags.stdin ? readJsonFromStdin(tr) : {};
      const title =
        flags.title !== undefined
          ? String(flags.title)
          : stdinData.title !== undefined
            ? String(stdinData.title)
            : positionals.slice(1).join(' ').trim();

      const results =
        flags.results.length > 0 ? flags.results : normalizeInputArray(stdinData.results);
      const targets =
        flags.targets.length > 0 ? flags.targets : normalizeInputArray(stdinData.targets);

      const payload = {
        ...stdinData,
        ...(title ? { title } : {}),
        ...(flags.status !== undefined ? { status: flags.status } : {}),
        ...(flags.purpose !== undefined ? { purpose: flags.purpose } : {}),
        ...(results.length > 0 || stdinData.results !== undefined ? { results } : {}),
        ...(targets.length > 0 || stdinData.targets !== undefined ? { targets } : {}),
        ...(flags.group !== undefined ? { groupName: flags.group } : {}),
        ...(flags.parent !== undefined ? { parentCode: flags.parent } : {}),
        ...(flags.owner !== undefined ? { owner: flags.owner } : {}),
      };

      const created = store.upsertTask(payload, {
        skipValidation: Boolean(flags['skip-validation']),
        enforceSubtaskGuard: true,
        // --skip-validation은 Ready 3요소 검증만 건너뛴다. 일반 등록으로 done을 지정하는 것은 항상 막는다.
        enforceLifecycleGuard: true,
        lang,
      });
      const createdHints = buildTaskHintOutput(store, created, null, tr, lang);
      const createdWarnings = buildTaskWarningOutput(store, created, lang, { rootDir, previousStatus: null, changed: true });
      emitOutput(
        flags,
        { ok: true, task: created, ...createdHints.json, ...createdWarnings.json },
        [
          tr('dbCli.taskCreated', {
            code: created.code,
            title: created.title,
            status: toDisplayStatus(created.status, lang),
          }),
          ...createdHints.lines,
          ...createdWarnings.lines,
        ]
      );
      return 0;
    }

    if (sub === 'update') {
      const id = positionals[1] || flags.id;
      if (!id) {
        emitError(flags, tr('dbCli.missingArg', { arg: '<idOrCode>' }));
        return 1;
      }
      const existing = store.getTask(id);
      if (!existing || existing.deletedAt) {
        emitError(flags, tr('dbCli.notFound', { id }));
        return 1;
      }

      const stdinData = flags.stdin ? readJsonFromStdin(tr) : {};
      const payload = {
        uid: existing.uid,
        code: existing.code,
        ...stdinData,
        ...(flags.title !== undefined ? { title: flags.title } : {}),
        ...(flags.status !== undefined ? { status: flags.status } : {}),
        ...(flags.purpose !== undefined ? { purpose: flags.purpose } : {}),
        ...(flags.results.length > 0 ? { results: flags.results } : {}),
        ...(flags.targets.length > 0 ? { targets: flags.targets } : {}),
        ...(flags.group !== undefined ? { groupName: flags.group } : {}),
        ...(flags.parent !== undefined ? { parentCode: flags.parent } : {}),
        ...(flags.owner !== undefined ? { owner: flags.owner } : {}),
      };

      const updated = store.upsertTask(payload, {
        skipValidation: Boolean(flags['skip-validation']),
        enforceSubtaskGuard: true,
        // --skip-validation은 Ready 3요소 검증만 건너뛴다. 일반 수정으로 done을 지정하는 것은 항상 막는다.
        enforceLifecycleGuard: true,
        lang,
      });
      const updatedHints = buildTaskHintOutput(store, updated, existing.status, tr, lang);
      const updatedWarnings = buildTaskWarningOutput(store, updated, lang, {
        rootDir,
        previousStatus: existing.status,
        changed: payload.results !== undefined || payload.targets !== undefined,
      });
      emitOutput(
        flags,
        { ok: true, task: updated, ...updatedHints.json, ...updatedWarnings.json },
        [
          tr('dbCli.taskUpdated', {
            code: updated.code,
            title: updated.title,
            status: toDisplayStatus(updated.status, lang),
          }),
          ...updatedHints.lines,
          ...updatedWarnings.lines,
        ]
      );
      return 0;
    }

    if (sub === 'complete') {
      const id = positionals[1] || flags.id;
      if (!id) {
        emitError(flags, tr('dbCli.missingArg', { arg: '<idOrCode>' }));
        return 1;
      }
      const sha = flags.sha !== undefined ? String(flags.sha) : null;
      // Git 커밋 완료는 ready·3요소·실제 커밋 SHA를, 수동·상위 완료는 --approved(와 수동은 --reason)를 요구한다.
      const completed = store.completeTask(id, sha, {
        lang,
        enforceCompletionPolicy: true,
        completion: {
          type: flags.type,
          reason: flags.reason,
          approved: Boolean(flags.approved),
        },
      });
      const releasedOnComplete = releasedJoinWarnings(store, lang);
      emitOutput(flags, { ok: true, task: completed, ...(releasedOnComplete.length ? { warnings: releasedOnComplete } : {}) }, [
        ...releasedOnComplete.map((w) => w.message),
        tr('dbCli.taskCompleted', {
          code: completed.code,
          title: completed.title,
          sha: completed.commitSha || 'Non-Git',
        }) + (completed.completionType ? ` [${completed.completionType}]` : ''),
        // acm commit과 같이 원격이 있는 commit 유형 완료는 '커밋 완료(푸시 대기)'임을 안내한다.
        completed.pushState === 'pending' ? tr('groupStatus.pushPendingHint', { tskId: completed.code }) : null,
      ]);
      return 0;
    }

    if (sub === 'pushed') {
      const id = positionals[1] || flags.id;
      if (!id) {
        emitError(flags, tr('dbCli.missingArg', { arg: '<idOrCode>' }));
        return 1;
      }
      if (typeof store.markTaskPushed !== 'function') {
        emitError(flags, tr('dbCli.taskPushedUnsupported'));
        return 1;
      }
      const sha = flags.sha !== undefined ? String(flags.sha).trim() : '';
      const pushed = store.markTaskPushed(id, { lang, ...(sha ? { commitSha: sha } : {}) });
      emitOutput(
        flags,
        { ok: true, task: pushed },
        tr('dbCli.taskPushed', {
          code: pushed.code,
          title: pushed.title,
          sha: pushed.commitSha ? String(pushed.commitSha).slice(0, 7) : '-',
        })
      );
      return 0;
    }

    if (sub === 'reorder') {
      const parentId = positionals[1] || flags.parent || flags.id;
      if (!parentId) {
        emitError(flags, tr('dbCli.missingArg', { arg: '<parentIdOrCode>' }));
        return 1;
      }
      if (typeof store.reorderSubtasks !== 'function') {
        emitError(flags, tr('storage.subtaskReorderUnsupported'));
        return 1;
      }
      const stdinData = flags.stdin ? readJsonFromStdin(tr) : {};
      const orderFromFlag =
        flags.order !== undefined
          ? String(flags.order)
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : null;
      const orderFromPos = positionals.slice(2).map((s) => String(s).trim()).filter(Boolean);
      const spec = {};
      if (flags.reset || stdinData.reset === true) {
        spec.reset = true;
      }
      if (orderFromFlag && orderFromFlag.length > 0) {
        spec.orderedIds = orderFromFlag;
      } else if (orderFromPos.length > 0) {
        spec.orderedIds = orderFromPos;
      } else if (Array.isArray(stdinData.orderedIds)) {
        spec.orderedIds = stdinData.orderedIds;
      }
      const moveId = flags.move !== undefined ? String(flags.move).trim() : stdinData.moveId;
      if (moveId) {
        spec.moveId = moveId;
      }
      if (flags.before !== undefined) spec.beforeId = String(flags.before).trim();
      else if (stdinData.beforeId !== undefined) spec.beforeId = stdinData.beforeId;
      if (flags.after !== undefined) spec.afterId = String(flags.after).trim();
      else if (stdinData.afterId !== undefined) spec.afterId = stdinData.afterId;
      if (flags.index !== undefined) spec.index = Number(flags.index);
      else if (stdinData.index !== undefined) spec.index = Number(stdinData.index);

      const reordered = store.reorderSubtasks(parentId, spec, { lang });
      const header = reordered.reset
        ? tr('dbCli.taskReorderReset', { parent: reordered.parent.code, count: reordered.subtasks.length })
        : tr('dbCli.taskReordered', { parent: reordered.parent.code, count: reordered.subtasks.length });
      const lines = [
        header,
        ...reordered.subtasks.map(
          (s, idx) => `  #${idx + 1} [${toTaskDisplayStatus(s, lang)}] ${s.code}: ${s.title}`
        ),
      ];
      emitOutput(
        flags,
        {
          ok: true,
          parent: reordered.parent,
          subtasks: reordered.subtasks,
          reset: Boolean(reordered.reset),
        },
        lines
      );
      return 0;
    }

    if (sub === 'delete' || sub === 'rm' || sub === 'remove') {
      const id = positionals[1] || flags.id;
      if (!id) {
        emitError(flags, tr('dbCli.missingArg', { arg: '<idOrCode>' }));
        return 1;
      }
      const target = store.getTask(id);
      if (!target || target.deletedAt) {
        emitError(flags, tr('dbCli.notFound', { id }));
        return 1;
      }
      if (!isTaskDeletable(target)) {
        emitError(
          flags,
          tr('storage.taskDeleteStatusBlocked', {
            code: target.code,
            status: toDisplayStatus(target.status, lang),
          })
        );
        return 1;
      }

      const notice = getTaskDeleteNonRevertNotice(lang);
      const childSubtasks = store.listTasks({ includeDone: true, includeArchived: true, parentUid: target.uid });
      const activeChildren = childSubtasks.filter((c) => !isTaskDeletable(c));
      if (activeChildren.length > 0) {
        emitError(
          flags,
          tr('storage.taskDeleteActiveSubtasksBlocked', {
            code: target.code,
            children: activeChildren.map((c) => c.code).join(', '),
          })
        );
        return 1;
      }
      const detachNotice =
        childSubtasks.length > 0
          ? tr('dbCli.taskDeleteDetachNotice', { count: childSubtasks.length })
          : null;
      const doneWarning =
        target.status === 'done'
          ? tr('storage.taskDeleteDoneWarning', {
              code: target.code,
              shaSuffix: target.commitSha ? ` (SHA: ${String(target.commitSha).slice(0, 7)})` : '',
            })
          : null;

      if (!flags.yes) {
        if (flags.json) {
          console.error(
            JSON.stringify(
              {
                ok: false,
                deleted: false,
                requiresConfirmation: true,
                task: {
                  uid: target.uid,
                  code: target.code,
                  title: target.title,
                  status: target.status,
                  commitSha: target.commitSha || null,
                  subtaskCount: childSubtasks.length,
                },
                notice,
                detachNotice,
                warning: doneWarning,
                error: tr('dbCli.taskDeleteNeedsYes', {
                  code: target.code,
                  title: target.title,
                }),
              },
              null,
              2
            )
          );
          return 1;
        }
        if (!isInteractiveTerminal()) {
          emitError(
            flags,
            tr('dbCli.taskDeleteNeedsYes', {
              code: target.code,
              title: target.title,
            })
          );
          return 1;
        }

        console.log(
          tr('dbCli.taskDeleteConfirmHeader', {
            code: target.code,
            title: target.title,
            status: toDisplayStatus(target.status, lang),
          })
        );
        console.log(`  ${notice}`);
        if (detachNotice) {
          console.log(`  ${detachNotice}`);
        }
        if (doneWarning) {
          console.log(`  ${doneWarning}`);
        }
        const confirmed = await promptDeleteConfirm(tr);
        if (!confirmed) {
          console.log(tr('dbCli.taskDeleteCancelled', { code: target.code }));
          return 0;
        }
      }

      const deleted = store.deleteTask(target.uid, { lang });
      const releasedOnDelete = releasedJoinWarnings(store, lang);
      emitOutput(
        flags,
        { ok: true, deleted: true, task: deleted, notice, ...(releasedOnDelete.length ? { warnings: releasedOnDelete } : {}) },
        [
          tr('dbCli.taskDeleted', {
            code: deleted.code,
            title: deleted.title,
            status: toDisplayStatus(deleted.status, lang),
          }),
          ...releasedOnDelete.map((w) => w.message),
        ]
      );
      return 0;
    }

    if (sub === 'lease') {
      const id = positionals[1] || flags.id;
      if (!id) {
        emitError(flags, tr('dbCli.missingArg', { arg: '<idOrCode>' }));
        return 1;
      }
      const stdinData = flags.stdin ? readJsonFromStdin(tr) : {};
      const owner = flags.owner || stdinData.owner || '';

      if (flags.release) {
        const res = store.releaseLease(id, owner, { force: Boolean(flags.force), lang });
        if (flags.json) {
          emitOutput(flags, { ok: res.released, ...res });
        } else if (res.released) {
          console.log(tr('dbCli.leaseReleased', { code: res.code }));
        } else {
          console.log(
            tr('dbCli.leaseBusy', {
              code: res.code,
              holder: res.holder,
              expiresAt: '-',
            })
          );
        }
        return res.released ? 0 : 1;
      }

      if (!owner) {
        emitError(flags, tr('dbCli.missingArg', { arg: '--owner' }));
        return 1;
      }
      const ttl = flags.ttl ? Number(flags.ttl) : 600;
      const res = store.acquireLease(id, owner, ttl, { lang });
      if (flags.json) {
        emitOutput(flags, { ok: res.acquired, ...res });
      } else if (res.acquired) {
        console.log(
          tr('dbCli.leaseAcquired', {
            code: res.code,
            owner: res.owner,
            expiresAt: res.expiresAt,
          })
        );
      } else {
        console.log(
          tr('dbCli.leaseBusy', {
            code: res.code,
            holder: res.holder,
            expiresAt: res.expiresAt,
          })
        );
      }
      return res.acquired ? 0 : 1;
    }
  } finally {
    store.close();
  }
  return 0;
}

function promptPatternDeleteConfirm(tr) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      rl.close();
      resolve(Boolean(val));
    };
    rl.on('SIGINT', () => finish(false));
    rl.on('close', () => finish(false));
    rl.question(tr('dbCli.patternDeleteConfirmPrompt'), (answer) => {
      const trimmed = String(answer || '').trim().toLowerCase();
      finish(trimmed === 'y' || trimmed === 'yes');
    });
  });
}

function formatPatternSourceBadge(item) {
  if (!item || !item.source) return '';
  if (item.source === 'global') return '[global] ';
  if (item.source === 'mirror') return `[mirror:${item.projectId}] `;
  if (item.source === 'project') return `[project:${item.projectName || item.projectId}] `;
  return '';
}

async function handlePatternCommand(rootDir, positionals, flags, lang, tr) {
  if (flags.help) {
    console.log(tr('dbCli.patternHelp'));
    return 0;
  }

  const rawSub = positionals[0] ? String(positionals[0]).toLowerCase() : 'list';
  const sub = rawSub === 'rm' || rawSub === 'remove' ? 'delete' : rawSub;
  const validSubs = new Set(['list', 'show', 'add', 'promote', 'delete']);
  if (!validSubs.has(sub)) {
    emitError(flags, tr('dbCli.unknownSubcommand', { command: 'pattern', subcommand: rawSub }));
    return 1;
  }

  if (sub === 'list') {
    let allProjects = Boolean(flags['all-projects']);
    let listScope = 'project';
    if (allProjects) {
      listScope = 'all';
    } else if (flags.global) {
      listScope = 'global';
    } else if (flags['include-global']) {
      listScope = 'all';
    } else if (flags.scope !== undefined) {
      const norm = String(flags.scope).trim().toLowerCase();
      if (norm === 'project' || norm === 'local') listScope = 'project';
      else if (norm === 'global') listScope = 'global';
      else if (norm === 'all') listScope = 'all';
      else if (norm === 'all-projects') {
        listScope = 'all';
        allProjects = true;
      } else {
        emitError(flags, tr('dbCli.invalidScope', { scope: flags.scope }));
        return 1;
      }
    }

    const res = listPatternsAcrossScopes(rootDir, {
      scope: listScope,
      allProjects,
      category: flags.category,
      includeSuperseded: Boolean(flags['include-superseded']),
      projectFilter: flags.project || flags['project-id'] || null,
      lang,
    });

    const isDefaultProjectOnly =
      listScope === 'project' && !allProjects && !flags.project && !flags['project-id'];
    if (flags.json) {
      if (isDefaultProjectOnly) {
        emitOutput(flags, { provider: res.provider, count: res.count, patterns: res.patterns });
      } else {
        emitOutput(flags, {
          provider: res.provider,
          scope: res.scope,
          allProjects,
          count: res.count,
          sources: res.sources,
          patterns: res.patterns,
        });
      }
      return 0;
    }

    if (isDefaultProjectOnly) {
      console.log(tr('dbCli.patternListHeader', { provider: res.provider, count: res.count }));
    } else if (listScope === 'global') {
      console.log(tr('dbCli.patternListGlobalHeader', { provider: res.provider, count: res.count }));
    } else {
      console.log(tr('dbCli.patternListAllHeader', { scope: res.scope, count: res.count }));
    }

    if (res.patterns.length === 0) {
      console.log(`  ${tr('dbCli.noResults')}`);
      return 0;
    }
    for (const p of res.patterns) {
      const badge = isDefaultProjectOnly ? '' : formatPatternSourceBadge(p);
      console.log(`- ${badge}${p.code} [${p.category}] (v${p.version}): ${p.title}`);
    }
    return 0;
  }

  if (sub === 'show') {
    const id = positionals[1] || flags.id;
    if (!id) {
      emitError(flags, tr('dbCli.missingArg', { arg: '<idOrCode>' }));
      return 1;
    }

    let showScope = 'auto';
    if (flags.global) {
      showScope = 'global';
    } else if (flags.scope !== undefined) {
      const norm = String(flags.scope).trim().toLowerCase();
      if (norm === 'auto') showScope = 'auto';
      else if (norm === 'project' || norm === 'local') showScope = 'project';
      else if (norm === 'global') showScope = 'global';
      else {
        emitError(flags, tr('dbCli.invalidScope', { scope: flags.scope }));
        return 1;
      }
    }

    let pattern = null;
    if (showScope === 'project' || showScope === 'auto') {
      const hasProjectDir =
        isAcmWorkspace(rootDir) || fs.existsSync(path.join(rootDir, '.agents'));
      if (showScope === 'project' || hasProjectDir) {
        const store = createMemoryStore(rootDir, { lang, skipProjection: true });
        try {
          pattern = store.getPattern(id);
          if (pattern && !pattern.deletedAt) pattern = openPattern(store, pattern);
        } finally {
          store.close();
        }
      }
    }

    if (
      (!pattern || pattern.deletedAt) &&
      (showScope === 'global' ||
        (showScope === 'auto' && shouldAllowImplicitGlobalFallback(rootDir)))
    ) {
      const gs = openGlobalStore({ lang });
      try {
        pattern = gs.getPattern(id);
      } finally {
        gs.close();
      }
    }

    if (!pattern || pattern.deletedAt) {
      emitError(flags, tr('dbCli.notFound', { id }));
      return 1;
    }

    emitOutput(flags, pattern, [
      `${pattern.code} (v${pattern.version}): ${pattern.title}`,
      `  UID       : ${pattern.uid}`,
      `  Scope     : ${pattern.scope || 'shared'}`,
      `  Author    : ${pattern.author || '-'}`,
      `  Category  : ${pattern.category || '-'}`,
      `  Summary   : ${pattern.summary || '-'}`,
      `  Symptom   : ${pattern.symptom || '-'}`,
      `  Solution  : ${pattern.solution || '-'}`,
      `  Files     : ${pattern.relatedFiles.length ? pattern.relatedFiles.join(', ') : '-'}`,
      `  Tags      : ${pattern.tags.length ? pattern.tags.join(', ') : '-'}`,
    ]);
    return 0;
  }

  if (sub === 'add') {
    const stdinData = flags.stdin ? readJsonFromStdin(tr) : {};
    const title =
      flags.title !== undefined
        ? String(flags.title)
        : stdinData.title !== undefined
          ? String(stdinData.title)
          : positionals.slice(1).join(' ').trim();

    const rawScope = flags.global
      ? 'global'
      : flags.scope !== undefined
        ? flags.scope
        : stdinData.scope;
    let normScope;
    if (rawScope !== undefined && rawScope !== null && String(rawScope).trim() !== '') {
      normScope = String(rawScope).trim().toLowerCase();
      if (!['shared', 'local', 'global'].includes(normScope)) {
        emitError(flags, tr('dbCli.invalidScope', { scope: rawScope }));
        return 1;
      }
    }

    const relatedFiles =
      flags.files.length > 0 ? flags.files : normalizeInputArray(stdinData.relatedFiles);
    const tags = flags.tags.length > 0 ? flags.tags : normalizeInputArray(stdinData.tags);

    const payload = {
      ...stdinData,
      ...(title ? { title } : {}),
      ...(flags.category !== undefined ? { category: flags.category } : {}),
      ...(flags.summary !== undefined ? { summary: flags.summary } : {}),
      ...(flags.symptom !== undefined ? { symptom: flags.symptom } : {}),
      ...(flags.solution !== undefined ? { solution: flags.solution } : {}),
      ...(relatedFiles.length > 0 || stdinData.relatedFiles !== undefined ? { relatedFiles } : {}),
      ...(tags.length > 0 || stdinData.tags !== undefined ? { tags } : {}),
      ...(flags.supersedes !== undefined ? { supersedesCode: flags.supersedes } : {}),
      ...(flags.author !== undefined ? { author: flags.author } : {}),
      ...(normScope ? { scope: normScope } : {}),
    };

    if (normScope === 'global') {
      const cfg = loadConfig(rootDir);
      const gs = openGlobalStore({
        lang,
        defaultAuthor: resolveDefaultAuthor(cfg),
      });
      try {
        const saved = gs.upsertPattern(payload);
        emitOutput(
          flags,
          { ok: true, scope: 'global', storePath: gs.storePath, pattern: saved },
          tr('dbCli.patternSavedGlobal', {
            code: saved.code,
            version: saved.version,
            title: saved.title,
            path: gs.storePath,
          })
        );
        return 0;
      } finally {
        gs.close();
      }
    }

    const store = createMemoryStore(rootDir, { lang });
    try {
      const saved = store.upsertPattern(payload, { lang });
      emitOutput(
        flags,
        { ok: true, pattern: saved },
        tr('dbCli.patternSaved', {
          code: saved.code,
          version: saved.version,
          title: saved.title,
        })
      );
      return 0;
    } finally {
      store.close();
    }
  }

  if (sub === 'promote') {
    const id = positionals[1] || flags.id;
    if (!id) {
      emitError(flags, tr('dbCli.missingArg', { arg: '<idOrCode>' }));
      return 1;
    }

    const store = createMemoryStore(rootDir, { lang, skipProjection: true });
    let src;
    try {
      src = store.getPattern(id);
    } finally {
      store.close();
    }
    if (!src || src.deletedAt) {
      emitError(flags, tr('dbCli.notFound', { id }));
      return 1;
    }

    const cfg = loadConfig(rootDir);
    const gs = openGlobalStore({
      lang,
      defaultAuthor: resolveDefaultAuthor(cfg),
    });
    try {
      const saved = gs.upsertPattern({
        title: src.title,
        category: src.category,
        summary: src.summary,
        symptom: src.symptom,
        solution: src.solution,
        relatedFiles: src.relatedFiles,
        tags: src.tags,
        author: flags.author !== undefined ? flags.author : src.author,
        provenance: src.provenance || 'user',
        scope: 'global',
        ...(flags.supersedes !== undefined ? { supersedesCode: flags.supersedes } : {}),
      });
      emitOutput(
        flags,
        {
          ok: true,
          promotedFrom: src.code,
          scope: 'global',
          storePath: gs.storePath,
          pattern: saved,
        },
        tr('dbCli.patternPromoted', {
          fromCode: src.code,
          code: saved.code,
          title: saved.title,
          path: gs.storePath,
        })
      );
      return 0;
    } finally {
      gs.close();
    }
  }

  // sub === 'delete'
  const isGlobalDelete =
    Boolean(flags.global) || String(flags.scope || '').trim().toLowerCase() === 'global';
  if (!isGlobalDelete) {
    emitError(flags, tr('dbCli.patternDeleteGlobalOnly'));
    return 1;
  }

  const id = positionals[1] || flags.id;
  if (!id) {
    emitError(flags, tr('dbCli.missingArg', { arg: '<idOrCode>' }));
    return 1;
  }

  const gs = openGlobalStore({ lang });
  try {
    const target = gs.getPattern(id);
    if (!target || target.deletedAt) {
      emitError(flags, tr('dbCli.notFound', { id }));
      return 1;
    }

    if (!flags.yes && !flags.force) {
      if (flags.json) {
        console.error(
          JSON.stringify(
            {
              ok: false,
              deleted: false,
              requiresConfirmation: true,
              scope: 'global',
              pattern: {
                uid: target.uid,
                code: target.code,
                title: target.title,
                version: target.version,
              },
              error: tr('dbCli.patternDeleteNeedsYes', {
                code: target.code,
                title: target.title,
              }),
            },
            null,
            2
          )
        );
        return 1;
      }
      if (!isInteractiveTerminal()) {
        emitError(
          flags,
          tr('dbCli.patternDeleteNeedsYes', {
            code: target.code,
            title: target.title,
          })
        );
        return 1;
      }
      const confirmed = await promptPatternDeleteConfirm(tr);
      if (!confirmed) {
        console.log(tr('dbCli.patternDeleteCancelled', { code: target.code }));
        return 0;
      }
    }

    const deleted = gs.deletePattern(target.uid, { lang });
    emitOutput(
      flags,
      { ok: true, deleted: true, scope: 'global', pattern: deleted },
      tr('dbCli.patternDeletedGlobal', {
        code: deleted.code,
        title: deleted.title,
      })
    );
    return 0;
  } finally {
    gs.close();
  }
}

function handleAdrCommand(rootDir, positionals, flags, lang, tr) {
  if (flags.help) {
    console.log(tr('dbCli.adrHelp'));
    return 0;
  }

  const sub = positionals[0] ? String(positionals[0]).toLowerCase() : 'list';
  const validSubs = new Set(['list', 'show', 'add']);
  if (!validSubs.has(sub)) {
    emitError(flags, tr('dbCli.unknownSubcommand', { command: 'adr', subcommand: sub }));
    return 1;
  }

  const store = createMemoryStore(rootDir, { lang });
  try {
    if (sub === 'list') {
      const limit = flags.limit ? Number(flags.limit) : 0;
      const adrs = store.listAdrs({ limit });
      if (flags.json) {
        emitOutput(flags, { provider: store.providerName, count: adrs.length, adrs });
        return 0;
      }
      console.log(tr('dbCli.adrListHeader', { provider: store.providerName, count: adrs.length }));
      if (adrs.length === 0) {
        console.log(`  ${tr('dbCli.noResults')}`);
        return 0;
      }
      for (const a of adrs) {
        console.log(`- ${a.code} [${a.date}]: ${a.title}`);
      }
      return 0;
    }

    if (sub === 'show') {
      const id = positionals[1] || flags.id;
      if (!id) {
        emitError(flags, tr('dbCli.missingArg', { arg: '<idOrCode>' }));
        return 1;
      }
      const adr = store.getAdr(id);
      if (!adr) {
        emitError(flags, tr('dbCli.notFound', { id }));
        return 1;
      }
      recordUsage(store, 'open', [{ kind: 'adr', code: adr.code }]);
      emitOutput(flags, adr, [
        `${adr.code} [${adr.date}]: ${adr.title}`,
        `  UID      : ${adr.uid}`,
        `  Author   : ${adr.author || '-'}`,
        `  Summary  : ${adr.summary || '-'}`,
        `  Area     : ${adr.relatedArea || '-'}`,
        `  Task     : ${adr.relatedTaskCode || '-'} (${adr.branch || 'main'})`,
        `  Context  : ${adr.context || '-'}`,
        `  Decision : ${adr.decision || '-'}`,
        `  Impact   : ${adr.impact || '-'}`,
      ]);
      return 0;
    }

    if (sub === 'add') {
      const stdinData = flags.stdin ? readJsonFromStdin(tr) : {};
      const title =
        flags.title !== undefined
          ? String(flags.title)
          : stdinData.title !== undefined
            ? String(stdinData.title)
            : positionals.slice(1).join(' ').trim();

      const payload = {
        ...stdinData,
        ...(title ? { title } : {}),
        ...(flags.date !== undefined ? { date: flags.date } : {}),
        ...(flags.summary !== undefined ? { summary: flags.summary } : {}),
        ...(flags.area !== undefined ? { relatedArea: flags.area } : {}),
        ...(flags.task !== undefined ? { relatedTaskCode: flags.task } : {}),
        ...(flags.branch !== undefined ? { branch: flags.branch } : {}),
        ...(flags.context !== undefined ? { context: flags.context } : {}),
        ...(flags.decision !== undefined ? { decision: flags.decision } : {}),
        ...(flags.impact !== undefined ? { impact: flags.impact } : {}),
        ...(flags.author !== undefined ? { author: flags.author } : {}),
      };

      const saved = store.upsertAdr(payload, { lang });
      emitOutput(
        flags,
        { ok: true, adr: saved },
        tr('dbCli.adrSaved', {
          code: saved.code,
          date: saved.date,
          title: saved.title,
        })
      );
      return 0;
    }
  } finally {
    store.close();
  }
  return 0;
}

function handleSearchCommand(rootDir, positionals, flags, lang, tr) {
  if (flags.help) {
    console.log(tr('dbCli.searchHelp'));
    return 0;
  }

  const query = flags.query !== undefined ? String(flags.query) : positionals.join(' ').trim();
  if (!query) {
    emitError(flags, tr('dbCli.missingArg', { arg: '<query>' }));
    return 1;
  }

  const kind = flags.kind || 'all';
  const limit = flags.limit ? Number(flags.limit) : 10;
  const tokenBudget = flags.budget
    ? Number(flags.budget)
    : flags['token-budget']
      ? Number(flags['token-budget'])
      : 0;

  const detail = normalizeSearchDetail(flags.detail, 'full', lang);
  const { searchScope, includeGlobal } = normalizeSearchScope(flags.scope, { ...flags, lang });
  const projectFilter = flags.project || flags['project-id'] || null;

  // 예산은 저장소 검색이 아니라 실제 출력 크기를 기준으로 아래에서 적용한다.
  const res = searchAcrossScopes(rootDir, query, {
    kind,
    limit,
    searchScope,
    includeGlobal,
    projectFilter,
    lang,
  });

  const isDefaultProjectOnly =
    searchScope === 'project' && !includeGlobal && !projectFilter;

  if (flags.json) {
    const base = isDefaultProjectOnly
      ? { provider: res.provider, query }
      : {
          provider: res.provider,
          searchScope: res.searchScope,
          includeGlobal: res.includeGlobal,
          query,
          sources: res.sources,
        };
    // 기본 출력(full)은 기존 형식을 그대로 유지한다.
    if (detail !== 'full') base.detail = detail;
    const response = buildSearchResponse(base, res.results, { query, detail, tokenBudget });
    emitOutput(flags, response);
    // --json의 기본값도 전체 기록이므로, detail=full을 직접 지정했을 때만 상세 열람으로 본다.
    recordSearchUsageAt(rootDir, response.results, { opened: Boolean(flags.detail) && detail === 'full' });
    return 0;
  }

  const render = (results, omitted) => {
    const lines = [];
    if (isDefaultProjectOnly) {
      lines.push(tr('dbCli.searchHeader', { query, count: results.length }));
    } else {
      const scopeLabel =
        res.searchScope === 'project' && res.includeGlobal ? 'project+global' : res.searchScope;
      lines.push(tr('dbCli.searchScopeHeader', { query, scope: scopeLabel, count: results.length }));
    }
    for (const r of results) {
      const badge = isDefaultProjectOnly ? '' : formatPatternSourceBadge(r);
      lines.push(`- ${badge}[${r.kind}] ${r.code}: ${r.title}`);
    }
    if (omitted > 0) lines.push(`  ${tr('dbCli.searchOmitted', { count: omitted })}`);
    else if (results.length === 0) lines.push(`  ${tr('dbCli.noResults')}`);
    return `${lines.join('\n')}\n`;
  };
  const packed = packWithinBudget(res.results, tokenBudget, render);
  console.log(render(packed.items, packed.omitted).trimEnd());
  recordSearchUsageAt(rootDir, packed.items);
  return 0;
}

function handleMigrateCommand(rootDir, flags, lang, tr) {
  if (flags.help) {
    console.log(tr('dbCli.migrateHelp'));
    return 0;
  }

  if (!flags.to) {
    emitError(flags, tr('dbCli.missingArg', { arg: '--to=<sqlite|markdown>' }));
    return 1;
  }
  const targetProvider = normalizeStorageProvider(flags.to);
  if (!targetProvider) {
    emitError(flags, tr('dbCli.invalidTargetProvider', { to: flags.to }));
    return 1;
  }

  const currentConfig = loadConfig(rootDir);
  const fromProvider = (currentConfig.storage && currentConfig.storage.provider) || 'markdown';
  const isDryRun = Boolean(flags['dry-run']);

  if (targetProvider === 'sqlite') {
    if (!isNodeSqliteAvailable()) {
      throw new Error(tr('storage.sqliteRequired', { version: process.version }));
    }

    if (isDryRun) {
      const { taskFile, completedFile } = resolveTaskFiles(rootDir);
      const counts = {
        tasks: parseTaskMdFile(taskFile).length,
        completedTasks: parseTaskCompletedMdFile(completedFile).length,
        patterns: parsePatternsFromMd(rootDir).length,
        adrs: parseAdrsFromMd(rootDir).length,
      };
      emitOutput(
        flags,
        { ok: true, dryRun: true, from: fromProvider, to: 'sqlite', ...counts },
        tr('dbCli.migrateDryRun', { from: fromProvider, to: 'sqlite', ...counts })
      );
      return 0;
    }

    const nextConfig = {
      ...currentConfig,
      language: currentConfig.language || lang,
      storage: {
        ...currentConfig.storage,
        provider: 'sqlite',
      },
    };
    const sqliteStore = createMemoryStore(rootDir, {
      provider: 'sqlite',
      config: nextConfig,
      skipProjection: true,
      lang,
    });
    let counts;
    try {
      counts = importMarkdownToStore(rootDir, sqliteStore);
    } finally {
      sqliteStore.close();
    }

    saveConfig(rootDir, nextConfig);
    updateMetaStorageProvider(rootDir, 'sqlite');
    try {
      syncRulesFromCurrentConfig(rootDir, { silent: true, config: nextConfig });
    } catch (_) {}

    emitOutput(
      flags,
      { ok: true, from: fromProvider, to: 'sqlite', ...counts },
      [
        fromProvider === 'sqlite' ? tr('dbCli.migrateAlready', { to: 'sqlite' }) : null,
        tr('dbCli.migrateDone', { to: 'sqlite', ...counts }),
      ]
    );
    return 0;
  }

  // targetProvider === 'markdown'
  const sourceStore = createMemoryStore(rootDir, {
    config: currentConfig,
    skipProjection: true,
    lang,
  });
  let counts;
  try {
    const activeCount = sourceStore.listTasks({ includeDone: false }).length;
    const totalTasks = sourceStore.listTasks({ includeDone: true }).length;
    counts = {
      tasks: activeCount,
      completedTasks: Math.max(0, totalTasks - activeCount),
      patterns: sourceStore.listPatterns().length,
      adrs: sourceStore.listAdrs().length,
    };

    if (isDryRun) {
      emitOutput(
        flags,
        { ok: true, dryRun: true, from: fromProvider, to: 'markdown', ...counts },
        tr('dbCli.migrateDryRun', { from: fromProvider, to: 'markdown', ...counts })
      );
      return 0;
    }

    exportStoreToMarkdown(rootDir, sourceStore, { lang });
  } finally {
    sourceStore.close();
  }

  const nextConfig = {
    ...currentConfig,
    language: currentConfig.language || lang,
    storage: {
      ...currentConfig.storage,
      provider: 'markdown',
    },
  };
  saveConfig(rootDir, nextConfig);
  updateMetaStorageProvider(rootDir, 'markdown');
  try {
    syncRulesFromCurrentConfig(rootDir, { silent: true, config: nextConfig });
  } catch (_) {}

  emitOutput(
    flags,
    { ok: true, from: fromProvider, to: 'markdown', ...counts },
    [
      fromProvider === 'markdown' ? tr('dbCli.migrateAlready', { to: 'markdown' }) : null,
      tr('dbCli.migrateDone', { to: 'markdown', ...counts }),
    ]
  );
  return 0;
}

function handleExportCommand(rootDir, flags, lang, tr) {
  if (flags.help) {
    console.log(tr('dbCli.exportHelp'));
    return 0;
  }

  const rawFmt = (flags.format || 'json').toLowerCase();
  const format = rawFmt === 'markdown' ? 'md' : rawFmt;
  if (format !== 'json' && format !== 'md' && format !== 'html') {
    emitError(flags, tr('dbCli.invalidFormat', { format: flags.format }));
    return 1;
  }

  if (format === 'html') {
    const scrubSecrets = !flags['no-scrub'];
    const snapshot = buildViewerSnapshot(rootDir, { scrubSecrets, lang });
    const html = renderViewerHtml({
      mode: 'snapshot',
      lang,
      readOnly: true,
      snapshot,
    });
    if (flags.out) {
      const outPath = path.resolve(rootDir, flags.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, html, 'utf-8');
      emitOutput(
        flags,
        {
          ok: true,
          format: 'html',
          out: outPath,
          scrubbed: snapshot.scrubbed,
          redactedCount: snapshot.redactedCount,
          counts: snapshot.overview.counts,
        },
        tr('dbCli.exportHtmlDone', { out: outPath })
      );
      return 0;
    }
    console.log(html);
    return 0;
  }

  const store = createMemoryStore(rootDir, { lang, skipProjection: true });
  try {
    if (format === 'md') {
      const targetOut = flags.out ? path.resolve(rootDir, flags.out) : rootDir;
      const files = exportStoreToMarkdown(targetOut, store, { lang });
      emitOutput(
        flags,
        { ok: true, format: 'md', out: targetOut, files },
        tr('dbCli.exportMdDone', { out: targetOut })
      );
      return 0;
    }

    const snapshot = store.exportSnapshot({ includeDeleted: Boolean(flags['include-deleted']) });
    if (flags.out) {
      const outPath = path.resolve(rootDir, flags.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2) + '\n', 'utf-8');
      emitOutput(
        flags,
        {
          ok: true,
          format: 'json',
          out: outPath,
          counts: {
            tasks: snapshot.tasks.length,
            patterns: snapshot.patterns.length,
            adrs: snapshot.adrs.length,
          },
        },
        tr('dbCli.exportJsonDone', { out: outPath })
      );
      return 0;
    }

    console.log(JSON.stringify(snapshot, null, 2));
    return 0;
  } finally {
    store.close();
  }
}

function handleImportCommand(rootDir, positionals, flags, lang, tr) {
  if (flags.help) {
    console.log(tr('dbCli.importHelp'));
    return 0;
  }

  const strategy = (flags.strategy || 'merge').toLowerCase();
  if (!['merge', 'skip', 'replace'].includes(strategy)) {
    emitError(flags, tr('dbCli.invalidStrategy', { strategy: flags.strategy }));
    return 1;
  }

  const fileArg = positionals[0] || (flags.files && flags.files[0]) || (flags.stdin ? '-' : null);
  if (!fileArg) {
    emitError(flags, tr('dbCli.missingArg', { arg: '<file>' }));
    return 1;
  }

  let snapshot;
  if (fileArg === '-' || flags.stdin) {
    snapshot = readJsonFromStdin(tr);
  } else {
    const resolvedFile = path.resolve(rootDir, fileArg);
    if (!fs.existsSync(resolvedFile)) {
      emitError(flags, tr('dbCli.fileNotFound', { file: resolvedFile }));
      return 1;
    }
    snapshot = JSON.parse(fs.readFileSync(resolvedFile, 'utf-8'));
  }

  const store = createMemoryStore(rootDir, { lang });
  try {
    const counts = store.importSnapshot(snapshot, strategy, { lang });
    emitOutput(
      flags,
      { ok: true, strategy, ...counts },
      tr('dbCli.importDone', { strategy, ...counts })
    );
    return 0;
  } finally {
    store.close();
  }
}

function handleSyncCommand(rootDir, flags, lang, tr) {
  if (flags.help) {
    console.log(tr('dbCli.syncHelp'));
    return 0;
  }

  let direction = 'both';
  if (flags.status) direction = 'status';
  else if (flags.pull && !flags.push) direction = 'pull';
  else if (flags.push && !flags.pull) direction = 'push';

  const result = syncWithGitOrphan(rootDir, {
    direction,
    dryRun: Boolean(flags['dry-run']),
    branch: flags.branch,
    remote: flags.remote,
    autoScrub: flags['no-scrub'] ? false : flags.scrub ? true : undefined,
    lang,
  });

  if (flags.json) {
    emitOutput(flags, result);
    return 0;
  }

  if (result.skipped) {
    console.log(tr('dbCli.syncNonGitSkip'));
    return 0;
  }

  if (direction === 'status') {
    console.log(
      tr('dbCli.syncStatusHeader', {
        branch: result.branch,
        remote: result.remote,
        localSha: result.localBranchSha || '-',
        remoteSha: result.remoteSha || '-',
        lastSync: result.lastSyncCommit || '-',
      })
    );
    return 0;
  }

  if (result.redactedCount > 0) {
    console.log(
      tr('dbCli.syncScrubWarn', {
        count: result.redactedCount,
        types: (result.redactedTypes || []).join(', '),
      })
    );
  }

  if (result.dryRun) {
    console.log(tr('dbCli.syncDryRun', result));
  } else {
    console.log(tr('dbCli.syncDone', result));
  }
  return 0;
}

function resolveIdKindAndPrefix(rawKind) {
  const k = String(rawKind || 'task').trim().toLowerCase();
  if (k === 'task' || k === 'tsk' || k === 't') return { kind: 'task', prefix: 'TSK' };
  if (k === 'pattern' || k === 'pat' || k === 'p') return { kind: 'pattern', prefix: 'P' };
  if (k === 'adr' || k === 'log' || k === 'a') return { kind: 'adr', prefix: 'LOG' };
  return null;
}

function loadExistingCodesSet(rootDir, kind) {
  const codes = new Set();
  const agentsDir = path.join(rootDir, '.agents');
  if (!fs.existsSync(agentsDir)) return codes;

  let store = null;
  try {
    store = createMemoryStore(rootDir, { skipProjection: true });
    const items =
      kind === 'task'
        ? store.listTasks({ includeDone: true, includeDeleted: true })
        : kind === 'pattern'
          ? store.listPatterns({ includeSuperseded: true, includeDeleted: true })
          : store.listAdrs({ includeDeleted: true });
    for (const item of items) {
      if (item && item.code) codes.add(String(item.code).toUpperCase());
    }
  } catch (_) {
    // Fallback safely in uninitialized directories
  } finally {
    if (store) store.close();
  }
  return codes;
}

function handleIdCommand(rootDir, positionals, flags, _lang, tr) {
  if (flags.help) {
    console.log(tr('dbCli.idHelp'));
    return 0;
  }

  const rawKind = positionals[0] || flags.kind || 'task';
  const resolved = resolveIdKindAndPrefix(rawKind);
  if (!resolved) {
    emitError(flags, tr('dbCli.invalidIdKind', { kind: rawKind }));
    return 1;
  }

  let count = 1;
  if (flags.count !== undefined) {
    const parsedCount = Number(flags.count);
    if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 20) {
      emitError(flags, tr('dbCli.invalidIdCount', { count: flags.count }));
      return 1;
    }
    count = parsedCount;
  }

  const usedCodes = loadExistingCodesSet(rootDir, resolved.kind);
  const codes = [];
  for (let i = 0; i < count; i++) {
    let candidate = generateShortCode(resolved.prefix);
    while (usedCodes.has(candidate.toUpperCase())) {
      candidate = generateShortCode(resolved.prefix);
    }
    usedCodes.add(candidate.toUpperCase());
    codes.push(candidate);
  }

  emitOutput(flags, { ok: true, kind: resolved.kind, code: codes[0], codes }, codes);
  return 0;
}

function parseIntegerOption(raw, flagName, tr) {
  const str = typeof raw === 'string' ? raw.trim() : String(raw);
  if (!/^-?[0-9]+$/.test(str)) {
    throw new Error(tr('dbCli.invalidIntFlag', { flag: flagName, value: raw }));
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num < -1) {
    throw new Error(tr('dbCli.invalidIntFlag', { flag: flagName, value: raw }));
  }
  return num;
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function handleCompactCommand(rootDir, flags, lang, tr) {
  if (flags.help) {
    console.log(tr('dbCli.compactHelp'));
    return 0;
  }

  const compactOpts = {
    dryRun: Boolean(flags['dry-run']),
    vacuum: !Boolean(flags['no-vacuum']),
    exportArchive: Boolean(flags['export-archive']),
    lang,
  };

  if (flags.days !== undefined) {
    compactOpts.doneTaskFtsDays = parseIntegerOption(flags.days, '--days', tr);
  }
  if (flags['sync-log-max'] !== undefined) {
    compactOpts.syncLogMaxRows = parseIntegerOption(flags['sync-log-max'], '--sync-log-max', tr);
  }

  const store = createMemoryStore(rootDir, { lang });
  try {
    const result = store.compact(compactOpts);
    if (flags.json) {
      emitOutput(flags, result);
      return 0;
    }
    if (result.skipped) {
      console.log(tr('dbCli.compactSkipped', { provider: result.provider }));
      return 0;
    }
    const key = result.dryRun ? 'dbCli.compactDryRun' : 'dbCli.compactDone';
    const lines = [
      tr(key, {
        archivedTasks: result.archivedTasksCount,
        prunedSyncLogs: result.prunedSyncLogs,
        sizeBefore: formatBytes(result.sizeBeforeBytes),
        sizeAfter: formatBytes(result.sizeAfterBytes),
        reclaimed: formatBytes(result.bytesReclaimed),
      }),
    ];
    if (result.exportedArchiveFiles && result.exportedArchiveFiles.length > 0) {
      lines.push(tr('dbCli.compactArchiveFiles', { files: result.exportedArchiveFiles.join(', ') }));
    }
    emitOutput(flags, result, lines);
    return 0;
  } finally {
    store.close();
  }
}

function getNestedValue(obj, dottedKey) {
  const parts = String(dottedKey || '').split('.').filter(Boolean);
  let curr = obj;
  for (const part of parts) {
    if (curr === null || curr === undefined || typeof curr !== 'object' || !(part in curr)) {
      return undefined;
    }
    curr = curr[part];
  }
  return curr;
}

/**
 * Describes the effective runtime language, the source that decided it, and the stored config value.
 */
function describeConfigLanguage(rootDir, cfg) {
  const resolved = resolveLanguageWithSource(rootDir, null);
  const stored = normalizeLanguage(cfg && cfg.language) || null;
  return { lang: resolved.lang, source: resolved.source, stored };
}

function formatConfigLanguage(info) {
  let out = `${info.lang} (source: ${info.source})`;
  if (info.source === 'env' && info.stored && info.stored !== info.lang) {
    out += ` [config.language=${info.stored}]`;
  }
  return out;
}

/**
 * Summarizes which rule files a language plan rewrites and which it preserves.
 */
function summarizeLanguagePlan(plan) {
  const update = [];
  const keep = [];
  if (plan.governance.top === 'update' || plan.governance.body === 'update') {
    update.push(plan.governance.file);
  }
  if (plan.governance.top === 'preserve' || plan.governance.body === 'preserve') {
    keep.push(
      plan.governance.top === 'preserve' && plan.governance.body === 'preserve'
        ? plan.governance.file
        : `${plan.governance.file} (${plan.governance.top === 'preserve' ? 'top' : 'body'})`
    );
  }
  update.push(...plan.pointers.update);
  keep.push(...plan.pointers.preserve);
  return { update, keep };
}

/**
 * acm config set language <en|ko> [--dry-run]
 * Saves config.language, mirrors it into meta.json, re-syncs only canonical (unmodified) rule blocks,
 * and regenerates the derived task.md projection. Memory data is never translated or rewritten.
 */
function handleConfigSetLanguage(rootDir, cfg, rawVal, flags, lang, tr) {
  const check = validateLanguageValue(rawVal);
  if (!check.valid) {
    emitError(flags, tr('dbCli.configInvalidValue', { key: 'language', value: rawVal }));
    return 1;
  }
  const nextLang = check.value;
  const fromLang = normalizeLanguage(cfg.language) || resolveLanguageWithSource(rootDir, null).lang;
  const dryRun = Boolean(flags['dry-run']);
  const outTr = createTranslator(nextLang);
  const envLang = normalizeLanguage(process.env.ACM_LANG);
  const envOverride = Boolean(envLang && envLang !== nextLang);

  const plan = planLanguageSync(rootDir, { lang: nextLang, config: cfg });
  const willProject = Boolean(
    cfg.storage &&
      cfg.storage.provider === 'sqlite' &&
      cfg.storage.markdownProjection === true &&
      fs.existsSync(resolveDbPath(rootDir, cfg))
  );
  const summary = summarizeLanguagePlan(plan);
  const planPayload = {
    selfRepo: plan.selfRepo,
    meta: plan.meta,
    governance: plan.governance,
    pointers: plan.pointers,
    projection: willProject,
  };

  const tailLines = [];
  if (plan.selfRepo) tailLines.push(outTr('dbCli.configLanguageSelfRepo'));
  if (envOverride) tailLines.push(outTr('dbCli.configLanguageEnvOverride', { env: envLang, lang: nextLang }));

  if (dryRun) {
    const lines = [outTr('dbCli.configLanguageDryRun', { from: fromLang, to: nextLang })];
    if (plan.meta.action === 'update') {
      lines.push(outTr('dbCli.configLanguageMeta', { from: plan.meta.from || '-', to: nextLang }));
    }
    if (summary.update.length) lines.push(outTr('dbCli.configLanguageWillUpdate', { files: summary.update.join(', ') }));
    if (summary.keep.length) lines.push(outTr('dbCli.configLanguageWillKeep', { files: summary.keep.join(', ') }));
    if (willProject) lines.push(outTr('dbCli.configLanguageProjectionPlanned', { lang: nextLang }));
    lines.push(...tailLines);
    emitOutput(
      flags,
      { ok: true, dryRun: true, key: 'language', from: fromLang, value: nextLang, envOverride, plan: planPayload },
      lines
    );
    return 0;
  }

  const saved = saveConfig(rootDir, { ...cfg, language: nextLang });
  const applied = applyLanguageSync(rootDir, plan);
  let projected = false;
  if (willProject) {
    const store = createMemoryStore(rootDir, { config: saved, skipProjection: true, lang: nextLang });
    try {
      projectTasksToMarkdown(rootDir, store, { lang: nextLang });
      projected = true;
    } finally {
      store.close();
    }
  }

  const lines = [outTr('dbCli.configUpdated', { key: 'language', value: nextLang })];
  if (applied.meta && applied.meta.status === 'UPDATED') {
    lines.push(outTr('dbCli.configLanguageMeta', { from: plan.meta.from || '-', to: nextLang }));
  }
  if (summary.update.length) lines.push(outTr('dbCli.configLanguageRulesSynced', { files: summary.update.join(', ') }));
  if (summary.keep.length) lines.push(outTr('dbCli.configLanguageRulesPreserved', { files: summary.keep.join(', ') }));
  if (projected) lines.push(outTr('dbCli.configLanguageProjection', { lang: nextLang }));
  lines.push(...tailLines);

  emitOutput(
    flags,
    {
      ok: true,
      key: 'language',
      from: fromLang,
      value: nextLang,
      envOverride,
      plan: planPayload,
      meta: applied.meta ? applied.meta.status : null,
      projected,
      config: saved,
    },
    lines
  );
  return 0;
}

function handleConfigCommand(rootDir, positionals, flags, lang, tr) {
  if (flags.help) {
    console.log(tr('dbCli.configHelp'));
    return 0;
  }

  const sub = positionals[0] ? String(positionals[0]).toLowerCase() : 'show';
  const validSubs = new Set(['show', 'get', 'set']);
  if (!validSubs.has(sub)) {
    emitError(flags, tr('dbCli.unknownSubcommand', { command: 'config', subcommand: sub }));
    return 1;
  }

  const cfg = loadConfig(rootDir);
  const langInfo = describeConfigLanguage(rootDir, cfg);
  const readLanguageDrift = () => {
    try {
      return detectRuleLanguageDrift(rootDir, { config: cfg });
    } catch (_) {
      return null;
    }
  };

  if (sub === 'show') {
    const languageDrift = readLanguageDrift();
    if (flags.json) {
      emitOutput(flags, {
        ok: true,
        explicit: Boolean(cfg.explicit),
        config: cfg,
        effectiveLanguage: langInfo.lang,
        languageSource: langInfo.source,
        languageDrift,
      });
      return 0;
    }
    const lines = [
      tr('dbCli.configHeader', { provider: cfg.storage.provider, explicit: String(Boolean(cfg.explicit)) }),
      `  language                   : ${formatConfigLanguage(langInfo)}`,
      `  storage.provider           : ${cfg.storage.provider}`,
      `  storage.dbPath             : ${cfg.storage.dbPath}${isExternalDbPath(rootDir, cfg.storage.dbPath) ? ' (external)' : ''}`,
      `  storage.markdownProjection : ${cfg.storage.markdownProjection}`,
      ...RETENTION_KEYS.map((k) => `  retention.${k.padEnd(23)}: ${cfg.retention[k]}`),
      `  online.provider            : ${(cfg.online && cfg.online.provider) || 'none'}`,
      `  online.projectId           : ${(cfg.online && cfg.online.projectId) || 'auto'}`,
      `  online.includeCustomConfig : ${Boolean(cfg.online && cfg.online.includeCustomConfig)}`,
      `  online.autoScrub           : ${cfg.online ? cfg.online.autoScrub !== false : true}`,
      `  sync.autoScrub             : ${cfg.sync ? cfg.sync.autoScrub !== false : true}`,
      `  mirror.enabled             : ${cfg.mirror ? cfg.mirror.enabled !== false : true}`,
      `  mirror.autoScrub           : ${Boolean(cfg.mirror && cfg.mirror.autoScrub)}`,
      `  mirror.maxHistory          : ${(cfg.mirror && cfg.mirror.maxHistory) || 3}`,
      `  mirror.dir                 : ${(cfg.mirror && cfg.mirror.dir) || resolveMirrorBaseDir(cfg)}`,
      `  viewer.autoRefreshIntervalSec : ${cfg.viewer ? cfg.viewer.autoRefreshIntervalSec : 15}`,
      `  viewer.listInitialSize     : ${(cfg.viewer && cfg.viewer.listInitialSize) || DEFAULT_VIEWER_LIST_SIZE}`,
      `  viewer.listPageSize        : ${(cfg.viewer && cfg.viewer.listPageSize) || DEFAULT_VIEWER_LIST_SIZE}`,
      ...formatRuleLanguageDrift(languageDrift, lang),
    ];
    emitOutput(flags, cfg, lines);
    return 0;
  }

  const key = positionals[1] ? String(positionals[1]).trim() : '';
  if (!key) {
    emitError(flags, tr('dbCli.missingArg', { arg: '<key>' }));
    return 1;
  }

  if (sub === 'get' && key === 'language') {
    const languageDrift = readLanguageDrift();
    emitOutput(
      flags,
      { ok: true, key, value: langInfo.lang, source: langInfo.source, stored: langInfo.stored, languageDrift },
      [`${key} = ${formatConfigLanguage(langInfo)}`, ...formatRuleLanguageDrift(languageDrift, lang)]
    );
    return 0;
  }

  if (sub === 'get') {
    const val = getNestedValue(cfg, key);
    if (val === undefined) {
      emitError(flags, tr('dbCli.configUnknownKey', { key }));
      return 1;
    }
    emitOutput(
      flags,
      { ok: true, key, value: val },
      typeof val === 'object' ? JSON.stringify(val, null, 2) : `${key} = ${val}`
    );
    return 0;
  }

  // sub === 'set'
  const rawVal = positionals[2];
  if (rawVal === undefined) {
    emitError(flags, tr('dbCli.missingArg', { arg: '<value>' }));
    return 1;
  }

  if (key === 'language') {
    return handleConfigSetLanguage(rootDir, cfg, rawVal, flags, lang, tr);
  }

  const allowedRetention = new Set(RETENTION_KEYS.map((k) => `retention.${k}`));
  if (allowedRetention.has(key)) {
    const retKey = key.slice('retention.'.length);
    const check = validateRetentionValue(retKey, rawVal);
    if (!check.valid) {
      emitError(flags, tr('dbCli.configInvalidValue', { key, value: rawVal }));
      return 1;
    }
    const nextConfig = {
      ...cfg,
      retention: {
        ...cfg.retention,
        [retKey]: check.value,
      },
    };
    const saved = saveConfig(rootDir, nextConfig);

    if (
      retKey === 'doneTaskProjectionLimit' &&
      saved.storage.provider === 'sqlite' &&
      saved.storage.markdownProjection !== false
    ) {
      const dbFile = resolveDbPath(rootDir, saved);
      if (fs.existsSync(dbFile)) {
        const store = createMemoryStore(rootDir, { config: saved, skipProjection: true, lang });
        try {
          projectTasksToMarkdown(rootDir, store, { lang });
        } finally {
          store.close();
        }
      }
    }

    emitOutput(
      flags,
      { ok: true, key, value: check.value, config: saved },
      tr('dbCli.configUpdated', { key, value: String(check.value) })
    );
    return 0;
  }

  if (key === 'storage.markdownProjection') {
    const norm = String(rawVal).trim().toLowerCase();
    if (!['true', 'false', '1', '0'].includes(norm)) {
      emitError(flags, tr('dbCli.configInvalidValue', { key, value: rawVal }));
      return 1;
    }
    const boolVal = norm === 'true' || norm === '1';
    const nextConfig = {
      ...cfg,
      storage: {
        ...cfg.storage,
        markdownProjection: boolVal,
      },
    };
    const saved = saveConfig(rootDir, nextConfig);

    if (boolVal && saved.storage.provider === 'sqlite') {
      const dbFile = resolveDbPath(rootDir, saved);
      if (fs.existsSync(dbFile)) {
        const store = createMemoryStore(rootDir, { config: saved, skipProjection: true, lang });
        try {
          projectTasksToMarkdown(rootDir, store, { lang });
        } finally {
          store.close();
        }
      }
    }
    try {
      syncRulesFromCurrentConfig(rootDir, { silent: true, config: saved });
    } catch (_) {}

    emitOutput(
      flags,
      { ok: true, key, value: boolVal, config: saved },
      tr('dbCli.configUpdated', { key, value: String(boolVal) })
    );
    return 0;
  }

  if (key === 'online.includeCustomConfig' || key === 'online.autoScrub') {
    const norm = String(rawVal).trim().toLowerCase();
    if (!['true', 'false', '1', '0'].includes(norm)) {
      emitError(flags, tr('dbCli.configInvalidValue', { key, value: rawVal }));
      return 1;
    }
    const boolVal = norm === 'true' || norm === '1';
    const subKey = key.slice('online.'.length);
    const saved = saveConfig(rootDir, {
      ...cfg,
      online: {
        ...(cfg.online || {}),
        [subKey]: boolVal,
      },
    });
    emitOutput(
      flags,
      { ok: true, key, value: boolVal, config: saved },
      tr('dbCli.configUpdated', { key, value: String(boolVal) })
    );
    return 0;
  }

  if (key === 'viewer.autoRefreshIntervalSec') {
    const check = validateViewerRefreshIntervalSec(rawVal);
    if (!check.valid) {
      emitError(flags, tr('dbCli.configInvalidValue', { key, value: rawVal }));
      return 1;
    }
    const saved = saveConfig(rootDir, {
      ...cfg,
      viewer: {
        ...(cfg.viewer || {}),
        autoRefreshIntervalSec: check.value,
      },
    });
    emitOutput(
      flags,
      { ok: true, key, value: check.value, config: saved },
      tr('dbCli.configUpdated', { key, value: String(check.value) })
    );
    return 0;
  }

  if (key === 'viewer.listInitialSize' || key === 'viewer.listPageSize') {
    const sizeKey = key.slice('viewer.'.length);
    const check = validateViewerListSize(sizeKey, rawVal);
    if (!check.valid) {
      emitError(flags, tr('dbCli.configInvalidValue', { key, value: rawVal }));
      return 1;
    }
    const saved = saveConfig(rootDir, {
      ...cfg,
      viewer: {
        ...(cfg.viewer || {}),
        [sizeKey]: check.value,
      },
    });
    emitOutput(
      flags,
      { ok: true, key, value: check.value, config: saved },
      tr('dbCli.configUpdated', { key, value: String(check.value) })
    );
    return 0;
  }

  if (key === 'online.projectId') {
    const { isValidProjectId } = require('./cloud/project-identity.cjs');
    const cleaned = String(rawVal || '').trim();
    if (!isValidProjectId(cleaned)) {
      emitError(flags, tr('dbCli.configInvalidValue', { key, value: rawVal }));
      return 1;
    }
    const saved = saveConfig(rootDir, {
      ...cfg,
      online: {
        ...(cfg.online || {}),
        projectId: cleaned,
      },
    });
    emitOutput(
      flags,
      { ok: true, key, value: cleaned, config: saved },
      tr('dbCli.configUpdated', { key, value: cleaned })
    );
    return 0;
  }

  if (key === 'sync.autoScrub') {
    const norm = String(rawVal).trim().toLowerCase();
    if (!['true', 'false', '1', '0'].includes(norm)) {
      emitError(flags, tr('dbCli.configInvalidValue', { key, value: rawVal }));
      return 1;
    }
    const boolVal = norm === 'true' || norm === '1';
    const saved = saveConfig(rootDir, {
      ...cfg,
      sync: {
        ...(cfg.sync || {}),
        autoScrub: boolVal,
      },
    });
    emitOutput(
      flags,
      { ok: true, key, value: boolVal, config: saved },
      tr('dbCli.configUpdated', { key, value: String(boolVal) })
    );
    return 0;
  }

  if (key === 'mirror.enabled' || key === 'mirror.autoScrub') {
    const norm = String(rawVal).trim().toLowerCase();
    if (!['true', 'false', '1', '0'].includes(norm)) {
      emitError(flags, tr('dbCli.configInvalidValue', { key, value: rawVal }));
      return 1;
    }
    const boolVal = norm === 'true' || norm === '1';
    const subKey = key.slice('mirror.'.length);
    const saved = saveConfig(rootDir, {
      ...cfg,
      mirror: {
        ...(cfg.mirror || {}),
        [subKey]: boolVal,
      },
    });

    // autoScrub을 활성화한 경우 기존 원문 미러 사본이 노출되지 않도록 즉시 마스킹 재동기화
    if (key === 'mirror.autoScrub' && boolVal && saved.mirror && saved.mirror.enabled !== false) {
      try {
        const statusBefore = inspectMirrorStatus(rootDir, { config: saved, allowTemp: true });
        if (statusBefore && statusBefore.exists) {
          const store = createMemoryStore(rootDir, {
            config: saved,
            lang,
            skipProjection: true,
            skipMirror: true,
          });
          try {
            syncToMirror(rootDir, store, {
              config: saved,
              lang,
              explicit: true,
              allowTemp: true,
              force: true,
              autoScrub: true,
            });
          } finally {
            store.close();
          }
        }
      } catch (_) {}
    }

    emitOutput(
      flags,
      { ok: true, key, value: boolVal, config: saved },
      tr('dbCli.configUpdated', { key, value: String(boolVal) })
    );
    return 0;
  }

  if (key === 'mirror.maxHistory') {
    const check = validateMirrorMaxHistory(rawVal);
    if (!check.valid) {
      emitError(flags, tr('dbCli.configInvalidValue', { key, value: rawVal }));
      return 1;
    }
    const saved = saveConfig(rootDir, {
      ...cfg,
      mirror: {
        ...(cfg.mirror || {}),
        maxHistory: check.value,
      },
    });
    emitOutput(
      flags,
      { ok: true, key, value: check.value, config: saved },
      tr('dbCli.configUpdated', { key, value: String(check.value) })
    );
    return 0;
  }

  if (key === 'mirror.dir') {
    const check = validateMirrorDir(rawVal);
    if (!check.valid) {
      emitError(flags, tr('dbCli.configInvalidValue', { key, value: rawVal }));
      return 1;
    }
    const saved = saveConfig(rootDir, {
      ...cfg,
      mirror: {
        ...(cfg.mirror || {}),
        dir: check.value,
      },
    });
    emitOutput(
      flags,
      { ok: true, key, value: check.value, config: saved },
      tr('dbCli.configUpdated', { key, value: check.value === null ? 'null' : String(check.value) })
    );
    return 0;
  }

  if (key === 'storage.dbPath') {
    if (!cfg.storage || cfg.storage.provider !== 'sqlite') {
      emitError(flags, tr('dbCli.externalDbSqliteOnly'));
      return 1;
    }
    const check = validateDbPath(rawVal);
    if (!check.valid) {
      emitError(flags, tr('dbCli.configInvalidValue', { key, value: rawVal }));
      return 1;
    }

    let targetDbPath;
    if (check.mode === 'default') {
      targetDbPath = DEFAULT_CONFIG.storage.dbPath;
    } else if (check.mode === 'external') {
      targetDbPath = resolveDefaultExternalDbPath(rootDir, cfg).dbPath;
    } else {
      targetDbPath = resolveExternalDbOption(rootDir, check.value, {
        config: cfg,
        cwd: process.cwd(),
      }).dbPath;
    }

    const oldFullPath = resolveDbPath(rootDir, cfg);
    const newFullPath = resolveStoragePath(rootDir, targetDbPath);
    let migrated = false;
    let migratedCounts = null;
    let saved;

    if (
      path.resolve(oldFullPath) !== path.resolve(newFullPath) &&
      fs.existsSync(oldFullPath) &&
      !fs.existsSync(newFullPath)
    ) {
      const oldStore = createMemoryStore(rootDir, {
        config: cfg,
        lang,
        skipProjection: true,
        skipMirror: true,
      });
      let snapshot;
      try {
        snapshot = oldStore.exportSnapshot({ includeDeleted: true });
      } finally {
        oldStore.close();
      }

      saved = saveConfig(rootDir, {
        ...cfg,
        storage: {
          ...cfg.storage,
          dbPath: targetDbPath,
        },
      });

      const newStore = createMemoryStore(rootDir, {
        config: saved,
        lang,
        skipProjection: true,
        skipMirror: true,
      });
      try {
        migratedCounts = newStore.importSnapshot(snapshot, 'merge');
        migrated = true;
      } finally {
        newStore.close();
      }
    } else {
      saved = saveConfig(rootDir, {
        ...cfg,
        storage: {
          ...cfg.storage,
          dbPath: targetDbPath,
        },
      });
    }

    const lines = [tr('dbCli.configUpdated', { key, value: targetDbPath })];
    if (migrated && migratedCounts) {
      lines.push(
        tr('dbCli.configDbPathMigrated', {
          from: oldFullPath,
          to: newFullPath,
          tasks: migratedCounts.tasks || 0,
          patterns: migratedCounts.patterns || 0,
          adrs: migratedCounts.adrs || 0,
        })
      );
    }

    emitOutput(
      flags,
      {
        ok: true,
        key,
        value: targetDbPath,
        migrated,
        counts: migratedCounts,
        config: saved,
      },
      lines
    );
    return 0;
  }

  emitError(flags, tr('dbCli.configImmutableOrUnknown', { key }));
  return 1;
}

function promptMirrorPurgeConfirm(tr) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      rl.close();
      resolve(Boolean(val));
    };
    rl.on('SIGINT', () => finish(false));
    rl.on('close', () => finish(false));
    rl.question(tr('dbCli.mirrorPurgeConfirmPrompt'), (answer) => {
      const trimmed = String(answer || '').trim().toLowerCase();
      finish(trimmed === 'y' || trimmed === 'yes');
    });
  });
}

async function handleMirrorCommand(rootDir, positionals, flags, lang, tr) {
  if (flags.help) {
    console.log(tr('dbCli.mirrorHelp'));
    return 0;
  }

  const rawSub = positionals[0] ? String(positionals[0]).toLowerCase() : 'status';
  const sub =
    rawSub === 'now' || rawSub === 'backup'
      ? 'sync'
      : rawSub === 'rm' || rawSub === 'delete'
        ? 'purge'
        : rawSub;
  const validSubs = new Set(['status', 'list', 'sync', 'restore', 'purge']);
  if (!validSubs.has(sub)) {
    emitError(flags, tr('dbCli.unknownSubcommand', { command: 'mirror', subcommand: rawSub }));
    return 1;
  }

  const cfg = loadConfig(rootDir);

  if (sub === 'status') {
    const status = inspectMirrorStatus(rootDir, { config: cfg, allowTemp: true });
    if (flags.json) {
      emitOutput(flags, { ok: true, ...status });
      return 0;
    }
    const lines = [
      tr('dbCli.mirrorStatusHeader', {
        projectId: status.projectId,
        enabled: String(Boolean(status.config && status.config.enabled !== false)),
        autoScrub: String(Boolean(status.config && status.config.autoScrub)),
      }),
      `  mirrorDir    : ${status.mirrorDir}`,
      `  exists       : ${status.exists} (healthy=${status.healthy})`,
      `  maxHistory   : ${(status.config && status.config.maxHistory) || 3} (stored=${status.history.length})`,
    ];
    if (status.exists && status.manifest) {
      const c = status.manifest.counts || {};
      lines.push(
        `  counts       : tasks=${c.tasks || 0}, patterns=${c.patterns || 0}, adrs=${c.adrs || 0}`,
        `  scrubbed     : ${Boolean(status.manifest.scrubbed)} (redacted=${status.manifest.redactedCount || 0})`,
        `  updatedAt    : ${status.manifest.updatedAt || '-'}`,
        `  sourceMtimeMs: ${status.manifest.sourceMtimeMs || 0}`
      );
    } else {
      lines.push(`  ${tr('dbCli.mirrorStatusMissing')}`);
    }
    emitOutput(flags, status, lines);
    return 0;
  }

  if (sub === 'list') {
    const baseDir = resolveMirrorBaseDir(cfg);
    const mirrors = listAllMirrors({ config: cfg });
    if (flags.json) {
      emitOutput(flags, { ok: true, baseDir, count: mirrors.length, mirrors });
      return 0;
    }
    const lines = [tr('dbCli.mirrorListHeader', { dir: baseDir, count: mirrors.length })];
    if (mirrors.length === 0) {
      lines.push(`  ${tr('dbCli.noResults')}`);
    } else {
      for (const m of mirrors) {
        const c = m.counts || {};
        const pathTag = m.pathExists ? 'exists' : 'missing-folder';
        const scrubTag = m.scrubbed ? 'scrubbed' : 'raw';
        lines.push(
          `- ${m.projectId} [${m.storageProvider}, ${scrubTag}, ${pathTag}] tasks=${c.tasks || 0} patterns=${c.patterns || 0} adrs=${c.adrs || 0} hist=${m.historyCount} (${m.updatedAt || '-'})`
        );
        if (m.projectPath) {
          lines.push(`    path: ${m.projectPath}`);
        }
      }
    }
    emitOutput(flags, { baseDir, mirrors }, lines);
    return 0;
  }

  if (sub === 'sync') {
    const autoScrubOverride = flags['no-scrub'] ? false : flags.scrub ? true : undefined;
    const store = createMemoryStore(rootDir, {
      config: cfg,
      lang,
      skipProjection: true,
      skipMirror: true,
    });
    let result;
    try {
      result = syncToMirror(rootDir, store, {
        config: cfg,
        lang,
        explicit: true,
        allowTemp: true,
        allowDisabled: true,
        force: Boolean(flags.force),
        autoScrub: autoScrubOverride,
      });
    } finally {
      store.close();
    }

    if (flags.json) {
      emitOutput(flags, result);
      return 0;
    }
    if (result.skipped) {
      console.log(tr('dbCli.mirrorSyncSkipped', { reason: result.reason || 'skipped' }));
      return 0;
    }
    const lines = [];
    if (result.redactedCount > 0) {
      lines.push(
        tr('dbCli.mirrorSyncScrubWarn', {
          count: result.redactedCount,
          types: (result.redactedTypes || []).join(', '),
        })
      );
    }
    if (result.unchanged) {
      lines.push(
        tr('dbCli.mirrorSyncUnchanged', {
          projectId: result.projectId,
          dir: result.mirrorDir,
        })
      );
    } else {
      const c = result.counts || {};
      lines.push(
        tr('dbCli.mirrorSyncDone', {
          projectId: result.projectId,
          dir: result.mirrorDir,
          tasks: c.tasks || 0,
          patterns: c.patterns || 0,
          adrs: c.adrs || 0,
          scrubbed: String(Boolean(result.scrubbed)),
        })
      );
    }
    emitOutput(flags, result, lines);
    return 0;
  }

  if (sub === 'restore') {
    const strategy = String(flags.strategy || 'merge').toLowerCase();
    if (!['merge', 'skip', 'replace'].includes(strategy)) {
      emitError(flags, tr('dbCli.invalidStrategy', { strategy: flags.strategy }));
      return 1;
    }
    const targetProject = positionals[1] || flags.project || flags['project-id'] || null;
    const result = restoreFromMirror(rootDir, targetProject, {
      config: cfg,
      strategy,
      historyFile: flags.history ? String(flags.history) : null,
      dryRun: Boolean(flags['dry-run']),
      lang,
    });

    if (flags.json) {
      emitOutput(flags, result);
      return 0;
    }
    const lines = [];
    if (result.recoveredFromHistory) {
      lines.push(
        tr('dbCli.mirrorRestoreHistoryNotice', {
          file: result.recoveredFromFile || 'history',
        })
      );
    }
    const c = result.counts || {};
    lines.push(
      tr(result.dryRun ? 'dbCli.mirrorRestoreDryRun' : 'dbCli.mirrorRestoreDone', {
        projectId: result.projectId,
        strategy: result.strategy,
        tasks: c.tasks || 0,
        patterns: c.patterns || 0,
        adrs: c.adrs || 0,
      })
    );
    emitOutput(flags, result, lines);
    return 0;
  }

  // sub === 'purge'
  const purgeAll = Boolean(flags.all);
  const targetArg = positionals[1] || flags.project || flags['project-id'] || rootDir;
  const dryRun = Boolean(flags['dry-run']);

  if (!dryRun && !flags.yes && !flags.force) {
    if (flags.json || !isInteractiveTerminal()) {
      emitError(flags, tr('dbCli.mirrorPurgeNeedsYes'));
      return 1;
    }
    const confirmed = await promptMirrorPurgeConfirm(tr);
    if (!confirmed) {
      console.log(tr('dbCli.mirrorPurgeCancelled'));
      return 0;
    }
  }

  const result = purgeMirror(purgeAll ? null : targetArg, {
    all: purgeAll,
    dryRun,
    config: cfg,
  });

  if (flags.json) {
    emitOutput(flags, result);
    return 0;
  }
  if (result.all) {
    console.log(
      tr('dbCli.mirrorPurgeAllDone', {
        count: result.purgedCount,
        size: formatBytes(result.freedBytes),
      })
    );
    return 0;
  }
  if (!result.purged) {
    console.log(tr('dbCli.mirrorNotFound', { id: result.projectId }));
    return 0;
  }
  console.log(
    tr(result.dryRun ? 'dbCli.mirrorPurgeDryRun' : 'dbCli.mirrorPurgeDone', {
      projectId: result.projectId,
      dir: result.mirrorDir,
      size: formatBytes(result.freedBytes),
    })
  );
  return 0;
}

function handleTokenStatsCommand(rootDir, flags, tr) {
  let report;
  try {
    report = runTokenStats({
      cwd: rootDir,
      sessionsDir: flags['sessions-dir'],
      session: flags.session,
      last: flags.last,
      since: flags.since,
      until: flags.until,
      top: flags.top,
      weights: flags.weights,
    });
  } catch (err) {
    if (err && err.code === 'SESSIONS_DIR_NOT_FOUND') {
      emitError(flags, tr('dbCli.tokenStatsDirMissing', { dir: err.dir }));
      return 1;
    }
    if (err && err.code === 'INVALID_WEIGHTS') {
      emitError(flags, tr('dbCli.tokenStatsInvalidWeights', { value: err.message }));
      return 1;
    }
    if (err && err.code === 'INVALID_DATE') {
      emitError(flags, tr('dbCli.tokenStatsInvalidDate', { value: err.message }));
      return 1;
    }
    if (err && err.code === 'INVALID_INT') {
      emitError(flags, tr('dbCli.tokenStatsInvalidInt', { flag: err.flag, value: err.message }));
      return 1;
    }
    throw err;
  }
  emitOutput(flags, report, buildTokenReportLines(report, tr));
  return 0;
}

function handleStatsCommand(rootDir, flags, lang, tr) {
  if (flags.help) {
    console.log(tr('dbCli.statsHelp'));
    return 0;
  }
  // 세션 기록 기반 토큰 오버헤드 측정은 ACM 저장소를 열지 않는다.
  if (flags.tokens) {
    return handleTokenStatsCommand(rootDir, flags, tr);
  }

  const cfg = loadConfig(rootDir);
  const store = createMemoryStore(rootDir, { config: cfg, lang, skipProjection: true });
  try {
    const stats = store.getStats();
    const allTasksForHygiene = store.listTasks({ includeDone: true });
    const cleanupSuggestions = detectTaskCleanupSuggestions(allTasksForHygiene, { lang });
    let knowledgeHealth = null;
    try {
      knowledgeHealth = summarizeKnowledgeHealth(store);
    } catch (_) {
      knowledgeHealth = null;
    }
    let knowledgeUsage = null;
    try {
      knowledgeUsage = summarizeKnowledgeUsage(store, { staleDays: cfg.retention.stalePatternDays });
    } catch (_) {
      knowledgeUsage = null;
    }
    let globalStats = null;
    if (shouldAllowImplicitGlobalFallback(rootDir)) {
      const gs = openGlobalStore({ lang });
      try {
        globalStats = gs.getStats();
      } finally {
        gs.close();
      }
    }
    const payload = {
      ok: true,
      provider: stats.provider,
      stats,
      globalStore: globalStats,
      retention: cfg.retention,
      cleanupSuggestions,
      knowledgeHealth,
      knowledgeUsage,
    };
    if (flags.json) {
      emitOutput(flags, payload);
      return 0;
    }
    const lines = [
      tr('dbCli.statsHeader', {
        provider: stats.provider,
        schemaVersion: stats.schemaVersion,
        size: formatBytes(stats.dbSizeBytes),
      }),
      ...(stats.isExternalDb && stats.dbPath
        ? [tr('dbCli.statsExternalDb', { path: stats.dbPath })]
        : []),
      tr('dbCli.statsTasks', stats.tasks),
      tr('dbCli.statsPatterns', stats.patterns),
      tr('dbCli.statsAdrs', { total: stats.adrs.total, syncLogs: stats.syncLogCount || 0 }),
      ...(globalStats && globalStats.exists
        ? [
            tr('dbCli.statsGlobal', {
              total: globalStats.patterns.total,
              active: globalStats.patterns.active,
              path: globalStats.path,
            }),
          ]
        : []),
      tr('dbCli.statsRetention', cfg.retention),
      ...formatHealthLines(knowledgeHealth, tr),
      ...formatUsageLines(knowledgeUsage, tr),
      ...buildCleanupSuggestionLines(cleanupSuggestions, lang, tr),
    ];
    emitOutput(flags, payload, lines);
    return 0;
  } finally {
    store.close();
  }
}

/**
 * Executes a DB CLI command and returns a process exit code (0 or 1).
 */
async function runDbCli(argv = process.argv.slice(2), rootDirOverride = null, ioOptions = {}) {
  const prevStdinOverride = stdinTextOverride;
  if (ioOptions && typeof ioOptions.stdinText === 'string') {
    stdinTextOverride = ioOptions.stdinText;
  }
  try {
    const rootDir = rootDirOverride
      ? path.resolve(rootDirOverride)
      : process.env.ACM_ROOT_DIR
        ? path.resolve(process.env.ACM_ROOT_DIR)
        : process.cwd();

    const { lang: parsedLang, invalid: invalidLang } = parseLangFlag(argv);
    const lang = resolveLanguage(rootDir, parsedLang);
    const tr = createTranslator(lang);

    if (invalidLang !== null) {
      console.error(tr('cli.unsupportedLang', { lang: invalidLang }));
      return 1;
    }

    const command = argv[0] ? String(argv[0]).toLowerCase() : '';
    const { positionals, flags } = parseArgs(argv.slice(1), command);

    if (!command || command === 'help' || command === '--help' || command === '-h') {
      console.log(tr('dbCli.help'));
      return 0;
    }

    try {
      switch (command) {
        case 'id':
          return handleIdCommand(rootDir, positionals, flags, lang, tr);
        case 'archive': {
          const [action = 'status', idOrCode] = positionals;
          if (flags.help) { console.log(tr('dbCli.help')); return 0; }
          const store = createMemoryStore(rootDir, { lang, skipProjection: true });
          try {
            const policy = flags.mode ? {
              mode: flags.mode, overflow: flags.overflow,
              days: flags.days === undefined ? undefined : Number(flags.days),
              maxMiB: flags['max-mib'] === undefined ? undefined : Number(flags['max-mib']),
              targets: flags.types?.split(','),
            } : undefined;
            const result = require('./storage/session-archive.cjs').archive(store, {
              action, idOrCode, agent: flags.agent, sessionId: flags.session, kind: flags.kind,
              file: flags.path, policy, fields: flags.fields?.split(','), review: flags.review,
              confirm: flags.confirm === true && !flags['dry-run'] && !flags.preview,
            });
            emitOutput(flags, result, JSON.stringify(result, null, 2));
            return 0;
          } finally { store.close(); }
        }
        case 'task':
          return await handleTaskCommand(rootDir, positionals, flags, lang, tr);
        case 'pattern':
          return await handlePatternCommand(rootDir, positionals, flags, lang, tr);
        case 'adr':
          return handleAdrCommand(rootDir, positionals, flags, lang, tr);
        case 'search':
          return handleSearchCommand(rootDir, positionals, flags, lang, tr);
        case 'migrate':
          return handleMigrateCommand(rootDir, flags, lang, tr);
        case 'export':
          return handleExportCommand(rootDir, flags, lang, tr);
        case 'import':
          return handleImportCommand(rootDir, positionals, flags, lang, tr);
        case 'sync':
          return handleSyncCommand(rootDir, flags, lang, tr);
        case 'compact':
          return handleCompactCommand(rootDir, flags, lang, tr);
        case 'config':
          return handleConfigCommand(rootDir, positionals, flags, lang, tr);
        case 'mirror':
          return await handleMirrorCommand(rootDir, positionals, flags, lang, tr);
        case 'stats':
          return handleStatsCommand(rootDir, flags, lang, tr);
        default:
          emitError(flags, tr('dbCli.unknownCommand', { command }));
          return 1;
      }
    } catch (err) {
      emitError(flags, tr('dbCli.execError', { message: err.message }), structuredErrorFields(err));
      return 1;
    }
  } finally {
    stdinTextOverride = prevStdinOverride;
  }
}

if (require.main === module) {
  runDbCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`[Error] ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  runDbCli,
  parseArgs,
};
