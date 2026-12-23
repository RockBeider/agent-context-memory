/**
 * viewer-src/components/TopHeader.jsx
 *
 * B+ 혼합 2줄 상단 헤더 (CSS Grid 영역 배치):
 * - 1줄: 로고 | 프로젝트 스위처(남는 폭 전체) | 우측 액션(편집기 열기, + 새 태스크, ...)
 *   넓은 화면(>= 760px)에서만 로고 옆에 앱 제목을 함께 표시한다.
 * - 2줄: 언더라인 4탭 | 깔때기 필터 | 검색
 *   좁은 화면: 검색 아이콘을 누르면 2줄이 검색 입력으로 바뀌고 탭은 잠시 숨는다(Esc·닫기로 복귀).
 *   넓은 화면: 검색창을 항상 펼쳐 둔다.
 * - 3줄(조건 적용 시에만): 상태·범위·검색어 조건 알약.
 * - VS Code 사이드바: 새 작업은 뷰 제목줄 아이콘(acm.newTask)으로 제공하고 웹뷰 버튼은 생략한다.
 *
 * 프로젝트 스위처 노출 기준: 후보 2개 이상이면 선택상자, 1개면 프로젝트명 텍스트,
 * 0개면 경로 입력을 지원하는 호스트에서 프로젝트 열기 버튼(그 외에는 숨김). 스냅샷은 텍스트.
 */

import { useEffect, useRef, useState } from 'preact/hooks';
import {
  Search,
  Plus,
  Ellipsis,
  RefreshCw,
  FolderOpen,
  Database,
  Cloud,
  Download,
  FileCode,
  Settings,
  ArrowLeft,
  X,
  Funnel,
} from 'lucide-preact';
import {
  buildFilterOptions,
  VIEWER_RANGES,
  buildWorkspaceSwitcherModel,
  fmt,
  fmtBytes,
  formatSyncTime,
  getActiveFilterPills,
  getFilterSections,
} from '../utils.js';
import { getHostFeatures } from '../transport.js';
import { FilterPopover } from './FilterPopover.jsx';
import { ActiveFilterPills } from './ActiveFilterPills.jsx';

function workspaceOptionLabel(w, copy) {
  const base = w.label || w.name || w.path;
  return w.initialized === false ? `${base} (${copy.wsNotInstalled || 'ACM not installed'})` : base;
}

function MiniAcmLogo() {
  return (
    <svg
      class="acm-mini-logo"
      width="22"
      height="22"
      viewBox="0 0 22 22"
      fill="none"
      aria-hidden="true"
    >
      <rect x="0" y="0" width="22" height="22" rx="6" fill="#0F172A" />
      <rect x="4" y="4.5" width="9" height="3" rx="1.5" fill="#60A5FA" />
      <rect x="4" y="9.5" width="9" height="3" rx="1.5" fill="#3B82F6" />
      <rect x="4" y="14.5" width="9" height="3" rx="1.5" fill="#2563EB" />
      <circle cx="16.5" cy="11" r="2.2" fill="#10B981" />
    </svg>
  );
}

