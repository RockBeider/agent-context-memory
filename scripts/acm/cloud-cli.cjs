#!/usr/bin/env node
/**
 * scripts/acm/cloud-cli.cjs
 *
 * 멀티 작업환경(회사/집) 온라인 동기화 CLI (acm cloud <setup|status|list|push|pull|unlink|logout|branch|profile>).
 * Provider: github-vault, local-folder, google-drive(appDataFolder + 브라우저 OAuth PKCE).
 */

const path = require('path');
const readline = require('readline');
const { loadConfig } = require('./storage/config.cjs');
const { parseLangFlag, resolveLanguage, createTranslator } = require('./i18n.cjs');
const { isInteractiveTerminal, loadClack } = require('./sync-agent-rules.cjs');
const { resolveGitHubToken } = require('./cloud/credentials.cjs');
const { deriveProjectId } = require('./cloud/project-identity.cjs');
const { GitHubVaultProvider, DEFAULT_VAULT_REPO_NAME } = require('./cloud/providers/github-vault.cjs');
const { LocalFolderProvider } = require('./cloud/providers/local-folder.cjs');
const {
  authorizeGoogleDrive,
  setupCloudSync,
  getCloudStatus,
  listCloudProjects,
  pushCloudSync,
  pullCloudSync,
  unlinkCloudSync,
  logoutCloudSync,
  diffCloudSync,
  listCloudBranches,
  createCloudBranch,
  switchCloudBranch,
  resetCloudBranch,
  deleteCloudBranch,
  listCloudProfiles,
  createCloudProfile,
  cloneCloudProfile,
  renameCloudProfile,
  switchCloudProfile,
  resetCloudProfile,
  deleteCloudProfile,
} = require('./cloud/cloud-sync.cjs');

const VALUE_FLAGS = new Set([
  'provider',
  'repo',
  'branch',
  'folder',
  'project-id',
  'token',
  'strategy',
  'lang',
  'api-base-url',
  'client-id',
  'client-secret',
  'from',
  'prefer',
  'direction',
  'name',
]);

const BOOLEAN_FLAGS = new Set([
  'no-create-repo',
  'create-repo',
  'include-custom-config',
  'no-custom-config',
  'scrub',
  'no-scrub',
  'apply-root-rules',
  'no-backup',
  'skip-custom-config',
  'force',
  'dry-run',
  'non-interactive',
  'json',
  'no-browser',
  'revoke',
  'empty',
  'switch',
  'create',
  'all',
  'yes',
  'help',
]);

function parseArgs(argv = []) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i] || '');
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
      continue;
    }
    if (arg === '-y') {
      flags.yes = true;
      continue;
    }
    if (arg === '-l') {
      if (argv[i + 1] && !String(argv[i + 1]).startsWith('-')) {
        flags.lang = String(argv[i + 1]);
        i += 1;
      }
      continue;
    }
    if (arg.startsWith('-l=')) {
      flags.lang = arg.slice(3);
      continue;
    }
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        const key = arg.slice(2, eqIdx);
        flags[key] = arg.slice(eqIdx + 1);
      } else {
        const key = arg.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = true;
        } else if (VALUE_FLAGS.has(key) && argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith('-')) {
          flags[key] = String(argv[i + 1]);
          i += 1;
        } else {
          flags[key] = true;
        }
      }
      continue;
    }
    positionals.push(arg);
  }

  return { positionals, flags };
}

function askLineFallback(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`${question} `, (ans) => {
      rl.close();
      resolve(String(ans || '').trim());
    });
  });
}

async function promptSelect(clack, message, choices) {
  if (clack) {
    const picked = await clack.select({ message, options: choices });
    if (clack.isCancel(picked)) return null;
    return picked;
  }
  console.log(message);
  choices.forEach((c, idx) => {
    console.log(`  ${idx + 1}. ${c.label}${c.hint ? ` - ${c.hint}` : ''}`);
  });
  const ans = await askLineFallback(`Select (1-${choices.length}):`);
  const idx = parseInt(ans, 10) - 1;
  if (Number.isInteger(idx) && choices[idx]) return choices[idx].value;
  return choices[0] ? choices[0].value : null;
}

async function promptText(clack, message, defaultValue = '', isSecret = false) {
  if (clack) {
    const res = isSecret
      ? await clack.password({ message })
      : await clack.text({
          message,
          defaultValue: defaultValue || undefined,
          placeholder: defaultValue || undefined,
        });
    if (clack.isCancel(res)) return null;
    const val = String(res || '').trim();
    return val || defaultValue;
  }
  const suffix = defaultValue && !isSecret ? ` [${defaultValue}]` : '';
  const ans = await askLineFallback(`${message}${suffix}:`);
  return ans || defaultValue;
}

async function promptConfirm(clack, message, initialValue = true) {
  if (clack) {
    const res = await clack.confirm({ message, initialValue });
    if (clack.isCancel(res)) return null;
    return Boolean(res);
  }
  const hint = initialValue ? '[Y/n]' : '[y/N]';
  const ans = (await askLineFallback(`${message} ${hint}`)).toLowerCase();
  if (!ans) return initialValue;
  return ans === 'y' || ans === 'yes';
}

// 공통 프로필 API의 오류 코드를 CLI 언어 문구로 바꾼다(코어 메시지는 그대로 둔다).
const PROFILE_ERROR_KEYS = {
  PROFILE_NOT_FOUND: 'cloud.profileErrNotFound',
  PROFILE_PROTECTED: 'cloud.profileErrProtected',
  PROFILE_AUTO_ID: 'cloud.profileErrAutoId',
  INVALID_PROFILE: 'cloud.profileErrInvalidId',
  INVALID_PROFILE_NAME: 'cloud.profileErrInvalidName',
  PROFILE_ID_FAILED: 'cloud.profileErrIdFailed',
  PROFILE_STALE: 'cloud.profileErrStale',
  PROFILE_SHARED_BRANCH: 'cloud.profileErrSharedBranch',
  PROFILE_READ_FAILED: 'cloud.profileErrReadFailed',
  PROFILE_BACKUP_FAILED: 'cloud.profileErrBackupFailed',
  PROFILE_RECOVERY_FAILED: 'cloud.profileErrRecoveryFailed',
  PROFILE_FORKED: 'cloud.profileErrForked',
  PROFILE_OUTCOME_UNKNOWN: 'cloud.profileErrOutcomeUnknown',
  REMOTE_RESET: 'cloud.remoteReset',
};

