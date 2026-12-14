#!/usr/bin/env node
/**
 * scripts/acm/cloud-cli.cjs
 *
 * 멀티 작업환경(회사/집) 온라인 동기화 CLI (acm cloud <setup|status|list|push|pull|unlink|logout>).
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

function formatCloudError(err, tr) {
  if (!err) return 'Unknown error';
  if (err.code === 'REPO_PUBLIC_FORBIDDEN') {
    return tr('cloud.githubRepoPublicError', { repo: err.repo || '' });
  }
  if (err.code === 'REPO_CREATE_FORBIDDEN') {
    return tr('cloud.githubRepoCreatePermError', { repo: err.repo || '' });
  }
  if (err.code === 'REPO_NOT_FOUND') {
    return `${err.message}\n${tr('cloud.githubRepoNotFoundHint')}`;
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

      case 'push': {
        const result = await pushCloudSync(rootDir, {
          dryRun: Boolean(flags['dry-run']),
          force: Boolean(flags.force),
          includeCustomConfig: flags['include-custom-config']
            ? true
            : flags['no-custom-config']
              ? false
              : undefined,
          autoScrub: flags['no-scrub'] ? false : flags.scrub ? true : undefined,
          apiBaseUrl: flags['api-base-url'],
          lang: effectiveLang,
        });
        const key = result.dryRun ? 'cloud.pushDryRun' : 'cloud.pushDone';
        emitResult(flags, result, [
          tr(key, {
            projectId: result.projectId,
            revision: result.revision,
            pushed: result.pushed,
            pulled: result.pulled,
            conflicts: result.conflictsResolved,
            redacted: result.redactedCount,
          }),
        ]);
        break;
      }

      case 'pull': {
        const result = await pullCloudSync(rootDir, {
          strategy: flags.strategy || 'merge',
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
        const lines = [
          tr(key, {
            projectId: result.projectId,
            revision: result.revision,
            strategy: result.strategy,
            pulled: result.pulled,
            conflicts: result.conflictsResolved,
            backup: result.backupPath || 'none',
          }),
        ];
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

      case 'logout': {
        const result = logoutCloudSync(flags.provider || null);
        emitResult(flags, { ok: true, ...result }, [
          tr('cloud.logoutDone', { provider: result.provider || 'all' }),
        ]);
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
        })
      );
    } else {
      console.error(msg);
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
