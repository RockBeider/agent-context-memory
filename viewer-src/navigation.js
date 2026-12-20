// 이력에는 화면을 다시 조회하는 데 필요한 값만 담는다. 레코드 본문은 저장하지 않는다.
const LIMIT = 50;
const TABS = ['tasks', 'patterns', 'adrs', 'archive'];
const FILTERS = ['all', 'active', 'todo', 'in_progress', 'paused', 'ready', 'unpushed', 'done'];
const SCOPES = ['project', 'all', 'all_projects'];
const offset = (value) => Number.isFinite(value) && value > 0 ? value : 0;

function readFrame(view) {
  if (!TABS.includes(view?.tab)) return null;
  const groups = view.collapsedGroups;
  return {
    tab: view.tab,
    groupFilter: view.tab === 'tasks' && !view.query && typeof view.groupFilter === 'string' ? view.groupFilter : '',
    statusFilter: FILTERS.includes(view.statusFilter) ? view.statusFilter : 'all',
    query: typeof view.query === 'string' ? view.query : '',
    searchOpen: view.searchOpen === true,
    searchScope: SCOPES.includes(view.searchScope) ? view.searchScope : 'project',
    patternScope: [...SCOPES, 'global'].includes(view.patternScope) ? view.patternScope : 'project',
    taskViewMode: ['grouped', 'flat'].includes(view.taskViewMode) ? view.taskViewMode : undefined,
    sortKey: ['created', 'updated'].includes(view.sortKey) ? view.sortKey : undefined,
    collapsedGroups: groups && typeof groups === 'object' && !Array.isArray(groups)
      ? Object.fromEntries(Object.entries(groups).filter(([, value]) => typeof value === 'boolean'))
      : {},
    selectedUid: typeof view.selectedUid === 'string' ? view.selectedUid || null : null,
    mobileDetailOpen: view.mobileDetailOpen === true,
    listTop: offset(view.listTop),
    detailTop: offset(view.detailTop),
    code: typeof view.code === 'string' ? view.code : '',
    revealSelection: view.revealSelection === true,
  };
}

export function readNavigation(view) {
  const frame = readFrame(view);
  if (!frame) return {};
  const returnPath = Array.isArray(view.returnPath)
    ? view.returnPath.slice(-LIMIT).map(readFrame).filter((entry) => entry?.selectedUid && entry.code)
    : [];
  const rootDir = typeof view.rootDir === 'string' ? view.rootDir : '';
  return { ...frame, rootDir, returnPath };
}

// 삭제되거나 필터에서 제외된 항목은 다른 레코드의 상세 화면으로 대체하지 않는다.
export function resolveSelection(view, ordered) {
  if (view.selectedUid && ordered.some((item) => item.uid === view.selectedUid)) return view;
  return { ...view, selectedUid: ordered[0]?.uid || null, mobileDetailOpen: false, detailTop: 0, returnPath: [], revealSelection: false };
}

export function pushSource(path, frame) {
  return [...path, frame].slice(-LIMIT);
}

export function popSource(path) {
  if (!path.length) return null;
  return { ...path[path.length - 1], returnPath: path.slice(0, -1) };
}

// 연관 기록에서 목록으로 바로 이동하면 출발 경로를 비우고 현재 항목을 드러낸다.
export function currentListView(view) {
  return {
    ...view,
    mobileDetailOpen: false,
    revealSelection: view.returnPath.length > 0 || view.revealSelection,
    returnPath: [],
  };
}

// 검색·아카이브는 결과 순서를 유지하고 태스크 탭의 서브태스크만 형제로 한정한다.
export function recordNeighbors(visible, items, current, tab, query) {
  const parent = tab === 'tasks' && !query.trim() && current?.kind === 'task' && current.parentUid;
  let sequence = visible;
  if (parent) {
    const siblings = new Set(items.filter((item) => item.parentUid === parent).map((item) => item.uid));
    sequence = visible.filter((uid) => siblings.has(uid));
  }
  const index = sequence.indexOf(current?.uid);
  return {
    previous: index > 0 ? sequence[index - 1] : null,
    next: index >= 0 ? sequence[index + 1] || null : null,
    position: parent && index >= 0 ? (index + 1) + ' / ' + sequence.length : '',
  };
}
