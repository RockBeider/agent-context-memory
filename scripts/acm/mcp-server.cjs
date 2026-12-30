#!/usr/bin/env node
/**
 * scripts/mcp-server.cjs
 *
 * Zero-dependency daemonless stdio MCP (Model Context Protocol) server for Agent Context Memory.
 * Transport: Newline-delimited JSON-RPC 2.0 over stdin/stdout (diagnostics strictly to stderr).
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { fileURLToPath } = require('url');
const { ACM_MANIFEST, detectLegacyHostInstallation } = require('./acm-manifest.cjs');
const { composeMcpInstructions } = require('./rule-composer.cjs');
const { loadConfig, resolveGlobalStoreDir, resolveDefaultAuthor } = require('./storage/config.cjs');
const {
  openGlobalStore,
  shouldAllowImplicitGlobalFallback,
  normalizeSearchScope,
  searchAcrossScopes,
} = require('./storage/global-store.cjs');
const {
  loadRegisteredWorkspaces,
  registerWorkspace,
} = require('./storage/workspace-registry.cjs');
const { createMemoryStore } = require('./storage/memory-store.cjs');
const { isValidRefName, syncWithGitOrphan } = require('./storage/git-orphan-sync.cjs');
const { checkGitEnvironment } = require('./check-git.cjs');
const { parseLangFlag, resolveLanguage, createTranslator } = require('./i18n.cjs');
const {
  isTaskDeletable,
  getTaskDeleteNonRevertNotice,
  detectTaskCleanupSuggestions,
  buildOpenSubtasksWarning,
  structuredTaskErrorFields,
} = require('./storage/task-hygiene.cjs');
const { toDisplayStatus } = require('./storage/id-utils.cjs');
const { reconcilePushState } = require('./push-state.cjs');
const {
  buildTransitionHints,
  formatHealthLines,
  formatHintLines,
  openPattern,
  recordSearchUsage,
  recordSearchUsageAt,
  serializeHints,
  summarizeKnowledgeHealth,
} = require('./knowledge-advisor.cjs');
const { taskRelations, attachCommitJoins, releasedJoinWarnings } = require('./task-relations.cjs');
const { normalizeSearchDetail, buildSearchResponse } = require('./search-response.cjs');
const {
  getViewerOverview,
  listViewerItems,
  searchViewerItems,
  getViewerItemDetail,
  upsertViewerTask,
  deleteViewerTask,
  completeViewerTask,
  archiveViewerTask,
  reorderViewerSubtasks,
  previewViewerTaskCommit,
  commitViewerTask,
  runViewerCompact,
  isAcmWorkspace,
  isIdeInternalOrPluginDir,
  listViewerWorkspaces,
} = require('./viewer/read-model.cjs');
const { buildReadyTaskWarnings, getUnrecordedCommits } = require('./group-status.cjs');
const { renderViewerHtml } = require('./viewer/ui-template.cjs');
const {
  viewerCloudAccount,
  viewerCloudStatus,
  getCloudStatus,
  listCloudProjects,
  sanitizeCloudViewerResult,
  cloudViewerPayload,
  viewerSyncOptions,
  pushCloudSync,
  pullCloudSync,
  diffCloudSync,
  listCloudBranches,
  createCloudBranch,
  switchCloudBranch,
  resetCloudBranch,
  deleteCloudBranch,
  listCloudProfiles,
  createCloudProfile,
  cloneCloudProfile,
  renameCloudProfile,
  switchCloudProfile,
  resetCloudProfile,
  deleteCloudProfile,
  viewerCloudProfile,
} = require('./cloud/cloud-sync.cjs');

const DEFAULT_PROTOCOL_VERSION = '2024-11-05';
const ACM_VIEWER_RESOURCE_URI = 'ui://acm/viewer.html';
const ACM_VIEWER_MIME_TYPE = 'text/html;profile=mcp-app';

const RESOURCES = [
  {
    uri: ACM_VIEWER_RESOURCE_URI,
    name: 'ACM Memory Viewer',
    description:
      'Interactive local memory viewer for ACM tasks, patterns, ADRs, and cold archive.',
    mimeType: ACM_VIEWER_MIME_TYPE,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
];

const ROOT_DIR_PROPERTY = {
  type: 'string',
  description:
    'Optional absolute path to target ACM workspace root (overrides server default rootDir for multi-workspace sessions).',
};

const TOOLS = [
  {
    name: 'acm_status',
    description:
      'Inspect Agent Context Memory workspace status, storage backend, record counts, active tasks summary, committed-but-unpushed (push pending) tasks, Git availability, and sync metadata. Includes unrecordedCommits (ready tasks whose commit exists but was not recorded as done; record with acm_task_complete and the commitSha after checking the commit) only when found. Includes knowledgeHealth (with past-task record candidates) only when no pattern/ADR has been recorded for many completed tasks.',
    inputSchema: {
      type: 'object',
      properties: {
        rootDir: ROOT_DIR_PROPERTY,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'acm_search',
    description:
      'Perform full-text BM25 search across tasks, learned patterns, and ADRs with optional kind filtering, cross-project/global scope, and a token budget. Returns summaries by default. For full content use acm_task_list (idOrCode) for a task or acm_pattern_get for a pattern; for an ADR or a record from another project, search its code again with the same scope, its kind, and detail="full".',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search query string (keywords or phrase).',
        },
        kind: {
          type: 'string',
          enum: ['all', 'task', 'pattern', 'adr'],
          description: 'Filter search scope by record kind (default: all).',
        },
        searchScope: {
          type: 'string',
          enum: ['project', 'global', 'all'],
          description:
            'Search scope: "project" (current workspace, default), "global" (~/.acm/global/ reusable patterns), or "all" (daemonless cross-project search across current workspace, ~/.acm/global/, and ~/.acm/mirrors/*).',
        },
        includeGlobal: {
          type: 'boolean',
          description:
            'Include ~/.acm/global/ patterns alongside current project search (default: false; automatically true when searchScope is "global" or "all").',
        },
        projectId: {
          type: 'string',
          description: 'Optional projectId or project name filter when searchScope is "all".',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Maximum number of matching records to return (default: 10).',
        },
        tokenBudget: {
          type: 'integer',
          minimum: 0,
          description:
            'Optional token budget for the whole response, estimated at 2.5 characters per token (0 = unlimited). Results that do not fit are skipped and counted in omittedByBudget; an empty response already takes about 50 tokens (more with global/all scope).',
        },
        detail: {
          type: 'string',
          enum: ['summary', 'full'],
          description:
            '"summary" (default) returns kind, code, title, task status, update date, a short summary, and a match excerpt when the query appears only in other fields. "full" returns complete records.',
        },
        rootDir: ROOT_DIR_PROPERTY,
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'acm_task_list',
    description: 'List tasks or pass idOrCode for one task with up to 5 direct links (other filters ignored).',
    inputSchema: {
      type: 'object',
      properties: {
        idOrCode: { type: 'string', minLength: 1 },
        status: {
          type: 'string',
          enum: ['todo', 'in_progress', 'ready', 'done', 'paused'],
          description: 'Optional status filter.',
        },
        includeDone: {
          type: 'boolean',
          description: 'Whether to include completed tasks when status is omitted (default: false).',
        },
        parentCode: {
          type: 'string',
          description: 'Optional parent task UID, code (e.g. TSK-K7M29A), or prefix to filter subtasks.',
        },
        groupName: {
          type: 'string',
          description: 'Optional logical groupName filter.',
        },
        rootDir: ROOT_DIR_PROPERTY,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'acm_session_archive',
    description: '보관 정책 및 로컬 사본 관리. 삭제와 정제본 생성은 사용자가 미리보기를 승인한 뒤에만 confirm과 review를 지정합니다.',
    inputSchema: {
      type: 'object', required: ['action'], additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['status', 'policy', 'save', 'cleanup', 'delete', 'share'] },
        idOrCode: { type: 'string' }, agent: { type: 'string' }, sessionId: { type: 'string' },
        kind: { type: 'string', enum: ['transcript', 'patch', 'artifact'] }, file: { type: 'string' },
        fields: { type: 'array', items: { type: 'string' } }, review: { type: 'string' },
        confirm: { type: 'boolean' }, rootDir: ROOT_DIR_PROPERTY,
        policy: { type: 'object', required: ['mode'], additionalProperties: false, properties: {
          mode: { type: 'string', enum: ['light', 'balanced', 'full', 'custom'] },
          maxMiB: { type: 'integer' }, days: { type: 'integer' }, overflow: { type: 'string', enum: ['stop', 'oldest'] },
          targets: { type: 'array', items: { type: 'string', enum: ['transcript', 'patch', 'artifact'] } },
        } },
      },
    },
  },
  {
    name: 'acm_task_transcript',
    description: '연결된 로컬 세션의 대화 조회·검색. 사용자가 원문 조회를 요청한 경우에만 사용합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        idOrCode: { type: 'string', minLength: 1 },
        agent: { type: 'string' }, sessionId: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        search: { type: 'string', maxLength: 256 }, caseSensitive: { type: 'boolean' },
        cursor: { type: 'string', maxLength: 128 }, rootDir: ROOT_DIR_PROPERTY,
      },
      required: ['idOrCode'],
      additionalProperties: false,
    },
  },
  {
    name: 'acm_task_checkpoint',
    description: 'SQLite 태스크 인수인계 조회. patch로 갱신 시 최신 expectedVersion(최초 0)을 지정합니다. 원문은 읽지 않으며 발췌는 직접 선택합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        idOrCode: { type: 'string', minLength: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 8 },
        patch: require('./storage/checkpoints.cjs').patchSchema,
        handoff: { type: 'boolean', description: '최신 요약과 현재 파일 상태를 비교한 읽기 전용 인수인계 자료를 반환합니다.' },
        rootDir: ROOT_DIR_PROPERTY,
      },
      required: ['idOrCode'],
      additionalProperties: false,
    },
  },
  {
    name: 'acm_task_upsert',
    description:
      'Create a new task or update an existing task (provide idOrCode to update). For multi-phase work, create a parent task first and link each phase via parentCode (1-level hierarchy). Transitioning to "ready" enforces the 3 required elements (purpose, results, targets) unless skipValidation is true. Status "done" cannot be set here (even with skipValidation): Git work is completed by acm commit, other completions use acm_task_complete. Never set "ready" on your own after finishing work: report results, keep the task in_progress, ask in one question whether it is complete and (in Git workspaces) whether to commit it now, and switch to "ready" only after the user explicitly confirms completion (an explicit commit instruction counts as confirmation). Confirming completion alone does not authorize a commit. On starting or resuming, review relatedRecords (up to 5 direct links) and fetch only needed details. The response may include knowledgeHints: related patterns/ADRs on the switch to in_progress (read only relevant details), or pattern/ADR record candidates on the switch to ready (judge them and propose a draft record to the user; record only after approval).',
    inputSchema: {
      type: 'object',
      properties: {
        idOrCode: {
          type: 'string',
          description: 'Existing task UID, code (e.g. TSK-K7M29A or legacy TSK-1), or unambiguous prefix (e.g. K7M2) when updating.',
        },
        title: {
          type: 'string',
          description: 'Task title (required when creating a new task).',
        },
        status: {
          type: 'string',
          enum: ['todo', 'in_progress', 'ready', 'done', 'paused'],
          description: 'Task lifecycle status.',
        },
        purpose: {
          type: 'string',
          description: 'Concise background and goal summary.',
        },
        results: {
          type: 'array',
          items: { type: 'string' },
          description: 'File-by-file change summary bullets (recommended <= 5 items).',
        },
        targets: {
          type: 'array',
          items: { type: 'string' },
          description: 'Modified file or directory paths.',
        },
        groupName: {
          type: 'string',
          description: 'Logical group heading for the task.',
        },
        parentCode: {
          type: 'string',
          description:
            'Optional parent task UID, code (e.g. TSK-K7M29A), or prefix for 1-level subtask grouping. Pass "" or "none" to detach.',
        },
        owner: {
          type: 'string',
          description: 'Agent or developer owner identifier.',
        },
        parentUid: {
          type: 'string',
          description: 'Optional parent task UID alias for parentCode.',
        },
        scope: {
          type: 'string',
          enum: ['local', 'shared'],
          description: 'Record sharing scope (default: local).',
        },
        skipValidation: {
          type: 'boolean',
          description: 'Skip strict 3-element [Ready] validation (default: false).',
        },
        rootDir: ROOT_DIR_PROPERTY,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'acm_task_complete',
    description:
      'Mark an existing task as done outside acm commit. Completion types: "commit" (Git repository, task is ready with purpose/results/targets, and commitSha names an existing commit), "manual" (non-Git, research, or work completed without acm commit; requires approved: true and a non-empty reason), "parent" (all subtasks done; requires approved: true). Without completionType: a commitSha in a Git repository without a reason means commit, a task with subtasks means parent, otherwise manual (a commitSha given with a reason is kept as a reference). Pass approved: true only after the user explicitly confirmed the completion. Rejections change nothing and return a code.',
    inputSchema: {
      type: 'object',
      properties: {
        idOrCode: {
          type: 'string',
          description: 'Task UID, code (e.g. TSK-K7M29A or legacy TSK-1), or unambiguous prefix (e.g. K7M2).',
        },
        commitSha: {
          type: 'string',
          description: 'Git commit SHA (required for "commit"; verified against the repository) or an optional reference for manual/parent completion.',
        },
        completionType: {
          type: 'string',
          enum: ['commit', 'manual', 'parent'],
          description: 'Completion type (optional; inferred when omitted).',
        },
        reason: {
          type: 'string',
          description: 'Why the task is complete without acm commit (required for "manual").',
        },
        approved: {
          type: 'boolean',
          description: 'true only after the user explicitly approved this completion (required for "manual" and "parent").',
        },
        rootDir: ROOT_DIR_PROPERTY,
      },
      required: ['idOrCode'],
      additionalProperties: false,
    },
  },
  {
    name: 'acm_task_reorder',
    description:
      'Reorder subtasks under a parent task using 0-based logical step order (ASC: #1 -> #N). Pass orderedIds (full or partial array; omitted siblings stay after in current order), moveId with exactly one of beforeId/afterId/index (1-based), or reset: true to restore default creation order. Note: the viewer displays subtasks in descending order (#N -> #1) while CLI/MCP use ascending logical step order (#1 -> #N).',
    inputSchema: {
      type: 'object',
      properties: {
        parentIdOrCode: {
          type: 'string',
          description: 'Parent task UID, code (e.g. TSK-K7M29A), or unambiguous prefix.',
        },
        orderedIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Subtask UIDs/codes in ascending logical step order (#1 first).',
        },
        moveId: {
          type: 'string',
          description: 'Single subtask UID/code to move relative to a sibling or 1-based index.',
        },
        beforeId: {
          type: 'string',
          description: 'Target sibling UID/code to place moveId immediately before (in logical ASC order).',
        },
        afterId: {
          type: 'string',
          description: 'Target sibling UID/code to place moveId immediately after (in logical ASC order).',
        },
        index: {
          type: 'integer',
          minimum: 1,
          description: '1-based target logical step position for moveId.',
        },
        reset: {
          type: 'boolean',
          description: 'Set true to clear manual sortOrder and restore default ordering.',
        },
        rootDir: ROOT_DIR_PROPERTY,
      },
      required: ['parentIdOrCode'],
      additionalProperties: false,
    },
  },
  {
    name: 'acm_task_delete',
    description:
      'Delete an ACM task tracking record (todo, paused, or done tasks only; in_progress and ready tasks cannot be deleted). IMPORTANT: This deletes ONLY the ACM task record and does NOT revert code changes or Git commits. Calling without confirm=true returns a confirmation preview instead of deleting; always ask the user to confirm before passing confirm=true.',
    inputSchema: {
      type: 'object',
      properties: {
        idOrCode: {
          type: 'string',
          description: 'Task UID, code (e.g. TSK-K7M29A or legacy TSK-1), or unambiguous prefix.',
        },
        confirm: {
          type: 'boolean',
          description:
            'Must be true ONLY after explicit user re-confirmation (including notice that code/Git commits are not reverted). Omitting or false returns a requiresConfirmation preview.',
        },
        rootDir: ROOT_DIR_PROPERTY,
      },
      required: ['idOrCode'],
      additionalProperties: false,
    },
  },
  {
    name: 'acm_pattern_save',
    description:
      'Distill or update a reusable learned pattern (P-XXXXXX / legacy P-XX) with optional supersedes version chaining.',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Pattern title.',
        },
        category: {
          type: 'string',
          description: 'Domain or component category.',
        },
        summary: {
          type: 'string',
          description: 'One-line index summary.',
        },
        symptom: {
          type: 'string',
          description: 'Observed symptom and root cause.',
        },
        solution: {
          type: 'string',
          description: 'Verified reusable solution pattern.',
        },
        relatedFiles: {
          type: 'array',
          items: { type: 'string' },
          description: 'Related source file or directory paths.',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Searchable keywords/tags.',
        },
        supersedesCode: {
          type: 'string',
          description: 'Existing pattern code (e.g. P-M3N8Q2 or legacy P-01) or unambiguous prefix that this new version supersedes.',
        },
        supersedesUid: {
          type: 'string',
          description: 'Existing pattern UID that this new version supersedes.',
        },
        author: {
          type: 'string',
          description: 'Author or agent identifier.',
        },
        parentUid: {
          type: 'string',
          description: 'Optional parent task UID alias for parentCode.',
        },
        scope: {
          type: 'string',
          enum: ['shared', 'local', 'global'],
          description:
            'Record sharing scope (default: shared; use "global" to save reusable cross-project patterns into ~/.acm/global/).',
        },
        rootDir: ROOT_DIR_PROPERTY,
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'acm_pattern_get',
    description:
      'Retrieve a specific learned pattern record by UID, code (e.g. P-M3N8Q2 or legacy P-01), or unambiguous prefix.',
    inputSchema: {
      type: 'object',
      properties: {
        idOrCode: {
          type: 'string',
          description: 'Pattern UID, code (e.g. P-M3N8Q2 or legacy P-01), or unambiguous prefix.',
        },
        parentUid: {
          type: 'string',
          description: 'Optional parent task UID alias for parentCode.',
        },
        scope: {
          type: 'string',
          enum: ['auto', 'project', 'global'],
          description:
            'Lookup scope: "auto" (project first, fallback to ~/.acm/global/, default), "project", or "global".',
        },
        rootDir: ROOT_DIR_PROPERTY,
      },
      required: ['idOrCode'],
      additionalProperties: false,
    },
  },
  {
    name: 'acm_adr_add',
    description: 'Record a macro Architecture Decision Record (LOG-XXXXXX / legacy LOG-XX) in the memory store.',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'ADR title.',
        },
        date: {
          type: 'string',
          description: 'ISO date string YYYY-MM-DD (defaults to today).',
        },
        summary: {
          type: 'string',
          description: 'One-line architectural decision summary for index tables.',
        },
        relatedArea: {
          type: 'string',
          description: 'Affected modules, directories, or subsystems.',
        },
        relatedTaskCode: {
          type: 'string',
          description: 'Associated task code (e.g. TSK-K7M29A or legacy TSK-23).',
        },
        branch: {
          type: 'string',
          description: 'Associated Git branch name.',
        },
        context: {
          type: 'string',
          description: 'Context and architectural goals.',
        },
        decision: {
          type: 'string',
          description: 'Chosen architectural decisions.',
        },
        impact: {
          type: 'string',
          description: 'Expected impact and trade-offs.',
        },
        author: {
          type: 'string',
          description: 'Author or agent identifier.',
        },
        parentUid: {
          type: 'string',
          description: 'Optional parent task UID alias for parentCode.',
        },
        scope: {
          type: 'string',
          enum: ['shared', 'local'],
          description: 'Record sharing scope (default: shared).',
        },
        rootDir: ROOT_DIR_PROPERTY,
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'acm_sync',
    description:
      'Inspect status or synchronize shared patterns, ADRs, and completed tasks via the Git orphan branch (acm-memory) with outbound Secret Scrubber.',
    inputSchema: {
      type: 'object',
      properties: {
        direction: {
          type: 'string',
          enum: ['both', 'pull', 'push', 'status'],
          description: 'Sync operation mode (default: status).',
        },
        dryRun: {
          type: 'boolean',
          description: 'Preview merge/redaction counts without modifying Git refs or SQLite.',
        },
        branch: {
          type: 'string',
          description: 'Override orphan sync branch name (default: acm-memory).',
        },
        remote: {
          type: 'string',
          description: 'Override Git remote name (default: origin).',
        },
        autoScrub: {
          type: 'boolean',
          description: 'Enable outbound secret scrubbing before push (default: true).',
        },
        rootDir: ROOT_DIR_PROPERTY,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'acm_compact',
    description:
      'Archive aged completed tasks out of FTS5/Markdown projection, prune excess sync_log rows, and run SQLite FTS optimize + WAL checkpoint + VACUUM. Defaults to dryRun=true.',
    inputSchema: {
      type: 'object',
      properties: {
        dryRun: {
          type: 'boolean',
          description: 'Preview compaction candidates without modifying DB or files (default: true).',
        },
        doneTaskFtsDays: {
          type: 'integer',
          minimum: -1,
          description: 'Override retention.doneTaskFtsDays (-1 = unlimited, 0 = immediate).',
        },
        syncLogMaxRows: {
          type: 'integer',
          minimum: -1,
          description: 'Override retention.syncLogMaxRows (-1 = unlimited).',
        },
        vacuum: {
          type: 'boolean',
          description: 'Run FTS5 optimize, WAL truncate checkpoint, and VACUUM (default: true).',
        },
        exportArchive: {
          type: 'boolean',
          description: 'Write archived completed tasks to .agents/acm/memory/archive/tasks-YYYY.jsonl (default: false).',
        },
        rootDir: ROOT_DIR_PROPERTY,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'acm_viewer',
    title: 'ACM Memory',
    description:
      'Open interactive ACM Memory Viewer (tasks, patterns, ADRs, archive) in the IDE side pane, sidebar, or inline. Returns a concise text summary for non-UI MCP clients.',
    inputSchema: {
      type: 'object',
      properties: {
        tab: {
          type: 'string',
          enum: ['tasks', 'patterns', 'adrs', 'archive'],
          description: 'Initial active viewer tab (default: tasks).',
        },
        status: {
          type: 'string',
          enum: ['all', 'active', 'todo', 'in_progress', 'ready', 'paused', 'done'],
          description: 'Initial task status filter (default: all).',
        },
        query: {
          type: 'string',
          description: 'Optional search query to pre-filter records.',
        },
        parentUid: {
          type: 'string',
          description: 'Optional parent task UID alias for parentCode.',
        },
        scope: {
          type: 'string',
          enum: ['project', 'global', 'all', 'all_projects', 'all-projects'],
          description: 'Optional pattern/search scope (project, global, all, all_projects).',
        },
        readOnly: {
          type: 'boolean',
          description: 'Disable lightweight write controls in the UI (default: false).',
        },
        rootDir: ROOT_DIR_PROPERTY,
      },
      additionalProperties: false,
    },
    _meta: {
      ui: {
        resourceUri: ACM_VIEWER_RESOURCE_URI,
      },
      'ui/resourceUri': ACM_VIEWER_RESOURCE_URI,
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'ACM Memory' },
          { type: 'global', title: 'ACM Memory' },
        ],
      },
    },
  },
  {
    name: 'acm_viewer_data',
    title: 'ACM Viewer Data',
    description:
      'App-only data bridge for ACM Memory Viewer UI (overview, items, search, detail, task_upsert, task_delete, task_complete, task_archive, task_commit_preview, task_commit, compact, workspaces, open_workspace, cloud_status, cloud_projects, cloud_profiles, cloud_profile, cloud_setup, cloud_auth_status, cloud_logout, cloud_push, cloud_pull).',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'overview',
            'items',
            'search',
            'detail',
            'task_upsert',
            'task_delete',
            'task_complete',
            'session_archive',
            'task_archive',
            'task_reorder',
            'task_commit_preview',
            'task_commit',
            'compact',
            'workspaces',
            'open_workspace',
            'cloud_status',
            'cloud_projects',
            'cloud_profiles',
            'cloud_profile',
            'cloud_setup',
            'cloud_auth_status',
            'cloud_logout',
            'cloud_push',
            'cloud_pull',
          ],
          description: 'Viewer operation to execute.',
        },
        tab: {
          type: 'string',
          description: 'Target tab for items action (tasks, patterns, adrs, archive).',
        },
        status: {
          type: 'string',
          description: 'Task status filter for items action.',
        },
        groupName: {
          type: 'string',
          description: 'Task group name for the items action.',
        },
        parentUid: {
          type: 'string',
          description: 'Optional parent task UID alias for parentCode.',
        },
        scope: {
          type: 'string',
          description: 'Optional scope filter for items/search/detail (project, global, all, all_projects).',
        },
        query: {
          type: 'string',
          description: 'Search query string for search action.',
        },
        kind: {
          type: 'string',
          description: 'Record kind filter for search or detail action.',
        },
        idOrCode: {
          type: 'string',
          description: 'Record UID, code, or unambiguous prefix for detail action.',
        },
        limit: {
          type: 'integer',
          description:
            'Optional result limit for items/search (default 200/50). 0 returns every match; the viewer UI pages it on screen.',
        },
        payload: {
          type: 'object',
          description: 'Payload object for task_upsert, compact, and cloud write actions.',
        },
        rootDir: ROOT_DIR_PROPERTY,
      },
      required: ['action'],
      additionalProperties: false,
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  {
    name: 'acm_cloud_sync',
    description:
      'Inspect status, list remote projects, push, or pull online-synced ACM memory, config, and optional custom settings (github-vault, local-folder, or google-drive appDataFolder). Use diff first to show the user how local and remote differ (records, shared config, custom files), ask which side to keep, then pass prefer or per-item choices to push/pull (default prefer newer: records edited on both sides since the last sync are merged field by field on SQLite storage, otherwise the latest edit wins; config/files push=local, pull=remote). In diff, autoMerge marks records merged this way and overlapFields lists fields changed differently on both sides; recommend newer when autoMerge is true, because local/remote replaces the whole record. push/pull results list fieldConflicts with the discarded values: show them to the user. github-vault also supports vault branches as profiles (branch_list, branch_create, branch_switch, branch_reset, branch_delete); profile names are issued automatically as <projectId>--<6-char code> (never pass branch to branch_create), branch_switch replaces local memory with the branch slot after a backup, and branch_switch/branch_reset/branch_delete require confirm: true (or dryRun) after explicit user approval. Every provider supports profiles of this project (profile_list, profile_create, profile_clone, profile_rename, profile_switch, profile_reset, profile_delete): profile IDs are issued automatically (6-char code, "default" is the original slot; never pass profileId to profile_create), push/pull always target the current profile, and profile_switch backs up then REPLACES local memory with the target profile (unlike merge pull, nothing is merged, so unpushed local changes stay only in the backup); profile_switch/profile_reset/profile_delete require confirm: true (or dryRun) after explicit user approval. github-vault profiles share state with branch_* actions. google-drive requires a prior `acm cloud setup --provider google-drive` browser OAuth; tokens are never returned.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'status',
            'list',
            'diff',
            'push',
            'pull',
            'branch_list',
            'branch_create',
            'branch_switch',
            'branch_reset',
            'branch_delete',
            'profile_list',
            'profile_create',
            'profile_clone',
            'profile_rename',
            'profile_switch',
            'profile_reset',
            'profile_delete',
          ],
          description: 'Cloud sync operation (default: status). branch_* actions are github-vault only; profile_* actions work on every provider.',
        },
        direction: {
          type: 'string',
          enum: ['push', 'pull'],
          description: 'diff: comparison direction that sets the recommended side of each item (default: push).',
        },
        prefer: {
          type: 'string',
          enum: ['newer', 'local', 'remote'],
          description:
            'push/pull(merge): side for differing items not listed in choices. newer (default) = field-level merge for records edited on both sides since the last sync (latest edit wins per overlapping field), latest edit wins for other records, config/files follow the direction (push=local, pull=remote). local/remote replace whole records.',
        },
        choices: {
          type: 'object',
          additionalProperties: { type: 'string', enum: ['local', 'remote'] },
          description:
            'push/pull(merge): per-item side keyed by the diff item key (e.g. "task:TSK-ABC123", "TSK-ABC123", "config:language", "file:.agents/rules/a.md").',
        },
        branch: {
          type: 'string',
          description:
            'Existing target vault branch for branch_switch / branch_delete (required) and branch_reset (default: current branch). Take names from branch_list. Must be omitted for branch_create and branch_switch with createIfMissing: profile names are issued automatically as <projectId>--<6-char code>.',
        },
        allBranches: {
          type: 'boolean',
          description:
            'branch_list: include every vault branch (default false lists only the default/current branches and this project\'s profiles).',
        },
        fromBranch: {
          type: 'string',
          description: 'branch_create / branch_switch(createIfMissing): copy from this branch (default: current branch).',
        },
        emptyBranch: {
          type: 'boolean',
          description: 'branch_create / branch_switch(createIfMissing): start from an empty initial commit instead of copying.',
        },
        createIfMissing: {
          type: 'boolean',
          description: 'branch_switch: issue and create a new profile branch (omit branch), then switch to it.',
        },
        switchAfterCreate: {
          type: 'boolean',
          description: 'branch_create: switch to the new branch right after creating it (requires confirm).',
        },
        profileId: {
          type: 'string',
          description:
            'Target profile ID from profile_list for profile_clone (source), profile_rename, profile_switch, profile_delete (required) and profile_reset (default: current profile). Must be omitted for profile_create.',
        },
        displayName: {
          type: 'string',
          description: 'profile_create / profile_clone / profile_rename: display name (1-100 chars, no control characters).',
        },
        fromProfile: {
          type: 'string',
          description: 'profile_create: copy from this profile ID instead of starting empty (same as profile_clone).',
        },
        resetAll: {
          type: 'boolean',
          description:
            'branch_reset: force-reset the whole branch to an empty initial commit (removes every project and branch history). Default false removes only the current project slot.',
        },
        confirm: {
          type: 'boolean',
          description:
            'Required true for branch_switch, branch_reset, branch_delete, branch_create with switchAfterCreate, profile_switch, profile_reset, and profile_delete (unless dryRun). Set only after explicit user approval.',
        },
        noBackup: {
          type: 'boolean',
          description: 'branch_switch: skip the pre-pull backup before replacing local memory.',
        },
        strategy: {
          type: 'string',
          enum: ['merge', 'replace'],
          description: 'Pull conflict strategy: merge (LWW, default) or replace.',
        },
        dryRun: {
          type: 'boolean',
          description: 'Preview changes without modifying remote or local storage.',
        },
        includeCustomConfig: {
          type: 'boolean',
          description: 'Override online.includeCustomConfig for push.',
        },
        applyRootRules: {
          type: 'boolean',
          description: 'Allow overwriting Git-tracked root rule files during pull.',
        },
        force: {
          type: 'boolean',
          description: 'Force push overwrite without merging remote changes first.',
        },
        rootDir: ROOT_DIR_PROPERTY,
      },
      additionalProperties: false,
    },
  },
];

const TOOLS_BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

/**
 * acm_cloud_sync branch_* 액션 처리. 데이터를 바꾸는 작업은 confirm: true(또는 dryRun)를 요구한다.
 */
