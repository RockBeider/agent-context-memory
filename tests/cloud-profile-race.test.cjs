#!/usr/bin/env node
/**
 * tests/cloud-profile-race.test.cjs
 *
 * 프로필 초기화·삭제와 push의 경쟁 조건 회귀 테스트(TSK-BEC2RC).
 * - Local Folder: 프로세스 간 잠금(별도 프로세스, 강제 종료 회수, 원격·생존 잠금 미회수, 이벤트 루프 정지, 회수 경쟁),
 *   잠금 안 재검증, 계보(lineage)로 초기화 전후 같은 리비전 구분, 중간 실패 무결성
 * - GitHub Vault: GraphQL updateRefs 조건부 변경, 오류·타임아웃·응답 유실 판정, REST fallback 금지
 * - 공통: 초기화 직후 stale push 자동 재시도 중단과 명시적 새 push 저장, 공개 출력에 내부 식별자 미노출
 * - ABA(TSK-D0P2RX): 확인 창 이후 초기화 + 같은 리비전 재생성은 stateId 불일치로 PROFILE_STALE(세 Provider, 뷰어 브리지)
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const { createMockGitHubServer, createMockGoogleDrive } = require('./helpers/cloud-mocks.cjs');
const { GoogleDriveProvider } = require('../scripts/acm/cloud/providers/google-drive.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const cloud = require('../scripts/acm/cloud/cloud-sync.cjs');
const { acquireFolderLock, LOCK_FILE_NAME } = require('../scripts/acm/cloud/folder-lock.cjs');
const { LocalFolderProvider } = require('../scripts/acm/cloud/providers/local-folder.cjs');
const { GitHubVaultProvider, ZERO_OID } = require('../scripts/acm/cloud/providers/github-vault.cjs');

const LOCK_MODULE = path.join(ROOT_DIR, 'scripts', 'acm', 'cloud', 'folder-lock.cjs');
const tempRoots = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function setupSqliteProject(dir) {
  saveConfig(dir, {
    version: 1,
    storage: { provider: 'sqlite', dbPath: '.agents/acm/local/memory.db', markdownProjection: false },
    language: 'en',
  });
  createMemoryStore(dir, { provider: 'sqlite' }).close();
}

function addTask(dir, title) {
  const store = createMemoryStore(dir);
  try { return store.upsertTask({ title, status: 'in_progress' }); } finally { store.close(); }
}

function hasTask(dir, title) {
  const store = createMemoryStore(dir);
  try { return store.listTasks({ includeDone: true }).some(t => t.title === title); } finally { store.close(); }
}

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

/** 프로토타입 메서드를 한 번만 가로챈다. 가로챈 동안 다시 호출되면 원래 메서드로 넘긴다(주입 작업 자체의 호출). */
function interceptOnce(proto, name, before) {
  const original = proto[name];
  let fired = false;
  proto[name] = async function (...args) {
    if (fired) return original.apply(this, args);
    fired = true;
    try { await before.call(this, ...args); } finally { proto[name] = original; }
    return original.apply(this, args);
  };
  return () => { proto[name] = original; };
}

async function deadPid() {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  const pid = child.pid;
  await new Promise(r => child.on('exit', r));
  return pid;
}

function writeLockFile(dir, owner) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, LOCK_FILE_NAME), JSON.stringify(owner));
}

/** 별도 프로세스가 잠금을 잡고 holdMs 동안 유지한다. block이면 동기 루프로 이벤트 루프를 멈춘다. */
function spawnHolder(dir, { holdMs, block = false }) {
  const code = `
    const { acquireFolderLock } = require(${JSON.stringify(LOCK_MODULE)});
    (async () => {
      const lock = await acquireFolderLock(${JSON.stringify(dir)}, { timeoutMs: 10000 });
      process.stdout.write('READY ' + lock.token + '\\n');
      const until = Date.now() + ${holdMs};
      if (${block}) { while (Date.now() < until) {} } else { await new Promise(r => setTimeout(r, ${holdMs})); }
      lock.assert();
      await lock.release();
      process.stdout.write('DONE\\n');
    })().catch((e) => { process.stdout.write('ERR ' + e.code + '\\n'); process.exit(1); });`;
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  const ready = deferred();
  child.stdout.on('data', (d) => {
    out += d.toString();
    const m = /READY (\w+)/.exec(out);
    if (m) ready.resolve(m[1]);
  });
  child.stderr.on('data', (d) => { out += d.toString(); });
  const exited = new Promise(r => child.on('exit', (code) => r({ code, out })));
  return { child, ready: ready.promise, exited };
}

function manifestOf(revision, lineageId) {
  const manifest = { schemaVersion: 1, revision, projectId: 'race-proj', files: {} };
  if (lineageId) manifest.lineageId = lineageId;
  return manifest;
}

function writeRev(provider, revision, options = {}) {
  const manifest = manifestOf(revision, options.lineageId);
  return provider.writeProject('race-proj', { 'manifest.json': Buffer.from(JSON.stringify(manifest)) }, { manifest, ...options });
}

// ----------------------------------------------------------------------
// A. Local Folder 잠금
// ----------------------------------------------------------------------
async function testFolderLock() {
  console.log('[A] Local Folder lock: wx ownership, safe reclaim, no time-based takeover');
  const dir = makeTempDir('acm-lock-');
  const lockPath = path.join(dir, LOCK_FILE_NAME);

  // A1. 같은 프로세스의 두 번째 획득은 해제될 때까지 기다린다.
  const first = await acquireFolderLock(dir, { timeoutMs: 1000 });
  const waiting = acquireFolderLock(dir, { timeoutMs: 3000 });
  await sleep(80);
  first.assert();
  await first.release();
  const second = await waiting;
  second.assert();
  assert.throws(() => first.assert(), e => e.code === 'CONFLICT' && e.lockLost, 'released handle must not pass assert');
  await second.release();
  assert.ok(!fs.existsSync(lockPath));

  // A2. 별도 프로세스가 잡은 잠금: 기다린 뒤 획득한다.
  const holder = spawnHolder(dir, { holdMs: 700 });
  await holder.ready;
  const started = Date.now();
  const afterHolder = await acquireFolderLock(dir, { timeoutMs: 10000 });
  assert.ok(Date.now() - started >= 300, 'must wait for the other process');
  await afterHolder.release();
  const holderResult = await holder.exited;
  assert.strictEqual(holderResult.code, 0, holderResult.out);
  assert.ok(holderResult.out.includes('DONE'));

  // A3. 이벤트 루프를 동기 작업으로 멈춘 정상 소유자는 시간이 지나도 잠금을 빼앗기지 않는다.
  const blocked = spawnHolder(dir, { holdMs: 1500, block: true });
  const blockedToken = await blocked.ready;
  await assert.rejects(acquireFolderLock(dir, { timeoutMs: 400 }),
    e => e.code === 'CONFLICT' && e.reason === 'LOCKED' && e.lockPath === lockPath);
  assert.strictEqual(JSON.parse(fs.readFileSync(lockPath, 'utf8')).token, blockedToken, 'a live owner must keep its lock');
  const blockedResult = await blocked.exited;
  assert.strictEqual(blockedResult.code, 0, `blocked owner must finish normally: ${blockedResult.out}`);
  assert.ok(!fs.existsSync(lockPath));

  // A4. 강제 종료된 같은 호스트 소유자의 잠금은 회수한다.
  const killed = spawnHolder(dir, { holdMs: 60000 });
  await killed.ready;
  killed.child.kill('SIGKILL');
  await killed.exited;
  const reclaimed = await acquireFolderLock(dir, { timeoutMs: 5000 });
  reclaimed.assert();
  await reclaimed.release();

  // A5. 다른 호스트의 잠금, 내용을 알 수 없는 잠금은 시간이 지나도 회수하지 않는다.
  writeLockFile(dir, { token: 'remote-token', pid: 1, host: `${os.hostname()}-other`, createdAt: '2000-01-01T00:00:00Z' });
  await assert.rejects(acquireFolderLock(dir, { timeoutMs: 250 }), e => e.reason === 'LOCKED' && e.lockOwner.host.endsWith('-other'));
  assert.strictEqual(JSON.parse(fs.readFileSync(lockPath, 'utf8')).token, 'remote-token');
  fs.writeFileSync(lockPath, '');
  await assert.rejects(acquireFolderLock(dir, { timeoutMs: 250 }), e => e.reason === 'LOCKED');
  assert.strictEqual(fs.readFileSync(lockPath, 'utf8'), '');
  fs.unlinkSync(lockPath);

  // A6. 살아 있는 같은 호스트 PID의 잠금은 회수하지 않는다.
  const alive = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  writeLockFile(dir, { token: 'alive-token', pid: alive.pid, host: os.hostname() });
  await assert.rejects(acquireFolderLock(dir, { timeoutMs: 250 }), e => e.reason === 'LOCKED');
  assert.strictEqual(JSON.parse(fs.readFileSync(lockPath, 'utf8')).token, 'alive-token');
  alive.kill('SIGKILL');
  await new Promise(r => alive.on('exit', r));
  const afterAlive = await acquireFolderLock(dir, { timeoutMs: 3000 });
  await afterAlive.release();

  // A7. 회수 경쟁: A가 죽은 잠금 X를 확인하고 멈춘 사이 B가 X를 회수·획득·해제하고 C가 새로 획득한다.
  //     A가 재개해도 C의 잠금을 지우지 않아야 하며 소유자는 항상 한 명이다(세대 번호 재사용 시나리오의 회귀).
  writeLockFile(dir, { token: 'dead-x', pid: await deadPid(), host: os.hostname() });
  const paused = deferred();
  const resume = deferred();
  const lockA = acquireFolderLock(dir, {
    timeoutMs: 600,
    hooks: { beforeReclaim: async (owner) => { if (owner.token === 'dead-x') { paused.resolve(); await resume.promise; } } },
  });
  await paused.promise;
  const lockB = await acquireFolderLock(dir, { timeoutMs: 2000 });
  await lockB.release();
  const lockC = await acquireFolderLock(dir, { timeoutMs: 2000 });
  resume.resolve();
  await assert.rejects(lockA, e => e.reason === 'LOCKED', 'A must not take over C');
  lockC.assert();
  assert.strictEqual(JSON.parse(fs.readFileSync(lockPath, 'utf8')).token, lockC.token);
  assert.deepStrictEqual(fs.readdirSync(dir).filter(n => n.includes('.claim-')), [], 'claim files must be cleaned up');
  await lockC.release();

  // A8. claim을 얻은 직후 소유자가 바뀌어도 지우지 않는다(claim 뒤 재확인).
  writeLockFile(dir, { token: 'dead-y', pid: await deadPid(), host: os.hostname() });
  const afterClaimSwap = acquireFolderLock(dir, {
    timeoutMs: 400,
    hooks: { afterClaim: async () => {
      fs.writeFileSync(lockPath, JSON.stringify({ token: 'fresh-z', pid: process.pid, host: os.hostname() }));
    } },
  });
  await assert.rejects(afterClaimSwap, e => e.reason === 'LOCKED');
  assert.strictEqual(JSON.parse(fs.readFileSync(lockPath, 'utf8')).token, 'fresh-z');
  fs.unlinkSync(lockPath);
}

