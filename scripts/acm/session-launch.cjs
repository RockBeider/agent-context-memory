const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, createHash } = require('node:crypto');

const digest = value => createHash('sha256').update(value).digest('hex');

// 설명에 들어간 예시와 실제 32바이트 토큰을 구분한다.
function containsLaunch(text) {
  return /\[acm-launch:TSK-[A-Z0-9-]+:[\w-]{43}\]/.test(text);
}

function parseLaunch(prompt) {
  if (typeof prompt !== 'string') return null;
  const match = /(?:^|\s)\[acm-launch:(TSK-[A-Z0-9-]+):([\w-]{43})\](?=\s|$)/.exec(prompt);
  if (!match || containsLaunch(prompt.slice(0, match.index)) ||
      containsLaunch(prompt.slice(match.index + match[0].length))) return null;
  return { code: match[1], hash: digest(match[2]) };
}

// 확장 호스트 전용. 원문은 저장소나 공개 MCP 도구로 전달하지 않는다.
function launchRequest({ rootDir, taskUid, agent, revoke }) {
  const { loadConfig, resolveStoragePath } = require('./storage/config.cjs');
  const { createMemoryStore } = require('./storage/memory-store.cjs');
  if (!fs.existsSync(path.join(rootDir, '.agents/acm/config.json'))) return null;
  const { storage } = loadConfig(rootDir);
  if (storage.provider !== 'sqlite' || !fs.existsSync(resolveStoragePath(rootDir, storage.dbPath))) return null;
  const store = createMemoryStore(rootDir, { skipProjection: true, skipMirror: true, skipWorkspaceRegistry: true });
  try {
    if (revoke) return store.revokeLaunch(revoke);
    const nonce = randomBytes(32).toString('base64url');
    const hash = digest(nonce);
    const code = store.issueLaunch(taskUid, agent, hash);
    return code ? { token: '[acm-launch:' + code + ':' + nonce + ']', hash } : null;
  } finally {
    store.close();
  }
}

module.exports = { parseLaunch, launchRequest, containsLaunch };

if (require.main === module) {
  try {
    process.stdout.write(JSON.stringify(launchRequest(JSON.parse(fs.readFileSync(0, 'utf8')))));
  } catch {
    process.exitCode = 1;
  }
}