function runCloudBranchTool(action, args, rootDir, lang) {
  const dryRun = Boolean(args.dryRun);
  const needsConfirm =
    action === 'branch_switch' ||
    action === 'branch_reset' ||
    action === 'branch_delete' ||
    (action === 'branch_create' && Boolean(args.switchAfterCreate));
  if (needsConfirm && !dryRun && args.confirm !== true) {
    const err = new Error(
      `acm_cloud_sync ${action} changes remote or local data. Ask the user for explicit approval, then retry with confirm: true (or use dryRun: true to preview).`
    );
    err.code = 'CONFIRMATION_REQUIRED';
    throw err;
  }
  const base = { lang, dryRun };
  if (action === 'branch_list') {
    return listCloudBranches(rootDir, { lang, all: Boolean(args.allBranches) });
  }
  if (action === 'branch_create') {
    return createCloudBranch(rootDir, {
      ...base,
      branch: args.branch,
      from: args.fromBranch,
      empty: Boolean(args.emptyBranch),
      switchTo: Boolean(args.switchAfterCreate),
      noBackup: Boolean(args.noBackup),
      applyRootRules: Boolean(args.applyRootRules),
    });
  }
  if (action === 'branch_switch') {
    return switchCloudBranch(rootDir, {
      ...base,
      branch: args.branch,
      create: Boolean(args.createIfMissing),
      from: args.fromBranch,
      empty: Boolean(args.emptyBranch),
      noBackup: Boolean(args.noBackup),
      applyRootRules: Boolean(args.applyRootRules),
    });
  }
  if (action === 'branch_reset') {
    return resetCloudBranch(rootDir, { ...base, branch: args.branch, all: Boolean(args.resetAll) });
  }
  // 삭제는 명시적인 branch_delete에만 허용한다. 알 수 없는 액션이 기본 삭제로 흘러가지 않게 한다.
  if (action === 'branch_delete') {
    return deleteCloudBranch(rootDir, { ...base, branch: args.branch });
  }
  throw new Error(`Invalid cloud action: "${action}".`);
}

