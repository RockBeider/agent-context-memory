/**
 * scripts/acm/cloud/credentials.cjs
 *
 * 프로젝트 디렉터리 외부(~/.acm/)에 클라우드 인증 토큰과 머신별 로컬 경로 설정을 격리 저장·조회한다.
 * ACM_HOME 환경변수를 통해 테스트 및 사용자 지정 홈 경로를 지원한다.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function getAcmHomeDir(env = process.env) {
  if (env && typeof env.ACM_HOME === 'string' && env.ACM_HOME.trim()) {
    return path.resolve(env.ACM_HOME.trim());
  }
  return path.join(os.homedir(), '.acm');
}

function getCredentialsPath(env = process.env) {
  return path.join(getAcmHomeDir(env), 'credentials.json');
}

function getMachineConfigPath(env = process.env) {
  return path.join(getAcmHomeDir(env), 'machine.json');
}

function writeJsonAtomicSecure(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch (_) {}

  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const payload = JSON.stringify(data, null, 2) + '\n';
  try {
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
    try {
      fs.chmodSync(filePath, 0o600);
    } catch (_) {}
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch (_) {}
    }
    throw err;
  }
}

function loadCredentials(options = {}) {
  const credPath = getCredentialsPath(options.env);
  if (!fs.existsSync(credPath)) {
    return { version: 1, providers: {} };
  }
  const raw = fs.readFileSync(credPath, 'utf-8');
  if (!raw.trim()) {
    return { version: 1, providers: {} };
  }
  const parsed = JSON.parse(raw);
  return {
    version: Number(parsed && parsed.version) || 1,
    providers: isPlainObject(parsed && parsed.providers) ? { ...parsed.providers } : {},
  };
}

function saveCredentials(data, options = {}) {
  const credPath = getCredentialsPath(options.env);
  const normalized = {
    version: 1,
    providers: isPlainObject(data && data.providers) ? { ...data.providers } : {},
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomicSecure(credPath, normalized);
  return normalized;
}

function getProviderCredentials(provider, options = {}) {
  const name = String(provider || '').trim().toLowerCase();
  if (!name) return null;
  const creds = loadCredentials(options);
  return isPlainObject(creds.providers[name]) ? { ...creds.providers[name] } : null;
}

function setProviderCredentials(provider, payload, options = {}) {
  const name = String(provider || '').trim().toLowerCase();
  if (!name) {
    throw new Error('Provider name is required for credentials');
  }
  const creds = loadCredentials(options);
  creds.providers[name] = {
    ...(isPlainObject(payload) ? payload : {}),
    updatedAt: new Date().toISOString(),
  };
  saveCredentials(creds, options);
  return creds.providers[name];
}

/**
 * 기존 Provider 인증 정보를 유지한 채 일부 필드만 갱신한다(예: Google refresh token 순환).
 */
function patchProviderCredentials(provider, patch, options = {}) {
  const existing = getProviderCredentials(provider, options) || {};
  return setProviderCredentials(provider, { ...existing, ...(isPlainObject(patch) ? patch : {}) }, options);
}

function clearProviderCredentials(provider = null, options = {}) {
  const credPath = getCredentialsPath(options.env);
  if (!provider) {
    if (fs.existsSync(credPath)) {
      fs.unlinkSync(credPath);
    }
    return { cleared: true, provider: null };
  }
  const name = String(provider).trim().toLowerCase();
  const creds = loadCredentials(options);
  const existed = Boolean(creds.providers[name]);
  delete creds.providers[name];
  if (Object.keys(creds.providers).length === 0) {
    if (fs.existsSync(credPath)) {
      fs.unlinkSync(credPath);
    }
  } else {
    saveCredentials(creds, options);
  }
  return { cleared: existed, provider: name };
}

function detectGhAuthToken(options = {}) {
  const env = options.env || process.env;
  if (options.skipGhCli || String(env.ACM_SKIP_GH_CLI || '').trim() === '1') {
    return null;
  }
  try {
    const res = spawnSync('gh', ['auth', 'token'], {
      encoding: 'utf-8',
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 4000,
      env,
    });
    if (!res.error && res.status === 0 && res.stdout) {
      const token = String(res.stdout).trim();
      if (token) {
        return { token, source: 'gh-cli' };
      }
    }
  } catch (_) {}
  return null;
}

