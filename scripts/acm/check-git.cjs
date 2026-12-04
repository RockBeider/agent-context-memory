#!/usr/bin/env node
/**
 * scripts/check-git.cjs
 *
 * Diagnoses system Git availability and whether the target directory is a Git repository,
 * providing non-blocking guidance in the active language.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { createTranslator, resolveLanguage, parseLangFlag } = require('./i18n.cjs');

let cachedGitBinary = null; // { pathKey, available, version }

function detectGitBinary() {
  const pathKey = process.env.PATH || process.env.Path || '';
  if (cachedGitBinary && cachedGitBinary.pathKey === pathKey) {
    return cachedGitBinary;
  }

  if (process.env.ACM_GIT_BIN_CACHE) {
    try {
      const parsed = JSON.parse(process.env.ACM_GIT_BIN_CACHE);
      if (parsed && parsed.pathKey === pathKey && typeof parsed.available === 'boolean') {
        cachedGitBinary = {
          pathKey,
          available: parsed.available,
          version: parsed.version || null,
        };
        return cachedGitBinary;
      }
    } catch (_) {}
  }

  const res = spawnSync('git', ['--version'], {
    encoding: 'utf-8',
    shell: false,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const available = !res.error && res.status === 0;
  const version = available ? String(res.stdout || '').trim() || null : null;
  cachedGitBinary = { pathKey, available, version };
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
    const res = spawnSync('git', ['rev-parse', '--show-toplevel'], {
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

  if (
    fs.existsSync(path.join(dirs.commonDir, 'reftable')) ||
    fs.existsSync(path.join(dirs.gitDir, 'reftable'))
  ) {
    return undefined;
  }

  let targetRef = trimmed;
  for (let depth = 0; depth < 5; depth++) {
    const segs = targetRef.split('/');
    const baseDirs = dirs.gitDir === dirs.commonDir ? [dirs.gitDir] : [dirs.gitDir, dirs.commonDir];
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
    const packedPath = path.join(dirs.commonDir, 'packed-refs');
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
      const res = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], {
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
  detectGitBinary,
  hasDotGitInAncestors,
  resolveGitDirsFast,
  resolveGitToplevelFast,
  resolveGitRefFast,
  readGitRemoteUrlFast,
  checkGitEnvironment,
  printGitNotice,
};
