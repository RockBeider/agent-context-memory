/**
 * scripts/acm/cloud/project-identity.cjs
 *
 * 회사/집 PC 간 OS 경로가 달라도 동일 프로젝트를 안정적으로 식별하기 위해
 * Git origin URL 정규화 해시 또는 비-Git 로컬 디렉터리 기반 projectId를 생성·검증한다.
 */

const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { generateShortCode, SHORT_ID_LENGTH } = require('../storage/id-utils.cjs');
const checkGitMod = require('../check-git.cjs');

const PROFILE_CODE_RE = new RegExp(`^[A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]{${SHORT_ID_LENGTH - 1}}$`);

function isProfileId(id) {
  return typeof id === 'string' && PROFILE_CODE_RE.test(id);
}

/**
 * SSH/HTTPS/인증정보가 포함된 Git 원격 URL을 `host/owner/repo` 소문자 형태로 정규화한다.
 */
function normalizeGitRemoteUrl(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return '';

  let host = '';
  let repoPath = '';

  const scpMatch = raw.match(/^[^@\s/]+@([^:/\s]+):(.+)$/);
  if (scpMatch && !raw.includes('://')) {
    host = scpMatch[1];
    repoPath = scpMatch[2];
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) {
    try {
      const parsed = new URL(raw);
      host = parsed.hostname || '';
      repoPath = parsed.pathname || '';
    } catch (_) {
      repoPath = raw;
    }
  } else {
    repoPath = raw.replace(/\\/g, '/');
  }

  const cleanHost = String(host || '').trim().toLowerCase();
  let cleanPath = String(repoPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .toLowerCase();

  if (cleanHost && cleanPath) {
    return `${cleanHost}/${cleanPath}`;
  }
  return cleanHost || cleanPath;
}

function slugifyName(name) {
  const slug = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || 'project';
}

function isValidProjectId(id) {
  if (typeof id !== 'string') return false;
  const trimmed = id.trim();
  if (!trimmed || trimmed.includes('..')) return false;
  return /^[a-z0-9][a-z0-9._-]{1,79}$/.test(trimmed);
}

function getGitOriginUrl(rootDir) {
  if (typeof checkGitMod.readGitRemoteUrlFast === 'function') {
    const fast = checkGitMod.readGitRemoteUrlFast(rootDir, 'origin');
    if (fast !== undefined) {
      return fast;
    }
  }
  try {
    const gitBin =
      typeof checkGitMod.resolveGitExecutable === 'function'
        ? checkGitMod.resolveGitExecutable()
        : 'git';
    const res = spawnSync(gitBin, ['remote', 'get-url', 'origin'], {
      cwd: path.resolve(rootDir || process.cwd()),
      encoding: 'utf-8',
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat' },
    });
    if (!res.error && res.status === 0 && res.stdout) {
      const out = String(res.stdout).trim();
      return out || null;
    }
  } catch (_) {}
  return null;
}

/**
 * 프로젝트의 온라인 동기화 식별자(projectId)를 결정한다.
 * 우선순위: config.online.projectId -> 정규화 Git origin 해시 -> 디렉터리명 + 단축코드
 */
function deriveProjectId(rootDir, config = null) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const configured = config && config.online && config.online.projectId;
  if (typeof configured === 'string' && isValidProjectId(configured)) {
    return {
      projectId: configured.trim(),
      source: 'config',
      normalizedRemote: null,
    };
  }

  const originUrl = getGitOriginUrl(resolvedRoot);
  if (originUrl) {
    const normalizedRemote = normalizeGitRemoteUrl(originUrl);
    if (normalizedRemote) {
      const segments = normalizedRemote.split('/').filter(Boolean);
      const baseName = segments.length > 0 ? segments[segments.length - 1] : path.basename(resolvedRoot);
      const hash = crypto.createHash('sha256').update(normalizedRemote).digest('hex').slice(0, 8);
      return {
        projectId: `${slugifyName(baseName)}-${hash}`,
        source: 'git-remote',
        normalizedRemote,
      };
    }
  }

  const dirSlug = slugifyName(path.basename(resolvedRoot));
  const suffix = generateShortCode('P').slice(2).toLowerCase();
  return {
    projectId: `${dirSlug}-${suffix}`,
    source: 'local-dir',
    normalizedRemote: null,
  };
}

module.exports = {
  normalizeGitRemoteUrl,
  slugifyName,
  isValidProjectId,
  isProfileId,
  getGitOriginUrl,
  deriveProjectId,
};
