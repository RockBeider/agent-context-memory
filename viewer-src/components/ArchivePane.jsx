import { X } from 'lucide-preact';
import { useEffect, useRef, useState } from 'preact/hooks';

const kinds = ['transcript', 'patch', 'artifact'];
const fields = ['requirements', 'decisions', 'failures', 'completed', 'verification', 'remaining', 'next', 'excerpt'];
const size = n => n < 1024 ? n + ' B' : (n / 1024 / 1024).toFixed(3) + ' MiB';

function Choices({ options, value, change, labels }) {
  return <div class="archive-row">{options.map(key =>
    <label><input type="checkbox" checked={value.includes(key)} onChange={() =>
      change(value.includes(key) ? value.filter(v => v !== key) : [...value, key])} /> {labels[key]}</label>)}</div>;
}

function useArchive(request, t, onChanged) {
  const [status, setStatus] = useState();
  const [draft, setDraft] = useState({});
  const [pending, setPending] = useState();
  const [approved, setApproved] = useState();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const button = (text, fn) => <button type="button" class="btn btn-sm" disabled={busy} onClick={fn}>{text}</button>;
  const change = patch => { setDraft({ ...draft, ...patch }); setPending(null); };
  async function run(args = { action: 'status' }) {
    if (busy) return;
    setBusy(true); setPending(null); setApproved(null); setNote('');
    try {
      const data = await request(args);
      if (data.review) {
        setPending({ ...data, args });
        return;
      }
      if (data.approved) {
        setApproved(data.approved);
        return;
      }
      if (args.action === 'policy' || args.confirm) onChanged?.();
      const current = args.action === 'status' ? data : await request({ action: 'status' });
      setStatus(current);
      setDraft(current.policy);
      if (args.action !== 'status') setNote(t.success);
    } catch { setNote(t.error); }
    finally { setBusy(false); }
  }
  useEffect(() => { run(); }, []);
  const review = pending && <div>
    {pending.preview ? <pre>{JSON.stringify(pending.preview, null, 2)}</pre> :
      <><strong>{t.free} · {size(pending.freed)}</strong>
        {pending.items.map(c => <div>{c.agent} · {c.session} · {t[c.kind]} {c.name}</div>)}</>}
    {(pending.preview || pending.items?.length > 0) &&
      button(pending.preview ? t.approve : t.confirm, () => run({ ...pending.args, review: pending.review, confirm: true }))}
    {button(t.cancel, () => setPending(null))}
  </div>;
  return { status, draft, change, approved, busy, button, run, review, note,
    clearReview() { setPending(null); setApproved(null); } };
}

