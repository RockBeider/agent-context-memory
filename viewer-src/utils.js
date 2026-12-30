/**
 * viewer-src/utils.js
 *
 * 뷰어 공용 포맷팅, 클립보드 복사 및 상태 그룹핑 헬퍼.
 */

export function fmtBytes(n) {
  const num = Number(n) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

export function fmt(tpl, vars) {
  return String(tpl || '').replace(/\{(\w+)\}/g, (_, k) =>
    vars && vars[k] !== undefined ? String(vars[k]) : ''
  );
}

/**
 * 워크스페이스 경로 비교 키: 구분자를 '/'로 통일하고 끝 구분자를 제거한다.
 * Windows 드라이브 경로(C:\, \\server\share)는 대소문자를 구분하지 않으므로 소문자로 비교한다.
 */
export function normalizeWorkspacePathKey(p) {
  let s = String(p || '').trim().replace(/\\/g, '/');
  if (s.length > 1) s = s.replace(/\/+$/, '');
  if (/^[A-Za-z]:(\/|$)/.test(s) || s.startsWith('//')) s = s.toLowerCase();
  return s;
}

export function isSameWorkspacePath(a, b) {
  if (!a || !b) return false;
  return normalizeWorkspacePathKey(a) === normalizeWorkspacePathKey(b);
}

/**
 * 프로젝트 선택상자 표시 모델을 만든다.
 * - mode: 'select'(후보 2개 이상) | 'text'(1개) | 'none'(0개)
 * - value: 활성 경로와 같은 옵션의 path(드라이브 대소문자 차이 무시). 일치 옵션이 없으면
 *   활성 경로를 임시 옵션으로 추가해 선택상자가 빈칸으로 보이지 않게 한다.
 * - groups: IDE가 연 폴더와 최근 프로젝트가 모두 있으면 두 그룹으로 나눈다.
 */
export function buildWorkspaceSwitcherModel(workspaces, activeRootDir) {
  const list = (Array.isArray(workspaces) ? workspaces : []).filter((w) => w && w.path);
  const matched =
    (activeRootDir && list.find((w) => isSameWorkspacePath(w.path, activeRootDir))) ||
    list.find((w) => w.active) ||
    null;
  const options = list.slice();
  let value = matched ? matched.path : '';
  if (!matched && activeRootDir && options.length > 0) {
    const name = String(activeRootDir).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || activeRootDir;
    options.push({ path: activeRootDir, name, label: name, initialized: true, active: true, source: 'recent' });
    value = activeRootDir;
  }
  const ideOptions = options.filter((w) => w.source === 'ide');
  const recentOptions = options.filter((w) => w.source !== 'ide');
  const groups =
    ideOptions.length > 0 && recentOptions.length > 0
      ? [
          { id: 'ide', options: ideOptions },
          { id: 'recent', options: recentOptions },
        ]
      : [{ id: 'all', options }];
  const activeEntry = options.find((w) => w.path === value) || null;
  return {
    mode: options.length >= 2 ? 'select' : options.length === 1 ? 'text' : 'none',
    value,
    options,
    groups,
    activeEntry,
  };
}

export function filterTaskGroup(items, group) {
  if (!group) return items;
  const key = group.trim().toLowerCase();
  return items.filter((item) => item.kind === 'task' && (item.groupName || '').trim().toLowerCase() === key);
}

export function taskRelations(records) {
  const knowledge = [];
  const backlinks = [];
  const references = new Map();
  for (const record of records) {
    if (record.kind !== 'task') knowledge.push(record);
    else {
      if (record.relations?.includes('referenced_by')) backlinks.push(record);
      if (record.relations?.includes('references')) references.set(record.code.toUpperCase(), record);
    }
  }
  return { knowledge, backlinks, references };
}

/**
 * 깔때기 필터 팝오버와 조건 알약이 함께 쓰는 섹션별 선택지(단일 정의).
 * 첫 번째 선택지가 기본값이다. 스냅샷 모드에는 전체 프로젝트 범위가 없다.
 */
export function buildFilterOptions(copy = {}, mode = 'http') {
  const allProjects = mode !== 'snapshot' ? [['all_projects', copy.scopeAllProjects]] : [];
  const toOptions = (pairs) => pairs.map(([id, label]) => ({ id, label: label || id }));
  return {
    status: toOptions([
      ['all', copy.filterAll],
      ['active', copy.filterActive],
      ['ready', copy.filterReady],
      ['unpushed', copy.filterUnpushed],
      ['done', copy.filterDone],
    ]),
    patternScope: toOptions([
      ['project', copy.scopeProject],
      ['all', copy.scopeProjectGlobal],
      ['global', copy.scopeGlobal],
      ...allProjects,
    ]),
    searchScope: toOptions([
      ['project', copy.scopeThisProject],
      ['all', copy.scopeProjectGlobal],
      ...allProjects,
    ]),
    sort: toOptions([
      ['updated', copy.sortUpdated],
      ['created', copy.sortCreated],
    ]),
    viewMode: toOptions([
      ['grouped', copy.viewModeGrouped],
      ['flat', copy.viewModeFlat],
    ]),
  };
}

/**
 * 결과를 좁히는 조건(상태·패턴 범위·검색 범위·검색어)을 알약 목록으로 만든다.
 * 정렬·보기 방식은 표시 선호이므로 포함하지 않는다.
 * @returns {Array<{ id: 'status'|'patternScope'|'searchScope'|'query', label: string, value: string }>}
 */
export function getActiveFilterPills({
  tab,
  query,
  statusFilter,
  patternScope,
  searchScope,
  copy = {},
}) {
  const q = String(query || '').trim();
  const options = buildFilterOptions(copy);
  const pills = [];
  const addPill = (id, value, label, enabled) => {
    if (!enabled || !value || value === options[id][0].id) return;
    const opt = options[id].find((o) => o.id === value);
    pills.push({ id, label, value: opt ? opt.label : value });
  };
  addPill('status', statusFilter, copy.filterStatusLabel, !q && tab === 'tasks');
  addPill('patternScope', patternScope, copy.filterScopeLabel, !q && tab === 'patterns');
  addPill('searchScope', searchScope, copy.filterScopeLabel, Boolean(q) && tab !== 'archive');
  if (q) pills.push({ id: 'query', label: copy.filterQueryLabel, value: q });
  return pills;
}

/**
 * 깔때기 필터 팝오버에 보여줄 섹션을 탭·검색어 상태로 결정한다.
 */
export function getFilterSections(tab, query) {
  const hasQuery = Boolean(String(query || '').trim());
  if (hasQuery) {
    return tab === 'archive' ? [] : ['searchScope'];
  }
  if (tab === 'tasks') return ['status', 'sort', 'viewMode'];
  if (tab === 'patterns') return ['patternScope', 'sort'];
  return [];
}

/**
 * 서버가 계산한 커밋 URL 템플릿(`{sha}` 치환자)과 SHA로 원격 커밋 페이지 URL을 만든다.
 * SHA가 7~40자리 16진수가 아니거나 결과가 http(s)가 아니면 null을 반환한다.
 */
export function buildCommitUrl(template, sha) {
  const tpl = String(template || '');
  const value = String(sha || '').trim();
  if (!tpl.includes('{sha}') || !/^[0-9a-f]{7,40}$/i.test(value)) return null;
  const url = tpl.replace('{sha}', value.toLowerCase());
  return /^https?:\/\//i.test(url) ? url : null;
}

export async function copyToClipboard(text) {
  const value = String(text || '');
  if (!value) return false;

  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch (_) {
      // 클립보드 권한 제한 시 아래 폴백 실행
    }
  }

  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (_) {
    return false;
  }
}

