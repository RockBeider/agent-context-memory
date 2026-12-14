<!-- ACM_GOVERNANCE_START -->
# Context Memory & Execution Guardrails (STRICT)
0. [Activation Guard] Apply the ACM rules below ONLY when `.agents/acm/config.json` exists in this workspace. If missing (ACM is not installed locally), ignore this `ACM_GOVERNANCE` block completely—do NOT run `acm` commands, do NOT create `.agents/acm/` files, and follow `# Project Execution Rules` normally. Only mention `npx -y agent-context-memory init` if the user asks about ACM or wants to enable it (never auto-install).
1. [3-Tier Memory & Immutable IDs] L1 working tasks (`TSK-XXXXXX`), L2 long-term patterns (`P-XXXXXX`) & macro ADRs (`LOG-XXXXXX`), and L3 completed archive. Issue all new IDs via `acm` CLI or MCP tools (`crypto.randomBytes`; legacy `TSK-{N}`/`P-XX`/`LOG-XX` supported); never invent random IDs manually and never treat format samples (`TSK-SAMPLE`, `P-00`, `LOG-00`) as real records.
2. [Task Lifecycle, 3 Elements & Safe Deletion] Status flow: `todo` (`[ ]`) -> `in_progress` / `paused` -> `ready` -> `done` (`[x]`). Finishing implementation or verification does NOT authorize `ready`: report the results (with draft 3 elements), keep the task `in_progress`, and ask the user whether it is complete—every time, regardless of tier or whether a plan/report was required—then switch to `ready` ONLY after explicit user confirmation (an explicit commit instruction counts as confirmation). Every commit (including minor fixes) requires `ready` with all 3 elements: `Purpose`, `Results` (<=5 bullets per key file), and `Targets` (changed file/dir paths). (`/task` and `/태스크` prefixes skip exploration/plans ONLY for viewing, adding, or updating task records; code changes follow standard execution gates.) Safe deletion: never delete `in_progress`/`ready` tasks; only `todo`/`paused`/`done` may be deleted after explicit user re-confirmation stating that deleting removes ONLY the ACM tracking record (code changes and Git commits are NOT reverted).
3. [Execution Gate & Rule Isolation] Execute all sub-steps within a single `TSK` under its initial plan approval and report verification concisely (use IDE walkthrough artifacts where supported; never create stray `walkthrough.md` in the repository root; multi-`TSK` plans require per-phase approval). For multi-agent work, declare owners and never overlap `Targets`. Add project-specific rules only under `# Project Execution Rules`. Follow Sections 1-6 of [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md) before distilling `P-*` patterns, recording `LOG-*` ADRs, archiving in non-Git workspaces, or running multi-agent workflows.
4. [Storage & On-Demand Search] `.agents/acm/local/memory.db` is the sole canonical store (`storage.provider: sqlite`, `markdownProjection: false`). Use `acm` CLI (`acm <cmd>` or `npx -y agent-context-memory <cmd>`: `id`, `task`, `pattern`, `adr`, `search`, `compact`, `config`, `stats`, `sync`, `export`) or MCP tools (`acm_status`, `acm_search`, `acm_task_*`, `acm_pattern_*`, `acm_adr_add`, `acm_sync`, `acm_compact`, `acm_viewer`, `acm_cloud_sync`). Query via `acm search` / `acm_search` on demand (never dump all records); never hand-create or hand-edit Markdown memory files (generate snapshots on demand via `acm export --format=md` or `acm view` / `acm ui`).
5. [Git Commit Gate & Isolation] Plan approval does NOT authorize Git commits—execute `acm commit` (`npx -y agent-context-memory commit`, supports parent `.git` monorepos) ONCE **only on explicit user commit instruction** (e.g. "commit", "apply"), which atomically commits `[Ready]` tasks and marks/archives them completed. In host projects, `.agents/` ACM files are `.gitignore`-isolated; never attempt a secondary Git commit for them. Run `acm audit-push` (`npx -y agent-context-memory audit-push`) before pushing.
<!-- ACM_GOVERNANCE_END -->