/**
 * acm_cloud_sync profile_* 액션 처리. 전환·초기화·삭제는 confirm: true(또는 dryRun)를 요구한다.
 */
async function runCloudProfileTool(action, args, rootDir, lang) {
  const dryRun = Boolean(args.dryRun);
  if (['profile_switch', 'profile_reset', 'profile_delete'].includes(action) && !dryRun && args.confirm !== true) {
    const err = new Error(
      `acm_cloud_sync ${action} changes remote or local data. Ask the user for explicit approval, then retry with confirm: true (or use dryRun: true to preview).`
    );
    err.code = 'CONFIRMATION_REQUIRED';
    throw err;
  }
  const base = { lang, dryRun };
  const profileId = args.profileId;
  if (action === 'profile_list') return listCloudProfiles(rootDir, { lang });
  if (action === 'profile_create') {
    if (profileId !== undefined) {
      throw Object.assign(new Error('profile_create issues the profile ID automatically; omit profileId.'), { code: 'PROFILE_AUTO_ID' });
    }
    return args.fromProfile !== undefined
      ? cloneCloudProfile(rootDir, { ...base, from: args.fromProfile, displayName: args.displayName })
      : createCloudProfile(rootDir, { ...base, displayName: args.displayName });
  }
  if (action === 'profile_clone') return cloneCloudProfile(rootDir, { ...base, from: profileId, displayName: args.displayName });
  if (action === 'profile_rename') return renameCloudProfile(rootDir, { ...base, profileId, displayName: args.displayName });
  if (action === 'profile_switch') return switchCloudProfile(rootDir, { ...base, profileId });
  if (action === 'profile_reset') {
    const id = profileId === undefined ? (await listCloudProfiles(rootDir, { lang })).currentId : profileId;
    return resetCloudProfile(rootDir, { ...base, profileId: id });
  }
  // 삭제는 명시적인 profile_delete에만 허용한다(위 확인·dryRun 규칙 적용 후).
  if (action === 'profile_delete') return deleteCloudProfile(rootDir, { ...base, profileId });
  throw new Error(`Invalid cloud action: "${action}".`);
}