/**
 * 표시용 태스크 상태. 커밋 완료(done)지만 원격 반영이 확인되지 않은 태스크는 'unpushed'로 구분한다.
 */
export function getTaskViewStatus(item) {
  if (!item) return 'todo';
  const s = String(item.status || 'todo').toLowerCase();
  return s === 'done' && item.pushPending ? 'unpushed' : s;
}

export function getStatusTone(status) {
  const s = String(status || 'todo').toLowerCase();
  if (s === 'in_progress') return 'info';
  if (s === 'ready') return 'ready';
  if (s === 'unpushed') return 'committed';
  if (s === 'done' || s === 'active' || s === 'accepted') return 'success';
  return 'neutral';
}

export const TASK_GROUP_ORDER = ['in_progress', 'ready', 'unpushed', 'todo', 'paused', 'done'];

export function getTaskGroupLabel(status, copy) {
  switch (status) {
    case 'in_progress':
      return copy.groupInProgress || 'In Progress';
    case 'ready':
      return copy.groupReady || 'Ready';
    case 'unpushed':
      return copy.groupUnpushed || 'Committed (Awaiting Push)';
    case 'todo':
      return copy.groupTodo || 'Todo';
    case 'paused':
      return copy.groupPaused || 'Paused';
    case 'done':
      return copy.groupDone || 'Done';
    default:
      return status;
  }
}

