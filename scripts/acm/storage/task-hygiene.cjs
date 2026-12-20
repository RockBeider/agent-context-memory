/**
 * scripts/acm/storage/task-hygiene.cjs
 *
 * State-based task deletion policy guard and cleanup suggestion engine (duplicate/superseded, empty paused, stale).
 */

const { normalizeTaskStatus, toDisplayStatus } = require('./id-utils.cjs');
const { t, normalizeLanguage, DEFAULT_LANGUAGE } = require('../i18n.cjs');

const NON_DELETABLE_TASK_STATUSES = new Set(['in_progress', 'ready']);
const DELETABLE_TASK_STATUSES = new Set(['todo', 'paused', 'done']);
const DEFAULT_STALE_TASK_DAYS = 14;
const DEFAULT_TODO_PAUSED_DAYS = 30;

/**
 * Returns true if the given task is in a deletable lifecycle state (`todo`, `paused`, `done`).
 * `in_progress` and `ready` tasks are strictly blocked from deletion.
 *
 * @param {object} task
 * @returns {boolean}
 */
function isTaskDeletable(task) {
  if (!task || typeof task !== 'object') return false;
  const status = normalizeTaskStatus(task.status);
  return !NON_DELETABLE_TASK_STATUSES.has(status);
}

/**
 * Returns the localized notice explaining that ACM task deletion only removes the tracking record
 * and never reverts code changes or Git commits.
 *
 * @param {string} [lang='en']
 * @returns {string}
 */
function getTaskDeleteNonRevertNotice(lang = DEFAULT_LANGUAGE) {
  const normLang = normalizeLanguage(lang) || DEFAULT_LANGUAGE;
  return t('storage.taskDeleteNonRevertNotice', {}, normLang);
}

const OPEN_SUBTASKS_ERROR_CODE = 'TASK_OPEN_SUBTASKS';

/**
 * Returns the subtasks of `task` that are neither `done` nor deleted.
 * Works with any store exposing `listTasks({ includeDone, parentCode })` (SQLite / Markdown providers).
 *
 * @param {object} store
 * @param {object} task
 * @returns {object[]}
 */
function findOpenSubtasks(store, task) {
  if (!store || typeof store.listTasks !== 'function' || !task || !task.code) return [];
  return store
    .listTasks({ includeDone: true, parentCode: task.code })
    .filter(
      (child) =>
        child &&
        child.code !== task.code &&
        !child.deletedAt &&
        normalizeTaskStatus(child.status) !== 'done'
    );
}

/**
 * Builds the TASK_OPEN_SUBTASKS error raised when a parent task would become `done`
 * while some of its subtasks are still open.
 */
function createOpenSubtasksError(task, openChildren, lang = DEFAULT_LANGUAGE) {
  const codes = openChildren.map((child) => child.code);
  const normLang = normalizeLanguage(lang) || DEFAULT_LANGUAGE;
  const err = new Error(
    t('storage.taskCompleteOpenSubtasksBlocked', { code: task.code, children: codes.join(', ') }, normLang)
  );
  err.code = OPEN_SUBTASKS_ERROR_CODE;
  err.taskCode = task.code;
  err.openSubtasks = codes;
  return err;
}

/**
 * Throws TASK_OPEN_SUBTASKS when `task` still has open subtasks.
 */
function assertNoOpenSubtasks(store, task, lang = DEFAULT_LANGUAGE) {
  const open = findOpenSubtasks(store, task);
  if (open.length > 0) {
    throw createOpenSubtasksError(task, open, lang);
  }
}

/**
 * Decides whether an upsert must enforce the open-subtask guard on a `done` transition.
 * Default: enforced unless `skipValidation` (sync/import paths). `enforceSubtaskGuard` overrides it,
 * so user-facing entry points (CLI/MCP) stay guarded even with `--skip-validation`.
 */
function shouldEnforceSubtaskGuard(options = {}) {
  if (options && options.enforceSubtaskGuard !== undefined) return Boolean(options.enforceSubtaskGuard);
  return !(options && options.skipValidation);
}

/**
 * Returns a non-blocking warning when a `ready` task still has open subtasks (its commit will be blocked).
 * Returns null otherwise.
 */
function buildOpenSubtasksWarning(store, task, lang = DEFAULT_LANGUAGE) {
  if (!task || normalizeTaskStatus(task.status) !== 'ready') return null;
  const open = findOpenSubtasks(store, task);
  if (open.length === 0) return null;
  const codes = open.map((child) => child.code);
  const normLang = normalizeLanguage(lang) || DEFAULT_LANGUAGE;
  return {
    code: OPEN_SUBTASKS_ERROR_CODE,
    taskCode: task.code,
    openSubtasks: codes,
    message: t('storage.taskReadyOpenSubtasksWarning', { code: task.code, children: codes.join(', ') }, normLang),
  };
}

function normalizeTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9가-힣\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function areRelatedHierarchyTasks(a, b) {
  if (!a || !b) return false;
  const aUid = a.uid ? String(a.uid).trim() : '';
  const bUid = b.uid ? String(b.uid).trim() : '';
  const aCode = a.code ? String(a.code).trim().toUpperCase() : '';
  const bCode = b.code ? String(b.code).trim().toUpperCase() : '';
  const aParentUid = a.parentUid ? String(a.parentUid).trim() : '';
  const bParentUid = b.parentUid ? String(b.parentUid).trim() : '';
  const aParentCode = a.parentCode ? String(a.parentCode).trim().toUpperCase() : '';
  const bParentCode = b.parentCode ? String(b.parentCode).trim().toUpperCase() : '';

  // 부모-자식 관계
  if (
    (aParentUid && (aParentUid === bUid || (bCode && aParentUid.toUpperCase() === bCode))) ||
    (aParentCode && bCode && aParentCode === bCode) ||
    (bParentUid && (bParentUid === aUid || (aCode && bParentUid.toUpperCase() === aCode))) ||
    (bParentCode && aCode && bParentCode === aCode)
  ) {
    return true;
  }

  // 동일 부모를 공유하는 형제 서브태스크
  if (
    (aParentUid && bParentUid && aParentUid === bParentUid) ||
    (aParentCode && bParentCode && aParentCode === bParentCode)
  ) {
    return true;
  }

  return false;
}

