/**
 * viewer-src/App.jsx
 *
 * ACM 로컬 뷰어 루트 애플리케이션 (Compact-First 1-Pane 드릴다운 / Wide 2-Pane Split).
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { AlertTriangle, X } from 'lucide-preact';
import { TopHeader } from './components/TopHeader.jsx';
import { currentListView, popSource, pushSource, readNavigation, recordNeighbors, resolveSelection } from './navigation.js';
import { RecordList } from './components/RecordList.jsx';
import { DetailPane, RelatedTitleButton } from './components/DetailPane.jsx';
import { CloudPanel } from './components/CloudPanel.jsx';
import { TaskModal } from './components/TaskModal.jsx';
import { ArchiveSettings } from './components/ArchivePane.jsx';
import { CompactModal } from './components/CompactModal.jsx';
import { ConfirmModal } from './components/ConfirmModal.jsx';
import { CommitModal } from './components/CommitModal.jsx';
import {
  createMcpBridge,
  createTransport,
  createVsCodeBridge,
  getHostFeatures,
  getVsCodeApi,
} from './transport.js';
import {
  buildTaskDisplayGroups,
  filterTaskGroup,
  buildTaskRunPrompt,
  compareSubtasksDesc,
  copyToClipboard,
  computeListWindow,
  createAutoRefreshController,
  ensureIndexInListWindow,
  flattenDisplayGroupUids,
  flattenVisibleTaskUids,
  commitHoldState,
  fmt,
  fmtBytes,
  isSameWorkspacePath,
  limitDisplayGroups,
  normalizeListSize,
  parseViewerOverrides,
  VIEWER_RANGES,
  normalizeRecordSortKey,
  sortRecordsByTime,
} from './utils.js';

const THEME_STORAGE_KEY = 'acm-viewer-theme';
const AUTO_REFRESH_STORAGE_KEY = 'acm-viewer-auto-refresh';
const TASK_VIEW_MODE_STORAGE_KEY = 'acm-viewer-task-view-mode';
const RECORD_SORT_STORAGE_KEY = 'acm-viewer-sort-key';
const LAST_AGENT_STORAGE_KEY = 'acm-viewer-last-agent';
// 사용자가 닫은 정리 제안 키 목록(JSON 배열). 같은 태스크라도 제안 사유가 바뀌면 다시 노출한다.
const CLEANUP_DISMISS_STORAGE_KEY = 'acm-viewer-dismissed-cleanup';
const SORTABLE_TABS = ['tasks', 'patterns'];
const VIEWER_OVERRIDES_KEY = 'acm-viewer-overrides';
const DEFAULT_AUTO_REFRESH_INTERVAL_SEC = 15;
// 정보성 알림 배너 자동 닫힘 지연(ms). 오류 배너는 사용자가 직접 닫을 때까지 유지한다.
const BANNER_AUTO_DISMISS_MS = 4000;
/**
 * 호스트별 설정 저장소(localStorage / VS Code webview state / 미저장)를 읽는다.
 */