/**
 * 태스크 목록을 상태 우선순위 순으로 그룹핑한다.
 */
export function groupTasksByStatus(items, copy) {
  const buckets = new Map();
  for (const status of TASK_GROUP_ORDER) {
    buckets.set(status, []);
  }

  for (const item of items) {
    const raw = getTaskViewStatus(item);
    const key = buckets.has(raw) ? raw : 'todo';
    buckets.get(key).push(item);
  }

  const groups = [];
  for (const [status, list] of buckets.entries()) {
    if (list.length > 0) {
      groups.push({
        status,
        label: getTaskGroupLabel(status, copy),
        items: list,
      });
    }
  }
  return groups;
}

export function compareSubtasksDesc(a, b) {
  const ca = Date.parse((a && a.createdAt) || '') || 0;
  const cb = Date.parse((b && b.createdAt) || '') || 0;
  if (cb !== ca) return cb - ca;
  const ua = String((a && a.uid) || '');
  const ub = String((b && b.uid) || '');
  if (ub !== ua) return ub.localeCompare(ua);
  return String((b && b.code) || '').localeCompare(String((a && a.code) || ''));
}

export function compareSubtasksAsc(a, b) {
  return compareSubtasksDesc(a, b);
}

export function hasCustomSubtaskOrder(children) {
  return Array.isArray(children) && children.some((c) => c && Number.isInteger(c.sortOrder));
}

/**
 * 수동 순서가 지정된 서브태스크를 뷰어 내림차순(DESC: #N -> #1)으로 비교한다.
 * 수동 순서가 없는(null) 신규 항목은 가장 위에 둔다.
 */
export function compareSubtasksManualDesc(a, b) {
  const aHas = Boolean(a && Number.isInteger(a.sortOrder));
  const bHas = Boolean(b && Number.isInteger(b.sortOrder));
  if (aHas !== bHas) return aHas ? 1 : -1;
  if (aHas && bHas && a.sortOrder !== b.sortOrder) return b.sortOrder - a.sortOrder;
  return compareSubtasksDesc(a, b);
}

export const RECORD_SORT_KEYS = ['updated', 'created'];

export function normalizeRecordSortKey(raw) {
  return RECORD_SORT_KEYS.includes(raw) ? raw : 'updated';
}

/**
 * 정렬 기준별 기록 시각(ms)을 구한다.
 * - updated: 최종 변경 일시(완료·커밋 완료 태스크는 서버 정렬과 동일하게 completedAt 우선)
 * - created: 생성 일시
 */
export function getRecordTimeValue(item, sortKey = 'updated') {
  if (!item) return '';
  if (sortKey === 'created') {
    return item.createdAt || '';
  }
  const status = item.kind === 'task' ? getTaskViewStatus(item) : '';
  return (
    (status === 'done' || status === 'unpushed'
      ? item.completedAt || item.updatedAt || item.createdAt
      : item.updatedAt || item.createdAt) || ''
  );
}

function getRecordSortTime(item, sortKey) {
  return Date.parse(getRecordTimeValue(item, sortKey)) || 0;
}

/**
 * 카드용 간결 일시: 올해 기록은 `MM-DD HH:mm`, 그 외는 `YYYY-MM-DD` (전체 일시는 title 툴팁으로 제공).
 */
export function formatCardDateTime(value, now = new Date()) {
  if (!value) return { short: '', full: '' };
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return { short: '', full: '' };
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const short =
    d.getFullYear() === now.getFullYear() ? `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}` : ymd;
  return { short, full: `${ymd} ${hm}` };
}

/**
 * 선택한 정렬 기준(최신순) 비교 함수를 만든다. 동률이면 생성 일시·uid·code 역순으로 결정한다.
 */
export function compareRecordsByTime(sortKey = 'updated') {
  const key = normalizeRecordSortKey(sortKey);
  return (a, b) => {
    const ta = getRecordSortTime(a, key);
    const tb = getRecordSortTime(b, key);
    if (tb !== ta) return tb - ta;
    return compareSubtasksDesc(a, b);
  };
}

/**
 * 카드 목록을 선택한 정렬 기준으로 재정렬한 새 배열을 반환한다 (상태 그룹핑은 이후 단계에서 수행).
 */
export function sortRecordsByTime(items = [], sortKey = 'updated') {
  const list = Array.isArray(items) ? items.slice() : [];
  return list.sort(compareRecordsByTime(sortKey));
}

/**
 * 서브태스크 번호(#N)는 수동 순서가 있으면 그 순서에 맞춰 재계산하고, 없으면 생성 순서를 유지한다.
 */
