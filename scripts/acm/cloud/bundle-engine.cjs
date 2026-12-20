/**
 * scripts/acm/cloud/bundle-engine.cjs
 *
 * 온라인 동기화 페이로드 조립, 공유/머신 로컬 설정 분리, 선택적 커스텀 설정 화이트리스트 수집·복원,
 * Secret Scrubber 마스킹, SHA-256 무결성 검증 및 pull 전 자동 백업을 담당한다.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { ACM_MANIFEST } = require('../acm-manifest.cjs');
const { normalizeLanguage } = require('../i18n.cjs');
const {
  DEFAULT_CONFIG,
  normalizeRetentionConfig,
  normalizeOnlineConfig,
  normalizeViewerConfig,
  normalizeMirrorConfig,
} = require('../storage/config.cjs');
const { scrubText, scrubRecords } = require('../storage/secret-scrubber.cjs');
const {
  computeSha256,
  collectEntriesFromTargets,
  createZipBuffer,
  readZipEntries,
  writeZipArchive,
} = require('../backup-archive.cjs');

const PRESET_ROOT_RULE_FILES = [
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  '.cursorrules',
  '.windsurfrules',
];

const CUSTOM_AGENT_SUBDIRS = ['rules', 'agents', 'skills', 'workflows'];
const MAX_CUSTOM_FILE_BYTES = 1024 * 1024;
// 원격에서 내려받은 custom-config.zip 해제 상한(Zip 폭탄 방어). 마스킹 치환으로 늘어나는 여유분을 고려해 파일당 2배.
const CUSTOM_CONFIG_EXTRACT_LIMITS = Object.freeze({
  maxEntries: 2000,
  maxEntryBytes: MAX_CUSTOM_FILE_BYTES * 2,
  maxTotalBytes: 64 * 1024 * 1024,
});
const ROOT_RULES_META_ENTRY = '__acm_meta__/root-rules-meta.json';
const EXECUTION_RULES_HEADING_RE = /^#\s+Project Execution Rules\s*$/m;

const BUILTIN_IDE_FILE_SET = new Set(
  [
    ...(Array.isArray(ACM_MANIFEST.ideFiles) ? ACM_MANIFEST.ideFiles : []),
    ...(ACM_MANIFEST.legacy && Array.isArray(ACM_MANIFEST.legacy.ideFiles)
      ? ACM_MANIFEST.legacy.ideFiles
      : []),
  ].map((p) => String(p).replace(/\\/g, '/'))
);

const TEXT_EXTENSIONS = new Set([
  '.md',
  '.txt',
  '.json',
  '.yml',
  '.yaml',
  '.rules',
  '.cursorrules',
  '.windsurfrules',
  '.cjs',
  '.mjs',
  '.js',
  '.ts',
  '.toml',
]);

function normPosix(relPath) {
  return String(relPath || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

function isPathInsideBase(baseDir, fullPath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedFull = path.resolve(fullPath);
  const rel = path.relative(resolvedBase, resolvedFull);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function isDeniedCustomPath(relPosix) {
  const norm = normPosix(relPosix);
  if (!norm) return true;
  const parts = norm.split('/').filter(Boolean);
  if (parts.some((seg) => seg === '..' || seg === '.git' || seg === 'node_modules')) {
    return true;
  }
  const base = parts[parts.length - 1] || '';
  if (/^\.env(\..+)?$/i.test(base)) return true;
  if (/\.(pem|key|p12|pfx|jks)$/i.test(base)) return true;
  if (/^credentials(\..+)?$/i.test(base)) return true;
  if (/\.(db|db-wal|db-shm|sqlite|sqlite3)$/i.test(base)) return true;
  if (/^\.acm-backup-/i.test(base)) return true;
  return false;
}

function isBuiltinAcmPath(relPosix) {
  const norm = normPosix(relPosix);
  if (norm === '.agents/acm' || norm.startsWith('.agents/acm/')) return true;
  if (norm === '.agents/hooks.json') return true;
  if (BUILTIN_IDE_FILE_SET.has(norm)) return true;
  if (norm === '.agents/skills/acm-git-workflow' || norm.startsWith('.agents/skills/acm-git-workflow/')) {
    return true;
  }
  return false;
}

function isLikelyTextFile(relPosix, buffer) {
  const lower = relPosix.toLowerCase();
  const ext = path.posix.extname(lower);
  if (TEXT_EXTENSIONS.has(ext) || PRESET_ROOT_RULE_FILES.includes(path.posix.basename(relPosix))) {
    return true;
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;
  const sampleLen = Math.min(buffer.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buffer[i] === 0) return false;
  }
  return true;
}

function isGitTrackedFile(rootDir, relPosix) {
  try {
    const res = spawnSync('git', ['ls-files', '--error-unmatch', relPosix], {
      cwd: path.resolve(rootDir),
      encoding: 'utf-8',
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat' },
    });
    return !res.error && res.status === 0;
  } catch (_) {
    return false;
  }
}

/**
 * 루트 규칙 파일(AGENTS.md 등)에서 `# Project Execution Rules` 하단 사용자 규칙 섹션만 분리한다.
 */
