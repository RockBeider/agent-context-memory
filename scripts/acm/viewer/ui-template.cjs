/**
 * scripts/acm/viewer/ui-template.cjs
 *
 * 외부 CDN 의존성 없는 오프라인 단일 HTML 뷰어 템플릿.
 * 로컬 HTTP(acm ui), 정적 HTML 스냅샷(export --format=html), MCP Apps 공용.
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_BUNDLE_PATH = require.resolve('./ui-bundle.cjs');
const SELF_PATH = path.resolve(__filename);
const bundleCache = new Map();
const copyCache = new Map();

function readFileSig(filePath) {
  const stat = fs.statSync(filePath);
  return `${stat.mtimeMs}:${stat.size}`;
}

// 모듈 기동 시점의 자기 파일 시그니처: 이후 디스크 변경 여부 판정 기준
let SELF_LOAD_SIG = '';
try {
  SELF_LOAD_SIG = readFileSig(SELF_PATH);
} catch (_) {
  SELF_LOAD_SIG = '';
}

/**
 * 파일 시그니처(mtimeMs/size) 기반 공용 핫 리로드 로더.
 * 시그니처가 같으면 캐시값을, 다르면 require 캐시를 비우고 다시 읽어 `extract` 결과를 캐시한다.
 * 쓰기 경합 또는 일시적 로딩 오류 시 직전 정상 캐시값으로 폴백해 무중단을 보장한다.
 * `restoreModuleCache`가 true면 성공 시에도 기존 require 캐시 항목을 복원해 모듈 식별성을 유지한다.
 */
function loadHotModule(resolvedPath, cache, extract, { restoreModuleCache = false } = {}) {
  const cached = cache.get(resolvedPath);

  let sig = '';
  try {
    sig = readFileSig(resolvedPath);
    if (cached && cached.sig === sig) {
      return cached.value;
    }
  } catch (err) {
    if (cached) {
      return cached.value;
    }
    throw err;
  }

  const prevModule = require.cache[resolvedPath];
  try {
    delete require.cache[resolvedPath];
    const value = extract(require(resolvedPath));
    if (restoreModuleCache && prevModule) {
      require.cache[resolvedPath] = prevModule;
    }
    cache.set(resolvedPath, { sig, value });
    return value;
  } catch (err) {
    if (prevModule) {
      require.cache[resolvedPath] = prevModule;
    }
    if (cached) {
      return cached.value;
    }
    throw err;
  }
}

/**
 * 디스크상의 ui-bundle.cjs 변경(mtimeMs/size)을 감지해 핫 리로드한다.
 * 쓰기 경합 또는 일시적 로딩 오류 시 직전 정상 캐시 번들로 폴백해 무중단을 보장한다.
 */
function loadViewerBundle(bundleFilePath = DEFAULT_BUNDLE_PATH) {
  const resolvedPath = path.resolve(bundleFilePath || DEFAULT_BUNDLE_PATH);
  return loadHotModule(resolvedPath, bundleCache, (loaded) => {
    if (
      !loaded ||
      typeof loaded.BUNDLE_CSS !== 'string' ||
      typeof loaded.BUNDLE_JS !== 'string'
    ) {
      throw new Error(`Invalid viewer bundle exports: ${resolvedPath}`);
    }
    return {
      BUNDLE_CSS: loaded.BUNDLE_CSS,
      BUNDLE_JS: loaded.BUNDLE_JS,
    };
  });
}

function isValidUiCopy(copy) {
  return Boolean(
    copy &&
      copy.en &&
      typeof copy.en === 'object' &&
      copy.ko &&
      typeof copy.ko === 'object'
  );
}

/**
 * UI 문구 사전(UI_COPY)을 디스크 변경 시 다시 읽어 반환한다.
 * 기본 경로는 이 모듈 자신(ui-template.cjs)이며, 장기 실행 서버(acm ui, MCP)가
 * 재시작 없이 신규 문구 키를 반영하도록 한다. 기동 시점과 시그니처가 같으면 메모리 상수를 그대로 쓰고,
 * 다시 읽을 때도 require 캐시는 원래 모듈로 복원해 기존 참조의 식별성을 유지한다.
 * 문법 오류 등으로 다시 읽지 못하면 직전 정상 사전으로 폴백한다.
 */