function pickDefined(obj, keys) {
  const out = {};
  for (const key of keys) {
    if (obj && obj[key] !== undefined) {
      out[key] = obj[key];
    }
  }
  return out;
}

/**
 * Parses CLI flags specific to scripts/mcp-server.cjs.
 */
function parseMcpArgs(argv = []) {
  let help = false;
  let printConfig = false;
  let syncPlugin = false;
  let dedupeGlobal = false;
  let dryRun = false;
  let json = false;
  let rootDir = null;
  let ide = null;
  let scope = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i] || '');
    if (arg === '-h' || arg === '--help' || arg === 'help') {
      help = true;
    } else if (arg === '--print-config') {
      printConfig = true;
    } else if (arg === '--sync-plugin') {
      syncPlugin = true;
    } else if (arg === '--dedupe-global') {
      dedupeGlobal = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('--ide=')) {
      ide = arg.slice('--ide='.length);
    } else if (arg === '--ide') {
      if (argv[i + 1] && !String(argv[i + 1]).startsWith('-')) {
        ide = String(argv[i + 1]);
        i += 1;
      }
    } else if (arg.startsWith('--scope=')) {
      scope = arg.slice('--scope='.length);
    } else if (arg === '--scope') {
      if (argv[i + 1] && !String(argv[i + 1]).startsWith('-')) {
        scope = String(argv[i + 1]);
        i += 1;
      }
    } else if (arg.startsWith('--root=')) {
      rootDir = arg.slice('--root='.length);
    } else if (arg === '--root') {
      if (argv[i + 1] && !String(argv[i + 1]).startsWith('-')) {
        rootDir = String(argv[i + 1]);
        i += 1;
      }
    } else if (arg === '--lang' || arg === '-l') {
      if (argv[i + 1] && !String(argv[i + 1]).startsWith('-')) {
        i += 1;
      }
    }
  }

  return { help, printConfig, syncPlugin, dedupeGlobal, dryRun, json, rootDir, ide, scope };
}

/**
 * Builds ready-to-paste MCP client configuration snippets (Antigravity, Claude Code, Cursor, generic mcpServers).
 */
function buildMcpConfigSnippets(rootDir = process.cwd()) {
  const resolvedRoot = path.resolve(rootDir);
  const newRuntimeScript = path.join(resolvedRoot, '.agents', 'acm', 'runtime', 'mcp-server.cjs');
  const legacyV2Script = path.join(resolvedRoot, 'scripts', 'acm', 'mcp-server.cjs');
  const bundleMcpScript = path.resolve(__dirname, 'mcp-server.cjs');
  const chosenScript = fs.existsSync(newRuntimeScript)
    ? newRuntimeScript
    : fs.existsSync(legacyV2Script)
      ? legacyV2Script
      : bundleMcpScript;
  const localScriptPath = chosenScript.replace(/\\/g, '/');
  return {
    recommendedNpx: {
      mcpServers: {
        'agent-context-memory': {
          command: 'npx',
          args: ['-y', 'agent-context-memory@latest', 'mcp'],
          env: {
            ACM_ROOT_DIR: resolvedRoot.replace(/\\/g, '/'),
          },
        },
      },
    },
    globalCli: {
      mcpServers: {
        'agent-context-memory': {
          command: 'acm',
          args: ['mcp'],
        },
      },
    },
    localNodeScript: {
      mcpServers: {
        'agent-context-memory': {
          command: 'node',
          args: [localScriptPath, `--root=${resolvedRoot.replace(/\\/g, '/')}`],
        },
      },
    },
    globalMultiWorkspace: {
      mcpServers: {
        'agent-context-memory': {
          command: 'npx',
          args: ['-y', 'agent-context-memory@latest', 'mcp'],
        },
      },
      note: 'Omit fixed ACM_ROOT_DIR / --root and pass optional rootDir per tool call to isolate multiple workspaces safely.',
    },
    vscodeProject: {
      servers: {
        'agent-context-memory': {
          type: 'stdio',
          command: 'npx',
          args: ['-y', 'agent-context-memory@latest', 'mcp'],
        },
      },
      note: 'Target file: .vscode/mcp.json (VS Code Copilot Chat MCP Apps webview).',
    },
  };
}

function fileUriToLocalDir(uriOrPath) {
  if (!uriOrPath || typeof uriOrPath !== 'string') return null;
  const trimmed = uriOrPath.trim();
  if (!trimmed) return null;
  let localPath = null;
  try {
    localPath = trimmed.startsWith('file://') ? fileURLToPath(trimmed) : path.resolve(trimmed);
  } catch (_) {
    return null;
  }
  try {
    const resolved = path.resolve(localPath);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return resolved;
    }
  } catch (_) {}
  return null;
}

function isBlockedInternalWorkspaceDir(dirPath) {
  return Boolean(dirPath && isIdeInternalOrPluginDir(dirPath) && !isAcmWorkspace(dirPath));
}

function getPersistedWorkspaces() {
  return loadRegisteredWorkspaces().filter((r) => r && !isBlockedInternalWorkspaceDir(r));
}

/**
 * 뷰어 프로젝트 선택상자 후보 목록을 만든다.
 * IDE가 연 폴더(clientRoots)는 'ide' 그룹, 세션 최근 사용·레지스트리·서버 cwd는 'recent' 그룹으로 전달한다.
 */
function buildViewerWorkspaceList(ctx, activeRootDir, clientRoots) {
  return listViewerWorkspaces(
    activeRootDir,
    [
      ...(Array.isArray(ctx.recentWorkspaces) ? ctx.recentWorkspaces : []),
      ...getPersistedWorkspaces(),
      ctx.rootDir,
    ],
    {
      ideRoots: Array.isArray(clientRoots) ? clientRoots : [],
      excludeUninitializedFallbackRoots: [ctx.rootDir],
    }
  );
}

function recordRecentWorkspace(ctx, dirPath, options = {}) {
  if (!ctx || !dirPath) return;
  const resolved = path.resolve(dirPath);
  if (isBlockedInternalWorkspaceDir(resolved)) return;
  if (!Array.isArray(ctx.recentWorkspaces)) {
    ctx.recentWorkspaces = [];
  }
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const filtered = ctx.recentWorkspaces.filter(
    (p) => (process.platform === 'win32' ? p.toLowerCase() : p) !== key
  );
  filtered.unshift(resolved);
  ctx.recentWorkspaces = filtered.slice(0, 20);
  if (options.persist !== false && (options.allowUninitialized || isAcmWorkspace(resolved))) {
    registerWorkspace(resolved, {
      requireInitialized: !options.allowUninitialized,
      allowTemp: Boolean(options.allowTemp),
      force: Boolean(options.force),
    });
  }
}

function resolveViewerActiveRoot(hasExplicitRoot, effectiveRootDir, clientRoots, ctx) {
  if (hasExplicitRoot) {
    return effectiveRootDir;
  }
  const validClient = (Array.isArray(clientRoots) ? clientRoots : []).filter(
    (r) => r && !isBlockedInternalWorkspaceDir(r)
  );
  const validRecent = (
    ctx && Array.isArray(ctx.recentWorkspaces) ? ctx.recentWorkspaces : []
  ).filter((r) => r && !isBlockedInternalWorkspaceDir(r));
  const validPersisted = getPersistedWorkspaces();

  return (
    validClient.find((r) => isAcmWorkspace(r)) ||
    (ctx && ctx.rootDir && isAcmWorkspace(ctx.rootDir) && !isBlockedInternalWorkspaceDir(ctx.rootDir)
      ? ctx.rootDir
      : null) ||
    validRecent.find((r) => isAcmWorkspace(r)) ||
    validPersisted.find((r) => isAcmWorkspace(r)) ||
    validClient[0] ||
    validRecent[0] ||
    validPersisted[0] ||
    (ctx && ctx.rootDir && !isBlockedInternalWorkspaceDir(ctx.rootDir)
      ? ctx.rootDir
      : effectiveRootDir)
  );
}

function resolveEffectiveRootDir(rawRootDir, defaultRootDir) {
  if (rawRootDir === undefined || rawRootDir === null) {
    return defaultRootDir;
  }
  const trimmed = String(rawRootDir).trim();
  if (!trimmed) {
    return defaultRootDir;
  }
  const resolved = path.resolve(trimmed);
  let isDir = false;
  try {
    isDir = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
  } catch (_) {
    isDir = false;
  }
  if (!isDir) {
    throw new Error(`Invalid rootDir: "${rawRootDir}" does not exist or is not a directory.`);
  }
  return resolved;
}

function buildViewerToolResponse(effectiveRootDir, args, ctx, lang) {
  const tab = args.tab || 'tasks';
  const status = args.status || 'all';
  const scope = args.scope || 'project';
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const readOnly = Boolean(args.readOnly);
  const overview = getViewerOverview(effectiveRootDir, { lang });
  const listRes = query
    ? searchViewerItems(effectiveRootDir, {
        query,
        kind: tab === 'archive' ? 'archive' : 'all',
        scope,
        limit: 100,
        lang,
      })
    : listViewerItems(effectiveRootDir, {
        tab,
        status,
        scope,
        limit: 100,
        lang,
      });

  const workspaces = buildViewerWorkspaceList(ctx, effectiveRootDir, ctx.clientRoots);

  const topLines = (listRes.items || [])
    .slice(0, 5)
    .map((it) => `- ${it.code} [${it.statusLabel || it.status}] ${it.title}`);
  const summaryText = [
    `[ACM Viewer] provider=${overview.provider} tasks=${overview.counts.tasks.visible} (active=${overview.counts.tasks.active}, ready=${overview.counts.tasks.ready}) patterns=${overview.counts.patterns.total} adrs=${overview.counts.adrs.total} archive=${overview.counts.archive}`,
    `Tab=${tab} (${listRes.total} total)${query ? ` query="${query}"` : ''}:`,
    ...topLines,
  ].join('\n');

  return {
    __mcpStructured: true,
    text: summaryText,
    structuredContent: {
      ok: true,
      rootDir: effectiveRootDir,
      workspaces,
      readOnly,
      tab,
      status,
      scope: listRes.scope || scope,
      query,
      overview,
      items: listRes.items,
      total: listRes.total,
    },
  };
}

// MCP 연결은 재개 가능한 제품 세션이 아니다. 보고 오류는 도구 실행을 막지 않는다.
function endActivity(ctx) {
  const activity = ctx.activity;
  if (!activity?.root) return;
  const root = activity.root;
  activity.root = null;
  try {
    if (!isAcmWorkspace(root) || !fs.existsSync(activity.dbPath)) return;
    const store = createMemoryStore(root, { dbPath: activity.dbPath, skipProjection: true,
      skipWorkspaceRegistry: true, skipMirror: true });
    try { store.clearActivity?.(activity.instance); } finally { store.close(); }
  } catch { /* 비정상 종료와 같은 방식으로 만료 처리 */ }
}

function signalActivity(ctx, store, root, taskUid) {
  const activity = ctx.activity;
  if (!activity || !store.signalActivity) return;
  try {
    if (taskUid) {
      if (activity.root !== root) endActivity(ctx);
      activity.root = root;
      activity.dbPath = store.dbPath;
    }
    if (activity.root === root) store.signalActivity(activity, taskUid);
  } catch { /* 보조 활동 표시만 생략 */ }
}

