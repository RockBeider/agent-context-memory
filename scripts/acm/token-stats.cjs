/**
 * scripts/acm/token-stats.cjs
 *
 * Claude Code 세션 기록(~/.claude/projects/<인코딩된 cwd>/*.jsonl)의 API usage로 ACM 토큰 오버헤드를 측정한다.
 *
 * 측정 모델:
 * - 호출 i의 컨텍스트 크기 C_i = input + cache_creation + cache_read (assistant 레코드는 블록마다 나뉘므로 message.id로 중복 제거)
 * - 증가분 D_i = max(0, C_i - C_{i-1})를 직전 호출 이후 쌓인 세그먼트(응답 블록, 도구 결과, 사용자 입력, 렌더링된 attachment)의 문자 비율로 배분
 * - 배분 토큰의 비용 = 토큰 x (캐시쓰기 가중치 + 캐시읽기 가중치 x 다음 컴팩션 전까지 재읽기 횟수)
 * - ACM 도구 호출을 생성한 출력 토큰은 해당 호출의 블록 문자 비율로 나눠 출력 가중치를 적용
 * - 첫 호출과 컴팩션 직후 호출은 기반 컨텍스트로 보고, 그 안의 ACM 세그먼트(포인터·MCP 지시문 등)만 세션 토큰/문자 비율로 환산해 추정
 * - 분모는 세션 전체 실측 가중 비용 Σ(입력·캐시쓰기·캐시읽기·출력 x 가중치)
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_WEIGHTS = Object.freeze({ input: 1, cacheWrite: 2, cacheRead: 0.1, output: 5 });
const ACM_CATEGORIES = Object.freeze(['instructions', 'governance', 'task_cli', 'commit', 'cli_other', 'mcp']);
const LENGTH_BUCKETS = Object.freeze([
  { key: '1-10', min: 1, max: 10 },
  { key: '11-50', min: 11, max: 50 },
  { key: '51-100', min: 51, max: 100 },
  { key: '101+', min: 101, max: Infinity },
]);
// 직전 호출 대비 컨텍스트가 이 비율 미만으로 줄면 표식이 없어도 컴팩션 경계로 본다.
const COMPACTION_DROP_RATIO = 0.5;
// 세션 안에서 토큰/문자 비율을 구할 수 없을 때 쓰는 기본값
const FALLBACK_TOKENS_PER_CHAR = 0.3;
const ACM_MCP_PREFIX = 'mcp__agent-context-memory__';
const GOVERNANCE_FILE_LOWER = 'acm_governance.md';
// 하위 명령 뒤의 단어를 동작으로 보는 명령 (예: acm task update)
const ACTION_SUBCOMMANDS = new Set(['task', 'pattern', 'adr', 'cloud', 'mirror', 'config', 'id']);

const GOVERNANCE_SHELL_READ_RE = /\b(?:cat|head|tail|sed|less|more|type|Get-Content|gc)\b[^|;&\n]*?(\S*ACM_GOVERNANCE\.md)/i;
const ACM_INVOCATION_PATTERNS = [
  // acm <sub> [action] : 명령 시작 위치(줄 시작, ; & | ( 뒤)에서만 인정
  /(?:^|[;&|(\n])\s*acm(?:\.cmd)?\s+([a-z][\w-]*)(?:[ \t]+([a-z][\w-]*))?/gi,
  // node <경로>/agent-context-memory.js|acm-db-cli.cjs <sub> [action] (따옴표 경로는 __ACM_BIN__으로 치환된 상태)
  /\bnode\s+(?:__ACM_BIN__|[^\s"']*(?:agent-context-memory\.js|acm-db-cli\.cjs))\s+([a-z][\w-]*)(?:[ \t]+([a-z][\w-]*))?/gi,
  // npx [-y] agent-context-memory[@ver] <sub> [action]
  /\bnpx\s+(?:(?:-y|--yes)\s+)?agent-context-memory(?:@[\w.-]+)?\s+([a-z][\w-]*)(?:[ \t]+([a-z][\w-]*))?/gi,
];
const HEREDOC_RE = /<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\r?\n|$)/g;
const HEREDOC_UNCLOSED_RE = /<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n[\s\S]*$/;
const PS_HERE_STRING_RE = /@(['"])\r?\n[\s\S]*?\r?\n\1@/g;
const QUOTED_RE = /"(?:[^"\\\n]|\\.)*"|'[^'\n]*'/g;
const INSTRUCTION_BLOCK_START_RE =
  /^# (?:Agent Context Memory \(ACM\) (?:Pointer|열람 규칙)|Context Memory & Execution Guardrails \(STRICT\))[^\n]*$/gm;
const INSTRUCTION_BLOCK_END_RE = /^(?:---\s*$|# |Contents of )/m;
const MCP_INSTRUCTION_START_RE = /^## agent-context-memory[ \t]*$/gm;
const MCP_INSTRUCTION_END_RE = /\n(?:## |<\/system-reminder>)/;

function createError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// ---------------------------------------------------------------------------
// 세션 기록 위치
// ---------------------------------------------------------------------------

/** Claude Code가 프로젝트 디렉터리 이름을 만드는 방식: 영숫자 외 문자를 '-'로 치환 */
function encodeProjectDirName(cwd) {
  return String(cwd || '').replace(/[^a-zA-Z0-9]/g, '-');
}

