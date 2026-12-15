/**
 * viewer-src/components/TopHeader.jsx
 *
 * 반응형 2/3단 상단 헤더 (CSS Grid 영역 배치):
 * - Wide (>= 760px):
 *   1행: 브랜드(미니 로고 + ACM Local Viewer) | 워크스페이스 | 우측 액션(+ 새 태스크, ...)
 *   2행: 언더라인 4탭 | 전체 검색창
 * - Compact (< 760px, IDE 사이드 패널):
 *   1행: 브랜드(미니 로고 + ACM Memory) | 워크스페이스(고정) | 우측 액션(+ 아이콘, ...)
 *   2행: 전체 검색창
 *   3행: 언더라인 4탭
 * - VS Code 사이드바: 새 작업은 뷰 제목줄 아이콘(acm.newTask)으로 제공하고 웹뷰 버튼은 생략한다.
 */

import { useEffect, useRef } from 'preact/hooks';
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
  Sun,
  Moon,
  X,
  ExternalLink,
} from 'lucide-preact';
import { fmt, fmtBytes, formatSyncTime } from '../utils.js';
import { getHostFeatures } from '../transport.js';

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
  autoRefresh = true,
  autoRefreshIntervalSec = 15,
  lastSyncedAt = null,
  searchInputRef,
  onSelectTab,
  onQueryChange,
  onClearQuery,
  onSwitchWorkspace,
  onOpenNewTask,
  onOpenWorkspaceModal,
  onToggleMore,
  onCloseMore,
  onRefresh,
  onToggleAutoRefresh,
  onOpenCompact,
  onExportJson,
  onExportHtml,
  onToggleTheme,
  hostFeatures = null,
  onOpenInEditor = null,
}) {
  const moreWrapRef = useRef(null);
  const features = hostFeatures || getHostFeatures(config.mode);

  useEffect(() => {
    if (!moreOpen) return undefined;
    const handleOutside = (e) => {
      if (moreWrapRef.current && !moreWrapRef.current.contains(e.target)) {
        onCloseMore();
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [moreOpen, onCloseMore]);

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
  const wsName = hideInternalWsName
    ? ''
    : (overview && overview.workspaceName) ||
      (wsList.find((w) => w.active) && wsList.find((w) => w.active).name) ||
      '';
  const cloudSoonLabel = copy.cloudComingSoonShort || 'Soon';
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
  const newTaskLabel = String(copy.newTask || 'New Task').replace(/^\+\s*/, '');
  // VS Code 사이드바는 뷰 제목줄의 새 작업(+) 아이콘(acm.newTask)이 같은 역할을 하므로 웹뷰 버튼을 생략한다.
  const hideNewTaskButton = config.mode === 'vscode' && config.surface !== 'editor';

  return (
    <header class="top-header">
      <div class="header-area-brand">
        <div class="brand-mark" title={`${badgeText} · v${acmVer}`}>
          <MiniAcmLogo />
          <span class="brand-title-wide">{copy.appTitle}</span>
          <span class="brand-title-compact">{copy.appTitleCompact || 'ACM Memory'}</span>
        </div>
      </div>

      <div class="header-area-ws">
        {(wsList.length > 1 || wsName) && (
          <span class="meta-sep" aria-hidden="true">/</span>
        )}
        {wsList.length > 1 ? (
          <select
            class="ws-select"
            aria-label={copy.switchWorkspace || 'Workspace'}
            title={activeWsPath}
            value={activeWsPath}
            onChange={(e) => onSwitchWorkspace && onSwitchWorkspace(e.target.value)}
          >
            {wsList.map((w) => (
              <option key={w.path} value={w.path}>
                {w.label || w.name}
                {w.initialized ? '' : ' *'}
              </option>
            ))}
          </select>
        ) : (
          wsName && (
            <span class="ws-text" title={activeWsPath || wsName}>
              {wsName}
            </span>
          )
        )}
      </div>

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

        {onOpenInEditor && (
          <button
            type="button"
            id="openInEditorBtn"
            class="btn btn-sm btn-icon"
            aria-label={copy.openInEditor || 'Open in Editor'}
            title={copy.openInEditor || 'Open in Editor'}
            onClick={onOpenInEditor}
          >
            <ExternalLink size={14} class="icon" />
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

        {moreOpen && (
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
              <div class="popover-meta-row">
                <span>{copy.cloudProvider || 'Cloud'}</span>
                <span class="popover-meta-val">{cloudSoonLabel}</span>
              </div>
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

            {config.mode !== 'snapshot' && (
              <button
                type="button"
                class="menu-item menu-item-disabled"
                disabled
                aria-disabled="true"
                title={copy.cloudComingSoon}
              >
                <Cloud size={14} class="icon" />
                <span class="menu-item-label">{copy.cloudSync || 'Cloud Sync'}</span>
                <span class="soon-badge">{cloudSoonLabel}</span>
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
                {onToggleAutoRefresh && (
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
                )}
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

            {features.themeToggle && <div class="menu-divider" />}

            {features.themeToggle && (
              <button
                type="button"
                class="menu-item"
                onClick={() => {
                  onCloseMore();
                  onToggleTheme();
                }}
              >
                {theme === 'dark' ? (
                  <Sun size={14} class="icon" />
                ) : (
                  <Moon size={14} class="icon" />
                )}
                <span>
                  {theme === 'dark'
                    ? copy.modeThemeLight || copy.theme
                    : copy.modeThemeDark || copy.theme}
                </span>
              </button>
            )}
          </div>
        )}
      </div>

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
    </header>
  );
}
