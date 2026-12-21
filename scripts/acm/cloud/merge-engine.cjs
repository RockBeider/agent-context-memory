/**
 * scripts/acm/cloud/merge-engine.cjs
 *
 * SQLite 및 Markdown 저장소 간 진행 중 태스크를 포함한 전체 메모리 스냅샷의
 * 구조적 LWW(Last-Write-Wins) 병합 및 트랜잭션 안전 적용을 담당한다.
 */

const { mergeRecordSet } = require('../storage/git-orphan-sync.cjs');
const { projectTasksToMarkdown } = require('../storage/markdown-bridge.cjs');

/**
 * Markdown 모드 레코드는 별도 ULID 대신 코드 문자열을 uid로 사용하므로,
 * SQLite <-> Markdown 교차 동기화 시 동일 code의 uid를 SQLite ULID 우선으로 정렬해 중복을 방지한다.
 */
function alignRecordsForMarkdownCrossMode(localRecords = [], remoteRecords = []) {
  const codeToCanonicalUid = new Map();

  const registerCandidates = (records) => {
    for (const rec of records) {
      if (!rec || !rec.code) continue;
      const upper = String(rec.code).trim().toUpperCase();
      if (!upper) continue;
      const uid = String(rec.uid || '').trim();
      if (!uid) continue;
      const existing = codeToCanonicalUid.get(upper);
      const uidIsCode = uid.toUpperCase() === upper;
      if (!existing || (existing.toUpperCase() === upper && !uidIsCode)) {
        codeToCanonicalUid.set(upper, uid);
      }
    }
  };

  registerCandidates(localRecords);
  registerCandidates(remoteRecords);

  const normalizeList = (records) =>
    records.map((rec) => {
      if (!rec || !rec.code) return rec;
      const upper = String(rec.code).trim().toUpperCase();
      const canonicalUid = codeToCanonicalUid.get(upper);
      let nextRec = rec;
      if (canonicalUid && rec.uid !== canonicalUid) {
        nextRec = { ...nextRec, uid: canonicalUid };
      }
      const parentLookup = nextRec.parentCode
        ? String(nextRec.parentCode).trim().toUpperCase()
        : nextRec.parentUid
          ? String(nextRec.parentUid).trim().toUpperCase()
          : '';
      if (parentLookup && codeToCanonicalUid.has(parentLookup)) {
        const canonicalParentUid = codeToCanonicalUid.get(parentLookup);
        if (nextRec.parentUid !== canonicalParentUid) {
          nextRec = { ...nextRec, parentUid: canonicalParentUid };
        }
      }
      return nextRec;
    });

  return {
    localAligned: normalizeList(localRecords),
    remoteAligned: normalizeList(remoteRecords),
  };
}

function recordContentFingerprint(kind, rec) {
  if (!rec || typeof rec !== 'object') return '';
  if (kind === 'task') {
    return JSON.stringify({
      code: String(rec.code || '').toUpperCase(),
      title: rec.title || '',
      status: rec.status || '',
      purpose: rec.purpose || '',
      results: Array.isArray(rec.results) ? rec.results : [],
      targets: Array.isArray(rec.targets) ? rec.targets : [],
      owner: rec.owner || '',
      groupName: rec.groupName || '',
      parentUid: rec.parentUid || null,
      // 수동 순서(sortOrder)도 값이 지정된 경우에만 지문에 포함해 레거시(null) 레코드의 지문을 유지한다.
      ...(Number.isInteger(rec.sortOrder) ? { sortOrder: rec.sortOrder } : {}),
      commitSha: rec.commitSha || null,
      // 푸시 상태는 값이 있을 때만 지문에 포함해 기존(레거시) 레코드의 지문을 바꾸지 않는다.
      ...(rec.pushState ? { pushState: rec.pushState } : {}),
      // 완료 유형·사유도 값이 있을 때만 포함해 레거시 완료 레코드의 지문을 유지한다.
      ...(rec.completionType ? { completionType: rec.completionType } : {}),
      ...(rec.completionReason ? { completionReason: rec.completionReason } : {}),
      deletedAt: rec.deletedAt || null,
    });
  }
  if (kind === 'pattern') {
    return JSON.stringify({
      code: String(rec.code || '').toUpperCase(),
      category: rec.category || '',
      title: rec.title || '',
      summary: rec.summary || '',
      symptom: rec.symptom || '',
      solution: rec.solution || '',
      relatedFiles: Array.isArray(rec.relatedFiles) ? rec.relatedFiles : [],
      tags: Array.isArray(rec.tags) ? rec.tags : [],
      deletedAt: rec.deletedAt || null,
    });
  }
  return JSON.stringify({
    code: String(rec.code || '').toUpperCase(),
    date: rec.date || '',
    title: rec.title || '',
    summary: rec.summary || '',
    relatedArea: rec.relatedArea || '',
    relatedTaskCode: rec.relatedTaskCode || '',
    branch: rec.branch || '',
    context: rec.context || '',
    decision: rec.decision || '',
    impact: rec.impact || '',
    status: rec.status || 'accepted',
    deletedAt: rec.deletedAt || null,
  });
}