function resolveClaudeProjectsDir(env = process.env) {
  const base = env && env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(os.homedir(), '.claude');
  return path.join(base, 'projects');
}

function resolveSessionsDir(cwd, options = {}) {
  if (options.sessionsDir) return path.resolve(String(options.sessionsDir));
  const projectsDir = options.projectsDir ? path.resolve(options.projectsDir) : resolveClaudeProjectsDir(options.env);
  const encoded = encodeProjectDirName(path.resolve(cwd || process.cwd()));
  const exact = path.join(projectsDir, encoded);
  if (fs.existsSync(exact)) return exact;
  try {
    // Windows 드라이브 문자(D:/d:)처럼 대소문자만 다른 경우를 허용
    const lower = encoded.toLowerCase();
    const hit = fs.readdirSync(projectsDir).find((name) => name.toLowerCase() === lower);
    if (hit) return path.join(projectsDir, hit);
  } catch (_) {
    // projects 디렉터리가 없으면 exact 경로를 그대로 돌려준다.
  }
  return exact;
}

/** 메인 세션 기록만 대상으로 한다(subagents/ 하위 기록은 제외). */
function discoverSessionFiles(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.jsonl'))
    .map((entry) => path.join(dir, entry.name))
    .sort();
}

function readJsonlRecords(filePath) {
  const raw = fs.readFileSync(filePath, 'utf-8');
  const records = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch (_) {
      // 기록 중인 마지막 줄 등 손상된 줄은 건너뛴다.
    }
  }
  return records;
}

// ---------------------------------------------------------------------------
// 분류
// ---------------------------------------------------------------------------

function contentToText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (!part) return '';
      if (typeof part === 'string') return part;
      if (part.type === 'text') return String(part.text || '');
      if (part.type === 'tool_result') return contentToText(part.content);
      return '';
    })
    .join('\n');
}

function categoryForSubcommand(sub) {
  if (sub === 'commit') return 'commit';
  if (sub === 'task') return 'task_cli';
  return 'cli_other';
}

const CATEGORY_PRIORITY = { governance: 4, commit: 3, task_cli: 2, cli_other: 1 };

/**
 * 실행되지 않는 텍스트(heredoc·here-string 본문, 따옴표 문자열)를 걷어낸다.
 * 따옴표 안의 ACM 실행 경로와 거버넌스 파일 경로만 표식으로 남긴다.
 */
function stripNonExecutedText(command) {
  return String(command || '')
    .replace(HEREDOC_RE, (_m, _q, _tag, rest) => `<<HEREDOC${rest}`)
    .replace(HEREDOC_UNCLOSED_RE, (_m, _q, _tag, rest) => `<<HEREDOC${rest}`)
    .replace(PS_HERE_STRING_RE, '@HERESTRING@')
    .replace(QUOTED_RE, (quoted) => {
      const inner = quoted.slice(1, -1);
      if (/(?:agent-context-memory\.js|acm-db-cli\.cjs)$/i.test(inner)) return '__ACM_BIN__';
      if (/ACM_GOVERNANCE\.md$/i.test(inner) && !/[\s|;&]/.test(inner)) return inner;
      return '""';
    });
}