function buildCreationIndexMap(children = []) {
  const comparator = hasCustomSubtaskOrder(children) ? compareSubtasksManualDesc : compareSubtasksDesc;
  const ordered = children.slice().sort(comparator);
  const map = {};
  ordered.forEach((child, idx) => {
    if (child && child.uid) map[child.uid] = ordered.length - idx;
  });
  return map;
}

export function getEffectiveGroupStatus(tasks = []) {
  let bestIdx = TASK_GROUP_ORDER.length;
  let bestStatus = 'todo';
  for (const t of tasks) {
    const st = getTaskViewStatus(t);
    const idx = TASK_GROUP_ORDER.indexOf(st);
    const rank = idx === -1 ? TASK_GROUP_ORDER.length - 1 : idx;
    if (rank < bestIdx) {
      bestIdx = rank;
      bestStatus = idx === -1 ? 'todo' : st;
    }
  }
  return bestStatus;
}

function summarizeGroupTasks(list = []) {
  let done = 0;
  for (const t of list) {
    if (String((t && t.status) || '').toLowerCase() === 'done') {
      done += 1;
    }
  }
  return {
    total: list.length,
    done,
    allDone: list.length > 0 && done === list.length,
  };
}

/**
 * 뷰어 Tasks 탭의 트리(부모-서브태스크 + groupName 보조 그룹) 및 플랫 표시 구조를 생성한다.
 */
export function buildTaskDisplayGroups(
  items = [],
  { viewMode = 'grouped', statusFilter = 'all', copy = {}, sortKey = 'created' } = {}
) {
  const compareChildren = compareRecordsByTime(sortKey);
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];

  const allowTree =
    viewMode === 'grouped' &&
    (statusFilter === 'all' || statusFilter === 'active' || statusFilter === 'done');

  if (!allowTree) {
    if (statusFilter === 'all' || statusFilter === 'active') {
      return groupTasksByStatus(list, copy).map((grp) => ({
        ...grp,
        entries: grp.items.map((item) => ({ type: 'task', key: item.uid, item })),
      }));
    }
    return [
      {
        status: statusFilter,
        label: getTaskGroupLabel(statusFilter, copy),
        items: list,
        entries: list.map((item) => ({ type: 'task', key: item.uid, item })),
      },
    ];
  }

  const byUid = new Map();
  for (const item of list) {
    if (item && item.uid) byUid.set(item.uid, item);
  }

  const childrenByParentUid = new Map();
  for (const item of list) {
    if (item && item.parentUid && byUid.has(item.parentUid)) {
      if (!childrenByParentUid.has(item.parentUid)) {
        childrenByParentUid.set(item.parentUid, []);
      }
      childrenByParentUid.get(item.parentUid).push(item);
    }
  }
  for (const subs of childrenByParentUid.values()) {
    if (hasCustomSubtaskOrder(subs)) {
      subs.sort(compareSubtasksManualDesc);
    } else {
      subs.sort(compareChildren);
    }
  }

  const groupNameBuckets = new Map();
  for (const item of list) {
    if (!item) continue;
    const hasVisibleParent = Boolean(item.parentUid && byUid.has(item.parentUid));
    const hasChildren = childrenByParentUid.has(item.uid);
    const grpName = String(item.groupName || '').trim();
    if (!hasVisibleParent && !hasChildren && !item.parentUid && grpName) {
      const key = grpName.toLowerCase();
      if (!groupNameBuckets.has(key)) groupNameBuckets.set(key, []);
      groupNameBuckets.get(key).push(item);
    }
  }

  const entries = [];
  const emittedGroupKeys = new Set();

  for (const item of list) {
    if (!item) continue;
    if (item.parentUid && byUid.has(item.parentUid)) {
      continue;
    }
    if (childrenByParentUid.has(item.uid)) {
      const children = childrenByParentUid.get(item.uid);
      entries.push({
        type: 'parent',
        key: item.uid,
        item,
        children,
        childIndex: buildCreationIndexMap(children),
        summary: summarizeGroupTasks(children),
        effectiveStatus: getEffectiveGroupStatus([item, ...children]),
      });
      continue;
    }
    const grpName = String(item.groupName || '').trim();
    const grpKey = grpName.toLowerCase();
    if (!item.parentUid && grpName && (groupNameBuckets.get(grpKey) || []).length >= 2) {
      if (emittedGroupKeys.has(grpKey)) continue;
      emittedGroupKeys.add(grpKey);
      const members = groupNameBuckets.get(grpKey).slice().sort(compareChildren);
      entries.push({
        type: 'group',
        key: `grp:${grpKey}`,
        groupName: grpName,
        children: members,
        childIndex: buildCreationIndexMap(members),
        summary: summarizeGroupTasks(members),
        effectiveStatus: getEffectiveGroupStatus(members),
      });
      continue;
    }
    const rawStatus = getTaskViewStatus(item);
    entries.push({
      type: 'task',
      key: item.uid,
      item,
      effectiveStatus: TASK_GROUP_ORDER.includes(rawStatus) ? rawStatus : 'todo',
    });
  }

  const buckets = new Map();
  for (const status of TASK_GROUP_ORDER) {
    buckets.set(status, []);
  }
  for (const entry of entries) {
    const key = buckets.has(entry.effectiveStatus) ? entry.effectiveStatus : 'todo';
    buckets.get(key).push(entry);
  }

  const groups = [];
  for (const [status, bucketEntries] of buckets.entries()) {
    if (bucketEntries.length === 0) continue;
    const flatItems = [];
    for (const entry of bucketEntries) {
      if (entry.type === 'parent') {
        flatItems.push(entry.item, ...entry.children);
      } else if (entry.type === 'group') {
        flatItems.push(...entry.children);
      } else {
        flatItems.push(entry.item);
      }
    }
    groups.push({
      status,
      label: getTaskGroupLabel(status, copy),
      items: flatItems,
      entries: bucketEntries,
    });
  }
  return groups;
}

