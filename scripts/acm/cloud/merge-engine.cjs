/**
 * scripts/acm/cloud/merge-engine.cjs
 *
 * SQLite 및 Markdown 저장소 간 진행 중 태스크를 포함한 전체 메모리 스냅샷의
 * 구조적 LWW(Last-Write-Wins) 병합 및 트랜잭션 안전 적용을 담당한다.
 */

const { mergeRecordSet, preferPushedTaskState } = require('../storage/git-orphan-sync.cjs');
const { scrubRecord } = require('../storage/secret-scrubber.cjs');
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

const CODE_PREFIXES = { task: 'TSK', pattern: 'P', adr: 'LOG' };
// 따로 합치면 서로 맞지 않는 값이 되는 필드 묶음. 첫 항목이 보고에 쓰는 대표 필드다.
const FIELD_GROUPS = {
  task: [
    {
      fields: [
        'status', 'commitSha', 'pushState', 'pushedAt', 'completionType', 'completionReason', 'completedAt', 'archivedAt',
      ],
    },
    // parentCode는 부모 코드가 바뀌면 따라 바뀌는 표시용 값이므로 비교하지 않는다.
    { fields: ['parentUid', 'parentCode'], compare: ['parentUid'] },
    // 임대는 자동으로 만료되는 실행 정보이므로 양쪽이 달라도 충돌로 보고하지 않는다.
    { fields: ['leaseOwner', 'leaseExpiresAt'], silent: true },
  ],
  pattern: [{ fields: ['version', 'supersedesUid'] }],
  adr: [],
};
// 사용자가 고친 내용이 아닌 관리용 필드는 병합하지 않고 LWW 승자의 값을 쓴다.
const WINNER_FIELDS = new Set(['uid', 'createdAt', 'updatedAt', 'deletedAt', 'provenance', 'accessCount', 'lastAccessedAt']);
// 양쪽이 같은 일을 각자 처리한 시각의 차이는 내용 충돌이 아니다.
const EVENT_TIME_FIELDS = new Set(['pushedAt', 'completedAt', 'archivedAt']);

function fieldKey(value) {
  if (value === undefined || value === null || value === '') return 'null';
  if (Array.isArray(value) && value.length === 0) return 'null';
  return JSON.stringify(value);
}

function sameField(a, b, field) {
  return fieldKey(a[field]) === fieldKey(b[field]);
}

function timeOf(rec) {
  return Date.parse((rec && rec.updatedAt) || '') || 0;
}

/**
 * 마지막으로 확인한 원격 내용(base)을 기준으로 한 레코드의 필드별 병합 결과를 계산한다.
 * 양쪽 모두 base 이후에 수정된 경우에만 계획을 반환하고, 그 외에는 null(기존 LWW)을 반환한다.
 * - record: LWW 승자와 내용이 다를 때만 채운다(null이면 LWW 결과를 그대로 쓴다)
 * - conflicts: 양쪽이 다르게 바꾼 필드와 버려진 값(autoScrub이면 마스킹한 값)
 * - fieldSides: 필드별로 쓰는 쪽(local | remote | conflict)
 */