function isGovernancePath(target) {
  const normalized = String(target || '').replace(/\\/g, '/').toLowerCase();
  // 설치 워크스페이스의 .agents/acm/ACM_GOVERNANCE.md만 대상 (acm-template/ 등 원본 사본 제외)
  return normalized.endsWith(`.agents/acm/${GOVERNANCE_FILE_LOWER}`) && !normalized.includes('acm-template/');
}

/** 셸 명령에서 ACM 호출을 찾아 가장 우선순위가 높은 것 하나로 분류한다. */
function classifyShellCommand(command) {
  const text = stripNonExecutedText(command);
  if (!text) return null;
  const governanceRead = GOVERNANCE_SHELL_READ_RE.exec(text);
  if (governanceRead && isGovernancePath(governanceRead[1])) {
    return { category: 'governance', key: 'ACM_GOVERNANCE.md read' };
  }
  let best = null;
  for (const pattern of ACM_INVOCATION_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const sub = String(match[1] || '').toLowerCase();
      if (!sub) continue;
      const action = ACTION_SUBCOMMANDS.has(sub) && match[2] ? String(match[2]).toLowerCase() : '';
      const category = categoryForSubcommand(sub);
      const candidate = {
        category,
        key: action ? `acm ${sub} ${action}` : `acm ${sub}`,
        index: match.index,
      };
      if (
        !best ||
        CATEGORY_PRIORITY[candidate.category] > CATEGORY_PRIORITY[best.category] ||
        (CATEGORY_PRIORITY[candidate.category] === CATEGORY_PRIORITY[best.category] && candidate.index < best.index)
      ) {
        best = candidate;
      }
    }
  }
  return best ? { category: best.category, key: best.key } : null;
}

/** tool_use 블록을 ACM 범주로 분류한다. ACM과 무관하면 null. */
function classifyToolUse(name, input) {
  const toolName = String(name || '');
  const args = input && typeof input === 'object' ? input : {};
  if (toolName.startsWith(ACM_MCP_PREFIX)) {
    return { category: 'mcp', key: toolName.slice(ACM_MCP_PREFIX.length) };
  }
  if (toolName === 'ToolSearch') {
    const query = String(args.query || '');
    return /agent-context-memory|\bacm_/i.test(query) ? { category: 'mcp', key: 'ToolSearch (acm)' } : null;
  }
  if (toolName === 'Read') {
    return isGovernancePath(args.file_path || args.path)
      ? { category: 'governance', key: 'ACM_GOVERNANCE.md read' }
      : null;
  }
  if (typeof args.command === 'string') {
    return classifyShellCommand(args.command);
  }
  return null;
}

function sumRanges(text, startRe, endRe) {
  let total = 0;
  let cursor = 0;
  startRe.lastIndex = 0;
  let match;
  while ((match = startRe.exec(text)) !== null) {
    if (match.index < cursor) continue;
    const bodyStart = match.index + match[0].length;
    const rest = text.slice(bodyStart);
    const end = rest.search(endRe);
    const blockEnd = end === -1 ? text.length : bodyStart + end;
    total += blockEnd - match.index;
    cursor = blockEnd;
    startRe.lastIndex = Math.max(startRe.lastIndex, blockEnd);
  }
  return total;
}

/** 지시문 attachment 본문에서 ACM 포인터(또는 구버전 거버넌스 블록) 문자 수 */
function measureInstructionAcmChars(text) {
  return sumRanges(String(text || ''), INSTRUCTION_BLOCK_START_RE, INSTRUCTION_BLOCK_END_RE);
}

/** MCP 지시문 attachment 본문에서 agent-context-memory 서버 지시문 문자 수 */
function measureMcpInstructionChars(text) {
  return sumRanges(String(text || ''), MCP_INSTRUCTION_START_RE, MCP_INSTRUCTION_END_RE);
}

// ---------------------------------------------------------------------------
// 세그먼트
// ---------------------------------------------------------------------------

function segment(chars, category = null, key = null, extra = {}) {
  return { chars: Math.max(0, chars), category, key, ...extra };
}

function blockSegment(block, toolMeta) {
  if (!block || typeof block !== 'object') return segment(0);
  switch (block.type) {
    case 'text':
      return segment(String(block.text || '').length);
    case 'thinking':
      return segment(String(block.thinking || '').length);
    case 'redacted_thinking':
      return segment(0);
    case 'tool_use': {
      const cls = classifyToolUse(block.name, block.input);
      if (cls && block.id) toolMeta.set(block.id, cls);
      const chars = String(block.name || '').length + JSON.stringify(block.input || {}).length;
      return cls ? segment(chars, cls.category, cls.key, { invocation: true }) : segment(chars);
    }
    default:
      return segment(JSON.stringify(block).length);
  }
}

