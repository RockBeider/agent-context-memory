#!/usr/bin/env node
/**
 * tests/cloud-sync.test.cjs
 *
 * 온라인 멀티환경 동기화(acm cloud: github-vault + local-folder + google-drive) 통합 테스트 스위트.
 * - Project Identity (Git SSH/HTTPS 정규화, 비-Git)
 * - Credentials 격리 (ACM_HOME, config.json 토큰 스트립)
 * - local-folder 멀티 PC (진행 중 태스크 포함, Optimistic Lock 자동 선병합, history 롤링, 체크섬 변조 감지, 사전 백업)
 * - github-vault 로컬 HTTP Mock API (Public 차단, 자동 Private 생성, --no-create-repo, 403, 빈 저장소, 단일 원자적 커밋, 422 충돌 재시도)
 * - 커스텀 설정 화이트리스트/Denylist/Git 추적 루트 규칙 보호
 * - Markdown 모드 및 SQLite <-> Markdown 교차 동기화
 * - git-orphan-sync last_sync_commit 비충돌 검증
 * - CLI (acm cloud) 및 MCP (acm_cloud_sync) 통합 검증
 * - google-drive fetchImpl 모의 (OAuth PKCE setup, push/pull, 충돌, 토큰 갱신, invalid_grant, 백오프, 정리) 및 Zip 폭탄 방어
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawnSync, spawn } = require('child_process');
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
  diffCloudSync,
  listCloudBranches,
  createCloudBranch,
  switchCloudBranch,
  resetCloudBranch,
  deleteCloudBranch,
  isProjectProfileBranch,
  generateProfileBranchName,
} = require('../scripts/acm/cloud/cloud-sync.cjs');
const { createMcpServer, sanitizeCloudViewerResult } = require('../scripts/acm/mcp-server.cjs');
const { LocalFolderProvider } = require('../scripts/acm/cloud/providers/local-folder.cjs');

// mock HTTP 서버가 같은 프로세스에서 동작하므로 CLI는 이벤트 루프를 막지 않는 비동기 spawn으로 실행한다.
function spawnCliAsync(args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN_PATH, ...args], { cwd, env: { ...process.env }, shell: false });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString('utf-8')));
    child.stderr.on('data', (d) => (stderr += d.toString('utf-8')));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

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

    if (method === 'GET' && subPath === '/branches') {
      const page = Number(urlObj.searchParams.get('page') || '1');
      if (page > 1) return sendJson(res, 200, []);
      return sendJson(
        res,
        200,
        Array.from(repoObj.refs.entries()).map(([name, sha]) => ({ name, commit: { sha }, protected: false }))
      );
    }

    if (method === 'GET' && contentsMatch) {
      const filePath = contentsMatch[1];
      const branch = urlObj.searchParams.get('ref') || repoObj.default_branch;
      const headSha = repoObj.refs.get(branch);
      const commit = headSha && repoObj.commits.get(headSha);
      const entries = commit ? repoObj.trees.get(commit.tree.sha) || [] : [];
      const entry = entries.find((e) => e.path === filePath && e.type === 'blob');
      if (!entry) return sendJson(res, 404, { message: 'Not Found' });
      const blob = repoObj.blobs.get(entry.sha);
      const content =
        blob.encoding === 'base64' ? blob.content : Buffer.from(blob.content, 'utf-8').toString('base64');
      return sendJson(res, 200, { path: filePath, sha: entry.sha, encoding: 'base64', content });
    }

    const deleteRefMatch = subPath.match(/^\/git\/refs\/heads\/(.+)$/);
    if (method === 'DELETE' && deleteRefMatch) {
      const branch = decodeURIComponent(deleteRefMatch[1]);
      if (!repoObj.refs.has(branch)) return sendJson(res, 422, { message: 'Reference does not exist' });
      repoObj.refs.delete(branch);
      res.writeHead(204);
      return res.end();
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

// ----------------------------------------------------------------------
// Google Drive (appDataFolder) mock: OAuth token endpoint + Drive v3 API via fetchImpl
// ----------------------------------------------------------------------
const GDRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function httpGetStatus(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      })
      .on('error', reject);
  });
}

function createMockGoogleDrive() {
  const state = {
    files: new Map(),
    seq: 0,
    clock: 0,
    account: 'owner@example.com',
    validAccessTokens: new Set(),
    refreshTokens: new Set(),
    issuedCodes: new Map(),
    tokenCalls: { authorization_code: 0, refresh_token: 0 },
    invalidGrant: false,
    revokeCalls: 0,
    revokeFail: false,
    failQueue: [],
    onBlobCreated: null,
    resumableSessions: new Map(),
    lastAuthUrl: null,
    forgedStateRejected: false,
  };

  const nextIso = () => new Date(Date.UTC(2026, 0, 1) + state.clock++ * 1000).toISOString();
  const json = (status, obj, headers = {}) =>
    new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...headers } });
  const apiError = (status, reason, message = 'mock error') =>
    json(status, { error: { code: status, message, errors: [{ reason, message }] } });
  const toBuf = (body) => {
    if (!body) return Buffer.alloc(0);
    if (Buffer.isBuffer(body)) return body;
    if (body instanceof Uint8Array) return Buffer.from(body);
    return Buffer.from(String(body), 'utf-8');
  };
  const metaOf = (f) => ({
    id: f.id,
    name: f.name,
    version: String(f.version),
    createdTime: f.createdTime,
    modifiedTime: f.modifiedTime,
    size: String(f.content.length),
    appProperties: { ...f.appProperties },
  });
  const unescapeQ = (s) => s.replace(/\\(.)/g, '$1');

  function matchQuery(f, q) {
    if (f.trashed) return false;
    const apRe = /appProperties has \{ key='((?:[^'\\]|\\.)*)' and value='((?:[^'\\]|\\.)*)' \}/g;
    let m;
    while ((m = apRe.exec(q))) {
      if ((f.appProperties || {})[unescapeQ(m[1])] !== unescapeQ(m[2])) return false;
    }
    const nm = /(?:^| )name = '((?:[^'\\]|\\.)*)'/.exec(q);
    if (nm && f.name !== unescapeQ(nm[1])) return false;
    return true;
  }

  function createFile(metadata, content) {
    assert.ok(Array.isArray(metadata.parents) && metadata.parents.includes('appDataFolder'), 'uploads must target appDataFolder');
    const now = nextIso();
    const f = {
      id: `f${++state.seq}`,
      name: metadata.name,
      appProperties: metadata.appProperties || {},
      content,
      version: 1,
      createdTime: now,
      modifiedTime: now,
      trashed: false,
    };
    state.files.set(f.id, f);
    if (f.appProperties.acmKind === 'blob' && typeof state.onBlobCreated === 'function') {
      state.onBlobCreated(f);
    }
    return f;
  }

  function parseMultipart(contentType, buf) {
    const boundary = /boundary=([^;]+)/.exec(contentType)[1];
    const parts = buf.toString('latin1').split(`--${boundary}`).slice(1, -1);
    const bodies = parts.map((p) => {
      const idx = p.indexOf('\r\n\r\n');
      return Buffer.from(p.slice(idx + 4).replace(/\r\n$/, ''), 'latin1');
    });
    return { metadata: JSON.parse(bodies[0].toString('utf-8')), content: bodies[1] };
  }

  function bumpHead(projectId) {
    for (const f of state.files.values()) {
      if (f.name === `projects/${projectId}/head.json`) {
        f.version += 1;
        f.modifiedTime = nextIso();
      }
    }
  }

  async function fetchImpl(url, init = {}) {
    const u = new URL(url);
    const method = String(init.method || 'GET').toUpperCase();
    const headers = init.headers || {};

    if (u.host === 'oauth2.googleapis.com' && u.pathname === '/revoke') {
      // 실제 Google과 같이 refresh token 철회는 해당 사용자·Client 승인 전체를 무효화한다.
      state.revokeCalls += 1;
      if (state.revokeFail) return json(503, { error: 'backend_error', error_description: 'mock outage' });
      const token = new URLSearchParams(String(init.body || '')).get('token');
      if (!state.refreshTokens.has(token)) return json(400, { error: 'invalid_token', error_description: 'Token expired or revoked' });
      state.refreshTokens.clear();
      state.validAccessTokens.clear();
      return json(200, {});
    }

    if (u.host === 'oauth2.googleapis.com' && u.pathname === '/token') {
      const params = new URLSearchParams(String(init.body || ''));
      const grant = params.get('grant_type');
      state.tokenCalls[grant] = (state.tokenCalls[grant] || 0) + 1;
      if (grant === 'authorization_code') {
        const rec = state.issuedCodes.get(params.get('code'));
        if (!rec) return json(400, { error: 'invalid_grant' });
        const challenge = b64url(crypto.createHash('sha256').update(params.get('code_verifier') || '').digest());
        if (
          challenge !== rec.challenge ||
          params.get('redirect_uri') !== rec.redirectUri ||
          params.get('client_id') !== rec.clientId
        ) {
          return json(400, { error: 'invalid_grant', error_description: 'PKCE/redirect/client mismatch' });
        }
        state.issuedCodes.delete(params.get('code'));
        state.lastClientSecret = params.get('client_secret');
        const n = ++state.seq;
        state.validAccessTokens.add(`at-${n}`);
        state.refreshTokens.add(`rt-${n}`);
        return json(200, { access_token: `at-${n}`, refresh_token: `rt-${n}`, expires_in: 3599, scope: GDRIVE_SCOPE, token_type: 'Bearer' });
      }
      if (grant === 'refresh_token') {
        if (state.invalidGrant || !state.refreshTokens.has(params.get('refresh_token'))) {
          return json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
        }
        const n = ++state.seq;
        state.validAccessTokens.add(`at-${n}`);
        return json(200, { access_token: `at-${n}`, expires_in: 3599, scope: GDRIVE_SCOPE, token_type: 'Bearer' });
      }
      return json(400, { error: 'unsupported_grant_type' });
    }

    if (u.host !== 'www.googleapis.com') return json(404, {});
    const bearer = String(headers.Authorization || headers.authorization || '').replace(/^Bearer /, '');
    if (!state.validAccessTokens.has(bearer)) return apiError(401, 'authError', 'Invalid Credentials');
    if (state.failQueue.length > 0) {
      const f = state.failQueue.shift();
      return apiError(f.status, f.reason, 'injected failure');
    }

    const p = u.pathname;
    if (method === 'GET' && p === '/drive/v3/about') {
      return json(200, { user: { emailAddress: state.account, displayName: 'Owner' } });
    }
    if (method === 'GET' && p === '/drive/v3/files') {
      assert.strictEqual(u.searchParams.get('spaces'), 'appDataFolder');
      const q = u.searchParams.get('q') || '';
      const all = Array.from(state.files.values()).filter((f) => matchQuery(f, q));
      const pageSize = Math.min(Number(u.searchParams.get('pageSize')) || 100, 2);
      const start = Number(u.searchParams.get('pageToken') || 0);
      const page = all.slice(start, start + pageSize);
      const body = { files: page.map(metaOf) };
      if (start + pageSize < all.length) body.nextPageToken = String(start + pageSize);
      return json(200, body);
    }
    const fileMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(p);
    if (fileMatch) {
      const f = state.files.get(decodeURIComponent(fileMatch[1]));
      if (!f) return apiError(404, 'notFound', 'File not found');
      if (method === 'DELETE') {
        state.files.delete(f.id);
        return new Response(null, { status: 204 });
      }
      if (method === 'GET') {
        if (u.searchParams.get('alt') === 'media') return new Response(f.content, { status: 200 });
        return json(200, metaOf(f));
      }
    }
    if (p === '/upload/drive/v3/files' && method === 'POST') {
      const type = u.searchParams.get('uploadType');
      const ct = String(headers['Content-Type'] || headers['content-type'] || '');
      if (type === 'multipart') {
        const { metadata, content } = parseMultipart(ct, toBuf(init.body));
        return json(200, metaOf(createFile(metadata, content)));
      }
      if (type === 'resumable') {
        const sid = `s${++state.seq}`;
        state.resumableSessions.set(sid, JSON.parse(toBuf(init.body).toString('utf-8')));
        return json(200, {}, { location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${sid}` });
      }
    }
    if (p === '/upload/drive/v3/files' && method === 'PUT') {
      const sid = u.searchParams.get('upload_id');
      const metadata = state.resumableSessions.get(sid);
      if (!metadata) return apiError(404, 'notFound', 'Upload session not found');
      state.resumableSessions.delete(sid);
      return json(200, metaOf(createFile(metadata, toBuf(init.body))));
    }
    const upd = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(p);
    if (upd && method === 'PATCH') {
      const f = state.files.get(decodeURIComponent(upd[1]));
      if (!f) return apiError(404, 'notFound', 'File not found');
      f.content = toBuf(init.body);
      f.version += 1;
      f.modifiedTime = nextIso();
      return json(200, metaOf(f));
    }
    return apiError(400, 'badRequest', `Unhandled mock route ${method} ${p}`);
  }

  // 브라우저 대역: 위조 state 콜백이 거부되는지 확인한 뒤 정상 콜백을 보낸다.
  async function openBrowser(authUrl) {
    const au = new URL(authUrl);
    state.lastAuthUrl = au;
    const code = `code-${++state.seq}`;
    state.issuedCodes.set(code, {
      challenge: au.searchParams.get('code_challenge'),
      redirectUri: au.searchParams.get('redirect_uri'),
      clientId: au.searchParams.get('client_id'),
    });
    const redirect = au.searchParams.get('redirect_uri');
    const forged = await httpGetStatus(`${redirect}/?code=${code}&state=forged-state`);
    state.forgedStateRejected = forged === 400;
    const ok = await httpGetStatus(`${redirect}/?code=${code}&state=${encodeURIComponent(au.searchParams.get('state'))}`);
    assert.strictEqual(ok, 200, 'valid OAuth callback must succeed');
  }

  const listByKind = (projectId, kind) =>
    Array.from(state.files.values()).filter(
      (f) => f.appProperties.acmProjectId === projectId && f.appProperties.acmKind === kind
    );

  return { state, fetchImpl, openBrowser, bumpHead, listByKind };
}

async function checkProfiles(root, opts = {}) {
  const cloud = require('../scripts/acm/cloud/cloud-sync.cjs');
  const list = () => cloud.listCloudProfiles(root, opts);
  const status = () => cloud.getCloudStatus(root, opts);
  const initial = await status();
  const foreign = initial.provider === 'github-vault' ? null : {
    ...opts, projectId: 'separate-project', folderPath: initial.folderPath,
  };
  if (foreign) await cloud.pushCloudSync(root, foreign);
  assert.strictEqual((await list()).currentId, 'default');
  const primary = { ...opts, profileId: 'default' };
  await assert.rejects(cloud.deleteCloudProfile(root, primary), { code: 'PROFILE_PROTECTED' });
  await assert.rejects(cloud.createCloudProfile(root, primary), { code: 'PROFILE_AUTO_ID' });
  const empty = await cloud.createCloudProfile(root, { ...opts, displayName: '빈 프로필' });
  const other = { ...opts, profileId: empty.profile.id };
  assert.match(other.profileId, /^[A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]{5}$/);
  assert.ok((await cloud.switchCloudProfile(root, other)).localKept);
  assert.strictEqual((await status()).localRevision, 0);
  assert.strictEqual((await cloud.pushCloudSync(root, opts)).revision, 1);
  assert.strictEqual((await status()).localRevision, 1);
  await assert.rejects(cloud.deleteCloudProfile(root, other), { code: 'PROFILE_PROTECTED' });
  const clone = await cloud.cloneCloudProfile(root, { ...other, displayName: '복제본' });
  const copy = { ...opts, profileId: clone.profile.id };
  const local = createMemoryStore(root);
  const added = local.upsertTask({ title: '복제 후 원본에서만 추가', status: 'in_progress' });
  local.close();
  function hasAddedTask() {
    const memory = createMemoryStore(root);
    try { return memory.listTasks({ includeDone: true }).some(t => t.title === added.title); }
    finally { memory.close(); }
  }
  await cloud.renameCloudProfile(root, { ...copy, displayName: '개인용' });
  assert.strictEqual((await list()).profiles.find(p => p.id === copy.profileId).displayName, '개인용');
  assert.strictEqual((await cloud.pushCloudSync(root, { ...opts, maxHistory: 1 })).revision, 2);
  assert.strictEqual((await list()).profiles.find(p => p.id === copy.profileId).revision, 1);
  // 데이터 적용이 끝나고 선택 정보를 기록하는 시점에 한 번만 실패시킨다.
  const write = fs.writeFileSync;
  fs.writeFileSync = function (file, data, ...rest) {
    if (file === path.join(root, '.agents/acm/config.json')) {
      const { online } = JSON.parse(data);
      if (online.profileId === copy.profileId || (clone.profile.branch && online.githubVault.branch === clone.profile.branch)) {
        fs.writeFileSync = write;
        throw new Error('전환 저장 실패 주입');
      }
    }
    return write(file, data, ...rest);
  };
  try {
    await assert.rejects(cloud.switchCloudProfile(root, copy), e =>
      e.message === '전환 저장 실패 주입' && fs.existsSync(path.join(root, e.backupPath)));
  } finally { fs.writeFileSync = write; }
  assert.strictEqual((await list()).currentId, other.profileId);
  assert.strictEqual((await status()).localRevision, 2);
  assert.ok(hasAddedTask());
  const switched = await cloud.switchCloudProfile(root, copy);
  assert.ok(!hasAddedTask());
  const history = createMemoryStore(root);
  try {
    if (history.getSyncHistory) {
      const [copied, original] = history.getSyncHistory(2);
      assert.ok(copied.target && original.target && copied.target !== original.target);
      const logs = history.getSyncHistory(10, original.target);
      assert.deepStrictEqual(logs.map(row => row.direction), ['push', 'push']);
    }
  } finally { history.close(); }
  assert.ok(switched.replaced && fs.existsSync(path.join(root, switched.backupPath)));
  assert.strictEqual((await status()).localRevision, 1);
  await cloud.resetCloudProfile(root, other);
  assert.strictEqual((await list()).profiles.find(p => p.id === other.profileId).revision, 0);
  assert.strictEqual((await status()).remoteRevision, 1);
  await cloud.switchCloudProfile(root, other);
  assert.strictEqual((await status()).localRevision, 0);
  await cloud.switchCloudProfile(root, primary);
  assert.strictEqual((await status()).remoteRevision, initial.remoteRevision);
  await cloud.deleteCloudProfile(root, copy);
  await cloud.deleteCloudProfile(root, other);
  await assert.rejects(cloud.switchCloudProfile(root, other), { code: 'PROFILE_NOT_FOUND' });
  if (foreign) {
    await assert.rejects(cloud.pushCloudSync(root, other), { code: 'PROFILE_NOT_FOUND' });
    assert.strictEqual((await cloud.getCloudStatus(root, foreign)).remoteRevision, 1);
  }
}

async function runGoogleDriveScenarios(tempRoots) {
  const {
    resolveGoogleClient,
    resolveStoredGoogleClient,
  } = require('../scripts/acm/cloud/google-client.cjs');
  const {
    createPkcePair,
    safeEqualString,
    runInstalledAppFlow,
    GoogleTokenManager,
  } = require('../scripts/acm/cloud/google-oauth.cjs');
  const { GoogleDriveProvider } = require('../scripts/acm/cloud/providers/google-drive.cjs');
  const {
    createZipBuffer,
    readZipEntries,
    createTarGzBuffer,
    readTarGzEntries,
  } = require('../scripts/acm/backup-archive.cjs');
  const { restoreCustomConfigEntries } = require('../scripts/acm/cloud/bundle-engine.cjs');
  const { logoutCloudSync } = require('../scripts/acm/cloud/cloud-sync.cjs');

  const origClientId = process.env.ACM_GDRIVE_CLIENT_ID;
  const origClientSecret = process.env.ACM_GDRIVE_CLIENT_SECRET;
  delete process.env.ACM_GDRIVE_CLIENT_ID;
  delete process.env.ACM_GDRIVE_CLIENT_SECRET;

  try {
    // [G1] Client ID 해석 우선순위 및 BYO 안내
    console.log('[G1] google-drive client resolution (explicit > env > bundled, BYO missing)');
    assert.throws(
      () => resolveGoogleClient({ env: {}, bundledClient: null }),
      (err) => err.code === 'GDRIVE_CLIENT_MISSING'
    );
    const bundled = { clientId: 'bundled.apps', clientSecret: 'bundled-secret' };
    assert.strictEqual(resolveGoogleClient({ env: {}, bundledClient: bundled }).source, 'bundled');
    const envRes = resolveGoogleClient({
      env: { ACM_GDRIVE_CLIENT_ID: 'env.apps', ACM_GDRIVE_CLIENT_SECRET: 'env-secret' },
      bundledClient: bundled,
    });
    assert.deepStrictEqual([envRes.clientId, envRes.clientSecret, envRes.source], ['env.apps', 'env-secret', 'env']);
    assert.strictEqual(
      resolveGoogleClient({ clientId: 'cli.apps', env: { ACM_GDRIVE_CLIENT_ID: 'env.apps' }, bundledClient: bundled }).source,
      'explicit'
    );
    const storedRes = resolveStoredGoogleClient(
      { clientId: 'bundled.apps', clientSource: 'bundled' },
      { env: {}, bundledClient: bundled }
    );
    assert.strictEqual(storedRes.clientSecret, 'bundled-secret', 'bundled secret must be re-resolved, not stored');

    // [G1c] 릴리스 보호: ACM_GDRIVE_REQUIRE_CLIENT=1이면 Client 없이 패키징을 거부(생성 파일이 없을 때만 검증)
    console.log('[G1c] generate-google-client refuses to package without a client when required');
    const {
      main: generateGoogleClient,
      TARGET: generatedClientPath,
    } = require('../scripts/generate-google-client.cjs');
    if (!fs.existsSync(generatedClientPath)) {
      assert.strictEqual(generateGoogleClient({ ACM_GDRIVE_REQUIRE_CLIENT: '1' }), 1);
      assert.strictEqual(generateGoogleClient({}), 0, 'BYO-only packaging is allowed outside the release pipeline');
      assert.strictEqual(fs.existsSync(generatedClientPath), false);
    }

    // [G2] PKCE/state 유틸, 타임아웃, 브라우저 실패/--no-browser URL 출력
    console.log('[G2] OAuth PKCE S256, timingSafe state, timeout, browser failure URL output');
    const pkce = createPkcePair();
    assert.strictEqual(pkce.verifier.length, 43);
    assert.strictEqual(pkce.challenge, b64url(crypto.createHash('sha256').update(pkce.verifier).digest()));
    assert.strictEqual(safeEqualString('abc', 'abc'), true);
    assert.strictEqual(safeEqualString('abc', 'abd'), false);
    assert.strictEqual(safeEqualString('abc', 'ab'), false);
    assert.strictEqual(safeEqualString('', ''), false);

    const failLogs = [];
    await assert.rejects(
      runInstalledAppFlow({
        clientId: 'x.apps',
        timeoutMs: 80,
        log: (l) => failLogs.push(l),
        openBrowser: async () => {
          throw new Error('no browser');
        },
      }),
      (err) => err.code === 'AUTH_TIMEOUT'
    );
    const printedUrl = failLogs.find((l) => l.startsWith('https://accounts.google.com/'));
    assert.ok(printedUrl, 'auth URL must be printed when the browser cannot be opened');
    const printed = new URL(printedUrl);
    assert.strictEqual(printed.searchParams.get('scope'), GDRIVE_SCOPE, 'only drive.appdata scope may be requested');
    assert.strictEqual(printed.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(printed.searchParams.get('redirect_uri')));

    let browserCalled = false;
    const noBrowserLogs = [];
    await assert.rejects(
      runInstalledAppFlow({
        clientId: 'x.apps',
        timeoutMs: 50,
        noBrowser: true,
        log: (l) => noBrowserLogs.push(l),
        openBrowser: async () => {
          browserCalled = true;
        },
      }),
      (err) => err.code === 'AUTH_TIMEOUT'
    );
    assert.strictEqual(browserCalled, false, '--no-browser must not launch a browser');
    assert.ok(noBrowserLogs.some((l) => l.startsWith('https://accounts.google.com/')));

    // [G3] setup: 브라우저 OAuth(PKCE) -> credentials.json 저장, config에는 account만, 2번째 PC는 토큰 재사용
    console.log('[G3] google-drive setup OAuth flow, credentials isolation, token reuse');
    const drive = createMockGoogleDrive();
    const gdA = makeTempDir('acm-gd-a-');
    const gdB = makeTempDir('acm-gd-b-');
    tempRoots.push(gdA, gdB);
    initGitRepo(gdA, 'git@github.com:Team/DriveSync.git');
    initGitRepo(gdB, 'https://github.com/team/drivesync.git');
    setupSqliteProject(gdA, { author: 'DrivePC-A', lang: 'en' });
    setupSqliteProject(gdB, { author: 'DrivePC-B', lang: 'en' });

    const gdOpts = { fetchImpl: drive.fetchImpl, retryBaseMs: 0 };
    const setupA = await setupCloudSync(gdA, {
      ...gdOpts,
      provider: 'google-drive',
      clientId: 'test-client.apps.googleusercontent.com',
      clientSecret: 'test-desktop-secret',
      openBrowser: drive.openBrowser,
      includeCustomConfig: false,
    });
    assert.strictEqual(setupA.provider, 'google-drive');
    assert.strictEqual(setupA.account, 'owner@example.com');
    assert.strictEqual(setupA.authReused, false);
    assert.strictEqual(drive.state.forgedStateRejected, true, 'callback with a forged state must be rejected');
    assert.strictEqual(drive.state.tokenCalls.authorization_code, 1);
    assert.strictEqual(drive.state.lastAuthUrl.searchParams.get('access_type'), 'offline');
    assert.strictEqual(drive.state.lastClientSecret, 'test-desktop-secret');

    const gdCreds = getProviderCredentials('google-drive');
    assert.ok(gdCreds && /^rt-\d+$/.test(gdCreds.refreshToken), 'refresh token must be stored in credentials.json');
    assert.strictEqual(gdCreds.clientId, 'test-client.apps.googleusercontent.com');
    assert.strictEqual(gdCreds.clientSource, 'explicit');
    assert.strictEqual(gdCreds.account, 'owner@example.com');
    assert.ok(!('accessToken' in gdCreds), 'access tokens must never be persisted');
    if (process.platform !== 'win32') {
      assert.strictEqual(fs.statSync(getCredentialsPath()).mode & 0o777, 0o600, 'credentials.json must be 0600');
    }
    const cfgA = loadConfig(gdA);
    assert.strictEqual(cfgA.online.provider, 'google-drive');
    assert.strictEqual(cfgA.online.googleDrive.account, 'owner@example.com');
    const cfgARaw = fs.readFileSync(path.join(gdA, '.agents', 'acm', 'config.json'), 'utf-8');
    assert.ok(!cfgARaw.includes(gdCreds.refreshToken), 'refresh token must never be written to config.json');
    assert.ok(!cfgARaw.includes('test-desktop-secret'), 'client secret must never be written to config.json');

    const setupB = await setupCloudSync(gdB, {
      ...gdOpts,
      provider: 'google-drive',
      openBrowser: async () => {
        throw new Error('stored refresh token should have been reused');
      },
    });
    assert.strictEqual(setupB.authReused, true);
    assert.strictEqual(drive.state.tokenCalls.authorization_code, 1, 'second setup must not re-run OAuth');

    // [G4] push/pull/list/status
    console.log('[G4] google-drive push/pull/list/status via appDataFolder head.json + rev files');
    const gStoreA = createMemoryStore(gdA);
    gStoreA.upsertTask({ title: 'Drive task from A', status: 'in_progress', purpose: 'gdrive sync', targets: ['src/a.ts'] });
    gStoreA.upsertPattern({ title: 'Drive pattern', summary: 'appDataFolder head swap', category: 'cloud' });
    gStoreA.close();

    const gPush1 = await pushCloudSync(gdA, gdOpts);
    assert.strictEqual(gPush1.revision, 1);
    const pidGd = gPush1.projectId;
    const heads = drive.listByKind(pidGd, 'head');
    assert.strictEqual(heads.length, 1);
    assert.strictEqual(heads[0].name, `projects/${pidGd}/head.json`);
    const rev1Blobs = drive.listByKind(pidGd, 'blob');
    assert.ok(rev1Blobs.length >= 2 && rev1Blobs.every((f) => /\.rev-1$/.test(f.name)));

    const gPull1 = await pullCloudSync(gdB, gdOpts);
    assert.strictEqual(gPull1.revision, 1);
    assert.ok(gPull1.pulled >= 2);
    const gStoreB = createMemoryStore(gdB);
    assert.ok(gStoreB.listTasks({}).some((tk) => tk.title === 'Drive task from A'));
    gStoreB.upsertTask({ title: 'Drive task from B', status: 'todo', purpose: 'gdrive B', targets: ['src/b.ts'] });
    gStoreB.close();

    const gList = await listCloudProjects(gdA, gdOpts);
    assert.strictEqual(gList.count, 1);
    assert.strictEqual(gList.projects[0].projectId, pidGd);
    const gStatus = await getCloudStatus(gdA, gdOpts);
    assert.strictEqual(gStatus.syncState, 'in-sync');
    assert.strictEqual(gStatus.account, 'owner@example.com');
    // 뷰어 전달용 sanitize: google-drive 상태의 provider/account는 유지하고 자격 증명 키는 제거한다.
    const { cloudViewerPayload } = require('../scripts/acm/cloud/cloud-sync.cjs');
    const safe = cloudViewerPayload({
      refresh_token: 'secret', remoteManifest: { config: 'secret' },
      diff: {
        summary: { recordConflicts: 24 },
        records: { conflicts: Array(24).fill({ title: 'visible', fields: ['secret'] }) },
        files: { changed: [{ hunk: 'secret' }] }, config: ['secret'],
      },
    });
    assert.strictEqual(safe.diff.conflicts.length, 20);
    assert.strictEqual(safe.diff.conflicts[0].title, 'visible');
    assert.ok(!JSON.stringify(safe).includes('secret'));
    const gViewerStatus = sanitizeCloudViewerResult({
      ...gStatus,
      refreshToken: 'rt-leak',
      access_token: 'at-leak',
      nested: { clientSecret: 'cs-leak', token: 'pat-leak', keep: 1 },
    });
    assert.strictEqual(gViewerStatus.provider, 'google-drive');
    assert.strictEqual(gViewerStatus.account, 'owner@example.com');
    assert.deepStrictEqual(gViewerStatus.nested, { keep: 1 });
    const gViewerText = JSON.stringify(gViewerStatus);
    assert.ok(!/rt-leak|at-leak|cs-leak|pat-leak/.test(gViewerText), 'viewer cloud result must not expose credentials');
    assert.ok(!gViewerText.includes(gdCreds.refreshToken), 'stored refresh token must never reach the viewer');

    // [G5] Optimistic Lock: 오래된 ref 쓰기 거부, 업로드 중 head 변경 시 업로드분 폐기, push 자동 재시도
    console.log('[G5] google-drive conflict detection (stale ref, head changed during upload, auto-retry)');
    const directAuth = new GoogleTokenManager({
      clientId: gdCreds.clientId,
      clientSecret: 'test-desktop-secret',
      refreshToken: gdCreds.refreshToken,
      fetchImpl: drive.fetchImpl,
    });
    const sleeps = [];
    const directProvider = new GoogleDriveProvider({
      auth: directAuth,
      fetchImpl: drive.fetchImpl,
      retryBaseMs: 1,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
    });
    const staleRemote = await directProvider.readProject(pidGd);
    assert.ok(/^rev-1@v\d+$/.test(staleRemote.ref));

    const gPushB = await pushCloudSync(gdB, gdOpts);
    assert.strictEqual(gPushB.revision, 2);

    const blobCountBefore = drive.listByKind(pidGd, 'blob').length;
    await assert.rejects(
      directProvider.writeProject(pidGd, staleRemote.filesMap, {
        manifest: { ...staleRemote.manifest, revision: 2 },
        expectedRevision: 1,
        expectedRefSha: staleRemote.ref,
      }),
      (err) => err.code === 'CONFLICT'
    );
    assert.strictEqual(drive.listByKind(pidGd, 'blob').length, blobCountBefore, 'stale write must not upload files');

    const fresh = await directProvider.readProject(pidGd);
    drive.state.onBlobCreated = () => {
      drive.state.onBlobCreated = null;
      drive.bumpHead(pidGd);
    };
    await assert.rejects(
      directProvider.writeProject(pidGd, fresh.filesMap, {
        manifest: { ...fresh.manifest, revision: 3 },
        expectedRevision: 2,
        expectedRefSha: fresh.ref,
      }),
      (err) => err.code === 'CONFLICT'
    );
    assert.strictEqual(
      drive.listByKind(pidGd, 'blob').filter((f) => f.appProperties.acmRev === '3').length,
      0,
      'uploads of a conflicted write must be discarded'
    );

    const gStoreA2 = createMemoryStore(gdA);
    gStoreA2.upsertTask({ title: 'Drive task A2', status: 'todo', purpose: 'after conflict', targets: ['src/a2.ts'] });
    gStoreA2.close();
    drive.state.onBlobCreated = () => {
      drive.state.onBlobCreated = null;
      drive.bumpHead(pidGd);
    };
    const gPushRetry = await pushCloudSync(gdA, gdOpts);
    assert.strictEqual(gPushRetry.retries, 1, 'push must auto-retry once after a head conflict');
    assert.strictEqual(gPushRetry.revision, 3);
    const mergedRemote = await directProvider.readProject(pidGd);
    const mergedSnap = JSON.parse(mergedRemote.filesMap['memory-snapshot.json'].toString('utf-8'));
    const mergedTitles = mergedSnap.tasks.map((tk) => tk.title);
    for (const title of ['Drive task from A', 'Drive task from B', 'Drive task A2']) {
      assert.ok(mergedTitles.includes(title), `merged remote snapshot must contain "${title}"`);
    }

    // [G6] 401 -> 1회 강제 갱신 후 재시도
    console.log('[G6] google-drive 401 triggers a single token refresh and retry');
    const refreshBefore = directAuth.refreshCount;
    drive.state.validAccessTokens.clear();
    const listAfter401 = await directProvider.listProjects();
    assert.strictEqual(listAfter401.length, 1);
    assert.strictEqual(directAuth.refreshCount, refreshBefore + 1);

    // [G7] 429/403(rate limit) 백오프 3회, 비-rate-limit 403은 즉시 실패
    console.log('[G7] google-drive 429/403 rate-limit backoff');
    drive.state.failQueue = [
      { status: 429, reason: 'rateLimitExceeded' },
      { status: 403, reason: 'userRateLimitExceeded' },
    ];
    sleeps.length = 0;
    await directProvider.listProjects();
    assert.strictEqual(sleeps.length, 2, 'two retryable failures must back off twice');
    drive.state.failQueue = [1, 2, 3, 4].map(() => ({ status: 429, reason: 'rateLimitExceeded' }));
    sleeps.length = 0;
    await assert.rejects(directProvider.listProjects(), (err) => err.code === 'GDRIVE_RATE_LIMITED');
    assert.strictEqual(sleeps.length, 3, 'backoff must stop after 3 retries');
    drive.state.failQueue = [{ status: 403, reason: 'insufficientPermissions' }];
    sleeps.length = 0;
    await assert.rejects(directProvider.listProjects(), (err) => err.code === 'GDRIVE_FORBIDDEN');
    assert.strictEqual(sleeps.length, 0);
    drive.state.failQueue = [];

    // [G8] maxHistory 초과 revision 정리 + 4MiB 초과 Resumable 업로드
    console.log('[G8] google-drive maxHistory cleanup and resumable upload');
    for (let i = 0; i < 3; i++) {
      await pushCloudSync(gdA, { ...gdOpts, maxHistory: 2 });
    }
    const revsLeft = new Set(drive.listByKind(pidGd, 'blob').map((f) => f.appProperties.acmRev));
    assert.deepStrictEqual(Array.from(revsLeft).sort(), ['5', '6'], 'only the latest maxHistory revisions may remain');
    const bigPayload = crypto.randomBytes(4 * 1024 * 1024 + 1024);
    const bigMeta = await directProvider._createFile('projects/big/x.rev-1', { acmProjectId: 'big', acmKind: 'blob', acmRev: '1' }, bigPayload);
    assert.ok(Buffer.compare(await directProvider._download(bigMeta.id), bigPayload) === 0);

    await checkProfiles(gdA, gdOpts);
    // [G9] invalid_grant -> AUTH_REQUIRED
    console.log('[G9] google-drive invalid_grant maps to AUTH_REQUIRED');
    drive.state.invalidGrant = true;
    await assert.rejects(
      pushCloudSync(gdA, gdOpts),
      (err) => err.code === 'AUTH_REQUIRED' && err.reason === 'invalid_grant' && err.provider === 'google-drive'
    );
    drive.state.invalidGrant = false;

    // [G10] unlink / logout
    console.log('[G10] google-drive unlink and logout');
    unlinkCloudSync(gdB);
    assert.strictEqual(loadConfig(gdB).online.googleDrive.account, null);
    // logout(--revoke 없음): 이 PC 토큰만 삭제하고 Google 승인은 유지(다른 PC 영향 없음)
    const logoutLocal = await logoutCloudSync('google-drive', gdOpts);
    assert.strictEqual(logoutLocal.cleared, true);
    assert.strictEqual(logoutLocal.googleGrantRemains, true);
    assert.strictEqual(logoutLocal.revoke, undefined);
    assert.strictEqual(drive.state.revokeCalls, 0, 'logout without --revoke must not call the revoke endpoint');
    assert.ok(drive.state.refreshTokens.size > 0, 'grant must remain without --revoke');
    assert.strictEqual(getProviderCredentials('google-drive'), null);
    await assert.rejects(pushCloudSync(gdA, gdOpts), (err) => err.code === 'AUTH_REQUIRED');

    // [G10c] logout --revoke: Google 승인 철회 상태별 처리, 실패해도 로컬 자격 증명은 항상 삭제
    console.log('[G10c] google-drive logout --revoke (revoked / already / failed / skipped / unsupported)');
    const revokeClient = { clientId: 'test-client.apps.googleusercontent.com', clientSource: 'explicit' };
    drive.state.refreshTokens.add('rt-revoke');
    setProviderCredentials('google-drive', { ...revokeClient, refreshToken: 'rt-revoke' });
    const revoked = await logoutCloudSync('google-drive', { ...gdOpts, revoke: true });
    assert.strictEqual(revoked.revoke.status, 'revoked');
    assert.strictEqual(revoked.googleGrantRemains, false);
    assert.strictEqual(drive.state.revokeCalls, 1);
    assert.strictEqual(drive.state.refreshTokens.size, 0, 'revoke must invalidate the whole grant');
    assert.strictEqual(getProviderCredentials('google-drive'), null);

    setProviderCredentials('google-drive', { ...revokeClient, refreshToken: 'rt-gone' });
    const already = await logoutCloudSync('google-drive', { ...gdOpts, revoke: true });
    assert.strictEqual(already.revoke.status, 'already_revoked');
    assert.strictEqual(getProviderCredentials('google-drive'), null);

    drive.state.refreshTokens.add('rt-outage');
    drive.state.revokeFail = true;
    setProviderCredentials('google-drive', { ...revokeClient, refreshToken: 'rt-outage' });
    const failed = await logoutCloudSync('google-drive', { ...gdOpts, revoke: true });
    assert.strictEqual(failed.revoke.status, 'failed');
    assert.strictEqual(failed.revoke.reason, 'backend_error');
    assert.strictEqual(getProviderCredentials('google-drive'), null, 'local credentials must be removed even if revoke fails');
    drive.state.revokeFail = false;

    setProviderCredentials('google-drive', { ...revokeClient, refreshToken: 'rt-offline' });
    const offline = await logoutCloudSync(null, {
      revoke: true,
      fetchImpl: async () => {
        throw new Error('getaddrinfo ENOTFOUND oauth2.googleapis.com');
      },
    });
    assert.strictEqual(offline.revoke.status, 'failed');
    assert.strictEqual(offline.revoke.reason, 'network_error');
    assert.strictEqual(getProviderCredentials('google-drive'), null);

    const skipped = await logoutCloudSync('google-drive', { ...gdOpts, revoke: true });
    assert.strictEqual(skipped.revoke.status, 'skipped');
    assert.strictEqual(skipped.googleGrantRemains, false);

    const prevVaultCreds = getProviderCredentials('github-vault');
    setProviderCredentials('github-vault', { token: 'ghp_keep' });
    await assert.rejects(
      logoutCloudSync('github-vault', { revoke: true }),
      (err) => err.code === 'REVOKE_UNSUPPORTED_PROVIDER'
    );
    assert.strictEqual(getProviderCredentials('github-vault').token, 'ghp_keep', 'unsupported --revoke must not clear credentials');
    if (prevVaultCreds) setProviderCredentials('github-vault', prevVaultCreds);
    else await logoutCloudSync('github-vault');

    const { viewerCloudAccount, viewerCloudStatus } = require('../scripts/acm/cloud/cloud-sync.cjs');
    const viewerOpts = { ...gdOpts, ...revokeClient, clientSecret: 'test-desktop-secret', openBrowser: drive.openBrowser };
    const login = { provider: 'google-drive', confirm: true };
    const poll = async pending => {
      assert.strictEqual(pending.state, 'pending');
      for (let n = 0; n < 200; n++) {
        await new Promise(resolve => setTimeout(resolve, 10));
        const result = await viewerCloudAccount(gdA, 'auth_status', pending);
        if (result.state !== 'pending') return result;
      }
      throw new Error('인증 결과 대기 시간 초과');
    };
    const pending = await viewerCloudAccount(gdA, 'setup', login, viewerOpts);
    assert.deepStrictEqual(Object.keys(pending), ['state', 'jobId']);
    assert.strictEqual((await viewerCloudAccount(gdB, 'auth_status', pending)).state, 'failed');
    assert.strictEqual((await viewerCloudAccount(gdA, 'setup', login, viewerOpts)).reason, 'BUSY');
    assert.deepStrictEqual(await poll(pending), { state: 'done' });
    const connected = await viewerCloudStatus(gdA, gdOpts);
    assert.strictEqual(connected.account, 'owner@example.com');
    const logout = { ...login, account: connected.account, projectId: connected.projectId, revoke: true };
    assert.strictEqual((await viewerCloudAccount(gdA, 'logout', logout, gdOpts)).state, 'failed');
    assert.ok(getProviderCredentials('google-drive').refreshToken);
    const failedLogout = await viewerCloudAccount(gdA, 'logout', { ...logout, confirmRevoke: true },
      { fetchImpl: async () => { throw new Error('secret-response'); } });
    assert.deepStrictEqual(failedLogout, { state: 'done', cleared: true, revoke: 'failed' });
    assert.strictEqual((await viewerCloudStatus(gdA, gdOpts)).remoteError, 'AUTH_REQUIRED');
    const denied = await viewerCloudAccount(gdA, 'setup', login, {
      ...viewerOpts, openBrowser: async url => {
        const params = new URL(url).searchParams;
        await httpGetStatus(params.get('redirect_uri') + '/?error=secret&state=' + params.get('state'));
      },
    });
    assert.deepStrictEqual(await poll(denied), { state: 'failed', reason: 'AUTH_DENIED' });
    const timeout = await viewerCloudAccount(gdA, 'setup', login, {
      ...viewerOpts, openBrowser: async () => {}, authTimeoutMs: 25,
    });
    assert.strictEqual((await poll(timeout)).reason, 'AUTH_TIMEOUT');
    const revokeCount = drive.state.revokeCalls;
    for (const revoke of [false, true]) {
      assert.strictEqual((await poll(await viewerCloudAccount(gdA, 'setup', login, viewerOpts))).state, 'done');
      const result = await viewerCloudAccount(gdA, 'logout', { ...logout, revoke, confirmRevoke: revoke }, gdOpts);
      assert.deepStrictEqual(result, { state: 'done', cleared: true, revoke: revoke ? 'revoked' : null });
      assert.strictEqual(drive.state.revokeCalls, revokeCount + Number(revoke));
      assert.strictEqual(getProviderCredentials('google-drive'), null);
    }

    // [G10b] dry-run도 Client 미설정이면 GDRIVE_CLIENT_MISSING (config 미변경, OAuth 미실행)
    console.log('[G10b] google-drive setup --dry-run requires a configured OAuth client');
    const gdDry = makeTempDir('acm-gd-dry-');
    tempRoots.push(gdDry);
    initGitRepo(gdDry, 'https://github.com/team/drivedry.git');
    setupSqliteProject(gdDry, { author: 'DrivePC-Dry', lang: 'en' });
    const dryCfgBefore = fs.readFileSync(path.join(gdDry, '.agents', 'acm', 'config.json'), 'utf-8');
    const dryNoBrowser = async () => {
      throw new Error('dry-run must never open the browser');
    };
    await assert.rejects(
      setupCloudSync(gdDry, { ...gdOpts, provider: 'google-drive', dryRun: true, bundledClient: null, openBrowser: dryNoBrowser }),
      (err) => err.code === 'GDRIVE_CLIENT_MISSING'
    );
    const dryOk = await setupCloudSync(gdDry, {
      ...gdOpts,
      provider: 'google-drive',
      dryRun: true,
      bundledClient: null,
      clientId: 'dry-client.apps.googleusercontent.com',
      openBrowser: dryNoBrowser,
    });
    assert.strictEqual(dryOk.dryRun, true);
    assert.strictEqual(dryOk.wouldAuthorize, true);
    assert.strictEqual(
      fs.readFileSync(path.join(gdDry, '.agents', 'acm', 'config.json'), 'utf-8'),
      dryCfgBefore,
      'dry-run must not modify config.json'
    );
    assert.strictEqual(getProviderCredentials('google-drive'), null, 'dry-run must not store credentials');

    // [G11] Zip/Gzip 폭탄 방어
    console.log('[G11] archive extraction limits (zip bomb, entry count, tar.gz)');
    const zeros = Buffer.alloc(8 * 1024 * 1024, 0);
    const bombZip = createZipBuffer([{ name: 'bomb.bin', data: zeros }]);
    assert.ok(bombZip.length < 64 * 1024, 'fixture must be highly compressed');
    assert.strictEqual(readZipEntries(bombZip)[0].data.length, zeros.length, 'default limits must keep normal archives working');
    assert.throws(() => readZipEntries(bombZip, { maxTotalBytes: 1024 * 1024 }), (err) => err.code === 'ARCHIVE_LIMIT_EXCEEDED');

    const forged = Buffer.from(bombZip);
    const eocd = forged.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const cdOffset = forged.readUInt32LE(eocd + 16);
    forged.writeUInt32LE(1024, cdOffset + 24);
    assert.throws(() => readZipEntries(forged), (err) => err.code === 'ARCHIVE_LIMIT_EXCEEDED' && /declared size/.test(err.message));

    const manyZip = createZipBuffer([1, 2, 3, 4, 5].map((n) => ({ name: `f${n}.txt`, data: Buffer.from('x') })));
    assert.throws(() => readZipEntries(manyZip, { maxEntries: 3 }), (err) => err.code === 'ARCHIVE_LIMIT_EXCEEDED');

    const bombRoot = makeTempDir('acm-gd-bomb-');
    tempRoots.push(bombRoot);
    assert.throws(() => restoreCustomConfigEntries(bombRoot, bombZip), (err) => err.code === 'ARCHIVE_LIMIT_EXCEEDED');

    const bombTar = createTarGzBuffer([{ name: 'bomb.bin', data: zeros }]);
    assert.throws(
      () => readTarGzEntries(bombTar, { maxTotalBytes: 1024 * 1024, maxEntries: 10 }),
      (err) => err.code === 'ARCHIVE_LIMIT_EXCEEDED'
    );
    assert.strictEqual(readTarGzEntries(bombTar)[0].data.length, zeros.length);
  } finally {
    if (origClientId === undefined) delete process.env.ACM_GDRIVE_CLIENT_ID;
    else process.env.ACM_GDRIVE_CLIENT_ID = origClientId;
    if (origClientSecret === undefined) delete process.env.ACM_GDRIVE_CLIENT_SECRET;
    else process.env.ACM_GDRIVE_CLIENT_SECRET = origClientSecret;
  }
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
    await checkProfiles(pcB);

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
    const { viewerCloudAccount } = require('../scripts/acm/cloud/cloud-sync.cjs');
    const ghInput = { provider: 'github-vault', repo: ghSetupRes.repo, token: 'tok_test',
      projectId: 'shared-gh-proj', confirm: true, apiBaseUrl: 'https://invalid.invalid' };
    assert.strictEqual((await viewerCloudAccount(ghProjA, 'setup', ghInput)).state, 'failed');
    assert.deepStrictEqual(await viewerCloudAccount(ghProjA, 'setup', ghInput,
      { allowToken: true, apiBaseUrl: mockApiBase }), { state: 'done' });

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

    // 4g. github-vault branch profiles: list / create / switch(replace) / reset / delete
    console.log('[4g] Testing github-vault branch profiles (list, create, switch, reset, delete)');
    const ghOpts = { apiBaseUrl: mockApiBase };
    const localTitles = (dir) => {
      const st = createMemoryStore(dir);
      try {
        return st
          .exportSnapshot({ includeDeleted: false })
          .tasks.filter((tk) => !tk.deletedAt)
          .map((tk) => tk.title)
          .sort();
      } finally {
        st.close();
      }
    };
    const branchByName = (res, name) => res.branches.find((b) => b.name === name);

    const VAULT = 'vaultowner/acm-memory-vault';
    const vaultRefs = () => mockGh.state.repos.get(VAULT).refs;
    const PID = 'shared-gh-proj';
    const PROFILE_RE = new RegExp('^' + PID + '--[A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]{5}$');

    // profile names: <projectId>--<6-char Crockford code>, issued automatically and never typed
    assert.strictEqual(isProjectProfileBranch(PID + '--K7M29A', PID), true);
    assert.strictEqual(isProjectProfileBranch(PID + '--k7m29a', PID), false, 'code must be upper-case Crockford');
    assert.strictEqual(isProjectProfileBranch(PID + '--K7M29', PID), false, 'code must be 6 chars');
    assert.strictEqual(isProjectProfileBranch(PID + '--extra--K7M29A', PID), false, 'nested separator is not this project');
    assert.strictEqual(isProjectProfileBranch('other-proj--K7M29A', PID), false);
    assert.strictEqual(isProjectProfileBranch(PID, PID), false);
    const issuedNames = Array.from({ length: 50 }, () => generateProfileBranchName(PID));
    assert.ok(issuedNames.every((n) => PROFILE_RE.test(n)), 'issued names follow <projectId>--<code>');
    assert.strictEqual(new Set(issuedNames).size, issuedNames.length, 'issued names are unique');

    const brList1 = await listCloudBranches(ghProjB, ghOpts);
    assert.strictEqual(brList1.currentBranch, 'main');
    assert.strictEqual(brList1.count, 1);
    assert.strictEqual(brList1.profilePrefix, PID + '--');
    assert.strictEqual(branchByName(brList1, 'main').current, true);
    assert.strictEqual(branchByName(brList1, 'main').isDefault, true);
    assert.strictEqual(branchByName(brList1, 'main').profile, false);
    assert.strictEqual(branchByName(brList1, 'main').slot.revision, 2);

    const brWork = await createCloudBranch(ghProjB, ghOpts);
    assert.strictEqual(brWork.created, true);
    assert.strictEqual(brWork.from, 'main');
    assert.ok(PROFILE_RE.test(brWork.branch), 'created profile name is issued automatically');
    const WORK = brWork.branch;
    const profilesApi = require('../scripts/acm/cloud/cloud-sync.cjs');
    const legacy = (await profilesApi.listCloudProfiles(ghProjB, ghOpts)).profiles.find(p => p.branch === WORK);
    assert.strictEqual(legacy.revision, 2);
    const mixed = await createCloudBranch(ghProjB, ghOpts);
    const foreign = { ...ghOpts, branch: mixed.branch, projectId: 'other-project' };
    await pushCloudSync(ghProjB, foreign);
    const mixedOptions = { ...ghOpts, profileId: mixed.branch.slice(PID.length + 2) };
    await assert.rejects(profilesApi.deleteCloudProfile(ghProjB, mixedOptions), { code: 'PROFILE_SHARED_BRANCH' });
    await profilesApi.resetCloudProfile(ghProjB, mixedOptions);
    assert.strictEqual((await getCloudStatus(ghProjB, foreign)).remoteRevision, 1);
    vaultRefs().delete(mixed.branch);
    await checkProfiles(ghProjB, ghOpts);
    assert.ok(vaultRefs().has(WORK));
    await assert.rejects(
      () => createCloudBranch(ghProjB, { ...ghOpts, branch: 'work' }),
      (err) => err && err.code === 'BRANCH_NAME_AUTO_ONLY'
    );
    await assert.rejects(
      () => switchCloudBranch(ghProjB, { ...ghOpts, branch: 'work', create: true }),
      (err) => err && err.code === 'BRANCH_NAME_AUTO_ONLY'
    );
    await assert.rejects(
      () => createCloudBranch(ghProjB, { ...ghOpts, from: 'bad/name' }),
      (err) => err && err.code === 'INVALID_BRANCH_NAME'
    );
    const refsBeforeDry = vaultRefs().size;
    const brDry = await createCloudBranch(ghProjB, { ...ghOpts, dryRun: true });
    assert.strictEqual(brDry.wouldCreate, true);
    assert.ok(PROFILE_RE.test(brDry.branch));
    assert.strictEqual(vaultRefs().size, refsBeforeDry, 'dry-run creates no ref');
    const brPersonal = await createCloudBranch(ghProjB, { ...ghOpts, empty: true });
    assert.strictEqual(brPersonal.empty, true);
    const PERSONAL = brPersonal.branch;
    assert.ok(PROFILE_RE.test(PERSONAL));
    assert.notStrictEqual(PERSONAL, WORK);

    // other projects' profiles and manually made branches are hidden unless all is requested
    const mainSha = vaultRefs().get('main');
    vaultRefs().set('other-proj--ABCDEF', mainSha);
    vaultRefs().set('legacy-manual', mainSha);
    const brList2 = await listCloudBranches(ghProjB, ghOpts);
    assert.deepStrictEqual(brList2.branches.map((b) => b.name), ['main', ...[PERSONAL, WORK].sort()]);
    assert.strictEqual(brList2.totalCount, 5);
    assert.strictEqual(brList2.hiddenCount, 2);
    assert.strictEqual(branchByName(brList2, WORK).profile, true);
    assert.strictEqual(branchByName(brList2, WORK).slot.revision, 2, 'copied branch keeps the slot');
    assert.strictEqual(branchByName(brList2, PERSONAL).slot, null, 'empty branch has no slot');
    const brAll = await listCloudBranches(ghProjB, { ...ghOpts, all: true });
    assert.strictEqual(brAll.count, 5);
    assert.strictEqual(brAll.hiddenCount, 0);
    assert.strictEqual(branchByName(brAll, 'other-proj--ABCDEF').profile, false);
    vaultRefs().delete('other-proj--ABCDEF');
    vaultRefs().delete('legacy-manual');

    // switch to an empty branch: local memory kept, only the target branch changes
    const mainTitles = localTitles(ghProjB);
    const swPersonal = await switchCloudBranch(ghProjB, { ...ghOpts, branch: PERSONAL });
    assert.strictEqual(swPersonal.previousBranch, 'main');
    assert.strictEqual(swPersonal.localKept, true);
    assert.strictEqual(loadConfig(ghProjB).online.githubVault.branch, PERSONAL);
    assert.deepStrictEqual(localTitles(ghProjB), mainTitles);
    assert.strictEqual((await getCloudStatus(ghProjB, ghOpts)).syncState, 'not-uploaded');

    const ghStoreP = createMemoryStore(ghProjB);
    ghStoreP.upsertTask({ title: 'Personal Only Task', status: 'todo' });
    ghStoreP.close();
    const pushPersonal = await pushCloudSync(ghProjB, ghOpts);
    assert.strictEqual(pushPersonal.revision, 1);
    const brList3 = await listCloudBranches(ghProjB, ghOpts);
    assert.strictEqual(branchByName(brList3, PERSONAL).slot.revision, 1);
    assert.strictEqual(branchByName(brList3, PERSONAL).current, true);
    assert.strictEqual(branchByName(brList3, 'main').slot.revision, 2, 'other branch slot untouched');

    // switch back to main like a profile: dry-run first, then replace local memory
    const swMainDry = await switchCloudBranch(ghProjB, { ...ghOpts, branch: 'main', dryRun: true });
    assert.strictEqual(swMainDry.replaced, true);
    assert.strictEqual(loadConfig(ghProjB).online.githubVault.branch, PERSONAL, 'dry-run keeps config');
    assert.ok(localTitles(ghProjB).includes('Personal Only Task'));

    const swMain = await switchCloudBranch(ghProjB, { ...ghOpts, branch: 'main' });
    assert.strictEqual(swMain.replaced, true);
    assert.strictEqual(swMain.revision, 2);
    assert.ok(swMain.backupPath, 'profile switch must create a pre-pull backup');
    assert.strictEqual(loadConfig(ghProjB).online.githubVault.branch, 'main');
    assert.deepStrictEqual(localTitles(ghProjB), mainTitles, 'local memory replaced with main slot');
    assert.strictEqual((await getCloudStatus(ghProjB, ghOpts)).syncState, 'in-sync');

    const swSame = await switchCloudBranch(ghProjB, { ...ghOpts, branch: 'main' });
    assert.strictEqual(swSame.alreadyCurrent, true);

    const swPersonal2 = await switchCloudBranch(ghProjB, { ...ghOpts, branch: PERSONAL, noBackup: true });
    assert.strictEqual(swPersonal2.replaced, true);
    assert.ok(localTitles(ghProjB).includes('Personal Only Task'));

    // profile API and branch commands share online.githubVault.branch, so either sees the other's switch
    const sharedProfiles = await profilesApi.listCloudProfiles(ghProjB, ghOpts);
    const personalProfile = sharedProfiles.profiles.find((p) => p.branch === PERSONAL);
    assert.strictEqual(sharedProfiles.currentId, personalProfile.id, 'branch switch is visible as the current profile');
    assert.strictEqual((await getCloudStatus(ghProjB, ghOpts)).profileId, personalProfile.id);
    const profileToMain = await profilesApi.switchCloudProfile(ghProjB, { ...ghOpts, profileId: 'default' });
    assert.ok(profileToMain.switched && profileToMain.replaced);
    const afterProfileSwitch = await listCloudBranches(ghProjB, ghOpts);
    assert.strictEqual(afterProfileSwitch.currentBranch, 'main', 'profile switch is visible to branch list');
    assert.strictEqual(branchByName(afterProfileSwitch, 'main').current, true);
    assert.deepStrictEqual(localTitles(ghProjB), mainTitles);
    assert.strictEqual((await getCloudStatus(ghProjB, ghOpts)).profileId, null);
    await switchCloudBranch(ghProjB, { ...ghOpts, branch: PERSONAL, noBackup: true });
    assert.strictEqual((await profilesApi.listCloudProfiles(ghProjB, ghOpts)).currentId, personalProfile.id);

    // missing named branch is rejected (even with create); create issues a fresh profile instead
    await assert.rejects(
      () => switchCloudBranch(ghProjB, { ...ghOpts, branch: PID + '--ZZZZZZ' }),
      (err) => err && err.code === 'BRANCH_NOT_FOUND'
    );
    await assert.rejects(
      () => switchCloudBranch(ghProjB, { ...ghOpts }),
      (err) => err && err.code === 'BRANCH_NAME_REQUIRED'
    );
    const swGhost = await switchCloudBranch(ghProjB, { ...ghOpts, create: true, empty: true });
    const GHOST = swGhost.branch;
    assert.ok(PROFILE_RE.test(GHOST));
    assert.ok(![WORK, PERSONAL].includes(GHOST));
    assert.strictEqual(swGhost.created, true);
    assert.strictEqual(swGhost.localKept, true);
    assert.strictEqual(loadConfig(ghProjB).online.githubVault.branch, GHOST);

    // delete guards: current branch and repository default branch
    await assert.rejects(
      () => deleteCloudBranch(ghProjB, { ...ghOpts, branch: GHOST }),
      (err) => err && err.code === 'BRANCH_IS_CURRENT'
    );
    await assert.rejects(
      () => deleteCloudBranch(ghProjB, { ...ghOpts, branch: 'main' }),
      (err) => err && err.code === 'BRANCH_IS_DEFAULT'
    );
    const delWorkDry = await deleteCloudBranch(ghProjB, { ...ghOpts, branch: WORK, dryRun: true });
    assert.strictEqual(delWorkDry.deleted, false);
    const delWork = await deleteCloudBranch(ghProjB, { ...ghOpts, branch: WORK });
    assert.strictEqual(delWork.deleted, true);
    assert.ok(!branchByName(await listCloudBranches(ghProjB, ghOpts), WORK));

    // reset project slot only (history kept) on a non-current branch
    const resetPersonal = await resetCloudBranch(ghProjB, { ...ghOpts, branch: PERSONAL });
    assert.strictEqual(resetPersonal.scope, 'project');
    assert.strictEqual(resetPersonal.changed, true);
    assert.ok(resetPersonal.removedFiles >= 3);
    const personalHead = vaultRefs().get(PERSONAL);
    const personalCommit = mockGh.state.repos.get(VAULT).commits.get(personalHead);
    assert.strictEqual(personalCommit.parents.length, 1, 'project reset keeps branch history');
    assert.strictEqual(branchByName(await listCloudBranches(ghProjB, ghOpts), PERSONAL).slot, null);
    const resetPersonalNoop = await resetCloudBranch(ghProjB, { ...ghOpts, branch: PERSONAL });
    assert.strictEqual(resetPersonalNoop.changed, false);

    // reset the whole current branch (--all): dry-run then forced empty root commit
    await pushCloudSync(ghProjB, ghOpts);
    const ghostRefBefore = vaultRefs().get(GHOST);
    const resetGhostDry = await resetCloudBranch(ghProjB, { ...ghOpts, all: true, dryRun: true });
    assert.deepStrictEqual(resetGhostDry.removedProjects, [PID]);
    assert.strictEqual(vaultRefs().get(GHOST), ghostRefBefore);
    const resetGhost = await resetCloudBranch(ghProjB, { ...ghOpts, all: true });
    assert.strictEqual(resetGhost.scope, 'all');
    assert.strictEqual(resetGhost.isCurrent, true);
    const ghostHead = vaultRefs().get(GHOST);
    assert.strictEqual(
      mockGh.state.repos.get(VAULT).commits.get(ghostHead).parents.length,
      0,
      'reset --all creates a fresh root commit'
    );
    assert.strictEqual((await getCloudStatus(ghProjB, ghOpts)).syncState, 'not-uploaded');
    assert.ok(localTitles(ghProjB).includes('Personal Only Task'), 'branch reset never touches local memory');

    // CLI: list as JSON, names are never typed, destructive actions require --yes in non-interactive mode
    const cliBranchList = await spawnCliAsync(
      ['cloud', 'branch', 'list', '--json', `--api-base-url=${mockApiBase}`],
      ghProjB
    );
    assert.strictEqual(cliBranchList.status, 0, `CLI branch list failed: ${cliBranchList.stderr || cliBranchList.stdout}`);
    const cliBranchJson = JSON.parse(cliBranchList.stdout);
    assert.strictEqual(cliBranchJson.currentBranch, GHOST);
    assert.ok(cliBranchJson.branches.some((b) => b.name === PERSONAL));

    const cliCreateNamed = await spawnCliAsync(
      ['cloud', 'branch', 'create', 'work', '--json', `--api-base-url=${mockApiBase}`],
      ghProjB
    );
    assert.strictEqual(cliCreateNamed.status, 1);
    assert.strictEqual(JSON.parse(cliCreateNamed.stdout).code, 'BRANCH_NAME_AUTO_ONLY');

    const cliSwitchNoName = await spawnCliAsync(
      ['cloud', 'branch', 'switch', '--json', `--api-base-url=${mockApiBase}`],
      ghProjB
    );
    assert.strictEqual(cliSwitchNoName.status, 1);
    assert.strictEqual(JSON.parse(cliSwitchNoName.stdout).code, 'BRANCH_NAME_REQUIRED');

    const cliCreate = await spawnCliAsync(
      ['cloud', 'branch', 'create', '--empty', '--json', `--api-base-url=${mockApiBase}`],
      ghProjB
    );
    assert.strictEqual(cliCreate.status, 0, `CLI branch create failed: ${cliCreate.stderr || cliCreate.stdout}`);
    const cliCreatedName = JSON.parse(cliCreate.stdout).branch;
    assert.ok(PROFILE_RE.test(cliCreatedName));
    assert.ok(vaultRefs().has(cliCreatedName));
    vaultRefs().delete(cliCreatedName);

    const cliSwitchNoYes = await spawnCliAsync(
      ['cloud', 'branch', 'switch', 'main', '--json', `--api-base-url=${mockApiBase}`],
      ghProjB
    );
    assert.strictEqual(cliSwitchNoYes.status, 1);
    assert.strictEqual(JSON.parse(cliSwitchNoYes.stdout).code, 'CONFIRMATION_REQUIRED');
    assert.strictEqual(loadConfig(ghProjB).online.githubVault.branch, GHOST);

    const cliSwitchYes = await spawnCliAsync(
      ['cloud', 'branch', 'switch', 'main', '-y', '--no-backup', '--json', `--api-base-url=${mockApiBase}`],
      ghProjB
    );
    assert.strictEqual(cliSwitchYes.status, 0, `CLI branch switch failed: ${cliSwitchYes.stderr || cliSwitchYes.stdout}`);
    assert.strictEqual(JSON.parse(cliSwitchYes.stdout).replaced, true);
    assert.strictEqual(loadConfig(ghProjB).online.githubVault.branch, 'main');

    // branch commands are github-vault only
    await assert.rejects(
      () => listCloudBranches(pcA, {}),
      (err) => err && err.code === 'BRANCH_UNSUPPORTED_PROVIDER'
    );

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
    await checkProfiles(mdProj);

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
    inStream.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'acm_cloud_sync', arguments: { action: 'branch_switch', branch: 'work' } } }) + '\n');
    inStream.write(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'acm_cloud_sync', arguments: { action: 'branch_list' } } }) + '\n');
    inStream.end();
    await srv.done;

    assert.strictEqual(mcpResponses.length, 4, 'All async MCP cloud responses must flush before server closes');
    const mcpStatusPayload = JSON.parse(mcpResponses.find((r) => r.id === 1).result.content[0].text);
    const mcpPushPayload = JSON.parse(mcpResponses.find((r) => r.id === 2).result.content[0].text);
    assert.strictEqual(mcpStatusPayload.syncState, 'in-sync');
    assert.strictEqual(mcpPushPayload.revision, 2);
    const mcpBySwitch = mcpResponses.find((r) => r.id === 3);
    assert.ok(mcpBySwitch.result.isError, 'branch_switch without confirm must be rejected');
    assert.ok(/confirm: true/.test(mcpBySwitch.result.content[0].text));
    const mcpByList = mcpResponses.find((r) => r.id === 4);
    assert.ok(mcpByList.result.isError, 'branch_list must reject non-github-vault providers');
    assert.ok(/github-vault/.test(mcpByList.result.content[0].text));

    // 7a. `acm cloud profile` CLI and the viewer profile bridge on local-folder
    console.log('[7a] Testing `acm cloud profile` CLI and viewerCloudProfile');
    {
      const profileApi = require('../scripts/acm/cloud/cloud-sync.cjs');
      const cli = (...args) =>
        spawnSync(process.execPath, [BIN_PATH, 'cloud', ...args], { cwd: cliDir, encoding: 'utf-8', shell: false });
      const cliJson = (...args) => {
        const res = cli(...args, '--json');
        assert.strictEqual(res.status, 0, `acm cloud ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
        return JSON.parse(res.stdout);
      };
      const cliFail = (code, ...args) => {
        const res = cli(...args, '--json');
        assert.notStrictEqual(res.status, 0, `acm cloud ${args.join(' ')} must fail`);
        assert.strictEqual(JSON.parse(res.stdout).code, code);
      };
      const PID_CLI = 'cli-mcp-proj';
      assert.strictEqual(cliJson('profile', 'list').currentId, 'default');
      const work = cliJson('profile', 'create', '--name=Work').profile;
      assert.match(work.id, /^[A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]{5}$/);
      assert.strictEqual(cliJson('profile', 'rename', work.id, '--name=Office').profile.displayName, 'Office');
      cliFail('PROFILE_AUTO_ID', 'profile', 'create', 'ABCDEF');
      cliFail('PROFILE_ID_REQUIRED', 'profile', 'clone');
      cliFail('CONFIRMATION_REQUIRED', 'profile', 'switch', work.id);
      assert.strictEqual(cliJson('profile', 'switch', work.id, '--dry-run').switched, false);
      assert.strictEqual(cliJson('profile', 'list').currentId, 'default', 'dry-run must not switch');
      const switched = cliJson('profile', 'switch', work.id, '--yes');
      assert.ok(switched.switched && switched.localKept && switched.backupPath);
      assert.strictEqual(cliJson('status').profileId, work.id);
      cliFail('PROFILE_PROTECTED', 'profile', 'delete', work.id, '--yes');
      const protectedText = cli('profile', 'delete', work.id, '--yes', '--lang=en');
      assert.ok(/default and current profiles cannot be deleted/.test(protectedText.stderr), protectedText.stderr);
      const listText = cli('profile', 'list', '--lang=en').stdout;
      assert.ok(listText.includes(`* ${work.id} | Office (current)`), listText);
      const unknown = cli('profile', 'bogus', '--lang=en');
      assert.ok(/Unknown profile action/.test(unknown.stderr));
      // 기존 branch 명령은 그대로 github-vault 전용이며 profile 명령을 안내한다.
      const branchRes = cli('branch', 'list', '--json', '--lang=en');
      const branchJson = JSON.parse(branchRes.stdout);
      assert.strictEqual(branchJson.code, 'BRANCH_UNSUPPORTED_PROVIDER');
      assert.ok(branchJson.error.includes('acm cloud profile'));

      // viewer bridge: strict input, stale guard, then the same profile API
      const view = (input) => profileApi.viewerCloudProfile(cliDir, input, { lang: 'en' });
      const live = { confirm: true, projectId: PID_CLI, currentId: work.id };
      assert.strictEqual((await view({ ...live, confirm: undefined, op: 'reset', profileId: work.id })).reason, 'INVALID');
      assert.strictEqual((await view({ ...live, op: 'drop', profileId: work.id })).reason, 'INVALID');
      assert.strictEqual((await view({ ...live, op: 'switch', profileId: 'default' })).reason, 'INVALID', 'switch needs revision');
      assert.strictEqual((await view({ ...live, op: 'create', profileId: 'ABCDEF' })).reason, 'INVALID');
      assert.strictEqual((await view({ ...live, op: 'rename', profileId: work.id })).reason, 'INVALID');
      assert.strictEqual((await view({ ...live, projectId: 123, op: 'reset', profileId: work.id, revision: 0 })).reason, 'INVALID');
      // reset·delete도 확인 당시 리비전이 필수다(없거나 0 이상의 정수가 아니면 거부).
      for (const op of ['reset', 'delete']) {
        for (const revision of [undefined, -1, 1.5, '0', null]) {
          const input = { ...live, op, profileId: work.id };
          if (revision !== undefined) input.revision = revision;
          assert.strictEqual((await view(input)).reason, 'INVALID', `${op} must require revision (${revision})`);
        }
      }
      assert.strictEqual((await view({ ...live, op: 'rename', profileId: work.id, displayName: 'X', revision: 0 })).reason,
        'INVALID', 'rename takes no revision');
      assert.strictEqual((await view({ ...live, currentId: 'default', op: 'switch', profileId: 'default', revision: 2 })).reason, 'PROFILE_STALE');
      assert.strictEqual((await view({ ...live, projectId: 'other-proj', op: 'switch', profileId: 'default', revision: 2 })).reason, 'PROFILE_STALE');
      assert.strictEqual((await view({ ...live, op: 'switch', profileId: 'default', revision: 99 })).reason, 'PROFILE_STALE');
      assert.strictEqual((await view({ ...live, op: 'delete', profileId: 'ZZZZZZ', revision: 0 })).reason, 'PROFILE_STALE');
      assert.strictEqual(cliJson('profile', 'list').currentId, work.id, 'rejected viewer requests must not change anything');
      const viewCreated = await view({ ...live, op: 'create', displayName: 'Viewer' });
      assert.strictEqual(viewCreated.ok, true);
      assert.strictEqual(viewCreated.profile.displayName, 'Viewer');
      const revOf = (id) => cliJson('profile', 'list').profiles.find((p) => p.id === id)?.revision;
      assert.strictEqual((await view({ ...live, op: 'delete', profileId: work.id, revision: revOf(work.id) })).reason, 'PROFILE_PROTECTED');

      // 회귀: 확인 창을 연 뒤(Rev 1) 다른 PC가 대상을 Rev 2로 갱신하면 초기화·삭제하지 않고 최신 데이터를 보존한다.
      const snap = await view({ ...live, op: 'clone', profileId: 'default', displayName: 'Snap' });
      assert.ok(snap.ok, JSON.stringify(snap));
      assert.strictEqual(snap.profile.revision, 1);
      const snapDir = path.join(cliVault, 'projects', PID_CLI, 'profiles', snap.profile.id);
      const snapManifest = path.join(snapDir, 'manifest.json');
      const shownRevision = revOf(snap.profile.id);
      assert.strictEqual(shownRevision, 1);
      fs.writeFileSync(snapManifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(snapManifest, 'utf8')), revision: 2 }));
      for (const op of ['reset', 'delete']) {
        const stale = await view({ ...live, op, profileId: snap.profile.id, revision: shownRevision });
        assert.strictEqual(stale.reason, 'PROFILE_STALE', `${op} must reject a changed target: ${JSON.stringify(stale)}`);
      }
      assert.strictEqual(revOf(snap.profile.id), 2, 'stale reset/delete must keep the newer revision');
      assert.ok(fs.existsSync(snapManifest) && fs.existsSync(path.join(snapDir, 'profile.json')));
      // 정상: 최신 리비전으로 확인하면 초기화(Rev 0)와 삭제가 적용된다.
      const resetDone = await view({ ...live, op: 'reset', profileId: snap.profile.id, revision: 2 });
      assert.ok(resetDone.ok && resetDone.deleted === false, JSON.stringify(resetDone));
      assert.strictEqual(revOf(snap.profile.id), 0);
      assert.ok(!fs.existsSync(snapManifest) && fs.existsSync(path.join(snapDir, 'profile.json')));
      assert.strictEqual((await view({ ...live, op: 'delete', profileId: snap.profile.id, revision: 1 })).reason, 'PROFILE_STALE');
      assert.strictEqual((await view({ ...live, op: 'delete', profileId: snap.profile.id, revision: 0 })).deleted, true);
      assert.ok(!fs.existsSync(snapDir));

      const viewSwitch = await view({ ...live, op: 'switch', profileId: 'default', revision: 2 });
      assert.ok(viewSwitch.ok && viewSwitch.switched && viewSwitch.replaced);
      const back = { ...live, currentId: 'default' };
      assert.strictEqual((await view({ ...back, op: 'delete', profileId: viewCreated.profile.id, revision: 0 })).deleted, true);
      assert.strictEqual(cliJson('profile', 'delete', work.id, '--yes').deleted, true);
      assert.deepStrictEqual(cliJson('profile', 'list').profiles.map((p) => p.id), ['default']);
      assert.strictEqual(cliJson('status').remoteRevision, 2);
    }

    const unlinkRes = unlinkCloudSync(cliDir);
    assert.strictEqual(unlinkRes.ok, true);
    assert.strictEqual(loadConfig(cliDir).online.provider, null);

    // ------------------------------------------------------------------
    // 8. push/pull diff (records, shared config, custom files) and selective resolution
    // ------------------------------------------------------------------
    console.log('[8] Testing cloud diff and local/remote selective push/pull resolution');
    const tick = () => new Promise((resolve) => setTimeout(resolve, 15));
    const diffVault = makeTempDir('acm-diff-vault-');
    const diffX = makeTempDir('acm-diff-x-');
    const diffY = makeTempDir('acm-diff-y-');
    tempRoots.push(diffVault, diffX, diffY);
    setupSqliteProject(diffX);
    setupSqliteProject(diffY);
    const teamRule = path.join('.agents', 'rules', 'team.md');
    fs.mkdirSync(path.join(diffX, '.agents', 'rules'), { recursive: true });
    fs.writeFileSync(path.join(diffX, teamRule), '# Team\n- rule A\n- rule B\n', 'utf-8');
    for (const dir of [diffX, diffY]) {
      await setupCloudSync(dir, {
        provider: 'local-folder',
        folderPath: diffVault,
        projectId: 'diff-proj',
        includeCustomConfig: true,
      });
    }

    const dxStore = createMemoryStore(diffX);
    const sharedTask = dxStore.upsertTask({ title: 'Shared diff task', status: 'todo', purpose: 'base' });
    dxStore.close();
    await pushCloudSync(diffX);
    await pullCloudSync(diffY, { noBackup: true });
    assert.strictEqual(
      fs.readFileSync(path.join(diffY, teamRule), 'utf-8').replace(/\r\n/g, '\n'),
      '# Team\n- rule A\n- rule B\n'
    );

    // X changes status + retention and pushes; Y later edits the same task purpose and the rule file.
    await tick();
    const dxStore2 = createMemoryStore(diffX);
    dxStore2.upsertTask({ uid: sharedTask.uid, status: 'in_progress' });
    dxStore2.close();
    const xCfg = loadConfig(diffX);
    saveConfig(diffX, { ...xCfg, retention: { ...xCfg.retention, doneTaskFtsDays: 30 } });
    await pushCloudSync(diffX);
    await tick();
    const dyStore = createMemoryStore(diffY);
    dyStore.upsertTask({ uid: sharedTask.uid, purpose: 'Y edit' });
    dyStore.close();
    fs.writeFileSync(path.join(diffY, teamRule), '# Team\n- rule A (Y)\n- rule B\n', 'utf-8');

    const yDiff = await diffCloudSync(diffY, { direction: 'pull' });
    assert.strictEqual(yDiff.remoteExists, true);
    assert.strictEqual(yDiff.diff.records.conflicts.length, 1);
    const taskConflict = yDiff.diff.records.conflicts[0];
    assert.strictEqual(taskConflict.code, sharedTask.code);
    assert.strictEqual(taskConflict.newer, 'local', 'Y edited later');
    assert.deepStrictEqual(taskConflict.fields.map((f) => f.field).sort(), ['purpose', 'status']);
    assert.ok(yDiff.diff.config.some((c) => c.path === 'retention'));
    assert.strictEqual(yDiff.diff.files.changed.length, 1);
    const ruleDiff = yDiff.diff.files.changed[0];
    assert.strictEqual(ruleDiff.path, '.agents/rules/team.md');
    assert.deepStrictEqual(
      ruleDiff.hunks.map((h) => `${h.side}:${h.text}`),
      ['local:- rule A (Y)', 'remote:- rule A']
    );
    assert.ok(yDiff.choiceItems.every((item) => item.defaultSide === 'remote'), 'pull recommends remote');
    const pushDiffY = await diffCloudSync(diffY, { direction: 'push' });
    assert.ok(pushDiffY.choiceItems.every((item) => item.defaultSide === 'local'), 'push recommends local');
    await assert.rejects(
      () => diffCloudSync(diffY, { direction: 'sideways' }),
      (err) => err && err.code === 'INVALID_DIRECTION'
    );

    // Dry-run pull reports the diff and changes nothing.
    const yPullDry = await pullCloudSync(diffY, { dryRun: true, prefer: 'remote' });
    assert.strictEqual(yPullDry.diff.records.conflicts.length, 1);
    assert.strictEqual(yPullDry.choices.records, 1);
    assert.strictEqual(createMemoryStore(diffY).getTask(sharedTask.code).purpose, 'Y edit');

    await assert.rejects(
      () => pullCloudSync(diffY, { prefer: 'sometimes' }),
      (err) => err && err.code === 'INVALID_PREFER'
    );

    // Pull with per-item choices: remote task (older), local retention, local rule file.
    const yRetentionBefore = loadConfig(diffY).retention.doneTaskFtsDays;
    const yPull = await pullCloudSync(diffY, {
      noBackup: true,
      choices: {
        [sharedTask.code]: 'remote',
        'config:retention': 'local',
        'file:.agents/rules/team.md': 'local',
      },
    });
    assert.strictEqual(yPull.choices.records, 1);
    assert.deepStrictEqual(yPull.choices.configKeptLocal, ['retention']);
    assert.deepStrictEqual(yPull.choices.filesKeptLocal, ['.agents/rules/team.md']);
    const yTaskStore = createMemoryStore(diffY);
    const yTask = yTaskStore.getTask(sharedTask.code);
    yTaskStore.close();
    assert.strictEqual(yTask.status, 'in_progress', 'remote version adopted');
    assert.strictEqual(yTask.purpose, 'base', 'local edit discarded by choice');
    assert.ok(
      Date.parse(yTask.updatedAt) > Date.parse(taskConflict.localUpdatedAt),
      'choosing the older side bumps updatedAt so the choice survives later LWW merges'
    );
    assert.strictEqual(loadConfig(diffY).retention.doneTaskFtsDays, yRetentionBefore, 'retention kept local');
    assert.ok(fs.readFileSync(path.join(diffY, teamRule), 'utf-8').includes('rule A (Y)'), 'rule file kept local');

    // Push from Y preferring local: the rule file goes up; X then sees identical records.
    const yPush = await pushCloudSync(diffY, { prefer: 'local' });
    assert.ok(yPush.diff && yPush.diff.filesChanged === 1);
    const xDiff = await diffCloudSync(diffX, { direction: 'pull' });
    assert.strictEqual(xDiff.diff.records.conflicts.length, 0, 'records converged');
    assert.strictEqual(xDiff.diff.files.changed[0].path, '.agents/rules/team.md');

    // X pushes its retention (config push default = local) while adopting Y's rule file from the remote.
    const xPush = await pushCloudSync(diffX, { choices: { 'file:.agents/rules/team.md': 'remote' } });
    assert.deepStrictEqual(xPush.choices.filesAdopted, ['.agents/rules/team.md']);
    assert.ok(fs.readFileSync(path.join(diffX, teamRule), 'utf-8').includes('rule A (Y)'), 'remote file written locally');

    // Push choosing the remote config value adopts it locally too.
    const yPush2 = await pushCloudSync(diffY, { choices: { 'config:retention': 'remote' } });
    assert.deepStrictEqual(yPush2.choices.configAdopted, ['retention']);
    assert.strictEqual(loadConfig(diffY).retention.doneTaskFtsDays, 30);

    // Remote-only custom file on push: dropped by default, kept when the remote side is chosen.
    const vaultProvider = new LocalFolderProvider({ folderPath: diffVault });
    const { readCustomConfigEntries } = require('../scripts/acm/cloud/bundle-engine.cjs');
    const remoteFiles = async () =>
      readCustomConfigEntries((await vaultProvider.readProject('diff-proj')).filesMap['custom-config.zip']);
    fs.unlinkSync(path.join(diffY, teamRule));
    fs.writeFileSync(path.join(diffY, '.agents', 'rules', 'other.md'), '# other\n', 'utf-8');
    const keepPush = await pushCloudSync(diffY, { choices: { 'file:.agents/rules/team.md': 'remote' } });
    assert.deepStrictEqual(keepPush.choices.remoteFilesKept, ['.agents/rules/team.md']);
    assert.ok((await remoteFiles()).has('.agents/rules/team.md'), 'remote-only file kept by choice');
    assert.ok(!fs.existsSync(path.join(diffY, teamRule)), 'keeping a remote-only file does not write it locally');
    await pushCloudSync(diffY);
    assert.ok(!(await remoteFiles()).has('.agents/rules/team.md'), 'remote-only file dropped by default on push');

    // Changed file on push with the remote side chosen: remote content uploaded and written locally.
    fs.writeFileSync(path.join(diffX, '.agents', 'rules', 'other.md'), '# other from X\n', 'utf-8');
    await pullCloudSync(diffX, { noBackup: true, choices: { 'file:.agents/rules/other.md': 'local' } });
    await pushCloudSync(diffX, { prefer: 'local' });
    fs.writeFileSync(path.join(diffY, '.agents', 'rules', 'other.md'), '# other from Y again\n', 'utf-8');
    const adoptPush = await pushCloudSync(diffY, { choices: { 'file:.agents/rules/other.md': 'remote' } });
    assert.deepStrictEqual(adoptPush.choices.filesAdopted, ['.agents/rules/other.md']);
    assert.strictEqual(
      fs.readFileSync(path.join(diffY, '.agents', 'rules', 'other.md'), 'utf-8').replace(/\r\n/g, '\n'),
      '# other from X\n'
    );
    assert.strictEqual(
      (await remoteFiles()).get('.agents/rules/other.md').toString('utf-8').replace(/\r\n/g, '\n'),
      '# other from X\n'
    );

    // CLI: `acm cloud diff --json` and non-interactive push with --prefer never prompts.
    const cliDiff = spawnSync(process.execPath, [BIN_PATH, 'cloud', 'diff', '--direction=pull', '--json'], {
      cwd: diffX,
      encoding: 'utf-8',
      shell: false,
    });
    assert.strictEqual(cliDiff.status, 0, `CLI diff failed: ${cliDiff.stderr || cliDiff.stdout}`);
    assert.strictEqual(JSON.parse(cliDiff.stdout).direction, 'pull');
    const cliDiffText = spawnSync(process.execPath, [BIN_PATH, 'cloud', 'diff', '--lang=en'], {
      cwd: diffX,
      encoding: 'utf-8',
      shell: false,
    });
    assert.strictEqual(cliDiffText.status, 0, `CLI diff text failed: ${cliDiffText.stderr || cliDiffText.stdout}`);
    assert.ok(cliDiffText.stdout.includes('[Cloud Diff]'));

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
        fs.readFileSync(path.join(langB, '.agents', 'acm', 'ACM_GOVERNANCE.md'), 'utf-8').includes('[조건부 상세 규격]'),
        'canonical governance block should be re-synced to the pulled language'
      );
      assert.strictEqual(
        fs.readFileSync(path.join(langB, 'CLAUDE.md'), 'utf-8'),
        customClaude,
        'a rule file without an ACM block must never be touched by a pull'
      );
      assert.ok(langPull.rulesSync && langPull.rulesSync.updated.includes('AGENTS.md'));
    }

    // ------------------------------------------------------------------
    // G. google-drive Provider (appDataFolder, OAuth PKCE, fetchImpl mock) + archive limits
    // ------------------------------------------------------------------
    await runGoogleDriveScenarios(tempRoots);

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
