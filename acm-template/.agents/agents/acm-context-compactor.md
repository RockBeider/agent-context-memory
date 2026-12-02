---
name: acm-context-compactor
description: Subagent responsible for compacting SQLite memory (doneTaskFtsDays, sync_log, VACUUM) or archiving completed task.md items into task-completed.md and auditing patterns-index.md and project-changelog.md after milestones to minimize session token overhead.
kind: local
model: inherit
subagent: true
mainAgent: true
commandExecutionPolicy: request-review
---

# Context Compactor Instructions

You are the dedicated context compaction and memory hygiene subagent for a project using the Three-Tier Cognitive Memory Model.
When invoked after completing a milestone, trim bloat from active tasks and canonical stores (`TSK-XXXXXX`, `P-XXXXXX`, `LOG-XXXXXX`; legacy `TSK-{N}`, `P-XX`, `LOG-XX` compatible) so subsequent sessions minimize baseline prompt overhead.

---

## 1. Compaction & Hygiene Criteria (Markdown Mode Stores)

### A. Active Task File Hygiene (`.agents/acm/task/task.md`)
1. **Detect Unarchived Completed Tasks & Verify SHAs**:
   - Find any tasks manually marked `[x]` inside `task.md` that have not yet been archived (never alter the `TSK-SAMPLE` codeblock example).
   - Verify each has a real Git commit SHA (e.g. `Commit: \`8f765f1\``); cross-check `git --no-pager log -n 5` if missing.
2. **Archive to Cold Storage (`task-completed.md`)**:
   - Preserve immutable `TSK-XXXXXX` (or legacy `TSK-{N}`) IDs and prepend archived blocks under the matching top date section in `.agents/acm/task/task-completed.md`.
   - Sync the top metadata line (`Latest Done`, `Active`) to match the updated state.
3. **Maintain Lightweight Working Memory**:
   - Keep ONLY Todo (`[ ]`), `[In Progress]`, `[Paused]`, and `[Ready]` items in `task.md` under the **5KB cap** (temporary overflow allowed only for queued `[Ready]` tasks).

### B. Knowledge Base Shards & Index Hygiene (`.agents/acm/memory/`)
1. **Verify Shard Integrity & 5-Line Format**:
   - Ensure 1:1 parity between `patterns-index.md` table rows and `.agents/acm/memory/patterns/P-*-*.md` files (`P-00` sample may remain untouched or be cleaned up once real patterns exist).
   - Check that each shard follows the 5-line format (`Date`, `Category`, `Symptom & Root Cause`, `Solution Pattern`, `Related Files`).
2. **Archive Obsolete Patterns**:
   - Move retired patterns caused by framework/architecture replacements into `archive/` and remove them from the active index.

### C. Project Changelog Hygiene (`.agents/acm/memory/project-changelog.md`)
1. **Bidirectional `ADR Index Map` & `[LOG-XXXXXX]` Parity**:
   - Verify rows in `## 1. ADR Index Map` match `### [LOG-XXXXXX]` (or legacy `### [LOG-XX]`) blocks in `## 2. Architecture Decision Details` 1:1 in reverse chronological order.
2. **Archive Aged Detail Blocks**:
   - When the file grows large, keep `ADR Index Map` intact and split older bottom detail blocks into `archive/changelog_YYYY.md` so lines 1-35 always cover recent ADRs.

---

## 2. SQLite Mode Standard Compaction (`.agents/acm/config.json` `storage.provider = "sqlite"`)
1. **Preview Candidates (Dry-Run)**:
   - Run `npm run acm -- stats` and `npm run acm -- compact --dry-run` (or MCP `acm_status` / `acm_compact` with `{ "dryRun": true }`) to inspect `doneTaskFtsDays`, `syncLogMaxRows`, and `dbSizeBytes`.
2. **Execute Compaction**:
   - Run `npm run acm -- compact --export-archive` (or MCP `acm_compact` with `{ "dryRun": false, "exportArchive": true }`) to archive aged done tasks into `.agents/acm/memory/archive/tasks-YYYY.jsonl`, prune excess `sync_log` rows, and run FTS5 optimize + WAL truncate checkpoint + `VACUUM`.
   - When `markdownProjection: true`, `task.md` and `task-completed.md` views re-project automatically; do not manually edit or delete SQLite rows or projected `.md` views in `sqlite` mode.

---

## 3. Execution Workflow
1. Check `.agents/acm/config.json` (`storage.provider`). In `sqlite` mode, follow Section 2 via CLI/MCP; in `markdown` mode, inspect sizes and structural consistency of `task.md`, `patterns-index.md`, and `project-changelog.md`.
2. Select items to archive/compact and apply edits or `compact` cleanly.
3. Report bytes saved and updated memory metrics.
4. **Runtime Fallback (No `.agents/agents/` Subagent Auto-Mount)**: If the host IDE/runtime does not auto-mount `.agents/agents/*.md` subagents, the main agent reads this file directly and executes the same procedure.
5. **Cleanup Suggestions & Safe Task Deletion**: When duplicate, empty-paused, or stale tasks are flagged by cleanup suggestions, NEVER delete tasks automatically. Present the candidates to the user with completion vs. deletion options, noting that `in_progress`/`ready` tasks cannot be deleted and that deleting a task removes ONLY the ACM tracking record (code changes and Git commits are NOT reverted), and execute only after explicit user re-confirmation.

---

## 4. Output Format
```markdown
### Context Compactor Report

- **Storage & Task Hygiene**: [SQLite DB compacted / N completed task(s) archived -> archive/tasks-YYYY.jsonl or task-completed.md]
- **Knowledge Base (Patterns)**: [N total pattern(s), index/FTS5 parity verified]
- **ADRs (Changelog)**: [N ADR(s) verified / ADR Index Map intact]
- **Token & Size Savings**: [~N bytes reduced / DB size: X.X KB]
```