export function TopHeader({
  config,
  copy,
  overview,
  rootDir,
  workspaces,
  tab,
  query,
  theme,
  moreOpen,
  viewerDefaults,
  viewerOverrides,
  onSaveOverrides,
  autoRefresh = true,
  autoRefreshIntervalSec = 15,
  lastSyncedAt = null,
  searchInputRef,
  onSelectTab,
  onQueryChange,
  onClearQuery,
  onSwitchWorkspace,
  onOpenNewTask,
  onOpenCloud,
  onOpenWorkspaceModal,
  onToggleMore,
  onCloseMore,
  onRefresh,
  onToggleAutoRefresh,
  onOpenCompact,
  onOpenArchiveSettings,
  archiveOpen,
  onExportJson,
  onExportHtml,
  onToggleTheme,
  hostFeatures = null,
  searchOpen = false,
  onOpenSearch,
  onCloseSearch,
  groupFilter = '',
  groups = [],
  onSelectGroup,
  statusFilter = 'all',
  sortKey = 'updated',
  taskViewMode = 'grouped',
  patternScope = 'project',
  searchScope = 'project',
  onSelectFilter,
  onSelectSortKey,
  onSelectTaskViewMode,
  onSelectPatternScope,
  onSelectSearchScope,
  onClearPill,
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsButton = useRef(null);
  const returningToMenu = useRef(false);
  const backButton = useRef(null);
  useEffect(() => {
    if (!moreOpen) setSettingsOpen(false);
    else if (settingsOpen) backButton.current?.focus();
    else if (returningToMenu.current) {
      returningToMenu.current = false;
      settingsButton.current?.focus();
    }
  }, [moreOpen, settingsOpen]);
  const moreWrapRef = useRef(null);
  const filterWrapRef = useRef(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const features = hostFeatures || getHostFeatures(config.mode);

  useEffect(() => {
    if (!moreOpen || archiveOpen) return undefined;
    const handleOutside = (e) => {
      if (moreWrapRef.current && !moreWrapRef.current.contains(e.target)) {
        onCloseMore();
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [moreOpen, archiveOpen, onCloseMore]);

  useEffect(() => {
    if (!filterOpen) return undefined;
    const handleOutside = (e) => {
      if (filterWrapRef.current && !filterWrapRef.current.contains(e.target)) {
        setFilterOpen(false);
      }
    };
    const handleKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setFilterOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey, true);
    };
  }, [filterOpen]);

  // 좁은 화면에서 검색을 열면 입력칸에 포커스한다(닫힌 상태에서는 입력칸이 숨겨져 있어 직접 포커스할 수 없다).
  useEffect(() => {
    if (searchOpen && searchInputRef && searchInputRef.current) {
      searchInputRef.current.focus();
    }
  }, [searchOpen, searchInputRef]);

  const filterSections = getFilterSections(tab, query);
  const allPills = getActiveFilterPills({ tab, query, statusFilter, patternScope, searchScope, copy });
  if (filterSections.includes('status') && (groups.length || groupFilter)) filterSections.splice(1, 0, 'group');
  if (groupFilter) allPills.push({ id: 'group', label: copy.groupLabel, value: groupFilter });
  const hasFilterCondition = allPills.some((p) => p.id !== 'query');
  // 검색 입력이 열려 있으면 검색어 알약은 입력칸과 중복되므로 뺀다(넓은 화면은 CSS로 숨김).
  const pills = searchOpen ? allPills.filter((p) => p.id !== 'query') : allPills;
  const onlyQueryPill = pills.length > 0 && pills.every((p) => p.id === 'query');
  const hasQuery = Boolean(String(query || '').trim());
  const filterLabel = copy.filterTitle || 'Filter';
  const searchOpenLabel = copy.searchOpen || 'Search';
  const searchCloseLabel = copy.searchClose || 'Close search';

  const counts = (overview && overview.counts) || {
    tasks: {},
    patterns: {},
    adrs: {},
    archive: 0,
  };

  const tabs = [
    {
      id: 'tasks',
      label: copy.tabTasks,
      count: counts.tasks.visible !== undefined ? counts.tasks.visible : counts.tasks.total || 0,
    },
    { id: 'patterns', label: copy.tabPatterns, count: counts.patterns.total || 0 },
    { id: 'adrs', label: copy.tabAdrs, count: counts.adrs.total || 0 },
    { id: 'archive', label: copy.tabArchive, count: counts.archive || 0 },
  ];

  const ret = (overview && overview.retention) || {};
  const isExternalDb = Boolean(overview && overview.storage && overview.storage.isExternalDb);
  const dbPathTitle = (overview && overview.storage && overview.storage.dbPath) || '';
  const storageText = overview
    ? overview.provider === 'sqlite'
      ? `sqlite (${isExternalDb ? `${copy.externalDbTag || 'external'} · ` : ''}${fmtBytes(overview.dbSizeBytes)})`
      : overview.provider
    : '-';
  const mirrorInfo = (overview && overview.mirror) || null;
  const mirrorEnabled = mirrorInfo ? mirrorInfo.enabled !== false : true;
  const mirrorWarning = Boolean(
    mirrorInfo && mirrorEnabled && mirrorInfo.exists && !mirrorInfo.healthy
  );
  const mirrorText = !mirrorInfo
    ? '-'
    : !mirrorEnabled
      ? copy.mirrorStatusDisabled || 'Disabled'
      : !mirrorInfo.exists
        ? copy.mirrorStatusNone || 'Not synced'
        : !mirrorInfo.healthy
          ? copy.mirrorStatusUnhealthy || 'Check required'
          : (mirrorInfo.historyCount || 0) > 0
            ? fmt(copy.mirrorStatusActiveHist || 'Active ({count} hist)', {
                count: mirrorInfo.historyCount,
              })
            : copy.mirrorStatusActive || 'Active';
  const mirrorTitle = mirrorInfo
    ? [mirrorInfo.projectId, mirrorInfo.mirrorDir || mirrorInfo.baseDir]
        .filter(Boolean)
        .join(' · ')
    : '';
  const globalInfo = (overview && overview.globalStore) || null;
  const globalTotal =
    globalInfo && globalInfo.patterns ? Number(globalInfo.patterns.total) || 0 : 0;
  const globalActive =
    globalInfo && globalInfo.patterns ? Number(globalInfo.patterns.active) || 0 : 0;
  const globalText =
    globalTotal > 0
      ? fmt(copy.globalPatternsCount || '{active} active', {
          active: globalActive,
          total: globalTotal,
        })
      : '0';
  const retentionText = fmt(copy.retentionLabel, {
    days: ret.doneTaskFtsDays !== undefined ? ret.doneTaskFtsDays : 90,
    limit: ret.doneTaskProjectionLimit !== undefined ? ret.doneTaskProjectionLimit : 50,
  });

  const badgeText =
    config.mode === 'snapshot'
      ? copy.snapshotBadge
      : config.hostLabel ||
        (config.mode === 'mcp-app'
          ? 'MCP App'
          : config.mode === 'vscode'
            ? 'VS Code'
            : '127.0.0.1');
  const acmVer = (overview && overview.acmVersion) || '0.8.0';
  const wsList = Array.isArray(workspaces) ? workspaces : [];
  const activeWsPath = rootDir || (overview && overview.rootDir) || '';
  const hideInternalWsName =
    wsList.length === 0 && Boolean(overview && overview.isPluginOrInternalDir);
  const wsModel = buildWorkspaceSwitcherModel(
    config.mode === 'snapshot' ? [] : wsList,
    activeWsPath
  );
  const wsName = hideInternalWsName
    ? ''
    : (overview && overview.workspaceName) ||
      (wsModel.activeEntry && wsModel.activeEntry.name) ||
      '';
  const wsNotInstalled = Boolean(
    (wsModel.activeEntry && wsModel.activeEntry.initialized === false) ||
      (overview && overview.initialized === false && !hideInternalWsName && wsName)
  );
  const wsGroupLabels = {
    ide: copy.wsGroupIde || 'Open Folders',
    recent: copy.wsGroupRecent || 'Recent Projects',
  };
  function openCloud() {
    onCloseMore();
    onOpenCloud();
  }
  const syncTimeText = formatSyncTime(lastSyncedAt || (overview && overview.generatedAt));
  const isKo =
    copy.refresh === '새로고침' ||
    (overview && overview.initialized && overview.language === 'ko') ||
    (!copy.refresh && config && config.lang === 'ko');
  const lastUpdatedLabel =
    copy.lastSyncedLabel &&
    copy.lastSyncedLabel !== '동기화' &&
    copy.lastSyncedLabel !== 'Synced'
      ? copy.lastSyncedLabel
      : isKo
        ? '최종 갱신'
        : 'Last Updated';
  const autoRefreshLabel = copy.autoRefresh || (isKo ? '자동 갱신' : 'Auto-Refresh');
  const autoRefreshIntervalTpl =
    copy.autoRefreshInterval &&
    copy.autoRefreshInterval !== '{sec}초' &&
    copy.autoRefreshInterval !== '{sec}s'
      ? copy.autoRefreshInterval
      : isKo
        ? '{sec}초마다 갱신'
        : 'every {sec}s';
  const autoRefreshIntervalText = fmt(autoRefreshIntervalTpl, {
    sec: autoRefreshIntervalSec,
  });
  const metaAutoRefreshText = syncTimeText
    ? `${syncTimeText} (${autoRefreshIntervalText})`
    : autoRefreshIntervalText;
  const autoRefreshTurnOnLabel =
    copy.autoRefreshTurnOn || (isKo ? '자동 갱신 켜기' : 'Turn on Auto-Refresh');
  const autoRefreshTurnOffLabel =
    copy.autoRefreshTurnOff || (isKo ? '자동 갱신 끄기' : 'Turn off Auto-Refresh');
  const refreshSwitch = config.mode !== 'snapshot' && onToggleAutoRefresh && (
    <button
      type="button"
      id="autoRefreshToggleBtn"
      role="switch"
      aria-checked={Boolean(autoRefresh)}
      aria-label={autoRefresh ? autoRefreshTurnOffLabel : autoRefreshTurnOnLabel}
      title={autoRefresh ? autoRefreshTurnOffLabel : autoRefreshTurnOnLabel}
      class={`menu-toggle-btn ${autoRefresh ? 'is-on' : 'is-off'}`}
      onClick={onToggleAutoRefresh}
    >
      <span class="menu-toggle-label">{autoRefreshLabel}</span>
      <span class="toggle-track" aria-hidden="true">
        <span class="toggle-thumb" />
      </span>
    </button>
  );
  const newTaskLabel = String(copy.newTask || 'New Task').replace(/^\+\s*/, '');
  // VS Code 사이드바는 뷰 제목줄의 새 작업(+) 아이콘(acm.newTask)이 같은 역할을 하므로 웹뷰 버튼을 생략한다.
  const hideNewTaskButton = config.mode === 'vscode' && config.surface !== 'editor';

  return (
    <header class="top-header">
      <div class="header-area-brand">
        <div class="brand-mark" title={`${badgeText} · v${acmVer}`}>
          <MiniAcmLogo />
          <span class="brand-title-wide">{copy.appTitle}</span>
        </div>
      </div>

      <div class="header-area-ws" id="workspaceSwitcher" data-ws-mode={wsModel.mode}>
        {wsModel.mode === 'select' ? (
          <select
            class={`ws-select ${wsNotInstalled ? 'is-not-installed' : ''}`}
            aria-label={copy.switchWorkspace || 'Workspace'}
            title={wsModel.value}
            value={wsModel.value}
            onChange={(e) => onSwitchWorkspace && onSwitchWorkspace(e.target.value)}
          >
            {wsModel.groups.map((grp) =>
              grp.id === 'all' ? (
                grp.options.map((w) => (
                  <option key={w.path} value={w.path} title={w.path}>
                    {workspaceOptionLabel(w, copy)}
                  </option>
                ))
              ) : (
                <optgroup key={grp.id} label={wsGroupLabels[grp.id]}>
                  {grp.options.map((w) => (
                    <option key={w.path} value={w.path} title={w.path}>
                      {workspaceOptionLabel(w, copy)}
                    </option>
                  ))}
                </optgroup>
              )
            )}
          </select>
        ) : wsName ? (
          <span class="ws-text" title={activeWsPath || wsName}>
            {wsName}
            {wsNotInstalled && (
              <span class="ws-not-installed"> ({copy.wsNotInstalled || 'ACM not installed'})</span>
            )}
          </span>
        ) : (
          features.workspacePathInput &&
          onOpenWorkspaceModal && (
            <button
              type="button"
              class="btn btn-sm btn-ghost ws-open-btn"
              onClick={onOpenWorkspaceModal}
            >
              <FolderOpen size={13} class="icon" />
              <span>{copy.openWorkspace || 'Open Workspace'}</span>
            </button>
          )
        )}
      </div>

      <div class="header-area-actions" ref={moreWrapRef}>
        {!config.readOnly && !hideNewTaskButton && (
          <button
            type="button"
            id="newTaskBtn"
            class="btn btn-sm btn-primary new-task-btn"
            onClick={onOpenNewTask}
            title={newTaskLabel}
            aria-label={newTaskLabel}
          >
            <Plus size={14} class="icon" />
            <span class="new-task-label-wide">{newTaskLabel}</span>
          </button>
        )}

        <button
          type="button"
          id="moreMenuBtn"
          class="btn btn-sm btn-icon"
          aria-expanded={moreOpen}
          aria-label={copy.moreActions || 'More'}
          title={copy.moreActions || 'More'}
          onClick={onToggleMore}
        >
          <Ellipsis size={15} class="icon" />
        </button>

        {moreOpen && settingsOpen && (
          <div class="more-popover viewer-settings" role="dialog" aria-label={copy.viewerSettings}>
            <button class="menu-item" type="button" ref={backButton} aria-label={copy.settingsBack}
              onClick={() => { returningToMenu.current = true; setSettingsOpen(false); }}>
              <ArrowLeft size={15} /><strong>{copy.viewerSettings}</strong>
            </button>
            <small>{features.prefStore === 'none' ? copy.settingsSession : copy.settingsLocal}</small>
            {refreshSwitch}
            <SettingsFields {...{ copy, viewerDefaults, viewerOverrides, onSaveOverrides,
              sortKey, taskViewMode, onSelectSortKey, onSelectTaskViewMode, theme, onToggleTheme }}
              mode={config.mode} showTheme={features.themeToggle} />
            {onOpenArchiveSettings && (
              <button type="button" class="menu-item archive-settings-link" onClick={onOpenArchiveSettings}>
                <Database size={14} class="icon" />
                <span>{copy.archivePane.settings}</span>
              </button>
            )}
          </div>
        )}

        {moreOpen && !settingsOpen && (
          <div class="more-popover" role="menu">
            <div class="popover-meta">
              <div class="popover-meta-row">
                <span>{copy.versionLabel || 'Version'}</span>
                <span class="popover-meta-val">v{acmVer}</span>
              </div>
              {wsName && (
                <div class="popover-meta-row">
                  <span>{copy.workspace || 'Workspace'}</span>
                  <span class="popover-meta-val" title={activeWsPath}>
                    {wsName}
                  </span>
                </div>
              )}
              <div class="popover-meta-row">
                <span>{copy.storageLabel || 'Storage'}</span>
                <span class="popover-meta-val" title={dbPathTitle || undefined}>{storageText}</span>
              </div>
              <div class="popover-meta-row" id="metaMirrorRow">
                <span>{copy.mirrorLabel || 'Mirror'}</span>
                <span
                  class={`popover-meta-val ${mirrorWarning ? 'is-warn' : ''}`}
                  title={mirrorTitle || undefined}
                >
                  {mirrorText}
                </span>
              </div>
              <div class="popover-meta-row" id="metaGlobalRow">
                <span>{copy.globalPatternsLabel || 'Global'}</span>
                <span
                  class="popover-meta-val"
                  title={(globalInfo && globalInfo.path) || undefined}
                >
                  {globalText}
                </span>
              </div>
              {config.mode !== 'snapshot' && (
                <button type="button" class="popover-meta-row cloud-meta" onClick={openCloud}>
                  <span>{copy.cloudShort}</span>
                  <span class="popover-meta-val">{overview?.online?.provider || copy.cloudUnset}</span>
                </button>
              )}
              <div class="popover-meta-row">
                <span>{copy.retentionTitle || 'Retention'}</span>
                <span class="popover-meta-val">{retentionText}</span>
              </div>
              <div class="popover-meta-row">
                <span>Host</span>
                <span class="popover-meta-val">{badgeText}</span>
              </div>
              {config.mode !== 'snapshot' && (
                <div class="popover-meta-row" id="metaAutoRefreshRow">
                  <span>{lastUpdatedLabel}</span>
                  <span class="popover-meta-val">{metaAutoRefreshText}</span>
                </div>
              )}
            </div>

            <button type="button" class="menu-item" id="viewerSettingsBtn" ref={settingsButton}
              onClick={() => setSettingsOpen(true)}>
              <Settings size={14} class="icon" />
              <span>{copy.viewerSettings}</span>
            </button>

            {config.mode !== 'snapshot' && (
              <button
                type="button"
                class="menu-item"
                onClick={openCloud}
              >
                <Cloud size={14} class="icon" />
                <span class="menu-item-label">{copy.cloudSync || 'Cloud Sync'}</span>
              </button>
            )}

            {features.workspacePathInput && onOpenWorkspaceModal && (
              <button
                type="button"
                class="menu-item"
                onClick={() => {
                  onCloseMore();
                  onOpenWorkspaceModal();
                }}
              >
                <FolderOpen size={14} class="icon" />
                <span>{copy.openWorkspace || 'Open Workspace'}</span>
              </button>
            )}

            {config.mode !== 'snapshot' && (
              <div class="menu-item-row">
                <button
                  type="button"
                  id="refreshBtn"
                  class="menu-item menu-item-inline"
                  onClick={() => {
                    onCloseMore();
                    onRefresh();
                  }}
                >
                  <RefreshCw size={14} class="icon" />
                  <span>{copy.refresh}</span>
                </button>
                {refreshSwitch}
              </div>
            )}

            {!config.readOnly && (
              <button
                type="button"
                class="menu-item"
                onClick={() => {
                  onCloseMore();
                  onOpenCompact();
                }}
              >
                <Database size={14} class="icon" />
                <span>{copy.compact}</span>
              </button>
            )}

            <button
              type="button"
              class="menu-item"
              onClick={() => {
                onCloseMore();
                onExportJson();
              }}
            >
              <Download size={14} class="icon" />
              <span>{copy.exportJson}</span>
            </button>

            {features.exportHtml && (
              <button
                type="button"
                class="menu-item"
                onClick={() => {
                  onCloseMore();
                  onExportHtml();
                }}
              >
                <FileCode size={14} class="icon" />
                <span>{copy.exportHtml}</span>
              </button>
            )}

          </div>
        )}
      </div>

      <div class={`header-area-nav ${searchOpen ? 'is-search-open' : ''}`}>
        <div class="header-area-tabs">
          <nav class="tab-list" role="tablist" aria-label={copy.appTitle}>
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                class={`tab-btn ${tab === t.id ? 'active' : ''}`}
                onClick={() => onSelectTab(t.id)}
              >
                <span>{t.label}</span>
                <span class="tab-count">{t.count}</span>
              </button>
            ))}
          </nav>
        </div>

        <div class="header-nav-tools">
          <div class="filter-wrap" ref={filterWrapRef}>
            <button
              type="button"
              id="filterBtn"
              class={`btn btn-sm btn-icon nav-tool-btn ${hasFilterCondition ? 'has-indicator' : ''} ${
                filterOpen ? 'is-open' : ''
              }`}
              aria-label={filterLabel}
              title={filterLabel}
              aria-expanded={filterOpen}
              aria-haspopup="dialog"
              disabled={filterSections.length === 0}
              onClick={() => setFilterOpen((v) => !v)}
            >
              <Funnel size={13} class="icon" />
            </button>
            {filterOpen && filterSections.length > 0 && (
              <FilterPopover
                sections={filterSections}
                groups={groups}
                copy={copy}
                mode={config.mode}
                values={{
                  group: groupFilter,
                  status: statusFilter,
                  patternScope,
                  searchScope,
                  sort: sortKey,
                  viewMode: taskViewMode,
                }}
                handlers={{
                  group: onSelectGroup,
                  status: onSelectFilter,
                  patternScope: onSelectPatternScope,
                  searchScope: onSelectSearchScope,
                  sort: onSelectSortKey,
                  viewMode: onSelectTaskViewMode,
                }}
              />
            )}
          </div>

          <button
            type="button"
            id="searchToggleBtn"
            class={`btn btn-sm btn-icon nav-tool-btn search-toggle-btn ${
              hasQuery && !searchOpen ? 'has-indicator' : ''
            }`}
            aria-label={searchOpen ? searchCloseLabel : searchOpenLabel}
            title={searchOpen ? `${searchCloseLabel} (Esc)` : `${searchOpenLabel} (/)`}
            aria-expanded={searchOpen}
            onClick={searchOpen ? onCloseSearch : onOpenSearch}
          >
            {searchOpen ? <X size={14} class="icon" /> : <Search size={13} class="icon" />}
          </button>

          <div class="header-area-search">
            <div class="search-box">
              <Search size={14} class="search-icon icon" />
              <input
                ref={searchInputRef}
                id="searchInput"
                class="search-input"
                type="search"
                value={query}
                placeholder={copy.searchPlaceholder}
                onInput={(e) => onQueryChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && searchOpen) {
                    e.preventDefault();
                    e.stopPropagation();
                    e.currentTarget.blur();
                    onCloseSearch && onCloseSearch();
                  }
                }}
              />
              {query ? (
                <button
                  type="button"
                  class="search-clear"
                  aria-label={copy.clearSearch || 'Clear'}
                  onClick={onClearQuery}
                >
                  <X size={13} class="icon" />
                </button>
              ) : (
                <span class="search-kbd">/</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {pills.length > 0 && (
        <div class={`header-area-pills ${onlyQueryPill ? 'is-only-query' : ''}`}>
          <ActiveFilterPills pills={pills} copy={copy} onClearPill={onClearPill} />
        </div>
      )}
    </header>
  );
}

