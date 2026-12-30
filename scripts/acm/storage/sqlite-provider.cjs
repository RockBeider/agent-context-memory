/**
 * scripts/storage/sqlite-provider.cjs
 *
 * Local-first storage provider backed by Node.js built-in node:sqlite (DatabaseSync) + FTS5 (bm25).
 */

const fs = require('fs');
const path = require('path');
const launchable = task => task && !task.deletedAt && !task.archivedAt &&
  ['todo', 'paused', 'in_progress'].includes(task.status);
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
  normalizeTaskStatus,
  toDisplayStatus,
  normalizePushState,
} = require('./id-utils.cjs');
const {
  isNodeSqliteAvailable,
  loadNodeSqlite,
  loadConfig,
  resolveStoragePath,
  resolveDbPath,
  isExternalDbPath,
  resolveDefaultAuthor,
  normalizeRetentionConfig,
  realDir,
} = require('./config.cjs');
const {
  isTaskDeletable,
  assertNoOpenSubtasks,
  shouldEnforceSubtaskGuard,
  findOpenSubtasks,
  assertDoneTransitionAllowed,
  normalizeCompletionType,
  resolveCompletionRequest,
} = require('./task-hygiene.cjs');
const { t, resolveLanguage, DEFAULT_LANGUAGE } = require('../i18n.cjs');
const { resolveInitialPushState } = require('../push-state.cjs');

const SCHEMA_VERSION = '3';
const KNOWLEDGE_USAGE_EVENTS = ['search', 'suggest', 'open'];
const KNOWLEDGE_TABLES = { pattern: 'patterns', adr: 'adrs' };

