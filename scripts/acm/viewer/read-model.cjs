/**
 * scripts/acm/viewer/read-model.cjs
 *
 * SQLite / Markdown 저장소 공용 로컬 뷰어 Read-Model 및 안전 가드 기반 경량 쓰기 계층.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { describeSessions, sessionLabel } = require('../session-adapters.cjs');
const { ACM_MANIFEST } = require('../acm-manifest.cjs');
const { createMemoryStore } = require('../storage/memory-store.cjs');
const {
  loadConfig,
  normalizeRetentionConfig,
  normalizeViewerConfig,
  normalizeMirrorConfig,
  validateRetentionValue,
  resolveConfigPath,
  resolveDbPath,
  resolveMirrorBaseDir,
  resolveGlobalStoreDir,
  isExternalDbPath,
} = require('../storage/config.cjs');
const { resolveTaskFiles, resolveMemoryFiles } = require('../storage/markdown-bridge.cjs');
const {
  normalizeTaskStatus,
  toDisplayStatus,
  parseCodeNumber,
  normalizePushState,
  isTaskPushPending,
  toTaskDisplayStatus,
  hasCustomSubtaskOrder,
  compareSubtasksByOrder,
} = require('../storage/id-utils.cjs');
const { checkGitEnvironment, resolveCommitUrlTemplate } = require('../check-git.cjs');
const { reconcilePushState } = require('../push-state.cjs');
const { scrubRecords } = require('../storage/secret-scrubber.cjs');
const {
  isTaskDeletable,
  getTaskDeleteNonRevertNotice,
  detectTaskCleanupSuggestions,
  buildOpenSubtasksWarning,
  findMissingReadyElements,
  COMMIT_ELIGIBILITY_CODES,
  DONE_TRANSITION_BLOCKED_ERROR_CODE,
  COMPLETION_ERROR_CODES,
} = require('../storage/task-hygiene.cjs');
const {
  normalizeWorkspaceKey,
  isAcmWorkspace,
  isIdeInternalOrPluginDir,
} = require('../storage/workspace-registry.cjs');
const {
  isTempDirectoryPath,
  hasExplicitMirrorTarget,
  resolveMirrorProjectId,
  getMirrorProjectDir,
  inspectMirrorStatus,
} = require('../storage/shadow-mirror.cjs');
const {
  openGlobalStore,
  shouldAllowImplicitGlobalFallback,
  searchAcrossScopes,
  listPatternsAcrossScopes,
} = require('../storage/global-store.cjs');
const { resolveLanguage, createTranslator } = require('../i18n.cjs');
const { previewTaskCommit, executeTaskCommit, buildReadyTaskWarnings } = require('../group-status.cjs');

const ALLOWED_VIEWER_TABS = ['tasks', 'patterns', 'adrs', 'archive'];
// 'unpushed': 커밋 완료(done)지만 원격 반영이 확인되지 않은 태스크(표시 전용 파생 상태)
const ALLOWED_TASK_FILTERS = ['all', 'active', 'todo', 'in_progress', 'ready', 'unpushed', 'paused', 'done'];
const ALLOWED_VIEWER_SCOPES = ['project', 'global', 'all', 'all_projects'];
const WRITABLE_TASK_STATUSES = ['todo', 'in_progress', 'paused', 'ready'];
const TASK_STATUS_SORT_ORDER = { in_progress: 0, ready: 1, unpushed: 1.5, todo: 2, paused: 3, done: 4 };

/**
 * 뷰어 정렬·필터용 상태 키. 푸시 대기 done은 'unpushed'로 구분한다.
 */
function viewerTaskStatusKey(task) {
  return isTaskPushPending(task) ? 'unpushed' : normalizeTaskStatus(task && task.status);
}

/**
 * 뷰어 조회 경로에서 푸시 대기 태스크의 원격 반영 여부를 조정한다(실패해도 조회를 깨뜨리지 않음).
 */
function safeReconcilePushState(rootDir, store, lang) {
  try {
    return reconcilePushState(rootDir, store, { lang });
  } catch (_) {
    return null;
  }
}

/**
 * 뷰어 목록·검색의 결과 상한을 해석한다. 0 또는 'all'은 상한 없음(Infinity)이고,
 * 그 외 값은 [1, cap] 범위로 제한하며 숫자가 아니면 fallback을 쓴다.
 * 뷰어 UI는 전체 결과를 받아 초기 표시·더보기 건수로 나눠 그리므로 0을 보낸다.
 */
function resolveViewerLimit(limit, fallback, cap) {
  const raw = typeof limit === 'string' ? limit.trim().toLowerCase() : limit;
  if (raw === 0 || raw === '0' || raw === 'all') return Infinity;
  return Math.max(1, Math.min(cap, Number(raw) || fallback));
}

function normalizeViewerScope(rawScope, lang = 'en') {
  if (rawScope === undefined || rawScope === null || String(rawScope).trim() === '') {
    return 'project';
  }
  const norm = String(rawScope).trim().toLowerCase();
  if (norm === 'project' || norm === 'local') return 'project';
  if (norm === 'global') return 'global';
  if (
    norm === 'all' ||
    norm === 'project+global' ||
    norm === 'include-global' ||
    norm === 'include_global'
  ) {
    return 'all';
  }
  if (
    norm === 'all_projects' ||
    norm === 'all-projects' ||
    norm === 'cross-project' ||
    norm === 'cross_project'
  ) {
    return 'all_projects';
  }
  const tr = createTranslator(lang);
  throw new Error(tr('viewer.invalidScope', { scope: rawScope }));
}

function createNoopGlobalStore() {
  return {
    providerName: 'sqlite',
    globalDir: '',
    listPatterns: () => [],
    getPattern: () => null,
    search: () => [],
    close: () => {},
  };
}

function parseTimestampMs(raw) {
  if (!raw) return 0;
  const ms = Date.parse(String(raw));
  return Number.isFinite(ms) ? ms : 0;
}

function compareViewerTieBreakDesc(a, b, prefix = '') {
  if (prefix) {
    const na = parseCodeNumber(a && a.code, prefix);
    const nb = parseCodeNumber(b && b.code, prefix);
    if (na !== null && nb !== null && na !== nb) {
      return nb - na;
    }
  }
  const ua = parseTimestampMs(a && a.updatedAt);
  const ub = parseTimestampMs(b && b.updatedAt);
  if (ub !== ua) return ub - ua;

  const ca = parseTimestampMs(a && a.createdAt);
  const cb = parseTimestampMs(b && b.createdAt);
  if (cb !== ca) return cb - ca;

  const ida = String((a && (a.uid || a.code)) || '');
  const idb = String((b && (b.uid || b.code)) || '');
  return idb.localeCompare(ida);
}

/**
 * Sorts viewer tasks by status priority (matching TASK_GROUP_ORDER) and newest-first timestamps.
 */
function compareViewerTasks(a, b) {
  const sa = viewerTaskStatusKey(a);
  const sb = viewerTaskStatusKey(b);
  const oa = Object.prototype.hasOwnProperty.call(TASK_STATUS_SORT_ORDER, sa)
    ? TASK_STATUS_SORT_ORDER[sa]
    : 99;
  const ob = Object.prototype.hasOwnProperty.call(TASK_STATUS_SORT_ORDER, sb)
    ? TASK_STATUS_SORT_ORDER[sb]
    : 99;
  if (oa !== ob) return oa - ob;

  // For done tasks, prioritize completedAt so batch-migrated historical tasks retain completion order.
  const ta =
    sa === 'done' || sa === 'unpushed'
      ? parseTimestampMs((a && (a.completedAt || a.updatedAt || a.createdAt)) || '')
      : parseTimestampMs((a && (a.updatedAt || a.createdAt)) || '');
  const tb =
    sb === 'done' || sb === 'unpushed'
      ? parseTimestampMs((b && (b.completedAt || b.updatedAt || b.createdAt)) || '')
      : parseTimestampMs((b && (b.updatedAt || b.createdAt)) || '');
  if (tb !== ta) return tb - ta;

  return compareViewerTieBreakDesc(a, b, 'TSK');
}

function compareViewerPatterns(a, b) {
  const ta = parseTimestampMs((a && (a.updatedAt || a.createdAt)) || '');
  const tb = parseTimestampMs((b && (b.updatedAt || b.createdAt)) || '');
  if (tb !== ta) return tb - ta;

  return compareViewerTieBreakDesc(a, b, 'P');
}

function compareViewerAdrs(a, b) {
  const da = String((a && a.date) || '');
  const db = String((b && b.date) || '');
  if (da !== db) return db.localeCompare(da);

  const ta = parseTimestampMs((a && (a.updatedAt || a.createdAt)) || '');
  const tb = parseTimestampMs((b && (b.updatedAt || b.createdAt)) || '');
  if (tb !== ta) return tb - ta;

  return compareViewerTieBreakDesc(a, b, 'LOG');
}

function compareViewerArchive(a, b) {
  const ta = parseTimestampMs((a && (a.archivedAt || a.completedAt || a.updatedAt || a.createdAt)) || '');
  const tb = parseTimestampMs((b && (b.archivedAt || b.completedAt || b.updatedAt || b.createdAt)) || '');
  if (tb !== ta) return tb - ta;

  const prefix = a && b && a.kind === b.kind ? (a.kind === 'pattern' ? 'P' : 'TSK') : '';
  return compareViewerTieBreakDesc(a, b, prefix);
}

const RAW_STATUS_ALIASES = {
  todo: 'todo',
  ' ': 'todo',
  pending: 'todo',
  대기: 'todo',
  in_progress: 'in_progress',
  'in progress': 'in_progress',
  inprogress: 'in_progress',
  '진행 중': 'in_progress',
  진행중: 'in_progress',
  ready: 'ready',
  '커밋 대기': 'ready',
  커밋대기: 'ready',
  paused: 'paused',
  보류: 'paused',
  done: 'done',
  x: 'done',
  completed: 'done',
  완료: 'done',
};

