/**
 * scripts/acm/cloud/cloud-sync.cjs
 *
 * 온라인 멀티환경 동기화(setup, status, list, push, pull, unlink, logout) 오케스트레이터.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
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
const {
  GoogleTokenManager,
  runInstalledAppFlow,
  revokeGoogleToken,
  DEFAULT_AUTH_TIMEOUT_MS,
} = require('./google-oauth.cjs');
const { resolveGoogleClient, resolveStoredGoogleClient } = require('./google-client.cjs');
const { deriveProjectId, isValidProjectId, isProfileId } = require('./project-identity.cjs');
const { mergeSnapshots, applyMergedToStore } = require('./merge-engine.cjs');
const {
  mergePulledConfig,
  restoreCustomConfigEntries,
  createPrePullBackup,
  buildPushPayload,
  verifyPayloadChecksums,
  collectCustomConfigEntries,
  readCustomConfigEntries,
  lineageOf,
  newLineageId,
} = require('./bundle-engine.cjs');
const {
  computeCloudDiff,
  listChoiceItems,
  resolveChoiceSides,
  applyRecordChoices,
  applyConfigChoicesForPull,
  applyConfigChoicesForPush,
  planFileChoices,
  normalizePrefer,
  normalizeChoices,
} = require('./diff-engine.cjs');
const { createOnlineProvider } = require('./provider-registry.cjs');
const { isValidBranchName } = require('./providers/github-vault.cjs');
const { generateShortToken, SHORT_ID_LENGTH } = require('../storage/id-utils.cjs');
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

function getCloudStatePath(rootDir, target) {
  return path.join(path.resolve(rootDir), '.agents', 'acm', 'local', 'cloud-sync', target + '.json');
}

function loadMarkdownSyncState(rootDir, target) {
  const statePath = getCloudStatePath(rootDir, target);
  if (!fs.existsSync(statePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf-8'));
  } catch (_) {
    return null;
  }
}

function saveMarkdownSyncState(rootDir, target, { provider, ref, revision, snapshot }) {
  const statePath = getCloudStatePath(rootDir, target);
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

function getSyncBasePath(rootDir, target) {
  return path.join(path.resolve(rootDir), '.agents', 'acm', 'local', 'cloud-sync', target + '.base.json');
}

/**
 * SQLite 모드의 필드별 병합 기준(마지막으로 확인한 원격 내용)을 읽는다.
 * 계보가 다르거나 마지막 동기화 기록과 맞지 않으면(초기화, DB 복원, 이전 버전으로 동기화 등) 쓰지 않는다.
 */
function loadSyncBase(rootDir, store, target, manifest) {
  if (store.providerName !== 'sqlite' || !manifest) return null;
  try {
    const base = JSON.parse(fs.readFileSync(getSyncBasePath(rootDir, target), 'utf-8'));
    const last = store.getLastOnlineSync(target);
    if (base.lineage !== lineageOf(manifest) || !last) return null;
    if (Number(last.revision) !== base.revision || (last.ref || null) !== base.ref) return null;
    return base;
  } catch (_) {
    return null;
  }
}

/**
 * 원격에 실제로 있는 내용(push는 업로드한 스냅샷, pull은 받은 스냅샷)을 다음 병합의 기준으로 저장한다.
 * 동기화는 이미 끝났으므로 저장에 실패해도 오류로 만들지 않는다. 이때 남은 이전 기준은 loadSyncBase가 거른다.
 */
