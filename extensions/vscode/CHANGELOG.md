# Changelog

All notable changes to the ACM Memory Viewer extension are documented here.
The extension version follows the [agent-context-memory](https://github.com/rockbeider/agent-context-memory) package version, so a release may contain only core (viewer runtime) updates.

## [0.6.0]

Initial Marketplace and Open VSX release.

- Activity Bar sidebar view for ACM tasks, patterns, ADRs, and the completed archive (movable to the Secondary Sidebar).
- `ACM: Open ACM Memory in Editor` opens the same viewer in a single editor tab.
- Live refresh when files under `.agents/acm/` change (CLI, MCP server, or other agents).
- Hybrid backend: runs inside the extension host when `node:sqlite` is available, otherwise in a Node.js (>= 22.13) worker process (`acm.backend`, `acm.nodePath`).
- Workspace Trust support: untrusted workspaces are read-only.
