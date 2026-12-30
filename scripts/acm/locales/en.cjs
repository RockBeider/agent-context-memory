/**
 * scripts/acm/locales/en.cjs
 *
 * English (default) message catalog for Agent Context Memory (ACM).
 */

module.exports = {
  cli: {
    scriptNotFound: '[Error] Target script not found: {{scriptName}}',
    execError: '[Error] Failed to execute script:',
    unsupportedLang: '[Error] Unsupported language: "{{lang}}". Supported languages: en, ko',
    gitBlocked:
      '[Error] This is a Git repository, but running Git was denied in this environment (no permission), so nothing was done. ' +
      'In an agent sandbox such as Codex workspace-write, ask for approval to run this command outside the sandbox.',
    nonGitCommitSkip: '[Notice] Non-Git environment detected; skipping Git commit.',
    nonGitCommitHint:
      '         After user verification and approval, complete it with acm task complete <code> --reason="..." --approved (task-completed.md).',
    nonGitToolSkip: '[Notice] Not a Git repository or Git is unavailable; skipping {{action}} tool.',
    installException: '[Error] Exception during installation:',
    uninstallException: '[Error] Exception during uninstallation:',
    unknownCommand: '[Error] Unknown command: "{{command}}"\n',
    unsupportedAgent: '[Error] Unsupported agent: "{{agent}}". Supported values: {{supported}}',
    unsupportedStorage: '[Error] Unsupported storage provider: "{{storage}}". Supported providers: sqlite, markdown',
    unsupportedBackupFormat: '[Error] Unsupported backup format: "{{format}}". Supported formats: zip, tar.gz, dir',
    unsupportedBackupTarget: '[Error] Unsupported backup target: "{{target}}". Supported targets: local, git, both',
    legacyRuntimeUpdateHint: '[ACM Notice] Legacy local runtime detected in this project. Run "npx agent-context-memory update" to migrate to lightweight global mode.',
    help: `
Agent Context Memory CLI (v{{version}})
Three-Tier Context Memory Governance & Task-Centric Engine

Usage:
  acm [command] [options]
  npx agent-context-memory [command] [options]
  Or local: node bin/agent-context-memory.js [command] [options]

Commands:
  hook <agent>                Link agent hook events from stdin to a local task
  hook install [options]      Install session hooks only and record ownership (--agent=claude,codex,gemini,copilot --dry-run --json)
  hook uninstall [options]    Remove only the session hooks ACM installed (edited entries are kept)
  init [path] [options]       (default) Install Agent Context Memory templates into target path (default: '.')
                              * Omitting the command ('npx agent-context-memory') automatically runs init.
  update [path] [options]     Non-destructively migrate/update ACM project setup while preserving data & [KEEP] files
  uninstall [path] [options]  Safely remove and roll back ACM assets & injected rules (alias: remove)
  check-git                   Diagnose Git installation and repository status
  status [options]            Inspect task-centric Git status (group-status)
  commit [options]            Execute atomic task-centric commits (default: --all)
  pull [options]              Intelligent 3-Way remote sync & hybrid merge (smart-pull)
  resolve [options]           Resolve remaining 3-Way conflicts and complete merge commit
  audit                       Pre-push hygiene and static audit gate (alias: audit-push)
  id [task|pattern|adr]       Generate collision-free 6-char short IDs (TSK-XXXXXX / P-XXXXXX / LOG-XXXXXX)
  task [subcommand]           Manage tasks in local storage (list, add, update, complete, show, lease)
  pattern [subcommand]        Manage learned patterns (list, add, show, promote, delete; --global)
  adr [subcommand]            Manage architecture decision records (list, add, show)
  search <query> [options]    Full-text search (supports --all-projects, --global, --include-global)
  migrate [options]           Migrate storage between sqlite and markdown (--to=sqlite|markdown)
  export [options]            Export full memory store as JSON, Markdown, or static HTML
  import <file> [options]     Import a JSON snapshot into memory store
  sync [options]              Sync shared memories with Git orphan branch (acm-memory)
  mirror [subcommand]         Manage external shadow mirror (~/.acm/mirrors/) & recovery
  cloud [subcommand]          Sync DB, config & optional custom settings online (github-vault / google-drive / local-folder)
  compact [options]           Archive aged completed tasks, prune sync_log, and vacuum SQLite DB
  config [show|get|set]       Inspect or update retention and storage settings (.agents/acm/config.json)
  stats [--json]              Display memory store counts, DB size, and active retention policy
  stats --tokens [options]    Measure ACM token overhead from Claude Code session logs
  view [options]              Inspect local memory in terminal text or interactive TUI (-i)
  ui [options]                Open one-shot local loopback browser viewer (http://127.0.0.1:43821)
  mcp [--print-config]        Start zero-dependency stdio MCP server (or print client JSON config)

Options:
  -v, --version               Print CLI version
  -h, --help                  Show help
  -f, --force                 Skip prompts and force overwrite / strip modified rule blocks
  -l, --lang <en|ko>          Set installation/runtime language (default: en)
  --lang=<en|ko>              Same as --lang <en|ko>
  --storage=<sqlite|markdown> Select storage backend during init (default: sqlite on Node >= 22.13)
  --external-db[=<path>]      (init/update) Store SQLite DB outside project folder (default: ~/.acm/projects/<id>/memory.db)
  --markdown-projection       Enable .agents/acm/task/*.md projection in SQLite mode (default: disabled)
  --non-interactive           Skip prompts on init/uninstall/status/pull/resolve safely (also ACM_NON_INTERACTIVE=1 / CI=true)
  --dry-run                   Preview actions without modifying files
  --type=<type>               (commit --commit=<ID> only) Commit type to use instead of the inferred one (feat, fix, docs, refactor, perf, test, chore, ...)
  --scope=<scope>             (commit --commit=<ID> only) Commit scope to use instead of the inferred one
  --no-backup                 (uninstall only) Skip creating .acm-backup-* backup
  --purge-mirror              (uninstall only) Also delete external shadow mirror (~/.acm/mirrors/<id>)
  --backup-format=<fmt>       (uninstall only) Backup format: zip (default), tar.gz, dir
  --backup-target=<target>    (uninstall only) Backup destination: local (default), git, both
  --backup-branch=<branch>    (init/uninstall) Git orphan branch for backups (default: acm-backups)
  --backup-remote=<remote>    (init/uninstall) Git remote for backup branch (default: origin)
  --restore-backup[=<ref>]    (init only) Restore from existing backup (latest, local, mirror, git, name, path)
  --restore-mirror[=<id>]     (init only) Restore from external shadow mirror (~/.acm/mirrors/)
  --no-restore-backup         (init only) Skip backup/mirror discovery and restore prompts
  --mirror / --no-mirror      (init/update) Enable or disable external shadow mirror (default: enabled)
  --scrub / --no-scrub        (init/update/sync/mirror/cloud) Enable or disable Secret Scrubber redaction
  --rule-file=<files>         Explicitly specify rule file(s) (comma-separated)
  -r <files>                  Shorthand for --rule-file
  --agent=<ids>               Explicitly specify AI agent profile(s): standard, claude, gemini, cline (comma-separated)
  -a <ids>                    Shorthand for --agent

Examples:
  npx agent-context-memory
  npx agent-context-memory init --non-interactive --lang=ko --storage=sqlite --no-restore-backup
  npx agent-context-memory --force
  npx agent-context-memory init --storage=markdown
  npx agent-context-memory task list
  npx agent-context-memory search "atomic commit"
  npx agent-context-memory mcp --print-config
  npx agent-context-memory status
  npx agent-context-memory commit
  npx agent-context-memory commit --commit=1
  npx agent-context-memory pull
  npx agent-context-memory audit
  npx agent-context-memory uninstall --dry-run
  npx agent-context-memory uninstall --non-interactive
`,
  },

  hookCli: {
    changedInstall: '[Hooks installed] {{file}}',
    changedUninstall: '[Hooks removed] {{file}}',
    previewInstall: '[Preview] Hooks would be installed or updated in {{file}}',
    previewUninstall: '[Preview] Hooks would be removed from {{file}}',
    adopted: '[Ownership] {{file}}: ACM hooks are already installed. The file content does not change.',
    kept: '[Kept] {{file}}: entries you edited or that have no ownership record are left unchanged.',
    skipped: '[Skipped] {{file}}: it is a link or cannot be parsed as JSON, so it was not changed.',
    unchanged: '[No changes] Agents: {{agents}}',
    trust: 'Restart the agent. It may ask you to trust the project or approve the hooks.',
    codexApproved: '[Codex hooks approved] {{path}} (They run only in sessions opened with exactly this path, including the drive letter case.)',
    codexChanged: '[Codex hooks need approval again] If the hooks changed, the previous approval no longer applies.',
    codexPathMismatch: '[Codex hooks approved for another path] Only {{approvedPath}} is approved, so sessions opened as {{path}} skip the hooks without notice.',
    codexMissing: '[Codex hooks need approval] No approval was found. Until you approve them, Codex skips the hooks without notice and sessions are not linked.',
    codexHowTo: 'Open this folder in Codex, trust the project, then approve the ACM hooks with /hooks in the CLI or under Hooks in the IDE extension settings.',
    noWorkspace: '[Error] ACM config ({{file}}) was not found. Run "acm init" first.',
    sqliteRequired: '[Error] Session hooks require SQLite storage.',
    noMeta: '[Error] Install metadata (meta.json) is missing, so ownership cannot be recorded. Run "acm update" first.',
    ownershipUnreadable: '[Error] The ownership record cannot be read or saved: {{file}}',
    invalidAgent: '[Error] Unsupported agent: {{agent}} (use claude, codex, gemini or copilot).',
    noAgent: '[Error] No supported agent was detected in this project. Specify one, for example --agent=claude,codex.',
    unknownOption: '[Error] Unknown option: {{option}}',
  },

  install: {
    usage: `=======================================================
  Agent Context Memory Template Installer
=======================================================

Usage:
  node scripts/acm/install-template.cjs [target-directory] [options]

Options:
  --force, -f                 : Force overwrite existing files
  --lang=<en|ko>, -l          : Select template & CLI language (default: en)
  --storage=<sqlite|markdown> : Select storage backend (default: sqlite on Node >= 22.13)
  --external-db[=<path>]      : Store SQLite DB outside project folder (default: ~/.acm/projects/<id>/memory.db)
  --markdown-projection       : Enable .agents/acm/task/*.md projection in SQLite mode (default: disabled)
  --non-interactive           : Skip interactive prompts (default: en, sqlite, AGENTS.md; also ACM_NON_INTERACTIVE=1 / CI=true)
  --restore-backup[=<ref>]    : Restore existing backup (latest, local, mirror, git, filename, or path)
  --restore-mirror[=<id>]     : Restore from external shadow mirror (~/.acm/mirrors/)
  --no-restore-backup         : Skip backup/mirror detection and restore prompts
  --mirror / --no-mirror      : Enable or disable external shadow mirror (default: enabled)
  --scrub / --no-scrub        : Enable or disable Secret Scrubber on shadow mirror (default: --no-scrub)
  --backup-branch=<name>      : Override Git backup orphan branch (default: acm-backups)
  --backup-remote=<name>      : Override Git remote for backup branch (default: origin)
  --rule-file=<files>         : Explicitly specify target rule file(s) (comma-separated)
  -r <files>                  : Shorthand for --rule-file
  --agent=<ids>               : Explicitly specify AI agent profile(s): standard, claude, gemini, cline
  -a <ids>                    : Shorthand for --agent

Examples:
  node scripts/acm/install-template.cjs .
  node scripts/acm/install-template.cjs D:/work/new-project --lang=ko
  node scripts/acm/install-template.cjs ./my-app --storage=markdown
  node scripts/acm/install-template.cjs ./my-app --rule-file=CLAUDE.md
  node scripts/acm/install-template.cjs ./my-app --force
`,
    missingTemplateDir: '[Error] Template source directory does not exist: {{dir}}',
    intro: 'Agent Context Memory (ACM) Setup & Initialization',
    langPromptMessage: 'Select language / 언어를 선택하세요:',
    langOptionEnLabel: 'English (Default)',
    langOptionEnHint: 'Recommended default for AI coding agents & lower token usage',
    langOptionKoLabel: '한국어 (Korean)',
    langOptionKoHint: '한국어 거버넌스 문서 및 CLI 출력',
    langPromptFallback: '  Select language / 언어를 선택하세요 [1: English (Default), 2: 한국어 (Korean)] (default: 1): ',
    langSelected: 'Language: {{label}}',
    storagePromptMessage: 'Select primary memory storage backend:',
    storageOptionSqliteLabel: 'Local SQLite DB (Recommended)',
    storageOptionSqliteHint: 'Built-in node:sqlite + FTS5 BM25 search (.agents/acm/local/memory.db); online sync ready later',
    storageOptionMarkdownLabel: 'Legacy Markdown Files',
    storageOptionMarkdownHint: 'Classic file-only .agents/ markdown governance (compatible with older Node.js)',
    storagePromptFallback: '  Select storage backend [1: Local SQLite DB (Recommended), 2: Legacy Markdown] (default: 1): ',
    storageSelected: 'Storage backend: {{label}}',
    storageFallbackMarkdownWarn: '  [Notice] Built-in node:sqlite requires Node.js >= 22.13.0 (current: {{version}}); falling back to markdown.',
    storageMigrated: '  [Migrate] Imported existing Markdown records into SQLite (tasks: {{tasks}}, completed: {{completedTasks}}, patterns: {{patterns}}, adrs: {{adrs}}).',
    externalDbMarkdownConflict: '[Error] --external-db cannot be combined with --storage=markdown. Use SQLite storage for external DB paths.',
    externalDbConfigured: '  [External DB] SQLite storage configured outside project folder: {{path}}',
    externalDbReconnected: '  [External DB] Reconnected to existing external SQLite database: {{path}}',
    externalDbMigrated: '  [External DB] Migrated SQLite database {{from}} -> {{to}} (tasks={{tasks}}, patterns={{patterns}}, adrs={{adrs}}).',
    backupPromptMessage: 'Existing ACM backup(s) detected. Restore one?',
    backupOptionRestoreLabel: 'Restore {{name}}',
    backupOptionRestoreHint: '{{source}} | {{format}} | {{size}} | {{date}}',
    backupOptionFreshLabel: 'Start fresh (ignore backups)',
    backupOptionFreshHint: 'Install clean ACM templates without restoring previous memory',
    backupPromptFallback: '  Existing backup(s) found:\n{{list}}\n  Select backup to restore [1-{{count}}] or 0 for fresh install (default: 1): ',
    backupSourceLocal: 'Local',
    backupSourceMirror: 'Shadow Mirror (~/.acm/mirrors)',
    backupSourceGit: 'Git: {{branch}}',
    backupSelected: 'Backup restore selected: {{name}} ({{source}})',
    backupRestored: '  [Restore] Restored {{count}} file(s) from {{name}} ({{source}}).',
    mirrorRestored: '  [Mirror Restore] Restored shadow mirror ({{projectId}}): tasks={{tasks}}, patterns={{patterns}}, adrs={{adrs}}.',
    mirrorSeeded: '  [Mirror] Seeded initial shadow mirror ({{projectId}}) -> {{dir}}',
    backupDetectedHint: '  [Notice] {{count}} ACM backup(s) found (latest: {{name}}, {{source}}). Re-run with --restore-backup to restore.',
    backupNotFound: 'Backup not found for restore specification: "{{spec}}"',
    backupInvalid: 'Invalid or corrupted backup "{{name}}": {{detail}}',
    summaryBackupRestored: 'Restored backup: {{name}} ({{source}}, {{count}} file(s))',
    summaryMirrorRestored: 'Restored shadow mirror: {{projectId}} (tasks={{tasks}}, patterns={{patterns}}, adrs={{adrs}})',
    targetAndMode: 'Target path: {{targetDir}}\nMode: {{mode}}',
    modeForce: 'Force overwrite (--force)',
    modeSafe: 'Safe preserve mode',
    gitEnabled: '{{version}} detected (Git repository integration active)',
    gitNonRepo: '{{version}} detected (Non-Git project: Git features run in limited mode)',
    gitMissing: 'Git not detected (Initializing in non-Git memory governance mode)',
    gitDenied: 'Running Git was denied (no permission). If this is a Git repository, run `acm init` again outside the sandbox.',
    cancelled: 'Installation cancelled by user.',
    cancelledCli: '\n[Cancelled] Installation cancelled by user.\n',
    specifiedRuleFiles: 'Specified rule file(s): {{files}}',
    specifiedAgents: 'Specified agent profile(s): {{agents}} -> {{files}}',
    detectedRuleFiles: 'Auto-detected {{count}} existing AI agent rule file(s): {{files}}',
    detectedSingleAgent: 'Detected project AI agent ({{agents}}) -> applying pointer to {{files}}',
    detectedRuntimeAgent: 'Detected running AI agent ({{agents}}) -> applying pointer to {{files}}',
    detectedUnionAgents: 'Running agent differs from project signals; applying both ({{agents}}) -> {{files}}',
    bridgeFilesPlanned: 'One-line @AGENTS.md import bridge(s) for agents that do not read AGENTS.md: {{files}}',
    detectedMultipleAgents: 'Multiple AI agent environments detected ({{files}}); select target(s) below.',
    detectionUnreadable: 'Unable to scan project directory for agent files; please select target(s) manually.',
    spinnerStart: 'Copying template files and syncing governance rules...',
    spinnerStop: 'Template assets and governance sync complete',
    summary:
      'Template copy: {{created}} created / {{overwritten}} overwritten / {{skipped}} preserved' +
      '\nRule injection target(s): {{files}}' +
      '\npackage.json scripts added: {{addedCount}}',
    summaryStorage: 'Storage backend: {{storage}} (.agents/acm/config.json)',
    nextStepsTitle: 'Next Steps',
    outro: 'Agent Context Memory installation complete.',
    bannerStart: '  Agent Context Memory Setup & Initialization',
    bannerSource: '  Source   : {{dir}}',
    bannerTarget: '  Target   : {{dir}}',
    bannerLang: '  Language : {{lang}}',
    bannerStorage: '  Storage  : {{storage}}',
    bannerMode: '  Mode     : {{mode}}',
    bannerAgent: '  Agents   : {{agent}} (explicit)',
    bannerRule: '  Rules    : {{ruleFile}} (explicit)',
    bannerComplete: '  Agent Context Memory installation complete.',
    nextStepsHeading: 'Next Steps:',
    step1Scan: '[1/3] Scanning and resolving AI agent rule target files...',
    step2Copy: '\n[2/3] Copying template system files...',
    step2Stats: '  -> Copy result: {{created}} created / {{overwritten}} overwritten / {{skipped}} preserved\n',
    step3Rules: '[3/3] Syncing AI agent rule files...',
    copyKeep: '  [KEEP] {{file}} (already exists)',
    copyOverwrite: '  [OVERWRITE] {{file}}',
    copyCreate: '  [CREATE] {{file}}',
    hooksCreated: '  [CREATE] {{file}} (registered ACM hook: {{keys}})',
    hooksMerged: '  [MERGE] {{file}} (preserved host hooks, synced ACM key(s): {{keys}})',
    hooksKept: '  [KEEP] {{file}} (ACM hook already registered)',
    hooksParseError: '  [Warn] Failed to parse existing {{file}} as JSON object; preserving original file untouched.',
    pkgPostinstallSkip: '\n[Hook 1/2] postinstall mode: host package.json left untouched (run "npx agent-context-memory init" to inject acm / acm:* scripts).',
    pkgSyncStart: '\n[Hook 1/2] Configuring target package.json scripts...',
    pkgParseWarn: '  [Warn] Failed to parse existing package.json. Skipping script injection.',
    pkgSynced: '  -> Synced {{count}} acm:* script(s) into package.json.',
    pkgMigrated: '  -> Migrated {{count}} legacy scripts/acm/ script(s) in package.json to .agents/acm/runtime/.',
    legacyV2Migrated: '  [MIGRATE] Moved legacy scripts/acm/ runtime ({{count}} file(s)) to isolated .agents/acm/runtime/.',
    legacyV2GitTrackedHint: '  [Note] Detected {{count}} Git-tracked legacy file(s) under scripts/acm/. Run "git rm -r --cached scripts/acm" (or commit the removal) to stop tracking them.',
    legacyV2McpHint: '  [Note] If your IDE MCP config points directly to scripts/acm/mcp-server.cjs, update it to .agents/acm/runtime/mcp-server.cjs (npx setups need no change).',
    postinstallLegacyScriptsNotice: '  [Note] Host package.json still references scripts/acm/; keeping legacy scripts/acm/ intact during postinstall. Run "npx agent-context-memory update" to finish migrating to .agents/acm/runtime/.',
    gitignoreGitDetected: '\n[Hook 2/2] Git environment detected: syncing .gitignore...',
    gitignoreNoGit: '\n[Hook 2/2] Git cannot be run: skipping .gitignore sync.',
    gitignoreNonRepo: '\n[Hook 2/2] Not a Git repository: skipping .gitignore sync.',
    gitignoreCreated: '  [CREATE] .gitignore (registered {{entries}})',
    gitignorePreserved: '  [KEEP] .gitignore ({{entries}} already registered)',
    gitignoreAppended: '  [SYNC] .gitignore (appended {{entries}})',
    nextCd: 'Move to project: cd "{{dir}}"',
    nextTask: 'Check working memory: .agents/acm/task/task.md',
    nextDbTip: 'Manage local memory DB: acm task list / acm search "<query>" (export MD: acm export --format=md)',
    nextRules: 'Inspect governance rules: {{files}} and .agents/acm/ACM_GOVERNANCE.md',
    nextGitStatus: 'Check task-centric commit status: acm status',
    nextNoGitNote: '[Note] Git cannot be run; commit tools run in limited mode.',
    nextNonRepoNote: '[Note] Not a Git repository; commit tools run in limited mode. Run `git init` to use them.',
    postinstallStart: '\n[ACM postinstall] Host project detected; starting automatic initialization...',
    postinstallWarn: '[ACM postinstall Warn] Skipping auto-init due to exception: {{message}}',
    postinstallUpgradeStart: '\n[ACM postinstall] Upgrading host ACM runtime ({{from}} -> {{to}}) non-destructively...',
    postinstallUpgradeDone: '[ACM postinstall] Runtime upgrade complete: {{overwritten}} updated / {{created}} created / {{skipped}} preserved.',
    updateStart: '[ACM Update] Updating ACM project configuration in {{dir}} ({{from}} -> {{to}})...',
    updateDone: '[ACM Update] Upgraded to v{{to}} (Global Engine Mode): {{removedRuntime}} legacy runtime file(s) pruned / {{removedScripts}} legacy script(s) cleaned / {{skipped}} preserved.',
    updateNotInitialized: '[Error] ACM is not initialized in {{dir}} (run "npx agent-context-memory init" first).',
    updateException: '[Error] Exception during runtime update:',
    selfRepoBlocked: '[Blocked] {{dir}} is the agent-context-memory source repository itself (scripts/acm/ is the canonical source). Running init/update here is blocked to protect canonical source files. To install session hooks only, run "acm hook install".',
    updateCancelled: '[Cancelled] ACM update cancelled; existing project files were left untouched.',
    mirrorPromptMessage: 'Select external shadow mirror backup policy (~/.acm/mirrors/):',
    mirrorOptionRawLabel: 'Enable shadow mirror - keep full original content (Recommended)',
    mirrorOptionRawHint: '100% lossless local recovery & cross-project search',
    mirrorOptionScrubLabel: 'Enable shadow mirror - auto-redact API keys & passwords',
    mirrorOptionScrubHint: 'Redacts secret tokens in mirror copies',
    mirrorOptionDisabledLabel: 'Disable external shadow mirror',
    mirrorOptionDisabledHint: 'Store memory only inside this project folder',
    mirrorPromptFallback: '\n[ACM Update] External shadow mirror policy (~/.acm/mirrors/):\n  1) Enable - keep full original content (Recommended)\n  2) Enable - auto-redact API keys & passwords\n  3) Disable external shadow mirror\nSelect [1-3, default 1]: ',
    updateCleanupPreviewHeader: '\n[ACM Update] Legacy local runtime migration summary (data & [KEEP] files stay 100% intact):',
    updateCleanupPreviewRuntime: '  - Prune legacy copied runtime files : {{count}} file(s)',
    updateCleanupPreviewPkg: '  - Clean unmodified legacy package.json scripts : {{keys}}',
    updateCleanupPreviewMcp: '  - Migrate local MCP/hook path(s) to global/npx : {{files}}',
    updateCleanupPreviewV1: '  - Promote legacy v1 .agents/ layout into .agents/acm/',
    updateCleanupConfirmMessage: 'Apply these legacy cleanup and global-mode migration changes now?',
    updateCleanupConfirmFallback: 'Apply these legacy cleanup and global-mode migration changes now? [Y/n]: ',
    legacyRuntimePruned: '  [CLEAN] Removed {{count}} legacy copied runtime file(s) from .agents/acm/runtime/.',
    legacyPkgPruned: '  [CLEAN] Removed {{count}} unmodified legacy ACM script(s) from package.json.',
    localMcpMigrated: '  [MIGRATE] Switched local runtime path in {{file}} to standard global/npx command (backup created).',
    customRuleLegacyPathHint: '  [Notice] Custom rule file {{file}} (line {{line}}) still references legacy local runtime path; consider updating it to "acm <cmd>".',
    v1Promoted: '  [MIGRATE] Promoted legacy v1 .agents/ memory layout into isolated .agents/acm/.',
  },

  uninstall: {
    usage: `=======================================================
  Agent Context Memory Template Uninstaller
=======================================================

Usage:
  node .agents/acm/runtime/uninstall-template.cjs [target-directory] [options]

Options:
  --dry-run                : Simulate removal without deleting or modifying files
  --non-interactive        : Skip prompts safely (keeps default backup and preserves modified rule blocks)
  --force, -f              : Skip prompts and force-remove modified rule blocks
  --no-backup              : Skip creating .acm-backup-* backup
  --purge-mirror           : Also delete external shadow mirror (~/.acm/mirrors/<projectId>/)
  --backup-format=<fmt>    : Backup format: zip (default), tar.gz, dir
  --backup-target=<target> : Backup destination: local (default), git, both
  --backup-branch=<name>   : Git backup orphan branch name (default: acm-backups)
  --backup-remote=<name>   : Git remote name for backup push (default: origin)
  --lang=<en|ko>, -l       : Set output language
  --rule-file=<files>      : Explicitly specify rule file(s) to clean (comma-separated)
  -r <files>               : Shorthand for --rule-file

Examples:
  node scripts/acm/uninstall-template.cjs .
  node scripts/acm/uninstall-template.cjs ./my-app --dry-run
  node scripts/acm/uninstall-template.cjs ./my-app --non-interactive
  node scripts/acm/uninstall-template.cjs ./my-app --force
  node scripts/acm/uninstall-template.cjs ./my-app --force --backup-target=both --backup-format=tar.gz
`,
    bannerTitle: '  Agent Context Memory Uninstall & Rollback',
    selfRepoBlocked: '[Blocked] {{dir}} is the agent-context-memory source repository itself. Running uninstall here is blocked to protect canonical repository files. To remove session hooks only, run "acm hook uninstall".',
    bannerTarget: '  Target : {{dir}}',
    bannerMode: '  Mode   : {{mode}}',
    modeDryRun: 'Simulation mode (--dry-run)',
    modeExecute: 'Live removal mode',
    bannerBackup: '  Backup : {{backup}}',
    backupSkip: 'Skip backup (--no-backup)',
    backupActive: 'Safe backup enabled',
    backupActiveFormat: 'Enabled (format={{format}}, target={{target}})',
    confirmPrompt: '\nAre you sure you want to remove Agent Context Memory from the target project? (y/N): ',
    backupConfirmPrompt: 'Back up ACM data (.agents/acm) before removal?',
    backupConfirmFallback: 'Back up ACM data before removal? (Y/n): ',
    backupTargetPrompt: 'Choose backup storage destination:',
    backupTargetLocalLabel: 'Local project archive (.acm-backup-*)',
    backupTargetLocalHint: 'Save compressed backup in project root',
    backupTargetGitLabel: 'Git orphan branch ({{branch}})',
    backupTargetGitHint: 'Commit isolated backup snapshot to {{branch}} (and push if remote exists)',
    backupTargetBothLabel: 'Both (Local + Git {{branch}})',
    backupTargetBothHint: 'Save locally and push isolated snapshot to Git branch {{branch}}',
    backupTargetFallback: 'Select backup destination [1: Local (default), 2: Git ({{branch}}), 3: Both]: ',
    gitBackupRequiresRepo: 'Git backup (--backup-target=git|both) requires an initialized Git repository.',
    invalidBackupRef: 'Invalid Git branch or remote reference name: "{{ref}}"',
    cancelled: '\n[Cancelled] Uninstallation aborted by user.\n',
    step1: '\n[1/5] Inspecting and removing ACM-owned directories...',
    dirMissing: '  [SKIP] {{path}} (not found)',
    dryBackup: '  [DRY-RUN] Would create backup directory: {{backupDir}}',
    dryBackupArchive: '  [DRY-RUN] Would create backup archive ({{format}}): {{backupFile}}',
    dryBackupGit: '  [DRY-RUN] Would push backup archive ({{format}}) to Git branch {{branch}} (remote: {{remote}}): {{backupFile}}',
    backupDone: '  [BACKUP] {{src}} -> {{dest}}',
    backupArchiveDone: '  [BACKUP] Created {{format}} archive: {{file}} ({{size}})',
    backupGitDone: '  [BACKUP GIT] Stored {{file}} on branch {{branch}} (commit: {{sha}})',
    backupGitPushWarn: '  [Warn] Saved backup commit locally, but pushing to remote "{{remote}}" failed: {{detail}}',
    dryDirDelete: '  [DRY-RUN] Would delete directory: {{path}}',
    dirDeleted: '  [REMOVED DIR] {{path}}',
    step2: '\n[2/5] Removing ACM-owned individual files...',
    dryFileDelete: '  [DRY-RUN] Would delete file: {{path}}',
    fileDeleted: '  [DELETED] {{path}}',
    fileSkippedProtected: '  [KEEP PROTECTED] {{path}} (pre-existing file protected from uninstall)',
    dryFileSkippedProtected: '  [DRY-RUN KEEP] {{path}} (pre-existing file protected from uninstall)',
    hooksMissing: '  [SKIP] {{file}} (not found)',
    hooksParseError: '  [Warn] Failed to parse {{file}} as JSON object; preserving original file untouched.',
    hooksNoKeys: '  [KEEP] {{file}} (no ACM hook keys found; preserved untouched)',
    dryHooksDelete: '  [DRY-RUN] Would delete {{file}} (created by ACM and no remaining keys)',
    dryHooksClean: '  [DRY-RUN] Would remove ACM hook key(s) [{{keys}}] from {{file}} (preserving host hooks)',
    dryHooksKeepEmpty: '  [DRY-RUN] Would clean ACM hook key(s) from {{file}} and keep empty host file',
    hooksDeleted: '  [DELETED] {{file}} (created by ACM and no remaining keys)',
    hooksCleaned: '  [CLEANED] Removed ACM hook key(s) [{{keys}}] from {{file}} (host hooks preserved)',
    hooksKeptEmpty: '  [KEEP] Cleaned ACM hook key(s) from {{file}}; preserved pre-existing host file',
    emptyDirCleaned: '  [CLEANED DIR] {{dir}}',
    userFilesPreserved: '  [KEEP DIR] {{dir}} (preserved {{count}} user file(s))',
    step3: '\n[3/5] Reverting package.json scripts...',
    pkgMissing: '  [SKIP] package.json not found',
    pkgParseWarn: '  [Warn] Failed to parse package.json; skipping script rollback.',
    pkgNoScripts: '  [SKIP] No scripts field found',
    dryScriptRemove: '  [DRY-RUN] Would remove script: "{{key}}"',
    scriptRemoved: '  [REMOVED SCRIPT] "{{key}}": "{{cmd}}"',
    scriptModifiedKeep: '  [KEEP] "{{key}}" was modified by user; preserving.',
    pkgReverted: '  -> Reverted {{count}} ACM script(s) from package.json.',
    step4: '\n[4/5] Reverting .gitignore rules...',
    gitignoreMissing: '  [SKIP] .gitignore not found',
    dryGitignoreKeepEmpty: '  [DRY-RUN] .gitignore (preserve existing user file, remove ACM entries only)',
    dryGitignoreDelete: '  [DRY-RUN] .gitignore (would delete file; no remaining non-ACM content)',
    dryGitignoreRemoveEntries: '  [DRY-RUN] Would strip ACM entries from .gitignore',
    gitignoreKeptEmpty: '  [KEEP] .gitignore (preserved existing user file, removed ACM entries)',
    gitignoreDeleted: '  [DELETED] .gitignore (no remaining non-ACM content)',
    gitignoreStripped: '  [CLEANED] Stripped ACM entries from .gitignore',
    gitignoreNone: '  [KEEP] No ACM entries found in .gitignore',
    step5: '\n[5/5] Stripping governance blocks from AI agent rule files...',
    dryRuleMatch: '  [DRY-RUN] {{file}} (governance block matches canonical -> will strip)',
    dryRuleModified: '  [DRY-RUN WARN] {{file}} (governance block modified -> requires confirmation)',
    ruleRemovedFile: '  [REMOVED FILE] {{file}} (governance stripped and empty file cleaned)',
    ruleCleaned: '  [CLEANED] {{file}} (governance block stripped, user rules preserved)',
    rulePreserved: '  [PRESERVED] {{file}} ({{detail}})',
    bridgeRemoved: '  [REMOVED FILE] {{file}} (ACM-created @AGENTS.md import bridge)',
    bridgePreserved: '  [PRESERVED] {{file}} (import bridge was edited after install; remove it manually if no longer needed)',
    dryBridgeRemove: '  [DRY-RUN] {{file}} (unchanged ACM import bridge -> will delete)',
    dryBridgePreserve: '  [DRY-RUN] {{file}} (edited import bridge -> will keep)',
    doneDryRun1: '  [DONE] Dry-run simulation complete.',
    doneDryRun2: '  No files were modified on disk.',
    doneReal: '  Agent Context Memory uninstall and rollback complete.',
    backupListHeader: 'Created backups:',
    purgeMirrorPrompt: 'Also delete external shadow mirror ({{projectId}} at {{dir}})?',
    purgeMirrorFallback: 'Also delete external shadow mirror ({{projectId}} at {{dir}})? (y/N): ',
    dryMirrorPurge: '  [DRY-RUN] Would purge external shadow mirror: {{projectId}} ({{dir}})',
    mirrorPurged: '  [MIRROR PURGED] Deleted external shadow mirror: {{projectId}} ({{dir}})',
    mirrorPreserved: '  [MIRROR PRESERVED] Kept external shadow mirror: {{projectId}} ({{dir}}). Re-install with `acm init --restore-mirror` or purge with `--purge-mirror`.',
    mirrorNotFound: '  [MIRROR] No external shadow mirror found for this project.',
  },

  rules: {
    optAgentsHint: 'Standard entry rule (Antigravity, Codex, Cursor, Windsurf, Copilot, or shared)',
    optClaudeHint: 'Claude Code dedicated entry',
    optClaudeLocalHint: 'Claude Code local-only (gitignored)',
    optGeminiHint: 'Gemini CLI dedicated entry',
    optAntigravityLocalHint: 'Antigravity local-only rule (gitignored, always_on)',
    optCursorMdcHint: 'Cursor IDE dedicated rule (.mdc frontmatter)',
    optCursorHint: 'Cursor IDE legacy',
    optWindsurfRulesHint: 'Windsurf dedicated rule (.windsurf/rules/)',
    optWindsurfHint: 'Windsurf legacy',
    optCopilotHint: 'GitHub Copilot dedicated entry',
    optClineHint: 'Cline / Roo Code dedicated entry',
    optCustomLabel: 'Custom input (other rule file path)',
    optCustomHint: 'e.g. .github/copilot-instructions.md',
    detailNotExists: 'File does not exist',
    detailNoMarker: 'ACM governance marker not found',
    driftWarn: '\n  [Warn] ACM governance block inside "{{file}}" differs from the canonical template.',
    driftPrompt: '  -> Remove the modified governance block anyway? (y/N): ',
    driftPreservedUser: '  [KEEP] Preserved modified governance block in "{{file}}" per user confirmation.',
    detailUserDeclined: 'User declined removal',
    driftPreservedNonInteractive: '  [KEEP] Modified governance block detected in non-interactive session; preserved safely. (Force removal: --force)',
    detailNonInteractiveSafe: 'Preserved in non-interactive session',
    detailRemovedEmpty: 'File removed because no non-governance content remained',
    detailCleaned: 'Governance block stripped and user content preserved',
    fallbackNoRules: '\n  [Notice] No existing AI agent rule files were detected in the target project.',
    fallbackMultiple: '\n  [Notice] Multiple AI agent environments detected ({{files}}). Confirm target rule file(s):',
    fallbackUnreadable: '\n  [Notice] Could not inspect project directory ({{error}}). Select target rule file(s):',
    fallbackExamples: '  Examples: Claude (CLAUDE.md), Gemini (GEMINI.md), Cline (.clinerules), Standard (AGENTS.md)',
    fallbackPrompt: '  -> Enter rule file name(s) (default: AGENTS.md, comma-separated): ',
    clackNoRules: 'No existing AI agent rule files were detected in the target project.',
    clackMultipleDetected: 'Multiple AI agent environments detected ({{files}}). Confirm which rule file(s) should point to .agents/acm/ACM_GOVERNANCE.md:',
    clackUnreadable: 'Could not inspect project files automatically ({{error}}). Select which rule file(s) should point to .agents/acm/ACM_GOVERNANCE.md:',
    clackHostDetected: 'No project rule files detected; host install traces suggest {{agents}}. Confirm which rule file(s) should point to .agents/acm/ACM_GOVERNANCE.md:',
    clackSelectPrompt: 'Select AI agent rule file(s) (Up/Down to move, Space to toggle, Enter to confirm):',
    clackCustomPrompt: 'Enter custom rule file path(s) (comma-separated):',
    clackCustomRequired: 'Please enter at least one file path.',
    autoScanDetected: '  [Auto-Scan] Detected {{count}} target rule file(s): {{files}}',
    autoScanRuntime: '  [Auto-Scan] Running AI agent detected ({{signals}}).',
    autoScanUnion: '  [Auto-Scan] Running agent ({{runtime}}) differs from project signals ({{project}}); applying both.',
    autoScanBridges: '  [Auto-Scan] One-line @AGENTS.md import bridge(s) for agents that do not read AGENTS.md: {{files}}',
    hostHint: '  [Hint] Host install traces suggest: {{agents}}. Pass --agent=<ids> to target them explicitly.',
    autoFallbackDefault: '  [Auto-Fallback] No agent profile detected; defaulting pointer to AGENTS.md.',
    autoFallbackMultiple: '  [Auto-Fallback] Multiple agent environments detected ({{files}}) in non-interactive mode; defaulting pointer to AGENTS.md (pass --agent or --rule-file to override).',
    autoFallbackUnreadable: '  [Auto-Fallback] Project directory unreadable in non-interactive mode; defaulting pointer to AGENTS.md.',
    ruleCreated: '  [CREATE RULE] {{file}} (injected Agent Context Memory governance)',
    ruleSynced: '  [SYNC RULE] {{file}} (preserved existing content and updated governance)',
    bridgeCreated: '  [CREATE BRIDGE] {{file}} (one-line @AGENTS.md import; the pointer lives only in AGENTS.md)',
    pointerDeduped: '  [DEDUPE] {{file}} (removed duplicate pointer; it already imports AGENTS.md)',
    langDriftWarn: '[WARN] Rule file language differs from config.json (language: {{lang}}):',
    langDriftItem: '{{file}} ({{part}}): {{lang}}',
    langDriftPart_pointer: 'entry pointer',
    langDriftPart_governance: 'composed rules block',
    langDriftPart_spec: 'Canonical Spec',
    langDriftPart_meta: 'language field',
    langDriftFix: '  To sync: {{command}} (or `acm update`)',
  },

  checkGit: {
    repoActive: '[Check] {{version}} detected (Git repository integration active)',
    nonRepo: '[Check] {{version}} detected (Non-Git project)',
    nonRepoDesc1: '[Notice] Target directory is not a Git repository (.git).',
    nonRepoDesc2: '  - Three-tier context memory governance and docs operate normally.',
    nonRepoDesc3: '  - Git-coupled features (auto commit, smart pull, audit) run in disabled/fallback mode.',
    nonRepoDesc4: '  - Run `git init` anytime to initialize Git integration.\n',
    noGitHeader: '[Notice] Git is not installed or not available in PATH.',
    noGitLine1: '1. Three-tier context memory governance and document workflows operate normally.',
    noGitLine2: '2. The following Git-coupled features run in limited fallback mode:',
    noGitFeature1: '   - Task-centric commit engine (group-status.cjs / commit)',
    noGitFeature2: '   - Commit SHA completion tracking (supports user-confirmed Non-Git archiving)',
    noGitFeature3: '   - Smart 3-Way merge & pre-push audit pipeline (smart-pull / audit-push)',
    noGitInstallTip: '3. Install Git to enable full capabilities:',
    noGitDownloadUrl: '   Official download: https://git-scm.com/downloads',
    deniedHeader: '[Notice] Running Git was denied in this environment (no permission).',
    deniedTip: '3. If this is a Git repository, run `acm init` again outside the agent sandbox to set up Git integration and .gitignore.',
  },

  groupStatus: {
    taskParseWarn: '[Warn] Failed to parse task.md:',
    patternTitle: '[{{id}}] {{category}} Pattern',
    memoryStatus: 'Memory ({{id}})',
    changelogPurposeFallback: '{{key}}: {{val}}',
    commitBodyPurpose: '- Purpose: {{purpose}}',
    commitBodyDetails: '- Details:',
    bucketRulesTitle: 'Update project execution rules & governance docs',
    bucketRulesPurpose: 'Update GEMINI.md, AGENTS.md, README.md, and rule documents',
    bucketMemoryTitle: 'Sync memory tasks & knowledge base docs',
    bucketMemoryPurpose: 'Update working memory (task) and pattern/changelog docs',
    bucketScriptsTitle: 'Update development & automation scripts',
    bucketScriptsPurpose: 'Improve build, VCS, and workflow automation tools',
    bucketUiTitle: 'Refine UI components & stylesheets',
    bucketUiPurpose: 'Update design tokens, stylesheets, and UI components',
    bucketCoreTitle: 'Update shared config & project infrastructure',
    bucketCorePurpose: 'Update package manifests and global configuration files',
    bucketMiscTitle: 'Working tree changes not registered to a task',
    bucketMiscPurpose: 'Changed files that no task lists in its Targets (register them to a task before committing)',
    statusAuxiliary: 'Auxiliary',
    statusUnregistered: 'Unregistered (needs a task)',
    sourceAuto: 'Auto-classified',
    autoCompleteSqlite: '[Auto-Archive] {{tskId}} completion recorded in SQLite DB{{projMsg}}.',
    pushPendingHint: '[Committed] {{tskId}}: once pushed to the remote, the next lookup (acm status / viewer) marks it done and links the commit.',
    pushConfirmed: '[Push Confirmed] {{tskId}} commit ({{sha}}) reached the remote and is now done.',
    pushPendingCompact: '[Committed] {{count}} awaiting push',
    pushPendingList: '[Committed] {{count}} awaiting push: {{codes}} (auto-checked by acm status or the viewer after pushing; manual: acm task pushed <code>)',
    autoCompleteSqliteProj: ' and projected to task-completed.md',
    autoCompleteSqliteWarn: '[Warn] Failed to auto-archive completed task in SQLite: {{message}}',
    autoCompleteMd: '[Auto-Archive] {{tskId}} archived to {{file}}.',
    completionFailed: '[Error] The commit ({{sha}}) was created, but the task could not be recorded as done.',
    completionFailedRow: '  - {{code}}: {{message}}',
    completionRecover: '  Do not commit again. Fix the cause, then record the completion with:',
    unrecordedTitle: '[Not Recorded] {{count}} task(s) committed but not recorded as done. Check the commit, then record the completion with:',
    sharedMissingSha: '[Error] Cannot verify HEAD SHA for shared task archive: {{title}}',
    sharedArchiveLog: '\n>>> [Shared Commit Archive] {{title}} (Preceding SHA: {{sha}})',
    commitExecLog: '\n>>> [Executing Commit] {{title}} ({{count}} file(s))',
    errTempIndexInit: '[Error] Failed to initialize temporary index: {{detail}}',
    errTempIndexRm: '[Error] Failed git rm in temporary index: {{title}}',
    errTempIndexAdd: '[Error] Failed git add in temporary index: {{title}}',
    errConflictMarkers: '[Error] Unresolved conflict marker(s) (<<<<<<<) detected:\n{{detail}}',
    errConflictCheckFailed:
      '[Error] Could not check the commit targets for conflict markers, so nothing was committed:\n{{detail}}',
    errWriteTree: '[Error] git write-tree failed: {{detail}}',
    errNoActualChanges: '[Error] No actual file changes to commit: {{title}}',
    errCommitTree: '[Error] git commit-tree failed:\n{{detail}}',
    errUpdateRef: '[Error] git update-ref failed:\n{{detail}}',
    errGitRm: '[Error] git rm failed: {{title}}',
    errGitAdd: '[Error] git add failed: {{title}}',
    errGitCommit: '[Error] git commit failed:\n{{detail}}',
    errIndexSnapshot: '[Error] Could not read the index entries of the commit targets, so nothing was staged: {{title}}',
    indexRestored:
      '        Staging of the commit targets was restored to its state before this commit (other staged changes were not touched).',
    indexRestoreFailed: '[Warning] Could not restore the staging of {{files}}. Check "git status" before retrying.',
    precheckConflictMarkers: '{{code}}: unresolved conflict marker(s) in the commit targets:\n{{detail}}',
    precheckConflictCheckFailed: '{{code}}: could not check the commit targets for conflict markers:\n{{detail}}',
    readyResultsPerFileWarning:
      '[Warning] {{code}}: {{count}} Results are attributed to {{file}} (at most {{limit}} key results per file). Consider merging them.',
    readyTargetsNoGitChangeWarning:
      '[Warning] {{code}}: none of the Targets matches a Git change ({{targets}}). The paths may be already committed, misspelled or unchanged; acm commit will not pick up this task until a target matches.',
    precheckGitFailed: '{{code}}: could not check the commit targets: {{detail}}',
    partialHold: {
      noEvidence: '{{file}}: no confirmed change ranges are recorded for this task.',
      base: '{{file}}: the recorded base commit is not an ancestor of HEAD.',
      newFile: '{{file}}: a new file that is missing from the base commit cannot be split.',
      title: '{{code}}: held because shared file changes cannot be split for this task alone.\n      {{detail}}',
      at: '{{file}}: near line {{line}} ({{removed}} removed, {{added}} added) - {{reason}}',
      whole: '{{file}}: whole file ({{removed}} removed, {{added}} added) - {{reason}}',
      more: '... {{count}} more lines. Full content: git diff -- "{{file}}"',
      estimated: 'a change of this task with indirect evidence only ({{tasks}}). Approval includes it in the commit.',
      bundled: 'a range that the bundled tasks edited in turn ({{tasks}}). Approval includes it in one commit.',
      reassigned: 'recorded only as an estimate for another task ({{tasks}}). Approval includes it in this commit.',
      left: 'appears to belong to another task ({{tasks}}). It is left out of the commit and stays in the working tree.',
      unrecorded: 'not recorded for any task. Check where it came from, then revert it or remove this file from the Targets of the other tasks.',
      session: 'overlaps a change from another session and cannot be attributed to one task ({{tasks}}).',
      crossed: 'one session edited this range for several tasks in turn ({{tasks}}).',
      approve: 'Run this only after showing the ranges above to the user and getting their consent: {{command}}',
      approvalMismatch: 'The approval code does not match the current content. Review the ranges below again.',
      approvalUnneeded: 'No range needs approval. Run the command without --approve.',
      bundle: 'To combine the two tasks in one commit, confirm with the user and review the content: {{command}}',
      joined: 'a range where changes of the tasks to commit together overlap ({{tasks}}). Approval includes it in one commit.',
      own: 'a change of {{tasks}}. Approval includes it in one commit.',
      joinedFile: '{{file}}: every change in this file goes into one commit ({{tasks}}).',
      joinTitle: '{{code}}: review the changes below before committing several tasks together.\n      {{detail}}',
      deferTitle: '{{code}}: review the changes below before handing this commit over to a task in progress.\n      {{detail}}',
      join: '{{target}} is still in progress. Ask the user whether to commit all of {{code}} together with {{target}}. If they agree, review the content: {{command}}',
      approveJoin: 'Run this only after the user agrees. Nothing is committed now; all of {{code}} is recorded to go into the commit of {{target}}: {{command}}',
      bundleUnneeded: 'These tasks did not edit the same range. Commit them separately without --with.',
      changed: '{{file}}: the recorded change ranges differ from the current file or HEAD.',
      staged: '{{file}}: cannot be split safely with the existing staged changes.',
      rename: '{{file}}: a rename cannot be committed together with shared files.',
      unsupported: '{{file}}: this file or change type cannot be split (binary, deletion, mode change, etc.).',
      hint: 'If a path has no recorded changes, keep it in the Targets of one task only. Otherwise review the task file history and staging, then retry.',
    },
    joinWaiting: '{{code}}: waiting to be committed together with {{target}} once {{target}} is ready. To handle it separately: acm commit --commit={{code}} --with=none',
    joinWaitingReady: '{{code}}: waiting to be committed together with {{target}}. You can commit now: acm commit --commit={{target}}',
    joinReview: '{{code}}: shares one commit with {{codes}}, so review the content first: acm commit --commit={{code}}',
    joinParent: '{{code}}: not committed yet because a subtask is waiting for a joint commit.',
    joinSkipped: '[Joint Commit] Tasks left out of the batch commit:',
    joinSaved: '[Joint Commit] {{code}} is not committed yet. When you commit {{target}}, review the changes of both tasks and commit them together.',
    joinCleared: '[Released] {{code}} no longer waits for {{target}}. You can now commit {{code}} separately.',
    joinNone: '[Error] {{code}}: this task is not waiting for a joint commit.',
    jsonUnknownArg: '[Error] Nothing was committed because acm commit --json does not accept this argument: {{arg}}',
    approvalNeedsCommit: '[Error] --with and --approve need a value and work only with --commit=<TSK-XXXXXX>.',
    labelNeedsCommit: '[Error] --type and --scope need a value and work only with --commit=<TSK-XXXXXX>. Example: --type=fix',
    labelInvalidType: '[Error] Unsupported commit type: {{type}} (available: {{types}})',
    labelInvalidScope: '[Error] Invalid commit scope: {{scope}} (start with a letter or digit; use only letters, digits, -, _, ., /)',
    labelNoCommit: '[Error] This command does not create a commit, so --type and --scope cannot be used. Set them when you make the commit.',
    batchStopped: '  [Stopped] The batch commit stopped at {{code}} (step {{step}} of {{total}}).',
    batchCommittedTitle: '  Committed ({{count}}):',
    batchCommittedRow: '    - {{code}} (SHA: {{sha}}) {{header}}',
    batchCommittedNone: '  Committed: none',
    batchFailedRow: '  Failed: {{code}} ({{reason}})',
    batchIndexUnchanged: '    The index was not changed for {{code}}.',
    batchIndexRestored: '    The staging of {{code}} was restored to its state before the commit.',
    batchIndexRestoreFailed: '    [Warning] The staging of {{code}} could not be restored. Check "git status".',
    batchPendingRow: '  Not processed ({{count}}): {{codes}}',
    batchPendingNone: '  Not processed: none',
    batchRecordStopped: '  [Stopped] The batch commit stopped because {{code}} could not be recorded as done (step {{step}} of {{total}}). The commit is kept.',
    batchRecordRetry: '  Record the completion, then run "acm commit --all" again to commit the remaining tasks.',
    batchRetryHint: '  Retry: fix the cause for {{code}}, then run "acm commit --all" again (remaining: {{codes}}).',
    commitSuccess: '[Success] Commit complete! (SHA: {{sha}})',
    commitHeader: '          Header: {{header}}',
    nonGitCompact: '[Non-Git] Git change detection disabled | Active tasks: {{activeCount}} | Patterns: {{patternCount}}',
    nonGitHeader: '  Agent Context Memory Status (Non-Git Mode)',
    nonGitSub1: '  [Notice] Not a Git repository or Git is unavailable.',
    nonGitSub2: '           (Change detection & auto-commit disabled; Memory Viewer active)',
    nonGitSec1: '[1] Working Memory ({{storageLabel}}) - {{count}} active task(s):',
    nonGitNoActive: '    (No active tasks in progress.)\n',
    nonGitPurpose: '       Purpose: {{purpose}}',
    nonGitTargets: '       Targets: {{targets}}',
    nonGitSec2: '[2] Changelog / ADRs - Latest {{count}}:',
    nonGitNoAdr: '    (No recent changelog entries recorded.)\n',
    nonGitSec3: '[3] Learned Patterns - Total {{count}}:',
    nonGitNoPattern: '    (No learned patterns recorded yet.)\n',
    nonGitFooterTitle: '  [Non-Git Task Completion Guide]',
    nonGitFooter1: '  - After reporting verification results to the user and obtaining approval,',
    nonGitFooter2: '    archive completed tasks (acm task complete <code> --reason="..." --approved / task-completed.md).',
    nonGitCommitBlocked: '[Notice] Cannot execute Git commit in a non-Git environment.',
    nonGitCommitBlockedHint: '         Confirm verification with the user and archive the completed task.',
    cleanCompact: '[CLEAN] No changes to commit (working tree clean)',
    cleanBanner: '  [Notice] Working tree is clean. (No files to commit)',
    compactSummary: '[Task-Centric Commit Status] {{totalFiles}} file(s) / {{groupCount}} group(s)',
    compactSharedCount: '{{count}} shared file(s)',
    compactFileCount: '{{count}} file(s)',
    compactRow: '[Group {{idx}}] {{status}} | {{title}} ({{countLabel}}) -> {{header}}',
    errNoMatchingGroup: '[Error] No matching task group found: {{arg}}',
    errNoReadyAll: '  [Aborted] No [Ready] task matched in working memory.',
    allOpenSubtasksAbort:
      '  [Aborted] No commit was made: some [Ready] parent tasks still have subtasks that are not done (and not in this batch).',
    commitEligibilityBlocked: '[Blocked] No commit was made. {{message}}',
    unlinkedGroupCommitBlocked:
      '[Blocked] No commit was made. "{{title}}" is not linked to a [Ready] task. Add its files to a task\'s Targets and switch that task to [Ready] (or commit them with plain git).',
    precheckAbort:
      '  [Aborted] No commit was made: the pre-commit check failed for the following task(s). Fix them and run again.',
    errNoReadyAllHint1: '            First record the task as "[Ready] TSK-K7M29A" via "acm task" (SQLite) or task.md (Markdown)',
    errNoReadyAllHint2: '            with (Purpose / Results / Targets), then run again.',
    allStart: '  [Sequential Atomic Commit Start] {{count}} [Ready] task(s)',
    allDone: '  [Done] Completed {{count}} atomic task commit(s).',
    allDoneRow: '- [Task {{idx}}] (SHA: {{sha}}) {{header}}',
    preservedTitle: '[Preserved] {{count}} file(s) not mapped to a [Ready] task were safely kept',
    preservedSubtitle: '            in the working tree to prevent unintended commits:',
    reportTitle: '  Agent Context Memory Task-Centric Commit Engine',
    reportPrinciple: '  [Principle] Atomic task commits driven by MemoryStore & task definitions',
    reportSummary: '[Notice] {{totalFiles}} file(s) grouped into {{groupCount}} task unit(s):\n',
    reportSharedCount: 'Shares {{count}} file(s) with preceding task - archives with its SHA on commit',
    reportFileCount: '{{count}} file(s)',
    reportGroupHeader: '[Group {{idx}}] [{{status}}] {{title}} ({{countLabel}})',
    reportSource: '  Source : {{source}}',
    reportPurpose: '  Purpose: {{purpose}}',
    reportRenameSuffix: ' (was: {{oldFile}})',
    reportSharedTag: '[SHARED]',
    reportCommitMsgLabel: '\n  [Generated Commit Message]:',
    optionsTitle: '  [Execution Options]',
    optCommitOne: '  - Commit single group : acm commit --commit=<num|TSK-XXXXXX|prefix>',
    optCommitAll: '  - Commit all [Ready]  : acm commit --all',
    optCompact: '  - Agent compact view  : acm status --compact',
    dryRunDone: '[Dry-Run Complete] Exited without executing commits.',
    previewStart: '[Preview] {{count}} task(s) to commit, in order:',
    previewJoin: '[Preview] All of {{code}} would be recorded to go into the commit of {{target}}. No commit is created for {{code}}.',
    previewRelease: '[Preview] {{code}} would stop waiting for {{target}}. Nothing has been released yet.',
    previewBlocked: '[On Hold] This cannot be processed now. Reason:',
    previewKept: '[Left Out] {{count}} file(s) not linked to a [Ready] task would not be committed:',
    nonInteractiveSkip1: '[Non-Interactive] Skipping interactive prompt and exiting cleanly.',
    nonInteractiveSkip2: '                  Use --commit=<num> or --all to execute commits.\n',
    promptSelect: '[Select] Enter task group number to commit (e.g. 1 or 2, "all" for [Ready], "q" to quit): ',
    promptCancelled: '[Cancelled] Commit operation aborted.',
    promptNoReady: '\n[Aborted] No [Ready] task matches the changed files.',
    promptAllStart: '\n[Executing Sequential Atomic Commits] {{count}} [Ready] task(s)',
    promptInvalidRange: '[Error] Please enter a number between 1 and {{max}}.',
  },

  smartPull: {
    bannerTitle: '  Agent Context Memory Smart Remote Sync & Merge Engine (smart-pull)',
    virtualMergeLog: '[Pre-Check] Simulating in-memory virtual merge (git merge-tree) for {{remote}}/{{branch}}...',
    ruleImportExport: 'Import/Export union coexistence merge',
    ruleJsonKeyValue: 'JSON key-value coexistence merge',
    ruleFunctionBlock: 'Independent function/method sequential merge',
    ruleJsxProps: 'JSX/HTML tag attributes coexistence merge',
    ruleUnresolved: 'Auto-resolution unavailable (manual selection or review required)',
    fileNotFound: 'File not found',
    gatesTitle: '  Agent Context Memory Post-Merge 3 Quality Gates',
    gate1Start: '[Gate 1/3] Checking for leftover conflict markers (<<<<<<<)...',
    gate1Fail: '  [Fail] Leftover conflict markers detected:\n',
    gate1Pass: '  -> Pass: 0 conflict markers remaining.\n',
    gate2Start: '[Gate 2/3] Static analysis check (lint / typecheck)...',
    gate2Skip: '  -> [Skip] Neither lint nor typecheck script is defined in package.json.\n',
    gate2Run: '  -> Running: npm run {{scriptName}}',
    gate2Fail: '  [Fail] Static analysis (npm run {{scriptName}}) failed:\n',
    gate2Pass: '  -> Pass: Static analysis complete.\n',
    gate3Start: '[Gate 3/3] Project build integrity check (npm run build)...',
    gate3Skip: '  -> [Skip] No build script defined in package.json.\n',
    gate3Pass: '\n  -> Pass: Project build integrity verified.\n',
    gate3Fail: '\n  [Fail] Project build failed. Please inspect source syntax or imports.',
    manualNeeded: '[Manual Choice Required] File: {{filePath}} (Chunk #{{chunkIdx}})',
    manualOurs: '<<< [Local HEAD (Ours)]:\n{{ours}}\n===',
    manualTheirs: '>>> [Remote Changes (Theirs)]:\n{{theirs}}',
    manualPromptTitle: 'Choose resolution:',
    manualChoice1: '  1: Keep Ours (local)',
    manualChoice2: '  2: Keep Theirs (remote)',
    manualChoice3: '  3: Keep Both (Ours then Theirs)',
    manualChoice4: '  4: Keep Both (Theirs then Ours)',
    manualChoice5: '  5: Skip (leave markers for manual edit)',
    manualQuestion: 'Choice (1-5): ',
    checkFetchStart: '[1/2] Fetching remote branch info (git fetch {{remote}} {{branch}})...',
    checkFetchDone: '  -> Remote sync complete.\n',
    checkFetchWarn: '  [Warn] Remote fetch failed (offline/network). Checking against local cache.\n',
    checkSimStart: '[2/2] Running virtual merge simulation...',
    branchStatus: '\n[Branch Status] Local ahead: {{ahead}} commit(s) / Remote behind: {{behind}} commit(s)',
    alreadyUpToDate: '\n[Success] Local branch already has all latest remote commits.',
    noMergeNeeded: '          No pull or merge required.\n',
    conflictsExpected: '[Notice] Conflicts predicted in {{count}} file(s):',
    conflictFileLine: '  [CONFLICT] {{file}}',
    autoMergeableTitle: '\n[Info] The following file(s) will merge cleanly:',
    autoMergeableLine: '  [AUTO-MERGE] {{file}}',
    checkResolutionHint1: '\n[Next Step]',
    checkResolutionHint2: '  Run "npm run acm:pull" to trigger the hybrid conflict resolver',
    checkResolutionHint3: '  and 3 quality gates automatically.\n',
    checkCleanSuccess: '\n[Success] Zero conflicts predicted! (100% auto-mergeable)',
    autoMergeTargetTitle: '\n[Auto-Merge Files]:',
    checkCleanHint: '\nRun "npm run acm:pull" to merge safely.\n',
    resolveModeStart: '[Resolve Mode] Inspecting conflicted files in working tree...',
    resolveAllStaged: '  -> All conflicts appear already resolved and staged.',
    resolveProceedGates: '  -> Proceeding to quality gates and merge commit.\n',
    resolveNothing: '  -> No unmerged files or active merge in progress.\n',
    resolveDetectedCount: '  -> Detected {{count}} conflicted file(s):\n',
    resolvingFile: '[Resolving] {{file}} ...',
    resolvingFilePull: '  [Analyzing & Merging] {{file}} ...',
    resolvedAllChunks: '  -> Success: Auto-resolved {{count}} conflict chunk(s)!',
    resolvedAllChunksPull: '    -> Success: Auto-resolved {{count}} conflict chunk(s)!',
    chunkApplied: '     Chunk #{{index}}: Applied [{{rule}}]',
    chunkAppliedPull: '       Chunk #{{index}}: Applied [{{rule}}]',
    partialResolve: '  -> Notice: Some chunks could not be auto-resolved ({{resolved}}/{{total}} resolved)',
    partialResolvePull: '    -> Notice: Some chunks could not be auto-resolved ({{resolved}}/{{total}} resolved)',
    manualChoiceApplied: '     Chunk #{{index}}: Applied manual selection',
    manualChoiceAppliedPull: '       Chunk #{{index}}: Applied manual selection',
    markersRemainWarn: '  [Warn] Unresolved conflict markers remain in {{file}}.',
    markersRemainWarnPull: '    [Warn] Unresolved conflict markers remain in {{file}}.',
    resolveUnresolvedErr: '\n[Error] Some conflicts could not be resolved automatically. Inspect the file(s) manually.\n',
    resolveDryRunDone: '\n[Dry-Run Complete] No files were written or committed.\n',
    gatesFailedHold: '\n[Quality Gate Failed] Merge commit held because one or more quality gates failed.\n',
    creatingMergeCommit: '[Creating Merge Commit] Finalizing atomic merge commit...',
    mergeCommitMsg: 'merge: hybrid precision merge of remote ({{remote}}/{{branch}})',
    resolveSuccess: '\n[Success] Precision hybrid merge and commit complete! (Commit: {{sha}})\n',
    mergeCommitErr: '  [Error] Merge commit failed:',
    pullStep1: '[1/5] Checking working tree status...',
    pullDirtyErr1: '\n[Error] Uncommitted changes exist in the working tree.',
    pullDirtyErr2: '        Run "npm run acm:commit" or stash changes first.\n',
    pullCleanOk: '  -> Working tree is clean.\n',
    pullStep2: '[2/5] Fetching remote repository (git fetch {{remote}} {{branch}})...',
    pullFetchOk: '  -> Remote fetch complete.\n',
    pullFetchErr: '  [Error] Remote fetch failed:',
    pullStep3: '[3/5] Running pre-merge virtual diagnosis...',
    pullStatusLine: '  -> Local ahead: {{ahead}} commit(s) / Remote behind: {{behind}} commit(s)',
    pullAlreadyLatest: '\n[Notice] Already up to date with all remote commits. Exiting.\n',
    pullFastForward: '\n[Fast-forward] No local ahead commits; performing fast-forward merge...',
    pullFastForwardOk: '\n[Success] Fast-forward merge complete.\n',
    pullStep4: '\n[4/5] Merging remote branch (git merge {{remote}}/{{branch}})...',
    pullCleanMergeOk: '  -> Merged cleanly with zero conflicts!\n',
    pullConflictDetected: '  -> Conflicts detected. Launching precision hybrid merge engine.\n',
    pullBuildFailWarn: '\n[Warn] Post-merge build verification failed. Please inspect the codebase.\n',
    pullMergeOk: '\n[Success] Remote merge complete. (Commit: {{sha}})\n',
    pullStep5: '[5/5] Running precision hybrid conflict resolution engine...',
    pullConflictCount: '  -> Conflicted file(s): {{count}}\n',
    pullUnresolvedWarn: '\n[Notice] Unresolved files remain. Edit conflict markers manually and run "npm run acm:resolve".\n',
    pullGatesFailed1: '\n[Quality Gate Failed] Merge commit withheld due to quality gate failure.',
    pullGatesFailed2: 'Fix the issues and run "npm run acm:resolve".\n',
    pullCommitStart: '\n[Creating Merge Commit] Finalizing hybrid merge commit...',
    pullSuccessBannerTitle: '  [Success] Precision remote merge & quality gates passed!',
    pullSuccessSha: '  Merge Commit SHA: {{sha}}',
    fatalErr: '\n[Fatal Error]:',
  },

  auditPush: {
    bannerTitle: '  Agent Context Memory Pre-Push Hygiene Audit Gate',
    gate1Start: '[1/3] Scanning for leftover conflict markers (<<<<<<<)...',
    gate1DetectErr: '  [Error] Leftover conflict markers detected:',
    gate1Pass: '  -> Pass: No leftover conflict markers.\n',
    gate1Fail: '  [Error] Failed conflict marker check:\n',
    gate2Start: '[2/3] Checking local working tree cleanliness...',
    gate2Dirty: '  [Notice] Uncommitted changes exist in your working tree:',
    gate2DirtyHint: '  -> Run "npm run acm:status" or commit changes before pushing.\n',
    gate2Pass: '  -> Pass: Working tree is clean.\n',
    gate3Start: '[3/3] Auditing pending push files against {{target}}...',
    gate3StartLocal: '[3/3] Auditing pending push files...',
    gate3NoRemote: '  [Warning] There is no remote branch to compare with, so commits to push could not be checked. Only staged files are checked.\n',
    gate3Fallback: '  [Notice] Comparison with {{target}} failed. Falling back to HEAD inspection.',
    gate3NoDiff: '  -> No new commits pending push compared to remote (already up to date).\n',
    gate3Count: '  [Notice] {{count}} file(s) included in pending push.',
    reasonTempScript: 'One-off temporary script',
    reasonScratchScript: 'One-off scratch script',
    reasonLocalTestScript: 'Ad-hoc local test script',
    reasonReportTxt: 'One-off analysis report text file',
    reasonTmpFile: 'Temporary file (*.tmp)',
    reasonBakFile: 'Backup file (*.bak)',
    reasonLogFile: 'Log file (*.log)',
    reasonLocalDbFile: 'Local SQLite DB file (*.db / *.db-wal / *.db-shm)',
    reasonCloudBackup: 'ACM backup archive (.acm-backup-*)',
    reasonCredentialsFile: 'Local credentials or machine config file',
    forbiddenDetected: '\n  [Warn] Unwanted temporary or one-off files detected in push payload:',
    remediationHeader: '\n  [Action Required] Remove them with git rm and amend/commit before pushing:',
    remediationCommit: '    git commit -m "chore: remove temporary scripts"\n',
    gate3Pass: '  -> Pass: No one-off scripts or forbidden temporary files detected.\n',
    failBanner: '  [FAIL] Pre-push hygiene audit failed.',
    passBanner: '  [PASS] Pre-push hygiene audit passed 100%! Safe to push.',
    passNoRemoteBanner: '  [PASS] No problems found in what was checked. Files that are already committed were not checked.',
  },

  storage: {
    invalidTaskNumber: 'Invalid task number: {{num}}',
    invalidPatternNumber: 'Invalid pattern number: {{num}}',
    invalidAdrNumber: 'Invalid ADR number: {{num}}',
    ambiguousCodePrefix: 'Ambiguous code prefix "{{id}}"; multiple matches found: {{matches}}',
    invalidConfigJson: 'Failed to parse config.json ({{path}}): {{message}}',
    invalidProviderReg: 'A valid provider name and factory function are required.',
    unknownProvider: '[Config Error] Unregistered storage provider: "{{name}}" (supported: {{supported}})',
    readyMissingPurpose: 'purpose',
    readyMissingResults: 'results',
    readyMissingTargets: 'targets',
    readyValidationError: '[Validation Failed] Transitioning to [Ready] requires all 3 elements. Missing: {{missing}}',
    notWritable:
      'The memory DB cannot be opened or written: {{dbPath}} ({{detail}})\n' +
      '  Reads also fail when the folder is not writable. Agent sandboxes such as Codex workspace-write make .agents read-only.\n' +
      '  - Agents: use the MCP acm_* tools, or ask for approval to run this command outside the sandbox.\n' +
      '  - To keep using the CLI, add this folder to the writable paths of the sandbox (Codex: sandbox_workspace_write.writable_roots): {{dir}}',
    sqliteRequired:
      '[Environment Error] Local SQLite storage requires built-in node:sqlite in Node.js >= 22.13.0. ' +
      'Current runtime ({{version}}): upgrade Node.js or set storage.provider to "markdown".',
    taskInputRequired: 'Task input object is required.',
    taskTitleRequired: 'Task title is required.',
    taskNotFoundComplete: 'Task to complete not found: {{id}}',
    taskNotFoundPush: 'Task to mark as pushed not found: {{id}}',
    taskNotDoneForPush: 'Only completed (done) tasks can be marked as pushed: {{code}}',
    taskNotFoundArchive: 'Task to archive not found: {{id}}',
    taskArchiveIdsRequired: 'At least one task ID or code to archive is required.',
    taskArchiveNotDone: 'Only completed (done) tasks can be archived: {{code}} (status: {{status}})',
    taskAlreadyArchived: 'Task {{code}} is already archived.',
    taskArchivePushPending:
      'Task {{code}} is committed but not yet pushed. Archive it after the push is confirmed.',
    taskArchiveOpenSubtasks:
      'Cannot archive parent task {{code}} while subtask(s) are not done: {{children}}.',
    taskArchiveUnsupported: 'Archiving individual tasks is supported only with the SQLite store.',
    taskNotFoundDelete: 'Task not found for deletion: {{id}}',
    taskDeleteStatusBlocked:
      'Cannot delete task {{code}} while its status is "{{status}}" (in_progress and ready tasks cannot be deleted). Change status to todo or paused first.',
    taskDeleteNonRevertNotice:
      'Deleting a task removes only the ACM tracking record; code changes and Git commits are NOT reverted.',
    taskDeleteDoneWarning:
      'Warning: {{code}} is a completed task{{shaSuffix}}. Deleting it removes the task record from ACM history (Git commits remain intact).',
    hygieneDuplicate:
      'Same title as completed task {{relatedCode}}. Compare the two tasks.',
    hygieneEmptyPaused:
      'Paused task with no recorded results or targets. Consider deleting or completing it.',
    hygieneStale:
      'Unfinished task inactive for {{days}} day(s). Consider resuming, completing, or deleting it.',
    hygienePauseFirstHint:
      '(Status "{{status}}" cannot be deleted directly — switch to paused/todo first to delete.)',
    taskNotFound: 'Task not found: {{id}}',
    parentTaskNotFound: 'Parent task not found or deleted: {{id}}',
    parentSelfReference: 'Task {{code}} cannot reference itself as its parent.',
    parentMaxDepthExceeded:
      'Cannot nest under {{code}} because it is already a subtask (only 1-level parent-subtask hierarchy is allowed).',
    parentHasChildrenCannotNest:
      'Cannot set a parent on {{code}} because it already has active subtasks.',
    subtaskReorderUnsupported: 'Reordering subtasks is not supported by this storage provider.',
    subtaskReorderInvalidInput:
      'Provide orderedIds, moveId with exactly one of beforeId/afterId/index, or reset: true.',
    subtaskReorderNotChild: 'Task {{id}} is not a subtask of {{parent}}.',
    subtaskReorderDuplicate: 'Duplicate subtask {{code}} in reorder list.',
    subtaskReorderSelfTarget: 'Cannot move subtask {{code}} relative to itself.',
    subtaskReorderIndexRange: 'Invalid position index "{{index}}". Expected an integer between 1 and {{max}}.',
    subtaskReorderNoChildren: 'Parent task {{code}} has no subtasks to reorder.',
    commitJoinStatus: 'A joint commit needs two different tasks: {{code}} must be ready and {{target}} in progress or ready.',
    commitJoinParent: '{{code}} and {{target}} are parent and subtask, so they cannot be committed together. Commit the subtask first.',
    commitJoinChained: '{{code}} or {{target}} already belongs to another joint commit. Release that one first.',
    commitJoinReleased: '[Joint Commit Released] {{code}} no longer waits for {{target}}. Commit {{code}} again to see how to proceed.',
    taskDeleteActiveSubtasksBlocked:
      'Cannot delete parent task {{code}} while subtask(s) are active (in_progress or ready): {{children}}.',
    commitTaskNotFound: 'Task {{id}} was not found (deleted or missing); it cannot be committed.',
    commitTaskNotReady: 'Task {{code}} is {{status}}; only [Ready] tasks can be committed.',
    commitTaskReadyIncomplete:
      'Task {{code}} is [Ready] but missing required element(s): {{missing}}. Fill them with `acm task update {{code}} --status=ready --purpose=... --result=... --target=...` and run again.',
    taskDoneTransitionBlocked:
      'A regular create/update cannot mark {{code}} as done; its status was not changed. In a Git workspace commit it with `acm commit` ([Ready] with Purpose/Results/Targets). For non-Git, research, or parent tasks, complete it after user approval with `acm task complete <code> --reason="..." --approved` (MCP: acm_task_complete with reason and approved: true).',
    taskAlreadyDone: 'Task {{code}} is already done; nothing was changed.',
    taskCompletionInvalidType: 'Unknown completion type "{{type}}". Use one of: {{allowed}}.',
    taskCompletionApprovalRequired:
      'Completing {{code}} as "{{type}}" requires explicit user approval; nothing was changed. Ask the user first, then pass --approved (MCP: approved: true; viewer: confirm).',
    taskCompletionReasonRequired:
      'Completing {{code}} manually requires a non-empty reason; nothing was changed. Pass --reason="..." (MCP/viewer: reason).',
    taskCompletionRequiresReady:
      'Completing {{code}} by commit requires [Ready] with Purpose/Results/Targets (status: {{status}}, missing: {{missing}}); nothing was changed. Use `acm commit`, or complete it manually with --reason and --approved.',
    taskCompletionShaRequired:
      'Completing {{code}} by commit requires the commit SHA (--sha / commitSha); nothing was changed.',
    taskCompletionShaNotFound:
      'Commit "{{sha}}" was not found in this Git repository, so {{code}} was not completed. Check the SHA, or complete it manually with --reason and --approved.',
    taskCompletionGitUnavailable:
      'This workspace is not a Git repository, so {{code}} cannot be completed by commit. Complete it manually with --reason and --approved.',
    taskCompletionNotParent:
      '{{code}} has no subtasks, so it cannot be completed as a parent. Complete it manually with --reason and --approved.',
    taskCompleteOpenSubtasksBlocked:
      'Cannot complete parent task {{code}} while subtask(s) are not done: {{children}}. Finish the subtasks first, or detach a follow-up subtask with `acm task update <subtask code> --parent=none`.',
    taskReadyOpenSubtasksWarning:
      '[Warning] {{code}} still has subtask(s) that are not done: {{children}}. Committing it (acm commit) stays blocked until they are done or detached with `acm task update <subtask code> --parent=none`.',
    leaseOwnerRequired: 'Lease owner identifier is required.',
    leaseTaskNotFoundSet: 'Task not found for lease acquisition: {{id}}',
    leaseTaskNotFoundRelease: 'Task not found for lease release: {{id}}',
    patternInputRequired: 'Pattern input object is required.',
    patternSupersedesNotFound: 'Superseded pattern not found: {{ref}}',
    patternTitleRequired: 'Pattern title is required.',
    adrInputRequired: 'ADR input object is required.',
    adrTitleRequired: 'ADR title is required.',
    snapshotInvalid: 'Valid snapshot object is required.',
    defaultCategory: 'General',
  },

  dbCli: {
    help: `
ACM Memory DB CLI

Usage:
  acm <command> [subcommand] [options]

Commands:
  id [task|pattern|adr] [--count=N]                  Generate collision-free short IDs
  archive [status|policy|save|cleanup|delete|share]  Manage local copies and preview sharing
  task [list|add|update|complete|delete|show|lease]  Manage tasks
  pattern [list|add|show]                            Manage learned patterns
  adr [list|add|show]                                Manage architecture decision records
  search <query>                                     Full-text BM25 search across memory store
  migrate --to=<sqlite|markdown>                     Migrate between SQLite DB and Markdown files
  export [--format=json|md] [--out=<path>]           Export memory store snapshot
  import <file> [--strategy=merge|skip|replace]        Import snapshot into memory store
  sync [--pull|--push|--status] [--dry-run]          Sync shared memories via Git orphan branch
  mirror [status|list|sync|restore|purge]            Manage external shadow mirror (~/.acm/mirrors/)
  compact [--dry-run] [--days=N]                     Archive aged done tasks, prune sync_log, and vacuum DB
  config [show|get|set]                              Inspect or update .agents/acm/config.json settings
  stats [--json]                                     Show DB counts, size, and retention settings
  stats --tokens [--since=..] [--last=N] [--json]    Measure ACM token overhead from Claude Code session logs

Common options:
  --json                 Output machine-readable JSON
  --lang=<en|ko>         Set CLI output language
  -h, --help             Show command-specific help
`,
    taskHelp: `
Usage: acm task <subcommand> [options]

Subcommands:
  list [--status=todo|in_progress|ready|unpushed|done|paused] [--parent=<idOrCode>] [--group=<name>] [--all|--done] [--json]
  show <idOrCode> [--json]
  add [title] [--title=...] [--status=...] [--purpose=...] [--result=...] [--target=...] [--parent=<idOrCode>] [--group=...] [--owner=...] [--stdin] [--skip-validation] [--json]
  update <idOrCode> [--title=...] [--status=...] [--purpose=...] [--result=...] [--target=...] [--parent=<idOrCode|none>] [--group=...] [--owner=...] [--stdin] [--skip-validation] [--json]
  complete <idOrCode> [--sha=<sha>] [--type=commit|manual|parent] [--reason=...] [--approved] [--json]
  pushed <idOrCode> [--sha=<sha>] [--json]   (mark a committed (push pending) task as pushed)
  reorder <parentIdOrCode> [<child1> <child2> ... | --order=<c1,c2,...> | --move=<child> (--before=<id>|--after=<id>|--index=<1..N>) | --reset] [--stdin] [--json]
  delete <idOrCode> [-y|--yes] [--json]   (aliases: rm, remove)
  lease <idOrCode> --owner=<agentId> [--ttl=600] [--release] [--force] [--json]
  transcript <idOrCode> [--agent=... --session=...] [--search=... --case-sensitive] [--limit=1..100] [--cursor=...] [--json]  Read or search local messages
  checkpoint <idOrCode> [--limit=1..8] [--stdin] [--json]  Read SQLite handoffs or update with JSON (expectedVersion required)
  handoff <idOrCode> [--json]  Compare the latest checkpoint with current files and prepare a handoff

Notes:
  - Tasks in "in_progress" or "ready" status cannot be deleted (todo, paused, done only).
  - Deleting a task removes ONLY the ACM tracking record; code changes and Git commits are NOT reverted.
  - "done" cannot be set with add/update. Git work is completed by "acm commit".
  - complete: commit (Git, [Ready] + Purpose/Results/Targets + an existing commit --sha), manual (--approved + --reason, e.g. non-Git or research work),
    parent (all subtasks done + --approved). Without --type: a --sha in Git without --reason means commit, a task with subtasks means parent, otherwise manual.
`,
    patternHelp: `
Usage: acm pattern <subcommand> [options]

Subcommands:
  list [--category=...] [--scope=project|global|all] [--global] [--include-global] [--all-projects] [--include-superseded] [--json]
  show <idOrCode> [--scope=auto|project|global] [--global] [--json]
  add [title] [--scope=shared|local|global] [--global] [--title=...] [--category=...] [--summary=...] [--symptom=...] [--solution=...] [--file=...] [--tag=...] [--supersedes=<uid|code>] [--author=...] [--stdin] [--json]
  promote <idOrCode> [--supersedes=<uid|code>] [--author=...] [--json]
  delete <idOrCode> --global [-y|--yes] [--json]   (aliases: rm, remove)
`,
    adrHelp: `
Usage: acm adr <subcommand> [options]

Subcommands:
  list [--limit=20] [--json]
  show <idOrCode> [--json]
  add [title] [--date=YYYY-MM-DD] [--summary=...] [--area=...] [--task=TSK-XXXXXX] [--branch=...] [--context=...] [--decision=...] [--impact=...] [--author=...] [--stdin] [--json]
`,
    idHelp: `
Usage: acm id [task|pattern|adr] [options]

Options:
  --count=<1..20>   Number of collision-free short IDs to generate (default: 1)
  --json            Output machine-readable JSON
`,
    invalidIdKind: '[Error] Invalid ID kind: "{{kind}}". Expected task, pattern, or adr.',
    invalidIdCount: '[Error] Invalid --count value: "{{count}}". Expected an integer between 1 and 20.',
    searchHelp: `
Usage: acm search <query> [options]

Options:
  --kind=all|task|pattern|adr      Filter entity kind (default: all)
  --scope=project|global|all       Search scope (default: project)
  --all-projects                   Search across current project, ~/.acm/global/, and all ~/.acm/mirrors/*
  --global                         Search only ~/.acm/global/ reusable patterns
  --include-global                 Include ~/.acm/global/ alongside current project search
  --project=<idOrName>             Filter cross-project search by projectId or name
  --limit=10                       Max number of results
  --budget=0                       Token budget for the whole output (0 = unlimited). Results that do not fit are skipped and counted
  --json                           Output machine-readable JSON
  --detail=full|summary            Record detail in --json output (default: full)
`,
    migrateHelp: `
Usage: acm migrate --to=<sqlite|markdown> [options]

Options:
  --to=<sqlite|markdown>  Target storage backend
  --dry-run               Preview migration counts without writing files or config
  --json                  Output machine-readable JSON
`,
    exportHelp: `
Usage: acm export [options]

Options:
  --format=json|md|html  Export format (default: json)
  --out=<path>           Output file (json/html) or directory (md)
  --include-deleted      Include soft-deleted records (json only)
  --no-scrub             Disable Secret Scrubber on html export (not recommended)
  --json                 Output machine-readable JSON summary
`,
    importHelp: `
Usage: acm import <file|-> [options]

Options:
  --strategy=merge|skip|replace  Import conflict strategy (default: merge)
  --stdin                        Read JSON snapshot from stdin
  --json                         Output machine-readable JSON
`,
    unknownCommand: '[Error] Unknown DB command: "{{command}}"',
    unknownSubcommand: '[Error] Unknown subcommand "{{subcommand}}" for "{{command}}"',
    missingArg: '[Error] Missing required argument: {{arg}}',
    invalidJsonStdin: '[Error] Failed to parse JSON input from stdin: {{message}}',
    invalidStrategy: '[Error] Invalid import strategy: "{{strategy}}". Expected merge, skip, or replace.',
    invalidFormat: '[Error] Invalid export format: "{{format}}". Expected json, md, or html.',
    invalidTargetProvider: '[Error] Invalid migration target: "{{to}}". Expected sqlite or markdown.',
    fileNotFound: '[Error] Input file not found: {{file}}',
    notFound: '[Error] Record not found: {{id}}',
    execError: '[Error] {{message}}',
    noResults: '(No matching records found.)',
    taskListHeader: '[Tasks] ({{provider}}) - {{count}} record(s):',
    patternListHeader: '[Patterns] ({{provider}}) - {{count}} record(s):',
    patternListGlobalHeader: '[Global Patterns] ({{provider}}) - {{count}} record(s):',
    patternListAllHeader: '[Patterns] (scope={{scope}}) - {{count}} record(s):',
    adrListHeader: '[ADRs] ({{provider}}) - {{count}} record(s):',
    searchHeader: '[Search: "{{query}}"] - {{count}} match(es):',
    searchScopeHeader: '[Search: "{{query}}"] (scope={{scope}}) - {{count}} match(es):',
    invalidScope: '[Error] Invalid scope: "{{scope}}".',
    searchOmitted: '({{count}} more match(es) left out by the token budget.)',
    invalidSearchDetail: '[Error] Invalid search detail: "{{detail}}". Expected summary or full.',
    invalidSearchScope: '[Error] Invalid search scope: "{{scope}}". Expected project, global, or all.',
    taskCreated: '[Task Created] {{code}}: {{title}} [{{status}}]',
    taskUpdated: '[Task Updated] {{code}}: {{title}} [{{status}}]',
    commitWith: 'waiting to commit with {{target}}',
    taskCompleted: '[Task Completed] {{code}}: {{title}} (Commit/Ref: {{sha}})',
    taskPushed: '[Push Confirmed] {{code}}: {{title}} (Commit: {{sha}})',
    taskPushedUnsupported: 'Marking tasks as pushed is supported only with the SQLite store.',
    taskReordered: '[Subtasks Reordered] {{parent}}: {{count}} subtask(s) updated.',
    taskReorderReset: '[Subtask Order Reset] {{parent}}: {{count}} subtask(s) reset to default order.',
    taskDeleted:
      '[Task Deleted] {{code}}: {{title}} [{{status}}] (ACM record only; code and Git commits are not reverted)',
    taskDeleteCancelled: '[Cancelled] Task deletion cancelled: {{code}}',
    taskDeleteConfirmHeader: '[Confirm Task Delete] {{code}}: {{title}} [{{status}}]',
    taskDeleteDetachNotice:
      'Note: {{count}} subtask(s) under this parent will NOT be deleted and will become standalone tasks.',
    taskDeleteConfirmPrompt: 'Delete this ACM task record? (y/N): ',
    taskDeleteNeedsYes:
      '[Confirmation Required] Re-run with --yes (-y) to confirm deleting {{code}} ({{title}}). Note: Deleting a task removes only the ACM tracking record; code changes and Git commits are NOT reverted.',
    cleanupSuggestionsHeader:
      '[Cleanup Suggestions] {{count}} task(s) may be resolved by completing or deleting:',
    cleanupSuggestionItem: '  - {{code}} [{{status}}]: {{reason}}',
    cleanupSuggestionCompare:
      '    -> Compare: npm run acm -- task show {{code}} | npm run acm -- task show {{relatedCode}}',
    cleanupSuggestionActions:
      '    -> Complete (after user approval): npm run acm -- task complete {{code}} --reason="..." --approved | Delete: npm run acm -- task delete {{code}}',
    cleanupSuggestionPauseFirst:
      '    -> Complete (after user approval): npm run acm -- task complete {{code}} --reason="..." --approved | Or pause first before deleting: npm run acm -- task update {{code}} --status=paused',
    leaseAcquired: '[Lease Acquired] {{code}} -> {{owner}} (expires: {{expiresAt}})',
    leaseBusy: '[Lease Conflict] {{code}} is currently held by {{holder}} until {{expiresAt}}',
    leaseReleased: '[Lease Released] {{code}}',
    patternSaved: '[Pattern Saved] {{code}} (v{{version}}): {{title}}',
    patternSavedGlobal: '[Global Pattern Saved] {{code}} (v{{version}}): {{title}} ({{path}})',
    patternPromoted: '[Pattern Promoted] {{fromCode}} -> {{code}}: {{title}} ({{path}})',
    patternDeleteGlobalOnly: '[Error] Deleting patterns is supported only for global patterns (--global or --scope=global).',
    patternDeleteConfirmPrompt: 'Delete this global pattern from ~/.acm/global/? (y/N): ',
    patternDeleteNeedsYes: '[Confirmation Required] Re-run with --yes (-y) to confirm deleting global pattern {{code}} ({{title}}).',
    patternDeleteCancelled: '[Cancelled] Global pattern deletion cancelled: {{code}}',
    patternDeletedGlobal: '[Global Pattern Deleted] {{code}}: {{title}}',
    adrSaved: '[ADR Saved] {{code}} [{{date}}]: {{title}}',
    migrateDryRun: '[Dry-Run] Migration preview ({{from}} -> {{to}}): tasks={{tasks}}, completed={{completedTasks}}, patterns={{patterns}}, adrs={{adrs}}',
    migrateDone: '[Migrated] Storage switched to "{{to}}": tasks={{tasks}}, completed={{completedTasks}}, patterns={{patterns}}, adrs={{adrs}}',
    migrateAlready: '[Info] Storage provider is already configured as "{{to}}"; refreshed records.',
    exportJsonDone: '[Exported JSON] Wrote snapshot to {{out}}',
    exportMdDone: '[Exported Markdown] Wrote Markdown views to {{out}}',
    exportHtmlDone: '[Exported HTML] Wrote offline viewer snapshot to {{out}}',
    importDone: '[Imported] Strategy={{strategy}}: tasks={{tasks}}, patterns={{patterns}}, adrs={{adrs}}, skipped={{skipped}}',
    syncHelp: `
Usage: acm sync [options]

Options:
  --pull                 Fetch and merge remote shared memories into local SQLite DB
  --push                 Merge, scrub secrets, and push shared memories to orphan branch
  --status               Show orphan branch status, counts, and recent sync history
  --dry-run              Preview sync counts and secret redactions without writing
  --branch=<name>        Override sync branch (default: acm-memory)
  --remote=<name>        Override Git remote (default: origin)
  --scrub                Force-enable outbound Secret Scrubber for this run
  --no-scrub             Disable outbound Secret Scrubber (not recommended)
  --json                 Output machine-readable JSON
`,
    syncInvalidRef: '[Error] Invalid Git branch or remote reference name: "{{ref}}"',
    syncRequiresSqlite: '[Error] Git orphan sync requires SQLite storage mode. Run "acm migrate --to=sqlite" first.',
    syncNonGitSkip: '[Notice] Non-Git environment detected; skipping Git orphan sync.',
    syncStatusHeader: '[Sync Status] branch={{branch}} remote={{remote}} localSha={{localSha}} remoteSha={{remoteSha}} lastSync={{lastSync}}',
    syncDryRun: '[Dry-Run] Sync preview ({{direction}} -> {{branch}}): pulled={{pulled}}, pushed={{pushed}}, conflicts={{conflictsResolved}}, redacted={{redactedCount}}',
    syncDone: '[Synced] {{direction}} on {{branch}} (commit={{commitSha}}): pulled={{pulled}}, pushed={{pushed}}, conflicts={{conflictsResolved}}, redacted={{redactedCount}}',
    syncScrubWarn: '[Secret Scrubber] Redacted {{count}} sensitive token(s) before sync ({{types}}).',
    compactHelp: `
Usage: acm compact [options]

Options:
  --dry-run              Preview candidates without modifying DB or files
  --days=<N>             Override retention.doneTaskFtsDays (-1 = unlimited, 0 = immediate)
  --sync-log-max=<N>     Override retention.syncLogMaxRows (-1 = unlimited)
  --no-vacuum            Skip FTS5 optimize, WAL checkpoint, and VACUUM
  --export-archive       Export newly archived tasks to .agents/acm/memory/archive/tasks-YYYY.jsonl
  --json                 Output machine-readable JSON
`,
    configHelp: `
Usage: acm config <subcommand> [options]

Subcommands:
  show                        Show current configuration (default)
  get <key>                   Get a configuration value (e.g. retention.doneTaskFtsDays, language)
  set <key> <value>           Update a setting in .agents/acm/config.json
                              Writable keys: language, retention.doneTaskFtsDays,
                              retention.doneTaskProjectionLimit, retention.syncLogMaxRows,
                              retention.stalePatternDays, retention.tombstoneRetentionDays,
                              storage.dbPath, storage.markdownProjection, sync.autoScrub,
                              mirror.enabled, mirror.autoScrub, mirror.maxHistory, mirror.dir,
                              viewer.autoRefreshIntervalSec, viewer.listInitialSize,
                              viewer.listPageSize
  set language <en|ko>        Switch language: re-syncs only unmodified ACM rule blocks,
                              meta.json and the task.md projection (memory data is never translated)
  --dry-run                   (set language) Preview changed/preserved files without writing
  --json                      Output machine-readable JSON
`,
    mirrorHelp: `
Usage: acm mirror <subcommand> [options]

Subcommands:
  status                        Show shadow mirror status for current project (default)
  list                          List all project shadow mirrors under ~/.acm/mirrors/
  sync [--scrub|--no-scrub]     Write shadow mirror snapshot immediately (aliases: now, backup)
  restore [projectId]           Restore mirror snapshot into current project
                                Options: --project=<id>, --history=<file>, --strategy=merge|skip|replace, --dry-run
  purge [projectId]             Delete project shadow mirror permanently
                                Options: --project=<id>, --all, -y|--yes, --dry-run
  --json                        Output machine-readable JSON
`,
    statsHelp: `
Usage: acm stats [options]
       acm stats --tokens [token options]

Options:
  --json                 Output machine-readable JSON

Token options (--tokens):
  Reads Claude Code session logs (~/.claude/projects/<encoded cwd>/*.jsonl, CLAUDE_CONFIG_DIR honored),
  splits the context growth between API calls by character share into ACM categories and commands,
  and reports their weighted cost share including cache re-reads until compaction.
  --sessions-dir=<dir>   Session log directory (default: the current project's directory)
  --session=<id|path>    Analyze one session (id, id prefix, or .jsonl path)
  --since=<date>         Only sessions started at or after this date/time (YYYY-MM-DD or ISO)
  --until=<date>         Only sessions started at or before this date/time (a date includes the whole day)
  --last=<N>             Only the N most recent sessions (after other filters)
  --top=<N>              Number of commands to list (default: 10)
  --weights=<i,cw,cr,o>  Weights for input, cache write, cache read, output (default: 1,2,0.1,5)
`,
    invalidIntFlag: '[Error] Invalid value for {{flag}}: "{{value}}". Expected an integer >= -1.',
    compactSkipped: '[Compact] Skipped in "{{provider}}" storage mode.',
    compactDryRun: '[Dry-Run] Compact preview: tasksToArchive={{archivedTasks}}, syncLogsToPrune={{prunedSyncLogs}}, dbSize={{sizeBefore}}',
    compactDone: '[Compacted] Archived tasks={{archivedTasks}}, pruned sync_log={{prunedSyncLogs}}, dbSize={{sizeBefore}} -> {{sizeAfter}} (reclaimed {{reclaimed}})',
    compactArchiveFiles: '  [Cold Archive] Exported to: {{files}}',
    configHeader: '[ACM Config] provider={{provider}} explicit={{explicit}}',
    configUnknownKey: '[Error] Unknown config key: "{{key}}"',
    configInvalidValue: '[Error] Invalid value "{{value}}" for "{{key}}".',
    configImmutableOrUnknown: '[Error] Unknown or read-only config key: "{{key}}"',
    configUpdated: '[Config Updated] {{key}} = {{value}}',
    configLanguageDryRun: '[Dry-Run] language: {{from}} -> {{to}} (no files written)',
    configLanguageMeta: '  [meta.json] language: {{from}} -> {{to}}',
    configLanguageWillUpdate: '  Will update: {{files}}',
    configLanguageWillKeep: '  Will keep (user-modified): {{files}}',
    configLanguageRulesSynced: '  [Rules Synced] {{files}}',
    configLanguageRulesPreserved: '  [Preserved: user-modified] {{files}}',
    configLanguageProjectionPlanned: '  task.md projection will be regenerated in "{{lang}}"',
    configLanguageProjection: '  [Projection] task.md regenerated in "{{lang}}"',
    configLanguageSelfRepo:
      '  [Skipped] ACM package repository detected: rule files are not rewritten (config.json only).',
    configLanguageEnvOverride:
      '  [Warning] ACM_LANG={{env}} overrides config.language at runtime. Unset ACM_LANG to use "{{lang}}".',
    externalDbSqliteOnly: '[Error] storage.dbPath can be updated only when storage.provider is "sqlite".',
    configDbPathMigrated: '  [Migrated DB] {{from}} -> {{to}} (tasks={{tasks}}, patterns={{patterns}}, adrs={{adrs}})',
    statsHeader: '[ACM Stats] provider={{provider}} schema=v{{schemaVersion}} dbSize={{size}}',
    statsExternalDb: '  DB Path  : {{path}} (external)',
    statsTasks: '  Tasks    : total={{total}}, active={{active}}, ready={{ready}}, done={{done}}, archived={{archived}}',
    statsPatterns: '  Patterns : total={{total}}, active={{active}}, superseded={{superseded}}, archived={{archived}}',
    statsAdrs: '  ADRs     : total={{total}} | sync_log={{syncLogs}}',
    statsGlobal: '  Global   : total={{total}}, active={{active}} ({{path}})',
    statsRetention: '  Retention: doneTaskFtsDays={{doneTaskFtsDays}}, doneTaskProjectionLimit={{doneTaskProjectionLimit}}, syncLogMaxRows={{syncLogMaxRows}}',
    tokenStatsHeader: '[ACM Token Overhead] sessions={{sessions}} calls={{calls}} weightedCost={{cost}} (weights input {{wi}} / cache write {{wcw}} / cache read {{wcr}} / output {{wo}})',
    tokenStatsDir: '  Logs      : {{dir}}',
    tokenStatsFilter: '  Filter    : {{filter}}',
    tokenStatsAcmTotal: '  ACM total : {{ratio}} of weighted cost ({{cost}})',
    tokenStatsCategoryHeader: '  By category:',
    tokenStatsCategoryRow: '    {{label}}{{ratio}} count={{count}} tokens={{tokens}}',
    tokenStatsCommandHeader: '  Top {{top}} commands:',
    tokenStatsCommandRow: '    {{key}}{{category}}{{ratio}} count={{count}} tokens={{tokens}}',
    tokenStatsBucketHeader: '  By session length (calls):',
    tokenStatsBucketRow: '    {{bucket}} sessions={{sessions}} ACM={{ratio}} (min {{min}} / max {{max}})',
    tokenStatsSessionHeader: '  Sessions:',
    tokenStatsSessionTruncated: '    (showing the latest {{shown}} of {{total}}; use --json for all)',
    tokenStatsSessionRow: '    {{started}}  {{id}}  calls={{calls}} compactions={{compactions}} ACM={{ratio}}',
    tokenStatsNote: '  Note: fixed instructions (entry pointer, MCP server instructions) are estimated with each session\'s tokens-per-character ratio; content placed directly in the system prompt, such as loaded tool schemas, is not measured.',
    tokenStatsEmpty: '[ACM Token Overhead] No session logs to analyze: {{dir}}',
    tokenStatsDirMissing: '[Error] Claude Code session log directory not found: {{dir}} (set it with --sessions-dir)',
    tokenStatsInvalidWeights: '[Error] Invalid --weights value: "{{value}}". Expected four non-negative numbers: input,cacheWrite,cacheRead,output (e.g. 1,2,0.1,5).',
    tokenStatsInvalidDate: '[Error] Invalid date: "{{value}}". Use YYYY-MM-DD or an ISO date-time.',
    tokenStatsInvalidInt: '[Error] Invalid value for {{flag}}: "{{value}}". Expected an integer >= 1.',
    tokenStatsCatInstructions: 'Fixed instructions',
    tokenStatsCatGovernance: 'Governance reads',
    tokenStatsCatTaskCli: 'Task CLI',
    tokenStatsCatCommit: 'Commit',
    tokenStatsCatCliOther: 'Other ACM CLI',
    tokenStatsCatMcp: 'MCP',
    mirrorStatusHeader: '[Shadow Mirror] projectId={{projectId}} enabled={{enabled}} autoScrub={{autoScrub}}',
    mirrorStatusMissing: '(No shadow mirror snapshot created yet for this project.)',
    mirrorListHeader: '[Shadow Mirrors] ({{dir}}) - {{count}} project(s):',
    mirrorSyncDone: '[Mirror Synced] {{projectId}} -> {{dir}} (tasks={{tasks}}, patterns={{patterns}}, adrs={{adrs}}, scrubbed={{scrubbed}})',
    mirrorSyncUnchanged: '[Mirror Up-to-Date] {{projectId}} ({{dir}}) already matches current snapshot.',
    mirrorSyncSkipped: '[Mirror Sync Skipped] Reason: {{reason}}',
    mirrorSyncScrubWarn: '[Secret Scrubber] Redacted {{count}} sensitive token(s) in mirror copy ({{types}}).',
    mirrorRestoreDone: '[Mirror Restored] {{projectId}} (strategy={{strategy}}): tasks={{tasks}}, patterns={{patterns}}, adrs={{adrs}}',
    mirrorRestoreDryRun: '[Dry-Run] Would restore mirror {{projectId}} (strategy={{strategy}}): tasks={{tasks}}, patterns={{patterns}}, adrs={{adrs}}',
    mirrorRestoreHistoryNotice: '  [Fallback] Primary snapshot was unavailable or corrupted; recovered from history ({{file}}).',
    mirrorPurgeDone: '[Mirror Purged] Deleted {{projectId}} ({{dir}}, freed {{size}})',
    mirrorPurgeDryRun: '[Dry-Run] Would purge mirror {{projectId}} ({{dir}}, {{size}})',
    mirrorPurgeAllDone: '[Mirror Purged All] Deleted {{count}} project mirror(s) (freed {{size}})',
    mirrorPurgeConfirmPrompt: 'Permanently delete this external shadow mirror? (y/N): ',
    mirrorPurgeNeedsYes: '[Confirmation Required] Re-run with --yes (-y) or --force (-f) to purge shadow mirror(s).',
    mirrorPurgeCancelled: '[Cancelled] Shadow mirror purge cancelled.',
    mirrorNotFound: '[Mirror] No shadow mirror found for "{{id}}".',
  },

  knowledge: {
    relatedHeader: '[Related Knowledge] {{items}}',
    relatedHint: '  -> If relevant, check them before starting (acm pattern show <P-code> / acm adr show <LOG-code>).',
    candidatePattern: '[L2 Candidate] {{code}} pattern (P-) candidate - signals: {{reasons}}',
    candidateAdr: '[L2 Candidate] {{code}} ADR (LOG-) candidate - signals: {{reasons}}',
    candidateHint:
      '  -> Judge it by governance sections 3/4, propose a draft record to the user, and record only after approval (acm pattern add --tag={{code}} / acm adr add --task={{code}}).',
    reasonRootCause: 'root cause/recurrence ({{terms}})',
    reasonFix: 'fix type ({{terms}})',
    reasonReuse: 'reusable solution ({{terms}})',
    reasonStructure: 'structural/config decision ({{terms}})',
    reasonConfigPath: 'config/structure files ({{terms}})',
    reasonBreadth: 'broad change ({{dirs}} top-level areas, {{files}} paths)',
    healthLine:
      '  L2 Knowledge: patterns={{patterns}} (last {{lastPattern}}), ADRs={{adrs}} (last {{lastAdr}}), tasks done since last record={{since}}',
    usageLine: '  L2 Usage : search hits={{search}}, suggestions={{suggest}}, detail opens={{open}} (since {{since}}, this PC only)',
    usageNeverOpened: '             never opened: patterns {{patterns}}/{{patternTotal}}, ADRs {{adrs}}/{{adrTotal}}',
    usageStale: '             {{count}} pattern(s) not opened or edited for {{days}}+ days: {{codes}}',
    staleWarning:
      '[L2 Warning] {{since}} tasks were completed since the last pattern/ADR record (threshold {{threshold}}). Reusable knowledge is not being recorded.',
    staleNoCandidates: '  No record candidates found in the last {{recent}} completed tasks.',
    staleCandidatesHeader: '  {{count}} record candidates in the last {{recent}} completed tasks:',
    staleCandidateItem: '    - {{code}} [{{kinds}}] {{title}}',
    staleCandidatesHint:
      '  -> Review them with acm task show <code> and propose recording to the user when they meet governance sections 3/4.',
    lookupPartialFailed:
      '[L2 Warning] Part of the knowledge lookup failed ({{sources}}): {{detail}}. The hints shown may be incomplete.',
    lookupFailed:
      '[L2 Warning] The knowledge lookup failed ({{sources}}): {{detail}}. Related knowledge and record candidates could not be checked.',
    healthUnknown:
      '  L2 Knowledge: unknown - could not read {{sources}} ({{detail}}). The stale check was skipped.',
    srcPatternSearch: 'pattern search',
    srcAdrSearch: 'ADR search',
    srcPatternList: 'pattern list',
    srcAdrList: 'ADR list',
    srcTaskList: 'task list',
    srcAssess: 'knowledge assessment',
  },

  mcp: {
    help: `
ACM Stdio MCP Server

Usage:
  npx agent-context-memory mcp [options]
  node .agents/acm/runtime/mcp-server.cjs [options]

Options:
  --print-config         Print ready-to-paste MCP client JSON configuration snippets
  --sync-plugin          Non-destructively sync Antigravity plugin or IDE MCP configs
  --ide=<list>           Target IDE(s): antigravity (default), vscode, cursor, claude, windsurf, all
  --scope=<scope>        Target config scope: project or global (IDE-dependent)
  --dedupe-global        Remove duplicate agent-context-memory entry from ~/.gemini/config/mcp_config.json (with backup)
  --dry-run              Preview sync changes without modifying files
  --json                 Print raw JSON output with --print-config or --sync-plugin
  --root=<dir>           Target workspace root directory (default: current directory)
  -l, --lang <en|ko>     Output language for CLI notices and validation messages
  -h, --help             Show this help message
`,
    printConfigHeader: '[ACM MCP] Ready-to-paste MCP client configuration snippets (workspace: {{rootDir}}):',
    printConfigNote: 'Tip: Merge either "mcpServers" entry into your MCP client config (Antigravity, Claude Code, Cursor, etc.). Diagnostics log to stderr; stdio speaks JSON-RPC 2.0.',
    syncHeader: '[ACM MCP Sync] Syncing IDE plugin/MCP configuration (v{{version}}):',
    syncItem: '  - {{ide}}: [{{status}}] {{files}}',
    syncDuplicateWarn: '    [Notice] Duplicate entry detected in {{path}}. Re-run with --dedupe-global to migrate cleanly (backup created).',
    syncDeduped: '    [Deduped] Removed duplicate entry from {{path}} (backup: {{backup}}).',
    syncParseError: '    [Warn] Could not parse {{file}} as JSON ({{error}}); left untouched.',
    syncInvalidIde: '[Error] Unsupported IDE target: "{{ide}}". Supported: {{supported}}',
  },

  viewer: {
    viewHelp: `
Usage: acm view [options]

Options:
  --tab=<tasks|patterns|adrs|archive>  Select viewer tab (default: tasks)
  --status=<all|active|ready|done|...> Filter task status (default: all)
  --scope=<project|global|all|all-projects>  Pattern/search scope (default: project)
  --global                             Shortcut for --scope=global
  --include-global                     Shortcut for --scope=all (project + ~/.acm/global/)
  --all-projects                       Shortcut for --scope=all_projects (+ ~/.acm/mirrors/*)
  --project=<idOrName>                 Filter cross-project search by projectId or name
  --search=<query>, -q <query>         Search records across store
  --id=<code|uid>                      Show detailed view for a single record
  --limit=<N>                          Maximum records to display (default: 50)
  -i, --interactive                    Run interactive terminal UI (TTY only)
  --read-only                          Disable write actions in interactive TUI
  --no-color                           Disable ANSI color output
  --json                               Output machine-readable JSON
`,
    uiHelp: `
Usage: acm ui [options]

Options:
  --port=<N>                           Loopback HTTP port (default: 43821, auto-fallback)
  --no-open                            Do not auto-open system browser
  --read-only                          Disable task edit and compact actions in UI
  --tab=<tasks|patterns|adrs|archive>  Initial active tab (default: tasks)
  -l, --lang <en|ko>                   Viewer UI language
`,
    invalidTab: '[Error] Invalid viewer tab: "{{tab}}". Expected tasks, patterns, adrs, or archive.',
    invalidStatus: '[Error] Invalid task status filter or value: "{{status}}".',
    invalidScope: '[Error] Invalid viewer scope: "{{scope}}". Expected project, global, all, or all_projects.',
    invalidPort: '[Error] Invalid port number: "{{port}}". Expected an integer between 0 and 65535.',
    doneTransitionBlocked: '[Error] Viewer cannot transition tasks directly to "done". Run an explicit Git commit (acm commit).',
    doneTaskImmutable: '[Error] Completed task {{code}} is immutable in the viewer.',
    readOnlyBlocked: '[Error] Viewer is running in read-only mode.',
    uninitializedWorkspaceBlocked:
      '[Error] Workspace is not initialized for ACM ({{rootDir}}). Run "npx -y agent-context-memory init" in a project folder before writing.',
    pluginWorkspaceBlocked:
      '[Error] IDE plugin or internal directory cannot be opened as an ACM workspace ({{rootDir}}).',
    deleteConfirmRequired: '[Error] Explicit confirmation (confirm: true) is required to delete task {{code}}.',
    completeConfirmRequired:
      '[Error] Explicit confirmation (confirm: true) is required to complete task {{code}} from the viewer.',
    archiveConfirmRequired:
      '[Error] Explicit confirmation (confirm: true) is required to archive task {{code}} from the viewer.',
    commitConfirmRequired:
      '[Error] Explicit confirmation (confirm: true) is required to commit from the viewer.',
    commitNonGitBlocked:
      '[Error] Commit is unavailable because this workspace is not a Git repository.',
    commitNotReady:
      '[Error] Task {{code}} is {{status}}; only [Ready] tasks can be committed.',
    commitApprovalSingleOnly:
      '[Error] Approval codes and task bundling work only when committing a single task. Commit the held tasks one at a time.',
    commitInProgress:
      '[Error] Another commit is already running in this workspace. Please retry shortly.',
    commitEmptyMessage: '[Error] Commit message must not be empty.',
    commitFailed: '[Error] Commit failed: {{detail}}',
    nonTtyFallback: '[Notice] Non-interactive terminal detected; showing static view output instead of TUI.',
    clackUnavailableFallback:
      '[Notice] @clack/prompts is unavailable in this environment; showing static view output instead of interactive TUI.',
    serverStarted: '[ACM UI] Local loopback viewer listening at {{url}}',
    serverReadOnlyNote: '         Mode: Read-Only (--read-only)',
    serverStopHint: '         Press Ctrl+C to stop the server.',
    serverClosed: '[ACM UI] Viewer server stopped.',
  },

  cloud: {
    help: `
Usage: acm cloud <subcommand> [options]

Subcommands:
  setup               Configure online sync provider (github-vault, google-drive, or local-folder)
  status              Show local vs. remote revision and online sync status
  list                List projects stored in the remote online vault/folder
  push                Merge remote updates and upload DB/MD memory, config, and optional custom settings
  pull                Download remote snapshot, create pre-pull backup, and merge/replace locally
  diff                Compare local vs. remote (records, shared config, custom files) without changing anything
  unlink              Disconnect online sync from the current project
  logout              Remove locally saved online credentials (~/.acm/credentials.json, --provider=<name> for one)
  branch <action>     (github-vault) Manage vault branches as profiles: list | create | switch | reset | delete
  profile <action>    (all providers) Manage this project's cloud profiles: list | create | clone | rename |
                      switch | reset | delete

Setup Options:
  --provider=<name>         Provider: github-vault, google-drive, or local-folder
  --repo=<owner/repo>       Private GitHub vault repo (default: <user>/acm-memory-vault)
  --branch=<name>           GitHub vault branch (default: main)
  --token=<pat>             GitHub token (saved only in ~/.acm/credentials.json, never in project)
  --no-create-repo          Do not auto-create the private GitHub repo if missing
  --folder=<path>           Local cloud sync folder path (OneDrive / Google Drive / iCloud / Dropbox)
  --client-id=<id>          (google-drive) Bring-your-own OAuth Desktop client ID (or ACM_GDRIVE_CLIENT_ID)
  --client-secret=<secret>  (google-drive) OAuth Desktop client secret (or ACM_GDRIVE_CLIENT_SECRET)
  --no-browser              (google-drive) Print the authorization URL instead of opening a browser
  --project-id=<id>         Override auto-derived project identifier
  --include-custom-config   Include project custom rules/skills/agents outside ACM defaults
  --no-custom-config        Do not include project custom rules/skills/agents (default)
  --scrub                   Enable outbound secret redaction (default on setup)
  --no-scrub                Disable outbound secret redaction (default: enabled)
  --non-interactive         Run without interactive prompts
  --dry-run                 Preview actions without remote/local writes
  --json                    Output machine-readable JSON

Push / Pull Options:
  --strategy=<merge|replace>  (pull) Merge (default) or replace local records
  --apply-root-rules          (pull) Allow overwriting Git-tracked root rule files (AGENTS.md, etc.)
  --no-backup                 (pull) Skip creating .acm-backup-cloud-*.zip before applying
  --force                     (push) Force overwrite remote without pulling remote changes first
  --prefer=<newer|local|remote>
                              (push/pull) Resolve differing records/config/files without prompting:
                              newer = latest edit wins for records, config/files follow the direction
                              (push=local, pull=remote) (default); local / remote = always that side
  --direction=<push|pull>     (diff) Comparison direction that sets the recommended side (default: push)

  In an interactive terminal, push/pull (merge) first show the differences between local and remote
  and let you pick: all local, all remote, item by item, or newer-wins. Recommended side: push=local,
  pull=remote. Records that exist on only one side are always merged automatically.
  With SQLite storage, records edited on both sides since the last sync are merged field by field.
  Fields changed differently on both sides use the latest edit, and the discarded value is reported as
  a conflict. Auto-merge is recommended when such records exist. local / remote apply to whole records.

Logout Options:
  --revoke                    (google-drive) Also revoke ACM's access in your Google account. This signs out
                              every machine that uses the same Google account (they must run setup again).
                              Without it, logout only removes this machine's saved token.

Branch (github-vault profile) Usage:
  Profile branch names are issued automatically: <projectId>--<6-char code> (e.g. my-app-1a2b3c4d--K7M29A).
  Omit the name for switch/delete to pick from a list in an interactive terminal.
  acm cloud branch [list]                 List the default/current branches and this project's profiles with
                                          each branch's slot (rev, updated, machine)
      --all                               Show every branch, including other projects' profiles
  acm cloud branch create                 Create a new profile (copies the current branch HEAD; name issued)
      --from=<branch>                     Copy from another branch instead of the current one
      --empty                             Start from an empty initial commit (no projects)
      --switch                            Switch to the new profile right after creating it
  acm cloud branch switch [name]          Switch like a profile: back up, then REPLACE local memory with the
                                          branch's slot (local data is kept when the slot does not exist yet)
      --create [--from=<b>|--empty]       Issue and create a new profile (no name), then switch to it
      --no-backup / --apply-root-rules / --skip-custom-config   Same as pull
  acm cloud branch reset [name]           Delete only this project's slot from the branch (history kept;
                                          default: current branch)
      --all                               Force-reset the whole branch to an empty initial commit
                                          (removes every project and the branch history)
  acm cloud branch delete [name]          Delete a branch (not the current or the repository default branch)
  -y, --yes                               Skip the confirmation prompt (required with --non-interactive / --json)
  --dry-run                               Preview without remote/local writes

Profile Usage (github-vault, google-drive, local-folder):
  Profiles keep separate copies of this project's memory on the same provider. IDs are issued
  automatically (6-char code); "default" is the original slot. push / pull always use the current profile.
  acm cloud profile [list]                List this project's profiles (id, name, rev, current/default)
  acm cloud profile create [--name=<n>]   Create an empty profile
      --from=<id>                         Copy another profile instead (same as clone)
  acm cloud profile clone <id> [--name=]  Create a profile from a copy of <id>
  acm cloud profile rename <id> --name=<n>  Change the display name (not for default)
  acm cloud profile switch [id]           Back up, then REPLACE local memory with the profile's data
                                          (kept when the profile is empty). Unlike merge pull, nothing is
                                          merged: local changes not pushed to the current profile stay
                                          only in the backup.
      --skip-custom-config                Do not apply the profile's custom config files
  acm cloud profile reset [id]            Empty the profile's remote data (default: current profile;
                                          local memory is not changed)
  acm cloud profile delete [id]           Delete a profile (not the default or current profile)
  -y, --yes                               Skip the confirmation prompt (required with --non-interactive / --json)
  --dry-run                               Preview without remote/local writes
`,
    notConfigured: '[Error] Online sync is not configured for this project. Run `acm cloud setup` first.',
    providerRequired: '[Error] Online sync provider is required (--provider=github-vault|google-drive|local-folder).',
    unsupportedProvider: '[Error] Unsupported online provider: "{{provider}}". Supported: {{supported}}',
    invalidProjectId: '[Error] Invalid projectId: "{{projectId}}". Use lowercase letters, digits, ".", "_", or "-".',
    invalidStrategy: '[Error] Invalid pull strategy: "{{strategy}}". Expected "merge" or "replace".',
    githubTokenMissing:
      '[Error] GitHub authentication token not found. Set ACM_GITHUB_TOKEN, log in with `gh auth login`, or pass --token=<pat>.',
    folderMissing: '[Error] Local cloud sync folder path is required (--folder=<path>).',
    githubPrivateRepoHint: 'Creates/uses a dedicated PRIVATE repository on your GitHub account (free, multi-PC)',
    localFolderHint: 'Uses your local OneDrive / Google Drive app / iCloud / Dropbox sync folder (no API token needed)',
    githubPrivateNotice:
      '[Notice] github-vault stores project memory in a strictly PRIVATE repository on your GitHub account. Public repositories are blocked.',
    githubPromptToken: 'Enter GitHub Personal Access Token (PAT with repo scope):',
    githubPromptRepo: 'Enter private vault repository ([owner/]repo):',
    githubPromptCreateRepo:
      'Private repository "{{repo}}" does not exist yet. Create a new PRIVATE repository on GitHub now?',
    githubRepoNotFoundHint:
      '[Hint] Re-run without --no-create-repo or create the private repository manually first.',
    githubRepoPublicError:
      '[Error] Target repository "{{repo}}" is PUBLIC. ACM blocks public vault repositories to prevent leaking sensitive project context.',
    githubRepoCreatePermError:
      '[Error] Insufficient GitHub token permissions to create private repository "{{repo}}". Ensure Classic "repo" scope or Fine-grained "Administration: Read & Write".',
    githubPrivateRepoCreated: '[Cloud] Created new PRIVATE GitHub vault repository: {{repo}} ({{url}})',
    githubPrivateRepoWouldCreate: '[Dry-Run] Would create new PRIVATE GitHub vault repository: {{repo}} ({{url}})',
    githubPrivateRepoLinked: '[Cloud] Linked existing PRIVATE GitHub vault repository: {{repo}} ({{url}})',
    localFolderLinked: '[Cloud] Linked local cloud sync folder: {{folder}}',
    setupCancelled: '[Cloud] Setup cancelled.',
    promptProvider: 'Select online sync provider:',
    promptFolder: 'Enter local cloud sync folder path (e.g. OneDrive/Google Drive folder):',
    promptProjectSlot: 'Existing remote projects found. Select a slot to link:',
    promptProjectSlotNew: 'Create / use new project slot: {{projectId}}',
    promptProjectId: 'Project identifier (projectId):',
    promptIncludeCustomConfig:
      'Include project-specific custom agent rules/skills/agents (.agents/rules/*, etc.) in cloud sync?',
    promptAutoScrub: 'Enable automatic Secret Scrubber redaction before cloud upload? (recommended)',
    setupDone: '[Cloud] Setup complete: provider={{provider}} projectId={{projectId}} customConfig={{includeCustomConfig}}',
    statusHeader: '[Cloud Status] provider={{provider}} projectId={{projectId}} state={{syncState}}',
    listEmpty: '[Cloud] No projects found in remote storage.',
    listHeader: '[Cloud] Remote projects ({{count}}):',
    pushDone: '[Cloud Push] projectId={{projectId}} rev={{revision}} pushed={{pushed}} mergedFromRemote={{pulled}} conflicts={{conflicts}} redacted={{redacted}}',
    pushDryRun: '[Cloud Push Dry-Run] projectId={{projectId}} nextRev={{revision}} wouldPush={{pushed}} wouldMerge={{pulled}} redacted={{redacted}}',
    pullEmpty: '[Cloud Pull] No remote snapshot found for projectId={{projectId}}.',
    pullDone: '[Cloud Pull] projectId={{projectId}} rev={{revision}} strategy={{strategy}} pulled={{pulled}} conflicts={{conflicts}} backup={{backup}}',
    pullDryRun: '[Cloud Pull Dry-Run] projectId={{projectId}} rev={{revision}} strategy={{strategy}} wouldPull={{pulled}} conflicts={{conflicts}}',
    pullSkippedRootRules: '[Notice] Skipped overwriting Git-tracked root rule file(s): {{files}} (pass --apply-root-rules to force)',
    unlinkDone: '[Cloud] Unlinked online sync from project (projectId={{projectId}}).',
    logoutDone: '[Cloud] Cleared saved online credentials (provider={{provider}}).',
    gdriveRevokeHint:
      '[Notice] ACM still has access to your Google account. To revoke it (this signs out every machine using this account), run `acm cloud logout --provider=google-drive --revoke` or remove ACM at https://myaccount.google.com/permissions.',
    gdriveRevoked:
      "[Cloud] Revoked ACM's Google Drive access for this Google account. Other machines using this account must run `acm cloud setup --provider=google-drive` again.",
    gdriveRevokeAlready: '[Cloud] Google access was already revoked or expired. Nothing to revoke.',
    gdriveRevokeSkipped: '[Notice] Google Drive is not authorized on this machine. Nothing to revoke.',
    gdriveRevokeFailed:
      '[Warning] Could not revoke Google access ({{error}}). Local credentials were still removed. To revoke it manually, remove ACM at https://myaccount.google.com/permissions.',
    revokeUnsupported: '[Error] --revoke applies only to google-drive (provider={{provider}}). Nothing was removed.',
    gdriveHint: 'Stores memory in the hidden app data folder of your Google Drive (browser sign-in, drive.appdata scope only)',
    gdriveNotice:
      '[Notice] google-drive stores project memory only in the hidden ACM app data folder of your Google Drive (scope: drive.appdata). ACM cannot see your other Drive files.',
    gdriveOpeningBrowser: '[Cloud] Opening your browser for Google sign-in...',
    gdriveOpenManually:
      '[Cloud] Open the following URL in a browser on THIS machine to authorize ACM (over SSH, forward the 127.0.0.1 callback port):',
    gdriveBrowserFailed: '[Cloud] Could not open a browser automatically. Open the following URL manually:',
    gdriveWaiting: '[Cloud] Waiting for Google authorization (times out in 5 minutes)...',
    gdriveLinked: '[Cloud] Linked Google Drive app data folder (account: {{account}})',
    gdriveWouldAuthorize: '[Dry-Run] Would open a browser to authorize Google Drive (drive.appdata scope).',
    gdriveAuthRequired:
      '[Error] Google Drive is not authorized on this machine. Run `acm cloud setup --provider=google-drive`.',
    gdriveReauthRequired:
      '[Error] Google Drive authorization expired or was revoked (invalid_grant). Run `acm cloud setup --provider=google-drive` again.',
    gdriveClientMissing:
      '[Error] Google OAuth client ID is not configured. Set ACM_GDRIVE_CLIENT_ID / ACM_GDRIVE_CLIENT_SECRET or pass --client-id / --client-secret.',
    gdriveAuthTimeout: '[Error] Google authorization timed out (5 minutes). Re-run setup and complete sign-in in the browser.',
    branchUnsupported: '[Error] Branch profiles are available only for github-vault (current provider: {{provider}}). Use `acm cloud profile` to manage profiles on any provider.',
    branchNameRequired: '[Error] Specify the target branch. Check names with `acm cloud branch list`, or run without a name in an interactive terminal to pick from the list.',
    branchNameAutoOnly: '[Error] Profile branch names are issued automatically and cannot be specified: "{{branch}}". Run `acm cloud branch create` (or `switch --create`) without a name.',
    branchNameIssueFailed: '[Error] Could not issue a new profile name for project "{{projectId}}" (repeated name collisions). Try again shortly.',
    branchPickPrompt: 'Pick the target vault branch',
    branchNewProfileLabel: 'a new profile (name issued automatically)',
    branchPickNone: '[Cloud] There is no vault branch to pick.',
    branchListHidden: '  ({{hidden}} other-project branches hidden; use --all to show every branch)',
    branchInvalidName: '[Error] Invalid branch name: "{{branch}}". Use letters, digits, ".", "_", "-" only (must start with a letter or digit, no "/").',
    branchNotFound: '[Error] Vault branch "{{branch}}" does not exist in {{repo}}. Create a new profile with `acm cloud branch create` (no name).',
    branchExists: '[Error] Vault branch "{{branch}}" already exists.',
    branchIsDefault: '[Error] "{{branch}}" is the repository default branch and cannot be deleted.',
    branchDeleteCurrent: '[Error] "{{branch}}" is the branch this workspace currently uses. Switch to another branch first.',
    branchListEmpty: '[Cloud] No branches found in the vault repository.',
    branchListHeader: '[Cloud] Vault branches in {{repo}} ({{count}}, project={{projectId}}):',
    branchListNoSlot: 'no slot',
    branchCreated: '[Cloud] Created vault branch "{{branch}}" ({{source}}).',
    branchCreateDryRun: '[Dry-Run] Would create vault branch "{{branch}}" ({{source}}).',
    branchSourceEmpty: 'empty',
    branchSourceFrom: 'from {{from}}',
    branchAlreadyCurrent: '[Cloud] Already using vault branch "{{branch}}".',
    branchSwitchedReplaced: '[Cloud] Switched to vault branch "{{branch}}" (from {{previous}}): local memory replaced with rev {{revision}} ({{pulled}} records, backup={{backup}}).',
    branchSwitchedKept: '[Cloud] Switched to vault branch "{{branch}}" (from {{previous}}): no slot for this project yet, local memory kept. Run `acm cloud push` to upload it.',
    branchSwitchDryRun: '[Dry-Run] Would switch to vault branch "{{branch}}" (from {{previous}}): {{effect}}',
    branchSwitchDryRunReplace: 'local memory would be replaced with rev {{revision}} ({{pulled}} records).',
    branchSwitchDryRunKeep: 'no slot for this project, local memory would be kept.',
    branchResetProjectDone: '[Cloud] Removed project slot "{{projectId}}" from vault branch "{{branch}}" ({{files}} files).',
    branchResetProjectNoop: '[Cloud] Vault branch "{{branch}}" has no slot for project "{{projectId}}". Nothing to reset.',
    branchResetAllDone: '[Cloud] Reset vault branch "{{branch}}" to an empty initial commit (removed projects: {{projects}}).',
    branchResetDryRun: '[Dry-Run] Would reset vault branch "{{branch}}" (scope={{scope}}, files={{files}}, projects={{projects}}).',
    branchResetLocalHint: '[Info] Local memory was not changed. Run `acm cloud push` to upload it again.',
    branchDeleted: '[Cloud] Deleted vault branch "{{branch}}".',
    branchDeleteDryRun: '[Dry-Run] Would delete vault branch "{{branch}}".',
    branchConfirmSwitch: 'Switch to vault branch "{{branch}}"? If the branch has this project\'s slot, local memory will be REPLACED with it (a pre-pull backup is created unless --no-backup).',
    branchConfirmResetProject: 'Delete project slot "{{projectId}}" from vault branch "{{branch}}"? (Local memory is not changed.)',
    branchConfirmResetAll: 'Force-reset the WHOLE vault branch "{{branch}}" to empty? Every project and the branch history will be removed.',
    branchConfirmDelete: 'Delete vault branch "{{branch}}"? Its history will be removed from GitHub.',
    branchConfirmRequired: '[Error] This branch operation changes data. Re-run with --yes (-y) to confirm, or --dry-run to preview.',
    branchCancelled: '[Cloud] Branch operation cancelled.',
    branchUnknownAction: '[Error] Unknown branch action: "{{action}}". Use list, create, switch, reset, or delete.',
    profileListHeader: '[Cloud] {{provider}} profiles for project {{projectId}} ({{count}}):',
    profileCreated: '[Cloud] Created empty profile {{id}} ("{{name}}").',
    profileCloned: '[Cloud] Created profile {{id}} ("{{name}}") as a copy of {{from}}.',
    profileSwitchHint: '  Switch with `acm cloud profile switch {{id}}`.',
    profileRenamed: '[Cloud] Renamed profile {{id}} to "{{name}}".',
    profileSwitchDryRun: '[Dry-Run] Would switch to profile {{id}} (backup first, then replace local memory with its data).',
    profileAlreadyCurrent: '[Cloud] Profile {{id}} is already current.',
    profileSwitchedReplaced: '[Cloud] Switched to profile {{id}}. Local memory was replaced with its data (backup={{backup}}).',
    profileSwitchedKept: '[Cloud] Switched to profile {{id}}. It has no data yet, so local memory was kept (backup={{backup}}). Run `acm cloud push` to upload.',
    profileReset: '[Cloud] Emptied the remote data of profile {{id}}. Local memory was not changed.',
    profileDeleted: '[Cloud] Deleted profile {{id}}.',
    profileConfirmSwitch: 'Switch to profile "{{id}}"? A backup is created, then local memory is REPLACED with that profile\'s data. Unlike merge pull nothing is merged: local changes you have not pushed to the current profile stay only in the backup.',
    profileConfirmReset: 'Empty the remote data of profile "{{id}}"? Its revisions are removed. Local memory is not changed.',
    profileConfirmDelete: 'Delete profile "{{id}}" and its remote data?',
    profileConfirmRequired: '[Error] This profile operation changes data. Re-run with --yes (-y) to confirm, or --dry-run to preview.',
    profileCancelled: '[Cloud] Profile operation cancelled.',
    profileIdRequired: '[Error] Specify a profile ID. Check IDs with `acm cloud profile list`, or run without an ID in an interactive terminal to pick one.',
    profileNameRequired: '[Error] Specify the new display name with --name=<name>.',
    profilePickPrompt: 'Pick a profile',
    profilePickNone: '[Cloud] There is no profile to pick.',
    profileUnknownAction: '[Error] Unknown profile action: "{{action}}". Use list, create, clone, rename, switch, reset, or delete.',
    profileErrNotFound: '[Error] This project has no such profile. Check IDs with `acm cloud profile list`.',
    profileErrProtected: '[Error] The default and current profiles cannot be deleted, and the default profile cannot be renamed.',
    profileErrAutoId: '[Error] Profile IDs are issued automatically. Use --name=<name> for a display name.',
    profileErrInvalidId: '[Error] Invalid profile ID.',
    profileErrInvalidName: '[Error] Use a display name of 1-100 characters without control characters.',
    profileErrIdFailed: '[Error] Could not issue a new profile ID. Try again.',
    profileErrStale: '[Error] The profiles changed in the meantime. Refresh the list and try again.',
    profileErrSharedBranch: '[Error] This branch holds other data, so it cannot be deleted. Reset it instead.',
    profileErrReadFailed: '[Error] Could not read the profile list from the remote.',
    profileErrForked: '[Error] The remote has unmerged concurrent changes. Run `acm cloud push` first to merge them, then try again.',
    profileErrOutcomeUnknown: '[Error] Could not confirm whether the remote change was applied. Local sync state was kept. Refresh the list and check before retrying.',
    remoteReset: '[Error] The remote was reset or deleted after this push started, so it was not saved or retried automatically. Check the remote, then run push again if you still want to save.',
    lockBusy: '[Error] Another task is using the sync folder. If no ACM task is running and its process has ended, delete {{path}} and try again.',
    profileErrBackupFailed: '[Error] Could not create the backup before switching. Nothing was changed.',
    profileErrRecoveryFailed: '[Error] Switching failed and local files could not be restored. Restore from the backup: {{backup}}',
    invalidDirection: '[Error] Invalid diff direction: "{{direction}}". Use push or pull.',
    diffHeader: '[Cloud Diff] {{direction}}: {{flow}} (remote rev {{remoteRevision}}, updated {{remoteUpdatedAt}}, machine {{remoteMachine}})',
    diffHeaderShort: '[Cloud Diff] {{direction}}: {{flow}} (remote rev {{remoteRevision}})',
    diffFlowPush: 'local -> remote',
    diffFlowPull: 'remote -> local',
    diffNoRemote: '[Cloud Diff] The remote has no slot for this project yet. Push uploads local content as-is.',
    diffNone: '[Cloud Diff] Local and remote content are identical.',
    diffRecordsSummary: '  Records: {{conflicts}} differ / {{localOnly}} local-only / {{remoteOnly}} remote-only / {{identical}} identical (one-sided records are merged automatically)',
    diffRecordLine: '  - [{{kind}}] {{code}} "{{title}}" | local {{localTime}} | remote {{remoteTime}} | newer: {{newer}}',
    diffNewerSame: 'same time',
    diffSideLocal: 'Local',
    diffSideRemote: 'Remote',
    diffSideAuto: 'Auto-merge',
    diffFieldConflict: 'changed on both sides',
    diffAutoMerge: '      auto-merge: the two sides changed different fields',
    diffAutoMergeOverlap: '      auto-merge: overlapping field(s) ({{fields}}) use the latest edit',
    fieldConflictHeader: '[Cloud Conflicts] {{count}} field(s) were changed differently on both sides (latest edit wins):',
    fieldConflictLine: '  - [{{kind}}] {{code}} "{{title}}" | {{field}} | used: {{kept}}',
    fieldConflictKept: '      used:      {{value}}',
    fieldConflictDiscarded: '      discarded: {{value}}',
    diffConfigHeader: '  Shared config differences ({{count}}):',
    diffFilesSummary: '  Custom config files: {{changed}} changed / {{localOnly}} local-only / {{remoteOnly}} remote-only',
    diffFileLine: '  - {{path}} (local {{localSize}} / remote {{remoteSize}}, local-only lines {{localLines}} / remote-only lines {{remoteLines}})',
    diffFileBinary: '  - {{path}} (binary, local {{localSize}} / remote {{remoteSize}})',
    diffFileLocalOnly: '  - {{path}} (local only: {{effect}})',
    diffEffectUpload: 'uploaded',
    diffEffectKeepLocal: 'kept locally',
    diffFileRemoteOnlyPush: '  - {{path}} (remote only: choose Local to remove it from the remote, Remote to keep it)',
    diffFileRemoteOnlyPull: '  - {{path}} (remote only: added locally)',
    diffMore: '      ... {{count}} more line(s)',
    diffPromptBulk: 'How should the {{count}} differing item(s) be resolved? ({{direction}} recommends {{recommended}})',
    diffBulkLocal: 'Use the local version for all',
    diffBulkRemote: 'Use the remote version for all',
    diffBulkEach: 'Choose item by item',
    diffBulkNewer: 'Newer wins (records by edit time; config/files: push=local, pull=remote)',
    diffBulkAuto: 'Auto-merge (keep fields changed on one side, latest edit for overlapping fields; config/files: push=local, pull=remote)',
    diffBulkCancel: 'Cancel',
    diffRecommendedHint: 'recommended',
    diffPromptItem: '[{{index}}/{{total}}] {{label}}: which version should be used?',
    diffCancelled: '[Cloud] Cancelled. Nothing was changed.',
    pushChoicesSummary: '[Cloud Choices] records resolved by choice={{records}}, remote config adopted={{config}}, remote files adopted/kept={{files}}',
    pullChoicesSummary: '[Cloud Choices] records resolved by choice={{records}}, config kept local={{config}}, files kept local={{files}}',
  },
};
