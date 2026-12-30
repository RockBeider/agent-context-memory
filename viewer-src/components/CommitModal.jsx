/**
 * viewer-src/components/CommitModal.jsx
 *
 * Ready 태스크 커밋 미리보기/실행 모달.
 * - 단건: 변경 파일 목록 + 편집 가능한 커밋 메시지
 * - 일괄: 커밋 예정 Ready 태스크 목록
 * - 보류: 공유 파일 구간의 위치·사유·내용과 승인 또는 묶기(단건만)
 * - 함께 커밋 대기: 진행 중인 태스크에 커밋을 넘기기, 대기 해제, 일괄 커밋에서 제외된 태스크
 * 샌드박스 MCP App iframe 호환을 위해 window.confirm 대신 모달 UI를 사용한다.
 */

import { useEffect, useState } from 'preact/hooks';
import { AlertTriangle, CheckCircle2, GitCommitHorizontal, X } from 'lucide-preact';
import { commitHoldState, fmt } from '../utils.js';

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

function HoldRows({ holds, approvable, copy }) {
  return (
    <div class="commit-hold-list">
      {holds.map((h, i) => (
        <div class="commit-hold-item" key={`${h.file}-${h.line}-${i}`}>
          {h.lines && (
            <div class="commit-hold-head">
              <span class="file-path">{h.file}</span>
              <span>
                {h.whole ? copy.commitHoldWhole : fmt(copy.commitHoldLine, { line: h.line })} · −{h.removed} +{h.added}
              </span>
            </div>
          )}
          {approvable && (
            <span class={`status-pill ${h.reason === 'left' ? 'tone-neutral' : 'tone-info'}`}>
              {h.reason === 'left' ? copy.commitHoldLeft : copy.commitHoldIncluded}
            </span>
          )}
          <div class="commit-hold-reason">{h.reason === 'bundleUnneeded' ? copy.commitBundleUnneeded : h.text}</div>
          {h.lines && h.lines.length > 0 && (
            <pre class="commit-hold-diff" tabIndex={0} aria-label={h.file}>
              {h.lines.map((l, n) => (
                <span key={n} class={l[0] === '+' ? 'add' : 'del'}>
                  {l}
                </span>
              ))}
            </pre>
          )}
          {h.omitted > 0 && (
            <div class="modal-hint">{fmt(copy.commitHoldOmitted, { count: h.omitted, file: h.file })}</div>
          )}
        </div>
      ))}
    </div>
  );
}