// 목록 초기 표시 건수·더보기 추가 건수 (config viewer.listInitialSize / viewer.listPageSize와 같은 범위)
export const LIST_SIZE_MIN = 10;
export const LIST_SIZE_MAX = 1000;
export const LIST_SIZE_DEFAULT = 100;

export const VIEWER_RANGES = {
  autoRefreshIntervalSec: [5, 300],
  listInitialSize: [LIST_SIZE_MIN, LIST_SIZE_MAX],
  listPageSize: [LIST_SIZE_MIN, LIST_SIZE_MAX],
};

export function parseViewerOverrides(raw) {
  let values;
  try {
    values = JSON.parse(raw);
  } catch {
    return {};
  }
  const result = {};
  for (const [key, [min, max]] of Object.entries(VIEWER_RANGES)) {
    const n = values?.[key];
    if (Number.isInteger(n) && n >= min && n <= max) result[key] = n;
  }
  return result;
}

/**
 * 표시 건수 설정 값을 [10, 1000] 정수로 정규화한다. 없거나 잘못된 값이면 기본값 100을 쓴다.
 */
export function normalizeListSize(value) {
  const num = Number(value);
  if (!Number.isInteger(num) || num < LIST_SIZE_MIN || num > LIST_SIZE_MAX) return LIST_SIZE_DEFAULT;
  return num;
}

/**
 * 목록 표시 범위(앞에서부터 그릴 레코드 수)를 계산한다.
 * extraCount는 더보기로 늘어난 건수이며, 결과는 전체 건수를 넘지 않는다.
 */
export function computeListWindow(total, { initialSize, pageSize, extraCount = 0 } = {}) {
  const all = Math.max(0, Number(total) || 0);
  const limit = normalizeListSize(initialSize) + Math.max(0, Number(extraCount) || 0);
  const shown = Math.min(all, limit);
  const remaining = all - shown;
  return {
    total: all,
    limit,
    shown,
    hasMore: remaining > 0,
    nextCount: Math.min(remaining, normalizeListSize(pageSize)),
  };
}

/**
 * 순서 목록의 index 위치 레코드가 보이도록 필요한 최소 extraCount를 더보기 단위로 올려 계산한다.
 * 이미 보이면 현재 값을 그대로 돌려준다.
 */
export function ensureIndexInListWindow(index, { initialSize, pageSize, extraCount = 0 } = {}) {
  const current = Math.max(0, Number(extraCount) || 0);
  const initial = normalizeListSize(initialSize);
  const page = normalizeListSize(pageSize);
  if (!Number.isInteger(index) || index < 0 || index < initial + current) return current;
  return Math.ceil((index + 1 - initial) / page) * page;
}

/**
 * 표시 그룹(상태 버킷 → 부모·이름 그룹·단일 태스크 엔트리)의 레코드를 그리는 순서대로 나열한다.
 * 접힘 상태와 무관하게 모든 레코드를 포함한다.
 */