function userSegments(message, toolMeta) {
  const content = message && message.content;
  if (typeof content === 'string') return [segment(content.length)];
  if (!Array.isArray(content)) return [];
  const out = [];
  for (const part of content) {
    if (!part) continue;
    if (typeof part === 'string') {
      out.push(segment(part.length));
    } else if (part.type === 'tool_result') {
      const cls = toolMeta.get(part.tool_use_id);
      const chars = contentToText(part.content).length;
      out.push(cls ? segment(chars, cls.category, cls.key) : segment(chars));
    } else if (part.type === 'text') {
      out.push(segment(String(part.text || '').length));
    }
  }
  return out;
}

function attachmentSegments(record) {
  const rendered = record.rendered;
  if (!Array.isArray(rendered)) return [];
  const text = rendered.map((item) => contentToText(item && item.content)).join('\n');
  if (!text) return [];
  const attachment = record.attachment || {};
  const fileName = String(attachment.filename || '').replace(/\\/g, '/');
  if (fileName && isGovernancePath(fileName)) {
    return [segment(text.length, 'governance', 'ACM_GOVERNANCE.md read', { injection: true })];
  }
  let acmChars = 0;
  let key = null;
  if (attachment.type === 'instructions') {
    acmChars = measureInstructionAcmChars(text);
    key = 'entry pointer (AGENTS.md etc.)';
  } else if (attachment.type === 'mcp_instructions_delta') {
    acmChars = measureMcpInstructionChars(text);
    key = 'MCP server instructions';
  }
  if (acmChars <= 0) return [segment(text.length)];
  return [
    segment(acmChars, 'instructions', key, { injection: true }),
    segment(text.length - acmChars),
  ];
}

// ---------------------------------------------------------------------------
// 분석
// ---------------------------------------------------------------------------

function emptyCategoryTotals() {
  const out = {};
  for (const cat of ACM_CATEGORIES) out[cat] = { count: 0, tokens: 0, cost: 0 };
  return out;
}

function addCommand(commands, seg, tokens, cost, counted) {
  const key = seg.key || seg.category;
  if (!commands[key]) commands[key] = { category: seg.category, count: 0, tokens: 0, cost: 0 };
  commands[key].tokens += tokens;
  commands[key].cost += cost;
  if (counted) commands[key].count += 1;
}

function normalizeWeights(weights) {
  return { ...DEFAULT_WEIGHTS, ...(weights || {}) };
}

/**
 * 한 세션의 jsonl 레코드 배열을 분석한다.
 * @returns {object} 세션 단위 결과(호출이 없으면 calls=0)
 */
