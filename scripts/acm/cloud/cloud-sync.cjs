/**
 * scripts/acm/cloud/cloud-sync.cjs
 *
 * 온라인 멀티환경 동기화(setup, status, list, push, pull, unlink, logout) 오케스트레이터.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { loadConfig, saveConfig, normalizeOnlineConfig } = require('../storage/config.cjs');
const { createMemoryStore } = require('../storage/memory-store.cjs');
const { t, normalizeLanguage } = require('../i18n.cjs');
const {
  resolveGitHubToken,
  getProviderCredentials,
  setProviderCredentials,
  patchProviderCredentials,
  clearProviderCredentials,
  getMachineProjectConfig,
  setMachineProjectConfig,
  removeMachineProjectConfig,
} = require('./credentials.cjs');
const { GoogleTokenManager, runInstalledAppFlow, DEFAULT_AUTH_TIMEOUT_MS } = require('./google-oauth.cjs');
const { resolveGoogleClient, resolveStoredGoogleClient } = require('./google-client.cjs');
const { deriveProjectId, isValidProjectId } = require('./project-identity.cjs');
const { mergeSnapshots, applyMergedToStore } = require('./merge-engine.cjs');
const {
  mergePulledConfig,
  restoreCustomConfigEntries,
  createPrePullBackup,
  buildPushPayload,
  verifyPayloadChecksums,
} = require('./bundle-engine.cjs');
const { createOnlineProvider } = require('./provider-registry.cjs');
const {
  syncRulesFromCurrentConfig,
  planLanguageSync,
  applyLanguageSync,
} = require('../sync-agent-rules.cjs');

const MAX_CONFLICT_RETRIES = 2;
const GOOGLE_DRIVE = 'google-drive';

function createGoogleDriveProvider(auth, options = {}) {
  return createOnlineProvider(GOOGLE_DRIVE, {
    auth,
    fetchImpl: options.fetchImpl,
    apiBaseUrl: options.googleApiBaseUrl,
    uploadBaseUrl: options.googleUploadBaseUrl,
    maxHistory: options.maxHistory,
    retryBaseMs: options.retryBaseMs,
    sleepImpl: options.sleepImpl,
  });
}

/**
 * 저장된 refresh token(~/.acm/credentials.json)으로 Google Drive Provider를 구성한다.
 * 미인증이면 AUTH_REQUIRED.
 */
function createStoredGoogleDriveSession(options = {}) {
  const stored = getProviderCredentials(GOOGLE_DRIVE, options);
  if (!stored || typeof stored.refreshToken !== 'string' || !stored.refreshToken.trim()) {
    const err = new Error(t('cloud.gdriveAuthRequired', {}, options.lang));
    err.code = 'AUTH_REQUIRED';
    err.provider = GOOGLE_DRIVE;
    err.reason = 'missing_refresh_token';
    throw err;
  }
  const client = resolveStoredGoogleClient(stored, options);
  const auth = new GoogleTokenManager({
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    refreshToken: stored.refreshToken.trim(),
    fetchImpl: options.fetchImpl,
    tokenEndpoint: options.googleTokenEndpoint,
    onRefreshTokenRotated: (refreshToken) => {
      patchProviderCredentials(GOOGLE_DRIVE, { refreshToken }, options);
    },
  });
  return { stored, client, auth, provider: createGoogleDriveProvider(auth, options) };
}

/**
 * Google Drive 인증을 확보한다. 동일 Client로 발급된 유효한 refresh token이 있으면 재사용하고,
 * 없거나 invalid_grant이면 브라우저 OAuth(PKCE) 흐름을 실행해 credentials.json에 저장한다.
 */