export function flattenDisplayGroupUids(displayGroups = []) {
  const uids = [];
  for (const grp of displayGroups || []) {
    for (const entry of grp.entries || []) {
      if (entry.type === 'parent') {
        uids.push(entry.item.uid);
        for (const c of entry.children) uids.push(c.uid);
      } else if (entry.type === 'group') {
        for (const c of entry.children) uids.push(c.uid);
      } else if (entry.item) {
        uids.push(entry.item.uid);
      }
    }
  }
  return uids;
}

/**
 * 표시 그룹을 그리는 순서대로 레코드 limit건까지만 남긴다(접힌 그룹의 하위 레코드도 건수에 포함해
 * 접기·펼치기로 표시 대상이 바뀌지 않게 한다). 부모·이름 그룹은 하위 레코드 일부만 남을 수 있으며,
 * 그룹 헤더 건수(items)와 진행률(summary)은 전체 기준을 유지한다.
 */
export function limitDisplayGroups(displayGroups = [], limit = Infinity) {
  let remaining = Math.max(0, Number(limit));
  if (Number.isNaN(remaining)) remaining = 0;
  const out = [];
  for (const grp of displayGroups || []) {
    if (remaining <= 0) break;
    const entries = [];
    for (const entry of grp.entries || []) {
      if (remaining <= 0) break;
      if (entry.type === 'parent') {
        const take = Math.min(entry.children.length, remaining - 1);
        remaining -= 1 + take;
        entries.push(take < entry.children.length ? { ...entry, children: entry.children.slice(0, take) } : entry);
      } else if (entry.type === 'group') {
        const take = Math.min(entry.children.length, remaining);
        remaining -= take;
        entries.push(take < entry.children.length ? { ...entry, children: entry.children.slice(0, take) } : entry);
      } else {
        remaining -= 1;
        entries.push(entry);
      }
    }
    if (entries.length > 0) out.push(entries.length === (grp.entries || []).length && entries.every((e, i) => e === grp.entries[i]) ? grp : { ...grp, entries });
  }
  return out;
}

export function isGroupCollapsed(entry, collapsedMap = {}, selectedUid = null) {
  if (!entry || (entry.type !== 'parent' && entry.type !== 'group')) return false;
  if (selectedUid && Array.isArray(entry.children) && entry.children.some((c) => c.uid === selectedUid)) {
    return false;
  }
  if (collapsedMap && Object.prototype.hasOwnProperty.call(collapsedMap, entry.key)) {
    return Boolean(collapsedMap[entry.key]);
  }
  return entry.effectiveStatus === 'done';
}

export function flattenVisibleTaskUids(displayGroups = [], collapsedMap = {}, selectedUid = null) {
  const uids = [];
  for (const grp of displayGroups) {
    const entries = grp.entries || [];
    for (const entry of entries) {
      if (entry.type === 'parent') {
        uids.push(entry.item.uid);
        if (!isGroupCollapsed(entry, collapsedMap, selectedUid)) {
          for (const c of entry.children) uids.push(c.uid);
        }
      } else if (entry.type === 'group') {
        if (!isGroupCollapsed(entry, collapsedMap, selectedUid)) {
          for (const c of entry.children) uids.push(c.uid);
        }
      } else if (entry.item) {
        uids.push(entry.item.uid);
      }
    }
  }
  return uids;
}

/**
 * 태스크 상태·목적·대상 영역과 거버넌스 지시를 포함한 에이전트 실행 프롬프트를 생성한다.
 */
