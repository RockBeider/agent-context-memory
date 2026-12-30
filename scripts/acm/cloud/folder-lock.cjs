/**
 * scripts/acm/cloud/folder-lock.cjs
 *
 * Local Folder Provider용 프로세스 간 배타 잠금.
 * - 잠금은 단일 파일을 'wx'(없을 때만 생성)로 만드는 것으로만 획득한다. 소유자는 무작위 token으로 식별한다.
 * - 시간 경과만으로는 회수하지 않는다. 같은 호스트에서 소유 PID가 종료된 것이 확인된 잠금만 회수한다.
 *   다른 호스트의 잠금, 내용을 읽을 수 없는 잠금, 살아 있는 PID의 잠금은 기다리다 LOCKED 충돌을 반환하고 수동 복구를 안내한다.
 * - 회수는 회수 대상 token별 claim 파일을 'wx'로 만든 한 프로세스만 수행한다. claim을 얻은 뒤 잠금 token을 다시 확인하고
 *   같을 때만 지운다. 죽은 소유자는 해제할 수 없고 다른 회수자는 claim을 얻지 못하므로, 확인과 삭제 사이에 잠금이 바뀌지 않는다.
 *   token은 재사용되지 않으므로 claim을 지운 뒤 늦게 claim을 얻은 회수자는 다른 token을 보고 물러난다.
 * - 해제는 token이 자신의 것일 때만 지운다. 살아 있는 소유자의 잠금은 누구도 지우지 않으므로 확인과 삭제 사이에도 안전하다.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const LOCK_FILE_NAME = '.acm-lock';
const DEFAULT_LOCK_TIMEOUT_MS = 30000;
const held = new Set();
let exitHookInstalled = false;

function lockConflict(message, extra = {}) {
  return Object.assign(new Error(message), { code: 'CONFLICT', reason: 'LOCKED', ...extra });
}

function readOwner(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    const owner = JSON.parse(raw);
    if (owner && typeof owner.token === 'string' && owner.token) return owner;
  } catch (_) {}
  // 생성 직후 내용을 쓰는 중이거나 손상된 잠금: 소유자를 알 수 없으므로 살아 있는 것으로 취급한다.
  return { token: null };
}

/** 같은 호스트에서 종료가 확인된 PID만 false. 그 밖(다른 호스트, 권한 부족, 불명)은 true. */
function ownerAlive(owner, host = os.hostname()) {
  if (!owner || !owner.token || owner.host !== host || !Number.isInteger(owner.pid) || owner.pid <= 0) return true;
  if (owner.pid === process.pid) return true;
  try {
    process.kill(owner.pid, 0);
    return true;
  } catch (err) {
    return err.code !== 'ESRCH';
  }
}

function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on('exit', () => {
    for (const handle of [...held]) {
      try { handle.releaseSync(); } catch (_) {}
    }
  });
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function callHook(hooks, name, ...args) {
  if (hooks && typeof hooks[name] === 'function') await hooks[name](...args);
}

/** 죽은 소유자의 잠금을 회수한다. 회수했으면 true. */
async function reclaimDead(file, owner, hooks) {
  const claim = `${file}.claim-${owner.token}`;
  let fd;
  try {
    fd = fs.openSync(claim, 'wx');
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, host: os.hostname(), createdAt: new Date().toISOString() }));
  } catch (err) {
    if (err.code === 'EEXIST') return false;
    throw err;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  try {
    await callHook(hooks, 'afterClaim', owner);
    const current = readOwner(file);
    if (!current || current.token !== owner.token || ownerAlive(current)) return false;
    fs.unlinkSync(file);
    return true;
  } finally {
    try { fs.unlinkSync(claim); } catch (_) {}
  }
}

class FolderLock {
  constructor(file, token) {
    this.file = file;
    this.token = token;
    this.released = false;
  }

  /** 커밋 지점 직전에 호출한다. 잠금이 자신의 것이 아니면 아무것도 쓰지 않도록 충돌을 던진다. */
  assert() {
    const owner = readOwner(this.file);
    if (this.released || !owner || owner.token !== this.token) {
      throw lockConflict('잠금 소유권을 잃었습니다. 변경을 적용하지 않았습니다.', { lockLost: true, lockPath: this.file });
    }
  }

  releaseSync() {
    if (this.released) return;
    this.released = true;
    held.delete(this);
    const owner = readOwner(this.file);
    if (owner && owner.token === this.token) {
      try { fs.unlinkSync(this.file); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    }
  }

  async release() {
    this.releaseSync();
  }
}

/**
 * dir에 대한 잠금을 획득한다. timeoutMs 안에 얻지 못하면 code=CONFLICT, reason=LOCKED 오류를 던진다.
 * hooks는 테스트에서 경쟁 순서를 재현하기 위한 비동기 콜백(beforeReclaim, afterClaim)이다.
 */
async function acquireFolderLock(dir, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(0, options.timeoutMs) : DEFAULT_LOCK_TIMEOUT_MS;
  const hooks = options.hooks || null;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, LOCK_FILE_NAME);
  const token = crypto.randomBytes(16).toString('hex');
  const deadline = Date.now() + timeoutMs;
  let delay = 20;
  for (;;) {
    let fd;
    try {
      fd = fs.openSync(file, 'wx');
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    if (fd !== undefined) {
      try {
        fs.writeSync(fd, JSON.stringify({ token, pid: process.pid, host: os.hostname(), createdAt: new Date().toISOString() }));
      } finally {
        fs.closeSync(fd);
      }
      const handle = new FolderLock(file, token);
      held.add(handle);
      installExitHook();
      return handle;
    }
    const owner = readOwner(file);
    if (owner && !ownerAlive(owner)) {
      await callHook(hooks, 'beforeReclaim', owner);
      if (await reclaimDead(file, owner, hooks)) continue;
    }
    if (owner === null) continue;
    if (Date.now() >= deadline) {
      const who = owner && owner.token ? `${owner.host || 'unknown'} (pid ${owner.pid})` : 'unknown';
      throw lockConflict(
        `다른 작업이 잠금을 사용 중입니다: ${who}. 해당 작업이 끝나지 않았고 프로세스가 종료된 것이 확실하면 ${file} 파일을 지운 뒤 다시 시도하세요.`,
        { lockPath: file, lockOwner: owner && owner.token ? { host: owner.host, pid: owner.pid } : null }
      );
    }
    await sleep(Math.min(delay, Math.max(1, deadline - Date.now())));
    delay = Math.min(delay * 2, 200);
  }
}

module.exports = {
  LOCK_FILE_NAME,
  DEFAULT_LOCK_TIMEOUT_MS,
  acquireFolderLock,
  ownerAlive,
  readOwner,
};