// ----------------------------------------------------------------------
// B. Local Folder Provider 조건부 쓰기·삭제
// ----------------------------------------------------------------------
async function testLocalProvider() {
  console.log('[B] Local Folder provider: in-lock recheck, lineage, default profile, mid-failure integrity');
  const folder = makeTempDir('acm-lf-');
  const provider = new LocalFolderProvider({ folderPath: folder, lockTimeoutMs: 5000 });
  const projectDir = path.join(folder, 'projects', 'race-proj');
  const manifestPath = path.join(projectDir, 'manifest.json');
  const readRev = () => JSON.parse(fs.readFileSync(manifestPath, 'utf8')).revision;

  await writeRev(provider, 1, { expectedRevision: null, lineageId: 'L0' });
  await assert.rejects(writeRev(provider, 1, { expectedRevision: null, lineageId: 'L0' }),
    e => e.code === 'CONFLICT' && !e.remoteReset, 'creating over an existing manifest must conflict');
  await writeRev(provider, 2, { expectedRevision: 1, expectedLineage: 'L0', lineageId: 'L0' });
  await assert.rejects(writeRev(provider, 3, { expectedRevision: 1, expectedLineage: 'L0' }),
    e => e.code === 'CONFLICT' && !e.remoteReset && e.remoteRevision === 2);
  await assert.rejects(writeRev(provider, 3, { expectedRevision: 2, expectedLineage: 'OTHER' }),
    e => e.code === 'CONFLICT' && e.remoteReset, 'a different lineage means the remote was reset and rewritten');
  assert.strictEqual(readRev(), 2);

  // 기본 프로필(profile.json 없음) 초기화: 리비전이 다르면 거부, 같으면 적용
  const [defaultProfile] = await provider.listProfiles('race-proj');
  assert.deepStrictEqual(Object.keys(defaultProfile).sort(), ['displayName', 'id', 'revision'], 'identity must stay hidden');
  assert.deepStrictEqual(defaultProfile.identity, { revision: 2, lineage: 'L0' });
  await assert.rejects(provider.clearProfile('race-proj', false, { expected: { revision: 1, lineage: 'L0' } }),
    e => e.code === 'CONFLICT' && e.remoteRevision === 2);
  assert.strictEqual(readRev(), 2);

  // 잠금을 잡은 다른 writer가 Rev 3을 쓰고 해제하면, 대기하던 초기화는 잠금 안 재검증에서 거부된다(최종 변경 직전 경쟁).
  const writer = await acquireFolderLock(projectDir, { timeoutMs: 1000 });
  const pendingClear = provider.clearProfile('race-proj', false, { expected: { revision: 2, lineage: 'L0' } });
  await sleep(60);
  fs.writeFileSync(manifestPath, JSON.stringify(manifestOf(3, 'L0')));
  await writer.release();
  await assert.rejects(pendingClear, e => e.code === 'CONFLICT' && e.remoteRevision === 3);
  assert.strictEqual(readRev(), 3, 'the newer revision must survive');

  // 초기화 이후 다시 쓴 같은 리비전(ABA)은 계보로 구분된다.
  await provider.clearProfile('race-proj', false, { expected: { revision: 3, lineage: 'L0' } });
  assert.ok(!fs.existsSync(manifestPath));
  await assert.rejects(writeRev(provider, 4, { expectedRevision: 3, expectedLineage: 'L0' }),
    e => e.code === 'CONFLICT' && e.remoteReset, 'expected manifest disappeared');
  await writeRev(provider, 1, { expectedRevision: null, lineageId: 'L1' });
  await assert.rejects(provider.clearProfile('race-proj', false, { expected: { revision: 1, lineage: 'L0' } }),
    e => e.code === 'CONFLICT', 'old Rev 1 and new Rev 1 must be distinguished');
  await assert.rejects(writeRev(provider, 2, { expectedRevision: 1, expectedLineage: 'L0' }),
    e => e.code === 'CONFLICT' && e.remoteReset);

  // 손상된 manifest는 덮어쓰지 않는다.
  fs.writeFileSync(manifestPath, '{broken');
  await assert.rejects(writeRev(provider, 2, { expectedRevision: 1 }), e => e.code === 'INVALID_MANIFEST');
  assert.strictEqual(fs.readFileSync(manifestPath, 'utf8'), '{broken');
  fs.writeFileSync(manifestPath, JSON.stringify(manifestOf(1, 'L1')));

  // 프로필 삭제 후 소실된 대상
  provider.profileId = 'ABCDEF';
  await provider.saveProfile('race-proj', 'Work', true);
  const profileDir = path.join(projectDir, 'profiles', 'ABCDEF');
  await writeRev(provider, 1, { expectedRevision: null, lineageId: 'P1' });
  fs.rmSync(path.join(profileDir, 'profile.json'));
  await assert.rejects(provider.clearProfile('race-proj', true, { expected: { revision: 1, lineage: 'P1' } }),
    e => e.code === 'PROFILE_NOT_FOUND');
  await assert.rejects(provider.saveProfile('race-proj', 'X', false), e => e.code === 'PROFILE_NOT_FOUND');
  fs.writeFileSync(path.join(profileDir, 'profile.json'), JSON.stringify({ displayName: 'Work' }));

  // 중간 실패: manifest(커밋 지점) 삭제 뒤 실패하면 Rev 0 상태로 남고 잠금은 풀리며, Rev 0으로 재시도하면 정리된다.
  fs.mkdirSync(path.join(profileDir, 'history'), { recursive: true });
  fs.writeFileSync(path.join(profileDir, 'history', 'rev-0.zip'), 'x');
  const rmSync = fs.rmSync;
  let calls = 0;
  fs.rmSync = function (target, ...rest) {
    if (String(target).startsWith(profileDir) && ++calls === 2) throw new Error('injected rm failure');
    return rmSync.call(this, target, ...rest);
  };
  try {
    await assert.rejects(provider.clearProfile('race-proj', true, { expected: { revision: 1, lineage: 'P1' } }),
      /injected rm failure/);
  } finally { fs.rmSync = rmSync; }
  assert.ok(!fs.existsSync(path.join(profileDir, 'manifest.json')) && fs.existsSync(path.join(profileDir, 'profile.json')));
  assert.ok(!fs.existsSync(path.join(projectDir, LOCK_FILE_NAME)), 'lock must be released after an exception');
  await provider.clearProfile('race-proj', true, { expected: { revision: 0, lineage: null } });
  assert.ok(!fs.existsSync(profileDir));
  provider.profileId = null;
}

// ----------------------------------------------------------------------
// C. cloud-sync + Local Folder 통합
// ----------------------------------------------------------------------
function cloudStateOf(root) {
  const store = createMemoryStore(root);
  try { return store.getSyncHistory ? store.getSyncHistory(20) : []; } finally { store.close(); }
}

// 뷰어 확인 창이 보낸 값과 같다: 목록에서 읽은 프로젝트·현재 프로필·대상 리비전·상태 식별자(stateId).
async function confirmOf(root, opts, projectId, profileId) {
  const list = await cloud.listCloudProfiles(root, opts);
  const target = list.profiles.find(p => p.id === profileId);
  assert.ok(target, `profile ${profileId} must be listed`);
  return { projectId, currentId: list.currentId, profileId, revision: target.revision, stateId: target.stateId };
}

