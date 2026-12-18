/**
 * tests/helpers/test-env.cjs
 *
 * 테스트 전용 공용 유틸리티:
 * - FAST_GIT_ENV / runGitFast / initGitRepoFast (템플릿 .git FS 복제 및 shell:false 실행)
 * - runAcmInProcess / runCliSpawn (CLI 동작을 인프로세스 또는 실제 스폰으로 일관 실행)
 * - driveTtyPrompt (고정 setTimeout 대기 대신 출력 스트림 렌더 이벤트 기반 즉시 키 입력)
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const util = require('util');
const { spawnSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const CLI_PATH = path.join(ROOT_DIR, 'bin', 'agent-context-memory.js');

const {
  normalizeLanguage,
  parseLangFlag,
  resolveLanguage,
  createTranslator,
} = require('../../scripts/acm/i18n.cjs');
const { normalizeStorageProvider } = require('../../scripts/acm/storage/config.cjs');
const { normalizeBackupFormat, normalizeBackupTarget } = require('../../scripts/acm/backup-archive.cjs');
const {
  resolveGitExecutable,
  resolveGitRefFast,
  resolveGitRefInGitDirFast,
  copyGitObjectsIncremental,
  writeLooseRefAtomic,
  pushLocalRemoteBranchFast,
  checkGitEnvironment,
  printGitNotice,
} = require('../../scripts/acm/check-git.cjs');
const { install, upgradeInstalledRuntime } = require('../../scripts/acm/install-template.cjs');
const { uninstall } = require('../../scripts/acm/uninstall-template.cjs');
const { runDbCli } = require('../../scripts/acm/acm-db-cli.cjs');

// 계층형 에이전트 감지(실행 환경 변수·홈 디렉터리 흔적)가 개발 머신의 CLAUDECODE, AI_AGENT, ~/.claude 등에
// 영향받지 않도록 테스트 프로세스와 자식 프로세스를 프로젝트 신호 전용 감지로 고정한다.
// 계층 감지를 검증하는 테스트는 agentDetection/env/homeDir 옵션 또는 env 재정의로 명시적으로 켠다.
process.env.ACM_AGENT_DETECTION = 'project';

const FAST_GIT_ENV = Object.freeze({
  GIT_PAGER: 'cat',
  PAGER: 'cat',
  GIT_AUTHOR_NAME: 'Test Runner',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test Runner',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
});

const DB_COMMANDS = new Set([
  'id',
  'task',
  'pattern',
  'adr',
  'search',
  'migrate',
  'export',
  'import',
  'sync',
  'compact',
  'config',
  'mirror',
  'stats',
]);

const KNOWN_COMMANDS = new Set([
  'init',
  'update',
  'uninstall',
  'remove',
  'check-git',
  'status',
  'commit',
  'pull',
  'resolve',
  'audit',
  'audit-push',
  ...DB_COMMANDS,
  'view',
  'ui',
  'mcp',
  'cloud',
  'help',
  'version',
]);

const GROUP_STATUS_PATH = path.join(ROOT_DIR, 'scripts', 'acm', 'group-status.cjs');
const gitTemplateCache = new Map();
let emptyGitConfigPath = null;

function getEmptyGitConfigPath() {
  if (!emptyGitConfigPath || !fs.existsSync(emptyGitConfigPath)) {
    emptyGitConfigPath = path.join(os.tmpdir(), `acm-empty-gitconfig-${process.pid}.gitconfig`);
    fs.writeFileSync(
      emptyGitConfigPath,
      '[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n[core]\n\tfsync = none\n',
      'utf-8'
    );
  }
  return emptyGitConfigPath;
}

function cleanupGitTemplates() {
  for (const tplDir of gitTemplateCache.values()) {
    try {
      fs.rmSync(tplDir, { recursive: true, force: true });
    } catch (_) {}
  }
  gitTemplateCache.clear();
  if (emptyGitConfigPath) {
    try {
      if (fs.existsSync(emptyGitConfigPath)) fs.unlinkSync(emptyGitConfigPath);
    } catch (_) {}
    emptyGitConfigPath = null;
  }
}

process.once('exit', cleanupGitTemplates);

/**
 * shell:false 및 FAST_GIT_ENV를 적용해 git 명령을 직접 실행한다.
 */
