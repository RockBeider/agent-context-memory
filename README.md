<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg" />
    <img src="docs/assets/banner-light.svg" alt="Agent Context Memory (ACM): Local-First Context Memory, 4-Channel Viewer, and Task-Centric Git Engine" width="820" />
  </picture>
</p>

<p align="center">
  <strong>
    Lightweight, local-first context memory, 4-channel viewer, and task-centric Git engine.
  </strong><br/>
  Built for solo developers and small teams using Antigravity IDE, Claude Code, Cursor, Windsurf, Codex, Copilot, OpenCode, and any MCP client.
</p>

<p align="center">
  <strong>English</strong> &nbsp;&bull;&nbsp; <a href="./README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/agent-context-memory"><img src="https://img.shields.io/npm/v/agent-context-memory?color=CB3837&label=npm&style=for-the-badge&logo=npm" alt="npm version" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/Node.js-%3E%3D22.13.0-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js >= 22.13.0" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/rockbeider/agent-context-memory?color=2563EB&style=for-the-badge" alt="MIT License" /></a>
  <a href="https://github.com/rockbeider/agent-context-memory/stargazers"><img src="https://img.shields.io/github/stars/rockbeider/agent-context-memory?style=for-the-badge&color=EAB308&logo=github" alt="GitHub Stars" /></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/stats-dark.svg" />
    <img src="docs/assets/stats-light.svg" alt="ACM Key Metrics: 18 MCP Tools, 4 Viewer Channels, 0 External DBs, 47/47 Test Suites" width="720" />
  </picture>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> &bull;
  <a href="#beginner-guide">Beginner Guide</a> &bull;
  <a href="#viewer">Viewer</a> &bull;
  <a href="#agents">Agents</a> &bull;
  <a href="#architecture">Architecture</a> &bull;
  <a href="#cloud-sync">Cloud Sync</a> &bull;
  <a href="#mcp-server">MCP Server</a> &bull;
  <a href="#cli-reference">CLI Reference</a> &bull;
  <a href="#why-acm">Why ACM</a> &bull;
  <a href="#structure">Structure</a> &bull;
  <a href="https://acm.rockbeider.dev/privacy/">Privacy Policy</a> &bull;
  <a href="https://acm.rockbeider.dev/terms/">Terms of Service</a>
</p>

<br/>

---

<br/>

**Agent Context Memory (ACM)** eliminates external servers and heavy setup. Instead of pasting long chat transcripts or entire doc folders into every new session, it surfaces only your active tasks, learned patterns, and key architecture decisions (ADRs) within a tight token budget.

- **Global Single-Engine Architecture (Zero Host Bloat)**: Host projects store only configuration, governance rules, and memory data inside `.agents/acm/` (`.gitignore`-isolated)—with zero runtime script copying, zero `postinstall` hooks, and zero `package.json` script injection. All commands run directly through the global `acm` CLI (`npx -y agent-context-memory`) and stdio MCP server.

- **Local SQLite + FTS5 + Optional External DB (`--external-db`)**: Persists tasks, patterns, and ADRs in `.agents/acm/local/memory.db` (`node:sqlite`, zero external DB services) with collision-free 6-char short IDs (`TSK-XXXXXX`, `P-XXXXXX`, `LOG-XXXXXX`), or stores the SQLite file outside the project folder via `--external-db`.

- **Automatic External Shadow Mirror (`~/.acm/mirrors/`) & Folder-Deletion Recovery**: Every change in SQLite or Markdown automatically mirrors an atomic SHA-256 verified JSON snapshot to `~/.acm/mirrors/<projectId>/` with history rotation. Even if a project folder is accidentally deleted or reset, `acm init` discovers the matching shadow mirror and restores your memory cleanly.

- **Global Common Patterns (`~/.acm/global/`) & Daemonless Cross-Project Search**: Promote reusable patterns across workspaces into `~/.acm/global/` and run daemonless cross-project FTS/BM25 search (`acm search --all-projects`) across the current workspace, global store, and all project mirrors.

- **4-Channel Local Viewer & Zero-Setup MCP Server (18 Tools)**: Inspect mirror health, external DB status, and global/cross-project patterns across `acm_viewer` (IDE MCP App), `acm ui` (browser UI), `acm view` (terminal static/TUI), and offline HTML snapshots—powered by a 18-tool stdio JSON-RPC 2.0 MCP server (`acm mcp`) with multi-workspace `rootDir` isolation.

- **Optional Multi-PC Cloud Sync (`acm cloud`)**: Opt-in free sync across machines (office/home) via a private GitHub vault (`github-vault`), the hidden app data folder of your Google Drive (`google-drive`), or a local cloud folder (`local-folder`)—syncing SQLite/Markdown memory, `config.json`, and optional custom rules without polluting project Git history.

<br/>

---

<br/>

<h2 id="quick-start">1. Quick Start (Install &amp; Run)</h2>