export function buildTaskRunPrompt(task, lang = 'en') {
  const isKo = lang === 'ko';
  const status = String((task && task.status) || '').toLowerCase();
  const isPaused = status === 'paused';
  const isInProgress = status === 'in_progress';
  const code = String((task && task.code) || '').trim();
  const title = String((task && task.title) || '').trim();
  const purpose = String((task && task.purpose) || '').trim();
  const parentCode = String((task && task.parentCode) || '').trim();
  const parentTitle = String((task && task.parentTitle) || '').trim();
  const targets = Array.isArray(task && task.targets)
    ? task.targets.map((x) => String(x || '').trim()).filter(Boolean)
    : [];

  if (isKo) {
    const headline = isInProgress
      ? `진행 중인 ACM 태스크 ${code} ("${title}") 작업을 이어서 재개해줘.`
      : isPaused
        ? `보류 중인 ACM 태스크 ${code} ("${title}") 작업을 재개해줘.`
        : `ACM 태스크 ${code} ("${title}") 작업을 진행해줘.`;
    const lines = [headline];
    if (parentCode) {
      lines.push(`- 상위 태스크: ${parentCode}${parentTitle ? ` (${parentTitle})` : ''}`);
    }
    if (purpose) lines.push(`- 목적: ${purpose}`);
    if (targets.length > 0) lines.push(`- 대상 영역: ${targets.join(', ')}`);
    lines.push(
      '',
      isInProgress
        ? '먼저 태스크 상세와 현재 진행 내역을 확인하고 in_progress 상태를 유지하며 구현·검증을 이어가줘.'
        : '먼저 태스크 상세를 확인하고 착수 시 상태를 in_progress로 전환해줘.',
      'Tier 2 작업(신규 기능, 공용 인터페이스 변경, 4개 파일 이상 구조 변경 등)의 계획이 아직 승인되지 않았다면 코드 수정 전에 구현 계획(문제, 파일별 변경 순서, 검증·기대 결과)을 승인받아줘.',
      '계획·결과는 네이티브 기능 우선, 부족하면 구조화된 Markdown 대화로 보완해줘. 저장소에 계획·보고 파일은 사용자 요청이나 명시적 프로젝트 규칙이 있을 때만 만들어줘.'
    );
    return lines.join('\n');
  }

  const headline = isInProgress
    ? `Resume in-progress ACM task ${code} ("${title}").`
    : isPaused
      ? `Resume paused ACM task ${code} ("${title}").`
      : `Proceed with ACM task ${code} ("${title}").`;
  const lines = [headline];
  if (parentCode) {
    lines.push(`- Parent Task: ${parentCode}${parentTitle ? ` (${parentTitle})` : ''}`);
  }
  if (purpose) lines.push(`- Purpose: ${purpose}`);
  if (targets.length > 0) lines.push(`- Targets: ${targets.join(', ')}`);
  lines.push(
    '',
    isInProgress
      ? 'Inspect the task details and current state first and keep its status as in_progress while continuing implementation and verification.'
      : 'Inspect the task details first and transition its status to in_progress when starting.',
    'For Tier 2 (new features, shared interface changes, structural changes to 4+ files, etc.), get plan approval (issue, ordered file changes, tests and expected results) before edits unless already approved.',
    'Prefer native tools or artifacts for plans and results. Fill gaps with structured Markdown in chat. Save plans or reports in the repo only on user request or explicit project rule.'
  );
  return lines.join('\n');
}

/**
 * ISO 타임스탬프 또는 Date 값을 로컬 HH:MM:SS 시계 문자열로 포맷한다.
 */