function formatCloudError(err, tr) {
  if (!err) return 'Unknown error';
  if (PROFILE_ERROR_KEYS[err.code]) {
    return tr(PROFILE_ERROR_KEYS[err.code], { backup: err.backupPath || '-' });
  }
  if (err.code === 'CONFLICT' && err.reason === 'LOCKED') {
    return tr('cloud.lockBusy', { path: err.lockPath || '-' });
  }
  if (err.code === 'REPO_PUBLIC_FORBIDDEN') {
    return tr('cloud.githubRepoPublicError', { repo: err.repo || '' });
  }
  if (err.code === 'REPO_CREATE_FORBIDDEN') {
    return tr('cloud.githubRepoCreatePermError', { repo: err.repo || '' });
  }
  if (err.code === 'REPO_NOT_FOUND') {
    return `${err.message}\n${tr('cloud.githubRepoNotFoundHint')}`;
  }
  if (err.code === 'BRANCH_EXISTS') {
    return tr('cloud.branchExists', { branch: err.branch || '' });
  }
  if (err.code === 'BRANCH_NOT_FOUND' && err.branch && !String(err.message).startsWith('[')) {
    return tr('cloud.branchNotFound', { branch: err.branch, repo: err.repo || 'the vault' });
  }
  if (err.code === 'BRANCH_IS_DEFAULT') {
    return tr('cloud.branchIsDefault', { branch: err.branch || '' });
  }
  if (err.code === 'GDRIVE_CLIENT_MISSING') {
    return tr('cloud.gdriveClientMissing');
  }
  if (err.code === 'AUTH_TIMEOUT') {
    return tr('cloud.gdriveAuthTimeout');
  }
  if (err.code === 'AUTH_REQUIRED' && err.provider === 'google-drive') {
    return err.reason === 'invalid_grant' ? tr('cloud.gdriveReauthRequired') : tr('cloud.gdriveAuthRequired');
  }
  return err.message || String(err);
}

/**
 * OAuth 진행 안내는 --json 출력과 섞이지 않도록 stderr로 보낸다.
 */
function createAuthLogger(flags) {
  return (line) => {
    if (flags.json) console.error(line);
    else console.log(line);
  };
}

function emitResult(flags, payload, lines = []) {
  if (flags.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  const outLines = Array.isArray(lines) ? lines : [lines];
  for (const line of outLines) {
    if (line !== undefined && line !== null && line !== '') {
      console.log(line);
    }
  }
}

function buildGoogleDriveOptions(flags) {
  return {
    clientId: flags['client-id'],
    clientSecret: flags['client-secret'],
    noBrowser: Boolean(flags['no-browser']),
  };
}

async function runInteractiveSetup(rootDir, flags, cfg, tr, lang) {
  const clack = await loadClack();
  const providerChoices = [
    {
      value: 'github-vault',
      label: 'github-vault',
      hint: tr('cloud.githubPrivateRepoHint'),
    },
    {
      value: 'google-drive',
      label: 'google-drive',
      hint: tr('cloud.gdriveHint'),
    },
    {
      value: 'local-folder',
      label: 'local-folder',
      hint: tr('cloud.localFolderHint'),
    },
  ];

  const provider =
    flags.provider ||
    (await promptSelect(clack, tr('cloud.promptProvider'), providerChoices));
  if (!provider) {
    console.log(tr('cloud.setupCancelled'));
    return null;
  }

  const setupOpts = {
    provider,
    dryRun: Boolean(flags['dry-run']),
    apiBaseUrl: flags['api-base-url'],
  };

  let probeProvider = null;

  if (provider === 'github-vault') {
    if (!flags.json) {
      console.log(tr('cloud.githubPrivateNotice'));
    }

    let token = flags.token || null;
    const resolvedTok = resolveGitHubToken({ token });
    if (resolvedTok && resolvedTok.token) {
      token = resolvedTok.token;
    } else {
      token = await promptText(clack, tr('cloud.githubPromptToken'), '', true);
      if (!token) {
        console.log(tr('cloud.setupCancelled'));
        return null;
      }
      setupOpts.token = token;
    }

    const tempGh = new GitHubVaultProvider({
      repo: flags.repo || (cfg.online && cfg.online.githubVault && cfg.online.githubVault.repo),
      branch: flags.branch || (cfg.online && cfg.online.githubVault && cfg.online.githubVault.branch) || 'main',
      token,
      apiBaseUrl: flags['api-base-url'],
    });
    const user = await tempGh.getAuthenticatedUser();
    const defaultRepo =
      flags.repo ||
      (cfg.online && cfg.online.githubVault && cfg.online.githubVault.repo) ||
      `${user.login}/${DEFAULT_VAULT_REPO_NAME}`;

    const repoInput =
      flags.repo || (await promptText(clack, tr('cloud.githubPromptRepo'), defaultRepo, false));
    if (!repoInput) {
      console.log(tr('cloud.setupCancelled'));
      return null;
    }
    setupOpts.repo = repoInput;
    setupOpts.branch = flags.branch || 'main';

    const checkGh = new GitHubVaultProvider({
      repo: repoInput,
      branch: setupOpts.branch,
      token,
      apiBaseUrl: flags['api-base-url'],
    });

    let repoExists = true;
    try {
      await checkGh.ensurePrivateRepo({ createIfMissing: false, dryRun: true });
    } catch (err) {
      if (err.code === 'REPO_NOT_FOUND') {
        repoExists = false;
      } else {
        throw err;
      }
    }

    if (!repoExists) {
      if (flags['no-create-repo']) {
        setupOpts.createRepo = false;
      } else {
        const shouldCreate = await promptConfirm(
          clack,
          tr('cloud.githubPromptCreateRepo', { repo: repoInput }),
          true
        );
        if (!shouldCreate) {
          console.log(tr('cloud.setupCancelled'));
          return null;
        }
        setupOpts.createRepo = true;
      }
    }
    probeProvider = checkGh;
  } else if (provider === 'local-folder') {
    const defaultFolder =
      flags.folder ||
      (cfg.online && cfg.online.localFolder && cfg.online.localFolder.path) ||
      '';
    const folderInput =
      flags.folder || (await promptText(clack, tr('cloud.promptFolder'), defaultFolder, false));
    if (!folderInput) {
      console.log(tr('cloud.setupCancelled'));
      return null;
    }
    setupOpts.folderPath = folderInput;
    probeProvider = new LocalFolderProvider({ folderPath: folderInput });
  } else if (provider === 'google-drive') {
    if (!flags.json) {
      console.log(tr('cloud.gdriveNotice'));
    }
    Object.assign(setupOpts, buildGoogleDriveOptions(flags));
    // 인증을 먼저 완료(credentials.json 저장)해 기존 원격 프로젝트 슬롯을 조회하고,
    // 이후 setupCloudSync는 저장된 refresh token을 재사용한다.
    const authRes = setupOpts.dryRun
      ? null
      : await authorizeGoogleDrive({ ...setupOpts, lang, log: createAuthLogger(flags) });
    probeProvider = authRes ? authRes.provider : null;
  }

  const derived = deriveProjectId(rootDir, cfg);
  let projectId = flags['project-id'] || derived.projectId;
  if (!flags['project-id'] && probeProvider) {
    try {
      const existingProjects = await probeProvider.listProjects();
      if (Array.isArray(existingProjects) && existingProjects.length > 0) {
        const slotOptions = [
          {
            value: derived.projectId,
            label: tr('cloud.promptProjectSlotNew', { projectId: derived.projectId }),
          },
          ...existingProjects
            .filter((p) => p.projectId !== derived.projectId)
            .map((p) => ({
              value: p.projectId,
              label: `${p.projectId} (rev ${p.revision}, ${p.updatedAt || ''})`,
            })),
        ];
        if (slotOptions.length > 1) {
          const selectedSlot = await promptSelect(clack, tr('cloud.promptProjectSlot'), slotOptions);
          if (!selectedSlot) {
            console.log(tr('cloud.setupCancelled'));
            return null;
          }
          projectId = selectedSlot;
        }
      }
    } catch (_) {}
  }

  if (!flags['project-id']) {
    const typedId = await promptText(clack, tr('cloud.promptProjectId'), projectId, false);
    if (!typedId) {
      console.log(tr('cloud.setupCancelled'));
      return null;
    }
    projectId = typedId;
  }
  setupOpts.projectId = projectId;

  if (flags['include-custom-config']) {
    setupOpts.includeCustomConfig = true;
  } else if (flags['no-custom-config']) {
    setupOpts.includeCustomConfig = false;
  } else {
    const inc = await promptConfirm(
      clack,
      tr('cloud.promptIncludeCustomConfig'),
      Boolean(cfg.online && cfg.online.includeCustomConfig)
    );
    if (inc === null) {
      console.log(tr('cloud.setupCancelled'));
      return null;
    }
    setupOpts.includeCustomConfig = inc;
  }

  if (flags['no-scrub']) {
    setupOpts.autoScrub = false;
  } else if (flags.scrub) {
    setupOpts.autoScrub = true;
  } else {
    const scrubAns = await promptConfirm(clack, tr('cloud.promptAutoScrub'), true);
    if (scrubAns === null) {
      console.log(tr('cloud.setupCancelled'));
      return null;
    }
    setupOpts.autoScrub = scrubAns;
  }

  return setupOpts;
}

// ----------------------------------------------------------------------
// push/pull 차이 비교 표시와 선택
// ----------------------------------------------------------------------

const MAX_REPORT_FIELDS = 6;
const MAX_REPORT_HUNK_LINES = 12;

function shortValue(value) {
  const text = typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value === undefined ? null : value);
  const oneLine = String(text).replace(/\s+/g, ' ');
  return oneLine.length > 100 ? `${oneLine.slice(0, 97)}...` : oneLine;
}

function shortTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return '-';
  if (n < 1024) return `${n}B`;
  return `${(n / 1024).toFixed(1)}KB`;
}

function sideLabel(side, tr) {
  if (side === 'local') return tr('cloud.diffSideLocal');
  if (side === 'remote') return tr('cloud.diffSideRemote');
  return tr('cloud.diffNewerSame');
}

function itemLabel(item) {
  if (item.type === 'record') return `[${item.kind}] ${item.code || item.uid} "${item.title}"`;
  if (item.type === 'config') return `config ${item.path}`;
  return item.path;
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 공유 설정 차이 표시: 객체 값이면 달라진 하위 키만 보여준다.
 */
function configDetailLines(item) {
  if (isPlainObject(item.local) && isPlainObject(item.remote)) {
    const lines = [];
    for (const k of Array.from(new Set([...Object.keys(item.local), ...Object.keys(item.remote)])).sort()) {
      if (JSON.stringify(item.local[k]) === JSON.stringify(item.remote[k])) continue;
      lines.push(`      ${k}`);
      lines.push(`        L: ${shortValue(item.local[k])}`);
      lines.push(`        R: ${shortValue(item.remote[k])}`);
    }
    if (lines.length > 0) return lines;
  }
  return [`        L: ${shortValue(item.local)}`, `        R: ${shortValue(item.remote)}`];
}

function recordDetailLines(item, tr) {
  const lines = [];
  if (item.autoMerge) {
    lines.push(
      item.overlapFields.length > 0
        ? tr('cloud.diffAutoMergeOverlap', { fields: item.overlapFields.join(', ') })
        : tr('cloud.diffAutoMerge')
    );
  }
  for (const f of item.fields.slice(0, MAX_REPORT_FIELDS)) {
    const merge = f.merge ? ` (${f.merge === 'conflict' ? tr('cloud.diffFieldConflict') : sideLabel(f.merge, tr)})` : '';
    lines.push(`      ${f.field}${merge}`);
    lines.push(`        L: ${shortValue(f.local)}`);
    lines.push(`        R: ${shortValue(f.remote)}`);
  }
  if (item.fields.length > MAX_REPORT_FIELDS) lines.push(`      ... +${item.fields.length - MAX_REPORT_FIELDS}`);
  return lines;
}

function fileDetailLines(item, tr) {
  if (!Array.isArray(item.hunks)) return [];
  const lines = item.hunks
    .slice(0, MAX_REPORT_HUNK_LINES)
    .map((h) => `      ${h.side === 'local' ? 'L' : 'R'} ${String(h.line).padStart(4)}│ ${h.text}`);
  const total = (item.localOnlyLines || 0) + (item.remoteOnlyLines || 0);
  if (total > lines.length) lines.push(tr('cloud.diffMore', { count: total - lines.length }));
  return lines;
}

/**
 * 차이 보고서 문자열 목록을 만든다(대화형 선택 전 표시, diff 명령, dry-run 출력에 공용).
 */
function renderDiffReport(plan, tr) {
  const { diff, direction } = plan;
  if (!plan.remoteExists) return [tr('cloud.diffNoRemote')];
  const lines = [
    tr(plan.remoteUpdatedAt ? 'cloud.diffHeader' : 'cloud.diffHeaderShort', {
      direction,
      flow: direction === 'push' ? tr('cloud.diffFlowPush') : tr('cloud.diffFlowPull'),
      remoteRevision: plan.remoteRevision,
      remoteUpdatedAt: shortTime(plan.remoteUpdatedAt),
      remoteMachine: plan.remoteMachine || '-',
    }),
  ];
  if (!diff.summary.hasDifferences) {
    lines.push(tr('cloud.diffNone'));
    return lines;
  }
  const r = diff.records;
  lines.push(
    tr('cloud.diffRecordsSummary', {
      conflicts: r.conflicts.length,
      localOnly: r.localOnly.length,
      remoteOnly: r.remoteOnly.length,
      identical: r.identical,
    })
  );
  for (const item of r.conflicts) {
    lines.push(
      tr('cloud.diffRecordLine', {
        kind: item.kind,
        code: item.code || item.uid,
        title: item.title,
        localTime: shortTime(item.localUpdatedAt),
        remoteTime: shortTime(item.remoteUpdatedAt),
        newer: sideLabel(item.newer, tr),
      })
    );
    lines.push(...recordDetailLines(item, tr));
  }
  if (diff.config.length > 0) {
    lines.push(tr('cloud.diffConfigHeader', { count: diff.config.length }));
    for (const item of diff.config) {
      lines.push(`  - ${item.path}`);
      lines.push(...configDetailLines(item));
    }
  }
  const f = diff.files;
  if (!f.skipped && (f.changed.length || f.localOnly.length || f.remoteOnly.length)) {
    lines.push(
      tr('cloud.diffFilesSummary', {
        changed: f.changed.length,
        localOnly: f.localOnly.length,
        remoteOnly: f.remoteOnly.length,
      })
    );
    for (const item of f.changed) {
      lines.push(
        item.binary || !Array.isArray(item.hunks)
          ? tr('cloud.diffFileBinary', {
              path: item.path,
              localSize: formatBytes(item.localSize),
              remoteSize: formatBytes(item.remoteSize),
            })
          : tr('cloud.diffFileLine', {
              path: item.path,
              localSize: formatBytes(item.localSize),
              remoteSize: formatBytes(item.remoteSize),
              localLines: item.localOnlyLines,
              remoteLines: item.remoteOnlyLines,
            })
      );
      lines.push(...fileDetailLines(item, tr));
    }
    for (const item of f.localOnly) {
      lines.push(
        tr('cloud.diffFileLocalOnly', {
          path: item.path,
          effect: direction === 'push' ? tr('cloud.diffEffectUpload') : tr('cloud.diffEffectKeepLocal'),
        })
      );
    }
    for (const item of f.remoteOnly) {
      lines.push(
        tr(direction === 'push' ? 'cloud.diffFileRemoteOnlyPush' : 'cloud.diffFileRemoteOnlyPull', { path: item.path })
      );
    }
  }
  return lines;
}

/**
 * 대화형 터미널에서 push/pull 전에 차이를 보여주고 일괄/항목별 선택을 받는다.
 * 반환: { prefer, choices } | { cancelled: true } | {} (선택 불필요·비대화형)
 */
async function resolveSyncChoicesInteractively(rootDir, flags, tr, lang, direction, extra = {}) {
  if (flags.prefer || flags.json || flags.force || flags['dry-run']) return {};
  if (!isInteractiveTerminal({ nonInteractive: Boolean(flags['non-interactive']) })) return {};

  const plan = await diffCloudSync(rootDir, {
    direction,
    lang,
    apiBaseUrl: flags['api-base-url'],
    ...extra,
  });
  if (!plan.remoteExists) return {};
  for (const line of renderDiffReport(plan, tr)) console.log(line);
  const items = plan.choiceItems;
  if (items.length === 0) return {};

  // 한쪽을 통째로 고르면 다른 쪽 수정이 사라지므로, 자동 병합할 레코드가 있으면 자동 병합을 권장한다.
  const autoMergeCount = items.filter((item) => item.autoMerge).length;
  const recommended = autoMergeCount > 0 ? 'newer' : direction === 'push' ? 'local' : 'remote';
  const clack = await loadClack();
  const bulkChoices = [
    { value: 'local', label: tr('cloud.diffBulkLocal') },
    { value: 'remote', label: tr('cloud.diffBulkRemote') },
  ];
  // 방향별 권장 쪽(push=로컬, pull=원격)을 맨 앞(기본값)에 둔다.
  if (direction === 'pull') bulkChoices.reverse();
  const newerChoice = { value: 'newer', label: tr(autoMergeCount > 0 ? 'cloud.diffBulkAuto' : 'cloud.diffBulkNewer') };
  if (recommended === 'newer') bulkChoices.unshift(newerChoice);
  bulkChoices[0].hint = tr('cloud.diffRecommendedHint');
  bulkChoices.push({ value: 'each', label: tr('cloud.diffBulkEach') });
  if (recommended !== 'newer') bulkChoices.push(newerChoice);
  bulkChoices.push(
    { value: 'cancel', label: tr('cloud.diffBulkCancel') }
  );

  const bulk = await promptSelect(
    clack,
    tr('cloud.diffPromptBulk', { count: items.length, direction, recommended: recommended === 'newer' ? tr('cloud.diffSideAuto') : sideLabel(recommended, tr) }),
    bulkChoices
  );
  if (!bulk || bulk === 'cancel') return { cancelled: true };
  if (bulk === 'local' || bulk === 'remote' || bulk === 'newer') return { prefer: bulk };

  const choices = {};
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.type === 'record') console.log(recordDetailLines(item, tr).join('\n'));
    else if (item.type === 'config') console.log(configDetailLines(item).join('\n'));
    else if (item.remoteOnly) console.log(tr('cloud.diffFileRemoteOnlyPush', { path: item.path }));
    else console.log(fileDetailLines(item, tr).join('\n'));

    const localHint = item.type === 'record' ? shortTime(item.localUpdatedAt) : undefined;
    const remoteHint = item.type === 'record' ? shortTime(item.remoteUpdatedAt) : undefined;
    const sideChoices = [
      { value: 'local', label: tr('cloud.diffSideLocal'), hint: localHint },
      { value: 'remote', label: tr('cloud.diffSideRemote'), hint: remoteHint },
    ];
    if (item.defaultSide === 'remote') sideChoices.reverse();
    if (item.autoMerge) sideChoices.unshift({ value: 'auto', label: tr('cloud.diffSideAuto'), hint: tr('cloud.diffRecommendedHint') });
    sideChoices.push({ value: 'cancel', label: tr('cloud.diffBulkCancel') });
    const picked = await promptSelect(
      clack,
      tr('cloud.diffPromptItem', { index: i + 1, total: items.length, label: itemLabel(item) }),
      sideChoices
    );
    if (!picked || picked === 'cancel') return { cancelled: true };
    // 자동 병합은 선택을 넘기지 않아 기본 병합 결과를 그대로 쓴다.
    if (picked !== 'auto') choices[item.key] = picked;
  }
  return { choices };
}