function SettingsFields({
  copy, mode, viewerDefaults, viewerOverrides, onSaveOverrides,
  sortKey, taskViewMode, onSelectSortKey, onSelectTaskViewMode, showTheme, theme, onToggleTheme,
}) {
  const options = buildFilterOptions(copy, mode);
  const [draft, setDraft] = useState(viewerOverrides);
  const keys = Object.keys(VIEWER_RANGES).filter(key => mode !== 'snapshot' || key !== 'autoRefreshIntervalSec');
  const dirty = keys.some(key => String(draft[key] ?? '') !== String(viewerOverrides[key] ?? ''));
  function apply(event) {
    event.preventDefault();
    const next = { ...viewerOverrides };
    for (const key of keys) {
      if (draft[key]) next[key] = Number(draft[key]);
      else delete next[key];
    }
    setDraft(next);
    onSaveOverrides(next);
  }
  function reset() {
    const next = { ...viewerOverrides };
    for (const key of keys) delete next[key];
    setDraft(next);
    onSaveOverrides(next);
  }
  return (
    <>
      <label>{copy.viewModeLabel}
        <select value={taskViewMode} onChange={e => onSelectTaskViewMode(e.currentTarget.value)}>
          {options.viewMode.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      </label>
      <label>{copy.sortLabel}
        <select value={sortKey} onChange={e => onSelectSortKey(e.currentTarget.value)}>
          {options.sort.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      </label>
      {showTheme && (
        <label>{copy.theme}
          <select value={theme} onChange={onToggleTheme}>
            <option value="light">{copy.settingsLight}</option>
            <option value="dark">{copy.settingsDark}</option>
          </select>
        </label>
      )}
      <form onSubmit={apply}>
        <small>{copy.settingsNumbers}</small>
        {keys.map(key => {
          const [min, max] = VIEWER_RANGES[key];
          return (
            <label key={key}>
              <span>{copy[key]} <small>({min}–{max})</small></span>
              <input type="number" name={key} min={min} max={max}
                placeholder={String(viewerDefaults[key])} value={draft[key] ?? ''}
                onInput={e => setDraft({ ...draft, [key]: e.currentTarget.value })} />
            </label>
          );
        })}
        <div class="settings-actions">
          <button type="button" class="btn btn-sm" onClick={reset}>{copy.settingsDefaults}</button>
          <button type="submit" class="btn btn-sm btn-primary" disabled={!dirty}>{copy.settingsApply}</button>
        </div>
      </form>
    </>
  );
}
