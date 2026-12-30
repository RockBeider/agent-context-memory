/**
 * scripts/acm/group-status.cjs
 *
 * Agent Context Memory task-centric change classifier, atomic commit runner,
 * and automatic task-completed archive engine.
 *
 * [Source Priority]
 * 1st: .agents/acm/task/task.md (or legacy .agents/task/task.md) ([Ready] first, then [In Progress] active tasks)
 * 2nd: Smart auxiliary buckets for remaining unmapped files (rules, memory, scripts, ui, core, misc)
 *
 * [CLI Options]
 *   node scripts/acm/group-status.cjs                      : Interactive task selection & commit prompt
 *   node scripts/acm/group-status.cjs --dry-run            : Preview groupings and commit messages without committing
 *   node scripts/acm/group-status.cjs --compact            : Compact 1-line summary (low-token agent view)
 *   node scripts/acm/group-status.cjs --commit=<num|TSK-X> : Commit a specific group or TSK ID and auto-archive
 *     [--with=<TSK-Y>] [--approve=<code>]                 : Bundle a crossed task / approve the displayed ranges
 *       (an in-progress TSK-Y takes the commit over instead; --with=none cancels it)
 *     [--type=<type>] [--scope=<scope>]                   : Set the commit type / scope instead of inferring it
 *   node scripts/acm/group-status.cjs --all                : Sequentially commit all [Ready] tasks and auto-archive
 *   Adding --dry-run (or --status) to --commit / --all runs the same checks and changes nothing;
 *   the exit code matches the real run, except that commit hooks are not run
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const readline = require('readline');
const checkGitMod = require('./check-git.cjs');
const { resolveInitialPushState, reconcilePushState } = require('./push-state.cjs');
const { loadConfig } = require('./storage/config.cjs');
const { createMemoryStore } = require('./storage/memory-store.cjs');
const { OPEN_SUBTASKS_ERROR_CODE, evaluateCommitEligibility } = require('./storage/task-hygiene.cjs');
const { assessTaskInStore, formatCandidateLines, serializeHints } = require('./knowledge-advisor.cjs');
const { resolveTaskFiles, resolveMemoryFiles } = require('./storage/markdown-bridge.cjs');
const {
  TASK_ID_REGEX_SOURCE,
  PATTERN_ID_REGEX_SOURCE,
  ADR_ID_REGEX_SOURCE,
  parseCode,
  normalizeCodeInput,
  normalizeTaskStatus,
  toDisplayStatus,
} = require('./storage/id-utils.cjs');
const { parseLangFlag, resolveLanguage, createTranslator } = require('./i18n.cjs');
const {
  isInteractiveTerminal,
  detectRuleLanguageDrift,
  formatRuleLanguageDrift,
} = require('./sync-agent-rules.cjs');

const BULLET_TASK_HEADER_RE = new RegExp(
  `^-\\s*\\[([^\\]]*)\\]\\s*\\*\\*(?:(${TASK_ID_REGEX_SOURCE})[\\.:]\\s*)(.+?)\\*\\*`,
  'i'
);
const NUMBERED_SECTION_RE =
  /^#{2,4}\s*[0-9]+[\.:]\s*(?:Active\s*Tasks?|Notes?|Rules?|Overview|활성\s*(?:작업|태스크)|참고|규칙|개요)/i;
const MD_PREFIXED_TASK_HEADER_RE = /^#{2,4}\s*(TSK-[A-Z0-9]+)[\.:]\s*(.+)$/i;
const MD_NUMERIC_TASK_HEADER_RE = /^#{3,4}\s*([0-9]+)[\.:]\s*(.+)$/i;
const ADR_DETAIL_HEADER_RE = new RegExp(
  `^(?:(${ADR_ID_REGEX_SOURCE})\\]\\s*\\[)?([0-9]{4}-[0-9]{2}-[0-9]{2})\\]\\s*(.+)$`,
  'i'
);
const PATTERN_INDEX_ROW_RE = new RegExp(
  `^\\|\\s*(?:\\*\\*)?(${PATTERN_ID_REGEX_SOURCE})(?:\\*\\*)?\\s*\\|\\s*([^|]+)\\|\\s*([^|]+)\\|\\s*([^|]+)\\|`,
  'i'
);
const PATTERN_SHARD_HEADER_RE = new RegExp(`^#\\s*\\[(${PATTERN_ID_REGEX_SOURCE})\\]\\s*(.+)$`, 'im');

function resolveProjectRoot() {
  if (process.env.ACM_ROOT_DIR) {
    return path.resolve(process.env.ACM_ROOT_DIR);
  }
  const normDir = __dirname.replace(/\\/g, '/');
  if (normDir.endsWith('/.agents/acm/runtime')) {
    return path.resolve(__dirname, '..', '..', '..');
  }
  if (normDir.endsWith('/scripts/acm')) {
    return path.resolve(__dirname, '..', '..');
  }
  return process.cwd();
}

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

/**
 * HEAD의 전체(40자리) 커밋 SHA를 반환한다. 태스크 레코드에는 전체 SHA를 저장하고,
 * 로그·반환값 표시는 shortSha()로 7자리만 노출한다.
 */
