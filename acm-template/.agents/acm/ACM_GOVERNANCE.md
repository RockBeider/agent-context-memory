<!-- ACM_GOVERNANCE_START -->
# Context Memory & Execution Guardrails (STRICT)
1. [IDs] Issue every `TSK-`/`P-`/`LOG-` ID via `acm` CLI or MCP tools; never invent IDs or treat format samples (`TSK-SAMPLE`, `P-00`, `LOG-00`) as real records.
2. [Task Lifecycle & Ready Gate] `todo` -> `in_progress` / `paused` -> `ready` -> `done`. Finished work does NOT authorize `ready`: report results with draft 3 elements, keep status `in_progress`, and ask every time if complete AND whether to commit now; switch to `ready` ONLY on explicit confirmation (a commit instruction counts). Every commit needs `ready` with `Purpose`, `Results` (<=5 bullets per key file), and `Targets` (changed paths). Delete only `todo`/`paused`/`done` tasks after user re-confirmation that only the ACM record is removed (code/commits are NOT reverted). `/task`, `/태스크` skip exploration/plans only for task-record edits.
3. [Execution Gate] One plan approval per `TSK`. Plan by scope: issue → file/function changes in order → tests and expected results. Prefer native planning/reporting, then structured Markdown in chat. Repo plans/reports only by user request or explicit project rule. Multi-`TSK`: parent, `--parent`, phase approvals. Reuse `--group` by topic (optional for one-offs). Project rules only under `# Project Execution Rules`.
4. [Storage & Search] `.agents/acm/local/memory.db` is the sole canonical store: use `acm` CLI (`acm <cmd>` or `npx -y agent-context-memory <cmd>`) or MCP `acm_*` tools; search on demand via `acm search` / `acm_search` (never dump all records) and never hand-edit Markdown memory files (`acm export --format=md` for snapshots).
5. [Commit Gate] Plan/completion approval NEVER authorizes commits: run `acm commit` (all `ready` tasks) ONCE only on explicit commit instruction or `acm commit --commit=TSK-X` on a clear yes to the commit question. Wrong type/scope: `--type`/`--scope`. Never commit `.agents/` separately; run `acm audit-push` before pushing.
6. [L2 Knowledge] On start/resume review links (max 5) and suggestions. Read relevant details only, skip unchanged rereads and recursion. For `ready`/commit L2 candidates apply §3/§4, propose a draft and link it to the task only after approval.
* [Conditional Spec] Read the matching section of the Canonical Spec below this block ONLY when needed: `P-*` pattern distillation (§3), `LOG-*` ADR lookup/recording (§4), non-Git archiving (§2.4), multi-agent work (§5), storage/cloud/MCP details (§6).
* [CLI Quick Reference] `acm task list` | `acm task show TSK-X` | `acm task add "Title" --parent=TSK-P --purpose="..."` | `acm task update TSK-X --status=in_progress` | `acm task update TSK-X --status=ready --purpose="..." --result="..." --result="..." --target=path` | `acm search "keyword"` | `acm commit` (add `--json` for machine-readable output).
<!-- ACM_GOVERNANCE_END -->

---

# Agent Context Memory Governance Rules (Canonical Spec)

> Runtime standard guardrails for the Three-Tier Cognitive Memory Model.
>
> **Conditional reference**: agents read only the marker block above every session (as the entry pointer instructs) and read a section below only when a `[Conditional Spec]` trigger in that block applies.

---

