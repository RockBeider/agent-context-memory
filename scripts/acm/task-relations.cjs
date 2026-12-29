'use strict';

function taskRefs(item) {
  if (item.kind === 'pattern') return item.tags || [];
  if (item.kind === 'adr') return [item.relatedTaskCode];
  const text = [item.title, item.purpose, ...(item.results || [])].join('\n');
  return text.match(/\bTSK-[A-Z0-9]+\b/gi) || [];
}

function relationKey(code) {
  return String(code || '').trim().toUpperCase();
}

// 현재 프로젝트의 기록만 사용한다. 상세 조회는 한 건, 스냅샷은 수록된 기록 전체에 연결을 붙인다.
function attachRelations(records, targets = records) {
  const project = records.filter((item) => item && item.source === 'project' && !item.deletedAt);
  const tasks = new Map(project.filter((item) => item.kind === 'task').map((item) => [relationKey(item.code), item]));
  const selected = new Map();
  for (const item of targets) {
    item.relatedRecords = [];
    if (item.source === 'project') selected.set(relationKey(item.code), new Map());
  }

  function add(from, to, relation) {
    const links = selected.get(relationKey(from.code));
    if (!links) return;
    const id = relationKey(to.code);
    if (!links.has(id)) {
      const { uid, code, kind, title, status, statusLabel, archivedAt } = to;
      links.set(id, {
        uid, code, kind, title, status, statusLabel, archivedAt: archivedAt || null,
        pushPending: Boolean(to.pushPending), relations: [],
      });
    }
    const { relations } = links.get(id);
    if (!relations.includes(relation)) relations.push(relation);
  }

  for (const item of project) {
    const isTask = item.kind === 'task';
    for (const ref of taskRefs(item)) {
      const task = tasks.get(relationKey(ref));
      if (!task || item.uid === task.uid) continue;
      add(item, task, isTask ? 'references' : 'linked');
      add(task, item, isTask ? 'referenced_by' : 'linked');
    }
  }
  for (const item of targets) {
    const links = selected.get(relationKey(item.code));
    if (links) item.relatedRecords = [...links.values()].sort((a, b) => a.code.localeCompare(b.code));
  }
}

// 본문은 반환하지 않는다. 한 종류의 조회 실패가 저장된 상태 전환을 실패로 바꾸지 않도록 한다.
function taskRelations(store, task) {
  const target = { ...task, kind: 'task', source: 'project' };
  const records = [target];
  const unavailable = [];
  function collect(kind, load) {
    try {
      for (const row of load()) {
        if (kind === 'task' && relationKey(row.code) === relationKey(task.code)) continue;
        records.push({ ...row, kind, source: 'project' });
      }
    } catch {
      unavailable.push(kind);
    }
  }
  collect('task', () => store.listTasks({ includeDone: true, includeArchived: true }));
  collect('pattern', () => store.listPatterns({ includeSuperseded: true, includeArchived: true }));
  collect('adr', () => store.listAdrs());
  attachRelations(records, [target]);
  const links = target.relatedRecords;
  const result = {};
  if (links.length) {
    result.relatedRecords = links.slice(0, 5).map(({ code, title, relations }) => ({ code, title, relations }));
    if (links.length > 5) result.remainingRelatedRecords = links.length - 5;
  }
  if (unavailable.length) result.unavailableRelations = unavailable;
  return result;
}

function relationLines(summary, lang) {
  const ko = lang === 'ko';
  const labels = ko
    ? { references: '참조', referenced_by: '역참조', linked: '연결' }
    : { references: 'references', referenced_by: 'referenced by', linked: 'linked' };
  const lines = [];
  if (summary.relatedRecords) {
    const entries = summary.relatedRecords.map(({ code, title, relations }) =>
      code + ' (' + relations.map(r => labels[r]).join(', ') + ') ' + title);
    const n = summary.remainingRelatedRecords;
    if (n) entries.push(ko ? '외 ' + n + '건' : '+' + n + ' more');
    lines.push((ko ? '[연관 기록] ' : '[Linked records] ') + entries.join(' | '));
  }
  if (summary.unavailableRelations) {
    lines.push((ko ? '[연관 기록 조회 실패] ' : '[Links unavailable] ') + summary.unavailableRelations.join(', '));
  }
  return lines;
}

// 함께 커밋 대기 중인 태스크에 상대 코드를 붙인다. 로컬 정보라 저장된 태스크와 동기화 대상에는 넣지 않는다.
function attachCommitJoins(store, tasks) {
  const joins = new Map((store.listCommitJoins?.() || []).map((j) => [j.code, j.targetCode]));
  return joins.size ? tasks.map((task) => (joins.has(task.code) ? { ...task, commitWith: joins.get(task.code) } : task)) : tasks;
}

// 방금 저장한 변경으로 풀린 함께 커밋 대기. 한 번만 알린다.
function releasedJoinWarnings(store, lang) {
  const { t } = require('./i18n.cjs');
  return (store.releasedCommitJoins?.splice(0) || []).map(({ code, targetCode }) => ({
    code: 'COMMIT_JOIN_RELEASED',
    taskCode: code,
    message: t('storage.commitJoinReleased', { code, target: targetCode }, lang),
  }));
}

module.exports = { taskRefs, relationKey, attachRelations, taskRelations, relationLines, attachCommitJoins, releasedJoinWarnings };
