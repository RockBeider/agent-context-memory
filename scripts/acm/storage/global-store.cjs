/**
 * scripts/acm/storage/global-store.cjs
 *
 * ~/.acm/global/ 전역 공통 패턴 저장소(scope: 'global', SQLite 우선 + 원자적 JSON 폴백)와
 * 미러+전역 스토어 순회 기반 무데몬 전 프로젝트 통합 검색(--all-projects / searchScope),
 * 선택적 외부 DB(--external-db) 경로 해석 유틸리티를 제공한다.
 */

const fs = require('fs');
const path = require('path');
const {
  DEFAULT_CONFIG,
  isNodeSqliteAvailable,
  loadConfig,
  expandHomePath,
  resolveGlobalStoreDir,
  validateDbPath,
} = require('./config.cjs');
const {
  generateUlid,
  generateShortCode,
  parseCode,
  normalizeCodeInput,
  compareRecordsByTimeAndCode,
} = require('./id-utils.cjs');
const { SqliteProvider } = require('./sqlite-provider.cjs');
const {
  isTempDirectoryPath,
  resolveMirrorProjectId,
  writeJsonAtomic,
  resolveDefaultExternalDbPath,
  iterateMirrorSnapshots,
} = require('./shadow-mirror.cjs');
const { isAcmWorkspace } = require('./workspace-registry.cjs');
const { createMemoryStore } = require('./memory-store.cjs');
const { t, DEFAULT_LANGUAGE } = require('../i18n.cjs');

const GLOBAL_PATTERN_SCHEMA_VERSION = 1;

function normalizeStringList(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((item) => String(item).trim()).filter(Boolean);
        }
      } catch (_) {}
    }
    return trimmed
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeTargetList(value) {
  return Array.from(
    new Set(
      normalizeStringList(value).map((p) =>
        p.replace(/^`|`$/g, '').trim().replace(/\\/g, '/')
      )
    )
  ).filter(Boolean);
}

function canonicalPatternCode(rawCode) {
  if (!rawCode) return null;
  const parsed = parseCode(rawCode, 'P');
  return parsed ? parsed.code : String(rawCode).trim().toUpperCase();
}

function tokenizeSearchQuery(rawQuery) {
  const cleaned = String(rawQuery || '').trim().toLowerCase();
  if (!cleaned) return [];
  const rawTokens = cleaned.split(/\s+/).filter(Boolean);
  const alnumTokens = rawTokens.filter((tok) => /[\p{L}\p{N}]/u.test(tok));
  return alnumTokens.length > 0 ? alnumTokens : rawTokens;
}

function normalizeSearchKind(kind) {
  if (!kind) return 'all';
  const k = String(kind).trim().toLowerCase();
  if (k === 'tasks' || k === 'task') return 'task';
  if (k === 'patterns' || k === 'pattern') return 'pattern';
  if (k === 'adrs' || k === 'adr' || k === 'changelog') return 'adr';
  return 'all';
}

function estimateSearchResultTokens(kind, record) {
  const summaryObj = {
    kind,
    code: record.code,
    title: record.title,
    body:
      kind === 'task'
        ? `${record.purpose || ''} ${(record.results || []).join(' ')} ${(record.targets || []).join(' ')}`
        : kind === 'pattern'
          ? `${record.summary || ''} ${record.symptom || ''} ${record.solution || ''}`
          : `${record.summary || ''} ${record.decision || ''} ${record.impact || ''}`,
  };
  return Math.max(1, Math.ceil(JSON.stringify(summaryObj).length / 2.5));
}

/**
 * 레코드(task/pattern/adr)에 대해 FTS5 BM25와 동일한 부호 방향(더 작을수록 고순위)의
 * 통합 결정적 관련도 점수를 산출한다. 일치 항목이 없으면 null을 반환한다.
 */
