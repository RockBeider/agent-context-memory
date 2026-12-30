/**
 * scripts/acm/cloud/diff-engine.cjs
 *
 * Cloud push/pull 전에 로컬과 원격(오리진)의 내용을 비교하고, 사용자가 고른 쪽(local/remote)을
 * 병합 결과에 반영하는 차이 비교 엔진.
 * - 메모리 레코드(태스크·패턴·ADR): 내용 지문 기준 변경 필드, 양쪽 수정 시각, 최신 쪽 표시
 * - 공유 설정(config-shared.json): 키 단위 차이
 * - 커스텀 설정 파일(custom-config.zip): 파일 단위 차이와 줄 단위 변경 미리보기
 */

const { scrubRecords } = require('../storage/secret-scrubber.cjs');
const {
  alignRecordsForMarkdownCrossMode,
  recordContentFingerprint,
  planFieldMerge,
  usableSyncBase,
} = require('./merge-engine.cjs');
const { extractSharedConfig, isLikelyTextFile } = require('./bundle-engine.cjs');

const RECORD_KINDS = [
  { kind: 'task', key: 'tasks' },
  { kind: 'pattern', key: 'patterns' },
  { kind: 'adr', key: 'adrs' },
];

const SHARED_CONFIG_KEYS = [
  'language',
  'retention',
  'sync',
  'storage.markdownProjection',
  'online.includeCustomConfig',
  'online.autoScrub',
  'online.customConfigPaths',
  'viewer',
];

const SIDES = new Set(['local', 'remote']);
const PREFERS = new Set(['auto', 'newer', 'local', 'remote']);
const MAX_LINE_DIFF_CELLS = 4000000;
const MAX_HUNK_LINES = 40;

function toArray(value) {
  return Array.isArray(value) ? value : [];
}

function getPath(obj, dotted) {
  let cur = obj;
  for (const seg of dotted.split('.')) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = cur[seg];
  }
  return cur;
}

function setPath(obj, dotted, value) {
  const segs = dotted.split('.');
  let cur = obj;
  for (let i = 0; i < segs.length - 1; i++) {
    if (!cur[segs[i]] || typeof cur[segs[i]] !== 'object') cur[segs[i]] = {};
    cur = cur[segs[i]];
  }
  const cloned = value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value;
  cur[segs[segs.length - 1]] = cloned;
}

function stableJson(value) {
  return JSON.stringify(value === undefined ? null : value);
}

function compareTimestamp(a, b) {
  const ta = Date.parse(a || '') || 0;
  const tb = Date.parse(b || '') || 0;
  return ta - tb;
}

function recordKey(kind, rec) {
  const code = rec && rec.code ? String(rec.code).trim().toUpperCase() : '';
  return `${kind}:${code || String(rec.uid)}`;
}

function normalizePrefer(prefer) {
  const value = prefer === undefined || prefer === null || prefer === '' ? 'auto' : String(prefer).trim().toLowerCase();
  if (!PREFERS.has(value)) {
    const err = new Error(`Invalid prefer value: "${prefer}" (expected newer, local, or remote)`);
    err.code = 'INVALID_PREFER';
    throw err;
  }
  return value === 'newer' ? 'auto' : value;
}

/**
 * choices 입력(객체 또는 Map)을 검증해 { key(대문자 정규화) -> side } Map으로 만든다.
 * 키는 'task:TSK-XXXXXX' / 'TSK-XXXXXX' / uid / 'config:language' / 'file:.agents/rules/a.md' 형식을 받는다.
 */
function normalizeChoices(choices) {
  const out = new Map();
  if (!choices) return out;
  const entries = choices instanceof Map ? Array.from(choices.entries()) : Object.entries(choices);
  for (const [rawKey, rawSide] of entries) {
    const side = String(rawSide || '').trim().toLowerCase();
    if (!SIDES.has(side)) {
      const err = new Error(`Invalid choice for "${rawKey}": "${rawSide}" (expected local or remote)`);
      err.code = 'INVALID_CHOICE';
      throw err;
    }
    out.set(String(rawKey).trim(), side);
  }
  return out;
}