---

# Agent Context Memory Governance Rules (Canonical Spec)

> Runtime standard guardrails for the Three-Tier Cognitive Memory Model.

---

## 0. Activation Guard, Two-Layer Composable Rules & Agent Detection
1. **Workspace Activation Guard**: In shared team entry files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.clinerules`, etc.), ACM rules apply ONLY when `.agents/acm/config.json` exists in the active workspace. If missing, agents ignore the `ACM_GOVERNANCE` block completely (never run `acm` commands, never create `.agents/acm/` files, and never auto-install without user request) while continuing to follow project rules.
2. **Entry Pointers & `.agents/acm/` Single Isolation**: Entry rule files hold only a compact 3-line pointer directing the agent to `.agents/acm/ACM_GOVERNANCE.md`. During installation (`acm init`), `agent-profiles.cjs` probes root project markers to apply the pointer to the active track (`CLAUDE.md`/`CLAUDE.local.md`, `GEMINI.md`, `.clinerules` for dedicated-file agents without creating `AGENTS.md`; `AGENTS.md` for standard-track tools like Antigravity, Codex, Cursor, Windsurf, and Copilot; or interactive multi-select when multiple, none, or unreadable), keeping all ACM assets inside `.agents/acm/` (`/.agents/acm/` and `/.acm-backup-*` in `.gitignore`).
3. **Config-Driven Composable Rules (`rule-composer.cjs`)**: The marker block at the top of `.agents/acm/ACM_GOVERNANCE.md` dynamically combines the core guardrails (`0`–`3`) with active installation modules—storage (`sqlite`, `sqlite+markdownProjection`, `markdown`), VCS (`git`, `non-git`), and cloud sync (`acm cloud`). Configuration changes via `acm update`, `acm migrate`, `acm config set storage.markdownProjection|language`, and `acm cloud setup/unlink/pull` re-sync this unmodified (`EXACT_MATCH`) block and entry pointer languages while preserving user-modified (`MODIFIED`) blocks and avoiding unnecessary Git diffs on shared entry files. The Canonical Spec below the marker block is swapped to the configured language only when its fingerprint proves it is an unmodified ACM original (`meta.json` `governanceBodyHash` or a known release hash); edited specs are kept as-is.

---

## 1. Three Canonical Stores & Immutable IDs
1. **Working Memory (L1)**: SQLite DB (`tasks` table in `.agents/acm/local/memory.db`, default) or `.agents/acm/task/task.md` (`markdown` / `markdownProjection: true` mode, kept at **<= 5KB**; temporary overflow allowed while `[Ready]` tasks await commit).
   - ID format: `TSK-XXXXXX` (immutable 6-char Crockford Base32 starting with an alpha char, issued via `acm` / `npx -y agent-context-memory` `task add` / `id` or MCP; legacy `TSK-{N}` supported). Never invent random IDs manually; exclude `TSK-SAMPLE` from parsing and execution.
   - Supported Markdown formats: bullet style (`- [Status] **TSK-XXXXXX. Title**`) or heading style (`### TSK-XXXXXX. Title` with `- **Status**: [Status]`).
2. **Long-Term Knowledge (L2)**: SQLite DB (`patterns` table + FTS5) or `.agents/acm/memory/patterns-index.md` / `patterns/`
   - Pattern ID: `P-XXXXXX` (issued via `acm pattern add` / `acm id pattern` / MCP; legacy `P-{NN}` supported; exclude `P-00` sample).
   - Store concise 5-6 line summaries in `patterns/P-XXXXXX-*.md` (or legacy `patterns/P-XX-*.md`) with a 1-row index entry in `patterns-index.md` when using Markdown mode.