> [!TIP]
> New to terminals or coding tools? Jump straight to the [Step-by-Step Guide for Non-Developers](#beginner-guide) right below.

Set up ACM in any folder with a single command. During interactive setup, choose your **Language** (`en` default or `ko`), **Storage** (`sqlite` recommended or `markdown`), and target agent rule file(s).

```bash
# 1. Interactive setup: choose language, storage (SQLite recommended), and rule files
npx -y agent-context-memory

# Or non-interactive / AI agent / CI setup (skips prompts and backup restore prompt)
npx -y agent-context-memory init --non-interactive --no-restore-backup
npx -y agent-context-memory init --lang=ko --storage=sqlite --non-interactive --no-restore-backup

# Store SQLite DB outside the project folder (default: ~/.acm/projects/<projectId>/memory.db)
npx -y agent-context-memory init --external-db

# Target specific agent profile(s) or rule file(s) in a project folder
npx -y agent-context-memory ./my-project --agent=claude
npx -y agent-context-memory ./my-project --rule-file=CLAUDE.md,AGENTS.md

# 2. Run right after setup (or install globally with `npm i -g agent-context-memory` to use `acm` directly)
npx agent-context-memory ui                     # launch one-shot local browser viewer
npx agent-context-memory view                   # inspect memory in terminal
npx agent-context-memory status                 # preview task file groupings (or Memory Viewer outside Git)
npx agent-context-memory mcp --print-config     # print MCP config JSON for your IDE
```

> [!NOTE]
> **Node.js `>=22.13.0`** is required for built-in `node:sqlite`. ACM selectively suppresses Node 22's `node:sqlite` `ExperimentalWarning` internally so `--json` CLI and stdio MCP output never breaks while other warnings still surface.
>
> Existing Markdown records under `.agents/acm/` (or legacy `.agents/`) are imported into SQLite automatically on setup, and previous local backups, external shadow mirrors (`~/.acm/mirrors/`), or Git backups (`acm-backups`) are detected for optional restore (`--restore-backup`, `--restore-mirror`).

<details>
<summary><strong>Global Engine Architecture, Legacy Migration (<code>acm update</code>) &amp; Shadow Mirror</strong></summary>

<br/>

- **Zero Runtime Copying (`schemaVersion: 3`)**: Host projects never receive copied scripts in `.agents/acm/runtime/` or `scripts/acm/`, and `package.json` is never mutated. Execution runs directly from the global `acm` CLI (`npm i -g agent-context-memory` or `npx -y agent-context-memory`), keeping host repositories clean.
- **Conditional Interactive Migration Wizard (`acm update`)**: Upgrading an existing v1, `scripts/acm/`, or `.agents/acm/runtime/` project via `npx agent-context-memory update` cleans legacy local runtime files, removes unmodified legacy `acm:*` entries from `package.json`, converts local MCP paths, seeds the initial shadow mirror, refreshes unmodified (`EXACT_MATCH`) rule blocks, and syncs installed Antigravity plugins—while preserving your tasks, memories, `[KEEP]` files, and customized rules (0–3 prompts only when needed; add `--non-interactive` for zero prompts).
- **Automatic External Shadow Mirror**: Every write in SQLite or Markdown updates an atomic SHA-256 verified JSON mirror in `~/.acm/mirrors/<projectId>/` (`history/` keeps up to 3 previous snapshots by default). Uninstalling ACM preserves the shadow mirror unless `--purge-mirror` is confirmed, letting you recover cleanly with `acm init` if a project directory is lost.

</details>

<details>
<summary><strong>Alternative Installs (Global CLI, Local Package Script &amp; Advanced Flags)</strong></summary>

<br/>

```bash
# Option B. Global CLI ('acm' — fastest daily workflow)
npm install -g agent-context-memory
acm
acm --lang=ko
acm ui
acm view

# Option C. Run directly from a cloned package checkout
node /path/to/agent-context-memory/bin/agent-context-memory.js init ./my-project --lang=ko --rule-file=CLAUDE.md,GEMINI.md

# Advanced npx flags
ACM_NON_INTERACTIVE=1 npx -y agent-context-memory init --lang=ko   # macOS / Linux / Git Bash
npx -y agent-context-memory init --external-db                     # SQLite DB at ~/.acm/projects/<id>/memory.db
npx -y agent-context-memory init --external-db="~/acm-dbs/app.db"  # Custom external SQLite DB path
npx -y agent-context-memory init --markdown-projection             # Sync .agents/acm/task/*.md alongside SQLite
npx -y agent-context-memory init --storage=markdown                # Markdown-only mode
npx -y agent-context-memory init --restore-backup=latest           # Restore from mirror, local, or Git backup
npx -y agent-context-memory init --restore-mirror                  # Restore directly from ~/.acm/mirrors/
npx -y agent-context-memory init --no-mirror                       # Disable automatic external shadow mirror
npx -y agent-context-memory --force                                # Overwrite existing ACM template files
```

**Windows Terminal (PowerShell / CMD)** — use shell-native env var syntax instead of `VAR=...`:

```powershell
# Windows PowerShell
$env:ACM_LANG="ko"; npx -y agent-context-memory init
$env:ACM_NON_INTERACTIVE="1"; npx -y agent-context-memory init --lang=ko --storage=sqlite --no-restore-backup
```

```bat
:: Windows Command Prompt (CMD)
set ACM_LANG=ko && npx -y agent-context-memory init
set ACM_NON_INTERACTIVE=1 && npx -y agent-context-memory init --lang=ko --storage=sqlite --no-restore-backup
```

</details>

<details>
<summary><strong>Full <code>init</code>, <code>update</code> &amp; <code>uninstall</code> Option Reference</strong></summary>

<br/>

| Flag | Scope | Description |
| :--- | :--- | :--- |
| `-f`, `--force` | `init` / `update` / `uninstall` | Skip prompts; overwrite templates on `init`, or strip modified rule blocks on `uninstall` |
| `-l`, `--lang <en\|ko>` | All | Set installation and runtime language (`en` default or `ko`); switch an installed project later with `acm config set language <en\|ko>` |
| `--storage=<sqlite\|markdown>` | `init` | Select storage backend (`sqlite` default on Node `>= 22.13`) |
| `--external-db[=<path>]` | `init` / `update` | Store SQLite DB outside the project folder (default: `~/.acm/projects/<projectId>/memory.db`; non-destructive migration on `update`) |
| `--markdown-projection` / `--no-markdown-projection` | `init` | Enable or disable `.agents/acm/task/*.md` projection in SQLite mode (default: disabled) |
| `--non-interactive` | `init` / `update` / `uninstall` / Git | Skip prompts safely (also via `ACM_NON_INTERACTIVE=1` or `CI=true`) |
| `-a`, `--agent=<ids>` | `init` | Explicitly select AI agent profile(s): `standard`, `claude`, `gemini`, `cline` (comma-separated); placed with one `AGENTS.md` pointer plus a one-line `@AGENTS.md` bridge for Claude/Gemini when their entry file is missing |
| `-r`, `--rule-file=<files>` | `init` / `uninstall` | Target specific agent rule file(s), comma-separated (e.g. `CLAUDE.md,AGENTS.md`) |
| `--mirror` / `--no-mirror` | `init` / `update` | Enable or disable external shadow mirror (`~/.acm/mirrors/`, default: enabled) |
| `--scrub` / `--no-scrub` | `init` / `update` / `mirror` / `sync` / `cloud` | Control Secret Scrubber redaction per command/channel (mirror default: `--no-scrub`; `sync`/`cloud` default: `--scrub`) |
| `--restore-backup[=<ref>]` | `init` | Restore existing backup (`latest`, `local`, `mirror`, `git`, filename, or path) |
| `--restore-mirror[=<id>]` | `init` | Restore directly from external shadow mirror (`~/.acm/mirrors/`) |
| `--no-restore-backup` | `init` | Skip backup and shadow mirror discovery/restore prompts |
| `--dry-run` | `uninstall` / `mirror` / DB / Git | Preview actions without modifying files or Git refs |
| `--no-backup` | `uninstall` | Skip creating a `.acm-backup-*` archive during uninstall |
| `--purge-mirror` / `--no-purge-mirror` | `uninstall` | Delete or explicitly preserve the external shadow mirror (`~/.acm/mirrors/<id>`) during uninstall (default: preserved) |
| `--backup-format=<zip\|tar.gz\|dir>` | `uninstall` | Archive format for backups (default: `zip`) |
| `--backup-target=<local\|git\|both>` | `uninstall` | Store backup locally, on Git orphan branch, or both (default: `local`) |
| `--backup-branch=<branch>` | `init` / `uninstall` | Override backup Git orphan branch name (default: `acm-backups`) |
| `--backup-remote=<remote>` | `init` / `uninstall` | Override Git remote for backup branch (default: `origin`) |

</details>

<br/>

---

<br/>

<h2 id="beginner-guide">2. Step-by-Step Guide for Non-Developers</h2>

If you build projects using AI assistants (Antigravity IDE, Cursor, Claude Code, Windsurf, etc.) without a software engineering background, follow these 5 simple steps in order. You do not need to memorize technical terms or manage any servers.

### Before You Start (1 Minute)

- **No accounts, no external servers, no API keys**: Everything stays locally on your computer.

- **Install Node.js (`v22.13` or newer)**: Visit [nodejs.org](https://nodejs.org) and install the latest LTS version just like any normal app.

- **Open the terminal inside your AI editor**: Open your project folder in Antigravity, Cursor, or VS Code, then press `Ctrl + ~` (or click **Terminal -> New Terminal** in the top menu). Type `node -v` and press `Enter` to confirm you see `v22.13.0` or higher.

<br/>

### Step 1. Install ACM in Your Project

In that terminal inside your project folder, run this single command:

```bash
npx -y agent-context-memory
```

It will ask you 3 quick questions on screen:

1. **Language**: Choose `English` or `Korean`.

2. **Storage**: Choose **SQLite (Recommended)** so your memory stays fast and tidy in one database file.

3. **AI Tool Detection / Selection**: ACM detects the AI agent running the install (for example Claude Code or Codex, via its environment variables) and the AI tools your project already uses (`CLAUDE.md`, `GEMINI.md`, `.clinerules`, or `AGENTS.md`-compatible tools like Antigravity/Codex/Cursor/Windsurf/Copilot), and applies both. Only when the project mixes several tools or none are found do you pick your target(s) with the arrow keys and `Space`, then press `Enter`.

> [!TIP]
> **Prefer not to answer terminal prompts?** Just copy and paste this sentence into your AI chat instead:
>
> `Install agent-context-memory in this project with SQLite defaults. (npx -y agent-context-memory init --storage=sqlite --non-interactive --no-restore-backup)`

<br/>

### Step 2. Work With Your AI Like Usual

Once installed, you do not have to type special commands every day. Your AI automatically reads the rule file (`AGENTS.md` / `CLAUDE.md`) and tracks your work in the background.

Try talking to your AI just like this:

- **Starting something new**: `"Register a new task for redesigning the login screen and let's start working on it."`

- **Opening a brand new chat later**: `"Check my active ACM tasks and pick up where we left off."`

- **Saving a helpful tip for next time**: `"Save the fix we just found as an ACM pattern (or global pattern for all my projects) so we don't hit this issue again."`

<br/>

### Step 3. View Your Saved Memory Visually

Whenever you want to see what your AI remembers in a clean screen instead of reading code files, run:

```bash
npx agent-context-memory ui
```

Your web browser will open automatically. You can click the **Tasks**, **Patterns**, **ADRs**, and **Archive** tabs, switch pattern/search scopes (`Project`, `+ Global`, `Global`, `All Projects`), or create and edit tasks like a regular web app. When you are done looking, go back to the terminal and press `Ctrl + C` to close it.

> [!NOTE]
> If your IDE connects ACM over MCP (such as Antigravity IDE), you can simply tell your AI `"Open the ACM Viewer"` in chat to inspect everything right inside the side pane. [See the viewer preview below](#viewer).

<br/>

### Step 4. Finish & Save Your Progress Safely

When the AI finishes coding, it does not commit or push on its own. It reports the result and asks in one question whether the task is complete and, if your folder uses Git, whether to commit it now. The task stays `In Progress` until you answer, and only moves to **`Ready`** after you confirm. Review the result first, then answer:

- **If your folder uses Git**: Answer `"Done, commit it"` to finish and commit in one step, or `"Done, but don't commit yet"` to leave the task at `Ready`. If it isn't clear that you want a commit, the AI doesn't commit. To commit later, tell your AI `"Commit this task"` (or run `npx agent-context-memory commit` / `acm commit`). ACM checks for errors, commits only that task's files, and moves the task card to **Done**.

- **If your folder does NOT use Git**: No problem at all. Tell your AI `"Mark this task done"`—ACM cleanly archives the task record without any Git errors.

> [!TIP]
> **Worried about deleting a folder by mistake, or switching between office and home PCs?** ACM automatically keeps an external shadow mirror in `~/.acm/mirrors/` so running `acm init` in a recreated folder recovers your memory automatically. For multi-PC sync, you can optionally link [Multi-PC Online Sync (`acm cloud`)](#cloud-sync).

<br/>

### Step 5. Remove ACM Safely Anytime

If you decide you no longer need ACM in a folder, run:

```bash
npx agent-context-memory uninstall
```

It offers to save a `.zip` backup of your notes first and preserves your external shadow mirror by default (pass `--purge-mirror` to delete it too), then removes only ACM's own files while leaving all of your code and custom AI instructions untouched.

<br/>

### Plain-Language Glossary (5 Terms Only)

| Term | Plain-English Meaning |
| :--- | :--- |
| **Task** | A "to-do card" tracking what you are currently building (`Todo` -> `In Progress` -> `Ready` -> `Committed` (awaiting push) -> `Done`). |
| **Pattern** | A "troubleshooting recipe" saved so your AI remembers how you fixed a tricky problem next time (project-local or `Global` across all projects). |
| **ADR** | A short "big decision note" explaining why you chose a certain design or tool for your project. |
| **Shadow Mirror** | An automatic safety snapshot stored outside your project folder (`~/.acm/mirrors/`) so your memory survives accidental folder deletion. |
| **MCP** | A "plugin bridge" that lets your AI click dedicated ACM buttons directly instead of typing terminal commands. |

<br/>

---

<br/>

<h2 id="viewer">3. Multi-Channel Local Viewer &amp; IDE MCP App</h2>

Inspect and manage your entire project memory—plus shadow mirror health, external DB status, and cross-project/global patterns—without digging through hidden `.agents/acm/` files or raw SQLite rows. All four channels share a unified Read-Model (`scripts/acm/viewer/read-model.cjs`) and an offline Preact UI bundle with zero external CDN dependencies.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/viewer-preview-dark.svg" />
    <img src="docs/assets/viewer-preview-light.svg" alt="ACM Local Viewer Preview: Wide 2-Pane Browser UI (acm ui) and Compact-First IDE Side Pane (acm_viewer)" width="100%" />
  </picture><br/>
  <sub>Left: One-shot local browser UI (<code>acm ui</code>, Wide 2-Pane Split) &nbsp;&bull;&nbsp; Right: IDE MCP App side pane (<code>acm_viewer</code>, Compact-First with Task Hygiene &amp; chat dispatch)</sub>
</p>

<br/>

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>IDE Side Pane / Sidebar (MCP App)</strong><br/>
      <code>acm_viewer</code> &middot; <code>ui://acm/viewer.html</code><br/><br/>
      Renders natively inside MCP Apps hosts (<code>text/html;profile=mcp-app</code>) in <code>aux_pane</code> or <code>global</code> sidebar.<br/><br/>
      &#8226; Compact-First 1-Pane drilldown &amp; Wide 2-Pane Split layout<br/>
      &#8226; Live IDE dark/light theme &amp; CSS variable sync<br/>
      &#8226; 4 tabs (Tasks, Patterns, ADRs, Archive) + FTS search<br/>
      &#8226; Two-row header: project switcher (open folders, then recent projects) and actions, then tabs with a funnel for status / sort / view / scope and removable condition pills<br/>
      &#8226; Sort by last change or creation time, and commit SHA links to GitHub / GitLab / Bitbucket<br/>
      &#8226; Pattern &amp; search scope filters (<code>Project</code> / <code>+ Global</code> / <code>Global</code> / <code>All Projects</code>) with read-only external/mirror source badges<br/>
      &#8226; More popover diagnostics: Storage (with <code>external</code> DB tag), Shadow Mirror health, and Global Pattern count<br/>
      &#8226; <strong>More &rarr; ACM settings</strong>: auto-refresh, view, sort, theme, and list sizes in one panel<br/>
      &#8226; Task Hygiene inline cards (<code>Pause</code> / <code>Delete</code>), one-click status pills, <code>Delete</code> modals &amp; <code>readOnly</code> guard<br/>
      &#8226; <code>ui/message</code> task dispatch (<code>Run</code> / <code>Resume</code> / <code>Run in New Chat</code>) &amp; persistent workspace registry (<code>~/.acm/workspaces.json</code>) + <code>dataSignature</code> auto-refresh
    </td>
    <td width="50%" valign="top">
      <strong>One-Shot Local Browser UI</strong><br/>
      <code>acm ui</code> &middot; <code>npx agent-context-memory ui</code><br/><br/>
      Starts a daemonless Node <code>http</code> loopback server and opens your default browser automatically.<br/><br/>
      &#8226; Binds to <code>http://127.0.0.1:43821</code> (auto-fallback to <code>43840</code>)<br/>
      &#8226; Stops immediately on <code>Ctrl+C</code> (no background daemon)<br/>
      &#8226; Host/Origin validation + per-session CSRF token<br/>
      &#8226; Pattern scope &amp; cross-project search chips with read-only source isolation<br/>
      &#8226; More popover Mirror health, Global count, external DB indicator, and focus/visibility <code>dataSignature</code> auto-refresh<br/>
      &#8226; Keyboard navigation (<code>/</code>, <code>j</code>/<code>k</code>, <code>Esc</code>), Task create/edit, Dry-Run Compact modal &amp; JSON/HTML export
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Terminal Viewer (Static / TUI)</strong><br/>
      <code>acm view</code> &middot; <code>npx agent-context-memory view</code><br/><br/>
      Prints structured text or <code>--json</code> by default, or launches an interactive terminal UI with <code>-i</code>.<br/><br/>
      &#8226; Filter by tab, status, scope (<code>--global</code>, <code>--include-global</code>, <code>--all-projects</code>), project, search, or short ID<br/>
      &#8226; Displays external DB indicator, mirror status, global pattern count &amp; <code>[global]</code>/<code>[mirror:...]</code> source badges<br/>
      &#8226; Auto-falls back to static text in non-TTY / CI shells or when <code>@clack/prompts</code> is unavailable
    </td>
    <td width="50%" valign="top">
      <strong>Offline HTML Snapshot</strong><br/>
      <code>acm export --format=html --out=...</code><br/><br/>
      Generates a standalone, read-only single-file HTML report for archiving or sharing with teammates.<br/><br/>
      &#8226; Self-contained Preact bundle with zero network calls<br/>
      &#8226; Includes workspace tabs plus scrubbed <code>globalPatterns</code> (supports <code>Project</code> / <code>+ Global</code> / <code>Global</code> offline filtering)<br/>
      &#8226; Automatic Secret Scrubber redaction by default (opt out with <code>--no-scrub</code> only when needed)
    </td>
  </tr>
</table>

<br/>

```bash
# Terminal viewer (static text by default; add -i for interactive TUI)
npx agent-context-memory view --tab=tasks --status=ready
npx agent-context-memory view --tab=patterns --include-global
npx agent-context-memory view --tab=patterns --all-projects --json
npx agent-context-memory view --search="sqlite" --all-projects --project=my-app
npx agent-context-memory view --id=K7M2
npx agent-context-memory view -i --read-only

# One-shot loopback browser UI (stops cleanly with Ctrl+C)
npx agent-context-memory ui
npx agent-context-memory ui --tab=patterns --port=43825 --no-open

# Standalone read-only HTML snapshot
npx agent-context-memory export --format=html --out=.agents/acm/viewer-snapshot.html
```

<details>
<summary><strong>Viewer CLI Flag Reference (<code>acm view</code>, <code>acm ui</code>)</strong></summary>

<br/>

| Command | Supported Flags |
| :--- | :--- |
| `acm view` | `--tab=<tasks\|patterns\|adrs\|archive>`, `--status=<all\|active\|todo\|in_progress\|ready\|paused\|done>`, `--scope=<project\|global\|all\|all-projects>`, `--global`, `--include-global`, `--all-projects`, `--project=<idOrName>`, `--search=<query>` / `-q <query>`, `--id=<code\|uid>`, `--limit=<N>` (default `50`), `-i` / `--interactive`, `--read-only`, `--no-color`, `--json`, `-l` / `--lang <en\|ko>` |
| `acm ui` | `--port=<N>` (default `43821`, auto-fallback to `43840`), `--no-open`, `--read-only`, `--tab=<tasks\|patterns\|adrs\|archive>`, `-l` / `--lang <en\|ko>` |

</details>

<br/>

<h3 id="vscode-extension">VS Code Extension (VSIX, Activity Bar Sidebar)</h3>

The same viewer UI is also available as a standalone VS Code extension (`extensions/vscode/`). Click the **ACM Memory** icon in the Activity Bar to open the viewer in the sidebar—no MCP host or browser required. The extension is published separately from the npm package (it is **not** included in it).

- **VS Code**: Install **ACM Memory Viewer** from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=agent-context-memory.acm-memory-viewer), or run `code --install-extension agent-context-memory.acm-memory-viewer`.
- **VS Code-based editors (Cursor, Windsurf, Antigravity, VSCodium, etc.)**: Install it from [Open VSX](https://open-vsx.org/extension/agent-context-memory/acm-memory-viewer).

To build it from source instead:

```bash
# Build the VSIX (from the repository root; requires `npm --prefix extensions/vscode install` once)
npm run vscode:package

# Install it into VS Code
code --install-extension extensions/vscode/acm-memory-viewer-<version>.vsix
```

- **Sidebar & Editor Tab**: The Activity Bar sidebar is the main view (movable to the Secondary Sidebar). Use the view title button or `ACM: Open ACM Memory in Editor` to open the same viewer in an editor tab.
- **Live Refresh**: Changes under `.agents/acm/` made by the CLI, MCP server, or other agents refresh the viewer automatically.
- **Workspace Trust**: In untrusted workspaces the viewer is read-only (task edits, deletion, compaction, and commits are disabled).
- **Backend Diagnostics**: Run `ACM: Show ACM Viewer Backend Info` to see which backend (`inProcess` / `worker`) is active.

| Setting | Default | Description |
| :--- | :--- | :--- |
| `acm.backend` | `auto` | `auto` runs ACM inside the VS Code extension host when `node:sqlite` is available, otherwise in a separate Node.js process. `inProcess` / `worker` force one backend. |
| `acm.nodePath` | `node` | Node.js executable used for the separate process (machine-scoped setting). |

> [!NOTE]
> **Node.js requirement for SQLite storage**: Recent VS Code releases ship a built-in Node.js runtime that provides `node:sqlite`, so the extension works without a separate Node.js installation. Older VS Code versions or some VS Code-based editors may lack `node:sqlite`; in that case the extension runs your system Node.js as a separate process, which requires **Node.js 22.13 or later** on `PATH` (or set `acm.nodePath`). Workspaces using Markdown storage work without it.

> [!NOTE]
> **Releasing the extension**: The extension version always matches the root package version, and `extensions/vscode/CHANGELOG.md` must have an entry for that version (enforced by `tests/vscode-extension.test.cjs`). Pushing a `v*.*.*` tag runs `.github/workflows/release-vscode.yml`, which tests, packages, and publishes the same VSIX to both the VS Code Marketplace and Open VSX through Trusted Publishing (OIDC, no stored token). Versions that are already published are skipped.

<br/>

---

<br/>

<h2 id="agents">4. Supported AI Coding Tools</h2>

ACM keeps only workspace configuration, governance rules, and memory data inside **`.agents/acm/`** (`/.agents/acm/` and `/.acm-backup-*` in `.gitignore`), powered externally by the single global `acm` CLI / MCP engine. Entry rule files only receive a lightweight 3-line Activation Guard &amp; pointer block (`<!-- ACM_GOVERNANCE_START -->`) directing the agent to read only the top marker block of `.agents/acm/ACM_GOVERNANCE.md` (at most 12 lines of working rules and CLI examples, composed for your active storage, Git, and cloud configuration); the Canonical Spec below it is read section by section only when recording patterns/ADRs, archiving without Git, or running multi-agent work:

- **Single pointer in `AGENTS.md`**: Each agent's loaded context holds the pointer exactly once. The pointer lives in `AGENTS.md`, which Antigravity IDE, Codex (ChatGPT), Cursor, Windsurf, GitHub Copilot, Cline/Roo Code, Grok Build, Kiro, OpenCode, and other `AGENTS.md`-compatible tools read natively (also the non-interactive fallback).
- **One-line import bridges** (`CLAUDE.md`, `GEMINI.md`): Claude Code and Gemini CLI do not read `AGENTS.md` by default, so when their entry file is missing ACM creates it with a single `@AGENTS.md` import line (recorded as `bridgeFiles` in `meta.json`; `acm uninstall` deletes it only if unchanged). An entry file that already imports `AGENTS.md` is left untouched, and an existing `CLAUDE.md` / `CLAUDE.local.md` / `GEMINI.md` with its own content receives the pointer directly, so the whole `AGENTS.md` body is never pulled into it.
- **Layered detection**: (1) the agent running the install, from its environment (`AI_AGENT`, `CLAUDECODE`, `GEMINI_CLI`, `CODEX_*`, `CURSOR_AGENT`, `COPILOT_*`; the executing agent wins over the IDE that hosts it), (2) project root markers, (3) install traces in your home directory (`~/.claude`, `~/.gemini`, `~/.codex`, ...), used only to preselect choices in the interactive prompt. When the running agent and the project disagree, both are applied. Set `ACM_AGENT_DETECTION=project` to use project markers only, use `--agent` / `--rule-file` to choose explicitly, and use `--rule-file=.clinerules` for Cline versions that do not read `AGENTS.md`.

<table>
  <tr>
    <td align="center" width="25%">
      <img src="https://svgl.app/library/antigravity.svg" alt="Antigravity IDE" width="44" height="44" /><br/><br/>
      <strong>Antigravity IDE</strong><br/>
      <sub><code>AGENTS.md</code> Pointer + MCP App Side Pane</sub>
    </td>
    <td align="center" width="25%">
      <img src="https://github.com/anthropics.png?size=120" alt="Claude Code" width="44" height="44" /><br/><br/>
      <strong>Claude Code</strong><br/>
      <sub><code>CLAUDE.md</code> + 18 MCP Tools + Task Commits</sub>
    </td>
    <td align="center" width="25%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://svgl.app/library/cursor_dark.svg" />
        <img src="https://svgl.app/library/cursor_light.svg" alt="Cursor" width="44" height="44" />
      </picture><br/><br/>
      <strong>Cursor</strong><br/>
      <sub><code>.cursorrules</code> / <code>.mdc</code> + 3-Tier Memory + MCP</sub>
    </td>
    <td align="center" width="25%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://svgl.app/library/windsurf-dark.svg" />
        <img src="https://svgl.app/library/windsurf-light.svg" alt="Windsurf" width="44" height="44" />
      </picture><br/><br/>
      <strong>Windsurf</strong><br/>
      <sub><code>.windsurfrules</code> + Cascade Guardrails + MCP</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="25%">
      <img src="https://github.com/openai.png?size=120" alt="Codex CLI" width="44" height="44" /><br/><br/>
      <strong>Codex CLI</strong><br/>
      <sub><code>AGENTS.md</code> + ADR Index Lookup + MCP</sub>
    </td>
    <td align="center" width="25%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://svgl.app/library/github_dark.svg" />
        <img src="https://svgl.app/library/github_light.svg" alt="GitHub Copilot" width="44" height="44" />
      </picture><br/><br/>
      <strong>GitHub Copilot</strong><br/>
      <sub><code>copilot-instructions.md</code> + Task Workflow</sub>
    </td>
    <td align="center" width="25%">
      <img src="https://github.com/opencode-ai.png?size=120" alt="OpenCode" width="44" height="44" /><br/><br/>
      <strong>OpenCode</strong><br/>
      <sub><code>AGENTS.md</code> + Keyword Search + MCP</sub>
    </td>
    <td align="center" width="25%">
      <img src="docs/assets/logo.svg" alt="Any MCP Client" width="44" height="44" /><br/><br/>
      <strong>Any MCP Client</strong><br/>
      <sub>Zero-Setup Stdio JSON-RPC 2.0 + <code>rootDir</code></sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>Rule File Mapping &amp; Connected Components</strong></summary>

<br/>

| AI Coding Tool | Target Rule File(s) | What Gets Connected |
| :--- | :--- | :--- |
| **Antigravity IDE** | `AGENTS.md` (pointer) | Isolated `.agents/acm/` workspace (composed `ACM_GOVERNANCE.md`), and **MCP App side pane / sidebar (`acm_viewer` via `ui://acm/viewer.html`)** |
| **Claude Code** | `CLAUDE.md` (existing file: pointer; missing file: one-line `@AGENTS.md` bridge) | Lightweight pointer read exactly once, `acm mcp` (18 tools, auto-configured via `acm mcp --sync-plugin --ide=claude`), plus global `acm commit` for per-task commits and auto-archiving |
| **Cursor** | `AGENTS.md` (pointer; optional `.cursor/rules/*.mdc` via `--rule-file`) | Three-tier memory rules in `.agents/acm/ACM_GOVERNANCE.md`, 5KB-capped active task tracking, and stdio MCP integration (`acm mcp --sync-plugin --ide=cursor`) |
| **Windsurf** | `AGENTS.md` (pointer; optional `.windsurf/rules/*.md` via `--rule-file`) | Cascade guardrails, task-state context alignment, and stdio MCP integration (`acm mcp --sync-plugin --ide=windsurf`) |
| **Codex / Copilot (VS Code)** | `AGENTS.md` (pointer; optional `.github/copilot-instructions.md` via `--rule-file`) | Standard memory rules, quick `ADR Index Map` history lookup, task-based Git workflow, plus `.vscode/mcp.json` (`acm mcp --sync-plugin --ide=vscode`) &amp; Copilot Chat MCP App Webview (`acm_viewer`) |
| **Gemini CLI / Cline** | `GEMINI.md` (existing file: pointer; missing file: `@AGENTS.md` bridge) / `AGENTS.md` (Cline/Roo, pointer) | Pointer read exactly once, lightweight keyword search, and `acm` CLI / MCP workflow |
| **OpenCode** | `AGENTS.md` (pointer) | Markdown rule pointer, lightweight keyword search, and `acm` CLI / MCP workflow |

</details>

<br/>

---

<br/>

<h2 id="architecture">5. Architecture, Lifecycle &amp; Global Memory Engine</h2>

ACM separates active work (L1), reusable knowledge (L2), and finished history (L3). By default, **`.agents/acm/local/memory.db`** (`node:sqlite` + FTS5 BM25) is the project's canonical store (`storage.markdownProjection: false`), while external options under `~/.acm/` (`ACM_HOME`) provide zero-daemon shadow mirroring, global cross-project patterns, and optional out-of-repo DB storage.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.svg" />
    <img src="docs/assets/architecture-light.svg" alt="ACM Three-Tier Architecture: L0 Core Rules, Canonical SQLite Store (L1 Working Memory, L2 Long-Term Knowledge, L3 Completed Archive), and Viewer / MCP / CLI-Git Interfaces" width="100%" />
  </picture>
</p>

<br/>

### Task Lifecycle

```mermaid
flowchart TD
  Todo["[ ] Todo (TSK-XXXXXX)"] --> InProgress["[In Progress] Build & Test"]
  InProgress <--> Paused["[Paused]"]
  InProgress -- "User confirms completion" --> Ready["[Ready] Purpose / Results / Targets Recorded"]
  Ready --> GitCheck{"Git Available?"}
  GitCheck -- "Yes" --> Commit["acm commit (Conflict Check + Per-Task Commit + SHA)"]
  GitCheck -- "No" --> NonGit["Report Results & Archive After User Approval"]
  Commit --> RemoteCheck{"Remote configured?"}
  RemoteCheck -- "Yes" --> Committed["[Committed] Awaiting push"]
  Committed -- "Auto-checked by acm status / viewer after git push" --> Done["[x] Done (L3 Archive + Commit SHA link)"]
  RemoteCheck -- "No" --> Done
  NonGit --> Done
```

> **Committed vs. Done**: in a repository with a remote, a task committed with `acm commit`, or completed as a commit with `acm task complete --sha`, MCP `acm_task_complete`, or the viewer, is first shown as `Committed` (awaiting push). Once the commit reaches a remote-tracking branch, the next `acm status`, MCP `acm_status`, or viewer refresh marks it `Done` and the viewer starts linking its commit SHA to the remote commit page (unpushed links would return 404, so they are not linked). The check uses local remote-tracking refs without network access, and if a rebase or amend changes the SHA, ACM finds the commit by the `[TSK-XXXXXX]` tag in its subject and updates the SHA. For a squash without the tag, run `acm task pushed <code>`. The stored status stays `done`, so older ACM versions remain compatible.

> **Committed but not recorded as done**: if the completion cannot be stored (for example, a database error), ACM keeps the commit, exits with code 1, and prints the recovery command. Do not commit again; fix the cause, then run `acm task complete <code> --sha=<SHA>`. Until then, `acm status` and MCP `acm_status` (`unrecordedCommits`) find such tasks by the `[TSK-XXXXXX]` tag in the commit subject, so a commit whose tag was removed cannot be found. `acm commit --all` stops at that point; record the completion and run it again to commit the remaining tasks.

> **Previewing a commit**: add `--dry-run` to `acm commit --commit=TSK-X` or `acm commit --all` to see the tasks, files, commit messages, and any reason a task is held. Nothing changes, including `--with` registration and release (`--with=none`). The exit code matches the real run, so 1 means the commit would be held. Git commit hooks are not run, so a commit that a hook rejects still previews as ready.

> **Setting the commit type and scope**: ACM infers the type in the commit subject from words in the task title, and the scope from the changed file paths. If the result is wrong, set them yourself, for example `acm commit --commit=TSK-X --type=fix --scope=scripts`. If you set only one, the other is still inferred. The type must be one of `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `chore`, `build`, `ci`, `style`, or `revert`. Because each task has its own type, these options do not work with `--all`, or when handing a commit over to a task in progress. Add `--dry-run` to check the subject first.

<br/>

### Agent session linking

Task cards show the most recent agent and activity time. Open **Linked sessions** in the task details to check session IDs and copy a resume command. In trusted VS Code workspaces with the Claude Code or Codex extension installed, **Open session** opens the existing conversation inside the IDE. Without the extension, the same button runs the CLI from the current project folder if it is on PATH. A moved directory or missing transcript may prevent resuming.

For SQLite projects, `acm init` adds session hooks for Claude Code, Codex, Gemini CLI and VS Code Chat (Copilot) detected in the project or runtime. Select products explicitly with `--agent=claude,codex,gemini,copilot`. Home directory traces or a generic `AGENTS.md` alone do not trigger installation. VS Code Chat uses `.github/hooks/acm.json`.

In the VS Code viewer, the run button opens a new session with the agent that last launched successfully. Use the arrow menu next to it to launch a different agent. Agents that are not installed appear disabled in the menu.

On local Windows with the Codex extension installed, choosing **Codex** opens a new sidebar chat. The viewer uses Windows PowerShell and UI Automation to fill only the focused, empty Codex input. Check the sidebar if a draft already exists or the viewer cannot verify the input. If Codex CLI is on PATH, **Codex CLI** opens a separate terminal. On hosts without sidebar support, **Codex** opens the terminal. In Codex and Gemini CLI terminals, the prompt is filled once, automatically, when the empty input is ready. It is not filled while a sign-in or setup question is open, or if you have already typed something. If the input cannot be confirmed within 30 seconds, choose **Fill prompt** to fill it yourself. You always send the prompt yourself.

New sessions from the VS Code viewer include `[acm-launch:TSK-X:nonce]` in the prompt. Review and submit within **10 minutes**. Linking requires an enabled submission hook with a session ID and working directory. Claude Code and Codex use `UserPromptSubmit`, Gemini CLI uses `BeforeAgent`, and VS Code Chat requires a compatible submission event. Unsupported runtimes, manual copies and resumed sessions have no guarantee of a new link.

ACM stores a single-use token hash locally with its workspace, task, product and expiry. It removes consumed entries immediately and clears expired entries on the next issue. Linking leaves task status unchanged. Agent history and URI handlers may retain the token. Keep the prompt private until submission because another session of the same product in the same workspace could use it first.

ACM merges hooks into `.claude/settings.local.json`, `.codex/hooks.json`, `.gemini/settings.json` and `.github/hooks/acm.json` respectively. It skips files it cannot parse as JSON. Your agent may ask you to trust the project or approve hooks (for Codex, see below). Global installs require `acm` on PATH. npx installs use the offline npm cache. When hooks installed by ACM need to cover more tools, `acm update` updates them. Entries that you edited or that have no ownership record are left unchanged.

You can also install or remove only the hooks. Rule files and templates are not touched, and it works in the ACM source repository, where `acm init` and `acm update` are blocked.

```bash
acm hook install --agent=claude,codex   # --dry-run to preview, --json for machine-readable output
acm hook uninstall                      # removes only the entries ACM installed
```

Without `--agent`, install targets the products detected in the project or runtime, and uninstall targets the products with an ownership record. `acm hook install` reinstalls entries you deleted. If an entry has no ownership record but is identical to the one ACM creates, it is recorded as ACM's. Entries you edited are left unchanged. After `acm hook uninstall`, `acm update` does not bring the hooks back.

**Approving hooks in Codex**: even in a trusted project, Codex does not run hooks until you approve them separately. `codex exec` skips them without notice. Open the project folder in Codex and trust it, then approve the ACM hooks with `/hooks` in the Codex CLI or under **Hooks** in the IDE extension settings. `acm init`, `acm update`, and `acm hook install` read your Codex config and show the approval status. ACM never records an approval for you.

- If the hooks change, you need to approve them again.
- Approvals are stored per path spelling. On Windows, if you approved the hooks under `D:\` and open a session under `d:\`, they do not run. Approve them once more in that session.

**Using ACM in an agent sandbox**: the Codex `workspace-write` sandbox makes `.agents` and `.git` read-only even inside the workspace, so `acm` commands that the agent runs in the sandbox fail, including reads. The MCP `acm_*` tools run outside the sandbox and keep working. Approve running `acm commit` outside the sandbox. To view and update tasks with the CLI, add the DB folder to `~/.codex/config.toml`. Adding only `.agents` does not work.

```toml
[sandbox_workspace_write]
writable_roots = ["/path/to/project/.agents/acm/local"]
```

When an agent marks an existing task `in_progress` through `acm task update` or MCP `acm_task_upsert`, `acm hook <agent>` reads the event from stdin. The update can also be combined with other commands, as in `cd <project> && acm task update ...; git status`, when its output confirms that it succeeded. A session is not linked if the update fails, sits inside a quote or condition, is followed by another `task update`, or runs after `cd` to another project. Switching tasks or ending the session closes the work interval. When you resume an ended session and send a prompt, it is linked again to the task it had when it ended, if that task is still `in_progress`. Changes made between the end and the resume are not added to its file history. The local database records session identifiers, working directories, optional transcript paths and timestamps without copying chat content or tool output. Task snapshots exclude session data. Backups of the database file itself include it.

SQLite sessions with post-tool hooks track files from the time they are linked. **File history** in task details shows the latest 100 creations, edits, deletions, reads and inferred artifacts. For direct edits, including Codex `apply_patch` and Claude Code `NotebookEdit`, ACM undoes the reported edit and compares the result with the base commit; ranges produced by that edit alone are confirmed. When it cannot compare them, it relies on the event and file state. Indirect evidence such as shell activity, including the Claude Code `PowerShell` tool, is estimated, and ambiguous or overlapping changes are marked unknown. Files changed by a shell command that then exits with a non-zero code are also recorded as estimated, and a failed command never links a task. For Claude Code hooks installed by an earlier version, run `acm update` to apply this. Changes first noticed when a session reads a file, switches tasks, or ends are not added to its history. Review **Targets candidates** before use. ACM does not stage them automatically. MCP-only activity is temporary and cannot be resumed.

ACM compares Git status and HEAD-relative hunks at repository roots, or file hashes outside Git. The local database stores relative paths, times, evidence, hashes and ranges without file contents or diffs. Hidden paths and common secret and temporary filenames are excluded. Ordinary filenames can still disclose sensitive information. Each project retains the latest 2,048 events and up to 32 active baselines of 256 KiB each. Each observation checks up to 512 files and 8 MiB total, with a 1 MiB per-file limit, 64 events and detailed ranges for up to eight files with 32 hunks each. Hook input is read up to 1 MiB. `NotebookEdit` sends the whole notebook before and after the edit, so edits to large notebooks can be missed. Limits, HEAD changes, nested workspaces and missed hooks can leave gaps.

#### Read and search linked conversations

In a SQLite project, run `acm task transcript <task-code> --json` to list choices when several sessions are linked. A session reused across tasks can contain conversations from those other tasks.

```sh
acm task transcript <task-code> --agent=codex --session=<session-id> --search="test" --limit=30 --json
```

- Call `acm_task_transcript` with `idOrCode`, `agent` and `sessionId`. Use literal `search` (up to 256 characters) and optional `caseSensitive: true` (CLI `--case-sensitive`). CLI arguments may appear in shell history.
- Pages return up to 30 messages by default, newest first (maximum 100). Each request reads up to 1 MiB and returns up to 8 KiB per message and 128 KiB total. When `hasMore` is true, pass `nextCursor` as `cursor` (CLI `--cursor=...`) with the same search options, even after an empty page. Restart without a cursor after file replacement.
- Supported hook-provided local JSONL files include Codex rollouts under `sessions`, Claude Code sessions under `projects` and Gemini CLI records with metadata under `~/.gemini/tmp/<project>/chats`. VS Code Chat, legacy JSON, missing paths and deleted files fall back to the latest checkpoint when available.
- By default ACM reads on request and creates no transcript copy or search index. If the original is missing, ACM tries the same task and session’s archived copy before the checkpoint. Search operates on messages after filtering tool events and internal reasoning and masking known credentials. Pasted files and sensitive text may remain. Review results including MCP responses before sharing. Malformed and oversized records are skipped with warnings.

#### Session storage and sanitized sharing

In SQLite task details, open **Linked sessions → ···** to manage session copies and prepare a handoff summary from a checkpoint. Use **More → ACM settings → Session storage settings** for project-wide policy, usage and cleanup previews.

| Mode | Compressed quota | Retention | Collection |
|---|---:|---:|---|
| `light` | 0 | None | Session metadata and checkpoint summaries |
| `balanced` (default) | 50 MiB | 30 days | Selected checkpoint requirements, decisions, failures, resolutions and excerpts. Manual patches and files |
| `full` | 500 MiB | 90 days | Raw transcripts on supported session-end hooks. Manual patches and files |
| `custom` | 1–10240 MiB | 1–3650 days | Select `transcript`, `patch`, `artifact`. Selecting transcripts enables session-end collection |

**Raw transcripts may include tool output and secrets.** Storage is unencrypted. Enable it only in trusted projects. Message filters and masking apply when reading. Save manually if the end hook is unavailable or the file was still changing. Earlier sessions are never collected retroactively.

```sh
acm archive status --json
acm archive policy --mode=full
acm archive policy --mode=custom --max-mib=100 --days=30 --types=transcript,patch,artifact --overflow=stop
acm archive save <task-code> --agent=codex --session=<session-id>
acm archive save <task-code> --agent=codex --session=<session-id> --kind=patch --path=src/app.js
acm archive cleanup --dry-run
acm archive delete --agent=codex --session=<session-id>
acm archive share <task-code> --fields=requirements,decisions,next --preview
```

- Patches contain the selected file’s Git diff against HEAD (up to 8 MiB). Use `--kind=artifact` for a file copy. Select regular files with confirmed changes in recent session history. Saving the same task, session and target replaces its previous copy.
- Project storage and policy live in `.agents/acm/local/archives/sessions.db`. Identical 256 KiB chunks are stored once with gzip compression. Quotas count unique compressed payloads. SQLite overhead and checkpoints are separate. ACM excludes this directory from sync, task exports, backup and restore. Whole-machine backups and project folder copies may include it.
- The default `stop` rolls back saves exceeding the quota. With `--overflow=oldest`, saves also remove expired copies and then the oldest copies needed to meet the quota. No timer runs. Changing modes keeps existing copies. Cleanup and session deletion preserve agent originals and checkpoints.
- Review cleanup, deletion and sharing first. Once approved, rerun without `--dry-run` or `--preview`, adding `--confirm --review=<returned-review-value>`. Sharing prepares selected sanitized checkpoint fields locally. Nothing is sent externally. Check for sensitive details before distributing the text.
- In MCP use `acm_session_archive` with the subcommand as `action`, a `policy` object, a `fields` array for sharing, and `confirm: true` plus `review` for confirmation.

#### Task handoff checkpoints

In SQLite projects, run `acm task checkpoint <task-code> --json` to read the latest summary and its `version`. To save, add `--stdin` and supply JSON like the example below. With MCP, call `acm_task_checkpoint` with `idOrCode` to read. Include the following object as `patch` to write. The agent supplies the summary without calling an external summarization API.

```json
{"expectedVersion":0,"requirements":"Keep existing settings","completed":"Implemented merge","verification":"Unit tests passed","remaining":"Check installation","next":"Reinstall in a temporary directory","files":["src/config.js"]}
```

Use `expectedVersion: 0` for the first write and the latest version thereafter. If another session writes first, read again and merge your changes. Omitted summary fields are retained. Empty strings clear individual fields. Empty summaries and oversized updates are rejected. Consecutive identical writes with the same source are skipped.

- The five summary fields above plus `decisions` and `failures` each allow 2 KiB of UTF-8 text. Include up to 20 project-relative `files` of 300 bytes each within a 24 KiB summary JSON limit. Git HEAD is recorded when available. To attribute a write, supply both `agent` and `sessionId` from a session linked to this task.
- The default `balanced` mode accepts a manually selected `excerpt` of up to 1 KiB separately. Saving with `mode: "light"` clears excerpts from retained history and keeps light mode for subsequent writes. Transcripts are never imported automatically. Remove sensitive information before submitting, even with known secrets masked.
- Each task retains eight versions. Use `--limit=8` or MCP `limit` for history. The local database remains readable after transcript deletion. Task snapshots exclude checkpoints. Full database backups include them.

#### Continuing with another agent

Run `acm task handoff <task-code>` for a task with a checkpoint to generate a prompt. Use `--json` to inspect warnings and truncation. With MCP, pass `idOrCode` and `handoff: true` to `acm_task_checkpoint`. Submit updates separately.

In the viewer, choose **Continue with another agent** on a pending, paused or active task. Review the preview before copying it. In trusted VS Code workspaces you can also select an installed target agent. Send the prompt with its one-time token yourself. A supported submission hook links the new session to the same task. Manual copies omit the token. The original agent and transcript are unnecessary. Prior instructions and approvals do not transfer.

New checkpoints record the branch and referenced file hashes locally. Handoff compares the current branch, commit and files. Review warnings for legacy checkpoints, missing Git information, missing files, symlinks and files exceeding the 1 MiB per-file or 8 MiB aggregate inspection limit. The prompt is limited to 8 KiB of UTF-8 text, including the latest summary, selected excerpt, file status and recent evidence for referenced paths. File bodies and original transcripts are excluded.

#### Committing shared files

For shared files tracked by SQLite sessions, the CLI, viewer and MCP compare recorded changes against Git again before committing. The preview shows the original line number and removed and added line counts. Each ready task gets its own commit through a temporary index. Other sessions’ edits stay in the working tree and separate staged changes remain staged. When two or more unfinished tasks, including paused ones, target the same path, ACM never assigns the whole file to one of them automatically, even without session records. This also applies when one task targets a directory and another targets a file inside it. Tasks that have not started count only if they have recorded changes.

Automatic splitting requires confirmed, non-overlapping changes in tracked UTF-8 text. A session that switches between tasks and edits separate ranges still gets one commit per task. When a session directly edits a confirmed change of the same task again, the change stays confirmed and the final content is committed. Recorded changes remain valid when HEAD moves because only other files were committed. If a commit changes the shared file itself, records from before and after it are not compared, so a commit may be held. Changes that overlap another task, another session, or shell activity, or that restore the original text, stay blocked. Nearly simultaneous edits to one file by two sessions are also blocked; check the file, because the agents' edit tools may have overwritten one of the changes. Missing evidence, changed hunks, incompatible staging, new or deleted files, binary files and renames block splitting, and ACM lists each path with the reason. If a path has no recorded changes, keep it in the Targets of one task only and the whole file is committed with that task. If another unfinished task has recorded changes to the path, it stays blocked even after you adjust the Targets, unless you can approve it as described below. A record no longer blocks commits once a later commit contains exactly the recorded file content. Review the file history and staging before retrying. Before pushing, run `acm audit-push`. It checks staged changes separately for conflict markers. The local Sentinel reviews the results and task SHAs. It cannot authorize a commit or push.

##### Reviewing and committing held changes

When a commit is held, ACM shows each change with its line, content, recorded task and reason. You can commit it after review in these cases.

| Held change | How to commit |
| :--- | :--- |
| Recorded by one session of this task only, but with indirect evidence such as a shell edit | Commit it to this task with the displayed `--approve=<code>` |
| Recorded only as an estimate for one other task whose Targets do not include the file | Commit it to this task with the displayed `--approve=<code>` |
| Changes of two tasks overlap, whether one session edited both in turn or different sessions did | When both tasks are `ready`, bundle them with `--with=TSK-Y` and approve the displayed code to make one commit. If TSK-Y is still in progress, register a joint commit as described below |
| Has no recorded ranges, such as a bundle rebuilt from the shell, but the recorded file contents form an unbroken chain from HEAD to the current file | Review the whole file and approve the displayed code. If several tasks built it, bundle them with `--with=TSK-Y` |
| Overlaps a task you are not committing together, is not recorded for any task, or changed after it was recorded | Cannot be approved |

```bash
npx agent-context-memory commit --commit=TSK-K7M2QX                          # Show held changes and the approval code
npx agent-context-memory commit --commit=TSK-K7M2QX --approve=<code>          # Commit the reviewed changes
npx agent-context-memory commit --commit=TSK-K7M2QX --with=TSK-P4R8ZN         # Show the changes to bundle and the approval code
```

In the viewer, select **Commit** on a `ready` task to see where each held change is, why it is held, and which lines were added or removed. Review them and select **Approve Reviewed Changes**, then check the file list and commit message and select **Commit**. If changes of two tasks overlap, select **Review Together with TSK-Y** first. **Commit All Ready** cannot approve changes; open each held task from there to review it.

##### Committing together with a task in progress

If a finished task overlaps TSK-Y, which is still in progress, and the changes cannot be separated, you can register the whole finished task to go into the commit of TSK-Y. Registering commits nothing, and the task stays `ready`.

```bash
npx agent-context-memory commit --commit=TSK-K7M2QX --with=TSK-P4R8ZN                    # Show the overlap and the approval code
npx agent-context-memory commit --commit=TSK-K7M2QX --with=TSK-P4R8ZN --approve=<code>   # Register the joint commit
npx agent-context-memory commit --commit=TSK-P4R8ZN                                      # Once TSK-P4R8ZN is ready, review the changes of both tasks
npx agent-context-memory commit --commit=TSK-P4R8ZN --approve=<code>                     # Make one commit and complete both tasks
npx agent-context-memory commit --commit=TSK-K7M2QX --with=none                          # Cancel the registration
```

- `--all` skips the waiting task, and the other task once it is ready. Remaining tasks are committed as usual.
- Pausing the other task or completing it separately ends the wait and shows a notice. Resuming the waiting task also ends it.
- You cannot register tasks that can be committed separately, a parent and its subtask, or a task that is already waiting for another commit.
- The registration stays in the SQLite store on this computer and is never synced. In the viewer, use **Commit Later with TSK-Y** and **Stop Waiting** in the commit window.

A code is valid only for the displayed content and HEAD. If a file or HEAD changes, ACM commits nothing and shows the new content. Files without recorded line ranges, such as bundles and files from large bulk edits, can be approved as a whole only when the recorded shell edits lead to the current content without a gap. Approval does not work with batch commits (`--all`). Agents can see the code too, so it does not prove that a person reviewed the change. The governance rules tell agents to approve only after showing the changes to you and getting your consent.

### Knowledge Capture &amp; Reuse (Patterns · ADRs)

L2 knowledge pays off only when it is both recorded and found again, so ACM prompts for both at points where the task record already describes the work:

- **Direct links** — On start/resume, SQLite and Markdown show up to five direct links (task codes in titles, purposes or results in either direction, pattern tags and ADR task links) plus an overflow count. If needed, use `acm task show <code>` or `acm_task_list` with `idOrCode` for one task. Direct links take priority, with at most five records including suggestions. JSON/MCP separates `relatedRecords` (code, title, relations only) from keyword-based `knowledgeHints`.
- **Task start**: when a task switches to `in_progress` (`acm task add/update`, MCP `acm_task_upsert`), ACM searches patterns and ADRs with the task title keywords and prints up to 3 related records. Nothing is printed when nothing matches.
- **Completion and commit**: when a task switches to `ready` and after `acm commit`, ACM reads the task's Purpose, Results, and Targets and flags pattern or ADR candidates together with the signals it found. The agent judges the flag, proposes a draft record to you, and records it only after you approve, linked to the task (`acm pattern add --tag=TSK-X`, `acm adr add --task=TSK-X`).
- **Stalled knowledge**: `acm stats` (and MCP `acm_status`) warns when 20 or more tasks were completed since the last pattern or ADR, and lists recent completed tasks that look worth recording.
- **Usage**: `acm stats` and the viewer's detail pane show how often patterns and ADRs appeared in search results, were suggested at task start, and were opened. `acm stats` also lists patterns that have not been opened or edited for `retention.stalePatternDays` days (default 180, `-1` turns it off). It only lists them and never archives or deletes anything. Counts stay in the SQLite store on this computer and are never synced. Viewing a record in the viewer and global patterns are not counted.

| Record | Record it for | Not for |
| --- | --- | --- |
| Pattern `P-*` | Debugging that found a root cause, problems that recur, solutions or workarounds reusable elsewhere | Typo fixes, one-off bugs, fixes whose cause stayed unknown, plain features |
| ADR `LOG-*` | Decisions that change configuration systems, architecture, storage or directory structure, schemas, dependencies, or public interfaces | Routine features, bug fixes, refactors, documentation |

```text
[L2 Candidate] TSK-AB12CD ADR (LOG-) candidate - signals: structural/config decision (dependency, schema), config/structure files (package.json)
  -> Judge it by governance sections 3/4, propose a draft record to the user, and record only after approval (acm pattern add --tag=TSK-AB12CD / acm adr add --task=TSK-AB12CD).
```

Flags come from keywords and changed paths, so they are hints for the agent to judge, not decisions. Changed paths or a broad change alone never make an ADR candidate, and tasks already linked to a pattern or ADR, as well as release or version-bump tasks, are not flagged.

<br/>

### Task Groups &amp; Subtasks

Split large, multi-phase work into a parent task with subtasks (one level deep) so progress rolls up under one card.

- **Parent & Subtasks**: Create subtasks with `--parent=<parentCode>` (`parentCode` in MCP `acm_task_upsert`). `acm task show <parent>` and `acm task list` display subtask progress such as `[2/3]`, and a parent cannot be deleted while any subtask is `in_progress` or `ready`. A parent also cannot be committed or completed until every subtask is done; detach a follow-up subtask with `acm task update <code> --parent=none`.
- **Subtask order**: Change it with `acm task reorder`, MCP `acm_task_reorder`, or by dragging subtasks in the viewer's parent task details.
- **Groups**: Use `--group=<name>` to label related tasks, and filter with `acm task list --group=<name>` or `--parent=<code>`.
- **Viewer**: Switch between group and list views to see parent cards as collapsible trees with progress bars, and jump from a subtask to its parent through the breadcrumb above the title. Select the group name beside its total task count to see all tasks in that group. The list filter also lets you combine a group with a status.
- **Task references**: Follow task codes in the title, purpose, or results. Expand “Tasks referencing this task” for incoming links. Related records on tasks show patterns and ADRs only.

```bash
acm task add "Payment module" --group=payments
acm task add "Phase 1: API client" --parent=K7M2 --group=payments --targets=src/pay/client.js,src/pay/types.js
acm task list --parent=K7M2
```

<br/>

### Task Hygiene &amp; Safe State-Based Deletion

> [!IMPORTANT]
> **State Guard & Non-Revert Guarantee**: Only `todo`, `paused`, and `done` tasks can be deleted. `in_progress` and `ready` tasks are strictly blocked (switch to `paused` or `todo` first). Deleting a task removes **only the ACM tracking record**—it never reverts code edits or Git commits.

- **Explicit Confirmation Gates**: CLI `task delete` prompts interactively unless `-y` / `--yes` is passed; MCP `acm_task_delete` returns a `requiresConfirmation` preview unless `confirm: true` is provided; the viewer displays dedicated `Delete` and `Mark Done` confirmation modals.

- **Cleanup Suggestion Engine**: `acm compact`, `acm task list`, `acm_status`, and the viewer banner suggest comparing tasks with identical normalized titles to completed work. References and similar titles alone do not trigger a match. Suggestions also cover empty `paused` tasks without results or targets and inactive tasks (14 days for `in_progress`, 30 for `todo` or `paused`). `ready` and `done` tasks are excluded from cleanup. You can dismiss the viewer banner without changing the tasks.

- **Archive a Done Task Early**: In SQLite projects, choose **Move to Archive** in the viewer's task details menu instead of waiting for the retention period. Tasks awaiting push and parents with unfinished subtasks are not moved.

- **Zero-Drift SQLite Default**: With `storage.markdownProjection: false`, ACM avoids duplicate Markdown drift. Export Markdown anytime via `acm export --format=md`, opt into live projection via `--markdown-projection` or `acm config set storage.markdownProjection true`, or use `--storage=markdown` / custom `registerProvider()` adapters.

### External Shadow Mirror, Global Store &amp; Cross-Project Search

- **External Shadow Mirror (`~/.acm/mirrors/<projectId>/`)**: Automatically writes SHA-256 verified atomic JSON snapshots (`snapshot.json`, `manifest.json`, and `history/` rotation up to `mirror.maxHistory`) whenever SQLite records change or Markdown files show a newer mtime. Protects against empty accidental overwrites, falls back to `history/` if `snapshot.json` is corrupted, and survives project folder deletion (`acm init --restore-mirror`).
- **Global Common Patterns (`~/.acm/global/`)**: Stores reusable cross-project patterns (`scope: 'global'`) in `memory.db` (or atomic `patterns.json` fallback) with lazy read-only guards (never creating empty DBs or directories on read) and explicit `acm pattern promote` / `acm pattern delete --global` workflows. Global patterns are never leaked into project `acm sync` (`acm-memory`) team branches.
- **Daemonless Cross-Project Search &amp; External DB (`--external-db`)**: `acm search --all-projects` and MCP `acm_search` (`searchScope: 'all'`) scan the live project store, `~/.acm/global/`, and `~/.acm/mirrors/*` in a single pass with unified scoring and `uid` deduplication (`project > global > mirror`)—zero background daemons required. `--external-db` or `acm config set storage.dbPath <path|default|external>` moves the project SQLite DB outside the repository (`~/.acm/projects/<projectId>/memory.db` by default) with non-destructive snapshot migration.
- **Korean search**: Korean search words of two or more syllables also match words with particles attached. Searching `로그인` also finds `로그인을` and `로그인이`, with exact matches listed first. English words also match when Korean text follows directly: searching `DB` finds `DB를` and `DB가`, but not other words such as `dbx`. Single Korean syllables and numbers match whole words only.
- **3-Axis Secret Scrubber Policy**: Local external mirrors default to raw preservation (`mirror.autoScrub: false`) for full fidelity on local recovery, whereas team Git sync (`sync.autoScrub: true`) and online cloud sync (`online.autoScrub: true`) default to automatic secret redaction—each independently controllable via `--scrub` / `--no-scrub` or `acm config set`.

<details>
<summary><strong>Three-Tier &amp; External Store Mapping (SQLite, External DB, Shadow Mirror &amp; Global Store)</strong></summary>

<br/>

| Tier / Store | SQLite Store (Default) | Markdown / External Path | Purpose |
| :--- | :--- | :--- | :--- |
| **L0 (Core Rules)** | `.agents/acm/config.json` | Entry Pointer (`AGENTS.md`, or an existing `CLAUDE.md` / `GEMINI.md`; `@AGENTS.md` bridges otherwise)<br>`.agents/acm/ACM_GOVERNANCE.md` | 3-line Activation Guard pointer in entry file; agents read only the config-composed marker block of `.agents/acm/ACM_GOVERNANCE.md` every session, and its ADR/pattern Canonical Spec only on demand. |
| **L1 (Working Memory)** | `tasks` + `memory_fts` | `.agents/acm/task/task.md` (**<= 5KB**)<br>Optional `--external-db` (`~/.acm/projects/<id>/memory.db`) | Active, paused, and `[Ready]` tasks (`TSK-XXXXXX` or legacy `TSK-{N}`), multi-agent lease locks, and 3-element pre-commit checks. |
| **L2 (Project Knowledge)** | `patterns` + `adrs` + FTS5 BM25 | `.agents/acm/memory/patterns-index.md`<br>`.agents/acm/memory/patterns/P-XX-*.md`<br>`.agents/acm/memory/project-changelog.md` | Project reusable fixes (`P-XXXXXX`) and macro ADRs (`LOG-XXXXXX`). Searchable within a token budget via `acm search` or MCP, with `supersedes` chains. |
| **L3 (Archive)** | `tasks (status='done')` + `sync_log` | `.agents/acm/task/task-completed.md`<br>`.agents/acm/memory/archive/` | Completed tasks with verified commit SHAs, orphan-branch sync logs, and optional yearly JSONL cold archives (`tasks-YYYY.jsonl`). |
| **Global Store** | `~/.acm/global/memory.db` (`patterns.json` fallback) | `~/.acm/global/` (`ACM_HOME` supported) | Workspace-independent reusable patterns (`scope: 'global'`) shared across all projects on your machine. |
| **Shadow Mirror** | `~/.acm/mirrors/<projectId>/snapshot.json` | `manifest.json` + `history/snapshot-*.json` | External SHA-256 verified recovery mirror and cross-project daemonless search index for each project. |

</details>

<br/>

---

<br/>

<h2 id="cloud-sync">6. Multi-PC Online Sync (<code>acm cloud</code>)</h2>

ACM stays 100% local-first by default. When you work across multiple computers (such as office and home PCs), you can **opt in** to `acm cloud` to sync SQLite or Markdown memories, `config.json`, and optional custom agent rules/skills over free online storage—without paid servers or polluting your project's Git repository.

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Private GitHub Vault (<code>github-vault</code>)</strong><br/>
      <code>acm cloud setup --provider=github-vault</code><br/><br/>
      Automatically creates or links a dedicated <strong>private</strong> repository on your GitHub account (default: <code>&lt;user&gt;/acm-memory-vault</code>).<br/><br/>
      &#8226; Strictly blocks public repositories (<code>REPO_PUBLIC_FORBIDDEN</code>)<br/>
      &#8226; Supports <code>ACM_GITHUB_TOKEN</code>, <code>gh auth login</code>, or <code>--token</code><br/>
      &#8226; Isolates tokens in <code>~/.acm/credentials.json</code> (mode <code>0600</code>)<br/>
      &#8226; Never touches your project repository's Git branches
    </td>
    <td width="50%" valign="top">
      <strong>Local Cloud Sync Folder (<code>local-folder</code>)</strong><br/>
      <code>acm cloud setup --provider=local-folder --folder=...</code><br/><br/>
      Syncs project snapshots through an existing OneDrive, Google Drive, iCloud, or Dropbox sync folder on your machine.<br/><br/>
      &#8226; Zero API tokens or GitHub scopes required<br/>
      &#8226; Isolates per-PC folder paths in <code>~/.acm/machine.json</code><br/>
      &#8226; Stores revisioned snapshots and manifests cleanly per <code>projectId</code><br/>
      &#8226; Works identically for both Git and Non-Git projects
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <strong>Google Drive App Data (<code>google-drive</code>)</strong><br/>
      <code>acm cloud setup --provider=google-drive</code><br/><br/>
      Signs in through your browser (OAuth PKCE, loopback redirect) and stores snapshots only in the hidden ACM <code>appDataFolder</code> of your Google Drive.<br/><br/>
      &#8226; Requests only the <code>drive.appdata</code> scope: ACM cannot see or change your other Drive files<br/>
      &#8226; npm installs include ACM's default OAuth client, so no Google Cloud setup is needed; you can still bring your own Desktop client via <code>ACM_GDRIVE_CLIENT_ID</code> / <code>ACM_GDRIVE_CLIENT_SECRET</code> or <code>--client-id</code> / <code>--client-secret</code> (see <a href="#gdrive-setup">Google Drive setup</a>)<br/>
      &#8226; The refresh token is stored only in <code>~/.acm/credentials.json</code> (mode <code>0600</code>); <code>config.json</code> keeps just the account email<br/>
      &#8226; <code>--no-browser</code> prints the sign-in URL instead of opening a browser (5-minute timeout)<br/>
      &#8226; ACM has no server or telemetry; your Google data moves only between your PC and your own Drive (see the <a href="https://acm.rockbeider.dev/privacy/">Privacy Policy</a>)
    </td>
  </tr>
</table>

<br/>

```bash
# On PC A (initial setup & push)
npx agent-context-memory cloud setup
npx agent-context-memory cloud push

# On PC B (link existing remote project slot & pull)
npx agent-context-memory cloud setup --provider=github-vault --project-id=my-app
npx agent-context-memory cloud pull

# Inspect sync revision & remote project slots anytime
npx agent-context-memory cloud status
npx agent-context-memory cloud list

# Compare local vs. remote (records, shared config, custom files) before pushing or pulling
npx agent-context-memory cloud diff --direction=pull

# (github-vault) Use vault branches as profiles
npx agent-context-memory cloud branch list
npx agent-context-memory cloud branch create --empty --switch   # name issued: <projectId>--<code>
npx agent-context-memory cloud branch switch main

# (any provider) Keep separate copies of this project's memory as profiles
npx agent-context-memory cloud profile list
npx agent-context-memory cloud profile create --name="Experiment"
npx agent-context-memory cloud profile switch K7M29A
```

<br/>

<details id="gdrive-setup">
<summary><strong>Google Drive setup (OAuth client)</strong></summary>

<br/>

Packages installed from npm include ACM's default OAuth client, so `npx agent-context-memory cloud setup --provider=google-drive` works without any Google Cloud configuration. Bring your own client only when you install from the Git `dist` branch, which never bundles a client, or when you want to use your own Google Cloud project. An explicit client (`--client-id` or `ACM_GDRIVE_CLIENT_ID`) always takes precedence over the default one. If no client is available, `acm cloud setup --provider=google-drive` (including `--dry-run`) stops with `GDRIVE_CLIENT_MISSING`.

To bring your own client:

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project and enable the **Google Drive API**.
2. Configure the **OAuth consent screen** and add the scope `https://www.googleapis.com/auth/drive.appdata`.
3. Under **Credentials**, create an **OAuth client ID** with application type **Desktop app**, then copy its Client ID and Client Secret. Google does not treat a Desktop client secret as confidential (ACM also uses PKCE); the refresh token is the real secret.
4. Provide the client on each PC, then run setup:

```bash
# macOS / Linux
export ACM_GDRIVE_CLIENT_ID="1234567890-abc.apps.googleusercontent.com"
export ACM_GDRIVE_CLIENT_SECRET="GOCSPX-..."
# Windows PowerShell
$env:ACM_GDRIVE_CLIENT_ID = "1234567890-abc.apps.googleusercontent.com"
$env:ACM_GDRIVE_CLIENT_SECRET = "GOCSPX-..."

npx agent-context-memory cloud setup --provider=google-drive
# or pass the client explicitly / print the URL instead of opening a browser
npx agent-context-memory cloud setup --provider=google-drive --client-id=<id> --client-secret=<secret> --no-browser
```

- **Publish your own app to production.** While the consent screen's publishing status is **Testing**, only listed test users can sign in and Google expires refresh tokens after **7 days**, so sync stops with `AUTH_REQUIRED` and setup must be run again. Set the publishing status to **In production** for long-lived sign-in.
- **Each PC signs in once.** Tokens live in each machine's `~/.acm/credentials.json`; on the second PC run setup with the same client and choose the existing project slot.
- **Where the data lives.** `appDataFolder` is hidden from the Drive UI. Removing ACM's connection or its hidden app data under Google Drive **Settings > Manage apps** permanently deletes the synced snapshots, so pull or back up first.
- **Concurrent pushes.** The Drive API has no conditional write. ACM uploads the new revision first, re-checks the `head.json` version, and only then updates `head.json` (detected changes fail with `CONFLICT` and are retried), but a short race window remains between that re-check and the update. Avoid pushing the same project from two PCs at the same moment.
- **Signing out.** `acm cloud logout --provider=google-drive` removes the refresh token from this machine only; your other PCs keep syncing. Add `--revoke` to also revoke ACM's access in your Google account. Google revokes the whole grant, so every PC that uses the same Google account must run setup again. If the revoke request fails (for example, while offline), the local token is still removed; you can then revoke access manually at [myaccount.google.com/permissions](https://myaccount.google.com/permissions).

</details>

<br/>

### `acm mirror` vs. `acm sync` vs. `acm cloud`

| Dimension | `acm mirror` (Local External Mirror) | `acm sync` (Team Git Sync) | `acm cloud` (Multi-PC Online Sync) |
| :--- | :--- | :--- | :--- |
| **Primary Purpose** | Protect against folder deletion &amp; index cross-project search locally | Share team-wide patterns, ADRs, and finished work | Carry your personal/multi-PC workspace between machines |
| **Storage Location** | `~/.acm/mirrors/<projectId>/` (or `mirror.dir`) | Project Git orphan branch (`acm-memory`) | Dedicated private GitHub vault, Google Drive `appDataFolder`, or local cloud sync folder |
| **Project Git Impact** | Zero impact (works outside Git; external to project) | Pushes an isolated orphan branch to project `origin` | Zero impact on project Git history (works in Non-Git folders too) |
| **Synced Data** | Full project snapshot (`tasks`, `patterns`, `adrs`, `configSnapshot`) | Shared project patterns, ADRs, and `done` tasks only (excludes `global`) | Full memory (including `todo` / `in_progress` / `ready`), `config.json`, optional custom rules |
| **Safety &amp; Scrubber** | SHA-256 + `history/` rotation + empty-overwrite guard; default raw (`mirror.autoScrub: false`, `--scrub` opt-in) | `GIT_INDEX_FILE` plumbing + outbound Secret Scrubber (`sync.autoScrub: true`) | Record-level LWW merge with field-level merge for records edited on both sides, SHA-256 verification, pre-pull `.zip` backup, root-rule guard, Secret Scrubber (`online.autoScrub: true`) |

<details>
<summary><strong>Security, Backup &amp; Conflict Guarantees</strong></summary>

<br/>

- **Strict Private Vault Enforcement**: `github-vault` rejects any public target repository before uploading so private context never leaks publicly.
- **Out-of-Repo Credential & Path Isolation**: Tokens (`~/.acm/credentials.json`, `0600`), per-machine sync folder paths (`~/.acm/machine.json`), global patterns (`~/.acm/global/`), shadow mirrors (`~/.acm/mirrors/`), and default external DBs (`~/.acm/projects/`) stay outside project directories (`ACM_HOME` override supported) and accidental staging is flagged by `acm audit`.
- **Outbound Secret Scrubber Policies**: Sensitive keys and tokens in records and optional custom config files are redacted automatically before `acm sync` and `acm cloud` uploads (`--no-scrub` to disable), while local external shadow mirrors preserve raw records by default (`--scrub` or `mirror.autoScrub: true` to redact). Redaction covers private keys, JWTs, tokens from common services (AWS, GitHub, GitLab, npm, Stripe, Google, Slack, OpenAI, Anthropic), and assignments such as `NPM_TOKEN=...` or `"password": "..."`. References such as `${env:GITHUB_TOKEN}` are kept. Secrets written in plain sentences, values shorter than 8 characters, and quoted values with spaces or non-ASCII characters are not detected.
- **Pre-Pull Backups & Root Rule Guard**: `acm cloud pull` creates `.acm-backup-cloud-*.zip` before applying remote changes (`--no-backup` to skip) and protects Git-tracked root rule files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.windsurfrules`) from accidental overwrite unless `--apply-root-rules` is passed.
- **Record-Level LWW & SHA-256 Verification**: Snapshots verify payload checksums and default to Last-Write-Wins merging (`--strategy=merge`), with `--strategy=replace` available when an exact remote mirror is desired.
- **Field-Level Merge for Records Edited on Two PCs**: With SQLite storage, ACM keeps the last seen remote content in `.agents/acm/local/cloud-sync/`. When both PCs edited the same record since then, fields changed on only one side are all kept. Fields changed differently on both sides use the latest edit, and the discarded value is reported (`fieldConflicts`). Status, commit, and completion fields move together, as do parent fields. If one side deleted the record, the latest edit decides and the result is reported as a conflict. The first sync after upgrading has no saved content to compare with, so it uses record-level LWW. Merges that involve Markdown storage also stay record-level.
- **Diff & Choose Before Push/Pull**: In an interactive terminal, `acm cloud push`/`pull` (merge) first show how local and remote differ (changed fields and edit times per record, shared config keys, line-level changes in custom config files) and let you pick `all local / all remote / item by item / newer wins`. The recommended side is local for push and remote for pull, or auto-merge (`newer`) when a record can be merged field by field; `local` and `remote` replace the whole record. Records that exist on only one side are always merged automatically. Choosing the older side bumps that record's edit time so the choice survives later merges on other PCs. Non-interactive runs (`--json`, `--non-interactive`, MCP) keep the previous behavior (records: newer wins; config/files: by direction) and accept `--prefer=local|remote|newer`.
- **github-vault Branch Profiles**: `acm cloud branch` manages vault branches like profiles. Profile names are never typed: `create` issues a unique `<projectId>--<6-char code>` name (e.g. `my-app-1a2b3c4d--K7M29A`), `list` shows the default/current branches and this project's profiles (`--all` for every branch), and `switch`/`delete` without a name let you pick from a list in an interactive terminal. Actions: `create` (copy the current branch or `--empty`), `switch` (back up, then replace local memory with the branch slot; local data is kept when the slot does not exist yet), `reset` (remove only this project's slot, or `--all` to force the whole branch back to an empty initial commit), and `delete` (not the current or default branch). Data-changing actions ask for confirmation and need `--yes` when non-interactive.
- **Cloud Profiles on Every Provider**: `acm cloud profile` keeps separate copies of this project's memory on github-vault, google-drive, and local-folder alike. IDs are issued automatically (6-char code) and `default` is the original slot. Actions: `list`, `create` (empty, or `--from=<id>` to copy), `clone`, `rename --name=`, `switch`, `reset` (empty the profile's remote data), and `delete` (not the default or current profile). `push`/`pull` always target the current profile. Switching is **not** a merge pull: ACM backs up local files, then replaces local memory with the target profile (kept as is when the profile is empty), so local changes you have not pushed to the current profile remain only in the backup. On github-vault, profiles are the same branches that `acm cloud branch` manages, so both commands see each other's switches. The Cloud Sync screen of every viewer (browser, VS Code sidebar and editor tab, MCP App) shows a profile card for the current project, apart from other remote projects, and confirms switch/reset/delete with the expected effect before applying it.

</details>

<br/>

---

<br/>

<h2 id="mcp-server">7. Stdio MCP Server (<code>acm mcp</code>)</h2>

Expose 18 structured tools and the `ui://acm/viewer.html` MCP App resource over standard newline-delimited stdio JSON-RPC 2.0—with zero background daemons or extra packages (diagnostics log strictly to `stderr`).

```bash
# Print ready-to-paste client configs (recommendedNpx, globalCli, globalMultiWorkspace, vscodeProject, localNodeScript)
npx agent-context-memory mcp --print-config
npx agent-context-memory mcp --print-config --json

# Sync Antigravity plugin or multi-IDE MCP configs non-destructively
npx agent-context-memory mcp --sync-plugin --ide=antigravity --dedupe-global
npx agent-context-memory mcp --sync-plugin --ide=vscode,cursor,claude,windsurf

# Run stdio MCP server directly
npx agent-context-memory mcp --root=/path/to/project --lang=ko
```

```json
{
  "mcpServers": {
    "agent-context-memory": {
      "command": "npx",
      "args": ["-y", "agent-context-memory@latest", "mcp"],
      "env": {
        "ACM_ROOT_DIR": "/path/to/your/project"
      }
    }
  }
}
```

> [!TIP]
> **Multi-Workspace Sessions**: Omit fixed `ACM_ROOT_DIR` / `--root` and pass `rootDir` on individual MCP tool calls (or let MCP `roots/list`-capable hosts auto-select the active workspace for `acm_viewer`). For VS Code (`.vscode/mcp.json`), run `acm mcp --sync-plugin --ide=vscode` to merge the `servers` schema with `type: "stdio"`.

<details>
<summary><strong>Alternative MCP Configs (Global CLI, Global Multi-Workspace &amp; VS Code)</strong></summary>

<br/>

**Global CLI (`globalCli`)** — instant startup with zero `npx` resolution overhead after `npm install -g agent-context-memory`:

```json
{
  "mcpServers": {
    "agent-context-memory": {
      "command": "acm",
      "args": ["mcp"]
    }
  }
}
```

**Global Multi-Workspace (`globalMultiWorkspace`)** — pass `rootDir` per tool call or resolve via MCP `roots/list`:

```json
{
  "mcpServers": {
    "agent-context-memory": {
      "command": "npx",
      "args": ["-y", "agent-context-memory@latest", "mcp"]
    }
  }
}
```

**VS Code Project (`.vscode/mcp.json`)** — Copilot Chat MCP Apps webview (`acm_viewer`):

```json
{
  "servers": {
    "agent-context-memory": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "agent-context-memory@latest", "mcp"]
    }
  }
}
```

</details>

<details>
<summary><strong>Multi-IDE Sync Options &amp; Target Config Paths (<code>acm mcp --sync-plugin</code>)</strong></summary>

<br/>

Safely merges `agent-context-memory` into existing IDE configs without overwriting unrelated servers. Malformed JSON files are never overwritten (`parse_error`), and `--dedupe-global` saves a timestamped `.acm-backup-*.json` copy before removing duplicates.

| Option / Env Var | Values / Default | Description |
| :--- | :--- | :--- |
| `--ide=<targets>` | `antigravity`, `vscode`, `cursor`, `claude`, `windsurf`, `all` (default: `antigravity`) | Comma-separated target IDE(s) |
| `--scope=<scope>` | `project` \| `global` | Overrides scope (`vscode` &amp; `claude` default `project`; `cursor` defaults `global`; `windsurf` is `global` only) |
| `--dedupe-global` | Flag (`antigravity` only) | Backs up and removes duplicate `agent-context-memory` from `~/.gemini/config/mcp_config.json` |
| `--dry-run` / `--json` | Flags | Preview target paths and merged JSON without writing / output structured JSON |
| `ACM_SKIP_PLUGIN_SYNC=1` | Env var | Skips automatic sync of existing Antigravity plugins during `acm update` (auto-skipped in CI) |

| IDE | `project` Scope Path | `global` Scope Path | Notes |
| :--- | :--- | :--- | :--- |
| **Antigravity IDE** | — | `~/.gemini/config/plugins/agent-context-memory/{plugin.json,mcp_config.json}` | Refreshed automatically on `acm update` when already installed |
| **VS Code** | `.vscode/mcp.json` | OS User `Code/User/mcp.json` | Uses `servers` schema with `"type": "stdio"` |
| **Cursor** | `.cursor/mcp.json` | `~/.cursor/mcp.json` | Default scope: `global` |
| **Claude Code** | `.mcp.json` | `~/.claude.json` | Default scope: `project` |
| **Windsurf** | — | `~/.codeium/windsurf/mcp_config.json` | `global` scope only |

</details>

<br/>

### MCP Tools Reference (18 Tools)

All 18 tools accept an optional `rootDir` argument (absolute path) for multi-workspace targeting.

| Tool | Key Arguments | Purpose |
| :--- | :--- | :--- |
| `acm_status` | `rootDir` | Inspect storage provider, external DB status, `~/.acm/global/` summary, legacy runtime check, record counts, active tasks, commits not recorded as done, cleanup suggestions, Git state, and sync status |
| `acm_search` | `query` (req), `kind`, `searchScope` (`project\|global\|all`), `includeGlobal`, `projectId`, `limit`, `tokenBudget`, `detail` (`summary\|full`), `rootDir` | Run FTS5 BM25 search across current project, `~/.acm/global/`, and `~/.acm/mirrors/*`. Returns summaries by default and complete records with `detail: 'full'`. `tokenBudget` limits the whole response (2.5 characters per token), and results that do not fit are counted in `omittedByBudget`. An empty response already takes about 50 tokens, more with `global`/`all` scope |
| `acm_task_list` | `idOrCode`, `status`, `includeDone`, `parentCode`, `groupName`, `rootDir` | List working memory tasks (`todo\|in_progress\|ready\|done\|paused`), or pass `idOrCode` for one task with up to five direct links |
| `acm_session_archive` | `action`, `policy`, `idOrCode`, `agent`, `sessionId`, `kind`, `file`, `fields`, `confirm`, `review`, `rootDir` | Manage local copies and prepare sanitized text |
| `acm_task_transcript` | `idOrCode`, `agent`, `sessionId`, `search`, `caseSensitive`, `limit`, `cursor`, `rootDir` | Read or search a linked local conversation |
| `acm_task_checkpoint` | `idOrCode`, `patch`, `limit`, `handoff`, `rootDir` | Read or update SQLite checkpoints or prepare a handoff |
| `acm_task_reorder` | `parentIdOrCode`, `orderedIds`, `moveId`, `beforeId`, `afterId`, `index`, `reset`, `rootDir` | Reorder subtasks or reset their order |
| `acm_task_upsert` | `idOrCode`, `title`, `status`, `purpose`, `results[]`, `targets[]`, `groupName`, `parentCode`, `owner`, `scope`, `skipValidation`, `rootDir` | Create or update a task; `ready` enforces `purpose`, `results`, and `targets` unless `skipValidation: true`. `done` cannot be set here |
| `acm_task_complete` | `idOrCode` (req), `completionType` (`commit\|manual\|parent`), `commitSha`, `reason`, `approved`, `rootDir` | Mark a task `done` outside `acm commit`. `commit` needs a `ready` task and an existing `commitSha`, `manual` needs `approved: true` and a `reason`, and `parent` needs `approved: true` with all subtasks done. The type is inferred when omitted |
| `acm_task_delete` | `idOrCode` (req), `confirm`, `rootDir` | Delete `todo`/`paused`/`done` tracking record only; returns `requiresConfirmation` preview when `confirm` is omitted |
| `acm_pattern_save` | `title` (req), `category`, `summary`, `symptom`, `solution`, `relatedFiles[]`, `tags[]`, `supersedesCode`, `supersedesUid`, `author`, `scope` (`shared\|local\|global`), `rootDir` | Save or update a learned pattern (`P-XXXXXX`) in project store or `~/.acm/global/` (`scope: 'global'`) with `supersedes` chaining |
| `acm_pattern_get` | `idOrCode` (req), `scope` (`auto\|project\|global`), `rootDir` | Fetch a full pattern record by UID, code, or 3–5 char prefix (defaults to `auto`: project first, then `~/.acm/global/`) |
| `acm_adr_add` | `title` (req), `date`, `summary`, `relatedArea`, `relatedTaskCode`, `branch`, `context`, `decision`, `impact`, `author`, `scope`, `rootDir` | Record a macro Architecture Decision Record (`LOG-XXXXXX`) |
| `acm_sync` | `direction`, `dryRun`, `branch`, `remote`, `autoScrub`, `rootDir` | Sync shared project memories with Git orphan branch `acm-memory` (excludes global patterns; outbound Secret Scrubber enabled) |
| `acm_compact` | `dryRun` (default `true`), `doneTaskFtsDays`, `syncLogMaxRows`, `vacuum`, `exportArchive`, `rootDir` | Archive aged done tasks, prune `sync_log`, and run FTS5 optimize + WAL truncate + `VACUUM` |
| `acm_viewer` | `tab`, `status`, `scope`, `query`, `readOnly`, `rootDir` | Open interactive MCP App UI (`ui://acm/viewer.html`) in IDE side pane / sidebar (text fallback for non-UI clients) |
| `acm_viewer_data` | `action` (req), `tab`, `status`, `scope`, `query`, `kind`, `idOrCode`, `limit`, `payload`, `rootDir` | App-only data bridge (`visibility: ['app']`) powering live reads, mirror/global overview, cross-project pattern/search scopes, task actions, cloud sync, and compact inside `acm_viewer` |
| `acm_cloud_sync` | `action`, `strategy`, `dryRun`, `includeCustomConfig`, `applyRootRules`, `force`, `direction`, `prefer`, `choices`, `branch`, `allBranches`, `fromBranch`, `emptyBranch`, `createIfMissing`, `switchAfterCreate`, `resetAll`, `profileId`, `displayName`, `fromProfile`, `confirm`, `noBackup`, `rootDir` | Inspect status, list remote projects, compare local vs. remote (`diff`), push, or pull with `prefer` / per-item `choices`, manage github-vault branch profiles (`branch_list` / `branch_create` / `branch_switch` / `branch_reset` / `branch_delete`; profile names are issued automatically as `<projectId>--<code>`, so `branch_create` takes no name), and manage common profiles on every provider (`profile_list` / `profile_create` / `profile_clone` / `profile_rename` / `profile_switch` / `profile_reset` / `profile_delete`; IDs are issued automatically). Data-changing branch and profile actions need `confirm: true` (`github-vault` / `google-drive` / `local-folder`) |

<br/>

---

<br/>

<h2 id="cli-reference">8. Complete CLI Reference</h2>

All DB commands support `--json` for machine-readable output and `--stdin` to pipe JSON payloads cleanly without shell quoting problems. Commands below work identically via `acm <cmd>` (global CLI) or `npx agent-context-memory <cmd>`.

```bash
# Daily essentials
npx agent-context-memory status                               # preview task groupings (or Memory Viewer outside Git)
npx agent-context-memory commit                               # commit all [Ready] tasks individually & archive
npx agent-context-memory pull                                 # safe 3-Way hybrid remote pull
npx agent-context-memory audit                                # pre-push check (temp files, *.db leaks, conflicts)

npx agent-context-memory task list                            # list active tasks (+ Task Hygiene suggestions)
npx agent-context-memory task add "Implement OAuth" --status=in_progress --owner=agent-1
npx agent-context-memory task delete K7M2 --yes               # todo/paused/done only; never reverts code/Git
npx agent-context-memory search "atomic commit" --all-projects --budget=1500 --json
```

<br/>

<details>
<summary><strong>8.1 Core &amp; Git Workflow Commands (<code>init</code>, <code>update</code>, <code>uninstall</code>, <code>status</code>, <code>commit</code>, <code>pull</code>, <code>resolve</code>, <code>audit</code>)</strong></summary>

<br/>

```bash
# Install templates and initialize (auto-discovers local, shadow mirror, or Git backups)
npx agent-context-memory init [path] [options]
npx agent-context-memory init --external-db --lang=ko
npx agent-context-memory init --restore-mirror

# Non-destructively upgrade/migrate project to global engine mode while preserving user data,
# [KEEP] files & custom rules; cleans v1 / scripts/acm/ / .agents/acm/runtime/ & unmodified package.json scripts,
# updates local MCP configs, seeds shadow mirror, and refreshes existing Antigravity plugin
npx agent-context-memory update [path] [--external-db[=<path>]] [--mirror|--no-mirror] [--non-interactive] [--force]

# Back up and safely remove ACM files (alias: remove; shadow mirror preserved unless --purge-mirror)
npx agent-context-memory uninstall [path] [options]
npx -y agent-context-memory uninstall --non-interactive --backup-target=local
npx -y agent-context-memory uninstall --non-interactive --purge-mirror

# Check Git installation and repository status
npx agent-context-memory check-git

# Preview task file groupings & one-line compact summary
npx agent-context-memory status
npx agent-context-memory status --compact

# Commit [Ready] tasks atomically (supports index, full ID, or 3-5 char prefix)
npx agent-context-memory commit
npx agent-context-memory commit --commit=K7M2
npx agent-context-memory commit --commit=K7M2 --approve=<code>   # Approve held changes after review
npx agent-context-memory commit --commit=K7M2 --type=fix         # Set the commit type instead of inferring it (--scope for the scope)
npx agent-context-memory commit --json                          # Commit and print one JSON result (add --dry-run to preview)

# Safely pull and resolve remote changes (3-Way hybrid merge, Git only)
npx agent-context-memory pull
npx agent-context-memory pull --check
npx agent-context-memory pull --dry-run
npx agent-context-memory resolve

# Pre-push hygiene audit
npx agent-context-memory audit
```

</details>

<details>
<summary><strong>8.2 Local, Global &amp; Cross-Project DB Commands (<code>id</code>, <code>task</code>, <code>pattern</code>, <code>adr</code>, <code>search</code>, <code>--stdin</code>)</strong></summary>

<br/>

```bash
# Generate collision-free 6-char short IDs (--count=1..20)
npx agent-context-memory id task
npx agent-context-memory id pattern --count=3
npx agent-context-memory id adr --json

# Task lifecycle, multi-agent leases, completion, and safe deletion
npx agent-context-memory task list --status=ready --json
npx agent-context-memory task list --all
npx agent-context-memory task show K7M2
npx agent-context-memory task update K7M2 --status=ready \
  --purpose="Add OAuth2 PKCE login flow" \
  --result="Added PKCE verifier and callback verification" \
  --target="src/auth/oauth.js"
npx agent-context-memory task complete K7M2 --sha=a1b2c3d             # [Ready] task whose commit already exists
npx agent-context-memory task complete K7M2 --reason="Research only" --approved   # without a commit, after the user approves
npx agent-context-memory task reorder K7M2 --move=R9A4 --before=T5B8  # change the subtask order (--reset to restore it)
npx agent-context-memory task list --status=unpushed   # committed tasks awaiting push
npx agent-context-memory task pushed K7M2              # mark the push as confirmed manually
npx agent-context-memory task delete K7M2 --yes
npx agent-context-memory task lease K7M2 --owner=agent-1 --ttl=600
npx agent-context-memory task lease K7M2 --owner=agent-1 --release

# Pipe JSON via --stdin (avoids shell quoting issues)
echo '{"title":"Fix Windows paths","status":"in_progress","targets":["scripts/acm/"]}' | \
  npx agent-context-memory task add --stdin --json

# Project & Global Patterns (~/.acm/global/)
npx agent-context-memory pattern list --category="git" --include-superseded
npx agent-context-memory pattern list --global --json
npx agent-context-memory pattern list --include-global
npx agent-context-memory pattern list --all-projects
npx agent-context-memory pattern show M3N8                          # auto: project first, fallback to global
npx agent-context-memory pattern show M3N8 --global
npx agent-context-memory pattern add "Git Pager Fix" \
  --category="git" --summary="Force GIT_PAGER=cat in child processes" \
  --symptom="Subprocess hangs on long git diff" --solution="Pass GIT_PAGER=cat in env" \
  --file="scripts/acm/group-status.cjs" --tag="git,pager" --supersedes=P-M3N8Q2
npx agent-context-memory pattern add "Global Retry Pattern" --global --category="network" --solution="Exponential backoff"
npx agent-context-memory pattern promote M3N8                       # copy project pattern into ~/.acm/global/
npx agent-context-memory pattern delete M3N8 --global --yes         # safe delete in ~/.acm/global/

# ADRs
npx agent-context-memory adr list --limit=20
npx agent-context-memory adr show R9A4
npx agent-context-memory adr add "Adopt Local SQLite" \
  --date=2026-11-30 --summary="Use built-in node:sqlite + FTS5 as canonical store" \
  --task=TSK-K7M29A --area="scripts/acm/storage/" --branch=main

# Token-budgeted FTS5 BM25 & Daemonless Cross-Project Search
npx agent-context-memory search "atomic commit" --kind=all --limit=10 --budget=1500 --json   # full records; the budget covers the whole output
npx agent-context-memory search "atomic commit" --json --detail=summary                      # short summaries
npx agent-context-memory search "retry backoff" --global
npx agent-context-memory search "retry backoff" --include-global
npx agent-context-memory search "oauth" --all-projects --project=my-app
npx agent-context-memory search "oauth" --scope=all
```

</details>

<details>
<summary><strong>8.3 Maintenance, Shadow Mirror, External DB, Migration &amp; Team Sync (<code>compact</code>, <code>config</code>, <code>mirror</code>, <code>stats</code>, <code>sync</code>)</strong></summary>

<br/>

```bash
# Compact old records (with Task Hygiene cleanup suggestions)
npx agent-context-memory compact --dry-run
npx agent-context-memory compact --days=90 --sync-log-max=100 --export-archive
npx agent-context-memory compact --no-vacuum

# Inspect and update config (.agents/acm/config.json) including external DB & mirror policies
npx agent-context-memory config show
npx agent-context-memory config get retention.doneTaskFtsDays
npx agent-context-memory config set storage.markdownProjection true
npx agent-context-memory config set storage.dbPath external         # non-destructively move DB to ~/.acm/projects/<id>/memory.db
npx agent-context-memory config set storage.dbPath default          # non-destructively move DB back to .agents/acm/local/memory.db
npx agent-context-memory config get language                        # effective language + source (config/env/meta/default)
npx agent-context-memory config set language ko --dry-run           # preview which rule files change or are kept
npx agent-context-memory config set language ko                     # switch language; only unmodified ACM rule blocks,
                                                                    # meta.json and the task.md projection are regenerated
# If config.json was edited by hand, `config show`, `status` and MCP `acm_status` warn when
# meta.json or unmodified ACM rule blocks are still in another language; re-run
# `config set language <same value>` (or `acm update`) to bring them in line.
# Writable keys: language, retention.doneTaskFtsDays, retention.doneTaskProjectionLimit,
# retention.syncLogMaxRows, retention.stalePatternDays, retention.tombstoneRetentionDays,
# storage.dbPath, storage.markdownProjection, sync.autoScrub,
# mirror.enabled, mirror.autoScrub, mirror.maxHistory, mirror.dir,
# viewer.autoRefreshIntervalSec, viewer.listInitialSize, viewer.listPageSize
npx agent-context-memory config set viewer.listInitialSize 50       # viewer list: records shown first (10-1000, default 100)
npx agent-context-memory config set viewer.listPageSize 200         # records added per "Show more" click (10-1000, default 100)

# External shadow mirror management (~/.acm/mirrors/)
npx agent-context-memory mirror status
npx agent-context-memory mirror list
npx agent-context-memory mirror sync [--scrub|--no-scrub]
npx agent-context-memory mirror restore [projectId] --strategy=merge --dry-run
npx agent-context-memory mirror purge [projectId] --yes

# View store counts, external DB path, globalStore counts, schema version, retention policy, and L2 knowledge health
npx agent-context-memory stats --json

# Measure ACM token overhead from Claude Code session logs (read-only; no ACM install needed)
npx agent-context-memory stats --tokens                          # all sessions of the current project
npx agent-context-memory stats --tokens --since=2026-12-15T22:22 # only sessions started after a change
npx agent-context-memory stats --tokens --until=2026-12-15 --last=10 --top=20 --json
npx agent-context-memory stats --tokens --session=<id|prefix|path.jsonl> --weights=1,2,0.1,5

# Migrate storage backends or export/import snapshots
npx agent-context-memory migrate --to=sqlite --dry-run
npx agent-context-memory migrate --to=markdown
npx agent-context-memory export --format=md --out=.agents/acm/exported-md
npx agent-context-memory export --format=json --out=.agents/acm/backup.json --include-deleted
npx agent-context-memory export --format=html --out=.agents/acm/viewer-snapshot.html
npx agent-context-memory import .agents/acm/backup.json --strategy=merge   # merge | skip | replace

# Share project patterns, ADRs, and done tasks via isolated Git orphan branch 'acm-memory'
# Uses GIT_INDEX_FILE plumbing + outbound Secret Scrubber (excludes global-scoped patterns)
npx agent-context-memory sync --status
npx agent-context-memory sync --pull
npx agent-context-memory sync --push --dry-run
npx agent-context-memory sync --branch=acm-memory --remote=origin
npx agent-context-memory sync --push --no-scrub   # disable Secret Scrubber (not recommended)
```

> [!NOTE]
> `acm sync` is **manual-only** and is not triggered automatically by `acm commit` or `acm pull`, preventing unintended `acm-memory` branch creation on shared repositories. Personal in-progress tasks (`todo`/`in_progress`/`ready`), `local`-scoped records, and `~/.acm/global/` patterns are excluded; only shared project patterns, ADRs, and completed tasks are synced.
>
> **Recommended team workflow**:
> - Before starting work (after `acm pull`): `npx agent-context-memory sync --pull` to pull teammates' latest patterns and ADRs
> - After committing/pushing code: `npx agent-context-memory sync --push` to share completed tasks and newly distilled patterns/ADRs

> [!TIP]
> **How `stats --tokens` measures ACM overhead.** It reads Claude Code session logs in `~/.claude/projects/<cwd with non-alphanumerics replaced by ->/*.jsonl` (honoring `CLAUDE_CONFIG_DIR`; override with `--sessions-dir`), skipping subagent logs. For each API call it takes the context size (input + cache write + cache read tokens), splits the growth since the previous call across what was added in between (the previous reply, tool calls and results, user input, injected instructions) by character share, and charges each part one cache write plus one cache read for every later call until the next compaction. Output tokens that generated an ACM tool call are charged at the output weight. The result is shown as a share of the session's actual weighted cost (default weights: input 1, cache write 2, cache read 0.1, output 5), by category (fixed instructions, governance reads, task CLI, `commit`, other ACM CLI, MCP), by command, by session length (1-10, 11-50, 51-100, 101+ calls), and by session. Compare releases or rule changes with `--since` / `--until`.
>
> Limits: the entry pointer and the ACM MCP server instructions are estimated from each session's tokens-per-character ratio, content placed directly in the system prompt (such as loaded tool schemas) is not measured, and in a repository that develops ACM itself, ACM commands run for development are counted as overhead too.

</details>

<details>
<summary><strong>8.4 Online Cloud Sync Commands (<code>cloud setup</code>, <code>status</code>, <code>list</code>, <code>diff</code>, <code>push</code>, <code>pull</code>, <code>branch</code>, <code>profile</code>, <code>unlink</code>, <code>logout</code>)</strong></summary>

<br/>

```bash
# Interactive setup (choose github-vault, google-drive, or local-folder, project slot, custom config, scrub)
npx agent-context-memory cloud setup

# Non-interactive setup examples
npx agent-context-memory cloud setup --provider=github-vault --repo=owner/acm-memory-vault --non-interactive
npx agent-context-memory cloud setup --provider=local-folder --folder="C:/Users/me/OneDrive/acm-vault" --project-id=my-app --non-interactive
npx agent-context-memory cloud setup --provider=google-drive --no-browser --non-interactive   # npm installs include a default client (see Google Drive setup)

# Check revision & link state, or list remote project slots
npx agent-context-memory cloud status --json
npx agent-context-memory cloud list

# Push (merges remote first unless --force; applies Secret Scrubber unless --no-scrub)
npx agent-context-memory cloud push --dry-run
npx agent-context-memory cloud push --include-custom-config

# Pull (creates .acm-backup-cloud-*.zip before applying unless --no-backup)
npx agent-context-memory cloud pull --strategy=merge
npx agent-context-memory cloud pull --strategy=replace --apply-root-rules

# Compare without changing anything, and pick a resolution without prompting
npx agent-context-memory cloud diff --direction=push
npx agent-context-memory cloud push --prefer=local
npx agent-context-memory cloud pull --prefer=remote

# (github-vault) Branch profiles: list, create, switch, reset, delete
npx agent-context-memory cloud branch list
npx agent-context-memory cloud branch list --all      # include other projects' branches
npx agent-context-memory cloud branch create --from=main   # issues e.g. my-app-1a2b3c4d--K7M29A
npx agent-context-memory cloud branch switch --create --empty
npx agent-context-memory cloud branch switch           # interactive: pick from the list
npx agent-context-memory cloud branch reset            # remove only this project's slot from the current branch
npx agent-context-memory cloud branch reset my-app-1a2b3c4d--K7M29A --all --yes
npx agent-context-memory cloud branch delete my-app-1a2b3c4d--K7M29A --yes

# (any provider) Common profiles: list, create, clone, rename, switch, reset, delete
npx agent-context-memory cloud profile list
npx agent-context-memory cloud profile create --name="Experiment"
npx agent-context-memory cloud profile clone default --name="Backup copy"
npx agent-context-memory cloud profile rename K7M29A --name="Client A"
npx agent-context-memory cloud profile switch K7M29A --yes   # back up, then replace local memory
npx agent-context-memory cloud profile switch                # interactive: pick from the list
npx agent-context-memory cloud profile reset K7M29A --yes    # empty that profile's remote data
npx agent-context-memory cloud profile delete K7M29A --yes

# Disconnect current project or clear saved ~/.acm/credentials.json tokens
npx agent-context-memory cloud unlink
npx agent-context-memory cloud logout --provider=github-vault
npx agent-context-memory cloud logout --provider=google-drive
npx agent-context-memory cloud logout --provider=google-drive --revoke   # also revoke Google access (signs out every PC)
```

| Option | Subcommand(s) | Description |
| :--- | :--- | :--- |
| `--provider=<github-vault\|google-drive\|local-folder>` | `setup`, `list`, `logout` | Target online sync provider |
| `--client-id=<id>`, `--client-secret=<secret>` | `setup` | Google OAuth Desktop client for `google-drive` (default: `ACM_GDRIVE_CLIENT_ID` / `ACM_GDRIVE_CLIENT_SECRET`) |
| `--no-browser` | `setup` | `google-drive`: print the sign-in URL instead of opening a browser |
| `--revoke` | `logout` | `google-drive`: also revoke ACM's access in your Google account (every PC on that account must run setup again) |
| `--repo=<owner/repo>`, `--branch=<name>` | `setup`, `list` | Private GitHub vault repo (default `<user>/acm-memory-vault`) and branch (default `main`) |
| `--token=<pat>`, `--no-create-repo` | `setup`, `list` | GitHub PAT (stored only in `~/.acm/credentials.json`) / skip auto-creating missing private repo |
| `--folder=<path>` | `setup`, `list` | Local OneDrive / Google Drive / iCloud / Dropbox folder path |
| `--project-id=<id>` | `setup` | Override auto-derived project identifier |
| `--include-custom-config` / `--no-custom-config` | `setup`, `push` | Include or exclude non-builtin rules, skills, and agents (default: disabled) |
| `--scrub` / `--no-scrub` | `setup`, `push` | Enable (default) or disable outbound Secret Scrubber |
| `--strategy=<merge\|replace>` | `pull` | Record-level LWW merge (default) or replace local records |
| `--apply-root-rules`, `--no-backup` | `pull` | Overwrite Git-tracked root rule files / skip pre-pull `.acm-backup-cloud-*.zip` |
| `--force` | `push` | Force overwrite remote snapshot without merging remote changes first |
| `--prefer=<newer\|local\|remote>` | `push`, `pull` | Resolve differing items without prompting (default `newer`: field-level merge for records edited on both sides, latest edit for other records, config/files push=local / pull=remote) |
| `--direction=<push\|pull>` | `diff` | Comparison direction that sets the recommended side (default: `push`) |
| `--from=<branch>`, `--empty`, `--switch`, `--create` | `branch create`, `branch switch` | Source branch to copy / start empty / switch after creating / issue and create a new profile, then switch |
| `--all`, `-y`/`--yes` | `branch list`, `branch reset`, `branch switch`, `branch delete` | Show every branch (list) or reset the whole branch (reset) / skip the confirmation prompt (required when non-interactive) |
| `--name=<display name>`, `--from=<profile id>` | `profile create`, `profile clone`, `profile rename` | Display name (1-100 chars) / copy another profile when creating |
| `-y`/`--yes`, `--skip-custom-config` | `profile switch`, `profile reset`, `profile delete` | Skip the confirmation prompt (required when non-interactive) / do not apply the profile's custom config files on switch |
| `--dry-run`, `--non-interactive`, `--json` | All | Preview actions / skip prompts / machine-readable JSON output |

</details>

<details>
<summary><strong>8.5 Global CLI Execution &amp; Legacy <code>package.json</code> Script Cleanup</strong></summary>

<br/>

ACM does **not** inject `acm:*` scripts into your project's `package.json`. Install globally once (`npm install -g agent-context-memory`) or invoke via `npx agent-context-memory`:

```bash
acm stats                   # Store counts, external DB path, globalStore, retention policy, L2 knowledge warning & usage
acm stats --tokens          # ACM token overhead share from Claude Code session logs
acm task list               # List active working-memory tasks
acm pattern list --all-projects  # List project, global (~/.acm/global/), and mirror patterns
acm search "query" --all-projects  # Daemonless cross-project search
acm mirror status           # Inspect external shadow mirror status & history
acm mcp                     # Start stdio JSON-RPC 2.0 MCP server (18 tools)
acm view                    # Open terminal viewer (static text or -i interactive TUI)
acm ui                      # Launch one-shot loopback browser viewer
acm status                  # Preview task groupings & commit messages
acm status --compact        # One-line summary to save agent tokens
acm commit                  # Commit all [Ready] tasks atomically & archive them
acm commit --all --dry-run  # Preview that commit without changing anything
acm pull                    # Safe remote pull with 3-Way hybrid merge
acm resolve                 # Verify conflict resolution & complete merge commit
acm audit                   # Pre-push check for temp files, DB leaks, and conflict markers
acm cloud status            # Online multi-PC sync CLI (setup, status, list, diff, push, pull, branch, profile, unlink, logout)
```

> [!NOTE]
> Upgrading an older installation that injected `acm:*` scripts into `package.json`? Run `npx agent-context-memory update` to clean up unmodified legacy `acm:*` scripts and `.agents/acm/runtime/` / `scripts/acm/` automatically.

</details>

<br/>

---

<br/>

<h2 id="why-acm">9. Why ACM? &amp; Comparison</h2>

- **Save Tokens While Bridging Sessions**: Active work stays concise under L1, while `acm search` (FTS5 BM25) and the 35-line `ADR Index Map` load only matching snippets within your token budget.

- **Visual Inspection Without Context Switching**: Browse tasks, project/global/mirror patterns, ADRs, archives, and shadow mirror health right inside your IDE side pane (`acm_viewer`), local browser (`acm ui`), or terminal (`acm view`).

- **Clean Per-Task Commits Instead of `git add .`**: `acm commit` checks for conflict markers (`git diff --cached --check`), commits each `[Ready]` task individually, and archives it with its commit SHA.

- **Survives Folder Deletion &amp; Shares Patterns Across Projects**: External shadow mirrors (`~/.acm/mirrors/`) protect against accidental directory loss, `--external-db` keeps SQLite out of the repo tree when desired, and `~/.acm/global/` + `--all-projects` reuse proven fixes across every project with zero background daemons.

- **No More Premature "Done" or Unsafe Deletes**: Work pauses at `[Ready]` until tested and explicitly committed, while Task Hygiene blocks deletion of `in_progress` / `ready` tasks and guarantees code/Git are never reverted.

<br/>

| Area | Typical Workflow | With Agent Context Memory (ACM) |
| :--- | :--- | :--- |
| **Across Sessions** | Context disappears when a chat ends | Tasks, patterns, and ADRs persist locally in SQLite/Markdown and carry into the next session |
| **Visibility &amp; UI** | Digging through raw Markdown or SQLite tables | 4-channel viewer: IDE MCP App side pane, local browser UI, terminal TUI/static view, HTML export (with mirror &amp; scope views) |
| **Token Usage** | Re-reads long docs or chat logs every turn | Tiny core guardrails + token-budgeted FTS5 search load only relevant records |
| **Folder Deletion Recovery** | Deleting a project folder erases local AI notes | Automatic `~/.acm/mirrors/` SHA-256 shadow mirror lets `acm init` recover memory cleanly |
| **Cross-Project Reuse** | Same fixes re-solved in every repository | `~/.acm/global/` global patterns + daemonless `--all-projects` search across all project mirrors |
| **Task Tracking** | Agents forget to update or archive task lists | `acm commit` commits and archives finished tasks with commit SHAs automatically |
| **Commit Hygiene** | `git add .` mixes unrelated files together | Commits only `[Ready]` tasks separately after verifying no leftover conflict markers |
| **Safe Cleanup** | Manual deletes risk losing active work or custom rules | Task Hygiene guards active states; manifest-tracked `uninstall` backs up and removes only ACM assets |
| **Non-Git Folders** | Git-only scripts fail with errors | Auto-detects non-Git folders and switches cleanly to Memory Viewer + user-confirmed archive |
| **Monorepo &amp; Repo Hygiene** | Scripts pollute `scripts/` or `package.json`, or fail under parent `.git` | Global single engine leaves zero runtime scripts in host projects; Git commands resolve parent `.git` monorepo roots cleanly |
| **Multi-PC Sync** | Manual file copies or committing personal AI notes into project Git | Opt-in `acm cloud` syncs across PCs via a private GitHub vault or cloud folder without touching project Git |

<br/>

---

<br/>

<h2 id="structure">10. Repository Structure &amp; License</h2>

```text
agent-context-memory/
├── acm-template/               # Clean starter template installed into target projects (English default)
│   ├── .agents/                # Isolated acm/ workspace (ACM_GOVERNANCE.md, safe samples TSK-SAMPLE / P-00 / LOG-00)
│   └── locales/ko/             # Korean template overlay applied when --lang=ko is chosen
├── .agents/                    # ACM's own local workspace for developing this repo
├── bin/                        # Unified global CLI entry point (agent-context-memory.js)
├── docs/                       # Architecture analysis and dark/light SVG visual assets (docs/assets/)
├── scripts/acm/                # Global engine scripts, installer/uninstaller, i18n, DB CLI, MCP server, viewer, cloud, storage
│   ├── i18n.cjs                # Zero-dependency EN/KO message resolver
│   ├── locales/                # en.cjs (default) and ko.cjs message catalogs
│   ├── acm-manifest.cjs        # Manifest v3 asset & legacy-migration tracking for non-destructive install/update/uninstall
│   ├── agent-profiles.cjs      # Agent profile auto-detection & entry rule file targeting
│   ├── rule-composer.cjs       # Config-driven modular governance rule & pointer composer
│   ├── acm-db-cli.cjs          # DB CLI (id, task, pattern, adr, search, migrate, export, import, sync, mirror, compact, config, stats)
│   ├── token-stats.cjs         # Session-log token overhead analyzer (`acm stats --tokens`)
│   ├── knowledge-advisor.cjs   # Pattern/ADR candidate judgment, task-start related knowledge & L2 health check
│   ├── cloud-cli.cjs           # Online multi-PC sync CLI (`acm cloud`)
│   ├── cloud/                  # Credential isolation, project identity, LWW merge, bundle/checksum engine, github-vault, google-drive & local-folder providers
│   ├── mcp-server.cjs          # Stdio JSON-RPC 2.0 MCP server (18 tools + ui://acm/viewer.html)
│   ├── ide-plugin-sync.cjs     # Non-destructive MCP config & Antigravity plugin sync (`acm mcp --sync-plugin`)
│   ├── cli-viewer.cjs          # Terminal static / interactive TUI viewer (`acm view`)
│   ├── ui-viewer.cjs           # One-shot loopback HTTP viewer server (`acm ui`)
│   ├── viewer/                 # Shared Read-Model, HTML template, and offline Preact UI bundle
│   └── storage/                # MemoryStore, node:sqlite FTS5, shadow-mirror, global-store, Task Hygiene, workspace-registry, Markdown bridge, Git sync, Secret Scrubber
├── viewer-src/                 # Preact + Lucide + Marked viewer source compiled to offline bundle
├── extensions/vscode/          # VS Code extension (VSIX) source, built separately and excluded from the npm package
├── tests/                      # Parallel automated suites covering Git, Non-Git, SQLite, CLI, viewer, VS Code extension, shadow mirror, global search, sync, cloud sync, and MCP
├── README.md                   # English guide (default)
├── README.ko.md                # Korean guide
└── LICENSE                     # MIT License
```

See [CHANGELOG.md](CHANGELOG.md) for release notes of every version.

Released under the [MIT License](LICENSE). Free to use and adapt in personal or team projects.

- **Author**: Rock Beider
- **Repository**: [https://github.com/rockbeider/agent-context-memory](https://github.com/rockbeider/agent-context-memory)
