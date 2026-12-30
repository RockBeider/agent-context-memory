/**
 * viewer-src/components/FilterPopover.jsx
 *
 * 헤더 2줄의 깔때기 버튼이 여는 목록 조건 팝오버.
 * 탭·검색어 상태에 따라 섹션을 고른다(utils.getFilterSections):
 * - 태스크: 상태 / 정렬 / 보기
 * - 패턴: 범위 / 정렬
 * - 검색어 입력 중: 검색 범위
 * 선택지는 utils.buildFilterOptions 단일 정의를 조건 알약과 함께 쓴다.
 */

import { Check } from 'lucide-preact';
import { buildFilterOptions } from '../utils.js';

export function FilterPopover({ sections = [], groups = [], copy, mode = 'http', values = {}, handlers = {} }) {
  const options = buildFilterOptions(copy, mode);
  options.group = [{ id: '', label: copy.filterAll }, ...groups.map((name) => ({ id: name, label: name }))];
  const titles = {
    group: copy.groupLabel,
    status: copy.filterStatusLabel,
    patternScope: copy.filterScopeLabel,
    searchScope: copy.filterSearchScopeLabel,
    sort: copy.sortLabel,
    viewMode: copy.viewModeLabel,
  };

  return (
    <div class="filter-popover" role="dialog" aria-label={copy.filterTitle}>
      {sections.map((name) => (
        <div key={name} class="filter-pop-section" role="radiogroup" aria-label={titles[name]}>
          <div class="filter-pop-title">{titles[name]}</div>
          <div class="filter-pop-options">
            {options[name].map((opt) => {
              const checked = name === 'group'
                ? values.group.toLowerCase() === opt.id.toLowerCase()
                : values[name] === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  data-filter={name}
                  class={`filter-pop-option ${checked ? 'is-checked' : ''}`}
                  onClick={() => handlers[name] && handlers[name](opt.id)}
                >
                  <span class="filter-pop-check" aria-hidden="true">
                    {checked && <Check size={12} class="icon" />}
                  </span>
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
