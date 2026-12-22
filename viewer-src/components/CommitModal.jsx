/**
 * viewer-src/components/CommitModal.jsx
 *
 * Ready 태스크 커밋 미리보기/실행 모달.
 * - 단건: 변경 파일 목록 + 편집 가능한 커밋 메시지
 * - 일괄: 커밋 예정 Ready 태스크 목록
 * 샌드박스 MCP App iframe 호환을 위해 window.confirm 대신 모달 UI를 사용한다.
 */

import { useEffect, useState } from 'preact/hooks';
import { AlertTriangle, CheckCircle2, GitCommitHorizontal, X } from 'lucide-preact';
import { fmt } from '../utils.js';

function FileRows({ files }) {
  return (
    <div class="commit-file-list">
      {files.map((f, i) => (
        <div class="commit-file-row" key={`${f.file}-${i}`}>
          <span class="commit-status-badge">{f.code || '?'}</span>
          <span class="file-path" title={f.file}>
            {f.isRename && f.oldFile ? `${f.oldFile} -> ${f.file}` : f.file}
            {f.ranges?.map(h => <code> · L{h.start} −{h.size} +{h.length}</code>)}
          </span>
        </div>
      ))}
    </div>
  );
}

export function CommitModal({
  open,
  mode,
  task,
  preview,
  loadingPreview,
  committing,
  errorMsg,
  copy,
  onClose,
  onConfirm,
  onFallbackComplete,
}) {
  const [customMessage, setCustomMessage] = useState('');
  const isAll = mode === 'all';

  useEffect(() => {
    if (open && preview && preview.message && preview.message.full) {
      setCustomMessage(preview.message.full);
    }
  }, [open, preview]);

  if (!open) return null;

  const canCommit = Boolean(preview && preview.canCommit);
  const preserved = preview && Array.isArray(preview.preservedFiles) ? preview.preservedFiles : [];
  const readyGroups = preview && Array.isArray(preview.readyGroups) ? preview.readyGroups : [];
  const files = preview && Array.isArray(preview.files) ? preview.files : [];
  const busy = loadingPreview || committing;
  const submitDisabled = busy || !canCommit || (!isAll && !customMessage.trim());

  return (
    <div
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="commitModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget && !committing) onClose();
      }}
    >
      <div class="modal-card">
        <div class="modal-head">
          <h3 id="commitModalTitle">{isAll ? copy.commitAllModalTitle : copy.commitModalTitle}</h3>
          <button
            type="button"
            class="btn btn-icon btn-ghost"
            onClick={onClose}
            disabled={committing}
            aria-label={copy.cancel}
          >
            <X size={16} class="icon" />
          </button>
        </div>

        <div class="modal-body">
          {!isAll && task && (
            <div class="confirm-target-box">
              <div class="confirm-target-top">
                <span class="code-chip">{task.code}</span>
                <span class="status-pill tone-neutral">{task.statusLabel || task.status}</span>
              </div>
              <div class="confirm-target-title">{task.title}</div>
            </div>
          )}

          {loadingPreview && <div class="modal-hint">{copy.commitPreviewLoading}</div>}

          {preview && !loadingPreview && !canCommit && (
            <div class="notice-box warn">
              <AlertTriangle size={14} class="icon" />
              <span>
                {preview.blockedMessage || (isAll ? copy.commitAllNoReadyHint : copy.commitNoChangesHint)}
              </span>
            </div>
          )}

          {preview && !loadingPreview && canCommit && !isAll && (
            <>
              {preview.sharedOnly && (
                <div class="notice-box warn">
                  <AlertTriangle size={14} class="icon" />
                  <span>{copy.commitSharedOnlyHint}</span>
                </div>
              )}
              <div class="doc-section-title">{copy.commitFilesLabel}</div>
              <FileRows files={files} />
              <div class="field">
                <label for="commitMessageInput">{copy.commitMessageLabel}</label>
                <textarea
                  id="commitMessageInput"
                  class="commit-msg-textarea"
                  rows={5}
                  value={customMessage}
                  disabled={committing}
                  placeholder={copy.commitMessagePlaceholder}
                  onInput={(e) => setCustomMessage(e.target.value)}
                />
              </div>
            </>
          )}

          {preview && !loadingPreview && canCommit && isAll && (
            <>
              <div class="doc-section-title">{copy.commitGroupsLabel}</div>
              <div class="commit-group-list">
                {readyGroups.map((g) => (
                  <div class="commit-group-item" key={g.code}>
                    <div class="commit-group-top">
                      <span class="code-chip">{g.code}</span>
                      <span class="commit-group-count">{g.files.length}</span>
                    </div>
                    <div class="commit-group-header">{g.message.header}</div>
                    {g.files.some(f => f.ranges) && <FileRows files={g.files.filter(f => f.ranges)} />}
                  </div>
                ))}
              </div>
            </>
          )}

          {preview && !loadingPreview && canCommit && preserved.length > 0 && (
            <div class="modal-hint">{fmt(copy.commitPreservedHint, { count: preserved.length })}</div>
          )}

          {errorMsg && (
            <div class="status-banner err" style={{ margin: 0, whiteSpace: 'pre-line' }}>
              {errorMsg}
            </div>
          )}
        </div>

        <div class="modal-foot">
          <button type="button" class="btn" onClick={onClose} disabled={committing}>
            {copy.cancel}
          </button>
          {!isAll && preview && !canCommit && task && onFallbackComplete && (
            <button
              type="button"
              class="btn"
              disabled={committing}
              onClick={() => onFallbackComplete(task)}
            >
              <CheckCircle2 size={13} class="icon" />
              <span>{copy.commitFallbackCompleteBtn}</span>
            </button>
          )}
          <button
            type="button"
            class="btn btn-primary"
            disabled={submitDisabled}
            onClick={() => onConfirm({ customMessage: isAll ? undefined : customMessage })}
          >
            <GitCommitHorizontal size={13} class="icon" />
            <span>
              {committing
                ? copy.committingBtn
                : isAll
                  ? copy.commitAllConfirmBtn
                  : copy.commitConfirmBtn}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