function lookupChoice(choiceMap, item) {
  if (!choiceMap || choiceMap.size === 0) return null;
  const candidates = [item.key];
  if (item.type === 'record') {
    if (item.code) candidates.push(item.code, String(item.code).toUpperCase());
    if (item.uid) candidates.push(item.uid);
  } else if (item.type === 'config') {
    candidates.push(item.path);
  } else if (item.type === 'file') {
    candidates.push(item.path);
  }
  for (const c of candidates) {
    if (c && choiceMap.has(c)) return choiceMap.get(c);
  }
  // 대소문자 구분 없이 레코드 키 비교
  if (item.type === 'record') {
    const upperKey = item.key.toUpperCase();
    for (const [k, v] of choiceMap) {
      if (k.toUpperCase() === upperKey || (item.code && k.toUpperCase() === String(item.code).toUpperCase())) return v;
    }
  }
  return null;
}

// ----------------------------------------------------------------------
// 레코드 비교
// ----------------------------------------------------------------------

function summarizeRecord(kind, rec) {
  return {
    key: recordKey(kind, rec),
    kind,
    uid: rec.uid,
    code: rec.code || null,
    title: rec.title || '',
    status: rec.status || null,
    updatedAt: rec.updatedAt || null,
  };
}

/**
 * 로컬/원격 스냅샷의 레코드를 uid 기준으로 비교한다. 비교는 업로드 시와 같은 조건(autoScrub이면 로컬을
 * 마스킹한 값)으로 하며, 한쪽에만 있고 그쪽에서 삭제(tombstone)된 레코드는 잡음이므로 제외한다.
 * options.syncBase가 있으면 필드별로 자동 병합되는 레코드(autoMerge)와 양쪽이 다르게 바꾼 필드(overlapFields)를 표시한다.
 */
function diffRecordSnapshots(localSnap = {}, remoteSnap = {}, options = {}) {
  const isMarkdownInvolved =
    options.storageProvider === 'markdown' ||
    String(localSnap.schemaVersion || '') === 'markdown' ||
    String(remoteSnap.schemaVersion || '') === 'markdown';

  const conflicts = [];
  const localOnly = [];
  const remoteOnly = [];
  const recordPairs = new Map();
  const syncBase = usableSyncBase(options.syncBase, isMarkdownInvolved);
  let identical = 0;

  for (const { kind, key } of RECORD_KINDS) {
    let localRecs = toArray(localSnap[key]);
    let remoteRecs = toArray(remoteSnap[key]);
    if (isMarkdownInvolved) {
      const aligned = alignRecordsForMarkdownCrossMode(localRecs, remoteRecs);
      localRecs = aligned.localAligned;
      remoteRecs = aligned.remoteAligned;
    }
    const compareLocal = options.autoScrub ? scrubRecords(localRecs).records : localRecs;

    const localMap = new Map();
    const compareMap = new Map();
    localRecs.forEach((rec, idx) => {
      if (rec && rec.uid) {
        localMap.set(rec.uid, rec);
        compareMap.set(rec.uid, compareLocal[idx]);
      }
    });
    const remoteMap = new Map();
    for (const rec of remoteRecs) {
      if (rec && rec.uid) remoteMap.set(rec.uid, rec);
    }
    const baseMap = new Map(toArray(syncBase && syncBase[key]).map((rec) => [rec.uid, rec]));

    for (const uid of new Set([...localMap.keys(), ...remoteMap.keys()])) {
      const loc = localMap.get(uid);
      const rem = remoteMap.get(uid);
      if (loc && !rem) {
        if (!loc.deletedAt) localOnly.push(summarizeRecord(kind, loc));
        continue;
      }
      if (!loc && rem) {
        if (!rem.deletedAt) remoteOnly.push(summarizeRecord(kind, rem));
        continue;
      }
      const lf = JSON.parse(recordContentFingerprint(kind, compareMap.get(uid)));
      const rf = JSON.parse(recordContentFingerprint(kind, rem));
      const fields = [];
      for (const field of new Set([...Object.keys(lf), ...Object.keys(rf)])) {
        if (stableJson(lf[field]) !== stableJson(rf[field])) {
          fields.push({ field, local: lf[field] === undefined ? null : lf[field], remote: rf[field] === undefined ? null : rf[field] });
        }
      }
      if (fields.length === 0) {
        identical += 1;
        continue;
      }
      const plan = planFieldMerge(kind, loc, rem, baseMap.get(uid), { autoScrub: options.autoScrub });
      const autoMerge = Boolean(plan && !plan.deletion);
      if (autoMerge) for (const f of fields) f.merge = plan.fieldSides[f.field] || null;
      const cmp = compareTimestamp(loc.updatedAt, rem.updatedAt);
      const item = {
        type: 'record',
        key: recordKey(kind, loc.code ? loc : rem),
        kind,
        uid,
        code: loc.code || rem.code || null,
        title: loc.title || rem.title || '',
        localUpdatedAt: loc.updatedAt || null,
        remoteUpdatedAt: rem.updatedAt || null,
        newer: cmp > 0 ? 'local' : cmp < 0 ? 'remote' : 'same',
        localDeleted: Boolean(loc.deletedAt),
        remoteDeleted: Boolean(rem.deletedAt),
        autoMerge,
        overlapFields: autoMerge ? plan.conflicts.map((conflict) => conflict.field) : [],
        fields,
      };
      conflicts.push(item);
      recordPairs.set(item.key, { kind, key, local: loc, remote: rem });
    }
  }

  const result = { conflicts, localOnly, remoteOnly, identical };
  // 원본 레코드 쌍은 결과 적용에만 쓰고 JSON 출력에는 포함하지 않는다.
  Object.defineProperty(result, '_pairs', { value: recordPairs, enumerable: false });
  return result;
}