function saveSyncBase(rootDir, store, target, { ref, manifest, filesMap }) {
  const basePath = getSyncBasePath(rootDir, target);
  const tmpPath = basePath + '.' + process.pid + '.tmp';
  try {
    if (store.providerName !== 'sqlite') {
      fs.rmSync(basePath, { force: true });
      return;
    }
    const snapshot = parseJsonFile(filesMap, 'memory-snapshot.json') || {};
    fs.mkdirSync(path.dirname(basePath), { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify({
      lineage: lineageOf(manifest),
      revision: Number(manifest.revision) || 0,
      ref: ref || null,
      schemaVersion: snapshot.schemaVersion,
      tasks: snapshot.tasks || [],
      patterns: snapshot.patterns || [],
      adrs: snapshot.adrs || [],
    }), 'utf-8');
    fs.renameSync(tmpPath, basePath);
  } catch (_) {
    try { fs.rmSync(tmpPath, { force: true }); } catch (_) {}
  }
}

/**
 * 사용자가 쪽을 직접 고른 레코드는 통째로 바뀌므로 필드 충돌 보고에서 뺀다.
 */
function unresolvedFieldConflicts(merged, diff, sides) {
  const chosen = new Set(diff.records.conflicts.filter((item) => sides.get(item.key)).map((item) => item.uid));
  return merged.fieldConflicts.filter((conflict) => !chosen.has(conflict.uid));
}

function parseJsonFile(filesMap, name) {
  return filesMap && filesMap[name] ? JSON.parse(filesMap[name].toString('utf-8')) : null;
}

/**
 * 원격 정본 스냅샷에 분기 스냅샷을 레코드 UID 기준 LWW로 합친 병합 기준을 만든다.
 * 같은 분기를 다시 합쳐도 결과가 같으므로(멱등) 봉인이 실패해 다음 push가 재병합해도 레코드가 중복되지 않는다.
 * 분기의 공유 설정·커스텀 파일은 병합하지 않고 정본 것을 유지한다(분기 원본 파일은 원격에 보존된다).
 */
function withForkSnapshots(remote, forks) {
  if (!Array.isArray(forks) || forks.length === 0) return remote;
  let snap = parseJsonFile(remote && remote.filesMap, 'memory-snapshot.json');
  for (const fork of forks) {
    const forkSnap = parseJsonFile(fork.filesMap, 'memory-snapshot.json');
    if (!forkSnap) continue;
    if (!snap) {
      snap = forkSnap;
      continue;
    }
    const merged = mergeSnapshots(snap, forkSnap, {});
    snap = { schemaVersion: snap.schemaVersion, tasks: merged.tasks, patterns: merged.patterns, adrs: merged.adrs };
  }
  if (!snap) return remote;
  const base = remote || forks[0];
  return {
    ...base,
    manifest: base.manifest,
    filesMap: { ...base.filesMap, 'memory-snapshot.json': Buffer.from(JSON.stringify(snap), 'utf-8') },
  };
}

/**
 * 업로드 시와 같은 조건(마스킹·추가 경로)으로 로컬 커스텀 설정 파일을 비교용 Map으로 수집한다.
 */
function collectLocalCustomEntries(rootDir, cfg, autoScrub) {
  const online = normalizeOnlineConfig(cfg.online);
  return collectCustomConfigEntries(rootDir, {
    autoScrub,
    customConfigPaths: online.customConfigPaths,
  }).entryData;
}

/**
 * 원격 스냅샷과 로컬 상태의 차이를 계산한다(direction: push | pull).
 */
function buildCloudDiff({ resolvedRoot, cfg, localSnap, remote, direction, includeCustomFiles, autoScrub, syncBase = null }) {
  const remoteSnap = parseJsonFile(remote && remote.filesMap, 'memory-snapshot.json') || {};
  const remoteShared = parseJsonFile(remote && remote.filesMap, 'config-shared.json');
  let localCustom = null;
  let remoteCustom = null;
  if (includeCustomFiles) {
    remoteCustom = readCustomConfigEntries(remote && remote.filesMap && remote.filesMap['custom-config.zip']);
    localCustom = collectLocalCustomEntries(resolvedRoot, cfg, autoScrub);
  }
  const diff = computeCloudDiff({
    localSnap,
    remoteSnap,
    localConfig: cfg,
    remoteSharedConfig: remoteShared,
    localCustomEntries: localCustom,
    remoteCustomEntries: remoteCustom,
    storageProvider: cfg.storage.provider,
    autoScrub,
    syncBase,
  });
  diff.direction = direction;
  return { diff, remoteSnap, remoteShared, remoteCustom: remoteCustom || new Map() };
}

/**
 * 공유 설정 변경(언어/Markdown 투영)이 생기면 meta.json과 미수정 규칙 블록을 config.json에 맞춘다.
 */
function syncRulesAfterConfigChange(resolvedRoot, prevCfg, nextCfg, lang) {
  const prevLang = normalizeLanguage(prevCfg && prevCfg.language) || null;
  const nextLang = normalizeLanguage(nextCfg && nextCfg.language) || prevLang || normalizeLanguage(lang) || 'en';
  const languageChanged = Boolean(nextCfg && nextLang !== prevLang && normalizeLanguage(nextCfg.language));
  const projectionChanged = Boolean(
    nextCfg &&
      Boolean(nextCfg.storage && nextCfg.storage.markdownProjection) !==
        Boolean(prevCfg && prevCfg.storage && prevCfg.storage.markdownProjection)
  );
  if (!languageChanged && !projectionChanged) return { languageChanged, language: nextLang, rulesSync: null };
  try {
    const plan = planLanguageSync(resolvedRoot, { lang: nextLang, config: loadConfig(resolvedRoot) });
    const applied = applyLanguageSync(resolvedRoot, plan);
    return {
      languageChanged,
      language: nextLang,
      rulesSync: {
        lang: nextLang,
        selfRepo: applied.selfRepo,
        meta: applied.meta ? applied.meta.status : null,
        updated: applied.rules ? applied.rules.updated : [],
        preserved: applied.rules ? applied.rules.preserved : [],
        governanceDoc: applied.rules && applied.rules.governanceDoc ? applied.rules.governanceDoc.status : null,
      },
    };
  } catch (_) {
    // Non-fatal: memory records are already merged; `acm update` re-syncs rules later.
    return { languageChanged, language: nextLang, rulesSync: null };
  }
}

function targetKey(...parts) {
  return require('node:crypto').createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function resolveProviderInstance(rootDir, config, options = {}) {
  const connection = connectProvider(rootDir, config, options);
  const { provider, providerName, projectId, folderPath, account } = connection;
  const scope = targetKey(providerName, projectId, provider.repo || folderPath || account || '');
  if (providerName === 'local-folder' || providerName === GOOGLE_DRIVE) {
    const selected = config.online?.profileScope === scope ? config.online.profileId : null;
    const id = options.profileId ?? selected ?? 'default';
    if (id !== 'default' && !isProfileId(id)) {
      throw profileError('INVALID_PROFILE', '잘못된 프로필 ID입니다.');
    }
    provider.profileId = id === 'default' ? null : id;
  }
  connection.scope = scope;
  connection.target = targetKey(scope, provider.branch || provider.profileId || 'default');
  return connection;
}

function connectProvider(rootDir, config, options = {}) {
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
      graphqlTimeoutMs: options.graphqlTimeoutMs,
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
      lockTimeoutMs: options.lockTimeoutMs,
    });
    return { providerName, projectId, provider, folderPath: path.resolve(String(folderPath)) };
  }

  if (providerName === GOOGLE_DRIVE) {
    const session = createStoredGoogleDriveSession(options);
    return {
      providerName,
      projectId,
      provider: session.provider,
      account: session.stored.account || (online.googleDrive && online.googleDrive.account) || null,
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

  const { providerName, projectId, provider, folderPath, account, target } = resolveProviderInstance(resolvedRoot, cfg, {
    ...options,
    lang,
  });

  const store = createMemoryStore(resolvedRoot, { config: cfg, skipProjection: true, lang });
  let lastOnlineSync = null;
  let stats = null;
  try {
    stats = store.getStats();
    if (typeof store.getLastOnlineSync === 'function') {
      lastOnlineSync = store.getLastOnlineSync(target);
    } else {
      const mdState = loadMarkdownSyncState(resolvedRoot, target);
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
  let storage = null;
  try {
    remote = await provider.readProject(projectId);
    // Drive 저장 구조(schema)·미해소 분기 정보는 추가 필드로만 제공한다.
    if (typeof provider.inspect === 'function') {
      try {
        storage = await provider.inspect(projectId);
      } catch (_) {
        storage = null;
      }
    }
  } catch (err) {
    remoteError = options.viewer
      ? (err.code === 'AUTH_REQUIRED' ? 'AUTH_REQUIRED' : 'REMOTE_ERROR')
      : err.message;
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
    branch: providerName === 'github-vault' ? provider.branch : null,
    profileId: providerName === 'github-vault'
      ? (isProjectProfileBranch(provider.branch, projectId) ? provider.branch.slice(profileBranchPrefix(projectId).length) : null)
      : provider.profileId || 'default',
    folderPath: folderPath || null,
    account: providerName === GOOGLE_DRIVE ? account || null : null,
    localRevision,
    remoteRevision,
    syncState,
    lastOnlineSync,
    remoteManifest: remote ? remote.manifest : null,
    remoteError,
    stats,
    ...(storage
      ? { driveSchema: storage.driveSchema, forks: storage.forks, legacyDiverged: storage.legacyDiverged }
      : {}),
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

  const connection = resolveProviderInstance(resolvedRoot, cfg, { ...options, lang });
  const { providerName, projectId, provider } = connection;
  const online = normalizeOnlineConfig(cfg.online);
  const includeCustomConfig =
    options.includeCustomConfig !== undefined
      ? Boolean(options.includeCustomConfig)
      : Boolean(online.includeCustomConfig);
  const autoScrub =
    options.autoScrub !== undefined ? Boolean(options.autoScrub) : online.autoScrub !== false;
  // 선택 옵션은 원격을 읽기 전에 검증해 잘못된 입력으로 부분 적용되지 않게 한다.
  normalizePrefer(options.prefer);
  normalizeChoices(options.choices);

  const store = createMemoryStore(resolvedRoot, {
    config: cfg,
    skipProjection: true,
    lang,
  });

  try {
    let lastError = null;
    // 첫 시도에서 본 원격 계보. 재시도 중 계보가 바뀌었으면(초기화·삭제 후 재작성) 자동 병합하지 않고 충돌로 멈춘다.
    let startLineage;
    // 재시도에서는 앞 시도에서 이미 합친 원격 내용이 병합 기준이 되고, 필드 충돌은 시도마다 모아 보고한다.
    let syncBase = null;
    const fieldConflicts = new Map();
    let mergedLocally = false;

    for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt++) {
      const remote = await provider.readProject(projectId);
      if (remote) {
        verifyPayloadChecksums(remote.manifest, remote.filesMap);
      }
      const remoteLineage = remote ? lineageOf(remote.manifest) : null;
      if (attempt === 0) startLineage = remoteLineage;
      else if (startLineage !== null && remoteLineage !== startLineage) throw remoteResetError(lang, lastError);
      // 해소되지 않은 원격 분기(예: Drive anchor 경합, 구버전 PC의 레거시 head 갱신)는 원격 스냅샷에 합쳐 병합한다.
      const forks = !force && typeof provider.readForks === 'function' ? await provider.readForks(projectId) : [];
      for (const fork of forks) verifyPayloadChecksums(fork.manifest, fork.filesMap);
      const mergeBase = withForkSnapshots(remote, forks);

      const mdState = store.providerName !== 'sqlite' ? loadMarkdownSyncState(resolvedRoot, connection.target) : null;
      const localSnap = store.exportSnapshot({ includeDeleted: true });
      if (attempt === 0) syncBase = loadSyncBase(resolvedRoot, store, connection.target, remote && remote.manifest);
      const preview = checkViewerPreview(options, 'push', resolvedRoot, cfg, connection, remote, localSnap, includeCustomConfig, syncBase);
      let outboundSnap = localSnap;
      let pulledCount = 0;
      let conflictsResolved = 0;
      let diff = null;
      let sides = new Map();
      let recordChoicesApplied = 0;
      let configAdopt = null;
      let filePlan = { skipPaths: [], overrides: new Map(), writeLocal: [] };
      let remoteCustom = new Map();

      if (mergeBase && !force && mergeBase.filesMap['memory-snapshot.json']) {
        const built = buildCloudDiff({
          resolvedRoot,
          cfg,
          localSnap,
          remote: mergeBase,
          direction: 'push',
          includeCustomFiles: includeCustomConfig,
          autoScrub,
          syncBase,
        });
        diff = built.diff;
        remoteCustom = built.remoteCustom;
        sides = resolveChoiceSides(diff, { direction: 'push', prefer: options.prefer, choices: options.choices });

        const merged = mergeSnapshots(localSnap, built.remoteSnap, {
          storageProvider: cfg.storage.provider,
          baselineSnapshot: mdState ? mdState.baselineSnapshot : null,
          syncBase,
          autoScrub,
        });
        recordChoicesApplied = applyRecordChoices(merged, diff, sides);
        pulledCount = merged.pulledCount;
        for (const conflict of unresolvedFieldConflicts(merged, diff, sides)) {
          fieldConflicts.set(conflict.uid + ':' + conflict.field, conflict);
        }
        conflictsResolved = merged.conflictsResolved + fieldConflicts.size;
        if (syncBase) syncBase = built.remoteSnap;
        outboundSnap = {
          schemaVersion: localSnap.schemaVersion,
          tasks: merged.tasks,
          patterns: merged.patterns,
          adrs: merged.adrs,
        };
        configAdopt = applyConfigChoicesForPush(cfg, diff, sides);
        filePlan = planFileChoices(diff, sides, 'push', remoteCustom);

        if (!dryRun && (pulledCount > 0 || conflictsResolved > 0 || recordChoicesApplied > 0)) {
          applyMergedToStore(resolvedRoot, store, merged, {
            strategy: 'merge',
            lang,
            markdownProjection: cfg.storage.markdownProjection !== false,
          });
          mergedLocally = true;
        }
      }

      const uploadCfg = configAdopt ? configAdopt.config : cfg;
      const choiceReport = {
        records: recordChoicesApplied,
        configAdopted: configAdopt ? configAdopt.adopted : [],
        filesAdopted: filePlan.writeLocal,
        remoteFilesKept: Array.from(filePlan.overrides.keys()).filter((p) => !filePlan.writeLocal.includes(p)),
      };

      const nextRevision = (remote && remote.manifest ? Number(remote.manifest.revision) || 0 : 0) + 1;
      const payload = buildPushPayload({
        projectId,
        revision: nextRevision,
        storageProvider: cfg.storage.provider,
        snapshot: outboundSnap,
        config: uploadCfg,
        rootDir: resolvedRoot,
        includeCustomConfig,
        autoScrub,
        machineName: options.machineName || os.hostname(),
        customOverrides: filePlan.overrides.size > 0 ? filePlan.overrides : null,
        // 기존 계보는 유지하고(lineageId가 없던 데이터는 그대로), 빈 원격에 처음 쓸 때만 새 계보를 시작한다.
        lineageId: remote ? remote.manifest.lineageId : newLineageId(),
      });

      const pushedCount =
        (payload.manifest.counts.tasks || 0) +
        (payload.manifest.counts.patterns || 0) +
        (payload.manifest.counts.adrs || 0);

      if (dryRun) {
        return {
          ok: true,
          dryRun: true,
          ...preview,
          provider: providerName,
          projectId,
          revision: nextRevision,
          pushed: pushedCount,
          pulled: pulledCount,
          conflictsResolved,
          fieldConflicts: [...fieldConflicts.values()],
          includeCustomConfig,
          redactedCount: payload.redactedCount,
          redactedTypes: payload.redactedTypes,
          customConfigReport: payload.customConfigReport,
          diff,
          choices: choiceReport,
        };
      }

      try {
        const writeRes = await provider.writeProject(projectId, payload.filesMap, {
          requireExistingBranch: isProjectProfileBranch(provider.branch, projectId),
          manifest: payload.manifest,
          expectedRevision: remote ? remote.manifest.revision : null,
          expectedLineage: remote ? remoteLineage : undefined,
          expectedRefSha: remote ? remote.ref : null,
          mergedForks: forks.map((fork) => fork.key),
          force,
          message: `acm-cloud: sync ${projectId} (rev ${nextRevision})`,
        });

        if (typeof store.recordSyncLog === 'function') {
          store.recordSyncLog({
            target: connection.target,
            direction: 'push',
            provider: providerName,
            commitRef: writeRes.ref,
            recordsPushed: pushedCount,
            recordsPulled: pulledCount,
            conflictsResolved,
            revision: nextRevision,
          });
        } else {
          saveMarkdownSyncState(resolvedRoot, connection.target, {
            provider: providerName,
            ref: writeRes.ref,
            revision: nextRevision,
            snapshot: outboundSnap,
          });
        }
        saveSyncBase(resolvedRoot, store, connection.target, {
          ref: writeRes.ref, manifest: payload.manifest, filesMap: payload.filesMap,
        });

        // 업로드가 끝난 뒤 '원격 채택'을 고른 공유 설정·커스텀 파일을 로컬에도 반영해 양쪽을 일치시킨다.
        let rulesSyncInfo = null;
        if (configAdopt) {
          saveConfig(resolvedRoot, configAdopt.config);
          rulesSyncInfo = syncRulesAfterConfigChange(resolvedRoot, cfg, loadConfig(resolvedRoot), lang);
        }
        let filesRestore = null;
        if (filePlan.writeLocal.length > 0 && remote && remote.filesMap['custom-config.zip']) {
          const keep = new Set(filePlan.writeLocal);
          filesRestore = restoreCustomConfigEntries(resolvedRoot, remote.filesMap['custom-config.zip'], {
            applyRootRules: Boolean(options.applyRootRules),
            skipPaths: Array.from(remoteCustom.keys()).filter((p) => !keep.has(p)),
          });
        }

        return {
          ok: true,
          dryRun: false,
          provider: providerName,
          projectId,
          revision: nextRevision,
          ref: writeRes.ref,
          diff: diff ? diff.summary : null,
          choices: choiceReport,
          skippedRootRules: filesRestore ? filesRestore.skippedRootRules : [],
          languageChanged: Boolean(rulesSyncInfo && rulesSyncInfo.languageChanged),
          rulesSync: rulesSyncInfo ? rulesSyncInfo.rulesSync : null,
          pushed: pushedCount,
          pulled: pulledCount,
          conflictsResolved,
          fieldConflicts: [...fieldConflicts.values()],
          includeCustomConfig,
          redactedCount: payload.redactedCount,
          redactedTypes: payload.redactedTypes,
          customConfigReport: payload.customConfigReport,
          retries: attempt,
        };
      } catch (err) {
        lastError = err;
        // 병합 결과는 이미 로컬에 있으므로 업로드가 실패해도 버려진 값을 알린다.
        if (err && mergedLocally && fieldConflicts.size > 0) err.fieldConflicts = [...fieldConflicts.values()];
        // 초기화·삭제가 감지된 push는 자동 병합·재시도하지 않는다. 사용자가 새 push를 실행해야 저장된다.
        if (err && err.remoteReset) throw Object.assign(remoteResetError(lang, err), { fieldConflicts: err.fieldConflicts });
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

  const connection = resolveProviderInstance(resolvedRoot, cfg, { ...options, lang });
  const { projectId, provider } = connection;
  const remote = await provider.readProject(projectId);
  return applyCloudPull(resolvedRoot, cfg, connection, remote, { ...options, lang, strategy, dryRun });
}

function applyCloudPull(resolvedRoot, cfg, connection, remote, options, switching = false) {
  const { providerName, projectId } = connection;
  const { lang, strategy, dryRun } = options;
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
    skipMirror: switching,
    lang,
  });

  try {
    const localSnap = store.exportSnapshot({ includeDeleted: true });
    let finalRecords;
    let pulledCount = 0;
    let conflictsResolved = 0;
    let fieldConflicts = [];
    const syncBase = strategy === 'merge' ? loadSyncBase(resolvedRoot, store, connection.target, remote.manifest) : null;

    const hasCustomZip = Boolean(remote.filesMap['custom-config.zip']) && options.skipCustomConfig !== true;
    const preview = checkViewerPreview(options, 'pull', resolvedRoot, cfg, connection, remote, localSnap, hasCustomZip, syncBase);
    const online = normalizeOnlineConfig(cfg.online);
    const { diff } = buildCloudDiff({
      resolvedRoot,
      cfg,
      localSnap,
      remote,
      direction: 'pull',
      includeCustomFiles: hasCustomZip,
      autoScrub: online.autoScrub !== false,
      syncBase,
    });
    // replace는 원격 전체 채택이 명시된 전략이므로 선택을 적용하지 않는다(차이는 보고만 한다).
    const sides =
      strategy === 'merge'
        ? resolveChoiceSides(diff, { direction: 'pull', prefer: options.prefer, choices: options.choices })
        : new Map();
    let recordChoicesApplied = 0;

    if (strategy === 'replace') {
      finalRecords = {
        tasks: Array.isArray(remoteSnap.tasks) ? remoteSnap.tasks : [],
        patterns: Array.isArray(remoteSnap.patterns) ? remoteSnap.patterns : [],
        adrs: Array.isArray(remoteSnap.adrs) ? remoteSnap.adrs : [],
      };
      pulledCount =
        finalRecords.tasks.length + finalRecords.patterns.length + finalRecords.adrs.length;
    } else {
      const mdState = store.providerName !== 'sqlite' ? loadMarkdownSyncState(resolvedRoot, connection.target) : null;
      const merged = mergeSnapshots(localSnap, remoteSnap, {
        storageProvider: cfg.storage.provider,
        baselineSnapshot: mdState ? mdState.baselineSnapshot : null,
        syncBase,
        autoScrub: online.autoScrub !== false,
      });
      recordChoicesApplied = applyRecordChoices(merged, diff, sides);
      finalRecords = merged;
      pulledCount = merged.pulledCount;
      fieldConflicts = unresolvedFieldConflicts(merged, diff, sides);
      conflictsResolved = merged.conflictsResolved + fieldConflicts.length;
    }

    const filePlan = planFileChoices(diff, sides, 'pull');

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        ...preview,
        empty: false,
        provider: providerName,
        projectId,
        strategy,
        revision: Number(remote.manifest.revision) || 0,
        ref: remote.ref,
        pulled: pulledCount,
        conflictsResolved,
        fieldConflicts,
        hasCustomConfig: hasCustomZip,
        diff,
        choices: {
          records: recordChoicesApplied,
          configKeptLocal: diff.config.filter((item) => sides.get(item.key) === 'local').map((item) => item.path),
          filesKeptLocal: filePlan.skipPaths,
        },
      };
    }

    const backup = options.noBackup ? null : createPrePullBackup(resolvedRoot, store);

    // Merge the shared config first so the derived task.md projection is rendered in the
    // language that will actually be stored (remote language wins, local stays as fallback).
    const mergedCfg = remoteSharedConfig ? mergePulledConfig(cfg, remoteSharedConfig) : null;
    if (mergedCfg && !mergedCfg.online.projectId) {
      mergedCfg.online.projectId = projectId;
    }
    const configKeptLocal = applyConfigChoicesForPull(mergedCfg, cfg, diff, sides);
    const prevLang = normalizeLanguage(cfg.language) || null;
    const storedLang =
      (mergedCfg && normalizeLanguage(mergedCfg.language)) || prevLang || normalizeLanguage(lang) || 'en';

    applyMergedToStore(resolvedRoot, store, finalRecords, {
      strategy,
      lang: storedLang,
      markdownProjection: mergedCfg
        ? Boolean(mergedCfg.storage && mergedCfg.storage.markdownProjection)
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
        { applyRootRules: Boolean(options.applyRootRules), skipPaths: filePlan.skipPaths }
      );
    }

    // A pulled language/projection change must leave meta.json and the canonical (unmodified) rule
    // blocks consistent with config.json. Runs after custom-config restore so restored files are covered.
    const { languageChanged, rulesSync } = mergedCfg
      ? syncRulesAfterConfigChange(resolvedRoot, cfg, mergedCfg, lang)
      : { languageChanged: false, rulesSync: null };

    if (typeof store.recordSyncLog === 'function') {
      store.recordSyncLog({
        target: connection.target,
        direction: 'pull',
        provider: providerName,
        commitRef: remote.ref,
        recordsPushed: 0,
        recordsPulled: pulledCount,
        conflictsResolved,
        revision: Number(remote.manifest.revision) || 0,
      });
    } else {
      saveMarkdownSyncState(resolvedRoot, connection.target, {
        provider: providerName,
        ref: remote.ref,
        revision: Number(remote.manifest.revision) || 0,
        snapshot: finalRecords,
      });
    }
    saveSyncBase(resolvedRoot, store, connection.target, remote);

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
      fieldConflicts,
      backupPath: backup ? backup.filename : null,
      customConfigRestored: customConfigReport ? customConfigReport.restoredFiles : [],
      customConfigMergedRootRules: customConfigReport ? customConfigReport.mergedRootRules : [],
      skippedRootRules: customConfigReport ? customConfigReport.skippedRootRules : [],
      languageChanged,
      language: storedLang,
      rulesSync,
      diff: diff.summary,
      choices: {
        records: recordChoicesApplied,
        configKeptLocal,
        filesKeptLocal: customConfigReport ? customConfigReport.keptLocalFiles : [],
      },
    };
  } finally {
    store.close();
  }
}

/**
 * push/pull 전에 로컬과 원격의 차이를 계산한다. 아무것도 변경하지 않는다.
 * direction(push|pull)에 따라 선택 대상 항목과 기본 쪽(push=로컬, pull=원격)이 정해진다.
 */
async function diffCloudSync(rootDir = process.cwd(), options = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const cfg = loadConfig(resolvedRoot);
  const lang = options.lang || cfg.language || 'en';
  const direction = String(options.direction || 'push').trim().toLowerCase();
  if (direction !== 'push' && direction !== 'pull') {
    const err = new Error(t('cloud.invalidDirection', { direction }, lang));
    err.code = 'INVALID_DIRECTION';
    throw err;
  }
  const { providerName, projectId, provider, target } = resolveProviderInstance(resolvedRoot, cfg, { ...options, lang });
  const online = normalizeOnlineConfig(cfg.online);

  const remote = await provider.readProject(projectId);
  if (remote) verifyPayloadChecksums(remote.manifest, remote.filesMap);

  const store = createMemoryStore(resolvedRoot, { config: cfg, skipProjection: true, lang });
  let localSnap;
  let lastOnlineSync = null;
  let syncBase = null;
  try {
    localSnap = store.exportSnapshot({ includeDeleted: true });
    lastOnlineSync = typeof store.getLastOnlineSync === 'function'
      ? store.getLastOnlineSync(target) : loadMarkdownSyncState(resolvedRoot, target);
    syncBase = loadSyncBase(resolvedRoot, store, target, remote && remote.manifest);
  } finally {
    store.close();
  }

  const includeCustomConfig =
    options.includeCustomConfig !== undefined ? Boolean(options.includeCustomConfig) : Boolean(online.includeCustomConfig);
  const includeCustomFiles =
    direction === 'push'
      ? includeCustomConfig
      : Boolean(remote && remote.filesMap['custom-config.zip']) && options.skipCustomConfig !== true;
  const autoScrub =
    options.autoScrub !== undefined ? Boolean(options.autoScrub) : online.autoScrub !== false;

  const { diff } = buildCloudDiff({
    resolvedRoot,
    cfg,
    localSnap,
    remote,
    direction,
    includeCustomFiles: Boolean(remote) && includeCustomFiles,
    autoScrub,
    syncBase,
  });

  return {
    ok: true,
    provider: providerName,
    projectId,
    branch: providerName === 'github-vault' ? provider.branch : null,
    direction,
    remoteExists: Boolean(remote),
    remoteRevision: remote && remote.manifest ? Number(remote.manifest.revision) || 0 : 0,
    remoteUpdatedAt: remote && remote.manifest ? remote.manifest.updatedAt || null : null,
    remoteMachine: remote && remote.manifest ? remote.manifest.machineName || null : null,
    localRevision: lastOnlineSync && Number.isFinite(lastOnlineSync.revision) ? lastOnlineSync.revision : 0,
    diff,
    choiceItems: remote ? listChoiceItems(diff, direction) : [],
  };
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
        profileScope: null,
        profileId: null,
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

// 뷰어 전용. 인증 전에도 재연결할 대상을 표시하고 원격 오류 본문은 전달하지 않는다.
async function viewerCloudStatus(root, options = {}) {
  let status;
  try {
    status = await getCloudStatus(root, { ...options, viewer: true });
  } catch (err) {
    const online = normalizeOnlineConfig(loadConfig(root).online);
    status = {
      ok: true, configured: Boolean(online.provider), provider: online.provider,
      projectId: online.projectId, syncState: 'error',
      remoteError: err.code === 'AUTH_REQUIRED' ? 'AUTH_REQUIRED' : 'REMOTE_ERROR',
    };
    if (online.provider === 'github-vault') {
      status.repo = online.githubVault.repo;
      status.branch = online.githubVault.branch;
    }
  }
  if (status.provider === GOOGLE_DRIVE) {
    const stored = getProviderCredentials(GOOGLE_DRIVE, options);
    status.account = stored?.account || null;
    status.hasCredentials = Boolean(stored?.refreshToken);
  }
  return status;
}

// OAuth는 HTTP/MCP 요청보다 오래 걸릴 수 있다. 작업에는 공개 가능한 결과만 남긴다.
const viewerAuthJobs = new Map();
let viewerAccountBusy = false;

function accountFailure(err) {
  const allowed = ['AUTH_TIMEOUT', 'AUTH_DENIED', 'AUTH_REQUIRED', 'GDRIVE_CLIENT_MISSING',
    'INVALID_PROJECT_ID'];
  return { state: 'failed', reason: allowed.includes(err?.code) ? err.code : 'FAILED' };
}

async function viewerCloudAccount(root, action, input, options = {}) {
  const invalid = { state: 'failed', reason: 'INVALID' };
  if (!input || typeof input !== 'object' || input.dryRun !== undefined) return invalid;
  if (action === 'auth_status') {
    const job = viewerAuthJobs.get(input.jobId);
    return job && job.root === root ? job.result : invalid;
  }
  const { provider, revoke } = input;
  if (input.confirm !== true || !['github-vault', GOOGLE_DRIVE, 'local-folder'].includes(provider)) return invalid;
  if (viewerAccountBusy) return { state: 'failed', reason: 'BUSY' };
  viewerAccountBusy = true;
  let background = false;
  try {
    if (action === 'logout') {
      const online = normalizeOnlineConfig(loadConfig(root).online);
      if (provider !== online.provider || input.projectId !== online.projectId ||
          (revoke !== undefined && typeof revoke !== 'boolean') ||
          (revoke && (provider !== GOOGLE_DRIVE || input.confirmRevoke !== true))) return invalid;
      if (provider === 'local-folder') {
        unlinkCloudSync(root, options);
        return { state: 'done', unlinked: true };
      }
      if (provider === GOOGLE_DRIVE &&
          (getProviderCredentials(provider, options)?.account || null) !== (input.account || null)) return invalid;
      const result = await logoutCloudSync(provider, { ...options, revoke });
      return { state: 'done', cleared: result.cleared, revoke: result.revoke?.status || null };
    }
    if (action !== 'setup') return invalid;
    const string = value => typeof value === 'string' ? value.trim() : '';
    const setup = { ...options, provider, projectId: string(input.projectId) };
    if (provider === GOOGLE_DRIVE) {
      const jobId = require('node:crypto').randomUUID();
      const job = { root, result: { state: 'pending', jobId } };
      viewerAuthJobs.set(jobId, job);
      background = true;
      setupCloudSync(root, setup)
        .then(() => { job.result = { state: 'done' }; },
          err => { job.result = accountFailure(err); })
        .finally(() => {
          viewerAccountBusy = false;
          setTimeout(() => viewerAuthJobs.delete(jobId), 60000).unref();
        });
      return job.result;
    }
    if (provider === 'github-vault') {
      setup.repo = string(input.repo);
      setup.branch = string(input.branch) || 'main';
      if (!setup.repo || !isValidBranchName(setup.branch)) return invalid;
      setup.createRepo = input.createRepo === true;
      if (input.token && !options.allowToken) return invalid;
      setup.token = string(input.token);
    } else {
      setup.folderPath = string(input.folderPath);
      if (!path.isAbsolute(setup.folderPath)) return invalid;
    }
    await setupCloudSync(root, setup);
    return { state: 'done' };
  } catch (err) {
    return accountFailure(err);
  } finally {
    if (!background) viewerAccountBusy = false;
  }
}

function hasStoredGoogleRefreshToken(options = {}) {
  const stored = getProviderCredentials(GOOGLE_DRIVE, options);
  return Boolean(stored && typeof stored.refreshToken === 'string' && stored.refreshToken.trim());
}

/**
 * 이 PC에 저장된 Google refresh token으로 ACM 승인(grant)을 철회한다.
 * 실패해도 예외를 던지지 않고 상태만 반환한다(로컬 자격 증명 삭제는 호출자가 항상 수행).
 * 반환 status: revoked | already_revoked | skipped(not_authorized) | failed
 */
async function revokeStoredGoogleGrant(options = {}) {
  const stored = getProviderCredentials(GOOGLE_DRIVE, options);
  const token = stored && typeof stored.refreshToken === 'string' ? stored.refreshToken.trim() : '';
  if (!token) {
    return { provider: GOOGLE_DRIVE, status: 'skipped', reason: 'not_authorized' };
  }
  try {
    const res = await revokeGoogleToken({
      token,
      fetchImpl: options.fetchImpl,
      revokeEndpoint: options.googleRevokeEndpoint,
    });
    return { provider: GOOGLE_DRIVE, status: res.alreadyRevoked ? 'already_revoked' : 'revoked' };
  } catch (err) {
    return {
      provider: GOOGLE_DRIVE,
      status: 'failed',
      reason: (err && err.reason) || (err && err.code) || 'network_error',
      error: (err && err.message) || String(err),
    };
  }
}

/**
 * 로컬 자격 증명(~/.acm/credentials.json)을 삭제한다.
 * - options.revoke: google-drive 승인을 Google에서도 철회한다(같은 계정을 쓰는 다른 PC도 재인증 필요).
 *   철회 실패와 관계없이 로컬 자격 증명은 항상 삭제한다.
 * - google-drive 승인이 남아 있으면 googleGrantRemains=true로 철회 방법 안내를 가능하게 한다.
 */
async function logoutCloudSync(provider = null, options = {}) {
  const name = provider ? String(provider).trim().toLowerCase() : null;
  const targetsGoogle = !name || name === GOOGLE_DRIVE;
  if (options.revoke && !targetsGoogle) {
    const err = new Error(t('cloud.revokeUnsupported', { provider: name }, options.lang));
    err.code = 'REVOKE_UNSUPPORTED_PROVIDER';
    err.provider = name;
    throw err;
  }
  const hadGoogle = targetsGoogle && hasStoredGoogleRefreshToken(options);
  const revoke = options.revoke ? await revokeStoredGoogleGrant(options) : null;
  const cleared = clearProviderCredentials(provider, options);
  const result = { ...cleared, googleGrantRemains: Boolean(hadGoogle && !revoke) };
  if (revoke) result.revoke = revoke;
  return result;
}

// ----------------------------------------------------------------------
// github-vault 브랜치(프로필) 관리
// ----------------------------------------------------------------------

/**
 * 브랜치 명령 공통 컨텍스트. github-vault로 설정된 워크스페이스에서만 동작한다.
 * options.branch는 브랜치 명령의 "대상"이므로 Provider 구성(현재 브랜치)에는 전달하지 않는다.
 */
function resolveVaultBranchContext(rootDir, options = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const cfg = loadConfig(resolvedRoot);
  const lang = options.lang || cfg.language || 'en';
  const online = normalizeOnlineConfig(cfg.online);
  if (!online.provider) {
    const err = new Error(t('cloud.notConfigured', {}, lang));
    err.code = 'CLOUD_NOT_CONFIGURED';
    throw err;
  }
  if (online.provider !== 'github-vault') {
    const err = new Error(t('cloud.branchUnsupported', { provider: online.provider }, lang));
    err.code = 'BRANCH_UNSUPPORTED_PROVIDER';
    throw err;
  }
  const { branch: _target, ...providerOpts } = options;
  const ctx = resolveProviderInstance(resolvedRoot, cfg, { ...providerOpts, lang });
  return {
    ...ctx,
    resolvedRoot,
    cfg,
    lang,
    online,
    currentBranch: online.githubVault.branch || 'main',
    repo: online.githubVault.repo,
  };
}

function requireBranchName(name, lang) {
  const value = name === undefined || name === null ? '' : String(name).trim();
  if (!value) {
    const err = new Error(t('cloud.branchNameRequired', {}, lang));
    err.code = 'BRANCH_NAME_REQUIRED';
    throw err;
  }
  if (!isValidBranchName(value)) {
    const err = new Error(t('cloud.branchInvalidName', { branch: value }, lang));
    err.code = 'INVALID_BRANCH_NAME';
    err.branch = value;
    throw err;
  }
  return value;
}

// 프로필 브랜치 이름: `<projectId>--<6자 Crockford 코드>`. 사용자가 입력하지 않고 자동 발급한다.
// 파생 projectId는 '-'를 연속으로 쓰지 않으므로 '--'가 구분자로 확실하고, 코드 부분이 정확히
// 6자 Crockford 형식일 때만 해당 프로젝트 프로필로 본다(다른 프로젝트 프로필과 섞이지 않음).
const PROFILE_SEPARATOR = '--';
const PROFILE_NAME_MAX_ATTEMPTS = 5;

function profileBranchPrefix(projectId) {
  return `${projectId}${PROFILE_SEPARATOR}`;
}

function isProjectProfileBranch(name, projectId) {
  const value = String(name || '');
  const prefix = profileBranchPrefix(projectId);
  return value.startsWith(prefix) && isProfileId(value.slice(prefix.length));
}

function generateProfileBranchName(projectId) {
  return `${profileBranchPrefix(projectId)}${generateShortToken(SHORT_ID_LENGTH)}`;
}

/**
 * 원격에 없는 새 프로필 이름을 발급한다. 드물게 겹치면 다시 뽑는다.
 */
async function issueProfileBranchName(ctx) {
  for (let i = 0; i < PROFILE_NAME_MAX_ATTEMPTS; i++) {
    const candidate = generateProfileBranchName(ctx.projectId);
    if (isValidBranchName(candidate) && !(await ctx.provider.getBranchRef(candidate))) {
      return candidate;
    }
  }
  const err = new Error(t('cloud.branchNameIssueFailed', { projectId: ctx.projectId }, ctx.lang));
  err.code = 'BRANCH_NAME_ISSUE_FAILED';
  throw err;
}

/**
 * 프로필 이름은 자동 발급만 허용한다. 생성 명령에 이름이 넘어오면 거부한다.
 */
function rejectManualProfileName(name, lang) {
  const value = name === undefined || name === null ? '' : String(name).trim();
  if (value) {
    const err = new Error(t('cloud.branchNameAutoOnly', { branch: value }, lang));
    err.code = 'BRANCH_NAME_AUTO_ONLY';
    err.branch = value;
    throw err;
  }
}

/**
 * 기본적으로 기본 브랜치·현재 브랜치·현재 프로젝트 프로필만 보여준다. options.all이면 전체.
 */
async function listCloudBranches(rootDir = process.cwd(), options = {}) {
  const ctx = resolveVaultBranchContext(rootDir, options);
  const showAll = Boolean(options.all);
  const res = await ctx.provider.listBranches({
    projectId: ctx.projectId,
    filter: showAll
      ? null
      : (b) => b.isDefault || b.current || isProjectProfileBranch(b.name, ctx.projectId),
  });
  for (const b of res.branches) {
    b.profile = isProjectProfileBranch(b.name, ctx.projectId);
  }
  const totalCount = typeof res.totalCount === 'number' ? res.totalCount : res.branches.length;
  return {
    ok: true,
    provider: ctx.providerName,
    repo: res.repo,
    projectId: ctx.projectId,
    profilePrefix: profileBranchPrefix(ctx.projectId),
    currentBranch: ctx.currentBranch,
    defaultBranch: res.defaultBranch,
    all: showAll,
    count: res.branches.length,
    totalCount,
    hiddenCount: totalCount - res.branches.length,
    branches: res.branches,
  };
}

/**
 * 로컬 설정의 대상 브랜치(online.githubVault.branch)만 교체한다.
 */
function saveVaultBranch(resolvedRoot, branch) {
  const cfg = loadConfig(resolvedRoot);
  const online = normalizeOnlineConfig(cfg.online);
  saveConfig(resolvedRoot, {
    ...cfg,
    online: { ...online, githubVault: { ...online.githubVault, branch } },
  });
}

/**
 * 브랜치를 프로필처럼 전환한다: 대상 브랜치에 현재 프로젝트 슬롯이 있으면 사전 백업 후 로컬을
 * 그 내용으로 교체(pull --strategy=replace)하고, 성공한 뒤에 설정의 대상 브랜치를 바꾼다.
 * 슬롯이 없으면 로컬 데이터는 그대로 두고 대상 브랜치만 바꾼다(다음 push가 슬롯을 만든다).
 * options.create이면 이름 없이 새 프로필(`<projectId>--<코드>`)을 발급·생성한 뒤 전환한다.
 * 이름을 지정한 전환은 이미 있는 브랜치만 대상으로 한다.
 */
async function switchCloudBranch(rootDir = process.cwd(), options = {}) {
  const ctx = resolveVaultBranchContext(rootDir, options);
  const dryRun = Boolean(options.dryRun);
  if (options.create) {
    rejectManualProfileName(options.branch, ctx.lang);
    if (options.from !== undefined && options.from !== null && options.from !== '') {
      requireBranchName(options.from, ctx.lang);
    }
  }
  const target = options.create ? await issueProfileBranchName(ctx) : requireBranchName(options.branch, ctx.lang);

  if (target === ctx.currentBranch) {
    return {
      ok: true,
      dryRun,
      provider: ctx.providerName,
      repo: ctx.repo,
      projectId: ctx.projectId,
      previousBranch: ctx.currentBranch,
      branch: target,
      changed: false,
      alreadyCurrent: true,
    };
  }

  let created = null;
  const ref = await ctx.provider.getBranchRef(target);
  if (!ref) {
    if (!options.create) {
      const err = new Error(t('cloud.branchNotFound', { branch: target, repo: ctx.repo || '' }, ctx.lang));
      err.code = 'BRANCH_NOT_FOUND';
      err.branch = target;
      throw err;
    }
    created = await ctx.provider.createBranch(target, {
      from: options.from || null,
      empty: Boolean(options.empty),
      dryRun,
    });
  } else if (options.create) {
    // 발급 직후 다른 PC가 같은 이름을 만든 극히 드문 경우: 덮어쓰지 않고 중단한다.
    const err = new Error(t('cloud.branchExists', { branch: target }, ctx.lang));
    err.code = 'BRANCH_EXISTS';
    err.branch = target;
    throw err;
  }

  // 빈(empty) 브랜치로 새로 만들면 슬롯이 없으므로 Pull을 건너뛴다. dry-run으로 복제 생성 예정이면
  // 아직 브랜치가 없으므로 복제 원본 브랜치 기준으로 교체 결과를 미리 보여준다.
  const skipPull = Boolean(created && created.empty);
  const pullBranch = created && created.wouldCreate ? created.from : target;
  let pullRes = null;
  if (!skipPull) {
    pullRes = await pullCloudSync(ctx.resolvedRoot, {
      ...options,
      branch: pullBranch,
      strategy: 'replace',
      dryRun,
      lang: ctx.lang,
    });
  }

  if (!dryRun) {
    saveVaultBranch(ctx.resolvedRoot, target);
  }

  const replaced = Boolean(pullRes && !pullRes.empty);
  return {
    ok: true,
    dryRun,
    provider: ctx.providerName,
    repo: ctx.repo,
    projectId: ctx.projectId,
    previousBranch: ctx.currentBranch,
    branch: target,
    changed: true,
    created: Boolean(created && created.created),
    wouldCreate: Boolean(created && created.wouldCreate),
    createdFrom: created ? created.from : null,
    replaced,
    localKept: !replaced,
    revision: pullRes ? pullRes.revision : 0,
    pulled: pullRes ? pullRes.pulled : 0,
    backupPath: pullRes ? pullRes.backupPath || null : null,
  };
}

/**
 * 새 프로필 브랜치를 만든다. 이름은 받지 않고 `<projectId>--<코드>`로 자동 발급한다.
 */
async function createCloudBranch(rootDir = process.cwd(), options = {}) {
  const ctx = resolveVaultBranchContext(rootDir, options);
  rejectManualProfileName(options.branch, ctx.lang);
  const dryRun = Boolean(options.dryRun);
  if (options.from !== undefined && options.from !== null && options.from !== '') {
    requireBranchName(options.from, ctx.lang);
  }

  const target = await issueProfileBranchName(ctx);
  const created = await ctx.provider.createBranch(target, {
    from: options.from || ctx.currentBranch,
    empty: Boolean(options.empty),
    dryRun,
  });

  const result = {
    ok: true,
    dryRun,
    provider: ctx.providerName,
    repo: ctx.repo,
    projectId: ctx.projectId,
    branch: target,
    from: created.from,
    empty: created.empty,
    sha: created.sha || null,
    created: created.created,
    wouldCreate: created.wouldCreate,
    switched: null,
  };

  if (options.switchTo) {
    if (dryRun) {
      result.switched = { dryRun: true, branch: target, wouldSwitch: true };
    } else {
      result.switched = await switchCloudBranch(ctx.resolvedRoot, {
        ...options,
        branch: target,
        create: false,
      });
    }
  }
  return result;
}

async function resetCloudBranch(rootDir = process.cwd(), options = {}) {
  const ctx = resolveVaultBranchContext(rootDir, options);
  const target =
    options.branch === undefined || options.branch === null || options.branch === ''
      ? ctx.currentBranch
      : requireBranchName(options.branch, ctx.lang);
  const scope = options.all ? 'all' : 'project';
  const res = await ctx.provider.resetBranch(target, {
    scope,
    projectId: ctx.projectId,
    dryRun: Boolean(options.dryRun),
  });
  return {
    ok: true,
    dryRun: Boolean(options.dryRun),
    provider: ctx.providerName,
    repo: ctx.repo,
    projectId: ctx.projectId,
    currentBranch: ctx.currentBranch,
    isCurrent: target === ctx.currentBranch,
    ...res,
  };
}

async function deleteCloudBranch(rootDir = process.cwd(), options = {}) {
  const ctx = resolveVaultBranchContext(rootDir, options);
  const target = requireBranchName(options.branch, ctx.lang);
  if (target === ctx.currentBranch) {
    const err = new Error(t('cloud.branchDeleteCurrent', { branch: target }, ctx.lang));
    err.code = 'BRANCH_IS_CURRENT';
    err.branch = target;
    throw err;
  }
  const res = await ctx.provider.deleteBranch(target, { dryRun: Boolean(options.dryRun) });
  return {
    ok: true,
    dryRun: Boolean(options.dryRun),
    provider: ctx.providerName,
    repo: ctx.repo,
    projectId: ctx.projectId,
    ...res,
  };
}

// 뷰어로 전달되는 Cloud 결과에서 제외할 자격 증명 키(소문자, 구분자 제거 기준).
// github-vault(token/PAT)와 google-drive(OAuth access/refresh token, Client Secret)를 모두 포함한다.
const CLOUD_VIEWER_SECRET_KEYS = new Set([
  'token',
  'authorization',
  'pat',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'clientsecret',
  'codeverifier',
]);

function sanitizeCloudViewerResult(res) {
  if (!res || typeof res !== 'object') return res;
  const out = Array.isArray(res) ? [] : {};
  for (const [k, v] of Object.entries(res)) {
    const normalized = String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (CLOUD_VIEWER_SECRET_KEYS.has(normalized)) continue;
    out[k] = v && typeof v === 'object' ? sanitizeCloudViewerResult(v) : v;
  }
  return out;
}

function viewerTarget({ folderPath, repo, branch, account }) {
  return folderPath || (repo ? repo + '@' + (branch || 'main') : account || null);
}

// Only the viewer bridge receives summaries. CLI and acm_cloud_sync retain full diffs.
function cloudViewerPayload(result) {
  const { diff, customConfigReport, choices, remoteManifest, ref, rulesSync, online, fieldConflicts, ...data } = result;
  if (data.configured) data.target = viewerTarget(data);
  if (diff && diff.summary) {
    data.diff = {
      summary: diff.summary,
      conflicts: diff.records.conflicts.slice(0, 20).map(({ kind, code, title, newer, autoMerge }) =>
        ({ kind, code, title, newer, autoMerge })),
    };
  } else if (diff) data.diff = diff;
  if (Array.isArray(fieldConflicts)) {
    data.fieldConflicts = fieldConflicts.slice(0, 20).map(({ kind, code, field, kept, discardedValue, discardedFields }) => {
      const value = discardedFields || discardedValue;
      const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
      return { kind, code, field, kept, discarded: text.length > 200 ? text.slice(0, 197) + '...' : text };
    });
  }
  return sanitizeCloudViewerResult(data);
}

function viewerSyncOptions(body) {
  const { prefer = 'newer', dryRun = false, previewId } = body;
  if (!['newer', 'local', 'remote'].includes(prefer)) throw new Error('Invalid prefer');
  if (typeof dryRun !== 'boolean') throw new Error('Invalid dryRun');
  return { prefer, dryRun, previewId, viewer: true };
}

// Bind confirmation to the exact inputs read by the sync engine, before any local merge.
function checkViewerPreview(options, direction, root, cfg, connection, remote, snapshot, custom, syncBase) {
  if (!options.viewer) return {};
  const { projectId, provider, folderPath, account } = connection;
  const target = viewerTarget({ folderPath, account, repo: provider.repo, branch: provider.branch });
  const { exportedAt, ...records } = snapshot;
  const hash = require('node:crypto').createHash('sha256');
  hash.update(JSON.stringify([direction, root, cfg, projectId, target, remote?.manifest, records,
    options.prefer, options.strategy, options.force, custom, syncBase && [syncBase.revision, syncBase.ref]]));
  if (custom) {
    const entries = collectLocalCustomEntries(root, cfg, normalizeOnlineConfig(cfg.online).autoScrub !== false);
    for (const [name, bytes] of [...entries].sort(([a], [b]) => a.localeCompare(b))) {
      hash.update(JSON.stringify([name, bytes.length])).update(bytes);
    }
  }
  const previewId = hash.digest('hex');
  if (!options.dryRun && options.previewId !== undefined && options.previewId !== previewId) {
    const err = new Error(options.lang === 'ko' ? '동기화 대상이나 데이터가 변경되었습니다. 다시 미리 보세요.' :
      'Sync target or data changed. Preview again.');
    err.statusCode = 409;
    throw err;
  }
  return { previewId, target };
}

function profileError(code, message) {
  return Object.assign(new Error(message), { code });
}

function remoteResetError(lang, cause) {
  return Object.assign(new Error(t('cloud.remoteReset', {}, lang)), {
    code: 'REMOTE_RESET',
    statusCode: 409,
    cause: cause || undefined,
  });
}

/**
 * 내부 조건 검증용 식별자(GitHub 커밋 SHA, Local 계보·리비전, Drive 커밋 참조)의 불투명한 해시.
 * 초기화 후 같은 리비전 번호가 다시 만들어져도(ABA) 값이 달라지므로, 뷰어는 확인 창을 연 시점의 값을 보내
 * 그사이 대상이 바뀌었는지 서버가 판정하게 한다. 원래 식별자는 해시에서 복원할 수 없다.
 */
function profileStateId(identity) {
  const canonical = identity && typeof identity === 'object'
    ? Object.keys(identity).sort().map(key => [key, identity[key] === undefined ? null : identity[key]])
    : null;
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 32);
}

// 관리 작업은 현재 연결에만 적용한다. 명령의 대상 ID가 현재 프로필 판정을 바꾸지 않도록 한다.
async function profileContext(rootDir, options) {
  const root = path.resolve(rootDir);
  const cfg = loadConfig(root);
  const transport = { ...options };
  for (const key of ['branch', 'profileId', 'projectId', 'provider']) delete transport[key];
  const connection = resolveProviderInstance(root, cfg, transport);
  const { provider, providerName, projectId } = connection;
  const github = providerName === 'github-vault';
  const profiles = [];
  // 내부 조건 검증용 식별자(GitHub 커밋 SHA, Local 계보·리비전, Drive 커밋 ID). 공개 출력에는 넣지 않는다.
  const identities = new Map();
  if (github) {
    const result = await provider.listBranches({
      projectId,
      filter: b => b.isDefault || b.current || isProjectProfileBranch(b.name, projectId),
    });
    for (const b of result.branches) {
      if (b.slotError) throw profileError('PROFILE_READ_FAILED', b.slotError);
      const managed = isProjectProfileBranch(b.name, projectId);
      const id = b.isDefault ? 'default' : managed ? b.name.slice(profileBranchPrefix(projectId).length) : 'current';
      const label = managed && !b.isDefault ? await provider.readProfileName(projectId, b.sha) : null;
      profiles.push({ id, branch: b.name, displayName: label || (b.isDefault ? 'Default' : b.name),
        current: b.current, isDefault: b.isDefault, revision: b.slot?.revision || 0 });
      if (b.sha) identities.set(id, { sha: b.sha });
    }
    if (!profiles.some(p => p.isDefault)) {
      const name = result.defaultBranch || 'main';
      profiles.unshift({ id: 'default', branch: name, current: name === provider.branch,
        isDefault: true, displayName: 'Default', revision: 0 });
    }
  } else {
    const active = provider.profileId || 'default';
    provider.profileId = null;
    for (const p of await provider.listProfiles(projectId)) {
      if (p.identity) identities.set(p.id, p.identity);
      profiles.push({ ...p, current: p.id === active, isDefault: p.id === 'default' });
    }
  }
  for (const p of profiles) p.stateId = profileStateId(identities.get(p.id) || null);
  // 뷰어 확인 이후 다른 PC·창에서 대상이 바뀌었으면 적용하지 않는다(목록을 읽은 직후 비교).
  // 리비전 번호만으로는 초기화 후 같은 번호가 다시 만들어진 경우(ABA)를 구분하지 못하므로 stateId도 비교한다.
  // 이 비교를 통과한 식별자로 Provider가 변경 직전까지 조건부 검증한다.
  const expect = options.expect;
  if (expect) {
    const currentId = profiles.find(p => p.current)?.id || null;
    const target = expect.profileId === undefined ? null : profiles.find(p => p.id === expect.profileId);
    if (expect.projectId !== projectId || expect.currentId !== currentId ||
        (expect.profileId !== undefined && !target) ||
        (expect.revision !== undefined && target && target.revision !== expect.revision) ||
        (expect.stateId !== undefined && target && target.stateId !== expect.stateId)) {
      throw Object.assign(profileError('PROFILE_STALE', '프로필 상태가 변경되었습니다. 목록을 새로 고치세요.'),
        { statusCode: 409 });
    }
  }
  function resolve(profile) {
    return resolveProviderInstance(root, cfg, { ...transport, branch: profile.branch, profileId: profile.id });
  }
  function find(id) {
    const profile = profiles.find(p => p.id === id);
    if (!profile) throw profileError('PROFILE_NOT_FOUND', '해당 프로젝트에 프로필이 없습니다.');
    return profile;
  }
  const identity = id => identities.get(id) || null;
  return { root, cfg, github, projectId, provider, providerName, profiles, find, resolve, identity };
}

const OUTCOME_UNKNOWN_CODES = new Set(['GITHUB_GRAPHQL_UNKNOWN', 'GDRIVE_OUTCOME_UNKNOWN']);

// Provider의 조건부 변경 오류를 공통 프로필 오류로 바꾼다. 원인은 cause로 남긴다.
function profileMutationError(err) {
  if (!err || typeof err !== 'object') return err;
  if (err.code === 'CONFLICT' && err.reason === 'LOCKED') return err;
  if (err.code === 'CONFLICT') {
    return Object.assign(profileError('PROFILE_STALE', '프로필 상태가 변경되었습니다. 목록을 새로 고치세요.'),
      { statusCode: 409, cause: err });
  }
  if (err.code === 'BRANCH_NOT_FOUND' || err.code === 'PROFILE_NOT_FOUND') {
    return Object.assign(profileError('PROFILE_NOT_FOUND', '해당 프로젝트에 프로필이 없습니다.'), { cause: err });
  }
  if (err.code === 'PROFILE_FORKED') return Object.assign(err, { statusCode: 409 });
  if (OUTCOME_UNKNOWN_CODES.has(err.code)) {
    return Object.assign(profileError('PROFILE_OUTCOME_UNKNOWN', '원격 변경 적용 여부를 확인하지 못했습니다.'), { cause: err });
  }
  return err;
}

async function listCloudProfiles(rootDir = process.cwd(), options = {}) {
  const { providerName, projectId, profiles } = await profileContext(rootDir, options);
  return { ok: true, provider: providerName, projectId, profiles, currentId: profiles.find(p => p.current)?.id || null };
}

function profileLabel(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 100 || /[\x00-\x1f\x7f]/.test(value)) {
    throw profileError('INVALID_PROFILE_NAME', '표시 이름은 제어 문자 없이 1~100자로 입력하세요.');
  }
  return value.trim();
}

