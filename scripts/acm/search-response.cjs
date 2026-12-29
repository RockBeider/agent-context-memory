/**
 * scripts/acm/search-response.cjs
 *
 * acm_search(MCP)와 acm search(CLI)의 응답을 만드는 공용 모듈.
 * 저장소의 search()와 searchAcrossScopes()는 record를 담은 결과를 그대로 돌려주고(뷰어·지식 추천이 사용),
 * 요약과 토큰 예산은 실제로 내보낼 문자열을 기준으로 여기서만 적용한다.
 */

const { t, DEFAULT_LANGUAGE } = require('./i18n.cjs');

const SEARCH_DETAILS = ['summary', 'full'];
const CHARS_PER_TOKEN = 2.5;
const SUMMARY_MAX_CHARS = 200;
const MATCH_MAX_CHARS = 120;
const MATCH_LEAD_CHARS = 40;

// 요약에 검색어가 보이지 않을 때 일치한 부분을 찾을 필드(앞에 있는 필드를 먼저 쓴다).
const MATCH_FIELDS = {
  task: ['purpose', 'results', 'targets', 'groupName', 'owner'],
  pattern: ['summary', 'symptom', 'solution', 'relatedFiles', 'tags', 'category'],
  adr: ['summary', 'context', 'decision', 'impact', 'relatedArea', 'relatedTaskCode', 'branch'],
};

function estimateTokens(text) {
  return Math.ceil(String(text).length / CHARS_PER_TOKEN);
}

function normalizeSearchDetail(raw, fallback, lang = DEFAULT_LANGUAGE) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const detail = String(raw).trim().toLowerCase();
  if (!SEARCH_DETAILS.includes(detail)) {
    throw new Error(t('dbCli.invalidSearchDetail', { detail: raw }, lang));
  }
  return detail;
}

function oneLine(value) {
  return [].concat(value || []).join(' / ').replace(/\s+/g, ' ').trim();
}

function truncate(text, maxChars) {
  if (text.length <= maxChars) return text;
  // 이모지 같은 문자가 반쪽만 남지 않게 한다.
  return `${text.slice(0, maxChars - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

function findMatch(kind, record, words) {
  for (const field of MATCH_FIELDS[kind] || []) {
    const text = oneLine(record[field]);
    const lower = text.toLowerCase();
    const positions = words.map((word) => lower.indexOf(word)).filter((at) => at >= 0);
    if (positions.length === 0) continue;
    const from = Math.max(0, Math.min(...positions) - MATCH_LEAD_CHARS);
    const excerpt = truncate(text.slice(from).replace(/^[\uDC00-\uDFFF]/, ''), MATCH_MAX_CHARS);
    return `${field}: ${from > 0 ? '…' : ''}${excerpt}`;
  }
  return null;
}

/** 검색 결과 한 건을 요약한다. 검색어가 코드·제목·요약에 없으면 일치한 부분을 match로 붙인다. */
function summarizeSearchHit(hit, query) {
  const record = hit.record || {};
  const item = { kind: hit.kind, code: hit.code, title: hit.title };
  if (hit.kind === 'task') item.status = record.status;
  item.updatedAt = String(record.updatedAt || '').slice(0, 10);
  item.summary = truncate(
    oneLine(hit.kind === 'task' ? record.purpose : record.summary),
    SUMMARY_MAX_CHARS
  );
  if (hit.source) {
    item.source = hit.source;
    item.projectId = hit.projectId;
    item.projectName = hit.projectName;
  }

  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const visible = `${item.code} ${item.title} ${item.summary}`.toLowerCase();
  if (!words.some((word) => visible.includes(word))) {
    const match = findMatch(hit.kind, record, words);
    if (match) item.match = match;
  }
  return item;
}

/**
 * 순위대로 담되 render(담은 항목, 제외 건수)의 결과가 예산을 넘으면 그 항목만 건너뛴다.
 * 항목이 하나도 없는 응답보다 작은 예산은 지킬 수 없으므로 이때는 제외 건수만 남는다.
 */
function packWithinBudget(items, tokenBudget, render) {
  const budget = Math.max(0, Number(tokenBudget) || 0);
  if (budget === 0) return { items, omitted: 0 };
  let packed = [];
  for (const item of items) {
    const next = [...packed, item];
    if (estimateTokens(render(next, items.length - next.length)) <= budget) packed = next;
  }
  return { items: packed, omitted: items.length - packed.length };
}

/** base에 count·omittedByBudget·results를 더한 JSON 응답을 만든다. 예산은 응답 전체에 적용한다. */
function buildSearchResponse(base, hits, { query, detail, tokenBudget = 0 }) {
  const items = detail === 'full' ? hits : hits.map((hit) => summarizeSearchHit(hit, query));
  const build = (results, omitted) => ({
    ...base,
    count: results.length,
    ...(omitted > 0 ? { omittedByBudget: omitted } : {}),
    results,
  });
  // MCP와 CLI 모두 들여쓴 JSON을 보내고, CLI는 끝에 줄바꿈이 하나 더 붙는다.
  const packed = packWithinBudget(
    items,
    tokenBudget,
    (results, omitted) => `${JSON.stringify(build(results, omitted), null, 2)}\n`
  );
  return build(packed.items, packed.omitted);
}

module.exports = {
  estimateTokens,
  normalizeSearchDetail,
  packWithinBudget,
  buildSearchResponse,
};
