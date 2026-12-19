/**
 * scripts/acm/cloud/providers/github-vault.cjs
 *
 * 개인 전용 비공개(Private) GitHub 저장소를 중앙 동기화 금고로 사용하는 Provider 구현체.
 * - repo.private === true 필수 검증 (Public 저장소 차단)
 * - 저장소 미존재 시 비공개 저장소 자동 생성(createIfMissing)
 * - GitHub Git Data API(blobs -> trees -> commits -> refs) 기반 단일 원자적 커밋 및 Optimistic Locking
 */

const { isValidProjectId } = require('../project-identity.cjs');

const DEFAULT_VAULT_REPO_NAME = 'acm-memory-vault';
const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
// 금고 브랜치(프로필) 이름: REST 경로에 그대로 쓰이므로 '/' 없는 보수적 Git ref 규칙만 허용한다.
const BRANCH_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const VAULT_INIT_FILE = '.acm-vault-init';
const VAULT_INIT_CONTENT = 'Agent Context Memory private sync vault\n';
const MAX_BRANCH_PAGES = 10;

function isValidBranchName(name) {
  const s = typeof name === 'string' ? name.trim() : '';
  return BRANCH_NAME_RE.test(s) && !s.includes('..') && !/\.lock$/i.test(s) && !s.endsWith('.');
}

function assertValidBranchName(name) {
  if (!isValidBranchName(name)) {
    const err = new Error(
      `Invalid vault branch name: "${name}" (letters, digits, ".", "_", "-" only; must start with a letter or digit)`
    );
    err.code = 'INVALID_BRANCH_NAME';
    err.branch = name;
    throw err;
  }
  return String(name).trim();
}

function branchError(code, message, branch, repo = null) {
  const err = new Error(message);
  err.code = code;
  err.branch = branch;
  err.repo = repo;
  return err;
}

class GitHubVaultProvider {
  constructor(options = {}) {
    this.name = 'github-vault';
    this.repo = options.repo ? String(options.repo).trim() : null;
    this.branch = options.branch ? String(options.branch).trim() : 'main';
    this.token = options.token ? String(options.token).trim() : '';
    this.apiBaseUrl = String(options.apiBaseUrl || 'https://api.github.com').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this._cachedUser = null;
    this._resolvedRepo = null;
  }

  async request(method, endpoint, body = null) {
    if (!this.token) {
      const err = new Error('GitHub authentication token is required');
      err.code = 'AUTH_REQUIRED';
      throw err;
    }
    if (typeof this.fetchImpl !== 'function') {
      throw new Error('Global fetch API is unavailable in this Node.js runtime');
    }

    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${this.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'agent-context-memory',
    };
    const fetchOpts = { method, headers };
    if (body !== null && body !== undefined) {
      headers['Content-Type'] = 'application/json';
      fetchOpts.body = JSON.stringify(body);
    }

    const url = `${this.apiBaseUrl}${endpoint}`;
    const res = await this.fetchImpl(url, fetchOpts);
    const rawText = await res.text();
    let parsed = {};
    if (rawText && rawText.trim()) {
      try {
        parsed = JSON.parse(rawText);
      } catch (_) {
        parsed = { message: rawText };
      }
    }

    if (!res.ok) {
      const msg = (parsed && parsed.message) || res.statusText || `HTTP ${res.status}`;
      const err = new Error(`GitHub API ${method} ${endpoint} failed (${res.status}): ${msg}`);
      err.status = res.status;
      err.body = parsed;
      err.endpoint = endpoint;
      if (res.status === 401) err.code = 'GITHUB_AUTH_ERROR';
      else if (res.status === 403) err.code = 'GITHUB_FORBIDDEN';
      else if (res.status === 404) err.code = 'GITHUB_NOT_FOUND';
      else if (res.status === 422) err.code = 'GITHUB_UNPROCESSABLE';
      throw err;
    }

    return parsed;
  }