/**
 * 양쪽이 같은 필드를 다르게 바꾼 충돌을 버려진 값과 함께 보여준다. 값을 되살릴 수 있도록 길이를 줄이지 않는다.
 */
function fieldConflictLines(fieldConflicts, tr) {
  if (!Array.isArray(fieldConflicts) || fieldConflicts.length === 0) return [];
  const fullValue = (value) => JSON.stringify(value === undefined ? null : value);
  const lines = [tr('cloud.fieldConflictHeader', { count: fieldConflicts.length })];
  for (const c of fieldConflicts) {
    lines.push(
      tr('cloud.fieldConflictLine', {
        kind: c.kind,
        code: c.code || c.uid,
        title: c.title,
        field: c.field,
        kept: sideLabel(c.kept, tr),
      })
    );
    lines.push(tr('cloud.fieldConflictKept', { value: fullValue(c.keptValue) }));
    lines.push(tr('cloud.fieldConflictDiscarded', { value: fullValue(c.discardedFields || c.discardedValue) }));
  }
  return lines;
}

function choiceSummaryLine(result, tr, direction) {
  const c = result && result.choices;
  if (!c) return null;
  if (direction === 'push') {
    const files = [...(c.filesAdopted || []), ...(c.remoteFilesKept || [])];
    if (!c.records && !(c.configAdopted || []).length && !files.length) return null;
    return tr('cloud.pushChoicesSummary', {
      records: c.records || 0,
      config: (c.configAdopted || []).join(', ') || '-',
      files: files.join(', ') || '-',
    });
  }
  if (!c.records && !(c.configKeptLocal || []).length && !(c.filesKeptLocal || []).length) return null;
  return tr('cloud.pullChoicesSummary', {
    records: c.records || 0,
    config: (c.configKeptLocal || []).join(', ') || '-',
    files: (c.filesKeptLocal || []).join(', ') || '-',
  });
}

function formatBranchSlot(slot, tr) {
  if (!slot) return tr('cloud.branchListNoSlot');
  return `rev ${slot.revision} | ${slot.updatedAt || '-'}${slot.machineName ? ` | ${slot.machineName}` : ''}`;
}