function runGitFast(cwd, args, options = {}) {
  const {
    input = undefined,
    ignoreError = false,
    env = {},
    encoding = 'utf-8',
    stdio = ['pipe', 'pipe', 'pipe'],
    fullResult = false,
  } = options;

  const res = spawnSync(resolveGitExecutable(), args, {
    cwd,
    input,
    encoding,
    shell: false,
    stdio,
    env: {
      ...process.env,
      ...FAST_GIT_ENV,
      GIT_CONFIG_GLOBAL: getEmptyGitConfigPath(),
      ...env,
    },
  });

  if (fullResult) {
    return res;
  }

  if (!ignoreError && (res.error || res.status !== 0)) {
    const detail = res.error
      ? res.error.message
      : String(res.stderr || res.stdout || '').trim() || `exit ${res.status}`;
    throw new Error(`git ${args.join(' ')} failed: ${detail}`);
  }

  return String(res.stdout || '').trim();
}

/**
 * 프로세스당 1회만 생성한 빈 .git 템플릿을 복제해 테스트 저장소를 빠르게 초기화한다.
 */
function initGitRepoFast(dir, options = {}) {
  const { branch = null, remoteUrl = null, remoteName = 'origin' } = options;
  const cacheKey = branch ? `branch:${branch}` : 'default';

  let tplDir = gitTemplateCache.get(cacheKey);
  if (!tplDir || !fs.existsSync(path.join(tplDir, '.git'))) {
    tplDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-git-tpl-'));
    const initArgs = branch ? ['init', '-q', '-b', branch] : ['init', '-q'];
    runGitFast(tplDir, initArgs);
    fs.appendFileSync(
      path.join(tplDir, '.git', 'config'),
      '\n[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n[core]\n\tfsync = none\n',
      'utf-8'
    );
    gitTemplateCache.set(cacheKey, tplDir);
  }

  fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(path.join(tplDir, '.git'), path.join(dir, '.git'), { recursive: true });

  if (remoteUrl) {
    const cfgPath = path.join(dir, '.git', 'config');
    const existingCfg = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf-8') : '';
    // Windows 백슬래시 경로는 Git INI 파서에서 이스케이프 문자로 해석되므로 POSIX 슬래시로 정규화한다
    const safeUrl = String(remoteUrl).replace(/\\/g, '/');
    const remoteSection = `\n[remote "${remoteName}"]\n\turl = ${safeUrl}\n\tfetch = +refs/heads/*:refs/remotes/${remoteName}/*\n`;
    fs.writeFileSync(cfgPath, existingCfg + remoteSection, 'utf-8');
  }

  return dir;
}

/**
 * 로컬 디렉터리 리모트를 MSYS2 sh.exe 스폰 없이 FS 객체/ref 복사 + reset으로 고속 clone 한다.
 */
function cloneGitRepoFast(remoteDir, destDir, options = {}) {
  const { remoteName = 'origin', branch = null } = options;
  const resolvedRemote = path.resolve(remoteDir);
  const dotGit = path.join(resolvedRemote, '.git');
  const remoteGitDir = fs.existsSync(dotGit) && fs.statSync(dotGit).isDirectory() ? dotGit : resolvedRemote;

  let defaultBranch = branch;
  if (!defaultBranch) {
    try {
      const headRaw = fs.readFileSync(path.join(remoteGitDir, 'HEAD'), 'utf-8').trim();
      const m = headRaw.match(/^ref:\s*refs\/heads\/(.+)$/);
      if (m && m[1]) defaultBranch = m[1].trim();
    } catch (_) {}
  }
  if (!defaultBranch) defaultBranch = 'main';

  initGitRepoFast(destDir, { branch: defaultBranch, remoteUrl: resolvedRemote, remoteName });
  copyGitObjectsIncremental(
    path.join(remoteGitDir, 'objects'),
    path.join(destDir, '.git', 'objects')
  );

  let targetBranch = defaultBranch;
  let sha = resolveGitRefInGitDirFast(remoteGitDir, remoteGitDir, `refs/heads/${targetBranch}`);
  if (!sha && !branch) {
    for (const fallbackBranch of ['main', 'master']) {
      const candSha = resolveGitRefInGitDirFast(remoteGitDir, remoteGitDir, `refs/heads/${fallbackBranch}`);
      if (candSha) {
        targetBranch = fallbackBranch;
        sha = candSha;
        break;
      }
    }
  }

  if (sha) {
    const destGitDir = path.join(destDir, '.git');
    writeLooseRefAtomic(destGitDir, `refs/heads/${targetBranch}`, sha);
    writeLooseRefAtomic(destGitDir, `refs/remotes/${remoteName}/${targetBranch}`, sha);
    fs.writeFileSync(path.join(destGitDir, 'HEAD'), `ref: refs/heads/${targetBranch}\n`, 'utf-8');
    const cfgPath = path.join(destGitDir, 'config');
    const existingCfg = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf-8') : '';
    if (!existingCfg.includes(`[branch "${targetBranch}"]`)) {
      const trackingSection = `\n[branch "${targetBranch}"]\n\tremote = ${remoteName}\n\tmerge = refs/heads/${targetBranch}\n`;
      fs.writeFileSync(cfgPath, existingCfg + trackingSection, 'utf-8');
    }
    runGitFast(destDir, ['reset', '--hard', '-q', 'HEAD']);
  }

  return destDir;
}

