/**
 * viewer-src/utils.js
 *
 * 뷰어 공용 포맷팅, 클립보드 복사 및 상태 그룹핑 헬퍼.
 */

export function fmtBytes(n) {
  const num = Number(n) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

export function fmt(tpl, vars) {
  return String(tpl || '').replace(/\{(\w+)\}/g, (_, k) =>
    vars && vars[k] !== undefined ? String(vars[k]) : ''
  );
}

export async function copyToClipboard(text) {
  const value = String(text || '');
  if (!value) return false;

  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch (_) {
      // 클립보드 권한 제한 시 아래 폴백 실행
    }
  }

  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (_) {
    return false;
  }
}

export function getStatusTone(status) {
  const s = String(status || 'todo').toLowerCase();
  if (s === 'in_progress') return 'info';
  if (s === 'ready') return 'ready';
  if (s === 'done' || s === 'active' || s === 'accepted') return 'success';
  return 'neutral';
}

export const TASK_GROUP_ORDER = ['in_progress', 'ready', 'todo', 'paused', 'done'];

export function getTaskGroupLabel(status, copy) {
  switch (status) {
    case 'in_progress':
      return copy.groupInProgress || 'In Progress';
    case 'ready':
      return copy.groupReady || 'Ready';
    case 'todo':
      return copy.groupTodo || 'Todo';
    case 'paused':
      return copy.groupPaused || 'Paused';
    case 'done':
      return copy.groupDone || 'Done';
    default:
      return status;
  }
}

/**
 * 태스크 목록을 상태 우선순위 순으로 그룹핑한다.
 */
export function groupTasksByStatus(items, copy) {
  const buckets = new Map();
  for (const status of TASK_GROUP_ORDER) {
    buckets.set(status, []);
  }

  for (const item of items) {
    const raw = String(item.status || 'todo').toLowerCase();
    const key = buckets.has(raw) ? raw : 'todo';
    buckets.get(key).push(item);
  }

  const groups = [];
  for (const [status, list] of buckets.entries()) {
    if (list.length > 0) {
      groups.push({
        status,
        label: getTaskGroupLabel(status, copy),
        items: list,
      });
    }
  }
  return groups;
}

/**
 * 태스크 상태·목적·대상 영역과 거버넌스 지시를 포함한 에이전트 실행 프롬프트를 생성한다.
 */
export function buildTaskRunPrompt(task, lang = 'en') {
  const isKo = lang === 'ko';
  const status = String((task && task.status) || '').toLowerCase();
  const isPaused = status === 'paused';
  const isInProgress = status === 'in_progress';
  const code = String((task && task.code) || '').trim();
  const title = String((task && task.title) || '').trim();
  const purpose = String((task && task.purpose) || '').trim();
  const targets = Array.isArray(task && task.targets)
    ? task.targets.map((x) => String(x || '').trim()).filter(Boolean)
    : [];

  if (isKo) {
    const headline = isInProgress
      ? `진행 중인 ACM 태스크 ${code} ("${title}") 작업을 이어서 재개해줘.`
      : isPaused
        ? `보류 중인 ACM 태스크 ${code} ("${title}") 작업을 재개해줘.`
        : `ACM 태스크 ${code} ("${title}") 작업을 진행해줘.`;
    const lines = [headline];
    if (purpose) lines.push(`- 목적: ${purpose}`);
    if (targets.length > 0) lines.push(`- 대상 영역: ${targets.join(', ')}`);
    lines.push(
      '',
      isInProgress
        ? '먼저 태스크 상세와 현재 진행 내역을 확인한 뒤 in_progress 상태를 유지하며 이어서 구현·검증을 완료해줘. 작업 범위가 Tier 2(신규 기능, 공용 인터페이스 변경, 4개 파일 이상 구조 변경 등)에 해당하고 아직 계획 승인이 없다면 코드 수정 전 implementation_plan.md 구현 계획서부터 보고해줘.'
        : '먼저 태스크 상세를 확인하고 착수 시 상태를 in_progress로 전환해줘. 작업 범위가 Tier 2(신규 기능, 공용 인터페이스 변경, 4개 파일 이상 구조 변경 등)에 해당하면 코드 수정 전 implementation_plan.md 구현 계획서부터 보고해줘.'
    );
    return lines.join('\n');
  }

  const headline = isInProgress
    ? `Resume in-progress ACM task ${code} ("${title}").`
    : isPaused
      ? `Resume paused ACM task ${code} ("${title}").`
      : `Proceed with ACM task ${code} ("${title}").`;
  const lines = [headline];
  if (purpose) lines.push(`- Purpose: ${purpose}`);
  if (targets.length > 0) lines.push(`- Targets: ${targets.join(', ')}`);
  lines.push(
    '',
    isInProgress
      ? 'Inspect the task details and current state first, keep its status as in_progress while continuing implementation and verification, and present an implementation plan before editing code if the work involves unapproved new features, shared interface changes, or multi-file structural refactoring.'
      : 'Inspect the task details first, transition its status to in_progress when starting, and present an implementation plan before editing code if the work involves new features, shared interface changes, or multi-file structural refactoring.'
  );
  return lines.join('\n');
}

