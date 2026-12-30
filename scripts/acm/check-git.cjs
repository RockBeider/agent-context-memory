#!/usr/bin/env node
/**
 * scripts/check-git.cjs
 *
 * Diagnoses system Git availability and whether the target directory is a Git repository,
 * providing non-blocking guidance in the active language.
 */

const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');
const { spawnSync } = require('child_process');
const { createTranslator, resolveLanguage, parseLangFlag } = require('./i18n.cjs');

let cachedGitExecutable = null; // { pathKey, gitBin }
let cachedGitBinary = null; // { pathKey, available, version, gitBin }

/**
 * Windows 환경에서 cmd/git.exe 래퍼 대신 mingw64/bin/git.exe를 직접 탐색해 2중 스폰을 제거한다.
 */
function resolveGitExecutable() {
  const pathKey = process.env.PATH || process.env.Path || '';
  if (cachedGitExecutable && cachedGitExecutable.pathKey === pathKey) {
    return cachedGitExecutable.gitBin;
  }

  if (process.env.ACM_GIT_BIN_CACHE) {
    try {
      const parsed = JSON.parse(process.env.ACM_GIT_BIN_CACHE);
      if (parsed && parsed.pathKey === pathKey && typeof parsed.gitBin === 'string' && parsed.gitBin) {
        if (parsed.gitBin === 'git' || fs.existsSync(parsed.gitBin)) {
          cachedGitExecutable = { pathKey, gitBin: parsed.gitBin };
          return parsed.gitBin;
        }
      }
    } catch (_) {}
  }

  let resolved = 'git';
  if (process.platform === 'win32' && pathKey) {
    const entries = pathKey.split(path.delimiter);
    for (const rawEntry of entries) {
      const dir = String(rawEntry || '').trim().replace(/^"+|"+$/g, '');
      if (!dir) continue;
      const candidate = path.join(dir, 'git.exe');
      try {
        if (!fs.statSync(candidate).isFile()) continue;
      } catch (_) {
        continue;
      }
      if (path.basename(dir).toLowerCase() === 'cmd') {
        const mingwCandidate = path.resolve(dir, '..', 'mingw64', 'bin', 'git.exe');
        try {
          if (fs.statSync(mingwCandidate).isFile()) {
            resolved = mingwCandidate;
            break;
          }
        } catch (_) {}
      }
      resolved = candidate;
      break;
    }
  }

  cachedGitExecutable = { pathKey, gitBin: resolved };
  return resolved;
}

