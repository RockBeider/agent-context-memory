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

const COMMIT_ELIGIBILITY_CODES = Object.freeze({
  NOT_FOUND: 'TASK_NOT_FOUND',
  NOT_READY: 'TASK_NOT_READY',
  READY_INCOMPLETE: 'TASK_READY_INCOMPLETE',
  OPEN_SUBTASKS: OPEN_SUBTASKS_ERROR_CODE,
});

function hasNonBlankText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function hasNonBlankEntry(value) {
  if (!Array.isArray(value)) return false;
  return value.some((item) => String(item === undefined || item === null ? '' : item).replace(/^`|`$/g, '').trim());
}

/**
 * Returns the localized names of the Ready 3 elements (purpose/results/targets) that are missing or blank.
 */
function findMissingReadyElements(task, lang = DEFAULT_LANGUAGE) {
  const normLang = normalizeLanguage(lang) || DEFAULT_LANGUAGE;
  const missing = [];
  if (!task || !hasNonBlankText(task.purpose)) missing.push(t('storage.readyMissingPurpose', {}, normLang));
  if (!task || !hasNonBlankEntry(task.results)) missing.push(t('storage.readyMissingResults', {}, normLang));
  if (!task || !hasNonBlankEntry(task.targets)) missing.push(t('storage.readyMissingTargets', {}, normLang));
  return missing;
}

/**
 * Decides whether `task` (freshly read from the canonical store) may be committed by `acm commit` or
 * auto-completed as a shared-only group: it must exist, be `ready`, carry all 3 non-blank elements
 * and have no open subtasks. Returns `{ ok: true }` or `{ ok: false, code, message, ... }` without throwing.
 *
 * @param {object} store
 * @param {object|null} task
 * @param {{ lang?: string, id?: string, skipSubtasks?: boolean }} [options]
 */
function evaluateCommitEligibility(store, task, options = {}) {
  const normLang = normalizeLanguage(options.lang) || DEFAULT_LANGUAGE;
  if (!task || task.deletedAt) {
    const id = options.id || (task && task.code) || '';
    return {
      ok: false,
      code: COMMIT_ELIGIBILITY_CODES.NOT_FOUND,
      taskCode: id,
      message: t('storage.commitTaskNotFound', { id }, normLang),
    };
  }
  const status = normalizeTaskStatus(task.status);
  if (status !== 'ready') {
    return {
      ok: false,
      code: COMMIT_ELIGIBILITY_CODES.NOT_READY,
      taskCode: task.code,
      status,
      message: t('storage.commitTaskNotReady', { code: task.code, status: toDisplayStatus(status, normLang) }, normLang),
    };
  }
  const missing = findMissingReadyElements(task, normLang);
  if (missing.length > 0) {
    return {
      ok: false,
      code: COMMIT_ELIGIBILITY_CODES.READY_INCOMPLETE,
      taskCode: task.code,
      missing,
      message: t('storage.commitTaskReadyIncomplete', { code: task.code, missing: missing.join(', ') }, normLang),
    };
  }
  if (!options.skipSubtasks) {
    const open = findOpenSubtasks(store, task);
    if (open.length > 0) {
      const codes = open.map((child) => child.code);
      return {
        ok: false,
        code: COMMIT_ELIGIBILITY_CODES.OPEN_SUBTASKS,
        taskCode: task.code,
        openSubtasks: codes,
        message: t('storage.taskCompleteOpenSubtasksBlocked', { code: task.code, children: codes.join(', ') }, normLang),
      };
    }
  }
  return { ok: true, taskCode: task.code };
}

const DONE_TRANSITION_BLOCKED_ERROR_CODE = 'TASK_DONE_TRANSITION_BLOCKED';
const COMPLETION_TYPES = Object.freeze(['commit', 'manual', 'parent']);
const COMPLETION_ERROR_CODES = Object.freeze({
  ALREADY_DONE: 'TASK_ALREADY_DONE',
  INVALID_TYPE: 'TASK_COMPLETION_INVALID_TYPE',
  APPROVAL_REQUIRED: 'TASK_COMPLETION_APPROVAL_REQUIRED',
  REASON_REQUIRED: 'TASK_COMPLETION_REASON_REQUIRED',
  REQUIRES_READY: 'TASK_COMPLETION_REQUIRES_READY',
  SHA_REQUIRED: 'TASK_COMPLETION_SHA_REQUIRED',
  SHA_NOT_FOUND: 'TASK_COMPLETION_SHA_NOT_FOUND',
  GIT_UNAVAILABLE: 'TASK_COMPLETION_GIT_UNAVAILABLE',
  NOT_PARENT: 'TASK_COMPLETION_NOT_PARENT',
});

function createTaskError(code, messageKey, params, lang, extra = {}) {
  const normLang = normalizeLanguage(lang) || DEFAULT_LANGUAGE;
  const err = new Error(t(messageKey, params, normLang));
  err.code = code;
  Object.assign(err, extra);
  return err;
}

// 태스크 상태·커밋 자격 거부 코드(TASK_*, COMMIT_*)만 API 응답에 노출한다. 시스템 오류 코드(ENOENT 등)는 제외한다.
const STRUCTURED_TASK_ERROR_CODE_RE = /^(?:TASK|COMMIT)_[A-Z0-9_]+$/;

