# Agent Context Memory Governance Rules (Canonical Spec)

> Runtime standard guardrails for the Three-Tier Cognitive Memory Model.

---

## 0. Activation Guard, Composable Rules & Multi-Agent Delivery
1. **Workspace Activation Guard**: In shared team rule files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, etc.), ACM rules apply ONLY when `.agents/acm/config.json` exists in the active workspace. If missing, agents ignore the `ACM_GOVERNANCE` block completely (never run `acm` commands, never create `.agents/acm/` files, and never auto-install without user request) while continuing to follow `# Project Execution Rules`.
2. **Config-Driven Composable Rules (`rule-composer.cjs`)**: Rule injection dynamically combines the core guardrails (`0`–`3`) with active installation modules—storage (`sqlite`, `sqlite+markdownProjection`, `markdown`), VCS (`git`, `non-git`), cloud sync (`acm cloud`), and runtime root (`.agents/acm/runtime` vs `scripts/acm`). Configuration changes via `acm update`, `acm migrate`, `acm config set storage.markdownProjection`, and `acm cloud setup/unlink` re-sync unmodified (`EXACT_MATCH`) rule files while preserving user-modified (`MODIFIED`) blocks.
3. **Multi-Agent Adapters & Local Isolation**: Supports shared standard files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.clinerules`), modern frontmatter rules (`.cursor/rules/acm-governance.mdc`, `.windsurf/rules/acm-governance.md`), legacy files (`.cursorrules`, `.windsurfrules`), local-only `.gitignore`-isolated rules (`CLAUDE.local.md`, `.agents/rules/acm-governance.md`), and lightweight MCP `initialize.instructions`.

---

## 1. Three Canonical Stores & Immutable IDs
1. **Working Memory (L1)**: SQLite DB (`tasks` table in `.agents/acm/local/memory.db`, default) or `.agents/acm/task/task.md` (`markdown` / `markdownProjection: true` mode, kept at **<= 5KB**; temporary overflow allowed while `[Ready]` tasks await commit).
   - ID format: `TSK-XXXXXX` (immutable 6-char Crockford Base32 starting with an alpha char, issued via `acm` / `npm run acm --` / `node .agents/acm/runtime/acm-db-cli.cjs` `task add` / `id` or MCP; legacy `TSK-{N}` supported). Never invent random IDs manually; exclude `TSK-SAMPLE` from parsing and execution.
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
1. **Status Lifecycle**: `todo` (`[ ]`) -> `in_progress` (`[In Progress]`) / `paused` (`[Paused]`) -> `ready` (`[Ready]`, verified) -> `done` (`[x]`, committed).
2. **Required 3 Elements for `[Ready]`**:
   - Before any commit or completion (including minor edits), update the task to `ready` (`[Ready] TSK-XXXXXX`) with all 3 elements so `group-status.cjs` can generate commit messages and complete/archive automatically:
     - `- **Purpose**:` One-line summary of background and goal
     - `- **Results**:` File-by-file change bullets (<= 5 lines)
     - `- **Targets**:` All modified file or directory paths (in backticks)
3. **Execution Gate**:
   - **Single-Task One-Stop Execution**: Execute all sub-steps within a single `TSK` under its initial plan approval without intermediate pauses, verify, and report concisely (use IDE walkthrough artifacts where supported; never create stray `walkthrough.md` files in the repository root).
   - **Multi-Phase Gate**: Only multi-`TSK` plans require per-phase verification reports and approval between phases.
   - **Task-Only Command (`/task`, `/태스크`)**: Skip codebase exploration and formal plans ONLY when viewing, adding, or updating task records; code implementation follows the standard execution gate.
4. **Explicit Commit Approval Gate & Auto-Archiving**:
   - **Commit on Explicit Approval ONLY**: Plan approval does NOT authorize Git commits. After updating the task to `ready` and reporting verification, run `npm run acm:commit` (`node .agents/acm/runtime/group-status.cjs --all`, supporting parent `.git` monorepos) ONCE **only upon explicit user commit instruction** (e.g. "commit", "apply").
   - **Git One-Stop Commit & Archive**: `group-status.cjs --all` filters `[Ready]` tasks only, runs `git diff --cached --check`, creates per-task atomic commits (obtaining SHAs), and auto-completes/archives into SQLite (and `task-completed.md` when `markdown` or `markdownProjection: true` is active). Unmapped working tree files are safely preserved.
   - **Non-Git Manual Approval Archive**: In non-Git environments, report verification results to the user, obtain confirmation, and complete via `acm task complete` / `acm_task_complete` (or `(Completed: YYYY-MM-DD / Non-Git)` in Markdown mode).
   - **Strict `.agents/` Local Isolation**: In host projects, `.agents/` ACM assets are local-only via `.gitignore`; never attempt a secondary Git commit for them.

---

## 3. Zero-Token On-Demand Search (Just-In-Time Retrieval)
1. **No Eager Full Reads**: Never dump all SQLite records or read all files under `patterns/` at session start.
2. **Targeted Search**: In `sqlite` mode, run `acm search` / `acm_search` (FTS5 BM25) by keyword. In `markdown` mode, keyword-search the Summary column of `patterns-index.md` and load ONLY matched `patterns/P-*-*.md` shards (skip `P-00`).
3. **Bypass Prefixes**: Skip knowledge search on `/skip`, `/task`, `/태스크`, or pure Q&A.
4. **Post-Verification Distillation**: Distill confirmed reusable solutions into a new `P-XXXXXX` record per [.agents/rules/acm-task-memory-adr.md](.agents/rules/acm-task-memory-adr.md).

---

## 4. Conditional Index-First ADR Reads
1. **No Routine Reads**: Do not query ADRs / `project-changelog.md` during normal feature tasks (keep at 0 tokens).
2. **3 Conditional Triggers**:
   - 1) Global infrastructure or config modifications
   - 2) Regression root-cause tracing
   - 3) Immediately after major remote merges
   - Only on these triggers, run `acm adr list` / `acm search --kind=adr` / `acm_search` in `sqlite` mode, or slice-read the top `ADR Index Map` (lines 1-35) / keyword-search `project-changelog.md` in `markdown` mode to pinpoint and read the relevant `LOG-*` entry only.
3. **Recording ADRs**: On macro architectural decisions, add an ADR via `acm adr add` / `acm_adr_add` (or prepend 1 summary row to `ADR Index Map` and `### [LOG-XXXXXX] [YYYY-MM-DD] Title` under details in Markdown mode).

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
2. **Isolated Host Runtime & Non-Destructive Upgrades**:
   - Host runtime scripts live inside `.agents/acm/runtime/` (`.gitignore`-isolated), keeping repository `scripts/` clean.
   - Run `acm update` to upgrade runtime scripts, migrate legacy v2 `scripts/acm/` setups, refresh unmodified (`EXACT_MATCH`) rule blocks, and sync installed IDE plugins without overwriting user tasks, memories, `[KEEP]` files, or customized rules.