  async getAuthenticatedUser() {
    if (this._cachedUser) return this._cachedUser;
    const data = await this.request('GET', '/user');
    if (!data || !data.login) {
      const err = new Error('Unable to resolve authenticated GitHub user login');
      err.code = 'GITHUB_AUTH_ERROR';
      throw err;
    }
    this._cachedUser = {
      login: String(data.login),
      name: String(data.name || data.login),
      htmlUrl: String(data.html_url || `https://github.com/${data.login}`),
    };
    return this._cachedUser;
  }

  async resolveRepoTarget(rawRepo = null) {
    const candidate = rawRepo !== null && rawRepo !== undefined ? String(rawRepo).trim() : this.repo;
    if (this._resolvedRepo && !rawRepo) {
      return this._resolvedRepo;
    }

    let owner = '';
    let repoName = '';
    if (!candidate) {
      const user = await this.getAuthenticatedUser();
      owner = user.login;
      repoName = DEFAULT_VAULT_REPO_NAME;
    } else if (!candidate.includes('/')) {
      const user = await this.getAuthenticatedUser();
      owner = user.login;
      repoName = candidate;
    } else {
      const parts = candidate.split('/');
      if (parts.length !== 2) {
        const err = new Error(`Invalid GitHub repository slug: "${candidate}" (expected owner/repo)`);
        err.code = 'INVALID_REPO_SLUG';
        throw err;
      }
      owner = parts[0].trim();
      repoName = parts[1].trim().replace(/\.git$/i, '');
    }

    if (!SEGMENT_RE.test(owner) || !SEGMENT_RE.test(repoName)) {
      const err = new Error(`Invalid GitHub repository slug: "${owner}/${repoName}"`);
      err.code = 'INVALID_REPO_SLUG';
      throw err;
    }

    const resolved = {
      owner,
      repo: repoName,
      fullName: `${owner}/${repoName}`,
    };
    if (!rawRepo) {
      this._resolvedRepo = resolved;
      this.repo = resolved.fullName;
    }
    return resolved;
  }

  /**
   * 대상 저장소의 존재와 Private 여부를 검증하고, 없을 경우 정책(createIfMissing)에 따라 비공개 저장소를 생성한다.
   * 기존 저장소가 Public이면 REPO_PUBLIC_FORBIDDEN 오류로 즉시 차단한다.
   */
  async ensurePrivateRepo({ createIfMissing = true, dryRun = false } = {}) {
    const { owner, repo, fullName } = await this.resolveRepoTarget();
    try {
      const repoData = await this.request('GET', `/repos/${owner}/${repo}`);
      if (repoData.private !== true) {
        const err = new Error(
          `Repository "${fullName}" is PUBLIC. ACM requires a strictly PRIVATE repository to protect sensitive work context.`
        );
        err.code = 'REPO_PUBLIC_FORBIDDEN';
        err.repo = fullName;
        throw err;
      }
      return {
        exists: true,
        created: false,
        wouldCreate: false,
        private: true,
        fullName: repoData.full_name || fullName,
        defaultBranch: repoData.default_branch || this.branch,
        htmlUrl: repoData.html_url || `https://github.com/${fullName}`,
      };
    } catch (err) {
      if (err.code === 'REPO_PUBLIC_FORBIDDEN') throw err;
      if (err.status !== 404) throw err;

      if (!createIfMissing) {
        const notFoundErr = new Error(
          `Private repository "${fullName}" does not exist (creation disabled via --no-create-repo).`
        );
        notFoundErr.code = 'REPO_NOT_FOUND';
        notFoundErr.repo = fullName;
        throw notFoundErr;
      }

      if (dryRun) {
        return {
          exists: false,
          created: false,
          wouldCreate: true,
          private: true,
          fullName,
          defaultBranch: this.branch,
          htmlUrl: `https://github.com/${fullName}`,
        };
      }

      const user = await this.getAuthenticatedUser();
      const createBody = {
        name: repo,
        private: true,
        auto_init: true,
        description: 'Agent Context Memory (ACM) private sync vault',
      };

      const isSelfOwned = user.login.toLowerCase() === owner.toLowerCase();
      const createEndpoint = isSelfOwned ? '/user/repos' : `/orgs/${owner}/repos`;

      try {
        const created = await this.request('POST', createEndpoint, createBody);
        return {
          exists: true,
          created: true,
          wouldCreate: false,
          private: true,
          fullName: created.full_name || fullName,
          defaultBranch: created.default_branch || this.branch,
          htmlUrl: created.html_url || `https://github.com/${fullName}`,
        };
      } catch (createErr) {
        const permErr = new Error(
          `Failed to create private repository "${fullName}" (${createErr.status || 'error'}): ${createErr.message}`
        );
        permErr.code =
          createErr.status === 403 || createErr.status === 404
            ? 'REPO_CREATE_FORBIDDEN'
            : createErr.code || 'REPO_CREATE_FAILED';
        permErr.status = createErr.status;
        permErr.repo = fullName;
        throw permErr;
      }
    }
  }