async function createCloudProfile(rootDir = process.cwd(), options = {}) {
  if (options.profileId != null || options.id != null || options.branch != null) {
    throw profileError('PROFILE_AUTO_ID', '프로필 ID는 자동 발급됩니다.');
  }
  const ctx = await profileContext(rootDir, options);
  const { projectId, github, provider, profiles } = ctx;
  const source = options.from == null ? null : ctx.find(options.from);
  const remote = source && await ctx.resolve(source).provider.readProject(projectId);
  if (remote) verifyPayloadChecksums(remote.manifest, remote.filesMap);
  let id;
  for (let i = 0; i < PROFILE_NAME_MAX_ATTEMPTS; i++) {
    const candidate = generateShortToken(SHORT_ID_LENGTH);
    if (!profiles.some(p => p.id === candidate) &&
        (!github || !await provider.getBranchRef(profileBranchPrefix(projectId) + candidate))) {
      id = candidate;
      break;
    }
  }
  if (!id) throw profileError('PROFILE_ID_FAILED', '프로필 ID를 발급하지 못했습니다.');
  const profile = { id, displayName: profileLabel(options.displayName ?? id),
    current: false, isDefault: false, revision: remote ? 1 : 0 };
  if (github) profile.branch = profileBranchPrefix(projectId) + id;
  if (!options.dryRun) {
    const destination = ctx.resolve(profile).provider;
    // 실패 정리는 이 호출이 마지막으로 만든 상태일 때만 지운다(그사이 다른 쓰기가 있으면 남기고 cleanupError로 알린다).
    let lastSha = null;
    let written = null;
    if (github) lastSha = (await provider.createBranch(profile.branch, { empty: true })).sha;
    let created = github;
    try {
      const saved = await destination.saveProfile(projectId, profile.displayName, true);
      created = true;
      if (github && saved && saved.ref) lastSha = saved.ref;
      if (remote) {
        // 복제에는 해당 프로젝트의 검증된 페이로드만 포함하고 독립 리비전과 새 계보를 시작한다.
        const manifest = { ...remote.manifest, revision: 1, projectId, updatedAt: new Date().toISOString(),
          lineageId: newLineageId() };
        const files = { 'manifest.json': Buffer.from(JSON.stringify(manifest, null, 2) + '\n') };
        for (const name of ['memory-snapshot.json', 'config-shared.json', 'custom-config.zip']) {
          if (manifest.files[name]) files[name] = remote.filesMap[name];
        }
        verifyPayloadChecksums(manifest, files);
        const res = await destination.writeProject(projectId, files, {
          manifest, expectedRevision: null, expectedRefSha: github ? saved.ref : null, requireExistingBranch: github,
        });
        written = manifest;
        if (github && res && res.ref) lastSha = res.ref;
      }
    } catch (error) {
      if (created && error.code !== 'CONFLICT') {
        try {
          if (github) {
            await provider.deleteProfileBranch(profile.branch, { onlyProject: projectId, expectedSha: lastSha });
          } else {
            await destination.clearProfile(projectId, true, {
              expected: written ? { revision: written.revision, lineage: lineageOf(written) } : { revision: 0, lineage: null },
            });
          }
        } catch (cleanupError) { error.cleanupError = cleanupError; }
      }
      throw error;
    }
  }
  return { ok: true, projectId, profile, dryRun: Boolean(options.dryRun) };
}