function parseExplicitStatus(raw) {
  const cleaned = String(raw || '').trim().toLowerCase();
  if (!cleaned) return null;
  if (Object.prototype.hasOwnProperty.call(RAW_STATUS_ALIASES, cleaned)) {
    return RAW_STATUS_ALIASES[cleaned];
  }
  return null;
}

function buildTaskHierarchyContext(tasks = []) {
  const byUid = new Map();
  const childrenByParentUid = new Map();

  for (const item of Array.isArray(tasks) ? tasks : []) {
    if (!item || item.deletedAt) continue;
    const uid = item.uid || item.code;
    if (uid) byUid.set(uid, item);
  }

  for (const item of byUid.values()) {
    const pUid = item.parentUid || null;
    if (!pUid) continue;
    if (!childrenByParentUid.has(pUid)) {
      childrenByParentUid.set(pUid, []);
    }
    childrenByParentUid.get(pUid).push(item);
  }

  const summaryByParentUid = new Map();
  for (const [pUid, children] of childrenByParentUid.entries()) {
    const hasCustomOrder = hasCustomSubtaskOrder(children);
    if (hasCustomOrder) {
      // 뷰어는 최신/상위 순번이 위에 오도록 내림차순(DESC: #N -> #1)으로 표시한다.
      children.sort((a, b) => compareSubtasksByOrder(a, b, true));
    } else {
      children.sort((a, b) => {
        const ca = parseTimestampMs(a && a.createdAt);
        const cb = parseTimestampMs(b && b.createdAt);
        if (cb !== ca) return cb - ca;
        const ua = String((a && a.uid) || '');
        const ub = String((b && b.uid) || '');
        if (ub !== ua) return ub.localeCompare(ua);
        return String((b && b.code) || '').localeCompare(String((a && a.code) || ''));
      });
    }

    const summary = {
      total: children.length,
      done: 0,
      inProgress: 0,
      ready: 0,
      todo: 0,
      paused: 0,
      pushPending: 0,
      allDone: false,
      hasCustomOrder,
    };
    for (const c of children) {
      const st = normalizeTaskStatus(c.status);
      if (isTaskPushPending(c)) summary.pushPending += 1;
      if (st === 'done') summary.done += 1;
      else if (st === 'in_progress') summary.inProgress += 1;
      else if (st === 'ready') summary.ready += 1;
      else if (st === 'paused') summary.paused += 1;
      else summary.todo += 1;
    }
    summary.allDone = summary.total > 0 && summary.done === summary.total;
    summaryByParentUid.set(pUid, summary);
  }

  return { byUid, childrenByParentUid, summaryByParentUid };
}

/**
 * Normalizes a task, pattern, or ADR record into a unified viewer DTO.
 */
function normalizeRecordForViewer(kind, record, lang = 'en', sourceMeta = null, hierarchyCtx = null) {
  if (!record || typeof record !== 'object') return null;

  const source = (sourceMeta && sourceMeta.source) || record.source || 'project';
  const projectId = (sourceMeta && sourceMeta.projectId) || record.projectId || null;
  const projectName = (sourceMeta && sourceMeta.projectName) || record.projectName || null;
  const projectPath = (sourceMeta && sourceMeta.projectPath) || record.projectPath || null;

  if (kind === 'task') {
    const uid = record.uid || record.code;
    const status = normalizeTaskStatus(record.status);
    const parentUid = record.parentUid || null;
    const parentRec =
      parentUid && hierarchyCtx && hierarchyCtx.byUid ? hierarchyCtx.byUid.get(parentUid) || null : null;
    const summary =
      hierarchyCtx && hierarchyCtx.summaryByParentUid
        ? hierarchyCtx.summaryByParentUid.get(uid) || null
        : record.subtaskSummary || null;
    const meta = record.commitSha
      ? String(record.commitSha).slice(0, 7)
      : String(record.archivedAt || record.completedAt || record.updatedAt || record.createdAt || '').slice(0, 10);
    return {
      uid,
      kind: 'task',
      code: record.code || '',
      title: record.title || '',
      status,
      statusLabel: toTaskDisplayStatus(record, lang),
      purpose: record.purpose || '',
      results: Array.isArray(record.results) ? record.results : [],
      targets: Array.isArray(record.targets) ? record.targets : [],
      owner: record.owner || '',
      groupName: record.groupName || '',
      parentUid,
      parentCode: record.parentCode || (parentRec ? parentRec.code : null),
      parentTitle: record.parentTitle || (parentRec ? parentRec.title : null),
      sortOrder: Number.isInteger(record.sortOrder) ? record.sortOrder : null,
      subtaskSummary: summary,
      isGroupContext: Boolean(record.isGroupContext),
      leaseOwner: record.leaseOwner || null,
      leaseExpiresAt: record.leaseExpiresAt || null,
      commitSha: record.commitSha || null,
      // 원격 반영 상태: 'pending'(커밋 완료·푸시 대기) | 'pushed' | null(해당 없음·레거시 완료)
      pushState: normalizePushState(record.pushState),
      pushedAt: record.pushedAt || null,
      pushPending: isTaskPushPending(record),
      // 푸시 대기 커밋은 원격에 아직 없어 링크가 404가 되므로 링크 대상에서 제외한다.
      commitLinkable: Boolean(record.commitSha) && !isTaskPushPending(record),
      // 완료 유형: 'commit' | 'manual' | 'parent' | null(레거시·미기록)
      completionType: record.completionType || null,
      completionReason: record.completionReason || null,
      completedAt: record.completedAt || null,
      archivedAt: record.archivedAt || null,
      createdAt: record.createdAt || null,
      updatedAt: record.updatedAt || null,
      source,
      projectId,
      projectName,
      projectPath,
      meta,
    };
  }

  if (kind === 'pattern') {
    const status = record.archivedAt ? 'archived' : 'active';
    return {
      uid: record.uid || record.code,
      kind: 'pattern',
      ...(source === 'global' || source === 'mirror' ? { relatedRecords: [] } : {}),
      code: record.code || '',
      title: record.title || '',
      category: record.category || '',
      summary: record.summary || '',
      symptom: record.symptom || '',
      solution: record.solution || '',
      relatedFiles: Array.isArray(record.relatedFiles) ? record.relatedFiles : [],
      tags: Array.isArray(record.tags) ? record.tags : [],
      version: Number(record.version) || 1,
      supersedesUid: record.supersedesUid || null,
      archivedAt: record.archivedAt || null,
      scope: record.scope || (source === 'global' ? 'global' : 'local'),
      source,
      projectId,
      projectName,
      projectPath,
      author: record.author || '',
      createdAt: record.createdAt || null,
      updatedAt: record.updatedAt || null,
      status,
      statusLabel: status === 'archived' ? (lang === 'ko' ? '아카이브' : 'Archived') : lang === 'ko' ? '활성' : 'Active',
      meta: record.category || 'General',
    };
  }

  if (kind === 'adr') {
    const status = record.status || 'accepted';
    return {
      uid: record.uid || record.code,
      kind: 'adr',
      code: record.code || '',
      title: record.title || '',
      date: record.date || '',
      summary: record.summary || '',
      relatedArea: record.relatedArea || '',
      relatedTaskCode: record.relatedTaskCode || '',
      branch: record.branch || '',
      context: record.context || '',
      decision: record.decision || '',
      impact: record.impact || '',
      status,
      statusLabel: status,
      source,
      projectId,
      projectName,
      projectPath,
      author: record.author || '',
      createdAt: record.createdAt || null,
      updatedAt: record.updatedAt || null,
      meta: record.date || String(record.createdAt || '').slice(0, 10),
    };
  }

  return null;
}

/**
 * Windows 드라이브 문자(d:\ → D:\)를 대문자로 통일한다. 호스트마다 드라이브 대소문자가 달라
 * 뷰어 선택상자의 값과 옵션이 어긋나는 문제를 막기 위한 표기 정규화다.
 */
function canonicalizeDriveLetter(p) {
  return typeof p === 'string' && /^[a-z]:[\\/]/.test(p) ? p[0].toUpperCase() + p.slice(1) : p;
}

/**
 * Normalizes, deduplicates, and summarizes candidate workspaces for the viewer switcher.
 *
 * 프로젝트 선택상자 기준:
 * - 후보: IDE가 연 폴더(options.ideRoots) → 최근 사용(candidateRoots, 최근 순) → 활성 프로젝트(목록에 없을 때만 끝에 추가).
 *   활성 프로젝트는 위치를 옮기지 않고 active 플래그로만 표시한다(전환할 때마다 순서가 바뀌지 않게).
 * - ACM 미설치 폴더는 IDE가 연 폴더이거나 활성 프로젝트일 때만 포함한다.
 * - 각 항목의 source는 'ide' | 'recent'이다.
 */
