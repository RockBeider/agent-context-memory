/**
 * viewer-src/components/RecordList.jsx
 *
 * 좌측 리스트 패널:
 * - Tasks 탭 전용 상태 필터 칩(All/Active/Ready/Done)
 * - 분리형 3줄 스캔 카드(1줄 코드+상태, 2줄 제목, 3줄 그룹·타겟·담당자 요약)
 * - 하단 건수 및 단축키 푸터
 */

import { fmt, getStatusTone, groupTasksByStatus } from '../utils.js';

function formatRecordCardMeta(item, copy) {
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

  const parts = [item.groupName, targetSummary, item.owner]
    .map((v) => String(v || '').trim())
    .filter(Boolean);

  if (parts.length > 0) {
    return parts.join(' · ');
  }
  return item.meta || '';
}

function RecordRow({ item, isSelected, copy, onSelect }) {
  const tone = getStatusTone(item.status);
  const metaText = formatRecordCardMeta(item, copy);

  return (
    <div
      class={`record-card tone-${tone} ${isSelected ? 'selected' : ''}`}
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
          <span class="code-chip">{item.code}</span>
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
        <span class={`status-pill tone-${tone}`}>
          <span class={`status-dot tone-${tone}`} />
          <span>{item.statusLabel || item.status}</span>
        </span>
      </div>
      <div class="record-title">{item.title}</div>
      {metaText && <div class="record-meta">{metaText}</div>}
    </div>
  );
}

export function RecordList({
  items,
  selectedUid,
  tab,
  statusFilter,
  patternScope = 'project',
  searchScope = 'project',
  mode = 'http',
  query,
  copy,
  listScrollRef,
  onSelect,
  onSelectFilter,
  onSelectPatternScope,
  onSelectSearchScope,
}) {
  const hasQuery = Boolean(String(query || '').trim());
  const showFilters = tab === 'tasks' && !hasQuery;
  const showPatternScopeFilters = tab === 'patterns' && !hasQuery;
  const showSearchScopeFilters = hasQuery && tab !== 'archive';
  const shouldGroup =
    showFilters && (statusFilter === 'all' || statusFilter === 'active');

  const groups = shouldGroup ? groupTasksByStatus(items, copy) : null;
  const filters = [
    { id: 'all', label: copy.filterAll },
    { id: 'active', label: copy.filterActive },
    { id: 'ready', label: copy.filterReady },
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
      )}

      {showPatternScopeFilters && (
        <div class="list-filter-bar" role="group" aria-label="Pattern Scope">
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
                {grp.items.map((item) => (
                  <RecordRow
                    key={item.uid}
                    item={item}
                    isSelected={item.uid === selectedUid}
                    copy={copy}
                    onSelect={onSelect}
                  />
                ))}
              </div>
            </div>
          ))
        ) : (
          <div class="list-group-items">
            {items.map((item) => (
              <RecordRow
                key={item.uid}
                item={item}
                isSelected={item.uid === selectedUid}
                copy={copy}
                onSelect={onSelect}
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
