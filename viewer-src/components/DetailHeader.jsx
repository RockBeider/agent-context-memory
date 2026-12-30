import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Archive, ArrowLeft, ChevronLeft, ChevronRight, Check, Copy, Ellipsis, List, Pencil, Plus, Trash2 } from 'lucide-preact';
import { fmt, getStatusTone, getTaskViewStatus } from '../utils.js';

export function DetailHeader({ navigation, item, copy, copyText, onBack, onEdit, onDelete, onArchive, onAdd }) {
  const hasMenuActions = Boolean(onDelete || onArchive);
  const backLabel = navigation.sourceCode
    ? fmt(copy.backToRecord, { code: navigation.sourceCode }) : copy.backToList;
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const menu = useRef(null);
  const toggle = useRef(null);
  const reset = useRef(null);
  const tone = getStatusTone(item.kind === 'task' ? getTaskViewStatus(item) : item.status);
  const mirror = item.source === 'mirror';
  const source = mirror
    ? item.projectName || item.projectId || copy.sourceMirrorBadge
    : item.source === 'global' ? copy.sourceGlobalBadge : '';

  useEffect(() => () => clearTimeout(reset.current), []);
  async function copyId() {
    if (!(await copyText(item.code))) return;
    clearTimeout(reset.current);
    setCopied(true);
    reset.current = setTimeout(() => setCopied(false), 1500);
  }

  useLayoutEffect(() => {
    if (!open) return;
    const closeOutside = (event) => {
      if (!menu.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
      toggle.current?.focus();
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  function action(handler) {
    setOpen(false);
    handler(item);
  }

  return (
    <header class="detail-topbar">
      <div class="detail-navigation">
        <button type="button" class="back-btn" onClick={onBack} title={backLabel} aria-label={backLabel}>
          <ArrowLeft size={18} aria-hidden="true" /><span>{navigation.sourceCode || backLabel}</span>
        </button>
        {navigation.sourceCode && (
          <button type="button" class="btn current-list-btn" onClick={navigation.openList}
            title={copy.openCurrentList} aria-label={copy.openCurrentList}>
            <List size={16} aria-hidden="true" /><span>{copy.listShort}</span>
          </button>
        )}
        <div class="record-navigation">
          <button type="button" class="btn btn-ghost" disabled={!navigation.previous}
            title={copy.previousRecord} aria-label={copy.previousRecord} onClick={navigation.previous}>
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          {navigation.position && <span aria-live="polite">{navigation.position}</span>}
          <button type="button" class="btn btn-ghost" disabled={!navigation.next}
            title={copy.nextRecord} aria-label={copy.nextRecord} onClick={navigation.next}>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div class="detail-record-row">
        <div class="detail-identity">
          <button type="button" class="copy-id-btn" onClick={copyId}
            aria-label={item.code + ' ' + (copied ? copy.copied : copy.copyId)}
            title={copied ? copy.copied : copy.copyId}>
            {item.code}
            {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
          </button>
          {item.status && (
            <span class={`status-pill tone-${tone}`}>
              <span class={`status-dot tone-${tone}`} />
              {item.statusLabel || item.status}
            </span>
          )}
          {source && (
            <span class={`source-pill source-${item.source}`} title={item.projectPath || source}>
              {source}
            </span>
          )}
        </div>
        {(onEdit || hasMenuActions || onAdd) && (
          <div class="detail-actions">
            {onAdd && (
              <button type="button" class="btn detail-add" onClick={() => action(onAdd)}>
                <Plus size={16} aria-hidden="true" /> {copy.addSubtask}
              </button>
            )}
            {onEdit && (
              <button type="button" class="btn btn-ghost detail-edit" onClick={() => action(onEdit)}
                title={copy.editTask} aria-label={copy.editTask}>
                <Pencil size={16} aria-hidden="true" /><span>{copy.editShort || copy.editTask}</span>
              </button>
            )}
            {(hasMenuActions || onAdd) && (
              <div class={hasMenuActions ? 'detail-more' : 'detail-more only-add'} ref={menu}>
                <button type="button" ref={toggle} class="btn btn-ghost" aria-expanded={open}
                  aria-label={copy.moreActions} title={copy.moreActions} onClick={() => setOpen(!open)}>
                  <Ellipsis size={18} aria-hidden="true" />
                </button>
                {open && (
                  <div class="more-popover" role="group" aria-label={copy.moreActions}>
                    {onAdd && (
                      <button type="button" class="menu-item detail-add-compact" onClick={() => action(onAdd)}>
                        <Plus size={16} aria-hidden="true" /> {copy.addSubtask}
                      </button>
                    )}
                    {onArchive && (
                      <button type="button" class="menu-item detail-archive" onClick={() => action(onArchive)}>
                        <Archive size={16} aria-hidden="true" /> {copy.archiveTask}
                      </button>
                    )}
                    {onDelete && (
                      <button type="button" class="menu-item detail-delete" onClick={() => action(onDelete)}>
                        <Trash2 size={16} aria-hidden="true" /> {copy.deleteTask}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