/**
 * 테스트 셋업용 로컬 리모트 고속 push + upstream 트래킹 설정 헬퍼.
 */
function pushLocalBranchFast(repoDir, remoteName = 'origin', branch = null) {
  const gitDir = path.join(repoDir, '.git');
  let targetBranch = branch;
  if (!targetBranch || targetBranch === 'HEAD') {
    const headRaw = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf-8').trim();
    const m = headRaw.match(/^ref:\s*refs\/heads\/(.+)$/);
    if (m && m[1]) targetBranch = m[1].trim();
  }
  if (!targetBranch) {
    throw new Error(`Cannot determine branch for pushLocalBranchFast in ${repoDir}`);
  }
  const headSha = resolveGitRefFast(repoDir, `refs/heads/${targetBranch}`);
  if (!headSha) {
    throw new Error(`Cannot resolve refs/heads/${targetBranch} in ${repoDir}`);
  }
  const pushed = pushLocalRemoteBranchFast(repoDir, remoteName, targetBranch, headSha);
  if (!pushed || !pushed.handled) {
    runGitFast(repoDir, ['push', '-q', '-u', remoteName, targetBranch]);
    return headSha;
  }
  const cfgPath = path.join(gitDir, 'config');
  const existingCfg = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf-8') : '';
  if (!existingCfg.includes(`[branch "${targetBranch}"]`)) {
    const trackingSection = `\n[branch "${targetBranch}"]\n\tremote = ${remoteName}\n\tmerge = refs/heads/${targetBranch}\n`;
    fs.writeFileSync(cfgPath, existingCfg + trackingSection, 'utf-8');
  }
  return headSha;
}

/**
 * group-status.cjs를 CLI 래퍼 이중 스폰 없이 직접 단일 프로세스로 실행한다.
 */
function runGroupStatusDirect(args = [], cwd = process.cwd(), options = {}) {
  return spawnSync(process.execPath, [GROUP_STATUS_PATH, ...args], {
    cwd,
    encoding: 'utf-8',
    shell: false,
    input: options.input,
    env: { ...process.env, ...FAST_GIT_ENV, ACM_ROOT_DIR: cwd, ...(options.env || {}) },
  });
}

/**
 * console 출력과 process.env 변경을 격리하여 { result, stdout, stderr } 형태로 수집한다.
 */
