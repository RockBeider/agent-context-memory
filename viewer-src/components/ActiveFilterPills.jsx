/**
 * viewer-src/components/ActiveFilterPills.jsx
 *
 * 헤더 3줄(조건 적용 시에만 표시): 결과를 좁히는 조건을 알약으로 보여주고,
 * 각 알약의 ×는 해당 조건만 기본값으로 되돌린다.
 */

import { X } from 'lucide-preact';
import { fmt } from '../utils.js';

export function ActiveFilterPills({ pills = [], copy, onClearPill }) {
  if (!pills.length) return null;
  return (
    <div class="active-filter-pills" role="group" aria-label={copy.activeFiltersLabel || 'Active filters'}>
      {pills.map((pill) => {
        const clearLabel = fmt(copy.clearFilterPill || 'Clear {label}', { label: pill.label });
        return (
          <span key={pill.id} class="filter-pill" data-pill={pill.id} title={`${pill.label}: ${pill.value}`}>
            <span class="filter-pill-label">{pill.label}:</span>
            <span class="filter-pill-value">{pill.value}</span>
            <button
              type="button"
              class="filter-pill-clear"
              aria-label={clearLabel}
              title={clearLabel}
              onClick={() => onClearPill && onClearPill(pill.id)}
            >
              <X size={11} class="icon" />
            </button>
          </span>
        );
      })}
    </div>
  );
}
