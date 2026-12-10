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

function normalizeTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9가-힣\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeTitle(normTitle) {
  return normTitle
    .split(' ')
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);
}

function jaccardSimilarity(tokensA, tokensB) {
  if (!tokensA.length || !tokensB.length) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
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
 * Analyzes visible tasks and identifies candidates that can likely be resolved only via completion or deletion.
 * Never mutates records automatically; returns structured suggestions for user confirmation.
 *
 * @param {object[]} tasks
 * @param {object} [options={}]
 * @returns {object[]}
 */
function detectTaskCleanupSuggestions(tasks = [], options = {}) {
  const staleDaysRaw = Number(options.staleDays);
  const staleDays =
    Number.isFinite(staleDaysRaw) && staleDaysRaw >= 0 ? staleDaysRaw : DEFAULT_STALE_TASK_DAYS;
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

  const doneTasks = [];
  const doneByCode = new Map();
  const doneTitles = [];

  for (const item of visible) {
    if (normalizeTaskStatus(item.status) !== 'done') continue;
    doneTasks.push(item);
    const upperCode = String(item.code || '').trim().toUpperCase();
    if (upperCode) {
      doneByCode.set(upperCode, item);
    }
    const norm = normalizeTitle(item.title);
    if (norm.length >= 6) {
      doneTitles.push({
        task: item,
        norm,
        tokens: tokenizeTitle(norm),
      });
    }
  }

  const suggestions = [];
  const reasonPriority = {
    duplicate_or_superseded: 1,
    empty_paused: 2,
    stale_task: 3,
  };

  for (const task of visible) {
    const status = normalizeTaskStatus(task.status);
    if (status === 'done') continue;

    const deletable = !NON_DELETABLE_TASK_STATUSES.has(status);
    const selfUpper = String(task.code || '').trim().toUpperCase();
    let reasonCode = null;
    let reason = '';
    let relatedTask = null;
    let staleDaysElapsed = null;

    // 1. Duplicate or superseded by an already completed task
    const combinedText = `${task.title || ''} ${task.purpose || ''}`;
    const codeMatches = combinedText.match(/\bTSK-[A-Z0-9]{1,12}\b/gi) || [];
    for (const rawRef of codeMatches) {
      const upperRef = rawRef.toUpperCase();
      if (upperRef !== selfUpper && doneByCode.has(upperRef)) {
        const candidate = doneByCode.get(upperRef);
        if (!areRelatedHierarchyTasks(task, candidate)) {
          relatedTask = candidate;
          break;
        }
      }
    }

    if (!relatedTask) {
      const normTitle = normalizeTitle(task.title);
      if (normTitle.length >= 6) {
        const titleTokens = tokenizeTitle(normTitle);
        for (const dt of doneTitles) {
          if (areRelatedHierarchyTasks(task, dt.task)) {
            continue;
          }
          if (
            dt.norm === normTitle ||
            (titleTokens.length >= 3 &&
              dt.tokens.length >= 3 &&
              jaccardSimilarity(titleTokens, dt.tokens) >= 0.65)
          ) {
            relatedTask = dt.task;
            break;
          }
        }
      }
    }

    if (relatedTask) {
      reasonCode = 'duplicate_or_superseded';
      const shaSuffix = relatedTask.commitSha
        ? ` (SHA: ${String(relatedTask.commitSha).slice(0, 7)})`
        : '';
      reason = t(
        'storage.hygieneDuplicate',
        { relatedCode: relatedTask.code, shaSuffix },
        lang
      );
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

    if (!deletable) {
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
      suggestedCommitSha: relatedTask ? relatedTask.commitSha || null : null,
      staleDays: staleDaysElapsed,
      recommendedActions: deletable ? ['delete', 'complete'] : ['complete', 'pause_then_delete'],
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
};