/**
 * 데이터를 바꾸는 브랜치 작업 확인. --yes 또는 --dry-run이면 통과, 대화형이면 프롬프트,
 * 비대화형(--non-interactive / --json / 비TTY)이면 CONFIRMATION_REQUIRED로 중단한다.
 */
async function confirmBranchAction(flags, tr, message, requiredKey = 'cloud.branchConfirmRequired') {
  if (flags.yes || flags['dry-run']) return true;
  const interactive =
    !flags.json && isInteractiveTerminal({ nonInteractive: Boolean(flags['non-interactive']) });
  if (!interactive) {
    const err = new Error(tr(requiredKey));
    err.code = 'CONFIRMATION_REQUIRED';
    throw err;
  }
  const clack = await loadClack();
  const ok = await promptConfirm(clack, message, false);
  return ok === true;
}

/**
 * 이름을 생략한 switch/delete에서 대화형 터미널이면 목록에서 대상 브랜치를 고르게 한다.
 * 반환: 브랜치 이름 | null(취소) | undefined(비대화형: 호출부가 BRANCH_NAME_REQUIRED로 처리)
 */
async function pickBranchInteractively(rootDir, flags, tr, lang, exclude) {
  const interactive =
    !flags.json && isInteractiveTerminal({ nonInteractive: Boolean(flags['non-interactive']) });
  if (!interactive) return undefined;
  const res = await listCloudBranches(rootDir, {
    lang,
    apiBaseUrl: flags['api-base-url'],
    all: Boolean(flags.all),
  });
  const choices = res.branches
    .filter((b) => !exclude(b))
    .map((b) => ({
      value: b.name,
      label: b.name,
      hint: [b.isDefault ? 'default' : null, formatBranchSlot(b.slot, tr)].filter(Boolean).join(' | '),
    }));
  if (choices.length === 0) {
    const err = new Error(tr('cloud.branchPickNone'));
    err.code = 'BRANCH_PICK_NONE';
    throw err;
  }
  choices.push({ value: '__cancel__', label: tr('cloud.diffBulkCancel') });
  const clack = await loadClack();
  const picked = await promptSelect(clack, tr('cloud.branchPickPrompt'), choices);
  if (!picked || picked === '__cancel__') return null;
  return picked;
}

function pullPassthroughOptions(flags) {
  return {
    noBackup: Boolean(flags['no-backup']),
    applyRootRules: Boolean(flags['apply-root-rules']),
    skipCustomConfig: Boolean(flags['skip-custom-config']),
  };
}

function formatSwitchLines(result, tr) {
  if (result.alreadyCurrent) {
    return [tr('cloud.branchAlreadyCurrent', { branch: result.branch })];
  }
  const lines = [];
  if (result.created || result.wouldCreate) {
    lines.push(
      tr(result.dryRun ? 'cloud.branchCreateDryRun' : 'cloud.branchCreated', {
        branch: result.branch,
        source: result.createdFrom
          ? tr('cloud.branchSourceFrom', { from: result.createdFrom })
          : tr('cloud.branchSourceEmpty'),
      })
    );
  }
  if (result.dryRun) {
    const effect = result.replaced
      ? tr('cloud.branchSwitchDryRunReplace', { revision: result.revision, pulled: result.pulled })
      : tr('cloud.branchSwitchDryRunKeep');
    lines.push(tr('cloud.branchSwitchDryRun', { branch: result.branch, previous: result.previousBranch, effect }));
  } else if (result.replaced) {
    lines.push(
      tr('cloud.branchSwitchedReplaced', {
        branch: result.branch,
        previous: result.previousBranch,
        revision: result.revision,
        pulled: result.pulled,
        backup: result.backupPath || 'none',
      })
    );
  } else {
    lines.push(tr('cloud.branchSwitchedKept', { branch: result.branch, previous: result.previousBranch }));
  }
  return lines;
}

async function runBranchCommand(rootDir, positionals, flags, tr, lang) {
  const action = positionals[1] ? String(positionals[1]).toLowerCase() : 'list';
  let name = positionals[2] !== undefined ? String(positionals[2]) : undefined;
  const base = {
    lang,
    apiBaseUrl: flags['api-base-url'],
    dryRun: Boolean(flags['dry-run']),
  };
  const cancelled = () => emitResult(flags, { ok: false, cancelled: true }, [tr('cloud.branchCancelled')]);

  const requireName = () => {
    if (name) return;
    const err = new Error(tr('cloud.branchNameRequired'));
    err.code = 'BRANCH_NAME_REQUIRED';
    throw err;
  };

  // 프로필 이름은 자동 발급만 허용: 생성 경로에 이름이 오면 확인 프롬프트 전에 거부한다.
  const isCreatePath = action === 'create' || (['switch', 'checkout', 'use'].includes(action) && flags.create);
  if (isCreatePath && name !== undefined && String(name).trim()) {
    const err = new Error(tr('cloud.branchNameAutoOnly', { branch: name }));
    err.code = 'BRANCH_NAME_AUTO_ONLY';
    err.branch = name;
    throw err;
  }

  switch (action) {
    case 'list':
    case 'ls': {
      const result = await listCloudBranches(rootDir, { ...base, all: Boolean(flags.all) });
      const lines =
        result.branches.length === 0
          ? [tr('cloud.branchListEmpty')]
          : [
              tr('cloud.branchListHeader', {
                repo: result.repo,
                count: result.count,
                projectId: result.projectId,
              }),
              ...result.branches.map((b) => {
                const marks = [b.current ? 'current' : null, b.isDefault ? 'default' : null].filter(Boolean);
                const markText = marks.length ? ` (${marks.join(', ')})` : '';
                const slotText = b.slotError ? `error: ${b.slotError}` : formatBranchSlot(b.slot, tr);
                return `  ${b.current ? '*' : '-'} ${b.name}${markText} | ${slotText}`;
              }),
            ];
      if (result.hiddenCount > 0) lines.push(tr('cloud.branchListHidden', { hidden: result.hiddenCount }));
      emitResult(flags, result, lines);
      return;
    }

    case 'create': {
      if (flags.switch) {
        const ok = await confirmBranchAction(
          flags,
          tr,
          tr('cloud.branchConfirmSwitch', { branch: tr('cloud.branchNewProfileLabel') })
        );
        if (!ok) return cancelled();
      }
      const result = await createCloudBranch(rootDir, {
        ...base,
        ...pullPassthroughOptions(flags),
        branch: name,
        from: flags.from,
        empty: Boolean(flags.empty),
        switchTo: Boolean(flags.switch),
      });
      const source = result.empty
        ? tr('cloud.branchSourceEmpty')
        : tr('cloud.branchSourceFrom', { from: result.from });
      const lines = [
        tr(result.dryRun ? 'cloud.branchCreateDryRun' : 'cloud.branchCreated', { branch: result.branch, source }),
      ];
      if (result.switched && !result.switched.wouldSwitch) {
        lines.push(...formatSwitchLines(result.switched, tr));
      }
      emitResult(flags, result, lines);
      return;
    }

    case 'switch':
    case 'checkout':
    case 'use': {
      if (!flags.create && !name) {
        const picked = await pickBranchInteractively(rootDir, flags, tr, lang, (b) => b.current);
        if (picked === null) return cancelled();
        name = picked;
        requireName();
      }
      const label = flags.create && !name ? tr('cloud.branchNewProfileLabel') : name || '';
      const ok = await confirmBranchAction(flags, tr, tr('cloud.branchConfirmSwitch', { branch: label }));
      if (!ok) return cancelled();
      const result = await switchCloudBranch(rootDir, {
        ...base,
        ...pullPassthroughOptions(flags),
        branch: name,
        create: Boolean(flags.create),
        from: flags.from,
        empty: Boolean(flags.empty),
      });
      emitResult(flags, result, formatSwitchLines(result, tr));
      return;
    }

    case 'reset': {
      const cfg = loadConfig(rootDir);
      const online = cfg.online || {};
      const target = name || (online.githubVault && online.githubVault.branch) || 'main';
      const message = flags.all
        ? tr('cloud.branchConfirmResetAll', { branch: target })
        : tr('cloud.branchConfirmResetProject', { branch: target, projectId: online.projectId || '-' });
      const ok = await confirmBranchAction(flags, tr, message);
      if (!ok) return cancelled();
      const result = await resetCloudBranch(rootDir, { ...base, branch: name, all: Boolean(flags.all) });
      const projectsText =
        Array.isArray(result.removedProjects) && result.removedProjects.length
          ? result.removedProjects.join(', ')
          : result.scope === 'all'
            ? '-'
            : result.projectId;
      const lines = [];
      if (result.dryRun) {
        lines.push(
          tr('cloud.branchResetDryRun', {
            branch: result.branch,
            scope: result.scope,
            files: result.removedFiles,
            projects: projectsText,
          })
        );
      } else if (result.scope === 'all') {
        lines.push(tr('cloud.branchResetAllDone', { branch: result.branch, projects: projectsText }));
      } else if (result.changed) {
        lines.push(
          tr('cloud.branchResetProjectDone', {
            branch: result.branch,
            projectId: result.projectId,
            files: result.removedFiles,
          })
        );
      } else {
        lines.push(tr('cloud.branchResetProjectNoop', { branch: result.branch, projectId: result.projectId }));
      }
      if (!result.dryRun && result.changed && result.isCurrent) {
        lines.push(tr('cloud.branchResetLocalHint'));
      }
      emitResult(flags, result, lines);
      return;
    }

    case 'delete':
    case 'remove':
    case 'rm': {
      if (!name) {
        const picked = await pickBranchInteractively(rootDir, flags, tr, lang, (b) => b.current || b.isDefault);
        if (picked === null) return cancelled();
        name = picked;
        requireName();
      }
      const ok = await confirmBranchAction(flags, tr, tr('cloud.branchConfirmDelete', { branch: name || '' }));
      if (!ok) return cancelled();
      const result = await deleteCloudBranch(rootDir, { ...base, branch: name });
      emitResult(flags, result, [
        tr(result.dryRun ? 'cloud.branchDeleteDryRun' : 'cloud.branchDeleted', { branch: result.branch }),
      ]);
      return;
    }

    default: {
      const err = new Error(tr('cloud.branchUnknownAction', { action }));
      err.code = 'UNKNOWN_BRANCH_ACTION';
      throw err;
    }
  }
}

