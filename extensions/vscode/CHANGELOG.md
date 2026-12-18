# Changelog

All notable changes to the ACM Memory Viewer extension are documented here.
The extension version follows the [agent-context-memory](https://github.com/rockbeider/agent-context-memory) package version, so a release may contain only core (viewer runtime) updates.

## [Unreleased]

- Opening a task in a new agent session now writes diagnostics to the **ACM Memory** output channel: the chosen path (Claude Code sidebar or editor tab, VS Code Chat), the raw `claudeCode.preferredLocation` value, why the Claude Code sidebar command was skipped (`command_missing` / `command_failed`), and whether the URI handler fallback was used. The prompt text itself is not logged, only its length.
- `ACM: New ACM Task` now follows the agent's location setting first: with Claude Code installed, `claudeCode.preferredLocation` `sidebar` opens the new task dialog in the sidebar and `panel` opens it in the editor tab (opening the tab if needed). When the setting is unavailable, the previous rule applies (editor tab if open, otherwise the sidebar). The chosen location is written to the **ACM Memory** output channel.
- The viewer header now uses two rows in the sidebar: the project switcher with actions, then tabs with a funnel (status, sort, view, scope) and a search button. Active conditions show as removable pills only when set.
- Fixed the project select box showing a blank value because VS Code reports the drive letter in lower case (`d:\`) while the viewer server uses the real path (`D:\`).

## [0.8.0] - 2026-12-15

- `ACM: New ACM Task` (`+` icon in the view title, trusted workspaces only) opens the new task dialog: in the editor tab when it is open, otherwise in the sidebar. The sidebar no longer shows its own new task button, and other surfaces show it as an icon in narrow layouts.
- Run a task in a new agent session from the task detail pane: **Claude Code** (in its sidebar when `claudeCode.preferredLocation` is `sidebar`, otherwise in an editor tab via its URI handler; disabled when not installed) and **VS Code Chat** (VS Code only). The run prompt is filled in but not sent; if opening fails, the prompt is copied to the clipboard.
- Sort task and pattern lists by last change or creation time; each card shows that time.
- Commit SHAs in task details open the commit page on GitHub, GitLab, or Bitbucket in your browser.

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
