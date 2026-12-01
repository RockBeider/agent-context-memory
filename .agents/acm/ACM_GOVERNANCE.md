# Agent Context Memory Governance Rules (Canonical Spec)

> Runtime standard guardrails for the Three-Tier Cognitive Memory Model.

---

## 1. Three Canonical Stores & Immutable IDs
1. **Working Memory (L1)**: `.agents/acm/task/task.md`
   - Single Source of Truth for active tasks, kept at **<= 5KB** (temporary overflow is allowed only while multiple `[Ready]` tasks await commit approval, resolved automatically upon commit).
   - ID format: `TSK-XXXXXX` (immutable 6-char Crockford Base32 starting with an alpha char, issued via `acm` / `npm run acm --` / `node .agents/acm/runtime/acm-db-cli.cjs` `task add` / `id` or MCP; legacy `TSK-{N}` supported). Never invent random IDs manually; exclude `TSK-SAMPLE` from parsing and execution.
   - Supported formats: bullet style (`- [Status] **TSK-XXXXXX. Title**`) or heading style (`### TSK-XXXXXX. Title` with `- **Status**: [Status]`).
2. **Long-Term Knowledge (L2)**: `.agents/acm/memory/patterns-index.md` / `patterns/`
   - Pattern ID: `P-XXXXXX` (issued via `acm pattern add` / `acm id pattern` / MCP; legacy `P-{NN}` supported; exclude `P-00` sample).
   - Store concise 5-6 line summaries in `patterns/P-XXXXXX-*.md` (or legacy `patterns/P-XX-*.md`) and register a 1-row index entry in `patterns-index.md`.
3. **Macro ADR Log (L2)**: `.agents/acm/memory/project-changelog.md`
   - ADR ID: `LOG-XXXXXX` (issued via `acm adr add` / `acm id adr` / MCP; legacy `LOG-{NN}` supported; exclude `LOG-00` sample).
   - Dual structure: top `## 1. ADR Index Map` summary table + bottom `## 2. Architecture Decision Details` (`### [LOG-XXXXXX]` prepended).
4. **Cold Archive (L3)**: `.agents/acm/task/task-completed.md`
   - Permanent store for completed tasks with verified Git commit SHAs (or Non-Git user approval timestamps).

---

## 2. Task Lifecycle, Execution Gate & Atomic Git Governance
1. **Status Lifecycle**: `[ ]` (Todo) -> `[In Progress]` -> `[Ready]` (verified) -> `[x]` (committed).
2. **Required 3 Elements for `[Ready]`**:
   - Before any commit (including minor edits), update the task in `task.md` to `[Ready] TSK-XXXXXX` with all 3 elements so `group-status.cjs` can generate commit messages and archive automatically:
     - `- **Purpose**:` One-line summary of background and goal
     - `- **Results**:` File-by-file change bullets (<= 5 lines)
     - `- **Targets**:` All modified file or directory paths (in backticks)
3. **Execution Gate**:
   - **Single-Task One-Stop Execution**: Execute all sub-steps within a single `TSK-X` under its initial plan approval without intermediate pauses, verify, and report via `walkthrough.md`.
   - **Multi-Phase Gate**: Only multi-`TSK` plans require per-phase verification reports and approval between phases.
   - **Task-Only Command (`/task`, `/태스크`)**: Skip codebase exploration and formal plans ONLY when viewing, adding, or updating `task.md`; code implementation follows the standard execution gate.
4. **Explicit Commit Approval Gate & Auto-Archiving**:
   - **Commit on Explicit Approval ONLY**: Plan approval does NOT authorize Git commits. After updating `task.md` to `[Ready]` and reporting verification, run `npm run acm:commit` (`node .agents/acm/runtime/group-status.cjs --all`) ONCE **only upon explicit user commit instruction** (e.g. "commit", "apply").
   - **Git One-Stop Commit & Archive**: `group-status.cjs --all` filters `[Ready]` tasks only, runs `git diff --cached --check`, creates per-task atomic commits (obtaining SHAs), and auto-archives into `task-completed.md` while cleaning `task.md`. Unmapped working tree files are safely preserved.
   - **Non-Git Manual Approval Archive**: In non-Git environments, report verification results to the user, obtain confirmation, and archive with `(Completed: YYYY-MM-DD / Non-Git)`.
   - **Strict `.agents/` Local Isolation**: In host projects, `.agents/` ACM assets are local-only via `.gitignore`; never attempt a secondary Git commit for them.

---

## 3. Zero-Token On-Demand Search (Just-In-Time Grep)
1. **No Eager Full Reads**: Never read all files under `patterns/` or full history files at session start.
2. **Targeted Index Grep**: Use `grep_search` on the Summary column of `patterns-index.md` by keyword and load ONLY matched `patterns/P-*-*.md` shards (skip `P-00`).
3. **Bypass Prefixes**: Skip knowledge search on `/skip`, `/task`, `/태스크`, or pure Q&A.
4. **Post-Verification Distillation**: Distill confirmed reusable solutions into a new `P-XXXXXX` file and add 1 row to `patterns-index.md` per [.agents/rules/acm-task-memory-adr.md](.agents/rules/acm-task-memory-adr.md).