/**
 * 거부 오류에서 API 응답(MCP 도구 결과, 뷰어 HTTP)에 함께 보낼 구조화 필드를 고른다.
 * code는 TASK_*·COMMIT_* 형식일 때만, 목록 필드는 배열일 때만, 객체 필드는 일반 객체일 때만 포함한다.
 * 일괄 커밋이 실행 중 멈춘 경우 committed(성공 SHA)·failed·pending·retry로 결과를 알린다.
 * 커밋은 됐지만 완료 기록에 실패하면 unrecorded([{ code, sha, message }])를 함께 보낸다.
 */
function structuredTaskErrorFields(err) {
  if (!err || typeof err !== 'object') return {};
  const fields = {};
  if (typeof err.code === 'string' && STRUCTURED_TASK_ERROR_CODE_RE.test(err.code)) {
    fields.code = err.code;
    if (typeof err.taskCode === 'string' && err.taskCode) fields.taskCode = err.taskCode;
  }
  for (const key of ['missing', 'openSubtasks', 'blocked', 'committed', 'unrecorded', 'pending']) {
    if (Array.isArray(err[key])) fields[key] = err[key];
  }
  for (const key of ['failed', 'retry']) {
    if (err[key] && typeof err[key] === 'object' && !Array.isArray(err[key])) fields[key] = err[key];
  }
  if (typeof err.indexState === 'string' && err.indexState) fields.indexState = err.indexState;
  return fields;
}

/**
 * Decides whether an upsert must block a direct transition to `done` (a regular create/update must not complete a task).
 * Default: enforced unless `skipValidation` (internal sync/import/restore paths and completeTask itself).
 * `enforceLifecycleGuard` overrides it, so user-facing entry points (CLI/MCP/viewer) stay guarded even with
 * a user-supplied `--skip-validation` / `skipValidation`.
 */
function shouldEnforceLifecycleGuard(options = {}) {
  if (options && options.enforceLifecycleGuard !== undefined) return Boolean(options.enforceLifecycleGuard);
  return !(options && options.skipValidation);
}

/**
 * Throws TASK_DONE_TRANSITION_BLOCKED when a regular upsert would move a task (or create one) into `done`.
 * Tasks that are already `done` may keep their status.
 */
function assertDoneTransitionAllowed(existing, nextStatus, options = {}, lang = DEFAULT_LANGUAGE, newTaskLabel = '') {
  if (normalizeTaskStatus(nextStatus) !== 'done') return;
  if (existing && normalizeTaskStatus(existing.status) === 'done') return;
  if (!shouldEnforceLifecycleGuard(options)) return;
  const code = existing && existing.code ? existing.code : String(newTaskLabel || '').trim() || 'TSK';
  throw createTaskError(DONE_TRANSITION_BLOCKED_ERROR_CODE, 'storage.taskDoneTransitionBlocked', { code }, lang, {
    taskCode: existing ? existing.code : null,
  });
}

/**
 * Normalizes a stored completion type: 'commit' | 'manual' | 'parent', otherwise null.
 */
function normalizeCompletionType(value) {
  if (value === undefined || value === null) return null;
  const v = String(value).trim().toLowerCase();
  return COMPLETION_TYPES.includes(v) ? v : null;
}

/**
 * Lazily resolves whether `rootDir` is inside a Git repository and whether a SHA names an existing commit.
 */
