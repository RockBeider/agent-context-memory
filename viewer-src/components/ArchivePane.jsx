import { useState } from 'preact/hooks';

const kinds = ['transcript', 'patch', 'artifact'];
const fields = ['requirements', 'decisions', 'failures', 'completed', 'verification', 'remaining', 'next', 'excerpt'];
const size = n => n < 1024 ? n + ' B' : (n / 1024 / 1024).toFixed(3) + ' MiB';

function Choices({ options, value, change, labels }) {
  return <div class="archive-row">{options.map(key =>
    <label><input type="checkbox" checked={value.includes(key)} onChange={() =>
      change(value.includes(key) ? value.filter(v => v !== key) : [...value, key])} /> {labels[key]}</label>)}</div>;
}

export function ArchivePane({ task, labels: t, request }) {
  const [status, setStatus] = useState();
  const [draft, setDraft] = useState({});
  const [selection, setSelection] = useState([]);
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
      const current = args.action === 'status' ? data : await request({ action: 'status' });
      setStatus(current);
      setDraft(current.policy);
      if (args.action !== 'status') setNote(t.success);
    } catch { setNote(t.error); }
    finally { setBusy(false); }
  }
  const custom = draft.mode === 'custom';
  const policy = custom ? draft : { mode: draft.mode, overflow: draft.overflow };
  return <details class="doc-section archive-pane" onToggle={e => {
    if (e.currentTarget.open) run();
    else { setPending(null); setApproved(null); }
  }}>
    <summary>{t.title}</summary>
    <div role="status">{note}</div>
    {status && <>
      <strong>{t.project} · {t[status.policy.mode]} · {size(status.bytes)} / {status.policy.maxMiB} MiB · {status.policy.days} {t.days}</strong>
      <div class="archive-row">
        <select aria-label={t.mode} value={draft.mode} onChange={e => change({ mode: e.currentTarget.value })}>
          {['light', 'balanced', 'full', 'custom'].map(k => <option value={k}>{t[k]}</option>)}
        </select>
        <select aria-label={t.overflow} value={draft.overflow} onChange={e => change({ overflow: e.currentTarget.value })}>
          {['stop', 'oldest'].map(k => <option value={k}>{t[k]}</option>)}
        </select>
        {custom && ['maxMiB', 'days'].map(k => <label>{t[k]} <input type="number" min="1" value={draft[k]}
          onInput={e => change({ [k]: Number(e.currentTarget.value) })} /></label>)}
      </div>
      {custom && <Choices options={kinds} labels={t} value={draft.targets} change={targets => change({ targets })} />}
      <p>{t.warning}</p>
      <div class="archive-row">
        {button(t.apply, () => run({ action: 'policy', policy }))}
        {button(t.cleanup, () => run({ action: 'cleanup' }))}
      </div>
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
        <Choices labels={t} options={fields} value={selection} change={value => { setSelection(value); setPending(null); setApproved(null); }} />
        {selection.length > 0 && button(t.preview, () => run({ action: 'share', idOrCode: task.uid, fields: selection }))}
      </>}
      {pending && <div>
        {pending.preview ? <pre>{JSON.stringify(pending.preview, null, 2)}</pre> :
          <><strong>{t.free} · {size(pending.freed)}</strong>
            {pending.items.map(c => <div>{c.agent} · {c.session} · {t[c.kind]} {c.name}</div>)}</>}
        {(pending.preview || pending.items?.length > 0) &&
          button(pending.preview ? t.approve : t.confirm, () => run({ ...pending.args, review: pending.review, confirm: true }))}
        {button(t.cancel, () => setPending(null))}
      </div>}
      {approved && <textarea readOnly rows={6} value={JSON.stringify(approved, null, 2)} />}
    </>}
  </details>;
}