function cloneCloudProfile(rootDir = process.cwd(), options = {}) {
  const { profileId, ...rest } = options;
  return createCloudProfile(rootDir, { ...rest, from: options.from ?? profileId ?? '' });
}

async function renameCloudProfile(rootDir = process.cwd(), options = {}) {
  const displayName = profileLabel(options.displayName);
  const ctx = await profileContext(rootDir, options);
  const profile = ctx.find(options.profileId);
  if (profile.isDefault || profile.id === 'current') throw profileError('PROFILE_PROTECTED', '고정 프로필입니다.');
  if (!options.dryRun) await ctx.resolve(profile).provider.saveProfile(ctx.projectId, displayName, false);
  return { ok: true, profile: { ...profile, displayName }, dryRun: Boolean(options.dryRun) };
}

async function clearCloudProfile(rootDir, options, remove) {
  const ctx = await profileContext(rootDir, options);
  const profile = ctx.find(options.profileId);
  if (remove && (profile.isDefault || profile.current)) {
    throw profileError('PROFILE_PROTECTED', '기본 또는 현재 프로필은 삭제할 수 없습니다.');
  }
  const { provider, target } = ctx.resolve(profile);
  if (!options.dryRun) {
    // 목록에서 확인한 바로 그 상태일 때만 변경한다(GitHub: 커밋 SHA, Local: 계보·리비전, Drive: 커밋 ID).
    // 실패하거나 결과가 불명확하면 로컬 동기화 상태를 건드리지 않는다.
    const identity = ctx.identity(profile.id);
    try {
      if (ctx.github) {
        if (!identity) throw profileError('PROFILE_NOT_FOUND', '해당 프로젝트에 프로필이 없습니다.');
        if (remove) await provider.deleteProfileBranch(profile.branch, { onlyProject: ctx.projectId, expectedSha: identity.sha });
        else await provider.resetProfileBranch(profile.branch, { projectId: ctx.projectId, expectedSha: identity.sha });
      } else await provider.clearProfile(ctx.projectId, remove, { expected: identity || { revision: profile.revision } });
    } catch (err) {
      throw profileMutationError(err);
    }
    const store = createMemoryStore(ctx.root, { config: ctx.cfg, skipProjection: true });
    try {
      store.clearOnlineSync?.(target);
      fs.rmSync(getCloudStatePath(ctx.root, target), { force: true });
      fs.rmSync(getSyncBasePath(ctx.root, target), { force: true });
    } finally { store.close(); }
  }
  return { ok: true, profileId: profile.id, dryRun: Boolean(options.dryRun), deleted: remove && !options.dryRun };
}