## 0. Activation Guard, Two-Layer Composable Rules & Agent Detection
1. **Workspace Activation Guard**: In shared team entry files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.clinerules`, etc.), ACM rules apply ONLY when `.agents/acm/config.json` exists in the active workspace. If missing, agents ignore the `ACM_GOVERNANCE` block completely (never run `acm` commands, never create `.agents/acm/` files, and never auto-install without user request) while continuing to follow project rules.
2. **Entry Pointers & `.agents/acm/` Single Isolation**: Entry rule files hold only a compact 3-line pointer (Activation Guard + mandatory read) that directs the agent to read only the top marker block of `.agents/acm/ACM_GOVERNANCE.md` (at most 12 lines) each session; this Canonical Spec is read per section only on the triggers listed in that block. During installation (`acm init`), `agent-profiles.cjs` combines layered signals: the running agent's environment (`AI_AGENT`, `CLAUDECODE`, `GEMINI_CLI`, `CODEX_*`, ...; executor over IDE host) > root project markers > host install traces (interactive preselection only); runtime/project conflicts apply both (P ∪ R), and multiple, none, or unreadable project signals fall back to interactive multi-select. Each detected agent's loaded context holds the pointer exactly once: the pointer lives in `AGENTS.md` (Codex, Cursor, Windsurf, Copilot, Antigravity, Cline/Roo, Grok, Kiro, and other AGENTS.md readers), Claude Code / Gemini CLI without an entry file get a one-line `@AGENTS.md` import bridge (`CLAUDE.md` / `GEMINI.md`, recorded as `bridgeFiles` in `meta.json` and removed on uninstall only if unchanged), an entry file that already imports `AGENTS.md` is left as-is, and an existing non-importing `CLAUDE.md`/`CLAUDE.local.md`/`GEMINI.md` receives the pointer directly. `ACM_AGENT_DETECTION=project` limits detection to project markers. All ACM assets stay inside `.agents/acm/` (`/.agents/acm/` and `/.acm-backup-*` in `.gitignore`).
3. **Config-Driven Composable Rules (`rule-composer.cjs`)**: The marker block at the top of `.agents/acm/ACM_GOVERNANCE.md` dynamically combines the compact core working rules (`1`–`3` plus the `[Conditional Spec]` and `[CLI Quick Reference]` lines) with active installation modules—storage (`sqlite`, `sqlite+markdownProjection`, `markdown`), VCS (`git`, `non-git`), and cloud sync (`acm cloud`). Configuration changes via `acm update`, `acm migrate`, `acm config set storage.markdownProjection|language`, and `acm cloud setup/unlink/pull` re-sync this unmodified (`EXACT_MATCH`) block and entry pointer languages while preserving user-modified (`MODIFIED`) blocks and avoiding unnecessary Git diffs on shared entry files. The Canonical Spec below the marker block is swapped to the configured language only when its fingerprint proves it is an unmodified ACM original (`meta.json` `governanceBodyHash` or a known release hash); edited specs are kept as-is.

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
   - **User-Confirmed `ready` Transition**: Finishing implementation or verification does NOT authorize `ready`. Report the results (with draft 3 elements), keep the task `in_progress`, and ask the user every time whether the task is complete and, in Git workspaces, whether to commit it now—regardless of execution tier, task length, or whether a plan/report was required. Switch to `ready` (`[Ready] TSK-XXXXXX`) ONLY after explicit user confirmation (an explicit commit instruction counts as confirmation).
   - **One Question for Completion and Commit (Git)**: Ask both in a single question with distinguishable answers, then act on the answer. Omit the commit part in non-Git workspaces.
     - Complete and commit: switch to `ready`, then commit that task only with `acm commit --commit=TSK-XXXXXX`.
     - Complete only: switch to `ready` and do not commit.
     - Commit intent unclear (e.g. a bare "ok" that may cover completion only): do not commit; ask about the commit again.
     - More changes requested: keep the task `in_progress`.
   - Every commit or completion (including minor edits) requires `ready` with all 3 elements so `group-status.cjs` can generate commit messages and complete/archive automatically:
     - `- **Purpose**:` One-line summary of background and goal
     - `- **Results**:` File-by-file change bullets (<= 5 lines)
     - `- **Targets**:` All modified file or directory paths (in backticks)
3. **Execution Gate**:
   - **Single-Task One-Stop Execution**: Execute all sub-steps within a single `TSK` under its initial plan approval without intermediate pauses, verify, and report concisely.
   - **Plans and reports**: Prefer the agent environment's native planning and reporting tools or artifacts. If unavailable, use structured Markdown in chat. ACM prescribes no filename, extension, path, or display format. Create plan or report files in the repository only when requested by the user or explicitly required by project rules. All approval gates still apply.
     - **Plan**: Explain the current behavior and goal from inspected code. For each step, name the file/function, what changes and why, and a test scenario with its expected outcome. For complex work, trace affected data flow, explain design choices, failure handling and compatibility, and flag assumptions or decisions needing approval. Keep simple fixes brief.
     - **Report**: Include draft Purpose, Results and Targets, verification outcomes, and any unresolved issues or caveats.
   - **Multi-Phase Gate**: Only multi-`TSK` plans require per-phase verification reports and approval between phases. When splitting a large task across multiple phases, create a parent task first and link each phase subtask via `--parent <parentCode>` (`parentCode` in MCP / `Parent` in Markdown; 1-level hierarchy) to track progress on the parent.
   - **Task groups**: Reuse an existing `--group` (MCP `groupName`) for independent tasks on the same topic. Create a group for a new recurring topic. Grouping is optional for one-off tasks. Use `--parent` for phases.
   - **Task-Only Command (`/task`, `/태스크`)**: Skip codebase exploration and formal plans ONLY when viewing, adding, or updating task records; code implementation follows the standard execution gate.
4. **Explicit Commit Approval Gate & Auto-Archiving**:
   - **Commit on Explicit Approval ONLY**: Plan approval or completion approval alone does NOT authorize Git commits. After the user confirms completion and the task is `ready`, run `acm commit` (`npx -y agent-context-memory commit`, supporting parent `.git` monorepos) ONCE **only upon explicit user commit instruction** (e.g. "commit", "apply") or a clear yes to the commit question in §2.2. `acm commit` commits every `ready` task, so after a yes to that question use `--commit=TSK-XXXXXX` to leave other queued tasks untouched.
   - **Held Shared Files**: When `acm commit` holds a shared file, show the user the ranges and reasons it prints. Run the printed `--approve=<code>` or `--with=TSK-YYYYYY` command only after the user agrees to those exact ranges; a general commit instruction is not that consent. If the content or HEAD changes, the code expires and you must ask again. Ranges printed without a code cannot be approved: report them, and do not change Targets, task records or session history to clear the hold unless the user confirms it. If the other task is still in progress, `--with` commits nothing: it records that the whole ready task goes into that task's commit. Ask the user first, and show every listed change again when committing the other task. `--with=none` cancels it.
   - **Git One-Stop Commit & Archive**: `acm commit` filters `[Ready]` tasks only, runs `git diff --cached --check`, creates per-task atomic commits (obtaining SHAs), and auto-completes/archives into SQLite (and `task-completed.md` when `markdown` or `markdownProjection: true` is active). Unmapped working tree files are safely preserved. The commit type is inferred from the task title and the scope from the changed paths. If `--dry-run` shows a wrong subject, set them with `acm commit --commit=TSK-XXXXXX --type=fix --scope=scripts` (single-task commits only).
   - **Non-Git Manual Approval Archive**: In non-Git environments (or for research work finished without a commit), report verification results to the user, obtain explicit confirmation, and complete via `acm task complete <code> --reason="..." --approved` / `acm_task_complete` (`reason`, `approved: true`) (or `(Completed: YYYY-MM-DD / Non-Git)` in Markdown mode). Never pass `--approved` without the user's confirmation. A parent task completes this way only after all subtasks are done (reason optional). A regular task create/update can never set `done`; `acm task complete --sha=<sha>` records a commit completion only for a `ready` task with all 3 elements whose SHA exists in the repository.
   - **Strict `.agents/` Local Isolation**: In host projects, `.agents/` ACM assets are local-only via `.gitignore`; never attempt a secondary Git commit for them.

---

## 3. Zero-Token On-Demand Search & Pattern Distillation (`P-XXXXXX`)
1. **No Eager Full Reads**: Never dump all SQLite records or read all files under `patterns/` at session start.
2. **Task-Start Hints & Targeted Search**: On start/resume, SQLite and Markdown show up to five direct links (task codes in titles, purposes or results in either direction, pattern tags and ADR task links) plus an overflow count. If needed, use `acm task show <code>` or `acm_task_list` with `idOrCode` for one task. When a task switches to `in_progress` (`acm task add/update`, `acm_task_upsert`), ACM searches patterns and ADRs with the task title keywords and prints at most 3 related `P-*` / `LOG-*` records (`knowledgeHints` in JSON/MCP output); read the relevant ones (`acm pattern show` / `acm adr show`) before starting. For debugging, recurring problems, or config/structure work, also search by keyword: `acm search` / `acm_search` (FTS5 BM25) in `sqlite` mode, or keyword-search the Summary column of `patterns-index.md` and load ONLY matched `patterns/P-*-*.md` shards in `markdown` mode (skip `P-00`).
3. **Bypass Prefixes**: Skip knowledge search on `/skip`, `/task`, `/태스크`, or pure Q&A.
4. **Pattern Criteria**: Record a pattern for (a) debugging that identified a root cause, (b) a problem that recurred or can recur (environment, encoding, process/pager hangs, concurrency, tool pitfalls), or (c) a solution or workaround reusable elsewhere. Do NOT record typo fixes, one-off bugs, fixes whose cause stayed unknown, or plain feature additions.
5. **Candidate Judgment & Proposal**: On the switch to `ready` (`acm task update --status=ready`, `acm_task_upsert`) and after `acm commit`, ACM flags L2 candidates from the task's Purpose, Results, and Targets (pattern: root-cause/recurrence, fix, and reuse terms; ADR: see §4.4). A flag is a rule-based hint, not a decision: judge it by §3.4 / §4.3, and if it qualifies, put a draft record (title, symptom & root cause, solution, related files; or context, decision, impact for an ADR) in the completion or commit report and ask the user. Record only after approval and link the task (`acm pattern add --tag=TSK-X`, `acm adr add --task=TSK-X`); linked tasks and release or version-bump tasks (which summarize other tasks) are not flagged. `acm stats` (and `acm_status`) warns when 20 or more tasks were completed since the last pattern/ADR and lists recent candidates for a retrospective review.
6. **Post-Verification Pattern Distillation**:
   - In `sqlite` mode (`.agents/acm/config.json`, `markdownProjection: false` by default), record and query confirmed reusable solutions solely via `acm` CLI (`acm <cmd>` or `npx -y agent-context-memory <cmd>`: `pattern add`, `search`) or MCP tools (`acm_pattern_save`, `acm_pattern_get`, `acm_search`) with `supersedes` version chaining—never write Markdown pattern files manually.
   - In `markdown` mode, create an immutable sharded file (`.agents/acm/memory/patterns/P-XXXXXX-*.md`, issued via `acm pattern add` / `id pattern` or MCP; `P-00` is a format sample and legacy `P-XX` files remain valid) using the 5-line compact format (`**Date**:`, `**Category**:`, `**Symptom & Root Cause**:`, `**Solution Pattern**:`, `**Related Files**:`) and append 1 summary row to `patterns-index.md`.

---

## 4. Conditional Index-First ADR Reads & Recording (`LOG-XXXXXX`)
1. **No Routine Full Reads**: Apart from the automatic task-start hints (§3.2), do not list or read ADRs / `project-changelog.md` during normal feature tasks (keep at 0 tokens).
2. **3 Conditional Triggers**:
   - 1) Global infrastructure or config modifications
   - 2) Regression root-cause tracing
   - 3) Immediately after major remote merges
   - Only on these triggers, run `acm adr list` / `acm search --kind=adr` (`npx -y agent-context-memory ...`) or `acm_search` in `sqlite` mode, or slice-read the top `ADR Index Map` (lines 1-35) / keyword-search `.agents/acm/memory/project-changelog.md` in `markdown` mode to pinpoint and read the relevant `LOG-*` block only.
3. **ADR Criteria**: Record an ADR only for a decision, chosen among alternatives, that changes configuration systems, architecture, storage or directory structure, data schemas, dependencies, or public interfaces (CLI, MCP, file formats). Routine features, bug fixes, refactors, and documentation stay in the `task` layer.
4. **Candidate Signals**: The `ready`/commit hint flags an ADR candidate when structural or config terms (architecture, schema, migration, storage structure, dependency, deprecation, compatibility, public interface, restructuring) appear together with config/structure paths in Targets (`package.json`, lock files, `*.config.*`, CI workflows, migrations, schema files, governance/entry rule files) or with a broad change (3 or more top-level areas, or 10 or more paths). Paths or breadth alone never qualify. Judge and propose it per §3.5.
5. **Recording Macro ADRs**: Record via `adr add --task=TSK-X` CLI or `acm_adr_add` (`relatedTaskCode`) in `sqlite` mode without editing Markdown files manually. In `markdown` mode, prepend 1 summary row to `ADR Index Map` and prepend a detail block (`### [LOG-XXXXXX] [YYYY-MM-DD] Title`, issuing `LOG-XXXXXX` via `acm adr add` / `id adr` or MCP; `LOG-00` is a format sample only) at the top of the detail section.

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
3. **Structured CLI, 4-Channel Viewer & Daemonless Stdio MCP Server (18 Tools)**:
   - Use `acm` CLI (`acm <cmd>` or `npx -y agent-context-memory <cmd>`: `id`, `task`, `pattern`, `adr`, `search`, `compact`, `config`, `stats`, `migrate`, `export`, `import`, `cloud`) with `--json` / `--stdin`, the 4-channel local viewer (`acm ui`, `acm view`, offline HTML export, or IDE MCP App `acm_viewer` / `ui://acm/viewer.html`), or the stdio MCP server (`acm mcp`, `acm mcp --sync-plugin`).
   - MCP server emits lightweight workspace-safe `initialize.instructions`, supports `roots/list` multi-workspace auto-switching, and exposes **18 tools**: `acm_status`, `acm_search`, `acm_task_list`, `acm_session_archive`, `acm_task_transcript`, `acm_task_checkpoint`, `acm_task_upsert`, `acm_task_complete`, `acm_task_reorder`, `acm_task_delete`, `acm_pattern_save`, `acm_pattern_get`, `acm_adr_add`, `acm_sync`, `acm_compact`, `acm_viewer`, `acm_viewer_data`, `acm_cloud_sync`.
   - **State-Guarded Task Deletion & Cleanup Suggestions**: `in_progress` and `ready` tasks cannot be deleted. Only `todo`, `paused`, and `done` tasks may be deleted (`acm task delete <idOrCode> [-y|--yes]`, `acm_task_delete`, or viewer UI/TUI), always requiring explicit user re-confirmation and stating that **deleting a task removes ONLY the ACM tracking record and does NOT revert code changes or Git commits**.