function extractProjectExecutionRulesSection(markdownText) {
  const normalized = String(markdownText || '').replace(/\r\n/g, '\n');
  const match = EXECUTION_RULES_HEADING_RE.exec(normalized);
  if (!match) {
    return { hasHeading: false, body: '' };
  }
  const afterHeading = normalized.slice(match.index + match[0].length);
  const cleaned = afterHeading.replace(/^\n+/, '').trimEnd();
  return { hasHeading: true, body: cleaned };
}

function isPlaceholderExecutionRulesBody(body) {
  const stripped = String(body || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
  return stripped.length === 0;
}

/**
 * `.agents/acm/config.json`에서 머신 로컬 전용 필드를 제외한 공유 설정만 추출한다.
 */
function extractSharedConfig(config = {}) {
  const online = normalizeOnlineConfig(config.online);
  return {
    schemaVersion: 1,
    language: config.language || null,
    retention: normalizeRetentionConfig(config.retention),
    sync: config.sync && typeof config.sync === 'object' ? { ...config.sync } : { ...DEFAULT_CONFIG.sync },
    storage: {
      markdownProjection: Boolean(config.storage && config.storage.markdownProjection),
    },
    online: {
      projectId: online.projectId || null,
      includeCustomConfig: Boolean(online.includeCustomConfig),
      autoScrub: online.autoScrub !== false,
      customConfigPaths: [...online.customConfigPaths],
    },
    viewer: normalizeViewerConfig(config.viewer),
  };
}

/**
 * 원격에서 받은 공유 설정을 로컬 config에 병합하되,
 * 머신 로컬 전용 필드(storage.provider, dbPath, author, mirror, online.provider, githubVault, localFolder)는 100% 보존한다.
 */
function mergePulledConfig(localConfig = {}, remoteSharedConfig = {}) {
  const base = {
    version: localConfig.version || DEFAULT_CONFIG.version,
    storage: {
      provider: (localConfig.storage && localConfig.storage.provider) || DEFAULT_CONFIG.storage.provider,
      dbPath: (localConfig.storage && localConfig.storage.dbPath) || DEFAULT_CONFIG.storage.dbPath,
      markdownProjection: Boolean(localConfig.storage && localConfig.storage.markdownProjection),
    },
    retention: normalizeRetentionConfig(localConfig.retention),
    sync: {
      ...DEFAULT_CONFIG.sync,
      ...(localConfig.sync && typeof localConfig.sync === 'object' ? localConfig.sync : {}),
    },
    online: normalizeOnlineConfig(localConfig.online),
    viewer: normalizeViewerConfig(localConfig.viewer),
    // Shadow mirror settings (dir, maxHistory, autoScrub) are machine-local and never shared.
    mirror: normalizeMirrorConfig(localConfig.mirror),
  };

  if (typeof localConfig.author === 'string' && localConfig.author.trim()) {
    base.author = localConfig.author.trim();
  }

  if (remoteSharedConfig && typeof remoteSharedConfig === 'object') {
    if (remoteSharedConfig.language) {
      const normLang = normalizeLanguage(remoteSharedConfig.language);
      if (normLang) base.language = normLang;
    } else if (localConfig.language) {
      const normLocal = normalizeLanguage(localConfig.language);
      if (normLocal) base.language = normLocal;
    }

    if (remoteSharedConfig.retention) {
      base.retention = normalizeRetentionConfig(remoteSharedConfig.retention);
    }

    if (remoteSharedConfig.sync && typeof remoteSharedConfig.sync === 'object') {
      base.sync = {
        ...base.sync,
        ...remoteSharedConfig.sync,
      };
    }

    if (
      remoteSharedConfig.storage &&
      typeof remoteSharedConfig.storage.markdownProjection === 'boolean'
    ) {
      base.storage.markdownProjection = remoteSharedConfig.storage.markdownProjection;
    }

    if (remoteSharedConfig.online && typeof remoteSharedConfig.online === 'object') {
      const remOnline = remoteSharedConfig.online;
      if (!base.online.projectId && remOnline.projectId) {
        base.online.projectId = String(remOnline.projectId).trim();
      }
      if (typeof remOnline.includeCustomConfig === 'boolean') {
        base.online.includeCustomConfig = remOnline.includeCustomConfig;
      }
      if (typeof remOnline.autoScrub === 'boolean') {
        base.online.autoScrub = remOnline.autoScrub;
      }
      if (Array.isArray(remOnline.customConfigPaths)) {
        base.online.customConfigPaths = Array.from(
          new Set(remOnline.customConfigPaths.map(normPosix).filter(Boolean))
        );
      }
    }

    if (remoteSharedConfig.viewer && typeof remoteSharedConfig.viewer === 'object') {
      base.viewer = normalizeViewerConfig(remoteSharedConfig.viewer);
    }
  } else if (localConfig.language) {
    base.language = localConfig.language;
  }

  return base;
}

/**
 * 프로젝트별 사용자 커스텀 설정(.agents/rules|agents|skills|workflows 비-ACM 파일, 루트 규칙 파일, 명시 경로)을 수집한다.
 */
function collectCustomConfigEntries(rootDir, options = {}) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const autoScrub = options.autoScrub !== false;
  const extraPaths = Array.isArray(options.customConfigPaths) ? options.customConfigPaths : [];

  const collected = new Map();
  const skippedFiles = [];
  const rootRulesMeta = {};
  let redactedCount = 0;
  const redactedTypes = new Set();

  function addFileCandidate(relPosix, fullPath) {
    const norm = normPosix(relPosix);
    if (!norm || !isPathInsideBase(resolvedRoot, fullPath)) {
      skippedFiles.push({ path: norm || relPosix, reason: 'outside_root' });
      return;
    }
    if (isBuiltinAcmPath(norm)) {
      return;
    }
    if (isDeniedCustomPath(norm)) {
      skippedFiles.push({ path: norm, reason: 'denied_pattern' });
      return;
    }
    if (!fs.existsSync(fullPath)) return;
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) return;
    if (stat.size > MAX_CUSTOM_FILE_BYTES) {
      skippedFiles.push({ path: norm, reason: 'size_limit', sizeBytes: stat.size });
      return;
    }

    let data = fs.readFileSync(fullPath);
    if (autoScrub && isLikelyTextFile(norm, data)) {
      const scrubbed = scrubText(data.toString('utf-8'));
      if (scrubbed.redactedCount > 0) {
        redactedCount += scrubbed.redactedCount;
        scrubbed.types.forEach((tp) => redactedTypes.add(tp));
        data = Buffer.from(scrubbed.text, 'utf-8');
      }
    }

    collected.set(norm, {
      name: norm,
      isDirectory: false,
      data,
      mtime: stat.mtime,
      mode: stat.mode || 0o644,
    });
  }

  function walkDir(dirFull, relPrefix) {
    if (!fs.existsSync(dirFull)) return;
    const items = fs
      .readdirSync(dirFull, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const item of items) {
      const childFull = path.join(dirFull, item.name);
      const childRel = `${relPrefix}/${item.name}`;
      if (isDeniedCustomPath(childRel)) {
        skippedFiles.push({ path: childRel, reason: 'denied_pattern' });
        continue;
      }
      if (item.isDirectory()) {
        walkDir(childFull, childRel);
      } else if (item.isFile()) {
        addFileCandidate(childRel, childFull);
      }
    }
  }

  for (const sub of CUSTOM_AGENT_SUBDIRS) {
    walkDir(path.join(resolvedRoot, '.agents', sub), `.agents/${sub}`);
  }

  for (const ruleFile of PRESET_ROOT_RULE_FILES) {
    const full = path.join(resolvedRoot, ruleFile);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    addFileCandidate(ruleFile, full);
    const entry = collected.get(ruleFile);
    if (entry) {
      const sec = extractProjectExecutionRulesSection(entry.data.toString('utf-8'));
      rootRulesMeta[ruleFile] = {
        gitTracked: isGitTrackedFile(resolvedRoot, ruleFile),
        hasExecutionRulesHeading: sec.hasHeading,
        customSection: sec.body,
      };
    }
  }

  for (const rawCustomPath of extraPaths) {
    const norm = normPosix(rawCustomPath);
    if (!norm) continue;
    const full = path.resolve(resolvedRoot, norm);
    if (!isPathInsideBase(resolvedRoot, full) || !fs.existsSync(full)) continue;
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      walkDir(full, norm);
    } else if (stat.isFile()) {
      addFileCandidate(norm, full);
    }
  }

  // 차이 비교에서 사용자가 고른 결과 반영: Buffer면 해당 내용으로 포함(원격 버전 채택), null이면 제외한다.
  const overrides =
    options.overrideEntries instanceof Map
      ? options.overrideEntries
      : new Map(Object.entries(options.overrideEntries || {}));
  for (const [rawName, data] of overrides) {
    const norm = normPosix(rawName);
    if (!norm || isBuiltinAcmPath(norm) || isDeniedCustomPath(norm)) continue;
    if (data === null || data === undefined) {
      collected.delete(norm);
      delete rootRulesMeta[norm];
      continue;
    }
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf-8');
    collected.set(norm, { name: norm, isDirectory: false, data: buf, mtime: new Date(), mode: 0o644 });
    if (PRESET_ROOT_RULE_FILES.includes(norm)) {
      const sec = extractProjectExecutionRulesSection(buf.toString('utf-8'));
      rootRulesMeta[norm] = {
        gitTracked: isGitTrackedFile(resolvedRoot, norm),
        hasExecutionRulesHeading: sec.hasHeading,
        customSection: sec.body,
      };
    }
  }

  const entries = Array.from(collected.values()).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  );
  const entryData = new Map(entries.map((e) => [e.name, e.data]));

  if (entries.length === 0) {
    return {
      zipBuffer: null,
      includedFiles: [],
      entryData,
      skippedFiles,
      redactedCount,
      redactedTypes: Array.from(redactedTypes),
    };
  }

  const metaBuf = Buffer.from(JSON.stringify(rootRulesMeta, null, 2) + '\n', 'utf-8');
  const entriesWithMeta = [
    ...entries,
    {
      name: ROOT_RULES_META_ENTRY,
      isDirectory: false,
      data: metaBuf,
      mtime: new Date(),
      mode: 0o644,
    },
  ];

  return {
    zipBuffer: createZipBuffer(entriesWithMeta),
    includedFiles: entries.map((e) => e.name),
    entryData,
    skippedFiles,
    redactedCount,
    redactedTypes: Array.from(redactedTypes),
  };
}