async function captureConsoleAndEnv(envOverrides, fn) {
  const stdoutLines = [];
  const stderrLines = [];

  const origLog = console.log;
  const origInfo = console.info;
  const origWarn = console.warn;
  const origError = console.error;

  console.log = (...args) => stdoutLines.push(util.format(...args));
  console.info = (...args) => stdoutLines.push(util.format(...args));
  console.warn = (...args) => stderrLines.push(util.format(...args));
  console.error = (...args) => stderrLines.push(util.format(...args));

  const savedEnv = new Map();
  if (envOverrides && typeof envOverrides === 'object') {
    for (const [key, val] of Object.entries(envOverrides)) {
      savedEnv.set(key, Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined);
      if (val === undefined || val === null) {
        delete process.env[key];
      } else {
        process.env[key] = String(val);
      }
    }
  }

  try {
    const result = await fn();
    return {
      result,
      stdout: stdoutLines.length > 0 ? stdoutLines.join('\n') + '\n' : '',
      stderr: stderrLines.length > 0 ? stderrLines.join('\n') + '\n' : '',
    };
  } finally {
    console.log = origLog;
    console.info = origInfo;
    console.warn = origWarn;
    console.error = origError;
    for (const [key, prev] of savedEnv.entries()) {
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
  }
}

function parseCliArgs(argv = []) {
  const positionals = [];
  let force = false;
  let nonInteractive = false;
  let dryRun = false;
  let noBackup = false;
  let backupFormat = null;
  let backupTarget = null;
  let backupBranch = null;
  let backupRemote = null;
  let restoreBackup = null;
  let restoreMirror = null;
  let noRestoreBackup = false;
  let purgeMirror;
  let ruleFile = null;
  let agent = null;
  let storage = null;
  let externalDb = null;
  let markdownProjection;
  let mirror;
  let scrub;

  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i] || '');
    if (arg === '-f' || arg === '--force') {
      force = true;
    } else if (arg === '--non-interactive' || arg === '-y' || arg === '--yes') {
      nonInteractive = true;
    } else if (arg === '--mirror') {
      mirror = true;
    } else if (arg === '--no-mirror') {
      mirror = false;
    } else if (arg === '--scrub') {
      scrub = true;
    } else if (arg === '--no-scrub') {
      scrub = false;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--no-backup') {
      noBackup = true;
    } else if (arg === '--purge-mirror') {
      purgeMirror = true;
    } else if (arg === '--no-purge-mirror') {
      purgeMirror = false;
    } else if (arg === '--no-restore-backup') {
      noRestoreBackup = true;
    } else if (arg.startsWith('--restore-mirror=')) {
      const val = arg.slice('--restore-mirror='.length).trim();
      restoreMirror = val || true;
    } else if (arg === '--restore-mirror') {
      const next = argv[i + 1] ? String(argv[i + 1]) : '';
      if (next && !next.startsWith('-')) {
        restoreMirror = next;
        i += 1;
      } else {
        restoreMirror = true;
      }
    } else if (arg.startsWith('--restore-backup=')) {
      const val = arg.slice('--restore-backup='.length);
      restoreBackup = val || true;
    } else if (arg === '--restore-backup') {
      const next = argv[i + 1] ? String(argv[i + 1]) : '';
      if (
        next &&
        !next.startsWith('-') &&
        (next === 'latest' ||
          next === 'local' ||
          next === 'git' ||
          next.startsWith('.acm-backup-') ||
          next.endsWith('.zip') ||
          next.endsWith('.tar.gz') ||
          next.endsWith('.tgz'))
      ) {
        restoreBackup = next;
        i += 1;
      } else {
        restoreBackup = true;
      }
    } else if (arg.startsWith('--backup-format=')) {
      backupFormat = arg.slice('--backup-format='.length);
    } else if (arg === '--backup-format') {
      if (argv[i + 1] && !String(argv[i + 1]).startsWith('-')) {
        backupFormat = String(argv[i + 1]);
        i += 1;
      } else {
        backupFormat = '';
      }
    } else if (arg.startsWith('--backup-target=')) {
      backupTarget = arg.slice('--backup-target='.length);
    } else if (arg === '--backup-target') {
      if (argv[i + 1] && !String(argv[i + 1]).startsWith('-')) {
        backupTarget = String(argv[i + 1]);
        i += 1;
      } else {
        backupTarget = '';
      }
    } else if (arg.startsWith('--backup-branch=')) {
      backupBranch = arg.slice('--backup-branch='.length);
    } else if (arg === '--backup-branch') {
      if (argv[i + 1] && !String(argv[i + 1]).startsWith('-')) {
        backupBranch = String(argv[i + 1]);
        i += 1;
      } else {
        backupBranch = '';
      }
    } else if (arg.startsWith('--backup-remote=')) {
      backupRemote = arg.slice('--backup-remote='.length);
    } else if (arg === '--backup-remote') {
      if (argv[i + 1] && !String(argv[i + 1]).startsWith('-')) {
        backupRemote = String(argv[i + 1]);
        i += 1;
      } else {
        backupRemote = '';
      }
    } else if (arg === '--markdown-projection') {
      markdownProjection = true;
    } else if (arg === '--no-markdown-projection') {
      markdownProjection = false;
    } else if (arg.startsWith('--rule-file=')) {
      ruleFile = arg.slice('--rule-file='.length);
    } else if (arg === '--rule-file' || arg === '-r') {
      if (argv[i + 1] && !String(argv[i + 1]).startsWith('-')) {
        ruleFile = String(argv[i + 1]);
        i += 1;
      }
    } else if (arg.startsWith('--agent=')) {
      agent = arg.slice('--agent='.length);
    } else if (arg === '--agent' || arg === '-a') {
      if (argv[i + 1] && !String(argv[i + 1]).startsWith('-')) {
        agent = String(argv[i + 1]);
        i += 1;
      } else {
        agent = '';
      }
    } else if (arg.startsWith('--external-db=')) {
      const val = arg.slice('--external-db='.length).trim();
      externalDb = val || true;
    } else if (arg === '--external-db') {
      const next = argv[i + 1] ? String(argv[i + 1]) : '';
      if (
        next &&
        !next.startsWith('-') &&
        (/\.(db|sqlite|sqlite3)$/i.test(next) || next.startsWith('~/') || next.startsWith('~\\'))
      ) {
        externalDb = next;
        i += 1;
      } else {
        externalDb = true;
      }
    } else if (arg.startsWith('--storage=')) {
      storage = arg.slice('--storage='.length);
    } else if (arg === '--storage') {
      if (argv[i + 1] && !String(argv[i + 1]).startsWith('-')) {
        storage = String(argv[i + 1]);
        i += 1;
      } else {
        storage = '';
      }
    } else if (arg.startsWith('--lang=') || arg.startsWith('-l=')) {
      // parseLangFlag에서 처리
    } else if (arg === '--lang' || arg === '-l') {
      if (argv[i + 1] && !String(argv[i + 1]).startsWith('-')) {
        i += 1;
      }
    } else if (!arg.startsWith('-')) {
      positionals.push(arg);
    }
  }

  return {
    force,
    nonInteractive,
    dryRun,
    noBackup,
    backupFormat,
    backupTarget,
    backupBranch,
    backupRemote,
    restoreBackup,
    restoreMirror,
    noRestoreBackup,
    purgeMirror,
    ruleFile,
    agent,
    storage,
    externalDb,
    markdownProjection,
    mirror,
    scrub,
    targetDir: positionals[0] || '.',
  };
}