function profileLine(p) {
  const marks = [p.current ? 'current' : null, p.isDefault ? 'default' : null].filter(Boolean);
  const markText = marks.length ? ` (${marks.join(', ')})` : '';
  const branchText = p.branch ? ` | ${p.branch}` : '';
  return `  ${p.current ? '*' : '-'} ${p.id} | ${p.displayName}${markText} | rev ${p.revision}${branchText}`;
}

/**
 * ID를 생략한 switch/delete에서 대화형 터미널이면 현재 프로젝트 프로필 목록에서 고르게 한다.
 * 반환: 프로필 ID | null(취소) | undefined(비대화형: 호출부가 PROFILE_ID_REQUIRED로 처리)
 */
async function pickProfileInteractively(rootDir, flags, tr, lang, exclude) {
  const interactive =
    !flags.json && isInteractiveTerminal({ nonInteractive: Boolean(flags['non-interactive']) });
  if (!interactive) return undefined;
  const res = await listCloudProfiles(rootDir, { lang, apiBaseUrl: flags['api-base-url'] });
  const choices = res.profiles
    .filter((p) => !exclude(p))
    .map((p) => ({
      value: p.id,
      label: `${p.displayName} (${p.id})`,
      hint: [p.isDefault ? 'default' : null, `rev ${p.revision}`].filter(Boolean).join(' | '),
    }));
  if (choices.length === 0) {
    const err = new Error(tr('cloud.profilePickNone'));
    err.code = 'PROFILE_PICK_NONE';
    throw err;
  }
  choices.push({ value: '__cancel__', label: tr('cloud.diffBulkCancel') });
  const clack = await loadClack();
  const picked = await promptSelect(clack, tr('cloud.profilePickPrompt'), choices);
  if (!picked || picked === '__cancel__') return null;
  return picked;
}

/**
 * acm cloud profile: 세 Provider 공통 프로필 관리. github-vault에서는 branch 명령과
 * 같은 설정(online.githubVault.branch)을 공유하므로 두 명령을 섞어 써도 상태가 일치한다.
 */
