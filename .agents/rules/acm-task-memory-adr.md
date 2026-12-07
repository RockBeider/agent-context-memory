---
trigger: model_decision
description: Apply when distilling a new reusable solution into the pattern store (P-XXXXXX / legacy P-XX) or reading/recording macro Architecture Decision Records (LOG-XXXXXX / legacy LOG-XX) via ACM CLI/MCP or Markdown stores
---

## 1. Post-Task Knowledge Distillation (Patterns: P-XXXXXX)
- In `sqlite` mode (`.agents/acm/config.json`, `markdownProjection: false` by default), record and query patterns solely via `acm` CLI (`npm run acm --` or `node .agents/acm/runtime/acm-db-cli.cjs`: `pattern add`, `search`) or MCP tools (`acm_pattern_save`, `acm_pattern_get`, `acm_search`) with `supersedes` version chaining—do not write Markdown pattern files manually.
- In `markdown` mode (for confirmed reusable solutions only), create an immutable sharded file (`.agents/acm/memory/patterns/P-XXXXXX-*.md`, issued via `acm` / `npm run acm --` / `node .agents/acm/runtime/acm-db-cli.cjs` `pattern add` / `id pattern` or MCP; `P-00` is a format sample and legacy `P-XX` files remain valid) using the 5-line compact format (`**Date**:`, `**Category**:`, `**Symptom & Root Cause**:`, `**Solution Pattern**:`, `**Related Files**:`) and append 1 summary row to `patterns-index.md`.

## 2. Macro Architecture Decision Records (ADRs: LOG-XXXXXX)
- **Reading**: Only on 3 conditional events (1. global infrastructure/config changes, 2. regression tracing, 3. immediately after large remote merges), run `npm run acm -- adr list` / `npm run acm -- search --kind=adr` (or `acm` / `node .agents/acm/runtime/acm-db-cli.cjs`) or `acm_search` in `sqlite` mode. In `markdown` mode, read only the top `ADR Index Map` (lines 1-35) or keyword-search `.agents/acm/memory/project-changelog.md` to pinpoint `LOG-*`, then read only that detail block.
- **Writing**: Only on macro architectural changes (ADRs), record via `adr add` CLI or `acm_adr_add` in `sqlite` mode without editing Markdown files manually. In `markdown` mode, prepend 1 summary row to `ADR Index Map` and prepend a detail block (`### [LOG-XXXXXX] [YYYY-MM-DD] Title`, issuing `LOG-XXXXXX` via `acm` / `npm run acm --` / `node .agents/acm/runtime/acm-db-cli.cjs` `adr add` / `id adr` or MCP; `LOG-00` is a format sample only) at the top of the detail section. Never log routine feature work or minor bug fixes here; keep those in the `task` tier.
