/**
 * viewer-src/components/CloudModal.jsx
 *
 * ACM Cloud 온라인 동기화 상태 조회 및 Push/Pull 실행 모달.
 */

import { X, RefreshCw } from 'lucide-preact';

function formatSyncState(syncState, copy) {
  switch (syncState) {
    case 'in-sync':
      return copy.cloudStateInSync || syncState;
    case 'local-ahead':
      return copy.cloudStateLocalAhead || syncState;
    case 'remote-ahead':
      return copy.cloudStateRemoteAhead || syncState;
    case 'not-uploaded':
      return copy.cloudStateNotUploaded || syncState;
    case 'error':
      return copy.cloudStateError || syncState;
    default:
      return syncState || '-';
  }
}

function formatCloudTarget(status) {
  if (!status) return '-';
  if (status.provider === 'google-drive') {
    return status.account ? `Google Drive (appData) · ${status.account}` : 'Google Drive (appData)';
  }
  if (status.repo) return `${status.repo} (${status.branch || 'main'})`;
  return status.folderPath || '-';
}

export function CloudModal({
  open,
  loading,
  status,
  dryRun,
  actionMsg,
  errorMsg,
  readOnly,
  copy,
  onToggleDryRun,
  onRefresh,
  onPush,
  onPull,
  onClose,
}) {
  if (!open) return null;

  const configured = Boolean(status && status.configured);
  const targetText = formatCloudTarget(status);
  const revText = status
    ? `L${status.localRevision || 0} / R${status.remoteRevision || 0}`
    : '-';

  return (
    <div
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cloudModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget && !loading) onClose();
      }}
    >
      <div class="modal-card">
        <div class="modal-head">
          <h3 id="cloudModalTitle">{copy.cloudTitle}</h3>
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
          {loading && !status && <div class="status-banner">{copy.cloudLoading}</div>}
          {errorMsg && <div class="status-banner err">{errorMsg}</div>}
          {actionMsg && !errorMsg && <div class="status-banner">{actionMsg}</div>}

          {status && !configured && (
            <div class="modal-hint">
              <div>{copy.cloudUnconfigured}</div>
              <div style={{ marginTop: '4px' }}>{copy.cloudUnconfiguredHint}</div>
            </div>
          )}

          {status && configured && (
            <div class="cloud-grid">
              <div class="cloud-row">
                <span>{copy.cloudProvider}</span>
                <strong>{status.provider}</strong>
              </div>
              <div class="cloud-row">
                <span>{copy.cloudProject}</span>
                <strong title={status.projectId}>{status.projectId}</strong>
              </div>
              <div class="cloud-row">
                <span>{copy.cloudTarget}</span>
                <strong title={targetText}>{targetText}</strong>
              </div>
              <div class="cloud-row">
                <span>{copy.cloudState}</span>
                <strong>{formatSyncState(status.syncState, copy)}</strong>
              </div>
              <div class="cloud-row">
                <span>{copy.cloudRevision}</span>
                <strong>{revText}</strong>
              </div>
            </div>
          )}

          {status && configured && status.remoteError && (
            <div class="status-banner err">{status.remoteError}</div>
          )}

          {status && configured && !readOnly && (
            <label class="cloud-check">
              <input
                type="checkbox"
                checked={Boolean(dryRun)}
                disabled={loading}
                onChange={(e) => onToggleDryRun(Boolean(e.target.checked))}
              />
              <span>{copy.cloudDryRun}</span>
            </label>
          )}
        </div>

        <div class="modal-foot">
          <button type="button" class="btn" onClick={onRefresh} disabled={loading}>
            <RefreshCw size={13} class="icon" />
            <span>{copy.refresh}</span>
          </button>
          {configured && !readOnly && (
            <>
              <button type="button" class="btn" onClick={onPull} disabled={loading}>
                {copy.cloudPull}
              </button>
              <button type="button" class="btn btn-primary" onClick={onPush} disabled={loading}>
                {copy.cloudPush}
              </button>
            </>
          )}
          <button type="button" class="btn" onClick={onClose} disabled={loading}>
            {copy.cancel}
          </button>
        </div>
      </div>
    </div>
  );
}