function executeToolCall(name, rawArgs, ctx) {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
  const hasExplicitRoot =
    args.rootDir !== undefined && args.rootDir !== null && String(args.rootDir).trim() !== '';
  const effectiveRootDir = resolveEffectiveRootDir(args.rootDir, ctx.rootDir);
  if (hasExplicitRoot) {
    recordRecentWorkspace(ctx, effectiveRootDir);
  }
  const isDefaultRoot = effectiveRootDir === ctx.rootDir;
  const effectiveLang = isDefaultRoot
    ? ctx.lang
    : resolveLanguage(effectiveRootDir, ctx.explicitLang || null);
  const effectiveTr = isDefaultRoot ? ctx.tr : createTranslator(effectiveLang);

  if (name === 'acm_sync') {
    const direction = args.direction || 'status';
    if (!['both', 'pull', 'push', 'status'].includes(String(direction))) {
      throw new Error(`Invalid sync direction: "${direction}". Expected both, pull, push, or status.`);
    }
    if (args.branch !== undefined && !isValidRefName(args.branch)) {
      throw new Error(effectiveTr('dbCli.syncInvalidRef', { ref: args.branch }));
    }
    if (args.remote !== undefined && !isValidRefName(args.remote)) {
      throw new Error(effectiveTr('dbCli.syncInvalidRef', { ref: args.remote }));
    }
    return syncWithGitOrphan(effectiveRootDir, {
      direction,
      dryRun: Boolean(args.dryRun),
      branch: args.branch,
      remote: args.remote,
      autoScrub: args.autoScrub !== undefined ? Boolean(args.autoScrub) : undefined,
      lang: effectiveLang,
    });
  }

  if (name === 'acm_cloud_sync') {
    const action = args.action === undefined ? 'status' : args.action;
    const CLOUD_ACTIONS = [
      'status',
      'list',
      'diff',
      'push',
      'pull',
      'branch_list',
      'branch_create',
      'branch_switch',
      'branch_reset',
      'branch_delete',
      'profile_list',
      'profile_create',
      'profile_clone',
      'profile_rename',
      'profile_switch',
      'profile_reset',
      'profile_delete',
    ];
    // 문자열이 아닌 값(배열 등)이 String() 변환으로 검증을 통과해 다른 분기로 흘러가지 않게 한다.
    if (typeof action !== 'string' || !CLOUD_ACTIONS.includes(action)) {
      throw new Error(`Invalid cloud action: ${JSON.stringify(action) ?? String(action)}. Expected ${CLOUD_ACTIONS.join(', ')}.`);
    }
    if (action.startsWith('branch_')) {
      return runCloudBranchTool(action, args, effectiveRootDir, effectiveLang);
    }
    if (action.startsWith('profile_')) {
      return runCloudProfileTool(action, args, effectiveRootDir, effectiveLang);
    }
    if (action === 'status') {
      return getCloudStatus(effectiveRootDir, { lang: effectiveLang });
    }
    if (action === 'list') {
      return listCloudProjects(effectiveRootDir, { lang: effectiveLang });
    }
    if (action === 'diff') {
      return diffCloudSync(effectiveRootDir, { direction: args.direction || 'push', lang: effectiveLang });
    }
    if (action === 'push') {
      return pushCloudSync(effectiveRootDir, {
        dryRun: Boolean(args.dryRun),
        force: Boolean(args.force),
        prefer: args.prefer,
        choices: args.choices,
        includeCustomConfig:
          args.includeCustomConfig !== undefined ? Boolean(args.includeCustomConfig) : undefined,
        lang: effectiveLang,
      });
    }
    const strategy = args.strategy || 'merge';
    if (!['merge', 'replace'].includes(String(strategy))) {
      throw new Error(`Invalid cloud pull strategy: "${strategy}". Expected merge or replace.`);
    }
    return pullCloudSync(effectiveRootDir, {
      strategy,
      prefer: args.prefer,
      choices: args.choices,
      dryRun: Boolean(args.dryRun),
      applyRootRules: Boolean(args.applyRootRules),
      lang: effectiveLang,
    });
  }

  if (name === 'acm_viewer') {
    const finishViewer = (roots) => {
      const chosen = resolveViewerActiveRoot(hasExplicitRoot, effectiveRootDir, roots, ctx);
      recordRecentWorkspace(ctx, chosen);
      const targetLang =
        chosen === ctx.rootDir
          ? ctx.lang
          : resolveLanguage(chosen, ctx.explicitLang || null);
      return buildViewerToolResponse(chosen, args, ctx, targetLang);
    };
    if (!hasExplicitRoot && ctx.clientSupportsRoots && typeof ctx.requestClientRoots === 'function') {
      return ctx.requestClientRoots(false).then(finishViewer);
    }
    return finishViewer(ctx.clientRoots);
  }

  if (name === 'acm_viewer_data') {
    const action = String(args.action || '').trim();
    const payload = args.payload && typeof args.payload === 'object' ? args.payload : {};
    if (action === 'workspaces') {
      const finishWorkspaces = (roots) => {
        const list = Array.isArray(roots) ? roots : [];
        const chosenRoot = resolveViewerActiveRoot(hasExplicitRoot, effectiveRootDir, list, ctx);
        const workspaces = buildViewerWorkspaceList(ctx, chosenRoot, list);
        const activeEntry = workspaces.find((w) => w.active) || workspaces[0] || null;
        const activeRootDir = activeEntry ? activeEntry.path : '';
        const data = {
          ok: true,
          activeRootDir,
          workspaces,
        };
        return {
          __mcpStructured: true,
          text: JSON.stringify(data, null, 2),
          structuredContent: data,
        };
      };
      if (ctx.clientSupportsRoots && typeof ctx.requestClientRoots === 'function') {
        return ctx.requestClientRoots(true).then(finishWorkspaces);
      }
      return finishWorkspaces(ctx.clientRoots);
    }

    if (action === 'open_workspace') {
      const rawPath =
        (payload && typeof payload.rootDir === 'string' ? payload.rootDir : '') ||
        (typeof args.rootDir === 'string' ? args.rootDir : '');
      if (!String(rawPath || '').trim()) {
        throw new Error('Workspace path is required.');
      }
      const targetDir = resolveEffectiveRootDir(rawPath, '');
      if (isBlockedInternalWorkspaceDir(targetDir)) {
        throw new Error(effectiveTr('viewer.pluginWorkspaceBlocked', { rootDir: targetDir }));
      }
      recordRecentWorkspace(ctx, targetDir, {
        persist: true,
        allowUninitialized: true,
        allowTemp: true,
        force: true,
      });
      const targetLang = resolveLanguage(targetDir, ctx.explicitLang || null);
      const overview = getViewerOverview(targetDir, { lang: targetLang });
      const workspaces = buildViewerWorkspaceList(ctx, targetDir, ctx.clientRoots);
      const data = {
        ok: true,
        activeRootDir: targetDir,
        workspaces,
        overview,
      };
      return {
        __mcpStructured: true,
        text: JSON.stringify(data, null, 2),
        structuredContent: data,
      };
    }

    const viewerReadRoot =
      !hasExplicitRoot && isBlockedInternalWorkspaceDir(effectiveRootDir)
        ? resolveViewerActiveRoot(false, effectiveRootDir, ctx.clientRoots, ctx)
        : effectiveRootDir;
    const viewerReadLang =
      viewerReadRoot === effectiveRootDir
        ? effectiveLang
        : resolveLanguage(viewerReadRoot, ctx.explicitLang || null);

    if (action === 'cloud_status' || action === 'cloud_projects' || action === 'cloud_profiles') {
      const load = action === 'cloud_status' ? viewerCloudStatus
        : action === 'cloud_profiles' ? listCloudProfiles : listCloudProjects;
      return load(viewerReadRoot, { lang: viewerReadLang }).then((res) => {
        const data = cloudViewerPayload(res);
        return {
          __mcpStructured: true,
          text: JSON.stringify(data, null, 2),
          structuredContent: data,
        };
      });
    }

    if (['cloud_setup', 'cloud_auth_status', 'cloud_logout'].includes(action)) {
      if (payload.readOnly === true) throw new Error(effectiveTr('viewer.readOnlyBlocked'));
      if (!isAcmWorkspace(effectiveRootDir)) {
        throw new Error(effectiveTr('viewer.uninitializedWorkspaceBlocked', { rootDir: effectiveRootDir }));
      }
      return viewerCloudAccount(effectiveRootDir, action.slice(6), payload, { lang: effectiveLang })
        .then(data => ({ __mcpStructured: true, text: JSON.stringify(data), structuredContent: data }));
    }

    if (action === 'cloud_profile') {
      if (payload.readOnly === true) throw new Error(effectiveTr('viewer.readOnlyBlocked'));
      if (!isAcmWorkspace(effectiveRootDir)) {
        throw new Error(effectiveTr('viewer.uninitializedWorkspaceBlocked', { rootDir: effectiveRootDir }));
      }
      return viewerCloudProfile(effectiveRootDir, payload, { lang: effectiveLang })
        .then(data => ({ __mcpStructured: true, text: JSON.stringify(data), structuredContent: data }));
    }

    if (action === 'cloud_push') {
      if (payload.readOnly === true) {
        throw new Error(effectiveTr('viewer.readOnlyBlocked'));
      }
      if (!isAcmWorkspace(effectiveRootDir)) {
        throw new Error(
          effectiveTr('viewer.uninitializedWorkspaceBlocked', { rootDir: effectiveRootDir })
        );
      }
      return pushCloudSync(effectiveRootDir, {
        ...viewerSyncOptions(payload),
        force: Boolean(payload.force),
        includeCustomConfig:
          payload.includeCustomConfig !== undefined
            ? Boolean(payload.includeCustomConfig)
            : undefined,
        lang: effectiveLang,
      }).then((res) => {
        const data = cloudViewerPayload(res);
        return {
          __mcpStructured: true,
          text: JSON.stringify(data, null, 2),
          structuredContent: data,
        };
      });
    }

    if (action === 'cloud_pull') {
      if (payload.readOnly === true) {
        throw new Error(effectiveTr('viewer.readOnlyBlocked'));
      }
      if (!isAcmWorkspace(effectiveRootDir)) {
        throw new Error(
          effectiveTr('viewer.uninitializedWorkspaceBlocked', { rootDir: effectiveRootDir })
        );
      }
      const strategy = payload.strategy === 'replace' ? 'replace' : 'merge';
      return pullCloudSync(effectiveRootDir, {
        strategy,
        ...viewerSyncOptions(payload),
        applyRootRules: false,
        lang: effectiveLang,
      }).then((res) => {
        const data = cloudViewerPayload(res);
        return {
          __mcpStructured: true,
          text: JSON.stringify(data, null, 2),
          structuredContent: data,
        };
      });
    }

    let data;
    switch (action) {
      case 'overview':
        data = getViewerOverview(viewerReadRoot, { lang: viewerReadLang });
        break;
      case 'items':
        data = listViewerItems(viewerReadRoot, {
          groupName: args.groupName || '',
          tab: args.tab || 'tasks',
          status: args.status || 'all',
          scope: args.scope || 'project',
          limit: args.limit !== undefined ? Number(args.limit) : 200,
          lang: viewerReadLang,
        });
        break;
      case 'search':
        data = searchViewerItems(viewerReadRoot, {
          query: args.query || '',
          kind: args.kind || 'all',
          scope: args.scope || 'project',
          limit: args.limit !== undefined ? Number(args.limit) : 50,
          lang: viewerReadLang,
        });
        break;
      case 'detail':
        if (payload.transcript !== undefined && (payload.readOnly || args.scope !== 'project' ||
            payload.handoff || viewerReadRoot !== effectiveRootDir)) throw Error(effectiveTr('viewer.readOnlyBlocked'));
        data = {
          ok: true,
          item: getViewerItemDetail(viewerReadRoot, {
            kind: args.kind || '',
            idOrCode: args.idOrCode || '',
            scope: args.scope || 'auto',
            handoff: payload.handoff === true,
            transcript: payload.transcript,
            lang: viewerReadLang,
          }),
        };
        break;
      case 'task_upsert':
        data = upsertViewerTask(effectiveRootDir, payload, { lang: effectiveLang });
        break;
      case 'task_delete':
        data = deleteViewerTask(effectiveRootDir, payload, { lang: effectiveLang });
        break;
      case 'task_complete':
        data = completeViewerTask(effectiveRootDir, payload, { lang: effectiveLang });
        break;
      case 'session_archive': {
        if (payload.readOnly || args.scope !== 'project') throw Error(effectiveTr('viewer.readOnlyBlocked'));
        data = require('./storage/session-archive.cjs').viewerArchive(effectiveRootDir, payload);
        break;
      }
      case 'task_archive':
        data = archiveViewerTask(effectiveRootDir, payload, { lang: effectiveLang });
        break;
      case 'task_reorder':
        data = reorderViewerSubtasks(effectiveRootDir, payload, { lang: effectiveLang });
        break;
      case 'task_commit_preview':
        if (payload.readOnly === true) {
          throw new Error(effectiveTr('viewer.readOnlyBlocked'));
        }
        data = previewViewerTaskCommit(effectiveRootDir, payload, { lang: effectiveLang });
        break;
      case 'task_commit':
        if (payload.readOnly === true) {
          throw new Error(effectiveTr('viewer.readOnlyBlocked'));
        }
        data = commitViewerTask(effectiveRootDir, payload, { lang: effectiveLang });
        break;
      case 'compact':
        data = runViewerCompact(effectiveRootDir, payload, { lang: effectiveLang });
        break;
      default:
        throw new Error(`Unknown viewer data action: ${action}`);
    }
    return {
      __mcpStructured: true,
      text: JSON.stringify(data, null, 2),
      structuredContent: data,
    };
  }

  if (name === 'acm_pattern_save' && String(args.scope || '').trim().toLowerCase() === 'global') {
    const payload = pickDefined(args, [
      'title',
      'category',
      'summary',
      'symptom',
      'solution',
      'relatedFiles',
      'tags',
      'supersedesCode',
      'supersedesUid',
      'author',
    ]);
    const gs = openGlobalStore({
      lang: effectiveLang,
      defaultAuthor: resolveDefaultAuthor(loadConfig(effectiveRootDir)),
    });
    try {
      const pattern = gs.upsertPattern({ ...payload, scope: 'global' });
      return {
        saved: true,
        scope: 'global',
        storePath: gs.storePath,
        pattern,
      };
    } finally {
      gs.close();
    }
  }

  if (name === 'acm_pattern_get' && String(args.scope || '').trim().toLowerCase() === 'global') {
    const idOrCode = typeof args.idOrCode === 'string' ? args.idOrCode.trim() : '';
    if (!idOrCode) {
      throw new Error(effectiveTr('dbCli.missingArg', { arg: 'idOrCode' }));
    }
    const gs = openGlobalStore({ lang: effectiveLang });
    try {
      const pattern = gs.getPattern(idOrCode);
      if (!pattern || pattern.deletedAt) {
        throw new Error(effectiveTr('dbCli.notFound', { id: idOrCode }));
      }
      return { pattern, source: 'global' };
    } finally {
      gs.close();
    }
  }

  if (name === 'acm_search') {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query) {
      throw new Error(effectiveTr('dbCli.missingArg', { arg: 'query' }));
    }
    const { searchScope, includeGlobal } = normalizeSearchScope(args.searchScope, {
      includeGlobal: Boolean(args.includeGlobal),
      lang: effectiveLang,
    });
    // 저장소에서는 예산 없이 받고, 예산은 실제 응답 크기를 기준으로 buildSearchResponse에서만 적용한다.
    const detail = normalizeSearchDetail(args.detail, 'summary', effectiveLang);
    if (searchScope !== 'project' || includeGlobal) {
      const res = searchAcrossScopes(effectiveRootDir, query, {
        kind: args.kind || 'all',
        limit: args.limit !== undefined ? Number(args.limit) : 10,
        searchScope,
        includeGlobal,
        projectFilter: args.projectId ? String(args.projectId).trim() : null,
        lang: effectiveLang,
      });
      const response = buildSearchResponse(
        {
          query,
          searchScope: res.searchScope,
          includeGlobal: res.includeGlobal,
          detail,
          sources: res.sources,
        },
        res.results,
        { query, detail, tokenBudget: args.tokenBudget }
      );
      recordSearchUsageAt(effectiveRootDir, response.results, { opened: detail === 'full' });
      return response;
    }
  }

  const config = loadConfig(effectiveRootDir);
  const skipProjForCall =
    name !== 'acm_task_upsert' &&
    name !== 'acm_task_complete' &&
    name !== 'acm_task_reorder' &&
    name !== 'acm_task_delete' &&
    name !== 'acm_compact';
  const store = createMemoryStore(effectiveRootDir, {
    config,
    lang: effectiveLang,
    skipProjection: skipProjForCall,
  });

  try {
    if (name !== 'acm_task_upsert') signalActivity(ctx, store, effectiveRootDir);
    switch (name) {
      case 'acm_status': {
        const stats = store.getStats();
        const activeTasks = store.listTasks({ includeDone: false }).map((task) => ({
          uid: task.uid,
          code: task.code,
          title: task.title,
          status: task.status,
          owner: task.owner || '',
          groupName: task.groupName || '',
          parentUid: task.parentUid || null,
          parentCode: task.parentCode || null,
        }));
        const allVisibleTasks = store.listTasks({ includeDone: true, includeArchived: false });
        const cleanupSuggestions = detectTaskCleanupSuggestions(allVisibleTasks, { lang: effectiveLang });
        const gitEnv = checkGitEnvironment(effectiveRootDir, { requireVersion: false });
        // 커밋 완료(푸시 대기) 태스크의 원격 반영을 확인하고, 남은 대기 목록을 보고한다(저장 상태는 done 유지).
        const pushReconcile =
          gitEnv.available && gitEnv.isRepo
            ? reconcilePushState(effectiveRootDir, store, { lang: effectiveLang })
            : null;
        const pushPendingTasks =
          typeof store.listPushPendingTasks === 'function'
            ? store.listPushPendingTasks().map((task) => ({
                code: task.code,
                title: task.title,
                commitSha: task.commitSha || null,
                completedAt: task.completedAt || null,
              }))
            : [];
        // 커밋은 됐지만 완료 기록에 실패한 태스크. 찾았을 때만 응답에 넣는다.
        const unrecordedCommits =
          gitEnv.available && gitEnv.isRepo && activeTasks.some((task) => task.status === 'ready')
            ? getUnrecordedCommits(effectiveRootDir, { lang: effectiveLang })
            : [];
        const payload = {
          provider: stats.provider,
          rootDir: effectiveRootDir,
          stats,
          retention: config.retention,
          activeTasks,
          pushPendingTasks,
          pushConfirmed: pushReconcile ? pushReconcile.pushed : [],
          ...(unrecordedCommits.length > 0 ? { unrecordedCommits } : {}),
          cleanupSuggestions,
          syncConfig: config.sync,
          onlineConfig: {
            provider: config.online ? config.online.provider : null,
            projectId: config.online ? config.online.projectId : null,
            includeCustomConfig: Boolean(config.online && config.online.includeCustomConfig),
            autoScrub: config.online ? config.online.autoScrub !== false : true,
          },
          gitAvailable: Boolean(gitEnv.available && gitEnv.isRepo),
        };
        try {
          const { detectRuleLanguageDrift, formatRuleLanguageDrift } = require('./sync-agent-rules.cjs');
          const languageDrift = detectRuleLanguageDrift(effectiveRootDir, { config });
          if (languageDrift.mismatch) {
            payload.languageDrift = {
              ...languageDrift,
              message: formatRuleLanguageDrift(languageDrift, effectiveLang).join('\n'),
            };
          }
        } catch (_) {}
        // L2 지식 축적이 정체되었거나(stale) 목록을 읽지 못해 판단할 수 없을 때(unknown)만 포함한다.
        try {
          const knowledgeHealth = summarizeKnowledgeHealth(store);
          if (knowledgeHealth.stale || knowledgeHealth.status === 'unknown') {
            payload.knowledgeHealth = {
              ...knowledgeHealth,
              message: formatHealthLines(knowledgeHealth, effectiveTr).join('\n'),
            };
          }
        } catch (_) {}
        const legacyCheck = detectLegacyHostInstallation(effectiveRootDir);
        if (legacyCheck.upgradeRecommended) {
          payload.legacyRuntime = {
            upgradeRecommended: true,
            hasLegacyRuntimeDir: legacyCheck.hasLegacyRuntimeDir,
            hasLegacyV2Dir: legacyCheck.hasLegacyV2Dir,
            hasLegacyV1: legacyCheck.hasLegacyV1,
            command: 'npx agent-context-memory update',
          };
        }
        payload.storage = {
          provider: stats.provider,
          dbPath: stats.dbPath || null,
          isExternalDb: Boolean(stats.isExternalDb),
        };
        let globalStoreSummary = {
          exists: false,
          path: resolveGlobalStoreDir(),
          patterns: { total: 0, active: 0, superseded: 0, archived: 0 },
        };
        if (shouldAllowImplicitGlobalFallback(effectiveRootDir)) {
          const gs = openGlobalStore({ lang: effectiveLang });
          try {
            globalStoreSummary = gs.getStats();
          } finally {
            gs.close();
          }
        }
        payload.globalStore = globalStoreSummary;
        if (stats.provider === 'sqlite' && typeof store.getLastSyncCommit === 'function') {
          payload.lastSyncCommit = store.getLastSyncCommit() || null;
          payload.lastOnlineSync =
            typeof store.getLastOnlineSync === 'function' ? store.getLastOnlineSync() : null;
          payload.recentSyncHistoryCount =
            typeof store.getSyncHistory === 'function' ? store.getSyncHistory(5).length : 0;
        }
        return payload;
      }

      case 'acm_search': {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) {
          throw new Error(effectiveTr('dbCli.missingArg', { arg: 'query' }));
        }
        const results = store.search(query, {
          kind: args.kind || 'all',
          limit: args.limit !== undefined ? Number(args.limit) : 10,
        });
        const detail = normalizeSearchDetail(args.detail, 'summary', effectiveLang);
        const response = buildSearchResponse({ query, searchScope: 'project', detail }, results, {
          query,
          detail,
          tokenBudget: args.tokenBudget,
        });
        // MCP의 기본값은 요약이므로 full은 항상 직접 지정한 것이다.
        recordSearchUsage(store, response.results, { opened: detail === 'full' });
        return response;
      }

      case 'acm_session_archive':
        return require('./storage/session-archive.cjs').archive(store, args);
      case 'acm_task_transcript':
        return require('./session-transcript.cjs').transcript(store, args.idOrCode, args);
      case 'acm_task_checkpoint':
        if (args.handoff === true) {
          if (args.patch !== undefined) throw Error('인수인계 조회와 체크포인트 저장을 동시에 요청할 수 없습니다.');
          return require('./storage/handoff.cjs').handoff(store, args.idOrCode, effectiveLang);
        }
        return require('./storage/checkpoints.cjs').checkpoint(store, args.idOrCode, args);
      case 'acm_task_list': {
        if (args.idOrCode !== undefined) {
          const id = String(args.idOrCode).trim();
          const task = id && store.getTask(id);
          if (!task || task.deletedAt) throw new Error(effectiveTr('dbCli.notFound', { id }));
          return { provider: config.storage.provider, count: 1, tasks: [{ ...attachCommitJoins(store, [task])[0], ...taskRelations(store, task) }] };
        }
        const tasks = store.listTasks({
          status: args.status,
          includeDone: Boolean(args.includeDone),
          parentCode: args.parentCode,
          groupName: args.groupName,
        });
        const allVisibleTasks = store.listTasks({ includeDone: true, includeArchived: false });
        const cleanupSuggestions = detectTaskCleanupSuggestions(allVisibleTasks, { lang: effectiveLang });
        return {
          provider: config.storage.provider,
          count: tasks.length,
          tasks: attachCommitJoins(store, tasks),
          cleanupSuggestions,
        };
      }

      case 'acm_task_upsert': {
        let existing = null;
        if (args.idOrCode !== undefined && args.idOrCode !== null && String(args.idOrCode).trim()) {
          existing = store.getTask(String(args.idOrCode).trim());
          if (!existing || existing.deletedAt) {
            throw new Error(effectiveTr('dbCli.notFound', { id: args.idOrCode }));
          }
        }

        const fields = pickDefined(args, [
          'title',
          'status',
          'purpose',
          'results',
          'targets',
          'groupName',
          'parentCode',
          'parentUid',
          'owner',
          'scope',
        ]);
        const payload = existing
          ? { uid: existing.uid, code: existing.code, ...fields }
          : fields;

        const task = store.upsertTask(payload, {
          skipValidation: Boolean(args.skipValidation),
          // skipValidation은 Ready 3요소 검증만 건너뛴다. 미완료 하위 태스크가 남은 부모의 done 전환과
          // 일반 등록·수정을 통한 done 지정은 항상 막는다.
          enforceSubtaskGuard: true,
          enforceLifecycleGuard: true,
          lang: effectiveLang,
        });
        if (task.status === 'in_progress' && fields.status === 'in_progress') {
          signalActivity(ctx, store, effectiveRootDir, task.uid);
        }
        const result = {
          action: existing ? 'updated' : 'created',
          task,
        };
        const openSubtasksWarning = buildOpenSubtasksWarning(store, task, effectiveLang);
        const readyWarnings = buildReadyTaskWarnings(effectiveRootDir, task, {
          previousStatus: existing ? existing.status : null,
          changed: fields.results !== undefined || fields.targets !== undefined,
          lang: effectiveLang,
        });
        const warnings = [...releasedJoinWarnings(store, effectiveLang), ...(openSubtasksWarning ? [openSubtasksWarning] : []), ...readyWarnings];
        if (warnings.length > 0) {
          result.warnings = warnings;
        }
        // in_progress 전환: 관련 패턴·ADR, ready 전환: 패턴·ADR 기록 후보(해당될 때만 포함)
        if (task.status === 'in_progress' && existing?.status !== task.status) {
          Object.assign(result, taskRelations(store, task));
        }
        const hints = buildTransitionHints(store, task, existing?.status, result.relatedRecords);
        if (hints) {
          // 조회 실패는 status(partial | failed)·failures와 경고 문구로 함께 전달한다.
          const lines = formatHintLines(hints, effectiveTr);
          result.knowledgeHints = { ...serializeHints(hints), message: lines.join('\n') };
        }
        return result;
      }

      case 'acm_task_complete': {
        const idOrCode = typeof args.idOrCode === 'string' ? args.idOrCode.trim() : '';
        if (!idOrCode) {
          throw new Error(effectiveTr('dbCli.missingArg', { arg: 'idOrCode' }));
        }
        const commitSha =
          args.commitSha !== undefined && args.commitSha !== null && String(args.commitSha).trim()
            ? String(args.commitSha).trim()
            : null;
        const task = store.completeTask(idOrCode, commitSha, {
          lang: effectiveLang,
          enforceCompletionPolicy: true,
          completion: {
            type: args.completionType,
            reason: args.reason,
            approved: args.approved === true,
          },
        });
        const released = releasedJoinWarnings(store, effectiveLang);
        return {
          completed: true,
          completionType: task.completionType || null,
          task,
          ...(released.length ? { warnings: released } : {}),
        };
      }

      case 'acm_task_reorder': {
        const parentIdOrCode = typeof args.parentIdOrCode === 'string' ? args.parentIdOrCode.trim() : '';
        if (!parentIdOrCode) {
          throw new Error(effectiveTr('dbCli.missingArg', { arg: 'parentIdOrCode' }));
        }
        if (typeof store.reorderSubtasks !== 'function') {
          throw new Error(effectiveTr('storage.subtaskReorderUnsupported'));
        }
        const spec = pickDefined(args, ['orderedIds', 'moveId', 'beforeId', 'afterId', 'index', 'reset']);
        const res = store.reorderSubtasks(parentIdOrCode, spec, { lang: effectiveLang });
        return {
          ok: true,
          parent: res.parent,
          subtasks: res.subtasks,
          reset: Boolean(res.reset),
        };
      }

      case 'acm_task_delete': {
        const idOrCode = typeof args.idOrCode === 'string' ? args.idOrCode.trim() : '';
        if (!idOrCode) {
          throw new Error(effectiveTr('dbCli.missingArg', { arg: 'idOrCode' }));
        }
        const target = store.getTask(idOrCode);
        if (!target || target.deletedAt) {
          throw new Error(effectiveTr('dbCli.notFound', { id: idOrCode }));
        }
        if (!isTaskDeletable(target)) {
          throw new Error(
            effectiveTr('storage.taskDeleteStatusBlocked', {
              code: target.code,
              status: toDisplayStatus(target.status, effectiveLang),
            })
          );
        }
        const notice = getTaskDeleteNonRevertNotice(effectiveLang);
        const warning =
          target.status === 'done'
            ? effectiveTr('storage.taskDeleteDoneWarning', {
                code: target.code,
                shaSuffix: target.commitSha ? ` (SHA: ${String(target.commitSha).slice(0, 7)})` : '',
              })
            : null;

        if (args.confirm !== true) {
          return {
            deleted: false,
            requiresConfirmation: true,
            task: {
              uid: target.uid,
              code: target.code,
              title: target.title,
              status: target.status,
              commitSha: target.commitSha || null,
            },
            notice,
            warning,
            message: effectiveTr('dbCli.taskDeleteNeedsYes', {
              code: target.code,
              title: target.title,
            }),
          };
        }

        const deleted = store.deleteTask(target.uid, { lang: effectiveLang });
        const released = releasedJoinWarnings(store, effectiveLang);
        return {
          deleted: true,
          task: deleted,
          notice,
          ...(released.length ? { warnings: released } : {}),
        };
      }

      case 'acm_pattern_save': {
        if (
          args.scope !== undefined &&
          !['shared', 'local', 'global'].includes(String(args.scope).trim().toLowerCase())
        ) {
          throw new Error(effectiveTr('dbCli.invalidScope', { scope: args.scope }));
        }
        const payload = pickDefined(args, [
          'title',
          'category',
          'summary',
          'symptom',
          'solution',
          'relatedFiles',
          'tags',
          'supersedesCode',
          'supersedesUid',
          'author',
          'scope',
        ]);
        const pattern = store.upsertPattern(payload, { lang: effectiveLang });
        return {
          saved: true,
          pattern,
        };
      }

      case 'acm_pattern_get': {
        const idOrCode = typeof args.idOrCode === 'string' ? args.idOrCode.trim() : '';
        if (!idOrCode) {
          throw new Error(effectiveTr('dbCli.missingArg', { arg: 'idOrCode' }));
        }
        const lookupScope = args.scope ? String(args.scope).trim().toLowerCase() : 'auto';
        if (!['auto', 'project', 'global'].includes(lookupScope)) {
          throw new Error(effectiveTr('dbCli.invalidScope', { scope: args.scope }));
        }
        const pattern = store.getPattern(idOrCode);
        if (pattern && !pattern.deletedAt) {
          return { pattern: openPattern(store, pattern), source: 'project' };
        }
        if (lookupScope === 'auto' && shouldAllowImplicitGlobalFallback(effectiveRootDir)) {
          const gs = openGlobalStore({ lang: effectiveLang });
          try {
            const gPattern = gs.getPattern(idOrCode);
            if (gPattern && !gPattern.deletedAt) {
              return { pattern: gPattern, source: 'global' };
            }
          } finally {
            gs.close();
          }
        }
        throw new Error(effectiveTr('dbCli.notFound', { id: idOrCode }));
      }

      case 'acm_adr_add': {
        const payload = pickDefined(args, [
          'title',
          'date',
          'summary',
          'relatedArea',
          'relatedTaskCode',
          'branch',
          'context',
          'decision',
          'impact',
          'author',
          'scope',
        ]);
        const adr = store.upsertAdr(payload, { lang: effectiveLang });
        return {
          saved: true,
          adr,
        };
      }

      case 'acm_compact': {
        const dryRun = args.dryRun !== undefined ? Boolean(args.dryRun) : true;
        const compactOpts = {
          dryRun,
          vacuum: args.vacuum !== undefined ? Boolean(args.vacuum) : true,
          exportArchive: Boolean(args.exportArchive),
          lang: effectiveLang,
        };
        if (args.doneTaskFtsDays !== undefined) {
          compactOpts.doneTaskFtsDays = Number(args.doneTaskFtsDays);
        }
        if (args.syncLogMaxRows !== undefined) {
          compactOpts.syncLogMaxRows = Number(args.syncLogMaxRows);
        }
        return store.compact(compactOpts);
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } finally {
    store.close();
  }
}

