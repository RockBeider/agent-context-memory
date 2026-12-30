/**
 * scripts/audit-push.cjs
 *
 * Pre-push hygiene quality gate CLI checking:
 * 1. Leftover conflict markers (<<<<<<<)
 * 2. One-off test/scratch scripts and temporary/log artifacts
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const checkGitMod = require('./check-git.cjs');
const { parseLangFlag, resolveLanguage, createTranslator } = require('./i18n.cjs');

const ROOT_DIR = process.env.ACM_ROOT_DIR ? path.resolve(process.env.ACM_ROOT_DIR) : process.cwd();

function getGitBin() {
  return typeof checkGitMod.resolveGitExecutable === 'function'
    ? checkGitMod.resolveGitExecutable()
    : 'git';
}

function resolveGitToplevel(rootDir) {
  if (typeof checkGitMod.resolveGitToplevelFast === 'function') {
    return checkGitMod.resolveGitToplevelFast(rootDir);
  }
  const res = spawnSync(getGitBin(), ['rev-parse', '--show-toplevel'], {
    cwd: rootDir,
    encoding: 'utf-8',
    shell: false,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (!res.error && res.status === 0 && res.stdout && res.stdout.trim()) {
    return path.resolve(res.stdout.trim());
  }
  return path.resolve(rootDir);
}

const GIT_TOPLEVEL = resolveGitToplevel(ROOT_DIR);

function hasAnyRemoteTrackingRefFast(dirs) {
  if (!dirs) return false;
  if (
    fs.existsSync(path.join(dirs.commonDir, 'reftable')) ||
    fs.existsSync(path.join(dirs.gitDir, 'reftable'))
  ) {
    return true;
  }
  const remotesDir = path.join(dirs.commonDir, 'refs', 'remotes');
  if (fs.existsSync(remotesDir)) {
    try {
      const entries = fs.readdirSync(remotesDir);
      for (const entry of entries) {
        const sub = path.join(remotesDir, entry);
        try {
          if (fs.statSync(sub).isDirectory() && fs.readdirSync(sub).length > 0) {
            return true;
          }
        } catch (_) {}
      }
    } catch (_) {
      return true;
    }
  }
  const packedRefsPath = path.join(dirs.commonDir, 'packed-refs');
  if (fs.existsSync(packedRefsPath)) {
    try {
      if (fs.readFileSync(packedRefsPath, 'utf-8').includes(' refs/remotes/')) {
        return true;
      }
    } catch (_) {
      return true;
    }
  }
  // 로컬 추적 브랜치(remote = .) 설정 여부 확인
  const cfgPath = path.join(dirs.commonDir, 'config');
  if (fs.existsSync(cfgPath)) {
    try {
      if (/^\s*remote\s*=\s*\./im.test(fs.readFileSync(cfgPath, 'utf-8'))) {
        return true;
      }
    } catch (_) {
      return true;
    }
  }
  return false;
}

/**
 * Synchronous Git command wrapper using argument arrays (shell: false) with pager deadlock protection.
 */
function runGit(args, ignoreError = false, cwd = GIT_TOPLEVEL) {
  const res = spawnSync(getGitBin(), args, {
    cwd,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    env: { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat' },
  });
  const stdout = res.stdout ? res.stdout.toString() : '';
  const stderr = res.stderr ? res.stderr.toString() : '';

  if (res.error || res.status !== 0) {
    if (ignoreError) {
      return (stdout + stderr).trim();
    }
    throw new Error(res.error ? res.error.message : stderr.trim() || stdout.trim() || `git ${args[0] || ''} failed (${res.status})`);
  }
  return stdout.trim();
}

// Dynamically locate target upstream tracking branch
function getTargetRemoteBranch(cwd = GIT_TOPLEVEL) {
  if (!process.env.GIT_DIR && typeof checkGitMod.resolveGitDirsFast === 'function') {
    const dirs = checkGitMod.resolveGitDirsFast(cwd);
    if (!dirs || !hasAnyRemoteTrackingRefFast(dirs)) {
      return null;
    }
  }

  try {
    const upstream = runGit(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], true, cwd);
    if (upstream && !upstream.includes('fatal')) return upstream;
  } catch (_) {}

  const candidates = ['origin/main', 'origin/master', 'origin/develop'];
  for (const b of candidates) {
    if (!process.env.GIT_DIR && typeof checkGitMod.resolveGitRefFast === 'function') {
      const fastSha = checkGitMod.resolveGitRefFast(cwd, `refs/remotes/${b}`);
      if (fastSha) return b;
      if (fastSha === null) continue;
    }
    try {
      const res = runGit(['rev-parse', '--verify', b], true, cwd);
      if (res && !res.includes('fatal')) return b;
    } catch (_) {}
  }
  return null;
}

