/**
 * scripts/acm/push-state.cjs
 *
 * 완료(done) 태스크 커밋의 원격 반영 여부(push_state)를 판정·조정한다.
 * - 커밋 시점: 원격이 설정된 Git 저장소면 'pending'(커밋 완료·푸시 대기)으로 기록한다.
 * - 조회 시점: 원격 추적 ref에 커밋이 도달하면 'pushed'(완료)로 전환한다(네트워크 미사용).
 * 저장 상태값(status)은 done 그대로이며, 표시 계층에서만 "커밋 완료"와 "완료"를 구분한다.
 */

const path = require('path');
const {
  hasGitRemote,
  computeRemoteRefsFingerprint,
  findPushedCommits,
} = require('./check-git.cjs');

// rootDir -> 마지막으로 판정을 끝낸 상태 키(원격 추적 ref 지문 + 대기 태스크 목록)
const reconcileCache = new Map();

/**
 * 커밋 완료 처리 시 기록할 초기 push_state를 결정한다.
 * 원격이 없으면 푸시 개념이 없으므로 null(즉시 "완료")을 반환한다.
 */
function resolveInitialPushState(rootDir = process.cwd()) {
  try {
    return hasGitRemote(rootDir) ? 'pending' : null;
  } catch (_) {
    return null;
  }
}

function buildStateKey(fingerprint, pendingTasks) {
  const pendingKey = pendingTasks
    .map((tItem) => `${tItem.uid}:${tItem.commitSha || ''}`)
    .sort()
    .join(',');
  return `${fingerprint}#${pendingKey}`;
}

/**
 * 푸시 대기 태스크를 원격 추적 ref와 대조해 반영이 확인된 태스크를 'pushed'로 전환한다.
 * 원격 추적 ref 지문과 대기 목록이 직전 판정과 같으면 git을 실행하지 않는다(force로 무시).
 * 실패는 호출부(뷰어·status)를 깨뜨리지 않도록 결과 객체의 error로만 보고한다.
 *
 * 반환: { checked, pushed: [{ code, commitSha, matchedBy }], skipped: null | 'unsupported' | 'none' | 'not_git' | 'cached', error }
 */
function reconcilePushState(rootDir = process.cwd(), store, options = {}) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const result = { checked: 0, pushed: [], skipped: null, error: null };
  try {
    if (!store || typeof store.listPushPendingTasks !== 'function' || typeof store.markTaskPushed !== 'function') {
      result.skipped = 'unsupported';
      return result;
    }
    const pending = store.listPushPendingTasks();
    if (pending.length === 0) {
      result.skipped = 'none';
      return result;
    }
    const fingerprint = computeRemoteRefsFingerprint(resolvedRoot);
    if (fingerprint === null) {
      result.skipped = 'not_git';
      return result;
    }
    const key = buildStateKey(fingerprint, pending);
    if (!options.force && reconcileCache.get(resolvedRoot) === key) {
      result.skipped = 'cached';
      return result;
    }

    result.checked = pending.length;
    const found = findPushedCommits(resolvedRoot, pending);
    if (!found.ok) {
      result.error = 'git_log_failed';
      return result;
    }

    const byUid = new Map(pending.map((tItem) => [tItem.uid, tItem]));
    for (const hit of found.results) {
      const task = byUid.get(hit.uid);
      if (!task) continue;
      const stored = String(task.commitSha || '').trim().toLowerCase();
      const markOptions = { lang: options.lang };
      // rebase·amend 등으로 SHA가 바뀌었거나 단축 SHA만 저장된 경우 원격의 전체 SHA로 갱신한다.
      if (hit.commitSha && hit.commitSha !== stored) markOptions.commitSha = hit.commitSha;
      store.markTaskPushed(task.uid, markOptions);
      result.pushed.push({ code: task.code, commitSha: hit.commitSha, matchedBy: hit.matchedBy });
    }

    const remaining = result.pushed.length > 0 ? store.listPushPendingTasks() : pending;
    reconcileCache.set(resolvedRoot, buildStateKey(fingerprint, remaining));
  } catch (err) {
    result.error = err && err.message ? err.message : String(err);
  }
  return result;
}

/**
 * 테스트·강제 재판정을 위해 판정 캐시를 비운다.
 */
function clearPushStateCache(rootDir) {
  if (rootDir) reconcileCache.delete(path.resolve(rootDir));
  else reconcileCache.clear();
}

module.exports = {
  resolveInitialPushState,
  reconcilePushState,
  clearPushStateCache,
};