/**
 * Handles a single parsed JSON-RPC 2.0 request or notification.
 * Returns a JSON-RPC 2.0 response object, or null for notifications.
 */
function formatToolCallSuccess(id, payload) {
  if (payload && payload.__mcpStructured) {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [
          {
            type: 'text',
            text: payload.text,
          },
        ],
        structuredContent: payload.structuredContent,
      },
    };
  }
  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [
        {
          type: 'text',
          text: JSON.stringify(payload, null, 2),
        },
      ],
    },
  };
}

function formatToolCallError(id, err) {
  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              error: err && err.message ? err.message : String(err),
              ...structuredTaskErrorFields(err),
              ...(err && err.fieldConflicts ? { fieldConflicts: err.fieldConflicts } : {}),
            },
            null,
            2
          ),
        },
      ],
      isError: true,
    },
  };
}

function handleJsonRpcMessage(msg, ctx) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id: msg && typeof msg === 'object' && !Array.isArray(msg) && msg.id !== undefined ? msg.id : null,
      error: {
        code: -32600,
        message: 'Invalid Request',
      },
    };
  }

  const { id, method, params } = msg;

  // JSON-RPC notifications must not produce a response
  if (
    id === undefined ||
    method === 'notifications/initialized' ||
    method === 'notifications/cancelled' ||
    method.startsWith('notifications/')
  ) {
    if (method === 'notifications/roots/list_changed' && ctx) {
      ctx.clientRootsLoaded = false;
      ctx.clientRoots = [];
    }
    return null;
  }

  switch (method) {
    case 'initialize': {
      if (ctx && !ctx.activity) {
        const name = params?.clientInfo?.name;
        const label = typeof name === 'string' ? name.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 64) : '';
        ctx.activity = { instance: require('node:crypto').randomUUID(), label: label || 'MCP' };
      }
      const requestedVersion =
        params && typeof params.protocolVersion === 'string' && params.protocolVersion.trim()
          ? params.protocolVersion.trim()
          : DEFAULT_PROTOCOL_VERSION;
      if (ctx && params && params.capabilities && params.capabilities.roots) {
        ctx.clientSupportsRoots = true;
      }
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: requestedVersion,
          capabilities: {
            tools: {},
            resources: {},
          },
          serverInfo: {
            name: 'agent-context-memory',
            version: ACM_MANIFEST.version,
          },
          instructions: composeMcpInstructions(),
        },
      };
    }

    case 'ping': {
      return {
        jsonrpc: '2.0',
        id,
        result: {},
      };
    }

    case 'tools/list': {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: TOOLS,
        },
      };
    }

    case 'resources/list': {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          resources: RESOURCES,
        },
      };
    }

    case 'resources/read': {
      const uri = params && typeof params.uri === 'string' ? params.uri : '';
      if (uri !== ACM_VIEWER_RESOURCE_URI) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32602,
            message: `Unknown resource URI: ${uri}`,
          },
        };
      }
      const initialRoot = resolveViewerActiveRoot(false, ctx.rootDir, ctx.clientRoots, ctx);
      const initialLang = resolveLanguage(initialRoot, ctx.explicitLang || null);
      const html = renderViewerHtml({
        mode: 'mcp-app',
        lang: initialLang,
        readOnly: false,
        hostLabel: 'MCP App',
      });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri: ACM_VIEWER_RESOURCE_URI,
              mimeType: ACM_VIEWER_MIME_TYPE,
              text: html,
              _meta: {
                ui: {
                  prefersBorder: false,
                },
              },
            },
          ],
        },
      };
    }

    case 'tools/call': {
      const toolName = params && typeof params.name === 'string' ? params.name : '';
      if (!toolName || !TOOLS_BY_NAME.has(toolName)) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32602,
            message: `Unknown tool: ${toolName}`,
          },
        };
      }

      try {
        const resultOrPromise = executeToolCall(toolName, params.arguments, ctx);
        if (resultOrPromise && typeof resultOrPromise.then === 'function') {
          return resultOrPromise
            .then((payload) => formatToolCallSuccess(id, payload))
            .catch((err) => formatToolCallError(id, err));
        }
        return formatToolCallSuccess(id, resultOrPromise);
      } catch (err) {
        return formatToolCallError(id, err);
      }
    }

    default:
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32601,
          message: `Method not found: ${method}`,
        },
      };
  }
}

