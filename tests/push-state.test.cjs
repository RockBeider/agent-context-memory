/**
 * tests/push-state.test.cjs
 *
 * 커밋 완료(푸시 대기)와 완료(원격 반영 확인)를 구분하는 push_state 검증 스위트.
 * - 저장소: push_state/pushed_at 열, 재오픈 시 초기화, markTaskPushed
 * - 판정: 원격 추적 ref 기준 SHA 일치, amend 후 [TSK] 태그 대체 검색, 이전 커밋 오인 방지, 캐시
 * - 표시: 뷰어 파생 상태(unpushed 필터·active 포함·done 제외·커밋 링크 차단)와 표시 라벨
 * - 동기화: LWW 병합에서 pushed 우선(단조 증가) 보정
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const { runGitFast, initGitRepoFast } = require('./helpers/test-env.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const {
  normalizePushState,
  isTaskPushPending,
  toTaskDisplayStatus,
} = require('../scripts/acm/storage/id-utils.cjs');
const { hasGitRemote, findPushedCommits } = require('../scripts/acm/check-git.cjs');
const {
  resolveInitialPushState,
  reconcilePushState,
  clearPushStateCache,
} = require('../scripts/acm/push-state.cjs');
const { mergeRecordSet } = require('../scripts/acm/storage/git-orphan-sync.cjs');
const { listViewerItems, getViewerItemDetail, archiveViewerTask } = require('../scripts/acm/viewer/read-model.cjs');

console.log('=== Starting Push State Tests ===');

function commitFile(repoDir, fileName, content, message, env = {}) {
  fs.writeFileSync(path.join(repoDir, fileName), content, 'utf-8');
  runGitFast(repoDir, ['add', fileName]);
  runGitFast(repoDir, ['commit', '-q', '-m', message], { env });
  return runGitFast(repoDir, ['rev-parse', 'HEAD']);
}

function addTask(store, code, title) {
  return store.upsertTask(
    {
      code,
      title,
      status: 'ready',
      purpose: `${title} purpose`,
      results: ['Changed file'],
      targets: ['file.txt'],
    },
    { skipValidation: true }
  );
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-push-state-'));
const remoteDir = path.join(tempRoot, 'remote.git');
const workDir = path.join(tempRoot, 'work');
const noRemoteDir = path.join(tempRoot, 'no-remote');

try {
  // 0. 단위: 정규화·표시 라벨
  assert.strictEqual(normalizePushState('PENDING'), 'pending');
  assert.strictEqual(normalizePushState('pushed'), 'pushed');
  assert.strictEqual(normalizePushState('weird'), null);
  assert.strictEqual(isTaskPushPending({ status: 'done', pushState: 'pending' }), true);
  assert.strictEqual(isTaskPushPending({ status: 'ready', pushState: 'pending' }), false);
  assert.strictEqual(toTaskDisplayStatus({ status: 'done', pushState: 'pending' }, 'ko'), '커밋 완료');
  assert.strictEqual(toTaskDisplayStatus({ status: 'done', pushState: 'pending' }, 'en'), 'Committed');
  assert.strictEqual(toTaskDisplayStatus({ status: 'done', pushState: 'pushed' }, 'ko'), '완료');
  assert.strictEqual(toTaskDisplayStatus({ status: 'done', pushState: null }, 'ko'), '완료');
  console.log('[PASS] push state normalization and display labels');

  // 1. 원격 없는 저장소는 초기 상태 null(즉시 완료)
  initGitRepoFast(noRemoteDir, { branch: 'main' });
  assert.strictEqual(hasGitRemote(noRemoteDir), false);
  assert.strictEqual(resolveInitialPushState(noRemoteDir), null);
  console.log('[PASS] repository without remote resolves initial push state to null');

  // 2. 원격 있는 저장소 준비 (bare 원격 + 초기 푸시)
  fs.mkdirSync(remoteDir, { recursive: true });
  runGitFast(remoteDir, ['init', '-q', '--bare']);
  initGitRepoFast(workDir, { branch: 'main', remoteUrl: remoteDir });
  assert.strictEqual(hasGitRemote(workDir), true);
  assert.strictEqual(resolveInitialPushState(workDir), 'pending');
  commitFile(workDir, 'base.txt', 'base\n', 'chore: initial');
  runGitFast(workDir, ['push', '-q', '-u', 'origin', 'main']);

  saveConfig(workDir, { storage: { provider: 'sqlite', markdownProjection: false }, language: 'ko' });
  const store = createMemoryStore(workDir, { lang: 'ko', skipProjection: true });
  try {
    // 3. 커밋 완료 → pending 기록, 푸시 전 판정은 변화 없음, 동일 상태 재판정은 캐시 생략
    addTask(store, 'TSK-AAAAAA', 'Push by sha');
    const shaA = commitFile(workDir, 'file.txt', 'a\n', 'feat(scripts): [TSK-AAAAAA] push by sha');
    const doneA = store.completeTask('TSK-AAAAAA', shaA, { pushState: resolveInitialPushState(workDir) });
    assert.strictEqual(doneA.status, 'done');
    assert.strictEqual(doneA.pushState, 'pending');
    assert.strictEqual(doneA.pushedAt, null);

    clearPushStateCache();
    const before = reconcilePushState(workDir, store);
    assert.strictEqual(before.error, null);
    assert.strictEqual(before.pushed.length, 0);
    assert.strictEqual(before.checked, 1);
    const cached = reconcilePushState(workDir, store);
    assert.strictEqual(cached.skipped, 'cached', 'unchanged remote refs must skip git');
    console.log('[PASS] committed task stays pending before push and re-check is cached');

    // 4. 뷰어: 푸시 대기 태스크는 unpushed 필터·active에 포함, done 필터 제외, 링크 차단
    const unpushedList = listViewerItems(workDir, { tab: 'tasks', status: 'unpushed', lang: 'ko' });
    assert.deepStrictEqual(unpushedList.items.map((it) => it.code), ['TSK-AAAAAA']);
    const pendingItem = unpushedList.items[0];
    assert.strictEqual(pendingItem.statusLabel, '커밋 완료');
    assert.strictEqual(pendingItem.pushPending, true);
    assert.strictEqual(pendingItem.commitLinkable, false);
    const activeList = listViewerItems(workDir, { tab: 'tasks', status: 'active', lang: 'ko' });
    const activeItem = activeList.items.find((it) => it.code === 'TSK-AAAAAA');
    assert.ok(activeItem && !activeItem.isGroupContext, 'push pending task must be listed as active work');
    const doneList = listViewerItems(workDir, { tab: 'tasks', status: 'done', lang: 'ko' });
    assert.ok(!doneList.items.some((it) => it.code === 'TSK-AAAAAA'), 'done filter must exclude push pending');
    console.log('[PASS] viewer derives unpushed state, filters, and blocks commit link');

    // 5. 푸시 → SHA 일치로 pushed 전환, 링크 허용
    runGitFast(workDir, ['push', '-q', 'origin', 'main']);
    const afterPush = reconcilePushState(workDir, store);
    assert.strictEqual(afterPush.error, null);
    assert.deepStrictEqual(
      afterPush.pushed.map((p) => [p.code, p.matchedBy]),
      [['TSK-AAAAAA', 'sha']]
    );
    const pushedA = store.getTask('TSK-AAAAAA');
    assert.strictEqual(pushedA.pushState, 'pushed');
    assert.ok(pushedA.pushedAt, 'pushedAt must be recorded');
    assert.strictEqual(pushedA.commitSha, shaA);
    const detailA = getViewerItemDetail(workDir, { kind: 'task', idOrCode: 'TSK-AAAAAA', lang: 'ko' });
    const detailItem = detailA.item || detailA;
    assert.strictEqual(detailItem.statusLabel, '완료');
    assert.strictEqual(detailItem.commitLinkable, true);
    console.log('[PASS] push is detected by sha and the commit link is enabled');

    // 6. amend 후 푸시 → 저장 SHA는 원격에 없지만 [TSK] 태그로 찾아 SHA 갱신
    addTask(store, 'TSK-BBBBBB', 'Push after amend');
    const shaB1 = commitFile(workDir, 'file.txt', 'b\n', 'feat(scripts): [TSK-BBBBBB] before amend');
    store.completeTask('TSK-BBBBBB', shaB1, { pushState: 'pending' });
    runGitFast(workDir, ['commit', '-q', '--amend', '-m', 'feat(scripts): [TSK-BBBBBB] after amend']);
    const shaB2 = runGitFast(workDir, ['rev-parse', 'HEAD']);
    assert.notStrictEqual(shaB1, shaB2);
    runGitFast(workDir, ['push', '-q', 'origin', 'main']);
    const afterAmend = reconcilePushState(workDir, store);
    assert.deepStrictEqual(
      afterAmend.pushed.map((p) => [p.code, p.matchedBy]),
      [['TSK-BBBBBB', 'tag']]
    );
    const pushedB = store.getTask('TSK-BBBBBB');
    assert.strictEqual(pushedB.pushState, 'pushed');
    assert.strictEqual(pushedB.commitSha, shaB2, 'commitSha must follow the rewritten remote commit');
    console.log('[PASS] amended commit is matched by task tag and commitSha is updated');

    // 7. 같은 태스크의 이전(완료 전) 푸시 커밋은 태그 대체 검색에서 제외
    addTask(store, 'TSK-CCCCCC', 'Old tagged commit guard');
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    commitFile(workDir, 'old.txt', 'old\n', 'feat(scripts): [TSK-CCCCCC] earlier pushed work', {
      GIT_COMMITTER_DATE: twoHoursAgo,
      GIT_AUTHOR_DATE: twoHoursAgo,
    });
    runGitFast(workDir, ['push', '-q', 'origin', 'main']);
    const shaC = commitFile(workDir, 'file.txt', 'c\n', 'feat(scripts): [TSK-CCCCCC] unpushed follow-up');
    store.completeTask('TSK-CCCCCC', shaC, { pushState: 'pending' });
    const guard = findPushedCommits(workDir, [store.getTask('TSK-CCCCCC')]);
    assert.strictEqual(guard.ok, true);
    assert.strictEqual(guard.results.length, 0, 'older tagged commit must not mark the new commit as pushed');
    clearPushStateCache();
    reconcilePushState(workDir, store);
    assert.strictEqual(store.getTask('TSK-CCCCCC').pushState, 'pending');
    console.log('[PASS] earlier pushed commit with the same tag is not mistaken for the pending commit');

    // 8. 수동 푸시 확인과 재오픈 시 초기화
    const manual = store.markTaskPushed('TSK-CCCCCC');
    assert.strictEqual(manual.pushState, 'pushed');
    const reopened = store.upsertTask({ uid: manual.uid, status: 'in_progress' }, { skipValidation: true });
    assert.strictEqual(reopened.pushState, null);
    assert.strictEqual(reopened.pushedAt, null);
    assert.throws(() => store.markTaskPushed('TSK-CCCCCC'), /done/);
    console.log('[PASS] manual mark-pushed works and reopening clears push state');

    // 9. 원격 없는 커밋 완료는 기존처럼 바로 완료로 표시
    addTask(store, 'TSK-DDDDDD', 'Legacy complete');
    const legacy = store.completeTask('TSK-DDDDDD', 'abcdef1234567');
    assert.strictEqual(legacy.pushState, null);
    assert.strictEqual(toTaskDisplayStatus(legacy, 'ko'), '완료');
    console.log('[PASS] completion without push state keeps legacy done display');

    // 9-1. 개별 아카이브: 푸시 대기는 차단, 푸시 확인 태스크는 push 정보 보존, 다른 대기 태스크 추적 유지
    addTask(store, 'TSK-FFFFFF', 'Archive after push');
    const shaF = commitFile(workDir, 'file.txt', 'f\n', 'feat(scripts): [TSK-FFFFFF] archive after push');
    store.completeTask('TSK-FFFFFF', shaF, { pushState: 'pending' });
    assert.throws(
      () => store.archiveTasks(['TSK-FFFFFF'], { lang: 'ko' }),
      (err) => err.code === 'TASK_ARCHIVE_PUSH_PENDING'
    );
    assert.throws(
      () => archiveViewerTask(workDir, { idOrCode: 'TSK-FFFFFF', confirm: true }, { lang: 'ko' }),
      (err) => err.code === 'TASK_ARCHIVE_PUSH_PENDING',
      'viewer must keep blocking a task that is still unpushed'
    );

    const pushedBeforeArchive = store.getTask('TSK-AAAAAA');
    const archivedA = archiveViewerTask(workDir, { idOrCode: 'TSK-AAAAAA', confirm: true }, { lang: 'ko' });
    assert.strictEqual(archivedA.ok, true);
    const storedA = store.getTask('TSK-AAAAAA');
    assert.ok(storedA.archivedAt);
    assert.strictEqual(storedA.status, 'done');
    assert.strictEqual(storedA.pushState, 'pushed');
    assert.strictEqual(storedA.pushedAt, pushedBeforeArchive.pushedAt);
    assert.strictEqual(storedA.commitSha, pushedBeforeArchive.commitSha);
    assert.deepStrictEqual(
      store.listPushPendingTasks().map((x) => x.code),
      ['TSK-FFFFFF'],
      'archiving a pushed task must not touch other pending tracking'
    );

    // 이미 푸시됐지만 아직 판정 전인 태스크는 뷰어 아카이브가 먼저 판정해 처리한다.
    runGitFast(workDir, ['push', '-q', 'origin', 'main']);
    const archivedF = archiveViewerTask(workDir, { idOrCode: 'TSK-FFFFFF', confirm: true }, { lang: 'ko' });
    assert.strictEqual(archivedF.ok, true);
    const storedF = store.getTask('TSK-FFFFFF');
    assert.ok(storedF.archivedAt);
    assert.strictEqual(storedF.pushState, 'pushed');
    assert.strictEqual(storedF.commitSha, shaF);
    assert.strictEqual(store.listPushPendingTasks().length, 0);
    const unpushedAfter = listViewerItems(workDir, { tab: 'tasks', status: 'unpushed', lang: 'ko' });
    assert.strictEqual(unpushedAfter.items.length, 0);
    console.log('[PASS] manual archive blocks unpushed tasks and keeps push tracking intact');
  } finally {
    store.close();
  }

  // 10. 동기화 병합: pushed 확인 결과는 LWW에서 진 쪽이어도 유지
  const base = {
    uid: '01TESTPUSHMERGE0000000000',
    code: 'TSK-EEEEEE',
    title: 'Merge',
    status: 'done',
    commitSha: 'a'.repeat(40),
  };
  const localPushed = {
    ...base,
    pushState: 'pushed',
    pushedAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  const remoteNewerPending = { ...base, title: 'Merge (renamed)', pushState: 'pending', updatedAt: '2026-12-02T00:00:00.000Z' };
  const merged = mergeRecordSet([localPushed], [remoteNewerPending], 'TSK').records[0];
  assert.strictEqual(merged.title, 'Merge (renamed)', 'LWW winner content is kept');
  assert.strictEqual(merged.pushState, 'pushed', 'pushed state must survive LWW');
  assert.strictEqual(merged.pushedAt, '2026-12-01T00:00:00.000Z');
  const legacyRemote = { ...base, updatedAt: '2026-12-03T00:00:00.000Z' };
  const mergedLegacy = mergeRecordSet([localPushed], [legacyRemote], 'TSK').records[0];
  assert.strictEqual(mergedLegacy.pushState, 'pushed', 'older clients without the field must not drop pushed state');
  console.log('[PASS] merge keeps pushed state monotonic across LWW');

  console.log('=== Push State Tests Passed ===');
} finally {
  clearPushStateCache();
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  } catch (_) {}
}