function loadUiCopy(copyFilePath = SELF_PATH) {
  const resolvedPath = path.resolve(copyFilePath || SELF_PATH);
  if (resolvedPath === SELF_PATH && !copyCache.has(resolvedPath) && SELF_LOAD_SIG) {
    copyCache.set(resolvedPath, { sig: SELF_LOAD_SIG, value: UI_COPY });
  }
  try {
    return loadHotModule(
      resolvedPath,
      copyCache,
      (loaded) => {
        if (!loaded || !isValidUiCopy(loaded.UI_COPY)) {
          throw new Error(`Invalid UI copy exports: ${resolvedPath}`);
        }
        return loaded.UI_COPY;
      },
      { restoreModuleCache: true }
    );
  } catch (err) {
    if (resolvedPath === SELF_PATH) {
      return UI_COPY;
    }
    throw err;
  }
}

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function serializeInlineJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const UI_COPY = {
  en: {
    appTitle: 'ACM Local Viewer',
    snapshotBadge: 'Snapshot (Read-Only)',
    readOnlyBadge: 'Read-Only',
    searchPlaceholder: 'Search code, title, keyword...',
    refresh: 'Refresh',
    theme: 'Theme',
    viewerSettings: 'Viewer settings',
    settingsBack: 'Back to menu',
    settingsSession: 'Changes apply to this session only.',
    settingsLocal: 'Applies across workspaces in this viewer.',
    settingsApply: 'Apply values',
    settingsDefaults: 'Project defaults',
    settingsNumbers: 'Leave blank to use the project value shown.',
    autoRefreshIntervalSec: 'Refresh interval (s)',
    listInitialSize: 'Initial items',
    listPageSize: 'Items per load',
    settingsLight: 'Light',
    settingsDark: 'Dark',
    compact: 'Compact',
    exportJson: 'Export JSON',
    exportHtml: 'Export HTML',
    newTask: '+ New Task',
    tabTasks: 'Tasks',
    tabPatterns: 'Patterns',
    tabAdrs: 'ADRs',
    tabArchive: 'Archive',
    filterAll: 'All',
    filterActive: 'Active',
    filterReady: 'Ready',
    filterUnpushed: 'Committed',
    filterDone: 'Done',
    itemsShown: '{count} shown',
    itemsShownOfTotal: '{shown} of {total} shown',
    loadMore: 'Show {count} more',
    noItems: 'No matching records.',
    selectHint: 'Select a record to inspect details.',
    copyId: 'Copy ID',
    copyPath: 'Copy',
    openFile: 'Open',
    copied: 'Copied',
    editTask: 'Edit Task',
    purpose: 'Purpose',
    results: 'Results',
    targets: 'Targets',
    summary: 'Summary',
    symptom: 'Symptom',
    solution: 'Solution',
    relatedFiles: 'Related Files',
    tags: 'Tags',
    context: 'Context',
    decision: 'Decision',
    impact: 'Impact',
    relatedArea: 'Related Area',
    commitSha: 'Commit',
    openCommit: 'Open commit {sha} on the remote repository',
    openCommitFailed: 'Could not open the commit page: {url}',
    pushStateLabel: 'Push',
    pushPendingValue: 'Awaiting push (link opens after pushing)',
    owner: 'Owner',
    author: 'Author',
    accessCount: 'Views',
    archivedAt: 'Archived',
    updatedAt: 'Last Changed',
    createdAt: 'Created',
    completedAt: 'Completed',
    retentionLabel: 'FTS {days}d / Proj {limit}',
    modalCreateTitle: 'New Task',
    modalEditTitle: 'Edit Task',
    fieldTitle: 'Title',
    fieldStatus: 'Status',
    fieldPurpose: 'Purpose',
    fieldResults: 'Results (one bullet per line)',
    fieldTargets: 'Targets (one file path per line)',
    fieldOwner: 'Owner (optional)',
    doneHint: 'Transitioning to Done requires an explicit Git commit (acm commit).',
    cancel: 'Cancel',
    save: 'Save',
    compactTitle: 'Compact Preview (Dry-Run)',
    compactLoading: 'Analyzing retention candidates...',
    compactSummary: 'Tasks to archive: {tasks} | sync_log to prune: {logs} | Current DB: {size}',
    compactConfirm: 'Run Compact',
    compactDone: 'Compacted: archived {tasks} task(s), pruned {logs} sync_log(s), reclaimed {reclaimed}.',
    compactSkipped: 'Compact is skipped in Markdown storage mode.',
    statusTodo: 'Todo',
    statusInProgress: 'In Progress',
    statusPaused: 'Paused',
    statusReady: 'Ready',
    previousRecord: 'Previous record',
    nextRecord: 'Next record',
    backToRecord: 'Back to {code}',
    backToList: 'Back to list',
    listShort: 'List',
    openCurrentList: 'Show current record in list',
    editShort: 'Edit',
    moreActions: 'More actions',
    clearSearch: 'Clear search',
    groupInProgress: 'In Progress',
    groupReady: 'Ready to Commit',
    groupUnpushed: 'Committed (Awaiting Push)',
    groupTodo: 'Todo',
    groupPaused: 'Paused',
    groupDone: 'Done',
    storageLabel: 'Storage',
    retentionTitle: 'Retention',
    modeThemeDark: 'Switch to Dark',
    modeThemeLight: 'Switch to Light',
    statusChange: 'Status',
    readyIncompleteHint: 'Ready status requires Purpose, Results, and Targets. Open editor to complete them.',
    openEditor: 'Open Editor',
    keyboardHint: '/ search · j/k move · Esc back',
    category: 'Category',
    relatedTask: 'Related Task',
    relatedRecords: 'Related records',
    taskBacklinks: 'Tasks referencing this task',
    references: 'References',
    referencedBy: 'Referenced by',
    mutualReference: 'Mutual reference',
    relatedMissing: 'Could not find {code} in this project.',
    branch: 'Branch',
    date: 'Date',
    deleteTask: 'Delete',
    deleteModalTitle: 'Confirm Task Deletion',
    deleteNonRevertNotice:
      'Deleting a task removes only the ACM tracking record. Actual code changes and Git commits are NOT reverted.',
    deleteDoneWarning:
      'This task is already completed. Deleting it removes its record from ACM history (Git commits remain intact).',
    deleteConfirmBtn: 'Delete Record',
    taskDeleted: 'Deleted task record {code} (code and Git commits were not reverted).',
    cleanupBannerTitle: 'Cleanup suggestion ({count})',
    cleanupCardTitle: 'Cleanup Suggestion',
    completeTask: 'Mark Done',
    completeModalTitle: 'Confirm Task Completion',
    completeConfirmHint:
      'Mark this task record as done in ACM without creating a new Git commit. With a commit SHA, the task must be [Ready] and the commit must exist in this repository; otherwise enter the reason (required unless every subtask is done).',
    completeCommitShaLabel: 'Commit SHA (optional)',
    completeReasonLabel: 'Completion reason',
    completeReasonPlaceholder: 'e.g. Non-Git work verified by the user / research finished',
    completeConfirmBtn: 'Confirm Complete',
    taskCompletedBanner: 'Marked task {code} as done.',
    archiveTask: 'Move to Archive',
    archiveModalTitle: 'Move Task to Archive',
    archiveConfirmHint:
      'Move this completed task to the archive now. It leaves the task list but stays available in the Archive list, search, and detail views. Status, ID, body, commit info, and links are kept.',
    archiveConfirmBtn: 'Move to Archive',
    taskArchivedBanner: 'Moved task {code} to the archive.',
    pauseFirstToDelete: 'Pause First',
    runTask: 'Run',
    resumeTask: 'Resume',
    runTaskNewChat: 'Run in New Chat',
    runningTask: 'Sending...',
    taskDispatchedCurrent: 'Sent execution request for {code} to the current conversation.',
    taskDispatchedNew: 'Started a new conversation to execute {code}.',
    versionLabel: 'Version',
    workspace: 'Workspace',
    switchWorkspace: 'Switch Workspace',
    wsNotInstalled: 'ACM not installed',
    wsGroupIde: 'Open Folders',
    wsGroupRecent: 'Recent Projects',
    filterTitle: 'Filter',
    filterStatusLabel: 'Status',
    filterScopeLabel: 'Scope',
    filterSearchScopeLabel: 'Search Scope',
    filterQueryLabel: 'Search',
    searchOpen: 'Search',
    searchClose: 'Close search',
    activeFiltersLabel: 'Active filters',
    clearFilterPill: 'Clear {label}',
    uninitializedBanner:
      'ACM is not initialized in this folder. Write actions are disabled (run "npx -y agent-context-memory init").',
    noWorkspaceHint:
      'No ACM project workspace detected. Open a project folder to inspect or manage ACM memory.',
    cloudSync: 'Cloud Sync',
    cloudTitle: 'ACM Cloud Sync',
    cloudLoading: 'Checking cloud sync status...',
    cloudUnconfigured: 'Cloud sync is not configured for this workspace.',
    cloudUnconfiguredHint: 'Use connection settings below or run this command in a terminal.',
    cloudSetup: 'Set up connection',
    cloudConnect: 'Connect',
    cloudReplace: 'Connecting changes the sync target for this workspace.',
    cloudAuto: 'Leave blank to use the default',
    cloudFolder: 'Local folder (absolute path)',
    cloudRepo: 'Private repository',
    cloudBranch: 'Branch',
    cloudCreateRepo: 'Create a private repository if missing',
    cloudToken: 'GitHub token (optional)',
    cloudGitAuth: 'Without a token, the server needs saved credentials, an environment token or gh authentication.',
    cloudBrowser: 'If needed, Google will ask for authorization in the browser on the server PC.',
    cloudWaiting: 'Complete Google authorization in your browser within 5 minutes.',
    cloudLogout: 'Log out',
    cloudLocalLogout: 'By default, log out on this PC only, across all ACM workspaces.',
    cloudGitLogout: 'Remove the saved ACM token on this PC. Environment and gh credentials remain active.',
    cloudRevoke: 'Revoke Google access and log out',
    cloudRevokeWarning: 'All PCs using this Google account with ACM will be signed out. Local credentials will be removed even if revocation fails.',
    cloudUnlink: 'Unlink',
    cloudUnlinkHint: 'Unlink this workspace and keep the files in the folder.',
    cloudUnlinked: 'Folder unlinked.',
    cloudLoggedOut: 'Saved ACM credentials removed on this PC.',
    cloudRevoked: 'Google access has been revoked.',
    cloudRevokeFailed: 'Local credentials were removed. Revocation was unconfirmed. Check ACM access in your Google account.',
    cloudConnected: 'Connected.',
    cloudDenied: 'Google authorization was denied.',
    cloudNeedAuth: 'Authentication required. Sign in again under connection settings.',
    cloudBusy: 'Another connection operation is running. Refresh when it finishes.',
    cloudNoClient: 'Configure a Google OAuth client on the server.',
    cloudBadProject: 'Check the project ID.',
    cloudAccountError: 'Operation failed. Check the target and permissions.',
    cloudProvider: 'Provider',
    cloudProject: 'Project',
    cloudTarget: 'Target',
    cloudState: 'State',
    cloudRevision: 'Revision',
    cloudPush: 'Push',
    cloudPull: 'Pull (Merge)',
    cloudStateInSync: 'In Sync',
    cloudStateLocalAhead: 'Local Ahead',
    cloudStateRemoteAhead: 'Remote Ahead',
    cloudStateNotUploaded: 'Not Uploaded',
    cloudStateError: 'Error',
    cloudPushDone: 'Cloud push completed (rev {rev}).',
    cloudPullDone: 'Cloud pull completed (merged {count}).',
    appTitleCompact: 'ACM Memory',
    cloudShort: 'Cloud',
    cloudUnset: 'Not configured',
    cloudBack: 'Back',
    cloudConnection: 'Connection',
    cloudProjects: 'Remote projects',
    cloudCurrent: 'Current',
    cloudLast: 'Last sync',
    cloudLocal: 'Local',
    cloudRemote: 'Remote',
    cloudCopy: 'Copy command',
    cloudCopied: 'Copied',
    cloudManual: 'Select and copy the command above.',
    cloudUntrusted: 'Trust this workspace in VS Code to sync.',
    cloudEmpty: 'No remote projects yet.',
    cloudPreview: 'Preview',
    cloudConfirm: 'Confirm',
    cloudConflict: 'Record conflicts',
    cloudOnlyLocal: 'Local only',
    cloudOnlyRemote: 'Remote only',
    cloudConfig: 'Settings',
    cloudFiles: 'Files',
    cloudMasked: 'Redacted',
    cloudPrefer: 'Resolve conflicts',
    cloudNewer: 'Most recent',
    cloudAllLocal: 'Always local',
    cloudAllRemote: 'Always remote',
    cloudHint: 'Most recent applies to records. Settings and files follow the sync direction.',
    cloudSame: 'No differences',
    cloudMore: 'more',
    cloudEqual: 'Same time',
    cloudMissing: 'Nothing to pull. Push first.',
    cloudStale: 'Preview unavailable. Refresh and try again.',
    cloudUploading: 'Records in upload',
    cloudReceiving: 'Records to merge',
    cloudNewerSide: 'Newer',
    cloudResolved: 'Conflicts resolved',
    cloudBusy: 'Syncing…',
    cloudTimeout: 'Request timed out. Refresh to check sync status before retrying.',
    cloudProfiles: 'Profiles',
    cloudProfilesHint: 'Push and Pull use the current profile. Switching replaces local memory with another profile.',
    cloudProfileDefault: 'Default',
    cloudProfileTarget: 'Profile',
    cloudProfileNew: 'New profile',
    cloudProfileClone: 'Clone',
    cloudProfileRename: 'Rename',
    cloudProfileSwitch: 'Switch',
    cloudProfileReset: 'Reset',
    cloudProfileDelete: 'Delete',
    cloudProfileName: 'Display name',
    cloudProfileNameOptional: 'Optional (ID is issued automatically)',
    cloudProfileSave: 'Save',
    cloudProfileKeep: 'This profile has no data yet. Local memory is kept and becomes its first Push.',
    cloudProfileReplace: 'Local memory will be backed up, then replaced with Rev {rev} of this profile.',
    cloudProfileVsPull: 'Switching is not a merge Pull: Pull merges remote changes of the current profile into local memory, while switching swaps local memory for another profile.',
    cloudProfileUnpushed: 'Local changes not pushed to "{name}" stay only in the backup. Push first to keep them in that profile.',
    cloudProfileResetHint: 'Every remote revision of this profile is removed. Local memory is not changed.',
    cloudProfileDeleteHint: 'This profile and its remote data are deleted. This cannot be undone.',
    cloudProfileCreated: 'Profile "{name}" created.',
    cloudProfileRenamed: 'Profile renamed to "{name}".',
    cloudProfileSwitched: 'Switched to "{name}". Backup: {backup}',
    cloudProfileResetDone: 'Remote data of "{name}" was emptied.',
    cloudProfileDeleted: 'Profile "{name}" deleted.',
    cloudProfileStale: 'Profiles changed in the meantime. The list was refreshed; try again.',
    cloudProfileForked: 'This profile has conflicting versions. Use Push to merge them before resetting or deleting it.',
    cloudProfileOutcomeUnknown: 'The remote change may have been applied. Refresh the profile list and check the result before trying again.',
    cloudProfileNotFound: 'The profile no longer exists. Refresh the list.',
    cloudProfileProtected: 'The default and current profiles cannot be deleted, and the default profile cannot be renamed.',
    cloudProfileBadName: 'Use a display name of 1-100 characters without control characters.',
    cloudProfileShared: 'This branch holds other data, so it cannot be deleted. Reset it instead.',
    cloudProfileBackupFailed: 'Could not create the backup before switching. Nothing was changed.',
    cloudProfileRecovery: 'Switching failed and local files could not be restored. Restore from the backup: {backup}',
    cloudProfileError: 'Profile operation failed.',
    cloudOtherProjects: 'Other remote projects',
    cloudOtherEmpty: 'No other projects in this storage.',
    newShort: 'New',
    targetsCount: '{count} targets',
    targetCountSingle: '1 target',
    notStartedMeta: 'not started',
    commitRequiresHint: 'Commit requires: acm commit',
    commitTask: 'Commit',
    commitAllReady: 'Commit All Ready ({count})',
    commitModalTitle: 'Commit Task',
    commitAllModalTitle: 'Commit All Ready Tasks',
    commitPreviewLoading: 'Loading commit preview...',
    commitFilesLabel: 'Files to commit',
    commitGroupsLabel: 'Ready tasks to commit',
    commitMessageLabel: 'Commit message',
    commitMessagePlaceholder: 'type(scope): [TSK-XXXXXX] summary',
    commitConfirmBtn: 'Commit',
    commitAllConfirmBtn: 'Commit All',
    committingBtn: 'Committing...',
    commitPreservedHint: '{count} unrelated changed file(s) will be left uncommitted.',
    commitSharedOnlyHint: 'These files are already shared; committing will archive the task with the current HEAD.',
    commitNoChangesHint: 'No matching changed files were found for this task. You can mark it done without a new commit.',
    commitAllNoReadyHint: 'There are no Ready tasks with changes to commit.',
    commitFallbackCompleteBtn: 'Mark Done Instead',
    commitHeldApprovable: 'Shared file changes need your review. Check the content below, then approve only if it belongs in this commit.',
    commitHeldBlocked: 'Shared file changes could not be separated for this task, so nothing can be committed yet.',
    commitHeldBundle: 'Changes of {codes} overlap and cannot be separated. To commit them, review the tasks as one commit.',
    commitHeldJoin: 'Changes of {code} and {target} overlap, and {target} is still in progress. You can hand all of {code} over so that it is committed together with {target} later.',
    commitHeldDefer: 'Check the content below. Nothing is committed now; all of {code} will go into the commit of {target}.',
    commitHeldJoined: 'Several tasks go into one commit. Check every change below, then approve only if all of them belong in it.',
    commitWaiting: '{code} is waiting to be committed together with {target}. Commit {target} when it is ready.',
    commitWaitingReady: '{code} is waiting to be committed together with {target}. {target} is ready, so you can commit both now.',
    commitDeferHint: 'Not committed now. It will be committed together with {target}.',
    commitDeferBtn: 'Commit Later with {code}',
    commitReleaseBtn: 'Stop Waiting',
    commitOpenTargetBtn: 'Review {code}',
    commitDeferredHint: 'Not included here because these tasks share one commit and need your review:',
    commitJoinSaved: '{code} will be committed together with {target}.',
    commitJoinReleased: '{code} no longer waits for {target}.',
    commitJoinLabel: 'Joint Commit',
    commitWithMeta: 'Waiting for {code}',
    commitWaitersMeta: 'Includes {codes}',
    commitHeldAll: 'Some tasks are held, so nothing was committed. Open each held task to review it.',
    commitHeldStale: 'The content or HEAD changed after you approved it. Review the current content again.',
    commitHoldIncluded: 'Added to the commit if approved',
    commitHoldLeft: 'Not committed; stays in the working tree',
    commitHoldLine: 'Near line {line}',
    commitHoldWhole: 'Whole file',
    commitHoldOmitted: '{count} more line(s) not shown. Full content: git diff -- "{file}"',
    commitApproveBtn: 'Approve Reviewed Changes',
    commitApprovedHint: 'Includes the shared file changes you approved.',
    commitBundleBtn: 'Review Together with {code}',
    commitBundleHint: '{codes} will be committed together and all marked done.',
    commitBundleUnneeded: 'These tasks have no overlapping changes. Commit each one separately.',
    commitBundleCancelBtn: 'Back to {code} Only',
    commitOpenHeldBtn: 'Review This Task',
    commitSuccessSingle: 'Committed {code} ({sha}) and marked it done.',
    commitSuccessAll: 'Committed {count} Ready task(s).',
    ideThemeSynced: 'Synced with IDE theme & CSS variables',
    storageSqliteBadge: 'SQLite · {size}',
    storageMarkdownBadge: 'Markdown',
    viewTask: 'View',
    cleanupDismiss: 'Dismiss',
    cleanupDismissHint: 'Hide these suggestions without changing task status',
    openWorkspace: 'Open Workspace',
    openWorkspaceBtn: 'Open Folder',
    openWorkspacePlaceholder: 'Enter absolute project path (e.g. C:\\Work\\my-app)',
    openWorkspaceSubmit: 'Open',
    openWorkspaceHint: 'Enter the absolute path of a project folder to inspect its ACM memory.',
    workspaceOpened: 'Switched workspace to {name}.',
    autoRefresh: 'Auto-Refresh',
    autoRefreshOn: 'Auto-Refresh: On',
    autoRefreshOff: 'Auto-Refresh: Off',
    autoRefreshStateOn: 'On ({sec}s)',
    autoRefreshStateOff: 'Off',
    autoRefreshInterval: 'every {sec}s',
    autoRefreshTurnOn: 'Turn on Auto-Refresh',
    autoRefreshTurnOff: 'Turn off Auto-Refresh',
    lastSyncedLabel: 'Last Updated',
    copyRunPrompt: 'Copy Run Prompt',
    copyResumePrompt: 'Copy Resume Prompt',
    runPromptCopied: 'Copied execution prompt for {code}. Paste it into a conversation to run.',
    copyPromptFailed: 'Failed to copy execution prompt to clipboard.',
    globalViewRunHint: 'Direct chat dispatch and file open are unavailable in the global sidebar view. Copy the prompt into a conversation, or open ACM Memory in a conversation Side Panel.',
    localViewRunHint: 'Copy this prompt and paste it into your AI agent conversation to run or resume the task.',
    openFileUnsupportedHint: 'This host surface does not support opening workspace files directly. Use Copy to copy the file path instead.',
    openFileFailedHint: 'Could not open "{path}" in the side pane. Verify the file exists or use Copy instead.',
    mirrorLabel: 'Mirror',
    mirrorStatusActive: 'Active',
    mirrorStatusActiveHist: 'Active ({count} hist)',
    mirrorStatusDisabled: 'Disabled',
    mirrorStatusUnhealthy: 'Check required',
    mirrorStatusNone: 'Not synced',
    globalPatternsLabel: 'Global',
    globalPatternsCount: '{active} active',
    externalDbTag: 'external',
    scopeProject: 'Project',
    scopeThisProject: 'This Project',
    scopeProjectGlobal: '+ Global',
    scopeGlobal: 'Global',
    scopeAllProjects: 'All Projects',
    sourceLabel: 'Source',
    sourceGlobalBadge: 'Global',
    sourceMirrorBadge: 'Mirror',
    sourceExternalReadOnlyHint: 'Global or cross-project mirror records are read-only here. Switch workspace to edit project records.',
    viewModeLabel: 'Task View Mode',
    viewModeGrouped: 'Grouped',
    viewModeFlat: 'Flat',
    sortLabel: 'Sort Order',
    sortUpdated: 'Last Changed',
    sortCreated: 'Created',
    expandGroup: 'Expand group',
    collapseGroup: 'Collapse group',
    subtasksProgressTitle: '{done} of {total} subtasks done',
    groupLabel: 'Group',
    addSubtask: 'Add Subtask',
    subtasksTitle: 'Subtasks',
    moveSubtaskUp: 'Move up',
    moveSubtaskDown: 'Move down',
    dragSubtaskHint: 'Drag to reorder',
    resetSubtaskOrder: 'Reset Order',
    subtasksReordered: 'Subtask order updated.',
    subtaskOrderReset: 'Subtask order reset to default.',
    allSubtasksDoneTitle: 'All subtasks are complete',
    allSubtasksDoneHint: 'All {total} subtask(s) are done. You can mark this parent task as complete.',
    completeParentTask: 'Mark Parent Done',
    fieldGroup: 'Group (optional)',
    fieldGroupPlaceholder: 'e.g. Auth Refactor',
    fieldParent: 'Parent Task (optional)',
    fieldParentNone: '(None — standalone task)',
    fieldParentHasChildrenHint: 'Tasks with subtasks cannot be nested under another parent.',
    deleteDetachSubtasksNotice: '{count} linked subtask(s) will NOT be deleted and will become standalone tasks.',
    openInEditor: 'Open in Editor',
    hostBridgeUnavailable: 'The host bridge is unavailable in this viewer surface. Reopen the ACM view.',
    openInEditorFailed: 'Could not open the viewer in an editor tab.',
    exportSaved: 'Saved export to {path}.',
    exportFailed: 'Export failed: {error}',
    vscodeRunHint: 'Review and send the prompt yourself. Automatic linking requires an active submission hook and a session ID. Send within 10 minutes.',
    runInAgentSession: 'New {agent} Session',
    chooseAgent: 'Choose agent',
    agentUnavailable: 'Not installed',
    linkedSessions: 'Linked sessions',
    archivePane: {
      capacity: 'Storage limit (MiB)', duration: 'Retention (days)', applyFirst: 'Apply the policy before previewing cleanup.',
      settings: 'Session storage settings', loading: 'Loading…', close: 'Close',
      title: 'Session storage and sharing', project: 'Project', mode: 'Mode', overflow: 'When full',
      light: 'Light', balanced: 'Balanced', full: 'Full', custom: 'Custom', days: 'days', maxMiB: 'MiB',
      stop: 'Stop collecting', oldest: 'Remove oldest first', apply: 'Apply project policy', cleanup: 'Review cleanup',
      transcript: 'Transcript', patch: 'Patch', artifact: 'File copy', none: 'No local copies',
      save: 'Save transcript', remove: 'Review session deletion', free: 'Space to reclaim', confirm: 'Delete listed copies',
      warning: 'Full mode and custom transcript capture save raw records at session end. Local copies may contain secrets. Cleanup never deletes agent originals.',
      share: 'Prepare handoff summary', preview: 'Review sanitized text', approve: 'Approve and prepare text', cancel: 'Cancel',
      requirements: 'Requirements', decisions: 'Decisions', failures: 'Failures', completed: 'Completed',
      verification: 'Verification', remaining: 'Remaining', next: 'Next', excerpt: 'Excerpt',
      success: 'Saved changes.', error: 'Check the source, storage limits and latest preview.',
    },
    handoffTitle: 'Continue with another agent', handoffPreview: 'Review handoff',
    handoffCopy: 'Copy handoff', handoffCopied: 'Copied', handoffFailed: 'Could not copy the handoff.',
    handoffChanged: 'The handoff changed. Review the latest version before continuing.',
    handoffWarning: 'Check updated or unverified information before sending.',
    handoffReasons: { baseline_unknown: 'No baseline', commit_changed: 'Commit changed', branch_changed: 'Branch changed',
      commit_unknown: 'Unknown commit', branch_unknown: 'Unknown branch', file_changed: 'File changed',
      file_missing: 'File missing', file_unknown: 'File not verified' },
    handoffShort: 'Some details were omitted to fit the size limit.',
    fileHistory: 'File history', targetCandidates: 'Targets candidates',
    fileLabels: { create: 'Created', modify: 'Modified', delete: 'Deleted', reference: 'Read', confirmed: 'Confirmed', estimated: 'Estimated', unknown: 'Unknown', overlap: 'Overlap', output: 'Artifact' },
    mcpActivity: 'Working via MCP · Cannot resume',
    sessionActivity: 'Last activity',
    sessionMissingDirectory: 'Previous directory missing. Resume uses the current project.',
    sessionOpen: 'Open session',
    sessionOpened: 'Asked {agent} to open the session.',
    sessionResume: 'Resume in terminal',
    sessionCopy: 'Copy command',
    sessionUnavailable: 'CLI not found on PATH',
    sessionUnsupported: 'Resume unavailable',
    sessionMissingTranscript: 'Original transcript not found. Resume may fail.',
    sessionSent: 'Resume command sent to the terminal.',
    sessionFailed: 'Could not launch the session. Try copying the command.',
    sessionCopied: 'Command copied. Run it in the project directory.',
    agentNotInstalled: '{agent} is not installed.',
    agentSessionOpened: 'Opened a new {agent} session with the prompt for {code}. Review it and send.',
    codexExistingDraft: 'Codex already has a draft. Save it and clear the input before trying again.',
    codexSidebarUnavailable: 'Could not verify the Codex input. Check the sidebar before retrying or use Copy Run Prompt.',
    agentSessionFailedCopied: 'Could not open {agent}. Copied the prompt for {code} to the clipboard instead.',
    agentSessionFailed: 'Could not open {agent} for {code}.',
  },
  ko: {
    appTitle: 'ACM 로컬 뷰어',
    snapshotBadge: '스냅샷 (읽기 전용)',
    readOnlyBadge: '읽기 전용',
    searchPlaceholder: '코드, 제목, 키워드 검색...',
    refresh: '새로고침',
    theme: '테마',
    viewerSettings: '뷰어 설정',
    settingsBack: '메뉴로 돌아가기',
    settingsSession: '이번 세션에만 적용됩니다.',
    settingsLocal: '이 뷰어에서 여는 모든 프로젝트에 적용됩니다.',
    settingsApply: '숫자 적용',
    settingsDefaults: '프로젝트 기본값 사용',
    settingsNumbers: '비워 두면 표시된 프로젝트 기본값을 사용합니다.',
    autoRefreshIntervalSec: '갱신 주기(초)',
    listInitialSize: '처음 표시할 건수',
    listPageSize: '더보기 건수',
    settingsLight: '라이트',
    settingsDark: '다크',
    compact: '정리',
    exportJson: 'JSON 저장',
    exportHtml: 'HTML 저장',
    newTask: '+ 새 태스크',
    tabTasks: '태스크',
    tabPatterns: '패턴',
    tabAdrs: 'ADR',
    tabArchive: '아카이브',
    filterAll: '전체',
    filterActive: '활성',
    filterReady: '커밋 대기',
    filterUnpushed: '커밋 완료',
    filterDone: '완료',
    itemsShown: '{count}건 표시',
    itemsShownOfTotal: '{total}건 중 {shown}건 표시',
    loadMore: '{count}건 더보기',
    noItems: '일치하는 레코드가 없습니다.',
    selectHint: '항목을 선택하면 상세 정보가 표시됩니다.',
    copyId: 'ID 복사',
    copyPath: '복사',
    openFile: '열기',
    copied: '복사됨',
    editTask: '태스크 편집',
    purpose: '목적',
    results: '수행 결과',
    targets: '대상 영역',
    summary: '요약',
    symptom: '문제/증상',
    solution: '해결 패턴',
    relatedFiles: '관련 파일',
    tags: '태그',
    context: '배경 및 맥락',
    decision: '아키텍처 결정',
    impact: '예상 영향',
    relatedArea: '관련 영역',
    commitSha: '커밋',
    openCommit: '원격 저장소에서 커밋 {sha} 열기',
    openCommitFailed: '커밋 페이지를 열 수 없습니다: {url}',
    pushStateLabel: '푸시',
    pushPendingValue: '푸시 대기 (푸시 후 링크 연결)',
    owner: '담당자',
    author: '작성자',
    accessCount: '조회수',
    archivedAt: '아카이브 일시',
    updatedAt: '최종 변경 일시',
    createdAt: '생성 일시',
    completedAt: '완료 일시',
    retentionLabel: 'FTS {days}일 · 투영 {limit}건',
    modalCreateTitle: '새 태스크 등록',
    modalEditTitle: '태스크 편집',
    fieldTitle: '제목',
    fieldStatus: '상태',
    fieldPurpose: '목적 (Purpose)',
    fieldResults: '수행 결과 (줄바꿈으로 항목 구분)',
    fieldTargets: '대상 경로 (줄바꿈으로 파일 구분)',
    fieldOwner: '담당자 (선택)',
    doneHint: '완료(Done) 전환은 명시적 Git 커밋(acm commit)으로만 수행할 수 있습니다.',
    cancel: '취소',
    save: '저장',
    compactTitle: 'DB 정리 미리보기 (Dry-Run)',
    compactLoading: '보존 정책 대상 분석 중...',
    compactSummary: '아카이브 대상 태스크: {tasks}건 | sync_log 정리: {logs}건 | 현재 DB: {size}',
    compactConfirm: '정리 실행',
    compactDone: '정리 완료: 태스크 {tasks}건 아카이브, sync_log {logs}건 정리, {reclaimed} 회수.',
    compactSkipped: 'Markdown 저장소 모드에서는 DB 정리가 생략됩니다.',
    statusTodo: '대기 (Todo)',
    statusInProgress: '진행 중 (In Progress)',
    statusPaused: '보류 (Paused)',
    statusReady: '커밋 대기 (Ready)',
    previousRecord: '이전 기록',
    nextRecord: '다음 기록',
    backToRecord: '{code}로 돌아가기',
    backToList: '목록으로 돌아가기',
    listShort: '목록',
    openCurrentList: '현재 기록을 목록에서 보기',
    editShort: '편집',
    moreActions: '더보기',
    clearSearch: '검색 초기화',
    groupInProgress: '진행 중',
    groupReady: '커밋 대기',
    groupUnpushed: '커밋 완료 (푸시 대기)',
    groupTodo: '대기',
    groupPaused: '보류',
    groupDone: '완료',
    storageLabel: '저장소',
    retentionTitle: '보존 정책',
    modeThemeDark: '다크 모드로 전환',
    modeThemeLight: '라이트 모드로 전환',
    statusChange: '상태',
    readyIncompleteHint: '커밋 대기(Ready) 전환에는 목적, 수행 결과, 대상 영역 3요소가 필요합니다. 편집 창에서 보완하세요.',
    openEditor: '편집 창 열기',
    keyboardHint: '/ 검색 · j/k 이동 · Esc 뒤로',
    category: '카테고리',
    relatedTask: '연관 태스크',
    relatedRecords: '연관 기록',
    taskBacklinks: '이 태스크를 참조한 작업',
    references: '참고',
    referencedBy: '이 작업을 참조',
    mutualReference: '상호 참조',
    relatedMissing: '현재 프로젝트에서 {code} 기록을 찾을 수 없습니다.',
    branch: '브랜치',
    date: '일자',
    deleteTask: '삭제',
    deleteModalTitle: '태스크 삭제 재확인',
    deleteNonRevertNotice:
      'ACM 태스크 삭제는 태스크 기록만 삭제하며, 실제 코드 변경 사항이나 Git 커밋은 원복되지 않습니다.',
    deleteDoneWarning:
      '이 태스크는 이미 완료 상태입니다. 삭제하면 ACM 기록에서 제거되며 실제 Git 커밋은 유지됩니다.',
    deleteConfirmBtn: '기록 삭제 확인',
    taskDeleted: '태스크 기록 {code}을(를) 삭제했습니다 (코드 및 Git 커밋은 원복되지 않음).',
    cleanupBannerTitle: '정리 제안 ({count}건)',
    cleanupCardTitle: '정리 제안',
    completeTask: '완료 처리',
    completeModalTitle: '태스크 완료 처리 확인',
    completeConfirmHint:
      '새 Git 커밋을 생성하지 않고 이 태스크 기록을 완료(done) 상태로 전환합니다. 커밋 SHA를 입력하면 [커밋 대기] 상태이고 이 저장소에 실제 커밋이 있어야 하며, SHA가 없으면 완료 사유를 입력해야 합니다(하위 태스크가 모두 완료된 상위 태스크는 생략 가능).',
    completeCommitShaLabel: '커밋 SHA (선택)',
    completeReasonLabel: '완료 사유',
    completeReasonPlaceholder: '예: 사용자 확인을 마친 비Git 작업 / 조사 완료',
    completeConfirmBtn: '완료 처리 확인',
    taskCompletedBanner: '태스크 {code}을(를) 완료 처리했습니다.',
    archiveTask: '아카이브로 이동',
    archiveModalTitle: '태스크 아카이브 이동 확인',
    archiveConfirmHint:
      '완료된 태스크를 지금 아카이브로 옮깁니다. 태스크 목록에서는 빠지지만 아카이브 목록·검색·상세에서 계속 조회할 수 있으며, 상태·ID·본문·커밋 정보와 연결 기록은 그대로 유지됩니다.',
    archiveConfirmBtn: '아카이브로 이동',
    taskArchivedBanner: '태스크 {code}을(를) 아카이브로 옮겼습니다.',
    pauseFirstToDelete: '보류로 전환',
    runTask: '진행',
    resumeTask: '재개',
    runTaskNewChat: '새 대화로 진행',
    runningTask: '전송 중...',
    taskDispatchedCurrent: '태스크 {code} 실행 요청을 현재 대화로 전송했습니다.',
    taskDispatchedNew: '태스크 {code} 실행을 새 대화로 시작했습니다.',
    versionLabel: '버전',
    workspace: '워크스페이스',
    switchWorkspace: '워크스페이스 전환',
    wsNotInstalled: 'ACM 미설치',
    wsGroupIde: '열린 폴더',
    wsGroupRecent: '최근 프로젝트',
    filterTitle: '필터',
    filterStatusLabel: '상태',
    filterScopeLabel: '범위',
    filterSearchScopeLabel: '검색 범위',
    filterQueryLabel: '검색',
    searchOpen: '검색',
    searchClose: '검색 닫기',
    activeFiltersLabel: '적용된 조건',
    clearFilterPill: '{label} 조건 해제',
    uninitializedBanner:
      '이 폴더에는 ACM이 초기화되지 않았습니다. 쓰기 기능이 제한됩니다 ("npx -y agent-context-memory init" 실행 필요).',
    noWorkspaceHint:
      '열려 있는 ACM 프로젝트 워크스페이스가 감지되지 않았습니다. 프로젝트 폴더를 열어주세요.',
    cloudSync: '클라우드 동기화',
    cloudTitle: 'ACM 클라우드 동기화',
    cloudLoading: '클라우드 동기화 상태를 확인하는 중...',
    cloudUnconfigured: '이 워크스페이스에 클라우드 동기화가 설정되지 않았습니다.',
    cloudUnconfiguredHint: '아래 연결 설정을 사용하거나 터미널에서 다음 명령을 실행하세요.',
    cloudSetup: '연결 설정',
    cloudConnect: '연결',
    cloudReplace: '연결하면 현재 워크스페이스의 동기화 대상이 변경됩니다.',
    cloudAuto: '비워 두면 자동 지정',
    cloudFolder: '로컬 폴더 절대 경로',
    cloudRepo: '비공개 저장소',
    cloudBranch: '브랜치',
    cloudCreateRepo: '저장소가 없으면 비공개로 생성',
    cloudToken: 'GitHub 토큰 (선택)',
    cloudGitAuth: '토큰 없이 연결하려면 서버의 저장된 인증, 환경 변수 또는 gh 인증이 필요합니다.',
    cloudBrowser: '필요하면 서버 PC의 브라우저에서 Google 승인을 요청합니다.',
    cloudWaiting: '브라우저에서 Google 승인을 완료하세요. 최대 5분간 기다립니다.',
    cloudLogout: '로그아웃',
    cloudLocalLogout: '기본값은 이 PC에서만 로그아웃합니다. 이 PC의 모든 ACM 워크스페이스에 적용됩니다.',
    cloudGitLogout: '이 PC의 ACM 저장 토큰을 삭제합니다. 환경 변수와 gh 인증은 유지됩니다.',
    cloudRevoke: 'Google 승인 철회 및 로그아웃',
    cloudRevokeWarning: '같은 Google 계정으로 ACM을 사용하는 모든 PC에서 로그아웃됩니다. 철회에 실패해도 이 PC의 인증 정보는 삭제됩니다.',
    cloudUnlink: '연결 해제',
    cloudUnlinkHint: '이 워크스페이스의 연결을 해제합니다. 폴더의 파일은 유지됩니다.',
    cloudUnlinked: '폴더 연결을 해제했습니다.',
    cloudLoggedOut: '이 PC에서 ACM에 저장한 인증 정보를 삭제했습니다.',
    cloudRevoked: 'Google 승인이 철회되었습니다.',
    cloudRevokeFailed: '이 PC의 인증 정보는 삭제했지만 철회를 확인하지 못했습니다. Google 계정에서 ACM 승인을 확인하세요.',
    cloudConnected: '연결했습니다.',
    cloudDenied: 'Google 승인이 거부되었습니다.',
    cloudNeedAuth: '인증이 필요합니다. 연결 설정에서 다시 로그인하세요.',
    cloudBusy: '다른 연결 작업이 진행 중입니다. 완료 후 새로고침하세요.',
    cloudNoClient: '서버에 Google OAuth 클라이언트 설정이 필요합니다.',
    cloudBadProject: '프로젝트 ID를 확인하세요.',
    cloudAccountError: '작업에 실패했습니다. 연결 대상과 접근 권한을 확인하세요.',
    cloudProvider: '프로바이더',
    cloudProject: '프로젝트',
    cloudTarget: '대상',
    cloudState: '상태',
    cloudRevision: '리비전',
    cloudPush: 'Push (업로드)',
    cloudPull: 'Pull (병합)',
    cloudStateInSync: '동기화됨',
    cloudStateLocalAhead: '로컬 앞섬',
    cloudStateRemoteAhead: '원격 앞섬',
    cloudStateNotUploaded: '미업로드',
    cloudStateError: '오류',
    cloudPushDone: '클라우드 Push 완료 (rev {rev}).',
    cloudPullDone: '클라우드 Pull 완료 (병합 {count}건).',
    appTitleCompact: 'ACM 메모리',
    cloudShort: '클라우드',
    cloudUnset: '미설정',
    cloudBack: '돌아가기',
    cloudConnection: '연결',
    cloudProjects: '원격 프로젝트',
    cloudCurrent: '현재 프로젝트',
    cloudLast: '마지막 동기화',
    cloudLocal: '로컬',
    cloudRemote: '원격',
    cloudCopy: '명령 복사',
    cloudCopied: '복사 완료',
    cloudManual: '위 명령을 직접 선택해 복사하세요.',
    cloudUntrusted: '동기화하려면 VS Code에서 워크스페이스를 신뢰해야 합니다.',
    cloudEmpty: '원격 프로젝트가 없습니다.',
    cloudPreview: '미리보기',
    cloudConfirm: '실행',
    cloudConflict: '레코드 충돌',
    cloudOnlyLocal: '로컬에만 있음',
    cloudOnlyRemote: '원격에만 있음',
    cloudConfig: '설정',
    cloudFiles: '파일',
    cloudMasked: '민감정보 마스킹',
    cloudPrefer: '충돌 시 우선할 쪽',
    cloudNewer: '최근 수정 우선',
    cloudAllLocal: '모두 로컬',
    cloudAllRemote: '모두 원격',
    cloudHint: '최근 수정 우선은 레코드에 적용합니다. 설정·파일은 Push 시 로컬, Pull 시 원격을 따릅니다.',
    cloudSame: '차이 없음',
    cloudMore: '개 더 있음',
    cloudEqual: '동일 시각',
    cloudMissing: '가져올 데이터가 없습니다. 먼저 Push하세요.',
    cloudStale: '미리보기를 확인할 수 없습니다. 새로고침 후 다시 시도하세요.',
    cloudUploading: '업로드할 레코드',
    cloudReceiving: '가져올 레코드',
    cloudNewerSide: '최신',
    cloudResolved: '충돌 해결',
    cloudBusy: '동기화 중…',
    cloudTimeout: '요청 시간이 초과되었습니다. 다시 시도하기 전에 새로고침으로 동기화 상태를 확인하세요.',
    cloudProfiles: '프로필',
    cloudProfilesHint: 'Push와 Pull은 현재 프로필을 대상으로 합니다. 전환하면 로컬 메모리가 다른 프로필로 교체됩니다.',
    cloudProfileDefault: '기본',
    cloudProfileTarget: '프로필',
    cloudProfileNew: '새 프로필',
    cloudProfileClone: '복제',
    cloudProfileRename: '이름 변경',
    cloudProfileSwitch: '전환',
    cloudProfileReset: '초기화',
    cloudProfileDelete: '삭제',
    cloudProfileName: '표시 이름',
    cloudProfileNameOptional: '선택 사항 (ID는 자동 발급)',
    cloudProfileSave: '저장',
    cloudProfileKeep: '이 프로필에는 아직 데이터가 없습니다. 로컬 메모리를 유지하며 다음 Push가 첫 데이터가 됩니다.',
    cloudProfileReplace: '로컬 메모리를 백업한 뒤 이 프로필의 Rev {rev}(으)로 교체합니다.',
    cloudProfileVsPull: '전환은 병합 Pull과 다릅니다. Pull은 현재 프로필의 원격 변경을 로컬에 합치고, 전환은 로컬 메모리를 다른 프로필로 바꿉니다.',
    cloudProfileUnpushed: '"{name}"에 Push하지 않은 로컬 변경은 백업에만 남습니다. 그 프로필에 남기려면 먼저 Push하세요.',
    cloudProfileResetHint: '이 프로필의 원격 리비전이 모두 삭제됩니다. 로컬 메모리는 변경되지 않습니다.',
    cloudProfileDeleteHint: '이 프로필과 원격 데이터를 삭제합니다. 되돌릴 수 없습니다.',
    cloudProfileCreated: '프로필 "{name}"을(를) 만들었습니다.',
    cloudProfileRenamed: '프로필 이름을 "{name}"(으)로 바꿨습니다.',
    cloudProfileSwitched: '"{name}"(으)로 전환했습니다. 백업: {backup}',
    cloudProfileResetDone: '"{name}"의 원격 데이터를 비웠습니다.',
    cloudProfileDeleted: '프로필 "{name}"을(를) 삭제했습니다.',
    cloudProfileStale: '그사이 프로필 상태가 바뀌어 목록을 새로 고쳤습니다. 다시 시도하세요.',
    cloudProfileForked: '프로필이 여러 버전으로 나뉘었습니다. 해당 프로필에서 Push로 병합한 뒤 초기화하거나 삭제하세요.',
    cloudProfileOutcomeUnknown: '원격 변경이 이미 적용됐을 수 있습니다. 다시 시도하기 전에 프로필 목록을 새로 고쳐 결과를 확인하세요.',
    cloudProfileNotFound: '프로필이 더 이상 없습니다. 목록을 새로 고치세요.',
    cloudProfileProtected: '기본·현재 프로필은 삭제할 수 없고, 기본 프로필은 이름을 바꿀 수 없습니다.',
    cloudProfileBadName: '표시 이름은 제어 문자 없이 1~100자로 입력하세요.',
    cloudProfileShared: '다른 데이터가 있는 브랜치라 삭제할 수 없습니다. 대신 초기화하세요.',
    cloudProfileBackupFailed: '전환 전 백업을 만들지 못했습니다. 아무것도 변경하지 않았습니다.',
    cloudProfileRecovery: '전환에 실패했고 로컬 파일을 복구하지 못했습니다. 백업에서 복원하세요: {backup}',
    cloudProfileError: '프로필 작업에 실패했습니다.',
    cloudOtherProjects: '다른 원격 프로젝트',
    cloudOtherEmpty: '이 저장소에 다른 프로젝트가 없습니다.',
    newShort: '새 작업',
    targetsCount: '대상 {count}건',
    targetCountSingle: '대상 1건',
    notStartedMeta: '시작 전',
    commitRequiresHint: '커밋 실행 필요: acm commit',
    commitTask: '커밋',
    commitAllReady: 'Ready 전체 커밋 ({count})',
    commitModalTitle: '태스크 커밋',
    commitAllModalTitle: 'Ready 태스크 전체 커밋',
    commitPreviewLoading: '커밋 미리보기를 불러오는 중...',
    commitFilesLabel: '커밋 대상 파일',
    commitGroupsLabel: '커밋할 Ready 태스크',
    commitMessageLabel: '커밋 메시지',
    commitMessagePlaceholder: 'type(scope): [TSK-XXXXXX] 요약',
    commitConfirmBtn: '커밋',
    commitAllConfirmBtn: '전체 커밋',
    committingBtn: '커밋 중...',
    commitPreservedHint: '관련 없는 변경 파일 {count}개는 커밋하지 않고 그대로 유지됩니다.',
    commitSharedOnlyHint: '이미 공유된 파일이므로 현재 HEAD 기준으로 태스크를 완료 처리합니다.',
    commitNoChangesHint: '이 태스크와 매칭되는 변경 파일이 없습니다. 새 커밋 없이 완료 처리할 수 있습니다.',
    commitAllNoReadyHint: '커밋할 변경이 있는 Ready 태스크가 없습니다.',
    commitFallbackCompleteBtn: '대신 완료 처리',
    commitHeldApprovable: '공유 파일에 확인이 필요한 변경이 있습니다. 아래 내용을 확인하고 이 커밋에 포함할 변경이 맞을 때만 승인하세요.',
    commitHeldBlocked: '공유 파일의 변경을 이 태스크만으로 나눌 수 없어 아직 커밋할 수 없습니다.',
    commitHeldBundle: '{codes}의 변경이 겹쳐 나눌 수 없습니다. 커밋하려면 태스크를 묶어서 확인하세요.',
    commitHeldJoin: '{code}와 {target}의 변경이 겹치고 {target}는 아직 진행 중입니다. {code} 전체를 넘겨 나중에 {target}와 함께 커밋할 수 있습니다.',
    commitHeldDefer: '아래 내용을 확인하세요. 지금은 커밋하지 않고 {code} 전체를 {target}의 커밋에 넣습니다.',
    commitHeldJoined: '여러 태스크를 한 커밋으로 처리합니다. 아래 변경을 모두 확인하고 이 커밋에 포함할 변경이 맞을 때만 승인하세요.',
    commitWaiting: '{code}는 {target}와 함께 커밋 대기 중입니다. {target}가 준비되면 {target}를 커밋하세요.',
    commitWaitingReady: '{code}는 {target}와 함께 커밋 대기 중입니다. {target}가 준비되어 지금 함께 커밋할 수 있습니다.',
    commitDeferHint: '지금은 커밋하지 않고 {target}를 커밋할 때 함께 처리합니다.',
    commitDeferBtn: '{code}와 함께 커밋 대기',
    commitReleaseBtn: '대기 풀기',
    commitOpenTargetBtn: '{code} 확인',
    commitDeferredHint: '아래 태스크는 한 커밋으로 처리하기 전에 내용을 확인해야 하므로 여기서 제외했습니다.',
    commitJoinSaved: '{code} 태스크를 {target}와 함께 커밋하도록 등록했습니다.',
    commitJoinReleased: '{code}와 {target}의 함께 커밋 대기를 풀었습니다.',
    commitJoinLabel: '함께 커밋',
    commitWithMeta: '{code}와 커밋 대기',
    commitWaitersMeta: '{codes} 포함 예정',
    commitHeldAll: '보류된 태스크가 있어 아무것도 커밋하지 않았습니다. 보류된 태스크를 하나씩 열어 확인하세요.',
    commitHeldStale: '승인한 뒤 파일이나 HEAD가 바뀌었습니다. 현재 내용을 다시 확인하세요.',
    commitHoldIncluded: '승인하면 커밋에 포함',
    commitHoldLeft: '커밋하지 않고 작업 트리에 유지',
    commitHoldLine: '{line}행 부근',
    commitHoldWhole: '파일 전체',
    commitHoldOmitted: '{count}줄을 더 표시하지 않았습니다. 전체 내용: git diff -- "{file}"',
    commitApproveBtn: '확인한 구간 승인',
    commitApprovedHint: '승인한 공유 파일 변경이 포함됩니다.',
    commitBundleBtn: '{code}와 묶어서 확인',
    commitBundleHint: '{codes}를 한 커밋으로 처리하고 모두 완료합니다.',
    commitBundleUnneeded: '태스크의 변경이 겹치지 않습니다. 각각 커밋하세요.',
    commitBundleCancelBtn: '{code}만 확인',
    commitOpenHeldBtn: '이 태스크 확인',
    commitSuccessSingle: '{code} 태스크를 커밋({sha})하고 완료 처리했습니다.',
    commitSuccessAll: 'Ready 태스크 {count}건을 커밋했습니다.',
    ideThemeSynced: 'IDE 테마 및 CSS 변수와 실시간 동기화됨',
    storageSqliteBadge: 'SQLite · {size}',
    storageMarkdownBadge: 'Markdown',
    viewTask: '보기',
    cleanupDismiss: '닫기',
    cleanupDismissHint: '태스크 상태를 바꾸지 않고 이 제안을 숨깁니다',
    openWorkspace: '워크스페이스 열기',
    openWorkspaceBtn: '폴더 열기',
    openWorkspacePlaceholder: '프로젝트 절대 경로 입력 (예: C:\\Work\\my-app)',
    openWorkspaceSubmit: '열기',
    openWorkspaceHint: 'ACM 메모리를 조회할 프로젝트 폴더의 절대 경로를 입력하세요.',
    workspaceOpened: '워크스페이스를 {name}(으)로 전환했습니다.',
    autoRefresh: '자동 갱신',
    autoRefreshOn: '자동 갱신: 켜짐',
    autoRefreshOff: '자동 갱신: 꺼짐',
    autoRefreshStateOn: '켜짐 ({sec}초)',
    autoRefreshStateOff: '꺼짐',
    autoRefreshInterval: '{sec}초마다 갱신',
    autoRefreshTurnOn: '자동 갱신 켜기',
    autoRefreshTurnOff: '자동 갱신 끄기',
    lastSyncedLabel: '최종 갱신',
    copyRunPrompt: '실행 프롬프트 복사',
    copyResumePrompt: '재개 프롬프트 복사',
    runPromptCopied: '태스크 {code} 실행 프롬프트를 복사했습니다. 대화창에 붙여넣어 실행하세요.',
    copyPromptFailed: '실행 프롬프트를 클립보드에 복사하지 못했습니다.',
    globalViewRunHint: '전역 사이드바 뷰에서는 대화 직접 전송과 파일 열기가 지원되지 않습니다. 프롬프트를 복사해 대화창에 붙여넣거나 대화 내 Side Panel에서 바로 실행하세요.',
    localViewRunHint: '프롬프트를 복사해 AI 에이전트 대화창에 붙여넣어 태스크를 실행하거나 재개하세요.',
    openFileUnsupportedHint: '현재 호스트 표면에서는 워크스페이스 파일 직접 열기를 지원하지 않습니다. 복사 버튼으로 경로를 복사해 사용하세요.',
    openFileFailedHint: '사이드 패널에서 "{path}" 파일을 열지 못했습니다. 파일 존재 여부를 확인하거나 복사 버튼을 사용하세요.',
    mirrorLabel: '미러',
    mirrorStatusActive: '활성',
    mirrorStatusActiveHist: '활성 (이력 {count}건)',
    mirrorStatusDisabled: '비활성',
    mirrorStatusUnhealthy: '점검 필요',
    mirrorStatusNone: '미생성',
    globalPatternsLabel: '전역 패턴',
    globalPatternsCount: '{active}건',
    externalDbTag: '외부',
    scopeProject: '현재 프로젝트',
    scopeThisProject: '현재 프로젝트',
    scopeProjectGlobal: '+ 전역',
    scopeGlobal: '전역만',
    scopeAllProjects: '전체 프로젝트',
    sourceLabel: '출처',
    sourceGlobalBadge: '전역',
    sourceMirrorBadge: '미러',
    sourceExternalReadOnlyHint: '전역 또는 타 프로젝트 미러 레코드는 읽기 전용입니다. 수정하려면 해당 워크스페이스로 전환하세요.',
    viewModeLabel: '태스크 보기 방식',
    viewModeGrouped: '그룹',
    viewModeFlat: '목록',
    sortLabel: '정렬 기준',
    sortUpdated: '최종 변경 일시',
    sortCreated: '생성 일시',
    expandGroup: '그룹 펼치기',
    collapseGroup: '그룹 접기',
    subtasksProgressTitle: '서브태스크 {total}건 중 {done}건 완료',
    groupLabel: '그룹',
    addSubtask: '서브태스크 추가',
    subtasksTitle: '서브태스크',
    moveSubtaskUp: '위로 이동',
    moveSubtaskDown: '아래로 이동',
    dragSubtaskHint: '드래그하여 순서 변경',
    resetSubtaskOrder: '순서 초기화',
    subtasksReordered: '서브태스크 순서를 변경했습니다.',
    subtaskOrderReset: '서브태스크 순서를 기본값으로 되돌렸습니다.',
    allSubtasksDoneTitle: '모든 서브태스크가 완료되었습니다',
    allSubtasksDoneHint: '하위 서브태스크 {total}건이 모두 완료되었습니다. 상위 태스크를 완료 처리할 수 있습니다.',
    completeParentTask: '상위 태스크 완료 처리',
    fieldGroup: '그룹명 (선택)',
    fieldGroupPlaceholder: '예: 인증 리팩토링',
    fieldParent: '상위 태스크 (선택)',
    fieldParentNone: '(없음 — 독립 태스크)',
    fieldParentHasChildrenHint: '하위 서브태스크를 보유한 태스크는 다른 태스크의 서브태스크로 이동할 수 없습니다.',
    deleteDetachSubtasksNotice: '연결된 서브태스크 {count}건은 함께 삭제되지 않고 독립 태스크로 전환됩니다.',
    openInEditor: '에디터에서 열기',
    hostBridgeUnavailable: '현재 뷰어 화면에서 호스트 연결을 사용할 수 없습니다. ACM 뷰를 다시 열어 주세요.',
    openInEditorFailed: '뷰어를 에디터 탭으로 열지 못했습니다.',
    exportSaved: '{path}에 저장했습니다.',
    exportFailed: '내보내기 실패: {error}',
    vscodeRunHint: '프롬프트를 검토한 뒤 10분 안에 직접 전송하세요. 자동 연결에는 활성화된 제출 hook과 세션 ID가 필요합니다.',
    runInAgentSession: '{agent} 새 세션',
    chooseAgent: '에이전트 선택',
    agentUnavailable: '미설치',
    linkedSessions: '연결된 세션',
    archivePane: {
      capacity: '최대 용량(MiB)', duration: '보관 기간(일)', applyFirst: '정책을 적용한 뒤 정리 대상을 미리 볼 수 있습니다.',
      settings: '세션 보관 설정', loading: '처리 중…', close: '닫기',
      title: '세션 보관 및 공유', project: '프로젝트', mode: '보존 모드', overflow: '한도 초과 시',
      light: '경량', balanced: '균형', full: '전체', custom: '사용자 지정', days: '일', maxMiB: 'MiB',
      stop: '신규 수집 중단', oldest: '오래된 사본부터 정리', apply: '프로젝트 정책 적용', cleanup: '정리 미리보기',
      transcript: '원문', patch: '패치', artifact: '파일 사본', none: '보관 사본 없음',
      save: '원문 보관', remove: '세션 사본 삭제 검토', free: '확보 예상 용량', confirm: '목록의 사본 삭제',
      warning: '전체 모드 또는 사용자 지정에서 원문을 선택하면 세션 종료 시 원본 기록을 보관합니다. 로컬 사본에 민감정보가 포함될 수 있습니다. 정리 시 에이전트 원본은 유지합니다.',
      share: '인수인계용 요약 생성', preview: '정제본 미리보기', approve: '승인 후 정제본 생성', cancel: '취소',
      requirements: '요구', decisions: '결정', failures: '실패', completed: '완료', verification: '검증',
      remaining: '남은 일', next: '다음 작업', excerpt: '발췌',
      success: '반영했습니다.', error: '원본과 용량 제한, 최신 미리보기를 확인하세요.',
    },
    handoffTitle: '다른 에이전트로 이어받기', handoffPreview: '인수인계 미리보기',
    handoffCopy: '인수인계 복사', handoffCopied: '복사했습니다.', handoffFailed: '인수인계를 복사하지 못했습니다.',
    handoffChanged: '인수인계 내용이 바뀌었습니다. 최신 내용을 다시 확인하세요.',
    handoffWarning: '변경되었거나 확인하지 못한 정보가 있습니다. 전송 전에 검토하세요.',
    handoffReasons: { baseline_unknown: '비교 기준 없음', commit_changed: '커밋 변경', branch_changed: '브랜치 변경',
      commit_unknown: '커밋 확인 불가', branch_unknown: '브랜치 확인 불가', file_changed: '파일 변경',
      file_missing: '파일 없음', file_unknown: '파일 확인 불가' },
    handoffShort: '용량 제한으로 일부 내용을 생략했습니다.',
    fileHistory: '파일 이력', targetCandidates: 'Targets 후보',
    fileLabels: { create: '생성', modify: '수정', delete: '삭제', reference: '참조', confirmed: '확정', estimated: '추정', unknown: '불명', overlap: '중복', output: '산출물' },
    mcpActivity: 'MCP 작업 중 · 재개 불가',
    sessionActivity: '최근 활동',
    sessionMissingDirectory: '기존 작업 폴더를 찾지 못했습니다. 현재 프로젝트에서 재개합니다.',
    sessionOpen: '세션 열기',
    sessionOpened: '{agent}에 세션 열기를 요청했습니다.',
    sessionResume: '터미널에서 재개',
    sessionCopy: '명령 복사',
    sessionUnavailable: 'PATH에서 CLI를 찾지 못했습니다.',
    sessionUnsupported: '재개할 수 없는 세션입니다.',
    sessionMissingTranscript: '원문 파일을 찾지 못해 재개에 실패할 수 있습니다.',
    sessionSent: '터미널에 세션 재개 명령을 보냈습니다.',
    sessionFailed: '세션을 열 수 없습니다. 명령을 복사해 실행해 보세요.',
    sessionCopied: '명령을 복사했습니다. 프로젝트 디렉터리에서 실행하세요.',
    agentNotInstalled: '{agent} 확장이 설치되어 있지 않습니다.',
    agentSessionOpened: '{agent} 새 세션에 {code} 실행 프롬프트를 채웠습니다. 검토 후 전송하세요.',
    codexExistingDraft: 'Codex에 작성 중인 초안이 있습니다. 초안을 보관하고 입력창을 비운 뒤 다시 시도하세요.',
    codexSidebarUnavailable: 'Codex 입력을 확인하지 못했습니다. 사이드바를 확인한 뒤 다시 시도하거나 실행 프롬프트 복사를 사용하세요.',
    agentSessionFailedCopied: '{agent} 열기에 실패해 {code} 실행 프롬프트를 클립보드에 복사했습니다.',
    agentSessionFailed: '{agent} 열기에 실패했습니다({code}).',
  },
};