/**
 * 표시 가능한 태스크에서 동일 제목 검토, 빈 보류, 장기 미갱신 후보를 찾는다.
 * Never mutates records automatically; returns structured suggestions for user confirmation.
 *
 * @param {object[]} tasks
 * @param {object} [options={}]
 * @returns {object[]}
 */
function detectTaskCleanupSuggestions(tasks = [], options = {}) {
  const staleDaysRaw = Number(options.staleDays);
  const overrideDays = Number.isFinite(staleDaysRaw) && staleDaysRaw >= 0 ? staleDaysRaw : null;
  const nowMs =
    options.now instanceof Date
      ? options.now.getTime()
      : options.now
        ? Date.parse(options.now)
        : Date.now();
  const lang = normalizeLanguage(options.lang) || DEFAULT_LANGUAGE;

  const visible = (Array.isArray(tasks) ? tasks : []).filter(
    (item) => item && !item.deletedAt && !item.archivedAt
  );

  const doneByTitle = new Map();
  for (const item of visible) {
    if (normalizeTaskStatus(item.status) !== 'done') continue;
    const title = normalizeTitle(item.title);
    if (title.length < 6) continue;
    if (!doneByTitle.has(title)) doneByTitle.set(title, []);
    doneByTitle.get(title).push(item);
  }

  const suggestions = [];
  const reasonPriority = {
    duplicate_or_superseded: 1,
    empty_paused: 2,
    stale_task: 3,
  };

  for (const task of visible) {
    const status = normalizeTaskStatus(task.status);
    if (status === 'done' || status === 'ready') continue;

    const deletable = !NON_DELETABLE_TASK_STATUSES.has(status);
    const staleDays = overrideDays ?? (status === 'in_progress' ? DEFAULT_STALE_TASK_DAYS : DEFAULT_TODO_PAUSED_DAYS);
    let reasonCode = null;
    let reason = '';
    let staleDaysElapsed = null;

    // 기존 응답 코드는 유지하되 동일 제목은 비교 대상으로만 안내한다.
    const relatedTask = doneByTitle.get(normalizeTitle(task.title))
      ?.find((candidate) => !areRelatedHierarchyTasks(task, candidate));
    if (relatedTask) {
      reasonCode = 'duplicate_or_superseded';
      reason = t('storage.hygieneDuplicate', { relatedCode: relatedTask.code }, lang);
    } else {
      // 2. Empty paused task (no results and no targets)
      const hasResults = Array.isArray(task.results) && task.results.length > 0;
      const hasTargets = Array.isArray(task.targets) && task.targets.length > 0;
      if (status === 'paused' && !hasResults && !hasTargets) {
        reasonCode = 'empty_paused';
        reason = t('storage.hygieneEmptyPaused', {}, lang);
      } else if (['todo', 'in_progress', 'paused'].includes(status)) {
        // 3. Stale unfinished task
        const refIso = task.updatedAt || task.createdAt || '';
        const refMs = refIso ? Date.parse(refIso) : NaN;
        if (Number.isFinite(refMs) && Number.isFinite(nowMs) && nowMs - refMs >= staleDays * 86400000) {
          staleDaysElapsed = Math.floor((nowMs - refMs) / 86400000);
          reasonCode = 'stale_task';
          reason = t('storage.hygieneStale', { days: staleDaysElapsed }, lang);
        }
      }
    }

    if (!reasonCode) continue;

    if (!deletable && !relatedTask) {
      const pauseHint = t(
        'storage.hygienePauseFirstHint',
        { status: toDisplayStatus(status, lang) },
        lang
      );
      reason = `${reason} ${pauseHint}`;
    }

    suggestions.push({
      uid: task.uid,
      code: task.code,
      title: task.title,
      status,
      deletable,
      reasonCode,
      reason,
      relatedCode: relatedTask ? relatedTask.code : null,
      relatedUid: relatedTask?.uid || null,
      suggestedCommitSha: null,
      staleDays: staleDaysElapsed,
      recommendedActions: relatedTask ? ['compare'] : deletable ? ['delete', 'complete'] : ['complete', 'pause_then_delete'],
    });
  }

  suggestions.sort((a, b) => {
    const pDiff = (reasonPriority[a.reasonCode] || 99) - (reasonPriority[b.reasonCode] || 99);
    if (pDiff !== 0) return pDiff;
    return String(a.code || '').localeCompare(String(b.code || ''));
  });

  return suggestions;
}

module.exports = {
  NON_DELETABLE_TASK_STATUSES,
  DELETABLE_TASK_STATUSES,
  DEFAULT_STALE_TASK_DAYS,
  isTaskDeletable,
  getTaskDeleteNonRevertNotice,
  detectTaskCleanupSuggestions,
  OPEN_SUBTASKS_ERROR_CODE,
  findOpenSubtasks,
  createOpenSubtasksError,
  assertNoOpenSubtasks,
  shouldEnforceSubtaskGuard,
  buildOpenSubtasksWarning,
};