function isImplicitInitInvocation(firstArg, cwd) {
  if (!firstArg) return true;
  if (
    firstArg === '-f' ||
    firstArg === '--force' ||
    firstArg === '-r' ||
    firstArg === '--rule-file' ||
    firstArg === '-a' ||
    firstArg === '--agent' ||
    firstArg === '-l' ||
    firstArg === '--lang' ||
    firstArg === '--storage' ||
    firstArg === '--external-db' ||
    firstArg === '--markdown-projection' ||
    firstArg === '--no-markdown-projection' ||
    firstArg === '--non-interactive' ||
    firstArg === '--restore-backup' ||
    firstArg === '--restore-mirror' ||
    firstArg === '--no-restore-backup' ||
    firstArg === '--backup-branch' ||
    firstArg === '--backup-remote' ||
    firstArg.startsWith('--rule-file=') ||
    firstArg.startsWith('--agent=') ||
    firstArg.startsWith('--storage=') ||
    firstArg.startsWith('--external-db=') ||
    firstArg.startsWith('--restore-backup=') ||
    firstArg.startsWith('--restore-mirror=') ||
    firstArg.startsWith('--backup-branch=') ||
    firstArg.startsWith('--backup-remote=') ||
    firstArg.startsWith('--lang=') ||
    firstArg.startsWith('-l=')
  ) {
    return true;
  }
  if (
    firstArg === '.' ||
    firstArg === '..' ||
    firstArg.includes('/') ||
    firstArg.includes('\\') ||
    fs.existsSync(path.resolve(cwd, firstArg))
  ) {
    return true;
  }
  return false;
}

/**
 * 실제 CLI 자식 프로세스를 스폰하여 { status, stdout, stderr } 반환 (엔트리포인트 스모크용).
 */
function runCliSpawn(args, cwd, options = {}) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    encoding: 'utf-8',
    shell: false,
    input: options.input,
    env: { ...process.env, ...FAST_GIT_ENV, ...(options.env || {}) },
  });
}