function scoreSearchRecord(tokens, rawQueryLower, kind, record) {
  if (!record || record.deletedAt) return null;

  const code = String(record.code || '').toLowerCase();
  const title = String(record.title || '').toLowerCase();

  let tagsOrMeta = '';
  let summaryOrPurpose = '';
  let detailBody = '';

  if (kind === 'task') {
    tagsOrMeta = [record.status, record.owner, record.groupName, ...(record.targets || [])]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    summaryOrPurpose = String(record.purpose || '').toLowerCase();
    detailBody = [...(record.results || []), record.commitSha || '']
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
  } else if (kind === 'pattern') {
    tagsOrMeta = [
      record.category,
      record.author,
      ...(record.tags || []),
      ...(record.relatedFiles || []),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    summaryOrPurpose = String(record.summary || '').toLowerCase();
    detailBody = [record.symptom || '', record.solution || '']
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
  } else {
    tagsOrMeta = [
      record.date,
      record.relatedTaskCode,
      record.branch,
      record.relatedArea,
      record.author,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    summaryOrPurpose = String(record.summary || '').toLowerCase();
    detailBody = [
      record.relatedArea || '',
      record.context || '',
      record.decision || '',
      record.impact || '',
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
  }

  let score = 0;
  let matchedTokens = 0;

  if (rawQueryLower && code === rawQueryLower) {
    score -= 25;
  }

  if (rawQueryLower && rawQueryLower.length > 1) {
    if (title.includes(rawQueryLower)) {
      score -= 10;
    } else if (summaryOrPurpose.includes(rawQueryLower)) {
      score -= 5;
    } else if (detailBody.includes(rawQueryLower)) {
      score -= 3;
    }
  }

  for (const tok of tokens) {
    let tokHit = false;
    if (title.includes(tok)) {
      score -= 4;
      tokHit = true;
    }
    if (code.includes(tok) || tagsOrMeta.includes(tok)) {
      score -= 3;
      tokHit = true;
    }
    if (summaryOrPurpose.includes(tok)) {
      score -= 2;
      tokHit = true;
    }
    if (detailBody.includes(tok)) {
      score -= 1;
      tokHit = true;
    }
    if (tokHit) {
      matchedTokens += 1;
    }
  }

  if (matchedTokens === 0) {
    if (rawQueryLower) {
      const fullHay = `${code} ${title} ${tagsOrMeta} ${summaryOrPurpose} ${detailBody}`;
      if (!fullHay.includes(rawQueryLower)) {
        return null;
      }
      score -= 1;
    } else {
      return null;
    }
  }

  if (tokens.length > 1 && matchedTokens === tokens.length) {
    score -= 6;
  }

  const updatedMs = Date.parse(record.updatedAt || record.createdAt || '') || 0;
  if (updatedMs > 0) {
    score -= Math.min(0.25, (updatedMs / 1e13) * 0.25);
  }

  return Number(score.toFixed(6));
}

/**
 * os.tmpdir() 내부에서 ACM_HOME / globalDir 미지정 상태로 실행될 때
 * 개발자 호스트 ~/.acm/global/로의 암묵적 폴백을 차단한다.
 */
function shouldAllowImplicitGlobalFallback(rootDir, options = {}) {
  const env = options.env || process.env;
  if (options.globalDir && String(options.globalDir).trim()) {
    return true;
  }
  if (env && typeof env.ACM_HOME === 'string' && env.ACM_HOME.trim()) {
    return true;
  }
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  return !isTempDirectoryPath(resolvedRoot);
}

class GlobalStore {
  constructor(options = {}) {
    const env = options.env || process.env;
    this.env = env;
    this.globalDir = options.globalDir
      ? expandHomePath(options.globalDir)
      : resolveGlobalStoreDir(env);
    this.dbPath = path.join(this.globalDir, 'memory.db');
    this.jsonPath = path.join(this.globalDir, 'patterns.json');
    this.useSqlite = !options.forceJsonFallback && isNodeSqliteAvailable();
    this.providerName = this.useSqlite ? 'sqlite' : 'json';
    this.defaultAuthor = typeof options.defaultAuthor === 'string' ? options.defaultAuthor.trim() : '';
    this.lang = options.lang || DEFAULT_LANGUAGE;
    this._provider = null;
  }

  get storePath() {
    if (this.useSqlite) {
      if (!fs.existsSync(this.dbPath) && fs.existsSync(this.jsonPath)) {
        return this.jsonPath;
      }
      return this.dbPath;
    }
    return this.jsonPath;
  }

  exists() {
    return fs.existsSync(this.dbPath) || fs.existsSync(this.jsonPath);
  }

  _buildProviderConfig() {
    return {
      version: 1,
      storage: {
        provider: 'sqlite',
        dbPath: this.dbPath,
        markdownProjection: false,
      },
      retention: { ...DEFAULT_CONFIG.retention },
      mirror: { enabled: false },
      author: this.defaultAuthor,
    };
  }

  _readJsonStore() {
    if (!fs.existsSync(this.jsonPath)) {
      return [];
    }
    try {
      const raw = fs.readFileSync(this.jsonPath, 'utf-8');
      if (!raw || !raw.trim()) return [];
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && Array.isArray(parsed.patterns)
          ? parsed.patterns
          : [];
      return list.filter((p) => p && typeof p === 'object');
    } catch (_) {
      return [];
    }
  }

  _writeJsonStore(patterns) {
    const payload = {
      schemaVersion: GLOBAL_PATTERN_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      patterns: Array.isArray(patterns) ? patterns : [],
    };
    writeJsonAtomic(this.jsonPath, payload);
  }

  _ensureGlobalDir() {
    fs.mkdirSync(this.globalDir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(this.globalDir, 0o700);
    } catch (_) {}
  }

  _openSqliteProviderForWrite() {
    if (this._provider) return this._provider;
    this._ensureGlobalDir();
    const shouldSeedFromJson = !fs.existsSync(this.dbPath) && fs.existsSync(this.jsonPath);
    const provider = new SqliteProvider(this.globalDir, {
      dbPath: this.dbPath,
      config: this._buildProviderConfig(),
    });
    provider.open();
    if (shouldSeedFromJson) {
      const legacyPatterns = this._readJsonStore().sort(
        (a, b) => (Number(a.version) || 1) - (Number(b.version) || 1)
      );
      for (const pat of legacyPatterns) {
        const hasPrev = pat.supersedesUid && Boolean(provider.getPattern(pat.supersedesUid));
        provider.upsertPattern({
          ...pat,
          supersedesUid: hasPrev ? pat.supersedesUid : undefined,
          scope: 'global',
        });
      }
    }
    this._provider = provider;
    return provider;
  }

  _openSqliteProviderReadOnlyIfExists() {
    if (this._provider) return this._provider;
    if (!this.useSqlite || !fs.existsSync(this.dbPath)) {
      return null;
    }
    const provider = new SqliteProvider(this.globalDir, {
      dbPath: this.dbPath,
      config: this._buildProviderConfig(),
    });
    provider.open();
    this._provider = provider;
    return provider;
  }

  close() {
    if (this._provider) {
      try {
        this._provider.close();
      } finally {
        this._provider = null;
      }
    }
  }

  listPatterns({
    category,
    includeSuperseded = false,
    includeArchived = false,
    includeDeleted = false,
  } = {}) {
    if (!this.exists()) return [];

    const sqliteProvider = this._openSqliteProviderReadOnlyIfExists();
    if (sqliteProvider) {
      return sqliteProvider.listPatterns({
        category,
        includeSuperseded,
        includeArchived,
        includeDeleted,
      });
    }

    const all = this._readJsonStore();
    const supersededUids = new Set(
      all
        .filter((p) => p && !p.deletedAt && p.supersedesUid)
        .map((p) => p.supersedesUid)
    );
    const catNeedle = category ? String(category).trim().toLowerCase() : '';

    return all
      .filter((p) => {
        if (!p) return false;
        if (!includeDeleted && p.deletedAt) return false;
        if (!includeArchived && p.archivedAt) return false;
        if (!includeSuperseded && supersededUids.has(p.uid)) return false;
        if (catNeedle && !String(p.category || '').toLowerCase().includes(catNeedle)) return false;
        return true;
      })
      .map((p) => ({ ...p, scope: p.scope || 'global' }))
      .sort((a, b) => compareRecordsByTimeAndCode(a, b, 'P', false));
  }

  getPattern(idOrCode, { includeDeleted = false } = {}) {
    if (!idOrCode || !this.exists()) return null;

    const sqliteProvider = this._openSqliteProviderReadOnlyIfExists();
    if (sqliteProvider) {
      return sqliteProvider.getPattern(idOrCode, { includeDeleted });
    }

    const raw = String(idOrCode).trim();
    if (!raw) return null;
    const pool = this._readJsonStore().filter((p) => p && (includeDeleted || !p.deletedAt));

    const byUid = pool.find((p) => p.uid === raw);
    if (byUid) return { ...byUid, scope: byUid.scope || 'global' };

    const { exactCode, prefixQuery } = normalizeCodeInput(raw, 'P');
    if (exactCode) {
      const upper = exactCode.toUpperCase();
      const byCode = pool.find((p) => String(p.code || '').toUpperCase() === upper);
      return byCode ? { ...byCode, scope: byCode.scope || 'global' } : null;
    }

    if (prefixQuery) {
      const matches = pool.filter((p) => {
        const c = String(p.code || '').toUpperCase();
        return !c.includes('@') && c.startsWith(prefixQuery);
      });
      if (matches.length === 1) {
        return { ...matches[0], scope: matches[0].scope || 'global' };
      }
      if (matches.length > 1) {
        throw new Error(
          t('storage.ambiguousCodePrefix', {
            id: raw,
            matches: matches.map((r) => r.code).join(', '),
          })
        );
      }
      return null;
    }

    const rawUpper = raw.toUpperCase();
    const byRaw = pool.find((p) => String(p.code || '').toUpperCase() === rawUpper);
    return byRaw ? { ...byRaw, scope: byRaw.scope || 'global' } : null;
  }

  upsertPattern(input) {
    if (!input || typeof input !== 'object') {
      throw new Error(t('storage.patternInputRequired'));
    }

    if (this.useSqlite) {
      const provider = this._openSqliteProviderForWrite();
      return provider.upsertPattern({
        ...input,
        scope: 'global',
        ...(input.author === undefined && this.defaultAuthor ? { author: this.defaultAuthor } : {}),
      });
    }

    const patterns = this._readJsonStore();
    const idxByUid = input.uid
      ? patterns.findIndex((p) => p && p.uid === String(input.uid).trim())
      : -1;
    let existingIdx = idxByUid;

    const supersedesRef = input.supersedesUid || input.supersedesCode || null;
    let prevPattern = supersedesRef ? this.getPattern(supersedesRef) : null;
    if (supersedesRef && !prevPattern) {
      throw new Error(t('storage.patternSupersedesNotFound', { ref: supersedesRef }));
    }

    if (existingIdx === -1 && !prevPattern && input.code) {
      const lookupCode = canonicalPatternCode(input.code);
      existingIdx = patterns.findIndex(
        (p) => p && String(p.code || '').toUpperCase() === lookupCode.toUpperCase()
      );
    }

    const existing = existingIdx !== -1 ? patterns[existingIdx] : null;
    const now = new Date().toISOString();
    const title =
      input.title !== undefined
        ? String(input.title).trim()
        : existing
          ? existing.title
          : prevPattern
            ? prevPattern.title
            : '';
    if (!title) {
      throw new Error(t('storage.patternTitleRequired'));
    }

    const category =
      input.category !== undefined
        ? String(input.category).trim()
        : existing
          ? existing.category
          : prevPattern
            ? prevPattern.category
            : '';
    const summary =
      input.summary !== undefined
        ? String(input.summary).trim()
        : existing
          ? existing.summary
          : title;
    const symptom =
      input.symptom !== undefined
        ? String(input.symptom).trim()
        : existing
          ? existing.symptom
          : '';
    const solution =
      input.solution !== undefined
        ? String(input.solution).trim()
        : existing
          ? existing.solution
          : '';
    const relatedFiles =
      input.relatedFiles !== undefined
        ? normalizeTargetList(input.relatedFiles)
        : existing
          ? existing.relatedFiles || []
          : [];
    const tags =
      input.tags !== undefined
        ? normalizeStringList(input.tags)
        : existing
          ? existing.tags || []
          : [];

    let version = existing ? Number(existing.version) || 1 : 1;
    let supersedesUid = existing ? existing.supersedesUid || null : null;

    if (prevPattern && (!existing || existing.uid !== prevPattern.uid)) {
      version = (Number(prevPattern.version) || 1) + 1;
      supersedesUid = prevPattern.uid;
    } else if (input.version !== undefined) {
      version = Number(input.version) || 1;
    }

    const uid = existing ? existing.uid : input.uid ? String(input.uid).trim() : generateUlid();
    const usedCodes = new Set(patterns.map((p) => String((p && p.code) || '').toUpperCase()));
    let code;
    if (existing) {
      code = input.code ? canonicalPatternCode(input.code) : existing.code;
    } else if (input.code) {
      code = canonicalPatternCode(input.code);
      if (prevPattern && String(prevPattern.code || '').toUpperCase() === code.toUpperCase()) {
        const prevIdx = patterns.findIndex((p) => p && p.uid === prevPattern.uid);
        if (prevIdx !== -1) {
          patterns[prevIdx] = {
            ...patterns[prevIdx],
            code: `${prevPattern.code}@v${prevPattern.version || 1}`,
          };
        }
      }
    } else {
      let candidate = generateShortCode('P');
      let attempts = 0;
      while (usedCodes.has(candidate.toUpperCase()) && attempts < 64) {
        candidate = generateShortCode('P');
        attempts += 1;
      }
      code = candidate;
    }

    const saved = {
      uid,
      code,
      category,
      title,
      summary,
      symptom,
      solution,
      relatedFiles,
      tags,
      version,
      supersedesUid,
      archivedAt:
        input.archivedAt !== undefined ? input.archivedAt : existing ? existing.archivedAt || null : null,
      lastAccessedAt:
        input.lastAccessedAt !== undefined
          ? input.lastAccessedAt
          : existing
            ? existing.lastAccessedAt || null
            : null,
      accessCount:
        input.accessCount !== undefined
          ? Number(input.accessCount) || 0
          : existing
            ? Number(existing.accessCount) || 0
            : 0,
      scope: 'global',
      author:
        input.author !== undefined
          ? String(input.author).trim()
          : existing
            ? existing.author || ''
            : this.defaultAuthor,
      provenance: input.provenance || (existing ? existing.provenance || 'user' : 'user'),
      createdAt: input.createdAt || (existing ? existing.createdAt : now),
      updatedAt: input.updatedAt || now,
      deletedAt:
        input.deletedAt !== undefined ? input.deletedAt : existing ? existing.deletedAt || null : null,
    };

    if (existingIdx !== -1) {
      patterns[existingIdx] = saved;
    } else {
      patterns.push(saved);
    }

    this._writeJsonStore(patterns);
    return saved;
  }

  deletePattern(idOrCode, options = {}) {
    const lang = options.lang || this.lang || DEFAULT_LANGUAGE;
    if (!this.exists()) {
      throw new Error(t('dbCli.notFound', { id: idOrCode }, lang));
    }

    if (this.useSqlite) {
      const provider = this._openSqliteProviderForWrite();
      return provider.deletePattern(idOrCode, { ...options, lang });
    }

    const found = this.getPattern(idOrCode);
    if (!found || found.deletedAt) {
      throw new Error(t('dbCli.notFound', { id: idOrCode }, lang));
    }

    const patterns = this._readJsonStore();
    const idx = patterns.findIndex((p) => p && p.uid === found.uid);
    if (idx === -1) {
      throw new Error(t('dbCli.notFound', { id: idOrCode }, lang));
    }

    const now = options.deletedAt || new Date().toISOString();
    const deleted = {
      ...patterns[idx],
      updatedAt: now,
      deletedAt: now,
    };
    patterns[idx] = deleted;
    this._writeJsonStore(patterns);
    return deleted;
  }

  search(query, { limit = 10, tokenBudget = 0, unlimited = false } = {}) {
    const raw = String(query || '').trim();
    if (!raw || !this.exists()) return [];

    const sqliteProvider = this._openSqliteProviderReadOnlyIfExists();
    if (sqliteProvider) {
      return sqliteProvider.search(raw, { kind: 'pattern', limit, tokenBudget, unlimited });
    }

    const rawLower = raw.toLowerCase();
    const tokens = tokenizeSearchQuery(raw);
    const maxLimit = unlimited ? Infinity : Math.max(1, Math.min(100, Number(limit) || 10));
    const budget = Math.max(0, Number(tokenBudget) || 0);

    const activePatterns = this.listPatterns({ includeSuperseded: false, includeArchived: false });
    const scored = [];

    for (const p of activePatterns) {
      const score = scoreSearchRecord(tokens, rawLower, 'pattern', p);
      if (score === null) continue;
      scored.push({
        uid: p.uid,
        kind: 'pattern',
        code: p.code,
        title: p.title,
        score,
        estimatedTokens: estimateSearchResultTokens('pattern', p),
        record: p,
      });
    }

    scored.sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      return String(a.code || '').localeCompare(String(b.code || ''));
    });

    const packed = [];
    let usedTokens = 0;
    for (const item of scored) {
      if (packed.length >= maxLimit) break;
      if (budget > 0 && usedTokens + item.estimatedTokens > budget) continue;
      usedTokens += item.estimatedTokens;
      packed.push(item);
    }
    return packed;
  }

  getStats() {
    if (!this.exists()) {
      return {
        provider: this.providerName,
        exists: false,
        path: this.storePath,
        globalDir: this.globalDir,
        dbSizeBytes: 0,
        patterns: { total: 0, active: 0, superseded: 0, archived: 0 },
      };
    }

    const sqliteProvider = this._openSqliteProviderReadOnlyIfExists();
    if (sqliteProvider) {
      const st = sqliteProvider.getStats();
      return {
        provider: 'sqlite',
        exists: true,
        path: this.dbPath,
        globalDir: this.globalDir,
        dbSizeBytes: st.dbSizeBytes || 0,
        patterns: st.patterns,
      };
    }

    const all = this._readJsonStore().filter((p) => p && !p.deletedAt);
    const supersededUids = new Set(all.filter((p) => p.supersedesUid).map((p) => p.supersedesUid));
    const superseded = all.filter((p) => supersededUids.has(p.uid)).length;
    const archived = all.filter((p) => Boolean(p.archivedAt)).length;
    let sizeBytes = 0;
    try {
      if (fs.existsSync(this.jsonPath)) sizeBytes = fs.statSync(this.jsonPath).size;
    } catch (_) {}

    return {
      provider: 'json',
      exists: true,
      path: this.jsonPath,
      globalDir: this.globalDir,
      dbSizeBytes: sizeBytes,
      patterns: {
        total: all.length,
        active: Math.max(0, all.length - superseded - archived),
        superseded,
        archived,
      },
    };
  }
}

function openGlobalStore(options = {}) {
  return new GlobalStore(options);
}

/**
 * 검색 범위 플래그(--all-projects, --global, --include-global, --scope)를 정규화한다.
 */
function normalizeSearchScope(rawScope, flags = {}) {
  if (flags['all-projects'] || flags.allProjects) {
    return { searchScope: 'all', includeGlobal: true };
  }
  if (flags.global) {
    return { searchScope: 'global', includeGlobal: true };
  }

  const explicitIncludeGlobal = Boolean(flags['include-global'] || flags.includeGlobal);
  if (rawScope === undefined || rawScope === null || String(rawScope).trim() === '') {
    return {
      searchScope: 'project',
      includeGlobal: explicitIncludeGlobal,
    };
  }

  const norm = String(rawScope).trim().toLowerCase();
  if (norm === 'project' || norm === 'local') {
    return { searchScope: 'project', includeGlobal: explicitIncludeGlobal };
  }
  if (norm === 'project+global') {
    return { searchScope: 'project', includeGlobal: true };
  }
  if (norm === 'global') {
    return { searchScope: 'global', includeGlobal: true };
  }
  if (norm === 'all' || norm === 'all-projects' || norm === 'cross-project') {
    return { searchScope: 'all', includeGlobal: true };
  }

  throw new Error(t('dbCli.invalidSearchScope', { scope: rawScope }, flags.lang || DEFAULT_LANGUAGE));
}

function matchesProjectFilter(projectFilter, projectId, projectName) {
  if (!projectFilter || !String(projectFilter).trim()) return true;
  const needle = String(projectFilter).trim().toLowerCase();
  const idLower = String(projectId || '').toLowerCase();
  const nameLower = String(projectName || '').toLowerCase();
  return (
    idLower === needle ||
    nameLower === needle ||
    idLower.includes(needle) ||
    nameLower.includes(needle)
  );
}

/**
 * 단일 프로젝트 미러 스냅샷에서 삭제·아카이브·구버전 대체 레코드를 제외하고 검색한다.
 */
function searchMirrorSnapshot(snapshot, manifest, query, { kind = 'all', limit = 50, unlimited = false } = {}) {
  const raw = String(query || '').trim();
  if (!raw || !snapshot || typeof snapshot !== 'object') return [];

  const rawLower = raw.toLowerCase();
  const tokens = tokenizeSearchQuery(raw);
  const normKind = normalizeSearchKind(kind);
  const maxLimit = unlimited ? Infinity : Math.max(1, Math.min(200, Number(limit) || 50));

  const projectId = (manifest && manifest.projectId) || snapshot.projectId || 'mirror';
  const projectName = (manifest && manifest.projectName) || projectId;
  const projectPath = (manifest && manifest.projectPath) || null;

  const candidates = [];

  if (normKind === 'all' || normKind === 'task') {
    const tasks = Array.isArray(snapshot.tasks) ? snapshot.tasks : [];
    for (const task of tasks) {
      if (!task || task.deletedAt || task.archivedAt) continue;
      const score = scoreSearchRecord(tokens, rawLower, 'task', task);
      if (score === null) continue;
      candidates.push({
        uid: task.uid,
        kind: 'task',
        code: task.code,
        title: task.title,
        score,
        estimatedTokens: estimateSearchResultTokens('task', task),
        source: 'mirror',
        projectId,
        projectName,
        projectPath,
        record: task,
      });
    }
  }

  if (normKind === 'all' || normKind === 'pattern') {
    const patterns = Array.isArray(snapshot.patterns) ? snapshot.patterns : [];
    const supersededUids = new Set(
      patterns
        .filter((p) => p && !p.deletedAt && p.supersedesUid)
        .map((p) => p.supersedesUid)
    );
    for (const pattern of patterns) {
      if (!pattern || pattern.deletedAt || pattern.archivedAt) continue;
      if (supersededUids.has(pattern.uid)) continue;
      const score = scoreSearchRecord(tokens, rawLower, 'pattern', pattern);
      if (score === null) continue;
      candidates.push({
        uid: pattern.uid,
        kind: 'pattern',
        code: pattern.code,
        title: pattern.title,
        score,
        estimatedTokens: estimateSearchResultTokens('pattern', pattern),
        source: 'mirror',
        projectId,
        projectName,
        projectPath,
        record: pattern,
      });
    }
  }

  if (normKind === 'all' || normKind === 'adr') {
    const adrs = Array.isArray(snapshot.adrs) ? snapshot.adrs : [];
    for (const adr of adrs) {
      if (!adr || adr.deletedAt) continue;
      const score = scoreSearchRecord(tokens, rawLower, 'adr', adr);
      if (score === null) continue;
      candidates.push({
        uid: adr.uid,
        kind: 'adr',
        code: adr.code,
        title: adr.title,
        score,
        estimatedTokens: estimateSearchResultTokens('adr', adr),
        source: 'mirror',
        projectId,
        projectName,
        projectPath,
        record: adr,
      });
    }
  }

  candidates.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    return String(a.code || '').localeCompare(String(b.code || ''));
  });
  return candidates.slice(0, maxLimit);
}