async function authorizeGoogleDrive(options = {}) {
  const lang = options.lang;
  const stored = getProviderCredentials(GOOGLE_DRIVE, options);
  const explicitClientId = options.clientId && String(options.clientId).trim();
  const canReuse =
    stored &&
    typeof stored.refreshToken === 'string' &&
    stored.refreshToken.trim() &&
    !options.reauthorize &&
    (!explicitClientId || explicitClientId === stored.clientId);

  if (canReuse) {
    const session = createStoredGoogleDriveSession(options);
    try {
      const conn = await session.provider.testConnection();
      const account = conn.account || stored.account || null;
      return { provider: session.provider, auth: session.auth, account, reused: true, authorized: true };
    } catch (err) {
      if (!err || err.code !== 'AUTH_REQUIRED') throw err;
      if (options.dryRun) {
        // dry-run도 실제 재인증과 동일하게 신규 인증용 Client 설정 여부를 검증한다(GDRIVE_CLIENT_MISSING).
        resolveGoogleClient(options);
        return { provider: null, auth: null, account: null, reused: false, authorized: false, wouldAuthorize: true };
      }
    }
  } else if (options.dryRun) {
    resolveGoogleClient(options);
    return { provider: null, auth: null, account: null, reused: false, authorized: false, wouldAuthorize: true };
  }

  const client = resolveGoogleClient(options);
  const log = typeof options.log === 'function' ? options.log : () => {};
  const tokens = await runInstalledAppFlow({
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    fetchImpl: options.fetchImpl,
    tokenEndpoint: options.googleTokenEndpoint,
    authEndpoint: options.googleAuthEndpoint,
    timeoutMs: Number(options.authTimeoutMs) > 0 ? Number(options.authTimeoutMs) : DEFAULT_AUTH_TIMEOUT_MS,
    noBrowser: Boolean(options.noBrowser),
    openBrowser: options.openBrowser,
    onAuthUrl: options.onAuthUrl,
    log,
    messages: {
      openingBrowser: t('cloud.gdriveOpeningBrowser', {}, lang),
      openManually: t('cloud.gdriveOpenManually', {}, lang),
      browserFailed: t('cloud.gdriveBrowserFailed', {}, lang),
      waiting: t('cloud.gdriveWaiting', {}, lang),
    },
  });

  const auth = new GoogleTokenManager({
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    refreshToken: tokens.refreshToken,
    accessToken: tokens.accessToken,
    expiresAt: tokens.expiresAt,
    fetchImpl: options.fetchImpl,
    tokenEndpoint: options.googleTokenEndpoint,
    onRefreshTokenRotated: (refreshToken) => {
      patchProviderCredentials(GOOGLE_DRIVE, { refreshToken }, options);
    },
  });
  const provider = createGoogleDriveProvider(auth, options);
  const conn = await provider.testConnection();
  const account = conn.account || null;

  // 번들 Client는 Secret을 디스크에 복제하지 않는다(갱신 시 번들/env에서 재해석).
  const credPayload = {
    refreshToken: tokens.refreshToken,
    clientId: client.clientId,
    clientSource: client.source,
    scope: tokens.scope,
    account,
  };
  if (client.source !== 'bundled' && client.clientSecret) {
    credPayload.clientSecret = client.clientSecret;
  }
  setProviderCredentials(GOOGLE_DRIVE, credPayload, options);

  return { provider, auth, account, reused: false, authorized: true };
}

function getCloudStatePath(rootDir) {
  return path.join(path.resolve(rootDir), '.agents', 'acm', 'local', 'cloud-sync-state.json');
}