/**
 * init/uninstall/update/check-git/DB 명령을 인프로세스로 실행하고 그 외 명령만 실제 CLI로 위임한다.
 */
async function runAcmInProcess(args = [], cwd = process.cwd(), options = {}) {
  if (options.forceSpawn) {
    return runCliSpawn(args, cwd, options);
  }

  const resolvedCwd = path.resolve(cwd || process.cwd());
  const { lang: parsedLang, invalid: invalidLang } = parseLangFlag(args);

  if (invalidLang !== null) {
    const cap = await captureConsoleAndEnv(options.env, () => {
      const tr = createTranslator(resolveLanguage(resolvedCwd));
      console.error(tr('cli.unsupportedLang', { lang: invalidLang }));
      return 1;
    });
    return { status: cap.result, stdout: cap.stdout, stderr: cap.stderr };
  }

  const isImplicitInit = !KNOWN_COMMANDS.has(args[0]) && isImplicitInitInvocation(args[0], resolvedCwd);
  const command = isImplicitInit ? 'init' : args[0];
  const commandArgs = isImplicitInit ? args : args.slice(1);
  const effectiveLang = parsedLang ? normalizeLanguage(parsedLang) : null;

  if (command === 'init') {
    const parsed = parseCliArgs(commandArgs);
    const targetDir = path.resolve(resolvedCwd, parsed.targetDir);
    const cap = await captureConsoleAndEnv({ ...FAST_GIT_ENV, ...(options.env || {}) }, async () => {
      let storage = null;
      if (parsed.storage !== null) {
        storage = normalizeStorageProvider(parsed.storage);
        if (!storage) {
          const tr = createTranslator(resolveLanguage(resolvedCwd, effectiveLang));
          console.error(tr('cli.unsupportedStorage', { storage: parsed.storage }));
          return 1;
        }
      }
      try {
        const result = await install(targetDir, {
          force: parsed.force,
          ruleFile: parsed.ruleFile,
          agent: parsed.agent,
          nonInteractive: parsed.nonInteractive,
          lang: effectiveLang,
          storage,
          externalDb: parsed.externalDb,
          markdownProjection: parsed.markdownProjection,
          mirror: parsed.mirror,
          scrub: parsed.scrub,
          restoreBackup: parsed.restoreBackup,
          restoreMirror: parsed.restoreMirror,
          noRestoreBackup: parsed.noRestoreBackup,
          backupBranch: parsed.backupBranch,
          backupRemote: parsed.backupRemote,
        });
        if (result && result.reason === 'self_repository') {
          return 1;
        }
        return 0;
      } catch (err) {
        const tr = createTranslator(resolveLanguage(resolvedCwd, effectiveLang));
        console.error(tr('cli.installException'), err.message);
        return 1;
      }
    });
    return { status: cap.result, stdout: cap.stdout, stderr: cap.stderr };
  }

  if (command === 'update') {
    const parsed = parseCliArgs(commandArgs);
    const targetDir = path.resolve(resolvedCwd, parsed.targetDir);
    const cap = await captureConsoleAndEnv({ ...FAST_GIT_ENV, ...(options.env || {}) }, async () => {
      try {
        const result = await upgradeInstalledRuntime(targetDir, {
          force: parsed.force,
          nonInteractive: parsed.nonInteractive,
          mirror: parsed.mirror,
          scrub: parsed.scrub,
          storage: parsed.storage ? normalizeStorageProvider(parsed.storage) : null,
          externalDb: parsed.externalDb,
          lang: effectiveLang,
          silent: false,
        });
        if (result && result.cancelled) {
          return 0;
        }
        if (result && result.reason === 'self_repository') {
          return 1;
        }
        if (result && result.reason === 'not_initialized') {
          const tr = createTranslator(resolveLanguage(targetDir, effectiveLang));
          console.error(tr('install.updateNotInitialized', { dir: targetDir }));
          return 1;
        }
        return 0;
      } catch (err) {
        const tr = createTranslator(resolveLanguage(targetDir, effectiveLang));
        console.error(tr('install.updateException'), err.message);
        return 1;
      }
    });
    return { status: cap.result, stdout: cap.stdout, stderr: cap.stderr };
  }

  if (command === 'uninstall' || command === 'remove') {
    const parsed = parseCliArgs(args.slice(1));
    const targetDir = path.resolve(resolvedCwd, parsed.targetDir);
    const cap = await captureConsoleAndEnv({ ...FAST_GIT_ENV, ...(options.env || {}) }, async () => {
      if (parsed.backupFormat !== null) {
        const normFmt = normalizeBackupFormat(parsed.backupFormat);
        if (!normFmt) {
          const tr = createTranslator(resolveLanguage(targetDir, effectiveLang));
          console.error(tr('cli.unsupportedBackupFormat', { format: parsed.backupFormat }));
          return 1;
        }
      }
      if (parsed.backupTarget !== null) {
        const normTgt = normalizeBackupTarget(parsed.backupTarget);
        if (!normTgt) {
          const tr = createTranslator(resolveLanguage(targetDir, effectiveLang));
          console.error(tr('cli.unsupportedBackupTarget', { target: parsed.backupTarget }));
          return 1;
        }
      }
      try {
        const result = await uninstall(targetDir, {
          force: parsed.force,
          nonInteractive: parsed.nonInteractive,
          dryRun: parsed.dryRun,
          noBackup: parsed.noBackup,
          backupFormat: parsed.backupFormat,
          backupTarget: parsed.backupTarget,
          backupBranch: parsed.backupBranch,
          backupRemote: parsed.backupRemote,
          ruleFile: parsed.ruleFile,
          purgeMirror: parsed.purgeMirror,
          lang: effectiveLang,
        });
        if (result && result.reason === 'self_repository') {
          return 1;
        }
        return 0;
      } catch (err) {
        const tr = createTranslator(resolveLanguage(resolvedCwd, effectiveLang));
        console.error(tr('cli.uninstallException'), err.message);
        return 1;
      }
    });
    return { status: cap.result, stdout: cap.stdout, stderr: cap.stderr };
  }

  if (command === 'check-git') {
    const cap = await captureConsoleAndEnv(options.env, () => {
      const status = checkGitEnvironment(resolvedCwd);
      printGitNotice(status, resolveLanguage(resolvedCwd, effectiveLang));
      return 0;
    });
    return { status: cap.result, stdout: cap.stdout, stderr: cap.stderr };
  }

  if (DB_COMMANDS.has(command)) {
    const dbArgs = [command, ...args.slice(1)];
    const envOverrides = {
      ...FAST_GIT_ENV,
      ACM_ROOT_DIR: resolvedCwd,
      ...(options.env || {}),
    };
    if (effectiveLang && !envOverrides.ACM_LANG) {
      envOverrides.ACM_LANG = effectiveLang;
    }
    const cap = await captureConsoleAndEnv(envOverrides, async () => {
      return await runDbCli(dbArgs, resolvedCwd, {
        stdinText: typeof options.input === 'string' ? options.input : undefined,
      });
    });
    return { status: cap.result, stdout: cap.stdout, stderr: cap.stderr };
  }

  return runCliSpawn(args, resolvedCwd, options);
}

