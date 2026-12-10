#!/usr/bin/env node
/**
 * tests/cloud-sync.test.cjs
 *
 * 온라인 멀티환경 동기화(acm cloud: github-vault + local-folder) 통합 테스트 스위트.
 * - Project Identity (Git SSH/HTTPS 정규화, 비-Git)
 * - Credentials 격리 (ACM_HOME, config.json 토큰 스트립)
 * - local-folder 멀티 PC (진행 중 태스크 포함, Optimistic Lock 자동 선병합, history 롤링, 체크섬 변조 감지, 사전 백업)
 * - github-vault 로컬 HTTP Mock API (Public 차단, 자동 Private 생성, --no-create-repo, 403, 빈 저장소, 단일 원자적 커밋, 422 충돌 재시도)
 * - 커스텀 설정 화이트리스트/Denylist/Git 추적 루트 규칙 보호
 * - Markdown 모드 및 SQLite <-> Markdown 교차 동기화
 * - git-orphan-sync last_sync_commit 비충돌 검증
 * - CLI (acm cloud) 및 MCP (acm_cloud_sync) 통합 검증
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { PassThrough } = require('stream');

const {
  ROOT_DIR,
  runGitFast,
  initGitRepoFast,
  runAcmInProcess,
} = require('./helpers/test-env.cjs');
const BIN_PATH = path.join(ROOT_DIR, 'bin', 'agent-context-memory.js');

const { loadConfig, saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const {
  getCredentialsPath,
  setProviderCredentials,
  getProviderCredentials,
  clearProviderCredentials,
  resolveGitHubToken,
} = require('../scripts/acm/cloud/credentials.cjs');
const {
  normalizeGitRemoteUrl,
  deriveProjectId,
  isValidProjectId,
} = require('../scripts/acm/cloud/project-identity.cjs');
const {
  setupCloudSync,
  getCloudStatus,
  listCloudProjects,
  pushCloudSync,
  pullCloudSync,
  unlinkCloudSync,
} = require('../scripts/acm/cloud/cloud-sync.cjs');
const { createMcpServer } = require('../scripts/acm/mcp-server.cjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runGit(cwd, args) {
  return runGitFast(cwd, args);
}

function initGitRepo(dir, remoteUrl = null) {
  initGitRepoFast(dir, { remoteUrl });
}

function setupSqliteProject(dir, opts = {}) {
  saveConfig(dir, {
    version: 1,
    storage: {
      provider: 'sqlite',
      dbPath: '.agents/acm/local/memory.db',
      markdownProjection: Boolean(opts.markdownProjection),
    },
    language: opts.lang || 'ko',
    author: opts.author || undefined,
  });
  const store = createMemoryStore(dir, { provider: 'sqlite' });
  store.close();
}

function setupMarkdownProject(dir, opts = {}) {
  saveConfig(dir, {
    version: 1,
    storage: {
      provider: 'markdown',
      dbPath: '.agents/acm/local/memory.db',
      markdownProjection: false,
    },
    language: opts.lang || 'en',
    author: opts.author || undefined,
  });
  fs.mkdirSync(path.join(dir, '.agents', 'acm', 'task'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.agents', 'acm', 'memory', 'patterns'), { recursive: true });
  const store = createMemoryStore(dir, { provider: 'markdown' });
  store.close();
}

function createMockGitHubServer() {
  let seq = 1;
  const nextSha = (tag) =>
    crypto.createHash('sha1').update(`${tag}-${seq++}`).digest('hex');

  const state = {
    user: { login: 'vaultowner', name: 'Vault Owner', html_url: 'https://github.com/vaultowner' },
    forbidCreate: false,
    emptyOnCreate: false,
    injectConflictOnceForRepo: null,
    repos: new Map(),
    commitCalls: 0,
  };

  function seedRepo(fullName, { isPrivate = true, empty = false, defaultBranch = 'main' } = {}) {
    const [owner, name] = fullName.split('/');
    const repoObj = {
      owner,
      name,
      full_name: fullName,
      private: isPrivate,
      default_branch: defaultBranch,
      html_url: `https://github.com/${fullName}`,
      refs: new Map(),
      commits: new Map(),
      trees: new Map(),
      blobs: new Map(),
    };

    if (!empty) {
      const initBlobSha = nextSha('blob');
      repoObj.blobs.set(initBlobSha, {
        encoding: 'base64',
        content: Buffer.from('# ACM Vault\n', 'utf-8').toString('base64'),
      });
      const initTreeSha = nextSha('tree');
      repoObj.trees.set(initTreeSha, [{ path: 'README.md', mode: '100644', type: 'blob', sha: initBlobSha }]);
      const initCommitSha = nextSha('commit');
      repoObj.commits.set(initCommitSha, { sha: initCommitSha, tree: { sha: initTreeSha }, parents: [] });
      repoObj.refs.set(defaultBranch, initCommitSha);
    }

    state.repos.set(fullName.toLowerCase(), repoObj);
    return repoObj;
  }

  function readBody(req) {
    return new Promise((resolve) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf-8');
        resolve(raw ? JSON.parse(raw) : {});
      });
    });
  }

  function sendJson(res, status, obj) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  }

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    const pathname = urlObj.pathname;
    const method = req.method;

    if (!req.headers.authorization || !req.headers.authorization.startsWith('Bearer ')) {
      return sendJson(res, 401, { message: 'Requires authentication' });
    }

    if (method === 'GET' && pathname === '/user') {
      return sendJson(res, 200, state.user);
    }

    if (method === 'POST' && (pathname === '/user/repos' || /^\/orgs\/[^/]+\/repos$/.test(pathname))) {
      if (state.forbidCreate) {
        return sendJson(res, 403, { message: 'Resource not accessible by personal access token' });
      }
      const body = await readBody(req);
      const owner = pathname === '/user/repos' ? state.user.login : pathname.split('/')[2];
      const fullName = `${owner}/${body.name}`;
      if (state.repos.has(fullName.toLowerCase())) {
        return sendJson(res, 422, { message: 'Repository already exists' });
      }
      const created = seedRepo(fullName, {
        isPrivate: Boolean(body.private),
        empty: state.emptyOnCreate || !body.auto_init,
        defaultBranch: 'main',
      });
      return sendJson(res, 201, {
        full_name: created.full_name,
        private: created.private,
        default_branch: created.default_branch,
        html_url: created.html_url,
      });
    }

    const repoMatch = pathname.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/);
    if (!repoMatch) {
      return sendJson(res, 404, { message: 'Not Found' });
    }

    const fullName = `${repoMatch[1]}/${repoMatch[2]}`;
    const repoObj = state.repos.get(fullName.toLowerCase());
    const subPath = repoMatch[3] || '';

    if (!repoObj) {
      return sendJson(res, 404, { message: 'Not Found' });
    }

    if (method === 'GET' && subPath === '') {
      return sendJson(res, 200, {
        full_name: repoObj.full_name,
        private: repoObj.private,
        default_branch: repoObj.default_branch,
        html_url: repoObj.html_url,
      });
    }

    const refMatch = subPath.match(/^\/git\/ref\/heads\/(.+)$/);
    if (method === 'GET' && refMatch) {
      const branch = decodeURIComponent(refMatch[1]);
      if (repoObj.commits.size === 0) {
        return sendJson(res, 409, { message: 'Git Repository is empty.' });
      }
      const sha = repoObj.refs.get(branch);
      if (!sha) return sendJson(res, 404, { message: 'Ref not found' });
      return sendJson(res, 200, { ref: `refs/heads/${branch}`, object: { sha, type: 'commit' } });
    }

    if (method === 'POST' && subPath === '/git/refs') {
      const body = await readBody(req);
      const branch = String(body.ref || '').replace(/^refs\/heads\//, '');
      repoObj.refs.set(branch, body.sha);
      return sendJson(res, 201, { ref: `refs/heads/${branch}`, object: { sha: body.sha } });
    }

    const contentsMatch = subPath.match(/^\/contents\/(.+)$/);
    if (method === 'PUT' && contentsMatch) {
      const filePath = contentsMatch[1];
      const body = await readBody(req);
      const branch = body.branch || 'main';
      const blobSha = nextSha('blob');
      repoObj.blobs.set(blobSha, { encoding: 'base64', content: body.content });
      const baseEntries = [];
      const treeSha = nextSha('tree');
      baseEntries.push({ path: filePath, mode: '100644', type: 'blob', sha: blobSha });
      repoObj.trees.set(treeSha, baseEntries);
      const commitSha = nextSha('commit');
      repoObj.commits.set(commitSha, { sha: commitSha, tree: { sha: treeSha }, parents: [] });
      repoObj.refs.set(branch, commitSha);
      return sendJson(res, 201, { commit: { sha: commitSha } });
    }

    const commitMatch = subPath.match(/^\/git\/commits\/([^/]+)$/);
    if (method === 'GET' && commitMatch) {
      const commit = repoObj.commits.get(commitMatch[1]);
      if (!commit) return sendJson(res, 404, { message: 'Commit not found' });
      return sendJson(res, 200, commit);
    }

    const treeMatch = subPath.match(/^\/git\/trees\/([^/]+)$/);
    if (method === 'GET' && treeMatch) {
      const entries = repoObj.trees.get(treeMatch[1]);
      if (!entries) return sendJson(res, 404, { message: 'Tree not found' });
      return sendJson(res, 200, { sha: treeMatch[1], tree: entries });
    }

    const blobMatch = subPath.match(/^\/git\/blobs\/([^/]+)$/);
    if (method === 'GET' && blobMatch) {
      const blob = repoObj.blobs.get(blobMatch[1]);
      if (!blob) return sendJson(res, 404, { message: 'Blob not found' });
      return sendJson(res, 200, { sha: blobMatch[1], ...blob });
    }

    if (method === 'POST' && subPath === '/git/blobs') {
      const body = await readBody(req);
      const sha = nextSha('blob');
      repoObj.blobs.set(sha, {
        encoding: body.encoding || 'utf-8',
        content: body.content || '',
      });
      return sendJson(res, 201, { sha });
    }

    if (method === 'POST' && subPath === '/git/trees') {
      const body = await readBody(req);
      const baseEntries = body.base_tree ? [...(repoObj.trees.get(body.base_tree) || [])] : [];
      const entryMap = new Map(baseEntries.map((e) => [e.path, { ...e }]));
      for (const item of body.tree || []) {
        if (item.sha === null) {
          entryMap.delete(item.path);
        } else {
          entryMap.set(item.path, {
            path: item.path,
            mode: item.mode || '100644',
            type: item.type || 'blob',
            sha: item.sha,
          });
        }
      }
      const sha = nextSha('tree');
      repoObj.trees.set(sha, Array.from(entryMap.values()));
      return sendJson(res, 201, { sha });
    }

    if (method === 'POST' && subPath === '/git/commits') {
      const body = await readBody(req);
      state.commitCalls += 1;
      const sha = nextSha('commit');
      repoObj.commits.set(sha, {
        sha,
        message: body.message,
        tree: { sha: body.tree },
        parents: body.parents || [],
      });
      return sendJson(res, 201, { sha });
    }

    const patchRefMatch = subPath.match(/^\/git\/refs\/heads\/(.+)$/);
    if (method === 'PATCH' && patchRefMatch) {
      const branch = decodeURIComponent(patchRefMatch[1]);
      const body = await readBody(req);

      if (
        state.injectConflictOnceForRepo &&
        state.injectConflictOnceForRepo.toLowerCase() === fullName.toLowerCase() &&
        !body.force
      ) {
        state.injectConflictOnceForRepo = null;
        return sendJson(res, 422, { message: 'Update is not a fast forward' });
      }

      const currentHead = repoObj.refs.get(branch);
      const nextCommit = repoObj.commits.get(body.sha);
      if (
        !body.force &&
        currentHead &&
        nextCommit &&
        !(nextCommit.parents || []).includes(currentHead)
      ) {
        return sendJson(res, 422, { message: 'Update is not a fast forward' });
      }

      repoObj.refs.set(branch, body.sha);
      return sendJson(res, 200, { ref: `refs/heads/${branch}`, object: { sha: body.sha } });
    }

    return sendJson(res, 404, { message: `Unhandled route ${method} ${pathname}` });
  });

  return {
    state,
    seedRepo,
    listen: () =>
      new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          resolve(`http://127.0.0.1:${addr.port}`);
        });
      }),
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}

async function main() {
  const tempRoots = [];
  const origAcmHome = process.env.ACM_HOME;
  const origGhToken = process.env.ACM_GITHUB_TOKEN;
  const origSkipGhCli = process.env.ACM_SKIP_GH_CLI;

  const acmHome = makeTempDir('acm-home-test-');
  tempRoots.push(acmHome);
  process.env.ACM_HOME = acmHome;
  process.env.ACM_SKIP_GH_CLI = '1';
  delete process.env.ACM_GITHUB_TOKEN;

  const mockGh = createMockGitHubServer();
  const mockApiBase = await mockGh.listen();

  try {
    // ------------------------------------------------------------------
    // 1. Project Identity (SSH vs HTTPS 정규화 일치 + 비-Git ID)
    // ------------------------------------------------------------------
    console.log('[1] Testing project-identity normalization and validation');
    const urlA = normalizeGitRemoteUrl('git@github.com:RockBeider/Agent-Context-Memory.git');
    const urlB = normalizeGitRemoteUrl('https://token123@github.com/rockbeider/agent-context-memory/');
    assert.strictEqual(urlA, 'github.com/rockbeider/agent-context-memory');
    assert.strictEqual(urlA, urlB, 'SSH and HTTPS remote URLs must normalize identically');

    const gitDirA = makeTempDir('acm-id-git-a-');
    const gitDirB = makeTempDir('acm-id-git-b-');
    const nonGitDir = makeTempDir('acm-id-nongit-');
    tempRoots.push(gitDirA, gitDirB, nonGitDir);

    initGitRepo(gitDirA, 'git@github.com:MyOrg/MyApp.git');
    initGitRepo(gitDirB, 'https://github.com/myorg/myapp.git');
    const derivedA = deriveProjectId(gitDirA);
    const derivedB = deriveProjectId(gitDirB);
    assert.strictEqual(derivedA.projectId, derivedB.projectId, 'Different clone URLs must yield same projectId');
    assert.strictEqual(derivedA.source, 'git-remote');

    const derivedNonGit = deriveProjectId(nonGitDir);
    assert.strictEqual(derivedNonGit.source, 'local-dir');
    assert.ok(isValidProjectId(derivedNonGit.projectId));
    assert.ok(!isValidProjectId('../escape'), 'Path traversal projectId must be rejected');

    // ------------------------------------------------------------------
    // 2. Credentials isolation & config.json token stripping
    // ------------------------------------------------------------------
    console.log('[2] Testing credentials isolation and config.json token stripping');
    setProviderCredentials('github-vault', { token: 'ghp_secret_test_1234567890' });
    const credPath = getCredentialsPath();
    assert.ok(credPath.startsWith(acmHome), 'Credentials must live under ACM_HOME');
    assert.strictEqual(getProviderCredentials('github-vault').token, 'ghp_secret_test_1234567890');
    assert.strictEqual(resolveGitHubToken({ skipGhCli: true }).token, 'ghp_secret_test_1234567890');

    const secTestDir = makeTempDir('acm-sec-cfg-');
    tempRoots.push(secTestDir);
    saveConfig(secTestDir, {
      online: {
        provider: 'github-vault',
        token: 'should-be-stripped',
        accessToken: 'also-stripped',
        githubVault: { repo: 'vaultowner/acm-memory-vault', token: 'nested-stripped' },
      },
    });
    const savedCfgRaw = fs.readFileSync(path.join(secTestDir, '.agents', 'acm', 'config.json'), 'utf-8');
    assert.ok(!savedCfgRaw.includes('should-be-stripped'), 'Token must never persist in config.json');
    assert.ok(!savedCfgRaw.includes('also-stripped'), 'accessToken must never persist in config.json');
    assert.ok(!savedCfgRaw.includes('nested-stripped'), 'Nested token must never persist in config.json');
    clearProviderCredentials('github-vault');

    // ------------------------------------------------------------------
    // 3. local-folder Multi-PC Workflow (in-progress tasks, lock retry, history, checksum, backup)
    // ------------------------------------------------------------------
    console.log('[3] Testing local-folder multi-PC push/pull, conflict merge, backup, and checksum verification');
    const cloudFolder = makeTempDir('acm-cloud-folder-');
    const pcA = makeTempDir('acm-pc-a-');
    const pcB = makeTempDir('acm-pc-b-');
    tempRoots.push(cloudFolder, pcA, pcB);

    initGitRepo(pcA, 'git@github.com:Team/MultiEnv.git');
    initGitRepo(pcB, 'https://github.com/team/multienv.git');
    setupSqliteProject(pcA, { author: 'WorkPC', lang: 'ko' });
    setupSqliteProject(pcB, { author: 'HomePC', lang: 'en' });

    await setupCloudSync(pcA, {
      provider: 'local-folder',
      folderPath: cloudFolder,
      includeCustomConfig: false,
    });
    await setupCloudSync(pcB, {
      provider: 'local-folder',
      folderPath: cloudFolder,
      includeCustomConfig: false,
    });

    // PC-A creates active (in_progress), ready, and pattern/ADR records
    const storeA = createMemoryStore(pcA);
    const taskA1 = storeA.upsertTask({
      title: 'Work in progress feature',
      status: 'in_progress',
      purpose: 'Company PC ongoing work',
      targets: ['src/auth.ts'],
    });
    storeA.upsertPattern({
      title: 'JWT token refresh pattern',
      category: 'auth',
      summary: 'Always rotate refresh tokens with API_KEY=sk-proj-secret123456789012345678',
      solution: 'Use sliding rotation',
    });
    storeA.upsertAdr({
      title: 'Adopt local-first cloud vault',
      context: 'Multi-PC continuity',
      decision: 'Use pluggable provider',
    });
    storeA.close();

    const pushA1 = await pushCloudSync(pcA);
    assert.strictEqual(pushA1.revision, 1);
    assert.ok(pushA1.redactedCount >= 1, 'Auto-scrub should redact secret in pattern summary');

    // PC-B pulls and verifies ongoing task + config machine field preservation
    const pullB1 = await pullCloudSync(pcB);
    assert.strictEqual(pullB1.revision, 1);
    assert.ok(pullB1.backupPath && pullB1.backupPath.startsWith('.acm-backup-cloud-'), 'Pre-pull backup must exist');
    assert.ok(fs.existsSync(path.join(pcB, pullB1.backupPath)), 'Pre-pull backup zip must exist on disk');

    const storeB = createMemoryStore(pcB);
    const loadedBTask = storeB.getTask(taskA1.code);
    assert.ok(loadedBTask && loadedBTask.status === 'in_progress', 'In-progress task must sync across PCs');
    const patternsB = storeB.listPatterns();
    assert.ok(patternsB[0].summary.includes('[REDACTED:OPENAI_KEY]'), 'Redacted secret must arrive cleanly');
    storeB.close();

    const cfgB = loadConfig(pcB);
    assert.strictEqual(cfgB.author, 'HomePC', 'Machine-local author must not be overwritten by PC-A');

    // Simultaneous edit: PC-A pushes rev 2, PC-B edits offline and pushes without pulling first
    const storeA2 = createMemoryStore(pcA);
    storeA2.upsertTask({ title: 'Company follow-up task', status: 'todo' });
    storeA2.close();
    const pushA2 = await pushCloudSync(pcA);
    assert.strictEqual(pushA2.revision, 2);

    const storeB2 = createMemoryStore(pcB);
    storeB2.upsertTask({ title: 'Home evening task', status: 'in_progress' });
    storeB2.close();

    const pushB2 = await pushCloudSync(pcB);
    assert.strictEqual(pushB2.revision, 3, 'PC-B push should merge rev 2 and publish rev 3');

    const storeBCheck = createMemoryStore(pcB);
    const allTasksB = storeBCheck.listTasks({ includeDone: true });
    assert.ok(allTasksB.some((t) => t.title === 'Company follow-up task'), 'Auto pre-merge must bring PC-A task');
    assert.ok(allTasksB.some((t) => t.title === 'Home evening task'), 'PC-B task must be preserved');
    // Verify git-orphan-sync last_sync_commit was NOT polluted
    assert.strictEqual(storeBCheck.getLastSyncCommit(), '', 'Online sync must not overwrite last_sync_commit');
    assert.strictEqual(storeBCheck.getLastOnlineSync().revision, 3);
    storeBCheck.close();

    // Verify history rolling backup created in local-folder
    const projIdMulti = deriveProjectId(pcA).projectId;
    const historyDir = path.join(cloudFolder, 'projects', projIdMulti, 'history');
    assert.ok(fs.existsSync(path.join(historyDir, 'rev-1.zip')), 'history/rev-1.zip must be archived');
    assert.ok(fs.existsSync(path.join(historyDir, 'rev-2.zip')), 'history/rev-2.zip must be archived');

    // Verify SHA-256 tamper detection on pull
    const snapshotRemotePath = path.join(cloudFolder, 'projects', projIdMulti, 'memory-snapshot.json');
    const origSnapBuf = fs.readFileSync(snapshotRemotePath);
    fs.writeFileSync(snapshotRemotePath, Buffer.from(origSnapBuf.toString('utf-8') + ' ', 'utf-8'));
    await assert.rejects(
      () => pullCloudSync(pcA),
      (err) => err && err.code === 'CHECKSUM_MISMATCH',
      'Corrupt remote file must trigger CHECKSUM_MISMATCH'
    );
    fs.writeFileSync(snapshotRemotePath, origSnapBuf);

    // ------------------------------------------------------------------
    // 4. github-vault E2E via local HTTP mock server
    // ------------------------------------------------------------------
    console.log('[4] Testing github-vault (public block, auto private creation, atomic commit, 422 retry)');
    const ghProjA = makeTempDir('acm-gh-a-');
    const ghProjB = makeTempDir('acm-gh-b-');
    tempRoots.push(ghProjA, ghProjB);
    setupSqliteProject(ghProjA);
    setupSqliteProject(ghProjB);

    // 4a. Public Repo must be blocked
    mockGh.seedRepo('vaultowner/public-leak-repo', { isPrivate: false });
    await assert.rejects(
      () =>
        setupCloudSync(ghProjA, {
          provider: 'github-vault',
          repo: 'vaultowner/public-leak-repo',
          token: 'tok_test',
          apiBaseUrl: mockApiBase,
          saveToken: false,
        }),
      (err) => err && err.code === 'REPO_PUBLIC_FORBIDDEN',
      'Public GitHub repo must be rejected'
    );

    // 4b. Missing repo + --no-create-repo must fail with REPO_NOT_FOUND
    await assert.rejects(
      () =>
        setupCloudSync(ghProjA, {
          provider: 'github-vault',
          repo: 'vaultowner/missing-no-create',
          token: 'tok_test',
          createRepo: false,
          apiBaseUrl: mockApiBase,
          saveToken: false,
        }),
      (err) => err && err.code === 'REPO_NOT_FOUND',
      '--no-create-repo must reject when repository is missing'
    );

    // 4c. 403 permission error during auto-create must throw REPO_CREATE_FORBIDDEN
    mockGh.state.forbidCreate = true;
    await assert.rejects(
      () =>
        setupCloudSync(ghProjA, {
          provider: 'github-vault',
          repo: 'vaultowner/forbidden-create',
          token: 'tok_test',
          apiBaseUrl: mockApiBase,
          saveToken: false,
        }),
      (err) => err && err.code === 'REPO_CREATE_FORBIDDEN',
      '403 on repo create must report REPO_CREATE_FORBIDDEN'
    );
    mockGh.state.forbidCreate = false;

    // 4d. Dry-run auto-create preview should not actually create repo
    const drySetup = await setupCloudSync(ghProjA, {
      provider: 'github-vault',
      repo: 'vaultowner/acm-memory-vault',
      token: 'tok_test',
      dryRun: true,
      apiBaseUrl: mockApiBase,
      saveToken: false,
    });
    assert.strictEqual(drySetup.wouldCreateRepo, true);
    assert.strictEqual(mockGh.state.repos.has('vaultowner/acm-memory-vault'), false);

    // 4e. Default auto-create empty private repo & bootstrap single atomic commit on push
    mockGh.state.emptyOnCreate = true;
    const ghSetupRes = await setupCloudSync(ghProjA, {
      provider: 'github-vault',
      token: 'tok_test',
      projectId: 'shared-gh-proj',
      apiBaseUrl: mockApiBase,
    });
    mockGh.state.emptyOnCreate = false;
    assert.strictEqual(ghSetupRes.repo, 'vaultowner/acm-memory-vault');
    assert.strictEqual(ghSetupRes.repoCreated, true);
    assert.ok(ghSetupRes.repoUrl.includes('vaultowner/acm-memory-vault'));
    assert.ok(ghSetupRes.notice && ghSetupRes.notice.length > 10);

    const ghStoreA = createMemoryStore(ghProjA);
    ghStoreA.upsertTask({ title: 'GitHub Vault Task 1', status: 'in_progress' });
    ghStoreA.close();

    const commitsBefore = mockGh.state.commitCalls;
    const ghPush1 = await pushCloudSync(ghProjA, { apiBaseUrl: mockApiBase });
    assert.strictEqual(ghPush1.revision, 1);
    assert.strictEqual(mockGh.state.commitCalls - commitsBefore, 1, 'One push must create exactly 1 Git Data commit');

    // 4f. Second machine links to existing private repo, tests 422 non-fast-forward conflict auto-retry
    await setupCloudSync(ghProjB, {
      provider: 'github-vault',
      repo: 'vaultowner/acm-memory-vault',
      token: 'tok_test',
      projectId: 'shared-gh-proj',
      apiBaseUrl: mockApiBase,
    });
    const ghPullB = await pullCloudSync(ghProjB, { apiBaseUrl: mockApiBase });
    assert.strictEqual(ghPullB.revision, 1);

    const ghStoreB = createMemoryStore(ghProjB);
    ghStoreB.upsertTask({ title: 'GitHub Vault Task 2', status: 'todo' });
    ghStoreB.close();

    // Inject 422 conflict on next PATCH ref
    mockGh.state.injectConflictOnceForRepo = 'vaultowner/acm-memory-vault';
    const ghPushB = await pushCloudSync(ghProjB, { apiBaseUrl: mockApiBase });
    assert.strictEqual(ghPushB.retries, 1, '422 conflict should automatically retry and succeed');
    assert.strictEqual(ghPushB.revision, 2);

    const listed = await listCloudProjects(ghProjB, { apiBaseUrl: mockApiBase });
    assert.strictEqual(listed.count, 1);
    assert.strictEqual(listed.projects[0].projectId, 'shared-gh-proj');

    const statusB = await getCloudStatus(ghProjB, { apiBaseUrl: mockApiBase });
    assert.strictEqual(statusB.syncState, 'in-sync');
    assert.strictEqual(statusB.remoteRevision, 2);

    // ------------------------------------------------------------------
    // 5. Custom Config Whitelist, Denylist, ACM Built-in Exclusion & Git Root Rule Protection
    // ------------------------------------------------------------------
    console.log('[5] Testing optional custom config security boundaries & Git-tracked root rule protection');
    const customVault = makeTempDir('acm-custom-vault-');
    const customSrc = makeTempDir('acm-custom-src-');
    const customDst = makeTempDir('acm-custom-dst-');
    tempRoots.push(customVault, customSrc, customDst);

    initGitRepo(customSrc, 'https://github.com/team/custom-proj.git');
    initGitRepo(customDst, 'https://github.com/team/custom-proj.git');
    setupSqliteProject(customSrc);
    setupSqliteProject(customDst);

    // Populate source with built-in ACM file, custom rule, .env secret, .key secret, and Git-tracked AGENTS.md
    fs.mkdirSync(path.join(customSrc, '.agents', 'rules'), { recursive: true });
    fs.writeFileSync(
      path.join(customSrc, '.agents', 'rules', 'acm-task-memory-adr.md'),
      'SOURCE_BUILTIN_SHOULD_NOT_OVERWRITE',
      'utf-8'
    );
    fs.writeFileSync(
      path.join(customSrc, '.agents', 'rules', 'team-style.md'),
      '# Custom Style\nUse tabs=2\nTOKEN=ghp_1234567890abcdefghij123456\n',
      'utf-8'
    );
    fs.writeFileSync(path.join(customSrc, '.agents', 'rules', '.env'), 'SECRET=1234\n', 'utf-8');
    fs.writeFileSync(path.join(customSrc, '.agents', 'rules', 'private.key'), 'KEYDATA\n', 'utf-8');

    fs.writeFileSync(
      path.join(customSrc, 'AGENTS.md'),
      '<!-- ACM_GOVERNANCE_START -->\n# Rules\n<!-- ACM_GOVERNANCE_END -->\n\n# Project Execution Rules\n- Always run lint.\n',
      'utf-8'
    );
    runGit(customSrc, ['add', 'AGENTS.md']);
    runGit(customSrc, ['commit', '-m', 'init agents']);

    // Destination has its own built-in file and Git-tracked AGENTS.md with empty placeholder section
    fs.mkdirSync(path.join(customDst, '.agents', 'rules'), { recursive: true });
    fs.writeFileSync(
      path.join(customDst, '.agents', 'rules', 'acm-task-memory-adr.md'),
      'DEST_BUILTIN_PRESERVED',
      'utf-8'
    );
    fs.writeFileSync(
      path.join(customDst, 'AGENTS.md'),
      '<!-- ACM_GOVERNANCE_START -->\n# Rules\n<!-- ACM_GOVERNANCE_END -->\n\n# Project Execution Rules\n<!-- Add rules below -->\n',
      'utf-8'
    );
    runGit(customDst, ['add', 'AGENTS.md']);
    runGit(customDst, ['commit', '-m', 'init agents dst']);

    await setupCloudSync(customSrc, {
      provider: 'local-folder',
      folderPath: customVault,
      includeCustomConfig: true,
    });
    await setupCloudSync(customDst, {
      provider: 'local-folder',
      folderPath: customVault,
      includeCustomConfig: true,
    });

    const pushCustomRes = await pushCloudSync(customSrc);
    assert.ok(pushCustomRes.customConfigReport.includedFiles.includes('.agents/rules/team-style.md'));
    assert.ok(
      !pushCustomRes.customConfigReport.includedFiles.includes('.agents/rules/acm-task-memory-adr.md'),
      'ACM built-in IDE files must be excluded'
    );
    assert.ok(
      !pushCustomRes.customConfigReport.includedFiles.includes('.agents/rules/.env'),
      '.env must be blocked by denylist'
    );
    assert.ok(
      !pushCustomRes.customConfigReport.includedFiles.includes('.agents/rules/private.key'),
      '.key must be blocked by denylist'
    );

    const pullCustomRes = await pullCloudSync(customDst);
    assert.ok(fs.existsSync(path.join(customDst, '.agents', 'rules', 'team-style.md')));
    const pulledStyle = fs.readFileSync(path.join(customDst, '.agents', 'rules', 'team-style.md'), 'utf-8');
    assert.ok(pulledStyle.includes('[REDACTED:GITHUB_TOKEN]'), 'Custom rule files must be scrubbed');
    assert.ok(!fs.existsSync(path.join(customDst, '.agents', 'rules', '.env')));
    assert.strictEqual(
      fs.readFileSync(path.join(customDst, '.agents', 'rules', 'acm-task-memory-adr.md'), 'utf-8'),
      'DEST_BUILTIN_PRESERVED',
      'Destination built-in ACM file must remain untouched'
    );
    assert.ok(pullCustomRes.customConfigMergedRootRules.includes('AGENTS.md'), 'Placeholder section in Git-tracked AGENTS.md should merge safely');
    assert.ok(
      fs.readFileSync(path.join(customDst, 'AGENTS.md'), 'utf-8').includes('- Always run lint.'),
      'Merged custom execution rule should appear in AGENTS.md'
    );

    // Now test Git-tracked conflict protection when destination already has distinct custom rules
    fs.writeFileSync(
      path.join(customDst, 'AGENTS.md'),
      '<!-- ACM_GOVERNANCE_START -->\n# Rules\n<!-- ACM_GOVERNANCE_END -->\n\n# Project Execution Rules\n- Local-only override.\n',
      'utf-8'
    );
    const pullConflictRes = await pullCloudSync(customDst);
    assert.strictEqual(pullConflictRes.skippedRootRules.length, 1, 'Conflicting Git-tracked AGENTS.md must not be clobbered');
    assert.ok(
      fs.readFileSync(path.join(customDst, 'AGENTS.md'), 'utf-8').includes('- Local-only override.')
    );

    // ------------------------------------------------------------------
    // 6. Markdown mode & SQLite <-> Markdown Cross-Mode Pull
    // ------------------------------------------------------------------
    console.log('[6] Testing Markdown mode & cross-mode SQLite <-> Markdown sync');
    const mdVault = makeTempDir('acm-md-vault-');
    const mdProj = makeTempDir('acm-md-proj-');
    const sqlProj = makeTempDir('acm-sql-proj-');
    tempRoots.push(mdVault, mdProj, sqlProj);

    setupMarkdownProject(mdProj);
    setupSqliteProject(sqlProj);

    const sharedProjId = 'cross-mode-proj';
    await setupCloudSync(mdProj, { provider: 'local-folder', folderPath: mdVault, projectId: sharedProjId });
    await setupCloudSync(sqlProj, { provider: 'local-folder', folderPath: mdVault, projectId: sharedProjId });

    const mdStore = createMemoryStore(mdProj);
    const mdTask = mdStore.upsertTask({ title: 'Markdown originated task', status: 'in_progress' });
    mdStore.close();

    await pushCloudSync(mdProj);
    await pullCloudSync(sqlProj);

    // Verify SQLite machine kept storage.provider = 'sqlite' and received task
    assert.strictEqual(loadConfig(sqlProj).storage.provider, 'sqlite');
    const sqlStore = createMemoryStore(sqlProj);
    const pulledTaskInSql = sqlStore.getTask(mdTask.code);
    assert.ok(pulledTaskInSql && pulledTaskInSql.title === 'Markdown originated task');
    sqlStore.close();

    // Update task in SQLite and pull back into Markdown without duplication
    const sqlStore2 = createMemoryStore(sqlProj);
    sqlStore2.upsertTask({
      uid: pulledTaskInSql.uid,
      code: pulledTaskInSql.code,
      title: 'Updated in SQLite',
      status: 'ready',
      purpose: 'Cross-mode test',
      results: ['Verified'],
      targets: ['README.md'],
    });
    sqlStore2.close();
    await pushCloudSync(sqlProj);
    await pullCloudSync(mdProj);

    assert.strictEqual(loadConfig(mdProj).storage.provider, 'markdown', 'Markdown machine must keep storage.provider=markdown');
    const mdStore2 = createMemoryStore(mdProj);
    const mdTasksAfter = mdStore2.listTasks({ includeDone: true });
    const matching = mdTasksAfter.filter((t) => t.code === mdTask.code);
    assert.strictEqual(matching.length, 1, 'Cross-mode sync must not duplicate tasks by ULID/code mismatch');
    assert.strictEqual(matching[0].title, 'Updated in SQLite');
    mdStore2.close();

    // ------------------------------------------------------------------
    // 7. CLI (`acm cloud ...`) & MCP (`acm_cloud_sync`) Integration
    // ------------------------------------------------------------------
    console.log('[7] Testing CLI (`acm cloud`) and MCP (`acm_cloud_sync`) integration');
    const cliVault = makeTempDir('acm-cli-vault-');
    const cliDir = makeTempDir('acm-cli-proj-');
    tempRoots.push(cliVault, cliDir);
    setupSqliteProject(cliDir);

    const cliSetup = spawnSync(
      process.execPath,
      [
        BIN_PATH,
        'cloud',
        'setup',
        '--provider=local-folder',
        `--folder=${cliVault}`,
        '--project-id=cli-mcp-proj',
        '--no-custom-config',
        '--non-interactive',
        '--json',
      ],
      { cwd: cliDir, encoding: 'utf-8', shell: false }
    );
    assert.strictEqual(cliSetup.status, 0, `CLI setup failed: ${cliSetup.stderr || cliSetup.stdout}`);
    const cliSetupJson = JSON.parse(cliSetup.stdout);
    assert.strictEqual(cliSetupJson.ok, true);
    assert.strictEqual(cliSetupJson.includeCustomConfig, false);

    const cliPush = spawnSync(
      process.execPath,
      [BIN_PATH, 'cloud', 'push', '--json'],
      { cwd: cliDir, encoding: 'utf-8', shell: false }
    );
    assert.strictEqual(cliPush.status, 0, `CLI push failed: ${cliPush.stderr || cliPush.stdout}`);
    assert.strictEqual(JSON.parse(cliPush.stdout).revision, 1);

    // MCP async acm_cloud_sync test over PassThrough streams
    const inStream = new PassThrough();
    const outStream = new PassThrough();
    const errStream = new PassThrough();
    const mcpResponses = [];
    let outBuf = '';
    outStream.on('data', (chunk) => {
      outBuf += chunk.toString('utf-8');
      const lines = outBuf.split('\n');
      outBuf = lines.pop();
      for (const l of lines) {
        if (l.trim()) mcpResponses.push(JSON.parse(l));
      }
    });

    const srv = createMcpServer({ rootDir: cliDir, input: inStream, output: outStream, errStream });
    inStream.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'acm_cloud_sync', arguments: { action: 'status' } } }) + '\n');
    inStream.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'acm_cloud_sync', arguments: { action: 'push' } } }) + '\n');
    inStream.end();
    await srv.done;

    assert.strictEqual(mcpResponses.length, 2, 'Both async MCP cloud responses must flush before server closes');
    const mcpStatusPayload = JSON.parse(mcpResponses[0].result.content[0].text);
    const mcpPushPayload = JSON.parse(mcpResponses[1].result.content[0].text);
    assert.strictEqual(mcpStatusPayload.syncState, 'in-sync');
    assert.strictEqual(mcpPushPayload.revision, 2);

    const unlinkRes = unlinkCloudSync(cliDir);
    assert.strictEqual(unlinkRes.ok, true);
    assert.strictEqual(loadConfig(cliDir).online.provider, null);

    // ------------------------------------------------------------------
    // 5. Task parentUid & groupName LWW merge & cross-mode alignment
    // ------------------------------------------------------------------
    const { mergeSnapshots } = require('../scripts/acm/cloud/merge-engine.cjs');
    const localCrossSnap = {
      schemaVersion: 'markdown',
      tasks: [
        {
          uid: 'TSK-PAR111',
          code: 'TSK-PAR111',
          title: 'Parent',
          status: 'in_progress',
          groupName: 'GrpA',
          parentUid: null,
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
        {
          uid: 'TSK-SUB111',
          code: 'TSK-SUB111',
          title: 'Child',
          status: 'todo',
          groupName: 'GrpA',
          parentUid: 'TSK-PAR111',
          parentCode: 'TSK-PAR111',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      patterns: [],
      adrs: [],
    };
    const remoteSqlSnap = {
      schemaVersion: '3',
      tasks: [
        {
          uid: '01ULIDPAR11111111111111111',
          code: 'TSK-PAR111',
          title: 'Parent',
          status: 'in_progress',
          groupName: 'GrpA',
          parentUid: null,
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
        {
          uid: '01ULIDSUB11111111111111111',
          code: 'TSK-SUB111',
          title: 'Child',
          status: 'in_progress',
          groupName: 'GrpB',
          parentUid: '01ULIDPAR11111111111111111',
          updatedAt: '2026-12-02T00:00:00.000Z',
        },
      ],
      patterns: [],
      adrs: [],
    };
    const mergedHier = mergeSnapshots(localCrossSnap, remoteSqlSnap, {
      storageProvider: 'markdown',
    });
    const mergedSub = mergedHier.tasks.find((t) => t.code === 'TSK-SUB111');
    assert.ok(mergedSub);
    assert.strictEqual(mergedSub.groupName, 'GrpB');
    assert.strictEqual(mergedSub.parentUid, '01ULIDPAR11111111111111111');

    // [Language] Pulling a different shared language re-syncs meta.json and canonical rule blocks,
    // keeps user-modified blocks, and preserves machine-local mirror settings
    {
      const langVault = makeTempDir('acm-cloud-lang-vault-');
      const langA = makeTempDir('acm-cloud-lang-a-');
      const langB = makeTempDir('acm-cloud-lang-b-');
      tempRoots.push(langVault, langA, langB);
      initGitRepo(langA, 'git@github.com:Team/LangSync.git');
      initGitRepo(langB, 'git@github.com:Team/LangSync.git');
      const initEnv = { env: { ACM_LANG: null } };
      assert.strictEqual(
        (await runAcmInProcess(['init', '--non-interactive', '--storage=sqlite', '--lang=ko'], langA, initEnv)).status,
        0
      );
      assert.strictEqual(
        (await runAcmInProcess(['init', '--non-interactive', '--storage=sqlite', '--lang=en'], langB, initEnv)).status,
        0
      );
      saveConfig(langB, { ...loadConfig(langB), mirror: { enabled: true, autoScrub: false, maxHistory: 7, dir: null } });
      const customClaude = '# Team notes\n';
      fs.writeFileSync(path.join(langB, 'CLAUDE.md'), customClaude, 'utf-8');

      await setupCloudSync(langA, { provider: 'local-folder', folderPath: langVault, includeCustomConfig: false });
      await setupCloudSync(langB, { provider: 'local-folder', folderPath: langVault, includeCustomConfig: false });
      await pushCloudSync(langA);
      const langPull = await pullCloudSync(langB);

      assert.strictEqual(langPull.languageChanged, true, 'pull should report the shared language change');
      assert.strictEqual(langPull.language, 'ko');
      const cfgLangB = loadConfig(langB);
      assert.strictEqual(cfgLangB.language, 'ko', 'remote shared language should be applied');
      assert.strictEqual(cfgLangB.mirror.maxHistory, 7, 'machine-local mirror settings must survive a pull');
      const metaLangB = JSON.parse(fs.readFileSync(path.join(langB, '.agents', 'acm', 'meta.json'), 'utf-8'));
      assert.strictEqual(metaLangB.language, 'ko', 'meta.json language must follow the pulled config');
      assert.ok(
        fs.readFileSync(path.join(langB, 'AGENTS.md'), 'utf-8').includes('열람 규칙'),
        'canonical AGENTS.md pointer should be re-synced to the pulled language'
      );
      assert.ok(
        fs.readFileSync(path.join(langB, '.agents', 'acm', 'ACM_GOVERNANCE.md'), 'utf-8').includes('[활성화 가드]'),
        'canonical governance block should be re-synced to the pulled language'
      );
      assert.strictEqual(
        fs.readFileSync(path.join(langB, 'CLAUDE.md'), 'utf-8'),
        customClaude,
        'a rule file without an ACM block must never be touched by a pull'
      );
      assert.ok(langPull.rulesSync && langPull.rulesSync.updated.includes('AGENTS.md'));
    }

    console.log('[PASS] All cloud-sync test assertions passed.');
  } finally {
    await mockGh.close();
    if (origAcmHome === undefined) delete process.env.ACM_HOME;
    else process.env.ACM_HOME = origAcmHome;
    if (origGhToken === undefined) delete process.env.ACM_GITHUB_TOKEN;
    else process.env.ACM_GITHUB_TOKEN = origGhToken;
    if (origSkipGhCli === undefined) delete process.env.ACM_SKIP_GH_CLI;
    else process.env.ACM_SKIP_GH_CLI = origSkipGhCli;

    for (const dir of tempRoots) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (_) {}
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
