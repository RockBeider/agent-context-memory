import { useEffect, useRef } from 'preact/hooks';

export function CloudSyncConfirm({ copy, preview, busy, profile, onPrefer, onCancel, onConfirm }) {
  const dialog = useRef(null);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);

  const { direction, prefer, result } = preview;
  const action = direction === 'push' ? copy.cloudPush : copy.cloudPull;
  const { summary, conflicts = [] } = result.diff || {};
  const fieldConflicts = result.fieldConflicts || [];
  const sides = { local: copy.cloudLocal, remote: copy.cloudRemote, same: copy.cloudEqual };
  const rows = [
    [copy.cloudUploading, result.pushed],
    [copy.cloudReceiving, result.pulled],
    [copy.cloudResolved, result.conflictsResolved],
    [copy.cloudMasked, result.redactedCount],
  ];
  if (summary) rows.push(
    [copy.cloudConflict, summary.recordConflicts],
    [copy.cloudOnlyLocal, summary.recordsLocalOnly],
    [copy.cloudOnlyRemote, summary.recordsRemoteOnly],
    [copy.cloudConfig, summary.configChanges],
    [copy.cloudFiles, summary.filesChanged + summary.filesLocalOnly + summary.filesRemoteOnly],
  );

  return (
    <dialog class="cloud-dialog" ref={dialog} aria-labelledby="cloud-confirm-title"
      onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }}>
      <div class="modal-card">
        <div class="modal-head"><h3 id="cloud-confirm-title">{action} · {copy.cloudPreview}</h3></div>
        <div class="modal-body">
          <strong>{result.provider} · {result.projectId}{profile ? ' · ' + profile.displayName : ''}</strong>
          {summary && !summary.hasDifferences && <span>{copy.cloudSame}</span>}
          <dl class="cloud-facts">
            {rows.filter(([, n]) => n != null).map(([label, n]) =>
              <div key={label}><dt>{label}</dt><dd>{n}</dd></div>)}
          </dl>
          <fieldset class="cloud-options" disabled={busy}>
            <legend>{copy.cloudPrefer}</legend>
            {['newer', 'local', 'remote'].map((value, i) => (
              <label key={value}>
                <input type="radio" name="prefer" checked={prefer === value}
                  onChange={() => onPrefer(value)} />
                {[copy.cloudNewer, copy.cloudAllLocal, copy.cloudAllRemote][i]}
              </label>
            ))}
            <small>{copy.cloudHint}</small>
          </fieldset>
          {conflicts.length > 0 && (
            <section>
              <strong>{copy.cloudConflict}</strong>
              <ul class="cloud-conflicts">
                {conflicts.map((item) => (
                  <li>{item.kind} · {item.code} {item.title}
                    <small>{copy.cloudNewerSide} · {sides[item.newer]}
                      {prefer === 'newer' && item.autoMerge && ' · ' + copy.cloudAutoMerge}</small>
                  </li>
                ))}
              </ul>
              {summary.recordConflicts > conflicts.length &&
                <small>+{summary.recordConflicts - conflicts.length} {copy.cloudMore}</small>}
            </section>
          )}
          {fieldConflicts.length > 0 && (
            <section>
              <strong>{copy.cloudFieldConflict}</strong>
              <ul class="cloud-conflicts">
                {fieldConflicts.map((item) => (
                  <li key={item.kind + item.code + item.field}>{item.kind} · {item.code} · {item.field}
                    <small>{copy.cloudNewerSide} · {sides[item.kept]}</small>
                    <small>{copy.cloudDiscarded} · {item.discarded}</small>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <div class="modal-foot">
          <button class="btn" disabled={busy} onClick={onCancel}>{copy.cancel}</button>
          <button class="btn btn-primary" disabled={busy} onClick={onConfirm}>
            {busy ? copy.cloudBusy : action + ' · ' + copy.cloudConfirm}
          </button>
        </div>
      </div>
    </dialog>
  );
}
