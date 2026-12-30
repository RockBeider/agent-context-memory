# Changelog

All notable changes to Agent Context Memory are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows [Semantic Versioning](https://semver.org/).

Korean version: [CHANGELOG.ko.md](CHANGELOG.ko.md)

## [Unreleased]

### Added

- **Automatic prompt fill for Codex and Gemini CLI**: when you open a new session with Codex CLI or Gemini CLI from the VS Code viewer, the prompt is filled once, as soon as the empty terminal input is ready. It is not filled while a sign-in or setup question is open, or if you have already typed something. If the input cannot be confirmed within 30 seconds, or the IDE does not let extensions read terminal output (VS Code before 1.93), the **Fill prompt** button appears as before. You still send the prompt yourself.

- **Pattern and ADR usage**: `acm stats` and the viewer show how often patterns and ADRs appeared in search results, were suggested at task start, and were opened. This replaces the viewer's "Views" value, which was always 0. The `retention.stalePatternDays` setting, previously unused, now decides which patterns `acm stats` lists as not opened or edited for a long time. Counting starts after you update, is kept per computer, and is never synced.

- **Codex hook approval guidance**: Codex skips hooks you have not approved, without notice. `acm init`, `acm update`, and `acm hook install` now show whether the hooks are approved and how to approve them. They also tell you when an approval does not apply because the drive letter case differs on Windows.

- **Setting the commit type and scope**: add `--type=fix` or `--scope=scripts` to `acm commit --commit=TSK-X` to set the type and scope in the commit subject. Without them, ACM still infers both from the task title and changed files.

- **Committing together with a task in progress**: If a finished task overlaps a task in progress and the changes cannot be separated, run `acm commit --commit=TSK-X --with=TSK-Y` to register the whole task to go into the commit of TSK-Y. When you commit TSK-Y, you review the changes of both tasks again and make one commit. Other tasks can still be committed with `--all` in the meantime. `ready` tasks edited by different sessions can also be bundled, and the viewer supports the same steps.

- **Review and commit held shared-file changes**: a held commit now shows each change's line, content, recorded task and reason. Changes with only indirect evidence for the task, or wrongly estimated as another task's, can be committed after review with `acm commit --commit=TSK-X --approve=<code>`. Lines that one session edited for two tasks in turn can be bundled into one commit with `--with=TSK-Y`. The viewer's commit dialog also shows the changed lines and lets you approve them or bundle the two tasks. A code is valid only for the displayed content and HEAD, and changes that overlap a task you are not committing together or have no record stay held. Run `acm update` to apply the agent rules.

- **Open linked sessions inside the IDE**: **Open session** in the VS Code viewer's **Linked sessions** opens the existing Claude Code or Codex conversation through its extension, even when the CLI is not on PATH. **Resume in terminal** remains available when the CLI is installed.

- Cloud Sync in the browser, VS Code sidebar and editor, and MCP App shows connection status and remote projects. Preview Push or merge Pull, select a conflict policy, and confirm before syncing.

- **Cloud profiles on every provider (`acm cloud profile`)**: keep separate copies of this project's memory on github-vault, google-drive, or local-folder. List, create (empty or copied with `--from`), clone, rename, switch, reset, and delete profiles; IDs are issued automatically and `push`/`pull` always use the current profile. Switching backs up local files and then replaces local memory with the target profile. Unlike merge pull nothing is merged, so local changes not pushed to the current profile stay only in the backup. Switch, reset, and delete ask for confirmation (`--yes` when non-interactive). MCP `acm_cloud_sync` adds `profile_*` actions (switch, reset, and delete need `confirm: true`). The Cloud Sync screen of every viewer adds a profile card for the current project, separate from other remote projects, and applies changes only if the profiles have not changed since you confirmed. On github-vault, profiles share state with `acm cloud branch`, which works as before.

- **`acm cloud logout --provider=google-drive --revoke`**: also revokes ACM's access in your Google account. Google revokes the whole grant, so every PC that uses the same Google account must run `acm cloud setup --provider=google-drive` again. Without `--revoke`, logout still removes only this machine's token and now tells you how to revoke access. If the revoke request fails (for example, while offline), the local token is still removed and a warning points to [myaccount.google.com/permissions](https://myaccount.google.com/permissions). `--revoke` with any other provider fails without removing anything.

- **Viewer list "Show more"**: task, pattern, ADR, and archive lists, and their search results, show the first `viewer.listInitialSize` records and add `viewer.listPageSize` records each time you click **Show more** at the bottom. The button hides once the last record is shown. Both default to 100 (10 to 1000) and are set separately with `acm config set`. The footer shows how many records are displayed out of the total.

- **Install or remove only the session hooks (`acm hook install`, `acm hook uninstall`)**: add or remove session hooks without touching rule files or templates. Supports `--agent`, `--dry-run` and `--json`, and works in the ACM source repository, where `init` and `update` are blocked. Entries you edited are left unchanged.

### Changed

- **Search finds English words followed by Korean text**: searching `DB` now also finds records with `DB를` or `DB가`, where Korean text directly follows the word. Exact matches are listed first, and other English words such as `dbx` are not included. Searches for numbers alone still match whole words only.

- **Fewer blocked shared-file commits**: Codex `apply_patch` edits are now recognized as direct edits, so their changes are recorded as confirmed. A session that edits its own confirmed change again no longer blocks the commit. Ranges produced by a single edit are confirmed even when that edit changes several places or the file already has estimated changes, so files edited by one session across several tasks can be split by task. Records of an unfinished task no longer block other tasks once the recorded content has been committed, and a session no longer records other sessions' changes that it notices while reading a file, switching tasks, or ending. Changes that overlap another task, another session, or shell activity stay blocked.

- **Claude Code PowerShell and NotebookEdit tools**: session hooks now record task switches and file changes made with the `PowerShell` tool, and notebooks edited with `NotebookEdit`. Run `acm update` to apply this to existing installs. Hook entries that you edited are left unchanged.

- **Agents ask about completion and commit together**: when reporting finished work, the governance rules now have the agent ask in one question whether the task is complete and whether to commit it. Agreeing to the commit commits only that task (`acm commit --commit=TSK-X`), and an unclear answer never triggers a commit. Non-Git projects are asked about completion only. Run `acm update` to apply the new rules to existing projects.

- **Viewer lists and search include every record**: lists used to stop at 200 records, and archive search only looked through the 1,000 most recent archived records. The viewer now loads every matching record, so sorting and filters cover all of them, and archive search covers the whole archive. Viewer search also returns every match instead of the top 50. Offline HTML snapshots no longer stop at 1,000 records per tab. MCP `acm_viewer_data` `items`/`search` accept `limit: 0` for all records, and the default limits for other callers (`acm_search` and `acm view` included) are unchanged.

- **Default Google OAuth client in the npm package**: packages published to npm now include ACM's default Google OAuth client, so `acm cloud setup --provider=google-drive` works without creating your own Google Cloud client. An explicit client (`--client-id` or `ACM_GDRIVE_CLIENT_ID`) still takes precedence. Installs from the Git `dist` branch still need your own client.

### Fixed

- `acm commit --json` no longer ignores the option. It now prints one JSON result for commits, `--dry-run` previews and errors, with the same exit codes as the plain output. **Without a target, `acm commit --json` now commits every `ready` task, like `acm commit`.** Before, it only printed the status. To preview, use `acm commit --dry-run --json`. Arguments it does not know are rejected without committing.

- `acm status` no longer tells SQLite projects to register changes in `task.md`, and the commands it suggests now use `acm commit` instead of a script that may not exist.

- `acm audit-push` no longer reports "already up to date" when there is no remote branch to compare with. It now says that commits to push could not be checked.

- The governance spec now lists all 18 MCP tools instead of 14. Run `acm update` to apply it.

- In agent sandboxes such as Codex `workspace-write`, `acm` commands failed with only `unable to open database file`. They now explain the cause and what to do: use the MCP tools, approve running outside the sandbox, or add a writable path.

- When a sandbox denied running Git, `acm commit` reported a non-Git folder and ended successfully. It now says that running Git was denied and exits with code 1. `acm status`, `acm pull`, `acm resolve`, and `acm audit` do the same.

- `acm commit` no longer picks the wrong commit type because of letters in the task code. For example, `TSK-CDFZ14` contains `CD`, so its commit could be labeled `chore` even when the title had no such keyword. The type is now inferred from the title only.

- Records are no longer lost to `database is locked` or `duplicate column name` errors when several processes (agent sessions, hooks, CLI, MCP) open the same SQLite store at once. Creating a new store also waits up to 5 seconds for the other process to finish.

- `acm commit` no longer ends successfully when the commit was created but the task could not be recorded as done. It now exits with code 1 and prints the recovery command, and `--all` stops at that point. `acm status` and MCP `acm_status` report commits that were not recorded as done, and the viewer shows the error and recovery command instead of a success message.

- `acm commit --commit=TSK-X` and `acm commit --all` no longer ignore `--dry-run` and commit for real. They now show only the tasks, files, commit messages, and hold reasons, and change nothing, including `--with` registration and release. The exit code matches the real run. Git commit hooks are not run in a preview.

- On Windows, sessions are now linked to their task even when paths to the same folder differ only in letter case, such as `d:\` and `D:\`. Previously, sessions started from the viewer and MCP task switches could stay unlinked without any notice.

- Resuming an agent session that had ended no longer loses its task link and file history. When you send a prompt after resuming, the session is linked again to the task it had when it ended, if that task is still `in_progress`. Changes made between the end and the resume are not recorded as the session's own. For existing installs without the prompt hook, run `acm update` to apply this.

- Fixed files going missing from the session file history in Claude Code when a shell command changed them and then exited with a non-zero code. They are now recorded as estimated. On existing installs, run `acm update` to add the `PostToolUseFailure` hook. Hook registrations you edited are left alone, and the hook is not added if you removed ACM's `PostToolUse` registration.

- Fixed a failed `acm task update ... --status=in_progress` linking the session to that task in Codex and Gemini CLI. Codex does not report exit codes, so ACM now links only when the output shows the update succeeded. Commands that discard their output no longer link.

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
