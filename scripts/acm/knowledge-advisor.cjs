/**
 * scripts/acm/knowledge-advisor.cjs
 *
 * L2 지식(패턴 P-*, ADR LOG-*) 생성·재사용을 유도하는 규칙 기반 판정기.
 * - assessTask: 태스크 Title/Purpose/Results/Targets로 패턴·ADR 후보 여부와 근거를 판정한다.
 * - findRelatedKnowledge: 착수 시 태스크 제목 키워드로 관련 패턴·ADR을 찾는다.
 * - summarizeKnowledgeHealth: 마지막 L2 기록 이후 완료 태스크 수로 축적 정체를 진단한다.
 * 판정은 후보 제시까지만 하며, 최종 판단과 기록(사용자 승인 후)은 에이전트가 수행한다.
 */

'use strict';

// 마지막 패턴·ADR 기록 이후 완료 태스크가 이 수 이상이면 stats가 L2 정체를 경고한다.
const KNOWLEDGE_STALE_TASK_THRESHOLD = 20;
// 회고 후보를 찾을 최근 완료 태스크 수와 표시할 후보 수.
const KNOWLEDGE_RECENT_TASK_LIMIT = 30;
const KNOWLEDGE_CANDIDATE_LIMIT = 5;
// 후보 판정 점수 하한.
const CANDIDATE_SCORE = 3;

const term = (label, re) => ({ label, re });

// 패턴: 수정 유형(약한 신호)
const FIX_TERMS = [
  term('fix', /\bfix(?:e[sd]|ing)?\b|\bhotfix\b|\bbugfix\b/i),
  term('bug', /\bbugs?\b/i),
  term('crash', /\bcrash(?:es|ed|ing)?\b/i),
  term('error', /\berrors?\b/i),
  term('broken', /\bbroken\b/i),
  term('failure', /\bfail(?:s|ed|ure|ures|ing)?\b/i),
  term('버그', /버그/),
  term('오류', /오류/),
  term('에러', /에러/),
  term('결함', /결함/),
  term('장애', /장애/),
  term('크래시', /크래시/),
  term('실패', /실패/),
];

// 패턴: 근본 원인·재발 문제(강한 신호)
const ROOT_CAUSE_TERMS = [
  term('root cause', /\broot[\s-]?causes?\b/i),
  term('regression', /\bregressions?\b/i),
  term('recurring', /\brecurr(?:ing|ence|ent|s|ed)?\b/i),
  term('workaround', /\bwork[\s-]?arounds?\b/i),
  term('race condition', /\brace[\s-]conditions?\b/i),
  term('deadlock', /\bdeadlocks?\b/i),
  term('hang', /\bhang(?:s|ing)?\b/i),
  term('freeze', /\bfr(?:eez(?:e|es|ing)|oze)\b/i),
  term('timeout', /\btime[\s-]?outs?\b|\btimed[\s-]out\b/i),
  term('encoding', /\bencodings?\b|\bmojibake\b/i),
  term('leak', /\bleak(?:s|ed|ing)?\b/i),
  term('flaky', /\bflak(?:y|iness)\b/i),
  term('intermittent', /\bintermittent(?:ly)?\b/i),
  term('원인', /원인/),
  term('회귀', /회귀/),
  term('재발', /재발/),
  term('우회', /우회/),
  term('경합', /경합|경쟁\s*상태/),
  term('교착', /교착/),
  term('멈춤', /멈춤|멈추|먹통|무한\s*대기/),
  term('타임아웃', /타임아웃|시간\s*초과/),
  term('인코딩', /인코딩|글자\s*깨짐|한글\s*깨짐/),
  term('누수', /누수/),
  term('간헐', /간헐/),
];

// 패턴: 재사용 해법(강한 신호)
const REUSE_TERMS = [
  term('reusable', /\breus(?:able|e|ed|ing)\b/i),
  term('generalize', /\bgenerali[sz](?:e|ed|es|ing|ation)\b/i),
  term('pitfall', /\bpitfalls?\b|\bgotchas?\b/i),
  term('재사용', /재사용/),
  term('공통화', /공통화|범용화|일반화/),
  term('함정', /함정|주의\s*사항/),
];