function listViewerWorkspaces(activeRootDir, candidateRoots = [], options = {}) {
  const activeResolved =
    typeof activeRootDir === 'string' && activeRootDir.trim()
      ? canonicalizeDriveLetter(path.resolve(activeRootDir.trim()))
      : null;
  const activeKey = activeResolved ? normalizeWorkspaceKey(activeResolved) : null;
  const excludeFallbackKeys = new Set(
    (options && Array.isArray(options.excludeUninitializedFallbackRoots)
      ? options.excludeUninitializedFallbackRoots
      : []
    )
      .filter((p) => typeof p === 'string' && p.trim())
      .map((p) => normalizeWorkspaceKey(p.trim()))
  );

  const seen = new Set();
  const entries = [];
  const ideRoots = options && Array.isArray(options.ideRoots) ? options.ideRoots : [];
  const rawList = [
    ...ideRoots.map((p) => ({ raw: p, source: 'ide' })),
    ...(Array.isArray(candidateRoots) ? candidateRoots : []).map((p) => ({ raw: p, source: 'recent' })),
    ...(activeResolved ? [{ raw: activeResolved, source: 'recent' }] : []),
  ];

  for (const { raw, source } of rawList) {
    if (!raw || typeof raw !== 'string' || !raw.trim()) continue;
    let resolved;
    try {
      resolved = canonicalizeDriveLetter(path.resolve(raw.trim()));
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) continue;
    } catch (_) {
      continue;
    }
    const key = normalizeWorkspaceKey(resolved);
    if (seen.has(key)) continue;
    const initialized = isAcmWorkspace(resolved);
    if (isIdeInternalOrPluginDir(resolved) && !initialized) continue;
    const active = activeKey !== null && key === activeKey;
    // 최근 목록·레지스트리의 미설치 폴더는 활성일 때만 노출한다(IDE가 연 폴더는 항상 노출).
    if (!initialized && source !== 'ide' && !active) continue;
    seen.add(key);
    entries.push({
      path: resolved,
      key,
      name: path.basename(resolved) || resolved,
      initialized,
      active,
      source,
    });
  }

  const hasOtherValid = entries.some((it) => !excludeFallbackKeys.has(it.key) || it.initialized);
  const filtered = hasOtherValid
    ? entries.filter((it) => !(excludeFallbackKeys.has(it.key) && !it.initialized))
    : entries;

  const nameCounts = new Map();
  for (const item of filtered) {
    nameCounts.set(item.name, (nameCounts.get(item.name) || 0) + 1);
  }

  return filtered.map((item) => {
    let label = item.name;
    if ((nameCounts.get(item.name) || 0) > 1) {
      const parent = path.basename(path.dirname(item.path));
      label = parent ? `${parent}/${item.name}` : item.path;
    }
    return {
      path: item.path,
      name: item.name,
      label,
      initialized: item.initialized,
      active: item.active,
      source: item.source,
    };
  });
}

/**
 * Computes a lightweight mtimeMs:size signature string for a single file.
 */
function statFileSignature(filePath) {
  if (!filePath) return 'missing';
  try {
    const stat = fs.statSync(filePath);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch (_) {
    return 'missing';
  }
}

/**
 * Computes a deterministic short signature reflecting SQLite (-wal/-shm) or Markdown storage metadata.
 */
function computeViewerDataSignature(rootDir = process.cwd(), { config = null, provider = null } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const cfg = config || loadConfig(resolvedRoot);
  const effProvider = provider || (cfg && cfg.storage && cfg.storage.provider) || 'markdown';
  const initialized = isAcmWorkspace(resolvedRoot);
  const parts = [
    `provider=${effProvider}`,
    `init=${initialized ? '1' : '0'}`,
    `config=${statFileSignature(resolveConfigPath(resolvedRoot))}`,
  ];

  if (effProvider === 'sqlite') {
    const dbPath = resolveDbPath(resolvedRoot, cfg);
    parts.push(
      `db=${statFileSignature(dbPath)}`,
      `wal=${statFileSignature(`${dbPath}-wal`)}`,
      `shm=${statFileSignature(`${dbPath}-shm`)}`
    );
  } else {
    const { taskFile, completedFile } = resolveTaskFiles(resolvedRoot);
    const { changelogFile, patternsIndexFile, patternsDir } = resolveMemoryFiles(resolvedRoot);
    parts.push(
      `task=${statFileSignature(taskFile)}`,
      `completed=${statFileSignature(completedFile)}`,
      `changelog=${statFileSignature(changelogFile)}`,
      `patternsIndex=${statFileSignature(patternsIndexFile)}`
    );

    let patternFiles = [];
    try {
      if (patternsDir && fs.existsSync(patternsDir) && fs.statSync(patternsDir).isDirectory()) {
        patternFiles = fs
          .readdirSync(patternsDir)
          .filter((name) => /\.md$/i.test(name))
          .sort((a, b) => a.localeCompare(b));
      } else {
        parts.push('patternsDir=missing');
      }
    } catch (_) {
      parts.push('patternsDir=missing');
    }

    for (const fileName of patternFiles) {
      parts.push(`pattern:${fileName}=${statFileSignature(path.join(patternsDir, fileName))}`);
    }
  }

  if (hasExplicitMirrorTarget(cfg) || !isTempDirectoryPath(resolvedRoot)) {
    try {
      const identity = resolveMirrorProjectId(resolvedRoot, cfg);
      const mPaths = getMirrorProjectDir(identity.projectId, cfg);
      parts.push(`mirrorManifest=${statFileSignature(mPaths.manifestPath)}`);
    } catch (_) {}
  }

  if (shouldAllowImplicitGlobalFallback(resolvedRoot)) {
    const gDir = resolveGlobalStoreDir();
    parts.push(
      `globalDb=${statFileSignature(path.join(gDir, 'memory.db'))}`,
      `globalWal=${statFileSignature(path.join(gDir, 'memory.db-wal'))}`,
      `globalJson=${statFileSignature(path.join(gDir, 'patterns.json'))}`
    );
  }

  const digest = crypto.createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 24);
  return `${effProvider}:${initialized ? '1' : '0'}:${digest}`;
}

/**
 * Resolves the remote commit page URL template without letting Git probing break the overview.
 */
function safeResolveCommitUrlTemplate(rootDir) {
  try {
    return resolveCommitUrlTemplate(rootDir) || null;
  } catch (_) {
    return null;
  }
}

/**
 * Returns storage stats, retention policy, record counts, and Git metadata for the workspace.
 */
function getViewerOverview(rootDir = process.cwd(), { lang = null } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const effLang = resolveLanguage(resolvedRoot, lang);
  const config = loadConfig(resolvedRoot);
  const retention = normalizeRetentionConfig(config.retention);
  const viewerCfg = normalizeViewerConfig(config.viewer);
  const mirrorCfg = normalizeMirrorConfig(config.mirror);
  const git = checkGitEnvironment(resolvedRoot);
  const onlineCfg = config && config.online && typeof config.online === 'object' ? config.online : {};

  let overview = null;
  let resolvedProvider = (config.storage && config.storage.provider) || 'markdown';
  const store = createMemoryStore(resolvedRoot, { config, lang: effLang, skipProjection: true });
  try {
    if (git.isRepo) safeReconcilePushState(resolvedRoot, store, effLang);
    const stats = store.getStats();
    const pushPendingCount =
      typeof store.listPushPendingTasks === 'function' ? store.listPushPendingTasks().length : 0;
    const visibleTasks = store.listTasks({ includeDone: true, includeArchived: false });
    const taskGroups = new Map();
    for (const task of visibleTasks) {
      const name = String(task.groupName || '').trim();
      if (!name || task.deletedAt || task.archivedAt) continue;
      const key = name.toLowerCase();
      if (!taskGroups.has(key)) taskGroups.set(key, { name, count: 0 });
      taskGroups.get(key).count++;
    }
    const cleanupSuggestions = detectTaskCleanupSuggestions(visibleTasks, { lang: effLang });
    const taskTotal = Number(stats.tasks && stats.tasks.total) || 0;
    const taskArchived = Number(stats.tasks && stats.tasks.archived) || 0;
    const patArchived = Number(stats.patterns && stats.patterns.archived) || 0;
    resolvedProvider = stats.provider || resolvedProvider;

    const mirrorBaseDir = resolveMirrorBaseDir(config);
    const allowMirrorInspect = hasExplicitMirrorTarget(config) || !isTempDirectoryPath(resolvedRoot);
    let mirrorSummary = {
      enabled: mirrorCfg.enabled !== false,
      autoScrub: Boolean(mirrorCfg.autoScrub),
      maxHistory: mirrorCfg.maxHistory,
      projectId: null,
      exists: false,
      healthy: false,
      updatedAt: null,
      historyCount: 0,
      scrubbed: false,
      redactedCount: 0,
      counts: null,
      baseDir: mirrorBaseDir,
      mirrorDir: null,
    };
    try {
      const identity = resolveMirrorProjectId(resolvedRoot, config);
      mirrorSummary.projectId = identity.projectId;
      if (allowMirrorInspect) {
        const mStatus = inspectMirrorStatus(resolvedRoot, { config, allowTemp: true });
        mirrorSummary = {
          ...mirrorSummary,
          projectId: mStatus.projectId || identity.projectId,
          exists: Boolean(mStatus.exists),
          healthy: Boolean(mStatus.healthy),
          updatedAt: (mStatus.manifest && mStatus.manifest.updatedAt) || null,
          historyCount: Array.isArray(mStatus.history) ? mStatus.history.length : 0,
          scrubbed: Boolean(mStatus.manifest && mStatus.manifest.scrubbed),
          redactedCount: Number(mStatus.manifest && mStatus.manifest.redactedCount) || 0,
          counts: (mStatus.manifest && mStatus.manifest.counts) || null,
          baseDir: mStatus.baseDir || mirrorBaseDir,
          mirrorDir: mStatus.mirrorDir || null,
        };
      }
    } catch (_) {}

    let globalStoreSummary = {
      exists: false,
      provider: 'sqlite',
      path: resolveGlobalStoreDir(),
      dbSizeBytes: 0,
      patterns: { total: 0, active: 0, superseded: 0, archived: 0 },
    };
    if (shouldAllowImplicitGlobalFallback(resolvedRoot)) {
      const gs = openGlobalStore({ lang: effLang });
      try {
        const gStats = gs.getStats();
        globalStoreSummary = {
          exists: Boolean(gStats.exists),
          provider: gStats.provider || 'sqlite',
          path: gStats.path || gs.storePath,
          dbSizeBytes: Number(gStats.dbSizeBytes) || 0,
          patterns: gStats.patterns || { total: 0, active: 0, superseded: 0, archived: 0 },
        };
      } finally {
        gs.close();
      }
    }

    const dbPathResolved =
      stats.dbPath || (resolvedProvider === 'sqlite' ? resolveDbPath(resolvedRoot, config) : null);
    const isExtDb = Boolean(
      stats.isExternalDb ||
        (resolvedProvider === 'sqlite' &&
          isExternalDbPath(resolvedRoot, config.storage && config.storage.dbPath))
    );

    overview = {
      acmVersion: ACM_MANIFEST.version,
      rootDir: resolvedRoot,
      workspaceName: path.basename(resolvedRoot) || resolvedRoot,
      initialized: isAcmWorkspace(resolvedRoot),
      isPluginOrInternalDir: isIdeInternalOrPluginDir(resolvedRoot),
      provider: resolvedProvider,
      schemaVersion: String(stats.schemaVersion || ''),
      dbSizeBytes: Number(stats.dbSizeBytes) || 0,
      markdownProjection: Boolean(config.storage && config.storage.markdownProjection),
      language: effLang,
      storage: {
        provider: resolvedProvider,
        dbPath: dbPathResolved,
        isExternalDb: isExtDb,
      },
      retention,
      viewer: {
        autoRefreshIntervalSec: viewerCfg.autoRefreshIntervalSec,
        listInitialSize: viewerCfg.listInitialSize,
        listPageSize: viewerCfg.listPageSize,
      },
      mirror: mirrorSummary,
      globalStore: globalStoreSummary,
      online: {
        configured: Boolean(onlineCfg.provider),
        provider: onlineCfg.provider || null,
        projectId: onlineCfg.projectId || null,
        includeCustomConfig: Boolean(onlineCfg.includeCustomConfig),
      },
      cleanupSuggestions,
      taskGroups: [...taskGroups.values()],
      counts: {
        tasks: {
          total: taskTotal,
          active: Number(stats.tasks && stats.tasks.active) || 0,
          ready: Number(stats.tasks && stats.tasks.ready) || 0,
          done: Number(stats.tasks && stats.tasks.done) || 0,
          // done 중 원격 반영이 확인되지 않은(커밋 완료·푸시 대기) 건수
          pushPending: pushPendingCount,
          archived: taskArchived,
          visible: Math.max(0, taskTotal - taskArchived),
        },
        patterns: {
          total: Number(stats.patterns && stats.patterns.total) || 0,
          active: Number(stats.patterns && stats.patterns.active) || 0,
          superseded: Number(stats.patterns && stats.patterns.superseded) || 0,
          archived: patArchived,
        },
        adrs: {
          total: Number(stats.adrs && stats.adrs.total) || 0,
        },
        archive: taskArchived + patArchived,
        syncLogCount: Number(stats.syncLogCount) || 0,
      },
      git: {
        available: Boolean(git.available),
        isRepo: Boolean(git.isRepo),
        version: git.version || null,
        // 현재 프로젝트 레코드의 커밋 SHA를 원격 커밋 페이지로 연결하는 템플릿(`{sha}` 치환자). 미지원 원격은 null.
        commitUrlTemplate: git.isRepo ? safeResolveCommitUrlTemplate(resolvedRoot) : null,
      },
      generatedAt: new Date().toISOString(),
    };
  } finally {
    store.close();
  }
  // Compute signature after store.close() so temporary read WAL/SHM activity is settled.
  overview.dataSignature = computeViewerDataSignature(resolvedRoot, {
    config,
    provider: resolvedProvider,
  });
  return overview;
}

