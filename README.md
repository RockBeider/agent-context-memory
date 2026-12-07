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
    <img src="docs/assets/stats-light.svg" alt="ACM Key Metrics: 14 MCP Tools, 4 Viewer Channels, 0 External DBs, 13/13 Test Suites" width="720" />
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
  <a href="#structure">Structure</a>
</p>

<br/>

---

<br/>

**Agent Context Memory (ACM)** eliminates external servers and heavy setup. Instead of pasting long chat transcripts or entire doc folders into every new session, it surfaces only your active tasks, learned patterns, and key architecture decisions (ADRs) within a tight token budget.

- **Local SQLite + FTS5 + 6-Char Short IDs**: Persists tasks, patterns, and ADRs in `.agents/acm/local/memory.db` (`node:sqlite`, zero external DB services) with collision-free IDs (`TSK-XXXXXX`, `P-XXXXXX`, `LOG-XXXXXX`).

- **4-Channel Local Viewer & IDE MCP App**: Browse, search, edit, compact, and dispatch tasks directly inside your IDE side pane (`acm_viewer`), a one-shot local browser UI (`acm ui`), terminal static/TUI mode (`acm view`), or an offline HTML snapshot.

- **Zero-Setup Stdio MCP Server (14 Tools)**: Connects over standard stdio JSON-RPC 2.0 (`acm mcp`) with multi-workspace `rootDir` isolation and `ui://acm/viewer.html`.

- **Isolated Host Runtime & Monorepo / Non-Git Support**: Installs runtime scripts into `.agents/acm/runtime/` (`.gitignore`-isolated, keeping host `scripts/` clean), commits `[Ready]` tasks individually even in subdirectories under a parent `.git` monorepo, guards against unsafe deletes with Task Hygiene, and works outside Git repositories without crashing.

- **Optional Multi-PC Cloud Sync (`acm cloud`)**: Opt-in free sync across machines (office/home) via a private GitHub vault (`github-vault`) or local cloud folder (`local-folder`)—syncing SQLite/Markdown memory, `config.json`, and optional custom rules without polluting project Git history.

<br/>

---

<br/>

<h2 id="quick-start">1. Quick Start (Install &amp; Run)</h2>