function applyBaselineToMarkdownRecords(kind, localRecords = [], baselineRecords = [], remoteRecords = []) {
  if (!Array.isArray(baselineRecords) || baselineRecords.length === 0) {
    return localRecords;
  }
  const baseByCode = new Map();
  for (const base of baselineRecords) {
    if (base && base.code) {
      baseByCode.set(String(base.code).trim().toUpperCase(), base);
    }
  }
  const remoteByCode = new Map();
  for (const rem of remoteRecords) {
    if (rem && rem.code) {
      remoteByCode.set(String(rem.code).trim().toUpperCase(), rem);
    }
  }
  return localRecords.map((rec) => {
    if (!rec || !rec.code) return rec;
    const upper = String(rec.code).trim().toUpperCase();
    const base = baseByCode.get(upper);
    if (!base) return rec;
    if (recordContentFingerprint(kind, rec) === recordContentFingerprint(kind, base)) {
      const rem = remoteByCode.get(upper);
      if (rem && recordContentFingerprint(kind, rem) !== recordContentFingerprint(kind, base)) {
        const remMs = Date.parse(rem.updatedAt || '') || 1;
        return {
          ...rec,
          createdAt: base.createdAt || rec.createdAt,
          updatedAt: new Date(Math.max(0, remMs - 1)).toISOString(),
        };
      }
      return {
        ...rec,
        createdAt: base.createdAt || rec.createdAt,
        updatedAt: base.updatedAt || rec.updatedAt,
      };
    }
    return rec;
  });
}

/**
 * 로컬 스냅샷과 원격 스냅샷을 전체 레코드(진행 중 태스크·로컬 스코프·tombstone 포함) 기준으로 LWW 병합한다.
 */
function mergeSnapshots(localSnap = {}, remoteSnap = {}, options = {}) {
  const isMarkdownLocal =
    options.storageProvider === 'markdown' || String(localSnap.schemaVersion || '') === 'markdown';
  const isMarkdownInvolved =
    isMarkdownLocal || String(remoteSnap.schemaVersion || '') === 'markdown';

  let localTasks = Array.isArray(localSnap.tasks) ? localSnap.tasks : [];
  let remoteTasks = Array.isArray(remoteSnap.tasks) ? remoteSnap.tasks : [];
  let localPatterns = Array.isArray(localSnap.patterns) ? localSnap.patterns : [];
  let remotePatterns = Array.isArray(remoteSnap.patterns) ? remoteSnap.patterns : [];
  let localAdrs = Array.isArray(localSnap.adrs) ? localSnap.adrs : [];
  let remoteAdrs = Array.isArray(remoteSnap.adrs) ? remoteSnap.adrs : [];

  if (isMarkdownLocal && options.baselineSnapshot) {
    localTasks = applyBaselineToMarkdownRecords(
      'task',
      localTasks,
      options.baselineSnapshot.tasks,
      remoteTasks
    );
    localPatterns = applyBaselineToMarkdownRecords(
      'pattern',
      localPatterns,
      options.baselineSnapshot.patterns,
      remotePatterns
    );
    localAdrs = applyBaselineToMarkdownRecords(
      'adr',
      localAdrs,
      options.baselineSnapshot.adrs,
      remoteAdrs
    );
  }

  if (isMarkdownInvolved) {
    const alignedT = alignRecordsForMarkdownCrossMode(localTasks, remoteTasks);
    localTasks = alignedT.localAligned;
    remoteTasks = alignedT.remoteAligned;

    const alignedP = alignRecordsForMarkdownCrossMode(localPatterns, remotePatterns);
    localPatterns = alignedP.localAligned;
    remotePatterns = alignedP.remoteAligned;

    const alignedA = alignRecordsForMarkdownCrossMode(localAdrs, remoteAdrs);
    localAdrs = alignedA.localAligned;
    remoteAdrs = alignedA.remoteAligned;
  }

  const taskRes = mergeRecordSet(localTasks, remoteTasks, 'TSK');
  const patRes = mergeRecordSet(localPatterns, remotePatterns, 'P');
  const adrRes = mergeRecordSet(localAdrs, remoteAdrs, 'LOG');

  return {
    tasks: taskRes.records,
    patterns: patRes.records,
    adrs: adrRes.records,
    pulledCount: taskRes.pulledCount + patRes.pulledCount + adrRes.pulledCount,
    conflictsResolved:
      taskRes.conflictsResolved + patRes.conflictsResolved + adrRes.conflictsResolved,
  };
}

