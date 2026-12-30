import { useState } from 'preact/hooks';
import { ArrowLeftRight, CopyPlus, Layers, Pencil, Plus, RotateCcw, Trash } from 'lucide-preact';

// 현재 프로젝트의 프로필 카드. 생성·복제·이름 변경은 폼 제출로, 전환·초기화·삭제는 확인 dialog로 실행한다.
export function CloudProfiles({ copy, list, busy, disabled, onRequest, onSubmit }) {
  const [form, setForm] = useState(null);
  const off = Boolean(busy || disabled);
  const { profiles } = list;

  function submit(event) {
    event.preventDefault();
    const name = new FormData(event.currentTarget).get('displayName').trim();
    const input = { op: form.op };
    if (form.profile) input.profileId = form.profile.id;
    if (name) input.displayName = name;
    else if (form.op === 'rename') return;
    onSubmit(input).then((ok) => { if (ok) setForm(null); });
  }

  const icon = (label, Icon, onClick, isDisabled = false) => (
    <button class="btn btn-ghost" type="button" title={label} aria-label={label}
      disabled={off || isDisabled} onClick={onClick}><Icon size={14}/></button>
  );

  return (
    <section class="cloud-card">
      <h3><Layers size={16}/>{copy.cloudProfiles}<span class="cloud-badge">{profiles.length}</span></h3>
      <small>{copy.cloudProfilesHint}</small>
      <ul class="cloud-profiles">
        {profiles.map((p) => {
          const fixed = p.isDefault || p.id === 'current';
          return (
            <li key={p.id} class={'cloud-project' + (p.current ? ' current' : '')}>
              <div class="cloud-profile-head">
                <strong>{p.displayName}</strong>
                {p.current && <span class="cloud-badge">{copy.cloudCurrent}</span>}
                {p.isDefault && <span class="cloud-badge">{copy.cloudProfileDefault}</span>}
              </div>
              <small>{p.id}{p.branch ? ' · ' + p.branch : ''} · Rev {p.revision}</small>
              <div class="cloud-actions">
                {!p.current && <button class="btn" type="button" disabled={off}
                  onClick={() => onRequest({ op: 'switch', profile: p })}>
                  <ArrowLeftRight size={14}/>{copy.cloudProfileSwitch}</button>}
                {icon(copy.cloudProfileClone, CopyPlus, () => setForm({ op: 'clone', profile: p }))}
                {icon(copy.cloudProfileRename, Pencil, () => setForm({ op: 'rename', profile: p }), fixed)}
                {icon(copy.cloudProfileReset, RotateCcw, () => onRequest({ op: 'reset', profile: p }))}
                {icon(copy.cloudProfileDelete, Trash, () => onRequest({ op: 'delete', profile: p }),
                  p.isDefault || p.current)}
              </div>
            </li>
          );
        })}
      </ul>
      {form ? (
        <form class="cloud-account" onSubmit={submit} autoComplete="off">
          <strong>{{ create: copy.cloudProfileNew, clone: copy.cloudProfileClone, rename: copy.cloudProfileRename }[form.op]}
            {form.profile ? ' · ' + form.profile.displayName : ''}</strong>
          <label>{copy.cloudProfileName}
            <input name="displayName" maxLength={100} disabled={off} required={form.op === 'rename'}
              defaultValue={form.op === 'rename' ? form.profile.displayName : ''}
              placeholder={form.op === 'rename' ? '' : copy.cloudProfileNameOptional}/>
          </label>
          <div class="cloud-actions">
            <button type="button" class="btn" disabled={busy} onClick={() => setForm(null)}>{copy.cancel}</button>
            <button type="submit" class="btn btn-primary" disabled={off}>{copy.cloudProfileSave}</button>
          </div>
        </form>
      ) : (
        <div class="cloud-actions">
          <button class="btn" type="button" disabled={off} onClick={() => setForm({ op: 'create' })}>
            <Plus size={14}/>{copy.cloudProfileNew}</button>
        </div>
      )}
    </section>
  );
}