> [!TIP]
> New to terminals or coding tools? Jump straight to the [Step-by-Step Guide for Non-Developers](#beginner-guide) right below.

Set up ACM in any folder with a single command. During interactive setup, choose your **Language** (`en` default or `ko`) and **Storage** (`sqlite` recommended or `markdown`).

```bash
# 1. Interactive setup: choose language, storage (SQLite recommended), and rule files
npx -y agent-context-memory

# Or non-interactive / AI agent / CI setup (skips prompts and backup restore prompt)
npx -y agent-context-memory init --non-interactive --no-restore-backup
npx -y agent-context-memory init --lang=ko --storage=sqlite --non-interactive --no-restore-backup

# Target specific agent profile(s) or rule file(s) in a project folder
npx -y agent-context-memory ./my-project --agent=claude
npx -y agent-context-memory ./my-project --rule-file=CLAUDE.md,AGENTS.md

# 2. Run right after setup
npx agent-context-memory ui                     # launch one-shot local browser viewer
npx agent-context-memory view                   # inspect memory in terminal
npx agent-context-memory status                 # preview task file groupings (or Memory Viewer outside Git)
npx agent-context-memory mcp --print-config     # print MCP config JSON for your IDE
```

> [!NOTE]
> **Node.js `>=22.13.0`** is required for built-in `node:sqlite`. Starting in **v0.3.1**, ACM selectively suppresses Node 22's `node:sqlite` `ExperimentalWarning` internally so `--json` CLI and stdio MCP output never breaks while other warnings still surface.
>
> Existing Markdown records under `.agents/acm/` (or legacy `.agents/`) are imported into `.agents/acm/local/memory.db` automatically on setup, and previous local or Git backups (`acm-backups`) are detected for optional restore (`--restore-backup`).

<details>
<summary><strong>Isolated Runtime, Non-Destructive Upgrades (<code>acm update</code>) &amp; Auto-Update (v0.5.0+)</strong></summary>

<br/>

- **Isolated Runtime (`.agents/acm/runtime/`)**: Host runtime files live inside `.agents/acm/runtime/` (covered by `/.agents/acm/` in `.gitignore`), keeping your repository's `scripts/` directory and Git history clean. Backup and restore (`uninstall`, `cloud pull`) automatically exclude and protect `.agents/acm/runtime/`.
- **Non-Destructive Upgrade & Legacy Migration (`acm update`)**: Running `npx agent-context-memory update` upgrades `.agents/acm/runtime/` while preserving your tasks, memories, `[KEEP]` files, and customized rules. For projects originally set up on `v0.4.0` or earlier (`scripts/acm/`), `acm update` automatically migrates `package.json` scripts, legacy `scripts/acm/` files, and unmodified rule blocks, and refreshes any already-installed Antigravity plugin.
- **Auto-Update, Bundle Priority & Hot Reload**: `npm postinstall` automatically upgrades `.agents/acm/runtime/` when a newer package version is installed (preserving legacy `scripts/acm/` paths untouched to respect the `package.json` immutability contract during `postinstall`—run `acm update` explicitly to migrate `package.json`). The `acm` CLI prefers the newer package bundle when it outpaces the host runtime, and long-lived `acm mcp` servers hot-reload `ui-bundle.cjs` without restarting.

</details>

<details>
<summary><strong>Alternative Installs (<code>npm install</code>, Global CLI, Local Script &amp; Advanced Flags)</strong></summary>

<br/>

```bash
# Option B. Install as devDependency (runs postinstall setup automatically; macOS / Linux / Git Bash)
npm install -D agent-context-memory
ACM_LANG=ko npm install -D agent-context-memory
ACM_SKIP_POSTINSTALL=1 npm install -D agent-context-memory

# Option C. Global CLI ('acm')
npm install -g agent-context-memory
acm
acm --lang=ko
acm ui
acm view

# Option D. Local installer script directly
node scripts/acm/install-template.cjs /path/to/my-project --lang=ko --rule-file=CLAUDE.md,GEMINI.md

# Advanced npx flags
ACM_NON_INTERACTIVE=1 npx -y agent-context-memory init --lang=ko   # macOS / Linux / Git Bash
npx -y agent-context-memory init --markdown-projection    # sync .agents/acm/task/*.md alongside SQLite
npx -y agent-context-memory init --storage=markdown       # Markdown-only mode
npx -y agent-context-memory init --restore-backup=latest  # restore from local or Git backup
npx -y agent-context-memory --force                       # overwrite existing ACM template files
```

**Windows Terminal (PowerShell / CMD)** — use shell-native env var syntax instead of `VAR=...`:

```powershell
# Windows PowerShell
$env:ACM_LANG="ko"; npm install -D agent-context-memory
$env:ACM_SKIP_POSTINSTALL="1"; npm install -D agent-context-memory
$env:ACM_NON_INTERACTIVE="1"; npx -y agent-context-memory init --lang=ko
```

```bat
:: Windows Command Prompt (CMD)
set ACM_LANG=ko && npm install -D agent-context-memory
set ACM_SKIP_POSTINSTALL=1 && npm install -D agent-context-memory
set ACM_NON_INTERACTIVE=1 && npx -y agent-context-memory init --lang=ko
```

</details>

<details>
<summary><strong>Full <code>init</code> &amp; <code>uninstall</code> Option Reference</strong></summary>

<br/>

| Flag | Scope | Description |
| :--- | :--- | :--- |
| `-f`, `--force` | `init` / `uninstall` | Skip prompts; overwrite templates on `init` or strip modified rule blocks on `uninstall` |
| `-l`, `--lang <en\|ko>` | All | Set installation and runtime language (`en` default or `ko`) |
| `--storage=<sqlite\|markdown>` | `init` | Select storage backend (`sqlite` default on Node `>= 22.13`) |
| `--markdown-projection` / `--no-markdown-projection` | `init` | Enable or disable `.agents/acm/task/*.md` projection in SQLite mode (default: disabled) |
| `--non-interactive` | `init` / `uninstall` / Git | Skip prompts safely (also via `ACM_NON_INTERACTIVE=1` or `CI=true`) |
| `-a`, `--agent=<ids>` | `init` | Explicitly select AI agent profile(s): `standard`, `claude`, `gemini`, `cline` (comma-separated) |
| `-r`, `--rule-file=<files>` | `init` / `uninstall` | Target specific agent rule file(s), comma-separated (e.g. `CLAUDE.md,AGENTS.md`) |
| `--dry-run` | `uninstall` / DB / Git | Preview actions without modifying files or Git refs |
| `--no-backup` | `uninstall` | Skip creating a `.acm-backup-*` archive during uninstall |
| `--backup-format=<zip\|tar.gz\|dir>` | `uninstall` | Archive format for backups (default: `zip`) |
| `--backup-target=<local\|git\|both>` | `uninstall` | Store backup locally, on Git orphan branch, or both (default: `local`) |
| `--backup-branch=<branch>` | `init` / `uninstall` | Override backup Git orphan branch name (default: `acm-backups`) |
| `--backup-remote=<remote>` | `init` / `uninstall` | Override Git remote for backup branch (default: `origin`) |
| `--restore-backup[=<ref>]` | `init` | Restore existing backup (`latest`, `local`, `git`, filename, or path) |
| `--no-restore-backup` | `init` | Skip backup discovery and restore prompts |

</details>

<br/>

---

<br/>

<h2 id="beginner-guide">2. Step-by-Step Guide for Non-Developers</h2>

If you build projects using AI assistants (Antigravity IDE, Cursor, Claude Code, Windsurf, etc.) without a software engineering background, follow these 5 simple steps in order. You do not need to memorize technical terms or manage any servers.

### Before You Start (1 Minute)

- **No accounts, no external servers, no API keys**: Everything stays inside a single folder on your computer.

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

3. **AI Tool Detection / Selection**: ACM automatically probes your project for active AI tools (`CLAUDE.md`, `GEMINI.md`, `.clinerules`, or `AGENTS.md`-compatible tools like Antigravity/Codex/Cursor/Windsurf/Copilot). If multiple or none are found, use the arrow keys and `Space` to pick your target(s), then press `Enter`.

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

- **Saving a helpful tip for next time**: `"Save the fix we just found as an ACM pattern so we don't hit this issue again."`

<br/>

### Step 3. View Your Saved Memory Visually

Whenever you want to see what your AI remembers in a clean screen instead of reading code files, run:

```bash
npx agent-context-memory ui
```

Your web browser will open automatically. You can click the **Tasks**, **Patterns**, **ADRs**, and **Archive** tabs, search by keyword, or create and edit tasks like a regular web app. When you are done looking, go back to the terminal and press `Ctrl + C` to close it.

> [!NOTE]
> If your IDE connects ACM over MCP (such as Antigravity IDE), you can simply tell your AI `"Open the ACM Viewer"` in chat to inspect everything right inside the side pane. [See the viewer preview below](#viewer).

<br/>

### Step 4. Finish & Save Your Progress Safely

When the AI finishes coding, it deliberately pauses your task at **`Ready`** instead of immediately pushing or committing changes on its own. Review the result first, then wrap up in one sentence:

- **If your folder uses Git**: Tell your AI `"Commit this task"` (or run `npm run acm:commit`). ACM checks for errors, commits only that task's files, and moves the task card to **Done**.

- **If your folder does NOT use Git**: No problem at all. Tell your AI `"Mark this task done"`—ACM cleanly archives the task record without any Git errors.

> [!TIP]
> **Switching between office and home PCs?** ACM stays 100% local by default, and you can optionally link [Multi-PC Online Sync (`acm cloud`)](#cloud-sync) to carry over your tasks and memories across machines without touching your project's Git history.

<br/>

### Step 5. Remove ACM Safely Anytime

If you decide you no longer need ACM in a folder, run:

```bash
npx agent-context-memory uninstall
```

It offers to save a `.zip` backup of your notes first, then deletes only ACM's own files while leaving all of your code and custom AI instructions untouched.

<br/>

### Plain-Language Glossary (4 Terms Only)

| Term | Plain-English Meaning |
| :--- | :--- |
| **Task** | A "to-do card" tracking what you are currently building (`Todo` -> `In Progress` -> `Ready` -> `Done`). |
| **Pattern** | A "troubleshooting recipe" saved so your AI remembers how you fixed a tricky problem next time. |
| **ADR** | A short "big decision note" explaining why you chose a certain design or tool for your project. |
| **MCP** | A "plugin bridge" that lets your AI click dedicated ACM buttons directly instead of typing terminal commands. |

<br/>

---

<br/>

<h2 id="viewer">3. Multi-Channel Local Viewer &amp; IDE MCP App</h2>

Inspect and manage your entire project memory without digging through hidden `.agents/acm/` files or raw SQLite rows. All four channels share a unified Read-Model (`scripts/acm/viewer/read-model.cjs`) and an offline Preact UI bundle with zero external CDN dependencies.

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
      &#8226; Task Hygiene inline cards (<code>Pause</code> / <code>Delete</code>), one-click status pills, <code>Delete</code> modals &amp; <code>readOnly</code> guard<br/>
      &#8226; <code>ui/message</code> task dispatch (<code>Run</code> / <code>Resume</code> / <code>Run in New Chat</code>)<br/>
      &#8226; Header version badge, persistent workspace registry (<code>~/.acm/workspaces.json</code>) with <code>roots/list</code> &amp; manual open, dynamic language sync &amp; <code>dataSignature</code> auto-refresh<br/>
      &#8226; Concise text summary fallback for non-UI MCP clients
    </td>
    <td width="50%" valign="top">
      <strong>One-Shot Local Browser UI</strong><br/>
      <code>acm ui</code> &middot; <code>npm run acm:ui</code><br/><br/>
      Starts a daemonless Node <code>http</code> loopback server and opens your default browser automatically.<br/><br/>
      &#8226; Binds to <code>http://127.0.0.1:43821</code> (auto-fallback to <code>43840</code>)<br/>
      &#8226; Stops immediately on <code>Ctrl+C</code> (no background daemon)<br/>
      &#8226; Host/Origin validation + per-session CSRF token<br/>
      &#8226; Keyboard navigation (<code>/</code>, <code>j</code>/<code>k</code>, <code>Esc</code>)<br/>
      &#8226; Header version badge, focus/visibility <code>dataSignature</code> auto-refresh (popover toggle &amp; live last-synced timestamp) &amp; <code>readOnly</code> guard<br/>
      &#8226; Task create/edit, Dry-Run Compact modal &amp; JSON/HTML export
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Terminal Viewer (Static / TUI)</strong><br/>
      <code>acm view</code> &middot; <code>npm run acm:view</code><br/><br/>
      Prints structured text or <code>--json</code> by default, or launches an interactive terminal UI with <code>-i</code>.<br/><br/>
      &#8226; Filter by tab, status, search query, or short ID<br/>
      &#8226; Auto-falls back to static text in non-TTY / CI shells<br/>
      &#8226; Graceful static fallback when host lacks <code>@clack/prompts</code><br/>
      &#8226; Supports <code>--read-only</code> and <code>--no-color</code>
    </td>
    <td width="50%" valign="top">
      <strong>Offline HTML Snapshot</strong><br/>
      <code>acm export --format=html --out=...</code><br/><br/>
      Generates a standalone, read-only single-file HTML report for archiving or sharing with teammates.<br/><br/>
      &#8226; Self-contained Preact bundle with zero network calls<br/>
      &#8226; Automatic Secret Scrubber redaction by default<br/>
      &#8226; Opt out with <code>--no-scrub</code> only when needed
    </td>
  </tr>
</table>

<br/>

```bash
# Terminal viewer (static text by default; add -i for interactive TUI)
npx agent-context-memory view --tab=tasks --status=ready
npx agent-context-memory view --tab=patterns --search="sqlite" --limit=20
npx agent-context-memory view --id=K7M2
npx agent-context-memory view -i --read-only

# One-shot loopback browser UI (stops cleanly with Ctrl+C)
npx agent-context-memory ui
npx agent-context-memory ui --tab=adrs --port=43825 --no-open

# Standalone read-only HTML snapshot
npx agent-context-memory export --format=html --out=.agents/acm/viewer-snapshot.html
```

<details>
<summary><strong>Viewer CLI Flag Reference (<code>acm view</code>, <code>acm ui</code>)</strong></summary>

<br/>

| Command | Supported Flags |
| :--- | :--- |
| `acm view` | `--tab=<tasks\|patterns\|adrs\|archive>`, `--status=<all\|active\|todo\|in_progress\|ready\|paused\|done>`, `--search=<query>` / `-q <query>`, `--id=<code\|uid>`, `--limit=<N>` (default `50`), `-i` / `--interactive`, `--read-only`, `--no-color`, `--json`, `-l` / `--lang <en\|ko>` |
| `acm ui` | `--port=<N>` (default `43821`, auto-fallback to `43840`), `--no-open`, `--read-only`, `--tab=<tasks\|patterns\|adrs\|archive>`, `-l` / `--lang <en\|ko>` |

</details>

<br/>

---

<br/>

<h2 id="agents">4. Supported AI Coding Tools</h2>

ACM keeps all governance, memory, and runtime assets isolated inside **`.agents/acm/`** (`/.agents/acm/` and `/.acm-backup-*` in `.gitignore`). Entry rule files only receive a lightweight 3-line Activation Guard &amp; pointer block (`<!-- ACM_GOVERNANCE_START -->`) directing the agent to `.agents/acm/ACM_GOVERNANCE.md` (which dynamically composes rules for your active storage, Git, and cloud configuration):

- **Dedicated entry files** (`CLAUDE.md` / `CLAUDE.local.md`, `GEMINI.md`, `.clinerules`): Used when Claude Code, Gemini CLI, or Cline/Roo Code is detected (without generating an extra `AGENTS.md`).
- **Standard shared entry (`AGENTS.md`)**: Used for tools that natively load `AGENTS.md` (Antigravity IDE, Codex CLI, Cursor, Windsurf, GitHub Copilot, OpenCode, and non-interactive fallback).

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
      <sub><code>CLAUDE.md</code> + 14 MCP Tools + Task Commits</sub>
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
| **Claude Code** | `CLAUDE.md` (pointer) | Lightweight pointer without extra `AGENTS.md`, `acm mcp` (14 tools, auto-configured via `acm mcp --sync-plugin --ide=claude`), plus `.agents/acm/runtime/group-status.cjs` for per-task commits and auto-archiving |
| **Cursor** | `AGENTS.md` (pointer; optional `.cursor/rules/*.mdc` via `--rule-file`) | Three-tier memory rules in `.agents/acm/ACM_GOVERNANCE.md`, 5KB-capped active task tracking, and stdio MCP integration (`acm mcp --sync-plugin --ide=cursor`) |
| **Windsurf** | `AGENTS.md` (pointer; optional `.windsurf/rules/*.md` via `--rule-file`) | Cascade guardrails, task-state context alignment, and stdio MCP integration (`acm mcp --sync-plugin --ide=windsurf`) |
| **Codex / Copilot (VS Code)** | `AGENTS.md` (pointer; optional `.github/copilot-instructions.md` via `--rule-file`) | Standard memory rules, quick `ADR Index Map` history lookup, task-based Git workflow, plus `.vscode/mcp.json` (`acm mcp --sync-plugin --ide=vscode`) &amp; Copilot Chat MCP App Webview (`acm_viewer`) |
| **Gemini CLI / Cline** | `GEMINI.md` / `.clinerules` (pointer) | Dedicated entry pointer without extra `AGENTS.md`, lightweight keyword search, and `acm` CLI / MCP workflow |
| **OpenCode** | `AGENTS.md` (pointer) | Markdown rule pointer, lightweight keyword search, and `acm` CLI / MCP workflow |

</details>

<br/>

---

<br/>

<h2 id="architecture">5. Architecture, Lifecycle &amp; Task Hygiene</h2>

ACM separates active work (L1), reusable knowledge (L2), and finished history (L3). By default, **`.agents/acm/local/memory.db`** (`node:sqlite` + FTS5 BM25) is the sole canonical store (`storage.markdownProjection: false`).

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
  InProgress --> Ready["[Ready] Purpose / Results / Targets Recorded"]
  Ready --> GitCheck{"Git Available?"}
  GitCheck -- "Yes" --> Commit["npm run acm:commit (Conflict Check + Per-Task Commit + SHA)"]
  GitCheck -- "No" --> NonGit["Report Results & Archive After User Approval"]
  Commit --> Done["[x] Done (L3 Archive + Commit SHA)"]
  NonGit --> Done
```

<br/>

### Task Hygiene & Safe State-Based Deletion

> [!IMPORTANT]
> **State Guard & Non-Revert Guarantee**: Only `todo`, `paused`, and `done` tasks can be deleted. `in_progress` and `ready` tasks are strictly blocked (switch to `paused` or `todo` first). Deleting a task removes **only the ACM tracking record**—it never reverts code edits or Git commits.

- **Explicit Confirmation Gates**: CLI `task delete` prompts interactively unless `-y` / `--yes` is passed; MCP `acm_task_delete` returns a `requiresConfirmation` preview unless `confirm: true` is provided; the viewer displays dedicated `Delete` and `Mark Done` confirmation modals.

- **Cleanup Suggestion Engine**: `acm compact`, `acm task list`, `acm_status`, and the viewer banner flag tasks that appear duplicated or superseded by a completed task, empty `paused` tasks without results/targets, or unfinished tasks inactive for 14+ days.

- **Zero-Drift SQLite Default**: With `storage.markdownProjection: false`, ACM avoids duplicate Markdown drift. Export Markdown anytime via `acm export --format=md`, opt into live projection via `--markdown-projection` or `acm config set storage.markdownProjection true`, or use `--storage=markdown` / custom `registerProvider()` adapters.

<details>
<summary><strong>Three-Tier Store Mapping (SQLite vs. Markdown)</strong></summary>

<br/>

| Tier | SQLite Store (Default) | Markdown Path (Projected / Legacy Mode) | Purpose |
| :--- | :--- | :--- | :--- |
| **L0 (Core Rules)** | `.agents/acm/config.json` | Entry Pointer (`AGENTS.md` / `CLAUDE.md` / `GEMINI.md` / `.clinerules`)<br>`.agents/acm/ACM_GOVERNANCE.md` | 3-line Activation Guard pointer in entry file; config-composed rules &amp; full ADR/pattern specs live inside `.agents/acm/ACM_GOVERNANCE.md`. |
| **L1 (Working Memory)** | `tasks` + `memory_fts` | `.agents/acm/task/task.md` (**<= 5KB**) | Active, paused, and `[Ready]` tasks (`TSK-XXXXXX` or legacy `TSK-{N}`), multi-agent lease locks, and 3-element pre-commit checks. |
| **L2 (Long-Term Knowledge)** | `patterns` + `adrs` + FTS5 BM25 | `.agents/acm/memory/patterns-index.md`<br>`.agents/acm/memory/patterns/P-XX-*.md`<br>`.agents/acm/memory/project-changelog.md` | Reusable fixes (`P-XXXXXX`) and macro ADRs (`LOG-XXXXXX`). Searchable within a token budget via `acm search` or MCP, with `supersedes` chains. |
| **L3 (Archive)** | `tasks (status='done')` + `sync_log` | `.agents/acm/task/task-completed.md`<br>`.agents/acm/memory/archive/` | Completed tasks with verified commit SHAs, orphan-branch sync logs, and optional yearly JSONL cold archives (`tasks-YYYY.jsonl`). |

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
```

<br/>

### `acm sync` vs. `acm cloud`

| Dimension | `acm sync` (Team Git Sync) | `acm cloud` (Multi-PC Online Sync) |
| :--- | :--- | :--- |
| **Primary Purpose** | Share team-wide patterns, ADRs, and finished work | Carry your personal/multi-PC workspace between machines |
| **Storage Location** | Project Git orphan branch (`acm-memory`) | Dedicated private GitHub vault or local cloud sync folder |
| **Project Git Impact** | Pushes an isolated orphan branch to project `origin` | Zero impact on project Git history (works in Non-Git folders too) |
| **Synced Data** | Shared patterns, ADRs, and `done` tasks only | Full memory (including `todo` / `in_progress` / `ready`), `config.json`, optional custom rules |
| **Merge & Safety** | `GIT_INDEX_FILE` plumbing + outbound Secret Scrubber | Record-level LWW merge, SHA-256 verification, pre-pull `.zip` backup, root-rule guard, Secret Scrubber |

<details>
<summary><strong>Security, Backup &amp; Conflict Guarantees</strong></summary>

<br/>

- **Strict Private Vault Enforcement**: `github-vault` rejects any public target repository before uploading so private context never leaks publicly.
- **Out-of-Repo Credential & Path Isolation**: Tokens (`~/.acm/credentials.json`, `0600`) and per-machine sync folder paths (`~/.acm/machine.json`) stay outside project directories (`ACM_HOME` override supported) and are flagged if accidentally staged (`acm audit`).
- **Outbound Secret Scrubber On by Default**: Sensitive keys and tokens in records and optional custom config files are redacted automatically before upload unless `--no-scrub` is explicitly passed.
- **Pre-Pull Backups & Root Rule Guard**: `acm cloud pull` creates `.acm-backup-cloud-*.zip` before applying remote changes (`--no-backup` to skip) and protects Git-tracked root rule files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.windsurfrules`) from accidental overwrite unless `--apply-root-rules` is passed.
- **Record-Level LWW & SHA-256 Verification**: Snapshots verify payload checksums and default to Last-Write-Wins merging (`--strategy=merge`), with `--strategy=replace` available when an exact remote mirror is desired.

</details>

<br/>

---

<br/>

<h2 id="mcp-server">7. Stdio MCP Server (<code>acm mcp</code>)</h2>

Expose 14 structured tools and the `ui://acm/viewer.html` MCP App resource over standard newline-delimited stdio JSON-RPC 2.0—with zero background daemons or extra packages (diagnostics log strictly to `stderr`).

```bash
# Print ready-to-paste client configs (recommendedNpx, localNodeScript, globalMultiWorkspace, vscodeProject)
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
<summary><strong>Alternative MCP Configs (Fast Local Script, Global Multi-Workspace &amp; VS Code)</strong></summary>

<br/>

**Fast Local Script (`localNodeScript`)** — runs the installed host script directly with Node (zero `npx` startup overhead):

```json
{
  "mcpServers": {
    "agent-context-memory": {
      "command": "node",
      "args": ["/path/to/your/project/.agents/acm/runtime/mcp-server.cjs", "--root=/path/to/your/project"]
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
| `ACM_SKIP_PLUGIN_SYNC=1` | Env var | Skips automatic sync of existing Antigravity plugins during `postinstall` and `acm update` (auto-skipped in CI) |

| IDE | `project` Scope Path | `global` Scope Path | Notes |
| :--- | :--- | :--- | :--- |
| **Antigravity IDE** | — | `~/.gemini/config/plugins/agent-context-memory/{plugin.json,mcp_config.json}` | Refreshed automatically on `acm update` / `postinstall` when already installed |
| **VS Code** | `.vscode/mcp.json` | OS User `Code/User/mcp.json` | Uses `servers` schema with `"type": "stdio"` |
| **Cursor** | `.cursor/mcp.json` | `~/.cursor/mcp.json` | Default scope: `global` |
| **Claude Code** | `.mcp.json` | `~/.claude.json` | Default scope: `project` |
| **Windsurf** | — | `~/.codeium/windsurf/mcp_config.json` | `global` scope only |

</details>

<br/>

### MCP Tools Reference (14 Tools)

All 14 tools accept an optional `rootDir` argument (absolute path) for multi-workspace targeting.

| Tool | Key Arguments | Purpose |
| :--- | :--- | :--- |
| `acm_status` | `rootDir` | Inspect storage provider, record counts, active tasks, cleanup suggestions, Git state, and sync status |
| `acm_search` | `query` (req), `kind`, `limit`, `tokenBudget`, `rootDir` | Run FTS5 BM25 search with kind filter (`all\|task\|pattern\|adr`) and token budget packing |
| `acm_task_list` | `status`, `includeDone`, `rootDir` | List working memory tasks (`todo\|in_progress\|ready\|done\|paused`) |
| `acm_task_upsert` | `idOrCode`, `title`, `status`, `purpose`, `results[]`, `targets[]`, `groupName`, `owner`, `scope`, `skipValidation`, `rootDir` | Create or update a task; `ready` enforces `purpose`, `results`, and `targets` unless `skipValidation: true` |
| `acm_task_complete` | `idOrCode` (req), `commitSha`, `rootDir` | Mark a task `done` with an optional commit SHA and archive it |
| `acm_task_delete` | `idOrCode` (req), `confirm`, `rootDir` | Delete `todo`/`paused`/`done` tracking record only; returns `requiresConfirmation` preview when `confirm` is omitted |
| `acm_pattern_save` | `title` (req), `category`, `summary`, `symptom`, `solution`, `relatedFiles[]`, `tags[]`, `supersedesCode`, `supersedesUid`, `author`, `scope`, `rootDir` | Save or update a learned pattern (`P-XXXXXX`) with optional `supersedes` version chaining |
| `acm_pattern_get` | `idOrCode` (req), `rootDir` | Fetch a full pattern record by UID, code, or 3–5 char prefix |
| `acm_adr_add` | `title` (req), `date`, `summary`, `relatedArea`, `relatedTaskCode`, `branch`, `context`, `decision`, `impact`, `author`, `scope`, `rootDir` | Record a macro Architecture Decision Record (`LOG-XXXXXX`) |
| `acm_sync` | `direction`, `dryRun`, `branch`, `remote`, `autoScrub`, `rootDir` | Sync shared memories with Git orphan branch `acm-memory` (with outbound Secret Scrubber) |
| `acm_compact` | `dryRun` (default `true`), `doneTaskFtsDays`, `syncLogMaxRows`, `vacuum`, `exportArchive`, `rootDir` | Archive aged done tasks, prune `sync_log`, and run FTS5 optimize + WAL truncate + `VACUUM` |
| `acm_viewer` | `tab`, `status`, `query`, `readOnly`, `rootDir` | Open interactive MCP App UI (`ui://acm/viewer.html`) in IDE side pane / sidebar (text fallback for non-UI clients) |
| `acm_viewer_data` | `action` (req), `tab`, `status`, `query`, `kind`, `idOrCode`, `limit`, `payload`, `rootDir` | App-only data bridge (`visibility: ['app']`) powering live reads, task actions, and compact inside `acm_viewer` |
| `acm_cloud_sync` | `action`, `strategy`, `dryRun`, `includeCustomConfig`, `applyRootRules`, `force`, `rootDir` | Inspect status, list remote projects, push, or pull online-synced memory, config, and optional custom settings (`github-vault` / `local-folder`) |

<br/>

---

<br/>

<h2 id="cli-reference">8. Complete CLI Reference</h2>

All DB commands support `--json` for machine-readable output and `--stdin` to pipe JSON payloads cleanly without shell quoting problems.

```bash
# Daily essentials
npx agent-context-memory status                               # preview task groupings (or Memory Viewer outside Git)
npx agent-context-memory commit                               # commit all [Ready] tasks individually & archive
npx agent-context-memory pull                                 # safe 3-Way hybrid remote pull
npx agent-context-memory audit                                # pre-push check (temp files, *.db leaks, conflicts)

npx agent-context-memory task list                            # list active tasks (+ Task Hygiene suggestions)
npx agent-context-memory task add "Implement OAuth" --status=in_progress --owner=agent-1
npx agent-context-memory task delete K7M2 --yes               # todo/paused/done only; never reverts code/Git
npx agent-context-memory search "atomic commit" --budget=1500 --json
```

<br/>

<details>
<summary><strong>8.1 Core &amp; Git Workflow Commands (<code>init</code>, <code>update</code>, <code>uninstall</code>, <code>status</code>, <code>commit</code>, <code>pull</code>, <code>resolve</code>, <code>audit</code>)</strong></summary>

<br/>

```bash
# Install templates and initialize
npx agent-context-memory init [path] [options]

# Non-destructively upgrade host runtime (.agents/acm/runtime/) while keeping user data & [KEEP] files;
# migrates legacy scripts/acm/ + package.json scripts + unmodified rule blocks and refreshes existing Antigravity plugin
# (npm postinstall also upgrades runtime automatically while leaving legacy package.json untouched until `acm update` runs)
npx agent-context-memory update [path] [--force]

# Back up and safely remove ACM files (alias: remove)
npx agent-context-memory uninstall [path] [options]
npx -y agent-context-memory uninstall --non-interactive --backup-target=local

# Check Git installation and repository status
npx agent-context-memory check-git

# Preview task file groupings & one-line compact summary
npx agent-context-memory status
npx agent-context-memory status --compact

# Commit [Ready] tasks atomically (supports index, full ID, or 3-5 char prefix)
npx agent-context-memory commit
npx agent-context-memory commit --commit=K7M2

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
<summary><strong>8.2 Local DB Commands (<code>id</code>, <code>task</code>, <code>pattern</code>, <code>adr</code>, <code>search</code>, <code>--stdin</code>)</strong></summary>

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
npx agent-context-memory task complete K7M2 --sha=a1b2c3d
npx agent-context-memory task delete K7M2 --yes
npx agent-context-memory task lease K7M2 --owner=agent-1 --ttl=600
npx agent-context-memory task lease K7M2 --owner=agent-1 --release

# Pipe JSON via --stdin (avoids shell quoting issues)
echo '{"title":"Fix Windows paths","status":"in_progress","targets":["scripts/acm/"]}' | \
  npx agent-context-memory task add --stdin --json

# Patterns & ADRs
npx agent-context-memory pattern list --category="git" --include-superseded
npx agent-context-memory pattern show M3N8
npx agent-context-memory pattern add "Git Pager Fix" \
  --category="git" --summary="Force GIT_PAGER=cat in child processes" \
  --symptom="Subprocess hangs on long git diff" --solution="Pass GIT_PAGER=cat in env" \
  --file="scripts/acm/group-status.cjs" --tag="git,pager" --supersedes=P-M3N8Q2

npx agent-context-memory adr list --limit=20
npx agent-context-memory adr show R9A4
npx agent-context-memory adr add "Adopt Local SQLite" \
  --date=2026-11-30 --summary="Use built-in node:sqlite + FTS5 as canonical store" \
  --task=TSK-K7M29A --area="scripts/acm/storage/" --branch=main

# Token-budgeted FTS5 BM25 search
npx agent-context-memory search "atomic commit" --kind=all --limit=10 --budget=1500 --json
```

</details>

<details>
<summary><strong>8.3 Maintenance, Retention, Migration, Export/Import &amp; Team Sync (<code>compact</code>, <code>config</code>, <code>stats</code>, <code>sync</code>)</strong></summary>

<br/>

```bash
# Compact old records (with Task Hygiene cleanup suggestions)
npx agent-context-memory compact --dry-run
npx agent-context-memory compact --days=90 --sync-log-max=100 --export-archive
npx agent-context-memory compact --no-vacuum

# Inspect and update retention or projection settings (.agents/acm/config.json)
npx agent-context-memory config show
npx agent-context-memory config get retention.doneTaskFtsDays
npx agent-context-memory config set storage.markdownProjection true
# Writable keys: retention.doneTaskFtsDays, retention.doneTaskProjectionLimit,
# retention.syncLogMaxRows, retention.stalePatternDays, retention.tombstoneRetentionDays,
# storage.markdownProjection, viewer.autoRefreshIntervalSec, online.includeCustomConfig, online.autoScrub, online.projectId

# View store counts, schema version, DB size, and active retention policy
npx agent-context-memory stats --json

# Migrate storage backends or export/import snapshots
npx agent-context-memory migrate --to=sqlite --dry-run
npx agent-context-memory migrate --to=markdown
npx agent-context-memory export --format=md --out=.agents/acm/exported-md
npx agent-context-memory export --format=json --out=.agents/acm/backup.json --include-deleted
npx agent-context-memory export --format=html --out=.agents/acm/viewer-snapshot.html
npx agent-context-memory import .agents/acm/backup.json --strategy=merge   # merge | skip | replace

# Share patterns, ADRs, and done tasks via isolated Git orphan branch 'acm-memory'
# Uses GIT_INDEX_FILE plumbing + outbound Secret Scrubber
npx agent-context-memory sync --status
npx agent-context-memory sync --pull
npx agent-context-memory sync --push --dry-run
npx agent-context-memory sync --branch=acm-memory --remote=origin
npx agent-context-memory sync --push --no-scrub   # disable Secret Scrubber (not recommended)
```

> [!NOTE]
> `acm sync` is **manual-only** and is not triggered automatically by `acm:commit` or `acm:pull`, preventing unintended `acm-memory` branch creation on shared repositories. In-progress personal tasks (`todo`/`in_progress`/`ready`) and `local`-scoped records are excluded; only shared patterns, ADRs, and completed tasks are synced.
>
> **Recommended team workflow**:
> - Before starting work (after `acm:pull`): `npx agent-context-memory sync --pull` to pull teammates' latest patterns and ADRs
> - After committing/pushing code: `npx agent-context-memory sync --push` to share completed tasks and newly distilled patterns/ADRs

</details>

<details>
<summary><strong>8.4 Online Cloud Sync Commands (<code>cloud setup</code>, <code>status</code>, <code>list</code>, <code>push</code>, <code>pull</code>, <code>unlink</code>, <code>logout</code>)</strong></summary>

<br/>

```bash
# Interactive setup (choose github-vault or local-folder, project slot, custom config, scrub)
npx agent-context-memory cloud setup

# Non-interactive setup examples
npx agent-context-memory cloud setup --provider=github-vault --repo=owner/acm-memory-vault --non-interactive
npx agent-context-memory cloud setup --provider=local-folder --folder="C:/Users/me/OneDrive/acm-vault" --project-id=my-app --non-interactive

# Check revision & link state, or list remote project slots
npx agent-context-memory cloud status --json
npx agent-context-memory cloud list

# Push (merges remote first unless --force; applies Secret Scrubber unless --no-scrub)
npx agent-context-memory cloud push --dry-run
npx agent-context-memory cloud push --include-custom-config

# Pull (creates .acm-backup-cloud-*.zip before applying unless --no-backup)
npx agent-context-memory cloud pull --strategy=merge
npx agent-context-memory cloud pull --strategy=replace --apply-root-rules

# Disconnect current project or clear saved ~/.acm/credentials.json tokens
npx agent-context-memory cloud unlink
npx agent-context-memory cloud logout --provider=github-vault
```

| Option | Subcommand(s) | Description |
| :--- | :--- | :--- |
| `--provider=<github-vault\|local-folder>` | `setup`, `list`, `logout` | Target online sync provider |
| `--repo=<owner/repo>`, `--branch=<name>` | `setup`, `list` | Private GitHub vault repo (default `<user>/acm-memory-vault`) and branch (default `main`) |
| `--token=<pat>`, `--no-create-repo` | `setup`, `list` | GitHub PAT (stored only in `~/.acm/credentials.json`) / skip auto-creating missing private repo |
| `--folder=<path>` | `setup`, `list` | Local OneDrive / Google Drive / iCloud / Dropbox folder path |
| `--project-id=<id>` | `setup` | Override auto-derived project identifier |
| `--include-custom-config` / `--no-custom-config` | `setup`, `push` | Include or exclude non-builtin rules, skills, and agents (default: disabled) |
| `--no-scrub` | `setup`, `push` | Disable outbound Secret Scrubber (default: enabled) |
| `--strategy=<merge\|replace>` | `pull` | Record-level LWW merge (default) or replace local records |
| `--apply-root-rules`, `--no-backup` | `pull` | Overwrite Git-tracked root rule files / skip pre-pull `.acm-backup-cloud-*.zip` |
| `--force` | `push` | Force overwrite remote snapshot without merging remote changes first |
| `--dry-run`, `--non-interactive`, `--json` | All | Preview actions / skip prompts / machine-readable JSON output |

</details>

<details>
<summary><strong>8.5 Shortcut Scripts Added to <code>package.json</code> (11 Scripts)</strong></summary>

<br/>

```bash
npm run acm -- stats        # Run local DB/memory CLI (id, task, pattern, adr, search, compact, config, stats, sync)
npm run acm -- task list    # List active working-memory tasks
npm run acm:mcp             # Start stdio JSON-RPC 2.0 MCP server
npm run acm:view            # Open terminal viewer (static text or -i interactive TUI with fallback)
npm run acm:ui              # Launch one-shot loopback browser viewer
npm run acm:status          # Preview task groupings & commit messages (--dry-run)
npm run acm:summary         # One-line summary to save agent tokens (--compact)
npm run acm:commit          # Commit all [Ready] tasks atomically & archive them (--all)
npm run acm:pull            # Safe remote pull with 3-Way hybrid merge
npm run acm:resolve         # Verify conflict resolution & complete merge commit
npm run acm:audit-push      # Pre-push check for temp files, DB leaks, and conflict markers
npm run acm:cloud           # Run online multi-PC sync CLI (setup, status, list, push, pull, unlink, logout)
```

</details>

<br/>

---

<br/>

<h2 id="why-acm">9. Why ACM? &amp; Comparison</h2>

- **Save Tokens While Bridging Sessions**: Active work in `task.md` stays under 5KB, while `acm search` (FTS5 BM25) and the 35-line `ADR Index Map` load only matching snippets within your token budget.

- **Visual Inspection Without Context Switching**: Browse tasks, patterns, ADRs, and archives right inside your IDE side pane (`acm_viewer`), local browser (`acm ui`), or terminal (`acm view`).

- **Clean Per-Task Commits Instead of `git add .`**: `.agents/acm/runtime/group-status.cjs` checks for conflict markers (`git diff --cached --check`), commits each `[Ready]` task individually, and archives it with its commit SHA.

- **No More Premature "Done" or Unsafe Deletes**: Work pauses at `[Ready]` until tested and explicitly committed, while Task Hygiene blocks deletion of `in_progress` / `ready` tasks and guarantees code/Git are never reverted.

- **Collision-Free Short IDs & Safe Uninstall**: Auto-generated 6-char IDs (`TSK-K7M29A`, `P-M3N8Q2`, `LOG-R9A4C1`) avoid multi-machine collisions, template samples (`TSK-SAMPLE`, `P-00`, `LOG-00`) are ignored by parsers, and `uninstall` backs up `.agents/acm` while removing only manifest-tracked files in `.agents/acm/meta.json` (v2).

<br/>

| Area | Typical Workflow | With Agent Context Memory (ACM) |
| :--- | :--- | :--- |
| **Across Sessions** | Context disappears when a chat ends | Tasks, patterns, and ADRs persist locally in SQLite/Markdown and carry into the next session |
| **Visibility & UI** | Digging through raw Markdown or SQLite tables | 4-channel viewer: IDE MCP App side pane, local browser UI, terminal TUI/static view, HTML export |
| **Token Usage** | Re-reads long docs or chat logs every turn | Tiny core guardrails + token-budgeted FTS5 search load only relevant records |
| **Task Tracking** | Agents forget to update or archive task lists | `npm run acm:commit` commits and archives finished tasks with commit SHAs automatically |
| **Commit Hygiene** | `git add .` mixes unrelated files together | Commits only `[Ready]` tasks separately after verifying no leftover conflict markers |
| **Safe Cleanup** | Manual deletes risk losing active work or custom rules | Task Hygiene guards active states; manifest-tracked `uninstall` backs up and removes only ACM assets |
| **Non-Git Folders** | Git-only scripts fail with errors | Auto-detects non-Git folders and switches cleanly to Memory Viewer + user-confirmed archive |
| **Monorepo &amp; Repo Hygiene** | ACM scripts pollute `scripts/` or fail in subpackages under a parent `.git` | Runtime isolates inside `.agents/acm/runtime/` (`.gitignore`); Git commands resolve parent `.git` monorepo roots cleanly |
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
├── bin/                        # Unified CLI entry point (agent-context-memory.js)
├── docs/                       # Architecture analysis and dark/light SVG visual assets (docs/assets/)
├── scripts/acm/                # Runtime scripts, installer/uninstaller, i18n, DB CLI, MCP server, viewer, cloud, storage
│   ├── i18n.cjs                # Zero-dependency EN/KO message resolver
│   ├── locales/                # en.cjs (default) and ko.cjs message catalogs
│   ├── acm-manifest.cjs        # Manifest v2 asset tracking for non-destructive install/uninstall
│   ├── agent-profiles.cjs      # Agent profile auto-detection & entry rule file targeting
│   ├── rule-composer.cjs       # Config-driven modular governance rule & pointer composer
│   ├── acm-db-cli.cjs          # DB CLI (id, task, pattern, adr, search, migrate, export, import, sync, compact, config, stats)
│   ├── cloud-cli.cjs           # Online multi-PC sync CLI (`acm cloud`)
│   ├── cloud/                  # Credential isolation, project identity, LWW merge, bundle/checksum engine, github-vault & local-folder providers
│   ├── mcp-server.cjs          # Stdio JSON-RPC 2.0 MCP server (14 tools + ui://acm/viewer.html)
│   ├── ide-plugin-sync.cjs     # Non-destructive MCP config & Antigravity plugin sync (`acm mcp --sync-plugin`)
│   ├── cli-viewer.cjs          # Terminal static / interactive TUI viewer (`acm view`)
│   ├── ui-viewer.cjs           # One-shot loopback HTTP viewer server (`acm ui`)
│   ├── viewer/                 # Shared Read-Model, HTML template, and offline Preact UI bundle
│   └── storage/                # MemoryStore, node:sqlite FTS5, Task Hygiene, workspace-registry, Markdown bridge, Git sync, Secret Scrubber
├── viewer-src/                 # Preact + Lucide + Marked viewer source compiled to offline bundle
├── tests/                      # Automated tests for Git, Non-Git, SQLite, CLI, viewer, sync, cloud sync, and MCP
├── README.md                   # English guide (default)
├── README.ko.md                # Korean guide
└── LICENSE                     # MIT License
```

Released under the [MIT License](LICENSE). Free to use and adapt in personal or team projects.

- **Author**: Rock Beider
- **Repository**: [https://github.com/rockbeider/agent-context-memory](https://github.com/rockbeider/agent-context-memory)