/**
 * 병합 또는 교체 스냅샷을 로컬 저장소(SqliteProvider 또는 MarkdownProvider)에 안전하게 반영한다.
 */
function applyMergedToStore(rootDir, store, snapshot, options = {}) {
  const strategy = options.strategy || 'merge';
  const lang = options.lang || 'en';
  const markdownProjection = Boolean(options.markdownProjection);
  const tasks = Array.isArray(snapshot && snapshot.tasks) ? snapshot.tasks : [];
  const patterns = Array.isArray(snapshot && snapshot.patterns) ? snapshot.patterns : [];
  const adrs = Array.isArray(snapshot && snapshot.adrs) ? snapshot.adrs : [];

  if (strategy === 'replace' || store.providerName !== 'sqlite') {
    const counts = store.importSnapshot({ tasks, patterns, adrs }, strategy, { lang });
    if (store.providerName === 'sqlite' && markdownProjection) {
      projectTasksToMarkdown(rootDir, store, { lang });
    }
    return counts;
  }

  store._runInTx(() => {
    const existingTasks = store.listTasks({
      includeDone: true,
      includeArchived: true,
      includeDeleted: true,
    });
    for (const ex of existingTasks) {
      const target = tasks.find((tItem) => tItem.uid === ex.uid);
      const colliding = tasks.find(
        (tItem) =>
          tItem.uid !== ex.uid &&
          String(tItem.code || '').toUpperCase() === String(ex.code || '').toUpperCase()
      );
      if ((target && target.code !== ex.code) || colliding) {
        store.db
          .prepare('UPDATE tasks SET code = ? WHERE uid = ?')
          .run(`__acm_tmp__${ex.uid}`, ex.uid);
      }
    }

    const existingPatterns = store.listPatterns({
      includeSuperseded: true,
      includeArchived: true,
      includeDeleted: true,
    });
    for (const ex of existingPatterns) {
      const target = patterns.find((pItem) => pItem.uid === ex.uid);
      const colliding = patterns.find(
        (pItem) =>
          pItem.uid !== ex.uid &&
          String(pItem.code || '').toUpperCase() === String(ex.code || '').toUpperCase()
      );
      if ((target && target.code !== ex.code) || colliding) {
        store.db
          .prepare('UPDATE patterns SET code = ? WHERE uid = ?')
          .run(`__acm_tmp__${ex.uid}`, ex.uid);
      }
    }

    const existingAdrs = store.listAdrs({ includeDeleted: true });
    for (const ex of existingAdrs) {
      const target = adrs.find((aItem) => aItem.uid === ex.uid);
      const colliding = adrs.find(
        (aItem) =>
          aItem.uid !== ex.uid &&
          String(aItem.code || '').toUpperCase() === String(ex.code || '').toUpperCase()
      );
      if ((target && target.code !== ex.code) || colliding) {
        store.db
          .prepare('UPDATE adrs SET code = ? WHERE uid = ?')
          .run(`__acm_tmp__${ex.uid}`, ex.uid);
      }
    }

    for (const taskItem of tasks) {
      store.upsertTask(taskItem, { skipValidation: true, skipProjection: true });
    }

    const patternUidSet = new Set(patterns.map((p) => p.uid));
    const sortedPatterns = [...patterns].sort((a, b) => {
      const va = Number(a.version) || 1;
      const vb = Number(b.version) || 1;
      if (va !== vb) return va - vb;
      return String(a.uid || '').localeCompare(String(b.uid || ''));
    });
    for (const patItem of sortedPatterns) {
      const safePattern =
        patItem.supersedesUid && !patternUidSet.has(patItem.supersedesUid)
          ? { ...patItem, supersedesUid: null }
          : patItem;
      store.upsertPattern(safePattern);
    }

    for (const adrItem of adrs) {
      store.upsertAdr(adrItem);
    }
  });

  if (markdownProjection) {
    projectTasksToMarkdown(rootDir, store, { lang });
  }

  return {
    tasks: tasks.length,
    patterns: patterns.length,
    adrs: adrs.length,
    skipped: 0,
  };
}

module.exports = {
  alignRecordsForMarkdownCrossMode,
  recordContentFingerprint,
  mergeSnapshots,
  applyMergedToStore,
};