async function runProfileCommand(rootDir, positionals, flags, tr, lang) {
  const action = positionals[1] ? String(positionals[1]).toLowerCase() : 'list';
  let id = positionals[2] !== undefined ? String(positionals[2]) : undefined;
  const base = { lang, apiBaseUrl: flags['api-base-url'], dryRun: Boolean(flags['dry-run']) };
  const name = typeof flags.name === 'string' ? flags.name : undefined;
  const cancelled = () => emitResult(flags, { ok: false, cancelled: true }, [tr('cloud.profileCancelled')]);
  const confirm = (key) => confirmBranchAction(flags, tr, tr(key, { id }), 'cloud.profileConfirmRequired');
  const requireId = () => {
    if (id) return;
    const err = new Error(tr('cloud.profileIdRequired'));
    err.code = 'PROFILE_ID_REQUIRED';
    throw err;
  };
  const done = (key, vars) => (base.dryRun ? `[Dry-Run] ${tr(key, vars)}` : tr(key, vars));

  switch (action) {
    case 'list':
    case 'ls': {
      const result = await listCloudProfiles(rootDir, base);
      emitResult(flags, result, [
        tr('cloud.profileListHeader', {
          provider: result.provider,
          projectId: result.projectId,
          count: result.profiles.length,
        }),
        ...result.profiles.map(profileLine),
      ]);
      return;
    }

    case 'create':
    case 'new':
    case 'clone':
    case 'copy': {
      const cloning = action === 'clone' || action === 'copy';
      if (cloning) requireId();
      else if (id !== undefined) {
        const err = new Error(tr('cloud.profileErrAutoId'));
        err.code = 'PROFILE_AUTO_ID';
        throw err;
      }
      const from = cloning ? id : typeof flags.from === 'string' ? flags.from : undefined;
      const result = from === undefined
        ? await createCloudProfile(rootDir, { ...base, displayName: name })
        : await cloneCloudProfile(rootDir, { ...base, from, displayName: name });
      emitResult(flags, result, [
        done(from === undefined ? 'cloud.profileCreated' : 'cloud.profileCloned', {
          id: result.profile.id,
          name: result.profile.displayName,
          from: from || '',
        }),
        result.dryRun ? '' : tr('cloud.profileSwitchHint', { id: result.profile.id }),
      ]);
      return;
    }

    case 'rename': {
      requireId();
      if (name === undefined) {
        const err = new Error(tr('cloud.profileNameRequired'));
        err.code = 'INVALID_PROFILE_NAME';
        throw err;
      }
      const result = await renameCloudProfile(rootDir, { ...base, profileId: id, displayName: name });
      emitResult(flags, result, [done('cloud.profileRenamed', { id, name: result.profile.displayName })]);
      return;
    }

    case 'switch':
    case 'use':
    case 'checkout': {
      if (!id) {
        const picked = await pickProfileInteractively(rootDir, flags, tr, lang, (p) => p.current);
        if (picked === null) return cancelled();
        id = picked;
        requireId();
      }
      const ok = await confirm('cloud.profileConfirmSwitch');
      if (!ok) return cancelled();
      const result = await switchCloudProfile(rootDir, {
        ...base,
        profileId: id,
        skipCustomConfig: Boolean(flags['skip-custom-config']),
      });
      let line;
      if (result.dryRun) line = tr('cloud.profileSwitchDryRun', { id });
      else if (!result.switched) line = tr('cloud.profileAlreadyCurrent', { id });
      else if (result.replaced) line = tr('cloud.profileSwitchedReplaced', { id, backup: result.backupPath || '-' });
      else line = tr('cloud.profileSwitchedKept', { id, backup: result.backupPath || '-' });
      const lines = [line];
      if (result.mirrorError) lines.push(`  mirror: ${result.mirrorError}`);
      emitResult(flags, result, lines);
      return;
    }

    case 'reset':
    case 'clear': {
      if (!id) {
        id = (await listCloudProfiles(rootDir, base)).currentId || undefined;
        requireId();
      }
      const ok = await confirm('cloud.profileConfirmReset');
      if (!ok) return cancelled();
      const result = await resetCloudProfile(rootDir, { ...base, profileId: id });
      emitResult(flags, result, [done('cloud.profileReset', { id })]);
      return;
    }

    case 'delete':
    case 'remove':
    case 'rm': {
      if (!id) {
        const picked = await pickProfileInteractively(rootDir, flags, tr, lang, (p) => p.current || p.isDefault);
        if (picked === null) return cancelled();
        id = picked;
        requireId();
      }
      const ok = await confirm('cloud.profileConfirmDelete');
      if (!ok) return cancelled();
      const result = await deleteCloudProfile(rootDir, { ...base, profileId: id });
      emitResult(flags, result, [done('cloud.profileDeleted', { id })]);
      return;
    }

    default: {
      const err = new Error(tr('cloud.profileUnknownAction', { action }));
      err.code = 'UNKNOWN_PROFILE_ACTION';
      throw err;
    }
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const { lang: parsedLang } = parseLangFlag(argv);
  const rootDir = path.resolve(process.env.ACM_ROOT_DIR || process.cwd());
  const effectiveLang = resolveLanguage(rootDir, parsedLang);
  const tr = createTranslator(effectiveLang);
  const { positionals, flags } = parseArgs(argv);

  const subcommand = positionals[0] ? String(positionals[0]).toLowerCase() : 'status';

  if (flags.help || subcommand === 'help') {
    console.log(tr('cloud.help'));
    process.exit(0);
  }

  try {
    switch (subcommand) {
      case 'setup': {
        const cfg = loadConfig(rootDir);
        const interactive = isInteractiveTerminal({
          nonInteractive: Boolean(flags['non-interactive']),
        });

        let setupOpts;
        if (interactive && !flags.provider) {
          setupOpts = await runInteractiveSetup(rootDir, flags, cfg, tr, effectiveLang);
          if (!setupOpts) process.exit(0);
        } else if (interactive && (flags.provider === 'github-vault' || flags.provider === 'local-folder' || flags.provider === 'google-drive') && !flags.repo && !flags.folder && !flags['non-interactive']) {
          setupOpts = await runInteractiveSetup(rootDir, flags, cfg, tr, effectiveLang);
          if (!setupOpts) process.exit(0);
        } else {
          if (flags.provider === 'github-vault' && !flags.json) {
            console.log(tr('cloud.githubPrivateNotice'));
          }
          if (flags.provider === 'google-drive' && !flags.json) {
            console.log(tr('cloud.gdriveNotice'));
          }
          setupOpts = {
            provider: flags.provider,
            repo: flags.repo,
            branch: flags.branch,
            token: flags.token,
            createRepo: !flags['no-create-repo'],
            folderPath: flags.folder,
            projectId: flags['project-id'],
            includeCustomConfig: flags['include-custom-config']
              ? true
              : flags['no-custom-config']
                ? false
                : undefined,
            autoScrub: flags['no-scrub'] ? false : true,
            dryRun: Boolean(flags['dry-run']),
            apiBaseUrl: flags['api-base-url'],
            lang: effectiveLang,
            ...buildGoogleDriveOptions(flags),
          };
        }

        setupOpts.lang = effectiveLang;
        setupOpts.log = createAuthLogger(flags);
        const result = await setupCloudSync(rootDir, setupOpts);
        const lines = [];
        if (result.notice) lines.push(result.notice);
        lines.push(
          tr('cloud.setupDone', {
            provider: result.provider,
            projectId: result.projectId,
            includeCustomConfig: String(Boolean(result.includeCustomConfig)),
          })
        );
        emitResult(flags, result, lines);
        break;
      }

      case 'status': {
        const result = await getCloudStatus(rootDir, {
          lang: effectiveLang,
          apiBaseUrl: flags['api-base-url'],
        });
        if (!result.configured) {
          emitResult(flags, result, [tr('cloud.notConfigured')]);
          break;
        }
        const lines = [
          tr('cloud.statusHeader', {
            provider: result.provider,
            projectId: result.projectId,
            syncState: result.syncState,
          }),
          `  storageProvider     : ${result.storageProvider}`,
          `  includeCustomConfig : ${result.includeCustomConfig}`,
          `  autoScrub           : ${result.autoScrub}`,
          `  localRevision       : ${result.localRevision}`,
          `  remoteRevision      : ${result.remoteRevision}`,
        ];
        if (result.repo) lines.push(`  repo                : ${result.repo} (${result.branch})`);
        if (result.profileId) lines.push(`  profile             : ${result.profileId}`);
        if (result.folderPath) lines.push(`  folderPath          : ${result.folderPath}`);
        if (result.account) lines.push(`  account             : ${result.account}`);
        if (result.remoteError) lines.push(`  remoteError         : ${result.remoteError}`);
        emitResult(flags, result, lines);
        break;
      }

      case 'list': {
        const result = await listCloudProjects(rootDir, {
          lang: effectiveLang,
          provider: flags.provider,
          repo: flags.repo,
          branch: flags.branch,
          folderPath: flags.folder,
          token: flags.token,
          apiBaseUrl: flags['api-base-url'],
        });
        const lines =
          result.projects.length === 0
            ? [tr('cloud.listEmpty')]
            : [
                tr('cloud.listHeader', { count: result.count }),
                ...result.projects.map(
                  (p) =>
                    `  - ${p.projectId}${p.projectId === result.currentProjectId ? ' (current)' : ''} | rev ${p.revision} | ${p.storageProvider || 'unknown'} | ${p.updatedAt || ''}`
                ),
              ];
        emitResult(flags, result, lines);
        break;
      }

      case 'diff': {
        const result = await diffCloudSync(rootDir, {
          direction: flags.direction || 'push',
          lang: effectiveLang,
          apiBaseUrl: flags['api-base-url'],
          includeCustomConfig: flags['include-custom-config']
            ? true
            : flags['no-custom-config']
              ? false
              : undefined,
          skipCustomConfig: Boolean(flags['skip-custom-config']),
        });
        emitResult(flags, result, renderDiffReport(result, tr));
        break;
      }

      case 'push': {
        const includeCustomConfig = flags['include-custom-config']
          ? true
          : flags['no-custom-config']
            ? false
            : undefined;
        const picked = await resolveSyncChoicesInteractively(rootDir, flags, tr, effectiveLang, 'push', {
          includeCustomConfig,
        });
        if (picked.cancelled) {
          emitResult(flags, { ok: false, cancelled: true }, [tr('cloud.diffCancelled')]);
          break;
        }
        const result = await pushCloudSync(rootDir, {
          dryRun: Boolean(flags['dry-run']),
          force: Boolean(flags.force),
          includeCustomConfig,
          autoScrub: flags['no-scrub'] ? false : flags.scrub ? true : undefined,
          apiBaseUrl: flags['api-base-url'],
          lang: effectiveLang,
          applyRootRules: Boolean(flags['apply-root-rules']),
          prefer: picked.prefer || flags.prefer,
          choices: picked.choices,
        });
        const key = result.dryRun ? 'cloud.pushDryRun' : 'cloud.pushDone';
        const lines = [];
        if (result.dryRun && result.diff) {
          lines.push(...renderDiffReport({ direction: 'push', remoteExists: true, remoteRevision: result.revision - 1, diff: result.diff }, tr));
        }
        lines.push(
          tr(key, {
            projectId: result.projectId,
            revision: result.revision,
            pushed: result.pushed,
            pulled: result.pulled,
            conflicts: result.conflictsResolved,
            redacted: result.redactedCount,
          })
        );
        const summary = choiceSummaryLine(result, tr, 'push');
        if (summary) lines.push(summary);
        lines.push(...fieldConflictLines(result.fieldConflicts, tr));
        emitResult(flags, result, lines);
        break;
      }

      case 'pull': {
        const strategy = flags.strategy || 'merge';
        const picked =
          strategy === 'merge'
            ? await resolveSyncChoicesInteractively(rootDir, flags, tr, effectiveLang, 'pull', {
                skipCustomConfig: Boolean(flags['skip-custom-config']),
              })
            : {};
        if (picked.cancelled) {
          emitResult(flags, { ok: false, cancelled: true }, [tr('cloud.diffCancelled')]);
          break;
        }
        const result = await pullCloudSync(rootDir, {
          prefer: picked.prefer || flags.prefer,
          choices: picked.choices,
          strategy,
          dryRun: Boolean(flags['dry-run']),
          applyRootRules: Boolean(flags['apply-root-rules']),
          noBackup: Boolean(flags['no-backup']),
          skipCustomConfig: Boolean(flags['skip-custom-config']),
          apiBaseUrl: flags['api-base-url'],
          lang: effectiveLang,
        });
        if (result.empty) {
          emitResult(flags, result, [tr('cloud.pullEmpty', { projectId: result.projectId })]);
          break;
        }
        const key = result.dryRun ? 'cloud.pullDryRun' : 'cloud.pullDone';
        const lines = [];
        if (result.dryRun && result.diff) {
          lines.push(...renderDiffReport({ direction: 'pull', remoteExists: true, remoteRevision: result.revision, diff: result.diff }, tr));
        }
        lines.push(
          tr(key, {
            projectId: result.projectId,
            revision: result.revision,
            strategy: result.strategy,
            pulled: result.pulled,
            conflicts: result.conflictsResolved,
            backup: result.backupPath || 'none',
          })
        );
        const pullSummary = choiceSummaryLine(result, tr, 'pull');
        if (pullSummary) lines.push(pullSummary);
        lines.push(...fieldConflictLines(result.fieldConflicts, tr));
        if (Array.isArray(result.skippedRootRules) && result.skippedRootRules.length > 0) {
          lines.push(
            tr('cloud.pullSkippedRootRules', {
              files: result.skippedRootRules.map((s) => s.file).join(', '),
            })
          );
        }
        emitResult(flags, result, lines);
        break;
      }

      case 'unlink': {
        const result = unlinkCloudSync(rootDir, { dryRun: Boolean(flags['dry-run']) });
        emitResult(flags, result, [
          tr('cloud.unlinkDone', { projectId: result.projectId || '-' }),
        ]);
        break;
      }

      case 'branch':
      case 'branches': {
        await runBranchCommand(rootDir, positionals, flags, tr, effectiveLang);
        break;
      }

      case 'profile':
      case 'profiles': {
        await runProfileCommand(rootDir, positionals, flags, tr, effectiveLang);
        break;
      }

      case 'logout': {
        const result = await logoutCloudSync(flags.provider || null, {
          revoke: Boolean(flags.revoke),
          lang: effectiveLang,
        });
        const lines = [tr('cloud.logoutDone', { provider: result.provider || 'all' })];
        if (result.revoke) {
          const revokeKeys = {
            revoked: 'cloud.gdriveRevoked',
            already_revoked: 'cloud.gdriveRevokeAlready',
            skipped: 'cloud.gdriveRevokeSkipped',
            failed: 'cloud.gdriveRevokeFailed',
          };
          lines.push(tr(revokeKeys[result.revoke.status], { error: result.revoke.error || '-' }));
        } else if (result.googleGrantRemains) {
          lines.push(tr('cloud.gdriveRevokeHint'));
        }
        emitResult(flags, { ok: true, ...result }, lines);
        break;
      }

      default: {
        const msg = tr('dbCli.unknownSubcommand', { command: 'cloud', subcommand });
        if (flags.json) {
          console.log(JSON.stringify({ ok: false, error: msg, code: 'UNKNOWN_SUBCOMMAND' }));
        } else {
          console.error(msg);
          console.log(tr('cloud.help'));
        }
        process.exit(1);
      }
    }
  } catch (err) {
    const msg = formatCloudError(err, tr);
    if (flags.json) {
      console.log(
        JSON.stringify({
          ok: false,
          error: msg,
          code: (err && err.code) || 'CLOUD_ERROR',
          ...(err && err.fieldConflicts ? { fieldConflicts: err.fieldConflicts } : {}),
        })
      );
    } else {
      console.error(msg);
      for (const line of fieldConflictLines(err && err.fieldConflicts, tr)) console.error(line);
    }
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  parseArgs,
  main,
};