/**
 * GitHub 인증 토큰을 우선순위대로 조회한다:
 * 1) 명시 인자 -> 2) ACM_GITHUB_TOKEN -> 3) GITHUB_TOKEN -> 4) ~/.acm/credentials.json -> 5) gh auth token
 */
function resolveGitHubToken(options = {}) {
  const env = options.env || process.env;
  if (typeof options.token === 'string' && options.token.trim()) {
    return { token: options.token.trim(), source: 'explicit' };
  }
  if (typeof env.ACM_GITHUB_TOKEN === 'string' && env.ACM_GITHUB_TOKEN.trim()) {
    return { token: env.ACM_GITHUB_TOKEN.trim(), source: 'env:ACM_GITHUB_TOKEN' };
  }
  if (typeof env.GITHUB_TOKEN === 'string' && env.GITHUB_TOKEN.trim()) {
    return { token: env.GITHUB_TOKEN.trim(), source: 'env:GITHUB_TOKEN' };
  }
  try {
    const stored = getProviderCredentials('github-vault', options);
    if (stored && typeof stored.token === 'string' && stored.token.trim()) {
      return { token: stored.token.trim(), source: 'credentials-file' };
    }
  } catch (_) {}

  return detectGhAuthToken(options);
}

function loadMachineConfig(options = {}) {
  const machinePath = getMachineConfigPath(options.env);
  if (!fs.existsSync(machinePath)) {
    return { version: 1, machineName: os.hostname(), projects: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(machinePath, 'utf-8'));
    return {
      version: Number(parsed && parsed.version) || 1,
      machineName: (parsed && parsed.machineName) || os.hostname(),
      projects: isPlainObject(parsed && parsed.projects) ? { ...parsed.projects } : {},
    };
  } catch (_) {
    return { version: 1, machineName: os.hostname(), projects: {} };
  }
}

function saveMachineConfig(data, options = {}) {
  const machinePath = getMachineConfigPath(options.env);
  const normalized = {
    version: 1,
    machineName: (data && data.machineName) || os.hostname(),
    projects: isPlainObject(data && data.projects) ? { ...data.projects } : {},
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomicSecure(machinePath, normalized);
  return normalized;
}

function getMachineProjectConfig(projectId, options = {}) {
  if (!projectId) return null;
  const cfg = loadMachineConfig(options);
  return isPlainObject(cfg.projects[projectId]) ? { ...cfg.projects[projectId] } : null;
}

function setMachineProjectConfig(projectId, patch, options = {}) {
  if (!projectId) {
    throw new Error('projectId is required');
  }
  const cfg = loadMachineConfig(options);
  const existing = isPlainObject(cfg.projects[projectId]) ? cfg.projects[projectId] : {};
  cfg.projects[projectId] = {
    ...existing,
    ...(isPlainObject(patch) ? patch : {}),
    updatedAt: new Date().toISOString(),
  };
  saveMachineConfig(cfg, options);
  return cfg.projects[projectId];
}

function removeMachineProjectConfig(projectId, options = {}) {
  if (!projectId) return false;
  const cfg = loadMachineConfig(options);
  if (!cfg.projects[projectId]) return false;
  delete cfg.projects[projectId];
  saveMachineConfig(cfg, options);
  return true;
}

module.exports = {
  getAcmHomeDir,
  getCredentialsPath,
  getMachineConfigPath,
  writeJsonAtomicSecure,
  loadCredentials,
  saveCredentials,
  getProviderCredentials,
  setProviderCredentials,
  patchProviderCredentials,
  clearProviderCredentials,
  detectGhAuthToken,
  resolveGitHubToken,
  loadMachineConfig,
  saveMachineConfig,
  getMachineProjectConfig,
  setMachineProjectConfig,
  removeMachineProjectConfig,
};
