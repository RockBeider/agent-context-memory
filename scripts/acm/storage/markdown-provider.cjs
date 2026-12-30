/**
 * scripts/storage/markdown-provider.cjs
 *
 * Backward-compatible StorageProvider operating directly on .agents/ Markdown files.
 */

const fs = require('fs');
const path = require('path');
const {
  generateUlid,
  generateShortCode,
  parseCode,
  normalizeCodeInput,
  compareRecordsByTimeAndCode,
  normalizeSortOrder,
  hasCustomSubtaskOrder,
  compareSubtasksByOrder,
  parseCodeNumber,
  isSampleCode,
  normalizeTaskStatus,
  toDisplayStatus,
} = require('./id-utils.cjs');
const { loadConfig, resolveDefaultAuthor } = require('./config.cjs');
const { validateReadyTask } = require('./sqlite-provider.cjs');
const {
  isTaskDeletable,
  assertNoOpenSubtasks,
  shouldEnforceSubtaskGuard,
  assertDoneTransitionAllowed,
  normalizeCompletionType,
  resolveCompletionRequest,
} = require('./task-hygiene.cjs');
const {
  resolveTaskFiles,
  resolveMemoryFiles,
  parseTaskMdFile,
  parseTaskCompletedMdFile,
  parsePatternsFromMd,
  parseAdrsFromMd,
  projectTasksToMarkdown,
  exportStoreToMarkdown,
} = require('./markdown-bridge.cjs');
const { t, resolveLanguage } = require('../i18n.cjs');