function analyzeSessionRecords(records, options = {}) {
  const weights = normalizeWeights(options.weights);
  const calls = [];
  const callById = new Map();
  const toolMeta = new Map();
  let pending = [];
  let pendingCompaction = false;
  let sessionId = options.sessionId || null;
  let startedAt = null;
  let endedAt = null;

  for (const rec of Array.isArray(records) ? records : []) {
    if (!rec || typeof rec !== 'object') continue;
    if (!sessionId && rec.sessionId) sessionId = String(rec.sessionId);
    if (rec.timestamp) {
      const ts = Date.parse(rec.timestamp);
      if (Number.isFinite(ts)) {
        if (startedAt === null || ts < startedAt) startedAt = ts;
        if (endedAt === null || ts > endedAt) endedAt = ts;
      }
    }
    if (rec.isSidechain) continue;

    if (rec.type === 'system' && rec.subtype === 'compact_boundary') {
      pendingCompaction = true;
      pending = [];
      continue;
    }

    if (rec.type === 'assistant') {
      const msg = rec.message || {};
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      const usage = msg.usage;
      if (!usage || msg.model === '<synthetic>') {
        for (const block of blocks) pending.push(blockSegment(block, toolMeta));
        continue;
      }
      const id = msg.id || rec.requestId || rec.uuid || `call-${calls.length}`;
      const u = {
        input: num(usage.input_tokens),
        cacheWrite: num(usage.cache_creation_input_tokens),
        cacheRead: num(usage.cache_read_input_tokens),
        output: num(usage.output_tokens),
      };
      let call = callById.get(id);
      if (!call) {
        call = {
          index: calls.length,
          usage: u,
          segments: pending,
          outputBlocks: [],
          compactBefore: pendingCompaction,
        };
        pending = [];
        pendingCompaction = false;
        calls.push(call);
        callById.set(id, call);
      } else {
        // 같은 호출의 후속 블록 레코드: 스트리밍 중 기록된 usage는 최댓값을 쓴다.
        for (const k of Object.keys(u)) call.usage[k] = Math.max(call.usage[k], u[k]);
      }
      for (const block of blocks) {
        const seg = blockSegment(block, toolMeta);
        call.outputBlocks.push(seg);
        pending.push(seg);
      }
      continue;
    }

    if (rec.type === 'user') {
      if (rec.isCompactSummary) pendingCompaction = true;
      pending.push(...userSegments(rec.message, toolMeta));
      continue;
    }

    if (rec.type === 'attachment') {
      pending.push(...attachmentSegments(rec));
    }
  }

  // 기반(첫 호출·컴팩션 직후) 판정과 증가분
  let prevCtx = 0;
  let compactions = 0;
  for (const call of calls) {
    call.context = call.usage.input + call.usage.cacheWrite + call.usage.cacheRead;
    const dropped = prevCtx > 0 && call.context < prevCtx * COMPACTION_DROP_RATIO;
    call.base = call.index === 0 || call.compactBefore || dropped;
    if (call.index > 0 && call.base) compactions += 1;
    call.delta = call.base ? 0 : Math.max(0, call.context - prevCtx);
    prevCtx = call.context;
  }
  // 재읽기 횟수: 같은 구간(다음 기반 호출 전)에서 뒤따르는 호출 수
  let following = 0;
  for (let i = calls.length - 1; i >= 0; i--) {
    calls[i].reads = following;
    following = calls[i].base ? 0 : following + 1;
  }

  // 세션 토큰/문자 비율 (기반 추정용)
  let deltaTokens = 0;
  let deltaChars = 0;
  for (const call of calls) {
    if (call.base || call.delta <= 0) continue;
    const chars = call.segments.reduce((acc, seg) => acc + seg.chars, 0);
    if (chars <= 0) continue;
    deltaTokens += call.delta;
    deltaChars += chars;
  }
  const tokensPerChar =
    deltaChars > 0 ? deltaTokens / deltaChars : options.fallbackTokensPerChar || FALLBACK_TOKENS_PER_CHAR;

  const usageTotals = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  const categories = emptyCategoryTotals();
  const commands = {};
  let weightedCost = 0;

  for (const call of calls) {
    const u = call.usage;
    usageTotals.input += u.input;
    usageTotals.cacheWrite += u.cacheWrite;
    usageTotals.cacheRead += u.cacheRead;
    usageTotals.output += u.output;
    weightedCost +=
      weights.input * u.input + weights.cacheWrite * u.cacheWrite + weights.cacheRead * u.cacheRead + weights.output * u.output;

    // 컨텍스트 비용
    const lifetime = weights.cacheWrite + weights.cacheRead * call.reads;
    const segChars = call.segments.reduce((acc, seg) => acc + seg.chars, 0);
    for (const seg of call.segments) {
      if (!seg.category || seg.chars <= 0) continue;
      const tokens = call.base ? seg.chars * tokensPerChar : segChars > 0 ? (call.delta * seg.chars) / segChars : 0;
      const cost = tokens * lifetime;
      const counted = Boolean(seg.injection);
      categories[seg.category].tokens += tokens;
      categories[seg.category].cost += cost;
      if (counted) categories[seg.category].count += 1;
      addCommand(commands, seg, tokens, cost, counted);
    }

    // 출력 비용
    const outChars = call.outputBlocks.reduce((acc, seg) => acc + seg.chars, 0);
    for (const seg of call.outputBlocks) {
      if (!seg.category) continue;
      const tokens = outChars > 0 ? (u.output * seg.chars) / outChars : 0;
      const cost = tokens * weights.output;
      categories[seg.category].tokens += tokens;
      categories[seg.category].cost += cost;
      if (seg.invocation) categories[seg.category].count += 1;
      addCommand(commands, seg, tokens, cost, Boolean(seg.invocation));
    }
  }

  const acmCost = ACM_CATEGORIES.reduce((acc, cat) => acc + categories[cat].cost, 0);
  return {
    sessionId,
    file: options.file || null,
    startedAt: startedAt === null ? null : new Date(startedAt).toISOString(),
    endedAt: endedAt === null ? null : new Date(endedAt).toISOString(),
    calls: calls.length,
    compactions,
    tokensPerChar,
    usage: usageTotals,
    weightedCost,
    acmCost,
    acmRatio: weightedCost > 0 ? acmCost / weightedCost : 0,
    categories,
    commands,
  };
}