  async verifyPrivateRepo() {
    return this.ensurePrivateRepo({ createIfMissing: false, dryRun: false });
  }

  async testConnection() {
    return this.verifyPrivateRepo();
  }

  async getBranchRef(branch = this.branch) {
    const { owner, repo } = await this.resolveRepoTarget();
    try {
      const refData = await this.request(
        'GET',
        `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`
      );
      if (refData && refData.object && refData.object.sha) {
        return { sha: String(refData.object.sha) };
      }
      return null;
    } catch (err) {
      if (err.status === 404 || err.status === 409) {
        return null;
      }
      throw err;
    }
  }

  async _getTreeRecursive(commitSha) {
    const { owner, repo } = await this.resolveRepoTarget();
    const commit = await this.request('GET', `/repos/${owner}/${repo}/git/commits/${commitSha}`);
    const baseTreeSha = commit && commit.tree && commit.tree.sha;
    const treeData = await this.request(
      'GET',
      `/repos/${owner}/${repo}/git/trees/${baseTreeSha}?recursive=1`
    );
    if (treeData.truncated) throw new Error('Vault 트리 전체를 조회할 수 없습니다.');
    return {
      commitSha,
      baseTreeSha,
      tree: Array.isArray(treeData && treeData.tree) ? treeData.tree : [],
    };
  }

  async _readBlobBuffer(blobSha) {
    const { owner, repo } = await this.resolveRepoTarget();
    const blob = await this.request('GET', `/repos/${owner}/${repo}/git/blobs/${blobSha}`);
    if (blob && blob.encoding === 'base64') {
      return Buffer.from(String(blob.content || '').replace(/\s+/g, ''), 'base64');
    }
    return Buffer.from(String((blob && blob.content) || ''), 'utf-8');
  }

  async listProjects() {
    await this.verifyPrivateRepo();
    const headRef = await this.getBranchRef();
    if (!headRef) return [];

    const treeRes = await this._getTreeRecursive(headRef.sha);
    const projects = [];
    for (const item of treeRes.tree) {
      if (!item || item.type !== 'blob' || !item.path) continue;
      const match = item.path.match(/^projects\/([^/]+)\/manifest\.json$/);
      if (!match) continue;
      try {
        const buf = await this._readBlobBuffer(item.sha);
        const manifest = JSON.parse(buf.toString('utf-8'));
        projects.push({
          projectId: manifest.projectId || match[1],
          revision: Number(manifest.revision) || 0,
          storageProvider: manifest.storageProvider || null,
          updatedAt: manifest.updatedAt || null,
          machineName: manifest.machineName || null,
          includeCustomConfig: Boolean(manifest.includeCustomConfig),
          counts: manifest.counts || null,
        });
      } catch (_) {}
    }

    projects.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return projects;
  }