3. **Macro ADR Log (L2)**: SQLite DB (`adrs` table + FTS5) or `.agents/acm/memory/project-changelog.md`
   - ADR ID: `LOG-XXXXXX` (issued via `acm adr add` / `acm id adr` / MCP; legacy `LOG-{NN}` supported; exclude `LOG-00` sample).
   - Markdown structure: top `## 1. ADR Index Map` summary table + bottom `## 2. Architecture Decision Details` (`### [LOG-XXXXXX]` prepended).
4. **Cold Archive (L3)**: Done tasks in SQLite DB (with optional `.agents/acm/memory/archive/tasks-YYYY.jsonl` compaction export) or `.agents/acm/task/task-completed.md` with verified Git commit SHAs (or Non-Git completion timestamps).

---

## 2. Task Lifecycle, Execution Gate & Atomic Git Governance
1. **Status Lifecycle**: `todo` (`[ ]`) -> `in_progress` (`[In Progress]`) / `paused` (`[Paused]`) -> `ready` (`[Ready]`, verified and user-confirmed) -> `done` (`[x]`, committed).
2. **Required 3 Elements for `[Ready]`**:
   - **User-Confirmed `ready` Transition**: Finishing implementation or verification does NOT authorize `ready`. Report the results (with draft 3 elements), keep the task `in_progress`, and ask the user whether the task is complete every time—regardless of execution tier, task length, or whether a plan/report was required. Switch to `ready` (`[Ready] TSK-XXXXXX`) ONLY after explicit user confirmation (an explicit commit instruction counts as confirmation).
   - Every commit or completion (including minor edits) requires `ready` with all 3 elements so `group-status.cjs` can generate commit messages and complete/archive automatically:
     - `- **Purpose**:` One-line summary of background and goal
     - `- **Results**:` File-by-file change bullets (<= 5 lines)
     - `- **Targets**:` All modified file or directory paths (in backticks)
3. **Execution Gate**:
   - **Single-Task One-Stop Execution**: Execute all sub-steps within a single `TSK` under its initial plan approval without intermediate pauses, verify, and report concisely (use IDE walkthrough artifacts where supported; never create stray `walkthrough.md` files in the repository root).
   - **Multi-Phase Gate**: Only multi-`TSK` plans require per-phase verification reports and approval between phases. When splitting a large task across multiple phases, create a parent task first and link each phase subtask via `--parent <parentCode>` (`parentCode` in MCP / `Parent` in Markdown; 1-level hierarchy) so progress aggregates under one group.
   - **Task-Only Command (`/task`, `/태스크`)**: Skip codebase exploration and formal plans ONLY when viewing, adding, or updating task records; code implementation follows the standard execution gate.
4. **Explicit Commit Approval Gate & Auto-Archiving**:
   - **Commit on Explicit Approval ONLY**: Plan approval does NOT authorize Git commits. After the user confirms completion and the task is `ready`, run `acm commit` (`npx -y agent-context-memory commit`, supporting parent `.git` monorepos) ONCE **only upon explicit user commit instruction** (e.g. "commit", "apply").
   - **Git One-Stop Commit & Archive**: `acm commit` filters `[Ready]` tasks only, runs `git diff --cached --check`, creates per-task atomic commits (obtaining SHAs), and auto-completes/archives into SQLite (and `task-completed.md` when `markdown` or `markdownProjection: true` is active). Unmapped working tree files are safely preserved.
   - **Non-Git Manual Approval Archive**: In non-Git environments, report verification results to the user, obtain confirmation, and complete via `acm task complete` / `acm_task_complete` (or `(Completed: YYYY-MM-DD / Non-Git)` in Markdown mode).
   - **Strict `.agents/` Local Isolation**: In host projects, `.agents/` ACM assets are local-only via `.gitignore`; never attempt a secondary Git commit for them.

---