function readPref(mode, key) {
  const store = getHostFeatures(mode).prefStore;
  if (store === 'local') {
    try {
      return window.localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }
  if (store === 'vscode') {
    const api = getVsCodeApi();
    try {
      const val = api?.getState?.()?.prefs?.[key];
      return val === undefined || val === null ? null : String(val);
    } catch (_) {
      return null;
    }
  }
  return null;
}

function writePref(mode, key, value) {
  const store = getHostFeatures(mode).prefStore;
  if (store === 'local') {
    try {
      window.localStorage.setItem(key, String(value));
    } catch (_) {}
    return;
  }
  if (store === 'vscode') {
    const api = getVsCodeApi();
    try {
      const prev = api?.getState?.() || {};
      api?.setState?.({ ...prev, prefs: { ...(prev.prefs || {}), [key]: String(value) } });
    } catch (_) {}
  }
}

/**
 * VS Code 사이드바를 숨겼다 다시 열 때 복원할 화면 상태(탭·필터·선택)를 읽는다.
 */
function readViewState(mode) {
  if (getHostFeatures(mode).prefStore !== 'vscode') return {};
  const api = getVsCodeApi();
  try {
    return readNavigation(api?.getState?.()?.view);
  } catch (_) {
    return {};
  }
}

/**
 * VS Code가 웹뷰 body에 부여하는 테마 클래스에서 dark/light를 판별한다.
 */
function detectVsCodeTheme() {
  const cls = document.body && document.body.classList;
  if (!cls) return '';
  if (cls.contains('vscode-high-contrast-light') || cls.contains('vscode-light')) return 'light';
  if (cls.contains('vscode-high-contrast') || cls.contains('vscode-dark')) return 'dark';
  return '';
}

function getInitialTaskViewMode(mode) {
  const saved = readPref(mode, TASK_VIEW_MODE_STORAGE_KEY);
  if (saved === 'flat' || saved === 'grouped') return saved;
  return 'grouped';
}

function getInitialSortKey(mode) {
  return normalizeRecordSortKey(readPref(mode, RECORD_SORT_STORAGE_KEY));
}

/**
 * 태스크 저장 응답의 비차단 경고(예: 미완료 하위 태스크가 남은 Ready 부모)를 배너 문구로 합친다.
 */
function saveWarningText(res) {
  const warnings = res && Array.isArray(res.warnings) ? res.warnings : [];
  return warnings
    .map((w) => (w && w.message ? String(w.message) : ''))
    .filter(Boolean)
    .join(' ');
}

/**
 * 정리 제안의 닫기 식별 키. 태스크와 제안 사유 코드를 함께 묶어, 사유가 바뀌면 다시 보이게 한다.
 */
function cleanupDismissKey(suggestion) {
  if (!suggestion) return '';
  return `${suggestion.uid || suggestion.code || ''}:${suggestion.reasonCode || ''}`;
}

function getInitialDismissedCleanupKeys(mode) {
  try {
    const parsed = JSON.parse(readPref(mode, CLEANUP_DISMISS_STORAGE_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((k) => typeof k === 'string' && k) : [];
  } catch (_) {
    return [];
  }
}

/**
 * 검색 중이 아닌 Tasks/Patterns 목록만 선택한 정렬 기준으로 재정렬한다 (검색은 관련도 순서 유지).
 */
function applyListSort(list, targetTab, targetQuery, sortKey) {
  if (!SORTABLE_TABS.includes(targetTab) || String(targetQuery || '').trim()) return list;
  return sortRecordsByTime(list, sortKey);
}

function getInitialAutoRefresh(mode) {
  if (mode === 'snapshot') return false;
  const saved = readPref(mode, AUTO_REFRESH_STORAGE_KEY);
  if (saved === '0' || saved === 'false') return false;
  if (saved === '1' || saved === 'true') return true;
  return true;
}

function getInitialTheme(mode) {
  let initial = '';
  if (mode === 'vscode') {
    initial = detectVsCodeTheme();
  } else if (getHostFeatures(mode).themeToggle) {
    const saved = readPref(mode, THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') {
      initial = saved;
    }
  }
  if (!initial) {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'dark' || attr === 'light') initial = attr;
  }
  if (!initial) {
    const prefersDark =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
    initial = prefersDark ? 'dark' : 'light';
  }
  document.documentElement.setAttribute('data-theme', initial);
  return initial;
}

function resolveEffectiveScope(targetTab, targetQuery, pScope, sScope) {
  if (String(targetQuery || '').trim()) {
    return targetTab === 'archive' ? 'project' : sScope || 'project';
  }
  if (targetTab === 'patterns') {
    return pScope || 'project';
  }
  return 'project';
}

export function App({ initialConfig }) {
  const [config, setConfig] = useState(initialConfig);
  const [hostLocale, setHostLocale] = useState('');
  const hostFeatures = useMemo(() => getHostFeatures(initialConfig.mode), [initialConfig.mode]);
  const storedView = useMemo(() => readViewState(initialConfig.mode), [initialConfig.mode]);

  const [rootDir, setRootDir] = useState('');
  const [workspaces, setWorkspaces] = useState([]);
  const [overview, setOverview] = useState(
    config.snapshot ? config.snapshot.overview : null
  );

  const activeLang =
    overview && overview.initialized && (overview.language === 'ko' || overview.language === 'en')
      ? overview.language
      : hostLocale || config.lang || 'en';
  const copy = useMemo(
    () => (config.copyMap && config.copyMap[activeLang]) || config.copy || {},
    [config.copyMap, config.copy, activeLang]
  );

  useEffect(() => {
    document.documentElement.lang = activeLang;
    if (copy.appTitle) {
      document.title = copy.appTitle;
    }
  }, [activeLang, copy.appTitle]);
  const [tab, setTab] = useState(config.initialTab || 'tasks');
  const [groupFilter, setGroupFilter] = useState('');
  const groupFilterRef = useRef('');
  groupFilterRef.current = groupFilter;
  const [statusFilter, setStatusFilter] = useState('all');
  const [taskViewMode, setTaskViewMode] = useState(() =>
    getInitialTaskViewMode(initialConfig.mode)
  );
  const [sortKey, setSortKey] = useState(() => getInitialSortKey(initialConfig.mode));
  const [collapsedGroups, setCollapsedGroups] = useState({});
  const [patternScope, setPatternScope] = useState('project');
  const [searchScope, setSearchScope] = useState('project');
  const [query, setQuery] = useState('');
  // 좁은 화면(사이드바)에서 헤더 2줄을 검색 입력으로 바꿔 보여주는지 여부. 넓은 화면은 검색창이 항상 보인다.
  const [searchOpen, setSearchOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [projectTasksCache, setProjectTasksCache] = useState([]);
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [selectedUid, setSelectedUid] = useState(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  const [banner, setBanner] = useState({ msg: '', isErr: false, actionItem: null });
  const [bannerHovered, setBannerHovered] = useState(false);
  const [theme, setTheme] = useState(() => getInitialTheme(initialConfig.mode));
  const [cloudOpen, setCloudOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const [taskModal, setTaskModal] = useState({
    open: false,
    editingTask: null,
    defaultParentUid: '',
  });
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveRevision, setArchiveRevision] = useState(0);
  const [compactModal, setCompactModal] = useState({
    open: false,
    loading: false,
    preview: null,
    errorMsg: '',
  });
  const [confirmModal, setConfirmModal] = useState({
    open: false,
    mode: 'delete',
    task: null,
    suggestedCommitSha: '',
    loading: false,
    errorMsg: '',
  });
  const commitPreviewSeqRef = useRef(0);
  const [commitModal, setCommitModal] = useState({
    open: false,
    mode: 'single',
    task: null,
    withCode: null,
    approve: null,
    preview: null,
    loadingPreview: false,
    committing: false,
    errorMsg: '',
  });
  const [statusUpdating, setStatusUpdating] = useState(false);
  const [hostCapabilities, setHostCapabilities] = useState({
    message: false,
    openFile: false,
    openLinks: false,
    agentSessions: [],
    sessionOpeners: [],
  });
  const [lastAgentId, setLastAgentId] = useState(() => readPref(initialConfig.mode, LAST_AGENT_STORAGE_KEY));
  const [auxPaneUnsupported, setAuxPaneUnsupported] = useState(false);
  const [ideThemeSynced, setIdeThemeSynced] = useState(false);
  const [activeSuggestionCode, setActiveSuggestionCode] = useState('');
  const [dismissedCleanupKeys, setDismissedCleanupKeys] = useState(() =>
    getInitialDismissedCleanupKeys(initialConfig.mode)
  );
  const [dispatching, setDispatching] = useState(false);
  const [wsPicker, setWsPicker] = useState({
    open: false,
    inputPath: '',
    loading: false,
    errorMsg: '',
  });
  const [autoRefresh, setAutoRefresh] = useState(() => getInitialAutoRefresh(initialConfig.mode));
  const [bridgeReady, setBridgeReady] = useState(!hostFeatures.bridge);
  const [lastSyncedAt, setLastSyncedAt] = useState(() =>
    config.snapshot && config.snapshot.overview ? config.snapshot.overview.generatedAt || null : null
  );

  const rawViewerIntervalSec = Number(
    overview && overview.viewer && overview.viewer.autoRefreshIntervalSec
  );
  const defaultInterval =
    Number.isInteger(rawViewerIntervalSec) &&
    rawViewerIntervalSec >= VIEWER_RANGES.autoRefreshIntervalSec[0] &&
    rawViewerIntervalSec <= VIEWER_RANGES.autoRefreshIntervalSec[1]
      ? rawViewerIntervalSec
      : DEFAULT_AUTO_REFRESH_INTERVAL_SEC;
  const viewerDefaults = {
    autoRefreshIntervalSec: defaultInterval,
    listInitialSize: normalizeListSize(overview && overview.viewer && overview.viewer.listInitialSize),
    listPageSize: normalizeListSize(overview && overview.viewer && overview.viewer.listPageSize),
  };
  const [viewerOverrides, setViewerOverrides] = useState(() =>
    parseViewerOverrides(readPref(initialConfig.mode, VIEWER_OVERRIDES_KEY))
  );
  function saveViewerOverrides(next) {
    setViewerOverrides(next);
    writePref(initialConfig.mode, VIEWER_OVERRIDES_KEY, JSON.stringify(next));
  }
  const { autoRefreshIntervalSec, listInitialSize, listPageSize } = { ...viewerDefaults, ...viewerOverrides };
  const autoRefreshIntervalMs = autoRefreshIntervalSec * 1000;
  const [listExtraCount, setListExtraCount] = useState(0);

  const searchInputRef = useRef(null);
  const listScrollRef = useRef(null);
  const detailScrollRef = useRef(null);
  const [returnPath, setReturnPath] = useState([]);
  const revealSelection = useRef(false);
  const positions = useRef({ listTop: 0, detailTop: 0 });
  const pendingScroll = useRef(null);
  const delayedDetail = useRef(null);
  const restoreFromHost = useRef(null);
  const incomingView = useRef(storedView.tab ? storedView : null);
  const initialized = useRef(false);
  const rootDirRef = useRef(rootDir);
  rootDirRef.current = rootDir;
  const configRef = useRef(config);
  configRef.current = config;
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const statusFilterRef = useRef(statusFilter);
  statusFilterRef.current = statusFilter;
  const sortKeyRef = useRef(sortKey);
  sortKeyRef.current = sortKey;
  const patternScopeRef = useRef(patternScope);
  patternScopeRef.current = patternScope;
  const searchScopeRef = useRef(searchScope);
  searchScopeRef.current = searchScope;
  const queryRef = useRef(query);
  queryRef.current = query;
  const selectedUidRef = useRef(selectedUid);
  selectedUidRef.current = selectedUid;

  const hasBlockingModal = Boolean(
    cloudOpen || archiveOpen || taskModal.open || compactModal.open || confirmModal.open || wsPicker.open
  );
  const isMutating = Boolean(statusUpdating || dispatching);

  const autoRefreshRef = useRef(autoRefresh);
  autoRefreshRef.current = autoRefresh;
  const bridgeReadyRef = useRef(bridgeReady);
  bridgeReadyRef.current = bridgeReady;
  const hasBlockingModalRef = useRef(hasBlockingModal);
  hasBlockingModalRef.current = hasBlockingModal;
  const isMutatingRef = useRef(isMutating);
  isMutatingRef.current = isMutating;
  const syncEpochRef = useRef(0);
  const lastKnownSigRef = useRef(
    config.snapshot && config.snapshot.overview && config.snapshot.overview.dataSignature
      ? config.snapshot.overview.dataSignature
      : ''
  );
  const autoRefreshCtrlRef = useRef(null);
  const prevBlockingModalRef = useRef(hasBlockingModal);

  const applyOverview = useCallback((nextOverview) => {
    if (!nextOverview) return;
    setOverview(nextOverview);
    setLastSyncedAt(nextOverview.generatedAt || new Date().toISOString());
    if (typeof nextOverview.dataSignature === 'string' && nextOverview.dataSignature) {
      lastKnownSigRef.current = nextOverview.dataSignature;
      if (autoRefreshCtrlRef.current) {
        autoRefreshCtrlRef.current.setSignature(nextOverview.dataSignature);
      }
    }
  }, []);
  const applyOverviewRef = useRef(applyOverview);
  applyOverviewRef.current = applyOverview;

  const isUninitializedWorkspace = Boolean(overview && overview.initialized === false);
  const isPluginOrInternalDir = Boolean(overview && overview.isPluginOrInternalDir);
  const effectiveReadOnly = Boolean(config.readOnly || isUninitializedWorkspace);
  const gitRepoReady = Boolean(overview && overview.git && overview.git.available && overview.git.isRepo);
  const canCommitReady = Boolean(
    !effectiveReadOnly && config.mode !== 'snapshot' && !isUninitializedWorkspace && gitRepoReady
  );
  const readyTaskCount =
    Number(overview && overview.counts && overview.counts.tasks && overview.counts.tasks.ready) || 0;
  const onOpenArchiveSettings = !effectiveReadOnly && config.mode !== 'snapshot' && overview?.provider === 'sqlite'
    ? () => setArchiveOpen(true) : null;
  const effectiveReadOnlyRef = useRef(effectiveReadOnly);
  effectiveReadOnlyRef.current = effectiveReadOnly;
  /** 호스트 명령(acm/command) 처리기. 렌더마다 최신 상태를 참조하도록 갱신된다. */
  const hostCommandRef = useRef(null);
  const effectiveConfig = useMemo(
    () => ({ ...config, readOnly: effectiveReadOnly }),
    [config, effectiveReadOnly]
  );

  const hostBridge = useMemo(() => {
    function applyHostContext(hostCtx) {
      if (!hostCtx || typeof hostCtx !== 'object') return;
      let synced = false;
      if (typeof hostCtx.locale === 'string' && hostCtx.locale.trim()) {
        setHostLocale(hostCtx.locale.trim().toLowerCase().startsWith('ko') ? 'ko' : 'en');
      }
      if (hostCtx.theme === 'dark' || hostCtx.theme === 'light') {
        document.documentElement.setAttribute('data-theme', hostCtx.theme);
        setTheme(hostCtx.theme);
        synced = true;
      }
      if (
        hostCtx.styles &&
        hostCtx.styles.variables &&
        typeof hostCtx.styles.variables === 'object'
      ) {
        for (const [k, v] of Object.entries(hostCtx.styles.variables)) {
          if (k && v !== undefined && v !== null) {
            document.documentElement.style.setProperty(String(k), String(v));
            synced = true;
          }
        }
      }
      if (typeof hostCtx.activeRootDir === 'string' && hostCtx.activeRootDir && !rootDirRef.current) {
        rootDirRef.current = hostCtx.activeRootDir;
        setRootDir(hostCtx.activeRootDir);
      }
      if (typeof hostCtx.readOnly === 'boolean') {
        setConfig((prev) => ({ ...prev, readOnly: hostCtx.readOnly }));
      }
      if (synced) {
        setIdeThemeSynced(true);
      }
    }

    if (initialConfig.mode === 'vscode') {
      return createVsCodeBridge({
        config: initialConfig,
        onHostCapabilities(caps) {
          setHostCapabilities({
            message: false,
            openFile: Boolean(caps && caps.openFile),
            openLinks: Boolean(caps && caps.openLinks),
            agentSessions: caps && Array.isArray(caps.agentSessions) ? caps.agentSessions : [],
            sessionOpeners: caps?.sessionOpeners || [],
          });
        },
        onHostContext: applyHostContext,
        onRestoreView(value) {
          const view = readNavigation(value);
          if (!view.tab) return;
          if (initialized.current) restoreFromHost.current(view);
          else incomingView.current = view;
        },
        onCommand(name) {
          if (hostCommandRef.current) hostCommandRef.current(name);
        },
        onDataChanged() {
          const ctrl = autoRefreshCtrlRef.current;
          if (ctrl && autoRefreshRef.current) {
            ctrl.checkNow({ reason: 'host-push' });
          }
        },
      });
    }

    return createMcpBridge({
      config: initialConfig,
      onHostCapabilities(caps) {
        const canMessage = Boolean(caps && caps.message);
        setHostCapabilities({
          message: canMessage,
          openFile: canMessage,
          // MCP Apps 호스트가 hostCapabilities.openLinks를 선언한 경우에만 ui/open-link를 사용한다.
          openLinks: Boolean(caps && caps.openLinks),
          agentSessions: [],
          sessionOpeners: [],
        });
      },
      onHostContext: applyHostContext,
      onToolResult(sc) {
        if (!sc || typeof sc !== 'object') return;
        const isBlockedPluginOverview = Boolean(
          sc.overview && sc.overview.isPluginOrInternalDir && !sc.overview.initialized
        );
        if (isBlockedPluginOverview || (sc.rootDir && rootDirRef.current &&
            !isSameWorkspacePath(sc.rootDir, rootDirRef.current))) resetNavigation();
        if (isBlockedPluginOverview) {
          rootDirRef.current = '';
          setRootDir('');
        } else if (sc.rootDir) {
          rootDirRef.current = String(sc.rootDir);
          setRootDir(String(sc.rootDir));
        }
        if (Array.isArray(sc.workspaces)) {
          setWorkspaces(sc.workspaces);
        }
        if (sc.readOnly !== undefined) {
          setConfig((prev) => ({ ...prev, readOnly: Boolean(sc.readOnly) }));
        }
        if (sc.overview) applyOverviewRef.current(sc.overview);
        if (sc.tab) setTab(sc.tab);
        setGroupFilter('');
        if (sc.status) setStatusFilter(sc.status);
        if (sc.scope) {
          if (sc.query) {
            setSearchScope(sc.scope === 'global' ? 'all' : sc.scope);
          } else if ((sc.tab || tabRef.current) === 'patterns') {
            setPatternScope(sc.scope);
          }
        }
        if (sc.query !== undefined) setQuery(String(sc.query || ''));
        if (Array.isArray(sc.items)) {
          setItems(sc.items);
          if ((sc.tab || tabRef.current) === 'tasks' && !sc.query && (sc.status || statusFilterRef.current) === 'all') {
            setProjectTasksCache(sc.items);
          }
          setSelectedUid((prev) => {
            if (sc.items.some((x) => x.uid === prev)) return prev;
            const ordered = applyListSort(
              sc.items,
              sc.tab || tabRef.current,
              sc.query,
              sortKeyRef.current
            );
            return ordered[0] ? ordered[0].uid : null;
          });
        }
      },
    });
  }, [initialConfig]);

  const transport = useMemo(() => {
    return createTransport({
      config: initialConfig,
      mcpBridge: hostBridge,
      getRootDir: () => rootDirRef.current,
      getSessionToken: () => configRef.current.sessionToken,
      getReadOnly: () => Boolean(effectiveReadOnlyRef.current),
    });
  }, [initialConfig, hostBridge]);

  const listRequest = useRef(0);
  const preloadedTab = useRef(null);

  const loadList = useCallback(
    async (targetTab, targetFilter, targetQuery, preserveSelectionUid, overrideScope) => {
      const request = ++listRequest.current;
      try {
        const effScope =
          overrideScope ||
          resolveEffectiveScope(
            targetTab,
            targetQuery,
            patternScopeRef.current,
            searchScopeRef.current
          );
        const group = groupFilterRef.current;
        const res = await transport.loadItems(targetTab, targetFilter, targetQuery, effScope, group);
        if (request !== listRequest.current) return;
        const list = res.items || [];
        setItems(list);
        if (
          targetTab === 'tasks' &&
          !String(targetQuery || '').trim() &&
          !group && targetFilter === 'all'
        ) {
          setProjectTasksCache(list);
        }
        setSelectedUid((prev) => {
          const preferred = preserveSelectionUid || prev;
          const visible = filterTaskGroup(list, groupFilterRef.current);
          if (preferred && visible.some((x) => x.uid === preferred)) return preferred;
          const ordered = applyListSort(visible, targetTab, targetQuery, sortKeyRef.current);
          return ordered[0] ? ordered[0].uid : null;
        });
      } catch (err) {
        if (request !== listRequest.current) return;
        setBanner({ msg: err.message, isErr: true, actionItem: null });
      }
    },
    [transport]
  );

  const refreshAll = useCallback(async () => {
    syncEpochRef.current += 1;
    try {
      setBanner({ msg: '', isErr: false, actionItem: null });
      let available;
      if (getHostFeatures(configRef.current.mode).bridge) {
        const wsRes = await transport.loadWorkspaces().catch(() => null);
        if (wsRes && Array.isArray(wsRes.workspaces)) {
          available = wsRes.workspaces;
          setWorkspaces(available);
          if (!rootDirRef.current && wsRes.activeRootDir) {
            rootDirRef.current = wsRes.activeRootDir;
            setRootDir(wsRes.activeRootDir);
          }
        }
      }
      const ov = await transport.loadOverview();
      if (ov) applyOverview(ov);
      initialized.current = true;
      if (incomingView.current) {
        const view = incomingView.current;
        incomingView.current = null;
        await restoreFromHost.current(view, available);
        return;
      }
      await loadList(
        tab,
        statusFilter,
        query,
        undefined,
        resolveEffectiveScope(tab, query, patternScope, searchScope)
      );
    } catch (err) {
      setBanner({ msg: err.message, isErr: true, actionItem: null });
    }
  }, [transport, loadList, tab, statusFilter, query, patternScope, searchScope, applyOverview]);

  // 초기 마운트 연결 및 로드
  useEffect(() => {
    if (hostFeatures.bridge && hostBridge) {
      hostBridge
        .connect()
        .then(async () => {
          bridgeReadyRef.current = true;
          setBridgeReady(true);
          if (!hostBridge.hasInitialToolResult()) {
            await refreshAll();
          }
          return undefined;
        })
        .catch((err) => setBanner({ msg: err.message, isErr: true, actionItem: null }));
      return () => hostBridge.destroy();
    }
    if (hostFeatures.bridge) {
      setBanner({
        msg:
          copy.hostBridgeUnavailable ||
          'The host bridge is unavailable in this viewer surface. Reopen the ACM view.',
        isErr: true,
        actionItem: null,
      });
      return undefined;
    }
    refreshAll();
    return undefined;
  }, [initialConfig.mode, hostBridge]);

  // VS Code 웹뷰: data-host 표식 및 body 테마 클래스(vscode-dark/light/high-contrast) 실시간 추적
  useEffect(() => {
    if (initialConfig.mode !== 'vscode') return undefined;
    const rootEl = document.documentElement;
    rootEl.setAttribute('data-host', 'vscode');
    if (!rootEl.getAttribute('data-surface')) {
      rootEl.setAttribute('data-surface', initialConfig.surface === 'editor' ? 'editor' : 'sidebar');
    }
    const syncTheme = () => {
      const next = detectVsCodeTheme();
      if (next) {
        rootEl.setAttribute('data-theme', next);
        setTheme(next);
        setIdeThemeSynced(true);
      }
    };
    syncTheme();
    if (typeof MutationObserver !== 'function' || !document.body) return undefined;
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, [initialConfig.mode, initialConfig.surface]);

  // 숨겨진 패널은 scrollTop이 0일 수 있으므로 마지막으로 보인 위치를 보존한다.
  const captureView = useCallback(() => {
    const list = listScrollRef.current;
    const detail = detailScrollRef.current;
    if (list?.clientHeight) positions.current.listTop = list.scrollTop;
    if (detail?.clientHeight && delayedDetail.current?.uid !== selectedUid) positions.current.detailTop = detail.scrollTop;
    return {
      tab, statusFilter, groupFilter, query, searchOpen, patternScope, searchScope, selectedUid,
      mobileDetailOpen, sortKey, taskViewMode, collapsedGroups, revealSelection: revealSelection.current,
      ...positions.current,
    };
  }, [tab, statusFilter, groupFilter, query, searchOpen, patternScope, searchScope, selectedUid,
    mobileDetailOpen, sortKey, taskViewMode, collapsedGroups]);

  useLayoutEffect(() => {
    const view = pendingScroll.current;
    if (!view) return;
    pendingScroll.current = null;
    positions.current = { listTop: view.listTop, detailTop: view.detailTop };
    const list = listScrollRef.current;
    if (list) {
      list.scrollTop = view.listTop;
      if (!view.mobileDetailOpen) {
        const card = list.querySelector('[aria-selected="true"]');
        if (view.revealSelection) card?.scrollIntoView({ block: 'nearest' });
        card?.focus({ preventScroll: true });
      }
    }
    const detail = detailScrollRef.current;
    if (detail) detail.scrollTop = view.detailTop;
    // 연관 기록이 비동기로 붙기 전에는 상세 문서가 짧아 스크롤이 잘릴 수 있다.
    delayedDetail.current = detail && detail.scrollTop < view.detailTop
      ? items.find((item) => item.uid === view.selectedUid && item.source === 'project' &&
          !Array.isArray(item.relatedRecords)) : null;
  }, [items, returnPath]);

  useLayoutEffect(() => {
    if (!selectedDetail || selectedDetail.item !== delayedDetail.current) return;
    delayedDetail.current = null;
    if (detailScrollRef.current) detailScrollRef.current.scrollTop = positions.current.detailTop;
  }, [selectedDetail]);

  useEffect(() => {
    if (initialConfig.mode !== 'vscode' || !initialized.current) return;
    const save = () => {
      const view = { ...captureView(), returnPath, rootDir: rootDirRef.current };
      hostBridge?.setState({ view });
      if (initialConfig.surface !== 'editor') {
        getVsCodeApi()?.postMessage({ jsonrpc: '2.0', method: 'acm/viewState', params: view });
      }
    };
    save();
    let frame;
    const onScroll = (event) => {
      if (event.target !== listScrollRef.current && event.target !== detailScrollRef.current) return;
      if (!frame) frame = requestAnimationFrame(() => { frame = null; save(); });
    };
    document.addEventListener('scroll', onScroll, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [captureView, returnPath, initialConfig, items, hostBridge, selectedDetail]);

  // 정보성 알림 배너는 일정 시간 후 자동으로 닫는다(오류 배너는 유지, 마우스를 올린 동안은 일시정지).
  // setBanner는 매번 새 객체를 만들므로 새 알림이 뜰 때마다 타이머가 다시 시작된다.
  useEffect(() => {
    if (!banner.msg || banner.isErr || bannerHovered) return undefined;
    const timer = setTimeout(() => {
      setBanner({ msg: '', isErr: false, actionItem: null });
    }, BANNER_AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [banner, bannerHovered]);

  // 마우스를 올린 채 배너가 닫히면 mouseleave가 발생하지 않으므로 hover 상태를 초기화한다.
  useEffect(() => {
    if (!banner.msg) setBannerHovered(false);
  }, [banner.msg]);

  // 포커스·가시 상태·모달 닫힘 조건부 경량 폴링 자동 갱신
  useEffect(() => {
    if (config.mode === 'snapshot') return undefined;

    const ctrl = createAutoRefreshController({
      intervalMs: autoRefreshIntervalMs,
      minTriggerGapMs: 1000,
      maxBackoffMs: 60000,
      canPoll: () =>
        configRef.current.mode !== 'snapshot' &&
        autoRefreshRef.current &&
        bridgeReadyRef.current &&
        !hasBlockingModalRef.current &&
        !isMutatingRef.current,
      fetchOverview: () => transport.loadOverview(),
      getEpoch: () => syncEpochRef.current,
      onSignatureChanged: async (nextOv) => {
        applyOverviewRef.current(nextOv);
        await loadList(
          tabRef.current,
          statusFilterRef.current,
          queryRef.current,
          selectedUidRef.current,
          resolveEffectiveScope(
            tabRef.current,
            queryRef.current,
            patternScopeRef.current,
            searchScopeRef.current
          )
        );
      },
      onSyncChecked: (nextOv, meta) => {
        if (meta && meta.changed) return;
        setLastSyncedAt((nextOv && nextOv.generatedAt) || new Date().toISOString());
      },
    });

    if (lastKnownSigRef.current) {
      ctrl.setSignature(lastKnownSigRef.current);
    }
    autoRefreshCtrlRef.current = ctrl;
    ctrl.start();

    return () => {
      ctrl.stop();
      if (autoRefreshCtrlRef.current === ctrl) {
        autoRefreshCtrlRef.current = null;
      }
    };
  }, [config.mode, transport, loadList, autoRefreshIntervalMs]);

  // 편집/확인 모달이 닫히면 대기 중이던 변경 여부를 즉시 확인
  useEffect(() => {
    const wasBlocking = prevBlockingModalRef.current;
    prevBlockingModalRef.current = hasBlockingModal;
    if (
      wasBlocking &&
      !hasBlockingModal &&
      autoRefreshRef.current &&
      bridgeReadyRef.current &&
      autoRefreshCtrlRef.current
    ) {
      autoRefreshCtrlRef.current.checkNow({ reason: 'modal-close' });
    }
  }, [hasBlockingModal]);

  // 탭/필터/검색어 변경 시 디바운스 로드 (초기 마운트 이후)
  const didMountRef = useRef(false);
  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return undefined;
    }
    if (preloadedTab.current) {
      const loaded = preloadedTab.current;
      preloadedTab.current = null;
      if ((loaded.groupFilter || '') === groupFilter && loaded.tab === tab && loaded.query === query && loaded.statusFilter === statusFilter &&
          loaded.patternScope === patternScope && loaded.searchScope === searchScope) return undefined;
    }
    const generation = ++listRequest.current;
    const timer = setTimeout(
      () => {
        if (generation !== listRequest.current) return;
        loadList(
          tab,
          statusFilter,
          query,
          undefined,
          resolveEffectiveScope(tab, query, patternScope, searchScope)
        );
      },
      query ? 160 : 0
    );
    return () => clearTimeout(timer);
  }, [tab, statusFilter, groupFilter, query, patternScope, searchScope, loadList]);

  const listItems = useMemo(
    () => applyListSort(filterTaskGroup(items, groupFilter), tab, query, sortKey),
    [items, groupFilter, tab, query, sortKey]
  );

  useEffect(() => {
    if (groupFilter && !listItems.some((x) => x.uid === selectedUid)) {
      setSelectedUid(listItems[0]?.uid || null);
    }
  }, [groupFilter, listItems, selectedUid]);

  // 보기 조건이 바뀌면 표시 범위를 초기 건수로 되돌린다. 자동 갱신 등 같은 조건의 재조회는 범위를 유지한다.
  useEffect(() => {
    setListExtraCount(0);
  }, [tab, statusFilter, groupFilter, query, sortKey, patternScope, searchScope, rootDir, listInitialSize, listPageSize]);

  const rawSelectedItem = useMemo(
    () => listItems.find((x) => x.uid === selectedUid) || listItems[0] || null,
    [listItems, selectedUid]
  );

  useEffect(() => {
    if (
      !rawSelectedItem ||
      Array.isArray(rawSelectedItem.relatedRecords) ||
      config.mode === 'snapshot' ||
      rawSelectedItem.source === 'global' ||
      rawSelectedItem.source === 'mirror'
    ) {
      setSelectedDetail(null);
      return undefined;
    }
    let cancelled = false;
    transport
      .loadDetail(rawSelectedItem.kind, rawSelectedItem.uid || rawSelectedItem.code)
      .then((detail) => {
        if (!cancelled && detail && detail.uid === rawSelectedItem.uid && detail.kind === rawSelectedItem.kind) {
          setSelectedDetail({ item: rawSelectedItem, detail });
        } else if (delayedDetail.current === rawSelectedItem) {
          delayedDetail.current = null;
        }
      })
      .catch((err) => {
        if (delayedDetail.current === rawSelectedItem) delayedDetail.current = null;
        if (!cancelled) setBanner({ msg: err.message, isErr: true, actionItem: null });
      });
    return () => {
      cancelled = true;
    };
  }, [rawSelectedItem, config.mode, transport]);

  const selectedItem = useMemo(() => {
    if (!rawSelectedItem) return null;
    const detailMatches = selectedDetail?.item === rawSelectedItem ? selectedDetail.detail : null;
    const relatedRecords = detailMatches?.relatedRecords || rawSelectedItem.relatedRecords || [];
    if (rawSelectedItem.kind !== 'task') return { ...rawSelectedItem, relatedRecords };

    const pool = projectTasksCache.length > 0 ? projectTasksCache : items;
    let parentTask = detailMatches && detailMatches.parentTask ? detailMatches.parentTask : null;
    if (!parentTask && rawSelectedItem.parentUid) {
      const p = pool.find((x) => x.uid === rawSelectedItem.parentUid);
      if (p) {
        parentTask = {
          uid: p.uid,
          code: p.code,
          title: p.title,
          status: p.status,
          statusLabel: p.statusLabel,
        };
      }
    }

    let subtasks = detailMatches && Array.isArray(detailMatches.subtasks) ? detailMatches.subtasks : null;
    if (!subtasks) {
      subtasks = pool
        .filter((x) => x.parentUid === rawSelectedItem.uid)
        .slice()
        .sort(compareSubtasksDesc);
    }

    return {
      ...rawSelectedItem,
      sessions: detailMatches?.sessions || [],
      hasCheckpoint: detailMatches?.hasCheckpoint,
      fileHistory: detailMatches?.fileHistory || [],
      relatedRecords,
      parentTask,
      subtasks,
      subtaskSummary:
        (detailMatches && detailMatches.subtaskSummary) || rawSelectedItem.subtaskSummary || null,
    };
  }, [rawSelectedItem, selectedDetail, items, projectTasksCache]);

  const groupName = selectedItem?.groupName?.trim();
  const groupCount = !groupName || selectedItem.source !== 'project' ? 0
    : config.mode !== 'snapshot' && overview?.taskGroups
      ? overview.taskGroups.find((g) => g.name.toLowerCase() === groupName.toLowerCase())?.count
      : filterTaskGroup(projectTasksCache, groupName).length;

  const displayGroups = useMemo(() => {
    if (tab !== 'tasks' || String(query || '').trim()) return null;
    return buildTaskDisplayGroups(listItems, {
      viewMode: taskViewMode,
      statusFilter,
      copy,
      sortKey,
    });
  }, [tab, query, listItems, taskViewMode, statusFilter, copy, sortKey]);

  // 표시 순서(트리 보기는 그룹 배치 순서) 기준의 전체 레코드 UID. 정렬·필터는 이미 전체에 적용되어 있다.
  const orderedListUids = useMemo(
    () => (displayGroups ? flattenDisplayGroupUids(displayGroups) : listItems.map((x) => x.uid)),
    [displayGroups, listItems]
  );
  const listWindow = useMemo(
    () => computeListWindow(orderedListUids.length, {
      initialSize: listInitialSize, pageSize: listPageSize, extraCount: listExtraCount,
    }),
    [orderedListUids, listInitialSize, listPageSize, listExtraCount]
  );
  const visibleDisplayGroups = useMemo(
    () => (displayGroups ? limitDisplayGroups(displayGroups, listWindow.shown) : null),
    [displayGroups, listWindow.shown]
  );

  // 연관 기록 이동 등으로 표시 범위 밖의 항목이 선택되면 그 위치까지 더보기 단위로 범위를 넓힌다.
  // 함수형 갱신을 써서 같은 렌더의 범위 초기화(보기 조건 변경) 뒤에 적용되게 한다.
  useEffect(() => {
    if (!selectedUid) return;
    const index = orderedListUids.indexOf(selectedUid);
    if (index < 0) return;
    setListExtraCount((prev) => ensureIndexInListWindow(index, {
      initialSize: listInitialSize, pageSize: listPageSize, extraCount: prev,
    }));
  }, [selectedUid, orderedListUids, listInitialSize, listPageSize]);

  const handleLoadMore = useCallback(() => {
    setListExtraCount((prev) => prev + listPageSize);
  }, [listPageSize]);

  // 키보드 이동과 이전·다음 탐색은 화면에 표시된 범위 안에서만 한다.
  const visibleNavUids = useMemo(() => {
    if (visibleDisplayGroups) {
      return flattenVisibleTaskUids(visibleDisplayGroups, collapsedGroups, selectedUid);
    }
    return listItems.slice(0, listWindow.shown).map((x) => x.uid);
  }, [visibleDisplayGroups, collapsedGroups, selectedUid, listItems, listWindow.shown]);

  const parentCandidates = useMemo(() => {
    const pool = projectTasksCache.length > 0 ? projectTasksCache : items;
    return pool.filter(
      (x) => x && x.kind === 'task' && !x.parentUid && x.status !== 'done'
    );
  }, [projectTasksCache, items]);

  const needsTaskCache = Boolean(query) || (tab === 'tasks' && statusFilter !== 'all');
  // 상태별 목록과 검색 결과만으로는 프로젝트 전체 그룹 건수를 계산할 수 없다.
  useEffect(() => {
    if (!needsTaskCache) return;
    let cancelled = false;
    transport.loadItems('tasks', 'all', '', 'project').then((res) => {
      if (!cancelled && Array.isArray(res.items)) setProjectTasksCache(res.items);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [needsTaskCache, transport, rootDir, overview?.dataSignature]);

  const existingGroups = useMemo(() => {
    if (overview?.taskGroups && config.mode !== 'snapshot') {
      return overview.taskGroups.map((g) => g.name).sort((a, b) => a.localeCompare(b));
    }
    const pool = projectTasksCache.length > 0 ? projectTasksCache : items;
    const seen = new Set();
    const out = [];
    for (const x of pool) {
      const g = x && x.groupName ? String(x.groupName).trim() : '';
      if (!g) continue;
      const key = g.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(g);
    }
    return out.sort((a, b) => a.localeCompare(b));
  }, [projectTasksCache, items, overview, config.mode]);

  const openTaskModalWithRefresh = useCallback(
    (modalState) => {
      setTaskModal({
        open: true,
        editingTask: (modalState && modalState.editingTask) || null,
        defaultParentUid: (modalState && modalState.defaultParentUid) || '',
      });
      if (
        configRef.current.mode !== 'snapshot' &&
        (tabRef.current !== 'tasks' ||
          Boolean(String(queryRef.current || '').trim()) ||
          groupFilterRef.current || statusFilterRef.current !== 'all')
      ) {
        transport
          .loadItems('tasks', 'all', '', 'project')
          .then((res) => {
            if (res && Array.isArray(res.items)) {
              setProjectTasksCache(res.items);
            }
          })
          .catch(() => {});
      }
    },
    [transport]
  );

  // VS Code 뷰 제목줄 등 호스트 명령(acm/command) 처리. 열린 모달이 있으면 작성 중인 내용을 덮지 않고 포커스만 옮긴다.
  hostCommandRef.current = (name) => {
    if (name !== 'newTask' || effectiveReadOnlyRef.current) return;
    const openModalCards =
      typeof document !== 'undefined' ? document.querySelectorAll('.modal-backdrop .modal-card') : [];
    if (hasBlockingModalRef.current || openModalCards.length > 0) {
      const card = openModalCards[openModalCards.length - 1];
      const focusable =
        card &&
        card.querySelector(
          'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])'
        );
      if (focusable) focusable.focus();
      return;
    }
    setMoreOpen(false);
    openTaskModalWithRefresh({ editingTask: null, defaultParentUid: '' });
  };

  const handleSelectTaskViewMode = useCallback(
    (nextMode) => {
      const norm = nextMode === 'flat' ? 'flat' : 'grouped';
      setTaskViewMode(norm);
      writePref(initialConfig.mode, TASK_VIEW_MODE_STORAGE_KEY, norm);
    },
    [initialConfig.mode]
  );

  const handleSelectSortKey = useCallback(
    (nextKey) => {
      const norm = normalizeRecordSortKey(nextKey);
      setSortKey(norm);
      writePref(initialConfig.mode, RECORD_SORT_STORAGE_KEY, norm);
    },
    [initialConfig.mode]
  );

  const handleToggleGroup = useCallback((groupKey, currentlyCollapsed) => {
    setCollapsedGroups((prev) => ({
      ...prev,
      [groupKey]: !currentlyCollapsed,
    }));
  }, []);

  const cleanupSuggestions = useMemo(
    () =>
      overview && Array.isArray(overview.cleanupSuggestions)
        ? overview.cleanupSuggestions
        : [],
    [overview]
  );

  const selectedSuggestion = useMemo(() => {
    if (!selectedItem || selectedItem.kind !== 'task') return null;
    return (
      cleanupSuggestions.find(
        (s) => s.code === selectedItem.code || s.uid === selectedItem.uid
      ) || null
    );
  }, [cleanupSuggestions, selectedItem]);

  // 상단 배너에는 사용자가 닫지 않은 제안만 노출한다 (상세 패널의 제안 카드는 그대로 유지).
  const bannerSuggestions = useMemo(() => {
    if (dismissedCleanupKeys.length === 0) return cleanupSuggestions;
    const dismissed = new Set(dismissedCleanupKeys);
    return cleanupSuggestions.filter((s) => !dismissed.has(cleanupDismissKey(s)));
  }, [cleanupSuggestions, dismissedCleanupKeys]);

  const activeSuggestion = useMemo(() => {
    if (bannerSuggestions.length === 0) return null;
    return (
      bannerSuggestions.find((s) => s.code === activeSuggestionCode) ||
      bannerSuggestions[0]
    );
  }, [bannerSuggestions, activeSuggestionCode]);

  // 배너 닫기: 현재 보이는 제안을 모두 숨긴다. 이후 새로 생긴 제안은 다시 배너에 나타난다.
  const handleDismissCleanupBanner = useCallback(() => {
    const currentKeys = new Set(cleanupSuggestions.map(cleanupDismissKey));
    // 더 이상 제안되지 않는 키는 정리해 저장소가 무한히 커지지 않게 한다.
    const next = Array.from(
      new Set([
        ...dismissedCleanupKeys.filter((k) => currentKeys.has(k)),
        ...bannerSuggestions.map(cleanupDismissKey),
      ])
    );
    setDismissedCleanupKeys(next);
    writePref(initialConfig.mode, CLEANUP_DISMISS_STORAGE_KEY, JSON.stringify(next));
  }, [cleanupSuggestions, bannerSuggestions, dismissedCleanupKeys, initialConfig.mode]);

  const activeSuggestionTask = useMemo(() => {
    if (!activeSuggestion) return null;
    const fromList = items.find(
      (x) => x.code === activeSuggestion.code || x.uid === activeSuggestion.uid
    );
    if (fromList) return fromList;
    const statusMap = {
      todo: copy.statusTodo || 'Todo',
      in_progress: copy.statusInProgress || 'In Progress',
      paused: copy.statusPaused || 'Paused',
      ready: copy.statusReady || 'Ready',
    };
    return {
      uid: activeSuggestion.uid,
      code: activeSuggestion.code,
      title: activeSuggestion.title,
      status: activeSuggestion.status,
      statusLabel: statusMap[activeSuggestion.status] || activeSuggestion.status,
    };
  }, [activeSuggestion, items, copy]);

  function resetNavigation() {
    ++listRequest.current;
    pendingScroll.current = null;
    delayedDetail.current = null;
    setItems([]);
    setGroupFilter('');
    setProjectTasksCache([]);
    setCollapsedGroups({});
    positions.current = { listTop: 0, detailTop: 0 };
    revealSelection.current = false;
    setReturnPath([]);
  }

  function changeList() {
    delayedDetail.current = null;
    revealSelection.current = false;
    setReturnPath([]);
    setSelectedUid(null);
    setMobileDetailOpen(false);
  }

  function rememberSource() {
    if (!selectedItem) return;
    const source = {
      ...captureView(), selectedUid: selectedItem.uid, code: selectedItem.code, mobileDetailOpen: true,
    };
    setReturnPath(pushSource(returnPath, source));
  }

  async function restoreView(view) {
    if (!view) return;
    const request = ++listRequest.current;
    const root = rootDirRef.current;
    const changed = (view.groupFilter || '') !== groupFilter || view.tab !== tab || view.query !== query || view.statusFilter !== statusFilter ||
      view.patternScope !== patternScope || view.searchScope !== searchScope;
    try {
      const scope = resolveEffectiveScope(view.tab, view.query, view.patternScope, view.searchScope);
      const result = await transport.loadItems(view.tab, view.statusFilter, view.query, scope, view.groupFilter);
      if (request !== listRequest.current || root !== rootDirRef.current || query !== queryRef.current) return;
      const list = result.items || [];
      const order = view.sortKey || sortKey;
      const selected = resolveSelection(view, applyListSort(filterTaskGroup(list, view.groupFilter), view.tab, view.query, order));
      if (changed) preloadedTab.current = view;
      revealSelection.current = selected.revealSelection;
      pendingScroll.current = selected;
      setReturnPath(selected.returnPath);
      setGroupFilter(view.groupFilter || '');
      setTab(view.tab);
      setStatusFilter(view.statusFilter);
      setQuery(view.query);
      setSearchOpen(view.searchOpen);
      setPatternScope(view.patternScope);
      setSearchScope(view.searchScope);
      setTaskViewMode(view.taskViewMode || taskViewMode);
      setSortKey(order);
      setCollapsedGroups(view.collapsedGroups);
      setItems(list);
      if (view.tab === 'tasks' && !view.query && !view.groupFilter && view.statusFilter === 'all') setProjectTasksCache(list);
      setSelectedUid(selected.selectedUid);
      setMobileDetailOpen(selected.mobileDetailOpen);
    } catch (err) {
      if (request === listRequest.current) setBanner({ msg: err.message, isErr: true, actionItem: null });
    }
  }
  restoreFromHost.current = (view, available = workspaces) => {
    if (!view.rootDir || isSameWorkspacePath(view.rootDir, rootDirRef.current)) return restoreView(view);
    const workspace = available.find((entry) => isSameWorkspacePath(entry.path, view.rootDir));
    if (!workspace) return loadList(tab, statusFilter, query);
    incomingView.current = view;
    return handleSwitchWorkspace(workspace.path);
  };

  const neighbors = useMemo(
    () => recordNeighbors(visibleNavUids, listItems, selectedItem, tab, query),
    [visibleNavUids, listItems, selectedItem, tab, query]
  );
  const navigation = {
    sourceCode: returnPath[returnPath.length - 1]?.code,
    openList: handleOpenList,
    previous: neighbors.previous ? () => moveToRecord(neighbors.previous) : null,
    next: neighbors.next ? () => moveToRecord(neighbors.next) : null,
    position: neighbors.position,
  };

  function moveToRecord(uid, reveal = true) {
    const request = ++listRequest.current;
    delayedDetail.current = null;
    revealSelection.current = reveal;
    positions.current.detailTop = 0;
    setSelectedUid(uid);
    setMobileDetailOpen(true);
    if (!reveal) return;
    requestAnimationFrame(() => {
      if (request !== listRequest.current) return;
      const list = listScrollRef.current;
      if (!list?.clientHeight) return;
      list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
      positions.current.listTop = list.scrollTop;
    });
  }

  function handleSelectRecord(uid) {
    positions.current.listTop = listScrollRef.current?.scrollTop || 0;
    setReturnPath([]);
    moveToRecord(uid, false);
  }

  async function handleSelectRelated(record) {
    const request = ++listRequest.current;
    const root = rootDirRef.current;
    const isCurrent = () =>
      request === listRequest.current &&
      root === rootDirRef.current && selectedUid === selectedUidRef.current &&
      tab === tabRef.current && query === queryRef.current &&
      statusFilter === statusFilterRef.current && patternScope === patternScopeRef.current;
    try {
      const result = await transport.loadRelated(record);
      if (!isCurrent()) return;
      if (!result) throw new Error(fmt(copy.relatedMissing, { code: record.code }));
      if (groupFilter || tab !== result.tab || query || statusFilter !== 'all' || patternScope !== 'project') {
        preloadedTab.current = {
          tab: result.tab, query: '', statusFilter: 'all', patternScope: 'project', searchScope,
        };
      }
      rememberSource();
      setGroupFilter('');
      setTab(result.tab);
      setQuery('');
      setSearchOpen(false);
      setStatusFilter('all');
      setPatternScope('project');
      setItems(result.items);
      if (result.tab === 'tasks') setProjectTasksCache(result.items);
      moveToRecord(record.uid);
    } catch (err) {
      if (isCurrent()) setBanner({ msg: err.message, isErr: true, actionItem: null });
    }
  }

  function handleSelectTaskFromDetail(targetUid) {
    if (!targetUid) return;
    if (listItems.some((item) => item.uid === targetUid)) {
      rememberSource();
      moveToRecord(targetUid);
    } else {
      handleSelectRelated({ uid: targetUid, kind: 'task', code: targetUid });
    }
  }

  function handleBack() {
    const source = popSource(returnPath);
    if (source) return restoreView(source);
    handleOpenList();
  }

  function handleOpenList() {
    ++listRequest.current;
    const list = currentListView({ ...captureView(), returnPath });
    pendingScroll.current = list;
    revealSelection.current = list.revealSelection;
    setReturnPath(list.returnPath);
    setMobileDetailOpen(list.mobileDetailOpen);
  }

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      writePref(initialConfig.mode, THEME_STORAGE_KEY, next);
      return next;
    });
  }, [initialConfig.mode]);

  // 키보드 단축키 (/, Ctrl/Cmd+K, j/k, ArrowUp/Down, Enter, n, Esc)
  useEffect(() => {
    function onKeyDown(e) {
      if (cloudOpen || archiveOpen) return;
      const tag = e.target && e.target.tagName ? e.target.tagName.toUpperCase() : '';
      const isEditable =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        (e.target && e.target.isContentEditable);

      if (e.key === 'Escape') {
        if (taskModal.open) {
          setTaskModal({ open: false, editingTask: null, defaultParentUid: '' });
          return;
        }
        if (compactModal.open) {
          setCompactModal((prev) => ({ ...prev, open: false }));
          return;
        }
        if (confirmModal.open && !confirmModal.loading) {
          setConfirmModal((prev) => ({ ...prev, open: false, errorMsg: '' }));
          return;
        }
        if (wsPicker.open && !wsPicker.loading) {
          setWsPicker((prev) => ({ ...prev, open: false, errorMsg: '' }));
          return;
        }
        if (moreOpen) {
          setMoreOpen(false);
          return;
        }
        if (isEditable) {
          e.target.blur();
          return;
        }
        if (mobileDetailOpen || returnPath.length) {
          handleBack();
          return;
        }
        if (searchOpen) {
          setSearchOpen(false);
          return;
        }
        if (query) {
          setQuery('');
        }
        return;
      }

      if (moreOpen) return;
      if (hostFeatures.ctrlKSearch && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
        if (searchInputRef.current) {
          searchInputRef.current.focus();
          searchInputRef.current.select();
        }
        return;
      }

      if (isEditable || taskModal.open || compactModal.open || confirmModal.open || wsPicker.open) return;

      if (e.key === '/') {
        e.preventDefault();
        setSearchOpen(true);
        if (searchInputRef.current) {
          searchInputRef.current.focus();
        }
      } else if (e.key === 'n' && !effectiveReadOnly) {
        e.preventDefault();
        openTaskModalWithRefresh({ editingTask: null, defaultParentUid: '' });
      } else if (['j', 'k', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
        if (visibleNavUids.length === 0) return;
        e.preventDefault();
        if (mobileDetailOpen) {
          const move = e.key === 'j' || e.key === 'ArrowDown' ? navigation.next : navigation.previous;
          move?.();
          return;
        }
        const idx = visibleNavUids.indexOf(selectedUid);
        const down = e.key === 'j' || e.key === 'ArrowDown';
        const nextIdx = Math.max(0, Math.min(visibleNavUids.length - 1, idx + (down ? 1 : -1)));
        const uid = visibleNavUids[nextIdx];
        if (uid !== selectedUid) {
          ++listRequest.current;
          setReturnPath([]);
          setSelectedUid(uid);
        }
      } else if (e.key === 'Enter' && selectedItem && !mobileDetailOpen) {
        handleSelectRecord(selectedItem.uid);
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    cloudOpen,
    archiveOpen,
    taskModal.open,
    compactModal.open,
    confirmModal.open,
    confirmModal.loading,
    wsPicker.open,
    wsPicker.loading,
    moreOpen,
    mobileDetailOpen,
    query,
    searchOpen,
    effectiveReadOnly,
    items,
    visibleNavUids,
    selectedUid,
    selectedItem,
    openTaskModalWithRefresh,
    handleBack,
    handleSelectRecord,
    hostFeatures.ctrlKSearch,
  ]);

  async function handleSaveTask(payload) {
    if (effectiveReadOnlyRef.current) return;
    const res = await transport.saveTask(payload);
    setTaskModal({ open: false, editingTask: null, defaultParentUid: '' });
    setBanner({ msg: saveWarningText(res), isErr: false, actionItem: null });
    if (res.overview) applyOverview(res.overview);
    if (groupFilter && !filterTaskGroup([{ ...payload, kind: 'task' }], groupFilter).length) {
      setGroupFilter('');
      groupFilterRef.current = '';
    }
    setTab('tasks');
    const savedUid = res.task ? res.task.uid : null;
    await loadList('tasks', statusFilter, query, savedUid, 'project');
  }

  async function handleQuickStatusChange(item, nextStatus) {
    if (
      !item ||
      item.status === nextStatus ||
      effectiveReadOnlyRef.current
    ) {
      return;
    }
    setStatusUpdating(true);
    setBanner({ msg: '', isErr: false, actionItem: null });
    try {
      const res = await transport.saveTask({
        idOrCode: item.code,
        status: nextStatus,
      });
      const warningText = saveWarningText(res);
      if (warningText) setBanner({ msg: warningText, isErr: false, actionItem: null });
      if (res.overview) applyOverview(res.overview);
      await loadList(tab, statusFilter, query, res.task ? res.task.uid : item.uid);
    } catch (err) {
      const msg =
        nextStatus === 'ready' && copy.readyIncompleteHint
          ? `${err.message} — ${copy.readyIncompleteHint}`
          : err.message;
      setBanner({
        msg,
        isErr: true,
        actionItem: nextStatus === 'ready' ? item : null,
      });
    } finally {
      setStatusUpdating(false);
    }
  }

  async function handleRunTask(task, target = 'current') {
    if (!task || dispatching || effectiveReadOnlyRef.current) return;
    setDispatching(true);
    setBanner({ msg: '', isErr: false, actionItem: null });
    try {
      const prompt = buildTaskRunPrompt(task, activeLang);
      const res = await transport.dispatchTask(prompt, { target });
      const tpl =
        target === 'new'
          ? copy.taskDispatchedNew || 'Started a new conversation for {code}.'
          : copy.taskDispatchedCurrent || 'Sent {code} to the current conversation.';
      const convSuffix =
        target === 'new' && res && res.conversationId
          ? ` (${String(res.conversationId).slice(0, 8)})`
          : '';
      setBanner({
        msg: `${fmt(tpl, { code: task.code })}${convSuffix}`,
        isErr: false,
        actionItem: null,
      });
    } catch (err) {
      setBanner({
        msg: err && err.message ? err.message : String(err),
        isErr: true,
        actionItem: null,
      });
    } finally {
      setDispatching(false);
    }
  }

  /**
   * 웹뷰 클립보드 API가 막힌 호스트(VS Code)에서는 브릿지 copyText로 폴백한다.
   */
  const copyText = useCallback(
    async (text) => {
      const ok = await copyToClipboard(text);
      if (ok) return true;
      if (hostBridge && typeof hostBridge.copyText === 'function') {
        try {
          const res = await hostBridge.copyText(text);
          return Boolean(res && res.ok);
        } catch (_) {
          return false;
        }
      }
      return false;
    },
    [hostBridge]
  );

  const handleReorderSubtasks = async (parentItem, reorderSpec) => {
    if (!parentItem || config.readOnly) return;
    try {
      const res = await transport.reorderSubtasks({
        parentIdOrCode: parentItem.uid,
        ...(reorderSpec || {}),
      });
      if (res && res.overview) applyOverview(res.overview);
      if (res && res.item) setSelectedItem(res.item);
      await loadList(tab, statusFilter, query, parentItem.uid);
      setBanner({
        msg: res && res.reset ? copy.subtaskOrderReset : copy.subtasksReordered,
        isErr: false,
        actionItem: null,
      });
    } catch (err) {
      setBanner({
        msg: err && err.message ? err.message : String(err),
        isErr: true,
        actionItem: null,
      });
    }
  };

  /**
   * VS Code 웹뷰: 실행 프롬프트를 IDE 에이전트(Claude Code / VS Code 기본 채팅)의 새 세션으로 연다.
   * 열기에 실패하면 프롬프트를 클립보드로 복사해 수동 붙여넣기로 이어갈 수 있게 한다.
   */
  // action: 'ide'(확장 우선) | 'terminal' | 'copy'
  async function handleSessionAction(task, session, action) {
    if (dispatching || !session.command) return;
    setDispatching(true);
    let ok = false;
    let opened = copy.sessionSent;
    try {
      if (action !== 'copy') {
        if (!effectiveReadOnlyRef.current && hostBridge?.resumeAgentSession) {
          const result = await hostBridge.resumeAgentSession(
            rootDirRef.current, task.uid, session.agent, session.sessionId, action);
          ok = Boolean(result?.ok);
          if (result?.location === 'ide') opened = copy.sessionOpened.replace('{agent}', session.label);
        }
      } else {
        ok = await copyText(session.command);
      }
    } catch {
      ok = false;
    } finally {
      setDispatching(false);
    }
    const msg = action !== 'copy' ? (ok ? opened : copy.sessionFailed)
      : (ok ? copy.sessionCopied : copy.copyPromptFailed);
    setBanner({ msg, isErr: !ok, actionItem: null });
  }

  async function handleRunInAgentSession(task, agent, handoffPrompt) {
    if (!task || !agent || dispatching || effectiveReadOnlyRef.current) return;
    if (!hostBridge || typeof hostBridge.openAgentSession !== 'function') return;
    setDispatching(true);
    setBanner({ msg: '', isErr: false, actionItem: null });
    const label = agent.label || agent.id;
    try {
      const prompt = handoffPrompt || buildTaskRunPrompt(task, activeLang);
      let res;
      try {
        res = await hostBridge.openAgentSession(agent.id, prompt, rootDirRef.current, task.uid, Boolean(handoffPrompt));
      } catch (err) {
        res = { ok: false, reason: 'error', error: err && err.message ? err.message : String(err) };
      }
      if (res && res.ok) {
        setLastAgentId(agent.id);
        writePref(initialConfig.mode, LAST_AGENT_STORAGE_KEY, agent.id);
        setBanner({
          msg: fmt(
            copy.agentSessionOpened ||
              'Opened a new {agent} session with the prompt for {code}. Review it and send.',
            { agent: label, code: task.code }
          ),
          isErr: false,
          actionItem: null,
        });
        return;
      }
      if (res?.reason === 'existing_draft' || res?.reason === 'sidebar_unavailable') {
        setBanner({
          msg: res.reason === 'existing_draft' ? copy.codexExistingDraft : copy.codexSidebarUnavailable,
          isErr: true,
          actionItem: null,
        });
        return;
      }
      const copied = !handoffPrompt && await copyText(prompt);
      setBanner({
        msg: fmt(
          copied
            ? copy.agentSessionFailedCopied ||
                'Could not open {agent}. Copied the prompt for {code} to the clipboard instead.'
            : copy.agentSessionFailed || 'Could not open {agent} for {code}.',
          { agent: label, code: task.code }
        ),
        isErr: true,
        actionItem: null,
      });
    } finally {
      setDispatching(false);
    }
  }

  async function handleCopyRunPrompt(task) {
    if (!task) return false;
    const prompt = buildTaskRunPrompt(task, activeLang);
    const ok = await copyText(prompt);
    if (ok) {
      setBanner({
        msg: fmt(
          copy.runPromptCopied ||
            'Copied execution prompt for {code}. Paste it into a conversation to run.',
          { code: task.code }
        ),
        isErr: false,
        actionItem: null,
      });
    } else {
      setBanner({
        msg: copy.copyPromptFailed || 'Failed to copy execution prompt to clipboard.',
        isErr: true,
        actionItem: null,
      });
    }
    return ok;
  }

  /**
   * 브릿지 호스트(MCP App·VS Code)에서 원격 커밋 페이지를 외부 브라우저로 연다.
   * http/snapshot 모드는 DetailPane의 기본 앵커 동작을 그대로 사용한다.
   */
  async function handleOpenCommitLink(url) {
    if (!hostBridge || typeof hostBridge.openExternalLink !== 'function' || !url) return;
    const res = await hostBridge.openExternalLink(url);
    if (res && res.ok) return;
    setBanner({
      msg: fmt(copy.openCommitFailed || 'Could not open the commit page: {url}', { url }),
      isErr: true,
      actionItem: null,
    });
  }

  async function handleOpenWorkspaceFile(filePath) {
    if (!hostBridge || !rootDir || !filePath) return;
    const res = await hostBridge.openWorkspaceFile(rootDir, filePath);
    if (res && res.ok) return;
    if (res && res.reason === 'unsupported') {
      setAuxPaneUnsupported(true);
      setBanner({
        msg:
          copy.openFileUnsupportedHint ||
          'This host surface does not support opening workspace files directly. Use Copy to copy the file path instead.',
        isErr: true,
        actionItem: null,
      });
      return;
    }
    setBanner({
      msg: fmt(
        copy.openFileFailedHint ||
          'Could not open "{path}" in the side pane. Verify the file exists or use Copy instead.',
        { path: filePath }
      ),
      isErr: true,
      actionItem: null,
    });
  }

  function openConfirmModal(mode, task, suggestedCommitSha = '') {
    if (!task || effectiveReadOnlyRef.current) return;
    setConfirmModal({
      open: true,
      mode,
      task,
      suggestedCommitSha: suggestedCommitSha || '',
      loading: false,
      errorMsg: '',
    });
  }

  async function handleConfirmAction(commitSha, reason = '') {
    if (!confirmModal.task || confirmModal.loading) return;
    const { mode, task } = confirmModal;
    setConfirmModal((prev) => ({ ...prev, loading: true, errorMsg: '' }));
    try {
      if (mode === 'delete') {
        const res = await transport.deleteTask(task.code);
        setConfirmModal({
          open: false,
          mode: 'delete',
          task: null,
          suggestedCommitSha: '',
          loading: false,
          errorMsg: '',
        });
        if (res.overview) applyOverview(res.overview);
        changeList();
        await loadList(tab, statusFilter, query, null);
        setBanner({
          msg: fmt(copy.taskDeleted, { code: task.code }),
          isErr: false,
          actionItem: null,
        });
      } else if (mode === 'archive') {
        const res = await transport.archiveTask(task.code);
        setConfirmModal({
          open: false,
          mode: 'delete',
          task: null,
          suggestedCommitSha: '',
          loading: false,
          errorMsg: '',
        });
        if (res.overview) applyOverview(res.overview);
        // 아카이브된 태스크는 일반 목록에서 빠지므로 삭제와 같이 목록 선택을 초기화한다.
        changeList();
        await loadList(tab, statusFilter, query, null);
        setBanner({
          msg: fmt(copy.taskArchivedBanner, { code: task.code }),
          isErr: false,
          actionItem: null,
        });
      } else {
        const res = await transport.completeTask(task.code, commitSha, reason);
        setConfirmModal({
          open: false,
          mode: 'delete',
          task: null,
          suggestedCommitSha: '',
          loading: false,
          errorMsg: '',
        });
        if (res.overview) applyOverview(res.overview);
        await loadList(tab, statusFilter, query, res.task ? res.task.uid : task.uid);
        setBanner({
          msg: [fmt(copy.taskCompletedBanner, { code: task.code }), saveWarningText(res)].filter(Boolean).join(' '),
          isErr: false,
          actionItem: null,
        });
      }
    } catch (err) {
      setConfirmModal((prev) => ({
        ...prev,
        loading: false,
        errorMsg: err && err.message ? err.message : String(err),
      }));
    }
  }

  async function openCommitModal(mode, task = null) {
    if (effectiveReadOnlyRef.current) return;
    await loadCommitPreview({ open: true, mode, task, withCode: null, approve: null, preview: null });
  }

  /**
   * 커밋 미리보기를 불러온다. base는 현재 창 상태이며, options의 묶을 태스크와 승인 코드로 다시 확인한다.
   * 다시 확인하지 못하면 이전 화면을 유지하고, 승인 코드는 서버가 받아들인 경우에만 남긴다.
   */
  async function loadCommitPreview(base, { withCode = null, approve = null, errorMsg = '' } = {}) {
    const seq = ++commitPreviewSeqRef.current;
    const request = (code) =>
      transport.previewTaskCommit({
        mode: base.mode,
        idOrCode: base.task ? base.task.uid || base.task.code : undefined,
        withCode: withCode || undefined,
        approve: code || undefined,
      });
    setCommitModal({ ...base, loadingPreview: true, committing: false, errorMsg });
    try {
      let accepted = approve;
      let res = await request(accepted);
      if (accepted && commitHoldState(res).unneeded) {
        accepted = null;
        res = await request(null);
      }
      if (seq !== commitPreviewSeqRef.current) return;
      setCommitModal((prev) => ({
        ...prev,
        task: prev.task && res.task ? res.task : prev.task,
        withCode,
        approve: res.canCommit ? accepted : null,
        preview: res,
        loadingPreview: false,
        // 보류 구간을 새로 표시하면 CLI 명령이 섞인 이전 오류 문구는 필요 없다.
        errorMsg: commitHoldState(res).held ? '' : errorMsg,
      }));
    } catch (err) {
      if (seq !== commitPreviewSeqRef.current) return;
      setCommitModal((prev) => ({
        ...prev,
        loadingPreview: false,
        errorMsg: errorMsg || (err && err.message ? err.message : String(err)),
      }));
    }
  }

  function resetCommitModal() {
    setCommitModal({
      open: false,
      mode: 'single',
      task: null,
      withCode: null,
      approve: null,
      preview: null,
      loadingPreview: false,
      committing: false,
      errorMsg: '',
    });
  }

  // options로 묶을 태스크와 승인 코드를 주면 현재 창의 값 대신 쓴다(함께 커밋 대기 등록과 해제).
  async function handleConfirmCommit({ customMessage, ...options } = {}) {
    if (commitModal.committing || commitModal.loadingPreview) return;
    const { mode, task, withCode, approve } = { ...commitModal, ...options };
    setCommitModal((prev) => ({ ...prev, committing: true, errorMsg: '' }));
    try {
      const res = await transport.commitTask({
        mode,
        idOrCode: task ? task.uid || task.code : undefined,
        withCode: withCode || undefined,
        approve: approve || undefined,
        customMessage,
        confirm: true,
      });
      resetCommitModal();
      if (res.overview) applyOverview(res.overview);
      await loadList(tab, statusFilter, query, null);
      const committed = Array.isArray(res.committed) ? res.committed : [];
      const first = committed[0] || {};
      const join = res.joined || res.released;
      setBanner({
        msg: join
          ? fmt(res.joined ? copy.commitJoinSaved : copy.commitJoinReleased, { code: join.code, target: join.with })
          : mode === 'all'
            ? fmt(copy.commitSuccessAll, { count: committed.length })
            : fmt(copy.commitSuccessSingle, {
                code: (first.codes || [first.code || '']).join(', '),
                sha: first.sha || '',
              }),
        isErr: false,
        actionItem: null,
      });
    } catch (err) {
      const errorMsg = err && err.message ? err.message : String(err);
      if (mode !== 'all' && err && err.body && /^COMMIT_/.test(err.body.code || '')) {
        // 승인한 뒤 내용이 바뀌었으면 현재 구간을 다시 보여 준다. 훅 실패 등은 오류와 편집한 메시지를 유지한다.
        await loadCommitPreview(commitModal, { withCode, approve, errorMsg });
        return;
      }
      if (err && err.body && Array.isArray(err.body.unrecorded)) {
        // 커밋은 이미 만들어졌으므로 다시 커밋하지 않도록 창을 닫고 복구 방법을 알린다.
        resetCommitModal();
        setBanner({ msg: errorMsg, isErr: true, actionItem: null });
      } else {
        setCommitModal((prev) => ({ ...prev, committing: false, errorMsg }));
      }
      // 일괄 커밋이 도중에 멈춰도 앞서 성공한 커밋은 남으므로 목록과 개요를 새로 고친다(창은 요약을 보여주며 유지).
      const partial = err && err.body && Array.isArray(err.body.committed) && err.body.committed.length > 0;
      if (partial) {
        try {
          const ov = await transport.loadOverview();
          if (ov) applyOverview(ov);
          await loadList(tab, statusFilter, query, null);
        } catch (_) {
          // 새로 고침 실패는 커밋 결과 표시에 영향을 주지 않는다.
        }
      }
    }
  }

  async function handleOpenCompact() {
    if (effectiveReadOnlyRef.current) return;
    setCompactModal({ open: true, loading: true, preview: null, errorMsg: '' });
    try {
      const res = await transport.runCompact({ dryRun: true });
      setCompactModal({
        open: true,
        loading: false,
        preview: res.result || {},
        errorMsg: '',
      });
    } catch (err) {
      setCompactModal({
        open: true,
        loading: false,
        preview: null,
        errorMsg: err.message,
      });
    }
  }

  async function handleConfirmCompact() {
    if (effectiveReadOnlyRef.current) return;
    setCompactModal((prev) => ({ ...prev, loading: true }));
    try {
      const res = await transport.runCompact({ dryRun: false });
      const r = res.result || {};
      setCompactModal({ open: false, loading: false, preview: null, errorMsg: '' });
      setBanner({
        msg: fmt(copy.compactDone, {
          tasks: r.archivedTasksCount || 0,
          logs: r.prunedSyncLogs || 0,
          reclaimed: fmtBytes(r.bytesReclaimed || 0),
        }),
        isErr: false,
        actionItem: null,
      });
      await refreshAll();
    } catch (err) {
      setCompactModal((prev) => ({ ...prev, loading: false, errorMsg: err.message }));
    }
  }

  async function handleSwitchWorkspace(nextRootDir) {
    if (!nextRootDir || isSameWorkspacePath(nextRootDir, rootDirRef.current)) return;
    syncEpochRef.current += 1;
    lastKnownSigRef.current = '';
    if (autoRefreshCtrlRef.current) {
      autoRefreshCtrlRef.current.resetSignature();
    }
    resetNavigation();
    rootDirRef.current = nextRootDir;
    setRootDir(nextRootDir);
    setSelectedUid(null);
    setMobileDetailOpen(false);
    setWorkspaces((prev) =>
      prev.map((w) => ({ ...w, active: isSameWorkspacePath(w.path, nextRootDir) }))
    );
    await refreshAll();
  }

  async function handleOpenWorkspace(rawPath) {
    const trimmed = String(rawPath || '').trim();
    if (!trimmed || wsPicker.loading) return;
    setWsPicker((prev) => ({ ...prev, loading: true, errorMsg: '' }));
    try {
      const res = await transport.openWorkspace(trimmed);
      resetNavigation();
      syncEpochRef.current += 1;
      lastKnownSigRef.current = '';
      if (autoRefreshCtrlRef.current) {
        autoRefreshCtrlRef.current.resetSignature();
      }
      if (res && res.activeRootDir) {
        rootDirRef.current = res.activeRootDir;
        setRootDir(res.activeRootDir);
      }
      if (res && Array.isArray(res.workspaces)) {
        setWorkspaces(res.workspaces);
      }
      if (res && res.overview) {
        applyOverview(res.overview);
      }
      setSelectedUid(null);
      setMobileDetailOpen(false);
      setWsPicker({ open: false, inputPath: '', loading: false, errorMsg: '' });
      await loadList(tab, statusFilter, query);
      const wsTitle =
        (res && res.overview && res.overview.workspaceName) ||
        (res && res.activeRootDir) ||
        trimmed;
      setBanner({
        msg: fmt(copy.workspaceOpened || 'Switched workspace to {name}.', { name: wsTitle }),
        isErr: false,
        actionItem: null,
      });
    } catch (err) {
      const errMsg = err && err.message ? err.message : String(err);
      setWsPicker((prev) => ({ ...prev, loading: false, errorMsg: errMsg }));
      setBanner({ msg: errMsg, isErr: true, actionItem: null });
    }
  }

  /**
   * 웹뷰는 파일 다운로드가 차단되므로 확장 호스트가 스냅샷을 생성해 저장 대화상자로 저장한다.
   */
  async function handleNativeExport(format) {
    if (!hostBridge || typeof hostBridge.exportFile !== 'function') return;
    const res = await hostBridge.exportFile(format, null, rootDirRef.current || undefined);
    if (res && res.ok) {
      if (res.canceled) return;
      setBanner({
        msg: fmt(copy.exportSaved || 'Saved export to {path}.', {
          path: res.path || (format === 'html' ? 'acm-snapshot.html' : 'acm-snapshot.json'),
        }),
        isErr: false,
        actionItem: null,
      });
      return;
    }
    setBanner({
      msg: fmt(copy.exportFailed || 'Export failed: {error}', {
        error: (res && (res.error || res.reason)) || 'unknown',
      }),
      isErr: true,
      actionItem: null,
    });
  }

  function handleExportJson() {
    if (hostFeatures.nativeExport) {
      handleNativeExport('json');
      return;
    }
    if (config.mode === 'http') {
      window.location.href = '/api/export?format=json';
      return;
    }
    const payload =
      config.mode === 'snapshot'
        ? config.snapshot || {}
        : { overview, tab, items };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'acm-snapshot.json';
    a.click();
  }

  function handleExportHtml() {
    if (hostFeatures.nativeExport) {
      handleNativeExport('html');
      return;
    }
    if (config.mode === 'http') {
      window.location.href = '/api/export?format=html';
    }
  }

  const handleToggleAutoRefresh = useCallback(() => {
    setAutoRefresh((prev) => {
      const next = !prev;
      autoRefreshRef.current = next;
      writePref(initialConfig.mode, AUTO_REFRESH_STORAGE_KEY, next ? '1' : '0');
      if (next && bridgeReadyRef.current && autoRefreshCtrlRef.current) {
        autoRefreshCtrlRef.current.checkNow({ reason: 'toggle' });
      }
      return next;
    });
  }, [initialConfig.mode]);

  const workspaceNotice =
    !banner.msg && isUninitializedWorkspace
      ? isPluginOrInternalDir
        ? copy.noWorkspaceHint || copy.uninitializedBanner
        : copy.uninitializedBanner
      : '';

  return (
    <div class={`viewer-shell mode-${config.mode}`}>
      {cloudOpen && (
        <CloudPanel
          key={rootDir}
          copy={copy}
          transport={transport}
          onBack={() => setCloudOpen(false)}
          onSynced={refreshAll}
          copyText={config.mode === 'vscode' && hostBridge?.copyText
            ? async (text) => (await hostBridge.copyText(text)).ok : copyText}
          unavailable={isUninitializedWorkspace}
          blocked={isUninitializedWorkspace ? (workspaceNotice || copy.uninitializedBanner) : config.readOnly
            ? (config.mode === 'vscode' ? copy.cloudUntrusted : copy.readOnlyBadge) : ''}
        />
      )}
      <div class="viewer-content" hidden={cloudOpen}>
      <TopHeader
        onOpenArchiveSettings={onOpenArchiveSettings}
        archiveOpen={archiveOpen}
        onOpenCloud={() => setCloudOpen(true)}
        config={effectiveConfig}
        copy={copy}
        overview={overview}
        rootDir={rootDir}
        workspaces={workspaces}
        tab={tab}
        query={query}
        theme={theme}
        moreOpen={moreOpen}
        autoRefresh={autoRefresh}
        autoRefreshIntervalSec={autoRefreshIntervalSec}
        viewerDefaults={viewerDefaults}
        viewerOverrides={viewerOverrides}
        onSaveOverrides={saveViewerOverrides}
        lastSyncedAt={lastSyncedAt}
        searchInputRef={searchInputRef}
        onSelectTab={(nextTab) => {
          if (nextTab === tab) return;
          changeList();
          setGroupFilter('');
          setTab(nextTab);
        }}
        onQueryChange={(val) => {
          setGroupFilter('');
          setQuery(val);
          changeList();
        }}
        onClearQuery={() => {
          setQuery('');
          changeList();
        }}
        onSwitchWorkspace={handleSwitchWorkspace}
        onOpenNewTask={() => openTaskModalWithRefresh({ editingTask: null, defaultParentUid: '' })}
        onOpenWorkspaceModal={() =>
          setWsPicker({
            open: true,
            inputPath: rootDirRef.current || '',
            loading: false,
            errorMsg: '',
          })
        }
        onToggleMore={() => setMoreOpen((v) => !v)}
        onCloseMore={() => setMoreOpen(false)}
        onRefresh={refreshAll}
        onToggleAutoRefresh={handleToggleAutoRefresh}
        onOpenCompact={handleOpenCompact}
        onExportJson={handleExportJson}
        onExportHtml={handleExportHtml}
        onToggleTheme={handleToggleTheme}
        hostFeatures={hostFeatures}
        searchOpen={searchOpen}
        onOpenSearch={() => setSearchOpen(true)}
        onCloseSearch={() => setSearchOpen(false)}
        statusFilter={statusFilter}
        sortKey={sortKey}
        taskViewMode={taskViewMode}
        patternScope={patternScope}
        searchScope={searchScope}
        groupFilter={groupFilter}
        groups={existingGroups}
        onSelectGroup={(name) => {
          setGroupFilter(name);
          changeList();
        }}
        onSelectFilter={(nextFilter) => {
          setStatusFilter(nextFilter);
          changeList();
        }}
        onSelectSortKey={handleSelectSortKey}
        onSelectTaskViewMode={handleSelectTaskViewMode}
        onSelectPatternScope={(nextScope) => {
          setPatternScope(nextScope);
          changeList();
        }}
        onSelectSearchScope={(nextScope) => {
          setSearchScope(nextScope);
          changeList();
        }}
        onClearPill={(pillId) => {
          if (pillId === 'group') setGroupFilter('');
          else if (pillId === 'status') setStatusFilter('all');
          else if (pillId === 'patternScope') setPatternScope('project');
          else if (pillId === 'searchScope') setSearchScope('project');
          else if (pillId === 'query') {
            setQuery('');
            setSearchOpen(false);
          }
          changeList();
        }}
      />

      {(banner.msg || workspaceNotice) && (
        <div
          class={`status-banner ${banner.isErr ? 'err' : ''} ${
            !banner.msg && isPluginOrInternalDir && isUninitializedWorkspace && hostFeatures.workspacePathInput
              ? 'has-ws-form'
              : ''
          }`}
          role="status"
          onMouseEnter={() => setBannerHovered(true)}
          onMouseLeave={() => setBannerHovered(false)}
        >
          <div class="status-banner-row">
            <span>{banner.msg || workspaceNotice}</span>
            {banner.msg && (
              <div class="banner-actions">
                {banner.actionItem && (
                  <button
                    type="button"
                    class="btn btn-sm"
                    onClick={() => {
                      const target = banner.actionItem;
                      setBanner({ msg: '', isErr: false, actionItem: null });
                      openTaskModalWithRefresh({ editingTask: target, defaultParentUid: '' });
                    }}
                  >
                    {copy.openEditor || copy.editTask}
                  </button>
                )}
                <button
                  type="button"
                  class="btn btn-sm btn-ghost"
                  onClick={() => setBanner({ msg: '', isErr: false, actionItem: null })}
                >
                  ×
                </button>
              </div>
            )}
          </div>
          {!banner.msg &&
            isPluginOrInternalDir &&
            isUninitializedWorkspace &&
            hostFeatures.workspacePathInput && (
              <form
                class="ws-open-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  handleOpenWorkspace(wsPicker.inputPath);
                }}
              >
                <input
                  type="text"
                  class="ws-open-input"
                  value={wsPicker.inputPath}
                  placeholder={
                    copy.openWorkspacePlaceholder || 'Enter absolute project path...'
                  }
                  disabled={wsPicker.loading}
                  onInput={(e) =>
                    setWsPicker((prev) => ({
                      ...prev,
                      inputPath: e.target.value,
                      errorMsg: '',
                    }))
                  }
                />
                <button
                  type="submit"
                  class="btn btn-sm btn-primary"
                  disabled={wsPicker.loading || !wsPicker.inputPath.trim()}
                >
                  {copy.openWorkspaceSubmit || 'Open'}
                </button>
              </form>
            )}
        </div>
      )}

      {activeSuggestion && activeSuggestionTask && !effectiveReadOnly && (
        <div class="cleanup-banner-card" role="region" aria-label={copy.cleanupCardTitle}>
          <div class="cleanup-banner-head">
            <span class="cleanup-bar-title">
              <AlertTriangle size={13} class="icon" />
              <span>{fmt(copy.cleanupBannerTitle, { count: bannerSuggestions.length })}</span>
            </span>
            {bannerSuggestions.length > 1 && (
              <div class="cleanup-banner-chips">
                {bannerSuggestions.slice(0, 6).map((sug) => (
                  <button
                    type="button"
                    key={sug.uid || sug.code}
                    class={`cleanup-chip ${sug.code === activeSuggestion.code ? 'active' : ''}`}
                    title={sug.reason}
                    onClick={() => setActiveSuggestionCode(sug.code)}
                  >
                    {sug.code}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              class="btn btn-sm btn-icon btn-ghost cleanup-banner-dismiss"
              title={copy.cleanupDismissHint || copy.cleanupDismiss || 'Dismiss'}
              aria-label={copy.cleanupDismiss || 'Dismiss'}
              onClick={handleDismissCleanupBanner}
            >
              <X size={13} class="icon" />
            </button>
          </div>
          <p class="cleanup-banner-reason">{activeSuggestion.reason}</p>
          <div class="cleanup-banner-actions">
            {activeSuggestion.reasonCode === 'duplicate_or_superseded' ? (
              <RelatedTitleButton suggestion={activeSuggestion} onSelectTask={handleSelectTaskFromDetail} copy={copy} />
            ) : activeSuggestion.deletable ? (
              <button
                type="button"
                class="btn btn-sm btn-danger-outline"
                onClick={() => openConfirmModal('delete', activeSuggestionTask)}
              >
                {copy.deleteTask}
              </button>
            ) : (
              <button
                type="button"
                class="btn btn-sm btn-warn"
                disabled={statusUpdating}
                onClick={() => handleQuickStatusChange(activeSuggestionTask, 'paused')}
              >
                {copy.pauseFirstToDelete}
              </button>
            )}
            <button
              type="button"
              class="btn btn-sm"
              onClick={() => {
                setGroupFilter('');
                setTab('tasks');
                setStatusFilter('all');
                setQuery('');
                handleSelectRecord(activeSuggestion.uid);
              }}
            >
              {activeSuggestion.code} {copy.viewTask || 'View'}
            </button>
          </div>
        </div>
      )}

      <main class={`workspace ${mobileDetailOpen && selectedItem ? 'is-detail-open' : ''}`}>
        <RecordList
          items={listItems}
          selectedUid={selectedUid}
          tab={tab}
          statusFilter={statusFilter}
          taskViewMode={taskViewMode}
          sortKey={sortKey}
          displayGroups={visibleDisplayGroups}
          listWindow={listWindow}
          onLoadMore={handleLoadMore}
          collapsedGroups={collapsedGroups}
          query={query}
          copy={copy}
          listScrollRef={listScrollRef}
          onSelect={handleSelectRecord}
          canCommitAllReady={canCommitReady}
          readyCount={readyTaskCount}
          onRequestCommitAll={() => openCommitModal('all')}
          onToggleGroup={handleToggleGroup}
        />

        <DetailPane
          item={selectedItem}
          config={effectiveConfig}
          rootDir={rootDir}
          copy={copy}
          statusUpdating={statusUpdating}
          canRunTask={
            hostFeatures.chatDispatch &&
            bridgeReady &&
            !effectiveReadOnly &&
            Boolean(hostCapabilities.message)
          }
          canCopyRunPrompt={
            !isUninitializedWorkspace &&
            (!hostFeatures.bridge ||
              (bridgeReady &&
                !effectiveReadOnly &&
                !(hostFeatures.chatDispatch && hostCapabilities.message)))
          }
          canOpenWorkspaceFile={
            hostFeatures.openFile &&
            bridgeReady &&
            Boolean(hostCapabilities.openFile) &&
            !auxPaneUnsupported
          }
          copyText={copyText}
          agentSessions={
            hostFeatures.bridge && !hostFeatures.chatDispatch && bridgeReady && !effectiveReadOnly
              ? hostCapabilities.agentSessions || []
              : []
          }
          sessionOpeners={hostCapabilities.sessionOpeners}
          lastAgentId={lastAgentId}
          onRunInAgentSession={handleRunInAgentSession}
          sessionArchive={onOpenArchiveSettings && transport.sessionArchive}
          archiveRevision={archiveRevision}
          handoffRoot={rootDir}
          loadHandoff={async task => {
            const workspace = rootDirRef.current;
            const data = await transport.loadDetail('task', task.uid, true);
            if (workspace !== rootDirRef.current || data?.taskCode !== task.code || !data.prompt) {
              throw Error(copy.handoffChanged);
            }
            return data;
          }}
          onSessionAction={handleSessionAction}
          dispatching={dispatching}
          suggestion={selectedSuggestion}
          onBack={handleBack}
          navigation={navigation}
          detailScrollRef={detailScrollRef}
          onEditTask={(t) => openTaskModalWithRefresh({ editingTask: t, defaultParentUid: '' })}
          onQuickStatusChange={handleQuickStatusChange}
          onRunTask={handleRunTask}
          onCopyRunPrompt={handleCopyRunPrompt}
          onRequestDelete={(t) => openConfirmModal('delete', t)}
          onRequestComplete={(t) => openConfirmModal('complete', t)}
          onRequestArchive={(t) => openConfirmModal('archive', t)}
          canCommitTask={canCommitReady}
          onRequestCommit={(t) => openCommitModal('single', t)}
          commitUrlTemplate={(overview && overview.git && overview.git.commitUrlTemplate) || null}
          canOpenCommitLink={
            !hostFeatures.bridge || (bridgeReady && Boolean(hostCapabilities.openLinks))
          }
          onOpenCommitLink={hostFeatures.bridge ? handleOpenCommitLink : null}
          onSelectTask={handleSelectTaskFromDetail}
          onSelectRelated={handleSelectRelated}
          groupCount={groupCount}
          onSelectGroup={(name) => {
            changeList();
            setTab('tasks');
            setQuery('');
            setSearchOpen(false);
            setStatusFilter('all');
            setGroupFilter(name.trim());
            setSelectedUid(selectedItem.uid);
            setCollapsedGroups({});
            revealSelection.current = true;
          }}
          onAddSubtask={(parentItem) =>
            openTaskModalWithRefresh({
              editingTask: null,
              defaultParentUid: parentItem ? parentItem.uid : '',
            })
          }
          onReorderSubtasks={handleReorderSubtasks}
          onOpenWorkspaceFile={handleOpenWorkspaceFile}
        />
      </main>
      </div>

      {config.mode === 'mcp-app' && (
        <footer class={`ide-sync-footer ${ideThemeSynced ? 'is-synced' : ''}`}>
          <span>{copy.ideThemeSynced}</span>
        </footer>
      )}

      <TaskModal
        open={taskModal.open}
        editingTask={taskModal.editingTask}
        defaultParentUid={taskModal.defaultParentUid}
        parentCandidates={parentCandidates}
        existingGroups={existingGroups}
        copy={copy}
        onClose={() => setTaskModal({ open: false, editingTask: null, defaultParentUid: '' })}
        onSave={handleSaveTask}
      />

      {archiveOpen && onOpenArchiveSettings && (
        <ArchiveSettings key={rootDir} copy={copy} project={rootDir || overview.rootDir}
          request={transport.sessionArchive} onClose={() => setArchiveOpen(false)}
          onChanged={() => setArchiveRevision(v => v + 1)} />
      )}

      <CompactModal
        open={compactModal.open}
        loading={compactModal.loading}
        preview={compactModal.preview}
        errorMsg={compactModal.errorMsg}
        copy={copy}
        onClose={() =>
          setCompactModal({ open: false, loading: false, preview: null, errorMsg: '' })
        }
        onConfirm={handleConfirmCompact}
      />

      <ConfirmModal
        open={confirmModal.open}
        mode={confirmModal.mode}
        task={confirmModal.task}
        suggestedCommitSha={confirmModal.suggestedCommitSha}
        loading={confirmModal.loading}
        errorMsg={confirmModal.errorMsg}
        copy={copy}
        onClose={() =>
          setConfirmModal((prev) =>
            prev.loading ? prev : { ...prev, open: false, errorMsg: '' }
          )
        }
        onConfirm={handleConfirmAction}
      />

      <CommitModal
        open={commitModal.open}
        mode={commitModal.mode}
        task={commitModal.task}
        withCode={commitModal.withCode}
        approve={commitModal.approve}
        preview={commitModal.preview}
        loadingPreview={commitModal.loadingPreview}
        committing={commitModal.committing}
        errorMsg={commitModal.errorMsg}
        copy={copy}
        onClose={() =>
          setCommitModal((prev) => (prev.committing ? prev : { ...prev, open: false, errorMsg: '' }))
        }
        onConfirm={handleConfirmCommit}
        onReview={(options) => loadCommitPreview(commitModal, options)}
        onOpenTask={(code) => openCommitModal('single', { code })}
        onFallbackComplete={(t) => {
          setCommitModal((prev) => ({ ...prev, open: false, errorMsg: '' }));
          openConfirmModal('complete', t);
        }}
      />

      {wsPicker.open && (
        <div
          class="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget && !wsPicker.loading) {
              setWsPicker((prev) => ({ ...prev, open: false, errorMsg: '' }));
            }
          }}
        >
          <form
            class="modal-card"
            onSubmit={(e) => {
              e.preventDefault();
              handleOpenWorkspace(wsPicker.inputPath);
            }}
          >
            <div class="modal-head">
              <h3>{copy.openWorkspace || 'Open Workspace'}</h3>
              <button
                type="button"
                class="btn btn-sm btn-ghost"
                disabled={wsPicker.loading}
                onClick={() => setWsPicker((prev) => ({ ...prev, open: false, errorMsg: '' }))}
              >
                ×
              </button>
            </div>
            <div class="modal-body">
              <div class="field">
                <label for="wsPathInput">{copy.workspace || 'Workspace'}</label>
                <input
                  id="wsPathInput"
                  type="text"
                  value={wsPicker.inputPath}
                  placeholder={copy.openWorkspacePlaceholder || 'Enter absolute project path...'}
                  disabled={wsPicker.loading}
                  autoFocus
                  onInput={(e) =>
                    setWsPicker((prev) => ({
                      ...prev,
                      inputPath: e.target.value,
                      errorMsg: '',
                    }))
                  }
                />
              </div>
              <div class="modal-hint">
                {copy.openWorkspaceHint ||
                  'Enter the absolute path of a project folder to inspect its ACM memory.'}
              </div>
              {wsPicker.errorMsg && (
                <div class="status-banner err" style={{ margin: 0 }}>
                  <span>{wsPicker.errorMsg}</span>
                </div>
              )}
            </div>
            <div class="modal-foot">
              <button
                type="button"
                class="btn"
                disabled={wsPicker.loading}
                onClick={() => setWsPicker((prev) => ({ ...prev, open: false, errorMsg: '' }))}
              >
                {copy.cancel}
              </button>
              <button
                type="submit"
                class="btn btn-primary"
                disabled={wsPicker.loading || !wsPicker.inputPath.trim()}
              >
                {copy.openWorkspaceSubmit || 'Open'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