/**
 * Lists normalized records for a specific viewer tab (`tasks`, `patterns`, `adrs`, `archive`).
 */
function listViewerItems(
  rootDir = process.cwd(),
  { tab = 'tasks', status = 'all', groupName = '', scope = 'project', limit = 200, lang = null } = {}
) {
  const resolvedRoot = path.resolve(rootDir);
  const effLang = resolveLanguage(resolvedRoot, lang);
  const tr = createTranslator(effLang);
  const normTab = String(tab || 'tasks').trim().toLowerCase();

  if (!ALLOWED_VIEWER_TABS.includes(normTab)) {
    throw new Error(tr('viewer.invalidTab', { tab }));
  }

  const normStatus = String(status || 'all').trim().toLowerCase();
  if (normTab === 'tasks' && !ALLOWED_TASK_FILTERS.includes(normStatus)) {
    throw new Error(tr('viewer.invalidStatus', { status }));
  }

  const normScope = normalizeViewerScope(scope, effLang);
  const maxLimit = resolveViewerLimit(limit, 200, 1000);
  const config = loadConfig(resolvedRoot);
  const store = createMemoryStore(resolvedRoot, { config, lang: effLang, skipProjection: true });
  try {
    let items = [];
    let sources = null;

    if (normTab === 'tasks') {
      safeReconcilePushState(resolvedRoot, store, effLang);
      const allVisible = store
        .listTasks({ includeDone: true, includeArchived: false })
        .filter((item) => item && !item.archivedAt && !item.deletedAt);
      const hierarchyCtx = buildTaskHierarchyContext(allVisible);

      let raw = allVisible;
      if (normStatus === 'active') {
        const activeGroupParents = new Set();
        for (const item of allVisible) {
          if (viewerTaskStatusKey(item) !== 'done') {
            if (hierarchyCtx.childrenByParentUid.has(item.uid)) {
              activeGroupParents.add(item.uid);
            }
            if (item.parentUid) {
              activeGroupParents.add(item.parentUid);
            }
          }
        }
        raw = allVisible
          .filter((item) => {
            // 푸시 대기(커밋 완료) 태스크는 아직 끝나지 않은 작업으로 보고 active에 포함한다.
            const st = viewerTaskStatusKey(item);
            if (st !== 'done') return true;
            if (activeGroupParents.has(item.uid)) return true;
            if (item.parentUid && activeGroupParents.has(item.parentUid)) return true;
            return false;
          })
          .map((item) =>
            viewerTaskStatusKey(item) === 'done'
              ? { ...item, isGroupContext: true }
              : item
          );
      } else if (normStatus !== 'all') {
        raw = allVisible.filter((item) => viewerTaskStatusKey(item) === normStatus);
      }
      const groupKey = String(groupName || '').trim().toLowerCase();
      if (groupKey) raw = raw.filter((task) => String(task.groupName || '').trim().toLowerCase() === groupKey);
      items = raw
        .map((item) => normalizeRecordForViewer('task', item, effLang, null, hierarchyCtx))
        .sort(compareViewerTasks);
    } else if (normTab === 'patterns') {
      if (normScope === 'project') {
        const raw = store
          .listPatterns({ includeSuperseded: true, includeArchived: false })
          .filter((item) => item && !item.archivedAt && !item.deletedAt);
        items = raw
          .map((item) => normalizeRecordForViewer('pattern', item, effLang))
          .sort(compareViewerPatterns);
      } else {
        const allowGlobal = shouldAllowImplicitGlobalFallback(resolvedRoot);
        const allowMirrors = hasExplicitMirrorTarget(config) || !isTempDirectoryPath(resolvedRoot);
        const res = listPatternsAcrossScopes(resolvedRoot, {
          config,
          scope: normScope === 'global' ? 'global' : 'all',
          allProjects: normScope === 'all_projects' && allowMirrors,
          includeSuperseded: true,
          lang: effLang,
          store: isAcmWorkspace(resolvedRoot) ? store : null,
          globalStore: allowGlobal ? undefined : createNoopGlobalStore(),
        });
        const seenUids = new Set();
        const normalized = [];
        for (const rawItem of res.patterns || []) {
          if (!rawItem || rawItem.archivedAt || rawItem.deletedAt) continue;
          const uid = rawItem.uid || rawItem.code;
          if (uid && seenUids.has(uid)) continue;
          if (uid) seenUids.add(uid);
          const normItem = normalizeRecordForViewer('pattern', rawItem, effLang, {
            source: rawItem.source || (normScope === 'global' ? 'global' : 'project'),
            projectId: rawItem.projectId || null,
            projectName: rawItem.projectName || null,
            projectPath: rawItem.projectPath || null,
          });
          if (normItem) normalized.push(normItem);
        }
        items = normalized.sort(compareViewerPatterns);
        sources = res.sources || null;
      }
    } else if (normTab === 'adrs') {
      const raw = store.listAdrs({}).filter((item) => item && !item.deletedAt);
      items = raw.map((item) => normalizeRecordForViewer('adr', item, effLang)).sort(compareViewerAdrs);
    } else if (normTab === 'archive') {
      const archivedTasks = store
        .listTasks({ includeDone: true, includeArchived: true })
        .filter((item) => item && Boolean(item.archivedAt) && !item.deletedAt)
        .map((item) => normalizeRecordForViewer('task', item, effLang));
      const archivedPatterns = store
        .listPatterns({ includeSuperseded: true, includeArchived: true })
        .filter((item) => item && Boolean(item.archivedAt) && !item.deletedAt)
        .map((item) => normalizeRecordForViewer('pattern', item, effLang));
      items = [...archivedTasks, ...archivedPatterns].sort(compareViewerArchive);
    }

    const total = items.length;
    const out = {
      tab: normTab,
      status: normTab === 'tasks' ? normStatus : 'all',
      scope: normScope,
      total,
      items: items.slice(0, maxLimit),
    };
    attachSessionSummaries(store, out.items);
    attachKnowledgeUsage(store, out.items);
    if (sources) out.sources = sources;
    return out;
  } finally {
    store.close();
  }
}