function loadMarkdownSyncState(rootDir) {
  const statePath = getCloudStatePath(rootDir);
  if (!fs.existsSync(statePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf-8'));
  } catch (_) {
    return null;
  }
}

function saveMarkdownSyncState(rootDir, { provider, ref, revision, snapshot }) {
  const statePath = getCloudStatePath(rootDir);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const payload = {
    provider: provider || null,
    ref: ref || null,
    revision: Number(revision) || 0,
    syncedAt: new Date().toISOString(),
    baselineSnapshot: snapshot
      ? {
          tasks: Array.isArray(snapshot.tasks) ? snapshot.tasks : [],
          patterns: Array.isArray(snapshot.patterns) ? snapshot.patterns : [],
          adrs: Array.isArray(snapshot.adrs) ? snapshot.adrs : [],
        }
      : null,
  };
  fs.writeFileSync(statePath, JSON.stringify(payload, null, 2) + '\n', 'utf-8');
}

function resolveProviderInstance(rootDir, config, options = {}) {
  const online = normalizeOnlineConfig(config && config.online);
  const providerName = String(options.provider || online.provider || '').trim().toLowerCase();
  if (!providerName) {
    const err = new Error(t('cloud.notConfigured', {}, options.lang));
    err.code = 'CLOUD_NOT_CONFIGURED';
    throw err;
  }

  const projectId =
    (options.projectId && String(options.projectId).trim()) ||
    online.projectId ||
    deriveProjectId(rootDir, config).projectId;

  if (!isValidProjectId(projectId)) {
    const err = new Error(t('cloud.invalidProjectId', { projectId }, options.lang));
    err.code = 'INVALID_PROJECT_ID';
    throw err;
  }

  if (providerName === 'github-vault') {
    const tokenRes = resolveGitHubToken(options);
    if (!tokenRes || !tokenRes.token) {
      const err = new Error(t('cloud.githubTokenMissing', {}, options.lang));
      err.code = 'AUTH_REQUIRED';
      throw err;
    }
    const repo =
      options.repo !== undefined
        ? options.repo
        : online.githubVault && online.githubVault.repo;
    const branch =
      (options.branch !== undefined ? options.branch : online.githubVault && online.githubVault.branch) ||
      'main';
    const provider = createOnlineProvider('github-vault', {
      repo,
      branch,
      token: tokenRes.token,
      apiBaseUrl: options.apiBaseUrl,
      fetchImpl: options.fetchImpl,
    });
    return { providerName, projectId, provider, tokenRes };
  }

  if (providerName === 'local-folder') {
    const machineProj = getMachineProjectConfig(projectId, options);
    const folderPath =
      options.folderPath ||
      (machineProj && machineProj.localFolderPath) ||
      (online.localFolder && online.localFolder.path);
    if (!folderPath) {
      const err = new Error(t('cloud.folderMissing', {}, options.lang));
      err.code = 'MISSING_FOLDER';
      throw err;
    }
    const provider = createOnlineProvider('local-folder', {
      folderPath,
      maxHistory: options.maxHistory,
    });
    return { providerName, projectId, provider, folderPath: path.resolve(String(folderPath)) };
  }

  if (providerName === GOOGLE_DRIVE) {
    const session = createStoredGoogleDriveSession(options);
    return {
      providerName,
      projectId,
      provider: session.provider,
      account: (online.googleDrive && online.googleDrive.account) || session.stored.account || null,
    };
  }

  const provider = createOnlineProvider(providerName, options);
  return { providerName, projectId, provider };
}

/**
 * 온라인 동기화 Provider, 프로젝트 슬롯, 커스텀 설정 포함 여부를 초기 설정한다.
 */
async function setupCloudSync(rootDir = process.cwd(), options = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const cfg = loadConfig(resolvedRoot);
  const lang = options.lang || cfg.language || 'en';
  const dryRun = Boolean(options.dryRun);
  const providerName = String(options.provider || '').trim().toLowerCase();

  if (!providerName) {
    const err = new Error(t('cloud.providerRequired', {}, lang));
    err.code = 'PROVIDER_REQUIRED';
    throw err;
  }

  const derived = deriveProjectId(resolvedRoot, cfg);
  const projectId = options.projectId ? String(options.projectId).trim() : derived.projectId;
  if (!isValidProjectId(projectId)) {
    const err = new Error(t('cloud.invalidProjectId', { projectId }, lang));
    err.code = 'INVALID_PROJECT_ID';
    throw err;
  }

  const includeCustomConfig =
    options.includeCustomConfig !== undefined
      ? Boolean(options.includeCustomConfig)
      : Boolean(cfg.online && cfg.online.includeCustomConfig);
  const autoScrub =
    options.autoScrub !== undefined
      ? Boolean(options.autoScrub)
      : cfg.online && cfg.online.autoScrub !== false;
  const customConfigPaths = Array.isArray(options.customConfigPaths)
    ? options.customConfigPaths
    : (cfg.online && cfg.online.customConfigPaths) || [];

  const nextOnline = {
    ...normalizeOnlineConfig(cfg.online),
    provider: providerName,
    projectId,
    includeCustomConfig,
    autoScrub,
    customConfigPaths,
  };

  if (providerName === 'github-vault') {
    const tokenRes = resolveGitHubToken(options);
    if (!tokenRes || !tokenRes.token) {
      const err = new Error(t('cloud.githubTokenMissing', {}, lang));
      err.code = 'AUTH_REQUIRED';
      throw err;
    }
    const explicitBranch = options.branch && String(options.branch).trim();
    const initialBranch =
      explicitBranch ||
      (cfg.online && cfg.online.githubVault && cfg.online.githubVault.branch) ||
      'main';
    const provider = createOnlineProvider('github-vault', {
      repo:
        options.repo !== undefined
          ? options.repo
          : cfg.online && cfg.online.githubVault && cfg.online.githubVault.repo,
      branch: initialBranch,
      token: tokenRes.token,
      apiBaseUrl: options.apiBaseUrl,
      fetchImpl: options.fetchImpl,
    });

    const user = await provider.getAuthenticatedUser();
    const repoInfo = await provider.ensurePrivateRepo({
      createIfMissing: options.createRepo !== false,
      dryRun,
    });
    const branch = explicitBranch || repoInfo.defaultBranch || initialBranch;

    nextOnline.githubVault = {
      repo: repoInfo.fullName,
      branch,
    };

    const notice = repoInfo.created
      ? t('cloud.githubPrivateRepoCreated', { repo: repoInfo.fullName, url: repoInfo.htmlUrl }, lang)
      : repoInfo.wouldCreate
        ? t('cloud.githubPrivateRepoWouldCreate', { repo: repoInfo.fullName, url: repoInfo.htmlUrl }, lang)
        : t('cloud.githubPrivateRepoLinked', { repo: repoInfo.fullName, url: repoInfo.htmlUrl }, lang);

    if (!dryRun) {
      if (options.token && options.saveToken !== false) {
        setProviderCredentials(
          'github-vault',
          { token: tokenRes.token, login: user.login },
          options
        );
      }
      const saved = saveConfig(resolvedRoot, { ...cfg, online: nextOnline });
      try {
        syncRulesFromCurrentConfig(resolvedRoot, { silent: true, config: saved });
      } catch (_) {}
    }

    return {
      ok: true,
      dryRun,
      provider: 'github-vault',
      projectId,
      includeCustomConfig,
      autoScrub,
      login: user.login,
      tokenSource: tokenRes.source,
      repo: repoInfo.fullName,
      branch,
      repoCreated: Boolean(repoInfo.created),
      wouldCreateRepo: Boolean(repoInfo.wouldCreate),
      repoUrl: repoInfo.htmlUrl,
      notice,
    };
  }

  if (providerName === 'local-folder') {
    const rawFolder =
      options.folderPath ||
      (cfg.online && cfg.online.localFolder && cfg.online.localFolder.path);
    if (!rawFolder || !String(rawFolder).trim()) {
      const err = new Error(t('cloud.folderMissing', {}, lang));
      err.code = 'MISSING_FOLDER';
      throw err;
    }
    const resolvedFolder = path.resolve(String(rawFolder).trim());
    const provider = createOnlineProvider('local-folder', {
      folderPath: resolvedFolder,
      maxHistory: options.maxHistory,
    });
    if (!dryRun) {
      await provider.testConnection();
      setMachineProjectConfig(projectId, { localFolderPath: resolvedFolder }, options);
    }

    nextOnline.localFolder = { path: resolvedFolder };
    if (!dryRun) {
      const saved = saveConfig(resolvedRoot, { ...cfg, online: nextOnline });
      try {
        syncRulesFromCurrentConfig(resolvedRoot, { silent: true, config: saved });
      } catch (_) {}
    }

    return {
      ok: true,
      dryRun,
      provider: 'local-folder',
      projectId,
      includeCustomConfig,
      autoScrub,
      folderPath: resolvedFolder,
      notice: t('cloud.localFolderLinked', { folder: resolvedFolder }, lang),
    };
  }

  if (providerName === GOOGLE_DRIVE) {
    const authRes = await authorizeGoogleDrive({ ...options, lang, dryRun });
    const account = authRes.account || null;
    nextOnline.googleDrive = { account };
    if (!dryRun) {
      const saved = saveConfig(resolvedRoot, { ...cfg, online: nextOnline });
      try {
        syncRulesFromCurrentConfig(resolvedRoot, { silent: true, config: saved });
      } catch (_) {}
    }
    const notice = authRes.wouldAuthorize
      ? t('cloud.gdriveWouldAuthorize', {}, lang)
      : t('cloud.gdriveLinked', { account: account || '-' }, lang);
    return {
      ok: true,
      dryRun,
      provider: GOOGLE_DRIVE,
      projectId,
      includeCustomConfig,
      autoScrub,
      account,
      authReused: Boolean(authRes.reused),
      wouldAuthorize: Boolean(authRes.wouldAuthorize),
      notice,
    };
  }

  const customProvider = createOnlineProvider(providerName, options);
  if (typeof customProvider.testConnection === 'function' && !dryRun) {
    await customProvider.testConnection();
  }
  if (!dryRun) {
    const saved = saveConfig(resolvedRoot, { ...cfg, online: nextOnline });
    try {
      syncRulesFromCurrentConfig(resolvedRoot, { silent: true, config: saved });
    } catch (_) {}
  }
  return {
    ok: true,
    dryRun,
    provider: providerName,
    projectId,
    includeCustomConfig,
    autoScrub,
  };
}

async function getCloudStatus(rootDir = process.cwd(), options = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const cfg = loadConfig(resolvedRoot);
  const lang = options.lang || cfg.language || 'en';
  const online = normalizeOnlineConfig(cfg.online);

  if (!online.provider) {
    return {
      ok: true,
      configured: false,
      syncState: 'unconfigured',
      online,
    };
  }

  const { providerName, projectId, provider, folderPath, account } = resolveProviderInstance(resolvedRoot, cfg, {
    ...options,
    lang,
  });

  const store = createMemoryStore(resolvedRoot, { config: cfg, skipProjection: true, lang });
  let lastOnlineSync = null;
  let stats = null;
  try {
    stats = store.getStats();
    if (typeof store.getLastOnlineSync === 'function') {
      lastOnlineSync = store.getLastOnlineSync();
    } else {
      const mdState = loadMarkdownSyncState(resolvedRoot);
      if (mdState) {
        lastOnlineSync = {
          provider: mdState.provider || null,
          ref: mdState.ref || null,
          syncedAt: mdState.syncedAt || null,
          revision: Number.isFinite(Number(mdState.revision)) ? Number(mdState.revision) : 0,
        };
      }
    }
  } finally {
    store.close();
  }

  let remote = null;
  let remoteError = null;
  try {
    remote = await provider.readProject(projectId);
  } catch (err) {
    remoteError = err.message;
  }

  const localRevision = lastOnlineSync && Number.isFinite(lastOnlineSync.revision)
    ? lastOnlineSync.revision
    : 0;
  const remoteRevision = remote && remote.manifest ? Number(remote.manifest.revision) || 0 : 0;

  let syncState = 'in-sync';
  if (remoteError) syncState = 'error';
  else if (!remote) syncState = 'not-uploaded';
  else if (remoteRevision > localRevision) syncState = 'remote-ahead';
  else if (localRevision > remoteRevision) syncState = 'local-ahead';

  return {
    ok: true,
    configured: true,
    provider: providerName,
    projectId,
    storageProvider: cfg.storage.provider,
    includeCustomConfig: online.includeCustomConfig,
    autoScrub: online.autoScrub,
    repo: providerName === 'github-vault' ? online.githubVault.repo : null,
    branch: providerName === 'github-vault' ? online.githubVault.branch : null,
    folderPath: folderPath || null,
    account: providerName === GOOGLE_DRIVE ? account || null : null,
    localRevision,
    remoteRevision,
    syncState,
    lastOnlineSync,
    remoteManifest: remote ? remote.manifest : null,
    remoteError,
    stats,
  };
}

async function listCloudProjects(rootDir = process.cwd(), options = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const cfg = loadConfig(resolvedRoot);
  const lang = options.lang || cfg.language || 'en';
  const { providerName, projectId, provider } = resolveProviderInstance(resolvedRoot, cfg, {
    ...options,
    lang,
  });

  const projects = await provider.listProjects();
  return {
    ok: true,
    provider: providerName,
    currentProjectId: projectId,
    count: projects.length,
    projects,
  };
}

async function pushCloudSync(rootDir = process.cwd(), options = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const cfg = loadConfig(resolvedRoot);
  const lang = options.lang || cfg.language || 'en';
  const dryRun = Boolean(options.dryRun);
  const force = Boolean(options.force);

  const { providerName, projectId, provider } = resolveProviderInstance(resolvedRoot, cfg, {
    ...options,
    lang,
  });
  const online = normalizeOnlineConfig(cfg.online);
  const includeCustomConfig =
    options.includeCustomConfig !== undefined
      ? Boolean(options.includeCustomConfig)
      : Boolean(online.includeCustomConfig);
  const autoScrub =
    options.autoScrub !== undefined ? Boolean(options.autoScrub) : online.autoScrub !== false;

  const store = createMemoryStore(resolvedRoot, {
    config: cfg,
    skipProjection: true,
    lang,
  });

  try {
    let lastError = null;

    for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt++) {
      const remote = await provider.readProject(projectId);
      if (remote) {
        verifyPayloadChecksums(remote.manifest, remote.filesMap);
      }

      const mdState = store.providerName !== 'sqlite' ? loadMarkdownSyncState(resolvedRoot) : null;
      const localSnap = store.exportSnapshot({ includeDeleted: true });
      let outboundSnap = localSnap;
      let pulledCount = 0;
      let conflictsResolved = 0;

      if (remote && !force && remote.filesMap['memory-snapshot.json']) {
        const remoteSnap = JSON.parse(remote.filesMap['memory-snapshot.json'].toString('utf-8'));
        const merged = mergeSnapshots(localSnap, remoteSnap, {
          storageProvider: cfg.storage.provider,
          baselineSnapshot: mdState ? mdState.baselineSnapshot : null,
        });
        pulledCount = merged.pulledCount;
        conflictsResolved = merged.conflictsResolved;
        outboundSnap = {
          schemaVersion: localSnap.schemaVersion,
          tasks: merged.tasks,
          patterns: merged.patterns,
          adrs: merged.adrs,
        };

        if (!dryRun && (pulledCount > 0 || conflictsResolved > 0)) {
          applyMergedToStore(resolvedRoot, store, merged, {
            strategy: 'merge',
            lang,
            markdownProjection: cfg.storage.markdownProjection !== false,
          });
        }
      }

      const nextRevision = (remote && remote.manifest ? Number(remote.manifest.revision) || 0 : 0) + 1;
      const payload = buildPushPayload({
        projectId,
        revision: nextRevision,
        storageProvider: cfg.storage.provider,
        snapshot: outboundSnap,
        config: cfg,
        rootDir: resolvedRoot,
        includeCustomConfig,
        autoScrub,
        machineName: options.machineName || os.hostname(),
      });

      const pushedCount =
        (payload.manifest.counts.tasks || 0) +
        (payload.manifest.counts.patterns || 0) +
        (payload.manifest.counts.adrs || 0);

      if (dryRun) {
        return {
          ok: true,
          dryRun: true,
          provider: providerName,
          projectId,
          revision: nextRevision,
          pushed: pushedCount,
          pulled: pulledCount,
          conflictsResolved,
          includeCustomConfig,
          redactedCount: payload.redactedCount,
          redactedTypes: payload.redactedTypes,
          customConfigReport: payload.customConfigReport,
        };
      }

      try {
        const writeRes = await provider.writeProject(projectId, payload.filesMap, {
          manifest: payload.manifest,
          expectedRevision: remote ? remote.manifest.revision : null,
          expectedRefSha: remote ? remote.ref : null,
          force,
          message: `acm-cloud: sync ${projectId} (rev ${nextRevision})`,
        });

        if (typeof store.recordSyncLog === 'function') {
          store.recordSyncLog({
            direction: 'push',
            provider: providerName,
            commitRef: writeRes.ref,
            recordsPushed: pushedCount,
            recordsPulled: pulledCount,
            conflictsResolved,
            revision: nextRevision,
          });
        } else {
          saveMarkdownSyncState(resolvedRoot, {
            provider: providerName,
            ref: writeRes.ref,
            revision: nextRevision,
            snapshot: outboundSnap,
          });
        }

        return {
          ok: true,
          dryRun: false,
          provider: providerName,
          projectId,
          revision: nextRevision,
          ref: writeRes.ref,
          pushed: pushedCount,
          pulled: pulledCount,
          conflictsResolved,
          includeCustomConfig,
          redactedCount: payload.redactedCount,
          redactedTypes: payload.redactedTypes,
          customConfigReport: payload.customConfigReport,
          retries: attempt,
        };
      } catch (err) {
        lastError = err;
        if (err && err.code === 'CONFLICT' && !force && attempt < MAX_CONFLICT_RETRIES) {
          continue;
        }
        throw err;
      }
    }

    throw lastError || new Error('Cloud push failed after retries');
  } finally {
    store.close();
  }
}