3. **Structured CLI, 4-Channel Viewer & Daemonless Stdio MCP Server (14 Tools)**:
   - Use `acm` DB CLI (`npm run acm -- <cmd>` or `node .agents/acm/runtime/acm-db-cli.cjs <cmd>`: `id`, `task`, `pattern`, `adr`, `search`, `compact`, `config`, `stats`, `migrate`, `export`, `import`, `cloud`) with `--json` / `--stdin`, the 4-channel local viewer (`acm ui`, `acm view`, offline HTML export, or IDE MCP App `acm_viewer` / `ui://acm/viewer.html`), or the stdio MCP server (`acm mcp`, `npm run acm:mcp`, `acm mcp --sync-plugin`).
   - MCP server emits lightweight workspace-safe `initialize.instructions`, supports `roots/list` multi-workspace auto-switching, and exposes **14 tools**: `acm_status`, `acm_search`, `acm_task_list`, `acm_task_upsert`, `acm_task_complete`, `acm_task_delete`, `acm_pattern_save`, `acm_pattern_get`, `acm_adr_add`, `acm_sync`, `acm_compact`, `acm_viewer`, `acm_viewer_data`, `acm_cloud_sync`.
   - **State-Guarded Task Deletion & Cleanup Suggestions**: `in_progress` and `ready` tasks cannot be deleted. Only `todo`, `paused`, and `done` tasks may be deleted (`acm task delete <idOrCode> [-y|--yes]`, `acm_task_delete`, or viewer UI/TUI), always requiring explicit user re-confirmation and stating that **deleting a task removes ONLY the ACM tracking record and does NOT revert code changes or Git commits**.
4. **Git Orphan Sync (`acm sync`), Cloud Sync (`acm cloud`) & Push Hygiene (`audit-push`)**:
   - `acm sync` shares patterns, ADRs, and archived tasks across clones via a dedicated orphan branch (`acm-memory`) using pure Git Plumbing (`GIT_INDEX_FILE`) without touching code branches.
   - `acm cloud` / `acm_cloud_sync` provides opt-in multi-PC sync (`github-vault`, `local-folder`) for SQLite/Markdown memory, `config.json`, and optional custom rules with automatic secret scrubbing.
   - `npm run acm:audit-push` blocks accidental commits of conflict markers, temporary/scratch files, `.agents/acm/local/*.db*` / WAL / SHM files, `.acm-backup-*`, `credentials.json`, and `machine.json`.