// ----------------------------------------------------------------------
// 공유 설정 비교
// ----------------------------------------------------------------------

function diffSharedConfig(localConfig, remoteSharedConfig) {
  if (!remoteSharedConfig || typeof remoteSharedConfig !== 'object') return [];
  const localShared = extractSharedConfig(localConfig || {});
  const out = [];
  for (const path of SHARED_CONFIG_KEYS) {
    const rv = getPath(remoteSharedConfig, path);
    if (rv === undefined) continue;
    const lv = getPath(localShared, path);
    if (stableJson(lv) !== stableJson(rv)) {
      out.push({ type: 'config', key: `config:${path}`, path, local: lv === undefined ? null : lv, remote: rv });
    }
  }
  return out;
}

// ----------------------------------------------------------------------
// 커스텀 설정 파일 비교
// ----------------------------------------------------------------------

function splitLines(text) {
  const norm = text.replace(/\r\n/g, '\n');
  const lines = norm.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * LCS 기반 줄 단위 비교. 로컬에만 있는 줄은 side 'local', 원격에만 있는 줄은 side 'remote'.
 * 너무 큰 파일은 줄 비교를 생략(hunks: null)한다.
 */
function diffLines(localText, remoteText) {
  const a = splitLines(localText);
  const b = splitLines(remoteText);
  const n = a.length;
  const m = b.length;
  if ((n + 1) * (m + 1) > MAX_LINE_DIFF_CELLS) {
    return { added: null, removed: null, hunks: null, truncated: true };
  }
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const lines = [];
  let i = 0;
  let j = 0;
  let localOnlyCount = 0;
  let remoteOnlyCount = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      i += 1;
      j += 1;
    } else if (i < n && (j >= m || dp[i + 1][j] >= dp[i][j + 1])) {
      localOnlyCount += 1;
      if (lines.length < MAX_HUNK_LINES) lines.push({ side: 'local', line: i + 1, text: a[i] });
      i += 1;
    } else {
      remoteOnlyCount += 1;
      if (lines.length < MAX_HUNK_LINES) lines.push({ side: 'remote', line: j + 1, text: b[j] });
      j += 1;
    }
  }
  return {
    localOnlyLines: localOnlyCount,
    remoteOnlyLines: remoteOnlyCount,
    hunks: lines,
    truncated: localOnlyCount + remoteOnlyCount > lines.length,
  };
}