function analyzeSessionFile(filePath, options = {}) {
  const sessionId = path.basename(filePath).replace(/\.jsonl$/i, '');
  return analyzeSessionRecords(readJsonlRecords(filePath), { ...options, file: filePath, sessionId });
}

// ---------------------------------------------------------------------------
// 집계
// ---------------------------------------------------------------------------

function aggregateSessions(sessions, options = {}) {
  const list = Array.isArray(sessions) ? sessions : [];
  const categories = emptyCategoryTotals();
  const commands = {};
  let calls = 0;
  let weightedCost = 0;
  for (const s of list) {
    calls += s.calls;
    weightedCost += s.weightedCost;
    for (const cat of ACM_CATEGORIES) {
      categories[cat].count += s.categories[cat].count;
      categories[cat].tokens += s.categories[cat].tokens;
      categories[cat].cost += s.categories[cat].cost;
    }
    for (const [key, cmd] of Object.entries(s.commands)) {
      if (!commands[key]) commands[key] = { category: cmd.category, count: 0, tokens: 0, cost: 0 };
      commands[key].count += cmd.count;
      commands[key].tokens += cmd.tokens;
      commands[key].cost += cmd.cost;
    }
  }
  const ratio = (cost) => (weightedCost > 0 ? cost / weightedCost : 0);
  for (const cat of ACM_CATEGORIES) categories[cat].ratio = ratio(categories[cat].cost);
  const acmCost = ACM_CATEGORIES.reduce((acc, cat) => acc + categories[cat].cost, 0);
  const commandList = Object.entries(commands)
    .map(([key, cmd]) => ({ key, ...cmd, ratio: ratio(cmd.cost) }))
    .sort((a, b) => b.cost - a.cost || a.key.localeCompare(b.key));
  const top = Number.isInteger(options.top) && options.top > 0 ? options.top : null;

  const buckets = LENGTH_BUCKETS.map((bucket) => {
    const members = list.filter((s) => s.calls >= bucket.min && s.calls <= bucket.max);
    const bucketCost = members.reduce((acc, s) => acc + s.weightedCost, 0);
    const bucketAcm = members.reduce((acc, s) => acc + s.acmCost, 0);
    const ratios = members.map((s) => s.acmRatio);
    return {
      key: bucket.key,
      sessions: members.length,
      calls: members.reduce((acc, s) => acc + s.calls, 0),
      weightedCost: bucketCost,
      acmCost: bucketAcm,
      acmRatio: bucketCost > 0 ? bucketAcm / bucketCost : 0,
      minRatio: ratios.length ? Math.min(...ratios) : 0,
      maxRatio: ratios.length ? Math.max(...ratios) : 0,
    };
  });

  return {
    sessions: list.length,
    calls,
    weightedCost,
    acmCost,
    acmRatio: ratio(acmCost),
    categories,
    commands: top ? commandList.slice(0, top) : commandList,
    buckets,
  };
}

// ---------------------------------------------------------------------------
// 옵션 해석과 실행
// ---------------------------------------------------------------------------

function parseWeights(value) {
  if (value === undefined || value === null || value === true || value === '') return { ...DEFAULT_WEIGHTS };
  const parts = String(value)
    .split(',')
    .map((s) => s.trim());
  const nums = parts.map((s) => Number(s));
  if (parts.length !== 4 || nums.some((n) => !Number.isFinite(n) || n < 0) || parts.some((s) => s === '')) {
    throw createError('INVALID_WEIGHTS', String(value));
  }
  return { input: nums[0], cacheWrite: nums[1], cacheRead: nums[2], output: nums[3] };
}