function getHeadSha() {
  if (!process.env.GIT_DIR && typeof checkGitMod.resolveGitRefFast === 'function') {
    const fastSha = checkGitMod.resolveGitRefFast(GIT_TOPLEVEL, 'HEAD');
    if (fastSha) {
      return fastSha;
    }
  }
  const res = spawnSync(getGitBin(), ['rev-parse', 'HEAD'], {
    cwd: GIT_TOPLEVEL,
    encoding: 'utf-8',
    shell: false,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return !res.error && res.status === 0 ? String(res.stdout || '').trim() : '';
}

function shortSha(sha) {
  return sha ? String(sha).slice(0, 7) : '';
}

function resolveGitSubdirPrefix(gitToplevel, rootDir) {
  const rel = path.relative(path.resolve(gitToplevel), path.resolve(rootDir)).replace(/\\/g, '/');
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    return '';
  }
  return rel.replace(/\/+$/, '');
}

let _cachedPatterns = null;
let ROOT_DIR;
let GIT_TOPLEVEL;
let GIT_SUBDIR_PREFIX;
let ACTIVE_LANG;
let tr;
let TASK_FILE;
let TASK_COMPLETED_FILE;
let CHANGELOG_FILE;
let PATTERNS_INDEX_FILE;
let PATTERNS_DIR;

// 출력 채널: CLI 모드는 console, 프로그래매틱(silent) 모드는 내부 버퍼로 수집한다.
const out = {
  silent: false,
  logs: [],
  warnings: [],
  errors: [],
  log(msg) {
    if (this.silent) this.logs.push(String(msg));
    else console.log(msg);
  },
  warn(...args) {
    if (this.silent) this.warnings.push(args.map(String).join(' '));
    else console.warn(...args);
  },
  error(msg) {
    if (this.silent) this.errors.push(String(msg));
    else console.error(msg);
  },
};

function gitStdio() {
  return out.silent ? ['ignore', 'pipe', 'pipe'] : 'inherit';
}

function spawnDetail(res) {
  if (!out.silent || !res) return '';
  const detail = String(res.stderr || res.stdout || '').trim();
  return detail ? '\n' + detail : '';
}

/**
 * 모듈 전역 컨텍스트(루트 경로, 언어, 파일 경로)를 지정 workspace 기준으로 초기화한다.
 */
function initContext(rootDir, { lang = null, silent = false } = {}) {
  ROOT_DIR = path.resolve(rootDir);
  GIT_TOPLEVEL = resolveGitToplevel(ROOT_DIR);
  GIT_SUBDIR_PREFIX = resolveGitSubdirPrefix(GIT_TOPLEVEL, ROOT_DIR);
  ACTIVE_LANG = resolveLanguage(ROOT_DIR, lang);
  tr = createTranslator(ACTIVE_LANG);
  const taskFiles = resolveTaskFiles(ROOT_DIR);
  TASK_FILE = taskFiles.taskFile;
  TASK_COMPLETED_FILE = taskFiles.completedFile;
  const memFiles = resolveMemoryFiles(ROOT_DIR);
  CHANGELOG_FILE = memFiles.changelogFile;
  PATTERNS_INDEX_FILE = memFiles.patternsIndexFile;
  PATTERNS_DIR = memFiles.patternsDir;
  _cachedPatterns = null;
  out.silent = silent;
  out.logs = [];
  out.warnings = [];
  out.errors = [];
}

/**
 * 동기 컨텍스트 격리 실행: 이전 컨텍스트를 저장·복원하여 중첩 호출 및 다중 workspace 전환에 안전하다.
 */
function withContext(rootDir, opts, fn) {
  const saved = {
    ROOT_DIR, GIT_TOPLEVEL, GIT_SUBDIR_PREFIX, ACTIVE_LANG, tr, TASK_FILE,
    TASK_COMPLETED_FILE, CHANGELOG_FILE, PATTERNS_INDEX_FILE, PATTERNS_DIR,
    cachedPatterns: _cachedPatterns,
    silent: out.silent, logs: out.logs, warnings: out.warnings, errors: out.errors,
  };
  initContext(rootDir, opts);
  try {
    return fn();
  } finally {
    ROOT_DIR = saved.ROOT_DIR;
    GIT_TOPLEVEL = saved.GIT_TOPLEVEL;
    GIT_SUBDIR_PREFIX = saved.GIT_SUBDIR_PREFIX;
    ACTIVE_LANG = saved.ACTIVE_LANG;
    tr = saved.tr;
    TASK_FILE = saved.TASK_FILE;
    TASK_COMPLETED_FILE = saved.TASK_COMPLETED_FILE;
    CHANGELOG_FILE = saved.CHANGELOG_FILE;
    PATTERNS_INDEX_FILE = saved.PATTERNS_INDEX_FILE;
    PATTERNS_DIR = saved.PATTERNS_DIR;
    _cachedPatterns = saved.cachedPatterns;
    out.silent = saved.silent;
    out.logs = saved.logs;
    out.warnings = saved.warnings;
    out.errors = saved.errors;
  }
}

initContext(resolveProjectRoot(), { lang: parseLangFlag(process.argv.slice(2)).lang });

/**
 * 1. Parses Git working tree changes. Returns null when outside a Git repo or Git is unavailable.
 */
function getGitStatus() {
  if (
    !process.env.GIT_DIR &&
    !process.env.GIT_WORK_TREE &&
    typeof checkGitMod.hasDotGitInAncestors === 'function' &&
    !checkGitMod.hasDotGitInAncestors(ROOT_DIR)
  ) {
    return null;
  }
  try {
    const res = spawnSync(getGitBin(), ['-c', 'core.quotepath=false', '--no-pager', 'status', '--porcelain=v1', '-uall'], {
      cwd: GIT_TOPLEVEL,
      encoding: 'utf-8',
      shell: false,
      env: { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat' },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (res.error || res.status !== 0) {
      return null;
    }
    const raw = res.stdout || '';
    if (!raw.trim()) return [];

    const list = [];
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length >= 3);

    for (const line of lines) {
      const code = line.slice(0, 2);
      const rawPath = line.slice(3).trim();

      if (rawPath.includes(' -> ')) {
        const parts = rawPath.split(' -> ').map((p) => p.replace(/^"|"$/g, '').trim());
        const oldFile = parts[0].replace(/\\/g, '/');
        const newFile = parts[1].replace(/\\/g, '/');
        list.push({
          code: code.trim(),
          rawCode: code,
          file: newFile,
          oldFile,
          isRename: true,
        });
      } else {
        const file = rawPath.replace(/^"|"$/g, '').trim().replace(/\\/g, '/');
        list.push({
          code: code.trim(),
          rawCode: code,
          file,
          isRename: false,
        });
      }
    }
    return list;
  } catch (_) {
    // Graceful fallback when Git is unavailable or directory is not a repository
    return null;
  }
}

/**
 * 2. Parses .agents/task/task.md (supports English/Korean bullet & heading formats, skips codeblocks and TSK-SAMPLE).
 */
function parseTaskMd() {
  if (!fs.existsSync(TASK_FILE)) return [];
  try {
    const content = fs.readFileSync(TASK_FILE, 'utf-8');
    const tasks = [];
    const lines = content.split(/\r?\n/);

    let currentTask = null;
    let inTargetSection = false;
    let inDetailSection = false;
    let inCodeBlock = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // Ignore sample blocks inside Markdown fenced codeblocks
      if (/^\s*(?:>\s*)?```/.test(line)) {
        inCodeBlock = !inCodeBlock;
        continue;
      }
      if (inCodeBlock) continue;

      const bulletHeaderMatch = line.match(BULLET_TASK_HEADER_RE);
      const isNumberedSectionTitle = NUMBERED_SECTION_RE.test(line);
      const mdHeaderMatch =
        !bulletHeaderMatch && !isNumberedSectionTitle
          ? line.match(MD_PREFIXED_TASK_HEADER_RE) || line.match(MD_NUMERIC_TASK_HEADER_RE)
          : null;

      if (!bulletHeaderMatch && !mdHeaderMatch && /^(?:##\s|###\s|---)/.test(line)) {
        if (currentTask) {
          tasks.push(currentTask);
          currentTask = null;
        }
        inTargetSection = false;
        inDetailSection = false;
        continue;
      }

      if (bulletHeaderMatch || mdHeaderMatch) {
        if (currentTask) tasks.push(currentTask);
        inTargetSection = false;
        inDetailSection = false;

        const rawStatus = bulletHeaderMatch ? bulletHeaderMatch[1].trim() : '';
        const rawId = (bulletHeaderMatch ? bulletHeaderMatch[2] : mdHeaderMatch[1]).trim();
        const parsed = parseCode(rawId, 'TSK');
        if (!parsed) {
          currentTask = null;
          continue;
        }

        const tskId = parsed.code;
        let fullTitle = (bulletHeaderMatch ? bulletHeaderMatch[3] : mdHeaderMatch[2]).trim();

        let statusRaw = rawStatus;
        const statusMatch = fullTitle.match(/\[(.*?)\]$/);
        if (statusMatch) {
          statusRaw = statusMatch[1].trim();
          fullTitle = fullTitle.replace(/\[(.*?)\]$/, '').trim();
        }
        const canonicalStatus = normalizeTaskStatus(statusRaw);

        currentTask = {
          source: 'task',
          id: `task-${tskId}`,
          taskNum: parsed.num !== null ? String(parsed.num) : '',
          tskId,
          title: `[${tskId}] ${fullTitle}`,
          rawTitle: fullTitle,
          canonicalStatus,
          status: toDisplayStatus(canonicalStatus, ACTIVE_LANG),
          purpose: '',
          details: [],
          targetPatterns: [],
        };
        continue;
      }

      if (!currentTask) continue;

      const statusPropMatch = line.match(/^\s*-\s*\*\*(?:Status|상태)\*\*:\s*\[?([^\]\r\n]+)\]?/i);
      if (statusPropMatch) {
        const parsed = statusPropMatch[1].trim();
        if (parsed) {
          currentTask.canonicalStatus = normalizeTaskStatus(parsed);
          currentTask.status = toDisplayStatus(currentTask.canonicalStatus, ACTIVE_LANG);
        }
        continue;
      }

      const purposeMatch = line.match(/^\s*-\s*\*\*(?:Purpose|Goal|Background|목적|배경)\*\*:\s*(.+)$/i);
      if (purposeMatch) {
        inTargetSection = false;
        inDetailSection = false;
        currentTask.purpose = purposeMatch[1].trim();
        continue;
      }

      const resultMatch = line.match(
        /^\s*-\s*\*\*(?:Results?|Summary|Changes|Details|수행\s*결과|작업\s*(?:요약|내용)|수정\s*(?:내역|내용)|세부\s*(?:내용|작업))\*\*:\s*(.*)$/i
      );
      if (resultMatch) {
        inTargetSection = false;
        inDetailSection = true;
        const inlineDetail = resultMatch[1].replace(/\*\*/g, '').trim();
        if (inlineDetail.length > 3 && currentTask.details.length < 10) {
          currentTask.details.push(inlineDetail);
        }
        continue;
      }

      const targetMatch = line.match(
        /^\s*-\s*\*\*(?:Targets?|Files?|Scope|Changed\s*Files?|Related\s*Files?|Target\s*(?:Files?|Area)|(?:대상|관련|수정|변경)\s*(?:영역|파일|목록)?)\*\*:\s*(.*)$/i
      );
      if (targetMatch) {
        inTargetSection = true;
        inDetailSection = false;
        const rawTargets = targetMatch[1].trim();
        if (rawTargets) {
          const backtickMatches = rawTargets.match(/`([^`]+)`/g);
          if (backtickMatches) {
            currentTask.targetPatterns.push(
              ...backtickMatches.map((m) => m.replace(/`/g, '').trim().replace(/\\/g, '/'))
            );
          } else {
            currentTask.targetPatterns.push(
              ...rawTargets.split(',').map((tItem) => tItem.trim().replace(/\\/g, '/')).filter(Boolean)
            );
          }
        }
        continue;
      }

      // Reset nested section flags on other metadata keys (e.g. Registered, Priority)
      if (/^\s*-\s*\*\*[^*]+\*\*:/.test(line)) {
        inTargetSection = false;
        inDetailSection = false;
        continue;
      }

      if (inTargetSection) {
        const backtickMatches = line.match(/`([^`]+)`/g);
        if (backtickMatches) {
          currentTask.targetPatterns.push(
            ...backtickMatches.map((m) => m.replace(/`/g, '').trim().replace(/\\/g, '/'))
          );
          continue;
        }
        const subTargetMatch = line.match(/^\s{2,}-\s*`?([^`\r\n]+)`?/);
        if (subTargetMatch) {
          currentTask.targetPatterns.push(subTargetMatch[1].trim().replace(/\\/g, '/'));
          continue;
        }
      }

      const detailMatch = inDetailSection
        ? line.match(/^\s{2,}-\s*(.+)$/)
        : line.match(/^\s{4,}-\s*(.+)$/);
      if (detailMatch && !/\*\*(?:Target|Purpose|Goal|Background|Related|대상|관련|목적)/i.test(line)) {
        const detailText = detailMatch[1].replace(/\*\*/g, '').trim();
        if (detailText.length > 3 && currentTask.details.length < 10) {
          currentTask.details.push(detailText);
        }
      }
    }

    if (currentTask) tasks.push(currentTask);
    return tasks;
  } catch (err) {
    out.warn(tr('groupStatus.taskParseWarn'), err.message);
    return [];
  }
}

/**
 * 3. Parses .agents/memory/project-changelog.md (excludes LOG-00 sample).
 */
function parseChangelog() {
  if (!fs.existsSync(CHANGELOG_FILE)) return [];
  try {
    const content = fs.readFileSync(CHANGELOG_FILE, 'utf-8');
    const sections = [];
    const dateBlocks = content.split(/^###\s*\[/m).slice(1);

    for (const block of dateBlocks) {
      const firstLineEnd = block.indexOf('\n');
      const headerLine = (firstLineEnd !== -1 ? block.slice(0, firstLineEnd) : block).trim();
      const headerMatch = headerLine.match(ADR_DETAIL_HEADER_RE);
      if (!headerMatch) continue;

      let logId = '';
      if (headerMatch[1]) {
        const parsedLog = parseCode(headerMatch[1], 'LOG');
        if (!parsedLog) continue;
        logId = parsedLog.code;
      }
      const date = headerMatch[2];
      const title = headerMatch[3].trim();

      if (/sample|양식\s*샘플|commit/i.test(title)) continue;

      const blockTime = new Date(date).getTime();
      const diffDays = (Date.now() - blockTime) / (1000 * 60 * 60 * 24);
      if (!isNaN(diffDays) && diffDays > 14) continue;

      const body = firstLineEnd !== -1 ? block.slice(firstLineEnd) : '';

      const backticks = body.match(/`([^`]+)`/g) || [];
      const targetPatterns = [];
      for (const b of backticks) {
        const clean = b.replace(/`/g, '').trim().replace(/\\/g, '/');
        if (
          clean.includes('/') ||
          clean.endsWith('.js') ||
          clean.endsWith('.cjs') ||
          clean.endsWith('.jsx') ||
          clean.endsWith('.ts') ||
          clean.endsWith('.tsx') ||
          clean.endsWith('.css') ||
          clean.endsWith('.md')
        ) {
          targetPatterns.push(clean);
        }
      }

      const purposeMatch = body.match(/-\s*\*\*([^*]+)\*\*:\s*([^\n]+)/);
      const purpose = purposeMatch
        ? tr('groupStatus.changelogPurposeFallback', { key: purposeMatch[1], val: purposeMatch[2] })
        : '';

      sections.push({
        source: 'changelog',
        id: logId ? `changelog-${logId}` : `changelog-${date}`,
        logId,
        date,
        title: logId ? `[${logId}] ${title}` : title,
        status: tr('groupStatus.memoryStatus', { id: logId || date }),
        purpose,
        details: [],
        targetPatterns: Array.from(new Set(targetPatterns)),
      });
    }
    return sections;
  } catch (_) {
    return [];
  }
}


/**
 * 4. Parses .agents/memory/patterns/*.md sharded patterns (excludes P-00 sample).
 */
function parseLearnedPatterns() {
  if (_cachedPatterns) {
    return _cachedPatterns;
  }

  const patterns = [];
  if (!fs.existsSync(PATTERNS_DIR)) return patterns;

  try {
    const indexMetaMap = new Map();
    if (fs.existsSync(PATTERNS_INDEX_FILE)) {
      const indexContent = fs.readFileSync(PATTERNS_INDEX_FILE, 'utf-8');
      const lines = indexContent.split(/\r?\n/);
      for (const line of lines) {
        const match = line.match(PATTERN_INDEX_ROW_RE);
        if (match) {
          const parsed = parseCode(match[1], 'P');
          if (!parsed) continue;
          const id = parsed.code;
          const category = match[2].trim();
          const summary = match[3].trim();
          const linkCol = match[4].trim();
          const linkMatch = linkCol.match(/\(([^)]+)\)/);
          const rawPath = linkMatch ? linkMatch[1] : linkCol;
          const fileName = path.basename(rawPath);
          indexMetaMap.set(fileName, { id, category, summary });
        }
      }
    }

    const files = fs
      .readdirSync(PATTERNS_DIR)
      .filter((f) => f.endsWith('.md') && !/^P-00\b/i.test(f) && !/sample/i.test(f));

    for (const file of files) {
      const filePath = path.join(PATTERNS_DIR, file);
      const content = fs.readFileSync(filePath, 'utf-8');

      const meta = indexMetaMap.get(file);
      let id = meta ? meta.id : null;
      let category = meta ? meta.category : null;

      if (!id || !category) {
        const headerMatch = content.match(PATTERN_SHARD_HEADER_RE);
        if (!headerMatch) continue;
        const parsed = parseCode(headerMatch[1], 'P');
        if (!parsed) continue;
        id = parsed.code;
        category = headerMatch[2].trim();
      }

      const dateMatch = content.match(/\*\*(?:Date|Registered|일자|등록일)\*\*:\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/i);
      const date = dateMatch ? dateMatch[1] : '';

      const causeMatch = content.match(
        /\*\*(?:Symptom(?:\s*&\s*Root\s*Cause)?|Root\s*Cause|Cause|증상\s*및\s*원인)\*\*:\s*([^\r\n]+)/i
      );
      const cause = causeMatch ? causeMatch[1].trim() : '';

      const patternMatch = content.match(
        /\*\*(?:Solution(?:\s*Pattern)?|Resolution|해결\s*패턴)\*\*:\s*([^\r\n]+)/i
      );
      const resolution = patternMatch ? patternMatch[1].trim() : '';

      const backticks = content.match(/`([^`]+)`/g) || [];
      const targetPatterns = backticks
        .map((b) => b.replace(/`/g, '').trim().replace(/\\/g, '/'))
        .filter(
          (c) =>
            c.includes('/') ||
            c.endsWith('.js') ||
            c.endsWith('.cjs') ||
            c.endsWith('.jsx') ||
            c.endsWith('.ts') ||
            c.endsWith('.tsx') ||
            c.endsWith('.css')
        );

      if (targetPatterns.length > 0) {
        patterns.push({
          source: 'pattern',
          id: `pattern-${id.toLowerCase()}`,
          category,
          date,
          title: tr('groupStatus.patternTitle', { id, category }),
          status: tr('groupStatus.memoryStatus', { id }),
          purpose: meta && meta.summary ? meta.summary : cause || resolution,
          details: resolution ? [resolution] : [],
          targetPatterns: Array.from(new Set(targetPatterns)),
        });
      }
    }

    _cachedPatterns = patterns;
  } catch (_) {
    // Return empty array on parse failure
  }

  return patterns;
}

function matchesSinglePattern(normFile, normPat) {
  if (normFile === normPat) return true;

  const cleanDirPat = normPat.replace(/\/$/, '');
  if (cleanDirPat && normFile.startsWith(cleanDirPat + '/')) {
    return true;
  }

  if (normPat.includes('*')) {
    const regexStr =
      '^' +
      normPat
        .split('*')
        .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*') +
      '$';
    if (new RegExp(regexStr).test(normFile)) return true;
  }

  if (!normPat.includes('/') && path.basename(normFile) === normPat) {
    const rootEquivalent = GIT_SUBDIR_PREFIX ? `${GIT_SUBDIR_PREFIX}/${normPat}` : normPat;
    const rootEquivalentExists =
      fs.existsSync(path.join(ROOT_DIR, normPat)) ||
      fs.existsSync(path.join(GIT_TOPLEVEL, normPat));
    if (rootEquivalentExists && normFile !== rootEquivalent && normFile !== normPat) {
      return false;
    }
    return true;
  }

  return false;
}

/**
 * 5. Determines whether a file path matches a target pattern (supports subproject paths under a parent .git).
 */
function isFileMatch(filePath, pattern) {
  const normFile = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  const normPat = pattern.replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!normPat) return false;

  if (matchesSinglePattern(normFile, normPat)) {
    return true;
  }

  if (
    GIT_SUBDIR_PREFIX &&
    normPat !== GIT_SUBDIR_PREFIX &&
    !normPat.startsWith(GIT_SUBDIR_PREFIX + '/')
  ) {
    const scopedPat = normPat === '.' ? `${GIT_SUBDIR_PREFIX}/` : `${GIT_SUBDIR_PREFIX}/${normPat}`;
    if (matchesSinglePattern(normFile, scopedPat)) {
      return true;
    }
  }

  return false;
}

/**
 * Checks whether a target pattern represents a directory.
 */
function isDirectoryPattern(pattern) {
  const clean = pattern.replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!clean) return false;
  if (clean.endsWith('/')) return true;
  try {
    const fullInRoot = path.join(ROOT_DIR, clean);
    if (fs.existsSync(fullInRoot) && fs.statSync(fullInRoot).isDirectory()) {
      return true;
    }
    if (GIT_TOPLEVEL !== ROOT_DIR) {
      const fullInGit = path.join(GIT_TOPLEVEL, clean);
      return fs.existsSync(fullInGit) && fs.statSync(fullInGit).isDirectory();
    }
    return false;
  } catch (_) {
    return false;
  }
}

// 커밋 scope 분류: 파일별로 위에서부터 처음 일치하는 규칙 하나만 적용한다(경로 세그먼트 기준).
const RULE_FILE_NAMES = new Set([
  'agents.md',
  'claude.md',
  'claude.local.md',
  'gemini.md',
  '.clinerules',
  '.cursorrules',
  '.windsurfrules',
  'acm_governance.md',
]);
const DOC_FILE_RE = /^(readme|changelog|contributing|license)([.-].*)?$/;
const CONFIG_FILE_RE = /^(package(-lock)?\.json|tsconfig([.-].*)?\.json)$/;
const SCOPE_TOKEN_RE = /[^a-z0-9-]/g;

// 다수결 동률 시 우선순위(앞쪽 우선). 확장 디렉터리 scope(예: vscode)는 'extension' 슬롯 순위를 따른다.
const COMMIT_SCOPE_PRIORITY = [
  'task',
  'memory',
  'rules',
  'viewer',
  'extension',
  'ci',
  'scripts',
  'docs',
  'config',
  'ui',
  'components',
  'tests',
];
// 보조 scope: 다른 scope가 하나도 없을 때만 집계한다.
const SUPPORTING_COMMIT_SCOPES = new Set(['tests']);

function normalizeScopePath(filePath, subdirPrefix) {
  let p = String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
  const prefix = String(subdirPrefix || '').replace(/\\/g, '/').replace(/^\.\/|\/+$/g, '');
  if (prefix && p.startsWith(`${prefix}/`)) {
    p = p.slice(prefix.length + 1);
  }
  return p;
}

/**
 * 단일 파일 경로를 커밋 scope로 분류한다. 일치 규칙이 없으면 빈 문자열을 반환한다.
 * @returns {{ scope: string, slot: string }}
 */
function classifyCommitScopeFile(filePath, subdirPrefix) {
  const p = normalizeScopePath(filePath, subdirPrefix);
  const none = { scope: '', slot: '' };
  if (!p) return none;
  const segs = p.split('/').filter(Boolean);
  const base = (segs[segs.length - 1] || '').toLowerCase();
  const dirs = segs.slice(0, -1).map((s) => s.toLowerCase());
  const hit = (scope) => ({ scope, slot: scope });

  if (p.startsWith('.agents/acm/task/') || p.startsWith('.agents/task/')) return hit('task');
  if (p.startsWith('.agents/acm/memory/') || p.startsWith('.agents/memory/')) return hit('memory');
  if (RULE_FILE_NAMES.has(base) || dirs.includes('rules')) return hit('rules');
  if (dirs.includes('viewer') || dirs.includes('viewer-src')) return hit('viewer');
  if (dirs[0] === 'extensions') {
    const name = dirs.length >= 2 ? dirs[1].replace(SCOPE_TOKEN_RE, '') : '';
    return { scope: name || 'extensions', slot: 'extension' };
  }
  if (dirs[0] === '.github') return hit('ci');
  if (dirs.includes('scripts') || dirs[0] === 'bin') return hit('scripts');
  if (dirs.includes('docs') || DOC_FILE_RE.test(base)) return hit('docs');
  if (CONFIG_FILE_RE.test(base) || /\.config\.[a-z0-9]+$/.test(base)) return hit('config');
  if (dirs.includes('ui') || dirs.includes('styles') || /\.(css|scss|sass|less)$/.test(base)) return hit('ui');
  if (dirs.includes('components')) return hit('components');
  if (
    dirs.includes('tests') ||
    dirs.includes('test') ||
    dirs.includes('__tests__') ||
    /\.(test|spec)\.[a-z0-9]+$/.test(base)
  ) {
    return hit('tests');
  }
  return none;
}

/**
 * 변경 파일 목록에서 커밋 scope를 추론한다: 파일별 분류 후 다수결, 동률은 COMMIT_SCOPE_PRIORITY 순.
 * @param {string[]} filePaths git 최상위 기준(또는 ACM 루트 기준) 경로 목록
 * @param {{ subdirPrefix?: string }} [options] 모노레포 하위 프로젝트 접두사(제거 후 판정)
 * @returns {string} scope (일치 규칙이 없으면 '')
 */
function inferCommitScope(filePaths, options = {}) {
  const subdirPrefix = options.subdirPrefix || '';
  const tally = new Map();
  for (const fp of filePaths || []) {
    const { scope, slot } = classifyCommitScopeFile(fp, subdirPrefix);
    if (!scope) continue;
    const entry = tally.get(scope) || { count: 0, slot };
    entry.count += 1;
    tally.set(scope, entry);
  }
  const hasPrimary = [...tally.values()].some((e) => !SUPPORTING_COMMIT_SCOPES.has(e.slot));
  const rank = (slot) => {
    const idx = COMMIT_SCOPE_PRIORITY.indexOf(slot);
    return idx === -1 ? COMMIT_SCOPE_PRIORITY.length : idx;
  };

  let best = '';
  let bestEntry = null;
  for (const [scope, entry] of tally) {
    if (hasPrimary && SUPPORTING_COMMIT_SCOPES.has(entry.slot)) continue;
    if (
      !bestEntry ||
      entry.count > bestEntry.count ||
      (entry.count === bestEntry.count && rank(entry.slot) < rank(bestEntry.slot)) ||
      (entry.count === bestEntry.count && rank(entry.slot) === rank(bestEntry.slot) && scope < best)
    ) {
      best = scope;
      bestEntry = entry;
    }
  }
  return best;
}

/**
 * 6. Builds Conventional Commit header and body.
 */
function buildCommitMessage(task, files) {
  // task.title에는 태스크 코드가 붙어 있어 코드의 글자(예: CD)가 유형 키워드로 잡힌다.
  const title = task.rawTitle || task.title;
  let type = 'feat';

  if (/perf|optimiz|cach|speed|latency|benchmark|성능|최적화|프로파일링|캐싱|속도/i.test(title)) {
    type = 'perf';
  } else if (/fix|bug|error|issue|patch|resolve|hotfix|crash|버그|수정|오류|픽스|제거|투명화/i.test(title)) {
    type = 'fix';
  } else if (/doc|readme|guide|spec|changelog|adr|archive|문서|가이드|정합성|명세|동기화|규약|아카이브/i.test(title)) {
    type = 'docs';
  } else if (/refactor|clean|restructur|simplif|normaliz|extract|decoupl|리팩토링|정규화|정본|이원화|독립/i.test(title)) {
    type = 'refactor';
  } else if (/chore|tool|script|build|pipeline|config|ci|cd|deps|release|도구|스크립트|빌드|파이프라인|설정/i.test(title)) {
    type = 'chore';
  }

  const scope = inferCommitScope(
    files.map((f) => f.file),
    { subdirPrefix: GIT_SUBDIR_PREFIX }
  );

  const prefix = scope ? `${type}(${scope})` : type;
  const taskPrefix = task.tskId ? `[${task.tskId}] ` : task.taskNum ? `[Task #${task.taskNum}] ` : '';
  const cleanTitle = (task.rawTitle || task.title || '').replace(/^\[TSK-[A-Z0-9]+\]\s*/i, '');
  const header = `${prefix}: ${taskPrefix}${cleanTitle}`;

  const bodyLines = [];
  if (task.purpose) {
    bodyLines.push(tr('groupStatus.commitBodyPurpose', { purpose: task.purpose }));
  }
  if (task.details && task.details.length > 0) {
    bodyLines.push(tr('groupStatus.commitBodyDetails'));
    task.details.slice(0, 6).forEach((d) => bodyLines.push(`  - ${d}`));
  }

  return {
    header,
    body: bodyLines.join('\n'),
    full: bodyLines.length > 0 ? `${header}\n\n${bodyLines.join('\n')}` : header,
  };
}

const COMMIT_TYPES = ['feat', 'fix', 'docs', 'refactor', 'perf', 'test', 'chore', 'build', 'ci', 'style', 'revert'];
const COMMIT_SCOPE_RE = /^[A-Za-z0-9][A-Za-z0-9_./-]*$/;

/** 추정한 커밋 유형·범위를 지정한 값으로 바꾼다. 지정하지 않은 쪽은 추정값을 유지한다. */
function applyCommitLabel(group, { type = null, scope = null } = {}) {
  if (!type && !scope) return group;
  const { message } = group;
  const header = message.header.replace(/^([a-z]+)(?:\(([^)]*)\))?(?=: )/, (_, inferredType, inferredScope) => {
    const finalScope = scope || inferredScope;
    return (type || inferredType) + (finalScope ? `(${finalScope})` : '');
  });
  return {
    ...group,
    labelArgs: [...(type ? ['--type=' + type] : []), ...(scope ? ['--scope=' + scope] : [])],
    message: { ...message, header, full: header + message.full.slice(message.header.length) },
  };
}

/**
 * Loads active tasks from SQLite DB or Markdown source based on .agents/config.json.
 */
const partial = require('./partial-commit.cjs');

function loadTasksFromStore() {
  const cfg = loadConfig(ROOT_DIR);
  if (cfg.storage && cfg.storage.provider === 'sqlite') {
    const store = createMemoryStore(ROOT_DIR, { config: cfg, skipProjection: true });
    try {
      let tasks = store.listTasks({ includeDone: false });
      if (tasks.length === 0 && cfg.storage.markdownProjection !== false) {
        const mdTasks = parseTaskMd().filter((item) => item.canonicalStatus !== 'done');
        if (mdTasks.length > 0) {
          for (const item of mdTasks) {
            store.upsertTask(
              {
                code: item.tskId,
                title: item.rawTitle,
                status: item.canonicalStatus,
                purpose: item.purpose,
                results: item.details,
                targets: item.targetPatterns,
              },
              { skipValidation: true, skipProjection: true }
            );
          }
          tasks = store.listTasks({ includeDone: false });
        }
      }
      // listTasks({ includeDone: false })는 삭제·완료되지 않은 태스크만 반환하므로 여기서 모은 자식이 곧 미완료 하위 태스크다.
      const openChildrenByParent = new Map();
      for (const task of tasks) {
        if (!task.parentCode) continue;
        const key = String(task.parentCode).toUpperCase();
        if (!openChildrenByParent.has(key)) openChildrenByParent.set(key, []);
        openChildrenByParent.get(key).push(task.code);
      }
      const records = partial.evidence(store);
      const joins = new Map((store.listCommitJoins?.() || []).map((j) => [j.code, j.targetCode]));
      return tasks.map((task) => {
        const parsed = parseCode(task.code, 'TSK');
        const canonicalStatus = normalizeTaskStatus(task.status);
        return {
          parentCode: task.parentCode || null,
          commitWith: joins.get(task.code) || null,
          openSubtasks: openChildrenByParent.get(String(task.code).toUpperCase()) || [],
          source: 'sqlite',
          records,
          id: `task-${task.code}`,
          taskNum: parsed && parsed.num !== null ? String(parsed.num) : '',
          tskId: task.code,
          title: `[${task.code}] ${task.title}`,
          rawTitle: task.title,
          canonicalStatus,
          status: toDisplayStatus(canonicalStatus, ACTIVE_LANG),
          purpose: task.purpose || '',
          details: Array.isArray(task.results) ? task.results : [],
          targetPatterns: Array.isArray(task.targets) ? task.targets : [],
        };
      });
    } finally {
      store.close();
    }
  }
  return parseTaskMd();
}

/**
 * 사용자 지정 커밋 메시지를 header/body/full 구조로 정규화한다. 비어 있으면 null.
 */
function normalizeCustomCommitMessage(rawMessage) {
  const text = String(rawMessage === undefined || rawMessage === null ? '' : rawMessage)
    .replace(/\r\n/g, '\n')
    .trim();
  if (!text) return null;
  const lines = text.split('\n');
  const headerIdx = lines.findIndex((l) => l.trim().length > 0);
  const header = lines[headerIdx].trim();
  const body = lines.slice(headerIdx + 1).join('\n').trim();
  return { header, body, full: body ? header + '\n\n' + body : header };
}

function isTaskGroup(group) {
  return Boolean(group && (group.source === 'task.md' || group.source === 'sqlite'));
}

/**
 * 7. Classifies working tree changes into task groups and auxiliary buckets.
 */
function classifyChanges() {
  const gitFiles = getGitStatus();
  if (gitFiles === null) {
    return { groups: [], totalFiles: 0, isNonGit: true };
  }
  if (gitFiles.length === 0) return { groups: [], totalFiles: 0, isNonGit: false };

  const taskList = loadTasksFromStore();

  const assigned = new Set();
  const groups = [];

  // Phase 1: Prioritize 'ready' tasks, then 'in_progress' tasks
  const activeTasks = taskList
    .filter((item) => item.canonicalStatus === 'ready' || item.canonicalStatus === 'in_progress')
    .sort((a, b) => (a.canonicalStatus === 'ready' ? -1 : 1) - (b.canonicalStatus === 'ready' ? -1 : 1));
  const taskMatchedMap = new Map();
  activeTasks.forEach((item) => taskMatchedMap.set(item.id, []));

  // 1-1. Exact/file pattern matching first
  for (const task of activeTasks) {
    const filePatterns = task.targetPatterns.filter((p) => !isDirectoryPattern(p));
    for (const f of gitFiles) {
      if (assigned.has(f.file)) continue;
      if (filePatterns.some((pat) => isFileMatch(f.file, pat))) {
        taskMatchedMap.get(task.id).push(f);
        assigned.add(f.file);
      }
    }
  }

  // 1-2. Directory pattern matching on remaining files
  for (const task of activeTasks) {
    const dirPatterns = task.targetPatterns.filter((p) => isDirectoryPattern(p));
    for (const f of gitFiles) {
      if (assigned.has(f.file)) continue;
      if (dirPatterns.some((pat) => isFileMatch(f.file, pat))) {
        taskMatchedMap.get(task.id).push(f);
        assigned.add(f.file);
      }
    }
  }

  // 세션이 없어도 공유 경로는 구간 검증을 거쳐야 한다. 커밋 대상이 아닌 보류 작업의 변경도 섞이면 안 되며,
  // 아직 시작하지 않은 작업(todo)은 실제 변경 근거가 있을 때만 공유로 본다.
  const records = activeTasks[0]?.records || [];
  for (const f of gitFiles) {
    const owners = activeTasks.filter(t => t.targetPatterns.some(p => isFileMatch(f.file, p)));
    const rows = records.filter(r => r.path === f.file);
    const claimants = taskList.filter(t => t.canonicalStatus !== 'done' && (rows.some(r => r.code === t.tskId) ||
      t.canonicalStatus !== 'todo' && t.targetPatterns.some(p => isFileMatch(f.file, p))));
    const relevant = rows.filter(r => claimants.some(t => t.tskId === r.code));
    const shared = claimants.length > 1 ||
      relevant.length && new Set(rows.filter(r => r.revision === relevant[0].revision).map(r => r.code)).size > 1;
    if (!shared) continue;
    f.partial = true;
    f.targetCodes = taskList.filter(t => t.canonicalStatus !== 'done' && t.targetPatterns.some(p => isFileMatch(f.file, p))).map(t => t.tskId);
    for (const task of owners) {
      const list = taskMatchedMap.get(task.id);
      if (!list.includes(f)) list.push(f);
    }
  }
  for (const task of activeTasks) {
    const matchedFiles = taskMatchedMap.get(task.id);
    if (matchedFiles && matchedFiles.length > 0) {
      const msg = buildCommitMessage(task, matchedFiles);
      groups.push({
        id: task.id,
        taskNum: task.taskNum,
        tskId: task.tskId,
        title: task.title,
        rawTitle: task.rawTitle,
        canonicalStatus: task.canonicalStatus,
        status: task.status,
        source: task.source === 'sqlite' ? 'sqlite' : 'task.md',
        purpose: task.purpose,
        parentCode: task.parentCode || null,
        openSubtasks: task.openSubtasks || [],
        files: matchedFiles,
        sharedOnly: false,
        message: msg,
      });
    } else if (task.canonicalStatus === 'ready' && task.targetPatterns.length > 0) {
      const allMatchingInGit = gitFiles.filter((f) =>
        task.targetPatterns.some((pat) => isFileMatch(f.file, pat))
      );
      if (allMatchingInGit.length > 0) {
        const msg = buildCommitMessage(task, allMatchingInGit);
        groups.push({
          id: task.id,
          taskNum: task.taskNum,
          tskId: task.tskId,
          title: task.title,
          rawTitle: task.rawTitle,
          canonicalStatus: task.canonicalStatus,
          status: task.status,
          source: task.source === 'sqlite' ? 'sqlite' : 'task.md',
          purpose: task.purpose,
          parentCode: task.parentCode || null,
          openSubtasks: task.openSubtasks || [],
          files: [],
          sharedFiles: allMatchingInGit,
          sharedOnly: true,
          message: msg,
        });
      }
    }
  }

  // 함께 커밋할 상대는 변경 파일이 없거나 Targets가 비어 있어도 골라야 하므로 그룹과 별도로 전달한다.
  const openTasks = activeTasks.map(({ tskId, rawTitle, canonicalStatus, commitWith }) => ({ tskId, rawTitle, canonicalStatus, commitWith }));
  for (const g of groups) {
    g.commitWith = openTasks.find((t) => t.tskId === g.tskId)?.commitWith || null;
    g.openTasks = openTasks;
  }

  // Phase 2: Auxiliary buckets for unmapped files
  const remainingFiles = gitFiles.filter((f) => !assigned.has(f.file));
  if (remainingFiles.length > 0) {
    const subBuckets = {
      rules: {
        title: tr('groupStatus.bucketRulesTitle'),
        type: 'docs(rules)',
        purpose: tr('groupStatus.bucketRulesPurpose'),
        status: tr('groupStatus.statusAuxiliary'),
        files: [],
      },
      memory: {
        title: tr('groupStatus.bucketMemoryTitle'),
        type: 'docs(memory)',
        purpose: tr('groupStatus.bucketMemoryPurpose'),
        status: tr('groupStatus.statusAuxiliary'),
        files: [],
      },
      scripts: {
        title: tr('groupStatus.bucketScriptsTitle'),
        type: 'chore(scripts)',
        purpose: tr('groupStatus.bucketScriptsPurpose'),
        status: tr('groupStatus.statusAuxiliary'),
        files: [],
      },
      ui: {
        title: tr('groupStatus.bucketUiTitle'),
        type: 'style(ui)',
        purpose: tr('groupStatus.bucketUiPurpose'),
        status: tr('groupStatus.statusAuxiliary'),
        files: [],
      },
      core: {
        title: tr('groupStatus.bucketCoreTitle'),
        type: 'chore(core)',
        purpose: tr('groupStatus.bucketCorePurpose'),
        status: tr('groupStatus.statusAuxiliary'),
        files: [],
      },
      misc: {
        title: tr('groupStatus.bucketMiscTitle'),
        type: 'chore',
        purpose: tr('groupStatus.bucketMiscPurpose'),
        status: tr('groupStatus.statusUnregistered'),
        files: [],
      },
    };

    for (const f of remainingFiles) {
      const p =
        GIT_SUBDIR_PREFIX && f.file.startsWith(GIT_SUBDIR_PREFIX + '/')
          ? f.file.slice(GIT_SUBDIR_PREFIX.length + 1)
          : f.file;
      if (p.includes('rules/') || p.includes('GEMINI.md') || p.includes('AGENTS.md') || p.includes('README')) {
        subBuckets.rules.files.push(f);
      } else if (
        p.startsWith('.agents/acm/task/') ||
        p.startsWith('.agents/acm/memory/') ||
        p.startsWith('.agents/task/') ||
        p.startsWith('.agents/memory/')
      ) {
        subBuckets.memory.files.push(f);
      } else if (p.includes('scripts/') || p.includes('.agents/acm/scripts/') || p.includes('.agents/scripts/')) {
        subBuckets.scripts.files.push(f);
      } else if (p.includes('package.json') || p.includes('tsconfig') || p.includes('.config') || p.includes('.env')) {
        subBuckets.core.files.push(f);
      } else if (p.includes('ui') || p.includes('styles') || p.includes('.css') || p.includes('components/')) {
        subBuckets.ui.files.push(f);
      } else {
        subBuckets.misc.files.push(f);
      }
    }

    for (const [key, b] of Object.entries(subBuckets)) {
      if (b.files.length > 0) {
        const header = `${b.type}: ${b.title}`;
        const body = tr('groupStatus.commitBodyPurpose', { purpose: b.purpose });
        groups.push({
          id: `sub-${key}`,
          title: b.title,
          canonicalStatus: 'auxiliary',
          status: b.status,
          source: tr('groupStatus.sourceAuto'),
          purpose: b.purpose,
          files: b.files,
          message: {
            header,
            body,
            full: `${header}\n\n${body}`,
          },
        });
      }
    }
  }

  return { groups, totalFiles: gitFiles.length, isNonGit: false };
}

/**
 * 8-0. Returns local date string (YYYY-MM-DD).
 */
function getLocalDateString() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * `acm status` 조회 시 푸시 대기(커밋 완료) 태스크의 원격 반영을 확인하고 결과를 요약 출력한다(SQLite 전용, 비치명).
 */
function reportPushPendingTasks(isCompact) {
  const cfg = loadConfig(ROOT_DIR);
  if (!cfg.storage || cfg.storage.provider !== 'sqlite') return;
  let store = null;
  try {
    store = createMemoryStore(ROOT_DIR, { config: cfg, lang: ACTIVE_LANG });
    const res = reconcilePushState(ROOT_DIR, store, { lang: ACTIVE_LANG });
    for (const hit of res.pushed) {
      console.log(tr('groupStatus.pushConfirmed', { tskId: hit.code, sha: String(hit.commitSha || '').slice(0, 7) }));
    }
    const pending = store.listPushPendingTasks();
    if (pending.length === 0) return;
    const codes = pending.map((tItem) => tItem.code);
    if (isCompact) {
      console.log(tr('groupStatus.pushPendingCompact', { count: pending.length }));
    } else {
      console.log(tr('groupStatus.pushPendingList', { count: pending.length, codes: codes.join(', ') }));
    }
  } catch (err) {
    if (process.env.ACM_DEBUG === '1') console.error('[ACM push-state]', err && err.message ? err.message : err);
  } finally {
    if (store) store.close();
  }
}

/**
 * 8-1. Automatically archives a committed TSK task from task.md into task-completed.md.
 */
/**
 * 커밋 대상 태스크가 패턴·ADR 기록 후보인지 판정한다(완료 이관 전에 호출, 후보가 없으면 null).
 */
function assessKnowledgeCandidate(group) {
  if (!group || !group.tskId) return null;
  let store = null;
  try {
    const cfg = loadConfig(ROOT_DIR);
    store = createMemoryStore(ROOT_DIR, { config: cfg, lang: ACTIVE_LANG, skipProjection: true });
    return assessTaskInStore(store, group.tskId);
  } catch (_) {
    return null;
  } finally {
    if (store) store.close();
  }
}

/**
 * 커밋한 태스크를 완료로 기록한다. 기록하지 못하면 { code, sha, message }를, 그 밖에는 null을 돌려준다.
 * 커밋은 이미 만들어졌으므로 호출자는 되돌리지 않고 복구 방법을 알려야 한다.
 */
function autoCompleteTask(group, sha) {
  if (!group || !group.tskId || !sha) return null;

  const cfg = loadConfig(ROOT_DIR);
  if (cfg.storage && cfg.storage.provider === 'sqlite') {
    let store = null;
    let recorded = false;
    try {
      store = createMemoryStore(ROOT_DIR, { config: cfg, lang: ACTIVE_LANG });
      // 원격이 있으면 '커밋 완료(푸시 대기)'로 기록하고, 원격 반영은 조회 시점(viewer·status)에 확인한다.
      const pushState = resolveInitialPushState(ROOT_DIR);
      try {
        store.completeTask(group.tskId, sha, { lang: ACTIVE_LANG, pushState, completion: { type: 'commit' } });
      } catch (err) {
        // DB에는 저장하고 Markdown 투영 같은 뒷단계만 실패했으면 완료로 본다.
        const saved = store.getTask(group.tskId);
        if (!saved || saved.status !== 'done' || saved.commitSha !== sha) throw err;
        out.warn(tr('groupStatus.autoCompleteSqliteWarn', { message: err.message }));
      }
      recorded = true;
      const projMsg =
        cfg.storage.markdownProjection !== false ? tr('groupStatus.autoCompleteSqliteProj') : '';
      out.log(tr('groupStatus.autoCompleteSqlite', { tskId: group.tskId, projMsg }));
      for (const w of require('./task-relations.cjs').releasedJoinWarnings(store, ACTIVE_LANG)) out.log(w.message);
      if (pushState === 'pending') out.log(tr('groupStatus.pushPendingHint', { tskId: group.tskId }));
    } catch (err) {
      if (!recorded) return { code: group.tskId, sha, message: err.message };
      out.warn(tr('groupStatus.autoCompleteSqliteWarn', { message: err.message }));
    } finally {
      if (store) store.close();
    }
    return null;
  }

  if (!fs.existsSync(TASK_FILE) || !fs.existsSync(TASK_COMPLETED_FILE)) return null;

  try {
    const taskRaw = fs.readFileSync(TASK_FILE, 'utf-8');
    const isKoreanTaskDoc = /최근 완료:|활성\s*(?:작업|태스크)|현재 진행 중인 활성 작업 없음/.test(taskRaw);
    const lines = taskRaw.split(/\r?\n/);

    const escapedTsk = group.tskId.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
    const idAlt = group.taskNum ? `(?:${escapedTsk}|${group.taskNum})` : escapedTsk;
    const bulletHeaderRegex = new RegExp(
      `^-\\s*\\[[^\\]]*\\]\\s*\\*\\*${idAlt}[\\.:]\\s*(.+?)\\*\\*`,
      'i'
    );
    const mdHeaderRegex = new RegExp(
      `^#{2,4}\\s*${idAlt}[\\.:]\\s*(.+)$`,
      'i'
    );

    let inCodeBlock = false;
    let taskStartIdx = -1;
    let isMdHeaderTask = false;
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*(?:>\s*)?```/.test(lines[i])) {
        inCodeBlock = !inCodeBlock;
        continue;
      }
      if (inCodeBlock) continue;
      if (bulletHeaderRegex.test(lines[i])) {
        taskStartIdx = i;
        isMdHeaderTask = false;
        break;
      }
      if (mdHeaderRegex.test(lines[i])) {
        taskStartIdx = i;
        isMdHeaderTask = true;
        break;
      }
    }
    if (taskStartIdx === -1) return null;

    let subHeaderIdx = -1;
    if (!isMdHeaderTask) {
      for (let i = taskStartIdx - 1; i >= 0; i--) {
        const trimmed = lines[i].trim();
        if (!trimmed) continue;
        if (trimmed.startsWith('### ')) {
          subHeaderIdx = i;
        }
        break;
      }
    }

    let taskEndIdx = taskStartIdx;
    for (let i = taskStartIdx + 1; i < lines.length; i++) {
      const l = lines[i];
      if (/^(?:##\s|###\s|---|-\s*\[)/.test(l)) {
        break;
      }
      taskEndIdx = i;
    }
    while (taskEndIdx > taskStartIdx && !lines[taskEndIdx].trim()) {
      taskEndIdx--;
    }

    let hasSiblingUnderSubHeader = false;
    if (subHeaderIdx !== -1) {
      for (let i = taskEndIdx + 1; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (!trimmed) continue;
        if (/^-\s*\[/.test(trimmed)) {
          hasSiblingUnderSubHeader = true;
        }
        break;
      }
    }

    const cleanTitle = (group.rawTitle || group.title || '')
      .replace(/^\[TSK-[A-Z0-9]+\]\s*/i, '')
      .replace(/\s*\[[^\]]+\]$/, '')
      .trim();
    const subHeaderLine = subHeaderIdx !== -1 ? lines[subHeaderIdx].trim() : null;

    let taskDate = getLocalDateString();
    const bodyLines = [];
    for (let i = taskStartIdx + 1; i <= taskEndIdx; i++) {
      const regMatch = lines[i].match(
        /^\s*-\s*\*\*(?:Registered|Date|Created|등록일|일자)\*\*:\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/i
      );
      if (regMatch) {
        taskDate = regMatch[1];
        continue;
      }
      if (/^\s*-\s*\*\*(?:Status|상태)\*\*:/i.test(lines[i])) {
        continue;
      }
      // 이전 완료 기록(재오픈 전 값)은 버리고 이번 커밋 완료로 다시 기록한다.
      if (/^\s*-\s*\*\*(?:Completion(?:\s*(?:Type|Reason))?|완료\s*(?:유형|사유))\*\*:/i.test(lines[i])) {
        continue;
      }
      bodyLines.push(lines[i]);
    }

    const completedLines = [];
    if (subHeaderLine) completedLines.push(subHeaderLine);
    completedLines.push(`- [x] **${group.tskId}. ${cleanTitle}** (Commit: \`${sha}\`)`);
    // SQLite 경로(completeTask의 commit 유형)와 같이 acm commit 완료임을 기록한다.
    completedLines.push(`  - **${isKoreanTaskDoc ? '완료 유형' : 'Completion'}**: commit`);
    completedLines.push(...bodyLines);
    const completedEntry = completedLines.join('\n');

    const removeFrom = subHeaderIdx !== -1 && !hasSiblingUnderSubHeader ? subHeaderIdx : taskStartIdx;
    const nextLines = [...lines.slice(0, removeFrom), ...lines.slice(taskEndIdx + 1)];

    const sec1Idx = nextLines.findIndex((l) =>
      /^##\s*(?:1\.\s*)?(?:Active\s*Tasks?|활성\s*(?:작업|태스크))/i.test(l)
    );
    let sec1EndIdx = nextLines.length;
    if (sec1Idx !== -1) {
      for (let i = sec1Idx + 1; i < nextLines.length; i++) {
        if (/^(?:##\s|---)/.test(nextLines[i])) {
          sec1EndIdx = i;
          break;
        }
      }
    }

    const remainingActiveIds = [];
    if (sec1Idx !== -1) {
      const remBulletRe = new RegExp(`^-\\s*\\[[^\\]]*\\]\\s*\\*\\*(${TASK_ID_REGEX_SOURCE})[\\.:]`, 'i');
      const remMdRe = new RegExp(`^#{2,4}\\s*(${TASK_ID_REGEX_SOURCE})[\\.:]`, 'i');
      for (let i = sec1Idx + 1; i < sec1EndIdx; i++) {
        const m = nextLines[i].match(remBulletRe) || nextLines[i].match(remMdRe);
        if (m) {
          const parsedActive = parseCode(m[1], 'TSK');
          if (parsedActive) remainingActiveIds.push(parsedActive.code);
        }
      }

      if (remainingActiveIds.length === 0) {
        nextLines.splice(
          sec1Idx + 1,
          sec1EndIdx - (sec1Idx + 1),
          isKoreanTaskDoc ? '(현재 진행 중인 활성 작업 없음)' : '(No active tasks)',
          ''
        );
      }
    }

    const committedParsed = parseCode(group.tskId, 'TSK');
    const committedNum = committedParsed && committedParsed.num ? committedParsed.num : 0;
    const resolveLatestDoneCode = (prevDoneToken) => {
      if (!committedNum) return group.tskId;
      const prevParsed = parseCode(prevDoneToken, 'TSK');
      const prevNum = prevParsed && prevParsed.num ? prevParsed.num : 0;
      return `TSK-${Math.max(prevNum, committedNum)}`;
    };
    const maxActiveNum = remainingActiveIds.reduce((acc, id) => {
      const p = parseCode(id, 'TSK');
      return Math.max(acc, p && p.num ? p.num : 0);
    }, 0);

    const updateMetaLine = (content) =>
      content
        .replace(
          /최근 완료:\s*`(TSK-[A-Z0-9]+|없음)`([^)\r\n]*?)현재 활성:\s*([^)\r\n]*?)(?:,\s*차기 예정:\s*`TSK-([0-9]+)`)?(?=\)|$|\r|\n)/i,
          (_, prevDone, mid, _activeOld, prevNext) => {
            const latestDoneCode = resolveLatestDoneCode(prevDone);
            const activeText =
              remainingActiveIds.length > 0
                ? remainingActiveIds.map((id) => `\`${id}\``).join(', ')
                : '`없음`';
            if (prevNext !== undefined && committedNum) {
              const nextNum = Math.max(parseInt(prevNext, 10) || 0, committedNum + 1, maxActiveNum + 1);
              return `최근 완료: \`${latestDoneCode}\`${mid}현재 활성: ${activeText}, 차기 예정: \`TSK-${nextNum}\``;
            }
            return `최근 완료: \`${latestDoneCode}\`${mid}현재 활성: ${activeText}`;
          }
        )
        .replace(
          /Latest Done:\s*`(TSK-[A-Z0-9]+|None)`([^)\r\n]*?)Active:\s*([^)\r\n]*?)(?:,\s*Next:\s*`TSK-([0-9]+)`)?(?=\)|$|\r|\n)/i,
          (_, prevDone, mid, _activeOld, prevNext) => {
            const latestDoneCode = resolveLatestDoneCode(prevDone);
            const activeText =
              remainingActiveIds.length > 0
                ? remainingActiveIds.map((id) => `\`${id}\``).join(', ')
                : '`None`';
            if (prevNext !== undefined && committedNum) {
              const nextNum = Math.max(parseInt(prevNext, 10) || 0, committedNum + 1, maxActiveNum + 1);
              return `Latest Done: \`${latestDoneCode}\`${mid}Active: ${activeText}, Next: \`TSK-${nextNum}\``;
            }
            return `Latest Done: \`${latestDoneCode}\`${mid}Active: ${activeText}`;
          }
        );

    const updatedTaskMd = updateMetaLine(nextLines.join('\n'));
    fs.writeFileSync(TASK_FILE, updatedTaskMd, 'utf-8');

    const completedRaw = fs.readFileSync(TASK_COMPLETED_FILE, 'utf-8');
    const isKoreanCompDoc = /이관 현황:|현재 완료 이관된 작업 없음|최근 완료:|완료 태스크 이력 보관소/.test(
      completedRaw
    );
    let compLines = completedRaw.split(/\r?\n/);

    compLines = compLines.filter(
      (l) => l.trim() !== '(현재 완료 이관된 작업 없음)' && l.trim() !== '(No completed tasks archived yet)'
    );

    let inCompCodeBlock = false;
    let firstDateSecIdx = -1;
    let usesNumberedDateHeader = false;
    for (let i = 0; i < compLines.length; i++) {
      if (/^\s*(?:>\s*)?```/.test(compLines[i])) {
        inCompCodeBlock = !inCompCodeBlock;
        continue;
      }
      if (inCompCodeBlock) continue;
      if (/^##\s+(?:[0-9]+\.\s+)?[0-9]{4}-[0-9]{2}-[0-9]{2}/.test(compLines[i])) {
        firstDateSecIdx = i;
        usesNumberedDateHeader = /^##\s+[0-9]+\./.test(compLines[i]);
        break;
      }
    }

    const newDateHeader = usesNumberedDateHeader
      ? isKoreanCompDoc
        ? `## 0. ${taskDate} 작업`
        : `## 0. ${taskDate} Tasks`
      : `## ${taskDate}`;

    if (firstDateSecIdx !== -1) {
      const dateMatch = compLines[firstDateSecIdx].match(/([0-9]{4}-[0-9]{2}-[0-9]{2})/);
      const topDate = dateMatch ? dateMatch[1] : '';

      if (topDate === taskDate) {
        compLines.splice(firstDateSecIdx + 1, 0, '', completedEntry);
      } else {
        compLines.splice(
          firstDateSecIdx,
          0,
          newDateHeader,
          '',
          completedEntry,
          '',
          '---',
          ''
        );
      }
    } else {
      compLines.push('', newDateHeader, '', completedEntry, '');
    }

    const updatedCompletedMd = updateMetaLine(compLines.join('\n'));
    fs.writeFileSync(TASK_COMPLETED_FILE, updatedCompletedMd, 'utf-8');

    out.log(
      tr('groupStatus.autoCompleteMd', {
        tskId: group.tskId,
        file: path.basename(TASK_COMPLETED_FILE),
      })
    );
  } catch (err) {
    return { code: group.tskId, sha, message: err.message };
  }
  return null;
}