---

## 4. Conditional Index-First ADR Reads
1. **No Routine Reads**: Do not read `project-changelog.md` during normal feature tasks (keep at 0 tokens).
2. **3 Conditional Triggers**:
   - 1) Global infrastructure or config modifications
   - 2) Regression root-cause tracing
   - 3) Immediately after major remote merges
   - Only on these triggers, slice-read the top `ADR Index Map` (lines 1-35) or `grep_search` to pinpoint the relevant `LOG-*`, then read that section only.
3. **Recording ADRs**: On macro architectural decisions, prepend 1 summary row to `ADR Index Map` and prepend `### [LOG-XXXXXX] [YYYY-MM-DD] Title` under details.

---

## 5. Multi-Agent Concurrency & Path Isolation
1. **Exclusive Task Ownership**: In multi-agent workflows, annotate owner (`- [In Progress (Agent: ID)]`) and never interfere with tasks owned by another agent.
2. **Disjoint Target Paths**: Parallel tasks must NEVER share overlapping `Targets` paths (serialize tasks touching shared files).
3. **Atomic Short-ID Issuance**: Always issue `TSK-XXXXXX`, `P-XXXXXX`, or `LOG-XXXXXX` via `acm` CLI (`id`, `task add`, `pattern add`, `adr add`) or MCP tools (`crypto.randomBytes`) rather than inventing random strings manually.
4. **Serialized Git Operations**: Execute staging and commits sequentially to prevent `.git/index.lock` collisions.

---

## 6. Storage Modes, DB CLI, Git Orphan Sync & MCP Server
1. **Local-First SQLite Default (DB-Only SSOT) & Legacy Fallback**:
   - On Node.js >= 22.13.0, `acm init` defaults `.agents/acm/config.json` to `sqlite` (`.agents/acm/local/memory.db`, `.gitignore`d) with `storage.markdownProjection: false` by default. Fresh `sqlite` installs omit empty `.agents/acm/task/` and `.agents/acm/memory/` Markdown scaffolding so the SQLite DB serves as the sole canonical source of truth with built-in FTS5 BM25 indexing (pre-existing Markdown records still auto-import cleanly).
   - Generate Markdown snapshots on demand via `acm export --format=md`, or explicitly opt in to continuous task projection via `acm init --markdown-projection` or `acm config set storage.markdownProjection true`.
   - Legacy projects or older Node.js runtimes operate transparently in `markdown` mode (`--storage=markdown`), and future remote/cloud backends plug into `registerProvider()`.
2. **Structured CLI & Daemonless Stdio MCP Access**:
   - In `sqlite` mode, use `acm` DB subcommands (`npm run acm -- <cmd>` or `node .agents/acm/runtime/acm-db-cli.cjs <cmd>` when `acm` is not in PATH: `id`, `task`, `pattern`, `adr`, `search`, `compact`, `config`, `stats`, `migrate`, `export`, `import`) with `--json` / `--stdin`, or run the zero-dependency JSON-RPC 2.0 stdio MCP server (`acm mcp`, `npm run acm:mcp`, `node .agents/acm/runtime/mcp-server.cjs --print-config`) instead of hand-editing Markdown files.
   - **State-Guarded Task Deletion & Cleanup Suggestions**: `in_progress` and `ready` tasks cannot be deleted. Only `todo`, `paused`, and `done` tasks may be deleted (`acm task delete <idOrCode> [-y|--yes]`, `acm_task_delete`, or viewer UI/TUI), always requiring explicit user re-confirmation and stating that **deleting a task removes ONLY the ACM tracking record and does NOT revert code changes or Git commits**. Duplicate, empty-paused, or stale task candidates are surfaced via cleanup suggestions (`task list`, `stats`, `acm_status`, viewer) for user-approved completion or deletion.
   - Exposed MCP tools (13): `acm_status`, `acm_search`, `acm_task_list`, `acm_task_upsert`, `acm_task_complete`, `acm_task_delete`, `acm_pattern_save`, `acm_pattern_get`, `acm_adr_add`, `acm_sync`, `acm_compact`, `acm_viewer`, `acm_viewer_data`.
3. **Git Orphan Branch Collaboration (`acm sync`)**:
   - Shared patterns, ADRs, and archived tasks sync across clones via a dedicated orphan branch (`acm-memory`) using pure Git Plumbing (`GIT_INDEX_FILE`), deterministic JSONL, and structural LWW / fallback short-id collision resolution without touching code branches.
   - Outbound payloads pass through the built-in Secret Scrubber (`--no-scrub` to inspect raw overrides), and `audit-push` blocks accidental commits of `.agents/acm/local/*.db*` / WAL / SHM files.