  async readProject(projectId) {
    if (!isValidProjectId(projectId)) {
      const err = new Error(`Invalid projectId: "${projectId}"`);
      err.code = 'INVALID_PROJECT_ID';
      throw err;
    }

    await this.verifyPrivateRepo();
    const headRef = await this.getBranchRef();
    if (!headRef) return null;

    const treeRes = await this._getTreeRecursive(headRef.sha);
    const prefix = `projects/${projectId}/`;
    const projectBlobs = treeRes.tree.filter(
      (item) => item && item.type === 'blob' && item.path && item.path.startsWith(prefix)
    );

    const manifestItem = projectBlobs.find((item) => item.path === `${prefix}manifest.json`);
    if (!manifestItem) {
      return null;
    }

    const filesMap = {};
    for (const item of projectBlobs) {
      const relName = item.path.slice(prefix.length);
      if (!relName || relName.includes('/')) continue;
      filesMap[relName] = await this._readBlobBuffer(item.sha);
    }

    let manifest;
    try {
      manifest = JSON.parse(filesMap['manifest.json'].toString('utf-8'));
    } catch (err) {
      const parseErr = new Error(`Corrupt remote manifest.json for "${projectId}": ${err.message}`);
      parseErr.code = 'INVALID_MANIFEST';
      throw parseErr;
    }

    return {
      manifest,
      filesMap,
      ref: headRef.sha,
    };
  }

  async _bootstrapBranchIfEmpty(repoMeta) {
    const { owner, repo } = await this.resolveRepoTarget();
    const defaultBranch = (repoMeta && repoMeta.defaultBranch) || this.branch;

    // 1. 기본 브랜치가 이미 존재하면 해당 브랜치 HEAD에서 target branch를 생성한다.
    if (defaultBranch !== this.branch) {
      try {
        const defRef = await this.request(
          'GET',
          `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(defaultBranch)}`
        );
        if (defRef && defRef.object && defRef.object.sha) {
          await this.request('POST', `/repos/${owner}/${repo}/git/refs`, {
            ref: `refs/heads/${this.branch}`,
            sha: defRef.object.sha,
          });
          return { sha: String(defRef.object.sha) };
        }
      } catch (_) {}
    }

    // 2. 빈 저장소(커밋 0개)인 경우 Contents API로 초기 커밋 1회를 생성한다.
    await this.request('PUT', `/repos/${owner}/${repo}/contents/.acm-vault-init`, {
      message: 'chore: initialize acm private sync vault',
      content: Buffer.from('Agent Context Memory private sync vault\n', 'utf-8').toString('base64'),
      branch: this.branch,
    });
    return this.getBranchRef();
  }

  async writeProject(projectId, filesMap, options = {}) {
    if (!isValidProjectId(projectId)) {
      const err = new Error(`Invalid projectId: "${projectId}"`);
      err.code = 'INVALID_PROJECT_ID';
      throw err;
    }

    const { owner, repo, fullName } = await this.resolveRepoTarget();
    const { manifest, expectedRefSha = null, force = false, message } = options;

    const repoMeta = await this.verifyPrivateRepo();
    let headRef = await this.getBranchRef();
    if (!headRef) {
      if (options.requireExistingBranch) throw branchError('PROFILE_NOT_FOUND', '프로필이 삭제되었습니다.', this.branch);
      headRef = await this._bootstrapBranchIfEmpty(repoMeta);
    }
    if (!headRef || !headRef.sha) {
      throw new Error(`Failed to resolve Git branch "${this.branch}" in "${fullName}"`);
    }

    if (!force && expectedRefSha && headRef.sha !== expectedRefSha) {
      const err = new Error(
        `Remote ref conflict for "${fullName}" (${this.branch}): expected ${expectedRefSha}, got ${headRef.sha}`
      );
      err.code = 'CONFLICT';
      err.remoteRef = headRef.sha;
      throw err;
    }

    const treeRes = await this._getTreeRecursive(headRef.sha);
    const prefix = `projects/${projectId}/`;
    const treeEntries = [];

    const sortedNames = Object.keys(filesMap).sort();
    for (const relName of sortedNames) {
      const buf = Buffer.isBuffer(filesMap[relName])
        ? filesMap[relName]
        : Buffer.from(String(filesMap[relName] || ''), 'utf-8');
      const blob = await this.request('POST', `/repos/${owner}/${repo}/git/blobs`, {
        content: buf.toString('base64'),
        encoding: 'base64',
      });
      treeEntries.push({
        path: `${prefix}${relName}`,
        mode: '100644',
        type: 'blob',
        sha: blob.sha,
      });
    }

    const customZipPath = `${prefix}custom-config.zip`;
    const hadCustomZip = treeRes.tree.some(
      (item) => item && item.type === 'blob' && item.path === customZipPath
    );
    if (hadCustomZip && !options.metadataOnly && !filesMap['custom-config.zip']) {
      treeEntries.push({
        path: customZipPath,
        mode: '100644',
        type: 'blob',
        sha: null,
      });
    }

    const newTree = await this.request('POST', `/repos/${owner}/${repo}/git/trees`, {
      base_tree: treeRes.baseTreeSha,
      tree: treeEntries,
    });

    const newCommit = await this.request('POST', `/repos/${owner}/${repo}/git/commits`, {
      message: message || `acm-cloud: sync ${projectId} (rev ${manifest.revision})`,
      tree: newTree.sha,
      parents: [headRef.sha],
    });

    try {
      await this.request(
        'PATCH',
        `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(this.branch)}`,
        {
          sha: newCommit.sha,
          force: Boolean(force),
        }
      );
    } catch (err) {
      if (err.status === 422) {
        err.code = 'CONFLICT';
      }
      throw err;
    }

    return {
      ok: true,
      ref: newCommit.sha,
      revision: Number(manifest.revision),
      repo: fullName,
      branch: this.branch,
    };
  }