/**
 * custom-config.zip을 안전하게 검증(Zip-Slip·Denylist·ACM 기본 파일 보호·Git 추적 루트 규칙 보호) 후 복원한다.
 */
function restoreCustomConfigEntries(rootDir, zipBuffer, options = {}) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const applyRootRules = Boolean(options.applyRootRules);
  // 차이 비교에서 로컬 버전 유지를 고른 파일은 복원하지 않는다.
  const skipPaths = new Set(Array.from(options.skipPaths || []).map((p) => normPosix(p)));
  const entries = readZipEntries(zipBuffer, CUSTOM_CONFIG_EXTRACT_LIMITS);

  let rootRulesMeta = {};
  const fileOps = [];

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const rawName = String(entry.name || '');
    if (!rawName || rawName.includes('\0')) {
      throw new Error(`Unsafe custom config entry: "${rawName}"`);
    }
    const normalizedSlash = rawName.replace(/\\/g, '/');
    if (normalizedSlash.startsWith('/') || /^[A-Za-z]:/.test(normalizedSlash)) {
      throw new Error(`Unsafe absolute path in custom config: "${rawName}"`);
    }
    const parts = normalizedSlash.split('/');
    if (parts.some((seg) => seg === '..')) {
      throw new Error(`Unsafe path traversal in custom config: "${rawName}"`);
    }
    const cleanRel = parts.filter((seg) => seg && seg !== '.').join('/');
    if (!cleanRel) continue;

    if (cleanRel === ROOT_RULES_META_ENTRY) {
      try {
        rootRulesMeta = JSON.parse(entry.data.toString('utf-8')) || {};
      } catch (_) {
        rootRulesMeta = {};
      }
      continue;
    }

    if (isBuiltinAcmPath(cleanRel) || isDeniedCustomPath(cleanRel)) {
      continue;
    }

    const destFull = path.resolve(resolvedRoot, cleanRel);
    if (!isPathInsideBase(resolvedRoot, destFull)) {
      throw new Error(`Unsafe destination outside project root: "${rawName}"`);
    }

    fileOps.push({
      rel: cleanRel,
      destFull,
      data: Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || ''),
    });
  }

  const restoredFiles = [];
  const mergedRootRules = [];
  const skippedRootRules = [];
  const keptLocalFiles = [];

  for (const op of fileOps) {
    if (skipPaths.has(op.rel)) {
      keptLocalFiles.push(op.rel);
      continue;
    }
    const isPresetRootRule = PRESET_ROOT_RULE_FILES.includes(op.rel);
    if (!isPresetRootRule) {
      fs.mkdirSync(path.dirname(op.destFull), { recursive: true });
      fs.writeFileSync(op.destFull, op.data);
      restoredFiles.push(op.rel);
      continue;
    }

    const gitTracked = isGitTrackedFile(resolvedRoot, op.rel);
    const localExists = fs.existsSync(op.destFull);

    if (!gitTracked || applyRootRules || !localExists) {
      fs.mkdirSync(path.dirname(op.destFull), { recursive: true });
      fs.writeFileSync(op.destFull, op.data);
      restoredFiles.push(op.rel);
      continue;
    }

    // Git 추적 중인 루트 규칙 파일 보호: # Project Execution Rules 하단 섹션만 안전 병합
    const remoteMeta = rootRulesMeta[op.rel] || {};
    const remoteSec =
      typeof remoteMeta.customSection === 'string'
        ? { hasHeading: Boolean(remoteMeta.hasExecutionRulesHeading), body: remoteMeta.customSection }
        : extractProjectExecutionRulesSection(op.data.toString('utf-8'));

    if (!remoteSec.hasHeading || isPlaceholderExecutionRulesBody(remoteSec.body)) {
      skippedRootRules.push({ file: op.rel, reason: 'git_tracked_protected' });
      continue;
    }

    const localText = fs.readFileSync(op.destFull, 'utf-8').replace(/\r\n/g, '\n');
    const localSec = extractProjectExecutionRulesSection(localText);

    if (!localSec.hasHeading) {
      const updated = `${localText.trimEnd()}\n\n# Project Execution Rules\n${remoteSec.body}\n`;
      fs.writeFileSync(op.destFull, updated, 'utf-8');
      mergedRootRules.push(op.rel);
      continue;
    }

    if (localSec.body.trim() === remoteSec.body.trim()) {
      continue;
    }

    if (isPlaceholderExecutionRulesBody(localSec.body)) {
      const match = EXECUTION_RULES_HEADING_RE.exec(localText);
      const prefix = localText.slice(0, match.index + match[0].length);
      const updated = `${prefix}\n${remoteSec.body}\n`;
      fs.writeFileSync(op.destFull, updated, 'utf-8');
      mergedRootRules.push(op.rel);
    } else {
      skippedRootRules.push({ file: op.rel, reason: 'git_tracked_custom_conflict' });
    }
  }

  return {
    restoredFiles,
    mergedRootRules,
    skippedRootRules,
    keptLocalFiles,
  };
}