/**
 * Searches records across the store (FTS5 / Markdown fallback), global store, mirrors, or archived items.
 */
function searchViewerItems(
  rootDir = process.cwd(),
  { query = '', kind = 'all', scope = 'project', projectFilter = null, limit = 50, lang = null } = {}
) {
  const resolvedRoot = path.resolve(rootDir);
  const effLang = resolveLanguage(resolvedRoot, lang);
  const cleaned = String(query || '').trim();
  const normKind = String(kind || 'all').trim().toLowerCase();
  const normScope = normalizeViewerScope(scope, effLang);
  const maxLimit = resolveViewerLimit(limit, 50, 200);
  const unlimited = maxLimit === Infinity;

  if (!cleaned) {
    return { query: '', kind: normKind, scope: normScope, total: 0, items: [] };
  }

  if (normKind === 'archive') {
    // 보관 기록 전체를 대상으로 찾는다(최근 일부만 불러와 찾으면 그 밖의 기록이 누락된다).
    const archiveList = listViewerItems(resolvedRoot, { tab: 'archive', limit: 0, lang: effLang });
    const tokens = cleaned.toLowerCase().split(/\s+/).filter(Boolean);
    const matched = archiveList.items.filter((item) => {
      const hay = [
        item.code,
        item.title,
        item.purpose,
        item.summary,
        item.symptom,
        item.solution,
        ...(item.results || []),
        ...(item.targets || []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
    return {
      query: cleaned,
      kind: 'archive',
      scope: 'project',
      total: matched.length,
      items: matched.slice(0, maxLimit),
    };
  }

  const storeKind =
    normKind === 'tasks' || normKind === 'task'
      ? 'task'
      : normKind === 'patterns' || normKind === 'pattern'
        ? 'pattern'
        : normKind === 'adrs' || normKind === 'adr'
          ? 'adr'
          : 'all';

  const config = loadConfig(resolvedRoot);
  const store = createMemoryStore(resolvedRoot, { config, lang: effLang, skipProjection: true });
  try {
    if (normScope === 'project') {
      const hits = store.search(cleaned, { kind: storeKind, limit: unlimited ? 0 : maxLimit, unlimited });
      const items = hits
        .map((hit) => {
          const normalized = normalizeRecordForViewer(hit.kind, hit.record, effLang);
          if (!normalized) return null;
          return {
            ...normalized,
            score: Number(hit.score) || 0,
          };
        })
        .filter(Boolean);
      attachSessionSummaries(store, items);
      attachKnowledgeUsage(store, items);
      return {
        query: cleaned,
        kind: storeKind,
        scope: 'project',
        total: items.length,
        items,
      };
    }

    const allowGlobal = shouldAllowImplicitGlobalFallback(resolvedRoot);
    const allowMirrors = hasExplicitMirrorTarget(config) || !isTempDirectoryPath(resolvedRoot);
    const mappedSearchScope =
      normScope === 'global'
        ? 'global'
        : normScope === 'all_projects' && allowMirrors
          ? 'all'
          : 'project';

    const res = searchAcrossScopes(resolvedRoot, cleaned, {
      config,
      kind: storeKind,
      limit: unlimited ? 0 : maxLimit,
      unlimited,
      searchScope: mappedSearchScope,
      includeGlobal: true,
      projectFilter: projectFilter ? String(projectFilter).trim() : null,
      lang: effLang,
      store: isAcmWorkspace(resolvedRoot) ? store : null,
      globalStore: allowGlobal ? undefined : createNoopGlobalStore(),
    });

    const items = (res.results || [])
      .map((hit) => {
        const normalized = normalizeRecordForViewer(hit.kind, hit.record, effLang, {
          source: hit.source || (normScope === 'global' ? 'global' : 'project'),
          projectId: hit.projectId || null,
          projectName: hit.projectName || null,
          projectPath: hit.projectPath || null,
        });
        if (!normalized) return null;
        return {
          ...normalized,
          score: Number(hit.score) || 0,
        };
      })
      .filter(Boolean);

    attachSessionSummaries(store, items.filter(item => item.source === 'project'));
    attachKnowledgeUsage(store, items);
    return {
      query: cleaned,
      kind: storeKind,
      scope: normScope,
      total: items.length,
      items,
      sources: res.sources || null,
    };
  } finally {
    store.close();
  }
}

function detectKindFromCode(idOrCode) {
  const raw = String(idOrCode || '').trim().toUpperCase();
  if (raw.startsWith('TSK-')) return 'task';
  if (raw.startsWith('P-')) return 'pattern';
  if (raw.startsWith('LOG-')) return 'adr';
  return '';
}

const { taskRefs, relationKey, attachRelations, releasedJoinWarnings } = require('../task-relations.cjs');

// 활용 횟수는 이 PC의 현재 프로젝트 기록에만 있다. 뷰어 열람은 자동 선택과 새로고침이 섞여 기록하지 않는다.
function attachKnowledgeUsage(store, items) {
  const own = items.filter((item) => item && item.kind !== 'task' && item.source === 'project');
  if (own.length === 0 || typeof store.getKnowledgeUsage !== 'function') return;
  const { byUid } = store.getKnowledgeUsage();
  for (const item of own) {
    const usage = byUid.get(item.uid) || {};
    item.usage = {
      search: usage.searchCount || 0,
      suggest: usage.suggestCount || 0,
      open: usage.openCount || 0,
      lastOpenAt: usage.lastOpenAt || null,
    };
  }
}

function buildProjectDetail(store, kind, record, lang) {
  if (!record || record.deletedAt) return null;
  const tasks = store.listTasks({ includeDone: true, includeArchived: true });
  const detail = kind === 'task'
    ? buildViewerTaskDetail(store, record, lang, tasks)
    : normalizeRecordForViewer(kind, record, lang);
  const records = [];
  function collect(type, items) {
    for (const item of items) {
      if (item && !item.deletedAt) records.push(normalizeRecordForViewer(type, item, lang));
    }
  }
  if (kind === 'task') {
    collect('task', tasks);
    collect('pattern', store.listPatterns({ includeSuperseded: true, includeArchived: true }));
    collect('adr', store.listAdrs({}));
  } else {
    // 패턴과 ADR은 명시한 태스크만 필요하다. 다른 지식 기록은 읽지 않는다.
    const refs = new Set(taskRefs(detail).map(relationKey));
    collect('task', tasks.filter((task) => refs.has(relationKey(task.code))));
    records.push(detail);
  }
  attachRelations(records, [detail]);
  attachKnowledgeUsage(store, [detail]);
  return detail;
}

// 함께 커밋 대기: 넘긴 작업에는 상대 코드를, 넘겨받은 작업에는 기다리는 작업들의 코드를 붙인다.
function attachCommitWith(store, items) {
  for (const join of store.listCommitJoins?.() || []) {
    for (const item of items) {
      if (item.kind !== 'task') continue;
      if (item.code === join.code) item.commitWith = join.targetCode;
      if (item.code === join.targetCode) (item.commitWaiters ||= []).push(join.code);
    }
  }
}

// 목록에서는 세션 식별자와 경로 없이 최근 활동과 제품만 한 번에 읽는다.
function attachSessionSummaries(store, items) {
  const tasks = new Map(items.filter(item => item.kind === 'task').map(item => [item.uid, item]));
  if (!tasks.size || !store.listTaskSessions) return;
  attachCommitWith(store, items);
  for (const [uid, activity] of store.listActivity?.([...tasks.keys()]) || []) {
    tasks.get(uid).mcpActivity = activity;
  }
  const rows = store.db.prepare(`WITH linked AS (
    SELECT ts.task_uid, ts.session_key, MAX(ts.last_seen_at) AS seen, MAX(ts.id) AS recent
    FROM task_sessions ts WHERE ts.task_uid IN (SELECT value FROM json_each(?))
    GROUP BY ts.task_uid, ts.session_key
  ) SELECT linked.task_uid, linked.seen, s.agent FROM linked JOIN sessions s ON s.id=linked.session_key
    ORDER BY linked.seen DESC, linked.recent DESC`).all(JSON.stringify([...tasks.keys()]));
  for (const row of rows) {
    const item = tasks.get(row.task_uid);
    if (item.sessionSummary) item.sessionSummary.count++;
    else item.sessionSummary = { label: sessionLabel(row.agent), lastSeenAt: row.seen, count: 1 };
  }
}

function buildViewerTaskDetail(store, task, effLang, tasks) {
  const allVisible = tasks.filter((item) => item && !item.archivedAt && !item.deletedAt);
  const hierarchyCtx = buildTaskHierarchyContext(allVisible);
  const dto = normalizeRecordForViewer('task', task, effLang, null, hierarchyCtx);

  let parentTask = null;
  if (task.parentUid) {
    const parentRec = hierarchyCtx.byUid.get(task.parentUid) || store.getTask(task.parentUid);
    if (parentRec && !parentRec.deletedAt) {
      const pStatus = normalizeTaskStatus(parentRec.status);
      parentTask = {
        uid: parentRec.uid,
        code: parentRec.code,
        title: parentRec.title,
        status: pStatus,
        statusLabel: toTaskDisplayStatus(parentRec, effLang),
        pushPending: isTaskPushPending(parentRec),
      };
      if (!dto.parentCode) dto.parentCode = parentRec.code;
      if (!dto.parentTitle) dto.parentTitle = parentRec.title;
    }
  }

  const subtasks = (hierarchyCtx.childrenByParentUid.get(task.uid) || []).map((child) =>
    normalizeRecordForViewer('task', child, effLang, null, hierarchyCtx)
  );

  const detail = {
    ...dto,
    sessions: describeSessions(store.listTaskSessions?.(task.uid) || []),
    hasCheckpoint: Boolean(store.listTaskSessions &&
      store.db.prepare('SELECT 1 FROM session_checkpoints WHERE task_uid=? LIMIT 1').get(task.uid)),
    fileHistory: require('../session-files.cjs').history(store, task.uid),
    mcpActivity: store.listActivity?.([task.uid]).get(task.uid),
    parentTask,
    subtasks,
  };
  attachCommitWith(store, [detail]);
  return detail;
}

/**
 * Fetches a single normalized record detail by kind and UID/code/prefix (with optional global fallback).
 */
function getViewerItemDetail(rootDir = process.cwd(), { kind = '', idOrCode = '', scope = 'auto', lang = null, handoff = false, transcript } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const effLang = resolveLanguage(resolvedRoot, lang);
  const targetId = String(idOrCode || '').trim();
  if (!targetId) return null;

  const normKind = String(kind || '').trim().toLowerCase() || detectKindFromCode(targetId);
  const normScope = String(scope || 'auto').trim().toLowerCase() || 'auto';
  const allowGlobal = shouldAllowImplicitGlobalFallback(resolvedRoot);

  if (normScope === 'global') {
    if (!allowGlobal) return null;
    const gs = openGlobalStore({ lang: effLang });
    try {
      const pat = gs.getPattern(targetId);
      return pat
        ? normalizeRecordForViewer('pattern', pat, effLang, {
            source: 'global',
            projectId: 'global',
            projectName: 'global',
            projectPath: gs.globalDir,
          })
        : null;
    } finally {
      gs.close();
    }
  }

  const store = createMemoryStore(resolvedRoot, { lang: effLang, skipProjection: true });
  try {
    if (normKind === 'task' || normKind === 'tasks') {
      if (transcript !== undefined) {
        if (normScope !== 'project' || !transcript?.sessionId || !transcript.agent) throw Error('세션을 확인하세요.');
        return require('../session-transcript.cjs').transcript(store, targetId, transcript);
      }
      if (handoff) return require('../storage/handoff.cjs').handoff(store, targetId, effLang);
      return buildProjectDetail(store, 'task', store.getTask(targetId), effLang);
    }
    if (normKind === 'pattern' || normKind === 'patterns') {
      const projPat = store.getPattern(targetId);
      if (projPat) return buildProjectDetail(store, 'pattern', projPat, effLang);
      if (normScope !== 'project' && allowGlobal) {
        const gs = openGlobalStore({ lang: effLang });
        try {
          const gPat = gs.getPattern(targetId);
          if (gPat) {
            return normalizeRecordForViewer('pattern', gPat, effLang, {
              source: 'global',
              projectId: 'global',
              projectName: 'global',
              projectPath: gs.globalDir,
            });
          }
        } finally {
          gs.close();
        }
      }
      return null;
    }
    if (normKind === 'adr' || normKind === 'adrs') {
      return buildProjectDetail(store, 'adr', store.getAdr(targetId), effLang);
    }

    const task = store.getTask(targetId);
    if (task) return buildProjectDetail(store, 'task', task, effLang);
    const pattern = store.getPattern(targetId);
    if (pattern) return buildProjectDetail(store, 'pattern', pattern, effLang);
    const adr = store.getAdr(targetId);
    if (adr) return buildProjectDetail(store, 'adr', adr, effLang);

    if (normScope !== 'project' && allowGlobal) {
      const gs = openGlobalStore({ lang: effLang });
      try {
        const gPat = gs.getPattern(targetId);
        if (gPat) {
          return normalizeRecordForViewer('pattern', gPat, effLang, {
            source: 'global',
            projectId: 'global',
            projectName: 'global',
            projectPath: gs.globalDir,
          });
        }
      } finally {
        gs.close();
      }
    }
    return null;
  } finally {
    store.close();
  }
}

/**
 * Builds an offline snapshot (optionally scrubbed for secrets) containing overview, tabs, and global patterns.
 */
function buildViewerSnapshot(rootDir = process.cwd(), { scrubSecrets = true, lang = null } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const effLang = resolveLanguage(resolvedRoot, lang);
  const overview = getViewerOverview(resolvedRoot, { lang: effLang });
  const rawTabs = {
    tasks: listViewerItems(resolvedRoot, { tab: 'tasks', status: 'all', limit: 0, lang: effLang }).items,
    patterns: listViewerItems(resolvedRoot, { tab: 'patterns', limit: 0, lang: effLang }).items,
    adrs: listViewerItems(resolvedRoot, { tab: 'adrs', limit: 0, lang: effLang }).items,
    archive: listViewerItems(resolvedRoot, { tab: 'archive', limit: 0, lang: effLang }).items,
  };
  for (const task of [...rawTabs.tasks, ...rawTabs.archive]) {
    delete task.sessionSummary;
    delete task.mcpActivity;
  }
  attachRelations(Object.values(rawTabs).flat());
  const rawGlobalPatterns = shouldAllowImplicitGlobalFallback(resolvedRoot)
    ? listViewerItems(resolvedRoot, { tab: 'patterns', scope: 'global', limit: 0, lang: effLang }).items
    : [];

  if (scrubSecrets === false) {
    return {
      overview,
      tabs: rawTabs,
      globalPatterns: rawGlobalPatterns,
      scrubbed: false,
      redactedCount: 0,
      redactedTypes: [],
    };
  }

  let redactedCount = 0;
  const typesSet = new Set();
  const scrubbedTabs = {};
  for (const tabKey of ALLOWED_VIEWER_TABS) {
    const res = scrubRecords(rawTabs[tabKey]);
    scrubbedTabs[tabKey] = res.records;
    redactedCount += res.redactedCount;
    res.types.forEach((tp) => typesSet.add(tp));
  }
  const scrubbedGlobal = scrubRecords(rawGlobalPatterns);
  redactedCount += scrubbedGlobal.redactedCount;
  scrubbedGlobal.types.forEach((tp) => typesSet.add(tp));

  return {
    overview,
    tabs: scrubbedTabs,
    globalPatterns: scrubbedGlobal.records,
    scrubbed: true,
    redactedCount,
    redactedTypes: Array.from(typesSet),
  };
}

/**
 * Rejects viewer write operations on directories where ACM has not been initialized.
 */
function assertInitializedWorkspace(resolvedRoot, tr) {
  if (!isAcmWorkspace(resolvedRoot)) {
    const err = new Error(tr('viewer.uninitializedWorkspaceBlocked', { rootDir: resolvedRoot }));
    err.statusCode = 400;
    throw err;
  }
}

/**
 * Safely creates or updates a task from the viewer while blocking direct 'done' transitions and enforcing Ready validation.
 */
function upsertViewerTask(rootDir = process.cwd(), payload = {}, { lang = null } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const effLang = resolveLanguage(resolvedRoot, lang);
  const tr = createTranslator(effLang);
  assertInitializedWorkspace(resolvedRoot, tr);

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(tr('storage.taskInputRequired'));
  }

  let nextStatus;
  if (payload.status !== undefined && payload.status !== null && String(payload.status).trim() !== '') {
    const parsed = parseExplicitStatus(payload.status);
    if (parsed === 'done') {
      throwWithStatus(tr('viewer.doneTransitionBlocked'), 400, { code: DONE_TRANSITION_BLOCKED_ERROR_CODE });
    }
    if (!parsed || !WRITABLE_TASK_STATUSES.includes(parsed)) {
      throw new Error(tr('viewer.invalidStatus', { status: payload.status }));
    }
    nextStatus = parsed;
  }

  const store = createMemoryStore(resolvedRoot, { lang: effLang });
  let saved = null;
  let openSubtasksWarning = null;
  let readyWarnings = [];
  let releasedWarnings = [];
  try {
    const lookupId = payload.idOrCode || payload.uid || payload.code || null;
    let existing = null;
    if (lookupId) {
      existing = store.getTask(String(lookupId));
      if (!existing && payload.idOrCode) {
        throw new Error(tr('dbCli.notFound', { id: payload.idOrCode }));
      }
    }

    if (existing && normalizeTaskStatus(existing.status) === 'done') {
      throw new Error(tr('viewer.doneTaskImmutable', { code: existing.code }));
    }

    const input = {
      uid: existing ? existing.uid : undefined,
      code: existing ? existing.code : payload.code || undefined,
      title: payload.title !== undefined ? String(payload.title).trim() : existing ? existing.title : '',
      status: nextStatus !== undefined ? nextStatus : existing ? existing.status : 'todo',
      purpose: payload.purpose !== undefined ? String(payload.purpose) : existing ? existing.purpose : '',
      results: payload.results !== undefined ? payload.results : existing ? existing.results : [],
      targets: payload.targets !== undefined ? payload.targets : existing ? existing.targets : [],
      owner: payload.owner !== undefined ? String(payload.owner) : existing ? existing.owner : '',
      groupName:
        payload.groupName !== undefined
          ? String(payload.groupName).trim()
          : existing
            ? existing.groupName
            : '',
    };

    if (payload.parentUid !== undefined) {
      input.parentUid = payload.parentUid;
    } else if (payload.parentCode !== undefined) {
      input.parentCode = payload.parentCode;
    } else if (payload.parent !== undefined) {
      input.parent = payload.parent;
    }

    // 저장소 계층에서도 일반 등록·수정을 통한 done 지정을 막는다.
    saved = store.upsertTask(input, { lang: effLang, enforceLifecycleGuard: true });
    releasedWarnings = releasedJoinWarnings(store, effLang);
    openSubtasksWarning = buildOpenSubtasksWarning(store, saved, effLang);
    readyWarnings = buildReadyTaskWarnings(resolvedRoot, saved, {
      previousStatus: existing ? existing.status : null,
      changed: payload.results !== undefined || payload.targets !== undefined,
      lang: effLang,
    });
  } finally {
    store.close();
  }

  return {
    ok: true,
    task: normalizeRecordForViewer('task', saved, effLang),
    overview: getViewerOverview(resolvedRoot, { lang: effLang }),
    ...(openSubtasksWarning || readyWarnings.length > 0 || releasedWarnings.length > 0
      ? { warnings: [...releasedWarnings, ...(openSubtasksWarning ? [openSubtasksWarning] : []), ...readyWarnings] }
      : {}),
  };
}

/**
 * Deletes an ACM task tracking record (`todo`, `paused`, or `done`) only after explicit `confirm: true`.
 * Blocks `in_progress` and `ready` tasks at storage/read-model level. Does not revert code or Git commits.
 */
function deleteViewerTask(rootDir = process.cwd(), payload = {}, { lang = null } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const effLang = resolveLanguage(resolvedRoot, lang);
  const tr = createTranslator(effLang);
  assertInitializedWorkspace(resolvedRoot, tr);

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(tr('storage.taskInputRequired'));
  }

  const lookupId = String(payload.idOrCode || payload.uid || payload.code || '').trim();
  if (!lookupId) {
    throw new Error(tr('dbCli.missingArg', { arg: 'idOrCode' }));
  }

  const store = createMemoryStore(resolvedRoot, { lang: effLang });
  let deleted = null;
  try {
    const existing = store.getTask(lookupId);
    if (!existing || existing.deletedAt) {
      const err = new Error(tr('dbCli.notFound', { id: lookupId }));
      err.statusCode = 404;
      throw err;
    }
    if (!isTaskDeletable(existing)) {
      throw new Error(
        tr('storage.taskDeleteStatusBlocked', {
          code: existing.code,
          status: toDisplayStatus(existing.status, effLang),
        })
      );
    }
    if (payload.confirm !== true) {
      throw new Error(tr('viewer.deleteConfirmRequired', { code: existing.code }));
    }
    deleted = store.deleteTask(existing.uid, { lang: effLang });
  } finally {
    store.close();
  }

  return {
    ok: true,
    deleted: normalizeRecordForViewer('task', deleted, effLang),
    detachedSubtaskCodes: Array.isArray(deleted && deleted.detachedSubtaskCodes)
      ? deleted.detachedSubtaskCodes
      : [],
    notice: getTaskDeleteNonRevertNotice(effLang),
    overview: getViewerOverview(resolvedRoot, { lang: effLang }),
  };
}

/**
 * Marks a task as `done` from the viewer (primarily for cleanup suggestions) after explicit `confirm: true`.
 * `confirm: true` is the user's approval; the completion policy (commit / manual / parent) is enforced by the store:
 * a manual completion also needs a non-empty `reason`, a commit completion a ready task and an existing `commitSha`.
 */
function completeViewerTask(rootDir = process.cwd(), payload = {}, { lang = null } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const effLang = resolveLanguage(resolvedRoot, lang);
  const tr = createTranslator(effLang);
  assertInitializedWorkspace(resolvedRoot, tr);

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(tr('storage.taskInputRequired'));
  }

  const lookupId = String(payload.idOrCode || payload.uid || payload.code || '').trim();
  if (!lookupId) {
    throw new Error(tr('dbCli.missingArg', { arg: 'idOrCode' }));
  }

  const store = createMemoryStore(resolvedRoot, { lang: effLang });
  let completed = null;
  let released = [];
  try {
    const existing = store.getTask(lookupId);
    if (!existing || existing.deletedAt) {
      const err = new Error(tr('dbCli.notFound', { id: lookupId }));
      err.statusCode = 404;
      throw err;
    }
    if (payload.confirm !== true) {
      throwWithStatus(tr('viewer.completeConfirmRequired', { code: existing.code }), 400, {
        code: COMPLETION_ERROR_CODES.APPROVAL_REQUIRED,
        taskCode: existing.code,
      });
    }
    const commitSha =
      payload.commitSha !== undefined && payload.commitSha !== null && String(payload.commitSha).trim()
        ? String(payload.commitSha).trim()
        : null;
    completed = store.completeTask(existing.uid, commitSha, {
      lang: effLang,
      enforceCompletionPolicy: true,
      completion: {
        type: payload.completionType,
        reason: payload.reason,
        approved: payload.confirm === true,
      },
    });
    released = releasedJoinWarnings(store, effLang);
  } finally {
    store.close();
  }

  return {
    ok: true,
    task: normalizeRecordForViewer('task', completed, effLang),
    ...(released.length ? { warnings: released } : {}),
    overview: getViewerOverview(resolvedRoot, { lang: effLang }),
  };
}

/**
 * Moves completed (`done`) tasks to the archive from the viewer after explicit `confirm: true`.
 * Accepts `idOrCode` or `idsOrCodes`. Status, code, body, commit info and links are preserved;
 * open, already archived, push-pending tasks and parents with open subtasks are rejected (all-or-nothing).
 */
function archiveViewerTask(rootDir = process.cwd(), payload = {}, { lang = null } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const effLang = resolveLanguage(resolvedRoot, lang);
  const tr = createTranslator(effLang);
  assertInitializedWorkspace(resolvedRoot, tr);

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(tr('storage.taskInputRequired'));
  }

  const rawIds = Array.isArray(payload.idsOrCodes)
    ? payload.idsOrCodes
    : [payload.idOrCode || payload.uid || payload.code || ''];
  const ids = rawIds.map((value) => String(value === undefined || value === null ? '' : value).trim()).filter(Boolean);
  if (ids.length === 0) {
    throw new Error(tr('dbCli.missingArg', { arg: 'idOrCode' }));
  }

  const store = createMemoryStore(resolvedRoot, { lang: effLang });
  let archived = [];
  try {
    if (typeof store.archiveTasks !== 'function') {
      throw new Error(tr('storage.taskArchiveUnsupported'));
    }
    const existing = [];
    for (const id of ids) {
      const task = store.getTask(id);
      if (!task || task.deletedAt) {
        const err = new Error(tr('dbCli.notFound', { id }));
        err.statusCode = 404;
        throw err;
      }
      existing.push(task);
    }
    if (payload.confirm !== true) {
      throw new Error(tr('viewer.archiveConfirmRequired', { code: existing.map((task) => task.code).join(', ') }));
    }
    // 이미 원격에 반영된 커밋이 푸시 대기로 남아 있으면 먼저 판정해 불필요한 차단을 피한다.
    if (existing.some((task) => isTaskPushPending(task))) {
      safeReconcilePushState(resolvedRoot, store, effLang);
    }
    archived = store.archiveTasks(
      existing.map((task) => task.uid),
      { lang: effLang }
    );
  } finally {
    store.close();
  }

  const items = archived.map((task) => normalizeRecordForViewer('task', task, effLang));
  return {
    ok: true,
    task: items[0] || null,
    archived: items,
    overview: getViewerOverview(resolvedRoot, { lang: effLang }),
  };
}

