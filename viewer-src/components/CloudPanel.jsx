import { useEffect, useRef, useState } from 'preact/hooks';
import { ArrowLeft, Cloud, Copy, Download, RefreshCw, Upload } from 'lucide-preact';
import { CloudSyncConfirm } from './CloudSyncConfirm.jsx';
import { CloudAccount } from './CloudAccount.jsx';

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

function formatDate(value) {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : '—';
}

function ProjectCard({ project, current, copy }) {
  return (
    <article class={'cloud-project' + (current ? ' current' : '')}>
      <strong>{project.projectId}</strong>
      {current && <span class="cloud-badge">{copy.cloudCurrent}</span>}
      <small>Rev {project.revision} · {project.machineName || '—'}</small>
      <small>{formatDate(project.updatedAt)}</small>
    </article>
  );
}

export function CloudPanel({ copy, transport, onBack, onSynced, copyText, unavailable, blocked }) {
  const [status, setStatus] = useState(null);
  const [projects, setProjects] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const active = useRef(false);
  const locked = useRef(false);
  const back = useRef(null);
  const configured = status?.configured;
  const disabled = Boolean(busy || blocked || !configured || status?.remoteError);

  async function run(work) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await work();
    } catch (err) {
      if (!active.current) return;
      setPreview(null);
      setMessage('');
      setError(/timeout|timed out/i.test(err.name + err.message) ? copy.cloudTimeout : err.message);
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  }

  async function refresh() {
    setProjects(null);
    setStatus(null);
    if (unavailable) return;
    const next = await transport.loadCloudStatus();
    if (!active.current) return;
    setStatus(next);
    if (next.configured && !next.remoteError) {
      const list = await transport.loadCloudProjects();
      if (!active.current) return;
      if (list.currentProjectId !== next.projectId || list.provider !== next.provider) {
        setStatus(null);
        throw new Error(copy.cloudStale);
      }
      setProjects(list.projects);
    }
  }

  useEffect(() => {
    active.current = true;
    back.current?.focus();
    run(refresh);
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    function escape(e) {
      if (e.key === 'Escape' && !preview) onBack();
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [preview, onBack]);

  function sync(direction, prefer = 'newer', confirmation = null) {
    if (disabled) return;
    run(async () => {
      const opts = { dryRun: !confirmation, prefer, previewId: confirmation?.previewId };
      const result = direction === 'push'
        ? await transport.runCloudPush(opts)
        : await transport.runCloudPull({ ...opts, strategy: 'merge' });
      if (!active.current) return;
      if (result.empty) {
        setPreview(null);
        setMessage(copy.cloudMissing);
        await refresh();
        return;
      }
      if (!confirmation) {
        if (!result.dryRun || !result.previewId || result.projectId !== status.projectId ||
            result.provider !== status.provider ||
            result.target !== status.target) {
          throw new Error(copy.cloudStale);
        }
        setPreview({ direction, prefer, result });
        return;
      }
      if (result.dryRun !== false) throw new Error(copy.cloudStale);
      setPreview(null);
      setMessage(direction === 'push'
        ? copy.cloudPushDone.replace('{rev}', result.revision)
        : copy.cloudPullDone.replace('{count}', result.pulled));
      await Promise.all([onSynced(), refresh()]);
    });
  }

  function account(action, input) {
    if (busy || blocked) return;
    run(async () => {
      let result = action === 'setup' ? await transport.setupCloud(input) : await transport.logoutCloud(input);
      if (result.state === 'pending') setMessage(copy.cloudWaiting);
      while (result.state === 'pending' && active.current) {
        await new Promise(resolve => setTimeout(resolve, 1200));
        if (!active.current) return;
        result = await transport.cloudAuthStatus(result.jobId);
      }
      if (!active.current) return;
      setMessage('');
      if (result.state !== 'done') {
        const reasons = {
          AUTH_TIMEOUT: copy.cloudTimeout, AUTH_DENIED: copy.cloudDenied,
          AUTH_REQUIRED: copy.cloudNeedAuth, BUSY: copy.cloudBusy,
          GDRIVE_CLIENT_MISSING: copy.cloudNoClient, INVALID_PROJECT_ID: copy.cloudBadProject,
        };
        throw new Error(reasons[result.reason] || copy.cloudAccountError);
      }
      if (result.revoke === 'failed' || result.revoke === 'skipped') setError(copy.cloudRevokeFailed);
      else setMessage(action === 'setup' ? copy.cloudConnected : result.unlinked ? copy.cloudUnlinked
        : result.revoke ? copy.cloudRevoked : copy.cloudLoggedOut);
      await Promise.all([onSynced(), refresh()]);
    });
  }

  const setup = 'acm cloud setup';
  return (
    <main class="cloud-panel" aria-busy={busy}>
      <div class="cloud-layout">
        <header class="cloud-toolbar">
          <button class="btn btn-ghost" ref={back} disabled={busy && !!preview} aria-label={copy.cloudBack}
            title={copy.cloudBack} onClick={onBack}><ArrowLeft size={17}/></button>
          <h2>{copy.cloudSync}</h2>
          <button class="btn" disabled={busy || unavailable} onClick={() => run(refresh)}
            title={copy.refresh} aria-label={copy.refresh}><RefreshCw size={15}/></button>
        </header>
        {blocked && <div class="status-banner">{blocked}</div>}
        {busy && !preview && !message && <div role="status">{copy.cloudLoading}</div>}
        {message && <div class="status-banner" role="status">{message}</div>}
        {error && <div class="status-banner err" role="alert">{error}</div>}
        {status && (
          <div class="cloud-cards">
            <section class="cloud-card">
              <h3><Cloud size={16}/>{copy.cloudConnection}</h3>
              {configured ? (
                <>
                  <strong>{status.provider}</strong>
                  <span>{formatCloudTarget(status)}</span>
                  <small>{copy.cloudProject}</small>
                  <strong>{status.projectId}</strong>
                </>
              ) : (
                <>
                  <strong>{copy.cloudUnconfigured}</strong>
                  <span>{copy.cloudUnconfiguredHint}</span>
                  <code>{setup}</code>
                  <button class="btn" onClick={async () => {
                    const ok = await copyText(setup).catch(() => false);
                    setMessage(ok ? copy.cloudCopied : copy.cloudManual);
                  }}><Copy size={14}/>{copy.cloudCopy}</button>
                </>
              )}
              {!blocked && <CloudAccount status={status} copy={copy} busy={busy}
                allowToken={transport.canEnterCloudToken} submit={account}/>}
            </section>
            {configured && (
              <section class="cloud-card">
                <h3>{copy.cloudState}
                  <span class={'cloud-badge ' + status.syncState}>{formatSyncState(status.syncState, copy)}</span>
                </h3>
                <dl class="cloud-facts">
                  <div><dt>{copy.cloudLocal}</dt><dd>Rev {status.localRevision ?? '—'}</dd></div>
                  <div><dt>{copy.cloudRemote}</dt><dd>Rev {status.remoteRevision ?? '—'}</dd></div>
                  <div><dt>{copy.cloudLast}</dt><dd>{formatDate(status.lastOnlineSync?.syncedAt)}</dd></div>
                </dl>
                {status.remoteError && <span role="alert">{status.remoteError === 'AUTH_REQUIRED'
                  ? copy.cloudNeedAuth : copy.cloudStateError}</span>}
                <div class="cloud-actions">
                  <button class="btn btn-primary" disabled={disabled} onClick={() => sync('push')}>
                    <Upload size={14}/>{copy.cloudPush}
                  </button>
                  <button class="btn" disabled={disabled} onClick={() => sync('pull')}>
                    <Download size={14}/>{copy.cloudPull}
                  </button>
                </div>
              </section>
            )}
          </div>
        )}
        {projects && (
          <section class="cloud-card">
            <h3>{copy.cloudProjects}<span class="cloud-badge">{projects.length}</span></h3>
            {!projects.length && <small>{copy.cloudEmpty}</small>}
            <div class="cloud-cards">
              {projects.map((project) => <ProjectCard key={project.projectId} project={project}
                current={project.projectId === status.projectId} copy={copy}/>)}
            </div>
          </section>
        )}
      </div>
      {preview && !blocked && <CloudSyncConfirm copy={copy} preview={preview} busy={busy}
        onPrefer={(value) => sync(preview.direction, value)}
        onCancel={() => setPreview(null)}
        onConfirm={() => sync(preview.direction, preview.prefer, preview.result)} />}
    </main>
  );
}