  // ------------------------------------------------------------------
  // 금고 브랜치(프로필) 관리
  // ------------------------------------------------------------------

  /**
   * 지정 브랜치에서 프로젝트 슬롯의 manifest.json만 Contents API로 읽는다(슬롯 없으면 null).
   */
  async readProjectManifest(projectId, branch = this.branch) {
    if (!isValidProjectId(projectId)) {
      const err = new Error(`Invalid projectId: "${projectId}"`);
      err.code = 'INVALID_PROJECT_ID';
      throw err;
    }
    const { owner, repo } = await this.resolveRepoTarget();
    let data;
    try {
      data = await this.request(
        'GET',
        `/repos/${owner}/${repo}/contents/projects/${projectId}/manifest.json?ref=${encodeURIComponent(branch)}`
      );
    } catch (err) {
      if (err.status === 404 || err.status === 409) return null;
      throw err;
    }
    if (!data || typeof data.content !== 'string') return null;
    const buf =
      data.encoding === 'base64'
        ? Buffer.from(data.content.replace(/\s+/g, ''), 'base64')
        : Buffer.from(data.content, 'utf-8');
    const manifest = JSON.parse(buf.toString('utf-8'));
    return {
      revision: Number(manifest.revision) || 0,
      updatedAt: manifest.updatedAt || null,
      machineName: manifest.machineName || null,
      storageProvider: manifest.storageProvider || null,
      counts: manifest.counts || null,
    };
  }

  /**
   * 금고 저장소의 브랜치 목록을 반환한다. projectId를 주면 브랜치별 해당 프로젝트 슬롯 정보를 함께 조회한다.
   * filter(branch)를 주면 기본·현재 플래그를 붙인 뒤 슬롯 조회 전에 걸러 불필요한 요청을 줄인다.
   * totalCount는 필터 적용 전 전체 브랜치 수다.
   */
  async listBranches({ projectId = null, filter = null } = {}) {
    const repoMeta = await this.verifyPrivateRepo();
    const { owner, repo, fullName } = await this.resolveRepoTarget();
    const branches = [];
    for (let page = 1; page <= MAX_BRANCH_PAGES; page++) {
      let data;
      try {
        data = await this.request('GET', `/repos/${owner}/${repo}/branches?per_page=100&page=${page}`);
      } catch (err) {
        if (err.status === 404 || err.status === 409) break;
        throw err;
      }
      if (!Array.isArray(data) || data.length === 0) break;
      for (const b of data) {
        if (!b || !b.name) continue;
        branches.push({
          name: String(b.name),
          sha: b.commit && b.commit.sha ? String(b.commit.sha) : null,
          protected: Boolean(b.protected),
        });
      }
      if (data.length < 100) break;
    }

    const defaultBranch = repoMeta.defaultBranch || null;
    const totalCount = branches.length;
    for (const b of branches) {
      b.isDefault = b.name === defaultBranch;
      b.current = b.name === this.branch;
    }
    const visible = typeof filter === 'function' ? branches.filter((b) => filter(b)) : branches;
    for (const b of visible) {
      b.slot = null;
      if (projectId) {
        try {
          b.slot = await this.readProjectManifest(projectId, b.name);
        } catch (err) {
          b.slotError = err.message;
        }
      }
    }
    visible.sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return { repo: fullName, defaultBranch, totalCount, branches: visible };
  }