4. **Git Orphan Sync (`acm sync`), Cloud Sync (`acm cloud`) & Push Hygiene (`audit-push`)**:
   - `acm sync` shares patterns, ADRs, and archived tasks across clones via a dedicated orphan branch (`acm-memory`) using pure Git Plumbing (`GIT_INDEX_FILE`) without touching code branches.
   - `acm cloud` / `acm_cloud_sync` provides opt-in multi-PC sync (`github-vault`, `google-drive`, `local-folder`) for SQLite/Markdown memory, `config.json`, and optional custom rules with automatic secret scrubbing. `google-drive` stores data only in the hidden Drive `appDataFolder` (`drive.appdata` scope) via browser OAuth (PKCE); provider credentials (GitHub token, Google OAuth refresh token) are kept only in the user-level `credentials.json`, never in `config.json`.
   - `acm audit-push` blocks accidental commits of conflict markers, temporary/scratch files, `.agents/acm/local/*.db*` / WAL / SHM files, `.acm-backup-*`, `credentials.json`, and `machine.json`.
5. **Agent Sandboxes**:
   - Sandboxes such as Codex `workspace-write` make `.agents` and `.git` read-only, so `acm` CLI commands, including reads, fail because the DB cannot be opened or written. Use the MCP `acm_*` tools instead: the MCP server runs outside the sandbox.
   - `acm commit` has no MCP tool. Ask the user to approve running it outside the sandbox. Never treat a denied DB or Git as a non-Git workspace, and never complete the task manually to get around it.
