<!-- ACM_GOVERNANCE_START -->
# Agent Context Memory (ACM) Pointer
- [Activation Guard] Apply ACM ONLY when `.agents/acm/config.json` exists in this workspace. If missing, ignore this block completely (do NOT run `acm` commands, do NOT create `.agents/acm/` files, and never auto-install) and follow project rules normally.
- [Mandatory Read] When `.agents/acm/config.json` exists, before starting work read ONLY the top marker block of [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md) (through the `ACM_GOVERNANCE_END` marker, within the first 12 lines) and follow it; read the Canonical Spec below the block only under the conditions the block lists.
<!-- ACM_GOVERNANCE_END -->

---

# Project Execution Rules
<!-- Add project-specific execution rules, coding standards, and business guidelines below. -->
