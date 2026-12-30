/**
 * viewer-src/components/ConfirmModal.jsx
 *
 * 태스크 삭제(비원복 고지 포함), 완료 처리, 아카이브 이동 재확인 모달.
 * 샌드박스 MCP App iframe과 호환되도록 window.confirm 대신 모달 UI를 사용한다.
 */

import { useEffect, useState } from 'preact/hooks';
import { AlertTriangle, Archive, CheckCircle2, Trash2, X } from 'lucide-preact';
import { fmt } from '../utils.js';

export function ConfirmModal({
  open,
  mode,
  task,
  suggestedCommitSha,
  loading,
  errorMsg,
  copy,
  onClose,
  onConfirm,
}) {
  const [commitSha, setCommitSha] = useState('');
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (open) {
      setCommitSha(suggestedCommitSha || '');
      setReason('');
    }
  }, [open, suggestedCommitSha, task && task.code]);

  if (!open || !task) return null;

  const isDelete = mode === 'delete';
  const isArchive = mode === 'archive';
  const titleText = isDelete
    ? copy.deleteModalTitle
    : isArchive
      ? copy.archiveModalTitle
      : copy.completeModalTitle;

  return (
    <div
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirmModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget && !loading) onClose();
      }}
    >
      <div class="modal-card">
        <div class="modal-head">
          <h3 id="confirmModalTitle">{titleText}</h3>
          <button
            type="button"
            class="btn btn-icon btn-ghost"
            onClick={onClose}
            disabled={loading}
            aria-label={copy.cancel}
          >
            <X size={16} class="icon" />
          </button>
        </div>

        <div class="modal-body">
          <div class="confirm-target-box">
            <div class="confirm-target-top">
              <span class="code-chip">{task.code}</span>
              <span class="status-pill tone-neutral">{task.statusLabel || task.status}</span>
            </div>
            <div class="confirm-target-title">{task.title}</div>
          </div>

          {isDelete ? (
            <>
              <div class="notice-box warn">
                <AlertTriangle size={14} class="icon" />
                <span>{copy.deleteNonRevertNotice}</span>
              </div>
              {task.subtaskSummary && task.subtaskSummary.total > 0 && (
                <div class="notice-box warn">
                  <AlertTriangle size={14} class="icon" />
                  <span>
                    {fmt(
                      copy.deleteDetachSubtasksNotice ||
                        '{count} linked subtask(s) will NOT be deleted and will become standalone tasks.',
                      { count: task.subtaskSummary.total }
                    )}
                  </span>
                </div>
              )}
              {task.status === 'done' && (
                <div class="notice-box danger">
                  <AlertTriangle size={14} class="icon" />
                  <span>{copy.deleteDoneWarning}</span>
                </div>
              )}
            </>
          ) : isArchive ? (
            <div class="modal-hint">{copy.archiveConfirmHint}</div>
          ) : (
            <>
              <div class="modal-hint">{copy.completeConfirmHint}</div>
              <div class="field">
                <label for="confirmCommitShaInput">{copy.completeCommitShaLabel}</label>
                <input
                  id="confirmCommitShaInput"
                  type="text"
                  value={commitSha}
                  onInput={(e) => setCommitSha(e.target.value)}
                  placeholder="e.g. 1af644c"
                />
              </div>
              <div class="field">
                <label for="confirmReasonInput">{copy.completeReasonLabel}</label>
                <textarea
                  id="confirmReasonInput"
                  rows={2}
                  value={reason}
                  onInput={(e) => setReason(e.target.value)}
                  placeholder={copy.completeReasonPlaceholder}
                />
              </div>
            </>
          )}

          {errorMsg && <div class="status-banner err" style={{ margin: 0 }}>{errorMsg}</div>}
        </div>

        <div class="modal-foot">
          <button type="button" class="btn" onClick={onClose} disabled={loading}>
            {copy.cancel}
          </button>
          <button
            type="button"
            class={`btn ${isDelete ? 'btn-danger' : 'btn-primary'}`}
            disabled={loading}
            onClick={() => onConfirm(commitSha.trim(), reason.trim())}
          >
            {isDelete ? (
              <Trash2 size={13} class="icon" />
            ) : isArchive ? (
              <Archive size={13} class="icon" />
            ) : (
              <CheckCircle2 size={13} class="icon" />
            )}
            <span>
              {isDelete ? copy.deleteConfirmBtn : isArchive ? copy.archiveConfirmBtn : copy.completeConfirmBtn}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