function diffCustomFiles(localEntries = new Map(), remoteEntries = new Map()) {
  const changed = [];
  const localOnly = [];
  const remoteOnly = [];
  const names = Array.from(new Set([...localEntries.keys(), ...remoteEntries.keys()])).sort();
  for (const name of names) {
    const lb = localEntries.get(name);
    const rb = remoteEntries.get(name);
    if (lb && !rb) {
      localOnly.push({ type: 'file', key: `file:${name}`, path: name, localSize: lb.length });
      continue;
    }
    if (!lb && rb) {
      remoteOnly.push({ type: 'file', key: `file:${name}`, path: name, remoteSize: rb.length, remoteOnly: true });
      continue;
    }
    if (lb.equals(rb)) continue;
    const text = isLikelyTextFile(name, lb) && isLikelyTextFile(name, rb);
    const item = {
      type: 'file',
      key: `file:${name}`,
      path: name,
      binary: !text,
      localSize: lb.length,
      remoteSize: rb.length,
    };
    if (text) {
      const ld = lb.toString('utf-8').replace(/\r\n/g, '\n');
      const rd = rb.toString('utf-8').replace(/\r\n/g, '\n');
      if (ld === rd) continue; // 줄바꿈 차이만 있으면 같은 파일로 본다.
      Object.assign(item, diffLines(ld, rd));
    }
    changed.push(item);
  }
  return { changed, localOnly, remoteOnly };
}

// ----------------------------------------------------------------------
// 종합 비교와 선택 해석
// ----------------------------------------------------------------------

/**
 * 레코드·공유 설정·커스텀 파일 차이를 한 번에 계산한다.
 * localCustomEntries / remoteCustomEntries가 null이면 커스텀 파일 비교를 생략한다.
 */
function computeCloudDiff({
  localSnap,
  remoteSnap,
  localConfig,
  remoteSharedConfig,
  localCustomEntries = null,
  remoteCustomEntries = null,
  storageProvider,
  autoScrub = true,
  syncBase = null,
}) {
  const records = diffRecordSnapshots(localSnap || {}, remoteSnap || {}, { storageProvider, autoScrub, syncBase });
  const config = diffSharedConfig(localConfig, remoteSharedConfig);
  const files =
    localCustomEntries && remoteCustomEntries
      ? diffCustomFiles(localCustomEntries, remoteCustomEntries)
      : { changed: [], localOnly: [], remoteOnly: [], skipped: true };
  const diff = { records, config, files };
  diff.summary = {
    recordConflicts: records.conflicts.length,
    recordsAutoMerge: records.conflicts.filter((item) => item.autoMerge).length,
    recordsLocalOnly: records.localOnly.length,
    recordsRemoteOnly: records.remoteOnly.length,
    recordsIdentical: records.identical,
    configChanges: config.length,
    filesChanged: files.changed.length,
    filesLocalOnly: files.localOnly.length,
    filesRemoteOnly: files.remoteOnly.length,
  };
  diff.summary.hasDifferences =
    records.conflicts.length +
      records.localOnly.length +
      records.remoteOnly.length +
      config.length +
      files.changed.length +
      files.localOnly.length +
      files.remoteOnly.length >
    0;
  return diff;
}

/**
 * 방향별 기본 쪽: push는 로컬, pull은 원격이 최신일 가능성이 높다.
 */
function directionDefaultSide(direction) {
  return direction === 'push' ? 'local' : 'remote';
}

/**
 * 사용자가 고를 수 있는 항목 목록. 레코드 충돌, 공유 설정 차이, 변경 파일, (push 시) 원격 전용 파일.
 * 한쪽에만 있는 레코드는 자동으로 합치므로 선택 대상이 아니다.
 */
function listChoiceItems(diff, direction) {
  if (!diff) return [];
  const items = [...diff.records.conflicts, ...diff.config, ...diff.files.changed];
  if (direction === 'push') items.push(...diff.files.remoteOnly);
  const def = directionDefaultSide(direction);
  return items.map((item) => ({ ...item, defaultSide: def }));
}

/**
 * 항목별 최종 쪽을 결정한다.
 * - choices에 명시된 항목은 그 값
 * - prefer local/remote면 모든 항목에 적용
 * - prefer auto(newer, 기본): 레코드는 기존 LWW(null = 병합 결과 유지), 설정·파일은 기존 방향 규칙
 *   (push=로컬, pull=원격)
 */
function resolveChoiceSides(diff, { direction, prefer, choices } = {}) {
  const preferMode = normalizePrefer(prefer);
  const choiceMap = normalizeChoices(choices);
  const sides = new Map();
  for (const item of listChoiceItems(diff, direction)) {
    const explicit = lookupChoice(choiceMap, item);
    let side = explicit;
    if (!side && preferMode !== 'auto') side = preferMode;
    if (!side) side = item.type === 'record' ? null : directionDefaultSide(direction);
    if (side) sides.set(item.key, side);
  }
  return sides;
}