export function CommitModal({
  open,
  mode,
  task,
  withCode,
  approve,
  preview,
  loadingPreview,
  committing,
  errorMsg,
  copy,
  onClose,
  onConfirm,
  onFallbackComplete,
  onReview,
  onOpenTask,
}) {
  const [customMessage, setCustomMessage] = useState('');
  const isAll = mode === 'all';
  const defaultMessage = (preview && preview.message && preview.message.full) || '';

  // 같은 대상을 다시 확인할 때는 편집한 메시지를 유지한다.
  useEffect(() => {
    if (open && defaultMessage) setCustomMessage(defaultMessage);
  }, [open, defaultMessage]);

  if (!open) return null;

  const canCommit = Boolean(preview && preview.canCommit);
  const preserved = preview && Array.isArray(preview.preservedFiles) ? preview.preservedFiles : [];
  const readyGroups = preview && Array.isArray(preview.readyGroups) ? preview.readyGroups : [];
  const files = preview && Array.isArray(preview.files) ? preview.files : [];
  const busy = loadingPreview || committing;
  const hold = commitHoldState(preview);
  const showHolds = Boolean(preview) && !loadingPreview && !canCommit && hold.held;
  const code = task ? task.code : '';
  const members = (preview && preview.group && preview.group.members) || [];
  const deferred = preview && Array.isArray(preview.deferred) ? preview.deferred : [];
  // 이미 다른 태스크에 커밋을 넘긴 상태와, 지금 넘기려는 상태
  const waitingFor = preview && !loadingPreview ? preview.commitWith : null;
  const defersTo = preview ? preview.defersTo : null;
  const partners = members.length > 0 ? members.map((m) => m.code).filter((c) => c !== code) : [withCode].filter(Boolean);
  const codes = [code, ...(partners.length > 0 ? partners : [hold.bundleWith])].filter(Boolean).join(', ');
  let heldHint = copy.commitHeldBlocked;
  if (isAll) heldHint = copy.commitHeldAll;
  else if (hold.stale) heldHint = copy.commitHeldStale;
  else if (hold.approval && defersTo) heldHint = fmt(copy.commitHeldDefer, { code, target: defersTo });
  else if (hold.approval) heldHint = members.length > 0 ? copy.commitHeldJoined : copy.commitHeldApprovable;
  else if (hold.bundleDefers) heldHint = fmt(copy.commitHeldJoin, { code, target: hold.bundleWith });
  else if (hold.bundleWith) heldHint = fmt(copy.commitHeldBundle, { codes });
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
                {partners.map((c) => <span class="code-chip" key={c}>{c}</span>)}
                <span class="status-pill tone-neutral">{task.statusLabel || task.status}</span>
              </div>
              <div class="confirm-target-title">{task.title}</div>
              {partners.length > 0 && (
                <div class="modal-hint">
                  {defersTo ? fmt(copy.commitDeferHint, { target: defersTo }) : fmt(copy.commitBundleHint, { codes })}
                </div>
              )}
            </div>
          )}

          {loadingPreview && <div class="modal-hint">{copy.commitPreviewLoading}</div>}

          {showHolds && (
            <>
              <div class="notice-box warn">
                <AlertTriangle size={14} class="icon" />
                <span>{heldHint}</span>
              </div>
              {hold.items.map((item) => (
                <div class="commit-held-task" key={item.code}>
                  {isAll && (
                    <div class="commit-group-top">
                      <span class="code-chip">{item.code}</span>
                      {item.holds.length > 0 && (
                        <button type="button" class="btn" onClick={() => onOpenTask(item.code)}>
                          {copy.commitOpenHeldBtn}
                        </button>
                      )}
                    </div>
                  )}
                  {item.holds.length > 0 ? (
                    <HoldRows holds={item.holds} approvable={Boolean(hold.approval)} copy={copy} />
                  ) : (
                    <div class="commit-hold-reason">{item.message}</div>
                  )}
                </div>
              ))}
            </>
          )}

          {deferred.length > 0 && !loadingPreview && (
            <div class="commit-held-task">
              <div class="modal-hint">{copy.commitDeferredHint}</div>
              {deferred.map((d) => (
                <div class="commit-group-top" key={d.code}>
                  <span class="code-chip">{d.code}</span>
                  <button type="button" class="btn" disabled={busy} onClick={() => onOpenTask(d.code)}>
                    {copy.commitOpenHeldBtn}
                  </button>
                </div>
              ))}
            </div>
          )}

          {waitingFor && (
            <div class="notice-box warn">
              <AlertTriangle size={14} class="icon" />
              <span>
                {fmt(preview.commitWithReady ? copy.commitWaitingReady : copy.commitWaiting, { code, target: waitingFor })}
              </span>
            </div>
          )}

          {preview && !loadingPreview && !canCommit && !hold.held && !waitingFor && deferred.length === 0 && (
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
              {approve && <div class="modal-hint">{copy.commitApprovedHint}</div>}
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
          {waitingFor && (
            <button type="button" class="btn" disabled={busy} onClick={() => onConfirm({ withCode: 'none', approve: null })}>
              {copy.commitReleaseBtn}
            </button>
          )}
          {!isAll && withCode && (
            <button type="button" class="btn" disabled={busy} onClick={() => onReview({})}>
              {fmt(copy.commitBundleCancelBtn, { code: task ? task.code : '' })}
            </button>
          )}
          {hold.canFallback && !withCode && task && onFallbackComplete && (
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
          {waitingFor ? (
            preview.commitWithReady && (
              <button type="button" class="btn btn-primary" disabled={busy} onClick={() => onOpenTask(waitingFor)}>
                <span>{fmt(copy.commitOpenTargetBtn, { code: waitingFor })}</span>
              </button>
            )
          ) : showHolds && hold.approval && defersTo ? (
            <button
              type="button"
              class="btn btn-primary"
              disabled={busy}
              onClick={() => onConfirm({ withCode: defersTo, approve: hold.approval })}
            >
              <CheckCircle2 size={13} class="icon" />
              <span>{committing ? copy.committingBtn : fmt(copy.commitDeferBtn, { code: defersTo })}</span>
            </button>
          ) : showHolds && (hold.approval || hold.bundleWith) ? (
            <button
              type="button"
              class="btn btn-primary"
              disabled={busy}
              onClick={() =>
                onReview(hold.approval ? { withCode, approve: hold.approval } : { withCode: hold.bundleWith })
              }
            >
              <CheckCircle2 size={13} class="icon" />
              <span>{hold.approval ? copy.commitApproveBtn : fmt(copy.commitBundleBtn, { code: hold.bundleWith })}</span>
            </button>
          ) : (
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
          )}
        </div>
      </div>
    </div>
  );
}