/**
 * 오프라인 단일 HTML 뷰어 문서를 렌더링한다.
 */
function renderViewerHtml({
  mode = 'http',
  lang = 'en',
  sessionToken = '',
  readOnly = false,
  snapshot = null,
  initialTab = 'tasks',
  hostLabel = '',
  bundlePath,
} = {}) {
  const { BUNDLE_CSS, BUNDLE_JS } = loadViewerBundle(bundlePath);
  const uiCopy = loadUiCopy();
  const effLang = lang === 'ko' ? 'ko' : 'en';
  const copy = uiCopy[effLang];
  const writable = mode !== 'snapshot' && !readOnly;
  const configObj = {
    mode,
    lang: effLang,
    readOnly: !writable,
    sessionToken: writable ? String(sessionToken || '') : '',
    initialTab: ['tasks', 'patterns', 'adrs', 'archive'].includes(initialTab) ? initialTab : 'tasks',
    hostLabel: String(hostLabel || ''),
    snapshot: mode === 'snapshot' ? snapshot : null,
    copy,
    copyMap: uiCopy,
  };

  return `<!DOCTYPE html>
<html lang="${escapeHtml(effLang)}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(copy.appTitle)}</title>
  <style>${BUNDLE_CSS}</style>
</head>
<body>
  <div id="app"></div>
  <script>window.__ACM_CONFIG__ = ${serializeInlineJson(configObj)};\n${BUNDLE_JS}</script>
</body>
</html>
`;
}