const SOURCE_PRIORITY = {
  project: 0,
  global: 1,
  mirror: 2,
};

/**
 * 데몬 없이 현재 프로젝트 + ~/.acm/global/ + ~/.acm/mirrors/* 를 범위별로 통합 검색한다.
 */
function searchAcrossScopes(rootDir, query, options = {}) {
  const rawQuery = String(query || '').trim();
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const env = options.env || process.env;
  const effConfig = options.config || loadConfig(resolvedRoot);
  const normKind = normalizeSearchKind(options.kind || 'all');
  // options.unlimited: 뷰어처럼 결과를 화면에서 나눠 보여 주는 호출만 상한 없이 모든 일치 결과를 받는다.
  const unlimited = Boolean(options.unlimited);
  const maxLimit = unlimited ? Infinity : Math.max(1, Math.min(100, Number(options.limit) || 10));
  const budget = Math.max(0, Number(options.tokenBudget) || 0);
  const searchScope = options.searchScope || 'project';
  const includeGlobal = searchScope !== 'project' || Boolean(options.includeGlobal);
  const projectFilter = options.projectFilter ? String(options.projectFilter).trim() : null;

  if (!rawQuery) {
    return {
      provider: (effConfig.storage && effConfig.storage.provider) || 'sqlite',
      searchScope,
      includeGlobal,
      query: rawQuery,
      count: 0,
      results: [],
      sources: {
        searchedProject: false,
        searchedGlobal: false,
        searchedMirrors: 0,
        skippedMirrors: 0,
      },
    };
  }

  // 기본 단일 프로젝트 검색 경로는 기존 동작과 100% 호환 유지
  if (searchScope === 'project' && !includeGlobal && !projectFilter) {
    const ownStore = !options.store;
    const store =
      options.store ||
      createMemoryStore(resolvedRoot, {
        config: effConfig,
        lang: options.lang,
        skipProjection: true,
      });
    try {
      const results = store.search(rawQuery, {
        kind: normKind,
        limit: maxLimit,
        tokenBudget: budget,
        unlimited,
      });
      return {
        provider: store.providerName,
        searchScope: 'project',
        includeGlobal: false,
        query: rawQuery,
        count: results.length,
        results,
        sources: {
          searchedProject: true,
          searchedGlobal: false,
          searchedMirrors: 0,
          skippedMirrors: 0,
        },
      };
    } finally {
      if (ownStore && store && typeof store.close === 'function') {
        store.close();
      }
    }
  }

  if (searchScope === 'global') {
    const gs =
      options.globalStore ||
      openGlobalStore({
        env,
        globalDir: options.globalDir,
        forceJsonFallback: Boolean(options.forceJsonFallback),
        lang: options.lang,
      });
    const ownGlobal = !options.globalStore;
    try {
      if (normKind !== 'all' && normKind !== 'pattern') {
        return {
          provider: gs.providerName,
          searchScope: 'global',
          includeGlobal: true,
          query: rawQuery,
          count: 0,
          results: [],
          sources: {
            searchedProject: false,
            searchedGlobal: true,
            searchedMirrors: 0,
            skippedMirrors: 0,
          },
        };
      }
      const rawResults = gs.search(rawQuery, { limit: maxLimit, tokenBudget: budget, unlimited });
      const results = rawResults.map((item) => ({
        ...item,
        source: 'global',
        projectId: 'global',
        projectName: 'global',
        projectPath: gs.globalDir,
      }));
      return {
        provider: gs.providerName,
        searchScope: 'global',
        includeGlobal: true,
        query: rawQuery,
        count: results.length,
        results,
        sources: {
          searchedProject: false,
          searchedGlobal: true,
          searchedMirrors: 0,
          skippedMirrors: 0,
        },
      };
    } finally {
      if (ownGlobal) gs.close();
    }
  }

  // searchScope === 'all' 또는 (searchScope === 'project' && includeGlobal)
  const rawLower = rawQuery.toLowerCase();
  const tokens = tokenizeSearchQuery(rawQuery);
  const perSourceLimit = Math.max(maxLimit * 3, 50);
  const candidates = [];
  const sources = {
    searchedProject: false,
    searchedGlobal: false,
    searchedMirrors: 0,
    skippedMirrors: 0,
  };

  let currentIdentity = null;
  const hasWorkspace = Boolean(options.store) || isAcmWorkspace(resolvedRoot);
  if (hasWorkspace) {
    currentIdentity = resolveMirrorProjectId(resolvedRoot, effConfig);
    const projectName = path.basename(resolvedRoot) || currentIdentity.projectId;
    if (matchesProjectFilter(projectFilter, currentIdentity.projectId, projectName)) {
      const ownStore = !options.store;
      const store =
        options.store ||
        createMemoryStore(resolvedRoot, {
          config: effConfig,
          lang: options.lang,
          skipProjection: true,
        });
      try {
        sources.searchedProject = true;
        const projHits = store.search(rawQuery, {
          kind: normKind,
          limit: perSourceLimit,
          tokenBudget: 0,
          unlimited,
        });
        for (const hit of projHits) {
          const unified = scoreSearchRecord(tokens, rawLower, hit.kind, hit.record);
          candidates.push({
            ...hit,
            score: unified !== null ? unified : hit.score,
            estimatedTokens:
              hit.estimatedTokens || estimateSearchResultTokens(hit.kind, hit.record),
            source: 'project',
            projectId: currentIdentity.projectId,
            projectName,
            projectPath: resolvedRoot,
          });
        }
      } finally {
        if (ownStore && store && typeof store.close === 'function') {
          store.close();
        }
      }
    }
  }

  if (
    (normKind === 'all' || normKind === 'pattern') &&
    matchesProjectFilter(projectFilter, 'global', 'global')
  ) {
    const gs =
      options.globalStore ||
      openGlobalStore({
        env,
        globalDir: options.globalDir,
        forceJsonFallback: Boolean(options.forceJsonFallback),
        lang: options.lang,
      });
    const ownGlobal = !options.globalStore;
    try {
      sources.searchedGlobal = true;
      const globalHits = gs.search(rawQuery, { limit: perSourceLimit, tokenBudget: 0, unlimited });
      for (const hit of globalHits) {
        const unified = scoreSearchRecord(tokens, rawLower, 'pattern', hit.record);
        candidates.push({
          ...hit,
          score: unified !== null ? unified : hit.score,
          estimatedTokens:
            hit.estimatedTokens || estimateSearchResultTokens('pattern', hit.record),
          source: 'global',
          projectId: 'global',
          projectName: 'global',
          projectPath: gs.globalDir,
        });
      }
    } finally {
      if (ownGlobal) gs.close();
    }
  }

  if (searchScope === 'all') {
    const { mirrors, skippedCount } = iterateMirrorSnapshots({ config: effConfig, env });
    sources.skippedMirrors = skippedCount;

    for (const mirrorEntry of mirrors) {
      if (
        sources.searchedProject &&
        currentIdentity &&
        (mirrorEntry.projectId === currentIdentity.projectId ||
          (mirrorEntry.normalizedPathKey &&
            mirrorEntry.normalizedPathKey === currentIdentity.normalizedPathKey))
      ) {
        continue;
      }
      if (
        !matchesProjectFilter(
          projectFilter,
          mirrorEntry.projectId,
          mirrorEntry.projectName
        )
      ) {
        continue;
      }
      sources.searchedMirrors += 1;
      const mirrorHits = searchMirrorSnapshot(mirrorEntry.snapshot, mirrorEntry.manifest, rawQuery, {
        kind: normKind,
        limit: perSourceLimit,
        unlimited,
      });
      candidates.push(...mirrorHits);
    }
  }

  // UID 기준 중복 제거 (우선순위: project > global > mirror)
  const dedupedByUid = new Map();
  for (const item of candidates) {
    const key = item.uid || `${item.projectId}:${item.kind}:${item.code}`;
    const existing = dedupedByUid.get(key);
    if (!existing) {
      dedupedByUid.set(key, item);
      continue;
    }
    const pNew = SOURCE_PRIORITY[item.source] ?? 99;
    const pOld = SOURCE_PRIORITY[existing.source] ?? 99;
    if (pNew < pOld || (pNew === pOld && item.score < existing.score)) {
      dedupedByUid.set(key, item);
    }
  }

  const sorted = Array.from(dedupedByUid.values()).sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    const pa = SOURCE_PRIORITY[a.source] ?? 99;
    const pb = SOURCE_PRIORITY[b.source] ?? 99;
    if (pa !== pb) return pa - pb;
    const ua = String((a.record && (a.record.updatedAt || a.record.createdAt)) || '');
    const ub = String((b.record && (b.record.updatedAt || b.record.createdAt)) || '');
    if (ua !== ub) return ub.localeCompare(ua);
    return String(a.code || '').localeCompare(String(b.code || ''));
  });

  const packed = [];
  let usedTokens = 0;
  for (const item of sorted) {
    if (packed.length >= maxLimit) break;
    const est = item.estimatedTokens || estimateSearchResultTokens(item.kind, item.record);
    if (budget > 0 && usedTokens + est > budget) continue;
    usedTokens += est;
    packed.push({ ...item, estimatedTokens: est });
  }

  return {
    provider: (effConfig.storage && effConfig.storage.provider) || 'sqlite',
    searchScope,
    includeGlobal: true,
    query: rawQuery,
    count: packed.length,
    results: packed,
    sources,
  };
}

