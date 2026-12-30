# ACM Memory Viewer

Browse and manage [Agent Context Memory](https://github.com/rockbeider/agent-context-memory) (tasks, patterns, ADRs, archive) from the VS Code Activity Bar.

## Features

- **Activity Bar sidebar**: Click the ACM icon to open the viewer in the Primary Sidebar (you can drag it to the Secondary Sidebar). State is kept while the view is hidden.
- **New task from the view title**: The `+` icon in the view title (or `ACM: New ACM Task`) opens the new task dialog where your agent opens: with Claude Code installed, `claudeCode.preferredLocation` decides (`sidebar` opens it in the sidebar, `panel` in the editor tab, which is opened if needed). Without that setting, it opens in the editor tab if that tab is open, otherwise in the sidebar. Hidden in untrusted workspaces.
- **Open in Editor**: Use the view title button or `ACM: Open ACM Memory in Editor` to open the same viewer in an editor tab (single instance).
- **Live refresh**: Changes under `.agents/acm/` (CLI, MCP, other agents) refresh the viewer automatically.
- **Workspace Trust**: In untrusted workspaces the viewer is read-only (task edits, deletion, compaction, and commits are disabled).
- **Run a task in a new agent session**: From a `Todo`, `In Progress`, or `Paused` task, open a new agent session with the run prompt filled in. Review the prompt and send it yourself; it is never sent automatically. The run button uses the agent that last launched successfully; the arrow menu next to it launches a different one.
  - **Claude Code**: follows Claude Code's `claudeCode.preferredLocation` setting. With `Side bar` it opens a new session in the Claude Code sidebar; otherwise it opens a new editor tab through the `<uriScheme>://anthropic.claude-code/open` link (also the fallback if the sidebar cannot be opened). The menu item is disabled when the Claude Code extension is not installed.
  - **VS Code Chat** (GitHub Copilot Chat, agent mode): shown only in VS Code itself (not in forks such as Cursor or Antigravity) when chat AI features are enabled.
  - **Codex** opens a new sidebar chat on local Windows with the Codex extension installed. Windows PowerShell and UI Automation fill the focused, empty Codex input and check the result. Keep the window focused. If a draft exists or verification fails, check the sidebar before retrying.
  - **Codex CLI** and **Gemini CLI** use dedicated terminals when the commands are on PATH. The prompt is filled once, automatically, when the empty input is ready; it is not filled while a sign-in or setup question is open, or if you have already typed something. If the input cannot be confirmed within 30 seconds, or on VS Code before 1.93, choose **Fill prompt** yourself. Without sidebar support, **Codex** opens the terminal.
  - Use the **Copy Run Prompt** icon button to paste a task manually.
- **Open a linked session**: In **Linked sessions**, **Open session** opens the existing Claude Code conversation (editor tab, or wherever it is already open) or Codex conversation (sidebar) when that extension is installed. Without the extension, the same button uses the CLI when it is on PATH.
- **Continue with another agent**: On a pending, paused, or active task that has a handoff checkpoint, review the generated prompt and open it in a different installed agent.
- **Commit from the task**: Review the files and message, then commit a `Ready` task. If changes to a file shared by several tasks are held, the commit window shows the changed lines and lets you approve them or bundle the two tasks.
- **Cloud Sync**: Connect a provider, switch profiles, and preview a Push or Pull before running it.
- **Archive and order**: Move a done task to the archive from its details menu, and drag subtasks to change their order.

Session links, file history, handoff, and splitting commits need SQLite storage and the session hooks that `acm init` or `acm update` installs.

## Installation

- **VS Code**: Search for `ACM Memory Viewer` in the Extensions view, or run `code --install-extension agent-context-memory.acm-memory-viewer`.
- **VS Code-based editors (Cursor, Windsurf, Antigravity, VSCodium, etc.)**: Install from [Open VSX](https://open-vsx.org/extension/agent-context-memory/acm-memory-viewer).

The workspace must already have ACM installed (`.agents/acm/config.json`). Run `npx -y agent-context-memory init` in the project first.

## Commands

| Command | Description |
| --- | --- |
| `ACM: New ACM Task` | Open the new task dialog (follows `claudeCode.preferredLocation`; otherwise the editor tab if open, else the sidebar) |
| `ACM: Open ACM Memory in Editor` | Open the viewer in an editor tab |
| `ACM: Refresh ACM Memory` | Re-render the viewer |
| `ACM: Show ACM Viewer Backend Info` | Print the selected backend (`inProcess` / `worker`) and runtime details to the `ACM Memory` output channel |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `acm.backend` | `auto` | `auto`: run inside the extension host when `node:sqlite` is available (or all workspaces use Markdown storage), otherwise use a Node.js worker process. `inProcess` / `worker` force one backend. |
| `acm.nodePath` | `node` | Node.js (>= 22.13) executable for the worker backend. Machine-scoped, so workspace settings cannot override it. |

## Node.js Requirement (SQLite Storage)

ACM's default SQLite storage needs `node:sqlite`.

- Recent VS Code releases ship a built-in Node.js runtime that provides `node:sqlite`, so the viewer runs inside the extension host and no separate Node.js is required.
- Older VS Code versions or some VS Code-based editors may lack `node:sqlite`. In that case the extension starts your system Node.js as a separate worker process, which requires **Node.js 22.13 or later** on `PATH` (or set `acm.nodePath`).
- Workspaces using Markdown storage work without Node.js 22.13.

Run `ACM: Show ACM Viewer Backend Info` to check which backend is active.

## Build from Source

Requires `npm --prefix extensions/vscode install` once.

```bash
npm run vscode:package          # from the repository root
code --install-extension extensions/vscode/acm-memory-viewer-<version>.vsix
```

## License

[MIT](https://github.com/rockbeider/agent-context-memory/blob/master/LICENSE)