export function formatSyncTime(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/**
 * window.focus, visibilitychange 및 가시 상태·모달 닫힘 조건부 경량 폴링을 제어한다.
 * dataSignature 불변 시 콜백을 호출하지 않아 불필요한 리렌더링을 방지한다.
 */
export function createAutoRefreshController(options = {}) {
  const {
    intervalMs = 15000,
    minTriggerGapMs = 1000,
    maxBackoffMs = 60000,
    canPoll = () => true,
    fetchOverview = async () => null,
    onSignatureChanged = null,
    onSyncChecked = null,
    getEpoch = () => 0,
    now = () => Date.now(),
    win = typeof window !== 'undefined' ? window : null,
    doc = typeof document !== 'undefined' ? document : null,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
  } = options;

  let started = false;
  let inFlight = false;
  let lastSignature = '';
  let lastTriggerAt = 0;
  let consecutiveErrors = 0;
  let timerId = null;

  function clearTimer() {
    if (timerId !== null) {
      clearTimeoutFn(timerId);
      timerId = null;
    }
  }

  function getNextDelay() {
    if (consecutiveErrors <= 0) return intervalMs;
    return Math.min(maxBackoffMs, intervalMs * Math.pow(2, consecutiveErrors));
  }

  function scheduleNext() {
    clearTimer();
    if (!started) return;
    timerId = setTimeoutFn(() => {
      timerId = null;
      checkNow({ reason: 'poll' });
    }, getNextDelay());
  }

  async function checkNow({ force = false, reason = 'poll' } = {}) {
    if (inFlight) {
      return { skipped: true, reason: 'in-flight' };
    }
    if (!force) {
      if (typeof canPoll === 'function' && !canPoll()) {
        if (started) scheduleNext();
        return { skipped: true, reason: 'paused' };
      }
      if (doc && doc.visibilityState === 'hidden') {
        if (started) scheduleNext();
        return { skipped: true, reason: 'hidden' };
      }
      if (reason !== 'poll' && lastTriggerAt > 0 && now() - lastTriggerAt < minTriggerGapMs) {
        return { skipped: true, reason: 'throttled' };
      }
    }

    clearTimer();
    lastTriggerAt = now();
    inFlight = true;
    const startEpoch = typeof getEpoch === 'function' ? getEpoch() : 0;

    try {
      const ov = await fetchOverview();
      const endEpoch = typeof getEpoch === 'function' ? getEpoch() : 0;
      if (endEpoch !== startEpoch) {
        return { skipped: true, reason: 'stale-epoch' };
      }
      consecutiveErrors = 0;
      if (!ov || typeof ov !== 'object') {
        return { changed: false };
      }
      const nextSig = typeof ov.dataSignature === 'string' ? ov.dataSignature : '';
      if (!nextSig) {
        if (onSyncChecked) onSyncChecked(ov, { changed: false, reason });
        return { changed: false };
      }
      if (!lastSignature) {
        lastSignature = nextSig;
        if (onSyncChecked) onSyncChecked(ov, { changed: false, initialized: true, reason });
        return { changed: false, initialized: true, signature: nextSig };
      }
      if (nextSig === lastSignature) {
        if (onSyncChecked) onSyncChecked(ov, { changed: false, reason });
        return { changed: false, signature: nextSig };
      }
      lastSignature = nextSig;
      if (onSignatureChanged) {
        await onSignatureChanged(ov, { reason });
      }
      if (onSyncChecked) onSyncChecked(ov, { changed: true, reason });
      return { changed: true, signature: nextSig };
    } catch (_) {
      consecutiveErrors += 1;
      return { error: true, consecutiveErrors };
    } finally {
      inFlight = false;
      if (started) scheduleNext();
    }
  }

  function onFocus() {
    if (!started) return;
    consecutiveErrors = 0;
    checkNow({ reason: 'focus' });
  }

  function onVisibilityChange() {
    if (!started) return;
    if (doc && doc.visibilityState === 'hidden') return;
    consecutiveErrors = 0;
    checkNow({ reason: 'visibility' });
  }

  return {
    start() {
      if (started) return;
      started = true;
      if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('focus', onFocus);
      }
      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', onVisibilityChange);
      }
      scheduleNext();
    },
    stop() {
      if (!started) return;
      started = false;
      clearTimer();
      if (win && typeof win.removeEventListener === 'function') {
        win.removeEventListener('focus', onFocus);
      }
      if (doc && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('visibilitychange', onVisibilityChange);
      }
    },
    checkNow,
    setSignature(sig) {
      if (typeof sig === 'string' && sig) {
        lastSignature = sig;
        consecutiveErrors = 0;
      }
    },
    resetSignature() {
      lastSignature = '';
      consecutiveErrors = 0;
    },
    getState() {
      return {
        started,
        inFlight,
        lastSignature,
        consecutiveErrors,
      };
    },
  };
}

/**
 * 커밋 미리보기의 보류 상태. 승인과 묶기는 표시한 구간에만 유효하므로 단독 커밋에서만 돌려준다.
 * unneeded: 보낸 승인 코드가 더 이상 필요하지 않아 코드 없이 다시 확인하면 되는 상태.
 */
export function commitHoldState(preview) {
  const items = (preview && Array.isArray(preview.precheckBlocked) ? preview.precheckBlocked : []).map((b) => ({
    code: b.code,
    message: b.message || '',
    holds: Array.isArray(b.holds) ? b.holds : [],
  }));
  const single = Boolean(preview) && preview.mode !== 'all';
  const target = single && items.length > 0 ? preview.precheckBlocked[0] : {};
  const mismatch = Boolean(target.approvalMismatch);
  return {
    items,
    held: items.some((i) => i.holds.length > 0),
    approval: target.approval || null,
    bundleWith: target.bundleWith || null,
    // 묶을 태스크가 아직 진행 중이면 커밋하지 않고 함께 커밋 대기로 등록한다.
    bundleDefers: Boolean(target.bundleDefers),
    stale: mismatch && Boolean(target.approval),
    unneeded: mismatch && !target.approval && items[0].holds.length === 0,
    // 사전 검사에서 막힌 변경을 남겨 둔 채 완료 처리하지 않게 한다.
    canFallback: single && !preview.canCommit && items.length === 0,
  };
}

/**
 * 분할 버튼의 기본 에이전트: 마지막으로 성공한 에이전트, 사용할 수 없으면 목록의 첫 사용 가능 에이전트.
 */
export function pickAgentSession(agents, lastAgentId) {
  const available = agents.filter((a) => a.available);
  return available.find((a) => a.id === lastAgentId) || available[0] || null;
}
