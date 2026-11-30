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

  async getBranchRef() {
    const { owner, repo } = await this.resolveRepoTarget();
    try {
      const refData = await this.request(
        'GET',
        `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(this.branch)}`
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
    if (hadCustomZip && !filesMap['custom-config.zip']) {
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
}

module.exports = {
  GitHubVaultProvider,
  DEFAULT_VAULT_REPO_NAME,
};
