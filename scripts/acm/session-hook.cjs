const fs = require('node:fs');
const path = require('node:path');
const { normalizeSessionEvent } = require('./session-adapters.cjs');

function workspace(dir) {
  let current = fs.realpathSync(dir);
  while (!fs.existsSync(path.join(current, '.agents/acm/config.json'))) {
    const parent = path.dirname(current);
    if (current === parent) return null;
    current = parent;
  }
  return current;
}

function report(agent, payload, dir = process.cwd()) {
  const event = normalizeSessionEvent(agent, payload);
  if (!event) return false;
  const root = workspace(dir);
  if (!root) return false;
  const cwd = fs.realpathSync(path.resolve(dir, payload.cwd || '.'));
  const { loadConfig, resolveStoragePath, realDir } = require('./storage/config.cjs');
  const isRoot = target => {
    try { return realDir(target) === realDir(root); } catch { return false; }
  };
  const project = workspace(cwd);
  if (!project || !isRoot(project)) return false;
  if (event.rootDir && !isRoot(path.resolve(cwd, event.rootDir))) {
    if (event.source !== 'cli') return false;
    // cd로 다른 프로젝트에 가서 실행한 전환이다. 태스크는 연결하지 않고 파일 변경만 관찰한다.
    delete event.taskId;
    delete event.source;
  }
  const { storage } = loadConfig(root);
  if (storage.provider !== 'sqlite' || !fs.existsSync(resolveStoragePath(root, storage.dbPath))) return false;
  const { createMemoryStore } = require('./storage/memory-store.cjs');
  const store = createMemoryStore(root, { skipProjection: true, skipMirror: true, skipWorkspaceRegistry: true });
  try {
    const files = require('./session-files.cjs');
    if (event.ended) files.observe(store, event, cwd, payload);
    const accepted = store.reportSession({ ...event, cwd });
    if (accepted && !event.ended) files.observe(store, event, cwd, payload);
    if (accepted && event.ended) {
      try { require('./storage/session-archive.cjs').autoArchive(store, event); }
      catch { process.stderr.write('ACM 세션 보관 실패. 정책과 용량을 확인하세요.\n'); }
    }
    return accepted;
  } finally {
    store.close();
  }
}

async function runHook(agent) {
  // 기본 모드에서는 원문과 도구 출력을 복제하지 않는다. 보고 실패로 에이전트 작업을 중단하지 않는다.
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of process.stdin) {
      bytes += chunk.length;
      if (bytes <= 1024 * 1024) chunks.push(chunk);
    }
    if (bytes <= 1024 * 1024) report(agent, JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    if (process.env.ACM_DEBUG_HOOK === '1') console.error('ACM 세션 보고를 건너뛰었습니다.');
  }
  process.stdout.write('{}\n');
}

module.exports = { report, runHook, workspace };