function hashTree(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else out.push([path.relative(dir, p), crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')]);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

/**
 * ABA(TSK-D0P2RX): A가 확인 창을 연 뒤 B가 같은 프로필을 초기화하고 같은 리비전까지 다시 저장한다.
 * 리비전 번호가 같아도 A의 초기화·삭제는 PROFILE_STALE(409)이고 원격 데이터·이력·A의 로컬 동기화 상태는 그대로다.
 * 목록을 새로 고쳐 다시 확인한 요청은 성공한다.
 */
async function assertProfileAba({ label, rootA, rootB, opts, projectId, profileId, op, snapshot }) {
  await cloud.pullCloudSync(rootB, opts);
  const confirmed = await confirmOf(rootA, opts, projectId, profileId);
  assert.ok(confirmed.revision > 0, `${label}: target must hold data`);
  assert.strictEqual(typeof confirmed.stateId, 'string', `${label}: stateId must be listed`);

  await cloud.resetCloudProfile(rootB, { ...opts, profileId, expect: await confirmOf(rootB, opts, projectId, profileId) });
  for (let r = 1; r <= confirmed.revision; r++) {
    addTask(rootB, `${label} recreated ${r}`);
    assert.strictEqual((await cloud.pushCloudSync(rootB, opts)).revision, r);
  }
  const recreated = await confirmOf(rootA, opts, projectId, profileId);
  assert.strictEqual(recreated.revision, confirmed.revision, `${label}: same revision number recreated`);
  assert.notStrictEqual(recreated.stateId, confirmed.stateId, `${label}: stateId must change across reset`);

  const remoteBefore = await snapshot();
  const localBefore = JSON.stringify(cloudStateOf(rootA));
  const call = op === 'reset' ? cloud.resetCloudProfile : cloud.deleteCloudProfile;
  await assert.rejects(call(rootA, { ...opts, profileId, expect: confirmed }),
    e => e.code === 'PROFILE_STALE' && e.statusCode === 409, `${label}: stale ${op}`);
  assert.deepStrictEqual(await snapshot(), remoteBefore, `${label}: remote data and history must be preserved`);
  assert.strictEqual(JSON.stringify(cloudStateOf(rootA)), localBefore, `${label}: local sync state must be untouched`);

  const applied = await call(rootA, { ...opts, profileId, expect: await confirmOf(rootA, opts, projectId, profileId) });
  assert.strictEqual(applied.ok, true, `${label}: refreshed confirmation must succeed`);
  assert.strictEqual(applied.deleted, op === 'delete');
}

async function testLocalCloud() {
  console.log('[C] cloud-sync + Local Folder: stale reset/delete, concurrency, dryRun, stale push and ABA');
  const vault = makeTempDir('acm-vault-');
  const pcA = makeTempDir('acm-pca-');
  const pcB = makeTempDir('acm-pcb-');
  setupSqliteProject(pcA);
  setupSqliteProject(pcB);
  const opts = { projectId: 'race-local', lockTimeoutMs: 5000 };
  await cloud.setupCloudSync(pcA, { provider: 'local-folder', folderPath: vault, projectId: 'race-local' });
  await cloud.setupCloudSync(pcB, { provider: 'local-folder', folderPath: vault, projectId: 'race-local' });
  const remoteRev = async () => (await cloud.getCloudStatus(pcB, opts)).remoteRevision;
  const manifestPath = path.join(vault, 'projects', 'race-local', 'manifest.json');

  addTask(pcA, 'A rev1');
  assert.strictEqual((await cloud.pushCloudSync(pcA, opts)).revision, 1);
  await cloud.pullCloudSync(pcB, opts);
  addTask(pcB, 'B rev2');
  assert.strictEqual((await cloud.pushCloudSync(pcB, opts)).revision, 2);
  await cloud.pullCloudSync(pcA, opts);

  // C1. Rev 2 검증 직후 다른 PC가 Rev 3을 저장하면 초기화·삭제는 PROFILE_STALE이고 최신 데이터·이력·로컬 상태를 보존한다.
  const expect = { projectId: 'race-local', currentId: 'default', profileId: 'default', revision: 2 };
  const historyBefore = cloudStateOf(pcA).length;
  const statusBefore = await cloud.getCloudStatus(pcA, opts);
  addTask(pcB, 'B rev3');
  interceptOnce(LocalFolderProvider.prototype, 'clearProfile', async () => {
    assert.strictEqual((await cloud.pushCloudSync(pcB, opts)).revision, 3);
  });
  await assert.rejects(cloud.resetCloudProfile(pcA, { ...opts, profileId: 'default', expect }),
    e => e.code === 'PROFILE_STALE' && e.statusCode === 409);
  assert.strictEqual(await remoteRev(), 3);
  assert.ok(fs.existsSync(path.join(vault, 'projects', 'race-local', 'history', 'rev-2.zip')), 'history must be kept');
  assert.strictEqual(cloudStateOf(pcA).length, historyBefore, 'local sync history must be untouched');
  assert.strictEqual((await cloud.getCloudStatus(pcA, opts)).localRevision, statusBefore.localRevision);

  // C2. 같은 경쟁을 뷰어 브리지로 요청해도 PROFILE_STALE이다.
  addTask(pcB, 'B rev4');
  const confirmedRev3 = await confirmOf(pcA, opts, 'race-local', 'default');
  assert.strictEqual(confirmedRev3.revision, 3);
  interceptOnce(LocalFolderProvider.prototype, 'clearProfile', async () => {
    await cloud.pushCloudSync(pcB, opts);
  });
  const viewerStale = await cloud.viewerCloudProfile(pcA, { confirm: true, op: 'reset', ...confirmedRev3 }, { lang: 'en' });
  assert.strictEqual(viewerStale.reason, 'PROFILE_STALE');
  assert.strictEqual(await remoteRev(), 4);

  // C3. dryRun은 아무것도 바꾸지 않는다.
  const dry = await cloud.resetCloudProfile(pcA, { ...opts, profileId: 'default', dryRun: true,
    expect: { ...expect, revision: 4 } });
  assert.strictEqual(dry.dryRun, true);
  assert.strictEqual(await remoteRev(), 4);

  // C3b. MCP: acm_cloud_sync profile_reset 경합은 기존 계약대로 isError, 뷰어 브리지(cloud_profile)는 structuredContent.reason
  const mcp = require('../scripts/acm/mcp-server.cjs');
  const mcpCtx = mcp.createToolContext({ rootDir: pcA });
  const callTool = async (name, args, id) => (await mcp.handleJsonRpcMessage(
    { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: { ...args, rootDir: pcA } } }, mcpCtx)).result;
  addTask(pcB, 'B rev5');
  interceptOnce(LocalFolderProvider.prototype, 'clearProfile', async () => { await cloud.pushCloudSync(pcB, opts); });
  const mcpReset = await callTool('acm_cloud_sync', { action: 'profile_reset', profileId: 'default', confirm: true }, 901);
  assert.strictEqual(mcpReset.isError, true, JSON.stringify(mcpReset));
  assert.ok(JSON.parse(mcpReset.content[0].text).error);
  assert.strictEqual(await remoteRev(), 5);
  addTask(pcB, 'B rev6');
  const confirmedRev5 = await confirmOf(pcA, opts, 'race-local', 'default');
  assert.strictEqual(confirmedRev5.revision, 5);
  interceptOnce(LocalFolderProvider.prototype, 'clearProfile', async () => { await cloud.pushCloudSync(pcB, opts); });
  const bridge = await callTool('acm_viewer_data', { action: 'cloud_profile', payload: { confirm: true, op: 'reset',
    ...confirmedRev5 } }, 902);
  assert.ok(!bridge.isError, JSON.stringify(bridge));
  assert.strictEqual(bridge.structuredContent.reason, 'PROFILE_STALE');
  assert.strictEqual(await remoteRev(), 6);

  // C4. 동시 초기화 두 건: 하나만 적용되고 다른 하나는 PROFILE_STALE이다.
  const work = await cloud.createCloudProfile(pcA, { ...opts, displayName: 'Work' });
  const workOpts = { ...opts, profileId: work.profile.id };
  await cloud.switchCloudProfile(pcB, workOpts);
  addTask(pcB, 'work data');
  await cloud.pushCloudSync(pcB, opts);
  const workExpect = { projectId: 'race-local', currentId: 'default', profileId: work.profile.id, revision: 1 };
  const results = await Promise.allSettled([
    cloud.resetCloudProfile(pcA, { ...workOpts, expect: workExpect }),
    cloud.resetCloudProfile(pcA, { ...workOpts, expect: workExpect }),
  ]);
  assert.strictEqual(results.filter(r => r.status === 'fulfilled').length, 1, JSON.stringify(results));
  assert.strictEqual(results.find(r => r.status === 'rejected').reason.code, 'PROFILE_STALE');

  // C5. 초기화가 끝난 뒤 시작한 push는 초기화된 원격을 읽으므로 새 계보의 Rev 1로 정상 저장된다.
  addTask(pcB, 'work after reset');
  assert.strictEqual((await cloud.pushCloudSync(pcB, opts)).revision, 1);

  // C6. 삭제: 확인 뒤 다른 PC가 저장하면 PROFILE_STALE, 최신 리비전으로 다시 확인하면 삭제된다.
  const delExpect = { ...workExpect, revision: 1 };
  addTask(pcB, 'work before delete');
  interceptOnce(LocalFolderProvider.prototype, 'clearProfile', async () => { await cloud.pushCloudSync(pcB, opts); });
  await cloud.switchCloudProfile(pcB, workOpts);
  await assert.rejects(cloud.deleteCloudProfile(pcA, { ...workOpts, expect: delExpect }), e => e.code === 'PROFILE_STALE');
  const workDir = path.join(vault, 'projects', 'race-local', 'profiles', work.profile.id);
  assert.ok(fs.existsSync(path.join(workDir, 'profile.json')));
  await cloud.switchCloudProfile(pcB, { ...opts, profileId: 'default' });
  const deleted = await cloud.deleteCloudProfile(pcA, { ...workOpts, expect: { ...delExpect, revision: 2 } });
  assert.strictEqual(deleted.deleted, true);
  assert.ok(!fs.existsSync(workDir));
  assert.ok(fs.existsSync(manifestPath), 'deleting a profile must not touch the default profile');

  // C7. ABA: 확인 뒤 초기화 + 같은 리비전 재생성(새 계보)이면 리비전이 같아도 PROFILE_STALE이다(TSK-D0P2RX).
  const listedLocal = await cloud.listCloudProfiles(pcA, opts);
  for (const p of listedLocal.profiles) {
    assert.match(p.stateId, /^[0-9a-f]{32}$/, 'stateId must be an opaque hash');
    assert.ok(!('identity' in p) && !('lineage' in p), 'internal identity must not be exposed');
  }
  const projectDir = path.join(vault, 'projects', 'race-local');
  const localSnapshot = async () => hashTree(projectDir);
  await assertProfileAba({ label: 'local reset', rootA: pcA, rootB: pcB, opts, projectId: 'race-local',
    profileId: 'default', op: 'reset', snapshot: localSnapshot });
  addTask(pcB, 'local default after aba');
  await cloud.pushCloudSync(pcB, opts);
  const abaWork = await cloud.createCloudProfile(pcA, { ...opts, displayName: 'ABA work' });
  await cloud.switchCloudProfile(pcB, { ...opts, profileId: abaWork.profile.id });
  addTask(pcB, 'aba work rev1');
  await cloud.pushCloudSync(pcB, opts);
  await assertProfileAba({ label: 'local delete', rootA: pcA, rootB: pcB, opts, projectId: 'race-local',
    profileId: abaWork.profile.id, op: 'delete', snapshot: localSnapshot });
  assert.ok(!fs.existsSync(path.join(projectDir, 'profiles', abaWork.profile.id)));
  await cloud.switchCloudProfile(pcB, { ...opts, profileId: 'default' });

  // C8. 뷰어 브리지: 같은 ABA는 PROFILE_STALE, 확인 창 작업(전환·초기화·삭제)은 stateId가 필수다.
  const viewerConfirmed = await confirmOf(pcA, opts, 'race-local', 'default');
  await cloud.resetCloudProfile(pcB, { ...opts, profileId: 'default', expect: await confirmOf(pcB, opts, 'race-local', 'default') });
  for (let r = 1; r <= viewerConfirmed.revision; r++) {
    addTask(pcB, `viewer aba ${r}`);
    await cloud.pushCloudSync(pcB, opts);
  }
  const viewerBefore = hashTree(projectDir);
  const viewerAba = await cloud.viewerCloudProfile(pcA, { confirm: true, op: 'reset', ...viewerConfirmed }, { lang: 'en' });
  assert.strictEqual(viewerAba.reason, 'PROFILE_STALE');
  assert.deepStrictEqual(hashTree(projectDir), viewerBefore, 'viewer ABA must keep the recreated data');
  for (const op of ['switch', 'reset', 'delete']) {
    const { stateId, ...withoutState } = await confirmOf(pcA, opts, 'race-local', 'default');
    const res = await cloud.viewerCloudProfile(pcA, { confirm: true, op, ...withoutState }, { lang: 'en' });
    assert.strictEqual(res.reason, 'INVALID', `viewer ${op} must require stateId`);
    assert.ok(stateId);
  }
  const viewerApplied = await cloud.viewerCloudProfile(pcA, { confirm: true, op: 'reset',
    ...(await confirmOf(pcA, opts, 'race-local', 'default')) }, { lang: 'en' });
  assert.strictEqual(viewerApplied.ok, true, JSON.stringify(viewerApplied));
  assert.strictEqual(await remoteRev(), 0);
}

async function testStalePush() {
  console.log('[C6] stale push: reset detected mid-push stops retry; explicit new push saves; ABA by lineage');
  const vault = makeTempDir('acm-vault-sp-');
  const pcA = makeTempDir('acm-sp-a-');
  const pcB = makeTempDir('acm-sp-b-');
  setupSqliteProject(pcA);
  setupSqliteProject(pcB);
  const opts = { projectId: 'race-push', lockTimeoutMs: 5000 };
  await cloud.setupCloudSync(pcA, { provider: 'local-folder', folderPath: vault, projectId: 'race-push' });
  await cloud.setupCloudSync(pcB, { provider: 'local-folder', folderPath: vault, projectId: 'race-push' });
  const manifestPath = path.join(vault, 'projects', 'race-push', 'manifest.json');
  const remoteManifest = () => (fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null);

  addTask(pcA, 'A base');
  await cloud.pushCloudSync(pcA, opts);
  await cloud.pullCloudSync(pcB, opts);
  const resetFromB = async () => {
    const list = await cloud.listCloudProfiles(pcB, opts);
    const def = list.profiles.find(p => p.id === 'default');
    await cloud.resetCloudProfile(pcB, { ...opts, profileId: 'default',
      expect: { projectId: 'race-push', currentId: 'default', profileId: 'default', revision: def.revision } });
  };

  // (1) A가 Rev 1을 읽고 저장하기 직전에 B가 초기화: 기대한 manifest가 사라져 자동 재시도 없이 REMOTE_RESET.
  addTask(pcA, 'A stale 1');
  interceptOnce(LocalFolderProvider.prototype, 'writeProject', resetFromB);
  await assert.rejects(cloud.pushCloudSync(pcA, opts), e => e.code === 'REMOTE_RESET' && e.statusCode === 409);
  assert.strictEqual(remoteManifest(), null, 'stale push must not resurrect data after a reset');

  // 사용자가 초기화 이후 명시적으로 새 push를 실행하면 정상 저장된다(새 계보).
  const fresh = await cloud.pushCloudSync(pcA, opts);
  assert.strictEqual(fresh.revision, 1);
  const lineage1 = remoteManifest().lineageId;
  assert.ok(lineage1 && lineage1 !== 'legacy');
  await cloud.pullCloudSync(pcB, opts);
  assert.ok(hasTask(pcB, 'A stale 1'));

  // (2) ABA: A가 Rev 1(계보 L1)을 읽은 뒤 B가 초기화하고 B가 먼저 새 Rev 1(계보 L2)을 저장했다.
  //     리비전 번호는 같지만 계보가 달라 A의 저장은 REMOTE_RESET이고 B의 새 Rev 1은 보존된다.
  addTask(pcA, 'A stale 2');
  addTask(pcB, 'B after reset');
  interceptOnce(LocalFolderProvider.prototype, 'writeProject', async () => {
    await resetFromB();
    assert.strictEqual((await cloud.pushCloudSync(pcB, opts)).revision, 1);
  });
  await assert.rejects(cloud.pushCloudSync(pcA, opts), e => e.code === 'REMOTE_RESET');
  const afterAba = remoteManifest();
  assert.strictEqual(afterAba.revision, 1);
  assert.notStrictEqual(afterAba.lineageId, lineage1, 'B started a new lineage after the reset');
  const bLineage = afterAba.lineageId;

  // (3) 일반 리비전 충돌은 자동 병합·재시도를 유지한다.
  addTask(pcA, 'A normal conflict');
  addTask(pcB, 'B normal conflict');
  interceptOnce(LocalFolderProvider.prototype, 'writeProject', async () => {
    await cloud.pushCloudSync(pcB, opts);
  });
  const merged = await cloud.pushCloudSync(pcA, opts);
  assert.strictEqual(merged.retries, 1);
  assert.strictEqual(remoteManifest().lineageId, bLineage, 'ordinary updates keep the lineage');
  await cloud.pullCloudSync(pcB, opts);
  assert.ok(hasTask(pcB, 'A normal conflict') && hasTask(pcB, 'B normal conflict'));

  // (4) 자동 재시도 중의 ABA: 첫 시도는 일반 충돌, 재시도 전에 초기화와 새 Rev가 생기면 계보 변경으로 중단한다.
  addTask(pcA, 'A retry aba');
  const proto = LocalFolderProvider.prototype;
  const originalRead = proto.readProject;
  let reads = 0;
  let injecting = false;
  proto.readProject = async function (...args) {
    if (!injecting) {
      reads += 1;
      if (reads === 2) {
        injecting = true;
        try {
          await resetFromB();
          await cloud.pushCloudSync(pcB, opts);
        } finally { injecting = false; }
      }
    }
    return originalRead.apply(this, args);
  };
  interceptOnce(proto, 'writeProject', async () => {
    injecting = true;
    try { await cloud.pushCloudSync(pcB, opts); } finally { injecting = false; }
  });
  try {
    await assert.rejects(cloud.pushCloudSync(pcA, opts), e => e.code === 'REMOTE_RESET');
  } finally { proto.readProject = originalRead; }
  assert.notStrictEqual(remoteManifest().lineageId, bLineage);
  assert.ok(!JSON.stringify(remoteManifest()).includes('A retry aba'));
}

// ----------------------------------------------------------------------
// D. GitHub Vault
// ----------------------------------------------------------------------
function advanceBranch(repoObj, branch) {
  const current = repoObj.refs.get(branch);
  const commit = repoObj.commits.get(current);
  const sha = crypto.randomBytes(20).toString('hex');
  repoObj.commits.set(sha, { sha, message: 'other pc', tree: { sha: commit.tree.sha }, parents: [current] });
  repoObj.refs.set(branch, sha);
  return sha;
}

async function testGitHub() {
  console.log('[D] GitHub Vault: updateRefs conditional reset/delete, errors, timeouts, no REST fallback');
  const mock = createMockGitHubServer();
  const apiBaseUrl = await mock.listen();
  try {
    mock.seedRepo('vaultowner/race-vault');
    const repoObj = mock.state.repos.get('vaultowner/race-vault');
    const ghA = makeTempDir('acm-gha-');
    const ghB = makeTempDir('acm-ghb-');
    setupSqliteProject(ghA);
    setupSqliteProject(ghB);
    const base = { apiBaseUrl, token: 'tok_race', projectId: 'race-gh', graphqlTimeoutMs: 400 };
    for (const dir of [ghA, ghB]) {
      await cloud.setupCloudSync(dir, { provider: 'github-vault', repo: 'vaultowner/race-vault', ...base });
    }
    addTask(ghA, 'gh base');
    await cloud.pushCloudSync(ghA, base);
    await cloud.pullCloudSync(ghB, base);

    // 공개 출력에는 내부 SHA가 없다.
    const listed = await cloud.listCloudProfiles(ghA, base);
    assert.ok(!JSON.stringify(listed).includes(repoObj.refs.get('main')), 'commit SHA must not be exposed');
    for (const p of listed.profiles) assert.ok(!('sha' in p) && !('identity' in p));

    const work = await cloud.createCloudProfile(ghA, { ...base, displayName: 'Work' });
    const workBranch = work.profile.branch;
    const workOpts = { ...base, profileId: work.profile.id };
    await cloud.switchCloudProfile(ghB, workOpts);
    addTask(ghB, 'gh work 1');
    await cloud.pushCloudSync(ghB, base);
    // 프로필 작업 구간에서는 REST로 ref를 바꾸는 호출이 없어야 한다(주입한 다른 PC의 push 제외).
    const noRest = async (fn) => {
      const before = mock.state.restRefMutations;
      const out = await fn();
      assert.strictEqual(mock.state.restRefMutations, before, 'profile paths must never mutate refs over REST');
      return out;
    };
    const revOf = async () => (await cloud.listCloudProfiles(ghA, base)).profiles.find(p => p.id === work.profile.id).revision;
    const expectFor = async () => ({ projectId: 'race-gh', currentId: 'default', profileId: work.profile.id, revision: await revOf() });

    // D1. updateRefs 직전에 다른 PC가 push: beforeOid 불일치로 PROFILE_STALE, 최신 커밋 보존
    for (const op of ['reset', 'delete']) {
      addTask(ghB, `gh work ${op}`);
      const expect = await expectFor();
      mock.state.graphqlHook = async () => {
        mock.state.graphqlHook = null;
        await cloud.pushCloudSync(ghB, base);
      };
      const call = op === 'reset' ? cloud.resetCloudProfile : cloud.deleteCloudProfile;
      await assert.rejects(call(ghA, { ...workOpts, expect }), e => e.code === 'PROFILE_STALE', op);
      assert.ok(repoObj.refs.has(workBranch), `${op}: branch must survive`);
      assert.strictEqual(await revOf(), expect.revision + 1, `${op}: newer revision must survive`);
    }

    // HTTP 200이어도 다른 PC가 갱신한 ref가 남아 있으면 삭제 성공이 아니다.
    for (const data of [null, { updateRefs: null }, { updateRefs: { clientMutationId: null } }]) {
      const expect = await expectFor();
      addTask(ghB, `gh concurrent delete ${expect.revision}`);
      let afterPush;
      mock.state.graphqlHook = async () => {
        mock.state.graphqlHook = null;
        await cloud.pushCloudSync(ghB, base);
        afterPush = mock.state.restRefMutations;
        return { status: 200, body: { data } };
      };
      await assert.rejects(cloud.deleteCloudProfile(ghA, { ...workOpts, expect }), e => e.code === 'PROFILE_STALE');
      assert.strictEqual(mock.state.restRefMutations, afterPush);
      assert.strictEqual(await revOf(), expect.revision + 1);
    }

    // D2. 확정된 인증·권한 오류: 성공으로 처리하지 않고 브랜치와 로컬 상태를 유지한다.
    const headBefore = repoObj.refs.get(workBranch);
    mock.state.graphqlHook = async () => ({ status: 200, body: { errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible' }] } });
    await noRest(async () => assert.rejects(cloud.resetCloudProfile(ghA, { ...workOpts, expect: await expectFor() }), e => e.code === 'GITHUB_FORBIDDEN'));
    mock.state.graphqlHook = async () => ({ status: 401, body: { message: 'Bad credentials' } });
    await noRest(async () => assert.rejects(cloud.deleteCloudProfile(ghA, { ...workOpts, expect: await expectFor() }), e => e.code === 'GITHUB_AUTH_ERROR'));
    // 권한 오류 응답 사이에 다른 주체가 ref를 지웠어도(REST 404) 삭제 성공으로 판정하지 않는다.
    const removedHead = repoObj.refs.get(workBranch);
    mock.state.graphqlHook = async () => {
      repoObj.refs.delete(workBranch);
      return { status: 200, body: { errors: [{ type: 'FORBIDDEN', message: 'no' }] } };
    };
    await assert.rejects(cloud.deleteCloudProfile(ghA, { ...workOpts, expect: await expectFor() }), e => e.code === 'GITHUB_FORBIDDEN');
    repoObj.refs.set(workBranch, removedHead);
    mock.state.graphqlHook = null;
    assert.strictEqual(repoObj.refs.get(workBranch), headBefore);

    // D3. 불명확한 결과: 적용 후 응답 지연(타임아웃)·연결 끊김은 ref를 다시 읽어 성공으로 판정한다.
    mock.state.graphqlHook = async () => { mock.state.graphqlHook = null; return 'timeout'; };
    const timeoutExpect = await expectFor();
    const resetOk = await noRest(() => cloud.resetCloudProfile(ghA, { ...workOpts, expect: timeoutExpect }));
    assert.strictEqual(resetOk.ok, true);
    assert.strictEqual(await revOf(), 0);
    await cloud.pushCloudSync(ghB, base);
    mock.state.graphqlHook = async () => { mock.state.graphqlHook = null; return 'drop'; };
    const dropExpect = await expectFor();
    await noRest(() => cloud.resetCloudProfile(ghA, { ...workOpts, expect: dropExpect }));
    assert.strictEqual(await revOf(), 0, 'applied-then-dropped update must be verified as done');
    // 적용되지 않고 응답도 없는 경우(타임아웃): ref가 그대로이므로 같은 조건으로 한 번 재시도해 적용한다.
    await cloud.pushCloudSync(ghB, base);
    const hangCalls = mock.state.graphqlCalls.length;
    mock.state.graphqlHook = async () => { mock.state.graphqlHook = null; return 'hang'; };
    const hangExpect = await expectFor();
    await noRest(() => cloud.resetCloudProfile(ghA, { ...workOpts, expect: hangExpect }));
    assert.strictEqual(mock.state.graphqlCalls.length - hangCalls, 2);
    assert.strictEqual(await revOf(), 0);

    // 적용되지 않은 5xx: ref가 그대로면 같은 조건으로 한 번 재시도한다.
    await cloud.pushCloudSync(ghB, { ...base, force: false });
    const callsBefore = mock.state.graphqlCalls.length;
    mock.state.graphqlHook = async () => { mock.state.graphqlHook = null; return { status: 502, body: { message: 'bad gateway' } }; };
    const retryExpect = await expectFor();
    await noRest(() => cloud.resetCloudProfile(ghA, { ...workOpts, expect: retryExpect }));
    assert.strictEqual(mock.state.graphqlCalls.length - callsBefore, 2, 'one retry after an unapplied 5xx');

    // 결과 확인 자체가 실패(ref 404 + 저장소 접근 불가)하면 성공으로 보지 않고 로컬 상태를 유지한다.
    await cloud.pushCloudSync(ghB, base);
    const syncBefore = cloudStateOf(ghA).length;
    mock.state.graphqlHook = async () => {
      mock.state.graphqlHook = null;
      mock.state.beforeRefRead = async () => ({ status: 404, body: { message: 'Not Found' } });
      mock.state.repoGetFailure = { status: 404, message: 'Not Found' };
      return { status: 503, body: { message: 'unavailable' } };
    };
    try {
      await assert.rejects(cloud.resetCloudProfile(ghA, { ...workOpts, expect: await expectFor() }),
        e => e.code === 'PROFILE_OUTCOME_UNKNOWN' || e.code === 'GITHUB_NOT_FOUND');
    } finally {
      mock.state.beforeRefRead = null;
      mock.state.repoGetFailure = null;
    }
    assert.strictEqual(cloudStateOf(ghA).length, syncBefore);
    assert.ok((await revOf()) > 0, 'unverified reset must not be reported as done');

    // D4. 동시 삭제 두 건: 하나는 성공, 다른 하나는 PROFILE_NOT_FOUND(이미 없음)이며 REST 변경 호출은 없다.
    await cloud.switchCloudProfile(ghB, { ...base, profileId: 'default' });
    const delExpect = await expectFor();
    const dels = await noRest(() => Promise.allSettled([
      cloud.deleteCloudProfile(ghA, { ...workOpts, expect: delExpect }),
      cloud.deleteCloudProfile(ghA, { ...workOpts, expect: delExpect }),
    ]));
    assert.strictEqual(dels.filter(r => r.status === 'fulfilled').length, 1, JSON.stringify(dels.map(r => r.reason && r.reason.code)));
    assert.ok(['PROFILE_NOT_FOUND', 'PROFILE_STALE'].includes(dels.find(r => r.status === 'rejected').reason.code));
    assert.ok(!repoObj.refs.has(workBranch));
    assert.strictEqual(mock.state.restRefDeletes, 0, 'no REST ref deletion anywhere');

    // D5. Provider 수준 보호: expectedSha 누락, 기본 브랜치, 공유 브랜치
    const gh = new GitHubVaultProvider({ repo: 'vaultowner/race-vault', token: 'tok_race', apiBaseUrl });
    await assert.rejects(gh.deleteProfileBranch('race-gh--ABCDEF', { onlyProject: 'race-gh' }), e => e.code === 'INVALID_ARGUMENT');
    await assert.rejects(gh.resetProfileBranch('main', { projectId: 'race-gh', expectedSha: ZERO_OID }), e => e.code === 'INVALID_ARGUMENT');
    await assert.rejects(gh.deleteProfileBranch('main', { expectedSha: repoObj.refs.get('main') }), e => e.code === 'BRANCH_IS_DEFAULT');
    assert.ok(repoObj.refs.has('main'));

    // D6. 초기화 직후 stale push(GitHub): 재시도 중 원격 슬롯이 사라졌으므로 REMOTE_RESET
    addTask(ghA, 'gh stale push');
    interceptOnce(GitHubVaultProvider.prototype, 'writeProject', async function () {
      const list = await cloud.listCloudProfiles(ghB, base);
      const def = list.profiles.find(p => p.id === 'default');
      await cloud.resetCloudProfile(ghB, { ...base, profileId: 'default',
        expect: { projectId: 'race-gh', currentId: 'default', profileId: 'default', revision: def.revision } });
    });
    await assert.rejects(cloud.pushCloudSync(ghA, base), e => e.code === 'REMOTE_RESET');
    assert.strictEqual((await cloud.getCloudStatus(ghA, base)).remoteRevision, 0);
    assert.strictEqual((await cloud.pushCloudSync(ghA, base)).revision, 1, 'an explicit new push after the reset is saved');

    // D7. ABA: 확인 뒤 초기화 + 같은 리비전 재생성(새 커밋)이면 PROFILE_STALE, 브랜치와 커밋은 그대로다(TSK-D0P2RX).
    const refsSnapshot = async () => JSON.stringify([...repoObj.refs.entries()].sort());
    await assertProfileAba({ label: 'github reset', rootA: ghA, rootB: ghB, opts: base, projectId: 'race-gh',
      profileId: 'default', op: 'reset', snapshot: refsSnapshot });
    const ghAba = await cloud.createCloudProfile(ghA, { ...base, displayName: 'ABA work' });
    await cloud.switchCloudProfile(ghB, { ...base, profileId: ghAba.profile.id });
    addTask(ghB, 'gh aba work');
    await cloud.pushCloudSync(ghB, base);
    await assertProfileAba({ label: 'github delete', rootA: ghA, rootB: ghB, opts: base, projectId: 'race-gh',
      profileId: ghAba.profile.id, op: 'delete', snapshot: refsSnapshot });
    assert.ok(!repoObj.refs.has(ghAba.profile.branch));
  } finally {
    mock.state.graphqlHook = null;
    await mock.close();
  }
}

// ----------------------------------------------------------------------
// E. Google Drive schema 2 (모의 API)
// ----------------------------------------------------------------------
const GD_PID = 'race-gd';

function gdProvider(drive, token, extra = {}) {
  drive.state.validAccessTokens.add(token);
  return new GoogleDriveProvider({
    auth: { getAccessToken: async () => token },
    fetchImpl: drive.fetchImpl,
    retryBaseMs: 0,
    sleepImpl: async () => {},
    ...extra,
  });
}

function gdPayload(revision, label, lineageId) {
  const manifest = { schemaVersion: 1, revision, projectId: GD_PID, files: {} };
  if (lineageId) manifest.lineageId = lineageId;
  return { manifest, filesMap: { 'manifest.json': Buffer.from(JSON.stringify(manifest)), 'payload.bin': Buffer.from(`payload ${label}`) } };
}

function gdWrite(p, revision, label, opts = {}) {
  const { manifest, filesMap } = gdPayload(revision, label, opts.lineageId);
  return p.writeProject(GD_PID, filesMap, { manifest, ...opts });
}

async function gdLabel(p) {
  const r = await p.readProject(GD_PID);
  return r ? r.filesMap['payload.bin'].toString().replace(/^payload /, '') : null;
}

const docOf = (f) => JSON.parse(f.content.toString('utf-8'));
const filesNamed = (drive, name) => Array.from(drive.state.files.values()).filter(f => f.name === name);

function orphanBlob2(drive, pid = GD_PID) {
  const referenced = new Set();
  for (const c of drive.listByKind(pid, 'commit')) {
    for (const entry of Object.values(docOf(c).files || {})) referenced.add(entry.id);
  }
  return drive.listByKind(pid, 'blob2').filter(f => !referenced.has(f.id)).map(f => f.id);
}

/** 예약 커밋 생성 요청 하나를 골라 한 번만 가로챈다(type: data | reset | deleted | merged). */
function onCommitCreate(drive, type, fn) {
  drive.state.createHook = async (meta, content) => {
    if (!meta.appProperties || meta.appProperties.acmKind !== 'commit') return undefined;
    if (type && JSON.parse(content.toString('utf-8')).type !== type) return undefined;
    drive.state.createHook = null;
    return fn(meta);
  };
}

async function testDriveCommitAuthLoss(mode, delayed = false) {
  const drive = createMockGoogleDrive();
  const writer = gdProvider(drive, 'writer');
  onCommitCreate(drive, 'data', () => {
    drive.state.failQueue = Array.from({ length: 2 }, () => ({ status: 401, reason: 'authError' }));
    if (delayed) drive.state.failQueue.unshift({ status: 404, reason: 'notFound' });
    return mode;
  });
  const err = await gdWrite(writer, 1, 'published').catch(e => e);
  assert.strictEqual(drive.state.failQueue.length, 0);
  assert.strictEqual(await gdLabel(gdProvider(drive, 'reader')), 'published');
  assert.strictEqual(err.code, 'GDRIVE_OUTCOME_UNKNOWN');
  assert.strictEqual(err.cause.code, 'AUTH_REQUIRED');
}

async function testDriveAnchorDelay() {
  const drive = createMockGoogleDrive();
  const writer = gdProvider(drive, 'writer');
  const list = writer._listNamed.bind(writer);
  writer._listNamed = name => name.endsWith('/anchor.json') ? [] : list(name);
  const commits = [];
  drive.state.createHook = async meta => {
    if (meta.appProperties.acmKind === 'commit') commits.push(meta.id);
  };
  const err = await gdWrite(writer, 1, 'delayed').catch(e => e);
  assert.deepStrictEqual(commits, []);
  assert.strictEqual(err.code, 'CONFLICT');
  assert.strictEqual(drive.listByKind(GD_PID, 'blob2').length, 0);
  writer._listNamed = list;
  await gdWrite(writer, 1, 'retry');
  assert.deepStrictEqual(commits, [drive.listByKind(GD_PID, 'anchor')[0].appProperties.acmRoot]);
  assert.strictEqual(await gdLabel(writer), 'retry');
}

async function testDriveReservedIds() {
  console.log('[E1] Drive reserved ids: concurrent same-id create across sessions, lost response, 5xx after apply, rejection');
  const drive = createMockGoogleDrive();
  const pa = gdProvider(drive, 'tok-gd-a');
  const pb = gdProvider(drive, 'tok-gd-b');
  const probe = { acmProjectId: 'probe', acmKind: 'probe' };

  // 서로 다른 OAuth 세션의 두 요청이 같은 예약 ID에 다른 내용으로 동시에 생성: 정확히 하나만 성공한다.
  const [id] = await pa._generateIds(1);
  let arrived = 0;
  const gate = deferred();
  drive.state.createHook = async (meta) => {
    if (meta.id !== id) return undefined;
    arrived += 1;
    if (arrived === 2) gate.resolve();
    await gate.promise;
    return undefined;
  };
  const both = await Promise.all([
    pa._createReserved(id, 'projects/probe/c.json', probe, 'content-A', 'application/json'),
    pb._createReserved(id, 'projects/probe/c.json', probe, 'content-B', 'application/json'),
  ]);
  drive.state.createHook = null;
  assert.strictEqual(arrived, 2, 'both creates must be in flight together');
  assert.deepStrictEqual(both.map(r => r.status).sort(), ['lost', 'mine']);
  const winner = both[0].status === 'mine' ? 'content-A' : 'content-B';
  assert.strictEqual(drive.state.files.get(id).content.toString(), winner);
  assert.strictEqual(filesNamed(drive, 'projects/probe/c.json').length, 1);

  // 적용 후 응답 유실 / 적용 후 5xx / 적용 전 네트워크 오류: 모두 토큰으로 자신의 생성을 확인한다.
  for (const mode of ['lose-response', '502-after', 'fail-before']) {
    const [rid] = await pa._generateIds(1);
    drive.state.createHook = async (meta) => {
      if (meta.id !== rid) return undefined;
      drive.state.createHook = null;
      return mode;
    };
    const res = await pa._createReserved(rid, `projects/probe/${mode}.json`, probe, mode, 'application/json');
    assert.strictEqual(res.status, 'mine', mode);
    assert.strictEqual(filesNamed(drive, `projects/probe/${mode}.json`).length, 1, `${mode}: exactly one file`);
  }

  // 결과 확인이 실패하면 성공·실패를 단정하지 않는다.
  const [uid] = await pa._generateIds(1);
  drive.state.createHook = async (meta) => {
    if (meta.id !== uid) return undefined;
    drive.state.createHook = null;
    drive.state.failQueue = [{ status: 403, reason: 'insufficientPermissions' }];
    return 'lose-response';
  };
  await assert.rejects(pa._createReserved(uid, 'projects/probe/u.json', probe, 'u'), e => e.code === 'GDRIVE_OUTCOME_UNKNOWN');
  drive.state.failQueue = [];

  // 예약 ID를 받아들이지 않으면 대체 경로 없이 실패한다.
  const [xid] = await pa._generateIds(1);
  drive.state.rejectReservedIds = true;
  await assert.rejects(pa._createReserved(xid, 'projects/probe/x.json', probe, 'x'), e => e.code === 'GDRIVE_RESERVED_ID_REJECTED');
  drive.state.rejectReservedIds = false;
  await assert.rejects(pa._createReserved('notReserved1', 'projects/probe/y.json', probe, 'y'), e => e.code === 'GDRIVE_RESERVED_ID_REJECTED');
  assert.strictEqual(filesNamed(drive, 'projects/probe/x.json').length + filesNamed(drive, 'projects/probe/y.json').length, 0);
}

async function testDriveProvider() {
  console.log('[E2] Drive commits: final CAS race, unknown outcome keeps payloads, tip hint repair, rename keeps root, delete/reset races');
  const drive = createMockGoogleDrive();
  const pa = gdProvider(drive, 'tok-a');
  const pb = gdProvider(drive, 'tok-b');
  await gdWrite(pa, 1, 'a1', { expectedRevision: null, lineageId: 'L1' });
  assert.strictEqual(await gdLabel(pb), 'a1');

  // E2a. 최종 커밋 직전에 다른 PC가 같은 예약 ID에 커밋: 409로 지고 업로드분만 정리, 승자 데이터 보존
  let r = await pa.readProject(GD_PID);
  onCommitCreate(drive, 'data', async () => {
    const rb = await pb.readProject(GD_PID);
    await gdWrite(pb, 2, 'b2', { expectedRevision: 1, expectedRefSha: rb.ref, lineageId: 'L1' });
  });
  await assert.rejects(gdWrite(pa, 2, 'a2', { expectedRevision: 1, expectedRefSha: r.ref, lineageId: 'L1' }),
    e => e.code === 'CONFLICT' && e.remoteRevision === 2 && !e.remoteReset);
  assert.strictEqual(await gdLabel(pa), 'b2');
  assert.deepStrictEqual(orphanBlob2(drive), []);

  // E2b. 커밋 응답 유실: 토큰으로 자신의 커밋임을 확인해 성공 처리
  r = await pa.readProject(GD_PID);
  onCommitCreate(drive, 'data', async () => 'lose-response');
  assert.strictEqual((await gdWrite(pa, 3, 'a3', { expectedRevision: 2, expectedRefSha: r.ref, lineageId: 'L1' })).revision, 3);
  assert.strictEqual(await gdLabel(pb), 'a3');

  // E2c. 커밋 성공 여부 불명: 업로드한 페이로드를 지우지 않는다(실제로는 커밋이 반영되어 있다).
  r = await pa.readProject(GD_PID);
  const blobsBefore = new Set(drive.listByKind(GD_PID, 'blob2').map(f => f.id));
  onCommitCreate(drive, 'data', async () => {
    drive.state.failQueue = [{ status: 403, reason: 'insufficientPermissions' }];
    return 'lose-response';
  });
  await assert.rejects(gdWrite(pa, 4, 'a4', { expectedRevision: 3, expectedRefSha: r.ref, lineageId: 'L1' }),
    e => e.code === 'GDRIVE_OUTCOME_UNKNOWN');
  drive.state.failQueue = [];
  assert.ok(drive.listByKind(GD_PID, 'blob2').some(f => !blobsBefore.has(f.id)), 'payloads must be kept when the commit outcome is unknown');
  assert.strictEqual(await gdLabel(pb), 'a4', 'the applied commit must stay readable');

  // E2d. tip 힌트: 손상·다른 루트·세대 불일치면 루트부터 다시 탐색하고, 다음 쓰기가 힌트를 고친다.
  const hintName = `projects/${GD_PID}/tip-hint.json`;
  const [hint] = filesNamed(drive, hintName);
  const firstCommit = drive.listByKind(GD_PID, 'commit').map(docOf).find(c => c.gen === 1);
  for (const content of [
    '{broken',
    JSON.stringify({ kind: 'acm-gdrive-tip-hint', projectId: GD_PID, scope: `projects/${GD_PID}/`, rootCommitId: 'rOther', commitId: firstCommit.id, gen: 1 }),
    JSON.stringify({ kind: 'acm-gdrive-tip-hint', projectId: 'other-proj', scope: `projects/${GD_PID}/`, rootCommitId: firstCommit.rootCommitId, commitId: firstCommit.id, gen: 1 }),
    JSON.stringify({ kind: 'acm-gdrive-tip-hint', projectId: GD_PID, scope: `projects/${GD_PID}/`, rootCommitId: firstCommit.rootCommitId, commitId: firstCommit.id, gen: 7 }),
    JSON.stringify({ kind: 'acm-gdrive-tip-hint', projectId: GD_PID, scope: `projects/${GD_PID}/`, rootCommitId: firstCommit.rootCommitId, commitId: firstCommit.id, gen: 1 }),
  ]) {
    hint.content = Buffer.from(content);
    assert.strictEqual(await gdLabel(pb), 'a4', `hint ${content.slice(0, 40)}`);
  }
  r = await pa.readProject(GD_PID);
  await gdWrite(pa, 5, 'a5', { expectedRevision: 4, expectedRefSha: r.ref, lineageId: 'L1' });
  const tipDoc = drive.listByKind(GD_PID, 'commit').map(docOf).sort((a, b) => b.gen - a.gen)[0];
  assert.strictEqual(docOf(hint).commitId, tipDoc.id, 'the next write must repair the hint');

  // E2e. 프로필 이름 변경은 rootCommitId 등 내부 메타데이터를 보존한다.
  const pw = gdProvider(drive, 'tok-a');
  const pw2 = gdProvider(drive, 'tok-b');
  pw.profileId = 'WRKAB1';
  pw2.profileId = 'WRKAB1';
  await pw.saveProfile(GD_PID, 'Work', true);
  const profName = `projects/${GD_PID}/profiles/WRKAB1/profile.json`;
  const [prof] = filesNamed(drive, profName);
  const rootId = prof.appProperties.acmRoot;
  assert.ok(rootId && docOf(prof).rootCommitId === rootId);
  await gdWrite(pw, 1, 'w1', { expectedRevision: null, lineageId: 'W1' });
  await pw2.saveProfile(GD_PID, 'Renamed', false);
  assert.deepStrictEqual([docOf(prof).displayName, docOf(prof).rootCommitId, prof.appProperties.acmRoot], ['Renamed', rootId, rootId]);
  assert.strictEqual(await gdLabel(pw2), 'w1');
  const listed = (await pa.listProfiles(GD_PID)).find(p => p.id === 'WRKAB1');
  assert.deepStrictEqual(Object.keys(listed).sort(), ['displayName', 'id', 'revision']);
  assert.strictEqual(listed.identity.revision, 1);

  // E2f. 동시 삭제: 하나만 성공, 다른 하나는 PROFILE_NOT_FOUND 또는 CONFLICT. 삭제 후 쓰기는 거부, 같은 ID 재생성은 새 루트.
  const dels = await Promise.allSettled([
    pw.clearProfile(GD_PID, true, { expected: listed.identity }),
    pw2.clearProfile(GD_PID, true, { expected: listed.identity }),
  ]);
  assert.strictEqual(dels.filter(x => x.status === 'fulfilled').length, 1, JSON.stringify(dels.map(x => x.reason && x.reason.code)));
  assert.ok(['PROFILE_NOT_FOUND', 'CONFLICT'].includes(dels.find(x => x.status === 'rejected').reason.code));
  assert.ok(!(await pa.listProfiles(GD_PID)).some(p => p.id === 'WRKAB1'));
  assert.strictEqual(filesNamed(drive, profName).length, 0);
  assert.ok(drive.listByKind(GD_PID, 'commit').some(c => c.name.startsWith(`projects/${GD_PID}/profiles/WRKAB1/`) && docOf(c).type === 'deleted'));
  await assert.rejects(gdWrite(pw, 2, 'w2', { expectedRevision: 1 }), e => e.code === 'PROFILE_NOT_FOUND');
  await pw.saveProfile(GD_PID, 'Again', true);
  assert.notStrictEqual(filesNamed(drive, profName)[0].appProperties.acmRoot, rootId);
  assert.strictEqual(await gdLabel(pw), null, 'a re-created profile starts empty');

  // E2g. 기본 프로필 동시 초기화: 하나만 적용, 페이로드는 명시 ID로 정리(커밋 파일은 보존)
  const ident = (await pa.listProfiles(GD_PID)).find(p => p.id === 'default').identity;
  const commitsBefore = drive.listByKind(GD_PID, 'commit').length;
  const resets = await Promise.allSettled([
    pa.clearProfile(GD_PID, false, { expected: ident }),
    pb.clearProfile(GD_PID, false, { expected: ident }),
  ]);
  assert.strictEqual(resets.filter(x => x.status === 'fulfilled').length, 1);
  assert.strictEqual(resets.find(x => x.status === 'rejected').reason.code, 'CONFLICT');
  assert.strictEqual(await gdLabel(pa), null);
  assert.strictEqual(drive.listByKind(GD_PID, 'commit').length, commitsBefore + 1);
  assert.strictEqual(drive.listByKind(GD_PID, 'blob2').filter(f => !f.name.includes('/profiles/')).length, 0);

  // E2h. 초기화 커밋 직전 다른 PC가 저장: 참조가 달라 CONFLICT, 새 데이터 보존. 초기화 이후 쓰기는 새 계보에서 시작.
  await assert.rejects(gdWrite(pa, 6, 'stale', { expectedRevision: 5, lineageId: 'L1' }), e => e.code === 'CONFLICT' && e.remoteReset);
  await gdWrite(pa, 1, 'n1', { expectedRevision: null, lineageId: 'L2' });
  const ident2 = (await pa.listProfiles(GD_PID)).find(p => p.id === 'default').identity;
  onCommitCreate(drive, 'reset', async () => {
    const rb = await pb.readProject(GD_PID);
    await gdWrite(pb, 2, 'n2', { expectedRevision: 1, expectedRefSha: rb.ref, lineageId: 'L2' });
  });
  await assert.rejects(pa.clearProfile(GD_PID, false, { expected: ident2 }), e => e.code === 'CONFLICT');
  assert.strictEqual(await gdLabel(pa), 'n2');
  // ABA: 같은 리비전 번호라도 계보가 다르면 초기화 이후 데이터로 판정한다.
  r = await pa.readProject(GD_PID);
  const ref2 = r.ref;
  const ident3 = (await pa.listProfiles(GD_PID)).find(p => p.id === 'default').identity;
  await pb.clearProfile(GD_PID, false, { expected: ident3 });
  await gdWrite(pb, 1, 'm1', { expectedRevision: null, lineageId: 'L3' });
  await gdWrite(pb, 2, 'm2', { expectedRevision: 1, lineageId: 'L3' });
  await assert.rejects(gdWrite(pa, 3, 'aba', { expectedRevision: 2, expectedLineage: 'L2', expectedRefSha: ref2, lineageId: 'L2' }),
    e => e.code === 'CONFLICT' && e.remoteReset);
  assert.strictEqual(await gdLabel(pa), 'm2');
}

async function testDriveForks() {
  console.log('[E3] Drive forks: anchor fork blocks reset, seal failure leaves fork pending without re-merge, advanced fork stays unresolved, legacy head preserved');
  const drive = createMockGoogleDrive();
  const pa = gdProvider(drive, 'tok-fa');
  const pb = gdProvider(drive, 'tok-fb');
  const anchors = () => drive.listByKind(GD_PID, 'anchor');
  const hideAnchors = (keepVisible = []) => {
    for (const f of anchors()) f.trashed = !keepVisible.includes(f.id);
  };
  const showAnchors = () => { for (const f of anchors()) f.trashed = false; };
  const defaultIdentity = async () => (await pa.listProfiles(GD_PID)).find(p => p.id === 'default').identity;

  // 목록 조회 지연으로 B가 A의 anchor를 보지 못하고 자신의 anchor에 저장한 상황
  await gdWrite(pa, 1, 'a1', { expectedRevision: null, lineageId: 'FA' });
  hideAnchors();
  await gdWrite(pb, 1, 'b1', { expectedRevision: null, lineageId: 'FB' });
  showAnchors();
  assert.strictEqual(anchors().length, 2);
  assert.deepStrictEqual(await pa.inspect(GD_PID), { driveSchema: 2, forks: 1, legacyDiverged: false });
  assert.strictEqual(await gdLabel(pb), 'a1', 'the earliest anchor is canonical');
  await assert.rejects(pa.clearProfile(GD_PID, false, { expected: await defaultIdentity() }), e => e.code === 'PROFILE_FORKED');

  // 병합 후 봉인(merged 커밋) 생성이 실패: 병합 내용은 정본 커밋에 기록됐으므로 분기는 '봉인 대기'이며 재병합하지 않는다.
  const forks = await pa.readForks(GD_PID);
  assert.strictEqual(forks.length, 1);
  assert.strictEqual(forks[0].filesMap['payload.bin'].toString(), 'payload b1');
  drive.state.createHook = async (meta, content) => {
    if (meta.appProperties && meta.appProperties.acmKind === 'commit' && JSON.parse(content.toString('utf-8')).type === 'merged') return 'fail-before';
    return undefined;
  };
  let r = await pa.readProject(GD_PID);
  await gdWrite(pa, 2, 'a1+b1', { expectedRevision: 1, expectedRefSha: r.ref, lineageId: 'FA', mergedForks: forks.map(f => f.key) });
  drive.state.createHook = null;
  const merged = () => drive.listByKind(GD_PID, 'commit').map(docOf).filter(c => c.type === 'merged');
  assert.strictEqual(merged().length, 0);
  assert.deepStrictEqual(await pa.inspect(GD_PID), { driveSchema: 2, forks: 0, legacyDiverged: false });
  assert.deepStrictEqual(await pa.readForks(GD_PID), [], 'a merged-but-unsealed fork must not be merged twice');
  // 다음 쓰기가 봉인을 마친다.
  r = await pa.readProject(GD_PID);
  await gdWrite(pa, 3, 'a3', { expectedRevision: 2, expectedRefSha: r.ref, lineageId: 'FA' });
  assert.strictEqual(merged().length, 1);
  assert.strictEqual(merged()[0].mergedInto.rootCommitId, anchors().sort((x, y) => x.createdTime.localeCompare(y.createdTime))[0].appProperties.acmRoot);

  // 병합 대상 분기가 읽은 뒤 더 진행되면 봉인하지 않고 미해소로 남긴다(데이터를 잘못 해제하지 않는다).
  hideAnchors();
  await gdWrite(pb, 1, 'c1', { expectedRevision: null, lineageId: 'FC' });
  showAnchors();
  const forkC = await pa.readForks(GD_PID);
  assert.strictEqual(forkC.length, 1);
  const anchorC = anchors().sort((x, y) => y.createdTime.localeCompare(x.createdTime))[0];
  hideAnchors([anchorC.id]);
  const rc = await pb.readProject(GD_PID);
  await gdWrite(pb, 2, 'c2', { expectedRevision: 1, expectedRefSha: rc.ref, lineageId: 'FC' });
  showAnchors();
  r = await pa.readProject(GD_PID);
  await gdWrite(pa, 4, 'a4', { expectedRevision: 3, expectedRefSha: r.ref, lineageId: 'FA', mergedForks: forkC.map(f => f.key) });
  assert.strictEqual((await pa.inspect(GD_PID)).forks, 1, 'an advanced fork must stay unresolved');
  assert.strictEqual(merged().length, 1);
  const forkC2 = await pa.readForks(GD_PID);
  assert.strictEqual(forkC2[0].filesMap['payload.bin'].toString(), 'payload c2');
  r = await pa.readProject(GD_PID);
  await gdWrite(pa, 5, 'a5', { expectedRevision: 4, expectedRefSha: r.ref, lineageId: 'FA', mergedForks: forkC2.map(f => f.key) });
  assert.deepStrictEqual(await pa.inspect(GD_PID), { driveSchema: 2, forks: 0, legacyDiverged: false });
  assert.strictEqual(merged().length, 2);
  await pa.clearProfile(GD_PID, false, { expected: await defaultIdentity() });

  // 레거시(schema 1) head.json: 이전·초기화 후에도 수정·삭제하지 않고, 구버전 PC의 갱신은 분기로 감지한다.
  const lg = createMockGoogleDrive();
  const pl = gdProvider(lg, 'tok-l');
  const legacy1 = gdPayload(1, 'old1', 'LG');
  lg.writeLegacy(GD_PID, legacy1);
  const [head] = filesNamed(lg, `projects/${GD_PID}/head.json`);
  const legacyBlobs = lg.listByKind(GD_PID, 'blob').map(f => f.id);
  assert.deepStrictEqual(await pl.inspect(GD_PID), { driveSchema: 1, forks: 0, legacyDiverged: false });
  r = await pl.readProject(GD_PID);
  assert.strictEqual(r.ref, `rev-1@v${head.version}`);
  assert.strictEqual(r.filesMap['payload.bin'].toString(), 'payload old1');
  // 같은 리비전 번호로 head가 갱신되면(같은 파일 ID, version 증가) 이전 참조의 쓰기는 거부된다.
  lg.writeLegacy(GD_PID, gdPayload(1, 'old1b', 'LG'));
  await assert.rejects(gdWrite(pl, 2, 'stale', { expectedRevision: 1, expectedRefSha: r.ref, lineageId: 'LG' }), e => e.code === 'CONFLICT');
  r = await pl.readProject(GD_PID);
  const headContent = head.content.toString();
  await gdWrite(pl, 2, 'new2', { expectedRevision: 1, expectedRefSha: r.ref, lineageId: 'LG' });
  const migrated = lg.listByKind(GD_PID, 'commit').map(docOf)[0];
  assert.deepStrictEqual(migrated.legacySeen, { headId: head.id, version: '2' }, 'legacySeen keeps both head id and version');
  assert.deepStrictEqual([head.content.toString(), head.version], [headContent, 2], 'legacy head must not be modified');
  assert.deepStrictEqual(await pl.inspect(GD_PID), { driveSchema: 2, forks: 0, legacyDiverged: false });
  lg.writeLegacy(GD_PID, gdPayload(2, 'old2', 'LG'));
  assert.deepStrictEqual(await pl.inspect(GD_PID), { driveSchema: 2, forks: 0, legacyDiverged: true });
  const lid = (await pl.listProfiles(GD_PID))[0].identity;
  await assert.rejects(pl.clearProfile(GD_PID, false, { expected: lid }), e => e.code === 'PROFILE_FORKED');
  const lforks = await pl.readForks(GD_PID);
  assert.deepStrictEqual(lforks.map(f => [f.kind, f.key, f.filesMap['payload.bin'].toString()]), [['legacy', `legacy:${head.id}@v3`, 'payload old2']]);
  r = await pl.readProject(GD_PID);
  await gdWrite(pl, 3, 'new2+old2', { expectedRevision: 2, expectedRefSha: r.ref, lineageId: 'LG', mergedForks: lforks.map(f => f.key) });
  assert.strictEqual((await pl.inspect(GD_PID)).legacyDiverged, false);
  await pl.clearProfile(GD_PID, false, { expected: (await pl.listProfiles(GD_PID))[0].identity });
  assert.strictEqual(await gdLabel(pl), null);
  assert.strictEqual(head.version, 3);
  assert.ok(lg.state.files.has(head.id), 'reset must not delete the legacy head');
  assert.ok(legacyBlobs.every(id => lg.state.files.has(id)), 'reset must not delete legacy blobs');
}

async function testDriveCloud() {
  console.log('[E4] cloud-sync + Google Drive: final-point reset race, viewer, concurrency, stale push/ABA, forked, unknown delete');
  const drive = createMockGoogleDrive();
  // 뷰어 브리지는 fetchImpl을 주입받지 않으므로, 이 구간의 모든 요청을 모의 API로 보낸다(외부 네트워크 차단).
  const originalFetch = globalThis.fetch;
  globalThis.fetch = drive.fetchImpl;
  try {
    await runDriveCloud(drive);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function runDriveCloud(drive) {
  const pcA = makeTempDir('acm-gdc-a-');
  const pcB = makeTempDir('acm-gdc-b-');
  setupSqliteProject(pcA);
  setupSqliteProject(pcB);
  const opts = { fetchImpl: drive.fetchImpl, retryBaseMs: 0, projectId: 'race-gdc' };
  await cloud.setupCloudSync(pcA, { ...opts, provider: 'google-drive', clientId: 'race-client.apps.googleusercontent.com',
    clientSecret: 'race-secret', openBrowser: drive.openBrowser, includeCustomConfig: false });
  await cloud.setupCloudSync(pcB, { ...opts, provider: 'google-drive', includeCustomConfig: false,
    openBrowser: async () => { throw new Error('stored token should be reused'); } });
  const remoteRev = async () => (await cloud.getCloudStatus(pcB, opts)).remoteRevision;
  const expectDefault = async (root = pcA) => {
    const list = await cloud.listCloudProfiles(root, opts);
    return { projectId: 'race-gdc', currentId: list.currentId, profileId: 'default', revision: list.profiles.find(p => p.id === 'default').revision };
  };

  addTask(pcA, 'gd A1');
  assert.strictEqual((await cloud.pushCloudSync(pcA, opts)).revision, 1);
  await cloud.pullCloudSync(pcB, opts);
  addTask(pcB, 'gd B2');
  assert.strictEqual((await cloud.pushCloudSync(pcB, opts)).revision, 2);
  await cloud.pullCloudSync(pcA, opts);

  // 초기화 커밋 생성 직전에 다른 PC가 Rev 3 저장: 예약 ID 경쟁에서 져 PROFILE_STALE, 최신 데이터·로컬 상태 보존
  const historyBefore = cloudStateOf(pcA).length;
  const expect = await expectDefault();
  addTask(pcB, 'gd B3');
  onCommitCreate(drive, 'reset', async () => {
    assert.strictEqual((await cloud.pushCloudSync(pcB, opts)).revision, 3);
  });
  await assert.rejects(cloud.resetCloudProfile(pcA, { ...opts, profileId: 'default', expect }),
    e => e.code === 'PROFILE_STALE' && e.statusCode === 409);
  assert.strictEqual(await remoteRev(), 3);
  assert.strictEqual(cloudStateOf(pcA).length, historyBefore, 'local sync history must be untouched');

  // 뷰어 브리지, dryRun
  addTask(pcB, 'gd B4');
  const gdConfirmed3 = await confirmOf(pcA, opts, 'race-gdc', 'default');
  assert.strictEqual(gdConfirmed3.revision, 3);
  interceptOnce(GoogleDriveProvider.prototype, 'clearProfile', async () => { await cloud.pushCloudSync(pcB, opts); });
  const viewerStale = await cloud.viewerCloudProfile(pcA, { confirm: true, op: 'reset', ...gdConfirmed3 },
    { lang: 'en', fetchImpl: drive.fetchImpl, retryBaseMs: 0 });
  assert.strictEqual(viewerStale.reason, 'PROFILE_STALE');
  assert.strictEqual(await remoteRev(), 4);
  const dry = await cloud.resetCloudProfile(pcA, { ...opts, profileId: 'default', dryRun: true, expect: await expectDefault() });
  assert.strictEqual(dry.dryRun, true);
  assert.strictEqual(await remoteRev(), 4);

  // 동시 초기화 두 건: 하나만 적용
  const e4 = await expectDefault();
  const resets = await Promise.allSettled([
    cloud.resetCloudProfile(pcA, { ...opts, profileId: 'default', expect: e4 }),
    cloud.resetCloudProfile(pcB, { ...opts, profileId: 'default', expect: e4 }),
  ]);
  assert.strictEqual(resets.filter(x => x.status === 'fulfilled').length, 1, JSON.stringify(resets.map(x => x.reason && x.reason.code)));
  assert.strictEqual(resets.find(x => x.status === 'rejected').reason.code, 'PROFILE_STALE');
  assert.strictEqual(await remoteRev(), 0);

  // stale push: 초기화 이후 저장은 새 계보 Rev 1. 저장 직전 초기화되면 REMOTE_RESET, 명시적 새 push는 저장된다.
  addTask(pcB, 'gd after reset');
  assert.strictEqual((await cloud.pushCloudSync(pcB, opts)).revision, 1);
  await cloud.pullCloudSync(pcA, opts);
  addTask(pcA, 'gd stale');
  interceptOnce(GoogleDriveProvider.prototype, 'writeProject', async () => {
    await cloud.resetCloudProfile(pcB, { ...opts, profileId: 'default', expect: await expectDefault(pcB) });
  });
  await assert.rejects(cloud.pushCloudSync(pcA, opts), e => e.code === 'REMOTE_RESET');
  assert.strictEqual(await remoteRev(), 0, 'stale push must not resurrect data after a reset');
  assert.strictEqual((await cloud.pushCloudSync(pcA, opts)).revision, 1);
  // ABA: 저장 직전 초기화 + 다른 PC의 새 Rev 1(다른 계보) -> REMOTE_RESET, B의 Rev 1 보존
  await cloud.pullCloudSync(pcB, opts);
  addTask(pcA, 'gd aba');
  addTask(pcB, 'gd B new lineage');
  interceptOnce(GoogleDriveProvider.prototype, 'writeProject', async () => {
    await cloud.resetCloudProfile(pcB, { ...opts, profileId: 'default', expect: await expectDefault(pcB) });
    assert.strictEqual((await cloud.pushCloudSync(pcB, opts)).revision, 1);
  });
  await assert.rejects(cloud.pushCloudSync(pcA, opts), e => e.code === 'REMOTE_RESET');
  assert.strictEqual(await remoteRev(), 1);

  // 분기: 해소 전 초기화는 PROFILE_FORKED(409), push가 분기 레코드를 병합한 뒤에는 초기화된다.
  const anchors = () => drive.listByKind('race-gdc', 'anchor');
  addTask(pcB, 'gd fork only');
  for (const f of anchors()) f.trashed = true;
  await cloud.pushCloudSync(pcB, { ...opts, force: true });
  for (const f of anchors()) f.trashed = false;
  const forkedStatus = await cloud.getCloudStatus(pcA, opts);
  assert.deepStrictEqual([forkedStatus.driveSchema, forkedStatus.forks, forkedStatus.legacyDiverged], [2, 1, false]);
  await assert.rejects(cloud.resetCloudProfile(pcA, { ...opts, profileId: 'default', expect: await expectDefault() }),
    e => e.code === 'PROFILE_FORKED' && e.statusCode === 409);
  const viewerForked = await cloud.viewerCloudProfile(pcA, { confirm: true, op: 'reset',
    ...(await confirmOf(pcA, opts, 'race-gdc', 'default')) }, { lang: 'en', fetchImpl: drive.fetchImpl, retryBaseMs: 0 });
  assert.strictEqual(viewerForked.reason, 'PROFILE_FORKED');
  await cloud.pushCloudSync(pcA, opts);
  assert.ok(hasTask(pcA, 'gd fork only'), 'push must merge fork records');
  assert.strictEqual((await cloud.getCloudStatus(pcA, opts)).forks, 0);

  // 프로필 삭제 결과 불명: PROFILE_OUTCOME_UNKNOWN, 로컬 상태 유지
  const work = await cloud.createCloudProfile(pcA, { ...opts, displayName: 'Work' });
  const workOpts = { ...opts, profileId: work.profile.id };
  const workExpect = { projectId: 'race-gdc', currentId: 'default', profileId: work.profile.id, revision: 0 };
  const syncBefore = cloudStateOf(pcA).length;
  onCommitCreate(drive, 'deleted', async () => {
    drive.state.failQueue = [{ status: 403, reason: 'insufficientPermissions' }];
    return 'lose-response';
  });
  await assert.rejects(cloud.deleteCloudProfile(pcA, { ...workOpts, expect: workExpect }), e => e.code === 'PROFILE_OUTCOME_UNKNOWN');
  drive.state.failQueue = [];
  assert.strictEqual(cloudStateOf(pcA).length, syncBefore);

  // 동시 삭제 두 건
  const work2 = await cloud.createCloudProfile(pcA, { ...opts, displayName: 'Work2' });
  const w2 = { ...opts, profileId: work2.profile.id };
  const w2Expect = { projectId: 'race-gdc', currentId: 'default', profileId: work2.profile.id, revision: 0 };
  const dels = await Promise.allSettled([
    cloud.deleteCloudProfile(pcA, { ...w2, expect: w2Expect }),
    cloud.deleteCloudProfile(pcB, { ...w2, expect: { ...w2Expect, currentId: (await cloud.listCloudProfiles(pcB, opts)).currentId } }),
  ]);
  assert.strictEqual(dels.filter(x => x.status === 'fulfilled').length, 1, JSON.stringify(dels.map(x => x.reason && x.reason.code)));
  assert.ok(['PROFILE_NOT_FOUND', 'PROFILE_STALE'].includes(dels.find(x => x.status === 'rejected').reason.code));

  // ABA: 확인 뒤 초기화 + 같은 리비전 재생성(새 커밋 체인)이면 PROFILE_STALE, Drive 파일은 그대로다(TSK-D0P2RX).
  const driveSnapshot = async () => JSON.stringify([...drive.state.files.values()]
    .filter(f => f.appProperties.acmProjectId === 'race-gdc')
    .map(f => [f.id, f.trashed, f.version, crypto.createHash('sha256').update(f.content == null ? '' : f.content).digest('hex')])
    .sort());
  await assertProfileAba({ label: 'drive reset', rootA: pcA, rootB: pcB, opts, projectId: 'race-gdc',
    profileId: 'default', op: 'reset', snapshot: driveSnapshot });
  const gdAba = await cloud.createCloudProfile(pcA, { ...opts, displayName: 'ABA work' });
  await cloud.switchCloudProfile(pcB, { ...opts, profileId: gdAba.profile.id });
  addTask(pcB, 'gd aba work');
  await cloud.pushCloudSync(pcB, opts);
  await assertProfileAba({ label: 'drive delete', rootA: pcA, rootB: pcB, opts, projectId: 'race-gdc',
    profileId: gdAba.profile.id, op: 'delete', snapshot: driveSnapshot });
  assert.ok(!(await cloud.listCloudProfiles(pcA, opts)).profiles.some(p => p.id === gdAba.profile.id));
}

async function main() {
  const origAcmHome = process.env.ACM_HOME;
  const origSkip = process.env.ACM_SKIP_GH_CLI;
  process.env.ACM_HOME = makeTempDir('acm-home-race-');
  process.env.ACM_SKIP_GH_CLI = '1';
  try {
    await testFolderLock();
    await testLocalProvider();
    await testLocalCloud();
    await testStalePush();
    await testGitHub();
    await testDriveCommitAuthLoss('lose-response');
    await testDriveCommitAuthLoss('lose-response', true);
    await testDriveCommitAuthLoss('502-after');
    await testDriveAnchorDelay();
    await testDriveReservedIds();
    await testDriveProvider();
    await testDriveForks();
    await testDriveCloud();
    console.log('[PASS] All cloud-profile-race assertions passed.');
  } finally {
    if (origAcmHome === undefined) delete process.env.ACM_HOME; else process.env.ACM_HOME = origAcmHome;
    if (origSkip === undefined) delete process.env.ACM_SKIP_GH_CLI; else process.env.ACM_SKIP_GH_CLI = origSkip;
    for (const dir of tempRoots) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