/** 커밋한 태스크들을 완료로 기록하고, 실패한 항목은 group.unrecorded에 남겨 복구 방법과 함께 알린다. */
function recordCompletion(group, members, sha) {
  const unrecorded = members.map((member) => autoCompleteTask(member, sha)).filter(Boolean);
  if (unrecorded.length === 0) return;
  group.unrecorded = unrecorded;
  out.error(formatUnrecorded(unrecorded));
}

function formatUnrecorded(unrecorded) {
  return [
    tr('groupStatus.completionFailed', { sha: shortSha(unrecorded[0].sha) }),
    ...unrecorded.map((u) => tr('groupStatus.completionFailedRow', { code: u.code, message: u.message })),
    tr('groupStatus.completionRecover'),
    ...unrecorded.map((u) => `    acm task complete ${u.code} --sha=${u.sha}`),
  ].join('\n');
}

/**
 * 커밋은 있는데 완료로 기록되지 않은 ready 태스크를 찾는다(조회용, 비치명).
 * @param {object[]} [groups] 이미 계산한 classifyChanges() 결과. 없으면 필요할 때만 계산한다.
 */
function listUnrecordedCommits(groups = null) {
  let store = null;
  try {
    store = createMemoryStore(ROOT_DIR, { lang: ACTIVE_LANG, skipProjection: true });
    const ready = store.listTasks({ status: 'ready' });
    const isDirty = (task) => {
      if (!groups) groups = classifyChanges().groups;
      return groups.some((g) => g.tskId === task.code && ((g.files || []).length > 0 || (g.sharedFiles || []).length > 0));
    };
    return checkGitMod.findUnrecordedCommits(ROOT_DIR, ready, isDirty);
  } catch (err) {
    if (process.env.ACM_DEBUG === '1') console.error('[ACM unrecorded-commits]', err && err.message ? err.message : err);
    return [];
  } finally {
    if (store) store.close();
  }
}