/** YYYY-MM-DD는 로컬 날짜로 해석하고, until에서는 그날 끝까지 포함한다. */
function parseDateBound(value, isUntil = false) {
  if (value === undefined || value === null || value === '') return null;
  if (value === true) throw createError('INVALID_DATE', '');
  const text = String(value).trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  let ms;
  if (dateOnly) {
    const d = new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]) + (isUntil ? 1 : 0));
    ms = d.getTime() - (isUntil ? 1 : 0);
  } else {
    ms = Date.parse(text);
  }
  if (!Number.isFinite(ms)) throw createError('INVALID_DATE', text);
  return ms;
}

function parsePositiveInt(value, flag) {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).trim();
  if (!/^\d+$/.test(text) || Number(text) < 1) {
    const err = createError('INVALID_INT', text);
    err.flag = flag;
    throw err;
  }
  return Number(text);
}

function resolveSessionFiles(dir, sessionArg) {
  if (!sessionArg || sessionArg === true) return discoverSessionFiles(dir);
  const text = String(sessionArg);
  if (fs.existsSync(text) && fs.statSync(text).isFile()) return [path.resolve(text)];
  const files = discoverSessionFiles(dir);
  const exact = files.filter((f) => path.basename(f).replace(/\.jsonl$/i, '') === text);
  if (exact.length) return exact;
  return files.filter((f) => path.basename(f).startsWith(text));
}

/**
 * acm stats --tokens 본체.
 * @param {object} options { cwd, sessionsDir, projectsDir, env, session, last, since, until, top, weights }
 */
function runTokenStats(options = {}) {
  const weights = options.weights && typeof options.weights === 'object' ? normalizeWeights(options.weights) : parseWeights(options.weights);
  const since = parseDateBound(options.since, false);
  const until = parseDateBound(options.until, true);
  const last = parsePositiveInt(options.last, '--last');
  const top = parsePositiveInt(options.top, '--top') || 10;
  const sessionsDir = resolveSessionsDir(options.cwd || process.cwd(), options);
  const singleFile =
    options.session && options.session !== true && fs.existsSync(String(options.session));
  if (!singleFile && !fs.existsSync(sessionsDir)) {
    const err = createError('SESSIONS_DIR_NOT_FOUND', sessionsDir);
    err.dir = sessionsDir;
    throw err;
  }

  let sessions = resolveSessionFiles(sessionsDir, options.session)
    .map((file) => analyzeSessionFile(file, { weights }))
    .filter((s) => s.calls > 0)
    .filter((s) => {
      const ts = s.startedAt ? Date.parse(s.startedAt) : null;
      if (since !== null && (ts === null || ts < since)) return false;
      if (until !== null && (ts === null || ts > until)) return false;
      return true;
    })
    .sort((a, b) => String(a.startedAt || '').localeCompare(String(b.startedAt || '')));
  if (last) sessions = sessions.slice(-last);

  return {
    ok: true,
    sessionsDir,
    weights,
    filters: {
      session: options.session && options.session !== true ? String(options.session) : null,
      since: since === null ? null : new Date(since).toISOString(),
      until: until === null ? null : new Date(until).toISOString(),
      last,
      top,
    },
    summary: aggregateSessions(sessions, { top }),
    sessions,
  };
}

// ---------------------------------------------------------------------------
// 텍스트 리포트
// ---------------------------------------------------------------------------

const CATEGORY_LABEL_KEYS = {
  instructions: 'dbCli.tokenStatsCatInstructions',
  governance: 'dbCli.tokenStatsCatGovernance',
  task_cli: 'dbCli.tokenStatsCatTaskCli',
  commit: 'dbCli.tokenStatsCatCommit',
  cli_other: 'dbCli.tokenStatsCatCliOther',
  mcp: 'dbCli.tokenStatsCatMcp',
};

function formatPercent(ratio) {
  return `${(ratio * 100).toFixed(2)}%`;
}

function formatInt(value) {
  return Math.round(value).toLocaleString('en-US');
}

function displayWidth(text) {
  let width = 0;
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    width += code >= 0x1100 && (code <= 0x115f || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xff00 && code <= 0xff60)) ? 2 : 1;
  }
  return width;
}

function pad(text, width) {
  const str = String(text);
  return str + ' '.repeat(Math.max(0, width - displayWidth(str)));
}

function formatLocalTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