/**
 * LWW 병합 결과에 레코드 선택을 반영한다. 더 오래된 쪽을 고른 경우 updatedAt을 현재 시각으로 올려
 * 다른 PC와의 다음 LWW 병합에서도 선택이 유지되도록 한다.
 */
function applyRecordChoices(merged, diff, sides, nowIso = new Date().toISOString()) {
  const pairs = diff && diff.records && diff.records._pairs;
  if (!pairs || !merged) return 0;
  let applied = 0;
  for (const item of diff.records.conflicts) {
    const side = sides.get(item.key);
    const pair = pairs.get(item.key);
    if (!side || !pair) continue;
    const chosen = side === 'local' ? pair.local : pair.remote;
    if (!chosen) continue;
    const rec = { ...chosen };
    if (side === 'remote') rec.provenance = rec.provenance || 'shared';
    if (item.newer !== side) rec.updatedAt = nowIso;
    const list = merged[pair.key];
    if (!Array.isArray(list)) continue;
    const idx = list.findIndex((r) => r && r.uid === item.uid);
    if (idx === -1) continue;
    const codeTaken = list.some(
      (r, i) => i !== idx && r && rec.code && String(r.code || '').toUpperCase() === String(rec.code).toUpperCase()
    );
    if (codeTaken) rec.code = list[idx].code;
    list[idx] = rec;
    applied += 1;
  }
  return applied;
}

/**
 * pull 결과 설정(원격 우선 병합본)에서 '로컬 유지'를 고른 키를 로컬 값으로 되돌린다.
 */
function applyConfigChoicesForPull(mergedConfig, localConfig, diff, sides) {
  if (!mergedConfig || !diff) return [];
  const localShared = extractSharedConfig(localConfig || {});
  const kept = [];
  for (const item of diff.config) {
    if (sides.get(item.key) !== 'local') continue;
    setPath(mergedConfig, item.path, getPath(localShared, item.path));
    kept.push(item.path);
  }
  return kept;
}

/**
 * push 시 '원격 채택'을 고른 설정 키를 로컬 설정에 반영한 새 설정을 반환한다(변경 없으면 null).
 */
function applyConfigChoicesForPush(localConfig, diff, sides) {
  if (!diff) return null;
  const picked = diff.config.filter((item) => sides.get(item.key) === 'remote');
  if (picked.length === 0) return null;
  const next = JSON.parse(JSON.stringify(localConfig || {}));
  for (const item of picked) setPath(next, item.path, item.remote);
  return { config: next, adopted: picked.map((item) => item.path) };
}

/**
 * 커스텀 파일 선택 해석.
 * - pull: '로컬 유지'를 고른 변경 파일은 복원하지 않는다(skipPaths).
 * - push: '원격 채택'을 고른 변경 파일은 원격 내용으로 업로드하고 로컬에도 기록(writeLocal),
 *         '원격 유지'를 고른 원격 전용 파일은 업로드 묶음에 남긴다(overrides).
 */
function planFileChoices(diff, sides, direction, remoteEntries = new Map()) {
  const skipPaths = [];
  const overrides = new Map();
  const writeLocal = [];
  if (!diff || diff.files.skipped) return { skipPaths, overrides, writeLocal };
  for (const item of diff.files.changed) {
    const side = sides.get(item.key);
    if (direction === 'pull' && side === 'local') skipPaths.push(item.path);
    if (direction === 'push' && side === 'remote' && remoteEntries.has(item.path)) {
      overrides.set(item.path, remoteEntries.get(item.path));
      writeLocal.push(item.path);
    }
  }
  if (direction === 'push') {
    for (const item of diff.files.remoteOnly) {
      if (sides.get(item.key) === 'remote' && remoteEntries.has(item.path)) {
        overrides.set(item.path, remoteEntries.get(item.path));
      }
    }
  }
  return { skipPaths, overrides, writeLocal };
}

module.exports = {
  SHARED_CONFIG_KEYS,
  normalizePrefer,
  normalizeChoices,
  diffRecordSnapshots,
  diffSharedConfig,
  diffCustomFiles,
  diffLines,
  computeCloudDiff,
  directionDefaultSide,
  listChoiceItems,
  resolveChoiceSides,
  applyRecordChoices,
  applyConfigChoicesForPull,
  applyConfigChoicesForPush,
  planFileChoices,
};