/**
 * Creates the tool execution context consumed by handleJsonRpcMessage / executeToolCall.
 * Shared by the stdio MCP server and in-process hosts (e.g. the VS Code extension).
 *
 * @param {object} options
 * @param {string} [options.rootDir] Default workspace root (resolved to an absolute path).
 * @param {string|null} [options.explicitLang] Pinned language; null re-resolves from config on every access.
 * @param {() => Promise<string[]>} [options.fetchClientRoots] Returns client roots as file:// URIs or local paths.
 * @param {boolean} [options.clientSupportsRoots] Initial roots capability (stdio servers enable it on initialize).
 */
function createToolContext(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.env.ACM_ROOT_DIR || process.cwd());
  const explicitLang = options.explicitLang !== undefined ? options.explicitLang : null;
  const fetchClientRoots =
    typeof options.fetchClientRoots === 'function' ? options.fetchClientRoots : null;

  const ctx = {
    rootDir,
    explicitLang,
    // Re-resolved on every access so `acm config set language` (or cloud pull) applies to a running
    // server without restart. An explicit --lang at startup stays pinned.
    get lang() {
      return resolveLanguage(rootDir, explicitLang);
    },
    get tr() {
      return createTranslator(resolveLanguage(rootDir, explicitLang));
    },
    clientSupportsRoots: Boolean(options.clientSupportsRoots),
    clientRoots: [],
    clientRootsLoaded: false,
    recentWorkspaces: [],
    async requestClientRoots(forceRefresh = false) {
      if (!ctx.clientSupportsRoots || !fetchClientRoots) return [];
      if (!forceRefresh && ctx.clientRootsLoaded) return ctx.clientRoots;
      try {
        const rawRoots = await fetchClientRoots();
        const resolved = [];
        for (const raw of Array.isArray(rawRoots) ? rawRoots : []) {
          const localDir = fileUriToLocalDir(raw);
          if (localDir) resolved.push(localDir);
        }
        ctx.clientRoots = resolved;
        ctx.clientRootsLoaded = true;
        return resolved;
      } catch (_) {
        ctx.clientRootsLoaded = true;
        return ctx.clientRoots || [];
      }
    },
  };
  return ctx;
}