function normalizeArray(val) {
  if (Array.isArray(val)) return val.map((v) => String(v).trim()).filter(Boolean);
  if (typeof val === 'string' && val.trim()) {
    return val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function parseParentRefCode(rawVal) {
  if (!rawVal) return null;
  const parsed = parseCode(String(rawVal).trim(), 'TSK');
  return parsed ? parsed.code : null;
}

function allocateUniqueShortCode(records, prefix) {
  const existingCodes = new Set(
    records.map((r) => String((r && r.code) || '').toUpperCase()).filter(Boolean)
  );
  for (let attempt = 0; attempt < 64; attempt++) {
    const candidate = generateShortCode(prefix);
    if (!existingCodes.has(candidate.toUpperCase())) {
      return candidate;
    }
  }
  throw new Error(`Failed to allocate unique ${prefix} short code after 64 attempts`);
}

function findRecordByIdOrCode(records, prefix, idOrCode) {
  if (!idOrCode) return null;
  const raw = String(idOrCode).trim();
  if (!raw) return null;

  const byUid = records.find((item) => item.uid === raw);
  if (byUid) return byUid;

  const { exactCode, prefixQuery } = normalizeCodeInput(raw, prefix);
  if (exactCode) {
    const target = exactCode.toUpperCase();
    return records.find((item) => String(item.code || '').toUpperCase() === target) || null;
  }

  if (prefixQuery) {
    const matches = records.filter(
      (item) =>
        !item.deletedAt &&
        !String(item.code || '').includes('@') &&
        String(item.code || '').toUpperCase().startsWith(prefixQuery)
    );
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new Error(
        t('storage.ambiguousCodePrefix', {
          id: raw,
          matches: matches.map((m) => m.code).join(', '),
        })
      );
    }
    return null;
  }

  const upperRaw = raw.toUpperCase();
  return records.find((item) => String(item.code || '').toUpperCase() === upperRaw) || null;
}

class MarkdownProvider {
  constructor(rootDir, options = {}) {
    this.rootDir = path.resolve(rootDir || process.cwd());
    this.options = options;
    this.config = options.config || loadConfig(this.rootDir);
    this.providerName = 'markdown';
  }

  open() {
    return this;
  }

  close() {
    // No persistent file handles held
  }

  _getLeasesPath() {
    return path.join(this.rootDir, '.agents', 'acm', 'local', 'leases.json');
  }

  _readLeases() {
    const leasesPath = this._getLeasesPath();
    if (!fs.existsSync(leasesPath)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(leasesPath, 'utf-8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const nowMs = Date.now();
      const active = {};
      for (const [code, entry] of Object.entries(parsed)) {
        if (!entry || typeof entry !== 'object') continue;
        const owner = entry.owner ? String(entry.owner).trim() : '';
        const expMs = entry.expiresAt ? Date.parse(entry.expiresAt) : NaN;
        if (owner && Number.isFinite(expMs) && expMs > nowMs) {
          active[code] = { owner, expiresAt: entry.expiresAt };
        }
      }
      return active;
    } catch (_) {
      return {};
    }
  }

  _writeLeases(leases) {
    const leasesPath = this._getLeasesPath();
    fs.mkdirSync(path.dirname(leasesPath), { recursive: true });
    fs.writeFileSync(leasesPath, JSON.stringify(leases || {}, null, 2) + '\n', 'utf-8');
  }

  _clearTaskLease(code) {
    if (!code) return;
    const leasesPath = this._getLeasesPath();
    if (!fs.existsSync(leasesPath)) return;
    const leases = this._readLeases();
    if (Object.prototype.hasOwnProperty.call(leases, code)) {
      delete leases[code];
      this._writeLeases(leases);
    }
  }

  _loadAllTasks() {
    const { taskFile, completedFile } = resolveTaskFiles(this.rootDir);
    const activeLeases = this._readLeases();
    let taskFileMtimeIso = null;
    if (fs.existsSync(taskFile)) {
      try {
        taskFileMtimeIso = fs.statSync(taskFile).mtime.toISOString();
      } catch (_) {}
    }
    const active = parseTaskMdFile(taskFile).map((task) => {
      const lease = activeLeases[task.code] || null;
      const fallbackCreated = task.registeredDate ? `${task.registeredDate}T00:00:00.000Z` : (taskFileMtimeIso || new Date().toISOString());
      return {
        uid: task.code,
        ...task,
        parentCode: task.parentCode || null,
        parentUid: task.parentCode || null,
        sortOrder: normalizeSortOrder(task.sortOrder),
        owner: task.owner || '',
        leaseOwner: lease ? lease.owner : null,
        leaseExpiresAt: lease ? lease.expiresAt : null,
        commitSha: null,
        completedAt: null,
        scope: 'local',
        provenance: 'user',
        createdAt: fallbackCreated,
        updatedAt: taskFileMtimeIso || fallbackCreated,
        deletedAt: null,
      };
    });
    const done = parseTaskCompletedMdFile(completedFile).map((task) => ({
      uid: task.code,
      ...task,
      parentCode: task.parentCode || null,
      parentUid: task.parentCode || null,
      sortOrder: normalizeSortOrder(task.sortOrder),
      owner: task.owner || '',
      leaseOwner: null,
      leaseExpiresAt: null,
      scope: 'local',
      provenance: 'user',
      createdAt: task.completedAt || new Date().toISOString(),
      updatedAt: task.completedAt || new Date().toISOString(),
      deletedAt: null,
    }));

    const activeByCode = new Map();
    for (const item of active) {
      activeByCode.set(item.code.toUpperCase(), item);
    }
    const doneByCode = new Map();
    for (const item of done) {
      const key = item.code.toUpperCase();
      if (!activeByCode.has(key)) {
        doneByCode.set(key, item);
      }
    }
    const orderedDone = Array.from(doneByCode.values()).sort((a, b) =>
      compareRecordsByTimeAndCode(a, b, 'TSK', false)
    );
    return [...orderedDone, ...activeByCode.values()];
  }

  listTasks({ status, includeDone = false, parentUid, parentCode, groupName } = {}) {
    let tasks = this._loadAllTasks();
    if (status) {
      const target = normalizeTaskStatus(status);
      tasks = tasks.filter((item) => item.status === target);
    } else if (!includeDone) {
      tasks = tasks.filter((item) => item.status !== 'done');
    }
    const parentRef =
      parentUid !== undefined && parentUid !== null && String(parentUid).trim()
        ? String(parentUid).trim()
        : parentCode !== undefined && parentCode !== null && String(parentCode).trim()
          ? String(parentCode).trim()
          : '';
    if (parentRef) {
      const parentTask = findRecordByIdOrCode(this._loadAllTasks(), 'TSK', parentRef);
      if (!parentTask) return [];
      const targetCode = parentTask.code.toUpperCase();
      tasks = tasks.filter(
        (item) => item.parentCode && item.parentCode.toUpperCase() === targetCode
      );
      if (hasCustomSubtaskOrder(tasks)) {
        tasks.sort((a, b) => compareSubtasksByOrder(a, b, false));
      }
    }
    if (groupName !== undefined && groupName !== null && String(groupName).trim()) {
      const targetGroup = String(groupName).trim().toLowerCase();
      tasks = tasks.filter((item) => String(item.groupName || '').trim().toLowerCase() === targetGroup);
    }
    return tasks;
  }

  getTask(idOrCode) {
    return findRecordByIdOrCode(this._loadAllTasks(), 'TSK', idOrCode);
  }

  upsertTask(input, options = {}) {
    const lang = resolveLanguage(this.rootDir, options.lang || this.options.lang);
    if (!input || typeof input !== 'object') {
      throw new Error(t('storage.taskInputRequired', {}, lang));
    }
    const all = this._loadAllTasks();
    const parsedInputCode = input.code ? parseCode(input.code, 'TSK') : null;
    const lookupCode = parsedInputCode
      ? parsedInputCode.code
      : input.code
        ? String(input.code).trim().toUpperCase()
        : null;
    const existingIdx = all.findIndex(
      (item) =>
        (input.uid && item.uid === input.uid) ||
        (lookupCode && item.code.toUpperCase() === lookupCode.toUpperCase())
    );
    const existing = existingIdx !== -1 ? all[existingIdx] : null;

    const title =
      input.title !== undefined ? String(input.title).trim() : existing ? existing.title : '';
    if (!title) throw new Error(t('storage.taskTitleRequired', {}, lang));

    const status =
      input.status !== undefined
        ? normalizeTaskStatus(input.status)
        : existing
          ? existing.status
          : 'todo';
    const purpose =
      input.purpose !== undefined ? String(input.purpose).trim() : existing ? existing.purpose : '';
    const results =
      input.results !== undefined ? normalizeArray(input.results) : existing ? existing.results : [];
    const targets =
      input.targets !== undefined
        ? normalizeArray(input.targets).map((p) => p.replace(/\\/g, '/'))
        : existing
          ? existing.targets
          : [];

    if (!options.skipValidation) {
      validateReadyTask({ status, purpose, results, targets }, lang);
    }
    // 미완료 하위 태스크가 남은 부모는 done으로 전환할 수 없다(동기화·가져오기 경로는 skipValidation으로 제외).
    if (status === 'done' && existing && existing.status !== 'done' && shouldEnforceSubtaskGuard(options)) {
      assertNoOpenSubtasks(this, existing, lang);
    }
    // 일반 등록·수정으로 done을 지정할 수 없다(완료는 acm commit 또는 completeTask의 승인된 수동 완료로만).
    assertDoneTransitionAllowed(existing, status, options, lang, lookupCode || `"${title}"`);

    const code = existing
      ? existing.code
      : lookupCode || allocateUniqueShortCode(all, 'TSK');

    const rawParentProvided =
      input.parentUid !== undefined
        ? input.parentUid
        : input.parentCode !== undefined
          ? input.parentCode
          : input.parent !== undefined
            ? input.parent
            : undefined;

    let parentCode = existing ? existing.parentCode || null : null;
    if (rawParentProvided !== undefined) {
      const trimmedParent =
        rawParentProvided === null ? '' : String(rawParentProvided).trim();
      if (!trimmedParent || trimmedParent.toLowerCase() === 'none') {
        parentCode = null;
      } else if (options.skipParentValidation) {
        const foundParent = findRecordByIdOrCode(all, 'TSK', trimmedParent);
        parentCode = foundParent ? foundParent.code : trimmedParent;
      } else {
        const parentTask = findRecordByIdOrCode(all, 'TSK', trimmedParent);
        if (!parentTask || parentTask.deletedAt) {
          throw new Error(t('storage.parentTaskNotFound', { id: trimmedParent }, lang));
        }
        if (parentTask.code.toUpperCase() === code.toUpperCase()) {
          throw new Error(t('storage.parentSelfReference', { code }, lang));
        }
        if (parentTask.parentCode || parentTask.parentUid) {
          throw new Error(t('storage.parentMaxDepthExceeded', { code: parentTask.code }, lang));
        }
        if (existing) {
          const hasChildren = all.some(
            (item) =>
              !item.deletedAt &&
              item.parentCode &&
              item.parentCode.toUpperCase() === existing.code.toUpperCase()
          );
          if (hasChildren) {
            throw new Error(t('storage.parentHasChildrenCannotNest', { code }, lang));
          }
        }
        parentCode = parentTask.code;
      }
    }

    const now = new Date().toISOString();

    let sortOrder = null;
    if (parentCode) {
      if (input.sortOrder !== undefined) {
        sortOrder = normalizeSortOrder(input.sortOrder);
      } else if (existing && existing.parentCode && existing.parentCode.toUpperCase() === parentCode.toUpperCase()) {
        sortOrder = normalizeSortOrder(existing.sortOrder);
      } else if (!options.skipParentValidation) {
        const siblings = all.filter(
          (item) =>
            !item.deletedAt &&
            item.parentCode &&
            item.parentCode.toUpperCase() === parentCode.toUpperCase() &&
            Number.isInteger(item.sortOrder)
        );
        if (siblings.length > 0) {
          sortOrder = Math.max(...siblings.map((s) => s.sortOrder)) + 1;
        }
      }
    }

    const updated = {
      uid: existing ? existing.uid : code,
      code,
      title,
      status,
      purpose,
      results,
      targets,
      owner: input.owner !== undefined ? String(input.owner).trim() : existing ? existing.owner : '',
      groupName:
        input.groupName !== undefined ? input.groupName : existing ? existing.groupName : '',
      parentCode,
      parentUid: parentCode,
      sortOrder,
      leaseOwner: null,
      leaseExpiresAt: null,
      commitSha:
        input.commitSha !== undefined ? input.commitSha : existing ? existing.commitSha : null,
      // 완료 유형·사유는 done일 때만 유지한다(재오픈 시 초기화, 미지정 시 기존 값 유지).
      completionType:
        status !== 'done'
          ? null
          : input.completionType !== undefined
            ? normalizeCompletionType(input.completionType)
            : existing
              ? existing.completionType || null
              : null,
      completionReason:
        status !== 'done'
          ? null
          : input.completionReason !== undefined
            ? input.completionReason
              ? String(input.completionReason).trim() || null
              : null
            : existing
              ? existing.completionReason || null
              : null,
      completedAt:
        input.completedAt !== undefined
          ? input.completedAt
          : status === 'done'
            ? (existing && existing.completedAt) || now
            : null,
      scope: input.scope || (existing ? existing.scope : 'local'),
      provenance: input.provenance || 'user',
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
      deletedAt: null,
    };

    if (existingIdx !== -1) {
      if (existing && existing.status === 'done' && status !== 'done') {
        // 완료 상태에서 활성으로 재오픈하면 완료 구간에 남지 않도록 활성 목록 끝에 둔다.
        all.splice(existingIdx, 1);
        all.push(updated);
      } else {
        all[existingIdx] = updated;
      }
    } else {
      all.push(updated);
    }

    const viewStore = {
      providerName: 'markdown',
      listTasks: () => all,
      listPatterns: () => this.listPatterns(),
      listAdrs: () => this.listAdrs(),
      getStats: () => ({
        sequences: {
          tsk: all.reduce((acc, item) => Math.max(acc, parseCodeNumber(item.code, 'TSK') || 0), 0) + 1,
        },
      }),
    };
    projectTasksToMarkdown(this.rootDir, viewStore, { lang, fullExport: true });
    return updated;
  }

  /**
   * Marks a task done. See SqliteProvider#completeTask for options.enforceCompletionPolicy / options.completion.
   */
  completeTask(idOrCode, commitSha, options = {}) {
    const lang = resolveLanguage(this.rootDir, options.lang || this.options.lang);
    const task = this.getTask(idOrCode);
    if (!task) {
      throw new Error(t('storage.taskNotFoundComplete', { id: idOrCode }, lang));
    }
    const request = options.completion || {};
    let resolved = null;
    if (options.enforceCompletionPolicy) {
      resolved = resolveCompletionRequest(this, task, { ...request, commitSha }, {
        lang,
        rootDir: this.rootDir,
        verifier: options.verifier,
      });
    }
    if (task.status !== 'done' && options.enforceSubtaskGuard !== false) {
      assertNoOpenSubtasks(this, task, lang);
    }
    this._clearTaskLease(task.code);
    const input = {
      uid: task.uid,
      code: task.code,
      status: 'done',
      commitSha: resolved ? resolved.commitSha || task.commitSha || null : commitSha || task.commitSha || null,
      completedAt: options.completedAt || new Date().toISOString(),
    };
    if (resolved) {
      input.completionType = resolved.type;
      input.completionReason = resolved.reason;
    } else {
      if (request.type !== undefined) input.completionType = normalizeCompletionType(request.type);
      if (request.reason !== undefined) input.completionReason = request.reason;
    }
    return this.upsertTask(input, { skipValidation: true, lang: options.lang });
  }

  /**
   * Reorders subtasks belonging to a parent task in Markdown storage using 0-based logical step order (ASC).
   */
  reorderSubtasks(parentIdOrCode, spec = {}, options = {}) {
    const lang = resolveLanguage(this.rootDir, options.lang || this.options.lang);
    const makeErr = (msg) => {
      const err = new Error(msg);
      err.code = 'INVALID_SUBTASK_ORDER';
      return err;
    };
    const all = this._loadAllTasks();
    const parentTask = findRecordByIdOrCode(all, 'TSK', parentIdOrCode);
    if (!parentTask || parentTask.deletedAt) {
      throw new Error(t('storage.parentTaskNotFound', { id: parentIdOrCode }, lang));
    }
    if (parentTask.parentCode || parentTask.parentUid) {
      throw makeErr(t('storage.parentMaxDepthExceeded', { code: parentTask.code }, lang));
    }
    const targetParentCode = parentTask.code.toUpperCase();
    const currentChildren = all
      .filter((item) => !item.deletedAt && item.parentCode && item.parentCode.toUpperCase() === targetParentCode)
      .slice();
    if (hasCustomSubtaskOrder(currentChildren)) {
      currentChildren.sort((a, b) => compareSubtasksByOrder(a, b, false));
    } else {
      currentChildren.sort((a, b) => compareRecordsByTimeAndCode(a, b, 'TSK', false));
    }

    const normSpec = Array.isArray(spec) ? { orderedIds: spec } : spec && typeof spec === 'object' ? spec : {};
    const hasReset = normSpec.reset === true;
    const hasOrderedIds = normSpec.orderedIds !== undefined && normSpec.orderedIds !== null;
    const hasMoveId =
      normSpec.moveId !== undefined && normSpec.moveId !== null && String(normSpec.moveId).trim() !== '';

    const writeAll = (nextAll) => {
      const viewStore = {
        providerName: 'markdown',
        listTasks: () => nextAll,
        listPatterns: () => this.listPatterns(),
        listAdrs: () => this.listAdrs(),
        getStats: () => ({
          sequences: {
            tsk: nextAll.reduce((acc, item) => Math.max(acc, parseCodeNumber(item.code, 'TSK') || 0), 0) + 1,
          },
        }),
      };
      projectTasksToMarkdown(this.rootDir, viewStore, { lang, fullExport: true });
    };

    if (hasReset) {
      if (hasOrderedIds || hasMoveId) {
        throw makeErr(t('storage.subtaskReorderInvalidInput', {}, lang));
      }
      const nextAll = all.map((item) =>
        item.parentCode && item.parentCode.toUpperCase() === targetParentCode ? { ...item, sortOrder: null } : item
      );
      writeAll(nextAll);
      return {
        parent: this.getTask(parentTask.code),
        subtasks: this.listTasks({ includeDone: true, parentCode: parentTask.code }),
        reset: true,
      };
    }

    if (currentChildren.length === 0) {
      throw makeErr(t('storage.subtaskReorderNoChildren', { code: parentTask.code }, lang));
    }
    if ((hasOrderedIds && hasMoveId) || (!hasOrderedIds && !hasMoveId)) {
      throw makeErr(t('storage.subtaskReorderInvalidInput', {}, lang));
    }

    const childByCode = new Map(currentChildren.map((c) => [c.code.toUpperCase(), c]));
    const resolveChild = (rawId) => {
      const key = String(rawId === undefined || rawId === null ? '' : rawId).trim();
      if (!key) throw makeErr(t('storage.subtaskReorderInvalidInput', {}, lang));
      const found = findRecordByIdOrCode(all, 'TSK', key);
      if (!found || found.deletedAt || !childByCode.has(found.code.toUpperCase())) {
        throw makeErr(t('storage.subtaskReorderNotChild', { id: key, parent: parentTask.code }, lang));
      }
      return childByCode.get(found.code.toUpperCase());
    };

    let finalOrder = [];
    if (hasOrderedIds) {
      if (!Array.isArray(normSpec.orderedIds) || normSpec.orderedIds.length === 0) {
        throw makeErr(t('storage.subtaskReorderInvalidInput', {}, lang));
      }
      const seen = new Set();
      for (const rawId of normSpec.orderedIds) {
        const child = resolveChild(rawId);
        if (seen.has(child.code.toUpperCase())) {
          throw makeErr(t('storage.subtaskReorderDuplicate', { code: child.code }, lang));
        }
        seen.add(child.code.toUpperCase());
        finalOrder.push(child);
      }
      for (const child of currentChildren) {
        if (!seen.has(child.code.toUpperCase())) {
          finalOrder.push(child);
        }
      }
    } else {
      const hasBefore =
        normSpec.beforeId !== undefined && normSpec.beforeId !== null && String(normSpec.beforeId).trim() !== '';
      const hasAfter =
        normSpec.afterId !== undefined && normSpec.afterId !== null && String(normSpec.afterId).trim() !== '';
      const hasIndex =
        normSpec.index !== undefined && normSpec.index !== null && String(normSpec.index).trim() !== '';
      const modeCount = (hasBefore ? 1 : 0) + (hasAfter ? 1 : 0) + (hasIndex ? 1 : 0);
      if (modeCount !== 1) throw makeErr(t('storage.subtaskReorderInvalidInput', {}, lang));

      const movingChild = resolveChild(normSpec.moveId);
      const rest = currentChildren.filter((c) => c.code.toUpperCase() !== movingChild.code.toUpperCase());
      if (hasBefore || hasAfter) {
        const targetChild = resolveChild(hasBefore ? normSpec.beforeId : normSpec.afterId);
        if (targetChild.code.toUpperCase() === movingChild.code.toUpperCase()) {
          throw makeErr(t('storage.subtaskReorderSelfTarget', { code: movingChild.code }, lang));
        }
        const targetIdx = rest.findIndex((c) => c.code.toUpperCase() === targetChild.code.toUpperCase());
        rest.splice(hasBefore ? targetIdx : targetIdx + 1, 0, movingChild);
        finalOrder = rest;
      } else {
        const idx = Number(normSpec.index);
        if (!Number.isInteger(idx) || idx < 1 || idx > currentChildren.length) {
          throw makeErr(
            t('storage.subtaskReorderIndexRange', { index: normSpec.index, max: currentChildren.length }, lang)
          );
        }
        rest.splice(idx - 1, 0, movingChild);
        finalOrder = rest;
      }
    }

    const orderMap = new Map(finalOrder.map((c, idx) => [c.code.toUpperCase(), idx]));
    const nextAll = all.map((item) => {
      const key = item.code.toUpperCase();
      return orderMap.has(key) ? { ...item, sortOrder: orderMap.get(key) } : item;
    });
    writeAll(nextAll);
    return {
      parent: this.getTask(parentTask.code),
      subtasks: this.listTasks({ includeDone: true, parentCode: parentTask.code }),
      reset: false,
    };
  }

  deleteTask(idOrCode, options = {}) {
    const lang = resolveLanguage(this.rootDir, options.lang || this.options.lang);
    const task = this.getTask(idOrCode);
    if (!task || task.deletedAt) {
      throw new Error(t('storage.taskNotFoundDelete', { id: idOrCode }, lang));
    }
    if (!isTaskDeletable(task)) {
      throw new Error(
        t(
          'storage.taskDeleteStatusBlocked',
          { code: task.code, status: toDisplayStatus(task.status, lang) },
          lang
        )
      );
    }

    const allVisible = this.listTasks({ includeDone: true });
    const children = allVisible.filter(
      (item) => item.parentCode && item.parentCode.toUpperCase() === task.code.toUpperCase()
    );
    const activeChildren = children.filter((c) => !isTaskDeletable(c));
    if (activeChildren.length > 0) {
      throw new Error(
        t(
          'storage.taskDeleteActiveSubtasksBlocked',
          { code: task.code, children: activeChildren.map((c) => c.code).join(', ') },
          lang
        )
      );
    }

    this._clearTaskLease(task.code);
    const targetUpper = task.code.toUpperCase();
    const all = allVisible
      .filter((item) => item.code !== task.code)
      .map((item) =>
        item.parentCode && item.parentCode.toUpperCase() === targetUpper
          ? { ...item, parentCode: null, parentUid: null, sortOrder: null }
          : item
      );
    const viewStore = {
      providerName: 'markdown',
      listTasks: () => all,
      listPatterns: () => this.listPatterns(),
      listAdrs: () => this.listAdrs(),
      getStats: () => ({
        sequences: {
          tsk: all.reduce((acc, item) => Math.max(acc, parseCodeNumber(item.code, 'TSK') || 0), 0) + 1,
        },
      }),
    };
    projectTasksToMarkdown(this.rootDir, viewStore, { lang, fullExport: true });

    const now = options.deletedAt || new Date().toISOString();
    return {
      ...task,
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: now,
      deletedAt: now,
      detachedSubtaskCodes: children.map((c) => c.code),
    };
  }

  acquireLease(idOrCode, owner, ttlSeconds = 600) {
    if (!owner || !String(owner).trim()) {
      throw new Error(t('storage.leaseOwnerRequired'));
    }
    const normOwner = String(owner).trim();
    const ttl = Math.max(1, Math.min(3600, Number(ttlSeconds) || 600));
    const task = this.getTask(idOrCode);
    if (!task || task.deletedAt) {
      throw new Error(t('storage.leaseTaskNotFoundSet', { id: idOrCode }));
    }

    const leases = this._readLeases();
    const existing = leases[task.code];
    if (existing && existing.owner !== normOwner) {
      return {
        acquired: false,
        uid: task.uid,
        code: task.code,
        holder: existing.owner,
        expiresAt: existing.expiresAt,
      };
    }

    const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
    leases[task.code] = { owner: normOwner, expiresAt };
    this._writeLeases(leases);
    return {
      acquired: true,
      uid: task.uid,
      code: task.code,
      owner: normOwner,
      expiresAt,
    };
  }

  releaseLease(idOrCode, owner, options = {}) {
    const task = this.getTask(idOrCode);
    if (!task || task.deletedAt) {
      throw new Error(t('storage.leaseTaskNotFoundRelease', { id: idOrCode }));
    }
    const leases = this._readLeases();
    const existing = leases[task.code];
    const normOwner = owner ? String(owner).trim() : '';
    if (normOwner && existing && existing.owner !== normOwner && !options.force) {
      return {
        released: false,
        uid: task.uid,
        code: task.code,
        holder: existing.owner,
      };
    }
    if (existing) {
      delete leases[task.code];
      this._writeLeases(leases);
    }
    return {
      released: true,
      uid: task.uid,
      code: task.code,
    };
  }

  listPatterns({ category } = {}) {
    const raw = parsePatternsFromMd(this.rootDir).map((p) => ({
      uid: p.code,
      ...p,
      version: 1,
      supersedesUid: null,
      scope: 'shared',
      author: '',
      provenance: 'user',
      deletedAt: null,
    }));
    if (!category) return raw;
    const normCat = String(category).trim().toLowerCase();
    return raw.filter((p) => (p.category || '').toLowerCase().includes(normCat));
  }

  getPattern(idOrCode) {
    return findRecordByIdOrCode(this.listPatterns(), 'P', idOrCode);
  }

  upsertPattern(input, options = {}) {
    const lang = resolveLanguage(this.rootDir, options.lang || this.options.lang);
    const all = this.listPatterns();
    const parsedInputCode = input.code ? parseCode(input.code, 'P') : null;
    const code = parsedInputCode
      ? parsedInputCode.code
      : input.code
        ? String(input.code).trim().toUpperCase()
        : allocateUniqueShortCode(all, 'P');
    const existingIdx = all.findIndex((p) => p.code.toUpperCase() === code.toUpperCase());
    const now = new Date().toISOString();
    const author =
      input.author !== undefined
        ? String(input.author).trim()
        : existingIdx !== -1
          ? all[existingIdx].author
          : resolveDefaultAuthor(this.config);
    const item = {
      uid: code,
      code,
      category: input.category || t('storage.defaultCategory', {}, lang),
      title: input.title,
      summary: input.summary || input.title,
      symptom: input.symptom || '',
      solution: input.solution || '',
      relatedFiles: normalizeArray(input.relatedFiles).map((p) => p.replace(/\\/g, '/')),
      tags: normalizeArray(input.tags),
      version: 1,
      supersedesUid: null,
      scope: 'shared',
      author,
      provenance: 'user',
      createdAt: (existingIdx !== -1 && all[existingIdx].createdAt) || now,
      updatedAt: now,
      deletedAt: null,
    };
    if (existingIdx !== -1) all[existingIdx] = item;
    else all.push(item);

    exportStoreToMarkdown(
      this.rootDir,
      {
        providerName: 'markdown',
        listTasks: () => this._loadAllTasks(),
        listPatterns: () => all,
        listAdrs: () => this.listAdrs(),
        getStats: () => ({
          sequences: {
            tsk:
              this._loadAllTasks().reduce((acc, task) => Math.max(acc, parseCodeNumber(task.code, 'TSK') || 0), 0) +
              1,
            pat: all.reduce((acc, p) => Math.max(acc, parseCodeNumber(p.code, 'P') || 0), 0) + 1,
          },
        }),
      },
      { lang }
    );
    return item;
  }

  listAdrs({ limit = 0 } = {}) {
    const raw = parseAdrsFromMd(this.rootDir).map((a) => ({
      uid: a.code,
      ...a,
      scope: 'shared',
      author: '',
      provenance: 'user',
      deletedAt: null,
    }));
    return limit > 0 ? raw.slice(0, limit) : raw;
  }

  getAdr(idOrCode) {
    return findRecordByIdOrCode(this.listAdrs(), 'LOG', idOrCode);
  }

  upsertAdr(input, options = {}) {
    const lang = resolveLanguage(this.rootDir, options.lang || this.options.lang);
    const all = this.listAdrs();
    const parsedInputCode = input.code ? parseCode(input.code, 'LOG') : null;
    const code = parsedInputCode
      ? parsedInputCode.code
      : input.code
        ? String(input.code).trim().toUpperCase()
        : allocateUniqueShortCode(all, 'LOG');
    const existingIdx = all.findIndex((a) => a.code.toUpperCase() === code.toUpperCase());
    const now = new Date().toISOString();
    const author =
      input.author !== undefined
        ? String(input.author).trim()
        : existingIdx !== -1
          ? all[existingIdx].author
          : resolveDefaultAuthor(this.config);
    const item = {
      uid: code,
      code,
      date: input.date || now.slice(0, 10),
      title: input.title,
      summary: input.summary || input.title,
      relatedArea: input.relatedArea || '',
      relatedTaskCode: input.relatedTaskCode || '',
      branch: input.branch || 'main',
      context: input.context || '',
      decision: input.decision || '',
      impact: input.impact || '',
      scope: 'shared',
      author,
      provenance: 'user',
      createdAt: (existingIdx !== -1 && all[existingIdx].createdAt) || now,
      updatedAt: now,
      deletedAt: null,
    };
    if (existingIdx !== -1) all[existingIdx] = item;
    else all.unshift(item);

    exportStoreToMarkdown(
      this.rootDir,
      {
        providerName: 'markdown',
        listTasks: () => this._loadAllTasks(),
        listPatterns: () => this.listPatterns(),
        listAdrs: () => all,
        getStats: () => ({
          sequences: {
            tsk:
              this._loadAllTasks().reduce((acc, task) => Math.max(acc, parseCodeNumber(task.code, 'TSK') || 0), 0) +
              1,
            pat:
              this.listPatterns().reduce((acc, p) => Math.max(acc, parseCodeNumber(p.code, 'P') || 0), 0) +
              1,
          },
        }),
      },
      { lang }
    );
    return item;
  }

  search(query, { kind = 'all', limit = 10, tokenBudget = 0, unlimited = false } = {}) {
    const raw = String(query || '').trim().toLowerCase();
    if (!raw) return [];
    const tokens = raw.split(/\s+/).filter(Boolean);
    const normKind = String(kind || 'all').toLowerCase();

    const candidates = [];
    if (normKind === 'all' || normKind === 'task' || normKind === 'tasks') {
      for (const task of this._loadAllTasks()) {
        const hay = `${task.code} ${task.title} ${task.purpose} ${task.results.join(' ')} ${task.targets.join(' ')}`.toLowerCase();
        const hits = tokens.filter((tok) => hay.includes(tok)).length;
        if (hits > 0) candidates.push({ uid: task.uid, kind: 'task', code: task.code, title: task.title, score: -hits, record: task });
      }
    }
    if (normKind === 'all' || normKind === 'pattern' || normKind === 'patterns') {
      for (const p of this.listPatterns()) {
        const hay = `${p.code} ${p.category} ${p.title} ${p.summary} ${p.symptom} ${p.solution} ${p.relatedFiles.join(' ')}`.toLowerCase();
        const hits = tokens.filter((tok) => hay.includes(tok)).length;
        if (hits > 0) candidates.push({ uid: p.uid, kind: 'pattern', code: p.code, title: p.title, score: -hits, record: p });
      }
    }
    if (normKind === 'all' || normKind === 'adr' || normKind === 'adrs') {
      for (const a of this.listAdrs()) {
        const hay = `${a.code} ${a.title} ${a.summary} ${a.relatedArea} ${a.context} ${a.decision} ${a.impact}`.toLowerCase();
        const hits = tokens.filter((tok) => hay.includes(tok)).length;
        if (hits > 0) candidates.push({ uid: a.uid, kind: 'adr', code: a.code, title: a.title, score: -hits, record: a });
      }
    }

    candidates.sort((a, b) => a.score - b.score);
    const sliced = unlimited ? candidates : candidates.slice(0, Math.max(1, Number(limit) || 10));
    if (!tokenBudget || tokenBudget <= 0) return sliced;

    const packed = [];
    let used = 0;
    for (const item of sliced) {
      const est = Math.max(1, Math.ceil(JSON.stringify(item.record).length / 2.5));
      if (used + est <= tokenBudget) {
        used += est;
        packed.push({ ...item, estimatedTokens: est });
      }
    }
    return packed;
  }

  getStats() {
    const tasks = this._loadAllTasks();
    const patterns = this.listPatterns();
    const adrs = this.listAdrs();
    const { taskFile } = resolveTaskFiles(this.rootDir);
    const { changelogFile } = resolveMemoryFiles(this.rootDir);

    return {
      provider: 'markdown',
      idFormat: 'short-id',
      taskFile,
      changelogFile,
      dbSizeBytes: 0,
      schemaVersion: 'markdown',
      workspaceId: generateUlid(),
      tasks: {
        total: tasks.length,
        active: tasks.filter((task) => task.status !== 'done').length,
        ready: tasks.filter((task) => task.status === 'ready').length,
        done: tasks.filter((task) => task.status === 'done').length,
        archived: 0,
      },
      patterns: { total: patterns.length, active: patterns.length, superseded: 0, archived: 0 },
      adrs: { total: adrs.length },
      syncLogCount: 0,
      sequences: {
        tsk: tasks.reduce((acc, task) => Math.max(acc, parseCodeNumber(task.code, 'TSK') || 0), 0) + 1,
        pat: patterns.reduce((acc, p) => Math.max(acc, parseCodeNumber(p.code, 'P') || 0), 0) + 1,
        log: adrs.reduce((acc, a) => Math.max(acc, parseCodeNumber(a.code, 'LOG') || 0), 0) + 1,
      },
    };
  }

  /**
   * 개별 아카이브는 archived_at을 보존하는 SQLite 저장소에서만 지원한다.
   */
  archiveTasks(_idsOrCodes, options = {}) {
    const lang = resolveLanguage(this.rootDir, options.lang || this.options.lang);
    const err = new Error(t('storage.taskArchiveUnsupported', {}, lang));
    err.code = 'TASK_ARCHIVE_UNSUPPORTED';
    throw err;
  }

  compact(options = {}) {
    return {
      ok: true,
      dryRun: Boolean(options.dryRun),
      provider: 'markdown',
      skipped: true,
      reason: 'markdown-provider',
      archivedTasksCount: 0,
      archivedTaskCodes: [],
      prunedSyncLogs: 0,
      exportedArchiveFiles: [],
      vacuumed: false,
      sizeBeforeBytes: 0,
      sizeAfterBytes: 0,
      bytesReclaimed: 0,
    };
  }

  exportSnapshot() {
    return {
      schemaVersion: 'markdown',
      exportedAt: new Date().toISOString(),
      tasks: this._loadAllTasks(),
      patterns: this.listPatterns(),
      adrs: this.listAdrs(),
    };
  }

  importSnapshot(snapshot, strategy = 'merge', options = {}) {
    const lang = resolveLanguage(this.rootDir, options.lang || this.options.lang);
    if (!snapshot || typeof snapshot !== 'object') {
      throw new Error(t('storage.snapshotInvalid', {}, lang));
    }

    const { patternsDir } = resolveMemoryFiles(this.rootDir);
    if (strategy === 'replace' && fs.existsSync(patternsDir)) {
      for (const file of fs.readdirSync(patternsDir)) {
        if (file.endsWith('.md') && !/^P-00\b/i.test(file) && !/sample/i.test(file)) {
          fs.unlinkSync(path.join(patternsDir, file));
        }
      }
    }

    const taskMap = new Map();
    const patMap = new Map();
    const adrMap = new Map();

    if (strategy !== 'replace') {
      for (const item of this._loadAllTasks()) taskMap.set(item.code.toUpperCase(), item);
      for (const item of this.listPatterns()) patMap.set(item.code.toUpperCase(), item);
      for (const item of this.listAdrs()) adrMap.set(item.code.toUpperCase(), item);
    }

    const counts = { tasks: 0, patterns: 0, adrs: 0, skipped: 0 };
    const now = new Date().toISOString();
    const snapshotUidToCode = new Map();
    for (const rawTask of snapshot.tasks || []) {
      if (!rawTask || rawTask.deletedAt) continue;
      const parsed = parseCode(rawTask.code, 'TSK');
      const fallbackRaw = String(rawTask.code || '').trim().toUpperCase();
      const code = parsed ? parsed.code : !isSampleCode(fallbackRaw) ? fallbackRaw : '';
      if (code && rawTask.uid) {
        snapshotUidToCode.set(String(rawTask.uid).trim(), code);
      }
    }

    for (const rawTask of snapshot.tasks || []) {
      if (!rawTask || rawTask.deletedAt) continue;
      const parsed = parseCode(rawTask.code, 'TSK');
      const fallbackRaw = String(rawTask.code || '').trim().toUpperCase();
      const code = parsed ? parsed.code : !isSampleCode(fallbackRaw) ? fallbackRaw : '';
      if (!code) continue;

      if (strategy === 'skip' && taskMap.has(code)) {
        counts.skipped += 1;
        continue;
      }

      const rawParentCode = rawTask.parentCode
        ? parseParentRefCode(rawTask.parentCode)
        : rawTask.parentUid
          ? snapshotUidToCode.get(String(rawTask.parentUid).trim()) || parseParentRefCode(rawTask.parentUid)
          : null;

      const status = normalizeTaskStatus(rawTask.status);
      taskMap.set(code, {
        uid: rawTask.uid || code,
        code,
        title: String(rawTask.title || code).trim(),
        status,
        purpose: rawTask.purpose ? String(rawTask.purpose).trim() : '',
        results: normalizeArray(rawTask.results),
        targets: normalizeArray(rawTask.targets).map((p) => p.replace(/\\/g, '/')),
        owner: rawTask.owner || '',
        groupName: rawTask.groupName || '',
        parentCode: rawParentCode,
        parentUid: rawParentCode,
        sortOrder: rawParentCode ? normalizeSortOrder(rawTask.sortOrder) : null,
        leaseOwner: null,
        leaseExpiresAt: null,
        commitSha: rawTask.commitSha || null,
        completionType: status === 'done' ? normalizeCompletionType(rawTask.completionType) : null,
        completionReason: status === 'done' && rawTask.completionReason ? String(rawTask.completionReason).trim() || null : null,
        completedAt: status === 'done' ? rawTask.completedAt || rawTask.updatedAt || now : null,
        scope: rawTask.scope || 'local',
        provenance: rawTask.provenance || 'import',
        createdAt: rawTask.createdAt || now,
        updatedAt: rawTask.updatedAt || now,
        deletedAt: null,
      });
      counts.tasks += 1;
    }

    const allSnapshotPatterns = snapshot.patterns || [];
    const supersededUids = new Set(
      allSnapshotPatterns.filter((p) => p && !p.deletedAt && p.supersedesUid).map((p) => p.supersedesUid)
    );
    const sortedPatterns = [...allSnapshotPatterns].sort(
      (a, b) => (Number(a && a.version) || 1) - (Number(b && b.version) || 1)
    );

    for (const rawPat of sortedPatterns) {
      if (!rawPat || rawPat.deletedAt) continue;
      if (rawPat.uid && supersededUids.has(rawPat.uid)) continue;
      const parsed = parseCode(rawPat.code, 'P');
      const fallbackRaw = String(rawPat.code || '').trim().toUpperCase();
      const code = parsed ? parsed.code : !isSampleCode(fallbackRaw) ? fallbackRaw : '';
      if (!code) continue;

      if (strategy === 'skip' && patMap.has(code)) {
        counts.skipped += 1;
        continue;
      }

      patMap.set(code, {
        uid: rawPat.uid || code,
        code,
        category: rawPat.category || t('storage.defaultCategory', {}, lang),
        title: String(rawPat.title || code).trim(),
        summary: rawPat.summary || rawPat.title || code,
        symptom: rawPat.symptom || '',
        solution: rawPat.solution || '',
        relatedFiles: normalizeArray(rawPat.relatedFiles).map((p) => p.replace(/\\/g, '/')),
        tags: normalizeArray(rawPat.tags),
        version: Number(rawPat.version) || 1,
        supersedesUid: null,
        scope: rawPat.scope || 'shared',
        author: rawPat.author || '',
        provenance: rawPat.provenance || 'import',
        createdAt: rawPat.createdAt || now,
        updatedAt: rawPat.updatedAt || now,
        deletedAt: null,
      });
      counts.patterns += 1;
    }

    for (const rawAdr of snapshot.adrs || []) {
      if (!rawAdr || rawAdr.deletedAt) continue;
      const parsed = parseCode(rawAdr.code, 'LOG');
      const fallbackRaw = String(rawAdr.code || '').trim().toUpperCase();
      const code = parsed ? parsed.code : !isSampleCode(fallbackRaw) ? fallbackRaw : '';
      if (!code) continue;

      if (strategy === 'skip' && adrMap.has(code)) {
        counts.skipped += 1;
        continue;
      }

      adrMap.set(code, {
        uid: rawAdr.uid || code,
        code,
        date: rawAdr.date || now.slice(0, 10),
        title: String(rawAdr.title || code).trim(),
        summary: rawAdr.summary || rawAdr.title || code,
        relatedArea: rawAdr.relatedArea || '',
        relatedTaskCode: rawAdr.relatedTaskCode || '',
        branch: rawAdr.branch || 'main',
        context: rawAdr.context || '',
        decision: rawAdr.decision || '',
        impact: rawAdr.impact || '',
        scope: rawAdr.scope || 'shared',
        author: rawAdr.author || '',
        provenance: rawAdr.provenance || 'import',
        createdAt: rawAdr.createdAt || now,
        updatedAt: rawAdr.updatedAt || now,
        deletedAt: null,
      });
      counts.adrs += 1;
    }

    const allMergedTasks = Array.from(taskMap.values());
    const finalDoneTasks = allMergedTasks
      .filter((item) => item.status === 'done')
      .sort((a, b) => compareRecordsByTimeAndCode(a, b, 'TSK', false));
    const finalActiveTasks = allMergedTasks
      .filter((item) => item.status !== 'done')
      .sort((a, b) => {
        const ta = Date.parse((a && a.createdAt) || '') || 0;
        const tb = Date.parse((b && b.createdAt) || '') || 0;
        return ta !== tb ? ta - tb : 0;
      });
    const finalTasks = [...finalDoneTasks, ...finalActiveTasks];
    const finalPatterns = Array.from(patMap.values()).sort((a, b) =>
      compareRecordsByTimeAndCode(a, b, 'P', false)
    );
    const finalAdrs = Array.from(adrMap.values()).sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return compareRecordsByTimeAndCode(a, b, 'LOG', true);
    });

    exportStoreToMarkdown(
      this.rootDir,
      {
        providerName: 'markdown',
        listTasks: () => finalTasks,
        listPatterns: () => finalPatterns,
        listAdrs: () => finalAdrs,
        getStats: () => ({
          sequences: {
            tsk: finalTasks.reduce((acc, item) => Math.max(acc, parseCodeNumber(item.code, 'TSK') || 0), 0) + 1,
            pat: finalPatterns.reduce((acc, item) => Math.max(acc, parseCodeNumber(item.code, 'P') || 0), 0) + 1,
            log: finalAdrs.reduce((acc, item) => Math.max(acc, parseCodeNumber(item.code, 'LOG') || 0), 0) + 1,
          },
        }),
      },
      { lang }
    );

    return counts;
  }
}

module.exports = {
  MarkdownProvider,
};