function planFieldMerge(kind, localRec, remoteRec, base, { autoScrub = false } = {}) {
  if (!localRec || !remoteRec || !base || (localRec.deletedAt && remoteRec.deletedAt)) return null;
  if (timeOf(localRec) <= timeOf(base) || timeOf(remoteRec) <= timeOf(base)) return null;

  const isTask = kind === 'task';
  const loc = isTask ? preferPushedTaskState(localRec, remoteRec) : localRec;
  const rem = isTask ? preferPushedTaskState(remoteRec, localRec) : remoteRec;
  const kept = mergeRecordSet([localRec], [remoteRec], CODE_PREFIXES[kind]).pulledCount > 0 ? 'remote' : 'local';
  const [winner, loser] = kept === 'local' ? [loc, rem] : [rem, loc];
  const view = (rec) => (autoScrub ? scrubRecord(rec).record : rec);
  const [locView, remView, baseView] = [view(loc), view(rem), view(base)];
  const [winnerView, loserView] = kept === 'local' ? [locView, remView] : [remView, locView];
  // 이전 버전이 올린 레코드에는 없는 필드가 있다. 값이 없는 필드는 변경으로 보지 않는다.
  const changed = (rec, field) => rec[field] !== undefined && !sameField(rec, baseView, field);

  const grouped = new Set();
  const units = FIELD_GROUPS[kind].map((group) => {
    group.fields.forEach((field) => grouped.add(field));
    return group;
  });
  for (const field of new Set([...Object.keys(loc), ...Object.keys(rem)])) {
    if (!grouped.has(field) && !WINNER_FIELDS.has(field)) units.push({ fields: [field] });
  }

  const plan = { winner: kept, record: null, deletion: false, localFields: [], remoteFields: [], conflicts: [], fieldSides: {} };
  const merged = { ...winner };
  for (const { fields, compare = fields, silent = false } of units) {
    const localChanged = compare.some((field) => changed(locView, field));
    const remoteChanged = compare.some((field) => changed(remView, field));
    let side = 'local';
    let isConflict = false;
    if (localChanged && remoteChanged) {
      const differing = compare.filter(
        (field) => locView[field] !== undefined && remView[field] !== undefined && !sameField(locView, remView, field)
      );
      if (differing.length > 0) {
        side = kept;
        const eventTimesOnly = differing.every(
          (field) => EVENT_TIME_FIELDS.has(field) && locView[field] && remView[field]
        );
        isConflict = !silent && !eventTimesOnly;
        if (isConflict) {
          const pick = (rec) =>
            fields.length === 1 ? rec[fields[0]] : Object.fromEntries(differing.map((field) => [field, rec[field]]));
          plan.conflicts.push({
            field: fields[0],
            fields: differing,
            kept,
            keptValue: pick(winnerView),
            discardedValue: pick(loserView),
          });
        }
      }
    } else if (remoteChanged) {
      side = 'remote';
      if (!silent) plan.remoteFields.push(fields[0]);
    } else if (localChanged && !silent) {
      plan.localFields.push(fields[0]);
    }
    const [from, other] = side === 'local' ? [loc, rem] : [rem, loc];
    for (const field of fields) {
      plan.fieldSides[field] = isConflict ? 'conflict' : side;
      if (from[field] !== undefined) merged[field] = from[field];
      else if (base[field] !== undefined) merged[field] = base[field];
      else if (other[field] !== undefined) merged[field] = other[field];
    }
  }

  if (Boolean(loc.deletedAt) !== Boolean(rem.deletedAt)) {
    // 삭제와 수정은 합칠 수 없으므로 최근 수정 쪽을 통째로 쓴다. 사라지는 쪽에 변경이 있을 때만 보고한다.
    const lostFields = [
      ...(kept === 'local' ? plan.remoteFields : plan.localFields),
      ...plan.conflicts.map((conflict) => conflict.field),
    ];
    plan.deletion = true;
    plan.localFields = [];
    plan.remoteFields = [];
    plan.conflicts =
      winner.deletedAt && lostFields.length === 0
        ? []
        : [
            {
              field: 'deletedAt',
              fields: ['deletedAt'],
              kept,
              keptValue: winner.deletedAt || null,
              discardedValue: loser.deletedAt || null,
              ...(winner.deletedAt
                ? { discardedFields: Object.fromEntries(lostFields.map((field) => [field, loserView[field]])) }
                : {}),
            },
          ];
    return plan;
  }

  // 부모가 없는 태스크는 순서를 저장하지 않으므로 병합 결과에서도 비운다.
  if (isTask && !merged.parentUid && merged.sortOrder) merged.sortOrder = null;
  const contentFields = Object.keys(merged).filter((field) => !WINNER_FIELDS.has(field) && field !== 'parentCode');
  if (contentFields.every((field) => sameField(merged, winner, field))) return plan;
  // 마스킹한 내용이 승자와 같으면 로컬 원문만 남기는 것이므로 수정 시각을 올리지 않는다.
  const mergedView = view(merged);
  if (!contentFields.every((field) => sameField(mergedView, winnerView, field))) {
    merged.updatedAt = new Date(Math.max(timeOf(loc), timeOf(rem)) + 1).toISOString();
  }
  if (kept === 'remote') merged.provenance = merged.provenance || 'shared';
  plan.record = merged;
  return plan;
}