async function pullCloudSync(rootDir = process.cwd(), options = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const cfg = loadConfig(resolvedRoot);
  const lang = options.lang || cfg.language || 'en';
  const dryRun = Boolean(options.dryRun);
  const strategy = String(options.strategy || 'merge').trim().toLowerCase();

  if (strategy !== 'merge' && strategy !== 'replace') {
    const err = new Error(t('cloud.invalidStrategy', { strategy }, lang));
    err.code = 'INVALID_STRATEGY';
    throw err;
  }

  const { providerName, projectId, provider } = resolveProviderInstance(resolvedRoot, cfg, {
    ...options,
    lang,
  });

  const remote = await provider.readProject(projectId);
  if (!remote) {
    return {
      ok: true,
      dryRun,
      empty: true,
      provider: providerName,
      projectId,
      strategy,
      revision: 0,
      pulled: 0,
      conflictsResolved: 0,
    };
  }

  verifyPayloadChecksums(remote.manifest, remote.filesMap);

  const remoteSnap = JSON.parse(remote.filesMap['memory-snapshot.json'].toString('utf-8'));
  const remoteSharedConfig = remote.filesMap['config-shared.json']
    ? JSON.parse(remote.filesMap['config-shared.json'].toString('utf-8'))
    : null;

  const store = createMemoryStore(resolvedRoot, {
    config: cfg,
    skipProjection: true,
    lang,
  });

  try {
    const localSnap = store.exportSnapshot({ includeDeleted: true });
    let finalRecords;
    let pulledCount = 0;
    let conflictsResolved = 0;

    if (strategy === 'replace') {
      finalRecords = {
        tasks: Array.isArray(remoteSnap.tasks) ? remoteSnap.tasks : [],
        patterns: Array.isArray(remoteSnap.patterns) ? remoteSnap.patterns : [],
        adrs: Array.isArray(remoteSnap.adrs) ? remoteSnap.adrs : [],
      };
      pulledCount =
        finalRecords.tasks.length + finalRecords.patterns.length + finalRecords.adrs.length;
    } else {
      const mdState = store.providerName !== 'sqlite' ? loadMarkdownSyncState(resolvedRoot) : null;
      const merged = mergeSnapshots(localSnap, remoteSnap, {
        storageProvider: cfg.storage.provider,
        baselineSnapshot: mdState ? mdState.baselineSnapshot : null,
      });
      finalRecords = merged;
      pulledCount = merged.pulledCount;
      conflictsResolved = merged.conflictsResolved;
    }

    const hasCustomZip = Boolean(remote.filesMap['custom-config.zip']) && options.skipCustomConfig !== true;

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        empty: false,
        provider: providerName,
        projectId,
        strategy,
        revision: Number(remote.manifest.revision) || 0,
        ref: remote.ref,
        pulled: pulledCount,
        conflictsResolved,
        hasCustomConfig: hasCustomZip,
      };
    }

    const backup = options.noBackup ? null : createPrePullBackup(resolvedRoot, store);

    // Merge the shared config first so the derived task.md projection is rendered in the
    // language that will actually be stored (remote language wins, local stays as fallback).
    const mergedCfg = remoteSharedConfig ? mergePulledConfig(cfg, remoteSharedConfig) : null;
    if (mergedCfg && !mergedCfg.online.projectId) {
      mergedCfg.online.projectId = projectId;
    }
    const prevLang = normalizeLanguage(cfg.language) || null;
    const storedLang =
      (mergedCfg && normalizeLanguage(mergedCfg.language)) || prevLang || normalizeLanguage(lang) || 'en';

    applyMergedToStore(resolvedRoot, store, finalRecords, {
      strategy,
      lang: storedLang,
      markdownProjection:
        remoteSharedConfig && remoteSharedConfig.storage
          ? Boolean(remoteSharedConfig.storage.markdownProjection)
          : cfg.storage.markdownProjection !== false,
    });

    if (mergedCfg) {
      saveConfig(resolvedRoot, mergedCfg);
    }

    let customConfigReport = null;
    if (hasCustomZip) {
      customConfigReport = restoreCustomConfigEntries(
        resolvedRoot,
        remote.filesMap['custom-config.zip'],
        { applyRootRules: Boolean(options.applyRootRules) }
      );
    }

    // A pulled language/projection change must leave meta.json and the canonical (unmodified) rule
    // blocks consistent with config.json. Runs after custom-config restore so restored files are covered.
    const languageChanged = Boolean(mergedCfg && storedLang !== prevLang && normalizeLanguage(mergedCfg.language));
    const projectionChanged = Boolean(
      mergedCfg &&
        Boolean(mergedCfg.storage && mergedCfg.storage.markdownProjection) !==
          Boolean(cfg.storage && cfg.storage.markdownProjection)
    );
    let rulesSync = null;
    if (languageChanged || projectionChanged) {
      try {
        const plan = planLanguageSync(resolvedRoot, { lang: storedLang, config: loadConfig(resolvedRoot) });
        const applied = applyLanguageSync(resolvedRoot, plan);
        rulesSync = {
          lang: storedLang,
          selfRepo: applied.selfRepo,
          meta: applied.meta ? applied.meta.status : null,
          updated: applied.rules ? applied.rules.updated : [],
          preserved: applied.rules ? applied.rules.preserved : [],
          governanceDoc: applied.rules && applied.rules.governanceDoc ? applied.rules.governanceDoc.status : null,
        };
      } catch (_) {
        // Non-fatal: memory records are already merged; `acm update` re-syncs rules later.
      }
    }

    if (typeof store.recordSyncLog === 'function') {
      store.recordSyncLog({
        direction: 'pull',
        provider: providerName,
        commitRef: remote.ref,
        recordsPushed: 0,
        recordsPulled: pulledCount,
        conflictsResolved,
        revision: Number(remote.manifest.revision) || 0,
      });
    } else {
      saveMarkdownSyncState(resolvedRoot, {
        provider: providerName,
        ref: remote.ref,
        revision: Number(remote.manifest.revision) || 0,
        snapshot: finalRecords,
      });
    }

    return {
      ok: true,
      dryRun: false,
      empty: false,
      provider: providerName,
      projectId,
      strategy,
      revision: Number(remote.manifest.revision) || 0,
      ref: remote.ref,
      pulled: pulledCount,
      conflictsResolved,
      backupPath: backup ? backup.filename : null,
      customConfigRestored: customConfigReport ? customConfigReport.restoredFiles : [],
      customConfigMergedRootRules: customConfigReport ? customConfigReport.mergedRootRules : [],
      skippedRootRules: customConfigReport ? customConfigReport.skippedRootRules : [],
      languageChanged,
      language: storedLang,
      rulesSync,
    };
  } finally {
    store.close();
  }
}

function unlinkCloudSync(rootDir = process.cwd(), options = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const cfg = loadConfig(resolvedRoot);
  const online = normalizeOnlineConfig(cfg.online);
  const prevProjectId = online.projectId;
  const prevProvider = online.provider;

  if (!options.dryRun) {
    const saved = saveConfig(resolvedRoot, {
      ...cfg,
      online: {
        ...online,
        provider: null,
        githubVault: { repo: null, branch: 'main' },
        localFolder: { path: null },
        googleDrive: { account: null },
      },
    });
    try {
      syncRulesFromCurrentConfig(resolvedRoot, { silent: true, config: saved });
    } catch (_) {}
    if (prevProjectId) {
      removeMachineProjectConfig(prevProjectId, options);
    }
  }

  return {
    ok: true,
    dryRun: Boolean(options.dryRun),
    unlinkedProvider: prevProvider,
    projectId: prevProjectId,
  };
}

function logoutCloudSync(provider = null, options = {}) {
  return clearProviderCredentials(provider, options);
}

module.exports = {
  setupCloudSync,
  getCloudStatus,
  listCloudProjects,
  pushCloudSync,
  pullCloudSync,
  unlinkCloudSync,
  logoutCloudSync,
  authorizeGoogleDrive,
};