const ACTIVE_COMMIT_LOCKS = new Set();

function normalizeCommitLockKey(resolvedRoot) {
  return process.platform === 'win32' ? resolvedRoot.toLowerCase() : resolvedRoot;
}

/**
 * HTTP 상태와 함께 오류를 던진다. extra에는 code·missing·blocked 등 API 응답에 함께 보낼 구조화 필드를 넣는다.
 */
function throwWithStatus(message, statusCode, extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== null) err[key] = value;
  }
  throw err;
}

function assertGitRepoForCommit(resolvedRoot, tr) {
  const git = checkGitEnvironment(resolvedRoot, { requireVersion: false });
  if (!git || !git.available || !git.isRepo) {
    throwWithStatus(tr('viewer.commitNonGitBlocked'), 400);
  }
}

function loadReadyTaskForCommit(resolvedRoot, payload, effLang, tr, { allowOpen = false } = {}) {
  const lookupId = String(payload.idOrCode || payload.uid || payload.code || '').trim();
  if (!lookupId) {
    throw new Error(tr('dbCli.missingArg', { arg: 'idOrCode' }));
  }
  const store = createMemoryStore(resolvedRoot, { lang: effLang, skipProjection: true });
  try {
    const existing = store.getTask(lookupId);
    if (!existing || existing.deletedAt) {
      throwWithStatus(tr('dbCli.notFound', { id: lookupId }), 404, { code: COMMIT_ELIGIBILITY_CODES.NOT_FOUND });
    }
    if (allowOpen && normalizeTaskStatus(existing.status) === 'in_progress') return existing;
    if (normalizeTaskStatus(existing.status) !== 'ready') {
      throwWithStatus(
        tr('viewer.commitNotReady', {
          code: existing.code,
          status: toDisplayStatus(existing.status, effLang),
        }),
        400,
        { code: COMMIT_ELIGIBILITY_CODES.NOT_READY, taskCode: existing.code }
      );
    }
    // 검증을 건너뛰고 저장한 불완전한 ready는 커밋 전에 거부한다(커밋 실행 경로에서도 다시 확인한다).
    const missing = findMissingReadyElements(existing, effLang);
    if (missing.length > 0) {
      throwWithStatus(
        tr('storage.commitTaskReadyIncomplete', { code: existing.code, missing: missing.join(', ') }),
        400,
        { code: COMMIT_ELIGIBILITY_CODES.READY_INCOMPLETE, taskCode: existing.code, missing }
      );
    }
    return existing;
  } finally {
    store.close();
  }
}