function detectGitBinary() {
  const pathKey = process.env.PATH || process.env.Path || '';
  if (cachedGitBinary && cachedGitBinary.pathKey === pathKey) {
    return cachedGitBinary;
  }

  if (process.env.ACM_GIT_BIN_CACHE) {
    try {
      const parsed = JSON.parse(process.env.ACM_GIT_BIN_CACHE);
      if (parsed && parsed.pathKey === pathKey && typeof parsed.available === 'boolean') {
        const cachedBin =
          typeof parsed.gitBin === 'string' && parsed.gitBin && (parsed.gitBin === 'git' || fs.existsSync(parsed.gitBin))
            ? parsed.gitBin
            : resolveGitExecutable();
        cachedGitBinary = {
          pathKey,
          available: parsed.available,
          version: parsed.version || null,
          gitBin: cachedBin,
          denied: parsed.denied === true,
        };
        cachedGitExecutable = { pathKey, gitBin: cachedBin };
        return cachedGitBinary;
      }
    } catch (_) {}
  }

  const gitBin = resolveGitExecutable();
  const res = spawnSync(gitBin, ['--version'], {
    encoding: 'utf-8',
    shell: false,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const available = !res.error && res.status === 0;
  const version = available ? String(res.stdout || '').trim() || null : null;
  // 에이전트 샌드박스처럼 Git은 있지만 실행이 거부되는 경우를 Git이 없는 경우와 구분한다.
  const denied = Boolean(res.error && ['EPERM', 'EACCES'].includes(res.error.code));
  cachedGitBinary = { pathKey, available, version, gitBin, denied };
  try {
    process.env.ACM_GIT_BIN_CACHE = JSON.stringify(cachedGitBinary);
  } catch (_) {}
  return cachedGitBinary;
}

/**
 * 상위 디렉터리를 순회하여 .git 디렉터리 및 worktree/submodule commonDir을 FS로 즉시 해석한다.
 */
function resolveGitDirsFast(startDir) {
  let cur = path.resolve(startDir || process.cwd());
  while (true) {
    const candidate = path.join(cur, '.git');
    try {
      const stat = fs.statSync(candidate);
      if (stat.isDirectory()) {
        return { toplevel: cur, gitDir: candidate, commonDir: candidate };
      }
      if (stat.isFile()) {
        const content = fs.readFileSync(candidate, 'utf-8');
        const match = content.match(/^\s*gitdir:\s*(.+?)\s*$/im);
        if (match && match[1]) {
          const gitDir = path.resolve(cur, match[1].trim());
          let commonDir = gitDir;
          const commonDirFile = path.join(gitDir, 'commondir');
          try {
            const rawCommon = fs.readFileSync(commonDirFile, 'utf-8').trim();
            if (rawCommon) {
              commonDir = path.resolve(gitDir, rawCommon);
            }
          } catch (_) {}
          return { toplevel: cur, gitDir, commonDir };
        }
      }
    } catch (_) {}
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

/**
 * Git 저장소 최상위 경로를 FS Fast-Path로 반환한다(GIT_DIR/GIT_WORK_TREE 지정 시에만 git 호출).
 */
function resolveGitToplevelFast(startDir = process.cwd()) {
  const fallbackRoot = path.resolve(startDir || process.cwd());
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE) {
    const res = spawnSync(resolveGitExecutable(), ['rev-parse', '--show-toplevel'], {
      cwd: fallbackRoot,
      encoding: 'utf-8',
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (!res.error && res.status === 0 && res.stdout && res.stdout.trim()) {
      return path.resolve(res.stdout.trim());
    }
    return fallbackRoot;
  }
  const dirs = resolveGitDirsFast(fallbackRoot);
  return dirs ? dirs.toplevel : fallbackRoot;
}

/**
 * 임의의 gitDir/commonDir에서 표준 loose/packed ref를 FS로 즉시 조회한다.
 */
function resolveGitRefInGitDirFast(gitDir, commonDir, refName) {
  if (!gitDir || !refName || typeof refName !== 'string') return null;
  const trimmed = refName.trim();
  if (!trimmed) return null;
  if (!/^(HEAD|refs\/)/.test(trimmed) || /[\^~:@{]/.test(trimmed)) return undefined;

  const effectiveCommonDir = commonDir || gitDir;
  if (
    fs.existsSync(path.join(effectiveCommonDir, 'reftable')) ||
    fs.existsSync(path.join(gitDir, 'reftable'))
  ) {
    return undefined;
  }

  let targetRef = trimmed;
  for (let depth = 0; depth < 5; depth++) {
    const segs = targetRef.split('/');
    const baseDirs = gitDir === effectiveCommonDir ? [gitDir] : [gitDir, effectiveCommonDir];
    let rawRef = null;
    for (const base of baseDirs) {
      const refPath = path.join(base, ...segs);
      try {
        const st = fs.statSync(refPath);
        if (st.isFile()) {
          rawRef = fs.readFileSync(refPath, 'utf-8').trim();
          break;
        }
      } catch (_) {}
    }

    if (rawRef !== null) {
      if (rawRef.startsWith('ref:')) {
        const nextRef = rawRef.slice(4).trim();
        if (!nextRef) return null;
        targetRef = nextRef;
        continue;
      }
      if (/^[0-9a-f]{40}$/i.test(rawRef)) {
        return rawRef.toLowerCase();
      }
      return undefined;
    }

    // loose ref가 없으면 packed-refs 확인
    const packedPath = path.join(effectiveCommonDir, 'packed-refs');
    if (fs.existsSync(packedPath)) {
      try {
        const packedRaw = fs.readFileSync(packedPath, 'utf-8');
        const suffix = ` ${targetRef}`;
        for (const rawLine of packedRaw.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || line.startsWith('#') || line.startsWith('^')) continue;
          if (line.endsWith(suffix)) {
            const sha = line.slice(0, line.length - suffix.length).trim();
            if (/^[0-9a-f]{40}$/i.test(sha)) {
              return sha.toLowerCase();
            }
          }
        }
      } catch (_) {
        return undefined;
      }
    }
    return null;
  }

  return undefined;
}

/**
 * 표준 loose/packed ref를 FS로 즉시 조회한다. 해석 불가/비표준 환경(reftable 등)이면 undefined를 반환한다.
 */
function resolveGitRefFast(startDir, refName) {
  if (!refName || typeof refName !== 'string') return null;
  const trimmed = refName.trim();
  if (!trimmed) return null;
  if (process.env.GIT_DIR || process.env.GIT_COMMON_DIR) return undefined;
  if (!/^(HEAD|refs\/)/.test(trimmed) || /[\^~:@{]/.test(trimmed)) return undefined;

  const dirs = resolveGitDirsFast(startDir);
  if (!dirs) return null;

  return resolveGitRefInGitDirFast(dirs.gitDir, dirs.commonDir, trimmed);
}

/**
 * 로컬 디렉터리 리모트(file:// 또는 디스크 경로)인지 검증하고 안전 가드를 통과한 gitDir 정보를 반환한다.
 */
function resolveLocalRemoteGitDir(startDir, remoteName = 'origin') {
  if (process.env.ACM_DISABLE_LOCAL_REMOTE_FASTPATH === '1') return null;
  if (
    process.env.GIT_DIR ||
    process.env.GIT_COMMON_DIR ||
    process.env.GIT_OBJECT_DIRECTORY ||
    process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES
  ) {
    return null;
  }

  const localDirs = resolveGitDirsFast(startDir);
  if (!localDirs) return null;

  const rawUrl = readGitRemoteUrlFast(startDir, remoteName);
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmedUrl = rawUrl.trim();
  if (!trimmedUrl) return null;

  let candidatePath = trimmedUrl;
  if (/^file:\/\//i.test(trimmedUrl)) {
    try {
      candidatePath = fileURLToPath(trimmedUrl);
    } catch (_) {
      return null;
    }
  } else if (!/^[A-Za-z]:[\\/]/.test(trimmedUrl)) {
    if (/^[A-Za-z0-9+.-]+:\/\//.test(trimmedUrl) || /^[^/\\]+@[^:/\\]+:/.test(trimmedUrl)) {
      return null;
    }
  }

  const remotePath = path.isAbsolute(candidatePath)
    ? path.resolve(candidatePath)
    : path.resolve(localDirs.toplevel, candidatePath);
  if (!fs.existsSync(remotePath)) return null;

  let remoteGitDir = null;
  let isBare = false;
  const dotGitPath = path.join(remotePath, '.git');
  try {
    if (fs.existsSync(dotGitPath) && fs.statSync(dotGitPath).isDirectory()) {
      remoteGitDir = dotGitPath;
      isBare = false;
    } else if (
      fs.existsSync(path.join(remotePath, 'HEAD')) &&
      fs.existsSync(path.join(remotePath, 'objects')) &&
      fs.existsSync(path.join(remotePath, 'refs'))
    ) {
      remoteGitDir = remotePath;
      isBare = true;
    }
  } catch (_) {
    return null;
  }
  if (!remoteGitDir) return null;

  const guardTargets = [localDirs.gitDir, localDirs.commonDir, remoteGitDir];
  for (const gDir of guardTargets) {
    if (
      fs.existsSync(path.join(gDir, 'reftable')) ||
      fs.existsSync(path.join(gDir, 'shallow')) ||
      fs.existsSync(path.join(gDir, 'objects', 'info', 'alternates'))
    ) {
      return null;
    }
  }

  return {
    localDirs,
    remoteGitDir,
    remotePath,
    isBare,
  };
}

/**
 * 불변 Git loose/pack 오브젝트를 대상 저장소로 누락분만 증분 복사한다.
 */
function copyGitObjectsIncremental(srcObjectsDir, dstObjectsDir) {
  if (!srcObjectsDir || !dstObjectsDir || !fs.existsSync(srcObjectsDir)) return;
  fs.mkdirSync(dstObjectsDir, { recursive: true });

  const entries = fs.readdirSync(srcObjectsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const isLooseBucket = /^[0-9a-f]{2}$/i.test(entry.name);
    const isPackDir = entry.name === 'pack';
    if (!isLooseBucket && !isPackDir) continue;

    const srcSub = path.join(srcObjectsDir, entry.name);
    const dstSub = path.join(dstObjectsDir, entry.name);
    fs.mkdirSync(dstSub, { recursive: true });

    let files = fs.readdirSync(srcSub);
    if (isPackDir && files.length > 1) {
      // Git은 .idx보다 .pack 데이터가 먼저 존재해야 일관성을 유지한다
      files = files.slice().sort((a, b) => (a.endsWith('.idx') ? 1 : 0) - (b.endsWith('.idx') ? 1 : 0));
    }

    for (const fileName of files) {
      const srcFile = path.join(srcSub, fileName);
      const dstFile = path.join(dstSub, fileName);
      if (fs.existsSync(dstFile)) continue;
      try {
        if (!fs.statSync(srcFile).isFile()) continue;
        fs.copyFileSync(srcFile, dstFile);
      } catch (err) {
        if (err && err.code === 'EEXIST') continue;
        throw err;
      }
    }
  }
}

/**
 * 임시 파일 + rename으로 loose ref를 원자적으로 기록한다.
 */
function writeLooseRefAtomic(gitDir, refName, sha) {
  if (!/^[0-9a-f]{40}$/i.test(String(sha || ''))) {
    throw new Error(`Invalid Git SHA for ref "${refName}": ${sha}`);
  }
  const refPath = path.join(gitDir, ...String(refName).split('/'));
  fs.mkdirSync(path.dirname(refPath), { recursive: true });
  const tmpPath = `${refPath}.acm-tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  fs.writeFileSync(tmpPath, `${sha.toLowerCase()}\n`, 'utf-8');
  fs.renameSync(tmpPath, refPath);
}

function hasRemoteServerHooks(remoteGitDir) {
  const hookNames = ['pre-receive', 'update', 'post-receive', 'proc-receive'];
  for (const name of hookNames) {
    const hookPath = path.join(remoteGitDir, 'hooks', name);
    try {
      if (fs.existsSync(hookPath) && fs.statSync(hookPath).isFile()) {
        return true;
      }
    } catch (_) {}
  }
  return false;
}

function isNonBareCheckedOutBranch(remoteGitDir, branch) {
  try {
    const headRaw = fs.readFileSync(path.join(remoteGitDir, 'HEAD'), 'utf-8').trim();
    return headRaw === `ref: refs/heads/${branch}`;
  } catch (_) {
    return true;
  }
}

/**
 * 로컬 디렉터리 리모트에서 대상 브랜치를 MSYS2 sh.exe transport 스폰 없이 고속 fetch 한다.
 */
function fetchLocalRemoteBranchFast(startDir, remoteName, branch) {
  const info = resolveLocalRemoteGitDir(startDir, remoteName);
  if (!info) return null;

  const remoteSha = resolveGitRefInGitDirFast(info.remoteGitDir, info.remoteGitDir, `refs/heads/${branch}`);
  if (remoteSha === undefined) return null;

  if (!remoteSha) {
    return {
      handled: true,
      remoteConfigured: true,
      remoteRefExists: false,
      remoteSha: null,
    };
  }

  copyGitObjectsIncremental(
    path.join(info.remoteGitDir, 'objects'),
    path.join(info.localDirs.commonDir, 'objects')
  );
  writeLooseRefAtomic(info.localDirs.commonDir, `refs/remotes/${remoteName}/${branch}`, remoteSha);

  return {
    handled: true,
    remoteConfigured: true,
    remoteRefExists: true,
    remoteSha,
  };
}

/**
 * 로컬 디렉터리 리모트로 대상 브랜치를 MSYS2 sh.exe transport 스폰 없이 안전하게 fast-forward push 한다.
 */
function pushLocalRemoteBranchFast(startDir, remoteName, branch, localCommitSha, options = {}) {
  if (!localCommitSha || !/^[0-9a-f]{40}$/i.test(String(localCommitSha))) {
    return null;
  }
  const info = resolveLocalRemoteGitDir(startDir, remoteName);
  if (!info) return null;
  if (hasRemoteServerHooks(info.remoteGitDir)) return null;
  if (!info.isBare && isNonBareCheckedOutBranch(info.remoteGitDir, branch)) return null;

  const currentRemoteSha = resolveGitRefInGitDirFast(info.remoteGitDir, info.remoteGitDir, `refs/heads/${branch}`);
  if (currentRemoteSha === undefined) return null;

  const hasExpected = Object.prototype.hasOwnProperty.call(options, 'expectedRemoteSha');
  if (hasExpected) {
    const expected = options.expectedRemoteSha ? String(options.expectedRemoteSha).toLowerCase() : null;
    if ((currentRemoteSha || null) !== expected) {
      return null;
    }
  }

  const normalizedLocalSha = String(localCommitSha).toLowerCase();
  if (currentRemoteSha && currentRemoteSha !== normalizedLocalSha && options.knownFastForward !== true) {
    const mbRes = spawnSync(resolveGitExecutable(), ['merge-base', '--is-ancestor', currentRemoteSha, normalizedLocalSha], {
      cwd: info.localDirs.toplevel,
      shell: false,
      stdio: 'ignore',
    });
    if (mbRes.error || mbRes.status !== 0) {
      return null;
    }
  }

  copyGitObjectsIncremental(
    path.join(info.localDirs.commonDir, 'objects'),
    path.join(info.remoteGitDir, 'objects')
  );
  writeLooseRefAtomic(info.remoteGitDir, `refs/heads/${branch}`, normalizedLocalSha);
  writeLooseRefAtomic(info.localDirs.commonDir, `refs/remotes/${remoteName}/${branch}`, normalizedLocalSha);

  return {
    handled: true,
    ok: true,
    commitSha: normalizedLocalSha,
  };
}

/**
 * 표준 .git/config에서 원격 저장소 URL을 FS로 즉시 조회한다. include/insteadOf 사용 시 undefined 반환.
 */
function readGitRemoteUrlFast(startDir, remoteName = 'origin') {
  if (!remoteName || typeof remoteName !== 'string') return null;
  if (process.env.GIT_DIR || process.env.GIT_CONFIG || process.env.GIT_CONFIG_GLOBAL) {
    return undefined;
  }

  const dirs = resolveGitDirsFast(startDir);
  if (!dirs) return null;

  const cfgPath = path.join(dirs.commonDir, 'config');
  if (!fs.existsSync(cfgPath)) return null;

  let raw;
  try {
    raw = fs.readFileSync(cfgPath, 'utf-8');
  } catch (_) {
    return undefined;
  }

  if (
    /^\s*\[(?:include|includeif|url)\b/im.test(raw) ||
    /^\s*(?:insteadOf|pushInsteadOf)\s*=/im.test(raw)
  ) {
    return undefined;
  }

  let inTargetRemote = false;
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[')) {
      const secMatch = line.match(/^\[\s*remote\s+"([^"]+)"\s*\]\s*(?:[#;].*)?$/i);
      inTargetRemote = Boolean(secMatch && secMatch[1] === remoteName);
      continue;
    }
    if (inTargetRemote) {
      const urlMatch = line.match(/^url\s*=\s*(.+?)\s*$/i);
      if (urlMatch && urlMatch[1]) {
        let val = urlMatch[1].trim();
        if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
          val = val.slice(1, -1);
        } else {
          const commentIdx = val.search(/\s+[#;]/);
          if (commentIdx !== -1) {
            val = val.slice(0, commentIdx).trim();
          }
        }
        return val || null;
      }
    }
  }

  return null;
}

function hasDotGitInAncestors(startDir) {
  return Boolean(resolveGitDirsFast(startDir));
}

/** Git 저장소인데 권한 문제로 Git을 실행할 수 없는지 확인한다. */
function isGitBlocked(startDir) {
  return hasDotGitInAncestors(startDir) && detectGitBinary().denied === true;
}

function checkGitEnvironment(targetDir = process.cwd(), options = {}) {
  const requireVersion = !options || options.requireVersion !== false;
  const pathKey = process.env.PATH || process.env.Path || '';

  if (
    !requireVersion &&
    !process.env.GIT_DIR &&
    !process.env.GIT_WORK_TREE &&
    !process.env.GIT_CEILING_DIRECTORIES &&
    !hasDotGitInAncestors(targetDir)
  ) {
    let available = true;
    let version = null;
    let denied = false;
    if (cachedGitBinary && cachedGitBinary.pathKey === pathKey) {
      available = cachedGitBinary.available;
      version = cachedGitBinary.version;
      denied = cachedGitBinary.denied === true;
    } else if (process.env.ACM_GIT_BIN_CACHE) {
      try {
        const parsed = JSON.parse(process.env.ACM_GIT_BIN_CACHE);
        if (parsed && parsed.pathKey === pathKey && typeof parsed.available === 'boolean') {
          available = parsed.available;
          version = parsed.version || null;
          denied = parsed.denied === true;
        }
      } catch (_) {}
    }
    return {
      available,
      isRepo: false,
      version,
      denied,
    };
  }

  const { available, version, denied } = detectGitBinary();
  let isRepo = false;

  if (available) {
    if (process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_CEILING_DIRECTORIES) {
      const res = spawnSync(resolveGitExecutable(), ['rev-parse', '--is-inside-work-tree'], {
        cwd: targetDir,
        encoding: 'utf-8',
        shell: false,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      if (!res.error && res.status === 0) {
        isRepo = String(res.stdout || '').trim() === 'true';
      } else {
        isRepo = hasDotGitInAncestors(targetDir);
      }
    } else {
      isRepo = hasDotGitInAncestors(targetDir);
    }
  }

  return {
    available,
    isRepo,
    version,
    denied: denied === true,
  };
}

function printGitNotice(status, explicitLang = null) {
  const tr = createTranslator(resolveLanguage(process.cwd(), explicitLang));

  if (status.available && status.isRepo) {
    console.log(tr('checkGit.repoActive', { version: status.version }));
    return true;
  }

  if (status.available && !status.isRepo) {
    console.log(tr('checkGit.nonRepo', { version: status.version }));
    console.log(tr('checkGit.nonRepoDesc1'));
    console.log(tr('checkGit.nonRepoDesc2'));
    console.log(tr('checkGit.nonRepoDesc3'));
    console.log(tr('checkGit.nonRepoDesc4'));
    return false;
  }

  console.warn('\n================================================================');
  console.warn(tr(status.denied ? 'checkGit.deniedHeader' : 'checkGit.noGitHeader'));
  console.warn('----------------------------------------------------------------');
  console.warn(tr('checkGit.noGitLine1'));
  console.warn(tr('checkGit.noGitLine2'));
  console.warn(tr('checkGit.noGitFeature1'));
  console.warn(tr('checkGit.noGitFeature2'));
  console.warn(tr('checkGit.noGitFeature3'));
  if (status.denied) {
    console.warn(tr('checkGit.deniedTip'));
  } else {
    console.warn(tr('checkGit.noGitInstallTip'));
    console.warn(tr('checkGit.noGitDownloadUrl'));
  }
  console.warn('================================================================\n');

  return false;
}

const SAFE_REPO_SEGMENT = /^[A-Za-z0-9._~-]+$/;

/**
 * git remote URL(SSH scp형·ssh://·https://)을 커밋 페이지 URL 템플릿(`{sha}` 치환자)으로 변환한다.
 * 자격 증명·포트(SSH)·`.git` 접미사를 제거하며, GitHub/GitLab/Bitbucket 이외 호스트나
 * 로컬 경로·file: 원격은 null을 반환한다.
 */
function toCommitUrlTemplate(remoteUrl) {
  const raw = String(remoteUrl || '').trim();
  if (!raw) return null;

  let host = '';
  let repoPath = '';
  let webScheme = 'https';
  let webPort = '';

  const urlMatch = raw.match(/^([a-z][a-z0-9+.-]*):\/\//i);
  if (urlMatch) {
    const scheme = urlMatch[1].toLowerCase();
    if (!['https', 'http', 'ssh', 'git', 'git+ssh', 'ssh+git'].includes(scheme)) return null;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch (_) {
      return null;
    }
    host = parsed.hostname;
    repoPath = decodeURIComponent(parsed.pathname || '');
    if (scheme === 'http' || scheme === 'https') {
      webScheme = scheme;
      webPort = parsed.port ? `:${parsed.port}` : '';
    }
  } else {
    // scp형: [user@]host:path (Windows 드라이브 경로 `C:/...` 등 1글자 호스트는 로컬 경로로 간주)
    const scpMatch = raw.match(/^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/);
    if (!scpMatch || scpMatch[1].length < 2) return null;
    host = scpMatch[1];
    repoPath = scpMatch[2];
  }

  host = String(host || '').toLowerCase();
  if (!host) return null;
  const segments = repoPath
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '')
    .split('/')
    .filter(Boolean);
  if (segments.length < 2 || !segments.every((seg) => SAFE_REPO_SEGMENT.test(seg) && seg !== '.' && seg !== '..')) {
    return null;
  }
  const joined = segments.join('/');

  if (host === 'github.com' || host === 'ssh.github.com') {
    return segments.length === 2 ? `https://github.com/${joined}/commit/{sha}` : null;
  }
  if (host === 'bitbucket.org') {
    return segments.length === 2 ? `https://bitbucket.org/${joined}/commits/{sha}` : null;
  }
  if (host === 'gitlab.com' || host.startsWith('gitlab.')) {
    return `${webScheme}://${host}${webPort}/${joined}/-/commit/{sha}`;
  }
  return null;
}

const commitUrlTemplateCache = new Map(); // rootDir -> { key, value }

function runGitQuiet(cwd, args) {
  const res = spawnSync(resolveGitExecutable(), args, {
    cwd,
    encoding: 'utf-8',
    shell: false,
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
  return !res.error && res.status === 0 ? String(res.stdout || '').trim() : '';
}

/**
 * 현재 브랜치 upstream 원격(없으면 origin)의 URL을 FS로 직접 읽는다.
 * 반환: URL 문자열, 원격 없음은 null, 판별 불가(복잡 설정·읽기 실패)는 undefined.
 */
function resolveUpstreamRemoteUrlFast(startDir, dirs) {
  let branch = '';
  try {
    const head = fs.readFileSync(path.join(dirs.gitDir, 'HEAD'), 'utf-8').trim();
    const refMatch = head.match(/^ref:\s*refs\/heads\/(.+)$/);
    if (refMatch) branch = refMatch[1].trim();
  } catch (_) {
    return undefined;
  }

  let upstreamRemote = '';
  if (branch) {
    let raw;
    try {
      raw = fs.readFileSync(path.join(dirs.commonDir, 'config'), 'utf-8');
    } catch (_) {
      return undefined;
    }
    if (/^\s*\[(?:include|includeif)\b/im.test(raw)) return undefined;
    let inBranch = false;
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith(';')) continue;
      if (line.startsWith('[')) {
        const secMatch = line.match(/^\[\s*branch\s+"((?:[^"\\]|\\.)+)"\s*\]\s*(?:[#;].*)?$/i);
        inBranch = Boolean(secMatch && secMatch[1].replace(/\\(.)/g, '$1') === branch);
        continue;
      }
      if (inBranch) {
        const remoteMatch = line.match(/^remote\s*=\s*"?([^"#;]+?)"?\s*(?:[#;].*)?$/i);
        if (remoteMatch) upstreamRemote = remoteMatch[1].trim();
      }
    }
  }

  if (upstreamRemote && upstreamRemote !== '.') {
    const url = readGitRemoteUrlFast(startDir, upstreamRemote);
    if (url === undefined) return undefined;
    if (url) return url;
  }
  return readGitRemoteUrlFast(startDir, 'origin');
}

function statMtimeKey(filePath) {
  try {
    return String(fs.statSync(filePath).mtimeMs);
  } catch (_) {
    return '-';
  }
}

/**
 * 뷰어 커밋 링크용 URL 템플릿을 계산한다.
 * 원격 우선순위: 현재 브랜치의 upstream 원격 → origin → 없음(null).
 * `.git/config`·`HEAD` mtime이 같으면 캐시를 재사용해 뷰어 갱신마다 git을 재실행하지 않는다.
 */
function resolveCommitUrlTemplate(rootDir = process.cwd()) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const dirs = process.env.GIT_DIR ? null : resolveGitDirsFast(resolvedRoot);
  const cacheKey = dirs
    ? `${statMtimeKey(path.join(dirs.commonDir, 'config'))}|${statMtimeKey(path.join(dirs.gitDir, 'HEAD'))}`
    : null;
  const cached = commitUrlTemplateCache.get(resolvedRoot);
  if (cacheKey && cached && cached.key === cacheKey) return cached.value;

  // FS Fast-Path 우선(git 스폰 비용 회피), include/insteadOf 등 복잡 설정(undefined)일 때만 git으로 폴백한다.
  let remoteUrl = dirs ? resolveUpstreamRemoteUrlFast(resolvedRoot, dirs) : undefined;
  if (remoteUrl === undefined) {
    remoteUrl = '';
    const branch = runGitQuiet(resolvedRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    if (branch) {
      const upstreamRemote = runGitQuiet(resolvedRoot, ['config', '--get', `branch.${branch}.remote`]);
      if (upstreamRemote && upstreamRemote !== '.') {
        remoteUrl = runGitQuiet(resolvedRoot, ['remote', 'get-url', upstreamRemote]);
      }
    }
    if (!remoteUrl) {
      remoteUrl = runGitQuiet(resolvedRoot, ['remote', 'get-url', 'origin']);
    }
  }

  const value = toCommitUrlTemplate(remoteUrl);
  if (cacheKey) commitUrlTemplateCache.set(resolvedRoot, { key: cacheKey, value });
  return value;
}

/**
 * 저장소에 원격(remote)이 하나라도 설정되어 있는지 판정한다.
 * FS로 `.git/config`의 `[remote "..."]` 섹션을 확인하고, include 등 복잡 설정이면 `git remote`로 폴백한다.
 */
function hasGitRemote(rootDir = process.cwd()) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const dirs = process.env.GIT_DIR ? null : resolveGitDirsFast(resolvedRoot);
  if (dirs) {
    let raw = null;
    try {
      raw = fs.readFileSync(path.join(dirs.commonDir, 'config'), 'utf-8');
    } catch (_) {
      raw = null;
    }
    if (raw !== null && !/^\s*\[(?:include|includeif)\b/im.test(raw)) {
      return /^\s*\[\s*remote\s+"[^"]+"\s*\]/im.test(raw);
    }
  }
  return Boolean(runGitQuiet(resolvedRoot, ['remote']));
}

/**
 * 원격 추적 ref(`refs/remotes/**`, `packed-refs`)의 경로·mtime 지문을 계산한다.
 * `git push`/`git fetch`는 원격 추적 ref를 갱신하므로, 지문이 같으면 푸시 판정 결과도 같다고 본다.
 * 판별 불가(GIT_DIR 지정·저장소 아님)는 null.
 */
function computeRemoteRefsFingerprint(rootDir = process.cwd()) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  if (process.env.GIT_DIR) return null;
  const dirs = resolveGitDirsFast(resolvedRoot);
  if (!dirs) return null;
  const parts = [`packed:${statMtimeKey(path.join(dirs.commonDir, 'packed-refs'))}`];
  const baseDir = path.join(dirs.commonDir, 'refs', 'remotes');
  const walk = (dir, rel, depth) => {
    if (depth > 8) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const ent of entries) {
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      const childPath = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(childPath, childRel, depth + 1);
      } else if (ent.isFile()) {
        parts.push(`${childRel}:${statMtimeKey(childPath)}`);
      }
    }
  };
  walk(baseDir, '', 0);
  parts.sort();
  return parts.join('|');
}

const PUSH_SCAN_MAX_COMMITS = 20000;
const TAG_MATCH_TOLERANCE_MS = 10 * 60 * 1000;

/**
 * 원격 추적 ref에서 도달 가능한 커밋 중 푸시 대기 태스크의 커밋을 찾는다(네트워크 미사용, git 1~2회 호출).
 * 1) 저장된 commitSha와 일치(접두 일치 포함)하는 커밋 → matchedBy: 'sha'
 * 2) 없으면 커밋 제목의 `[TSK-XXXXXX]` 태그로 가장 최근 커밋을 찾음(rebase·amend·squash 대응) → matchedBy: 'tag'
 * 반환: { ok, results: [{ uid, code, commitSha, matchedBy }] }. 원격 추적 ref가 없으면 ok=true, 빈 결과.
 */
function findPushedCommits(rootDir = process.cwd(), pendingTasks = []) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const tasks = (Array.isArray(pendingTasks) ? pendingTasks : []).filter((tItem) => tItem && tItem.code);
  if (tasks.length === 0) return { ok: true, results: [] };

  // 원격 추적 ref가 없으면 `git log --remotes`가 HEAD로 대체되므로 먼저 존재를 확인한다.
  const hasRemoteRefs = runGitQuiet(resolvedRoot, [
    'for-each-ref',
    '--count=1',
    '--format=%(refname)',
    'refs/remotes',
  ]);
  if (!hasRemoteRefs) return { ok: true, results: [] };

  let sinceMs = Infinity;
  for (const tItem of tasks) {
    const ms = Date.parse(tItem.completedAt || '');
    if (Number.isFinite(ms)) sinceMs = Math.min(sinceMs, ms);
  }
  const args = ['log', '--remotes', `--max-count=${PUSH_SCAN_MAX_COMMITS}`, '--format=%H%x09%ct%x09%s'];
  if (Number.isFinite(sinceMs)) {
    // 커밋(committer) 시각은 완료 기록 직전이므로 시계 오차를 고려해 하루 여유를 둔다.
    args.push(`--since=${new Date(sinceMs - 24 * 60 * 60 * 1000).toISOString()}`);
  }
  const res = spawnSync(resolveGitExecutable(), args, {
    cwd: resolvedRoot,
    encoding: 'utf-8',
    shell: false,
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error || res.status !== 0) return { ok: false, results: [] };

  const commits = [];
  for (const line of String(res.stdout || '').split(/\r?\n/)) {
    if (!line) continue;
    const [rawSha, rawTime, ...rest] = line.split('\t');
    const sha = String(rawSha || '').trim().toLowerCase();
    if (!/^[0-9a-f]{40,64}$/.test(sha)) continue;
    commits.push({ sha, timeMs: (Number(rawTime) || 0) * 1000, subject: rest.join('\t') });
  }

  const results = [];
  for (const tItem of tasks) {
    const stored = String(tItem.commitSha || '').trim().toLowerCase();
    let found = null;
    if (/^[0-9a-f]{7,64}$/.test(stored)) {
      const hit = commits.find((c) => c.sha.startsWith(stored));
      if (hit) found = { commitSha: hit.sha, matchedBy: 'sha' };
    }
    if (!found) {
      const tag = `[${String(tItem.code).trim().toUpperCase()}]`;
      // git log는 최신 커밋부터 출력하므로 첫 일치가 가장 최근 커밋이다.
      // 같은 태스크의 이전(이미 푸시된) 커밋을 오인하지 않도록 완료 기록 이후(허용 오차 10분)에 만들어진 커밋만 인정한다.
      // rebase·amend·squash merge는 committer 시각을 갱신하므로 이 조건을 만족한다.
      const doneMs = Date.parse(tItem.completedAt || '');
      const minMs = Number.isFinite(doneMs) ? doneMs - TAG_MATCH_TOLERANCE_MS : -Infinity;
      const hit = commits.find((c) => c.timeMs >= minMs && c.subject.toUpperCase().includes(tag));
      if (hit) found = { commitSha: hit.sha, matchedBy: 'tag' };
    }
    if (found) results.push({ uid: tItem.uid, code: tItem.code, ...found });
  }
  return { ok: true, results };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const { lang } = parseLangFlag(args);
  const targetArg = args.find((a) => !a.startsWith('-')) || process.cwd();
  const status = checkGitEnvironment(targetArg);
  printGitNotice(status, lang || resolveLanguage(targetArg));
}

/**
 * 커밋은 있는데 완료로 기록되지 않은 태스크를 찾는다(HEAD 이력의 커밋 제목 `[TSK-XXXXXX]` 태그와 대조).
 * 재개하기 전의 커밋이나 일부만 커밋한 경우를 짚지 않도록 가장 최근 커밋이 다음 중 하나일 때만 인정한다.
 * - 태스크를 마지막으로 고친 뒤에 만들어졌다.
 * - 태스크에 저장된 SHA가 없고 커밋할 변경도 없다(isDirty는 필요할 때만 호출한다).
 * 반환: [{ uid, code, title, commitSha }]. Git을 읽지 못하면 빈 배열.
 */
function findUnrecordedCommits(rootDir, readyTasks, isDirty = () => true) {
  const tasks = (Array.isArray(readyTasks) ? readyTasks : []).filter((tItem) => tItem && tItem.code);
  if (tasks.length === 0) return [];
  const args = ['log', 'HEAD', `--max-count=${PUSH_SCAN_MAX_COMMITS}`, '--format=%H%x09%ct%x09%s'];
  const created = tasks.map((tItem) => Date.parse(tItem.createdAt || ''));
  // 태스크를 만들기 전의 커밋은 볼 필요가 없다. 시계 오차를 고려해 하루 여유를 둔다.
  if (created.every(Number.isFinite)) {
    args.push(`--since=${new Date(Math.min(...created) - 24 * 60 * 60 * 1000).toISOString()}`);
  }
  const res = spawnSync(resolveGitExecutable(), args, {
    cwd: path.resolve(rootDir || process.cwd()),
    encoding: 'utf-8',
    shell: false,
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error || res.status !== 0) return [];
  const commits = String(res.stdout || '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [sha, time, ...rest] = line.split('\t');
      return { sha, seconds: Number(time) || 0, subject: rest.join('\t').toUpperCase() };
    });

  const found = [];
  for (const tItem of tasks) {
    const hit = commits.find((c) => c.subject.includes(`[${String(tItem.code).toUpperCase()}]`));
    const stored = String(tItem.commitSha || '').trim().toLowerCase();
    if (!hit || (stored && hit.sha.startsWith(stored))) continue;
    const updated = Math.floor(Date.parse(tItem.updatedAt || '') / 1000);
    if (hit.seconds >= updated || (!stored && !isDirty(tItem))) {
      found.push({ uid: tItem.uid, code: tItem.code, title: tItem.title, commitSha: hit.sha });
    }
  }
  return found;
}

module.exports = {
  resolveGitExecutable,
  detectGitBinary,
  hasDotGitInAncestors,
  isGitBlocked,
  resolveGitDirsFast,
  resolveGitToplevelFast,
  resolveGitRefInGitDirFast,
  resolveGitRefFast,
  readGitRemoteUrlFast,
  resolveLocalRemoteGitDir,
  copyGitObjectsIncremental,
  writeLooseRefAtomic,
  fetchLocalRemoteBranchFast,
  pushLocalRemoteBranchFast,
  checkGitEnvironment,
  printGitNotice,
  toCommitUrlTemplate,
  resolveCommitUrlTemplate,
  hasGitRemote,
  computeRemoteRefsFingerprint,
  findPushedCommits,
  findUnrecordedCommits,
};