async function switchCloudProfile(rootDir = process.cwd(), options = {}) {
  const ctx = await profileContext(rootDir, options);
  const profile = ctx.find(options.profileId);
  const connection = ctx.resolve(profile);
  const { root, cfg, projectId } = ctx;
  const result = { ok: true, projectId, profileId: profile.id, dryRun: Boolean(options.dryRun), switched: false };
  if (profile.current || options.dryRun) return result;
  const remote = await connection.provider.readProject(projectId);
  if (remote) verifyPayloadChecksums(remote.manifest, remote.filesMap);
  const custom = options.skipCustomConfig ? null : remote?.filesMap['custom-config.zip'];
  const recovery = { customPaths: [...readCustomConfigEntries(custom).keys()] };
  const store = createMemoryStore(root, { config: cfg, skipProjection: true, skipMirror: true });
  let backup;
  try {
    backup = createPrePullBackup(root, store, recovery);
  } finally { store.close(); }
  if (!backup) throw profileError('PROFILE_BACKUP_FAILED', '전환 전 백업을 생성할 수 없습니다.');
  try {
    if (remote) applyCloudPull(root, cfg, connection, remote, {
      ...options, strategy: 'replace', noBackup: true, lang: options.lang || cfg.language || 'en',
    }, true);
    const next = loadConfig(root);
    if (ctx.github) next.online.githubVault.branch = profile.branch;
    else {
      next.online.profileScope = connection.scope;
      next.online.profileId = profile.id;
    }
    saveConfig(root, next);
    // 전환이 확정된 뒤에만 미러에 새 스냅샷을 반영한다.
    if (remote && next.mirror?.enabled) {
      const memory = createMemoryStore(root, { config: next, skipProjection: true, skipMirror: true });
      try {
        require('../storage/shadow-mirror.cjs').syncToMirror(root, memory, { config: next, allowEmptyOverwrite: true });
      } catch (err) {
        result.mirrorError = err.message;
      } finally { memory.close(); }
    }
    return { ...result, switched: true, replaced: Boolean(remote), localKept: !remote, backupPath: backup.filename };
  } catch (error) {
    error.backupPath = backup.filename;
    try { recovery.restore(); } catch (restoreError) {
      throw Object.assign(profileError('PROFILE_RECOVERY_FAILED', '전환 복구에 실패했습니다. 백업을 확인하세요.'),
        { cause: error, restoreError, backupPath: backup.filename });
    }
    throw error;
  }
}

