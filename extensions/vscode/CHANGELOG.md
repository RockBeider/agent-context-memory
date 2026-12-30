# Changelog

All notable changes to the ACM Memory Viewer extension are documented here.
The extension version follows the [agent-context-memory](https://github.com/rockbeider/agent-context-memory) package version, so a release may contain only core (viewer runtime) updates.

## [Unreleased]

## [0.9.1] - 2026-12-30

- Core update only: `acm init` and `acm check-git` now tell apart a folder that is not a Git repository, a missing Git, and a Git that the environment does not allow to run. No changes to the viewer.

## [0.9.0] - 2026-12-30

- Start a task in **Codex**, **Codex CLI**, or **Gemini CLI**, in addition to Claude Code and VS Code Chat. One run button starts the agent used last, and the arrow menu next to it lists the others. On local Windows, Codex opens in its sidebar with the prompt filled in.
- **Codex CLI** and **Gemini CLI** terminals fill the run prompt once, automatically, when the empty input is ready. Sign-in and setup questions and anything you have already typed are left alone. If the input cannot be confirmed within 30 seconds, or on VS Code before 1.93, use the **Fill prompt** button.
- **Linked sessions**: task cards show the latest agent and activity, and task details list the sessions that worked on the task with their file history. **Open session** opens the existing Claude Code or Codex conversation inside the IDE, even when the CLI is not on PATH. **Resume in terminal** is available when the CLI is installed. Run `acm update` in the project to install the session hooks this needs.
- **Continue with another agent** hands a task over using its latest checkpoint. You can also read, search, and archive linked conversations.
- The commit window shows held changes in files shared by several tasks. Approve them after review, bundle two tasks into one commit, or register a finished task to go into the commit of a task in progress.
- **Cloud Sync** screen: connect or sign out of a provider, manage profiles, and preview a Push or merge Pull before running it.
- Related tasks, patterns, and ADRs are linked in both directions, with a way back to the record you came from.
- Drag subtasks to change their order, move a done task to the archive from its details menu, and dismiss the cleanup banner without changing tasks.
- Opening the editor tab keeps the current screen, and the duplicate open-in-editor button next to the logo is gone.
- Lists and search results show the first 100 records and add 100 more with **Show more** at the bottom (`viewer.listInitialSize` / `viewer.listPageSize`). Lists, sorting, filters, and archive search now cover every record instead of the first 200 (or the 1,000 most recent archived records). **More → ACM settings** gathers these sizes with auto-refresh, view, sort, and theme.
- Marking a task done without a commit now requires a reason, and a parent task with unfinished subtasks cannot be committed or completed.

## [0.8.0] - 2026-12-18

- `ACM: New ACM Task` (`+` icon in the view title, trusted workspaces only) opens the new task dialog where Claude Code opens: `claudeCode.preferredLocation` `sidebar` uses the sidebar and `panel` uses the editor tab (opening the tab if needed). When the setting is unavailable, it uses the editor tab if open, otherwise the sidebar. The chosen location is written to the **ACM Memory** output channel. The sidebar no longer shows its own new task button, and other surfaces show it as an icon in narrow layouts.
- Run a task in a new agent session from the task detail pane: **Claude Code** (in its sidebar when `claudeCode.preferredLocation` is `sidebar`, otherwise in an editor tab via its URI handler; disabled when not installed) and **VS Code Chat** (VS Code only). The run prompt is filled in but not sent; if opening fails, the prompt is copied to the clipboard.
- Sort task and pattern lists by last change or creation time; each card shows that time.
- Commit SHAs in task details open the commit page on GitHub, GitLab, or Bitbucket in your browser.
- Opening a task in a new agent session writes diagnostics to the **ACM Memory** output channel: the chosen path (Claude Code sidebar or editor tab, VS Code Chat), the raw `claudeCode.preferredLocation` value, why the Claude Code sidebar command was skipped (`command_missing` / `command_failed`), and whether the URI handler fallback was used. The prompt text itself is not logged, only its length.
- The viewer header now uses two rows in the sidebar: the project switcher with actions, then tabs with a funnel (status, sort, view, scope) and a search button. Active conditions show as removable pills only when set.
- Viewer notices close by themselves after 4 seconds (hovering keeps them open); error notices stay until closed.
- Fixed the project select box showing a blank value because VS Code reports the drive letter in lower case (`d:\`) while the viewer server uses the real path (`D:\`).

## [0.7.0] - 2026-12-10

Initial Marketplace and Open VSX release.

- Activity Bar sidebar view for ACM tasks, patterns, ADRs, and the completed archive (movable to the Secondary Sidebar).
- `ACM: Open ACM Memory in Editor` opens the same viewer in a single editor tab.
- Live refresh when files under `.agents/acm/` change (CLI, MCP server, or other agents).
- Hybrid backend: runs inside the extension host when `node:sqlite` is available, otherwise in a Node.js (>= 22.13) worker process (`acm.backend`, `acm.nodePath`).
- Workspace Trust support: untrusted workspaces are read-only.
- Task groups and subtasks: group view with collapsible parent trees, progress bars, and a breadcrumb to the parent task.
- Commit `Ready` tasks, view creation and completion times, and check mirror, global store, and external database details from the viewer.

## [0.6.0]

Available only as a VSIX built from source; not published to the stores.