function createGitCommitVerifier(rootDir) {
  let gitEnv = null;
  const loadEnv = () => {
    if (!gitEnv) {
      try {
        const { checkGitEnvironment } = require('../check-git.cjs');
        gitEnv = checkGitEnvironment(rootDir, { requireVersion: false }) || {};
      } catch (_) {
        gitEnv = {};
      }
    }
    return gitEnv;
  };
  return {
    isGitRepo() {
      const env = loadEnv();
      return Boolean(env.available && env.isRepo);
    },
    resolveCommit(sha) {
      const candidate = String(sha || '').trim();
      if (!/^[0-9a-f]{4,64}$/i.test(candidate) || !this.isGitRepo()) return null;
      try {
        const { spawnSync } = require('child_process');
        const { resolveGitExecutable } = require('../check-git.cjs');
        const res = spawnSync(resolveGitExecutable(), ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`], {
          cwd: rootDir,
          encoding: 'utf-8',
          shell: false,
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        if (res.error || res.status !== 0) return null;
        const full = String(res.stdout || '').trim();
        return /^[0-9a-f]{40,64}$/i.test(full) ? full : null;
      } catch (_) {
        return null;
      }
    },
  };
}

function listLiveSubtasks(store, task) {
  if (!store || typeof store.listTasks !== 'function' || !task || !task.code) return [];
  return store
    .listTasks({ includeDone: true, parentCode: task.code })
    .filter((child) => child && child.code !== task.code && !child.deletedAt);
}

/**
 * Validates a user-requested completion (CLI `task complete`, MCP `acm_task_complete`, viewer complete API)
 * and returns `{ type, commitSha, reason }` to record. Throws a coded error (state untouched) otherwise.
 * - commit: Git repository, `ready` with non-blank Purpose/Results/Targets, and a SHA naming an existing commit.
 * - manual: explicit approval and a non-blank reason (non-Git work, research, or work completed without `acm commit`).
 * - parent: the task has subtasks, all of them done, and explicit approval.
 * Without an explicit type: a SHA in a Git repository without a reason means `commit`, a task with subtasks
 * means `parent`, anything else `manual` (a SHA given with a reason, or outside Git, is kept as a reference).
 *
 * @param {object} store
 * @param {object} task
 * @param {{ type?: string, commitSha?: string, reason?: string, approved?: boolean }} request
 * @param {{ lang?: string, rootDir?: string, verifier?: object }} [options]
 */
function resolveCompletionRequest(store, task, request = {}, options = {}) {
  const lang = normalizeLanguage(options.lang) || DEFAULT_LANGUAGE;
  const code = task.code;
  const status = normalizeTaskStatus(task.status);
  if (status === 'done') {
    throw createTaskError(COMPLETION_ERROR_CODES.ALREADY_DONE, 'storage.taskAlreadyDone', { code }, lang, { taskCode: code });
  }

  let type = null;
  if (request.type !== undefined && request.type !== null && String(request.type).trim()) {
    type = String(request.type).trim().toLowerCase();
    if (!COMPLETION_TYPES.includes(type)) {
      throw createTaskError(
        COMPLETION_ERROR_CODES.INVALID_TYPE,
        'storage.taskCompletionInvalidType',
        { type: request.type, allowed: COMPLETION_TYPES.join(', ') },
        lang,
        { taskCode: code }
      );
    }
  }
  const sha = request.commitSha !== undefined && request.commitSha !== null ? String(request.commitSha).trim() : '';
  const reason = request.reason !== undefined && request.reason !== null ? String(request.reason).trim() : '';
  const approved = request.approved === true;
  const verifier = options.verifier || createGitCommitVerifier(options.rootDir || (store && store.rootDir) || process.cwd());
  const children = listLiveSubtasks(store, task);
  if (!type) {
    type = sha && !reason && verifier.isGitRepo() ? 'commit' : children.length > 0 ? 'parent' : 'manual';
  }

  // 미완료 하위 태스크가 남은 부모는 어떤 유형으로도 완료할 수 없다(기존 오류 코드 유지).
  assertNoOpenSubtasks(store, task, lang);

  if (type === 'commit') {
    if (!verifier.isGitRepo()) {
      throw createTaskError(COMPLETION_ERROR_CODES.GIT_UNAVAILABLE, 'storage.taskCompletionGitUnavailable', { code }, lang, {
        taskCode: code,
      });
    }
    if (!sha) {
      throw createTaskError(COMPLETION_ERROR_CODES.SHA_REQUIRED, 'storage.taskCompletionShaRequired', { code }, lang, {
        taskCode: code,
      });
    }
    const missing = status === 'ready' ? findMissingReadyElements(task, lang) : [];
    if (status !== 'ready' || missing.length > 0) {
      throw createTaskError(
        COMPLETION_ERROR_CODES.REQUIRES_READY,
        'storage.taskCompletionRequiresReady',
        {
          code,
          status: toDisplayStatus(status, lang),
          missing: missing.length > 0 ? missing.join(', ') : '-',
        },
        lang,
        { taskCode: code, ...(missing.length > 0 ? { missing } : {}) }
      );
    }
    const fullSha = verifier.resolveCommit(sha);
    if (!fullSha) {
      throw createTaskError(COMPLETION_ERROR_CODES.SHA_NOT_FOUND, 'storage.taskCompletionShaNotFound', { code, sha }, lang, {
        taskCode: code,
      });
    }
    return { type, commitSha: fullSha, reason: reason || null };
  }

  if (type === 'parent' && children.length === 0) {
    throw createTaskError(COMPLETION_ERROR_CODES.NOT_PARENT, 'storage.taskCompletionNotParent', { code }, lang, {
      taskCode: code,
    });
  }
  if (!approved) {
    throw createTaskError(
      COMPLETION_ERROR_CODES.APPROVAL_REQUIRED,
      'storage.taskCompletionApprovalRequired',
      { code, type },
      lang,
      { taskCode: code }
    );
  }
  if (type === 'manual' && !reason) {
    throw createTaskError(COMPLETION_ERROR_CODES.REASON_REQUIRED, 'storage.taskCompletionReasonRequired', { code }, lang, {
      taskCode: code,
    });
  }
  return { type, commitSha: sha || null, reason: reason || null };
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
  COMMIT_ELIGIBILITY_CODES,
  findMissingReadyElements,
  evaluateCommitEligibility,
  DONE_TRANSITION_BLOCKED_ERROR_CODE,
  COMPLETION_TYPES,
  COMPLETION_ERROR_CODES,
  shouldEnforceLifecycleGuard,
  assertDoneTransitionAllowed,
  normalizeCompletionType,
  createGitCommitVerifier,
  resolveCompletionRequest,
  structuredTaskErrorFields,
};