  /**
   * 부모 없는 초기 커밋(.acm-vault-init 1개)을 만들어 SHA를 반환한다. 빈 브랜치 생성과 브랜치 전체 리셋에 쓴다.
   */
  async _createInitCommit(message) {
    const { owner, repo } = await this.resolveRepoTarget();
    const blob = await this.request('POST', `/repos/${owner}/${repo}/git/blobs`, {
      content: Buffer.from(VAULT_INIT_CONTENT, 'utf-8').toString('base64'),
      encoding: 'base64',
    });
    const tree = await this.request('POST', `/repos/${owner}/${repo}/git/trees`, {
      tree: [{ path: VAULT_INIT_FILE, mode: '100644', type: 'blob', sha: blob.sha }],
    });
    const commit = await this.request('POST', `/repos/${owner}/${repo}/git/commits`, {
      message,
      tree: tree.sha,
      parents: [],
    });
    return String(commit.sha);
  }

  /**
   * 새 브랜치를 만든다. 기본은 from(미지정 시 현재 브랜치) HEAD 복제, empty면 빈 초기 커밋에서 시작한다.
   */
  async createBranch(name, { from = null, empty = false, dryRun = false } = {}) {
    const branch = assertValidBranchName(name);
    const { owner, repo, fullName } = await this.resolveRepoTarget();
    await this.verifyPrivateRepo();

    if (await this.getBranchRef(branch)) {
      throw branchError('BRANCH_EXISTS', `Vault branch "${branch}" already exists in "${fullName}"`, branch, fullName);
    }

    let source = null;
    let sourceSha = null;
    if (!empty) {
      source = assertValidBranchName(from || this.branch);
      const srcRef = await this.getBranchRef(source);
      if (!srcRef) {
        throw branchError('BRANCH_NOT_FOUND', `Source vault branch "${source}" does not exist in "${fullName}"`, source, fullName);
      }
      sourceSha = srcRef.sha;
    }

    if (dryRun) {
      return { branch, from: source, empty: Boolean(empty), sha: sourceSha, created: false, wouldCreate: true };
    }

    const sha = empty ? await this._createInitCommit(`chore: create empty acm vault branch ${branch}`) : sourceSha;
    await this.request('POST', `/repos/${owner}/${repo}/git/refs`, {
      ref: `refs/heads/${branch}`,
      sha,
    });
    return { branch, from: source, empty: Boolean(empty), sha, created: true, wouldCreate: false };
  }

  async readProfileName(projectId, sha) {
    const { tree } = await this._getTreeRecursive(sha);
    const file = tree.find(item => item.path === `projects/${projectId}/profile.json`);
    return file ? JSON.parse(await this._readBlobBuffer(file.sha)).displayName : null;
  }

  async saveProfile(projectId, displayName) {
    const ref = await this.getBranchRef();
    if (!ref) throw branchError('BRANCH_NOT_FOUND', '프로필 브랜치가 없습니다.', this.branch);
    return this.writeProject(projectId, { 'profile.json': JSON.stringify({ displayName }) }, {
      metadataOnly: true, expectedRefSha: ref.sha, manifest: { revision: 0 },
      message: `acm-cloud: ${projectId} 프로필 표시 이름 저장`,
    });
  }