function normalizeStringArray(value) {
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

function normalizeTargetArray(value) {
  return Array.from(
    new Set(
      normalizeStringArray(value).map((p) =>
        p.replace(/^`|`$/g, '').trim().replace(/\\/g, '/')
      )
    )
  ).filter(Boolean);
}

function parseJsonArraySafe(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

const BUSY_TIMEOUT_MS = 5000;
const SQLITE_BUSY = 5;
const SQLITE_READONLY = 8;
const SQLITE_CANTOPEN = 14;
const STORAGE_NOT_WRITABLE_ERROR_CODE = 'STORAGE_NOT_WRITABLE';

/**
 * Escapes tokens for FTS5 MATCH queries to prevent syntax errors from -, ., /, :, or quotes.
 * 조사가 붙은 단어도 찾도록 한글 두 글자 이상으로 끝나는 단어는 접두 검색식을 함께 만든다.
 * 한 글자와 영문은 접두로 늘어나는 결과가 대부분 다른 단어라 제외한다.
 * 영문이 든 단어는 findAttachedTerms가 돌려준 색인 단어(db → db를, db가)만 검색식에 더한다.
 * @param {(term: string) => string[]} [findAttachedTerms] 소문자 단어 바로 뒤에 한글이 붙은 색인 단어를 찾는 함수
 */
function buildFtsQueries(rawQuery, findAttachedTerms = () => []) {
  const cleaned = String(rawQuery || '').trim();
  const none = { andQuery: null, orQuery: null, prefixAndQuery: null, prefixOrQuery: null };
  if (!cleaned) return none;

  const rawTokens = cleaned.split(/\s+/).filter(Boolean);
  const validTokens = rawTokens.filter((tok) => /[\p{L}\p{N}]/u.test(tok));
  if (validTokens.length === 0) return none;

  const quote = (text) => `"${text.replace(/"/g, '""')}"`;
  const quoted = validTokens.map(quote);
  const prefixed = quoted.map((q, i) => {
    const tok = validTokens[i];
    if (/[가-힣]{2}[^\p{L}\p{N}]*$/u.test(tok)) return q + '*';
    // 숫자만 있는 검색어는 1개, 1건처럼 단위가 붙은 결과가 늘어나 제외한다.
    const last = /[\p{L}\p{N}]*[a-z0-9](?=[^\p{L}\p{N}]*$)/iu.exec(tok);
    if (!last || !/[a-z]/i.test(tok)) return q;
    const attached = findAttachedTerms(last[0].toLowerCase());
    if (attached.length === 0) return q;
    const head = tok.slice(0, last.index);
    return `(${[q, ...attached.map((term) => quote(head + term))].join(' OR ')})`;
  });
  const hasPrefix = prefixed.some((q, i) => q !== quoted[i]);
  return {
    andQuery: quoted.join(' AND '),
    orQuery: quoted.length > 1 ? quoted.join(' OR ') : null,
    prefixAndQuery: hasPrefix ? prefixed.join(' AND ') : null,
    prefixOrQuery: hasPrefix && quoted.length > 1 ? prefixed.join(' OR ') : null,
  };
}

function normalizeSearchKind(kind) {
  if (!kind) return 'all';
  const k = String(kind).trim().toLowerCase();
  if (k === 'tasks' || k === 'task') return 'task';
  if (k === 'patterns' || k === 'pattern') return 'pattern';
  if (k === 'adrs' || k === 'adr' || k === 'changelog') return 'adr';
  return 'all';
}

function canonicalCodeInput(rawCode, prefix) {
  if (!rawCode) return null;
  const parsed = parseCode(rawCode, prefix);
  if (parsed) return parsed.code;
  return String(rawCode).trim().toUpperCase();
}

function canonicalTaskCodeInput(rawCode) {
  return canonicalCodeInput(rawCode, 'TSK');
}

function canonicalPatternCodeInput(rawCode) {
  return canonicalCodeInput(rawCode, 'P');
}

function canonicalAdrCodeInput(rawCode) {
  return canonicalCodeInput(rawCode, 'LOG');
}

/**
 * Validates that transitioning to [Ready] includes all 3 required elements (purpose/results/targets).
 */
function validateReadyTask(task, lang = DEFAULT_LANGUAGE) {
  if (normalizeTaskStatus(task.status) !== 'ready') return;

  const missing = [];
  if (!task.purpose || typeof task.purpose !== 'string' || !task.purpose.trim()) {
    missing.push(t('storage.readyMissingPurpose', {}, lang));
  }
  const results = normalizeStringArray(task.results);
  if (results.length === 0) {
    missing.push(t('storage.readyMissingResults', {}, lang));
  }
  const targets = normalizeTargetArray(task.targets);
  if (targets.length === 0) {
    missing.push(t('storage.readyMissingTargets', {}, lang));
  }

  if (missing.length > 0) {
    throw new Error(t('storage.readyValidationError', { missing: missing.join(', ') }, lang));
  }
}

function hydrateTask(row) {
  if (!row) return null;
  return {
    uid: row.uid,
    code: row.code,
    title: row.title,
    status: row.status,
    purpose: row.purpose || '',
    results: parseJsonArraySafe(row.results_json),
    targets: parseJsonArraySafe(row.targets_json),
    owner: row.owner || '',
    groupName: row.group_name || '',
    parentUid: row.parent_uid || null,
    sortOrder:
      row.sort_order !== null && row.sort_order !== undefined ? normalizeSortOrder(row.sort_order) : null,
    leaseOwner: row.lease_owner || null,
    leaseExpiresAt: row.lease_expires_at || null,
    commitSha: row.commit_sha || null,
    pushState: normalizePushState(row.push_state),
    pushedAt: row.pushed_at || null,
    completionType: normalizeCompletionType(row.completion_type),
    completionReason: row.completion_reason || null,
    completedAt: row.completed_at || null,
    archivedAt: row.archived_at || null,
    scope: row.scope || 'local',
    provenance: row.provenance || 'user',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at || null,
  };
}

function hydratePattern(row) {
  if (!row) return null;
  return {
    uid: row.uid,
    code: row.code,
    category: row.category || '',
    title: row.title,
    summary: row.summary || '',
    symptom: row.symptom || '',
    solution: row.solution || '',
    relatedFiles: parseJsonArraySafe(row.related_files_json),
    tags: parseJsonArraySafe(row.tags_json),
    version: Number(row.version) || 1,
    supersedesUid: row.supersedes_uid || null,
    archivedAt: row.archived_at || null,
    lastAccessedAt: row.last_accessed_at || null,
    accessCount: Number(row.access_count) || 0,
    scope: row.scope || 'shared',
    author: row.author || '',
    provenance: row.provenance || 'user',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at || null,
  };
}

function hydrateAdr(row) {
  if (!row) return null;
  return {
    uid: row.uid,
    code: row.code,
    date: row.date,
    title: row.title,
    summary: row.summary || '',
    relatedArea: row.related_area || '',
    relatedTaskCode: row.related_task_code || '',
    branch: row.branch || '',
    context: row.context || '',
    decision: row.decision || '',
    impact: row.impact || '',
    status: row.status || 'accepted',
    scope: row.scope || 'shared',
    author: row.author || '',
    provenance: row.provenance || 'user',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at || null,
  };
}

class SqliteProvider {
  constructor(rootDir, options = {}) {
    if (!isNodeSqliteAvailable()) {
      throw new Error(t('storage.sqliteRequired', { version: process.version }));
    }

    this.rootDir = path.resolve(rootDir || process.cwd());
    this.config = options.config || loadConfig(this.rootDir);
    this.dbPath = options.dbPath
      ? resolveStoragePath(this.rootDir, options.dbPath)
      : resolveDbPath(this.rootDir, this.config);
    this.isExternalDb = isExternalDbPath(this.rootDir, this.dbPath);
    this.providerName = 'sqlite';
    this.db = null;
    this._inTx = false;
  }

  open() {
    if (this.db) return this;

    const dbDir = path.dirname(this.dbPath);
    if (this.isExternalDb) {
      fs.mkdirSync(dbDir, { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(dbDir, 0o700);
      } catch (_) {}
    } else {
      fs.mkdirSync(dbDir, { recursive: true });
    }
    const sqlite = loadNodeSqlite();
    if (!sqlite) {
      throw new Error(t('storage.sqliteRequired', { version: process.version }));
    }

    try {
      this.db = new sqlite.DatabaseSync(this.dbPath);
      this.db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
      this._enableWal();
      this.db.exec('PRAGMA foreign_keys = ON;');
      // 여러 프로세스가 동시에 열어도 테이블 생성과 열 추가는 한 프로세스씩 처리한다.
      this._runInTx(() => this._initSchema());
    } catch (err) {
      // 초기화가 덜 된 연결을 남기면 다음 호출이 그대로 쓰게 된다.
      try {
        this.close();
      } catch (_) {}
      // WAL 파일을 만들 수 없으면 조회도 실패한다. 에이전트 샌드박스가 .agents를 읽기 전용으로 막는 경우가 많다.
      if ([SQLITE_READONLY, SQLITE_CANTOPEN].includes(err.errcode & 0xff)) {
        const message = t('storage.notWritable', { dbPath: this.dbPath, dir: dbDir, detail: err.message }, resolveLanguage(this.rootDir));
        throw Object.assign(new Error(message, { cause: err }), { code: STORAGE_NOT_WRITABLE_ERROR_CODE, errcode: err.errcode });
      }
      throw err;
    }
    return this;
  }

  /** WAL 전환은 busy_timeout을 따르지 않고 바로 SQLITE_BUSY로 실패할 수 있어 직접 재시도한다. */
  _enableWal() {
    const deadline = Date.now() + BUSY_TIMEOUT_MS;
    for (;;) {
      try {
        this.db.exec('PRAGMA journal_mode = WAL;');
        return;
      } catch (err) {
        if ((err.errcode & 0xff) !== SQLITE_BUSY || Date.now() >= deadline) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 + Math.random() * 20);
      }
    }
  }

  close() {
    if (this.db) {
      try {
        this.db.close();
      } finally {
        this.db = null;
      }
    }
  }

  _initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        uid TEXT PRIMARY KEY,
        code TEXT UNIQUE NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'todo',
        purpose TEXT NOT NULL DEFAULT '',
        results_json TEXT NOT NULL DEFAULT '[]',
        targets_json TEXT NOT NULL DEFAULT '[]',
        owner TEXT DEFAULT '',
        group_name TEXT DEFAULT '',
        parent_uid TEXT DEFAULT NULL,
        sort_order INTEGER DEFAULT NULL,
        lease_owner TEXT DEFAULT NULL,
        lease_expires_at TEXT DEFAULT NULL,
        commit_sha TEXT DEFAULT NULL,
        push_state TEXT DEFAULT NULL,
        pushed_at TEXT DEFAULT NULL,
        completion_type TEXT DEFAULT NULL,
        completion_reason TEXT DEFAULT NULL,
        completed_at TEXT DEFAULT NULL,
        archived_at TEXT DEFAULT NULL,
        scope TEXT NOT NULL DEFAULT 'local',
        provenance TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT DEFAULT NULL
      );

      CREATE TABLE IF NOT EXISTS patterns (
        uid TEXT PRIMARY KEY,
        code TEXT UNIQUE NOT NULL,
        category TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        symptom TEXT NOT NULL DEFAULT '',
        solution TEXT NOT NULL DEFAULT '',
        related_files_json TEXT NOT NULL DEFAULT '[]',
        tags_json TEXT NOT NULL DEFAULT '[]',
        version INTEGER NOT NULL DEFAULT 1,
        supersedes_uid TEXT DEFAULT NULL,
        archived_at TEXT DEFAULT NULL,
        last_accessed_at TEXT DEFAULT NULL,
        access_count INTEGER NOT NULL DEFAULT 0,
        scope TEXT NOT NULL DEFAULT 'shared',
        author TEXT DEFAULT '',
        provenance TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT DEFAULT NULL
      );

      CREATE TABLE IF NOT EXISTS adrs (
        uid TEXT PRIMARY KEY,
        code TEXT UNIQUE NOT NULL,
        date TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        related_area TEXT NOT NULL DEFAULT '',
        related_task_code TEXT DEFAULT '',
        branch TEXT DEFAULT '',
        context TEXT NOT NULL DEFAULT '',
        decision TEXT NOT NULL DEFAULT '',
        impact TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'accepted',
        scope TEXT NOT NULL DEFAULT 'shared',
        author TEXT DEFAULT '',
        provenance TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT DEFAULT NULL
      );

      -- 로컬 전용 확장. 동기화 스냅샷 형식과 버전은 유지한다.
      CREATE TABLE IF NOT EXISTS sessions (
        id INTEGER PRIMARY KEY,
        agent TEXT NOT NULL,
        session_id TEXT NOT NULL,
        cwd TEXT NOT NULL,
        transcript_path TEXT,
        started_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        ended_at TEXT,
        UNIQUE(agent, session_id)
      );
      -- replace 복원 시 tasks가 일시적으로 비므로 복원 완료 시 연결을 정리한다.
      CREATE TABLE IF NOT EXISTS mcp_activity (
        instance TEXT PRIMARY KEY, pid INTEGER NOT NULL, task_uid TEXT NOT NULL,
        label TEXT NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS session_launches (
        hash TEXT PRIMARY KEY, root TEXT NOT NULL, task_uid TEXT NOT NULL,
        agent TEXT NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS task_sessions (
        id INTEGER PRIMARY KEY,
        task_uid TEXT NOT NULL,
        session_key INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        source TEXT NOT NULL,
        started_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        ended_at TEXT
      );
      CREATE INDEX IF NOT EXISTS task_session_history ON task_sessions(task_uid, last_seen_at);
      CREATE INDEX IF NOT EXISTS task_session_key ON task_sessions(session_key);
      CREATE UNIQUE INDEX IF NOT EXISTS task_session_current ON task_sessions(session_key)
        WHERE ended_at IS NULL;

      CREATE TABLE IF NOT EXISTS session_checkpoints (
        task_uid TEXT NOT NULL,
        version INTEGER NOT NULL,
        link INTEGER REFERENCES task_sessions(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        revision TEXT,
        mode TEXT NOT NULL CHECK(mode IN ('light','balanced')),
        summary TEXT NOT NULL CHECK(length(CAST(summary AS BLOB)) <= 24576),
        excerpt TEXT NOT NULL CHECK(length(CAST(excerpt AS BLOB)) <= 1024),
        PRIMARY KEY(task_uid, version)
      );
      CREATE TABLE IF NOT EXISTS session_baselines (
        link INTEGER PRIMARY KEY REFERENCES task_sessions(id) ON DELETE CASCADE,
        state TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS session_events (
        id INTEGER PRIMARY KEY, link INTEGER NOT NULL REFERENCES task_sessions(id) ON DELETE CASCADE,
        observed TEXT NOT NULL, evidence TEXT NOT NULL, revision TEXT
      );
      CREATE INDEX IF NOT EXISTS session_events_link ON session_events(link);
      CREATE TABLE IF NOT EXISTS session_files (
        event INTEGER PRIMARY KEY REFERENCES session_events(id) ON DELETE CASCADE,
        path TEXT NOT NULL, action TEXT NOT NULL, confidence TEXT NOT NULL,
        previous TEXT, current TEXT, ranges TEXT NOT NULL, overlap INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS session_files_path ON session_files(path);
      CREATE TABLE IF NOT EXISTS session_artifacts (
        event INTEGER PRIMARY KEY REFERENCES session_files(event) ON DELETE CASCADE,
        kind TEXT NOT NULL
      );
      CREATE TRIGGER IF NOT EXISTS session_close_baseline AFTER UPDATE OF ended_at ON task_sessions
        WHEN NEW.ended_at IS NOT NULL BEGIN
          DELETE FROM session_baselines WHERE link=NEW.id;
        END;

      -- 다른 작업의 커밋에 함께 넣기로 한 ready 작업. 작업 트리에 묶인 정보라 동기화하지 않는다.
      CREATE TABLE IF NOT EXISTS commit_joins (
        task_uid TEXT PRIMARY KEY, target_uid TEXT NOT NULL, created_at TEXT NOT NULL
      );

      -- 패턴·ADR 활용 횟수. 조회가 동기화 대상을 바꾸지 않도록 기록 본문과 스냅샷에 넣지 않는다.
      CREATE TABLE IF NOT EXISTS knowledge_usage (
        uid TEXT PRIMARY KEY,
        search_count INTEGER NOT NULL DEFAULT 0, last_search_at TEXT,
        suggest_count INTEGER NOT NULL DEFAULT 0, last_suggest_at TEXT,
        open_count INTEGER NOT NULL DEFAULT 0, last_open_at TEXT
      );

      CREATE TABLE IF NOT EXISTS sync_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        direction TEXT NOT NULL,
        provider TEXT NOT NULL,
        commit_ref TEXT DEFAULT NULL,
        records_pushed INTEGER NOT NULL DEFAULT 0,
        records_pulled INTEGER NOT NULL DEFAULT 0,
        conflicts_resolved INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        uid UNINDEXED,
        kind UNINDEXED,
        code,
        title,
        body,
        tags,
        tokenize='unicode61'
      );

      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
      CREATE INDEX IF NOT EXISTS idx_tasks_updated ON tasks(updated_at);
      CREATE INDEX IF NOT EXISTS idx_patterns_supersedes ON patterns(supersedes_uid);
      CREATE INDEX IF NOT EXISTS idx_adrs_date ON adrs(date);
    `);

    this._migrateSchema();

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_tasks_archived ON tasks(archived_at);
      CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_uid);
      CREATE INDEX IF NOT EXISTS idx_patterns_archived ON patterns(archived_at);
    `);

    const upsertDefaultMeta = this.db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)');
    const defaults = [
      ['schema_version', SCHEMA_VERSION],
      ['workspace_id', generateUlid()],
      ['next_seq_tsk', '1'],
      ['next_seq_pat', '1'],
      ['next_seq_log', '1'],
      ['last_sync_commit', ''],
      ['knowledge_usage_since', new Date().toISOString()],
    ];
    for (const [k, v] of defaults) {
      upsertDefaultMeta.run(k, v);
    }
  }

  _ensureColumn(tableName, columnName, columnDef) {
    const cols = this.db.prepare(`PRAGMA table_info(${tableName})`).all();
    const exists = cols.some((col) => String(col.name).toLowerCase() === columnName.toLowerCase());
    if (!exists) {
      this.db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef};`);
    }
  }

  _migrateSchema() {
    this._ensureColumn('session_checkpoints', 'baseline', 'TEXT DEFAULT NULL');
    this._ensureColumn('sync_log', 'target', 'TEXT DEFAULT NULL');
    this._ensureColumn('tasks', 'archived_at', 'TEXT DEFAULT NULL');
    this._ensureColumn('tasks', 'parent_uid', 'TEXT DEFAULT NULL');
    this._ensureColumn('tasks', 'sort_order', 'INTEGER DEFAULT NULL');
    // 커밋 SHA의 원격 반영 여부(NULL: 해당 없음·레거시, 'pending': 푸시 대기, 'pushed': 원격 확인).
    // 기존 레코드는 채우지 않아 동기화 지문과 레거시 완료 표시를 그대로 유지한다.
    this._ensureColumn('tasks', 'push_state', 'TEXT DEFAULT NULL');
    this._ensureColumn('tasks', 'pushed_at', 'TEXT DEFAULT NULL');
    // 완료 유형(NULL: 레거시·미기록, 'commit' | 'manual' | 'parent')과 수동 완료 사유. 기존 레코드는 채우지 않는다.
    this._ensureColumn('tasks', 'completion_type', 'TEXT DEFAULT NULL');
    this._ensureColumn('tasks', 'completion_reason', 'TEXT DEFAULT NULL');
    this._ensureColumn('patterns', 'archived_at', 'TEXT DEFAULT NULL');
    this._ensureColumn('patterns', 'last_accessed_at', 'TEXT DEFAULT NULL');
    this._ensureColumn('patterns', 'access_count', 'INTEGER NOT NULL DEFAULT 0');
    this._ensureColumn('adrs', 'status', "TEXT NOT NULL DEFAULT 'accepted'");
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run('schema_version', SCHEMA_VERSION);
  }

  _runInTx(fn) {
    this.open();
    if (this._inTx) {
      return fn();
    }
    this._inTx = true;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch (_) {}
      throw err;
    } finally {
      this._inTx = false;
    }
  }

  _getMeta(key, fallback = '') {
    this.open();
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
    return row ? row.value : fallback;
  }

  _setMeta(key, value) {
    this.open();
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, String(value));
  }

  _getAllMeta() {
    this.open();
    const rows = this.db.prepare('SELECT key, value FROM meta').all();
    const result = {};
    for (const r of rows) {
      result[r.key] = r.value;
    }
    return result;
  }

  _syncFts(uid, kind, code, title, body, tags, isDeleted) {
    this.db.prepare('DELETE FROM memory_fts WHERE uid = ?').run(uid);
    if (!isDeleted) {
      this.db
        .prepare('INSERT INTO memory_fts (uid, kind, code, title, body, tags) VALUES (?, ?, ?, ?, ?, ?)')
        .run(uid, kind, code || '', title || '', body || '', tags || '');
    }
  }

  _allocateCode(tableName, prefix) {
    const checkStmt = this.db.prepare(`SELECT 1 FROM ${tableName} WHERE UPPER(code) = ?`);
    for (let attempt = 0; attempt < 64; attempt++) {
      const candidate = generateShortCode(prefix);
      if (!checkStmt.get(candidate.toUpperCase())) {
        return candidate;
      }
    }
    throw new Error(`Failed to allocate unique ${prefix} short code after 64 attempts`);
  }

  _bumpSeqIfNeeded(metaKey, code, prefix) {
    const num = parseCodeNumber(code, prefix);
    if (num === null) return;
    const curr = parseInt(this._getMeta(metaKey, '1'), 10) || 1;
    if (num >= curr) {
      this._setMeta(metaKey, String(num + 1));
    }
  }

  _findByIdOrCode(tableName, prefix, idOrCode, hydrateFn, { includeDeleted = false } = {}) {
    if (!idOrCode) return null;
    this.open();
    const raw = String(idOrCode).trim();
    if (!raw) return null;

    const deletedClause = includeDeleted ? '' : ' AND deleted_at IS NULL';

    const byUid = this.db
      .prepare(`SELECT * FROM ${tableName} WHERE uid = ?${deletedClause}`)
      .get(raw);
    if (byUid) return hydrateFn(byUid);

    const { exactCode, prefixQuery } = normalizeCodeInput(raw, prefix);
    if (exactCode) {
      const byCode = this.db
        .prepare(`SELECT * FROM ${tableName} WHERE UPPER(code) = ?${deletedClause}`)
        .get(exactCode.toUpperCase());
      return hydrateFn(byCode);
    }

    if (prefixQuery) {
      const excludeVersionedClause = tableName === 'patterns' ? " AND INSTR(code, '@') = 0" : '';
      const rows = this.db
        .prepare(
          `SELECT * FROM ${tableName} WHERE 1=1${deletedClause}${excludeVersionedClause} AND UPPER(code) LIKE ?`
        )
        .all(`${prefixQuery}%`);
      if (rows.length === 1) {
        return hydrateFn(rows[0]);
      }
      if (rows.length > 1) {
        throw new Error(
          t('storage.ambiguousCodePrefix', {
            id: raw,
            matches: rows.map((r) => r.code).join(', '),
          })
        );
      }
      return null;
    }

    const byRawCode = this.db
      .prepare(`SELECT * FROM ${tableName} WHERE UPPER(code) = ?${deletedClause}`)
      .get(raw.toUpperCase());
    return hydrateFn(byRawCode);
  }

  // =========================================================================
  // Task CRUD & Lease
  // =========================================================================

  _attachParentCodes(tasksOrTask) {
    if (!tasksOrTask) return tasksOrTask;
    const isArray = Array.isArray(tasksOrTask);
    const list = isArray ? tasksOrTask : [tasksOrTask];
    if (list.length === 0) return tasksOrTask;

    const parentUids = Array.from(
      new Set(list.map((t) => (t && t.parentUid ? String(t.parentUid).trim() : '')).filter(Boolean))
    );
    const uidToCode = new Map();
    if (parentUids.length > 0) {
      const placeholders = parentUids.map(() => '?').join(', ');
      const rows = this.db
        .prepare(`SELECT uid, code FROM tasks WHERE uid IN (${placeholders})`)
        .all(...parentUids);
      for (const r of rows) {
        if (r && r.uid) {
          uidToCode.set(r.uid, r.code);
        }
      }
    }

    const enriched = list.map((t) =>
      t
        ? {
            ...t,
            parentUid: t.parentUid || null,
            parentCode: t.parentUid ? uidToCode.get(t.parentUid) || null : null,
          }
        : t
    );
    return isArray ? enriched : enriched[0];
  }

  listTasks({
    status,
    includeDone = false,
    includeArchived = true,
    includeDeleted = false,
    parentUid,
    parentCode,
    groupName,
  } = {}) {
    this.open();
    const clauses = [];
    const params = [];

    if (!includeDeleted) {
      clauses.push('deleted_at IS NULL');
    }
    if (!includeArchived) {
      clauses.push('archived_at IS NULL');
    }
    if (status) {
      clauses.push('status = ?');
      params.push(normalizeTaskStatus(status));
    } else if (!includeDone) {
      clauses.push("status != 'done'");
    }

    const parentRef =
      parentUid !== undefined && parentUid !== null && String(parentUid).trim()
        ? String(parentUid).trim()
        : parentCode !== undefined && parentCode !== null && String(parentCode).trim()
          ? String(parentCode).trim()
          : '';
    if (parentRef) {
      const parentTask = this._findByIdOrCode('tasks', 'TSK', parentRef, hydrateTask, {
        includeDeleted: true,
      });
      if (!parentTask) {
        return [];
      }
      clauses.push('parent_uid = ?');
      params.push(parentTask.uid);
    }

    if (groupName !== undefined && groupName !== null && String(groupName).trim()) {
      clauses.push('LOWER(TRIM(group_name)) = LOWER(?)');
      params.push(String(groupName).trim());
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM tasks ${whereSql}`).all(...params);
    const hydrated = rows.map(hydrateTask);
    if (parentRef && hasCustomSubtaskOrder(hydrated)) {
      hydrated.sort((a, b) => compareSubtasksByOrder(a, b, false));
    } else {
      hydrated.sort((a, b) => compareRecordsByTimeAndCode(a, b, 'TSK', false));
    }
    return this._attachParentCodes(hydrated);
  }

  signalActivity({ instance, label }, taskUid) {
    this.open();
    const now = Date.now();
    const expiry = now + 300000;
    this.db.prepare('DELETE FROM mcp_activity WHERE expires_at<=?').run(now);
    if (taskUid) {
      this.db.prepare("INSERT OR REPLACE INTO mcp_activity(instance,pid,task_uid,label,expires_at) " +
        "SELECT ?,?,uid,?,? FROM tasks WHERE uid=? AND status='in_progress' AND deleted_at IS NULL")
        .run(instance, process.pid, label, expiry, taskUid);
    } else {
      this.db.prepare('UPDATE mcp_activity SET expires_at=? WHERE instance=? AND expires_at>?')
        .run(expiry, instance, now);
    }
  }

  clearActivity(instance) {
    this.open();
    this.db.prepare('DELETE FROM mcp_activity WHERE instance=?').run(instance);
  }

  listActivity(taskUids) {
    this.open();
    const rows = this.db.prepare("SELECT a.task_uid, a.label, a.pid, a.expires_at FROM mcp_activity a " +
      "JOIN tasks t ON t.uid=a.task_uid WHERE t.status='in_progress' AND t.deleted_at IS NULL " +
      "AND a.expires_at>? AND a.task_uid IN (SELECT value FROM json_each(?)) " +
      "AND NOT EXISTS (SELECT 1 FROM task_sessions s WHERE s.task_uid=a.task_uid AND s.ended_at IS NULL) " +
      "ORDER BY a.expires_at DESC").all(Date.now(), JSON.stringify(taskUids));
    const active = new Map();
    for (const row of rows) {
      if (active.has(row.task_uid) || row.pid <= 0) continue;
      try { process.kill(row.pid, 0); } catch (err) { if (err.code === 'ESRCH') continue; }
      active.set(row.task_uid, { label: row.label, expiresAt: row.expires_at, resumable: false });
    }
    return active;
  }

  issueLaunch(taskUid, agent, hash) {
    return this._runInTx(() => {
      const task = this.getTask(taskUid);
      if (!launchable(task) || task.uid !== taskUid) return null;
      const now = Date.now();
      this.db.prepare('DELETE FROM session_launches WHERE expires_at<=?').run(now);
      this.db.prepare('INSERT INTO session_launches(hash, root, task_uid, agent, expires_at) VALUES(?,?,?,?,?)')
        .run(hash, realDir(this.rootDir), task.uid, agent, now + 600000);
      return task.code;
    });
  }

  revokeLaunch(hash) {
    this.open();
    return this.db.prepare('DELETE FROM session_launches WHERE hash=?').run(hash).changes === 1;
  }

  reportSession({ agent, sessionId, cwd, transcriptPath, taskId, source, ended, launch, resume }) {
    if (resume) {
      // 도구 실행 이벤트는 종료 뒤 늦게 도착할 수 있고 이미 파일을 바꾼 뒤라, 재개는 프롬프트로만 판단한다.
      taskId = this._resumableTask(agent, sessionId);
      if (!taskId) return false;
      source = 'resume';
    }
    return this._runInTx(() => {
      const now = new Date().toISOString();
      let task;
      if (launch) {
        const row = this.db.prepare('SELECT task_uid FROM session_launches WHERE hash=? AND root=? AND agent=? AND expires_at>?')
          .get(launch.hash, realDir(this.rootDir), agent, Date.now());
        if (!row || ended) return false;
        task = this.getTask(row.task_uid);
        if (!launchable(task) || task.uid !== row.task_uid || task.code !== launch.code) return false;
        if (this.db.prepare('SELECT 1 FROM sessions s JOIN task_sessions t ON s.id=t.session_key ' +
          'WHERE s.agent=? AND s.session_id=? AND t.ended_at IS NULL AND t.task_uid<>?')
          .get(agent, sessionId, task.uid)) return false;
        source = 'launch';
      } else {
        task = taskId ? this.getTask(taskId) : null;
        if (taskId && task?.status !== 'in_progress') return false;
      }
      if (task) {
        this.db.prepare(`INSERT INTO sessions(agent, session_id, cwd, transcript_path, started_at, last_seen_at)
          VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(agent, session_id) DO UPDATE SET
          cwd=excluded.cwd, transcript_path=COALESCE(excluded.transcript_path, sessions.transcript_path),
          last_seen_at=excluded.last_seen_at, ended_at=NULL`)
          .run(agent, sessionId, cwd, transcriptPath || null, now, now);
      }
      const row = this.db.prepare('SELECT id FROM sessions WHERE agent=? AND session_id=? AND ended_at IS NULL')
        .get(agent, sessionId);
      if (!row) return false;
      if (task) {
        this.db.prepare(`UPDATE task_sessions SET ended_at=? WHERE session_key=? AND task_uid<>?
          AND ended_at IS NULL`).run(now, row.id, task.uid);
        this.db.prepare(`INSERT OR IGNORE INTO task_sessions(task_uid, session_key, source, started_at, last_seen_at)
          VALUES (?, ?, ?, ?, ?)`).run(task.uid, row.id, source, now, now);
      } else {
        this.db.prepare('UPDATE sessions SET last_seen_at=?, ended_at=?, transcript_path=COALESCE(transcript_path, ?) WHERE id=?')
          .run(now, ended ? now : null, transcriptPath || null, row.id);
      }
      this.db.prepare('UPDATE task_sessions SET last_seen_at=?, ended_at=? WHERE session_key=? AND ended_at IS NULL')
        .run(now, ended ? now : null, row.id);
      if (launch && !this.revokeLaunch(launch.hash)) throw new Error('세션 연결을 완료하지 못했습니다.');
      return true;
    });
  }

  /** 종료된 세션이 끝날 때까지 연결돼 있던 작업. 아직 진행 중일 때만 돌려준다. */
  _resumableTask(agent, sessionId) {
    this.open();
    return this.db.prepare('SELECT t.task_uid AS uid FROM sessions s JOIN task_sessions t ON t.session_key=s.id AND t.ended_at=s.ended_at ' +
      "JOIN tasks k ON k.uid=t.task_uid WHERE s.agent=? AND s.session_id=? AND k.status='in_progress' AND k.deleted_at IS NULL " +
      'ORDER BY t.id DESC LIMIT 1').get(agent, sessionId)?.uid;
  }

  listTaskSessions(idOrCode) {
    const task = this.getTask(idOrCode);
    if (!task) return [];
    return this.db.prepare(`SELECT s.agent, s.session_id AS sessionId, s.cwd, s.transcript_path AS transcriptPath,
      ts.source, ts.started_at AS startedAt, ts.last_seen_at AS lastSeenAt, ts.ended_at AS endedAt
      FROM task_sessions ts JOIN sessions s ON s.id=ts.session_key
      WHERE ts.task_uid=? ORDER BY ts.last_seen_at DESC, ts.id DESC`).all(task.uid);
  }

  _pruneSessions() {
    this.db.exec(`DELETE FROM session_checkpoints WHERE NOT EXISTS
      (SELECT 1 FROM tasks WHERE uid=session_checkpoints.task_uid AND deleted_at IS NULL);
      DELETE FROM task_sessions WHERE NOT EXISTS
      (SELECT 1 FROM tasks WHERE uid=task_sessions.task_uid AND deleted_at IS NULL);
      DELETE FROM sessions WHERE NOT EXISTS (SELECT 1 FROM task_sessions WHERE session_key=sessions.id);
      DELETE FROM commit_joins WHERE NOT EXISTS
      (SELECT 1 FROM tasks WHERE uid=commit_joins.task_uid AND status='ready' AND deleted_at IS NULL) OR NOT EXISTS
      (SELECT 1 FROM tasks WHERE uid=commit_joins.target_uid AND status IN ('in_progress','ready') AND deleted_at IS NULL);`);
  }

  /** 함께 커밋 대기 목록: code(먼저 끝난 작업) -> targetCode(커밋을 넘겨받은 작업) */
  listCommitJoins() {
    this.open();
    return this.db.prepare('SELECT a.code, b.code AS targetCode, b.status AS targetStatus FROM commit_joins j ' +
      'JOIN tasks a ON a.uid=j.task_uid JOIN tasks b ON b.uid=j.target_uid ORDER BY j.created_at, a.code').all().map((r) => ({ ...r }));
  }

  /** ready 작업의 커밋을 다른 작업에 넘긴다. dryRun이면 가능한지만 확인한다. */
  setCommitJoin(idOrCode, targetIdOrCode, { lang: rawLang, dryRun = false } = {}) {
    const lang = resolveLanguage(this.rootDir, rawLang);
    return this._runInTx(() => {
      const [task, target] = [idOrCode, targetIdOrCode].map((id) => {
        const found = this.getTask(id);
        if (!found || found.deletedAt) throw new Error(t('dbCli.notFound', { id }, lang));
        return found;
      });
      const vars = { code: task.code, target: target.code };
      const joins = this.listCommitJoins();
      if (task.uid === target.uid || task.status !== 'ready' || !['in_progress', 'ready'].includes(target.status)) {
        throw new Error(t('storage.commitJoinStatus', vars, lang));
      }
      if (task.parentUid === target.uid || target.parentUid === task.uid) {
        throw new Error(t('storage.commitJoinParent', vars, lang));
      }
      // 넘긴 커밋이 다시 넘어가면 사용자가 확인한 상대와 달라지므로 한 단계만 허용한다.
      if (joins.some((j) => j.code === target.code || j.targetCode === task.code)) {
        throw new Error(t('storage.commitJoinChained', vars, lang));
      }
      if (!dryRun) {
        this.db.prepare('INSERT OR REPLACE INTO commit_joins VALUES(?,?,?)').run(task.uid, target.uid, new Date().toISOString());
      }
      return { code: task.code, targetCode: target.code };
    });
  }

  /** 함께 커밋 대기를 푼다. 대기 중이 아니면 null. dryRun이면 풀릴 대기만 돌려준다. */
  clearCommitJoin(idOrCode, { dryRun = false } = {}) {
    return this._runInTx(() => {
      const task = this.getTask(idOrCode);
      const join = task && this.listCommitJoins().find((j) => j.code === task.code);
      if (!join) return null;
      if (!dryRun) this.db.prepare('DELETE FROM commit_joins WHERE task_uid=?').run(task.uid);
      return join;
    });
  }

  // 넘긴 작업이 ready에서 벗어나거나 상대가 보류·삭제·완료되면 대기를 푼다. 다시 커밋해야 하는 작업만 알린다.
  _releaseCommitJoins(uid, state) {
    const rows = this.db.prepare('SELECT j.task_uid, j.target_uid, a.code, b.code AS targetCode FROM commit_joins j ' +
      'JOIN tasks a ON a.uid=j.task_uid JOIN tasks b ON b.uid=j.target_uid WHERE j.task_uid=? OR j.target_uid=?').all(uid, uid);
    for (const row of rows) {
      const isTarget = row.target_uid === uid;
      if (isTarget ? ['in_progress', 'ready'].includes(state) : state === 'ready') continue;
      this.db.prepare('DELETE FROM commit_joins WHERE task_uid=?').run(row.task_uid);
      if (isTarget || !['done', 'deleted'].includes(state)) {
        (this.releasedCommitJoins ||= []).push({ code: row.code, targetCode: row.targetCode });
      }
    }
  }

  getTask(idOrCode, options = {}) {
    const task = this._findByIdOrCode('tasks', 'TSK', idOrCode, hydrateTask, options);
    return this._attachParentCodes(task);
  }

  upsertTask(input, options = {}) {
    if (!input || typeof input !== 'object') {
      throw new Error(t('storage.taskInputRequired'));
    }

    return this._runInTx(() => {
      let existingRow = null;
      if (input.uid) {
        existingRow = this.db.prepare('SELECT * FROM tasks WHERE uid = ?').get(String(input.uid).trim());
      }
      if (!existingRow && input.code) {
        const lookupCode = canonicalTaskCodeInput(input.code);
        existingRow = this.db
          .prepare('SELECT * FROM tasks WHERE UPPER(code) = ?')
          .get(lookupCode.toUpperCase());
      }
      const existing = hydrateTask(existingRow);

      const now = new Date().toISOString();
      const title =
        input.title !== undefined ? String(input.title).trim() : existing ? existing.title : '';
      if (!title) {
        throw new Error(t('storage.taskTitleRequired'));
      }

      const status =
        input.status !== undefined
          ? normalizeTaskStatus(input.status)
          : existing
            ? existing.status
            : 'todo';
      const purpose =
        input.purpose !== undefined
          ? String(input.purpose).trim()
          : existing
            ? existing.purpose
            : '';
      const results =
        input.results !== undefined
          ? normalizeStringArray(input.results)
          : existing
            ? existing.results
            : [];
      const targets =
        input.targets !== undefined
          ? normalizeTargetArray(input.targets)
          : existing
            ? existing.targets
            : [];

      if (!options.skipValidation) {
        validateReadyTask({ status, purpose, results, targets });
      }
      // 미완료 하위 태스크가 남은 부모는 done으로 전환할 수 없다(동기화·가져오기 경로는 skipValidation으로 제외).
      if (status === 'done' && existing && existing.status !== 'done' && shouldEnforceSubtaskGuard(options)) {
        assertNoOpenSubtasks(this, existing, resolveLanguage(this.rootDir, options.lang));
      }
      // 일반 등록·수정으로 done을 지정할 수 없다(완료는 acm commit 또는 completeTask의 승인된 수동 완료로만).
      assertDoneTransitionAllowed(
        existing,
        status,
        options,
        resolveLanguage(this.rootDir, options.lang),
        input.code ? String(input.code).trim() : `"${title}"`
      );

      const uid = existing ? existing.uid : input.uid ? String(input.uid).trim() : generateUlid();
      let code;
      if (existing) {
        code = input.code ? canonicalTaskCodeInput(input.code) : existing.code;
      } else if (input.code) {
        code = canonicalTaskCodeInput(input.code);
      } else {
        code = this._allocateCode('tasks', 'TSK');
      }
      this._bumpSeqIfNeeded('next_seq_tsk', code, 'TSK');

      const lang = resolveLanguage(this.rootDir, options.lang);
      const owner =
        input.owner !== undefined ? String(input.owner).trim() : existing ? existing.owner : '';
      const groupName =
        input.groupName !== undefined
          ? String(input.groupName).trim()
          : existing
            ? existing.groupName
            : '';

      const rawParentProvided =
        input.parentUid !== undefined
          ? input.parentUid
          : input.parentCode !== undefined
            ? input.parentCode
            : input.parent !== undefined
              ? input.parent
              : undefined;

      let parentUid = existing ? existing.parentUid || null : null;
      let parentCodeForFts = '';
      if (rawParentProvided !== undefined) {
        const trimmedParent =
          rawParentProvided === null ? '' : String(rawParentProvided).trim();
        if (!trimmedParent || trimmedParent.toLowerCase() === 'none') {
          parentUid = null;
        } else if (options.skipParentValidation) {
          const foundParent = this._findByIdOrCode('tasks', 'TSK', trimmedParent, hydrateTask, {
            includeDeleted: true,
          });
          parentUid = foundParent ? foundParent.uid : trimmedParent;
          parentCodeForFts = foundParent ? foundParent.code : trimmedParent;
        } else {
          const parentTask = this._findByIdOrCode('tasks', 'TSK', trimmedParent, hydrateTask, {
            includeDeleted: false,
          });
          if (!parentTask || parentTask.deletedAt) {
            throw new Error(t('storage.parentTaskNotFound', { id: trimmedParent }, lang));
          }
          if (parentTask.uid === uid) {
            throw new Error(t('storage.parentSelfReference', { code }, lang));
          }
          if (parentTask.parentUid) {
            throw new Error(t('storage.parentMaxDepthExceeded', { code: parentTask.code }, lang));
          }
          if (existing) {
            const childRow = this.db
              .prepare('SELECT COUNT(*) AS c FROM tasks WHERE parent_uid = ? AND deleted_at IS NULL')
              .get(existing.uid);
            if (childRow && Number(childRow.c) > 0) {
              throw new Error(t('storage.parentHasChildrenCannotNest', { code }, lang));
            }
          }
          parentUid = parentTask.uid;
          parentCodeForFts = parentTask.code;
        }
      } else if (parentUid) {
        const existingParent = this.db
          .prepare('SELECT code FROM tasks WHERE uid = ?')
          .get(parentUid);
        parentCodeForFts = existingParent ? existingParent.code : '';
      }

      let sortOrder = null;
      if (parentUid) {
        if (input.sortOrder !== undefined) {
          sortOrder = normalizeSortOrder(input.sortOrder);
        } else if (existing && existing.parentUid === parentUid) {
          sortOrder = normalizeSortOrder(existing.sortOrder);
        } else if (!options.skipParentValidation) {
          const maxRow = this.db
            .prepare(
              'SELECT MAX(sort_order) AS max_order FROM tasks WHERE parent_uid = ? AND deleted_at IS NULL AND sort_order IS NOT NULL'
            )
            .get(parentUid);
          if (maxRow && maxRow.max_order !== null && maxRow.max_order !== undefined) {
            sortOrder = Number(maxRow.max_order) + 1;
          }
        }
      }

      const leaseOwner =
        input.leaseOwner !== undefined ? input.leaseOwner : existing ? existing.leaseOwner : null;
      const leaseExpiresAt =
        input.leaseExpiresAt !== undefined
          ? input.leaseExpiresAt
          : existing
            ? existing.leaseExpiresAt
            : null;
      const commitSha =
        input.commitSha !== undefined
          ? input.commitSha
            ? String(input.commitSha).trim()
            : null
          : existing
            ? existing.commitSha
            : null;
      // done이 아니면 푸시 상태는 의미가 없으므로 항상 초기화한다(재오픈 시 잔존 방지).
      const pushState =
        status !== 'done'
          ? null
          : input.pushState !== undefined
            ? normalizePushState(input.pushState)
            : existing
              ? existing.pushState
              : null;
      const pushedAt =
        pushState !== 'pushed'
          ? null
          : input.pushedAt !== undefined && input.pushedAt
            ? input.pushedAt
            : (existing && existing.pushedAt) || now;
      // 완료 유형·사유도 done이 아니면 초기화한다(재오픈 시 잔존 방지). 미지정 시 기존 값을 유지한다.
      const completionType =
        status !== 'done'
          ? null
          : input.completionType !== undefined
            ? normalizeCompletionType(input.completionType)
            : existing
              ? existing.completionType
              : null;
      const completionReason =
        status !== 'done'
          ? null
          : input.completionReason !== undefined
            ? input.completionReason
              ? String(input.completionReason).trim() || null
              : null
            : existing
              ? existing.completionReason
              : null;
      const completedAt =
        input.completedAt !== undefined
          ? input.completedAt
          : status === 'done'
            ? (existing && existing.completedAt) || now
            : existing
              ? existing.completedAt
              : null;
      const retention = normalizeRetentionConfig(this.config && this.config.retention);
      let archivedAt =
        input.archivedAt !== undefined
          ? input.archivedAt
          : status !== 'done'
            ? null
            : existing
              ? existing.archivedAt
              : null;
      if (status === 'done' && !archivedAt && input.archivedAt !== null && retention.doneTaskFtsDays === 0) {
        archivedAt = completedAt || now;
      }
      const scope = input.scope || (existing ? existing.scope : 'local');
      const provenance = input.provenance || (existing ? existing.provenance : 'user');
      const createdAt = input.createdAt || (existing ? existing.createdAt : now);
      const updatedAt = input.updatedAt || now;
      const deletedAt =
        input.deletedAt !== undefined ? input.deletedAt : existing ? existing.deletedAt : null;

      this.db
        .prepare(
          `INSERT INTO tasks (
            uid, code, title, status, purpose, results_json, targets_json,
            owner, group_name, parent_uid, sort_order, lease_owner, lease_expires_at, commit_sha, push_state, pushed_at,
            completion_type, completion_reason,
            completed_at, archived_at, scope, provenance, created_at, updated_at, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(uid) DO UPDATE SET
            code = excluded.code,
            title = excluded.title,
            status = excluded.status,
            purpose = excluded.purpose,
            results_json = excluded.results_json,
            targets_json = excluded.targets_json,
            owner = excluded.owner,
            group_name = excluded.group_name,
            parent_uid = excluded.parent_uid,
            sort_order = excluded.sort_order,
            lease_owner = excluded.lease_owner,
            lease_expires_at = excluded.lease_expires_at,
            commit_sha = excluded.commit_sha,
            push_state = excluded.push_state,
            pushed_at = excluded.pushed_at,
            completion_type = excluded.completion_type,
            completion_reason = excluded.completion_reason,
            completed_at = excluded.completed_at,
            archived_at = excluded.archived_at,
            scope = excluded.scope,
            provenance = excluded.provenance,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at`
        )
        .run(
          uid,
          code,
          title,
          status,
          purpose,
          JSON.stringify(results),
          JSON.stringify(targets),
          owner,
          groupName,
          parentUid,
          sortOrder,
          leaseOwner,
          leaseExpiresAt,
          commitSha,
          pushState,
          pushedAt,
          completionType,
          completionReason,
          completedAt,
          archivedAt,
          scope,
          provenance,
          createdAt,
          updatedAt,
          deletedAt
        );

      if ((status !== 'in_progress' && existing?.status !== status) || deletedAt) {
        this.db.prepare('DELETE FROM mcp_activity WHERE task_uid=?').run(uid);
        this.db.prepare('UPDATE task_sessions SET ended_at=? WHERE task_uid=? AND ended_at IS NULL')
          .run(new Date().toISOString(), uid);
      }
      this._releaseCommitJoins(uid, deletedAt ? 'deleted' : status);

      // 전체 SHA 저장 후에도 7자리 단축 SHA로 검색되도록 두 토큰을 모두 색인한다.
      const shaTokens =
        commitSha && String(commitSha).length > 7
          ? [commitSha, String(commitSha).slice(0, 7)]
          : [commitSha || ''];
      const ftsBody = [purpose, ...results, ...targets, ...shaTokens, completionReason].filter(Boolean).join('\n');
      const ftsTags = [status, owner, groupName, parentCodeForFts, ...targets].filter(Boolean).join(' ');
      this._syncFts(uid, 'task', code, title, ftsBody, ftsTags, Boolean(deletedAt) || Boolean(archivedAt));

      return this.getTask(uid, { includeDeleted: true });
    });
  }

  /**
   * Marks a task done.
   * - options.enforceCompletionPolicy (user entry points: CLI/MCP/viewer): validates the request with
   *   resolveCompletionRequest (commit / manual / parent) and rejects without changing anything otherwise.
   * - options.completion: { type, reason, approved } (type and reason are recorded; `acm commit` passes type 'commit').
   */
  completeTask(idOrCode, commitSha, options = {}) {
    const lang = resolveLanguage(this.rootDir, options.lang);
    return this._runInTx(() => {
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
      const now = options.completedAt || new Date().toISOString();
      const sha = resolved
        ? resolved.commitSha || task.commitSha || null
        : commitSha
          ? String(commitSha).trim()
          : task.commitSha || null;
      // 정책 검사가 없는 내부 호출에서 완료 정보를 넘기지 않으면 기존 값을 유지한다(undefined).
      const completionType = resolved
        ? resolved.type
        : request.type !== undefined
          ? normalizeCompletionType(request.type)
          : undefined;
      const completionReason = resolved
        ? resolved.reason
        : request.reason !== undefined
          ? request.reason === null
            ? null
            : String(request.reason).trim() || null
          : undefined;
      // 원격이 있는 Git 커밋 완료만 'pending'(커밋 완료·푸시 대기)으로 기록한다.
      // acm commit은 판정값을 직접 넘기고, CLI·MCP·뷰어의 commit 유형 완료는 같은 기준으로 여기서 판정한다.
      // manual·parent 완료나 정책 검사가 없는 내부 호출은 미지정 시 기존 값을 유지한다.
      const pushState =
        options.pushState !== undefined
          ? options.pushState
          : resolved && resolved.type === 'commit'
            ? resolveInitialPushState(this.rootDir)
            : task.pushState;
      return this.upsertTask(
        {
          uid: task.uid,
          status: 'done',
          commitSha: sha,
          completionType,
          completionReason,
          pushState,
          completedAt: now,
          leaseOwner: null,
          leaseExpiresAt: null,
          scope: options.scope || task.scope,
          updatedAt: options.updatedAt || now,
        },
        { skipValidation: true }
      );
    });
  }

  /**
   * 원격 반영 확인 대기(push_state='pending') 중인 완료 태스크를 반환한다(아카이브 포함, 삭제 제외).
   */
  listPushPendingTasks() {
    this.open();
    const rows = this.db
      .prepare(
        "SELECT * FROM tasks WHERE status = 'done' AND push_state = 'pending' AND deleted_at IS NULL ORDER BY completed_at ASC"
      )
      .all();
    return rows.map(hydrateTask);
  }

  /**
   * 완료 태스크를 원격 반영 확인(pushed) 상태로 전환한다.
   * rebase·amend 등으로 SHA가 바뀐 경우 options.commitSha로 새 SHA를 함께 기록한다.
   */
  markTaskPushed(idOrCode, options = {}) {
    const lang = resolveLanguage(this.rootDir, options.lang);
    return this._runInTx(() => {
      const task = this.getTask(idOrCode);
      if (!task || task.deletedAt) {
        throw new Error(t('storage.taskNotFoundPush', { id: idOrCode }, lang));
      }
      if (normalizeTaskStatus(task.status) !== 'done') {
        throw new Error(t('storage.taskNotDoneForPush', { code: task.code }, lang));
      }
      const now = options.pushedAt || new Date().toISOString();
      const input = {
        uid: task.uid,
        status: 'done',
        pushState: 'pushed',
        pushedAt: now,
        updatedAt: options.updatedAt || now,
      };
      if (options.commitSha) input.commitSha = String(options.commitSha).trim();
      return this.upsertTask(input, { skipValidation: true, lang });
    });
  }

  /**
   * 완료(done) 태스크를 보관 기간과 무관하게 즉시 아카이브한다.
   * 상태·코드·본문·커밋 정보·부모 연결은 그대로 두고 archived_at만 기록하며 FTS 색인에서 제외한다.
   * 미완료·이미 아카이브됨·푸시 대기·미완료 하위 태스크가 남은 부모는 거부하고,
   * 여러 건 중 하나라도 거부되면 아무것도 변경하지 않는다.
   *
   * @param {string|string[]} idsOrCodes
   * @param {{ lang?: string, archivedAt?: string }} [options]
   * @returns {object[]} 아카이브된 태스크 목록
   */
  archiveTasks(idsOrCodes, options = {}) {
    const lang = resolveLanguage(this.rootDir, options.lang);
    const ids = (Array.isArray(idsOrCodes) ? idsOrCodes : [idsOrCodes])
      .map((value) => String(value === undefined || value === null ? '' : value).trim())
      .filter(Boolean);
    if (ids.length === 0) {
      throw new Error(t('storage.taskArchiveIdsRequired', {}, lang));
    }

    return this._runInTx(() => {
      const targets = [];
      const seenUids = new Set();
      for (const id of ids) {
        const task = this.getTask(id);
        if (!task || task.deletedAt) {
          const err = new Error(t('storage.taskNotFoundArchive', { id }, lang));
          err.code = 'TASK_NOT_FOUND';
          throw err;
        }
        if (seenUids.has(task.uid)) continue;
        seenUids.add(task.uid);
        if (task.archivedAt) {
          const err = new Error(t('storage.taskAlreadyArchived', { code: task.code }, lang));
          err.code = 'TASK_ALREADY_ARCHIVED';
          throw err;
        }
        if (normalizeTaskStatus(task.status) !== 'done') {
          const err = new Error(
            t('storage.taskArchiveNotDone', { code: task.code, status: toDisplayStatus(task.status, lang) }, lang)
          );
          err.code = 'TASK_ARCHIVE_NOT_DONE';
          throw err;
        }
        if (normalizePushState(task.pushState) === 'pending') {
          const err = new Error(t('storage.taskArchivePushPending', { code: task.code }, lang));
          err.code = 'TASK_ARCHIVE_PUSH_PENDING';
          throw err;
        }
        const openChildren = findOpenSubtasks(this, task);
        if (openChildren.length > 0) {
          const err = new Error(
            t(
              'storage.taskArchiveOpenSubtasks',
              { code: task.code, children: openChildren.map((child) => child.code).join(', ') },
              lang
            )
          );
          err.code = 'TASK_OPEN_SUBTASKS';
          throw err;
        }
        targets.push(task);
      }

      const now = options.archivedAt || new Date().toISOString();
      const updateStmt = this.db.prepare(
        'UPDATE tasks SET archived_at = ?, updated_at = ? WHERE uid = ? AND archived_at IS NULL AND deleted_at IS NULL'
      );
      const deleteFtsStmt = this.db.prepare('DELETE FROM memory_fts WHERE uid = ?');
      for (const task of targets) {
        updateStmt.run(now, now, task.uid);
        deleteFtsStmt.run(task.uid);
      }
      return targets.map((task) => this.getTask(task.uid));
    });
  }

  /**
   * Reorders subtasks belonging to a parent task using 0-based logical step order (ASC: #1 -> #N).
   * Supports full/partial orderedIds, single-item moveId + (beforeId | afterId | index 1-based), or reset: true.
   */
  reorderSubtasks(parentIdOrCode, spec = {}, options = {}) {
    const lang = resolveLanguage(this.rootDir, options.lang);
    const makeErr = (msg) => {
      const err = new Error(msg);
      err.code = 'INVALID_SUBTASK_ORDER';
      return err;
    };

    return this._runInTx(() => {
      const parentTask = this.getTask(parentIdOrCode);
      if (!parentTask || parentTask.deletedAt) {
        throw new Error(t('storage.parentTaskNotFound', { id: parentIdOrCode }, lang));
      }
      if (parentTask.parentUid) {
        throw makeErr(t('storage.parentMaxDepthExceeded', { code: parentTask.code }, lang));
      }

      const rawChildren = this.db
        .prepare('SELECT * FROM tasks WHERE parent_uid = ? AND deleted_at IS NULL')
        .all(parentTask.uid)
        .map(hydrateTask);
      const currentChildren = rawChildren.slice();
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

      const now = options.updatedAt || new Date().toISOString();

      if (hasReset) {
        if (hasOrderedIds || hasMoveId) {
          throw makeErr(t('storage.subtaskReorderInvalidInput', {}, lang));
        }
        const resetStmt = this.db.prepare(
          'UPDATE tasks SET sort_order = NULL, updated_at = ? WHERE uid = ? AND deleted_at IS NULL'
        );
        for (const child of currentChildren) {
          resetStmt.run(now, child.uid);
        }
        return {
          parent: this.getTask(parentTask.uid),
          subtasks: this.listTasks({ includeDone: true, includeArchived: true, parentUid: parentTask.uid }),
          reset: true,
        };
      }

      if (currentChildren.length === 0) {
        throw makeErr(t('storage.subtaskReorderNoChildren', { code: parentTask.code }, lang));
      }
      if ((hasOrderedIds && hasMoveId) || (!hasOrderedIds && !hasMoveId)) {
        throw makeErr(t('storage.subtaskReorderInvalidInput', {}, lang));
      }

      const childByUid = new Map(currentChildren.map((c) => [c.uid, c]));
      const resolveChild = (rawId) => {
        const key = String(rawId === undefined || rawId === null ? '' : rawId).trim();
        if (!key) {
          throw makeErr(t('storage.subtaskReorderInvalidInput', {}, lang));
        }
        const found = this._findByIdOrCode('tasks', 'TSK', key, hydrateTask, { includeDeleted: false });
        if (!found || found.deletedAt || !childByUid.has(found.uid)) {
          throw makeErr(t('storage.subtaskReorderNotChild', { id: key, parent: parentTask.code }, lang));
        }
        return childByUid.get(found.uid);
      };

      let finalOrder = [];
      if (hasOrderedIds) {
        if (!Array.isArray(normSpec.orderedIds) || normSpec.orderedIds.length === 0) {
          throw makeErr(t('storage.subtaskReorderInvalidInput', {}, lang));
        }
        const seen = new Set();
        for (const rawId of normSpec.orderedIds) {
          const child = resolveChild(rawId);
          if (seen.has(child.uid)) {
            throw makeErr(t('storage.subtaskReorderDuplicate', { code: child.code }, lang));
          }
          seen.add(child.uid);
          finalOrder.push(child);
        }
        for (const child of currentChildren) {
          if (!seen.has(child.uid)) {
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
        if (modeCount !== 1) {
          throw makeErr(t('storage.subtaskReorderInvalidInput', {}, lang));
        }

        const movingChild = resolveChild(normSpec.moveId);
        const rest = currentChildren.filter((c) => c.uid !== movingChild.uid);
        if (hasBefore || hasAfter) {
          const targetChild = resolveChild(hasBefore ? normSpec.beforeId : normSpec.afterId);
          if (targetChild.uid === movingChild.uid) {
            throw makeErr(t('storage.subtaskReorderSelfTarget', { code: movingChild.code }, lang));
          }
          const targetIdx = rest.findIndex((c) => c.uid === targetChild.uid);
          const insertIdx = hasBefore ? targetIdx : targetIdx + 1;
          rest.splice(insertIdx, 0, movingChild);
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

      const updateStmt = this.db.prepare(
        'UPDATE tasks SET sort_order = ?, updated_at = ? WHERE uid = ? AND deleted_at IS NULL'
      );
      finalOrder.forEach((child, idx) => {
        updateStmt.run(idx, now, child.uid);
      });

      return {
        parent: this.getTask(parentTask.uid),
        subtasks: this.listTasks({ includeDone: true, includeArchived: true, parentUid: parentTask.uid }),
        reset: false,
      };
    });
  }

  deleteTask(idOrCode, options = {}) {
    const lang = resolveLanguage(this.rootDir, options.lang);
    return this._runInTx(() => {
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

      const childRows = this.db
        .prepare('SELECT uid, code, status FROM tasks WHERE parent_uid = ? AND deleted_at IS NULL')
        .all(task.uid);
      const activeChildren = childRows.filter((c) => !isTaskDeletable(c));
      if (activeChildren.length > 0) {
        throw new Error(
          t(
            'storage.taskDeleteActiveSubtasksBlocked',
            { code: task.code, children: activeChildren.map((c) => c.code).join(', ') },
            lang
          )
        );
      }

      const now = options.deletedAt || new Date().toISOString();
      if (childRows.length > 0) {
        this.db
          .prepare(
            'UPDATE tasks SET parent_uid = NULL, sort_order = NULL, updated_at = ? WHERE parent_uid = ? AND deleted_at IS NULL'
          )
          .run(now, task.uid);
      }
      this.db
        .prepare(
          'UPDATE tasks SET deleted_at = ?, lease_owner = NULL, lease_expires_at = NULL, updated_at = ? WHERE uid = ?'
        )
        .run(now, now, task.uid);
      this.db.prepare('DELETE FROM memory_fts WHERE uid = ?').run(task.uid);
      this._releaseCommitJoins(task.uid, 'deleted');
      this._pruneSessions();

      return {
        ...task,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
        deletedAt: now,
        detachedSubtaskCodes: childRows.map((c) => c.code),
      };
    });
  }

  acquireLease(idOrCode, owner, ttlSeconds = 600) {
    if (!owner || !String(owner).trim()) {
      throw new Error(t('storage.leaseOwnerRequired'));
    }
    const normOwner = String(owner).trim();
    const ttl = Math.max(1, Math.min(3600, Number(ttlSeconds) || 600));

    return this._runInTx(() => {
      const task = this.getTask(idOrCode);
      if (!task || task.deletedAt) {
        throw new Error(t('storage.leaseTaskNotFoundSet', { id: idOrCode }));
      }

      const nowMs = Date.now();
      const existingExpMs = task.leaseExpiresAt ? Date.parse(task.leaseExpiresAt) : NaN;
      if (
        task.leaseOwner &&
        task.leaseOwner !== normOwner &&
        Number.isFinite(existingExpMs) &&
        existingExpMs > nowMs
      ) {
        return {
          acquired: false,
          uid: task.uid,
          code: task.code,
          holder: task.leaseOwner,
          expiresAt: task.leaseExpiresAt,
        };
      }

      const nowIso = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + ttl * 1000).toISOString();
      this.db
        .prepare('UPDATE tasks SET lease_owner = ?, lease_expires_at = ?, updated_at = ? WHERE uid = ?')
        .run(normOwner, expiresAt, nowIso, task.uid);

      return {
        acquired: true,
        uid: task.uid,
        code: task.code,
        owner: normOwner,
        expiresAt,
      };
    });
  }

  releaseLease(idOrCode, owner, options = {}) {
    return this._runInTx(() => {
      const task = this.getTask(idOrCode);
      if (!task || task.deletedAt) {
        throw new Error(t('storage.leaseTaskNotFoundRelease', { id: idOrCode }));
      }
      const normOwner = owner ? String(owner).trim() : '';
      if (normOwner && task.leaseOwner && task.leaseOwner !== normOwner && !options.force) {
        return {
          released: false,
          uid: task.uid,
          code: task.code,
          holder: task.leaseOwner,
        };
      }

      const nowIso = new Date().toISOString();
      this.db
        .prepare('UPDATE tasks SET lease_owner = NULL, lease_expires_at = NULL, updated_at = ? WHERE uid = ?')
        .run(nowIso, task.uid);

      return {
        released: true,
        uid: task.uid,
        code: task.code,
      };
    });
  }

  // =========================================================================
  // Pattern CRUD & Versioning
  // =========================================================================

  listPatterns({
    category,
    scope,
    includeSuperseded = false,
    includeArchived = false,
    includeDeleted = false,
  } = {}) {
    this.open();
    const clauses = [];
    const params = [];

    if (!includeDeleted) {
      clauses.push('deleted_at IS NULL');
    }
    if (!includeArchived) {
      clauses.push('archived_at IS NULL');
    }
    if (!includeSuperseded) {
      clauses.push(
        'uid NOT IN (SELECT supersedes_uid FROM patterns WHERE supersedes_uid IS NOT NULL AND deleted_at IS NULL)'
      );
    }
    if (category) {
      clauses.push('LOWER(category) LIKE ?');
      params.push(`%${String(category).trim().toLowerCase()}%`);
    }
    if (scope) {
      clauses.push('LOWER(scope) = ?');
      params.push(String(scope).trim().toLowerCase());
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM patterns ${whereSql}`).all(...params);
    return rows.map(hydratePattern).sort((a, b) => compareRecordsByTimeAndCode(a, b, 'P', false));
  }

  getPattern(idOrCode, options = {}) {
    return this._findByIdOrCode('patterns', 'P', idOrCode, hydratePattern, options);
  }

  deletePattern(idOrCode, options = {}) {
    const lang = resolveLanguage(this.rootDir, options.lang);
    return this._runInTx(() => {
      const pattern = this.getPattern(idOrCode);
      if (!pattern || pattern.deletedAt) {
        throw new Error(t('dbCli.notFound', { id: idOrCode }, lang));
      }

      const now = options.deletedAt || new Date().toISOString();
      this.db
        .prepare('UPDATE patterns SET deleted_at = ?, updated_at = ? WHERE uid = ?')
        .run(now, now, pattern.uid);
      this.db.prepare('DELETE FROM memory_fts WHERE uid = ?').run(pattern.uid);

      if (pattern.supersedesUid) {
        const prev = this.getPattern(pattern.supersedesUid);
        if (prev && !prev.deletedAt && !prev.archivedAt) {
          const stillSuperseded = Boolean(
            this.db
              .prepare('SELECT 1 FROM patterns WHERE supersedes_uid = ? AND deleted_at IS NULL')
              .get(prev.uid)
          );
          if (!stillSuperseded) {
            const ftsBody = [
              prev.category,
              prev.summary,
              prev.symptom,
              prev.solution,
              ...(prev.relatedFiles || []),
            ]
              .filter(Boolean)
              .join('\n');
            const ftsTags = [
              prev.category,
              prev.author,
              ...(prev.tags || []),
              ...(prev.relatedFiles || []),
            ]
              .filter(Boolean)
              .join(' ');
            this._syncFts(prev.uid, 'pattern', prev.code, prev.title, ftsBody, ftsTags, false);
          }
        }
      }

      return {
        ...pattern,
        updatedAt: now,
        deletedAt: now,
      };
    });
  }

  upsertPattern(input) {
    if (!input || typeof input !== 'object') {
      throw new Error(t('storage.patternInputRequired'));
    }

    return this._runInTx(() => {
      let existingRow = null;
      if (input.uid) {
        existingRow = this.db
          .prepare('SELECT * FROM patterns WHERE uid = ?')
          .get(String(input.uid).trim());
      }
      const supersedesRef = input.supersedesUid || input.supersedesCode || null;
      let prevPattern = supersedesRef ? this.getPattern(supersedesRef) : null;
      if (supersedesRef && !prevPattern) {
        throw new Error(t('storage.patternSupersedesNotFound', { ref: supersedesRef }));
      }

      if (!existingRow && !prevPattern && input.code) {
        const lookupCode = canonicalPatternCodeInput(input.code);
        existingRow = this.db
          .prepare('SELECT * FROM patterns WHERE UPPER(code) = ?')
          .get(lookupCode.toUpperCase());
      }
      const existing = hydratePattern(existingRow);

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
          ? normalizeTargetArray(input.relatedFiles)
          : existing
            ? existing.relatedFiles
            : [];
      const tags =
        input.tags !== undefined
          ? normalizeStringArray(input.tags)
          : existing
            ? existing.tags
            : [];

      let version = existing ? existing.version : 1;
      let supersedesUid = existing ? existing.supersedesUid : null;

      if (prevPattern && (!existing || existing.uid !== prevPattern.uid)) {
        version = (prevPattern.version || 1) + 1;
        supersedesUid = prevPattern.uid;
        // Exclude superseded version from FTS index while retaining the version-chain record
        this.db.prepare('DELETE FROM memory_fts WHERE uid = ?').run(prevPattern.uid);
      } else if (input.version !== undefined) {
        version = Number(input.version) || 1;
      }

      const uid = existing ? existing.uid : input.uid ? String(input.uid).trim() : generateUlid();
      let code;
      if (existing) {
        code = input.code ? canonicalPatternCodeInput(input.code) : existing.code;
      } else if (input.code) {
        code = canonicalPatternCodeInput(input.code);
        if (prevPattern && prevPattern.code.toUpperCase() === code.toUpperCase()) {
          const archivedCode = `${prevPattern.code}@v${prevPattern.version}`;
          this.db.prepare('UPDATE patterns SET code = ? WHERE uid = ?').run(archivedCode, prevPattern.uid);
        }
      } else {
        code = this._allocateCode('patterns', 'P');
      }
      this._bumpSeqIfNeeded('next_seq_pat', code, 'P');

      const archivedAt =
        input.archivedAt !== undefined ? input.archivedAt : existing ? existing.archivedAt : null;
      const lastAccessedAt =
        input.lastAccessedAt !== undefined
          ? input.lastAccessedAt
          : existing
            ? existing.lastAccessedAt
            : null;
      const accessCount =
        input.accessCount !== undefined
          ? Number(input.accessCount) || 0
          : existing
            ? Number(existing.accessCount) || 0
            : 0;
      const scope = input.scope || (existing ? existing.scope : 'shared');
      const author =
        input.author !== undefined
          ? String(input.author).trim()
          : existing
            ? existing.author
            : resolveDefaultAuthor(this.config);
      const provenance = input.provenance || (existing ? existing.provenance : 'user');
      const createdAt = input.createdAt || (existing ? existing.createdAt : now);
      const updatedAt = input.updatedAt || now;
      const deletedAt =
        input.deletedAt !== undefined ? input.deletedAt : existing ? existing.deletedAt : null;

      this.db
        .prepare(
          `INSERT INTO patterns (
            uid, code, category, title, summary, symptom, solution,
            related_files_json, tags_json, version, supersedes_uid,
            archived_at, last_accessed_at, access_count,
            scope, author, provenance, created_at, updated_at, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(uid) DO UPDATE SET
            code = excluded.code,
            category = excluded.category,
            title = excluded.title,
            summary = excluded.summary,
            symptom = excluded.symptom,
            solution = excluded.solution,
            related_files_json = excluded.related_files_json,
            tags_json = excluded.tags_json,
            version = excluded.version,
            supersedes_uid = excluded.supersedes_uid,
            archived_at = excluded.archived_at,
            last_accessed_at = excluded.last_accessed_at,
            access_count = excluded.access_count,
            scope = excluded.scope,
            author = excluded.author,
            provenance = excluded.provenance,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at`
        )
        .run(
          uid,
          code,
          category,
          title,
          summary,
          symptom,
          solution,
          JSON.stringify(relatedFiles),
          JSON.stringify(tags),
          version,
          supersedesUid,
          archivedAt,
          lastAccessedAt,
          accessCount,
          scope,
          author,
          provenance,
          createdAt,
          updatedAt,
          deletedAt
        );

      const isSuperseded = Boolean(
        this.db
          .prepare('SELECT 1 FROM patterns WHERE supersedes_uid = ? AND deleted_at IS NULL')
          .get(uid)
      );
      const ftsBody = [category, summary, symptom, solution, ...relatedFiles].filter(Boolean).join('\n');
      const ftsTags = [category, author, ...tags, ...relatedFiles].filter(Boolean).join(' ');
      this._syncFts(
        uid,
        'pattern',
        code,
        title,
        ftsBody,
        ftsTags,
        Boolean(deletedAt) || isSuperseded || Boolean(archivedAt)
      );

      return this.getPattern(uid, { includeDeleted: true });
    });
  }

  // =========================================================================
  // ADR (Changelog) CRUD
  // =========================================================================

  listAdrs({ limit = 0, includeDeleted = false } = {}) {
    this.open();
    const whereSql = includeDeleted ? '' : 'WHERE deleted_at IS NULL';
    const rows = this.db.prepare(`SELECT * FROM adrs ${whereSql}`).all();
    const sorted = rows.map(hydrateAdr).sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return compareRecordsByTimeAndCode(a, b, 'LOG', true);
    });
    return limit > 0 ? sorted.slice(0, limit) : sorted;
  }

  getAdr(idOrCode, options = {}) {
    return this._findByIdOrCode('adrs', 'LOG', idOrCode, hydrateAdr, options);
  }

  upsertAdr(input) {
    if (!input || typeof input !== 'object') {
      throw new Error(t('storage.adrInputRequired'));
    }

    return this._runInTx(() => {
      let existingRow = null;
      if (input.uid) {
        existingRow = this.db.prepare('SELECT * FROM adrs WHERE uid = ?').get(String(input.uid).trim());
      }
      if (!existingRow && input.code) {
        const lookupCode = canonicalAdrCodeInput(input.code);
        existingRow = this.db
          .prepare('SELECT * FROM adrs WHERE UPPER(code) = ?')
          .get(lookupCode.toUpperCase());
      }
      const existing = hydrateAdr(existingRow);

      const now = new Date().toISOString();
      const title =
        input.title !== undefined ? String(input.title).trim() : existing ? existing.title : '';
      if (!title) {
        throw new Error(t('storage.adrTitleRequired'));
      }

      const date =
        input.date !== undefined
          ? String(input.date).trim()
          : existing
            ? existing.date
            : now.slice(0, 10);
      const summary =
        input.summary !== undefined
          ? String(input.summary).trim()
          : existing
            ? existing.summary
            : title;
      const relatedArea =
        input.relatedArea !== undefined
          ? String(input.relatedArea).trim()
          : existing
            ? existing.relatedArea
            : '';
      const relatedTaskCode =
        input.relatedTaskCode !== undefined
          ? String(input.relatedTaskCode).trim()
          : existing
            ? existing.relatedTaskCode
            : '';
      const branch =
        input.branch !== undefined ? String(input.branch).trim() : existing ? existing.branch : '';
      const context =
        input.context !== undefined ? String(input.context).trim() : existing ? existing.context : '';
      const decision =
        input.decision !== undefined
          ? String(input.decision).trim()
          : existing
            ? existing.decision
            : '';
      const impact =
        input.impact !== undefined ? String(input.impact).trim() : existing ? existing.impact : '';

      const uid = existing ? existing.uid : input.uid ? String(input.uid).trim() : generateUlid();
      let code;
      if (existing) {
        code = input.code ? canonicalAdrCodeInput(input.code) : existing.code;
      } else if (input.code) {
        code = canonicalAdrCodeInput(input.code);
      } else {
        code = this._allocateCode('adrs', 'LOG');
      }
      this._bumpSeqIfNeeded('next_seq_log', code, 'LOG');

      const status =
        input.status !== undefined
          ? String(input.status).trim().toLowerCase()
          : existing
            ? existing.status
            : 'accepted';
      const scope = input.scope || (existing ? existing.scope : 'shared');
      const author =
        input.author !== undefined
          ? String(input.author).trim()
          : existing
            ? existing.author
            : resolveDefaultAuthor(this.config);
      const provenance = input.provenance || (existing ? existing.provenance : 'user');
      const createdAt = input.createdAt || (existing ? existing.createdAt : now);
      const updatedAt = input.updatedAt || now;
      const deletedAt =
        input.deletedAt !== undefined ? input.deletedAt : existing ? existing.deletedAt : null;

      this.db
        .prepare(
          `INSERT INTO adrs (
            uid, code, date, title, summary, related_area, related_task_code,
            branch, context, decision, impact, status, scope, author, provenance,
            created_at, updated_at, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(uid) DO UPDATE SET
            code = excluded.code,
            date = excluded.date,
            title = excluded.title,
            summary = excluded.summary,
            related_area = excluded.related_area,
            related_task_code = excluded.related_task_code,
            branch = excluded.branch,
            context = excluded.context,
            decision = excluded.decision,
            impact = excluded.impact,
            status = excluded.status,
            scope = excluded.scope,
            author = excluded.author,
            provenance = excluded.provenance,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at`
        )
        .run(
          uid,
          code,
          date,
          title,
          summary,
          relatedArea,
          relatedTaskCode,
          branch,
          context,
          decision,
          impact,
          status,
          scope,
          author,
          provenance,
          createdAt,
          updatedAt,
          deletedAt
        );

      const ftsBody = [summary, relatedArea, context, decision, impact].filter(Boolean).join('\n');
      const ftsTags = [date, relatedTaskCode, branch, relatedArea, author].filter(Boolean).join(' ');
      this._syncFts(uid, 'adr', code, title, ftsBody, ftsTags, Boolean(deletedAt));

      return this.getAdr(uid, { includeDeleted: true });
    });
  }

  // =========================================================================
  // FTS5 Search & Token Budget Packing
  // =========================================================================

  /** 색인에서 term 바로 뒤에 한글이 붙은 단어를 찾는다. 임시 테이블은 이 연결에만 있고 DB 파일은 바뀌지 않는다. */
  _findHangulAttachedTerms(term) {
    try {
      this.db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.memory_fts_terms USING fts5vocab('main', 'memory_fts', 'row')");
      // 한글 음절은 U+AC00(가)부터 U+D7A3(힣)까지 이어져 있어 범위 조회로 다른 영문 단어를 뺄 수 있다.
      return this.db
        .prepare('SELECT term FROM temp.memory_fts_terms WHERE term >= ? AND term < ?')
        .all(`${term}\uAC00`, `${term}\uD7A4`)
        .map((row) => row.term);
    } catch (_) {
      return [];
    }
  }

  search(query, { kind = 'all', limit = 10, tokenBudget = 0, unlimited = false } = {}) {
    this.open();
    const raw = String(query || '').trim();
    if (!raw) return [];

    const normKind = normalizeSearchKind(kind);
    // unlimited는 결과를 화면에서 나눠 보여 주는 뷰어 전용이다. SQLite의 LIMIT -1은 상한 없음이다.
    const maxLimit = unlimited ? -1 : Math.max(1, Math.min(100, Number(limit) || 10));
    const budget = Math.max(0, Number(tokenBudget) || 0);
    const { andQuery, orQuery, prefixAndQuery, prefixOrQuery } = buildFtsQueries(raw, (term) => this._findHangulAttachedTerms(term));

    const runFts = (matchExpr) => {
      if (!matchExpr) return [];
      try {
        if (normKind === 'all') {
          return this.db
            .prepare(
              'SELECT uid, kind, code, title, bm25(memory_fts) AS score FROM memory_fts WHERE memory_fts MATCH ? ORDER BY score ASC LIMIT ?'
            )
            .all(matchExpr, maxLimit);
        }
        return this.db
          .prepare(
            'SELECT uid, kind, code, title, bm25(memory_fts) AS score FROM memory_fts WHERE memory_fts MATCH ? AND kind = ? ORDER BY score ASC LIMIT ?'
          )
          .all(matchExpr, normKind, maxLimit);
      } catch (_) {
        return [];
      }
    };

    // 정확히 일치한 결과를 먼저 두고, 자리가 남을 때만 한글이 붙은 단어로 찾은 결과를 뒤에 붙인다.
    const runExactFirst = (exactQuery, prefixQuery) => {
      const exact = runFts(exactQuery);
      if (!prefixQuery || (!unlimited && exact.length >= maxLimit)) return exact;
      const seen = new Set(exact.map((row) => row.uid));
      const merged = [...exact, ...runFts(prefixQuery).filter((row) => !seen.has(row.uid))];
      return unlimited ? merged : merged.slice(0, maxLimit);
    };

    let rows = runExactFirst(andQuery, prefixAndQuery);
    if (rows.length === 0 && orQuery) {
      rows = runExactFirst(orQuery, prefixOrQuery);
    }
    if (rows.length === 0) {
      const likeTerm = `%${raw}%`;
      if (normKind === 'all') {
        rows = this.db
          .prepare(
            'SELECT uid, kind, code, title, 0.0 AS score FROM memory_fts WHERE code LIKE ? OR title LIKE ? OR body LIKE ? OR tags LIKE ? LIMIT ?'
          )
          .all(likeTerm, likeTerm, likeTerm, likeTerm, maxLimit);
      } else {
        rows = this.db
          .prepare(
            'SELECT uid, kind, code, title, 0.0 AS score FROM memory_fts WHERE kind = ? AND (code LIKE ? OR title LIKE ? OR body LIKE ? OR tags LIKE ?) LIMIT ?'
          )
          .all(normKind, likeTerm, likeTerm, likeTerm, likeTerm, maxLimit);
      }
    }

    const packed = [];
    let usedTokens = 0;

    for (const row of rows) {
      let record = null;
      if (row.kind === 'task') record = this.getTask(row.uid);
      else if (row.kind === 'pattern') record = this.getPattern(row.uid);
      else if (row.kind === 'adr') record = this.getAdr(row.uid);

      if (!record || record.deletedAt) continue;

      const summaryObj = {
        kind: row.kind,
        code: record.code,
        title: record.title,
        body:
          row.kind === 'task'
            ? `${record.purpose} ${(record.results || []).join(' ')} ${(record.targets || []).join(' ')}`
            : row.kind === 'pattern'
              ? `${record.summary} ${record.symptom} ${record.solution}`
              : `${record.summary} ${record.decision} ${record.impact}`,
      };
      const estimatedTokens = Math.max(1, Math.ceil(JSON.stringify(summaryObj).length / 2.5));

      if (budget > 0 && usedTokens + estimatedTokens > budget) {
        continue;
      }

      usedTokens += estimatedTokens;
      packed.push({
        uid: row.uid,
        kind: row.kind,
        code: record.code,
        title: record.title,
        score: Number(row.score),
        estimatedTokens,
        record,
      });
    }

    return packed;
  }

  // =========================================================================
  // 패턴·ADR 활용 기록 (로컬 전용)
  // =========================================================================

  /**
   * 활용 횟수를 1씩 올린다. updated_at과 기록 본문은 건드리지 않는다.
   * @param {'search'|'suggest'|'open'} event 검색 노출, 추천 노출, 상세 열람
   * @param {Array<{ kind: string, code: string }>} records 패턴·ADR이 아니거나 없는 코드는 무시한다
   */
  recordKnowledgeUsage(event, records) {
    if (!KNOWLEDGE_USAGE_EVENTS.includes(event)) throw new Error(`Unknown usage event: ${event}`);
    const targets = (records || []).filter((rec) => rec && KNOWLEDGE_TABLES[rec.kind] && rec.code);
    if (targets.length === 0) return;
    this._runInTx(() => {
      const now = new Date().toISOString();
      for (const { kind, code } of targets) {
        this.db
          .prepare(
            `INSERT INTO knowledge_usage (uid, ${event}_count, last_${event}_at)
             SELECT uid, 1, ? FROM ${KNOWLEDGE_TABLES[kind]} WHERE code = ? AND deleted_at IS NULL
             ON CONFLICT(uid) DO UPDATE SET
               ${event}_count = ${event}_count + 1, last_${event}_at = excluded.last_${event}_at`
          )
          .run(now, code);
      }
    });
  }

  /** 활용 기록을 측정 시작 시각과 함께 돌려준다. 활용된 적이 없는 기록은 byUid에 없다. */
  getKnowledgeUsage() {
    this.open();
    const byUid = new Map();
    for (const row of this.db.prepare('SELECT * FROM knowledge_usage').all()) {
      byUid.set(row.uid, {
        searchCount: row.search_count,
        lastSearchAt: row.last_search_at || null,
        suggestCount: row.suggest_count,
        lastSuggestAt: row.last_suggest_at || null,
        openCount: row.open_count,
        lastOpenAt: row.last_open_at || null,
      });
    }
    return { since: this._getMeta('knowledge_usage_since', '') || null, byUid };
  }

  // =========================================================================
  // Stats, Snapshot Export / Import
  // =========================================================================

  getStats() {
    this.open();
    const meta = this._getAllMeta();
    const tTotal = this.db.prepare('SELECT COUNT(*) AS c FROM tasks WHERE deleted_at IS NULL').get().c;
    const tActive = this.db
      .prepare("SELECT COUNT(*) AS c FROM tasks WHERE deleted_at IS NULL AND status != 'done'")
      .get().c;
    const tReady = this.db
      .prepare("SELECT COUNT(*) AS c FROM tasks WHERE deleted_at IS NULL AND status = 'ready'")
      .get().c;
    const tDone = this.db
      .prepare("SELECT COUNT(*) AS c FROM tasks WHERE deleted_at IS NULL AND status = 'done'")
      .get().c;
    const tArchived = this.db
      .prepare('SELECT COUNT(*) AS c FROM tasks WHERE deleted_at IS NULL AND archived_at IS NOT NULL')
      .get().c;

    const pTotal = this.db.prepare('SELECT COUNT(*) AS c FROM patterns WHERE deleted_at IS NULL').get().c;
    const pSuperseded = this.db
      .prepare(
        'SELECT COUNT(*) AS c FROM patterns WHERE deleted_at IS NULL AND uid IN (SELECT supersedes_uid FROM patterns WHERE supersedes_uid IS NOT NULL AND deleted_at IS NULL)'
      )
      .get().c;
    const pArchived = this.db
      .prepare('SELECT COUNT(*) AS c FROM patterns WHERE deleted_at IS NULL AND archived_at IS NOT NULL')
      .get().c;
    const aTotal = this.db.prepare('SELECT COUNT(*) AS c FROM adrs WHERE deleted_at IS NULL').get().c;
    const syncLogCount = this.db.prepare('SELECT COUNT(*) AS c FROM sync_log').get().c;

    let dbSizeBytes = 0;
    try {
      if (fs.existsSync(this.dbPath)) {
        dbSizeBytes = fs.statSync(this.dbPath).size;
      }
    } catch (_) {
      dbSizeBytes = 0;
    }

    return {
      provider: 'sqlite',
      idFormat: 'short-id',
      dbPath: this.dbPath,
      isExternalDb: this.isExternalDb,
      dbSizeBytes,
      schemaVersion: meta.schema_version || SCHEMA_VERSION,
      workspaceId: meta.workspace_id || '',
      tasks: { total: tTotal, active: tActive, ready: tReady, done: tDone, archived: tArchived },
      patterns: {
        total: pTotal,
        active: pTotal - pSuperseded - pArchived,
        superseded: pSuperseded,
        archived: pArchived,
      },
      adrs: { total: aTotal },
      syncLogCount,
      sequences: {
        tsk: parseInt(meta.next_seq_tsk || '1', 10),
        pat: parseInt(meta.next_seq_pat || '1', 10),
        log: parseInt(meta.next_seq_log || '1', 10),
      },
    };
  }

  _pruneSyncLogRows(maxRows) {
    if (maxRows < 0) return 0;
    const total = this.db.prepare('SELECT COUNT(*) AS c FROM sync_log').get().c;
    if (total <= maxRows) return 0;
    const excess = total - maxRows;
    if (maxRows === 0) {
      this.db.exec('DELETE FROM sync_log');
    } else {
      this.db
        .prepare('DELETE FROM sync_log WHERE id NOT IN (SELECT id FROM sync_log ORDER BY id DESC LIMIT ?)')
        .run(maxRows);
    }
    return excess;
  }

  _exportTasksToColdArchive(tasks = []) {
    if (!tasks || tasks.length === 0) return [];
    const archiveDir = path.join(this.rootDir, '.agents', 'acm', 'memory', 'archive');
    fs.mkdirSync(archiveDir, { recursive: true });

    const byYear = new Map();
    for (const task of tasks) {
      const dateStr = String(task.completedAt || task.updatedAt || task.createdAt || '');
      const yearMatch = dateStr.match(/^([0-9]{4})/);
      const year = yearMatch ? yearMatch[1] : String(new Date().getFullYear());
      if (!byYear.has(year)) byYear.set(year, []);
      byYear.get(year).push(task);
    }

    const writtenFiles = [];
    for (const [year, yearTasks] of byYear.entries()) {
      const filePath = path.join(archiveDir, `tasks-${year}.jsonl`);
      const byUid = new Map();
      if (fs.existsSync(filePath)) {
        const existingRaw = fs.readFileSync(filePath, 'utf-8');
        for (const line of existingRaw.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed && parsed.uid) byUid.set(parsed.uid, parsed);
          } catch (_) {}
        }
      }
      for (const task of yearTasks) {
        if (task && task.uid) byUid.set(task.uid, task);
      }
      const sorted = Array.from(byUid.values()).sort((a, b) =>
        String(a.uid || '').localeCompare(String(b.uid || ''))
      );
      const content = sorted.map((item) => JSON.stringify(item)).join('\n') + '\n';
      fs.writeFileSync(filePath, content, 'utf-8');
      writtenFiles.push(path.relative(this.rootDir, filePath).replace(/\\/g, '/'));
    }

    return writtenFiles.sort();
  }

  compact(options = {}) {
    this.open();
    const retention = normalizeRetentionConfig(this.config && this.config.retention);
    const dryRun = Boolean(options.dryRun);
    const doneTaskFtsDays =
      options.doneTaskFtsDays !== undefined ? Number(options.doneTaskFtsDays) : retention.doneTaskFtsDays;
    const syncLogMaxRows =
      options.syncLogMaxRows !== undefined ? Number(options.syncLogMaxRows) : retention.syncLogMaxRows;
    const vacuum = options.vacuum !== false;
    const exportArchive = Boolean(options.exportArchive);
    const nowDate = options.now instanceof Date ? options.now : options.now ? new Date(options.now) : new Date();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    let sizeBeforeBytes = 0;
    try {
      if (fs.existsSync(this.dbPath)) {
        sizeBeforeBytes = fs.statSync(this.dbPath).size;
      }
    } catch (_) {
      sizeBeforeBytes = 0;
    }

    let candidateRows = [];
    if (Number.isInteger(doneTaskFtsDays) && doneTaskFtsDays >= 0) {
      const cutoffIso = new Date(nowMs - doneTaskFtsDays * 86400000).toISOString();
      candidateRows = this.db
        .prepare(
          `SELECT * FROM tasks
           WHERE deleted_at IS NULL
             AND status = 'done'
             AND archived_at IS NULL
             AND COALESCE(completed_at, updated_at, created_at) <= ?`
        )
        .all(cutoffIso);
    }

    const candidates = candidateRows.map(hydrateTask);
    const archivedTaskCodes = candidates.map((tItem) => tItem.code);
    const totalSyncLogs = this.db.prepare('SELECT COUNT(*) AS c FROM sync_log').get().c;
    const excessSyncLogs =
      Number.isInteger(syncLogMaxRows) && syncLogMaxRows >= 0
        ? Math.max(0, totalSyncLogs - syncLogMaxRows)
        : 0;

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        provider: 'sqlite',
        doneTaskFtsDays,
        syncLogMaxRows,
        archivedTasksCount: candidates.length,
        archivedTaskCodes,
        prunedSyncLogs: excessSyncLogs,
        exportedArchiveFiles: [],
        vacuumed: false,
        sizeBeforeBytes,
        sizeAfterBytes: sizeBeforeBytes,
        bytesReclaimed: 0,
      };
    }

    const archivedRecords = [];
    let prunedSyncLogs = 0;

    this._runInTx(() => {
      const updateTaskStmt = this.db.prepare(
        'UPDATE tasks SET archived_at = ?, updated_at = ? WHERE uid = ?'
      );
      const deleteFtsStmt = this.db.prepare('DELETE FROM memory_fts WHERE uid = ?');

      for (const taskItem of candidates) {
        updateTaskStmt.run(nowIso, nowIso, taskItem.uid);
        deleteFtsStmt.run(taskItem.uid);
        archivedRecords.push({
          ...taskItem,
          archivedAt: nowIso,
          updatedAt: nowIso,
        });
      }

      if (Number.isInteger(syncLogMaxRows) && syncLogMaxRows >= 0) {
        prunedSyncLogs = this._pruneSyncLogRows(syncLogMaxRows);
      }
    });

    const exportedArchiveFiles =
      exportArchive && archivedRecords.length > 0
        ? this._exportTasksToColdArchive(archivedRecords)
        : [];

    let vacuumed = false;
    if (vacuum) {
      this.db.exec("INSERT INTO memory_fts(memory_fts) VALUES('optimize');");
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      this.db.exec('VACUUM;');
      vacuumed = true;
    }

    let sizeAfterBytes = sizeBeforeBytes;
    try {
      if (fs.existsSync(this.dbPath)) {
        sizeAfterBytes = fs.statSync(this.dbPath).size;
      }
    } catch (_) {}

    return {
      ok: true,
      dryRun: false,
      provider: 'sqlite',
      doneTaskFtsDays,
      syncLogMaxRows,
      archivedTasksCount: archivedRecords.length,
      archivedTaskCodes,
      prunedSyncLogs,
      exportedArchiveFiles,
      vacuumed,
      sizeBeforeBytes,
      sizeAfterBytes,
      bytesReclaimed: Math.max(0, sizeBeforeBytes - sizeAfterBytes),
    };
  }

  exportSnapshot({ includeDeleted = false } = {}) {
    this.open();
    return {
      schemaVersion: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      workspaceId: this._getMeta('workspace_id', ''),
      meta: this._getAllMeta(),
      tasks: this.listTasks({ includeDone: true, includeArchived: true, includeDeleted }),
      patterns: this.listPatterns({ includeSuperseded: true, includeArchived: true, includeDeleted }),
      adrs: this.listAdrs({ includeDeleted }),
    };
  }

  importSnapshot(snapshot, strategy = 'merge') {
    if (!snapshot || typeof snapshot !== 'object') {
      throw new Error(t('storage.snapshotInvalid'));
    }

    return this._runInTx(() => {
      if (strategy === 'replace') {
        this.db.exec('DELETE FROM mcp_activity');
        if (snapshot.workspaceId !== this._getMeta('workspace_id', '')) {
          this.db.exec('DELETE FROM session_checkpoints; DELETE FROM task_sessions; DELETE FROM sessions; DELETE FROM session_launches; DELETE FROM commit_joins; DELETE FROM knowledge_usage;');
          this._setMeta('knowledge_usage_since', new Date().toISOString());
        }
        this.db.exec('DELETE FROM memory_fts; DELETE FROM tasks; DELETE FROM patterns; DELETE FROM adrs;');
        this._setMeta('next_seq_tsk', '1');
        this._setMeta('next_seq_pat', '1');
        this._setMeta('next_seq_log', '1');
      }

      const counts = { tasks: 0, patterns: 0, adrs: 0, skipped: 0 };

      const sortedTasks = [...(snapshot.tasks || [])].sort(
        (a, b) => (a && (a.parentUid || a.parentCode) ? 1 : 0) - (b && (b.parentUid || b.parentCode) ? 1 : 0)
      );
      for (const task of sortedTasks) {
        if (
          strategy === 'skip' &&
          (this.getTask(task.uid, { includeDeleted: true }) ||
            this.getTask(task.code, { includeDeleted: true }))
        ) {
          counts.skipped += 1;
          continue;
        }
        this.upsertTask(task, { skipValidation: true, skipParentValidation: true });
        counts.tasks += 1;
      }

      this._pruneSessions();
      // Insert in ascending version order to preserve version-chain referential integrity
      const sortedPatterns = [...(snapshot.patterns || [])].sort(
        (a, b) => (Number(a.version) || 1) - (Number(b.version) || 1)
      );
      for (const pattern of sortedPatterns) {
        if (
          strategy === 'skip' &&
          (this.getPattern(pattern.uid, { includeDeleted: true }) ||
            this.getPattern(pattern.code, { includeDeleted: true }))
        ) {
          counts.skipped += 1;
          continue;
        }
        this.upsertPattern(pattern);
        counts.patterns += 1;
      }

      for (const adr of snapshot.adrs || []) {
        if (
          strategy === 'skip' &&
          (this.getAdr(adr.uid, { includeDeleted: true }) ||
            this.getAdr(adr.code, { includeDeleted: true }))
        ) {
          counts.skipped += 1;
          continue;
        }
        this.upsertAdr(adr);
        counts.adrs += 1;
      }

      return counts;
    });
  }

  recordSyncLog({
    target = null,
    direction,
    provider = 'git-orphan',
    commitRef = null,
    recordsPushed = 0,
    recordsPulled = 0,
    conflictsResolved = 0,
    revision = null,
  }) {
    this.open();
    const now = new Date().toISOString();
    const providerName = String(provider || 'git-orphan');
    const res = this.db
      .prepare(
        `INSERT INTO sync_log (
          direction, provider, commit_ref, records_pushed, records_pulled, conflicts_resolved, created_at, target
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        String(direction || 'both'),
        providerName,
        commitRef ? String(commitRef) : null,
        Number(recordsPushed) || 0,
        Number(recordsPulled) || 0,
        Number(conflictsResolved) || 0,
        now,
        target
      );
    if (providerName === 'git-orphan') {
      if (commitRef) {
        this._setMeta('last_sync_commit', String(commitRef));
      }
    } else {
      if (target) {
        this._setMeta('online:' + target, JSON.stringify({ provider: providerName, ref: commitRef, syncedAt: now, revision }));
      }
      this._setMeta('last_online_sync_provider', providerName);
      this._setMeta('last_online_sync_at', now);
      if (commitRef) {
        this._setMeta('last_online_sync_ref', String(commitRef));
      }
      if (revision !== null && revision !== undefined && Number.isFinite(Number(revision))) {
        this._setMeta('last_online_revision', String(Number(revision)));
      }
    }
    const retention = normalizeRetentionConfig(this.config && this.config.retention);
    if (retention.syncLogMaxRows >= 0) {
      this._pruneSyncLogRows(retention.syncLogMaxRows);
    }
    return {
      id: Number(res.lastInsertRowid),
      direction: String(direction || 'both'),
      provider: providerName,
      commitRef: commitRef ? String(commitRef) : null,
      recordsPushed: Number(recordsPushed) || 0,
      recordsPulled: Number(recordsPulled) || 0,
      conflictsResolved: Number(conflictsResolved) || 0,
      createdAt: now,
    };
  }

  getSyncHistory(limit = 10, target = null) {
    this.open();
    const lim = Math.max(1, Math.min(100, Number(limit) || 10));
    const rows = target
      ? this.db.prepare('SELECT * FROM sync_log WHERE target = ? ORDER BY id DESC LIMIT ?').all(target, lim)
      : this.db.prepare('SELECT * FROM sync_log ORDER BY id DESC LIMIT ?').all(lim);
    return rows.map((r) => ({
      id: r.id,
      direction: r.direction,
      ...(r.target ? { target: r.target } : {}),
      provider: r.provider,
      commitRef: r.commit_ref || null,
      recordsPushed: r.records_pushed,
      recordsPulled: r.records_pulled,
      conflictsResolved: r.conflicts_resolved,
      createdAt: r.created_at,
    }));
  }

  getLastSyncCommit() {
    this.open();
    return this._getMeta('last_sync_commit', '');
  }

  clearOnlineSync(target) {
    this.open();
    this._setMeta('online:' + target, 'null');
    this.db.prepare('DELETE FROM sync_log WHERE target = ?').run(target);
  }

  getLastOnlineSync(target = null) {
    this.open();
    if (target) return JSON.parse(this._getMeta('online:' + target, 'null'));
    const provider = this._getMeta('last_online_sync_provider', '');
    const ref = this._getMeta('last_online_sync_ref', '');
    const syncedAt = this._getMeta('last_online_sync_at', '');
    const revisionStr = this._getMeta('last_online_revision', '');
    if (!provider && !ref && !syncedAt && !revisionStr) {
      return null;
    }
    const revNum = revisionStr ? Number(revisionStr) : null;
    return {
      provider: provider || null,
      ref: ref || null,
      syncedAt: syncedAt || null,
      revision: Number.isFinite(revNum) ? revNum : null,
    };
  }

  checkpointWal() {
    this.open();
    this.db.exec('PRAGMA wal_checkpoint(PASSIVE);');
  }
}

module.exports = {
  SqliteProvider,
  validateReadyTask,
  buildFtsQueries,
  SCHEMA_VERSION,
};