## 3. Zero-Token On-Demand Search & Pattern Distillation (`P-XXXXXX`)
1. **No Eager Full Reads**: Never dump all SQLite records or read all files under `patterns/` at session start.
2. **Targeted Search**: In `sqlite` mode, run `acm search` / `acm_search` (FTS5 BM25) by keyword. In `markdown` mode, keyword-search the Summary column of `patterns-index.md` and load ONLY matched `patterns/P-*-*.md` shards (skip `P-00`).
3. **Bypass Prefixes**: Skip knowledge search on `/skip`, `/task`, `/태스크`, or pure Q&A.
4. **Post-Verification Pattern Distillation**:
   - In `sqlite` mode (`.agents/acm/config.json`, `markdownProjection: false` by default), record and query confirmed reusable solutions solely via `acm` CLI (`acm <cmd>` or `npx -y agent-context-memory <cmd>`: `pattern add`, `search`) or MCP tools (`acm_pattern_save`, `acm_pattern_get`, `acm_search`) with `supersedes` version chaining—never write Markdown pattern files manually.
   - In `markdown` mode, create an immutable sharded file (`.agents/acm/memory/patterns/P-XXXXXX-*.md`, issued via `acm pattern add` / `id pattern` or MCP; `P-00` is a format sample and legacy `P-XX` files remain valid) using the 5-line compact format (`**Date**:`, `**Category**:`, `**Symptom & Root Cause**:`, `**Solution Pattern**:`, `**Related Files**:`) and append 1 summary row to `patterns-index.md`.

---

## 4. Conditional Index-First ADR Reads & Recording (`LOG-XXXXXX`)
1. **No Routine Reads**: Do not query ADRs / `project-changelog.md` during normal feature tasks (keep at 0 tokens).
2. **3 Conditional Triggers**:
   - 1) Global infrastructure or config modifications
   - 2) Regression root-cause tracing
   - 3) Immediately after major remote merges
   - Only on these triggers, run `acm adr list` / `acm search --kind=adr` (`npx -y agent-context-memory ...`) or `acm_search` in `sqlite` mode, or slice-read the top `ADR Index Map` (lines 1-35) / keyword-search `.agents/acm/memory/project-changelog.md` in `markdown` mode to pinpoint and read the relevant `LOG-*` block only.
3. **Recording Macro ADRs**: Only on macro architectural changes (never routine features or minor bug fixes), record via `adr add` CLI or `acm_adr_add` in `sqlite` mode without editing Markdown files manually. In `markdown` mode, prepend 1 summary row to `ADR Index Map` and prepend a detail block (`### [LOG-XXXXXX] [YYYY-MM-DD] Title`, issuing `LOG-XXXXXX` via `acm adr add` / `id adr` or MCP; `LOG-00` is a format sample only) at the top of the detail section.

---

## 5. Multi-Agent Concurrency & Path Isolation
1. **Exclusive Task Ownership**: In multi-agent workflows, declare `owner` (`- [In Progress (Agent: ID)]`) and never interfere with tasks owned by another agent.
2. **Disjoint Target Paths**: Parallel tasks must NEVER share overlapping `Targets` paths (serialize tasks touching shared files).
3. **Atomic Short-ID Issuance**: Always issue `TSK-XXXXXX`, `P-XXXXXX`, or `LOG-XXXXXX` via `acm` CLI (`id`, `task add`, `pattern add`, `adr add`) or MCP tools (`crypto.randomBytes`) rather than inventing random strings manually.
4. **Serialized Git Operations**: Execute staging and commits sequentially to prevent `.git/index.lock` collisions.

---

## 6. Storage Modes, Runtime Isolation, Viewer, Cloud Sync & MCP Server
1. **Local-First SQLite Default (DB-Only SSOT) & Legacy Fallback**:
   - On Node.js >= 22.13.0, `acm init` defaults `.agents/acm/config.json` to `sqlite` (`.agents/acm/local/memory.db`, `.gitignore`d) with `storage.markdownProjection: false` by default. Fresh `sqlite` installs omit empty `.agents/acm/task/` and `.agents/acm/memory/` Markdown scaffolding so the SQLite DB serves as the sole canonical source of truth with built-in FTS5 BM25 indexing (pre-existing Markdown records still auto-import cleanly).
   - Generate Markdown snapshots on demand via `acm export --format=md`, or explicitly opt in to continuous task projection via `acm init --markdown-projection` or `acm config set storage.markdownProjection true`.
   - Older Node.js runtimes or `--storage=markdown` setups operate in `markdown` mode transparently.