// Disallowed temporary or one-off artifact patterns
const FORBIDDEN_PATTERNS = [
  { pattern: /(?:^|\/)scripts\/temp-.*\.cjs$/, reasonKey: 'auditPush.reasonTempScript' },
  { pattern: /(?:^|\/)scripts\/scratch_.*$/, reasonKey: 'auditPush.reasonScratchScript' },
  { pattern: /(?:^|\/)scripts\/test-.*\.cjs$/, reasonKey: 'auditPush.reasonLocalTestScript' },
  { pattern: /(?:^|\/)scripts\/.*_report\.txt$/, reasonKey: 'auditPush.reasonReportTxt' },
  { pattern: /\.tmp$/i, reasonKey: 'auditPush.reasonTmpFile' },
  { pattern: /\.bak$/i, reasonKey: 'auditPush.reasonBakFile' },
  { pattern: /\.log$/i, reasonKey: 'auditPush.reasonLogFile' },
  { pattern: /(?:^|\/)\.agents\/(?:acm\/)?local\/.*\.db(?:-wal|-shm)?$/i, reasonKey: 'auditPush.reasonLocalDbFile' },
  { pattern: /\.(?:sqlite|sqlite3|db-wal|db-shm)$/i, reasonKey: 'auditPush.reasonLocalDbFile' },
  { pattern: /(?:^|\/)\.acm-backup-.*$/i, reasonKey: 'auditPush.reasonCloudBackup' },
  { pattern: /(?:^|\/)(?:credentials\.json|machine\.json|\.acm\/credentials\.json)$/i, reasonKey: 'auditPush.reasonCredentialsFile' },
];

function main() {
  const { lang } = parseLangFlag(process.argv.slice(2));
  const tr = createTranslator(resolveLanguage(ROOT_DIR, lang));

  console.log('=======================================================');
  console.log(tr('auditPush.bannerTitle'));
  console.log('=======================================================\n');

  let hasError = false;
  const targetRemote = getTargetRemoteBranch();

  // 1. Conflict marker inspection
  console.log(tr('auditPush.gate1Start'));
  try {
    const diffTarget = targetRemote ? `${targetRemote}..HEAD` : 'HEAD';
    const { auditConflictMarkers } = require('./group-status.cjs');
    for (const args of [[diffTarget], ['--cached']]) {
      const check = auditConflictMarkers(GIT_TOPLEVEL, args);
      if (check.failed) throw Error(check.detail);
      if (check.found) {
        console.error(tr('auditPush.gate1DetectErr'));
        console.error(check.detail);
        hasError = true;
      }
    }
    if (!hasError) console.log(tr('auditPush.gate1Pass'));
  } catch (err) {
    console.error(tr('auditPush.gate1Fail'), err.message);
    hasError = true;
  }

  // 2. Working tree cleanliness check
  console.log(tr('auditPush.gate2Start'));
  const statusOut = runGit(['-c', 'core.quotepath=false', 'status', '--porcelain']);
  if (statusOut) {
    console.log(tr('auditPush.gate2Dirty'));
    statusOut.split(/\r?\n/).forEach((l) => console.log(`    ${l}`));
    console.log(tr('auditPush.gate2DirtyHint'));
  } else {
    console.log(tr('auditPush.gate2Pass'));
  }

  // 3. Pending push payload & staged local DB leak audit
  console.log(targetRemote ? tr('auditPush.gate3Start', { target: targetRemote }) : tr('auditPush.gate3StartLocal'));
  if (!targetRemote) console.log(tr('auditPush.gate3NoRemote'));
  let diffNameStatus = '';
  if (targetRemote) {
    try {
      diffNameStatus = runGit(['-c', 'core.quotepath=false', 'diff', '--name-status', `${targetRemote}..HEAD`]);
    } catch (_) {
      console.log(tr('auditPush.gate3Fallback', { target: targetRemote }));
    }
  }
  const stagedNameStatus = runGit(['-c', 'core.quotepath=false', 'diff', '--cached', '--name-status'], true);
  const combinedLines = [
    ...(diffNameStatus ? diffNameStatus.split(/\r?\n/) : []),
    ...(stagedNameStatus && !stagedNameStatus.includes('fatal') ? stagedNameStatus.split(/\r?\n/) : []),
  ].filter(Boolean);

  if (combinedLines.length === 0) {
    if (targetRemote) console.log(tr('auditPush.gate3NoDiff'));
  } else {
    console.log(tr('auditPush.gate3Count', { count: combinedLines.length }));

    const forbiddenDetected = [];
    const seenForbidden = new Set();

    combinedLines.forEach((line) => {
      const parts = line.split('\t');
      const status = (parts[0] || '').trim();
      const filePath = (status.startsWith('R') || status.startsWith('C'))
        ? (parts[2] || '').trim()
        : (parts[1] || '').trim();

      // Allow deletions even when the deleted filename matches a forbidden pattern
      if (!filePath || status === 'D') return;

      for (const rule of FORBIDDEN_PATTERNS) {
        if (rule.pattern.test(filePath)) {
          if (!seenForbidden.has(filePath)) {
            seenForbidden.add(filePath);
            forbiddenDetected.push({ filePath, reason: tr(rule.reasonKey) });
          }
          break;
        }
      }
    });

    if (forbiddenDetected.length > 0) {
      console.error(tr('auditPush.forbiddenDetected'));
      forbiddenDetected.forEach(({ filePath, reason }) => {
        console.error(`    - ${filePath} (${reason})`);
      });
      console.error(tr('auditPush.remediationHeader'));
      const filesToRm = forbiddenDetected.map((f) => `"${f.filePath}"`).join(' ');
      console.error(`    git rm ${filesToRm}`);
      console.error(tr('auditPush.remediationCommit'));
      hasError = true;
    } else {
      console.log(tr('auditPush.gate3Pass'));
    }
  }

  if (hasError) {
    console.log('=======================================================');
    console.log(tr('auditPush.failBanner'));
    console.log('=======================================================\n');
    process.exit(1);
  } else {
    console.log('=======================================================');
    console.log(tr(targetRemote ? 'auditPush.passBanner' : 'auditPush.passNoRemoteBanner'));
    console.log('=======================================================\n');
    process.exit(0);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  runGit,
  getTargetRemoteBranch,
  FORBIDDEN_PATTERNS,
  main,
};