/**
 * 원격 custom-config.zip의 파일 항목을 비교용 Map(상대 경로 -> 내용)으로 읽는다.
 * 메타 항목, ACM 기본 파일, Denylist, 위험 경로는 제외한다(복원 시 거부되는 항목과 동일).
 */
function readCustomConfigEntries(zipBuffer) {
  const out = new Map();
  if (!zipBuffer) return out;
  for (const entry of readZipEntries(zipBuffer, CUSTOM_CONFIG_EXTRACT_LIMITS)) {
    if (entry.isDirectory) continue;
    const rawName = String(entry.name || '').replace(/\\/g, '/');
    if (!rawName || rawName.includes('\0') || rawName.startsWith('/') || /^[A-Za-z]:/.test(rawName)) continue;
    const parts = rawName.split('/');
    if (parts.some((seg) => seg === '..')) continue;
    const cleanRel = parts.filter((seg) => seg && seg !== '.').join('/');
    if (!cleanRel || cleanRel === ROOT_RULES_META_ENTRY) continue;
    if (isBuiltinAcmPath(cleanRel) || isDeniedCustomPath(cleanRel)) continue;
    out.set(cleanRel, Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || ''));
  }
  return out;
}

/**
 * pull 덮어쓰기/병합 적용 전 .acm-backup-cloud-*.zip 안전 백업을 생성한다.
 */