/**
 * 보류된 공유 파일의 승인 코드(approve)와 묶을 태스크(withCode). 표시한 구간에만 유효하므로 일괄 커밋에는 쓸 수 없다.
 * 묶을 태스크도 커밋 자격을 먼저 확인해 정확한 사유를 돌려준다. 진행 중인 태스크에는 커밋을 넘기고, none이면 대기를 푼다.
 */
function readApprovalOptions(resolvedRoot, body, mode, effLang, tr) {
  const approve = String(body.approve || '').trim() || null;
  const withId = String(body.withCode || '').trim() || null;
  if (mode === 'all' && (approve || withId)) {
    throwWithStatus(tr('viewer.commitApprovalSingleOnly'), 400);
  }
  return {
    approve,
    withCode: !withId || withId === 'none' ? withId
      : loadReadyTaskForCommit(resolvedRoot, { idOrCode: withId }, effLang, tr, { allowOpen: true }).code,
  };
}

/**
 * Ready 태스크 커밋 미리보기 (단건 `single` 또는 일괄 `all`). 쓰기 없음.
 */
function previewViewerTaskCommit(rootDir = process.cwd(), payload = {}, { lang = null } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const effLang = resolveLanguage(resolvedRoot, lang);
  const tr = createTranslator(effLang);
  assertInitializedWorkspace(resolvedRoot, tr);
  const body = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const mode = body.mode === 'all' ? 'all' : 'single';
  assertGitRepoForCommit(resolvedRoot, tr);

  const approval = readApprovalOptions(resolvedRoot, body, mode, effLang, tr);
  if (mode === 'all') {
    return previewTaskCommit(resolvedRoot, { mode: 'all', lang: effLang });
  }
  const existing = loadReadyTaskForCommit(resolvedRoot, body, effLang, tr);
  const preview = previewTaskCommit(resolvedRoot, {
    ...approval,
    idOrCode: existing.code,
    mode: 'single',
    lang: effLang,
  });
  return { ...preview, task: normalizeRecordForViewer('task', existing, effLang) };
}

