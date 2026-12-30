#!/usr/bin/env node
/**
 * tests/run-tests.cjs
 *
 * Zero-dependency parallel and change-scoped test runner for Agent Context Memory.
 *
 * Usage:
 *   node tests/run-tests.cjs                     # Run all suites in parallel
 *   node tests/run-tests.cjs --fast              # Run fast tier suites only (see --help for counts)
 *   node tests/run-tests.cjs --changed           # Run only suites affected by git status changes
 *   node tests/run-tests.cjs --serial            # Run all suites sequentially (concurrency=1)
 *   node tests/run-tests.cjs --concurrency=4     # Override worker concurrency
 *   node tests/run-tests.cjs non-git compact     # Filter suites by substring keyword(s)
 *   node tests/run-tests.cjs --dry-run           # Print selected suites without running
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const { detectGitBinary, resolveGitExecutable } = require('../scripts/acm/check-git.cjs');

// LPT(Longest Processing Time) 기준 내림차순 정렬: 실측 소요 시간이 긴 스위트를 워커에 먼저 배정해 tail 지연 최소화
// (tier와 무관하게 소요 시간 순. 스위트 추가·변경 시 `npm test` 출력의 스위트별 시간을 보고 위치를 정한다)
const SUITES = [
  {
    file: 'tests/cloud-profile-race.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'scripts/acm/cloud/',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/config.cjs',
    ],
  },
  {
    file: 'tests/cloud-sync.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'bin/',
      'scripts/acm/cloud/',
      'scripts/acm/cloud-cli.cjs',
      'scripts/acm/storage/config.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/markdown-bridge.cjs',
      'scripts/acm/storage/secret-scrubber.cjs',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/mcp-server.cjs',
      'scripts/acm/acm-manifest.cjs',
      'scripts/acm/rule-composer.cjs',
      'scripts/acm/audit-push.cjs',
      'scripts/acm/check-git.cjs',
      'package.json',
    ],
  },
  {
    file: 'tests/viewer.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'bin/',
      'viewer-src/',
      'scripts/acm/viewer/',
      'scripts/acm/cli-viewer.cjs',
      'scripts/release-notes.cjs',
      'scripts/acm/ui-viewer.cjs',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/acm-manifest.cjs',
      'scripts/acm/storage/workspace-registry.cjs',
      'scripts/acm/storage/task-hygiene.cjs',
      'scripts/acm/storage/secret-scrubber.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/shadow-mirror.cjs',
      'scripts/acm/storage/global-store.cjs',
      'scripts/acm/storage/config.cjs',
    ],
  },
  {
    file: 'tests/approval-gate-integration.test.cjs',
    tier: 'e2e',
    matches: [
      'tests/helpers/',
      'bin/',
      'scripts/acm/group-status.cjs',
      'scripts/acm/check-git.cjs',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/mcp-server.cjs',
      'scripts/acm/ui-viewer.cjs',
      'scripts/acm/viewer/read-model.cjs',
      'scripts/acm/storage/task-hygiene.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/markdown-provider.cjs',
      'scripts/acm/storage/markdown-bridge.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/locales/',
    ],
  },
  {
    file: 'tests/commit-approval.test.cjs',
    tier: 'fast',
    matches: [
      'scripts/acm/partial-commit.cjs',
      'scripts/acm/session-files.cjs',
      'scripts/acm/session-hook.cjs',
      'scripts/acm/group-status.cjs',
      'scripts/acm/check-git.cjs',
      'scripts/acm/viewer/read-model.cjs',
      'scripts/acm/locales/',
      'tests/helpers/',
    ],
  },
  {
    file: 'tests/commit-head-move.test.cjs',
    tier: 'fast',
    matches: [
      'scripts/acm/partial-commit.cjs',
      'scripts/acm/session-files.cjs',
      'scripts/acm/session-hook.cjs',
      'scripts/acm/group-status.cjs',
      'tests/helpers/',
    ],
  },
  {
    file: 'tests/commit-join.test.cjs',
    tier: 'fast',
    matches: [
      'scripts/acm/partial-commit.cjs',
      'scripts/acm/session-files.cjs',
      'scripts/acm/group-status.cjs',
      'scripts/acm/task-relations.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/viewer/read-model.cjs',
      'scripts/acm/locales/',
      'tests/helpers/',
    ],
  },
  {
    file: 'tests/commit-batch-recovery.test.cjs',
    tier: 'fast',
    matches: [
      'scripts/acm/partial-commit.cjs',
      'scripts/acm/session-files.cjs',
      'tests/helpers/',
      'scripts/acm/group-status.cjs',
      'scripts/acm/check-git.cjs',
      'scripts/acm/mcp-server.cjs',
      'scripts/acm/ui-viewer.cjs',
      'scripts/acm/viewer/read-model.cjs',
      'scripts/acm/storage/task-hygiene.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/markdown-provider.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/locales/',
    ],
  },
  {
    file: 'tests/mcp-server.test.cjs',
    tier: 'e2e',
    matches: [
      'tests/helpers/',
      'bin/',
      'scripts/acm/mcp-server.cjs',
      'scripts/acm/search-response.cjs',
      'scripts/acm/ide-plugin-sync.cjs',
      'scripts/acm/rule-composer.cjs',
      'scripts/acm/viewer/read-model.cjs',
      'scripts/acm/viewer/ui-template.cjs',
      'scripts/acm/viewer/ui-bundle.cjs',
      'scripts/acm/acm-manifest.cjs',
      'scripts/acm/storage/workspace-registry.cjs',
      'scripts/acm/storage/task-hygiene.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/global-store.cjs',
      'scripts/acm/storage/shadow-mirror.cjs',
    ],
  },
  {
    file: 'tests/e2e-git-lifecycle.test.cjs',
    tier: 'e2e',
    matches: [
      'tests/helpers/',
      'bin/',
      'acm-template/locales/',
      '.agents/hooks.json',
      '.agents/acm/scripts/',
      'scripts/acm/install-template.cjs',
      'scripts/acm/uninstall-template.cjs',
      'scripts/acm/group-status.cjs',
      'scripts/acm/smart-pull.cjs',
      'scripts/acm/audit-push.cjs',
      'scripts/acm/check-git.cjs',
    ],
  },
  {
    file: 'tests/vscode-extension.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'extensions/vscode/',
      'viewer-src/',
      'scripts/build-viewer.cjs',
      'scripts/sync-dist-branch.cjs',
      'scripts/acm/mcp-server.cjs',
      'scripts/acm/viewer/',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/storage/config.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'package.json',
      '.npmignore',
      '.gitignore',
      'LICENSE',
    ],
  },
  {
    file: 'tests/backup-restore.test.cjs',
    tier: 'e2e',
    matches: [
      'tests/helpers/',
      'bin/',
      'scripts/acm/install-template.cjs',
      'scripts/acm/uninstall-template.cjs',
      'scripts/acm/acm-manifest.cjs',
      'scripts/acm/backup-archive.cjs',
      'scripts/acm/backup-git.cjs',
      'scripts/acm/check-git.cjs',
    ],
  },
  {
    file: 'tests/cli-db-commands.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'bin/',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/install-template.cjs',
      'scripts/acm/rule-composer.cjs',
      'scripts/acm/storage/config.cjs',
      'scripts/acm/storage/id-utils.cjs',
      'scripts/acm/storage/task-hygiene.cjs',
      'scripts/acm/storage/markdown-bridge.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/global-store.cjs',
    ],
  },
  {
    file: 'tests/non-destructive-lifecycle.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'bin/',
      'acm-template/',
      '.agents/',
      'scripts/acm/install-template.cjs',
      'scripts/acm/uninstall-template.cjs',
      'scripts/acm/ide-plugin-sync.cjs',
      'scripts/acm/rule-composer.cjs',
      'scripts/acm/sync-agent-rules.cjs',
      'scripts/acm/acm-manifest.cjs',
      'scripts/acm/group-status.cjs',
      'scripts/acm/check-git.cjs',
      'scripts/acm/backup-archive.cjs',
      'scripts/acm/backup-git.cjs',
      'scripts/acm/locales/',
    ],
  },
  {
    file: 'tests/git-orphan-sync.test.cjs',
    tier: 'e2e',
    matches: [
      'tests/helpers/',
      'bin/',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/audit-push.cjs',
      'scripts/acm/check-git.cjs',
      'scripts/acm/storage/git-orphan-sync.cjs',
      'scripts/acm/storage/secret-scrubber.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/storage/id-utils.cjs',
      'scripts/acm/storage/config.cjs',
    ],
  },
  {
    file: 'tests/e2e-install.test.cjs',
    tier: 'e2e',
    matches: [
      'tests/helpers/',
      'bin/',
      'scripts/acm/install-template.cjs',
      'scripts/acm/uninstall-template.cjs',
      'scripts/acm/acm-manifest.cjs',
      'scripts/acm/group-status.cjs',
      'scripts/acm/check-git.cjs',
    ],
  },
  {
    file: 'tests/global-search-store.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'bin/',
      'scripts/acm/storage/global-store.cjs',
      'scripts/acm/storage/shadow-mirror.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/git-orphan-sync.cjs',
      'scripts/acm/storage/config.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/storage/id-utils.cjs',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/install-template.cjs',
      'scripts/acm/uninstall-template.cjs',
    ],
  },
  {
    file: 'tests/push-state-completion.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'scripts/acm/push-state.cjs',
      'scripts/acm/check-git.cjs',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/mcp-server.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/markdown-provider.cjs',
      'scripts/acm/storage/markdown-bridge.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/storage/task-hygiene.cjs',
      'scripts/acm/viewer/read-model.cjs',
      'scripts/acm/locales/',
    ],
  },
  {
    file: 'tests/push-state.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'scripts/acm/push-state.cjs',
      'scripts/acm/check-git.cjs',
      'scripts/acm/group-status.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/storage/id-utils.cjs',
      'scripts/acm/storage/git-orphan-sync.cjs',
      'scripts/acm/viewer/read-model.cjs',
    ],
  },
  {
    file: 'tests/rules-prompts-manifest.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'acm-template/',
      '.agents/acm/ACM_GOVERNANCE.md',
      'AGENTS.md',
      'package.json',
      'LICENSE',
      'scripts/acm/acm-manifest.cjs',
      'scripts/acm/rule-composer.cjs',
      'scripts/acm/agent-profiles.cjs',
      'scripts/acm/sync-agent-rules.cjs',
      'scripts/acm/smart-pull.cjs',
      'scripts/acm/i18n.cjs',
      'scripts/acm/locales/',
    ],
  },
  {
    file: 'tests/non-git-compatibility.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'bin/',
      'scripts/acm/check-git.cjs',
      'scripts/acm/group-status.cjs',
      'scripts/acm/smart-pull.cjs',
      'scripts/acm/audit-push.cjs',
      'scripts/acm/install-template.cjs',
      'scripts/acm/uninstall-template.cjs',
      'scripts/acm/rule-composer.cjs',
      'scripts/acm/acm-db-cli.cjs',
    ],
  },
  {
    file: 'tests/compact-retention.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'bin/',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/storage/config.cjs',
      'scripts/acm/storage/markdown-bridge.cjs',
    ],
  },
  {
    file: 'tests/shadow-mirror.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'bin/',
      'scripts/acm/storage/shadow-mirror.cjs',
      'scripts/acm/storage/config.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/storage/secret-scrubber.cjs',
      'scripts/acm/storage/workspace-registry.cjs',
      'scripts/acm/cloud/project-identity.cjs',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/install-template.cjs',
      'scripts/acm/uninstall-template.cjs',
    ],
  },
  {
    file: 'tests/knowledge-advisor.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'bin/',
      'scripts/acm/knowledge-advisor.cjs',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/group-status.cjs',
      'scripts/acm/mcp-server.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/markdown-provider.cjs',
      'scripts/acm/i18n.cjs',
      'scripts/acm/locales/',
    ],
  },
  {
    file: 'tests/token-stats.test.cjs',
    tier: 'fast',
    matches: [
      'bin/',
      'scripts/acm/token-stats.cjs',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/i18n.cjs',
      'scripts/acm/locales/',
    ],
  },
  {
    file: 'tests/session-archive.test.cjs',
    tier: 'fast',
    matches: ['scripts/acm/storage/session-archive.cjs', 'scripts/acm/session-transcript.cjs',
      'scripts/acm/storage/session-share.cjs', 'scripts/acm/backup-archive.cjs'],
  },
  {
    file: 'tests/session-retention.test.cjs',
    tier: 'fast',
    matches: ['scripts/acm/storage/session-retention.cjs', 'scripts/acm/storage/session-archive.cjs',
      'scripts/acm/storage/checkpoints.cjs'],
  },
  {
    file: 'tests/session-transcript.test.cjs',
    tier: 'fast',
    matches: ['scripts/acm/session-transcript.cjs', 'scripts/acm/session-adapters.cjs',
      'scripts/acm/storage/sqlite-provider.cjs', 'scripts/acm/storage/secret-scrubber.cjs'],
  },
  {
    file: 'tests/session-hook.test.cjs',
    tier: 'fast',
    matches: [
      'scripts/acm/session-hook.cjs',
      'scripts/acm/storage/checkpoints.cjs',
      'scripts/acm/storage/handoff.cjs',
      'scripts/acm/session-files.cjs',
      'scripts/acm/session-launch.cjs',
      'scripts/acm/session-adapters.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/agent-profiles.cjs',
      'scripts/acm/install-template.cjs',
      'bin/agent-context-memory.js',
    ],
  },
  {
    file: 'tests/session-hooks-cli.test.cjs',
    tier: 'fast',
    matches: [
      'scripts/acm/session-hooks-cli.cjs',
      'scripts/acm/session-adapters.cjs',
      'scripts/acm/session-hook.cjs',
      'bin/agent-context-memory.js',
    ],
  },
  {
    file: 'tests/session-resume.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'scripts/acm/session-hook.cjs',
      'scripts/acm/session-files.cjs',
      'scripts/acm/session-adapters.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
    ],
  },
  {
    file: 'tests/commit-dry-run.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'scripts/acm/group-status.cjs',
      'scripts/acm/storage/task-hygiene.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
    ],
  },
  {
    file: 'tests/commit-json.test.cjs',
    tier: 'fast',
    matches: ['tests/helpers/', 'bin/', 'scripts/acm/group-status.cjs', 'scripts/acm/audit-push.cjs', 'scripts/acm/locales/'],
  },
  {
    file: 'tests/commit-type.test.cjs',
    tier: 'fast',
    matches: ['tests/helpers/', 'bin/', 'scripts/acm/group-status.cjs', 'scripts/acm/locales/'],
  },
  {
    file: 'tests/commit-completion-failure.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'scripts/acm/group-status.cjs',
      'scripts/acm/check-git.cjs',
      'scripts/acm/mcp-server.cjs',
      'scripts/acm/ui-viewer.cjs',
      'scripts/acm/viewer/read-model.cjs',
      'scripts/acm/storage/task-hygiene.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
    ],
  },
  {
    file: 'tests/sqlite-concurrency.test.cjs',
    tier: 'fast',
    matches: ['scripts/acm/storage/sqlite-provider.cjs', 'scripts/acm/storage/config.cjs'],
  },
  {
    file: 'tests/sqlite-storage.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/storage/markdown-bridge.cjs',
      'scripts/acm/storage/markdown-provider.cjs',
      'scripts/acm/storage/id-utils.cjs',
      'scripts/acm/storage/config.cjs',
      'scripts/acm/storage/task-hygiene.cjs',
    ],
  },
  {
    file: 'tests/sandbox-access.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'bin/',
      'scripts/acm/check-git.cjs',
      'scripts/acm/group-status.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/locales/',
    ],
  },
  {
    file: 'tests/commit-scope.test.cjs',
    tier: 'fast',
    matches: ['scripts/acm/group-status.cjs'],
  },
  {
    file: 'tests/commit-subtask-guard.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'scripts/acm/group-status.cjs',
      'scripts/acm/storage/task-hygiene.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/markdown-provider.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/mcp-server.cjs',
      'scripts/acm/viewer/read-model.cjs',
      'scripts/acm/locales/',
    ],
  },
  {
    file: 'tests/task-completion-policy.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'scripts/acm/group-status.cjs',
      'scripts/acm/storage/task-hygiene.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/markdown-provider.cjs',
      'scripts/acm/storage/markdown-bridge.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/cloud/merge-engine.cjs',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/mcp-server.cjs',
      'scripts/acm/viewer/read-model.cjs',
      'scripts/acm/locales/',
    ],
  },
  {
    file: 'tests/search-response.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'scripts/acm/search-response.cjs',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/mcp-server.cjs',
      'scripts/acm/storage/global-store.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/markdown-provider.cjs',
      'scripts/acm/locales/',
    ],
  },
  {
    file: 'tests/knowledge-usage.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'scripts/acm/knowledge-advisor.cjs',
      'scripts/acm/search-response.cjs',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/mcp-server.cjs',
      'scripts/acm/viewer/read-model.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/shadow-mirror.cjs',
      'scripts/acm/locales/',
    ],
  },
  {
    file: 'tests/knowledge-failure.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'scripts/acm/knowledge-advisor.cjs',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/mcp-server.cjs',
      'scripts/acm/group-status.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/locales/',
    ],
  },
  {
    file: 'tests/ready-warnings.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'scripts/acm/group-status.cjs',
      'scripts/acm/acm-db-cli.cjs',
      'scripts/acm/mcp-server.cjs',
      'scripts/acm/viewer/read-model.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/markdown-provider.cjs',
      'scripts/acm/locales/',
    ],
  },
  {
    file: 'tests/commit-conflict-check.test.cjs',
    tier: 'fast',
    matches: ['tests/helpers/', 'scripts/acm/group-status.cjs', 'scripts/acm/check-git.cjs', 'scripts/acm/locales/'],
  },
  {
    file: 'tests/commit-ready-gate.test.cjs',
    tier: 'fast',
    matches: [
      'tests/helpers/',
      'scripts/acm/group-status.cjs',
      'scripts/acm/storage/task-hygiene.cjs',
      'scripts/acm/storage/sqlite-provider.cjs',
      'scripts/acm/storage/markdown-provider.cjs',
      'scripts/acm/storage/memory-store.cjs',
      'scripts/acm/viewer/read-model.cjs',
      'scripts/acm/locales/',
    ],
  },
];

function parseCliArgs(argv = []) {
  let fast = false;
  let serial = false;
  let changed = false;
  let dryRun = false;
  let help = false;
  let concurrency = null;
  const filters = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i] || '').trim();
    if (!arg) continue;
    if (arg === '--fast') {
      fast = true;
    } else if (arg === '--serial') {
      serial = true;
    } else if (arg === '--changed') {
      changed = true;
    } else if (arg === '--dry-run' || arg === '--list') {
      dryRun = true;
    } else if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg.startsWith('--concurrency=')) {
      const parsed = Number(arg.slice('--concurrency='.length));
      if (Number.isInteger(parsed) && parsed >= 1) concurrency = parsed;
    } else if (arg === '--concurrency') {
      const next = Number(argv[i + 1]);
      if (Number.isInteger(next) && next >= 1) {
        concurrency = next;
        i += 1;
      }
    } else if (!arg.startsWith('-')) {
      filters.push(arg.toLowerCase());
    }
  }

  return { fast, serial, changed, dryRun, help, concurrency, filters };
}

function getChangedFiles(cwd = ROOT_DIR) {
  const gitCheck = detectGitBinary();
  if (!gitCheck || !gitCheck.available) {
    return null;
  }
  const res = spawnSync(resolveGitExecutable(), ['-c', 'core.quotepath=false', '--no-pager', 'status', '--porcelain'], {
    cwd,
    encoding: 'utf-8',
    shell: false,
    env: { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat' },
  });
  if (res.error || res.status !== 0) {
    return null;
  }

  const changed = new Set();
  for (const rawLine of String(res.stdout || '').split(/\r?\n/)) {
    if (rawLine.trim().length < 3) continue;
    const rawPath = rawLine.slice(3).trim();
    const parts = rawPath.includes(' -> ') ? rawPath.split(' -> ') : [rawPath];
    for (const part of parts) {
      const cleaned = part.replace(/^"|"$/g, '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
      if (cleaned) changed.add(cleaned);
    }
  }
  return Array.from(changed);
}

function suiteMatchesPath(suite, relPath) {
  if (relPath === suite.file) return true;
  return suite.matches.some((rule) =>
    rule.endsWith('/') ? relPath.startsWith(rule) : relPath === rule
  );
}

function selectSuites(opts) {
  let selected = [...SUITES];

  if (opts.fast) {
    selected = selected.filter((suite) => suite.tier === 'fast');
  }

  if (opts.changed) {
    const changedFiles = getChangedFiles(ROOT_DIR);
    if (changedFiles === null) {
      console.warn('[Test Runner] Git status unavailable; falling back to all test suites.');
    } else {
      selected = selected.filter((suite) =>
        changedFiles.some((file) => suiteMatchesPath(suite, file))
      );
    }
  }

  if (opts.filters.length > 0) {
    selected = selected.filter((suite) => {
      const lower = suite.file.toLowerCase();
      return opts.filters.some((f) => lower.includes(f));
    });
  }

  return selected;
}

function resolveConcurrency(opts, totalSuites) {
  if (opts.serial) return 1;
  const envVal = Number(process.env.ACM_TEST_CONCURRENCY);
  const cpuCount = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  const defaultCap =
    process.platform === 'win32'
      ? Math.min(5, Math.max(2, cpuCount || 2))
      : Math.min(8, Math.max(2, (cpuCount || 2) - 1));
  const desired = opts.concurrency || (Number.isInteger(envVal) && envVal >= 1 ? envVal : defaultCap);
  return Math.max(1, Math.min(desired, Math.max(1, totalSuites)));
}

function runSuite(suite, progressState) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const child = spawn(process.execPath, [path.join(ROOT_DIR, suite.file)], {
      cwd: ROOT_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      // Pin layered agent detection to project signals so the runner's own agent env (CLAUDECODE,
      // AI_AGENT) and home traces never change install targets inside suites.
      env: { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat', ACM_AGENT_DETECTION: 'project' },
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutLineBuf = '';
    child.stdout.on('data', (chunk) => {
      stdoutChunks.push(chunk);
      if (progressState) {
        stdoutLineBuf += chunk.toString('utf-8');
        const lines = stdoutLineBuf.split(/\r?\n/);
        stdoutLineBuf = lines.pop() || '';
        for (const line of lines) {
          if (/^\[PASS\]/i.test(line.trim())) {
            progressState.passCount += 1;
          }
        }
      }
    });
    child.stderr.on('data', (chunk) => stderrChunks.push(chunk));

    child.on('error', (err) => {
      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
      resolve({
        file: suite.file,
        code: 1,
        elapsedSec,
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
        stderr: `${Buffer.concat(stderrChunks).toString('utf-8')}\n${err.message}`,
      });
    });

    child.on('close', (code) => {
      if (progressState && stdoutLineBuf && /^\[PASS\]/i.test(stdoutLineBuf.trim())) {
        progressState.passCount += 1;
      }
      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
      resolve({
        file: suite.file,
        code: code === null ? 1 : code,
        elapsedSec,
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
      });
    });
  });
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      [
        'Usage: node tests/run-tests.cjs [options] [suite-filters...]',
        '',
        `Suites: ${SUITES.length} total (${SUITES.filter((s) => s.tier === 'fast').length} fast, ${SUITES.filter((s) => s.tier === 'e2e').length} e2e)`,
        '',
        'Options:',
        '  --fast               Run fast tier suites only (skip e2e tier)',
        '  --changed            Run only suites affected by current git working tree changes',
        '  --serial             Run suites sequentially (concurrency=1)',
        '  --concurrency=<N>    Max parallel suites (default: min(5, CPUs) on Windows, min(8, CPUs-1) otherwise)',
        '  --dry-run, --list    Print selected suites and concurrency without executing',
        '  -h, --help           Show help',
      ].join('\n')
    );
    process.exit(0);
  }

  // 워커 자식 프로세스들이 ACM_GIT_BIN_CACHE 환경 변수를 상속받도록 runner 시작 시 1회 예열
  detectGitBinary();

  const selected = selectSuites(opts);
  if (selected.length === 0) {
    console.log('[Test Runner] No test suites matched current criteria; skipping.');
    process.exit(0);
  }

  const concurrency = resolveConcurrency(opts, selected.length);
  const tierLabel = opts.fast ? ', tier=fast' : '';
  console.log(`[Test Runner] Selected ${selected.length}/${SUITES.length} suite(s) (concurrency=${concurrency}${tierLabel}):`);
  for (const suite of selected) {
    console.log(`  - ${suite.file}`);
  }

  if (opts.dryRun) {
    console.log('[Dry-Run] Exited without executing tests.');
    process.exit(0);
  }

  const overallStart = Date.now();
  const results = new Array(selected.length);
  let nextIndex = 0;
  let completedCount = 0;
  const activeSuites = new Map();

  const rawHeartbeat = process.env.ACM_TEST_HEARTBEAT_SEC;
  const heartbeatSec = rawHeartbeat === undefined || rawHeartbeat === '' ? 30 : Number(rawHeartbeat);
  let heartbeatTimer = null;
  if (Number.isFinite(heartbeatSec) && heartbeatSec > 0) {
    heartbeatTimer = setInterval(() => {
      if (activeSuites.size === 0) return;
      const overallSec = Math.round((Date.now() - overallStart) / 1000);
      const summary = Array.from(activeSuites.entries())
        .map(([file, state]) => {
          const suiteSec = Math.round((Date.now() - state.startedAt) / 1000);
          return `${path.basename(file)} (${state.passCount} checks, ${suiteSec}s)`;
        })
        .join(', ');
      console.log(`[Test Runner] Running (${overallSec}s, ${completedCount}/${selected.length} done): ${summary}`);
    }, heartbeatSec * 1000);
    if (typeof heartbeatTimer.unref === 'function') {
      heartbeatTimer.unref();
    }
  }

  async function worker() {
    while (true) {
      const idx = nextIndex++;
      if (idx >= selected.length) return;
      const suite = selected[idx];
      const progressState = { startedAt: Date.now(), passCount: 0 };
      activeSuites.set(suite.file, progressState);
      let res;
      try {
        res = await runSuite(suite, progressState);
      } finally {
        activeSuites.delete(suite.file);
        completedCount += 1;
      }
      results[idx] = res;
      if (res.code === 0) {
        console.log(`[PASS] ${res.file} (${res.elapsedSec}s)`);
      } else {
        console.error(`[FAIL] ${res.file} (exit=${res.code}, ${res.elapsedSec}s)`);
      }
    }
  }

  const workers = [];
  for (let i = 0; i < concurrency; i++) {
    workers.push(worker());
  }
  try {
    await Promise.all(workers);
  } finally {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
    }
  }

  const totalElapsedSec = ((Date.now() - overallStart) / 1000).toFixed(2);
  const failed = results.filter((r) => r.code !== 0);
  const passedCount = results.length - failed.length;
  console.log(`[Test Runner] Summary: Passed ${passedCount}/${results.length} suite(s) in ${totalElapsedSec}s (concurrency=${concurrency}).`);

  if (failed.length > 0) {
    for (const f of failed) {
      console.error(`\n=== FAILURE OUTPUT: ${f.file} (exit=${f.code}) ===`);
      if (f.stdout.trim()) console.error(f.stdout.trimEnd());
      if (f.stderr.trim()) console.error(f.stderr.trimEnd());
    }
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[Test Runner Error]', err);
  process.exit(1);
});