function createPrePullBackup(rootDir, store = null, recovery = null) {
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  if (store && typeof store.checkpointWal === 'function') {
    try {
      store.checkpointWal();
    } catch (_) {}
  }

  const extra = recovery ? [...PRESET_ROOT_RULE_FILES, ...recovery.customPaths] : [];
  for (const rel of extra) {
    const file = path.resolve(resolvedRoot, rel);
    if (!isPathInsideBase(resolvedRoot, file) || (fs.existsSync(file) && !fs.lstatSync(file).isFile())) {
      throw new Error(`프로필 전환 대상이 일반 파일이 아닙니다. ${rel}`);
    }
  }
  const targets = [
    ...extra,
    '.agents/acm',
    '.agents/rules',
    '.agents/agents',
    '.agents/skills',
    '.agents/workflows',
  ].filter((rel) => recovery || fs.existsSync(path.join(resolvedRoot, rel)));

  if (targets.length === 0) {
    return null;
  }

  const collect = () => collectEntriesFromTargets(resolvedRoot, targets, {
    excludePrefixes: ['.agents/acm/runtime'],
  });
  const entries = collect();
  if (recovery) {
    const original = new Map(entries.filter(e => !e.isDirectory).map(e => [path.resolve(resolvedRoot, e.name), e.data]));
    const db = store?.dbPath;
    if (db && !original.has(db) && fs.existsSync(db)) {
      for (const suffix of ['', '-wal', '-shm']) {
        if (!fs.existsSync(db + suffix)) continue;
        const data = fs.readFileSync(db + suffix);
        original.set(db + suffix, data);
        entries.push({ name: 'external/memory.db' + suffix, data });
      }
    }
    recovery.restore = () => {
      const current = collect().filter(e => !e.isDirectory).map(e => path.resolve(resolvedRoot, e.name));
      if (db) current.push(db + '-wal', db + '-shm');
      for (const file of current) {
        if (!original.has(file)) fs.rmSync(file, { force: true });
      }
      for (const [file, data] of original) {
        if (fs.existsSync(file) && fs.readFileSync(file).equals(data)) continue;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, data);
      }
    };
  }
  if (entries.length === 0) {
    return null;
  }

  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp =
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}_` +
    `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;

  let filename = `.acm-backup-cloud-${stamp}.zip`;
  let destPath = path.join(resolvedRoot, filename);
  let seq = 1;
  while (fs.existsSync(destPath)) {
    filename = `.acm-backup-cloud-${stamp}_${seq}.zip`;
    destPath = path.join(resolvedRoot, filename);
    seq += 1;
  }

  writeZipArchive(destPath, entries);
  return { filename, fullPath: destPath, entryCount: entries.length };
}