export function ArchiveSettings({ copy, request, onChanged, onClose, project }) {
  const t = copy.archivePane;
  const { status, draft, change, busy, button, run, review, note } = useArchive(request, t, onChanged);
  const dialog = useRef(null);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  const custom = draft.mode === 'custom';
  const dirty = status && JSON.stringify(draft) !== JSON.stringify(status.policy);
  const policy = custom ? draft : { mode: draft.mode, overflow: draft.overflow };
  return (
    <dialog ref={dialog} class="archive-dialog" aria-labelledby="archive-title"
      onCancel={e => { e.preventDefault(); if (!busy || !status) onClose(); }}>
      <div class="modal-card">
        <div class="modal-head">
          <h3 id="archive-title">{t.settings}</h3>
          <button type="button" class="btn btn-icon btn-ghost" aria-label={copy.transcript.close}
            disabled={busy && !!status} onClick={onClose}><X size={16} /></button>
        </div>
        <div class="modal-body archive-pane">
          <strong>{t.project} · {project}</strong>
          {status && <>
            <div>{t[status.policy.mode]} · {size(status.bytes)} / {status.policy.maxMiB} MiB · {status.policy.days} {t.days}</div>
            <form onSubmit={e => { e.preventDefault(); run({ action: 'policy', policy }); }}>
              <fieldset disabled={busy}>
                <label>{t.mode}
                  <select value={draft.mode} onChange={e => change({ mode: e.currentTarget.value })}>
                    {['light', 'balanced', 'full', 'custom'].map(k => <option value={k}>{t[k]}</option>)}
                  </select>
                </label>
                <label>{t.overflow}
                  <select value={draft.overflow} onChange={e => change({ overflow: e.currentTarget.value })}>
                    {['stop', 'oldest'].map(k => <option value={k}>{t[k]}</option>)}
                  </select>
                </label>
                {custom && <>
                  {['maxMiB', 'days'].map(k => <label>{k === 'days' ? t.duration : t.capacity}
                    <input type="number" required min="1" max={k === 'days' ? 3650 : 10240}
                      value={draft[k]} onInput={e => change({ [k]: Number(e.currentTarget.value) })} />
                  </label>)}
                  <Choices options={kinds} labels={t} value={draft.targets} change={targets => change({ targets })} />
                </>}
                <small>{t.warning}</small>
                <button type="submit" class="btn btn-primary" disabled={!dirty || (custom && !draft.targets.length)}>{t.apply}</button>
              </fieldset>
            </form>
            <button type="button" class="btn btn-sm" disabled={busy || dirty}
              onClick={() => run({ action: 'cleanup' })}>{t.cleanup}</button>
            {dirty && <small>{t.applyFirst}</small>}
            {review}
          </>}
          <div role="status">{busy ? t.loading : note}</div>
        </div>
      </div>
    </dialog>
  );
}

export function ArchivePane({ task, labels: t, request, onOpenSettings, revision }) {
  const [open, setOpen] = useState(false);
  return <details class="doc-section archive-pane" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{t.title}</summary>
    {open && <SessionActions key={revision} task={task} labels={t} request={request} onOpenSettings={onOpenSettings} />}
  </details>;
}

function SessionActions({ task, labels: t, request, onOpenSettings }) {
  const { status, approved, button, run, review, note, clearReview, busy } = useArchive(request, t);
  const [selection, setSelection] = useState([]);
  return <>
    <div role="status">{busy ? t.loading : note}</div>
    {status && <>
      <div class="archive-row">
        <strong>{t.mode} · {t[status.policy.mode]}</strong>
        {button(t.settings, onOpenSettings)}
      </div>
      {!task.sessions?.length && !task.hasCheckpoint && <div>{t.empty}</div>}
      {(task.sessions || []).map(({ agent, sessionId, label }) => {
        const match = item => item.agent === agent && item.session === sessionId;
        const copies = status.items.filter(match);
        const base = { idOrCode: task.uid, agent, sessionId };
        const files = [...new Set((task.fileHistory || []).filter(f => f.agent === agent &&
          f.sessionId === sessionId && f.confidence === 'confirmed').map(f => f.path))];
        return <div class="archive-session">
          <strong>{label} · {sessionId}</strong>
          {copies.length ? copies.map(c => <div>{t[c.kind]} {c.name} · {size(c.size)}</div>) : <div>{t.none}</div>}
          <div class="archive-row">
            {status.policy.targets.includes('transcript') && button(t.save, () => run({ ...base, action: 'save' }))}
            {!!copies.length && button(t.remove, () => run({ ...base, action: 'delete' }))}
          </div>
          {files.map(file => <div class="archive-row">{file}
            {['patch', 'artifact'].filter(k => status.policy.targets.includes(k)).map(kind =>
              button(t[k], () => run({ ...base, action: 'save', file, kind })))}
          </div>)}
        </div>;
      })}
      {task.hasCheckpoint && <>
        <strong>{t.share}</strong>
        <Choices labels={t} options={fields} value={selection} change={value => { setSelection(value); clearReview(); }} />
        {selection.length > 0 && button(t.preview, () => run({ action: 'share', idOrCode: task.uid, fields: selection }))}
      </>}
      {review}
      {approved && <textarea readOnly rows={6} value={JSON.stringify(approved, null, 2)} />}
    </>}
  </>;
}