/** 기록되지 않은 커밋과 복구 명령을 출력하고, 찾은 건수를 돌려준다. */
function reportUnrecordedCommits(groups, print = console.error) {
  const found = listUnrecordedCommits(groups);
  if (found.length > 0) {
    print(
      [
        tr('groupStatus.unrecordedTitle', { count: found.length }),
        ...found.map((f) => `    acm task complete ${f.code} --sha=${f.commitSha}`),
      ].join('\n')
    );
  }
  return found.length;
}

/** MCP acm_status용. 출력 없이 목록만 돌려준다. */
function getUnrecordedCommits(rootDir, { lang = null } = {}) {
  return withContext(rootDir, { lang, silent: true }, () => listUnrecordedCommits());
}

const COMPLETION_FAILED_ERROR_CODE = 'TASK_COMPLETION_FAILED';
const UNLINKED_GROUP_ERROR_CODE = 'TASK_UNLINKED_GROUP';
const COMMIT_PRECHECK_ERROR_CODE = 'COMMIT_PRECHECK_FAILED';
const COMMIT_CONFLICT_MARKERS_ERROR_CODE = 'COMMIT_CONFLICT_MARKERS';
const COMMIT_CHECK_FAILED_ERROR_CODE = 'COMMIT_CHECK_FAILED';
const COMMIT_GIT_FAILED_ERROR_CODE = 'COMMIT_GIT_FAILED';
const COMMIT_NO_CHANGES_ERROR_CODE = 'COMMIT_NO_CHANGES';
const COMMIT_BATCH_INCOMPLETE_ERROR_CODE = 'COMMIT_BATCH_INCOMPLETE';

// 커밋에 실패한 작업의 대상 경로가 실패 후 어떤 상태인지:
// 인덱스를 바꾸기 전에 멈춤 / 커밋 직전 상태로 복구함 / 복구하지 못함
const INDEX_STATE = Object.freeze({
  UNCHANGED: 'unchanged',
  RESTORED: 'restored',
  RESTORE_FAILED: 'restore_failed',
});

/**
 * 커밋 대상 파일을 git add 대상과 인덱스 제거 대상(삭제, 이름 변경 전 경로)으로 나눈다.
 */
function splitCommitPaths(targetFiles) {
  const filesToAdd = [];
  const filesToRemove = [];
  for (const f of targetFiles || []) {
    const fullPath = path.join(GIT_TOPLEVEL, f.file);
    const isStagedDeletion = f.rawCode ? f.rawCode[0] === 'D' : f.code === 'D';
    if (isStagedDeletion || !fs.existsSync(fullPath)) {
      filesToRemove.push(f.file);
    } else {
      filesToAdd.push(f.file);
    }
    if (f.isRename && f.oldFile && !fs.existsSync(path.join(GIT_TOPLEVEL, f.oldFile))) {
      filesToRemove.push(f.oldFile);
    }
  }
  return { filesToAdd: Array.from(new Set(filesToAdd)), filesToRemove: Array.from(new Set(filesToRemove)) };
}

