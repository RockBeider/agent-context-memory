import { useEffect, useRef } from 'preact/hooks';

// 전환·초기화·삭제 확인. 전환은 병합 Pull과 다르다는 점과 백업 동작을 실행 전에 보여 준다.
export function CloudProfileConfirm({ copy, request, current, busy, onCancel, onConfirm }) {
  const dialog = useRef(null);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);

  const { op, profile } = request;
  const titles = { switch: copy.cloudProfileSwitch, reset: copy.cloudProfileReset, delete: copy.cloudProfileDelete };
  const title = titles[op];
  const danger = op !== 'switch';

  return (
    <dialog class="cloud-dialog" ref={dialog} aria-labelledby="cloud-profile-title"
      onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }}>
      <div class="modal-card">
        <div class="modal-head"><h3 id="cloud-profile-title">{title} · {profile.displayName}</h3></div>
        <div class="modal-body">
          <dl class="cloud-facts">
            <div><dt>{copy.cloudProfileTarget}</dt><dd>{profile.displayName} ({profile.id})</dd></div>
            <div><dt>{copy.cloudRemote}</dt><dd>Rev {profile.revision}</dd></div>
            {op === 'switch' && current &&
              <div><dt>{copy.cloudCurrent}</dt><dd>{current.displayName} ({current.id})</dd></div>}
          </dl>
          {op === 'switch' && <>
            <strong>{profile.revision > 0
              ? copy.cloudProfileReplace.replace('{rev}', profile.revision)
              : copy.cloudProfileKeep}</strong>
            <span>{copy.cloudProfileVsPull}</span>
            <strong role="alert" class="cloud-warn">
              {copy.cloudProfileUnpushed.replace('{name}', current ? current.displayName : '-')}
            </strong>
          </>}
          {op === 'reset' && <strong role="alert" class="cloud-warn">{copy.cloudProfileResetHint}</strong>}
          {op === 'delete' && <strong role="alert" class="cloud-warn">{copy.cloudProfileDeleteHint}</strong>}
        </div>
        <div class="modal-foot">
          <button class="btn" disabled={busy} onClick={onCancel}>{copy.cancel}</button>
          <button class={'btn ' + (danger ? 'btn-danger' : 'btn-primary')} disabled={busy} onClick={onConfirm}>
            {busy ? copy.cloudBusy : title + ' · ' + copy.cloudConfirm}
          </button>
        </div>
      </div>
    </dialog>
  );
}