const VIEWER_PROFILE_OPS = new Set(['create', 'clone', 'rename', 'switch', 'reset', 'delete']);
// 뷰어 브리지는 오류 코드만 언어 중립적으로 돌려주고 문구는 뷰어가 고른다.
const VIEWER_PROFILE_REASONS = new Set(['PROFILE_STALE', 'PROFILE_NOT_FOUND', 'PROFILE_PROTECTED',
  'INVALID_PROFILE_NAME', 'PROFILE_ID_FAILED', 'PROFILE_SHARED_BRANCH', 'PROFILE_BACKUP_FAILED',
  'PROFILE_RECOVERY_FAILED', 'PROFILE_READ_FAILED', 'AUTH_REQUIRED', 'CONFLICT', 'PROFILE_FORKED',
  'PROFILE_OUTCOME_UNKNOWN']);
let viewerProfileBusy = false;

/**
 * 뷰어의 프로필 변경 요청. 사용자가 본 프로젝트·현재 프로필·대상 리비전이 그대로일 때만 적용한다.
 * switch·reset·delete는 revision(확인 당시 대상 리비전)이 필수다.
 */
async function viewerCloudProfile(root, input, options = {}) {
  const invalid = { ok: false, reason: 'INVALID' };
  if (!input || typeof input !== 'object' || Array.isArray(input) || input.confirm !== true ||
      !VIEWER_PROFILE_OPS.has(input.op)) return invalid;
  const { op, projectId, currentId, profileId, displayName, revision, stateId } = input;
  const text = value => typeof value === 'string' && value.length > 0 && value.length <= 200;
  const targeted = op !== 'create';
  // 확인 창을 거치는 전환·초기화·삭제는 확인 당시 대상 리비전과 상태 식별자(stateId)가 필수다.
  // 그사이 바뀌면(같은 리비전 번호로 다시 만들어진 경우 포함) PROFILE_STALE로 거부한다.
  const confirmed = op === 'switch' || op === 'reset' || op === 'delete';
  if (!text(projectId) || !(currentId === null || text(currentId)) ||
      (targeted ? !text(profileId) : profileId !== undefined) ||
      (displayName !== undefined && typeof displayName !== 'string') ||
      (op === 'rename' && displayName === undefined) ||
      (confirmed ? !(Number.isInteger(revision) && revision >= 0) : revision !== undefined) ||
      (confirmed ? !text(stateId) : stateId !== undefined)) return invalid;
  if (viewerProfileBusy) return { ok: false, reason: 'BUSY' };
  viewerProfileBusy = true;
  const base = { lang: options.lang, expect: { projectId, currentId, profileId, revision, stateId } };
  try {
    let result;
    if (op === 'create') result = await createCloudProfile(root, { ...base, displayName });
    else if (op === 'clone') result = await cloneCloudProfile(root, { ...base, profileId, displayName });
    else if (op === 'rename') result = await renameCloudProfile(root, { ...base, profileId, displayName });
    else if (op === 'switch') result = await switchCloudProfile(root, { ...base, profileId });
    else if (op === 'reset') result = await clearCloudProfile(root, { ...base, profileId }, false);
    else result = await clearCloudProfile(root, { ...base, profileId }, true);
    return sanitizeCloudViewerResult({ ...result, op });
  } catch (err) {
    if (VIEWER_PROFILE_REASONS.has(err?.code)) {
      return { ok: false, reason: err.code, backupPath: err.backupPath || null };
    }
    throw err;
  } finally {
    viewerProfileBusy = false;
  }
}

module.exports = {
  viewerCloudProfile,
  listCloudProfiles,
  createCloudProfile,
  cloneCloudProfile,
  renameCloudProfile,
  switchCloudProfile,
  resetCloudProfile: (root = process.cwd(), options = {}) => clearCloudProfile(root, options, false),
  deleteCloudProfile: (root = process.cwd(), options = {}) => clearCloudProfile(root, options, true),
  sanitizeCloudViewerResult,
  cloudViewerPayload,
  viewerCloudAccount,
  viewerCloudStatus,
  viewerSyncOptions,
  diffCloudSync,
  listCloudBranches,
  createCloudBranch,
  switchCloudBranch,
  resetCloudBranch,
  deleteCloudBranch,
  isProjectProfileBranch,
  generateProfileBranchName,
  setupCloudSync,
  getCloudStatus,
  listCloudProjects,
  pushCloudSync,
  pullCloudSync,
  unlinkCloudSync,
  logoutCloudSync,
  authorizeGoogleDrive,
};