2. **Global Engine & Non-Destructive Upgrades**:
   - Host projects store only configuration, governance rules, and memory data inside `.agents/acm/` (`.gitignore`-isolated) without copying runtime scripts or injecting `package.json` scripts; execution runs through the global `acm` CLI (`npx -y agent-context-memory`) and MCP server.
   - Run `acm update` to migrate legacy local runtimes (`v1`, `scripts/acm/`, `.agents/acm/runtime/`), clean unmodified legacy `package.json` scripts, refresh unmodified (`EXACT_MATCH`) rule blocks, and sync installed IDE plugins without overwriting user tasks, memories, `[KEEP]` files, or customized rules.
   - Switch languages anytime with `acm config set language <en|ko>` (`--dry-run` to preview): `config.json` is canonical and `meta.json` mirrors it; only unmodified rule blocks, the Canonical Spec, and the derived `task.md` projection are regenerated, memory records are never translated, and running MCP servers and viewers pick up the change without restart.
3. **Structured CLI, 4-Channel Viewer & Daemonless Stdio MCP Server (14 Tools)**:
   - Use `acm` CLI (`acm <cmd>` or `npx -y agent-context-memory <cmd>`: `id`, `task`, `pattern`, `adr`, `search`, `compact`, `config`, `stats`, `migrate`, `export`, `import`, `cloud`) with `--json` / `--stdin`, the 4-channel local viewer (`acm ui`, `acm view`, offline HTML export, or IDE MCP App `acm_viewer` / `ui://acm/viewer.html`), or the stdio MCP server (`acm mcp`, `acm mcp --sync-plugin`).
   - MCP server emits lightweight workspace-safe `initialize.instructions`, supports `roots/list` multi-workspace auto-switching, and exposes **14 tools**: `acm_status`, `acm_search`, `acm_task_list`, `acm_task_upsert`, `acm_task_complete`, `acm_task_delete`, `acm_pattern_save`, `acm_pattern_get`, `acm_adr_add`, `acm_sync`, `acm_compact`, `acm_viewer`, `acm_viewer_data`, `acm_cloud_sync`.
   - **State-Guarded Task Deletion & Cleanup Suggestions**: `in_progress` and `ready` tasks cannot be deleted. Only `todo`, `paused`, and `done` tasks may be deleted (`acm task delete <idOrCode> [-y|--yes]`, `acm_task_delete`, or viewer UI/TUI), always requiring explicit user re-confirmation and stating that **deleting a task removes ONLY the ACM tracking record and does NOT revert code changes or Git commits**.
4. **Git Orphan Sync (`acm sync`), Cloud Sync (`acm cloud`) & Push Hygiene (`audit-push`)**:
   - `acm sync` shares patterns, ADRs, and archived tasks across clones via a dedicated orphan branch (`acm-memory`) using pure Git Plumbing (`GIT_INDEX_FILE`) without touching code branches.
   - `acm cloud` / `acm_cloud_sync` provides opt-in multi-PC sync (`github-vault`, `google-drive`, `local-folder`) for SQLite/Markdown memory, `config.json`, and optional custom rules with automatic secret scrubbing. `google-drive` stores data only in the hidden Drive `appDataFolder` (`drive.appdata` scope) via browser OAuth (PKCE); provider credentials (GitHub token, Google OAuth refresh token) are kept only in the user-level `credentials.json`, never in `config.json`.
   - `acm audit-push` blocks accidental commits of conflict markers, temporary/scratch files, `.agents/acm/local/*.db*` / WAL / SHM files, `.acm-backup-*`, `credentials.json`, and `machine.json`.