/**
 * output 스트림이 프롬프트를 렌더링한 직후 키 시퀀스를 순차 전송해 고정 대기를 제거한다.
 */
function driveTtyPrompt(input, output, keys = ['\r'], delayMs = 8) {
  let idx = 0;
  let timer = null;
  let started = false;

  const sendNext = () => {
    if (idx >= keys.length || input.writableEnded || input.destroyed) return;
    input.write(keys[idx++]);
    if (idx < keys.length) {
      timer = setTimeout(sendNext, delayMs);
    }
  };

  const onData = () => {
    if (started) return;
    started = true;
    output.removeListener('data', onData);
    timer = setTimeout(sendNext, delayMs);
  };

  output.on('data', onData);
  const fallback = setTimeout(() => {
    if (!started) {
      started = true;
      output.removeListener('data', onData);
      sendNext();
    }
  }, 50);

  return () => {
    output.removeListener('data', onData);
    if (timer) clearTimeout(timer);
    clearTimeout(fallback);
  };
}

module.exports = {
  ROOT_DIR,
  CLI_PATH,
  FAST_GIT_ENV,
  runGitFast,
  initGitRepoFast,
  cloneGitRepoFast,
  pushLocalBranchFast,
  captureConsoleAndEnv,
  runCliSpawn,
  runGroupStatusDirect,
  runAcmInProcess,
  driveTtyPrompt,
};