// ADR: 설정·아키텍처·저장소 구조·인터페이스 결정
const STRUCTURE_TERMS = [
  term('architecture', /\barchitect(?:ure|ures|ural)\b/i),
  term('schema', /\bschemas?\b/i),
  term('migration', /\bmigrat(?:e|es|ed|ion|ions|ing)\b/i),
  term('storage', /\bstorage\s+(?:layer|format|structure|model|backend|engine|provider)s?\b/i),
  term('data model', /\bdata\s+models?\b/i),
  term('directory layout', /\b(?:directory|folder|repo(?:sitory)?)\s+(?:structure|layout)\b/i),
  term('breaking change', /\bbreaking\s+changes?\b/i),
  term('compatibility', /\bbackwards?[\s-]compat(?:ible|ibility)?\b/i),
  term('deprecation', /\bdeprecat(?:e|es|ed|ion|ing)\b/i),
  term('dependency', /\bdependenc(?:y|ies)\b/i),
  term('protocol', /\bprotocols?\b/i),
  term('public interface', /\bpublic\s+(?:api|apis|interface|interfaces)\b/i),
  term('config system', /\bconfig(?:uration)?\s+(?:system|format|schema|layout|structure)\b/i),
  term('redesign', /\b(?:redesign(?:s|ed)?|overhaul(?:s|ed)?|restructur(?:e|es|ed|ing))\b/i),
  term('아키텍처', /아키텍처/),
  term('스키마', /스키마/),
  term('마이그레이션', /마이그레이션/),
  term('저장소 구조', /저장소\s*(?:구조|방식|형식)|저장\s*(?:구조|방식|형식)/),
  term('디렉터리 구조', /(?:디렉터리|디렉토리|폴더|파일)\s*(?:구조|배치)/),
  term('데이터 모델', /데이터\s*모델/),
  term('호환성', /하위\s*호환|호환성/),
  term('폐기', /폐기|폐지|지원\s*중단/),
  term('의존성', /의존성/),
  term('프로토콜', /프로토콜/),
  term('공용 인터페이스', /(?:공용|공개)\s*(?:인터페이스|API)/i),
  term('설정 체계', /설정\s*(?:체계|구조|방식|형식)/),
  term('구조 변경', /구조\s*(?:변경|개편|전환|재편)/),
  term('개편', /개편|재설계|재구성/),
];

// ADR: 설정·의존성·구조 파일 경로
const CONFIG_PATH_RULES = [
  /(?:^|\/)package\.json$/i,
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Pipfile\.lock|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/i,
  /(?:^|\/)(?:requirements[^/]*\.txt|pyproject\.toml|setup\.cfg|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|Gemfile|composer\.json)$/i,
  /(?:^|\/)tsconfig[^/]*\.json$/i,
  /(?:^|\/)[^/]+\.config\.[cm]?[jt]s$/i,
  /(?:^|\/)(?:Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|compose\.ya?ml)$/i,
  /(?:^|\/)\.github\/workflows\//i,
  /(?:^|\/)migrations?\//i,
  /(?:^|\/)[^/]*schema[^/]*$/i,
  /(?:^|\/)\.env\.example$/i,
  /(?:^|\/)\.agents\/acm\/config\.json$/i,
  /(?:^|\/)(?:AGENTS|CLAUDE|GEMINI)\.md$/i,
  /(?:^|\/)ACM_GOVERNANCE\.md$/i,
  /(?:^|\/)\.clinerules(?:\/|$)/i,
];

// 릴리스·버전 상향 태스크는 다른 태스크의 변경을 요약하므로 후보에서 제외한다(제목 기준).
const RELEASE_TITLE_RE = /\brelease\b(?!-)|\bversion\s+bump\b|\bbump\s+(?:the\s+)?versions?\b|릴리스|릴리즈|버전\s*(?:일괄\s*)?상향|(?:^|[^\w.])v\d+\.\d+\.\d+\b/i;

const BREADTH_TOP_DIRS = 3;
const BREADTH_TARGETS = 10;

// 관련 지식 검색 시 제외하는 일반어.
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'for', 'in', 'on', 'at', 'by', 'with', 'from', 'into', 'via',
  'is', 'are', 'be', 'as', 'it', 'its', 'this', 'that', 'not', 'no', 'all', 'new', 'per',
  'add', 'adds', 'added', 'update', 'updates', 'updated', 'fix', 'fixes', 'fixed', 'support', 'improve',
  'improvement', 'improvements', 'implement', 'refactor', 'change', 'changes', 'remove', 'phase', 'step',
  'task', 'tasks', 'acm', 'feat', 'chore', 'docs', 'test', 'tests',
  '및', '또는', '등', '개선', '추가', '수정', '기능', '지원', '작업', '처리', '적용', '변경', '구현', '정리',
  '관련', '위한', '기반', '통해', '대한', '경우', '이후', '이전', '신규', '삭제', '제거', '보완', '반영',
  '단계', '태스크', '항목',
]);