/**
 * 프로젝트 / ~/.acm/global/ / 미러 범위에 따라 패턴 목록을 조회한다.
 */
function listPatternsAcrossScopes(rootDir, options = {}) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const env = options.env || process.env;
  const effConfig = options.config || loadConfig(resolvedRoot);
  const scope = options.scope || 'project';
  const allProjects = Boolean(options.allProjects);
  const category = options.category;
  const includeSuperseded = Boolean(options.includeSuperseded);
  const projectFilter = options.projectFilter ? String(options.projectFilter).trim() : null;

  const includeProject = scope === 'project' || scope === 'all' || allProjects;
  const includeGlobal = scope === 'global' || scope === 'all' || allProjects;
  const includeMirrors = allProjects;

  const patterns = [];
  const sources = {
    project: 0,
    global: 0,
    mirrors: 0,
  };
  let providerName = (effConfig.storage && effConfig.storage.provider) || 'sqlite';
  let currentIdentity = null;

  if (includeProject && (options.store || isAcmWorkspace(resolvedRoot))) {
    currentIdentity = resolveMirrorProjectId(resolvedRoot, effConfig);
    const projectName = path.basename(resolvedRoot) || currentIdentity.projectId;
    if (matchesProjectFilter(projectFilter, currentIdentity.projectId, projectName)) {
      const ownStore = !options.store;
      const store =
        options.store ||
        createMemoryStore(resolvedRoot, {
          config: effConfig,
          lang: options.lang,
          skipProjection: true,
        });
      try {
        providerName = store.providerName;
        const projPatterns = store.listPatterns({ category, includeSuperseded });
        for (const p of projPatterns) {
          patterns.push(
            scope === 'project' && !allProjects
              ? p
              : {
                  ...p,
                  source: 'project',
                  projectId: currentIdentity.projectId,
                  projectName,
                  projectPath: resolvedRoot,
                }
          );
          sources.project += 1;
        }
      } finally {
        if (ownStore && store && typeof store.close === 'function') {
          store.close();
        }
      }
    }
  }

  if (includeGlobal && matchesProjectFilter(projectFilter, 'global', 'global')) {
    const gs =
      options.globalStore ||
      openGlobalStore({
        env,
        globalDir: options.globalDir,
        forceJsonFallback: Boolean(options.forceJsonFallback),
        lang: options.lang,
      });
    const ownGlobal = !options.globalStore;
    try {
      if (scope === 'global' && !allProjects) {
        providerName = gs.providerName;
      }
      const gPatterns = gs.listPatterns({ category, includeSuperseded });
      for (const p of gPatterns) {
        patterns.push({
          ...p,
          source: 'global',
          projectId: 'global',
          projectName: 'global',
          projectPath: gs.globalDir,
        });
        sources.global += 1;
      }
    } finally {
      if (ownGlobal) gs.close();
    }
  }

  if (includeMirrors) {
    const { mirrors } = iterateMirrorSnapshots({ config: effConfig, env });
    const catNeedle = category ? String(category).trim().toLowerCase() : '';
    for (const mirrorEntry of mirrors) {
      if (
        sources.project > 0 &&
        currentIdentity &&
        (mirrorEntry.projectId === currentIdentity.projectId ||
          (mirrorEntry.normalizedPathKey &&
            mirrorEntry.normalizedPathKey === currentIdentity.normalizedPathKey))
      ) {
        continue;
      }
      if (
        !matchesProjectFilter(
          projectFilter,
          mirrorEntry.projectId,
          mirrorEntry.projectName
        )
      ) {
        continue;
      }
      const rawPatterns = Array.isArray(mirrorEntry.snapshot && mirrorEntry.snapshot.patterns)
        ? mirrorEntry.snapshot.patterns
        : [];
      const supersededUids = new Set(
        rawPatterns
          .filter((p) => p && !p.deletedAt && p.supersedesUid)
          .map((p) => p.supersedesUid)
      );
      for (const p of rawPatterns) {
        if (!p || p.deletedAt || p.archivedAt) continue;
        if (!includeSuperseded && supersededUids.has(p.uid)) continue;
        if (catNeedle && !String(p.category || '').toLowerCase().includes(catNeedle)) continue;
        patterns.push({
          ...p,
          source: 'mirror',
          projectId: mirrorEntry.projectId,
          projectName: mirrorEntry.projectName,
          projectPath: mirrorEntry.projectPath,
        });
        sources.mirrors += 1;
      }
    }
  }

  return {
    provider: providerName,
    scope: allProjects ? 'all' : scope,
    count: patterns.length,
    patterns,
    sources,
  };
}

