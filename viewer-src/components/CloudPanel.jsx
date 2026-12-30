import { useEffect, useRef, useState } from 'preact/hooks';
import { ArrowLeft, Cloud, Copy, Download, RefreshCw, Upload } from 'lucide-preact';
import { CloudSyncConfirm } from './CloudSyncConfirm.jsx';
import { CloudAccount } from './CloudAccount.jsx';
import { CloudProfiles } from './CloudProfiles.jsx';
import { CloudProfileConfirm } from './CloudProfileConfirm.jsx';

const PROFILE_REASONS = {
  PROFILE_STALE: 'cloudProfileStale',
  PROFILE_FORKED: 'cloudProfileForked',
  PROFILE_OUTCOME_UNKNOWN: 'cloudProfileOutcomeUnknown',
  PROFILE_NOT_FOUND: 'cloudProfileNotFound',
  PROFILE_PROTECTED: 'cloudProfileProtected',
  INVALID_PROFILE_NAME: 'cloudProfileBadName',
  PROFILE_SHARED_BRANCH: 'cloudProfileShared',
  PROFILE_BACKUP_FAILED: 'cloudProfileBackupFailed',
  PROFILE_RECOVERY_FAILED: 'cloudProfileRecovery',
  AUTH_REQUIRED: 'cloudNeedAuth',
  BUSY: 'cloudBusy',
};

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
  const [profiles, setProfiles] = useState(null);
  const [profileError, setProfileError] = useState('');
  const [profileRequest, setProfileRequest] = useState(null);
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
      setProfileRequest(null);
      setMessage('');
      setError(/timeout|timed out/i.test(err.name + err.message) ? copy.cloudTimeout : err.message);
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  }

  async function refresh() {
    setProjects(null);
    setProfiles(null);
    setProfileError('');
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
      try {
        const owned = await transport.loadCloudProfiles();
        if (!active.current) return;
        if (owned.projectId !== next.projectId || owned.provider !== next.provider) throw new Error(copy.cloudStale);
        setProfiles(owned);
      } catch (err) {
        // 프로필 목록을 읽지 못해도 상태 조회와 Push/Pull은 계속 사용할 수 있게 둔다.
        if (active.current) setProfileError(err.message || copy.cloudProfileError);
      }
    }
  }

  // 사용자가 본 프로젝트와 현재 프로필을 함께 보내 서버에서 그사이 변경 여부를 검사한다.
  function profileAction(input, target = null) {
    if (!profiles) return Promise.resolve(false);
    let done = false;
    return run(async () => {
      const result = await transport.runCloudProfile({
        ...input, confirm: true, projectId: profiles.projectId, currentId: profiles.currentId,
      });
      if (!active.current) return;
      if (!result.ok) {
        if (result.reason === 'PROFILE_STALE') await refresh();
        const key = PROFILE_REASONS[result.reason];
        throw new Error((key ? copy[key] : copy.cloudProfileError).replace('{backup}', result.backupPath || '-'));
      }
      setProfileRequest(null);
      const name = result.profile?.displayName || target?.displayName || '';
      const texts = {
        create: copy.cloudProfileCreated, clone: copy.cloudProfileCreated, rename: copy.cloudProfileRenamed,
        switch: result.switched ? copy.cloudProfileSwitched : '', reset: copy.cloudProfileResetDone,
        delete: copy.cloudProfileDeleted,
      };
      done = true;
      await Promise.all([onSynced(), refresh()]);
      if (active.current) setMessage(texts[input.op].replace('{name}', name).replace('{backup}', result.backupPath || '-'));
    }).then(() => done);
  }

  function confirmProfile() {
    const { op, profile } = profileRequest;
    // 전환·초기화·삭제 모두 확인 창이 보여 준 리비전과 상태 식별자를 보내, 그사이 대상이 바뀌었으면
    // (초기화 후 같은 리비전 번호가 다시 만들어진 경우 포함) 서버가 거부하게 한다.
    profileAction({ op, profileId: profile.id, revision: profile.revision, stateId: profile.stateId }, profile);
  }

  const currentProfile = profiles?.profiles.find(p => p.current) || null;

  useEffect(() => {
    active.current = true;
    back.current?.focus();
    run(refresh);
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    function escape(e) {
      if (e.key === 'Escape' && !preview && !profileRequest) onBack();
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [preview, profileRequest, onBack]);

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
          <button class="btn btn-ghost" ref={back} disabled={busy && !!(preview || profileRequest)} aria-label={copy.cloudBack}
            title={copy.cloudBack} onClick={onBack}><ArrowLeft size={17}/></button>
          <h2>{copy.cloudSync}</h2>
          <button class="btn" disabled={busy || unavailable} onClick={() => run(refresh)}
            title={copy.refresh} aria-label={copy.refresh}><RefreshCw size={15}/></button>
        </header>
        {blocked && <div class="status-banner">{blocked}</div>}
        {busy && !preview && !profileRequest && !message && <div role="status">{copy.cloudLoading}</div>}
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
                  {currentProfile && <div><dt>{copy.cloudProfileTarget}</dt><dd>{currentProfile.displayName}</dd></div>}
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
        {profiles && <CloudProfiles copy={copy} list={profiles} busy={busy}
          disabled={Boolean(blocked || status?.remoteError)}
          onRequest={setProfileRequest} onSubmit={(input) => profileAction(input)}/>}
        {profileError && <div class="status-banner err" role="alert">{profileError}</div>}
        {projects && (() => {
          // 현재 프로젝트는 위 프로필 카드에서 다루고, 여기에는 같은 저장소의 다른 프로젝트만 보여 준다.
          const others = projects.filter((project) => project.projectId !== status.projectId);
          return (
            <section class="cloud-card">
              <h3>{copy.cloudOtherProjects}<span class="cloud-badge">{others.length}</span></h3>
              {!others.length && <small>{copy.cloudOtherEmpty}</small>}
              <div class="cloud-cards">
                {others.map((project) => <ProjectCard key={project.projectId} project={project}
                  current={false} copy={copy}/>)}
              </div>
            </section>
          );
        })()}
      </div>
      {profileRequest && !blocked && <CloudProfileConfirm copy={copy} request={profileRequest}
        current={currentProfile} busy={busy} onCancel={() => setProfileRequest(null)}
        onConfirm={confirmProfile}/>}
      {preview && !blocked && <CloudSyncConfirm copy={copy} preview={preview} busy={busy} profile={currentProfile}
        onPrefer={(value) => sync(preview.direction, value)}
        onCancel={() => setPreview(null)}
        onConfirm={() => sync(preview.direction, preview.prefer, preview.result)} />}
    </main>
  );
}