/**
 * Ready 태스크 원자적 커밋 + 자동 완료. confirm: true 및 워크스페이스 직렬화 락 필수.
 */
function commitViewerTask(rootDir = process.cwd(), payload = {}, { lang = null } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const effLang = resolveLanguage(resolvedRoot, lang);
  const tr = createTranslator(effLang);
  assertInitializedWorkspace(resolvedRoot, tr);
  const body = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const mode = body.mode === 'all' ? 'all' : 'single';
  assertGitRepoForCommit(resolvedRoot, tr);

  if (body.confirm !== true) {
    throwWithStatus(tr('viewer.commitConfirmRequired'), 400);
  }

  const approval = readApprovalOptions(resolvedRoot, body, mode, effLang, tr);
  let existing = null;
  if (mode === 'single') {
    existing = loadReadyTaskForCommit(resolvedRoot, body, effLang, tr);
    if (
      body.customMessage !== undefined &&
      body.customMessage !== null &&
      !String(body.customMessage).trim()
    ) {
      throwWithStatus(tr('viewer.commitEmptyMessage'), 400);
    }
  }

  const lockKey = normalizeCommitLockKey(resolvedRoot);
  if (ACTIVE_COMMIT_LOCKS.has(lockKey)) {
    throwWithStatus(tr('viewer.commitInProgress'), 409);
  }
  ACTIVE_COMMIT_LOCKS.add(lockKey);
  let result;
  try {
    result = executeTaskCommit(resolvedRoot, {
      ...approval,
      idOrCode: existing ? existing.code : null,
      mode,
      customMessage: mode === 'single' ? body.customMessage : null,
      lang: effLang,
    });
  } finally {
    ACTIVE_COMMIT_LOCKS.delete(lockKey);
  }

  if (!result.ok) {
    // 일괄 커밋이 실행 중 멈추면(COMMIT_BATCH_INCOMPLETE) 앞서 성공한 커밋, 실패·미처리 작업, 재시도 범위를 함께 보낸다.
    throwWithStatus(result.error || tr('viewer.commitFailed', { detail: '' }), 400, {
      code: typeof result.code === 'string' ? result.code : undefined,
      missing: Array.isArray(result.missing) ? result.missing : undefined,
      openSubtasks: Array.isArray(result.openSubtasks) ? result.openSubtasks : undefined,
      blocked: Array.isArray(result.blocked) ? result.blocked : undefined,
      committed: Array.isArray(result.committed) && result.committed.length > 0 ? result.committed : undefined,
      failed: result.failed || undefined,
      unrecorded: Array.isArray(result.unrecorded) ? result.unrecorded : undefined,
      pending: Array.isArray(result.pending) ? result.pending : undefined,
      retry: result.retry || undefined,
      indexState: typeof result.indexState === 'string' ? result.indexState : undefined,
    });
  }
  return {
    ok: true,
    mode,
    committed: result.committed || [],
    ...(result.joined ? { joined: result.joined } : {}),
    ...(result.released ? { released: result.released } : {}),
    ...(result.deferred ? { deferred: result.deferred } : {}),
    preservedFiles: result.preservedFiles || [],
    overview: getViewerOverview(resolvedRoot, { lang: effLang }),
  };
}

/**
 * Runs store.compact() (dry-run preview or actual execution) and returns refreshed overview.
 */
function runViewerCompact(rootDir = process.cwd(), options = {}, { lang = null } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const effLang = resolveLanguage(resolvedRoot, lang);
  const tr = createTranslator(effLang);
  assertInitializedWorkspace(resolvedRoot, tr);

  const compactOpts = {
    dryRun: Boolean(options.dryRun),
    vacuum: !options.noVacuum,
    exportArchive: Boolean(options.exportArchive),
  };

  const rawDays = options.doneTaskFtsDays !== undefined ? options.doneTaskFtsDays : options.days;
  if (rawDays !== undefined && rawDays !== null && rawDays !== '') {
    const v = validateRetentionValue('doneTaskFtsDays', rawDays);
    if (!v.valid) {
      throw new Error(tr('dbCli.invalidIntFlag', { flag: '--days', value: rawDays }));
    }
    compactOpts.doneTaskFtsDays = v.value;
  }

  const rawSyncMax = options.syncLogMaxRows !== undefined ? options.syncLogMaxRows : options.syncLogMax;
  if (rawSyncMax !== undefined && rawSyncMax !== null && rawSyncMax !== '') {
    const v = validateRetentionValue('syncLogMaxRows', rawSyncMax);
    if (!v.valid) {
      throw new Error(tr('dbCli.invalidIntFlag', { flag: '--sync-log-max', value: rawSyncMax }));
    }
    compactOpts.syncLogMaxRows = v.value;
  }

  const store = createMemoryStore(resolvedRoot, { lang: effLang });
  let result = null;
  try {
    result = store.compact(compactOpts);
  } finally {
    store.close();
  }

  return {
    ok: true,
    result,
    overview: getViewerOverview(resolvedRoot, { lang: effLang }),
  };
}

/**
 * Reorders subtasks of a parent task in the viewer write layer (canonical ASC logical order).
 */
function reorderViewerSubtasks(rootDir = process.cwd(), payload = {}, { lang = null } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const effLang = resolveLanguage(resolvedRoot, lang);
  const tr = createTranslator(effLang);
  assertInitializedWorkspace(resolvedRoot, tr);

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(tr('storage.taskInputRequired'));
  }

  const parentId = String(
    payload.parentIdOrCode || payload.parentUid || payload.parentCode || payload.idOrCode || ''
  ).trim();
  if (!parentId) {
    throw new Error(tr('dbCli.missingArg', { arg: 'parentIdOrCode' }));
  }

  const store = createMemoryStore(resolvedRoot, { lang: effLang });
  let reordered;
  try {
    if (typeof store.reorderSubtasks !== 'function') {
      throw new Error(tr('storage.subtaskReorderUnsupported'));
    }
    const spec = {
      ...(payload.orderedIds !== undefined ? { orderedIds: payload.orderedIds } : {}),
      ...(payload.moveId !== undefined ? { moveId: payload.moveId } : {}),
      ...(payload.beforeId !== undefined ? { beforeId: payload.beforeId } : {}),
      ...(payload.afterId !== undefined ? { afterId: payload.afterId } : {}),
      ...(payload.index !== undefined ? { index: payload.index } : {}),
      ...(payload.reset !== undefined ? { reset: Boolean(payload.reset) } : {}),
    };
    reordered = store.reorderSubtasks(parentId, spec, { lang: effLang });
  } finally {
    store.close();
  }

  const item = getViewerItemDetail(resolvedRoot, {
    kind: 'task',
    idOrCode: reordered.parent.uid,
    lang: effLang,
  });
  return {
    ok: true,
    item,
    subtasks: item && Array.isArray(item.subtasks) ? item.subtasks : [],
    reset: Boolean(reordered.reset),
    overview: getViewerOverview(resolvedRoot, { lang: effLang }),
  };
}

module.exports = {
  ALLOWED_VIEWER_TABS,
  ALLOWED_TASK_FILTERS,
  ALLOWED_VIEWER_SCOPES,
  WRITABLE_TASK_STATUSES,
  normalizeViewerScope,
  normalizeRecordForViewer,
  isAcmWorkspace,
  isIdeInternalOrPluginDir,
  listViewerWorkspaces,
  computeViewerDataSignature,
  getViewerOverview,
  listViewerItems,
  searchViewerItems,
  getViewerItemDetail,
  buildViewerSnapshot,
  upsertViewerTask,
  deleteViewerTask,
  completeViewerTask,
  archiveViewerTask,
  reorderViewerSubtasks,
  previewViewerTaskCommit,
  commitViewerTask,
  runViewerCompact,
};