function resolveGitDirPath() {
  const fastDirs =
    !process.env.GIT_DIR && typeof checkGitMod.resolveGitDirsFast === 'function'
      ? checkGitMod.resolveGitDirsFast(GIT_TOPLEVEL)
      : null;
  if (fastDirs && fastDirs.gitDir) return fastDirs.gitDir;
  const gitDirRes = spawnSync(getGitBin(), ['rev-parse', '--git-dir'], {
    cwd: GIT_TOPLEVEL,
    encoding: 'utf-8',
    shell: false,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return path.resolve(GIT_TOPLEVEL, String(gitDirRes.stdout || '').trim());
}

// 충돌 마커 검사에서 끄는 공백 규칙 전체. 줄 끝 공백(Markdown 줄바꿈 포함)은 커밋을 막지 않는다.
const CONFLICT_CHECK_WHITESPACE_OFF =
  'core.whitespace=-blank-at-eol,-blank-at-eof,-space-before-tab,-indent-with-non-tab,-tab-in-indent,-cr-at-eol';
const CONFLICT_MARKER_PROBLEM = 'leftover conflict marker';
// git diff --check 종료 코드: 0 문제 없음, 2 문제 발견. 그 밖의 값(128·129 등)은 명령 실패다.
const DIFF_CHECK_PROBLEMS_STATUS = 2;

const defaultConflictCheckRunner = (args, options) => spawnSync(getGitBin(), args, options);
let conflictCheckRunner = defaultConflictCheckRunner;

/**
 * 테스트 전용: 충돌 마커 검사 명령 실행기를 바꾼다. null이면 기본 실행기로 되돌린다. 이전 실행기를 돌려준다.
 * @param {null | ((args: string[], options: object) => { status: number|null, stdout?: string, stderr?: string, error?: Error })} runner
 */
function setConflictCheckRunnerForTest(runner) {
  const previous = conflictCheckRunner;
  conflictCheckRunner = typeof runner === 'function' ? runner : defaultConflictCheckRunner;
  return previous;
}

/**
 * 스테이징된 내용에서 미해소 충돌 마커를 찾는다. env로 임시 인덱스(GIT_INDEX_FILE)를 지정할 수 있다.
 * 일반·임시 인덱스 커밋 경로와 일괄 사전 검사가 모두 이 판정을 쓴다.
 * - 공백 규칙은 끈다(.gitattributes의 whitespace 속성이 다시 켜더라도 공백 문제는 판정에 쓰지 않는다).
 * - Git 진단 중 "<요청 경로>:<줄>: leftover conflict marker" 줄만 충돌로 센다. "+"로 시작하는 줄은
 *   공백 문제가 난 파일 내용이므로 같은 문자열이 들어 있어도 무시한다.
 * - 명령을 실행하지 못했거나 예상 밖 종료 코드·출력이면 판정 불가(status 'error')로 돌려준다.
 * @returns {{ status: 'clean'|'conflict'|'error', found: boolean, failed: boolean, detail: string }}
 */
function checkStagedConflictMarkers(files, env = null, audit = null) {
  const result = (status, detail = '') => ({
    status,
    found: status === 'conflict',
    failed: status === 'error',
    detail,
  });
  const requested = Array.from(new Set((files || []).filter(Boolean)));
  if (!audit && requested.length === 0) return result('clean');

  let res;
  try {
    res = conflictCheckRunner(
      [
        '-c',
        CONFLICT_CHECK_WHITESPACE_OFF,
        '--literal-pathspecs',
        '--no-pager',
        'diff',
        ...(audit ? audit.args : ['--cached']),
        '--check',
        '--no-color',
        '--',
        ...requested,
      ],
      {
        cwd: audit?.root || GIT_TOPLEVEL,
        encoding: 'utf-8',
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat', LC_ALL: 'C', ...(env || {}) },
      }
    );
  } catch (err) {
    return result('error', err && err.message ? err.message : String(err));
  }
  const stdout = String((res && res.stdout) || '');
  const stderr = String((res && res.stderr) || '');
  const failureDetail = () =>
    [stderr.trim(), stdout.trim(), res && res.error ? res.error.message : '', `exit ${res ? res.status : 'none'}`]
      .filter(Boolean)
      .join('\n');

  if (!res || res.error || res.status === null || res.status === undefined) return result('error', failureDetail());
  if (res.status === 0) return result('clean');
  if (res.status !== DIFF_CHECK_PROBLEMS_STATUS) return result('error', failureDetail());

  // 문제 발견(2): 요청 경로의 진단 줄만 본다.
  const lines = stdout.split(/\r?\n/).filter((line) => line.length > 0 && !line.startsWith('+'));
  const diagnosticOf = (line) => {
    if (audit) {
      const match = /^(.+?):\d+: (.*)$/.exec(line);
      return match && { file: match[1], problem: match[2] };
    }
    for (const file of requested) {
      if (!line.startsWith(`${file}:`)) continue;
      const rest = line.slice(file.length + 1);
      const match = /^(\d+): (.*)$/.exec(rest);
      if (match) return { file, problem: match[2] };
    }
    return null;
  };
  const conflictLines = [];
  let recognized = 0;
  for (const line of lines) {
    const diag = diagnosticOf(line);
    if (!diag) continue;
    recognized += 1;
    if (diag.problem === CONFLICT_MARKER_PROBLEM) conflictLines.push(line);
  }
  if (conflictLines.length > 0) return result('conflict', conflictLines.join('\n'));
  // 문제가 있다는데 요청 경로의 진단을 하나도 읽지 못하면 판정할 수 없다.
  if (recognized === 0) return result('error', failureDetail());
  return result('clean');
}

/**
 * 커밋 대상 경로의 현재 인덱스 항목(모드·blob·스테이지)을 기록한다. 기록하지 못하면 null.
 */
function snapshotIndexEntries(paths) {
  const list = Array.from(new Set((paths || []).filter(Boolean)));
  if (list.length === 0) return { paths: [], entries: '' };
  const res = spawnSync(getGitBin(), ['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', ...list], {
    cwd: GIT_TOPLEVEL,
    encoding: 'utf-8',
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.error || res.status !== 0) return null;
  return { paths: list, entries: String(res.stdout || '') };
}

/**
 * snapshotIndexEntries로 기록한 경로만 기록 당시의 인덱스 항목으로 되돌린다(부분 스테이징 포함).
 * 기록 당시 인덱스에 없던 경로는 인덱스에서 뺀다. 다른 경로의 스테이징은 건드리지 않는다. 성공하면 true.
 */
function restoreIndexEntries(snapshot) {
  if (!snapshot || snapshot.paths.length === 0) return true;
  const removeRes = spawnSync(getGitBin(), ['update-index', '-z', '--force-remove', '--stdin'], {
    cwd: GIT_TOPLEVEL,
    input: `${snapshot.paths.join('\0')}\0`,
    encoding: 'utf-8',
    shell: false,
  });
  if (removeRes.error || removeRes.status !== 0) return false;
  if (!snapshot.entries) return true;
  const infoRes = spawnSync(getGitBin(), ['update-index', '-z', '--index-info'], {
    cwd: GIT_TOPLEVEL,
    input: snapshot.entries,
    encoding: 'utf-8',
    shell: false,
  });
  return !infoRes.error && infoRes.status === 0;
}

/** 사전 검사에서 볼 작업의 커밋 대상: 자기 파일, 없으면 sharedOnly 공유 파일. */
function precheckTargetFiles(group) {
  if (group.files && group.files.length > 0) return group.files;
  return group.sharedOnly ? group.sharedFiles || [] : [];
}

// 한 묶음 커밋에 들어가는 작업. 단독 커밋이면 자기 자신뿐이다.
function groupMembers(group) {
  return group.members || [group];
}

const HOLD_PREVIEW_LINES = 12;
const HOLD_PREVIEW_WIDTH = 200;
// 뷰어는 스크롤해서 볼 수 있으므로 터미널보다 많이 보낸다.
const HOLD_DETAIL_LINES = 200;
const HOLD_DETAIL_WIDTH = 2000;

// 터미널 제어 문자가 실행되지 않도록 표시 전에 지운다.
function holdLines(h, count, width) {
  return h.lines.slice(0, count).map((l) =>
    l.slice(0, width).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '') + (l.length > width ? '...' : ''));
}

// 커밋 자격을 확인할 작업. 커밋을 넘기기만 할 때는 상대가 아직 진행 중이어도 된다.
function eligibleMembers(group) {
  return group.defer ? [group] : groupMembers(group);
}

// 단독으로 나눌 수 없는 커밋을 함께 처리할 작업. 실제로 묶어 보아 모든 보류가 승인 대상으로 바뀔 때만 제안한다.
function bundleCandidate(err, group) {
  if (err.candidate !== undefined) return err.candidate;
  err.candidate = null;
  if (group.members || err.approval || !group.openTasks) return null;
  for (const code of err.peers || []) {
    const peer = group.openTasks.find((t) => t.tskId === code);
    if (!peer || peer.commitWith || code === group.tskId) continue;
    const waiters = group.openTasks.filter((t) => t.commitWith === code);
    try {
      preparePartial({ ...group, ranges: undefined, approve: null, members: [group, peer, ...waiters] });
    } catch (trial) {
      if (trial.approval) return (err.candidate = peer);
    }
  }
  return null;
}

// 뷰어가 문자열을 해석하지 않고 보류 구간을 그릴 수 있게 한다. 줄 정보가 없는 항목은 파일 단위 사유다.
function serializeHold(h) {
  const text = tr('groupStatus.partialHold.' + h.reason, { file: h.file, tasks: (h.tasks || []).join(', ') });
  const item = { reason: h.reason, text, file: h.file || null, tasks: h.tasks || [] };
  if (!h.lines) return item;
  return {
    ...item,
    whole: Boolean(h.whole),
    line: h.whole ? null : h.line,
    removed: h.removed,
    added: h.added,
    lines: holdLines(h, HOLD_DETAIL_LINES, HOLD_DETAIL_WIDTH),
    omitted: Math.max(0, h.lines.length - HOLD_DETAIL_LINES),
  };
}

function describePartialError(err, group) {
  if (!err.holds) return err.message;
  const key = (name, vars) => tr('groupStatus.partialHold.' + name, vars);
  const lines = err.approvalMismatch ? [key(err.approval ? 'approvalMismatch' : 'approvalUnneeded')] : [];
  for (const h of err.holds) {
    const tasks = (h.tasks || []).join(', ');
    if (!h.lines) {
      lines.push(key(h.reason, { file: h.file, tasks }));
      continue;
    }
    lines.push(key(h.whole ? 'whole' : 'at', { file: h.file, line: h.line, removed: h.removed, added: h.added, reason: key(h.reason, { tasks }) }));
    lines.push(...holdLines(h, HOLD_PREVIEW_LINES, HOLD_PREVIEW_WIDTH).map((l) => '  ' + l));
    if (h.lines.length > HOLD_PREVIEW_LINES) lines.push('  ' + key('more', { count: h.lines.length - HOLD_PREVIEW_LINES, file: h.file }));
  }
  const [first, ...others] = groupMembers(group).map((m) => m.tskId);
  const peer = bundleCandidate(err, group);
  // 진행 중인 작업에 커밋을 넘기는 명령에는 유형·범위를 쓸 수 없으므로 넣지 않는다.
  const labelArgs = !err.approval && peer && peer.canonicalStatus !== 'ready' ? [] : group.labelArgs || [];
  const command = ['acm commit --commit=' + first, ...labelArgs, ...others.filter((c) => c === group.withCode).map((c) => '--with=' + c)].join(' ');
  if (err.approval) {
    lines.push(key(group.defer ? 'approveJoin' : 'approve', { command: `${command} --approve=${err.approval}`, code: first, target: group.defer }));
  } else if (peer) {
    lines.push(key(peer.canonicalStatus === 'ready' ? 'bundle' : 'join', { command: `${command} --with=${peer.tskId}`, code: first, target: peer.tskId }));
  } else if (!err.approvalMismatch && !err.joinError) lines.push(key('hint'));
  return lines.join('\n      ');
}

// 표시한 내용에만 유효한 승인 코드. HEAD, 작업, 커밋할 내용, 확인받을 구간 중 하나라도 바뀌면 달라진다.
function approvalCode(group, plans, review) {
  const digest = (data) => require('node:crypto').createHash('sha256').update(data).digest('hex');
  const rest = precheckTargetFiles(group).filter((f) => !plans.some((p) => p.file === f.file)).map((f) => {
    const full = path.join(GIT_TOPLEVEL, f.file);
    return [f.file, fs.existsSync(full) && fs.statSync(full).isFile() ? digest(fs.readFileSync(full)) : null];
  });
  return digest(JSON.stringify([getHeadSha(), groupMembers(group).map((m) => m.tskId), group.defer || null, rest,
    plans.map((p) => [p.file, p.mode, digest(p.content)]), review])).slice(0, 12);
}

const JOIN_WAITING_ERROR_CODE = 'COMMIT_JOIN_WAITING';

// 커밋을 넘긴 작업은 상대 작업의 커밋에서만 처리한다. 상대가 준비됐으면 실행할 명령을 알려 준다.
function describeJoinWaiting(group) {
  const ready = group.openTasks.find((t) => t.tskId === group.commitWith)?.canonicalStatus === 'ready';
  return tr(ready ? 'groupStatus.joinWaitingReady' : 'groupStatus.joinWaiting', { code: group.tskId, target: group.commitWith });
}

function preparePartial(group) {
  if (group.commitWith) throw Error(describeJoinWaiting(group));
  const files = precheckTargetFiles(group).filter(f => f.partial);
  if (!files.length && !group.joined) {
    if (group.members) throw Object.assign(Error('partial hold'), { holds: [{ reason: 'bundleUnneeded' }] });
    if (group.approve) throw Object.assign(Error('partial hold'), { holds: [], approvalMismatch: true });
    return [];
  }
  for (const f of precheckTargetFiles(group)) {
    if (f.isRename || (!f.partial && (/^[^ ?][^ ?]/.test(f.rawCode) ||
        (f.rawCode?.[0] === 'D' && fs.existsSync(path.join(GIT_TOPLEVEL, f.file)))))) {
      throw partial.hold(f.isRename ? 'rename' : 'staged', f.file);
    }
  }
  const store = createMemoryStore(ROOT_DIR, { skipProjection: true });
  try {
    if (group.defer) {
      try { store.setCommitJoin(group.tskId, group.defer, { lang: ACTIVE_LANG, dryRun: true }); }
      catch (err) { throw Object.assign(err, { joinError: true }); }
    }
    const rows = partial.evidence(store);
    const peers = new Set();
    const plans = [];
    const holds = [];
    const review = [];
    for (const f of files) {
      const own = rows.filter(r => r.path === f.file);
      const scope = { codes: groupMembers(group).map(m => m.tskId), targets: f.targetCodes, everything: group.joined };
      try {
        const plan = partial.prepare(GIT_TOPLEVEL, getGitBin(), f.file, own, scope);
        review.push(...plan.review);
        group.ranges ||= new Map();
        group.ranges.set(f.file, plan.ranges);
        plans.push(plan);
      } catch (err) {
        if (!err.holds) throw err;
        const splittable = ['unsupported', 'noEvidence', 'unrecorded', ...(group.members ? ['changed', 'session'] : [])];
        const file = err.holds.every(h => splittable.includes(h.reason)) &&
          partial.whole(GIT_TOPLEVEL, getGitBin(), f.file, own, scope);
        if (file) review.push(file);
        else {
          holds.push(...err.holds);
          for (const r of own) if (r.status !== 'done') peers.add(r.code);
        }
      }
    }
    // 보류된 경로를 한 번에 모두 보여준다.
    if (holds.length) throw Object.assign(Error('partial hold'), { holds, peers });
    // 겹친 구간이 없는 작업은 묶지 않고 각각 커밋한다.
    if (group.members && !group.joined && !review.some(h => ['bundled', 'joined'].includes(h.reason))) {
      throw Object.assign(Error('partial hold'), { holds: [{ reason: 'bundleUnneeded' }] });
    }
    // 넘겨받은 커밋은 넘긴 뒤 내용이 달라졌을 수 있으므로 나뉜 구간과 단독 파일까지 모두 확인받는다.
    if (group.joined) {
      for (const f of precheckTargetFiles(group).filter(f => !f.partial)) {
        review.push({ reason: 'joinedFile', file: f.file, tasks: group.members.filter(m => precheckTargetFiles(m).some(x => x.file === f.file)).map(m => m.tskId) });
      }
    }
    const approval = review.length ? approvalCode(group, plans, review) : null;
    if ((group.approve || null) !== approval) {
      throw Object.assign(Error('partial hold'), { holds: review, approval, approvalMismatch: Boolean(group.approve) });
    }
    return plans;
  } finally { store.close(); }
}

// 실제 인덱스는 유지하고 임시 인덱스에서 첫 커밋 전에 전체 후보를 검사한다.
function preflightConflictMarkers(groups) {
  const plans = groups
    .map((group) => ({ group, files: splitCommitPaths(precheckTargetFiles(group)).filesToAdd }))
    .filter((plan) => plan.files.length > 0 || precheckTargetFiles(plan.group).some(f => f.partial));
  if (plans.length === 0) return [];

  const tempIndexPath = path.resolve(resolveGitDirPath(), 'temp-acm-precheck-index-' + require('node:crypto').randomUUID());
  const indexEnv = { GIT_INDEX_FILE: tempIndexPath };
  const gitEnv = { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat', ...indexEnv };
  const gitFailed = (plan, detail) => ({
    code: plan.group.tskId,
    reason: COMMIT_GIT_FAILED_ERROR_CODE,
    message: tr('groupStatus.precheckGitFailed', { code: plan.group.tskId, detail: String(detail || '').trim() }),
  });
  const blocked = [];
  try {
    if (fs.existsSync(tempIndexPath)) fs.unlinkSync(tempIndexPath);
    if (getHeadSha()) {
      const readTreeRes = spawnSync(getGitBin(), ['read-tree', 'HEAD'], {
        cwd: GIT_TOPLEVEL,
        env: gitEnv,
        encoding: 'utf-8',
      });
      if (readTreeRes.status !== 0) {
        return plans.map((plan) => gitFailed(plan, readTreeRes.stderr || readTreeRes.stdout));
      }
    }
    for (const plan of plans) {
      try {
        partial.stage(GIT_TOPLEVEL, getGitBin(), indexEnv, preparePartial(plan.group));
      } catch (err) {
        const failure = gitFailed(plan, describePartialError(err, plan.group));
        if (err.holds) {
          const title = err.approval && plan.group.members ? (plan.group.defer ? 'deferTitle' : 'joinTitle') : 'title';
          failure.message = tr('groupStatus.partialHold.' + title, { code: plan.group.tskId, detail: describePartialError(err, plan.group) });
          failure.files = [...new Set(err.holds.map((h) => h.file).filter(Boolean))];
          failure.holds = err.holds.map(serializeHold);
          if (err.approval) failure.approval = err.approval;
          else if (bundleCandidate(err, plan.group)) {
            failure.bundleWith = bundleCandidate(err, plan.group).tskId;
            // 진행 중인 작업이면 바로 커밋하지 않고 함께 커밋 대기로 넘긴다.
            if (bundleCandidate(err, plan.group).canonicalStatus !== 'ready') failure.bundleDefers = true;
          }
          if (err.approvalMismatch) failure.approvalMismatch = true;
        }
        blocked.push(failure);
        continue;
      }
      const rest = plan.files.filter(p => !plan.group.ranges?.has(p));
      if (rest.length) {
        const addRes = spawnSync(getGitBin(), ['add', '--', ...rest], {
          cwd: GIT_TOPLEVEL,
          env: gitEnv,
          encoding: 'utf-8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        if (addRes.error || addRes.status !== 0) {
          blocked.push(gitFailed(plan, addRes.stderr || addRes.stdout || (addRes.error && addRes.error.message)));
          continue;
        }
      }
      const check = checkStagedConflictMarkers(plan.files, indexEnv);
      if (check.failed) {
        blocked.push({
          code: plan.group.tskId,
          reason: COMMIT_CHECK_FAILED_ERROR_CODE,
          message: tr('groupStatus.precheckConflictCheckFailed', { code: plan.group.tskId, detail: check.detail.trim() }),
          files: plan.files,
        });
        continue;
      }
      if (check.found) {
        const detail = check.detail
          .trim()
          .split(/\r?\n/)
          .map((line) => `      ${line}`)
          .join('\n');
        blocked.push({
          code: plan.group.tskId,
          reason: COMMIT_CONFLICT_MARKERS_ERROR_CODE,
          message: tr('groupStatus.precheckConflictMarkers', { code: plan.group.tskId, detail }),
          files: plan.files,
        });
      }
    }
  } finally {
    if (fs.existsSync(tempIndexPath)) {
      try {
        fs.unlinkSync(tempIndexPath);
      } catch (_) {}
    }
  }
  return blocked;
}

/**
 * 커밋(인덱스 변경·sharedOnly 자동 완료) 직전에 원본에서 태스크를 다시 읽어 커밋 자격을 판정한다.
 * SQLite는 저장소를, Markdown은 task.md를 다시 읽는다(분류 이후의 상태 변경과 같은 배치에서 먼저 커밋된 하위 태스크 반영).
 * 미완료 하위 태스크는 부모-하위 관계를 추적하는 SQLite 저장소에서만 판정한다.
 *
 * @param {string[]} codes
 * @param {{ skipSubtasks?: boolean }} [options]
 * @returns {Map<string, object>} 대문자 코드 -> evaluateCommitEligibility 결과
 */
function readCommitEligibilities(codes, { skipSubtasks = false } = {}) {
  const results = new Map();
  const list = Array.from(new Set((codes || []).map((c) => String(c || '').trim()).filter(Boolean)));
  if (list.length === 0) return results;
  const cfg = loadConfig(ROOT_DIR);
  if (cfg.storage && cfg.storage.provider === 'sqlite') {
    const store = createMemoryStore(ROOT_DIR, { config: cfg, skipProjection: true });
    try {
      for (const code of list) {
        results.set(
          code.toUpperCase(),
          evaluateCommitEligibility(store, store.getTask(code), { lang: ACTIVE_LANG, id: code, skipSubtasks })
        );
      }
    } finally {
      store.close();
    }
    return results;
  }
  const mdTasks = parseTaskMd();
  for (const code of list) {
    const item = mdTasks.find((tItem) => tItem.tskId && tItem.tskId.toUpperCase() === code.toUpperCase());
    const task = item
      ? {
          code: item.tskId,
          status: item.canonicalStatus,
          purpose: item.purpose,
          results: item.details,
          targets: item.targetPatterns,
        }
      : null;
    results.set(
      code.toUpperCase(),
      evaluateCommitEligibility(null, task, { lang: ACTIVE_LANG, id: code, skipSubtasks: true })
    );
  }
  return results;
}

function readCommitEligibility(tskId) {
  return readCommitEligibilities([tskId]).get(String(tskId || '').trim().toUpperCase()) || null;
}

/**
 * 일괄 커밋 사전 검사: 첫 커밋 전에 전체 후보의 상태와 Ready 3요소를 원본에서 다시 확인한다.
 * 같은 배치 안의 미완료 하위 태스크는 planReadyBatch가 순서로 처리하므로 여기서는 판정하지 않는다.
 * 하나라도 실패하면 호출자는 아무것도 커밋하지 않는다.
 */
function preflightReadyBatch(groups) {
  const eligibilities = readCommitEligibilities(
    groups.map((g) => g.tskId),
    { skipSubtasks: true }
  );
  const blocked = [];
  for (const g of groups) {
    const res = eligibilities.get(String(g.tskId || '').toUpperCase());
    if (res && !res.ok) {
      blocked.push({
        code: g.tskId,
        reason: res.code,
        message: res.message,
        ...(res.missing ? { missing: res.missing } : {}),
      });
    }
  }
  return blocked;
}

const ELIGIBILITY_PREVIEW_REASONS = Object.freeze({
  [OPEN_SUBTASKS_ERROR_CODE]: 'open_subtasks',
  TASK_READY_INCOMPLETE: 'ready_incomplete',
  TASK_NOT_READY: 'not_ready',
  TASK_NOT_FOUND: 'not_found',
});

function formatPrecheckBlocked(blocked) {
  return blocked.map((b) => `  - ${b.message}`).join('\n');
}

function formatOpenSubtasksBlocked(code, openSubtasks) {
  return tr('storage.taskCompleteOpenSubtasksBlocked', { code, children: openSubtasks.join(', ') });
}

/**
 * Ready 그룹 일괄 커밋 계획: 같은 배치의 Ready 하위 태스크는 부모보다 먼저 커밋하고,
 * 배치 밖에 미완료 하위 태스크가 남은 부모는 blocked로 모은다(하나라도 있으면 아무것도 커밋하지 않는다).
 */
function planReadyBatch(readyGroups) {
  const batchCodes = new Set(readyGroups.map((g) => String(g.tskId || '').toUpperCase()).filter(Boolean));
  const inBatch = (code) => batchCodes.has(String(code).toUpperCase());
  const blocked = [];
  for (const g of readyGroups) {
    const outside = (g.openSubtasks || []).filter((code) => !inBatch(code));
    if (outside.length > 0) blocked.push({ code: g.tskId, openSubtasks: outside });
  }
  const waitsForBatchChild = (g) => (g.openSubtasks || []).some(inBatch);
  const ordered = [...readyGroups.filter((g) => !waitsForBatchChild(g)), ...readyGroups.filter(waitsForBatchChild)];
  return { ordered, blocked };
}

function formatBlockedBatch(blocked) {
  return blocked.map((b) => formatOpenSubtasksBlocked(b.code, b.openSubtasks)).join('\n');
}

/**
 * 일괄 커밋 사전 검사 전체: 커밋 자격(상태·Ready 3요소)을 확인하고, 통과한 후보의 충돌 마커를 임시 인덱스에서 검사한다.
 */
function preflightBatch(groups) {
  const blocked = preflightReadyBatch(groups);
  const blockedCodes = new Set(blocked.map((b) => String(b.code || '').toUpperCase()));
  const rest = groups.filter((g) => !blockedCodes.has(String(g.tskId || '').toUpperCase()));
  return [...blocked, ...preflightConflictMarkers(rest)];
}

function serializeCommittedGroup(g, sha) {
  return {
    code: g.tskId,
    title: g.rawTitle || g.title,
    sha,
    header: g.message.header,
    fileCount: (g.sharedOnly ? g.sharedFiles || [] : g.files || []).length,
    ...(g.knowledgeHints ? { knowledgeHints: g.knowledgeHints } : {}),
  };
}

/**
 * Ready 일괄 커밋 실행기(CLI --all, 대화형 all, 뷰어·MCP 앱 공통).
 * 1) 계획: 같은 배치의 하위 태스크를 먼저 두고, 배치 밖에 미완료 하위 태스크가 있으면 멈춘다(stage 'subtasks').
 * 2) 사전 검사: 첫 커밋 전에 전체 후보의 커밋 자격과 충돌 마커를 확인하고, 하나라도 걸리면 아무것도 커밋하지 않는다
 *    (stage 'precheck').
 * 3) 순차 커밋: 실행 중 실패하면(pre-commit 훅 등) executeCommitGroup이 그 작업의 스테이징을 복구하고 여기서 멈춘다.
 *    앞서 성공한 커밋은 유지하고, 성공 SHA·실패·미처리 작업과 재시도 범위를 돌려준다(stage 'run').
 *    커밋은 됐지만 완료 기록에 실패해도 멈춘다(stage 'record'). 이 작업은 이미 커밋됐으므로 재시도 범위에 넣지 않는다.
 * dryRun이면 2)까지만 실행하고 커밋할 순서를 plan으로 돌려준다(통과하면 stage 'preview').
 * @param {object[]} groups classifyChanges() 결과 전체
 * @param {{ onStart?: (count: number) => void, dryRun?: boolean }} [options] onStart: 사전 검사를 통과해 첫 커밋을 시작하기 직전에 호출
 */
function runReadyBatch(groups, { onStart, dryRun = false } = {}) {
  const { ready, deferred } = splitJoined(groups);
  if (!dryRun) return { ...runSplitBatch(ready, onStart), deferred };
  return { ...checkSplitBatch(ready), deferred };
}

/**
 * 일괄 커밋에서 뺄 작업을 가른다. 함께 커밋하기로 한 작업은 내용을 확인해야 하므로 양쪽을 모두 빼고,
 * 그 작업을 기다려야 하는 상위 작업도 빼서 나머지 작업의 커밋을 막지 않는다.
 */
function splitJoined(groups) {
  let ready = groups.filter(isReadyTaskGroup);
  const deferred = [];
  const take = (test, describe) => {
    for (const g of ready.filter(test)) deferred.push({ code: g.tskId, message: describe(g) });
    ready = ready.filter((g) => !test(g));
  };
  const waiters = (g) => (g.openTasks || []).filter((t) => t.commitWith === g.tskId).map((t) => t.tskId);
  take((g) => g.commitWith, describeJoinWaiting);
  take((g) => waiters(g).length, (g) => tr('groupStatus.joinReview', { code: g.tskId, codes: waiters(g).join(', ') }));
  const held = new Set(deferred.map((d) => d.code));
  take((g) => (g.openSubtasks || []).some((c) => held.has(c)), (g) => tr('groupStatus.joinParent', { code: g.tskId }));
  return { ready, deferred };
}

function formatDeferred(deferred) {
  return [tr('groupStatus.joinSkipped'), ...deferred.map((d) => '  - ' + d.message)].join('\n');
}

/** 첫 커밋 전의 계획과 사전 검사. 실제 실행과 미리보기가 함께 쓴다. */
function checkSplitBatch(ready) {
  const { ordered, blocked } = planReadyBatch(ready);
  const result = { ok: false, committed: [], plan: ordered };
  if (ordered.length === 0) return { ...result, stage: 'empty' };
  if (blocked.length > 0) return { ...result, stage: 'subtasks', code: OPEN_SUBTASKS_ERROR_CODE, blocked };
  const precheckBlocked = preflightBatch(ordered);
  if (precheckBlocked.length > 0) {
    return { ...result, stage: 'precheck', code: COMMIT_PRECHECK_ERROR_CODE, blocked: precheckBlocked };
  }
  return { ...result, ok: true, stage: 'preview' };
}

function runSplitBatch(ready, onStart) {
  const { plan: ordered, ...checked } = checkSplitBatch(ready);
  if (!checked.ok) return checked;
  if (typeof onStart === 'function') onStart(ordered.length);

  const committed = [];
  for (let i = 0; i < ordered.length; i++) {
    const g = ordered[i];
    const sha = executeCommitGroup(g);
    if (!sha) {
      const err = g.lastError || {};
      const pending = ordered.slice(i + 1).map((p) => ({ code: p.tskId, title: p.rawTitle || p.title }));
      return {
        ok: false,
        stage: 'run',
        code: COMMIT_BATCH_INCOMPLETE_ERROR_CODE,
        committed,
        failed: {
          code: g.tskId,
          title: g.rawTitle || g.title,
          reason: err.code || COMMIT_GIT_FAILED_ERROR_CODE,
          message: err.message || '',
          indexState: err.indexState || INDEX_STATE.UNCHANGED,
          step: i + 1,
          total: ordered.length,
        },
        pending,
        retry: { mode: 'all', codes: [g.tskId, ...pending.map((p) => p.code)] },
      };
    }
    committed.push(serializeCommittedGroup(g, sha));
    if (g.unrecorded) {
      const pending = ordered.slice(i + 1).map((p) => ({ code: p.tskId, title: p.rawTitle || p.title }));
      return {
        ok: false,
        stage: 'record',
        code: COMPLETION_FAILED_ERROR_CODE,
        committed,
        unrecorded: g.unrecorded,
        step: i + 1,
        total: ordered.length,
        pending,
        ...(pending.length > 0 ? { retry: { mode: 'all', codes: pending.map((p) => p.code) } } : {}),
      };
    }
  }
  return { ok: true, stage: 'done', committed };
}

const BATCH_INDEX_STATE_KEYS = Object.freeze({
  [INDEX_STATE.UNCHANGED]: 'groupStatus.batchIndexUnchanged',
  [INDEX_STATE.RESTORED]: 'groupStatus.batchIndexRestored',
  [INDEX_STATE.RESTORE_FAILED]: 'groupStatus.batchIndexRestoreFailed',
});

/**
 * 실행 중 멈춘 일괄 커밋 결과(stage 'run')를 사람이 읽는 요약으로 만든다.
 * includeDetail이면 실패 원인 본문(훅 출력 등)을 넣는다. CLI는 실행 중에 이미 출력했으므로 생략한다.
 */
function formatBatchIncomplete(result, { includeDetail = true } = {}) {
  if (result.stage === 'record') {
    const { unrecorded, committed, pending } = result;
    return [
      tr('groupStatus.batchRecordStopped', { code: unrecorded[0].code, step: result.step, total: result.total }),
      tr('groupStatus.batchCommittedTitle', { count: committed.length }),
      ...committed.map((c) => tr('groupStatus.batchCommittedRow', { code: c.code, sha: c.sha, header: c.header })),
      ...(includeDetail ? [formatUnrecorded(unrecorded)] : []),
      ...(pending.length > 0
        ? [
            tr('groupStatus.batchPendingRow', { count: pending.length, codes: pending.map((p) => p.code).join(', ') }),
            tr('groupStatus.batchRecordRetry'),
          ]
        : [tr('groupStatus.batchPendingNone')]),
    ].join('\n');
  }
  const { failed, committed, pending, retry } = result;
  const lines = [tr('groupStatus.batchStopped', { code: failed.code, step: failed.step, total: failed.total })];
  if (committed.length > 0) {
    lines.push(tr('groupStatus.batchCommittedTitle', { count: committed.length }));
    for (const c of committed) {
      lines.push(tr('groupStatus.batchCommittedRow', { code: c.code, sha: c.sha, header: c.header }));
    }
  } else {
    lines.push(tr('groupStatus.batchCommittedNone'));
  }
  lines.push(tr('groupStatus.batchFailedRow', { code: failed.code, reason: failed.reason }));
  if (includeDetail && failed.message) {
    lines.push(
      ...String(failed.message)
        .trim()
        .split(/\r?\n/)
        .map((line) => `      ${line}`)
    );
  }
  lines.push(tr(BATCH_INDEX_STATE_KEYS[failed.indexState] || BATCH_INDEX_STATE_KEYS.unchanged, { code: failed.code }));
  lines.push(
    pending.length > 0
      ? tr('groupStatus.batchPendingRow', { count: pending.length, codes: pending.map((p) => p.code).join(', ') })
      : tr('groupStatus.batchPendingNone')
  );
  lines.push(tr('groupStatus.batchRetryHint', { code: failed.code, codes: retry.codes.join(', ') }));
  return lines.join('\n');
}

/**
 * 인덱스를 바꾸기 전에 확인하는 커밋 자격. 태스크에 연결된 그룹만, 원본에서 다시 읽은 자격(ready·3요소·하위 태스크)을
 * 통과해야 한다. 실제 커밋과 미리보기가 함께 쓴다. 통과하면 null.
 */
function commitGate(group) {
  if (!isTaskGroup(group) || !group.tskId) {
    return { code: UNLINKED_GROUP_ERROR_CODE, message: tr('groupStatus.unlinkedGroupCommitBlocked', { title: group ? group.title : '' }) };
  }
  if (group.commitWith) return { code: JOIN_WAITING_ERROR_CODE, message: describeJoinWaiting(group) };
  for (const m of eligibleMembers(group)) {
    const eligibility = readCommitEligibility(m.tskId);
    if (eligibility?.ok) continue;
    return {
      code: eligibility ? eligibility.code : 'TASK_NOT_FOUND',
      message: tr('groupStatus.commitEligibilityBlocked', { message: eligibility ? eligibility.message : m.tskId }),
      ...(eligibility?.missing ? { missing: eligibility.missing } : {}),
      ...(eligibility?.openSubtasks ? { openSubtasks: eligibility.openSubtasks } : {}),
    };
  }
  return null;
}

/** 단건 커밋이 멈출 사유. 실제 커밋과 같은 검사를 임시 인덱스에서 하고 아무것도 바꾸지 않는다. 커밋 훅은 실행하지 않는다. */
function checkCommitGroup(group) {
  const gate = commitGate(group);
  if (gate) return gate.message;
  if (group.defer) {
    // 커밋을 넘길 때는 충돌 마커를 확인하지 않는다. 상대 작업을 커밋할 때 확인한다.
    try {
      preparePartial(group);
      return null;
    } catch (err) {
      return describePartialError(err, group);
    }
  }
  const blocked = preflightConflictMarkers([group]);
  return blocked.length > 0 ? formatPrecheckBlocked(blocked) : null;
}

/**
 * 8-2. Commits a single task group safely and auto-archives on success.
 * Blocks (no index change, no git commit, no auto-complete) unless the group is linked to a task that,
 * re-read from the canonical store, is `ready` with non-blank Purpose/Results/Targets and no open subtasks.
 * On failure it returns false and records group.lastError = { code, message, indexState }: a failure after
 * staging (conflict markers, git add/rm, git commit incl. pre-commit hooks) restores the index entries of the
 * commit targets to their state before this call, leaving unrelated staging and earlier commits untouched.
 * When the commit succeeds but the completion cannot be stored, it still returns the SHA and sets
 * group.unrecorded = [{ code, sha, message }]; callers must report that as a failure without undoing the commit.
 */
function executeCommitGroup(group, { customMessage } = {}) {
  // 인덱스를 바꾸기 전에 멈추는 실패: 오류를 남기고 인덱스는 그대로다.
  const fail = (code, message, extra = {}) => {
    out.error(message);
    if (group) group.lastError = { code, message, indexState: INDEX_STATE.UNCHANGED, ...extra };
    return false;
  };
  // Ready Gate: 자격을 통과할 때만 인덱스를 바꾸거나 sharedOnly 자동 완료를 진행한다.
  const gate = commitGate(group);
  if (gate) {
    const { code, message, ...extra } = gate;
    return fail(code, message, extra);
  }
  if (group.defer) {
    // 확인한 내용이 그대로일 때만 커밋을 넘긴다. HEAD, 인덱스, 작업 트리는 바꾸지 않는다.
    let store = null;
    try {
      preparePartial(group);
      store = createMemoryStore(ROOT_DIR, { skipProjection: true });
      store.setCommitJoin(group.tskId, group.defer, { lang: ACTIVE_LANG });
    } catch (err) {
      return fail(COMMIT_GIT_FAILED_ERROR_CODE, describePartialError(err, group), err.approval ? { approval: err.approval } : {});
    } finally {
      if (store) store.close();
    }
    out.log(tr('groupStatus.joinSaved', { code: group.tskId, target: group.defer }));
    return 'joined';
  }
  let msg = group.message;
  if (customMessage !== undefined && customMessage !== null) {
    const normalized = normalizeCustomCommitMessage(customMessage);
    if (!normalized) {
      return fail('COMMIT_MESSAGE_EMPTY', tr('viewer.commitEmptyMessage'));
    }
    msg = normalized;
  }
  let targetFiles = group.files || [];

  if (group.sharedOnly && targetFiles.length === 0) {
    const sharedList = group.sharedFiles || [];
    const currentStatus = getGitStatus() || [];
    const dirtySet = new Set(currentStatus.map((item) => item.file));
    const remainingDirty = sharedList.filter((item) => dirtySet.has(item.file));

    if (remainingDirty.length === 0) {
      const fullSha = getHeadSha();
      const sha = shortSha(fullSha);
      if (!sha) {
        return fail(COMMIT_GIT_FAILED_ERROR_CODE, tr('groupStatus.sharedMissingSha', { title: group.title }));
      }
      out.log(tr('groupStatus.sharedArchiveLog', { title: group.title, sha }));
      recordCompletion(group, [group], fullSha);
      out.log('');
      return sha;
    }

    targetFiles = remainingDirty;
  }

  out.log(tr('groupStatus.commitExecLog', { title: group.title, count: targetFiles.length }));

  const { filesToAdd: uniqueFilesToAdd, filesToRemove: uniqueFilesToRemove } = splitCommitPaths(targetFiles);
  let headFullSha =
    typeof checkGitMod.resolveGitRefFast === 'function'
      ? checkGitMod.resolveGitRefFast(GIT_TOPLEVEL, 'HEAD')
      : undefined;
  let hasHead;
  if (headFullSha !== undefined) {
    hasHead = Boolean(headFullSha);
  } else {
    const headRes = spawnSync(getGitBin(), ['rev-parse', '--verify', 'HEAD'], {
      cwd: GIT_TOPLEVEL,
      encoding: 'utf-8',
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    hasHead = headRes.status === 0;
    headFullSha = hasHead ? String(headRes.stdout || '').trim() : '';
  }
  const hasCachedOnlyRemoval = uniqueFilesToRemove.some((p) => fs.existsSync(path.join(GIT_TOPLEVEL, p)));

  let fullSha = '';

  if (targetFiles.some(f => f.partial) || group.approve || group.members) {
    try {
      if (hasCachedOnlyRemoval) {
        throw partial.hold('staged', uniqueFilesToRemove.find((p) => fs.existsSync(path.join(GIT_TOPLEVEL, p))));
      }
      partial.commit(GIT_TOPLEVEL, getGitBin(), () => preparePartial(group),
        [...uniqueFilesToAdd, ...uniqueFilesToRemove], msg.full, checkStagedConflictMarkers);
      fullSha = getHeadSha();
    } catch (err) {
      return fail(COMMIT_GIT_FAILED_ERROR_CODE, describePartialError(err, group), err.approval ? { approval: err.approval } : {});
    }
  } else if (hasCachedOnlyRemoval) {
    // Use temporary GIT_INDEX_FILE when untracking files that stay on disk (git rm --cached)
    let tempIndexPath = '';
    try {
      // 임시 인덱스에서만 작업하므로 실패해도 실제 인덱스는 바뀌지 않는다(실패 시 indexState: unchanged).
      tempIndexPath = path.resolve(resolveGitDirPath(), 'temp-acm-commit-index');
      if (fs.existsSync(tempIndexPath)) {
        fs.unlinkSync(tempIndexPath);
      }

      const tempEnv = { ...process.env, GIT_INDEX_FILE: tempIndexPath, GIT_PAGER: 'cat', PAGER: 'cat' };

      if (hasHead) {
        if (!headFullSha) {
          const revRes = spawnSync(getGitBin(), ['rev-parse', 'HEAD'], {
            cwd: GIT_TOPLEVEL,
            encoding: 'utf-8',
            shell: false,
            stdio: ['ignore', 'pipe', 'ignore'],
          });
          headFullSha = String(revRes.stdout || '').trim();
        }
        const readTreeRes = spawnSync(getGitBin(), ['read-tree', 'HEAD'], {
          cwd: GIT_TOPLEVEL,
          env: tempEnv,
          encoding: 'utf-8',
        });
        if (readTreeRes.status !== 0) {
          return fail(
            COMMIT_GIT_FAILED_ERROR_CODE,
            tr('groupStatus.errTempIndexInit', { detail: readTreeRes.stderr || readTreeRes.stdout })
          );
        }
      }

      if (uniqueFilesToRemove.length > 0) {
        const rmRes = spawnSync(getGitBin(), ['rm', '--cached', '-r', '--ignore-unmatch', '--', ...uniqueFilesToRemove], {
          cwd: GIT_TOPLEVEL,
          env: tempEnv,
          stdio: gitStdio(),
          encoding: 'utf-8',
        });
        if (rmRes.status !== 0) {
          return fail(COMMIT_GIT_FAILED_ERROR_CODE, tr('groupStatus.errTempIndexRm', { title: group.title }) + spawnDetail(rmRes));
        }
      }

      if (uniqueFilesToAdd.length > 0) {
        const addRes = spawnSync(getGitBin(), ['add', '--', ...uniqueFilesToAdd], {
          cwd: GIT_TOPLEVEL,
          env: tempEnv,
          stdio: gitStdio(),
          encoding: 'utf-8',
        });
        if (addRes.status !== 0) {
          return fail(COMMIT_GIT_FAILED_ERROR_CODE, tr('groupStatus.errTempIndexAdd', { title: group.title }) + spawnDetail(addRes));
        }

        const conflict = checkStagedConflictMarkers(uniqueFilesToAdd, { GIT_INDEX_FILE: tempIndexPath });
        if (conflict.failed) {
          return fail(COMMIT_CHECK_FAILED_ERROR_CODE, tr('groupStatus.errConflictCheckFailed', { detail: conflict.detail }));
        }
        if (conflict.found) {
          return fail(COMMIT_CONFLICT_MARKERS_ERROR_CODE, tr('groupStatus.errConflictMarkers', { detail: conflict.detail }));
        }
      }

      const writeTreeRes = spawnSync(getGitBin(), ['write-tree'], {
        cwd: GIT_TOPLEVEL,
        env: tempEnv,
        encoding: 'utf-8',
      });
      if (writeTreeRes.status !== 0) {
        return fail(
          COMMIT_GIT_FAILED_ERROR_CODE,
          tr('groupStatus.errWriteTree', { detail: writeTreeRes.stderr || writeTreeRes.stdout })
        );
      }
      const treeHash = writeTreeRes.stdout.trim();

      if (hasHead) {
        const headTreeRes = spawnSync(getGitBin(), ['rev-parse', 'HEAD^{tree}'], { cwd: GIT_TOPLEVEL, encoding: 'utf-8' });
        const headTree = (headTreeRes.stdout || '').trim();
        if (headTreeRes.status === 0 && treeHash === headTree) {
          return fail(COMMIT_NO_CHANGES_ERROR_CODE, tr('groupStatus.errNoActualChanges', { title: group.title }));
        }
      }

      const commitTreeArgs = ['commit-tree', treeHash, ...(hasHead ? ['-p', headFullSha] : []), '-F', '-'];
      const commitTreeRes = spawnSync(getGitBin(), commitTreeArgs, {
        cwd: GIT_TOPLEVEL,
        env: tempEnv,
        input: msg.full,
        encoding: 'utf-8',
      });
      if (commitTreeRes.status !== 0) {
        return fail(
          COMMIT_GIT_FAILED_ERROR_CODE,
          tr('groupStatus.errCommitTree', { detail: commitTreeRes.stderr || commitTreeRes.stdout })
        );
      }
      const newCommitHash = commitTreeRes.stdout.trim();

      const updateRefRes = spawnSync(getGitBin(), ['update-ref', '-m', `commit: ${msg.header}`, 'HEAD', newCommitHash], {
        cwd: GIT_TOPLEVEL,
        encoding: 'utf-8',
      });
      if (updateRefRes.status !== 0) {
        return fail(
          COMMIT_GIT_FAILED_ERROR_CODE,
          tr('groupStatus.errUpdateRef', { detail: updateRefRes.stderr || updateRefRes.stdout })
        );
      }

      // Sync real .git/index for committed paths without touching other staged files
      if (uniqueFilesToRemove.length > 0) {
        spawnSync(getGitBin(), ['rm', '--cached', '-r', '--ignore-unmatch', '--', ...uniqueFilesToRemove], {
          cwd: GIT_TOPLEVEL,
          stdio: 'ignore',
        });
      }
      if (uniqueFilesToAdd.length > 0) {
        spawnSync(getGitBin(), ['add', '--', ...uniqueFilesToAdd], {
          cwd: GIT_TOPLEVEL,
          stdio: 'ignore',
        });
      }

      fullSha = getHeadSha();
    } finally {
      if (tempIndexPath && fs.existsSync(tempIndexPath)) {
        try {
          fs.unlinkSync(tempIndexPath);
        } catch (_) {}
      }
    }
  } else {
    // 실제 인덱스를 바꾸기 전에 대상 경로의 인덱스 항목을 기록하고, 이후 실패하면(충돌 마커, git add·rm,
    // pre-commit 훅을 포함한 git commit) 그 경로만 기록 당시로 되돌린다. 무관한 스테이징은 건드리지 않는다.
    const indexSnapshot = snapshotIndexEntries([...uniqueFilesToAdd, ...uniqueFilesToRemove]);
    if (!indexSnapshot) {
      return fail(COMMIT_GIT_FAILED_ERROR_CODE, tr('groupStatus.errIndexSnapshot', { title: group.title }));
    }
    const failStaged = (code, message) => {
      out.error(message);
      const restored = restoreIndexEntries(indexSnapshot);
      out.error(
        restored
          ? tr('groupStatus.indexRestored')
          : tr('groupStatus.indexRestoreFailed', { files: indexSnapshot.paths.join(', ') })
      );
      group.lastError = {
        code,
        message,
        indexState: restored ? INDEX_STATE.RESTORED : INDEX_STATE.RESTORE_FAILED,
      };
      return false;
    };

    if (uniqueFilesToRemove.length > 0) {
      const rmRes = spawnSync(getGitBin(), ['rm', '--cached', '-r', '--ignore-unmatch', '--', ...uniqueFilesToRemove], {
        cwd: GIT_TOPLEVEL,
        stdio: gitStdio(),
        encoding: 'utf-8',
      });
      if (rmRes.status !== 0) {
        return failStaged(COMMIT_GIT_FAILED_ERROR_CODE, tr('groupStatus.errGitRm', { title: group.title }) + spawnDetail(rmRes));
      }
    }

    if (uniqueFilesToAdd.length > 0) {
      const addRes = spawnSync(getGitBin(), ['add', '--', ...uniqueFilesToAdd], {
        cwd: GIT_TOPLEVEL,
        stdio: gitStdio(),
        encoding: 'utf-8',
      });
      if (addRes.status !== 0) {
        return failStaged(COMMIT_GIT_FAILED_ERROR_CODE, tr('groupStatus.errGitAdd', { title: group.title }) + spawnDetail(addRes));
      }

      const conflict = checkStagedConflictMarkers(uniqueFilesToAdd);
      if (conflict.failed) {
        return failStaged(COMMIT_CHECK_FAILED_ERROR_CODE, tr('groupStatus.errConflictCheckFailed', { detail: conflict.detail }));
      }
      if (conflict.found) {
        return failStaged(COMMIT_CONFLICT_MARKERS_ERROR_CODE, tr('groupStatus.errConflictMarkers', { detail: conflict.detail }));
      }
    }

    let trackedRemovals = [];
    if (hasHead && uniqueFilesToRemove.length > 0) {
      if (uniqueFilesToRemove.length === 1) {
        const single = uniqueFilesToRemove[0];
        if (spawnSync(getGitBin(), ['cat-file', '-e', `HEAD:${single}`], { cwd: GIT_TOPLEVEL, stdio: 'ignore' }).status === 0) {
          trackedRemovals = [single];
        }
      } else {
        const batchRes = spawnSync(getGitBin(), ['cat-file', '--batch-check'], {
          cwd: GIT_TOPLEVEL,
          input: uniqueFilesToRemove.map((p) => `HEAD:${p}`).join('\n') + '\n',
          encoding: 'utf-8',
          shell: false,
        });
        if (!batchRes.error && batchRes.status === 0 && typeof batchRes.stdout === 'string') {
          const outLines = batchRes.stdout.split(/\r?\n/);
          if (outLines.length >= uniqueFilesToRemove.length) {
            trackedRemovals = uniqueFilesToRemove.filter((_, idx) => {
              const line = String(outLines[idx] || '').trim();
              return line.length > 0 && !line.endsWith(' missing');
            });
          } else {
            trackedRemovals = uniqueFilesToRemove.filter(
              (p) => spawnSync(getGitBin(), ['cat-file', '-e', `HEAD:${p}`], { cwd: GIT_TOPLEVEL, stdio: 'ignore' }).status === 0
            );
          }
        } else {
          trackedRemovals = uniqueFilesToRemove.filter(
            (p) => spawnSync(getGitBin(), ['cat-file', '-e', `HEAD:${p}`], { cwd: GIT_TOPLEVEL, stdio: 'ignore' }).status === 0
          );
        }
      }
    }

    const commitPaths = Array.from(new Set([...uniqueFilesToAdd, ...trackedRemovals]));
    if (commitPaths.length === 0) {
      return failStaged(COMMIT_NO_CHANGES_ERROR_CODE, tr('groupStatus.errNoActualChanges', { title: group.title }));
    }

    const commitRes = spawnSync(getGitBin(), ['commit', '-F', '-', '--', ...commitPaths], {
      cwd: GIT_TOPLEVEL,
      input: msg.full,
      encoding: 'utf-8',
    });

    if (commitRes.status !== 0) {
      // pre-commit·commit-msg 훅 실패도 여기서 처리한다(훅은 우회하지 않는다).
      return failStaged(
        COMMIT_GIT_FAILED_ERROR_CODE,
        tr('groupStatus.errGitCommit', { detail: commitRes.stderr || commitRes.stdout })
      );
    }

    fullSha = getHeadSha();
  }

  const sha = shortSha(fullSha);
  out.log(tr('groupStatus.commitSuccess', { sha }));
  out.log(tr('groupStatus.commitHeader', { header: msg.header }));

  const knowledgeCandidate = assessKnowledgeCandidate(group);
  // 넘겨받은 쪽을 마지막에 완료해야 함께 커밋한 작업의 대기가 풀린 것으로 처리되지 않는다.
  recordCompletion(group, [...groupMembers(group)].reverse(), fullSha);
  if (knowledgeCandidate) {
    group.knowledgeHints = serializeHints({ candidates: knowledgeCandidate });
    for (const line of formatCandidateLines(knowledgeCandidate, tr)) out.log(line);
  }
  out.log('');
  return sha;
}

/**
 * 9. Non-Git Memory Viewer report (Graceful Fallback).
 */
function reportNonGitMemoryStatus(isCompact) {
  const cfg = loadConfig(ROOT_DIR);
  let tasks;
  let changelog;
  let patterns;
  let storageLabel = '.agents/acm/task/task.md';

  if (cfg.storage && cfg.storage.provider === 'sqlite') {
    const store = createMemoryStore(ROOT_DIR, { config: cfg, skipProjection: true });
    try {
      storageLabel = cfg.storage.dbPath || '.agents/acm/local/memory.db';
      tasks = store.listTasks({ includeDone: false }).map((task) => {
        const canonicalStatus = normalizeTaskStatus(task.status);
        return {
          title: `[${task.code}] ${task.title}`,
          canonicalStatus,
          status: toDisplayStatus(canonicalStatus, ACTIVE_LANG),
          purpose: task.purpose || '',
          targetPatterns: Array.isArray(task.targets) ? task.targets : [],
        };
      });
      changelog = store.listAdrs({ limit: 3 }).map((a) => ({
        date: a.date,
        title: `[${a.code}] ${a.title}`,
      }));
      patterns = store.listPatterns().map((p) => ({
        title: tr('groupStatus.patternTitle', { id: p.code, category: p.category || p.title }),
        purpose: p.summary || p.title,
      }));
    } finally {
      store.close();
    }
  } else {
    tasks = parseTaskMd();
    changelog = parseChangelog();
    patterns = parseLearnedPatterns();
  }

  const activeTasks = tasks.filter((item) => item.canonicalStatus !== 'done');

  if (isCompact) {
    console.log(
      tr('groupStatus.nonGitCompact', {
        activeCount: activeTasks.length,
        patternCount: patterns.length,
      })
    );
    activeTasks.forEach((item) => {
      console.log(`- [${item.status}] ${item.title}`);
    });
    return;
  }

  console.log('=======================================================');
  console.log(tr('groupStatus.nonGitHeader'));
  console.log(tr('groupStatus.nonGitSub1'));
  console.log(tr('groupStatus.nonGitSub2'));
  console.log('=======================================================\n');

  console.log(tr('groupStatus.nonGitSec1', { storageLabel, count: activeTasks.length }));
  if (activeTasks.length === 0) {
    console.log(tr('groupStatus.nonGitNoActive'));
  } else {
    activeTasks.forEach((item, idx) => {
      console.log(`    ${idx + 1}. [${item.status}] ${item.title}`);
      if (item.purpose) console.log(tr('groupStatus.nonGitPurpose', { purpose: item.purpose }));
      if (item.targetPatterns && item.targetPatterns.length > 0) {
        console.log(tr('groupStatus.nonGitTargets', { targets: item.targetPatterns.join(', ') }));
      }
    });
    console.log('');
  }

  console.log(tr('groupStatus.nonGitSec2', { count: Math.min(changelog.length, 3) }));
  if (changelog.length === 0) {
    console.log(tr('groupStatus.nonGitNoAdr'));
  } else {
    changelog.slice(0, 3).forEach((c) => {
      console.log(`    - [${c.date}] ${c.title}`);
    });
    console.log('');
  }

  console.log(tr('groupStatus.nonGitSec3', { count: patterns.length }));
  if (patterns.length === 0) {
    console.log(tr('groupStatus.nonGitNoPattern'));
  } else {
    patterns.slice(0, 5).forEach((p) => {
      console.log(`    - ${p.title}: ${p.purpose}`);
    });
    console.log('');
  }

  console.log('=======================================================');
  console.log(tr('groupStatus.nonGitFooterTitle'));
  console.log(tr('groupStatus.nonGitFooter1'));
  console.log(tr('groupStatus.nonGitFooter2'));
  console.log('=======================================================\n');
}

/**
 * 10. CLI Entry Point.
 */
/**
 * Warns (status reports only) when meta.json or ACM-generated rule files are not in config.json's language,
 * e.g. after config.json was edited by hand. Never blocks the report.
 */
function printLanguageDriftWarning() {
  let lines = [];
  try {
    lines = formatRuleLanguageDrift(detectRuleLanguageDrift(ROOT_DIR), ACTIVE_LANG);
  } catch (_) {
    lines = [];
  }
  if (lines.length === 0) return;
  lines.forEach((line) => console.log(line));
  console.log('');
}

/** 작업 하나의 파일, 구간, 커밋 메시지를 출력한다(상세 보고와 미리보기 공통). */
function printGroup(g, idx) {
  const fileList = g.sharedOnly ? g.sharedFiles : g.files;
  const countLabel = g.sharedOnly
    ? tr('groupStatus.reportSharedCount', { count: fileList.length })
    : tr('groupStatus.reportFileCount', { count: fileList.length });
  console.log('-------------------------------------------------------');
  console.log(
    tr('groupStatus.reportGroupHeader', {
      idx: idx + 1,
      status: g.status,
      title: g.title,
      countLabel,
    })
  );
  console.log(tr('groupStatus.reportSource', { source: g.source }));
  if (g.commitWith) console.log('  ' + describeJoinWaiting(g));
  if (g.purpose) console.log(tr('groupStatus.reportPurpose', { purpose: g.purpose }));
  console.log('-------------------------------------------------------');
  fileList.forEach((f) => {
    const renameNotice = f.isRename ? tr('groupStatus.reportRenameSuffix', { oldFile: f.oldFile }) : '';
    const prefix = g.sharedOnly ? tr('groupStatus.reportSharedTag') : f.code.padEnd(2);
    console.log(`  ${prefix} ${f.file}${renameNotice}`);
    for (const h of g.ranges?.get(f.file) || []) console.log(`     L${h.start}  -${h.size} +${h.length}`);
  });
  // 커밋을 넘기기만 할 때는 커밋을 만들지 않으므로 메시지가 없다.
  if (!g.defer) {
    console.log(tr('groupStatus.reportCommitMsgLabel'));
    console.log(`  ${g.message.header}`);
    if (g.message.body) {
      console.log(
        g.message.body
          .split('\n')
          .map((l) => `  ${l}`)
          .join('\n')
      );
    }
  }
  console.log('');
}

/** --commit 미리보기. 종료 코드는 실제 실행과 같다. */
function previewCommitGroup(group) {
  const blocked = checkCommitGroup(group);
  console.log(
    group.defer
      ? tr('groupStatus.previewJoin', { code: group.tskId, target: group.defer })
      : tr('groupStatus.previewStart', { count: 1 })
  );
  printGroup(group, 0);
  if (blocked) console.error(`${tr('groupStatus.previewBlocked')}\n${blocked}\n`);
  console.log(tr('groupStatus.dryRunDone'));
  return blocked ? 1 : 0;
}

/** --commit 값(순번, 코드, 접두사)에 해당하는 그룹. 접두사가 여러 작업과 맞으면 error를 돌려준다. */
function findCommitTarget(groups, rawVal) {
  if (/^[0-9]+$/.test(rawVal)) {
    const group = groups[parseInt(rawVal, 10) - 1];
    if (group) return { group };
  }
  const { exactCode, prefixQuery } = normalizeCodeInput(rawVal, 'TSK');
  const codeOf = (g) => String(g.tskId || '').toUpperCase();
  if (exactCode) return { group: groups.find((g) => codeOf(g) === exactCode.toUpperCase()) || null };
  const matches = prefixQuery ? groups.filter((g) => codeOf(g).startsWith(prefixQuery)) : [];
  if (matches.length < 2) return { group: matches[0] || null };
  return { group: null, error: tr('storage.ambiguousCodePrefix', { id: rawVal, matches: matches.map((m) => m.tskId).join(', ') }) };
}

const COMMIT_JSON_ARG_RE = /^--(?:json|all|dry-run|non-interactive|(?:commit|lang)=.*|(?:with|approve|type|scope)(?:=.*)?)$/s;

function printCommitJson(result) {
  const error = result.error ? { error: String(result.error).trim() } : {};
  console.log(JSON.stringify({ ...result, ...error }, null, 2));
}

/**
 * acm commit --json. 대상, 검사, 종료 코드는 일반 출력과 같고 결과 객체 하나만 돌려준다.
 * 커밋할 것이 없는 상태(비-Git, 깨끗한 작업 트리)는 일반 출력처럼 성공이며 skipped로 구분한다.
 */
function runCommitJson({ commitValue, isDryRun, withCode, approve, label }) {
  const mode = commitValue === null ? 'all' : 'single';
  const base = { ok: false, mode, dryRun: isDryRun, committed: [] };
  const execute = () => ({
    ...base,
    ...executeTaskCommit(ROOT_DIR, { idOrCode: commitValue, mode, lang: ACTIVE_LANG, withCode, approve, label, findTarget: findCommitTarget }),
  });
  try {
    return withContext(ROOT_DIR, { lang: ACTIVE_LANG, silent: true }, () => {
      if (withCode === 'none') {
        if (!isDryRun) return execute();
        const { ok, message, released } = releaseJoin(commitValue, { dryRun: true });
        return ok ? { ...base, ok, released, message } : { ...base, error: message };
      }
      const { groups, totalFiles, isNonGit } = classifyChanges();
      if (isNonGit) {
        return checkGitMod.isGitBlocked(ROOT_DIR)
          ? { ...base, error: tr('cli.gitBlocked') }
          : { ...base, ok: true, skipped: 'non_git', message: tr('groupStatus.nonGitCommitBlocked').trim() };
      }
      if (totalFiles === 0) {
        const unrecorded = listUnrecordedCommits(groups).map((f) => ({ code: f.code, sha: f.commitSha }));
        return unrecorded.length > 0
          ? { ...base, unrecorded, error: tr('groupStatus.unrecordedTitle', { count: unrecorded.length }) }
          : { ...base, ok: true, skipped: 'clean_working_tree', message: tr('groupStatus.cleanBanner').trim() };
      }
      if (!isDryRun) return execute();
      if (mode === 'all') {
        const batch = runReadyBatch(groups, { dryRun: true });
        return {
          ...base,
          ok: batch.ok,
          groups: batch.plan.map(serializeGroupPreview),
          preservedFiles: groups.filter((g) => !isReadyTaskGroup(g)).flatMap((g) => (g.files || []).map((f) => f.file)),
          ...(batch.deferred.length ? { deferred: batch.deferred } : {}),
          ...(batch.ok ? {} : describeBatchBlock(batch)),
        };
      }
      const { target, error } = resolveCommitTarget(groups, commitValue, { withCode, approve, label, findTarget: findCommitTarget });
      if (error) return { ...base, error };
      const blocked = checkCommitGroup(target);
      return {
        ...base,
        ok: !blocked,
        groups: [serializeGroupPreview(target)],
        ...(target.defer ? { defersTo: target.defer } : {}),
        ...(blocked ? { error: blocked } : {}),
      };
    });
  } catch (err) {
    return { ...base, ...(err && err.code ? { code: err.code } : {}), error: (err && err.message) || String(err) };
  }
}

function main() {
  const args = process.argv.slice(2);
  const isDryRun = args.includes('--dry-run') || args.includes('--status');
  const isCompact = args.includes('--compact') || args.includes('--summary');
  const isAll = args.includes('--all');
  const isNonInteractive = args.includes('--non-interactive');
  const commitArg = args.find((a) => a.startsWith('--commit='));
  const option = (name) => args.find((a) => a.startsWith(name))?.slice(name.length).trim() || null;
  const withCode = option('--with=');
  const approve = option('--approve=');
  const asJson = args.includes('--json') && Boolean(commitArg || isAll);
  const fail = (message) => {
    if (asJson) printCommitJson({ ok: false, committed: [], error: message });
    else console.error(message);
    process.exit(1);
  };
  // 오타나 '=' 없는 옵션을 무시하면 의도와 다른 작업을 커밋할 수 있다.
  const unknown = asJson && args.find((a) => !COMMIT_JSON_ARG_RE.test(a));
  if (unknown) fail(tr('groupStatus.jsonUnknownArg', { arg: unknown }));
  // 묶음과 승인은 내용을 확인한 작업에만 적용한다.
  if (args.some((a) => /^--(?:with|approve)(?:=|$)/.test(a)) && (!commitArg || isAll || (!withCode && !approve))) {
    fail(tr('groupStatus.approvalNeedsCommit'));
  }
  // 유형과 범위는 태스크마다 다르므로 단건 커밋에만 적용한다.
  const label = { type: option('--type='), scope: option('--scope=') };
  const labelError = (key, vars) => fail(tr('groupStatus.' + key, vars));
  for (const name of ['type', 'scope']) {
    const given = args.some((a) => a === `--${name}` || a.startsWith(`--${name}=`));
    if (given && (!commitArg || isAll || !label[name])) labelError('labelNeedsCommit');
  }
  if (label.type && !COMMIT_TYPES.includes(label.type)) {
    labelError('labelInvalidType', { type: label.type, types: COMMIT_TYPES.join(', ') });
  }
  if (label.scope && !COMMIT_SCOPE_RE.test(label.scope)) labelError('labelInvalidScope', { scope: label.scope });
  const hasLabel = Boolean(label.type || label.scope);
  if (hasLabel && withCode === 'none') labelError('labelNoCommit');

  if (asJson) {
    const result = runCommitJson({ commitValue: commitArg ? commitArg.slice('--commit='.length).trim() : null, isDryRun, withCode, approve, label });
    printCommitJson(result);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }

  if (withCode === 'none' && commitArg) {
    const released = releaseJoin(commitArg.slice('--commit='.length).trim(), { dryRun: isDryRun });
    (released.ok ? console.log : console.error)(released.message);
    process.exit(released.ok ? 0 : 1);
  }

  const { groups, totalFiles, isNonGit } = classifyChanges();

  if (!commitArg && !isAll) {
    printLanguageDriftWarning();
  }

  if (isNonGit) {
    if (checkGitMod.isGitBlocked(ROOT_DIR)) {
      console.error(tr('cli.gitBlocked'));
      process.exit(1);
    }
    if (commitArg || isAll) {
      console.log(tr('groupStatus.nonGitCommitBlocked'));
      console.log(tr('groupStatus.nonGitCommitBlockedHint'));
      process.exit(0);
    }
    reportNonGitMemoryStatus(isCompact);
    process.exit(0);
  }

  if (!commitArg && !isAll) {
    reportPushPendingTasks(isCompact);
    reportUnrecordedCommits(groups, console.log);
  }

  if (totalFiles === 0) {
    if (isCompact) {
      console.log(tr('groupStatus.cleanCompact'));
    } else {
      console.log('=======================================================');
      console.log(tr('groupStatus.cleanBanner'));
      console.log('=======================================================');
    }
    // 완료 기록에 실패한 커밋을 다시 실행한 경우 성공으로 끝내지 않는다.
    if ((commitArg || isAll) && reportUnrecordedCommits(groups) > 0) process.exit(1);
    process.exit(0);
  }

  if (!commitArg && !isAll && groups.some(g => isReadyTaskGroup(g) && g.files.some(f => f.partial))) {
    const { ready, deferred } = splitJoined(groups);
    const blocked = preflightBatch(ready);
    if (blocked.length) console.error(formatPrecheckBlocked(blocked));
    if (deferred.length) console.log(formatDeferred(deferred));
  }

  // 1) --compact mode
  if (isCompact) {
    console.log(tr('groupStatus.compactSummary', { totalFiles, groupCount: groups.length }));
    groups.forEach((g, idx) => {
      const countLabel = g.sharedOnly
        ? tr('groupStatus.compactSharedCount', { count: g.sharedFiles.length })
        : tr('groupStatus.compactFileCount', { count: g.files.length });
      console.log(
        tr('groupStatus.compactRow', {
          idx: idx + 1,
          status: g.status,
          title: g.title,
          countLabel,
          header: g.message.header,
        })
      );
    });
    process.exit(0);
  }

  // 2) --commit=<num|TSK-XXXXXX|prefix> targeted commit
  if (commitArg) {
    const { group: targetGroup, error } = findCommitTarget(groups, commitArg.slice('--commit='.length).trim());
    if (!targetGroup) {
      console.error(error || tr('groupStatus.errNoMatchingGroup', { arg: commitArg }));
      if (!error) reportUnrecordedCommits(groups);
      process.exit(1);
    }
    const approved = withApproval(groups, targetGroup, { withCode, approve });
    if (!approved) {
      console.error(tr('groupStatus.errNoMatchingGroup', { arg: `--with=${withCode}` }));
      process.exit(1);
    }
    if (hasLabel && approved.defer) labelError('labelNoCommit');
    const group = applyCommitLabel(approved, label);
    if (isDryRun) process.exit(previewCommitGroup(group));
    const sha = executeCommitGroup(group);
    process.exit(sha && !group.unrecorded ? 0 : 1);
  }

  // 3) --all sequential commit for [Ready] tasks only
  if (isAll) {
    const skippedGroups = groups.filter((g) => !isReadyTaskGroup(g));
    const batch = runReadyBatch(groups, {
      dryRun: isDryRun,
      onStart: (count) => {
        console.log('=======================================================');
        console.log(tr('groupStatus.allStart', { count }));
        console.log('=======================================================\n');
      },
    });
    if (isDryRun && batch.plan.length > 0) {
      console.log(tr('groupStatus.previewStart', { count: batch.plan.length }));
      batch.plan.forEach(printGroup);
    }
    if (batch.deferred.length) console.log(formatDeferred(batch.deferred));

    if (batch.stage === 'preview') {
      const kept = skippedGroups.flatMap((g) => g.files.map((f) => f.file));
      if (kept.length > 0) {
        console.log(tr('groupStatus.previewKept', { count: kept.length }));
        kept.forEach((file) => console.log(`  - ${file}`));
      }
      console.log(tr('groupStatus.dryRunDone'));
      process.exit(0);
    }

    if (batch.stage === 'subtasks') {
      console.error('=======================================================');
      console.error(tr('groupStatus.allOpenSubtasksAbort'));
      console.error(formatBlockedBatch(batch.blocked));
      console.error('=======================================================\n');
      process.exit(1);
    }

    if (batch.stage === 'empty') {
      console.error('=======================================================');
      console.error(tr('groupStatus.errNoReadyAll'));
      console.error(tr('groupStatus.errNoReadyAllHint1'));
      console.error(tr('groupStatus.errNoReadyAllHint2'));
      reportUnrecordedCommits(groups);
      console.error('=======================================================\n');
      process.exit(1);
    }

    if (batch.stage === 'precheck') {
      console.error('=======================================================');
      console.error(tr('groupStatus.precheckAbort'));
      console.error(formatPrecheckBlocked(batch.blocked));
      console.error('=======================================================\n');
      process.exit(1);
    }

    if (batch.stage === 'run' || batch.stage === 'record') {
      // 실패 원인 본문은 실행 중에 이미 출력했으므로 요약만 낸다.
      console.error('=======================================================');
      console.error(formatBatchIncomplete(batch, { includeDetail: false }));
      console.error('=======================================================\n');
      process.exit(1);
    }

    console.log('=======================================================');
    console.log(tr('groupStatus.allDone', { count: batch.committed.length }));
    console.log('=======================================================');
    batch.committed.forEach((r, i) => {
      console.log(tr('groupStatus.allDoneRow', { idx: i + 1, sha: r.sha, header: r.header }));
    });
    if (skippedGroups.length > 0) {
      const skippedFiles = skippedGroups.flatMap((g) => g.files.map((f) => f.file));
      console.log('-------------------------------------------------------');
      console.log(tr('groupStatus.preservedTitle', { count: skippedFiles.length }));
      console.log(tr('groupStatus.preservedSubtitle'));
      skippedFiles.forEach((file) => console.log(`  - ${file}`));
    }
    console.log('=======================================================\n');
    process.exit(0);
  }

  // 4) Standard detailed report
  console.log('=======================================================');
  console.log(tr('groupStatus.reportTitle'));
  console.log(tr('groupStatus.reportPrinciple'));
  console.log('=======================================================\n');
  console.log(tr('groupStatus.reportSummary', { totalFiles, groupCount: groups.length }));

  groups.forEach(printGroup);

  console.log('=======================================================');
  console.log(tr('groupStatus.optionsTitle'));
  console.log(tr('groupStatus.optCommitOne'));
  console.log(tr('groupStatus.optCommitAll'));
  console.log(tr('groupStatus.optCompact'));
  console.log('=======================================================\n');

  if (isDryRun) {
    console.log(tr('groupStatus.dryRunDone'));
    process.exit(0);
  }

  if (!isInteractiveTerminal({ nonInteractive: isNonInteractive })) {
    console.log(tr('groupStatus.nonInteractiveSkip1'));
    console.log(tr('groupStatus.nonInteractiveSkip2'));
    process.exit(0);
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  let settled = false;
  const abortPrompt = () => {
    if (settled) return;
    settled = true;
    rl.close();
    if (typeof process.stdin.pause === 'function') {
      process.stdin.pause();
    }
    console.log(tr('groupStatus.promptCancelled'));
    process.exit(0);
  };
  rl.on('SIGINT', abortPrompt);
  rl.on('close', abortPrompt);

  rl.question(tr('groupStatus.promptSelect'), (answer) => {
    if (settled) return;
    settled = true;
    const trimmed = String(answer || '').trim().toLowerCase();
    rl.close();
    if (typeof process.stdin.pause === 'function') {
      process.stdin.pause();
    }

    if (trimmed === 'q' || trimmed === '') {
      console.log(tr('groupStatus.promptCancelled'));
      process.exit(0);
    }

    if (trimmed === 'all') {
      const batch = runReadyBatch(groups, {
        onStart: (count) => console.log(tr('groupStatus.promptAllStart', { count })),
      });
      if (batch.deferred.length) console.log(formatDeferred(batch.deferred));
      if (batch.stage === 'empty') {
        console.error(tr('groupStatus.promptNoReady'));
        process.exit(1);
      }
      if (batch.stage === 'subtasks') {
        console.error(tr('groupStatus.allOpenSubtasksAbort'));
        console.error(formatBlockedBatch(batch.blocked));
        process.exit(1);
      }
      if (batch.stage === 'precheck') {
        console.error(tr('groupStatus.precheckAbort'));
        console.error(formatPrecheckBlocked(batch.blocked));
        process.exit(1);
      }
      if (batch.stage === 'run' || batch.stage === 'record') {
        console.error(formatBatchIncomplete(batch, { includeDetail: false }));
        process.exit(1);
      }
      process.exit(0);
    }

    const num = parseInt(trimmed, 10);
    if (isNaN(num) || num < 1 || num > groups.length) {
      console.error(tr('groupStatus.promptInvalidRange', { max: groups.length }));
      process.exit(1);
    }

    const group = withApproval(groups, groups[num - 1]);
    const sha = executeCommitGroup(group);
    process.exit(sha && !group.unrecorded ? 0 : 1);
  });
}

function serializeGroupPreview(g) {
  const fileList = g.sharedOnly ? g.sharedFiles || [] : g.files || [];
  return {
    code: g.tskId,
    title: g.rawTitle || g.title,
    displayTitle: g.title,
    status: g.canonicalStatus,
    purpose: g.purpose || '',
    sharedOnly: Boolean(g.sharedOnly),
    ...(g.joined
      ? { members: g.members.map((m) => ({ code: m.tskId, title: m.rawTitle || m.title, files: precheckTargetFiles(m).map((f) => f.file) })) }
      : {}),
    files: fileList.map((f) => ({
      code: f.code,
      file: f.file,
      oldFile: f.oldFile || null,
      isRename: Boolean(f.isRename),
      ...(g.ranges?.has(f.file) ? { ranges: g.ranges.get(f.file) } : {}),
    })),
    message: {
      header: g.message.header,
      body: g.message.body || '',
      full: g.message.full,
    },
  };
}

function isReadyTaskGroup(g) {
  return isTaskGroup(g) && g.canonicalStatus === 'ready';
}

function findReadyGroup(groups, idOrCode) {
  const raw = String(idOrCode || '').trim();
  if (!raw) return null;
  const ready = groups.filter(isReadyTaskGroup);
  const { exactCode, prefixQuery } = normalizeCodeInput(raw, 'TSK');
  if (exactCode) {
    return ready.find((g) => g.tskId && g.tskId.toUpperCase() === exactCode.toUpperCase()) || null;
  }
  if (prefixQuery) {
    const matches = ready.filter((g) => g.tskId && g.tskId.toUpperCase().startsWith(prefixQuery));
    return matches.length === 1 ? matches[0] : null;
  }
  return null;
}

// --with에 지정한 진행 중 작업. 변경 파일이 연결되지 않은 작업도 찾는다.
function findDeferTarget(target, idOrCode) {
  const { exactCode, prefixQuery } = normalizeCodeInput(String(idOrCode).trim(), 'TSK');
  const matches = (target.openTasks || []).filter((t) => t.canonicalStatus === 'in_progress' &&
    (exactCode ? t.tskId.toUpperCase() === exactCode.toUpperCase() : prefixQuery && t.tskId.toUpperCase().startsWith(prefixQuery)));
  return matches.length === 1 ? matches[0] : null;
}

/** 함께 커밋 대기를 푼다. 변경 파일이 없어도 풀 수 있도록 저장소에서 직접 찾는다. */
function releaseJoin(idOrCode, { dryRun = false } = {}) {
  const store = createMemoryStore(ROOT_DIR, { skipProjection: true });
  try {
    const released = store.clearCommitJoin?.(idOrCode, { dryRun });
    return released
      ? { ok: true, released: { code: released.code, with: released.targetCode }, message: tr(dryRun ? 'groupStatus.previewRelease' : 'groupStatus.joinCleared', { code: released.code, target: released.targetCode }) }
      : { ok: false, message: tr('groupStatus.joinNone', { code: idOrCode }) };
  } finally {
    store.close();
  }
}

/**
 * 단독 커밋 대상에 묶을 작업(withCode)과 승인 코드(approve), 이 작업에 커밋을 넘긴 작업을 붙인다.
 * withCode가 진행 중인 작업이면 커밋하지 않고 그 작업에 넘기도록 표시한다(defer). 묶을 작업을 찾지 못하면 null.
 * 푸시 확인이 제목의 [TSK-XXXXXX] 태그를 쓰므로 묶음 제목에는 모든 작업의 코드를 넣는다.
 */
function withApproval(groups, target, { withCode = null, approve = null } = {}) {
  if (!target) return null;
  if (!isTaskGroup(target) || target.commitWith) return target;
  const waitersOf = (code) => groups.filter((g) => isReadyTaskGroup(g) && g.commitWith === code);
  const waiters = waitersOf(target.tskId);
  if (!withCode && !waiters.length) return approve ? { ...target, approve } : target;
  const other = withCode ? findReadyGroup(groups, withCode) : null;
  if (withCode && !other) {
    const open = findDeferTarget(target, withCode);
    if (!open || open.tskId === target.tskId) return null;
    return { ...target, approve, withCode: open.tskId, defer: open.tskId, members: [target, open, ...waitersOf(open.tskId)] };
  }
  if (other && (other.tskId === target.tskId || (other.commitWith && other.commitWith !== target.tskId))) return null;
  const extra = other && !waiters.includes(other) ? [other, ...waitersOf(other.tskId)] : [];
  const members = [target, ...waiters, ...extra];
  const rest = members.slice(1);
  const title = (g) => (g.rawTitle || g.title || '').replace(/^\[TSK-[A-Z0-9]+\]\s*/i, '');
  const prefix = target.message.header.split(': ')[0];
  const header = `${prefix}: ${members.map((g) => `[${g.tskId}]`).join('')} ${members.map(title).join(' / ')}`;
  const body = members.map((g) => [`[${g.tskId}] ${title(g)}`, g.message.body].filter(Boolean).join('\n')).join('\n\n');
  return {
    ...target,
    members,
    approve,
    withCode: extra.length ? other.tskId : null,
    joined: members.length > (extra.length ? 2 : 1),
    title: [target.title, ...rest.map((g) => `[${g.tskId}] ${title(g)}`)].join(' + '),
    sharedOnly: false,
    files: [...new Map(members.flatMap(precheckTargetFiles).map((f) => [f.file, f])).values()],
    message: { header, body, full: `${header}\n\n${body}` },
  };
}

/**
 * 뷰어/MCP용 커밋 미리보기 (출력 오염 없음, 구조화 JSON 반환).
 */
function previewTaskCommit(rootDir, { idOrCode = null, mode = 'single', lang = null, withCode = null, approve = null } = {}) {
  return withContext(rootDir, { lang, silent: true }, () => {
    const { groups, totalFiles, isNonGit } = classifyChanges();
    if (isNonGit) {
      return {
        ok: true,
        mode,
        isNonGit: true,
        canCommit: false,
        reason: 'non_git',
        totalDirtyFiles: 0,
        readyGroups: [],
        preservedFiles: [],
      };
    }
    if (mode === 'all') {
      const { ready, deferred } = splitJoined(groups);
      const { ordered: readyGroups, blocked } = planReadyBatch(ready);
      const preservedFiles = groups
        .filter((g) => !isReadyTaskGroup(g))
        .flatMap((g) => (g.files || []).map((f) => f.file));
      const isBlocked = blocked.length > 0;
      const precheckBlocked = !isBlocked && readyGroups.length > 0 ? preflightBatch(readyGroups) : [];
      const isPrecheckBlocked = precheckBlocked.length > 0;
      const canCommit = readyGroups.length > 0 && !isBlocked && !isPrecheckBlocked;
      return {
        ok: true,
        mode: 'all',
        isNonGit: false,
        canCommit,
        reason: canCommit
          ? null
          : isBlocked
            ? 'open_subtasks'
            : isPrecheckBlocked
              ? 'precheck_failed'
              : totalFiles === 0
                ? 'clean_working_tree'
                : 'no_ready_changes',
        totalDirtyFiles: totalFiles,
        readyGroups: readyGroups.map(serializeGroupPreview),
        preservedFiles,
        ...(deferred.length ? { deferred, ...(readyGroups.length ? {} : { blockedMessage: formatDeferred(deferred) }) } : {}),
        ...(isBlocked ? { blocked, blockedMessage: formatBlockedBatch(blocked) } : {}),
        ...(isPrecheckBlocked
          ? {
              precheckBlocked,
              blockedMessage: `${tr('groupStatus.precheckAbort').trim()}\n${formatPrecheckBlocked(precheckBlocked)}`,
            }
          : {}),
      };
    }
    const matched = withApproval(groups, findReadyGroup(groups, idOrCode), { withCode, approve });
    const included = matched ? eligibleMembers(matched).map((g) => g.tskId) : [];
    const preservedFiles = groups
      .filter((g) => !g.tskId || !included.includes(g.tskId))
      .flatMap((g) => (g.files || []).map((f) => f.file));
    const checks = included.map(readCommitEligibility);
    const eligibility = checks.find((c) => !c?.ok) || checks[0] || null;
    const errors = eligibility?.ok && (precheckTargetFiles(matched).some(f => f.partial) || approve || matched.members || matched.commitWith)
      ? preflightConflictMarkers([matched]) : [];
    const group = matched ? serializeGroupPreview(matched) : null;
    const ineligible = Boolean(eligibility && !eligibility.ok);
    const openSubtasks =
      ineligible && eligibility.code === OPEN_SUBTASKS_ERROR_CODE ? eligibility.openSubtasks || [] : [];
    return {
      ok: true,
      mode: 'single',
      isNonGit: false,
      canCommit: Boolean(matched) && !ineligible && !errors.length,
      ...(errors.length ? { blockedMessage: formatPrecheckBlocked(errors), precheckBlocked: errors } : {}),
      reason: errors.length ? 'precheck_failed' : ineligible
        ? ELIGIBILITY_PREVIEW_REASONS[eligibility.code] || 'not_eligible'
        : matched
          ? null
          : totalFiles === 0
            ? 'clean_working_tree'
            : 'no_matched_files',
      totalDirtyFiles: totalFiles,
      ...(matched?.defer ? { defersTo: matched.defer } : {}),
      ...(matched?.commitWith
        ? { commitWith: matched.commitWith, commitWithReady: matched.openTasks.some((t) => t.tskId === matched.commitWith && t.canonicalStatus === 'ready') }
        : {}),
      group,
      files: group ? group.files : [],
      sharedOnly: group ? group.sharedOnly : false,
      message: group ? group.message : null,
      preservedFiles,
      ...(ineligible
        ? {
            ...(openSubtasks.length > 0 ? { openSubtasks } : {}),
            ...(eligibility.missing ? { missing: eligibility.missing } : {}),
            blockedMessage: eligibility.message,
          }
        : {}),
      ...(!matched && withCode
        ? { blockedMessage: tr('groupStatus.errNoMatchingGroup', { arg: [idOrCode, withCode].join(' + ') }) }
        : {}),
    };
  });
}

/** 일괄 커밋이 첫 커밋 전에 멈춘 이유(stage 'empty', 'subtasks', 'precheck'). */
function describeBatchBlock(batch) {
  if (batch.stage === 'empty') {
    return { error: batch.deferred.length ? formatDeferred(batch.deferred) : tr('groupStatus.errNoReadyAll') };
  }
  const subtasks = batch.stage === 'subtasks';
  const title = tr(subtasks ? 'groupStatus.allOpenSubtasksAbort' : 'groupStatus.precheckAbort');
  return {
    code: batch.code,
    blocked: batch.blocked,
    error: subtasks ? `${title}\n${formatBlockedBatch(batch.blocked)}` : `${title.trim()}\n${formatPrecheckBlocked(batch.blocked)}`,
  };
}

/** 단건 커밋 대상에 묶음, 승인, 유형·범위를 적용한다. 찾지 못하거나 쓸 수 없는 조합이면 error를 돌려준다. */
function resolveCommitTarget(groups, idOrCode, { withCode, approve, label, findTarget }) {
  const found = findTarget(groups, idOrCode);
  if (found.error) return { error: found.error };
  const target = withApproval(groups, found.group, { withCode, approve });
  if (!target) return { error: tr('groupStatus.errNoMatchingGroup', { arg: [idOrCode, withCode].filter(Boolean).join(' + ') }) };
  if (target.defer && (label?.type || label?.scope)) return { error: tr('groupStatus.labelNoCommit') };
  return { target: applyCommitLabel(target, label || {}) };
}

/**
 * 뷰어/MCP와 acm commit --json의 커밋 실행. 성공 시 per-task 원자적 커밋 + 자동 완료/아카이브를 수행한다.
 * 뷰어와 MCP는 ready 태스크만 찾고, CLI는 findTarget으로 일반 출력과 같은 방식으로 찾는다.
 */
function executeTaskCommit(
  rootDir,
  {
    idOrCode = null, mode = 'single', customMessage = null, lang = null, withCode = null, approve = null, label = null,
    findTarget = (groups, code) => ({ group: findReadyGroup(groups, code) }),
  } = {}
) {
  return withContext(rootDir, { lang, silent: true }, () => {
    if (withCode === 'none' && mode !== 'all') {
      const { message, ...result } = releaseJoin(idOrCode);
      return { ...result, mode: 'single', committed: [], ...(result.ok ? { message } : { error: message }) };
    }
    const { groups, isNonGit } = classifyChanges();
    if (isNonGit) {
      return { ok: false, committed: [], error: tr(checkGitMod.isGitBlocked(ROOT_DIR) ? 'cli.gitBlocked' : 'groupStatus.nonGitCommitBlocked') };
    }
    const errorText = (fallback) => out.errors.join('\n').trim() || fallback;
    const preservedFiles = groups
      .filter((g) => !isReadyTaskGroup(g))
      .flatMap((g) => (g.files || []).map((f) => f.file));
    const committed = [];

    if (mode === 'all') {
      const batch = runReadyBatch(groups);
      const deferred = batch.deferred.length ? { deferred: batch.deferred } : {};
      if (batch.stage === 'empty') return { ok: false, committed, ...deferred, ...describeBatchBlock(batch) };
      if (batch.stage === 'subtasks' || batch.stage === 'precheck') return { ok: false, committed, ...describeBatchBlock(batch) };
      if (batch.stage === 'run' || batch.stage === 'record') {
        // 앞서 성공한 커밋(SHA), 실패 작업과 원인·인덱스 상태, 미처리 작업, 재시도 범위를 함께 돌려준다.
        return {
          ok: false,
          mode: 'all',
          code: batch.code,
          committed: batch.committed,
          failed: batch.failed,
          unrecorded: batch.unrecorded,
          pending: batch.pending,
          retry: batch.retry,
          preservedFiles,
          error: formatBatchIncomplete(batch),
        };
      }
      return { ok: true, mode: 'all', committed: batch.committed, preservedFiles, ...deferred };
    }

    const { target, error: targetError } = resolveCommitTarget(groups, idOrCode, { withCode, approve, label, findTarget });
    if (!target) return { ok: false, committed, error: targetError };
    if ((target.openSubtasks || []).length > 0) {
      return {
        ok: false,
        committed,
        code: OPEN_SUBTASKS_ERROR_CODE,
        openSubtasks: target.openSubtasks,
        error: formatOpenSubtasksBlocked(target.tskId, target.openSubtasks),
      };
    }
    let usedHeader = target.message.header;
    if (customMessage !== undefined && customMessage !== null) {
      const normalized = normalizeCustomCommitMessage(customMessage);
      if (!normalized) {
        return { ok: false, committed, error: tr('viewer.commitEmptyMessage') };
      }
      usedHeader = normalized.header;
    }
    const sha = executeCommitGroup(target, { customMessage });
    if (!sha) {
      return {
        ok: false,
        committed,
        ...(target.lastError ? { code: target.lastError.code } : {}),
        ...(target.lastError && target.lastError.missing ? { missing: target.lastError.missing } : {}),
        ...(target.lastError && target.lastError.openSubtasks ? { openSubtasks: target.lastError.openSubtasks } : {}),
        ...(target.lastError && target.lastError.approval ? { approval: target.lastError.approval } : {}),
        ...(target.lastError && target.lastError.indexState ? { indexState: target.lastError.indexState } : {}),
        error: errorText(tr('viewer.commitFailed', { detail: target.title })),
      };
    }
    if (target.defer) {
      return { ok: true, mode: 'single', committed, joined: { code: target.tskId, with: target.defer }, message: tr('groupStatus.joinSaved', { code: target.tskId, target: target.defer }), preservedFiles };
    }
    committed.push({
      code: target.tskId,
      ...(target.members ? { codes: groupMembers(target).map((m) => m.tskId) } : {}),
      title: target.rawTitle || target.title,
      sha,
      header: usedHeader,
      fileCount: (target.sharedOnly ? target.sharedFiles || [] : target.files || []).length,
      ...(target.knowledgeHints ? { knowledgeHints: target.knowledgeHints } : {}),
    });
    if (target.unrecorded) {
      return {
        ok: false,
        mode: 'single',
        code: COMPLETION_FAILED_ERROR_CODE,
        committed,
        unrecorded: target.unrecorded,
        preservedFiles,
        error: formatUnrecorded(target.unrecorded),
      };
    }
    return { ok: true, mode: 'single', committed, preservedFiles };
  });
}

// Ready 비차단 경고: 파일당 Results 한도와 Git 변경에 맞는 Target 부재
const READY_RESULTS_PER_FILE_LIMIT = 5;
const READY_RESULTS_PER_FILE_WARNING_CODE = 'READY_RESULTS_PER_FILE';
const READY_TARGETS_NO_GIT_CHANGE_WARNING_CODE = 'READY_TARGETS_NO_GIT_CHANGE';
// Results 항목이 "<경로>: 설명"(경로는 백틱 허용) 형식일 때만 그 경로를 후보로 읽는다.
const RESULT_PATH_PREFIX_RE = /^\s*`?([^\s`:]+)`?\s*:(?:\s|$)/;

/**
 * Results 항목이 귀속된 파일. 맨 앞 경로가 태스크의 Targets(파일·디렉터리·glob)에 해당할 때만 귀속으로 보고,
 * 그 밖의 자유 텍스트는 어느 파일 것인지 추정하지 않는다(null).
 */
function resultAttributedFile(result, targets) {
  const match = RESULT_PATH_PREFIX_RE.exec(String(result || ''));
  if (!match) return null;
  const file = match[1].replace(/\\/g, '/').replace(/^\.\//, '');
  if (!file) return null;
  return targets.some((target) => isFileMatch(file, target)) ? file : null;
}

/**
 * Ready 태스크의 비차단 경고를 판정한다(전환은 막지 않는다).
 * - 파일 귀속이 명확한 Results가 한 파일에 READY_RESULTS_PER_FILE_LIMIT개를 넘으면 파일별로 경고한다.
 * - Targets 중 Git 변경(삭제, 이름 변경 전후 경로 포함)과 맞는 것이 하나도 없으면 경고한다. 디렉터리·glob과
 *   다른 태스크와 공유한 파일은 일치로 보고, 이미 커밋된 경로는 변경이 없으므로 일치하지 않는다. 비Git이면 생략한다.
 * @returns {Array<{ code: string, taskCode: string, message: string }>}
 */
function assessReadyWarnings(rootDir, task, { lang = null } = {}) {
  if (!task || normalizeTaskStatus(task.status) !== 'ready') return [];
  return withContext(rootDir, { lang, silent: true }, () => {
    const warnings = [];
    const targets = (Array.isArray(task.targets) ? task.targets : [])
      .map((t) => String(t || '').replace(/^`|`$/g, '').trim())
      .filter(Boolean);
    const results = (Array.isArray(task.results) ? task.results : []).map((r) => String(r || '').trim()).filter(Boolean);

    const perFile = new Map();
    for (const result of results) {
      const file = resultAttributedFile(result, targets);
      if (file) perFile.set(file, (perFile.get(file) || 0) + 1);
    }
    for (const [file, count] of perFile) {
      if (count <= READY_RESULTS_PER_FILE_LIMIT) continue;
      warnings.push({
        code: READY_RESULTS_PER_FILE_WARNING_CODE,
        taskCode: task.code,
        file,
        count,
        limit: READY_RESULTS_PER_FILE_LIMIT,
        message: tr('groupStatus.readyResultsPerFileWarning', {
          code: task.code,
          file,
          count,
          limit: READY_RESULTS_PER_FILE_LIMIT,
        }),
      });
    }

    const gitFiles = targets.length > 0 ? getGitStatus() : null;
    if (gitFiles) {
      const changedPaths = new Set();
      for (const item of gitFiles) {
        changedPaths.add(item.file);
        if (item.oldFile) changedPaths.add(item.oldFile);
      }
      const matched = targets.some((target) => Array.from(changedPaths).some((p) => isFileMatch(p, target)));
      if (!matched) {
        warnings.push({
          code: READY_TARGETS_NO_GIT_CHANGE_WARNING_CODE,
          taskCode: task.code,
          targets,
          message: tr('groupStatus.readyTargetsNoGitChangeWarning', { code: task.code, targets: targets.join(', ') }),
        });
      }
    }
    return warnings;
  });
}

/**
 * 태스크 저장 직후의 Ready 경고. ready로 전환했거나 ready 상태에서 Results·Targets를 바꿨을 때만 판정한다.
 * 경고는 보조 정보이므로 판정 중 오류는 저장 결과에 영향을 주지 않는다(빈 배열).
 * @param {{ previousStatus?: string|null, changed?: boolean, lang?: string|null }} [options]
 */
function buildReadyTaskWarnings(rootDir, task, { previousStatus = null, changed = false, lang = null } = {}) {
  if (!task || normalizeTaskStatus(task.status) !== 'ready') return [];
  if (previousStatus && normalizeTaskStatus(previousStatus) === 'ready' && !changed) return [];
  try {
    return assessReadyWarnings(rootDir, task, { lang });
  } catch (_) {
    return [];
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    if (!err || err.code !== 'STORAGE_NOT_WRITABLE') throw err;
    console.error(err.message);
    process.exit(1);
  }
}

module.exports = {
  getUnrecordedCommits,
  inferCommitScope,
  normalizeCustomCommitMessage,
  previewTaskCommit,
  executeTaskCommit,
  assessReadyWarnings,
  buildReadyTaskWarnings,
  READY_RESULTS_PER_FILE_LIMIT,
  READY_RESULTS_PER_FILE_WARNING_CODE,
  READY_TARGETS_NO_GIT_CHANGE_WARNING_CODE,
  setConflictCheckRunnerForTest,
  auditConflictMarkers: (root, args) => checkStagedConflictMarkers([], null, { root, args }),
};