/**
 * 원본(base)이 있는 레코드에 필드별 병합을 적용한다. 합친 레코드는 양쪽 목록에 똑같이 넣어
 * 이후 LWW 병합과 코드 중복 처리가 그대로 동작하게 한다.
 */
function mergeRecordFields(kind, localRecords, remoteRecords, baseRecords, options) {
  const result = { local: localRecords, remote: remoteRecords, mergedCount: 0, conflicts: [] };
  if (!Array.isArray(baseRecords) || baseRecords.length === 0) return result;
  const byUid = (records) => new Map(records.filter((rec) => rec && rec.uid).map((rec) => [rec.uid, rec]));
  const remoteMap = byUid(remoteRecords);
  const baseMap = byUid(baseRecords);
  const replaced = new Map();
  for (const loc of byUid(localRecords).values()) {
    const plan = planFieldMerge(kind, loc, remoteMap.get(loc.uid), baseMap.get(loc.uid), options);
    if (!plan) continue;
    if (plan.record) replaced.set(loc.uid, plan.record);
    const shown = plan.record || (plan.winner === 'local' ? loc : remoteMap.get(loc.uid));
    for (const conflict of plan.conflicts) {
      result.conflicts.push({ kind, uid: loc.uid, code: shown.code || null, title: shown.title || '', ...conflict });
    }
  }
  if (replaced.size > 0) {
    const swap = (records) => records.map((rec) => (rec && replaced.get(rec.uid)) || rec);
    result.local = swap(localRecords);
    result.remote = swap(remoteRecords);
    result.mergedCount = replaced.size;
  }
  return result;
}

/**
 * 로컬 스냅샷과 원격 스냅샷을 전체 레코드(진행 중 태스크·로컬 스코프·tombstone 포함) 기준으로 LWW 병합한다.
 * options.syncBase(마지막으로 확인한 원격 스냅샷)가 있으면 양쪽이 모두 고친 레코드는 필드별로 합친다.
 * Markdown이 관련된 병합에는 syncBase를 쓰지 않는다.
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

  const syncBase = usableSyncBase(options.syncBase, isMarkdownInvolved) || {};
  const fieldOptions = { autoScrub: Boolean(options.autoScrub) };
  const taskFields = mergeRecordFields('task', localTasks, remoteTasks, syncBase.tasks, fieldOptions);
  const patFields = mergeRecordFields('pattern', localPatterns, remotePatterns, syncBase.patterns, fieldOptions);
  const adrFields = mergeRecordFields('adr', localAdrs, remoteAdrs, syncBase.adrs, fieldOptions);
  // 합친 레코드는 양쪽이 같아 아래 병합에서 세지 않지만, 로컬에도 반영해야 하므로 받은 건수에 더한다.
  const fieldMergedCount = taskFields.mergedCount + patFields.mergedCount + adrFields.mergedCount;

  const taskRes = mergeRecordSet(taskFields.local, taskFields.remote, 'TSK');
  const patRes = mergeRecordSet(patFields.local, patFields.remote, 'P');
  const adrRes = mergeRecordSet(adrFields.local, adrFields.remote, 'LOG');

  return {
    tasks: taskRes.records,
    patterns: patRes.records,
    adrs: adrRes.records,
    pulledCount: taskRes.pulledCount + patRes.pulledCount + adrRes.pulledCount + fieldMergedCount,
    conflictsResolved:
      taskRes.conflictsResolved + patRes.conflictsResolved + adrRes.conflictsResolved,
    fieldConflicts: [...taskFields.conflicts, ...patFields.conflicts, ...adrFields.conflicts],
  };
}

function usableSyncBase(syncBase, isMarkdownInvolved) {
  return syncBase && !isMarkdownInvolved && String(syncBase.schemaVersion || '') !== 'markdown' ? syncBase : null;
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
  planFieldMerge,
  usableSyncBase,
  mergeSnapshots,
  applyMergedToStore,
};
