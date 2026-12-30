import { ChevronRight } from 'lucide-preact';
import { getStatusTone, getTaskViewStatus } from '../utils.js';

function relationLabel(record, copy) {
  const outgoing = record.relations?.includes('references');
  const incoming = record.relations?.includes('referenced_by');
  if (incoming && outgoing) return copy.mutualReference;
  if (outgoing) return copy.references;
  if (incoming) return copy.referencedBy;
  return '';
}

export function RelatedRecords({ records, copy, onSelect, nested = false }) {
  if (!records.length) return null;
  const groups = [['task', copy.tabTasks], ['pattern', copy.tabPatterns], ['adr', copy.tabAdrs]];
  return (
    <section class="doc-section related-records" aria-label={nested ? copy.taskBacklinks : copy.relatedRecords}>
      {!nested && <div class="doc-section-title">{copy.relatedRecords} · {records.length}</div>}
      {groups.map(([kind, label]) => {
        const rows = records.filter((record) => record.kind === kind);
        if (!rows.length) return null;
        return (
          <div class="related-group" key={kind}>
            {!nested && <div class="related-heading">{label} <span>{rows.length}</span></div>}
            {rows.map((record) => {
              const relation = relationLabel(record, copy);
              const status = record.archivedAt ? copy.tabArchive : record.statusLabel || record.status;
              const tone = getStatusTone(record.archivedAt ? 'archived' : getTaskViewStatus(record));
              return (
                <button type="button" key={record.uid} class="related-row"
                  onClick={() => onSelect(record)} title={record.title}>
                  <span class="code-chip">{record.code}</span>
                  <span class="related-title">{record.title}</span>
                  <span class="related-meta">
                    {relation && <span>{relation}</span>}
                    {status && <span class={`status-pill tone-${tone}`}>{status}</span>}
                  </span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              );
            })}
          </div>
        );
      })}
    </section>
  );
}