  // 공통 프로필 삭제는 기본 브랜치뿐 아니라 다른 프로젝트와 공유하는 브랜치도 보호한다.
  async deleteBranch(name, { dryRun = false, onlyProject = null } = {}) {
    const branch = assertValidBranchName(name);
    const { owner, repo, fullName } = await this.resolveRepoTarget();
    const repoMeta = await this.verifyPrivateRepo();
    if (branch === repoMeta.defaultBranch) {
      throw branchError(
        'BRANCH_IS_DEFAULT',
        `Cannot delete "${branch}": it is the default branch of "${fullName}"`,
        branch
      );
    }
    const ref = await this.getBranchRef(branch);
    if (!ref) {
      throw branchError('BRANCH_NOT_FOUND', `Vault branch "${branch}" does not exist in "${fullName}"`, branch, fullName);
    }
    if (onlyProject) {
      const { tree } = await this._getTreeRecursive(ref.sha);
      if (tree.some(item => item.type !== 'tree' && item.path !== VAULT_INIT_FILE &&
          !item.path.startsWith(`projects/${onlyProject}/`))) {
        throw branchError('PROFILE_SHARED_BRANCH', '다른 데이터가 있는 브랜치는 삭제할 수 없습니다.', branch);
      }
    }
    if (!dryRun) {
      await this.request('DELETE', `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branch)}`);
    }
    return { branch, sha: ref.sha, deleted: !dryRun };
  }

  /**
   * 브랜치를 리셋한다.
   * - scope 'project': projects/<projectId>/ 슬롯 파일만 삭제하는 커밋(이력 보존, fast-forward)
   * - scope 'all'    : 브랜치를 빈 초기 커밋으로 강제 재설정(해당 브랜치의 모든 프로젝트·이력 제거)
   */
  async resetBranch(name, { scope = 'project', projectId = null, dryRun = false } = {}) {
    const branch = assertValidBranchName(name);
    const { owner, repo, fullName } = await this.resolveRepoTarget();
    await this.verifyPrivateRepo();
    const ref = await this.getBranchRef(branch);
    if (!ref) {
      throw branchError('BRANCH_NOT_FOUND', `Vault branch "${branch}" does not exist in "${fullName}"`, branch, fullName);
    }

    const treeRes = await this._getTreeRecursive(ref.sha);
    const blobs = treeRes.tree.filter((item) => item && item.type === 'blob' && item.path);

    if (scope === 'all') {
      const projectIds = Array.from(
        new Set(
          blobs
            .map((item) => (item.path.match(/^projects\/([^/]+)\//) || [])[1])
            .filter(Boolean)
        )
      ).sort();
      if (dryRun) {
        return { branch, scope, changed: true, removedProjects: projectIds, removedFiles: blobs.length, ref: ref.sha };
      }
      const sha = await this._createInitCommit(`chore: reset acm vault branch ${branch}`);
      await this.request('PATCH', `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branch)}`, {
        sha,
        force: true,
      });
      return { branch, scope, changed: true, removedProjects: projectIds, removedFiles: blobs.length, ref: sha };
    }

    if (!isValidProjectId(projectId)) {
      const err = new Error(`Invalid projectId: "${projectId}"`);
      err.code = 'INVALID_PROJECT_ID';
      throw err;
    }
    const prefix = `projects/${projectId}/`;
    const slotBlobs = blobs.filter((item) => item.path.startsWith(prefix) && item.path !== prefix + 'profile.json');
    if (slotBlobs.length === 0 || dryRun) {
      return {
        branch,
        scope,
        projectId,
        changed: slotBlobs.length > 0,
        removedFiles: slotBlobs.length,
        ref: ref.sha,
      };
    }

    const newTree = await this.request('POST', `/repos/${owner}/${repo}/git/trees`, {
      base_tree: treeRes.baseTreeSha,
      tree: slotBlobs.map((item) => ({ path: item.path, mode: '100644', type: 'blob', sha: null })),
    });
    const newCommit = await this.request('POST', `/repos/${owner}/${repo}/git/commits`, {
      message: `acm-cloud: reset ${projectId} slot`,
      tree: newTree.sha,
      parents: [ref.sha],
    });
    try {
      await this.request('PATCH', `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branch)}`, {
        sha: newCommit.sha,
        force: false,
      });
    } catch (err) {
      if (err.status === 422) err.code = 'CONFLICT';
      throw err;
    }
    return {
      branch,
      scope,
      projectId,
      changed: true,
      removedFiles: slotBlobs.length,
      ref: newCommit.sha,
    };
  }
}

module.exports = {
  GitHubVaultProvider,
  DEFAULT_VAULT_REPO_NAME,
  isValidBranchName,
};