const CSP_SOURCE_PATTERN = /^[A-Za-z0-9+.\-]+:(?:\/\/)?[^\s;'",]*$/;
const NONCE_PATTERN = /^[A-Za-z0-9+/=_-]{16,}$/;

/**
 * VS Code 웹뷰용 HTML 문서를 렌더링한다.
 *
 * 인라인 번들 대신 `asWebviewUri`로 변환된 외부 에셋(viewer.js / viewer.css, `build:viewer --emit-assets`)을
 * 참조하고, 설정 주입 스크립트와 번들 스크립트에만 nonce를 부여하는 엄격한 CSP를 적용한다.
 */
function renderVsCodeWebviewHtml({
  lang = 'en',
  readOnly = false,
  surface = 'sidebar',
  initialTab = 'tasks',
  hostLabel = '',
  cspSource,
  nonce,
  scriptUri,
  styleUri,
} = {}) {
  const src = String(cspSource || '').trim().replace(/\s+/g, ' ');
  const srcTokens = src ? src.split(' ') : [];
  if (
    srcTokens.length === 0 ||
    !srcTokens.every((tok) => tok === "'self'" || CSP_SOURCE_PATTERN.test(tok))
  ) {
    throw new Error(`Invalid webview cspSource: "${src}"`);
  }
  const nonceVal = String(nonce || '');
  if (!NONCE_PATTERN.test(nonceVal)) {
    throw new Error('Invalid webview nonce: expected at least 16 base64/alphanumeric characters.');
  }
  if (!scriptUri || !styleUri) {
    throw new Error('renderVsCodeWebviewHtml requires scriptUri and styleUri.');
  }

  const effLang = lang === 'ko' ? 'ko' : 'en';
  const effSurface = surface === 'editor' ? 'editor' : 'sidebar';
  const uiCopy = loadUiCopy();
  const copy = uiCopy[effLang];
  const configObj = {
    mode: 'vscode',
    surface: effSurface,
    lang: effLang,
    readOnly: Boolean(readOnly),
    sessionToken: '',
    initialTab: ['tasks', 'patterns', 'adrs', 'archive'].includes(initialTab) ? initialTab : 'tasks',
    hostLabel: String(hostLabel || ''),
    snapshot: null,
    copy,
    copyMap: uiCopy,
  };
  const csp = [
    "default-src 'none'",
    `img-src ${src} data:`,
    `font-src ${src}`,
    `style-src ${src} 'nonce-${nonceVal}'`,
    `script-src 'nonce-${nonceVal}'`,
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="${escapeHtml(effLang)}" data-host="vscode" data-surface="${effSurface}">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(copy.appTitle)}</title>
  <link rel="stylesheet" nonce="${escapeHtml(nonceVal)}" href="${escapeHtml(styleUri)}" />
</head>
<body>
  <div id="app"></div>
  <script nonce="${escapeHtml(nonceVal)}">window.__ACM_CONFIG__ = ${serializeInlineJson(configObj)};</script>
  <script nonce="${escapeHtml(nonceVal)}" src="${escapeHtml(scriptUri)}"></script>
</body>
</html>
`;
}

module.exports = {
  escapeHtml,
  serializeInlineJson,
  loadViewerBundle,
  loadUiCopy,
  renderViewerHtml,
  renderVsCodeWebviewHtml,
  UI_COPY,
};