const MAX_KEYWORDS = 8;

function normalizeTargetPath(raw) {
  return String(raw || '')
    .trim()
    .replace(/^[`'"]+|[`'"]+$/g, '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '');
}

function matchTerms(text, defs) {
  const found = [];
  for (const def of defs) {
    if (def.re.test(text) && !found.includes(def.label)) found.push(def.label);
  }
  return found;
}

function taskText(task) {
  const t = task || {};
  const results = Array.isArray(t.results) ? t.results : [];
  return [t.title || '', t.purpose || '', ...results].join('\n');
}

function taskTargets(task) {
  const targets = task && Array.isArray(task.targets) ? task.targets : [];
  return targets.map(normalizeTargetPath).filter(Boolean);
}

function codeEquals(a, b) {
  return String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();
}

/**
 * 태스크 코드와 이미 연결된 패턴·ADR이 있는지 확인한다.
 * 패턴은 tags에 태스크 코드가, ADR은 relatedTaskCode에 태스크 코드가 있으면 연결된 것으로 본다.
 */
function findLinkedKnowledge(code, { patterns = [], adrs = [] } = {}) {
  if (!code) return { pattern: null, adr: null };
  const pattern =
    (patterns || []).find(
      (p) => p && !p.deletedAt && Array.isArray(p.tags) && p.tags.some((tag) => codeEquals(tag, code))
    ) || null;
  const adr = (adrs || []).find((a) => a && !a.deletedAt && codeEquals(a.relatedTaskCode, code)) || null;
  return {
    pattern: pattern ? pattern.code : null,
    adr: adr ? adr.code : null,
  };
}

/**
 * 태스크가 패턴(P-*) 또는 ADR(LOG-*) 기록 후보인지 규칙 기반으로 판정한다.
 *
 * @param {object} task Title/Purpose/Results/Targets를 가진 태스크
 * @param {{ patterns?: object[], adrs?: object[] }} [knowledge] 이미 기록된 L2 (연결 여부 판정용)
 * @returns {{ code: string, pattern: object, adr: object }}
 */
function assessTask(task, knowledge = {}) {
  const code = (task && task.code) || '';
  const text = taskText(task);
  const targets = taskTargets(task);
  const linked = findLinkedKnowledge(code, knowledge);
  const release = RELEASE_TITLE_RE.test((task && task.title) || '');

  // 패턴: 근본 원인(+2, 2개 이상이면 +4), 수정 유형(+1), 재사용(+3)
  const fix = matchTerms(text, FIX_TERMS);
  const rootCause = matchTerms(text, ROOT_CAUSE_TERMS);
  const reuse = matchTerms(text, REUSE_TERMS);
  const patternScore =
    Math.min(rootCause.length, 2) * 2 + (fix.length > 0 ? 1 : 0) + (reuse.length > 0 ? 3 : 0);
  const patternReasons = [];
  if (rootCause.length > 0) patternReasons.push({ kind: 'rootCause', terms: rootCause });
  if (fix.length > 0) patternReasons.push({ kind: 'fix', terms: fix });
  if (reuse.length > 0) patternReasons.push({ kind: 'reuse', terms: reuse });

  // ADR: 구조 어휘(+2, 2개 이상이면 +4), 설정·구조 경로(+1), 광범위 변경(+1)
  // 경로·광범위 신호만으로는 후보가 되지 않는다(예: 버전 상향으로 package.json만 바뀐 경우).
  const structure = matchTerms(text, STRUCTURE_TERMS);
  const configPaths = targets.filter((p) => CONFIG_PATH_RULES.some((re) => re.test(p)));
  const topDirs = new Set(targets.map((p) => (p.includes('/') ? p.split('/')[0] : '.')));
  const broad = topDirs.size >= BREADTH_TOP_DIRS || targets.length >= BREADTH_TARGETS;
  const adrScore =
    Math.min(structure.length, 2) * 2 + (configPaths.length > 0 ? 1 : 0) + (broad ? 1 : 0);
  const adrReasons = [];
  if (structure.length > 0) adrReasons.push({ kind: 'structure', terms: structure });
  if (configPaths.length > 0) adrReasons.push({ kind: 'configPath', terms: configPaths.slice(0, 3) });
  if (broad) {
    adrReasons.push({ kind: 'breadth', terms: [], dirs: topDirs.size, files: targets.length });
  }

  return {
    code,
    title: (task && task.title) || '',
    release,
    pattern: {
      candidate: patternScore >= CANDIDATE_SCORE && !linked.pattern && !release,
      score: patternScore,
      linked: linked.pattern,
      reasons: patternReasons,
    },
    adr: {
      candidate: adrScore >= CANDIDATE_SCORE && !linked.adr && !release,
      score: adrScore,
      linked: linked.adr,
      reasons: adrReasons,
    },
  };
}

function hasCandidate(assessment) {
  return Boolean(assessment && (assessment.pattern.candidate || assessment.adr.candidate));
}

/**
 * 태스크 제목에서 관련 지식 검색용 키워드를 뽑는다(불용어·1글자·숫자·태스크 코드 제외).
 */
function extractKeywords(text) {
  const tokens = String(text || '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .map((tok) => tok.trim())
    .filter(Boolean);
  const keywords = [];
  for (const tok of tokens) {
    if (tok.length < 2) continue;
    if (/^\d+$/.test(tok)) continue;
    if (/^(?:tsk|p|log)$/.test(tok)) continue;
    if (STOPWORDS.has(tok)) continue;
    if (!keywords.includes(tok)) keywords.push(tok);
    if (keywords.length >= MAX_KEYWORDS) break;
  }
  return keywords;
}

function knowledgeRecordText(kind, record) {
  const r = record || {};
  const parts = [r.code, r.title, r.summary];
  if (kind === 'pattern') {
    parts.push(r.category, r.symptom, r.solution);
    if (Array.isArray(r.tags)) parts.push(...r.tags);
    if (Array.isArray(r.relatedFiles)) parts.push(...r.relatedFiles);
  } else {
    parts.push(r.relatedArea, r.context, r.decision, r.impact);
  }
  return parts.filter(Boolean).join('\n').toLowerCase();
}

// 영문·숫자 키워드는 단어 단위(복수형 s 허용)로, 한글 등은 조사가 붙을 수 있어 부분 문자열로 비교한다.
function keywordMatcher(keyword) {
  if (/^[a-z0-9_]+$/.test(keyword)) {
    const re = new RegExp('(?:^|[^a-z0-9_])' + keyword + '(?:e?s)?(?![a-z0-9_])');
    return (hay) => re.test(hay);
  }
  return (hay) => hay.includes(keyword);
}

/**
 * 착수 시점의 관련 지식을 찾는다: 제목 키워드로 패턴·ADR을 검색하고,
 * 키워드가 2개 이상(키워드가 1개면 1개) 겹치는 기록만 관련도 순으로 반환한다.
 *
 * @returns {Array<{ kind: 'pattern'|'adr', code: string, title: string, hits: number }>}
 */
function findRelatedKnowledge(store, task, { limit = 3 } = {}) {
  if (!store || typeof store.search !== 'function' || !task) return [];
  const keywords = extractKeywords(task.title || '');
  if (keywords.length === 0) return [];
  const minHits = Math.min(2, keywords.length);
  const matchers = keywords.map(keywordMatcher);
  const query = keywords.join(' ');
  const found = [];
  for (const kind of ['pattern', 'adr']) {
    let rows = [];
    try {
      rows = store.search(query, { kind, limit: 10 }) || [];
    } catch (_) {
      rows = [];
    }
    rows.forEach((row, rank) => {
      if (!row || !row.code || found.some((f) => f.code === row.code)) return;
      const record = row.record || row;
      if (record.deletedAt || record.archivedAt) return;
      const hay = knowledgeRecordText(kind, record);
      const hits = matchers.filter((match) => match(hay)).length;
      if (hits >= minHits) found.push({ kind, code: row.code, title: row.title || record.title || '', hits, rank });
    });
  }
  found.sort((a, b) => b.hits - a.hits || a.rank - b.rank);
  return found.slice(0, Math.max(1, limit)).map(({ kind, code, title, hits }) => ({ kind, code, title, hits }));
}

function listKnowledge(store) {
  let patterns = [];
  let adrs = [];
  try {
    patterns = store.listPatterns({ includeSuperseded: true, includeArchived: true }) || [];
  } catch (_) {
    patterns = [];
  }
  try {
    adrs = store.listAdrs() || [];
  } catch (_) {
    adrs = [];
  }
  return { patterns, adrs };
}

/**
 * 태스크 상태 전환 시 보여줄 지식 힌트를 만든다.
 * - in_progress로 전환: 관련 패턴·ADR (related)
 * - ready로 전환: 패턴·ADR 기록 후보 (candidates)
 * 보여줄 것이 없으면 null을 반환한다.
 */
function buildTransitionHints(store, task, previousStatus = null) {
  if (!store || !task || task.status === previousStatus) return null;
  try {
    if (task.status === 'in_progress') {
      const related = findRelatedKnowledge(store, task);
      return related.length > 0 ? { related } : null;
    }
    if (task.status === 'ready') {
      const assessment = assessTask(task, listKnowledge(store));
      return hasCandidate(assessment) ? { candidates: assessment } : null;
    }
  } catch (_) {
    return null;
  }
  return null;
}

/**
 * 커밋 직전 태스크의 기록 후보를 판정한다(후보가 없으면 null).
 */
function assessTaskInStore(store, idOrCode) {
  if (!store || !idOrCode) return null;
  try {
    const task = store.getTask(idOrCode);
    if (!task || task.deletedAt) return null;
    const assessment = assessTask(task, listKnowledge(store));
    return hasCandidate(assessment) ? assessment : null;
  } catch (_) {
    return null;
  }
}

function toTime(value) {
  if (!value) return 0;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : 0;
}

/**
 * L2 지식 축적 상태를 진단한다: 마지막 패턴·ADR 기록 이후 완료 태스크 수가 임계값 이상이면 stale,
 * 최근 완료 태스크 중 기록 후보(연결된 기록이 없는 것)를 함께 반환한다.
 */
function summarizeKnowledgeHealth(
  store,
  {
    threshold = KNOWLEDGE_STALE_TASK_THRESHOLD,
    recentLimit = KNOWLEDGE_RECENT_TASK_LIMIT,
    candidateLimit = KNOWLEDGE_CANDIDATE_LIMIT,
  } = {}
) {
  const knowledge = listKnowledge(store);
  const activePatterns = knowledge.patterns.filter((p) => p && !p.deletedAt);
  const activeAdrs = knowledge.adrs.filter((a) => a && !a.deletedAt);
  const lastPatternAt = activePatterns.reduce((max, p) => Math.max(max, toTime(p.createdAt)), 0);
  const lastAdrAt = activeAdrs.reduce((max, a) => Math.max(max, toTime(a.createdAt) || toTime(a.date)), 0);
  const lastKnowledgeAt = Math.max(lastPatternAt, lastAdrAt);

  let tasks = [];
  try {
    tasks = store.listTasks({ includeDone: true }) || [];
  } catch (_) {
    tasks = [];
  }
  const doneTasks = tasks
    .filter((t) => t && !t.deletedAt && t.status === 'done')
    .map((t) => ({ task: t, at: toTime(t.completedAt) || toTime(t.updatedAt) }))
    .sort((a, b) => b.at - a.at);
  const doneSinceLastKnowledge = doneTasks.filter((d) => d.at > lastKnowledgeAt).length;

  const candidates = [];
  for (const { task, at } of doneTasks.slice(0, Math.max(0, recentLimit))) {
    const assessment = assessTask(task, knowledge);
    if (!hasCandidate(assessment)) continue;
    candidates.push({
      code: task.code,
      title: task.title,
      completedAt: at ? new Date(at).toISOString() : null,
      pattern: assessment.pattern.candidate,
      adr: assessment.adr.candidate,
      score: Math.max(
        assessment.pattern.candidate ? assessment.pattern.score : 0,
        assessment.adr.candidate ? assessment.adr.score : 0
      ),
    });
  }
  candidates.sort((a, b) => b.score - a.score);

  const iso = (t) => (t ? new Date(t).toISOString() : null);
  return {
    patterns: activePatterns.length,
    adrs: activeAdrs.length,
    lastPatternAt: iso(lastPatternAt),
    lastAdrAt: iso(lastAdrAt),
    doneTasks: doneTasks.length,
    doneSinceLastKnowledge,
    threshold,
    stale: doneSinceLastKnowledge >= threshold,
    recentChecked: Math.min(doneTasks.length, Math.max(0, recentLimit)),
    candidates: candidates.slice(0, Math.max(0, candidateLimit)),
  };
}

// ---------------------------------------------------------------------------
// 출력 포맷(tr: i18n 번역기)
// ---------------------------------------------------------------------------

function formatReason(reason, tr) {
  if (reason.kind === 'breadth') {
    return tr('knowledge.reasonBreadth', { dirs: reason.dirs, files: reason.files });
  }
  const key = {
    rootCause: 'knowledge.reasonRootCause',
    fix: 'knowledge.reasonFix',
    reuse: 'knowledge.reasonReuse',
    structure: 'knowledge.reasonStructure',
    configPath: 'knowledge.reasonConfigPath',
  }[reason.kind];
  return tr(key, { terms: reason.terms.join(', ') });
}

/**
 * in_progress 전환 시 관련 지식 힌트 줄.
 */
function formatRelatedLines(related, tr) {
  if (!Array.isArray(related) || related.length === 0) return [];
  const items = related.map((r) => `${r.code}: ${r.title}`).join(' | ');
  return [tr('knowledge.relatedHeader', { items }), tr('knowledge.relatedHint')];
}

/**
 * ready 전환·커밋 후 기록 후보 힌트 줄.
 */
function formatCandidateLines(assessment, tr) {
  if (!hasCandidate(assessment)) return [];
  const lines = [];
  for (const kind of ['pattern', 'adr']) {
    const entry = assessment[kind];
    if (!entry.candidate) continue;
    lines.push(
      tr(kind === 'pattern' ? 'knowledge.candidatePattern' : 'knowledge.candidateAdr', {
        code: assessment.code,
        reasons: entry.reasons.map((r) => formatReason(r, tr)).join(', '),
      })
    );
  }
  lines.push(tr('knowledge.candidateHint', { code: assessment.code }));
  return lines;
}

function formatDay(iso) {
  return iso ? String(iso).slice(0, 10) : '-';
}

/**
 * stats의 L2 지식 진단 줄(stale일 때만 경고와 회고 후보를 보여준다).
 */
function formatHealthLines(health, tr) {
  if (!health) return [];
  const lines = [
    tr('knowledge.healthLine', {
      patterns: health.patterns,
      adrs: health.adrs,
      lastPattern: formatDay(health.lastPatternAt),
      lastAdr: formatDay(health.lastAdrAt),
      since: health.doneSinceLastKnowledge,
    }),
  ];
  if (!health.stale) return lines;
  lines.push(tr('knowledge.staleWarning', { since: health.doneSinceLastKnowledge, threshold: health.threshold }));
  if (health.candidates.length === 0) {
    lines.push(tr('knowledge.staleNoCandidates', { recent: health.recentChecked }));
    return lines;
  }
  lines.push(tr('knowledge.staleCandidatesHeader', { recent: health.recentChecked, count: health.candidates.length }));
  for (const c of health.candidates) {
    const kinds = [c.pattern ? 'P' : null, c.adr ? 'LOG' : null].filter(Boolean).join('/');
    lines.push(tr('knowledge.staleCandidateItem', { code: c.code, kinds, title: c.title }));
  }
  lines.push(tr('knowledge.staleCandidatesHint'));
  return lines;
}

/**
 * MCP·JSON 응답용 힌트 객체 정리(내부 점수 제외).
 */
function serializeHints(hints) {
  if (!hints) return null;
  if (hints.related) return { related: hints.related };
  if (hints.candidates) {
    const a = hints.candidates;
    const pick = (entry) => ({ candidate: entry.candidate, reasons: entry.reasons });
    return { candidates: { code: a.code, pattern: pick(a.pattern), adr: pick(a.adr) } };
  }
  return null;
}

module.exports = {
  KNOWLEDGE_STALE_TASK_THRESHOLD,
  KNOWLEDGE_RECENT_TASK_LIMIT,
  KNOWLEDGE_CANDIDATE_LIMIT,
  assessTask,
  hasCandidate,
  extractKeywords,
  findRelatedKnowledge,
  buildTransitionHints,
  assessTaskInStore,
  summarizeKnowledgeHealth,
  formatCandidateLines,
  formatRelatedLines,
  formatHealthLines,
  serializeHints,
};