/**
 * 업로드용 파일 맵(memory-snapshot.json, config-shared.json, optional custom-config.zip, manifest.json)과 SHA-256을 조립한다.
 */
function buildPushPayload({
  projectId,
  revision,
  storageProvider,
  snapshot,
  config,
  rootDir,
  includeCustomConfig = false,
  autoScrub = true,
  machineName = os.hostname(),
  customOverrides = null,
  lineageId = undefined,
}) {
  let tasks = Array.isArray(snapshot && snapshot.tasks) ? snapshot.tasks : [];
  let patterns = Array.isArray(snapshot && snapshot.patterns) ? snapshot.patterns : [];
  let adrs = Array.isArray(snapshot && snapshot.adrs) ? snapshot.adrs : [];

  let redactedCount = 0;
  const redactedTypesSet = new Set();

  if (autoScrub) {
    const tScrub = scrubRecords(tasks);
    const pScrub = scrubRecords(patterns);
    const aScrub = scrubRecords(adrs);
    tasks = tScrub.records;
    patterns = pScrub.records;
    adrs = aScrub.records;
    redactedCount += tScrub.redactedCount + pScrub.redactedCount + aScrub.redactedCount;
    [...tScrub.types, ...pScrub.types, ...aScrub.types].forEach((tp) => redactedTypesSet.add(tp));
  }

  const normalizedSnapshot = {
    schemaVersion: snapshot && snapshot.schemaVersion !== undefined ? snapshot.schemaVersion : 1,
    exportedAt: new Date().toISOString(),
    projectId,
    tasks,
    patterns,
    adrs,
  };

  const sharedConfig = extractSharedConfig(config);
  const filesMap = {
    'memory-snapshot.json': Buffer.from(JSON.stringify(normalizedSnapshot, null, 2) + '\n', 'utf-8'),
    'config-shared.json': Buffer.from(JSON.stringify(sharedConfig, null, 2) + '\n', 'utf-8'),
  };

  let customConfigReport = {
    includedFiles: [],
    skippedFiles: [],
    redactedCount: 0,
    redactedTypes: [],
  };

  if (includeCustomConfig) {
    const collected = collectCustomConfigEntries(rootDir, {
      autoScrub,
      customConfigPaths: config && config.online ? config.online.customConfigPaths : [],
      overrideEntries: customOverrides || undefined,
    });
    customConfigReport = {
      includedFiles: collected.includedFiles,
      skippedFiles: collected.skippedFiles,
      redactedCount: collected.redactedCount,
      redactedTypes: collected.redactedTypes,
    };
    redactedCount += collected.redactedCount;
    collected.redactedTypes.forEach((tp) => redactedTypesSet.add(tp));
    if (collected.zipBuffer) {
      filesMap['custom-config.zip'] = collected.zipBuffer;
    }
  }

  const filesMeta = {};
  for (const [name, buf] of Object.entries(filesMap)) {
    filesMeta[name] = {
      sha256: computeSha256(buf),
      sizeBytes: buf.length,
    };
  }

  const manifest = {
    schemaVersion: 1,
    revision: Number(revision) || 1,
    projectId,
    storageProvider: storageProvider || 'sqlite',
    updatedAt: new Date().toISOString(),
    machineName,
    includeCustomConfig: Boolean(includeCustomConfig),
    autoScrub: Boolean(autoScrub),
    encryption: {
      enabled: false,
      algorithm: null,
    },
    counts: {
      tasks: tasks.length,
      patterns: patterns.length,
      adrs: adrs.length,
    },
    files: filesMeta,
  };
  if (typeof lineageId === 'string' && lineageId) manifest.lineageId = lineageId;

  filesMap['manifest.json'] = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf-8');

  return {
    manifest,
    filesMap,
    redactedCount,
    redactedTypes: Array.from(redactedTypesSet),
    customConfigReport,
  };
}