function buildTokenReportLines(report, tr, options = {}) {
  const maxSessionRows = Number.isInteger(options.maxSessionRows) ? options.maxSessionRows : 20;
  const summary = report.summary;
  if (!summary.sessions) {
    return [tr('dbCli.tokenStatsEmpty', { dir: report.sessionsDir })];
  }
  const w = report.weights;
  const lines = [
    tr('dbCli.tokenStatsHeader', {
      sessions: summary.sessions,
      calls: formatInt(summary.calls),
      cost: formatInt(summary.weightedCost),
      wi: w.input,
      wcw: w.cacheWrite,
      wcr: w.cacheRead,
      wo: w.output,
    }),
    tr('dbCli.tokenStatsDir', { dir: report.sessionsDir }),
  ];
  const filterParts = [];
  const f = report.filters || {};
  if (f.session) filterParts.push(`--session=${f.session}`);
  if (f.since) filterParts.push(`--since=${formatLocalTime(f.since)}`);
  if (f.until) filterParts.push(`--until=${formatLocalTime(f.until)}`);
  if (f.last) filterParts.push(`--last=${f.last}`);
  if (filterParts.length) lines.push(tr('dbCli.tokenStatsFilter', { filter: filterParts.join(' ') }));
  lines.push(tr('dbCli.tokenStatsAcmTotal', { ratio: formatPercent(summary.acmRatio), cost: formatInt(summary.acmCost) }));

  lines.push(tr('dbCli.tokenStatsCategoryHeader'));
  const labels = ACM_CATEGORIES.map((cat) => tr(CATEGORY_LABEL_KEYS[cat]));
  const labelWidth = Math.max(...labels.map(displayWidth)) + 2;
  ACM_CATEGORIES.forEach((cat, i) => {
    const c = summary.categories[cat];
    lines.push(
      tr('dbCli.tokenStatsCategoryRow', {
        label: pad(labels[i], labelWidth),
        ratio: pad(formatPercent(c.ratio), 8),
        count: formatInt(c.count),
        tokens: formatInt(c.tokens),
      })
    );
  });

  if (summary.commands.length) {
    lines.push(tr('dbCli.tokenStatsCommandHeader', { top: summary.commands.length }));
    const keyWidth = Math.max(...summary.commands.map((c) => displayWidth(c.key))) + 2;
    for (const cmd of summary.commands) {
      lines.push(
        tr('dbCli.tokenStatsCommandRow', {
          key: pad(cmd.key, keyWidth),
          category: pad(cmd.category, 14),
          ratio: pad(formatPercent(cmd.ratio), 8),
          count: formatInt(cmd.count),
          tokens: formatInt(cmd.tokens),
        })
      );
    }
  }

  lines.push(tr('dbCli.tokenStatsBucketHeader'));
  for (const bucket of summary.buckets) {
    if (!bucket.sessions) continue;
    lines.push(
      tr('dbCli.tokenStatsBucketRow', {
        bucket: pad(bucket.key, 7),
        sessions: bucket.sessions,
        ratio: formatPercent(bucket.acmRatio),
        min: formatPercent(bucket.minRatio),
        max: formatPercent(bucket.maxRatio),
      })
    );
  }

  lines.push(tr('dbCli.tokenStatsSessionHeader'));
  const rows = report.sessions.slice(-maxSessionRows);
  if (report.sessions.length > rows.length) {
    lines.push(tr('dbCli.tokenStatsSessionTruncated', { shown: rows.length, total: report.sessions.length }));
  }
  for (const s of rows) {
    lines.push(
      tr('dbCli.tokenStatsSessionRow', {
        started: formatLocalTime(s.startedAt),
        id: String(s.sessionId || '').slice(0, 8),
        calls: pad(s.calls, 4),
        compactions: s.compactions,
        ratio: formatPercent(s.acmRatio),
      })
    );
  }
  lines.push(tr('dbCli.tokenStatsNote'));
  return lines;
}

module.exports = {
  DEFAULT_WEIGHTS,
  ACM_CATEGORIES,
  LENGTH_BUCKETS,
  COMPACTION_DROP_RATIO,
  encodeProjectDirName,
  resolveClaudeProjectsDir,
  resolveSessionsDir,
  discoverSessionFiles,
  readJsonlRecords,
  stripNonExecutedText,
  classifyShellCommand,
  classifyToolUse,
  measureInstructionAcmChars,
  measureMcpInstructionChars,
  analyzeSessionRecords,
  analyzeSessionFile,
  aggregateSessions,
  parseWeights,
  parseDateBound,
  runTokenStats,
  buildTokenReportLines,
};
