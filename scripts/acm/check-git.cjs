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
  cachedGitBinary = { pathKey, available, version, gitBin };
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
    if (cachedGitBinary && cachedGitBinary.pathKey === pathKey) {
      available = cachedGitBinary.available;
      version = cachedGitBinary.version;
    } else if (process.env.ACM_GIT_BIN_CACHE) {
      try {
        const parsed = JSON.parse(process.env.ACM_GIT_BIN_CACHE);
        if (parsed && parsed.pathKey === pathKey && typeof parsed.available === 'boolean') {
          available = parsed.available;
          version = parsed.version || null;
        }
      } catch (_) {}
    }
    return {
      available,
      isRepo: false,
      version,
    };
  }

  const { available, version } = detectGitBinary();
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
  console.warn(tr('checkGit.noGitHeader'));
  console.warn('----------------------------------------------------------------');
  console.warn(tr('checkGit.noGitLine1'));
  console.warn(tr('checkGit.noGitLine2'));
  console.warn(tr('checkGit.noGitFeature1'));
  console.warn(tr('checkGit.noGitFeature2'));
  console.warn(tr('checkGit.noGitFeature3'));
  console.warn(tr('checkGit.noGitInstallTip'));
  console.warn(tr('checkGit.noGitDownloadUrl'));
  console.warn('================================================================\n');

  return false;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const { lang } = parseLangFlag(args);
  const targetArg = args.find((a) => !a.startsWith('-')) || process.cwd();
  const status = checkGitEnvironment(targetArg);
  printGitNotice(status, lang || resolveLanguage(targetArg));
}

module.exports = {
  resolveGitExecutable,
  detectGitBinary,
  hasDotGitInAncestors,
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
};