/**
 * ISO 타임스탬프 또는 Date 값을 로컬 HH:MM:SS 시계 문자열로 포맷한다.
 */
export function formatSyncTime(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/**
 * window.focus, visibilitychange 및 가시 상태·모달 닫힘 조건부 경량 폴링을 제어한다.
 * dataSignature 불변 시 콜백을 호출하지 않아 불필요한 리렌더링을 방지한다.
 */
export function createAutoRefreshController(options = {}) {
  const {
    intervalMs = 15000,
    minTriggerGapMs = 1000,
    maxBackoffMs = 60000,
    canPoll = () => true,
    fetchOverview = async () => null,
    onSignatureChanged = null,
    onSyncChecked = null,
    getEpoch = () => 0,
    now = () => Date.now(),
    win = typeof window !== 'undefined' ? window : null,
    doc = typeof document !== 'undefined' ? document : null,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
  } = options;

  let started = false;
  let inFlight = false;
  let lastSignature = '';
  let lastTriggerAt = 0;
  let consecutiveErrors = 0;
  let timerId = null;

  function clearTimer() {
    if (timerId !== null) {
      clearTimeoutFn(timerId);
      timerId = null;
    }
  }

  function getNextDelay() {
    if (consecutiveErrors <= 0) return intervalMs;
    return Math.min(maxBackoffMs, intervalMs * Math.pow(2, consecutiveErrors));
  }

  function scheduleNext() {
    clearTimer();
    if (!started) return;
    timerId = setTimeoutFn(() => {
      timerId = null;
      checkNow({ reason: 'poll' });
    }, getNextDelay());
  }

  async function checkNow({ force = false, reason = 'poll' } = {}) {
    if (inFlight) {
      return { skipped: true, reason: 'in-flight' };
    }
    if (!force) {
      if (typeof canPoll === 'function' && !canPoll()) {
        if (started) scheduleNext();
        return { skipped: true, reason: 'paused' };
      }
      if (doc && doc.visibilityState === 'hidden') {
        if (started) scheduleNext();
        return { skipped: true, reason: 'hidden' };
      }
      if (reason !== 'poll' && lastTriggerAt > 0 && now() - lastTriggerAt < minTriggerGapMs) {
        return { skipped: true, reason: 'throttled' };
      }
    }

    clearTimer();
    lastTriggerAt = now();
    inFlight = true;
    const startEpoch = typeof getEpoch === 'function' ? getEpoch() : 0;

    try {
      const ov = await fetchOverview();
      const endEpoch = typeof getEpoch === 'function' ? getEpoch() : 0;
      if (endEpoch !== startEpoch) {
        return { skipped: true, reason: 'stale-epoch' };
      }
      consecutiveErrors = 0;
      if (!ov || typeof ov !== 'object') {
        return { changed: false };
      }
      const nextSig = typeof ov.dataSignature === 'string' ? ov.dataSignature : '';
      if (!nextSig) {
        if (onSyncChecked) onSyncChecked(ov, { changed: false, reason });
        return { changed: false };
      }
      if (!lastSignature) {
        lastSignature = nextSig;
        if (onSyncChecked) onSyncChecked(ov, { changed: false, initialized: true, reason });
        return { changed: false, initialized: true, signature: nextSig };
      }
      if (nextSig === lastSignature) {
        if (onSyncChecked) onSyncChecked(ov, { changed: false, reason });
        return { changed: false, signature: nextSig };
      }
      lastSignature = nextSig;
      if (onSignatureChanged) {
        await onSignatureChanged(ov, { reason });
      }
      if (onSyncChecked) onSyncChecked(ov, { changed: true, reason });
      return { changed: true, signature: nextSig };
    } catch (_) {
      consecutiveErrors += 1;
      return { error: true, consecutiveErrors };
    } finally {
      inFlight = false;
      if (started) scheduleNext();
    }
  }

  function onFocus() {
    if (!started) return;
    consecutiveErrors = 0;
    checkNow({ reason: 'focus' });
  }

  function onVisibilityChange() {
    if (!started) return;
    if (doc && doc.visibilityState === 'hidden') return;
    consecutiveErrors = 0;
    checkNow({ reason: 'visibility' });
  }

  return {
    start() {
      if (started) return;
      started = true;
      if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('focus', onFocus);
      }
      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', onVisibilityChange);
      }
      scheduleNext();
    },
    stop() {
      if (!started) return;
      started = false;
      clearTimer();
      if (win && typeof win.removeEventListener === 'function') {
        win.removeEventListener('focus', onFocus);
      }
      if (doc && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('visibilitychange', onVisibilityChange);
      }
    },
    checkNow,
    setSignature(sig) {
      if (typeof sig === 'string' && sig) {
        lastSignature = sig;
        consecutiveErrors = 0;
      }
    },
    resetSignature() {
      lastSignature = '';
      consecutiveErrors = 0;
    },
    getState() {
      return {
        started,
        inFlight,
        lastSignature,
        consecutiveErrors,
      };
    },
  };
}
