/**
 * tests/helpers/cloud-mocks.cjs
 *
 * 클라우드 동기화 테스트가 함께 쓰는 GitHub REST·GraphQL 모의 서버와 Google Drive(appDataFolder) fetch 모의 구현.
 */

const assert = require('assert');
const http = require('http');
const crypto = require('crypto');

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
    // REST로 ref를 바꾼 호출(PATCH/DELETE refs) 수. 프로필 경로는 0이어야 한다.
    restRefMutations: 0,
    restRefDeletes: 0,
    graphqlCalls: [],
    // async (ctx) => 반환값으로 응답을 바꾼다. ctx: { repoObj, input, apply() }.
    // 'timeout'(적용 후 응답 지연), 'drop'(적용 후 연결 끊김), { status, body } 또는 undefined(정상)를 돌려줄 수 있다.
    graphqlHook: null,
    beforeRefRead: null,
  };

  function seedRepo(fullName, { isPrivate = true, empty = false, defaultBranch = 'main' } = {}) {
    const [owner, name] = fullName.split('/');
    const repoObj = {
      owner,
      name,
      full_name: fullName,
      nodeId: `R_${crypto.createHash('sha1').update(fullName.toLowerCase()).digest('hex').slice(0, 12)}`,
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

    if (method === 'POST' && pathname === '/graphql') {
      const body = await readBody(req);
      const input = body.variables && body.variables.input;
      state.graphqlCalls.push({ query: body.query, input });
      const repoObj = Array.from(state.repos.values()).find((r) => r.nodeId === (input && input.repositoryId));
      const zero = '0'.repeat(40);
      // 실제 updateRefs와 같이 모든 갱신을 원자적으로 검사한 뒤 적용한다(beforeOid 일치, force 없으면 fast-forward만).
      const apply = () => {
        if (!repoObj) return { errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a node' }] };
        for (const u of input.refUpdates) {
          const branch = String(u.name).replace(/^refs\/heads\//, '');
          const current = repoObj.refs.get(branch) || zero;
          if (u.beforeOid && u.beforeOid !== current) {
            return { errors: [{ type: 'UNPROCESSABLE', message: `ref ${u.name} is at ${current} but expected ${u.beforeOid}` }] };
          }
          if (u.afterOid !== zero && !u.force && current !== zero) {
            const next = repoObj.commits.get(u.afterOid);
            if (!next || !(next.parents || []).includes(current)) {
              return { errors: [{ type: 'UNPROCESSABLE', message: 'not a fast forward' }] };
            }
          }
        }
        for (const u of input.refUpdates) {
          const branch = String(u.name).replace(/^refs\/heads\//, '');
          if (u.afterOid === zero) repoObj.refs.delete(branch);
          else repoObj.refs.set(branch, u.afterOid);
        }
        return { data: { updateRefs: { clientMutationId: null } } };
      };
      const hooked = state.graphqlHook ? await state.graphqlHook({ repoObj, input, apply }) : undefined;
      if (hooked === 'timeout') {
        apply();
        return; // 응답하지 않는다(클라이언트 타임아웃). 서버 종료 시 정리된다.
      }
      if (hooked === 'hang') {
        return; // 적용하지 않고 응답도 하지 않는다(결과 불명확, 미적용).
      }
      if (hooked === 'drop') {
        apply();
        req.socket.destroy();
        return;
      }
      if (hooked && hooked.status) return sendJson(res, hooked.status, hooked.body || {});
      return sendJson(res, 200, apply());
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
      if (state.repoGetFailure) return sendJson(res, state.repoGetFailure.status, { message: state.repoGetFailure.message || 'fail' });
      return sendJson(res, 200, {
        node_id: repoObj.nodeId,
        full_name: repoObj.full_name,
        private: repoObj.private,
        default_branch: repoObj.default_branch,
        html_url: repoObj.html_url,
      });
    }

    const refMatch = subPath.match(/^\/git\/ref\/heads\/(.+)$/);
    if (method === 'GET' && refMatch) {
      const branch = decodeURIComponent(refMatch[1]);
      if (state.beforeRefRead) {
        const injected = await state.beforeRefRead({ repoObj, branch });
        if (injected && injected.status) return sendJson(res, injected.status, injected.body || { message: 'injected' });
      }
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
      state.restRefMutations += 1;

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
      const headSha = repoObj.refs.get(branch) || (repoObj.commits.has(branch) ? branch : null);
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
      state.restRefMutations += 1;
      state.restRefDeletes += 1;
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
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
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
    // 예약 ID(files.generateIds): 발급한 ID만 생성에 쓸 수 있고, 한 번 쓴 ID는 409로 거부한다(삭제 후 재사용도 거부).
    generatedIds: new Set(),
    usedIds: new Set(),
    generateIdsCalls: 0,
    rejectReservedIds: false,
    // async (metadata, content) => undefined | 'fail-before' | 'lose-response' | '502-after'
    createHook: null,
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
    if (metadata.id) state.usedIds.add(metadata.id);
    const f = {
      id: metadata.id || `f${++state.seq}`,
      name: metadata.name,
      appProperties: metadata.appProperties || {},
      content,
      version: 1,
      createdTime: now,
      modifiedTime: now,
      trashed: false,
    };
    state.files.set(f.id, f);
    if ((f.appProperties.acmKind === 'blob' || f.appProperties.acmKind === 'blob2') && typeof state.onBlobCreated === 'function') {
      state.onBlobCreated(f);
    }
    return f;
  }

  async function tryCreate(metadata, content) {
    const hook = typeof state.createHook === 'function' ? await state.createHook(metadata, content) : undefined;
    if (hook === 'fail-before') throw new TypeError('fetch failed (mock network error before apply)');
    if (metadata.id) {
      if (state.rejectReservedIds) return apiError(400, 'invalid', 'The provided file ID is not usable.');
      if (!state.generatedIds.has(metadata.id)) return apiError(400, 'invalid', 'The provided file ID is not usable.');
      if (state.usedIds.has(metadata.id)) return apiError(409, 'conflict', 'A file already exists with the provided ID.');
    }
    const f = createFile(metadata, content);
    if (hook === 'lose-response') throw new TypeError('fetch failed (mock response lost after apply)');
    if (hook === '502-after') return apiError(502, 'backendError', 'mock 502 after apply');
    return json(200, metaOf(f));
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
    if (method === 'GET' && p === '/drive/v3/files/generateIds') {
      assert.strictEqual(u.searchParams.get('space'), 'appDataFolder', 'reserved ids must target appDataFolder');
      state.generateIdsCalls += 1;
      const count = Math.max(1, Math.min(1000, Number(u.searchParams.get('count')) || 10));
      const ids = [];
      for (let i = 0; i < count; i++) {
        const id = `r${++state.seq}`;
        state.generatedIds.add(id);
        ids.push(id);
      }
      return json(200, { kind: 'drive#generatedIds', space: 'appDataFolder', ids });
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
        return tryCreate(metadata, content);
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
      return tryCreate(metadata, toBuf(init.body));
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

  /**
   * 구버전(schema 1) PC의 push를 흉내 낸다: rev blob을 만들고 head.json을 생성하거나 내용을 갱신(version 증가)한다.
   */
  function writeLegacy(projectId, { scope = `projects/${projectId}/`, manifest, filesMap }) {
    const revision = Number(manifest.revision) || 0;
    const files = {};
    for (const [rel, buf] of Object.entries(filesMap)) {
      if (rel === 'manifest.json') continue;
      const content = toBuf(buf);
      const f = createFile(
        { name: `${scope}${rel}.rev-${revision}`, parents: ['appDataFolder'], appProperties: { acmProjectId: projectId, acmKind: 'blob', acmRev: String(revision), acmName: rel } },
        content
      );
      files[rel] = { id: f.id, name: f.name, sha256: crypto.createHash('sha256').update(content).digest('hex'), sizeBytes: content.length };
    }
    const headDoc = Buffer.from(JSON.stringify({ kind: 'acm-gdrive-head', schemaVersion: 1, projectId, revision, updatedAt: nextIso(), manifest, files }));
    const head = Array.from(state.files.values()).find((f) => f.name === `${scope}head.json`);
    if (head) {
      head.content = headDoc;
      head.version += 1;
      head.modifiedTime = nextIso();
      return head;
    }
    return createFile({ name: `${scope}head.json`, parents: ['appDataFolder'], appProperties: { acmProjectId: projectId, acmKind: 'head' } }, headDoc);
  }

  return { state, fetchImpl, openBrowser, bumpHead, listByKind, writeLegacy };
}

module.exports = {
  GDRIVE_SCOPE,
  b64url,
  httpGetStatus,
  createMockGitHubServer,
  createMockGoogleDrive,
};
