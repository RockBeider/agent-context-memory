import { useRef, useState } from 'preact/hooks';

export function CloudAccount({ status, copy, busy, allowToken, submit }) {
  const [mode, setMode] = useState('');
  const [provider, setProvider] = useState(status.provider || 'google-drive');
  const [revoke, setRevoke] = useState(false);
  const token = useRef(null);
  const local = status.provider === 'local-folder';
  const google = status.provider === 'google-drive';
  const disconnect = local ? copy.cloudUnlink : copy.cloudLogout;

  function connect(event) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    data.createRepo = data.createRepo === 'on';
    if (token.current) {
      data.token = token.current.value;
      token.current.value = '';
    }
    submit('setup', { ...data, provider, confirm: true });
  }

  if (!mode) return (
    <div class="cloud-actions">
      <button class="btn btn-primary" disabled={busy} onClick={() => setMode('setup')}>{copy.cloudSetup}</button>
      {status.configured && (status.hasCredentials || status.remoteError !== 'AUTH_REQUIRED') &&
        <button class="btn" disabled={busy} onClick={() => setMode('logout')}>{disconnect}</button>}
    </div>
  );

  const cancel = <button type="button" class="btn" disabled={busy}
    onClick={() => { setMode(''); setRevoke(false); }}>{copy.cancel}</button>;
  if (mode === 'logout') return (
    <div class="cloud-account">
      <span>{local ? copy.cloudUnlinkHint : google ? copy.cloudLocalLogout : copy.cloudGitLogout}</span>
      {google && <label><input type="checkbox" disabled={busy} checked={revoke}
        onChange={e => setRevoke(e.currentTarget.checked)}/> {copy.cloudRevoke}</label>}
      {revoke && <strong role="alert">{copy.cloudRevokeWarning}</strong>}
      <div class="cloud-actions">
        {cancel}
        <button class="btn" disabled={busy} onClick={() => submit('logout', {
          provider: status.provider, projectId: status.projectId, account: status.account,
          confirm: true, revoke, confirmRevoke: revoke,
        })}>{revoke ? copy.cloudRevoke : disconnect}</button>
      </div>
    </div>
  );

  return (
    <form class="cloud-account" onSubmit={connect} autoComplete="off">
      {status.configured && <small>{copy.cloudReplace}</small>}
      <select aria-label="Provider" disabled={busy} value={provider}
        onChange={e => setProvider(e.currentTarget.value)}>
        <option value="google-drive">Google Drive</option>
        <option value="github-vault">GitHub Vault</option>
        <option value="local-folder">{copy.cloudFolder}</option>
      </select>
      <label>{copy.cloudProject} ID
        <input name="projectId" disabled={busy} defaultValue={status.projectId || ''} placeholder={copy.cloudAuto}/>
      </label>
      {provider === 'local-folder' && <label>{copy.cloudFolder}
        <input required name="folderPath" disabled={busy} defaultValue={status.folderPath || ''}/>
      </label>}
      {provider === 'github-vault' && <>
        <label>{copy.cloudRepo}<input required name="repo" placeholder="owner/repo" disabled={busy}
          defaultValue={status.repo || ''}/></label>
        <label>{copy.cloudBranch}<input name="branch" disabled={busy} defaultValue={status.branch || 'main'}/></label>
        <label><input type="checkbox" name="createRepo" disabled={busy}/> {copy.cloudCreateRepo}</label>
        {allowToken && <label>{copy.cloudToken}
          <input type="password" autoComplete="off" ref={token} disabled={busy}/>
        </label>}
        <small>{copy.cloudGitAuth}</small>
      </>}
      {provider === 'google-drive' && <small>{copy.cloudBrowser}</small>}
      <div class="cloud-actions">
        {cancel}
        <button type="submit" class="btn btn-primary" disabled={busy}>{copy.cloudConnect}</button>
      </div>
    </form>
  );
}
