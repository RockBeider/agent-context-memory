/**
 * viewer-src/components/RecordList.jsx
 *
 * 좌측 리스트 패널:
 * - Tasks 탭 전용 상태 필터 칩(All/Active/Ready/Unpushed/Done) 및 그룹/목록 보기 전환 토글
 * - Tasks/Patterns 탭 정렬 기준 선택(최종 변경 일시/생성 일시)
 * - 부모-서브태스크 1단계 아코디언 트리 및 groupName 보조 그룹 표시
 * - 분리형 3줄 스캔 카드(1줄 코드+상태, 2줄 제목, 3줄 그룹·타겟·담당자 요약 + 정렬 기준 일시)
 * - 하단 건수 및 단축키 푸터
 */

import {
  ArrowDownUp,
  ChevronDown,
  ChevronRight,
  FolderTree,
  GitCommitHorizontal,
  Layers,
  List,
} from 'lucide-preact';
import {
  buildTaskDisplayGroups,
  fmt,
  formatCardDateTime,
  getRecordTimeValue,
  getStatusTone,
  getTaskViewStatus,
  isGroupCollapsed,
} from '../utils.js';

function SortSelect({ sortKey, copy, onChange }) {
  const label = copy.sortLabel || 'Sort';
  return (
    <label class="sort-select-wrap" title={label}>
      <ArrowDownUp size={11} class="icon" aria-hidden="true" />
      <select
        class="sort-select"
        aria-label={label}
        value={sortKey}
        onChange={(e) => onChange && onChange(e.currentTarget.value)}
      >
        <option value="updated">{copy.sortUpdated || 'Last Changed'}</option>
        <option value="created">{copy.sortCreated || 'Created'}</option>
      </select>
    </label>
  );
}

function formatRecordCardMeta(item, copy, { hideGroupName = false } = {}) {
  if (!item) return '';
  if (item.kind !== 'task') {
    return item.meta || '';
  }

  const targets = Array.isArray(item.targets) ? item.targets : [];
  let targetSummary = '';
  if (targets.length === 1) {
    targetSummary = copy.targetCountSingle || '1 target';
  } else if (targets.length > 1) {
    targetSummary = fmt(copy.targetsCount || '{count} targets', { count: targets.length });
  } else if (item.status === 'todo') {
    targetSummary = copy.notStartedMeta || 'not started';
  }

  const parts = [hideGroupName ? '' : item.groupName, targetSummary, item.owner]
    .map((v) => String(v || '').trim())
    .filter(Boolean);

  if (parts.length > 0) {
    return parts.join(' · ');
  }
  return item.meta || '';
}

