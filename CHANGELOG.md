# Changelog

All notable changes to Agent Context Memory are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows [Semantic Versioning](https://semver.org/).

Korean version: [CHANGELOG.ko.md](CHANGELOG.ko.md)

## [Unreleased]

## [0.9.1] - 2026-12-30

### Fixed

- `acm init` no longer says that Git is not installed when Git is installed but the folder is not a Git repository. It now says that the folder is not a repository and suggests `git init`.
- When Git is installed but the environment does not allow running it, such as an agent sandbox, `acm init` and `acm check-git` no longer tell you to install Git. They now say that running Git was denied and suggest running `acm init` again outside the sandbox.

## [0.9.0] - 2026-12-30

Run `acm update` in existing projects to apply the new governance rules and session hooks.

### Breaking changes

- **Completing a task without a commit needs approval**: `acm task complete` and MCP `acm_task_complete` now require `--approved` and `--reason="..."` (MCP `approved: true` and `reason`). For a parent task whose subtasks are all done, `--approved` is enough. Completing with `--sha` requires a `ready` task with Purpose, Results, and Targets, and a commit that exists in the repository.
- **`done` cannot be set with a regular update**: `acm task add`, `acm task update --status=done`, and MCP `acm_task_upsert` reject it. Use `acm commit` or `acm task complete`.
- **A parent task with unfinished subtasks cannot be committed or completed**: finish the subtasks first, or detach them with `--parent=none`. `acm commit --all` commits subtasks in the same batch before their parent.
- **`acm commit` commits only files that belong to a `ready` task**: changed files that are not linked to a task can no longer be committed by their group number. Add them to a task's Targets, or commit them with Git.
- **MCP `acm_search` returns summaries by default**: pass `detail: "full"` for complete records. `tokenBudget` and the CLI `--budget` now limit the whole response, and results that do not fit are counted. CLI `--json` output still returns complete records unless you add `--detail=summary`.
- **`acm commit --json` now commits**: without a target it commits every `ready` task, like `acm commit`. Before, it ignored the option and only printed the status. It prints one JSON result for commits, previews, and errors, and rejects arguments it does not know. To preview, use `acm commit --dry-run --json`.

### Added

- **Agent sessions linked to tasks** (SQLite): `acm init` and `acm update` add session hooks for the agents they detect among Claude Code, Codex, Gemini CLI, and VS Code Chat. When an agent switches a task to `in_progress`, its session is linked to that task. Task cards show the latest agent and activity, and **Linked sessions** in the task details lets you resume a session. In VS Code, **Open session** opens the existing Claude Code or Codex conversation through its extension, even when the CLI is not on PATH. Sessions started from the VS Code viewer are linked through a one-time token in the prompt. Session data stays on this computer and is never synced.
- **Session file history** (SQLite): task details list the files each linked session created, edited, or deleted, marked as confirmed or estimated, and suggest Targets. File contents are not stored.
- **Install or remove only the session hooks** (`acm hook install`, `acm hook uninstall`): rule files and templates are not touched. Supports `--agent`, `--dry-run`, and `--json`, and leaves entries you edited unchanged. For Codex, which skips hooks you have not approved without notice, `acm init`, `acm update`, and `acm hook install` show the approval status and how to approve them.
- **One commit per task for shared files** (SQLite): when several tasks changed the same file, `acm commit` uses the session file history to commit only the changes of each task and leaves the rest in the working tree. A path that several unfinished tasks target is no longer committed whole with one of them. When changes cannot be separated safely, the commit is held and shows each change's line, content, recorded task, and reason.
  - Commit held changes after review with the displayed `--approve=<code>`, or bundle two overlapping tasks into one commit with `--with=TSK-Y`.
  - If the other task is still in progress, `--with=TSK-Y` registers the finished task to go into that task's commit. `--with=none` cancels it.
  - The viewer's commit window supports the same steps.
- **Handoff checkpoints and continuing with another agent** (SQLite): agents can save requirements, decisions, failures, remaining work, and next steps per task with `acm task checkpoint` or MCP `acm_task_checkpoint`. `acm task handoff` and **Continue with another agent** in the viewer turn the latest checkpoint into a prompt and warn when the branch, commit, or files have changed since.
- **Read and search linked conversations** (`acm task transcript`, MCP `acm_task_transcript`, viewer): reads the agent's local conversation file on request, page by page, with known credentials masked. If the file is gone, it falls back to an archived copy or the latest checkpoint.
- **Session storage and sharing** (`acm archive`, MCP `acm_session_archive`, viewer): keep compressed local copies within a size and retention limit. Raw conversations are not collected unless you choose the `full` mode or select transcripts in `custom`. You can also prepare a sanitized summary to share; nothing is sent externally.
- **Related records**: tasks, patterns, and ADRs that refer to each other are linked in both directions. The viewer lets you follow the links and return to where you started. `acm task show` and the switch to `in_progress` list up to five of them.
- **Subtask order**: change it with `acm task reorder`, MCP `acm_task_reorder`, or by dragging in the viewer.
- **Move done tasks to the archive one by one** from the viewer (SQLite), without waiting for the retention period. Tasks awaiting push are not moved.
- **More agents in the VS Code viewer**: start a task in Codex, Codex CLI, or Gemini CLI in addition to Claude Code and VS Code Chat. One run button starts the agent used last, and the arrow menu next to it lists the others. On local Windows, Codex opens in its sidebar with the prompt filled in. In CLI terminals, the prompt is filled once when the empty input is ready; if that cannot be confirmed within 30 seconds, or on VS Code before 1.93, use the **Fill prompt** button. You always send the prompt yourself.
- **Cloud Sync in every viewer**: connect or sign out of a provider, check the status and remote projects, preview a Push or merge Pull, choose how to resolve conflicts, and confirm before syncing.
- **Cloud profiles on every provider** (`acm cloud profile`): keep separate copies of this project's memory on github-vault, google-drive, or local-folder. List, create (empty or copied with `--from`), clone, rename, switch, reset, and delete profiles from the CLI, MCP (`profile_*` actions), or the viewer. `push` and `pull` always use the current profile. Switching backs up local files and then **replaces** local memory with the target profile, so changes you have not pushed stay only in the backup. On github-vault, profiles share state with `acm cloud branch`.
- **`acm cloud logout --provider=google-drive --revoke`**: also revokes ACM's access in your Google account. Every PC that uses the same Google account must then run setup again. If the request fails, the local token is still removed and a warning explains how to revoke access manually.
- **Commit type and scope**: add `--type=fix` or `--scope=scripts` to `acm commit --commit=TSK-X` to set them instead of having ACM infer them.
- **Pattern and ADR usage**: `acm stats` and the viewer show how often patterns and ADRs appeared in search results, were suggested, and were opened. This replaces the viewer's "Views" value, which was always 0. `acm stats` also lists patterns not opened or edited for `retention.stalePatternDays` days. Counts are kept per computer and never synced.
- **Viewer list "Show more"** and **ACM settings**: lists show the first `viewer.listInitialSize` records and add `viewer.listPageSize` per click (both 100 by default). **More → ACM settings** gathers auto-refresh, view, sort, theme, and list sizes in one panel.

### Changed

- **Search finds words with Korean particles**: searching `로그인` also finds `로그인을`, and searching `DB` also finds `DB를`. Exact matches are listed first, and other English words such as `dbx` are not included.
- **Cloud merge keeps edits to different fields** (SQLite): when two PCs edited the same record, fields changed on only one side are all kept. If both sides changed the same field, the latest edit is used and the discarded value is reported.
- **Secret Scrubber covers more formats**: JWTs, npm, Stripe, GitLab, and Google OAuth secrets, AWS secret keys, assignments such as `NPM_TOKEN=...`, and quoted JSON keys. References such as `${VAR}` are kept.
- **Agents ask about completion and commit together**: the governance rules have the agent ask both in one question. Agreeing to the commit commits only that task, and an unclear answer never triggers a commit. The rules also ask for more specific plans and no longer prescribe plan or report file names.
- **Cleanup suggestions are more accurate**: only identical titles are compared with completed work, so mentioning a task code or having a similar title no longer counts. Inactive tasks are suggested after 14 days (`in_progress`) or 30 days (`todo`, `paused`). You can dismiss the viewer banner without changing the tasks.
- **Viewer lists and search include every record**: lists used to stop at 200 records, viewer search at 50, archive search at the 1,000 most recent archived records, and offline HTML snapshots at 1,000 per tab. Default limits for `acm_search` and `acm view` are unchanged.
- **Viewer details**: the header adapts to narrow panes, previous and next follow the list order, patterns and ADRs show their creation time, and opening the VS Code editor tab keeps the current screen.
- **Batch commits report failures clearly**: `acm commit --all` checks every task before the first commit. If one fails midway, it restores that task's staging and lists the committed, failed, and remaining tasks. Switching to `ready` warns when no Target matches a Git change.
- **Default Google OAuth client in the npm package**: `acm cloud setup --provider=google-drive` works without creating your own Google Cloud client. An explicit client (`--client-id` or `ACM_GDRIVE_CLIENT_ID`) still takes precedence. Installs from the Git `dist` branch still need your own client.

### Fixed

- `acm commit --commit=TSK-X` and `acm commit --all` no longer ignore `--dry-run` and commit for real. They now show the tasks, files, commit messages, and hold reasons, and change nothing. The exit code matches the real run. Git commit hooks are not run in a preview.
- `acm commit` no longer ends successfully when the commit was created but the task could not be recorded as done. It exits with code 1 and prints the recovery command, and `--all` stops at that point. `acm status`, MCP `acm_status`, and the viewer also report it.
- Records are no longer lost to `database is locked` or `duplicate column name` errors when several processes open the same SQLite store at once.
- `acm commit` no longer picks the wrong commit type because of letters in the task code, such as `CD` in `TSK-CDFZ14`.
- The conflict marker check no longer blocks commits because of whitespace problems or ordinary text that looks like a marker.
- Tasks completed with `acm task complete --sha`, MCP, or the viewer are now shown as `Committed` until the commit is pushed, like tasks committed with `acm commit`.
- In agent sandboxes such as Codex `workspace-write`, `acm` commands that failed with only `unable to open database file` now explain the cause and what to do. When a sandbox denies running Git, `acm commit`, `status`, `pull`, `resolve`, and `audit` say so and exit with code 1 instead of treating the folder as non-Git.
- `acm status` no longer tells SQLite projects to register changes in `task.md`, and it suggests `acm commit` instead of a script that may not exist.
- `acm audit-push` no longer reports "already up to date" when there is no remote branch to compare with.
- Markdown storage keeps the order of tasks in `task.md` after reloading, so lists and batch commits no longer change order between runs.
- `acm help` now lists `google-drive` among the cloud providers.

## [0.8.0] - 2026-12-18

### Added

- **Google Drive cloud provider** (`acm cloud setup --provider=google-drive`): syncs memory and config through the hidden `appDataFolder` of your Google Drive. It signs in through the browser (OAuth PKCE) and requests only the `drive.appdata` scope, so ACM cannot see your other Drive files. Bring your own OAuth Desktop client with `ACM_GDRIVE_CLIENT_ID` / `ACM_GDRIVE_CLIENT_SECRET` or `--client-id` / `--client-secret`; `--no-browser` prints the sign-in URL instead of opening a browser. Setup, including `--dry-run`, stops with `GDRIVE_CLIENT_MISSING` when no client is configured. The refresh token is stored only in `~/.acm/credentials.json`. See the README for client setup, and publish the OAuth app to production: in testing mode Google expires sign-in after 7 days.
- MCP `acm_cloud_sync` and the cloud sync rule added to agent rule files now list `google-drive` alongside `github-vault` and `local-folder`.
- **Committed (awaiting push) state**: in a repository with a remote, tasks committed with `acm commit` are shown as `Committed` and become `Done` on the next `acm status`, MCP `acm_status`, or viewer refresh after the commit reaches a remote-tracking branch. The viewer links a commit SHA only after the push is confirmed. A SHA changed by rebase or amend is found by the `[TSK-XXXXXX]` tag in the commit subject and updated. Adds a `Committed` viewer filter, `acm task list --status=unpushed`, and `acm task pushed <code>`. The stored status stays `done`, so older versions remain compatible.
- **VS Code extension: new task from the view title**: a `+` icon (`ACM: New ACM Task`) is added at the front of the sidebar view title. It opens the new task dialog where Claude Code opens: `claudeCode.preferredLocation` `sidebar` uses the sidebar and `panel` uses the editor tab (opened if needed). Without Claude Code or that setting, it uses the editor tab when that tab is open, otherwise the sidebar. The icon is hidden in untrusted workspaces. The sidebar no longer shows its own new task button, and other viewer surfaces show it as an icon in narrow layouts.
- **VS Code extension: run a task in a new agent session**: the task detail pane adds a button that opens a new **Claude Code** session (in the Claude Code sidebar when `claudeCode.preferredLocation` is `sidebar`, otherwise in an editor tab through its `<uriScheme>://anthropic.claude-code/open` link) and, in VS Code itself, a new **VS Code Chat** (GitHub Copilot Chat agent mode) session, with the run prompt filled in. The prompt is not sent automatically, so you review it and send it yourself. The Claude Code button is disabled when the extension is not installed, VS Code Chat is shown only in VS Code with AI features enabled, untrusted workspaces cannot use either, and if a session fails to open the prompt is copied to the clipboard instead. The chosen path, the `claudeCode.preferredLocation` value, and why a fallback was used are written to the **ACM Memory** output channel (the prompt text is not logged).
- **Cloud diff and selective merge**: `acm cloud diff` shows how local and remote differ in memory records, shared config keys, and custom config files. In an interactive terminal, `acm cloud push` and `acm cloud pull` (merge) first show the differences and let you keep everything local, everything remote, the newer edit, or choose item by item; push recommends local and pull recommends remote. Records that exist on only one side are always merged. Without a terminal, `--prefer=<newer|local|remote>` decides (default `newer`: records by latest edit, config and files push=local / pull=remote), and `--dry-run` prints the differences. MCP `acm_cloud_sync` adds a `diff` action and `prefer` / per-item `choices` for push and pull.
- **github-vault branch profiles** (`acm cloud branch`): keep several profiles as branches of the vault repository. `create` copies the current branch (or starts `--empty`) under an automatically issued, unique name `<projectId>--<6-char code>`; names are never typed. `switch` backs up and then replaces local memory with the branch's slot (local data is kept when the slot does not exist yet), `reset` removes only this project's slot or, with `--all`, resets the whole branch to an empty initial commit, and `delete` removes any branch except the current and default ones. `list` shows the default and current branches and this project's profiles (`--all` for every branch), and `switch` / `delete` without a name let you pick from a list. Data-changing actions ask for confirmation and need `--yes` when non-interactive. MCP `acm_cloud_sync` adds `branch_list`, `branch_create`, `branch_switch`, `branch_reset`, and `branch_delete`; the data-changing ones require `confirm: true`.
- **Viewer sort order**: task and pattern lists can be sorted by last change or creation time, and each card shows that time. Search results keep their relevance order.
- **Commit links in the viewer**: the commit SHA in task details opens the commit page on GitHub, GitLab, or Bitbucket, based on the current branch's upstream remote or `origin`; other hosts show the SHA as text. `acm commit` now stores the full SHA.
- **ACM token overhead measurement** (`acm stats --tokens`): reads Claude Code session logs (`~/.claude/projects/<encoded cwd>/*.jsonl`) and reports what share of each session's weighted token cost goes to ACM, by category (fixed instructions, governance reads, task CLI, `commit`, other ACM CLI, MCP), by command, by session length, and by session. Context growth between API calls is split by character share and charged for its cache write and every cache re-read until the next compaction; default weights are input 1, cache write 2, cache read 0.1, output 5 (`--weights`). `--since` / `--until` / `--last` / `--session` select sessions for before-and-after comparisons, and `--json` prints every session. It only reads logs, so it also works where ACM is not installed.
- **Pattern and ADR capture and reuse prompts**: when a task switches to `in_progress` (`acm task add/update`, MCP `acm_task_upsert`), ACM searches patterns and ADRs with the task title keywords and prints up to 3 related records. When a task switches to `ready` and after `acm commit`, it reads the task's Purpose, Results, and Targets and flags pattern candidates (root cause, recurrence, reusable solution) and ADR candidates (configuration, architecture, storage structure, schema, dependency, or public interface changes) with the signals it found; changed paths or a broad change alone never make an ADR candidate, and tasks already linked through `acm pattern add --tag=TSK-X` or `acm adr add --task=TSK-X` are not flagged again. JSON and MCP output carry the same data in `knowledgeHints`. `acm stats` (and MCP `acm_status`) warns when 20 or more tasks were completed since the last pattern or ADR and lists recent completed tasks that look worth recording (`knowledgeHealth` in JSON).

### Changed

- `acm commit` chooses the commit message scope from the path segments of most changed files, so changes under `extensions/vscode/` are no longer labeled `scripts`.
- **Smaller governance read per session**: the entry pointer (`AGENTS.md`, `CLAUDE.md`, and others) now tells agents to read only the top marker block of `.agents/acm/ACM_GOVERNANCE.md` (at most 12 lines) instead of the whole file, and the Canonical Spec below it only when distilling patterns, recording ADRs, archiving without Git, or running multi-agent work. The marker block keeps only working rules, drops the Activation Guard it repeated from the pointer, and adds a CLI quick reference (`task list/show/add/update`, `search`, `commit`). The default English block is about 2.5KB, down from the 18.4KB full file. The MCP `initialize` instructions say the same.
- `acm update`, `acm config set language`, and cloud pulls replace unmodified pointers and marker blocks from earlier releases with the new ones; blocks you edited are kept as they are.
- **Pattern and ADR criteria in the governance rules**: the marker block gains rule 6 `[L2 Knowledge]` (check related records at task start; judge `ready`/commit candidates, propose a draft record, and record it only after the user approves; the cloud sync rule becomes 7). Canonical Spec sections 3 and 4 now define what to record as a pattern or an ADR and what not to, describe the candidate judgment and proposal steps, and allow the automatic task-start hints alongside the conditional ADR reads. Unmodified marker blocks and Spec bodies from the previous version are still recognized and upgraded by `acm update`.
- **Agent detection on install**: `acm init` now combines three signals: (1) the agent running the install, from its environment variables (`AI_AGENT`, `CLAUDECODE`, `GEMINI_CLI`, `CODEX_*`, `CURSOR_AGENT`, `COPILOT_*`; the running agent wins over the IDE that hosts it), (2) project root markers, and (3) install traces in your home directory (`~/.claude`, `~/.gemini`, `~/.codex`, and others), which only preselect choices in the interactive prompt. When the running agent and the project disagree, both are applied. `ACM_AGENT_DETECTION=project` uses project markers only, and `--agent` / `--rule-file` still choose explicitly.
- **One pointer per agent**: the pointer lives in `AGENTS.md`, which Antigravity IDE, Codex, Cursor, Windsurf, GitHub Copilot, Cline/Roo Code, Grok Build, Kiro, OpenCode, and other compatible tools read. For Claude Code and Gemini CLI, which do not read `AGENTS.md` by default, a missing `CLAUDE.md` / `GEMINI.md` is created with the single line `@AGENTS.md` (recorded as `bridgeFiles` in `meta.json`; `acm uninstall` deletes it only if unchanged). An existing entry file with its own content still gets the pointer directly, and an unmodified pointer is removed from an entry file that already imports `AGENTS.md`, so no agent loads it twice. Use `--rule-file=.clinerules` for Cline versions that do not read `AGENTS.md`.
- **Viewer header in two rows**: the top controls shrink from five rows to two. Row 1 holds the project switcher and the actions; row 2 holds the tabs, a funnel button, and a search button. The funnel opens the conditions for the current tab (tasks: status, sort, view; patterns: scope, sort; while searching: search scope) and shows a dot when a narrowing condition is on. In narrow layouts the search button turns row 2 into the search field (`/` opens it, `Esc` closes it); wide layouts keep the search field open. Active conditions (status, scope, search text) appear as pills in a third row only when set, and each pill's `×` clears that condition.
- **Project switcher rules**: the list holds folders the IDE opened, then recent projects (most recent first), grouped as "Open Folders" and "Recent Projects" when both exist. The current project keeps its place and is shown as selected. Folders without ACM appear only when the IDE opened them or they are current, labeled "(ACM not installed)". Two or more candidates show a select box, one shows the project name, and none shows an Open Workspace button where the host supports path input.
- Viewer notices close by themselves after 4 seconds, and hovering over a notice keeps it open. Error notices stay until you close them.

### Fixed

- The viewer's project select box no longer shows a blank value when the host and the server spell the drive letter differently (`d:\` and `D:\`). Paths are compared without drive letter case, the server returns upper-case drive letters, and the VS Code extension sends the real path of the workspace folder.

## [0.7.0] - 2026-12-10

### Added

- **VS Code extension (ACM Memory Viewer)** on the VS Code Marketplace and Open VSX. It opens the viewer from the Activity Bar sidebar, can also open it in an editor tab, refreshes when `.agents/acm/` changes, and is read-only in untrusted workspaces. It runs inside the editor when `node:sqlite` is available and falls back to a Node.js 22.13+ worker process otherwise.
- **Task groups and subtasks**: `--parent` and `--group` options for `acm task add`, `update`, and `list`, with subtask progress such as `[2/3]`. MCP `acm_task_upsert`, `acm_task_list`, and `acm_status` support the same hierarchy, and the viewer adds a group view with collapsible trees and progress bars.
- **External shadow mirror** (`~/.acm/mirrors/`): memory is restored automatically when a deleted project folder is recreated and `acm init` runs. New `acm mirror` command (`status`, `list`, `sync`, `restore`, `purge`) and `acm uninstall --purge-mirror`.
- **Global patterns and cross-project search** (`~/.acm/global/`) without a background process: `--global`, `--include-global`, and `--all-projects` for `acm pattern` and `acm search`, plus `acm pattern promote`. MCP `acm_search` accepts `searchScope`, and `acm_pattern_save` accepts `scope: "global"`.
- **External database location**: `acm init --external-db[=<path>]` and `acm config set storage.dbPath` keep the SQLite database outside the project folder.
- **Language switching**: `acm config set language <en|ko>` (with `--dry-run`) changes the language of an existing workspace and updates rule files, metadata, and the Markdown projection together.
- Warning in `acm config show`, `acm status`, and MCP `acm_status` when the rule file language does not match `config.language`.
- Viewer: commit `Ready` tasks from the viewer, creation and completion time under the task title, group name as a breadcrumb above the title, mirror / global store / external database details in the More menu, scope filters and source badges for patterns and search, and a "copy run prompt" fallback in IDE panels that cannot send chat messages.

### Changed

- **Single global engine**: ACM no longer copies runtime scripts into your project, adds a `postinstall` hook, or injects `package.json` scripts. Everything runs through the `acm` CLI, `npx agent-context-memory`, or the MCP server. `acm update` migrates older installations with at most three questions.
- Agents now keep a finished task `in_progress`, report the result, and ask you to confirm before moving it to `ready`.
- Viewer task details show the "Last Changed" date with time.

### Fixed

- Repeated rule re-syncs no longer add extra blank lines.
- `acm cloud pull` keeps local mirror settings and uses the configured language for the Markdown projection.
- Double border in the viewer's two-column task property grid.

## [0.6.0] - 2026-12-07

### Added

- **Activation Guard**: ACM rules in shared entry files (`AGENTS.md`, `CLAUDE.md`, and others) apply only when `.agents/acm/config.json` exists, so teammates without ACM are not affected.
- **Configuration-based rules**: governance rules are assembled from the storage, version control, and cloud settings you use, and unmodified rule blocks are refreshed by `acm update`, `acm config`, `acm migrate`, and `acm cloud`.
- Rule delivery for more agents: Cursor (`.mdc`), Windsurf (`.windsurf/rules/`), GitHub Copilot, Cline, and local-only `CLAUDE.local.md`. The MCP server also sends short usage instructions on connect.
- `acm init` detects which agents a project uses, and `--agent` / `-a` selects them explicitly.
- Persistent workspace list (`~/.acm/workspaces.json`) so the IDE side panel reopens the right project, plus a form to connect a project path manually.
- Viewer auto refresh, configurable with `viewer.autoRefreshIntervalSec` (default 15 seconds, 5 to 300).
- Viewer: one-click status buttons, inline cleanup suggestion cards, and handing in-progress tasks to the IDE agent.

### Changed

- All ACM files now live under `.agents/acm/`; entry rule files contain only a short pointer to `.agents/acm/ACM_GOVERNANCE.md`. `hooks.json` and IDE helper files are no longer installed.
- Faster Git and CLI operations, especially on Windows.
- Simpler viewer header with a wider search box; last refresh time and the auto refresh switch moved to the More menu.

### Fixed

- IDE plugin folders no longer appear in the viewer's workspace list, and writes to folders without ACM are blocked.
- The last refresh time now updates on every auto refresh.

## [0.5.1] - 2026-12-01

### Changed

- Documentation for the 0.5.0 features and updated viewer previews.

## [0.5.0] - 2026-12-01

### Added

- `acm update` command. Updating the package also upgrades the installed runtime while keeping your data, and the MCP viewer reloads the new bundle without a restart.
- Monorepo support when `.git` is in a parent directory.
- The MCP server follows the IDE's open workspaces (`roots/list`) and switches projects automatically. The viewer adds a workspace switcher, a version badge, and cloud sync status, push, and pull.
- `acm mcp --sync-plugin` adds ACM to the MCP settings of Antigravity, VS Code, Cursor, Claude Code, and Windsurf without overwriting existing entries (`--ide`, `--scope`, `--dedupe-global`, `--dry-run`).

### Changed

- The project runtime moved from `scripts/acm/` to `.agents/acm/runtime/`; `acm update` migrates existing projects.
- Faster CLI startup.

## [0.4.0] - 2026-11-30

### Added

- **`acm cloud`**: sync memory and settings across computers through a private GitHub repository (`github-vault`) or a shared folder (`local-folder`), with automatic secret masking. MCP tool `acm_cloud_sync`.

### Changed

- Rewritten README with a quick start, a step-by-step guide for non-developers, viewer previews, and Windows install commands.

## [0.3.1] - 2026-11-30

### Fixed

- On Node.js 22, the SQLite `ExperimentalWarning` no longer breaks JSON error output from the CLI.

## [0.3.0] - 2026-11-30

### Added

- **Local viewer in four channels**: terminal (`acm view`, interactive with `-i`), browser on localhost (`acm ui`), static HTML export (`acm export --format=html`), and the IDE side panel through MCP Apps (`acm_viewer`).
- Offline viewer UI with an adaptive one- or two-pane layout and keyboard shortcuts.
- **Safe task deletion** (`acm task delete`, MCP `acm_task_delete`) with confirmation. `in_progress` and `ready` tasks cannot be deleted, and deleting a task never reverts code or commits. Cleanup suggestions point out duplicate, empty, or stale tasks.
- Start or resume a task from the IDE viewer in the current or a new chat.
- **Backups on uninstall** (`.zip` by default, `.tar.gz`, or a folder), saved locally or to a Git branch, and offered for restore on the next `acm init`.
- MCP tools accept `rootDir`, so one global MCP setup can serve several projects.

### Changed

- `acm init`, `acm uninstall`, and commit commands no longer wait for input in CI or other non-interactive environments. Added `uninstall --non-interactive` and `ACM_NON_INTERACTIVE=1`.

### Fixed

- Markdown mode no longer cuts off the completed task list after 50 entries.
- The terminal viewer no longer crashes in projects that do not have `@clack/prompts` installed.

## [0.2.0] - 2026-11-25

### Added

- **Local SQLite storage** with full-text search, using the built-in `node:sqlite` (Node.js 22.13 or later). Markdown storage remains available.
- **CLI commands**: `task`, `pattern`, `adr`, `search`, `id`, `migrate`, `export`, `import`, `compact`, `config`, and `stats`, with `--json` and `--stdin`.
- **MCP server** (`acm mcp`) over stdio with no extra dependencies.
- **`acm sync`**: share patterns, ADRs, and completed tasks between clones through a separate Git branch (`acm-memory`), with automatic secret masking.
- English by default with Korean available (`--lang`, `ACM_LANG`).
- Interactive installer with arrow-key and checkbox selection, including a storage choice.
- Short collision-free IDs (`TSK-XXXXXX`, `P-XXXXXX`, `LOG-XXXXXX`). Older numeric IDs keep working.
- Retention settings and `acm compact` to keep the database small.
- Non-destructive install and uninstall: existing `.agents/`, `scripts/`, and hook files in your project are preserved.

### Changed

- In SQLite mode the database is the single source of truth. Markdown task files are optional (`--markdown-projection`).
- Running `npx agent-context-memory` without arguments starts `init`.

### Security

- Git helper commands run without a shell.

## [0.1.2] - 2026-10-26

### Added

- Guardrails that tell agents not to edit ACM governance rules and templates.

## [0.1.1] - 2026-10-26

### Changed

- Package metadata update.

## [0.1.0] - 2026-10-26

### Added

- First release. `npx agent-context-memory init` adds three-tier memory rules (working tasks, long-term patterns and decisions, completed archive) to your agent rule files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, or a file given with `--rule-file`).
- Task-based workflow that commits each finished task separately and archives it.
- Automatic `.gitignore` entries in Git projects.
- Uninstall that removes only ACM files and keeps files you changed.

[0.9.1]: https://github.com/rockbeider/agent-context-memory/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/rockbeider/agent-context-memory/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/rockbeider/agent-context-memory/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.1.2...v0.2.0
[0.1.2]: https://github.com/rockbeider/agent-context-memory/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/rockbeider/agent-context-memory/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/rockbeider/agent-context-memory/releases/tag/v0.1.0