/**
 * 다운로드한 파일 맵의 존재 여부 및 SHA-256 체크섬을 검증한다.
 */
/**
 * 원격 데이터 계보 식별자. 빈 원격에 처음 쓸 때(최초 또는 초기화 이후) 새로 발급되고 이후 갱신에서 유지된다.
 * 초기화 전의 Rev 1과 초기화 후의 새 Rev 1을 구분한다. lineageId가 없는 기존 데이터는 'legacy'.
 */
function lineageOf(manifest) {
  return manifest && typeof manifest.lineageId === 'string' && manifest.lineageId ? manifest.lineageId : 'legacy';
}

function newLineageId() {
  return require('crypto').randomBytes(12).toString('hex');
}

function verifyPayloadChecksums(manifest, filesMap = {}) {
  if (!manifest || typeof manifest !== 'object' || !manifest.files || typeof manifest.files !== 'object') {
    const err = new Error('Invalid remote manifest: missing files metadata');
    err.code = 'INVALID_MANIFEST';
    throw err;
  }

  for (const [name, meta] of Object.entries(manifest.files)) {
    const buf = filesMap[name];
    if (!Buffer.isBuffer(buf)) {
      const err = new Error(`Missing remote payload file: ${name}`);
      err.code = 'MISSING_PAYLOAD_FILE';
      throw err;
    }
    if (meta && meta.sha256) {
      const actual = computeSha256(buf);
      if (actual !== meta.sha256) {
        const err = new Error(
          `Checksum mismatch for "${name}" (expected ${meta.sha256}, got ${actual})`
        );
        err.code = 'CHECKSUM_MISMATCH';
        throw err;
      }
    }
  }
  return true;
}

module.exports = {
  lineageOf,
  newLineageId,
  PRESET_ROOT_RULE_FILES,
  MAX_CUSTOM_FILE_BYTES,
  isDeniedCustomPath,
  isBuiltinAcmPath,
  extractProjectExecutionRulesSection,
  extractSharedConfig,
  mergePulledConfig,
  collectCustomConfigEntries,
  restoreCustomConfigEntries,
  readCustomConfigEntries,
  isLikelyTextFile,
  createPrePullBackup,
  buildPushPayload,
  verifyPayloadChecksums,
};