function RecordRow({
  item,
  isSelected,
  copy,
  onSelect,
  isSubtask = false,
  subtaskIndex = 0,
  treeSummary = null,
  collapsed = false,
  onToggleCollapse = null,
  showParentBadge = false,
  hideGroupName = false,
  timeKey = null,
}) {
  const tone = getStatusTone(item.kind === 'task' ? getTaskViewStatus(item) : item.status);
  const metaText = formatRecordCardMeta(item, copy, { hideGroupName });
  const cardTime = timeKey ? formatCardDateTime(getRecordTimeValue(item, timeKey)) : null;
  const cardTimeLabel =
    timeKey === 'created' ? copy.sortCreated || 'Created' : copy.sortUpdated || 'Last Changed';
  const pct =
    treeSummary && treeSummary.total > 0
      ? Math.round((treeSummary.done / treeSummary.total) * 100)
      : 0;

  return (
    <div
      class={`record-card tone-${tone} ${isSelected ? 'selected' : ''} ${
        isSubtask ? 'subtask-card' : ''
      } ${treeSummary ? 'parent-card' : ''} ${item.isGroupContext ? 'is-group-context' : ''}`}
      data-uid={item.uid}
      role="option"
      aria-selected={isSelected}
      tabIndex={0}
      onClick={() => onSelect(item.uid)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(item.uid);
        }
      }}
    >
      <div class="record-line-1">
        <div class="record-line-1-left">
          {treeSummary && (
            <button
              type="button"
              class="tree-toggle-btn"
              aria-label={collapsed ? copy.expandGroup || 'Expand' : copy.collapseGroup || 'Collapse'}
              aria-expanded={!collapsed}
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse && onToggleCollapse();
              }}
            >
              {collapsed ? <ChevronRight size={13} class="icon" /> : <ChevronDown size={13} class="icon" />}
            </button>
          )}
          {isSubtask && subtaskIndex > 0 && (
            <span class="subtask-index-pill">#{subtaskIndex}</span>
          )}
          <span class="code-chip">{item.code}</span>
          {showParentBadge && item.parentCode && (
            <span
              class="parent-code-pill"
              title={item.parentTitle ? `${item.parentCode} · ${item.parentTitle}` : item.parentCode}
            >
              ↑ {item.parentCode}
            </span>
          )}
          {item.source === 'global' && (
            <span class="source-pill source-global">{copy.sourceGlobalBadge || 'Global'}</span>
          )}
          {item.source === 'mirror' && (
            <span
              class="source-pill source-mirror"
              title={item.projectPath || item.projectId || ''}
            >
              {item.projectName || item.projectId || copy.sourceMirrorBadge || 'Mirror'}
            </span>
          )}
        </div>
        <div class="record-line-1-right">
          {treeSummary && (
            <span
              class={`progress-badge ${treeSummary.allDone ? 'is-complete' : ''}`}
              title={fmt(copy.subtasksProgressTitle || '{done} of {total} subtasks done', {
                done: treeSummary.done,
                total: treeSummary.total,
              })}
            >
              {treeSummary.done}/{treeSummary.total}
            </span>
          )}
          <span class={`status-pill tone-${tone}`}>
            <span class={`status-dot tone-${tone}`} />
            <span>{item.statusLabel || item.status}</span>
          </span>
        </div>
      </div>
      <div class="record-title">{item.title}</div>
      {(metaText || (cardTime && cardTime.short)) && (
        <div class="record-meta-row">
          <div class="record-meta">{metaText}</div>
          {cardTime && cardTime.short && (
            <time
              class="record-time"
              dateTime={getRecordTimeValue(item, timeKey)}
              title={`${cardTimeLabel}: ${cardTime.full}`}
            >
              {cardTime.short}
            </time>
          )}
        </div>
      )}
      {treeSummary && treeSummary.total > 0 && (
        <div class="progress-track" aria-hidden="true">
          <div
            class={`progress-fill ${treeSummary.allDone ? 'is-complete' : ''}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
    </div>
  );
}

export function RecordList({
  items,
  selectedUid,
  tab,
  statusFilter,
  taskViewMode = 'grouped',
  sortKey = 'updated',
  displayGroups = null,
  collapsedGroups = {},
  patternScope = 'project',
  searchScope = 'project',
  mode = 'http',
  query,
  copy,
  listScrollRef,
  onSelect,
  onSelectFilter,
  onSelectTaskViewMode,
  onSelectSortKey,
  onToggleGroup,
  onSelectPatternScope,
  onSelectSearchScope,
  canCommitAllReady = false,
  readyCount = 0,
  onRequestCommitAll = null,
}) {
  const hasQuery = Boolean(String(query || '').trim());
  const showFilters = tab === 'tasks' && !hasQuery;
  const showPatternScopeFilters = tab === 'patterns' && !hasQuery;
  const showSearchScopeFilters = hasQuery && tab !== 'archive';
  // Tasks/Patterns 카드에는 현재 정렬 기준의 일시를 함께 표시한다.
  const cardTimeKey = tab === 'tasks' || tab === 'patterns' ? sortKey : null;

  const groups = showFilters
    ? displayGroups ||
      buildTaskDisplayGroups(items, { viewMode: taskViewMode, statusFilter, copy, sortKey })
    : null;

  const filters = [
    { id: 'all', label: copy.filterAll },
    { id: 'active', label: copy.filterActive },
    { id: 'ready', label: copy.filterReady },
    { id: 'unpushed', label: copy.filterUnpushed || 'Committed' },
    { id: 'done', label: copy.filterDone },
  ];
  const patternScopeOptions = [
    { id: 'project', label: copy.scopeProject || 'Project' },
    { id: 'all', label: copy.scopeProjectGlobal || '+ Global' },
    { id: 'global', label: copy.scopeGlobal || 'Global' },
    ...(mode !== 'snapshot'
      ? [{ id: 'all_projects', label: copy.scopeAllProjects || 'All Projects' }]
      : []),
  ];
  const searchScopeOptions = [
    { id: 'project', label: copy.scopeThisProject || 'This Project' },
    { id: 'all', label: copy.scopeProjectGlobal || '+ Global' },
    ...(mode !== 'snapshot'
      ? [{ id: 'all_projects', label: copy.scopeAllProjects || 'All Projects' }]
      : []),
  ];

  const footerText = [
    fmt(copy.itemsShown, { count: items.length }),
    copy.keyboardHint || '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <section class="list-pane" aria-label="Record List">
      {showFilters && (
        <div class="list-filter-bar" role="group" aria-label="Status Filter">
          <div class="filter-chips-left">
            {filters.map((f) => (
              <button
                key={f.id}
                type="button"
                class={`filter-chip ${statusFilter === f.id ? 'active' : ''}`}
                onClick={() => onSelectFilter && onSelectFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div class="list-filter-right">
            <SortSelect sortKey={sortKey} copy={copy} onChange={onSelectSortKey} />
            <div class="view-mode-toggle" role="group" aria-label={copy.viewModeLabel || 'View Mode'}>
              <button
                type="button"
                class={`view-mode-btn ${taskViewMode === 'grouped' ? 'active' : ''}`}
                title={copy.viewModeGrouped || 'Grouped'}
                onClick={() => onSelectTaskViewMode && onSelectTaskViewMode('grouped')}
              >
                <Layers size={11} class="icon" />
                <span>{copy.viewModeGrouped || 'Grouped'}</span>
              </button>
              <button
                type="button"
                class={`view-mode-btn ${taskViewMode === 'flat' ? 'active' : ''}`}
                title={copy.viewModeFlat || 'Flat'}
                onClick={() => onSelectTaskViewMode && onSelectTaskViewMode('flat')}
              >
                <List size={11} class="icon" />
                <span>{copy.viewModeFlat || 'Flat'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {showFilters && canCommitAllReady && readyCount > 0 && onRequestCommitAll && (
        <div class="ready-commit-bar">
          <button type="button" class="btn btn-sm btn-primary" onClick={onRequestCommitAll}>
            <GitCommitHorizontal size={12} class="icon" />
            <span>{fmt(copy.commitAllReady || 'Commit All Ready ({count})', { count: readyCount })}</span>
          </button>
        </div>
      )}
      {showPatternScopeFilters && (
        <div class="list-filter-bar" role="group" aria-label="Pattern Scope">
          <div class="filter-chips-left">
            {patternScopeOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                class={`filter-chip ${patternScope === opt.id ? 'active' : ''}`}
                onClick={() => onSelectPatternScope && onSelectPatternScope(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div class="list-filter-right">
            <SortSelect sortKey={sortKey} copy={copy} onChange={onSelectSortKey} />
          </div>
        </div>
      )}

      {showSearchScopeFilters && (
        <div class="list-filter-bar" role="group" aria-label="Search Scope">
          {searchScopeOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              class={`filter-chip ${searchScope === opt.id ? 'active' : ''}`}
              onClick={() => onSelectSearchScope && onSelectSearchScope(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}

      <div class="list-scroll" ref={listScrollRef} role="listbox">
        {items.length === 0 ? (
          <div class="empty-state">{copy.noItems}</div>
        ) : groups ? (
          groups.map((grp) => (
            <div key={grp.status} class="list-group">
              <div class="group-header">
                <span>{grp.label}</span>
                <span>{grp.items.length}</span>
              </div>
              <div class="list-group-items">
                {(grp.entries || []).map((entry) => {
                  if (entry.type === 'parent') {
                    const collapsed = isGroupCollapsed(entry, collapsedGroups, selectedUid);
                    return (
                      <div key={entry.key} class="task-tree-group">
                        <RecordRow
                          timeKey={cardTimeKey}
                          item={entry.item}
                          isSelected={entry.item.uid === selectedUid}
                          copy={copy}
                          onSelect={onSelect}
                          treeSummary={entry.summary}
                          collapsed={collapsed}
                          onToggleCollapse={() =>
                            onToggleGroup && onToggleGroup(entry.key, collapsed)
                          }
                        />
                        {!collapsed && (
                          <div class="subtask-branch">
                            {entry.children.map((child, idx) => (
                              <RecordRow
                                timeKey={cardTimeKey}
                                key={child.uid}
                                item={child}
                                isSelected={child.uid === selectedUid}
                                copy={copy}
                                onSelect={onSelect}
                                isSubtask
                                subtaskIndex={
                                  (entry.childIndex && entry.childIndex[child.uid]) ||
                                  entry.children.length - idx
                                }
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  }

                  if (entry.type === 'group') {
                    const collapsed = isGroupCollapsed(entry, collapsedGroups, selectedUid);
                    const pct =
                      entry.summary.total > 0
                        ? Math.round((entry.summary.done / entry.summary.total) * 100)
                        : 0;
                    return (
                      <div key={entry.key} class="task-tree-group is-virtual-group">
                        <div
                          class={`virtual-group-header ${collapsed ? 'is-collapsed' : ''}`}
                          role="button"
                          tabIndex={0}
                          aria-expanded={!collapsed}
                          onClick={() => onToggleGroup && onToggleGroup(entry.key, collapsed)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onToggleGroup && onToggleGroup(entry.key, collapsed);
                            }
                          }}
                        >
                          <div class="virtual-group-top">
                            <span class="virtual-group-left">
                              {collapsed ? (
                                <ChevronRight size={13} class="icon" />
                              ) : (
                                <ChevronDown size={13} class="icon" />
                              )}
                              <FolderTree size={12} class="icon" />
                              <span class="virtual-group-title">{entry.groupName}</span>
                            </span>
                            <span
                              class={`progress-badge ${entry.summary.allDone ? 'is-complete' : ''}`}
                            >
                              {entry.summary.done}/{entry.summary.total}
                            </span>
                          </div>
                          <div class="progress-track" aria-hidden="true">
                            <div
                              class={`progress-fill ${entry.summary.allDone ? 'is-complete' : ''}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                        {!collapsed && (
                          <div class="subtask-branch">
                            {entry.children.map((child, idx) => (
                              <RecordRow
                                timeKey={cardTimeKey}
                                key={child.uid}
                                item={child}
                                isSelected={child.uid === selectedUid}
                                copy={copy}
                                onSelect={onSelect}
                                isSubtask
                                subtaskIndex={
                                  (entry.childIndex && entry.childIndex[child.uid]) ||
                                  entry.children.length - idx
                                }
                                hideGroupName
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  }

                  return (
                    <RecordRow
                      timeKey={cardTimeKey}
                      key={entry.key}
                      item={entry.item}
                      isSelected={entry.item.uid === selectedUid}
                      copy={copy}
                      onSelect={onSelect}
                      showParentBadge
                    />
                  );
                })}
              </div>
            </div>
          ))
        ) : (
          <div class="list-group-items">
            {items.map((item) => (
              <RecordRow
                timeKey={cardTimeKey}
                key={item.uid}
                item={item}
                isSelected={item.uid === selectedUid}
                copy={copy}
                onSelect={onSelect}
                showParentBadge
              />
            ))}
          </div>
        )}
      </div>

      <div class="list-footer-bar">
        <span>{footerText}</span>
      </div>
    </section>
  );
}