/**
 * Starts a newline-delimited JSON-RPC 2.0 MCP server bound to input/output streams.
 */
function createMcpServer(options = {}) {
  const rootDir = path.resolve(
    options.rootDir || process.env.ACM_ROOT_DIR || process.cwd()
  );
  const explicitLang = options.explicitLang !== undefined ? options.explicitLang : options.lang || null;

  const input = options.input || process.stdin;
  const output = options.output || process.stdout;
  const errStream = options.errStream || process.stderr;

  const rl = readline.createInterface({
    input,
    crlfDelay: Infinity,
  });

  const writeResponse = (resp) => {
    if (resp === null || resp === undefined) return;
    output.write(`${JSON.stringify(resp)}\n`);
  };

  const pendingClientRequests = new Map();
  let serverReqSeq = 0;

  const sendClientRequest = (method, params = {}, timeoutMs = 1500) => {
    return new Promise((resolve, reject) => {
      const id = `acm-srv-${++serverReqSeq}`;
      const timer = setTimeout(() => {
        pendingClientRequests.delete(id);
        reject(new Error(`Client request timeout: ${method}`));
      }, timeoutMs);
      pendingClientRequests.set(id, { resolve, reject, timer });
      try {
        writeResponse({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        pendingClientRequests.delete(id);
        reject(err);
      }
    });
  };

  const ctx = createToolContext({
    rootDir,
    explicitLang,
    async fetchClientRoots() {
      const result = await sendClientRequest('roots/list', {}, 1500);
      const rawRoots = Array.isArray(result && result.roots) ? result.roots : [];
      return rawRoots.map((item) => (item && typeof item.uri === 'string' ? item.uri : ''));
    },
  });

  let pendingCount = 0;
  let streamClosed = false;
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  const maybeResolveDone = () => {
    if (streamClosed && pendingCount === 0 && resolveDone) {
      endActivity(ctx);
      resolveDone(0);
    }
  };

  rl.on('line', (line) => {
    const trimmed = String(line || '').trim();
    if (!trimmed) return;

    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (_) {
      writeResponse({
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32700,
          message: 'Parse error',
        },
      });
      return;
    }

    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      parsed.method === undefined &&
      parsed.id !== undefined &&
      (parsed.result !== undefined || parsed.error !== undefined)
    ) {
      const reqKey = String(parsed.id);
      const pending = pendingClientRequests.get(reqKey);
      if (pending) {
        pendingClientRequests.delete(reqKey);
        clearTimeout(pending.timer);
        if (parsed.error) {
          pending.reject(new Error(parsed.error.message || 'Client RPC error'));
        } else {
          pending.resolve(parsed.result);
        }
      }
      return;
    }

    try {
      const response = handleJsonRpcMessage(parsed, ctx);
      if (response && typeof response.then === 'function') {
        pendingCount += 1;
        response
          .then((resolvedResp) => {
            writeResponse(resolvedResp);
          })
          .catch((err) => {
            errStream.write(`[acm-mcp] Unexpected async handler error: ${err.stack || err.message}\n`);
            if (parsed && parsed.id !== undefined) {
              writeResponse({
                jsonrpc: '2.0',
                id: parsed.id,
                error: {
                  code: -32603,
                  message: 'Internal error',
                },
              });
            }
          })
          .finally(() => {
            pendingCount -= 1;
            maybeResolveDone();
          });
      } else {
        writeResponse(response);
      }
    } catch (err) {
      errStream.write(`[acm-mcp] Unexpected handler error: ${err.stack || err.message}\n`);
      if (parsed && parsed.id !== undefined) {
        writeResponse({
          jsonrpc: '2.0',
          id: parsed.id,
          error: {
            code: -32603,
            message: 'Internal error',
          },
        });
      }
    }
  });

  rl.on('close', () => {
    for (const [reqKey, pending] of pendingClientRequests.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('MCP stream closed before client response'));
      pendingClientRequests.delete(reqKey);
    }
    streamClosed = true;
    maybeResolveDone();
  });

  return {
    rl,
    done,
    close: () => rl.close(),
  };
}

function main(argv = process.argv.slice(2)) {
  const { lang: parsedLang, invalid: invalidLang } = parseLangFlag(argv);
  const parsedArgs = parseMcpArgs(argv);
  const rootDir = path.resolve(
    parsedArgs.rootDir || process.env.ACM_ROOT_DIR || process.cwd()
  );
  const lang = resolveLanguage(rootDir, parsedLang);
  const tr = createTranslator(lang);

  if (invalidLang !== null) {
    process.stderr.write(`${tr('cli.unsupportedLang', { lang: invalidLang })}\n`);
    process.exit(1);
  }

  if (parsedArgs.help) {
    process.stdout.write(`${tr('mcp.help')}\n`);
    process.exit(0);
  }

  if (parsedArgs.printConfig) {
    const snippets = buildMcpConfigSnippets(rootDir);
    if (parsedArgs.json) {
      process.stdout.write(`${JSON.stringify(snippets, null, 2)}\n`);
    } else {
      process.stdout.write(`${tr('mcp.printConfigHeader', { rootDir })}\n\n`);
      process.stdout.write(`${JSON.stringify(snippets, null, 2)}\n\n`);
      process.stdout.write(`${tr('mcp.printConfigNote')}\n`);
    }
    process.exit(0);
  }

  if (parsedArgs.syncPlugin) {
    try {
      const { syncIdePlugins } = require('./ide-plugin-sync.cjs');
      const syncResult = syncIdePlugins({
        rootDir,
        ide: parsedArgs.ide,
        scope: parsedArgs.scope,
        dedupeGlobal: parsedArgs.dedupeGlobal,
        dryRun: parsedArgs.dryRun,
        lang,
      });
      if (parsedArgs.json) {
        process.stdout.write(`${JSON.stringify(syncResult, null, 2)}\n`);
      } else {
        process.stdout.write(`${tr('mcp.syncHeader', { version: syncResult.version })}\n`);
        for (const item of syncResult.results) {
          process.stdout.write(
            `${tr('mcp.syncItem', {
              ide: item.ide,
              status: item.status,
              files: (item.files || []).join(', '),
            })}\n`
          );
          if (item.status === 'parse_error') {
            process.stderr.write(
              `${tr('mcp.syncParseError', { file: (item.files || []).join(', '), error: item.error || '' })}\n`
            );
          }
          if (item.duplicateGlobalDetected && !item.globalDedupeStatus) {
            process.stdout.write(
              `${tr('mcp.syncDuplicateWarn', { path: item.globalConfigPath })}\n`
            );
          }
          if (item.globalDedupeStatus === 'deduped') {
            process.stdout.write(
              `${tr('mcp.syncDeduped', { path: item.globalConfigPath, backup: item.globalBackupPath || '' })}\n`
            );
          }
        }
      }
      process.exit(0);
    } catch (err) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
  }

  const server = createMcpServer({ rootDir, lang, explicitLang: parsedLang || null });
  server.done.then((code) => process.exit(code));
}

if (require.main === module) {
  main();
}

module.exports = {
  TOOLS,
  RESOURCES,
  ACM_VIEWER_RESOURCE_URI,
  ACM_VIEWER_MIME_TYPE,
  DEFAULT_PROTOCOL_VERSION,
  parseMcpArgs,
  buildMcpConfigSnippets,
  handleJsonRpcMessage,
  createToolContext,
  createMcpServer,
  sanitizeCloudViewerResult,
};