/**
 * --external-db CLI 옵션(true/'auto'/파일 경로/디렉터리 경로/~/)을 정규화된 외부 DB 경로로 해석한다.
 */
function resolveExternalDbOption(targetDir, rawExternalDb, options = {}) {
  if (rawExternalDb === undefined || rawExternalDb === null || rawExternalDb === false) {
    return null;
  }

  const resolvedTarget = path.resolve(targetDir || process.cwd());
  const config = options.config || null;
  const env = options.env || process.env;
  const cwd = options.cwd ? path.resolve(options.cwd) : process.cwd();

  if (rawExternalDb === true) {
    const def = resolveDefaultExternalDbPath(resolvedTarget, config, env);
    return { ...def, isAuto: true };
  }

  const rawStr = String(rawExternalDb).trim();
  if (!rawStr || rawStr.toLowerCase() === 'auto' || rawStr.toLowerCase() === 'external') {
    const def = resolveDefaultExternalDbPath(resolvedTarget, config, env);
    return { ...def, isAuto: true };
  }

  const check = validateDbPath(rawStr);
  if (!check.valid) {
    throw new Error(check.error);
  }
  if (check.mode === 'default') {
    throw new Error('Specify a concrete external file/directory path or omit value for default ~/.acm/projects/<projectId>/memory.db');
  }

  const identity = resolveMirrorProjectId(resolvedTarget, config);
  const expanded =
    rawStr === '~' || rawStr.startsWith('~/') || rawStr.startsWith('~\\')
      ? expandHomePath(rawStr)
      : path.resolve(cwd, rawStr);

  const endsWithSep = rawStr.endsWith('/') || rawStr.endsWith('\\');
  let isDir = false;
  try {
    isDir = fs.existsSync(expanded) && fs.statSync(expanded).isDirectory();
  } catch (_) {}

  const finalPath =
    endsWithSep || isDir
      ? path.join(expanded, identity.projectId, 'memory.db')
      : expanded;

  return {
    projectId: identity.projectId,
    identitySource: identity.source,
    dbPath: finalPath,
    isAuto: false,
  };
}

module.exports = {
  GLOBAL_PATTERN_SCHEMA_VERSION,
  GlobalStore,
  openGlobalStore,
  shouldAllowImplicitGlobalFallback,
  normalizeSearchScope,
  tokenizeSearchQuery,
  scoreSearchRecord,
  estimateSearchResultTokens,
  searchMirrorSnapshot,
  searchAcrossScopes,
  listPatternsAcrossScopes,
  resolveExternalDbOption,
};
