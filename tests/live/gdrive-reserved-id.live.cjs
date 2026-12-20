#!/usr/bin/env node
/**
 * tests/live/gdrive-reserved-id.live.cjs
 *
 * 실제 Google Drive API로 schema 2의 설계 전제(예약 ID: files.generateIds + 생성 시 metadata.id)를 검증하는
 * 수동 스크립트. npm test에 포함되지 않는다(tests/run-tests.cjs의 SUITES에 없음).
 *
 * 사용:
 *   node tests/live/gdrive-reserved-id.live.cjs run    [--state <file>] [--report <file>] [--rounds <n>]
 *   node tests/live/gdrive-reserved-id.live.cjs resume  --state <file>  [--report <file>]   (run 후 24시간 이상 지나서)
 *
 * 안전 규칙:
 * - OAuth Client는 ACM_GDRIVE_CLIENT_ID / ACM_GDRIVE_CLIENT_SECRET 환경 변수 또는 번들 Client를 쓴다.
 * - 브라우저 동의로 서로 다른 OAuth 세션(A, B / 재개 시 C)을 만든다. 토큰은 메모리에만 두고 출력·저장하지 않는다.
 * - 기존 ~/.acm/credentials.json, 프로젝트 config.json, ACM 데이터는 읽거나 수정하지 않는다.
 * - 토큰 철회(revoke)는 하지 않는다(같은 Client의 사용자 승인 전체가 무효화되어 기존 ACM 로그인이 끊길 수 있다).
 * - 시험 파일은 appDataFolder에 acm-live-probe/<runId>/ 이름과 appProperties.acmLiveRun=<runId>로 만들고,
 *   이 실행이 직접 생성에 성공한 파일 ID만 삭제한다. state 파일에는 예약 ID와 시각만 기록한다(토큰 없음).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveGoogleClient } = require('../../scripts/acm/cloud/google-client.cjs');
const { runInstalledAppFlow, GoogleTokenManager } = require('../../scripts/acm/cloud/google-oauth.cjs');
const { GoogleDriveProvider } = require('../../scripts/acm/cloud/providers/google-drive.cjs');

const DAY_MS = 24 * 60 * 60 * 1000;

function parseArgs(argv) {
  const out = { mode: argv[0], state: null, report: null, rounds: 5 };
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--state') out.state = argv[++i];
    else if (argv[i] === '--report') out.report = argv[++i];
    else if (argv[i] === '--rounds') out.rounds = Math.max(1, Math.min(20, Number(argv[++i]) || 5));
  }
  return out;
}

async function newSession(label, client) {
  console.log(`[live] 세션 ${label}: 브라우저에서 Google 계정 동의를 진행하세요(drive.appdata 범위만 요청).`);
  const tokens = await runInstalledAppFlow({
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    // 인증 URL(토큰 아님)만 안내용으로 출력한다.
    log: (line) => {
      if (typeof line === 'string' && line.startsWith('https://accounts.google.com/')) console.log(line);
    },
  });
  const auth = new GoogleTokenManager({
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    refreshToken: tokens.refreshToken,
  });
  return { label, drive: new GoogleDriveProvider({ auth, retryBaseMs: 500 }) };
}

function outcomeOf(err) {
  if (!err) return { ok: true };
  return { ok: false, status: err.status || null, reason: err.reason || null, code: err.code || null, message: String(err.message || '').slice(0, 300) };
}

class Probe {
  constructor(runId) {
    this.runId = runId;
    this.created = new Map(); // fileId -> session (삭제 대상: 이 실행이 생성에 성공한 ID만)
    this.results = [];
  }

  name(suffix) {
    return `acm-live-probe/${this.runId}/${suffix}`;
  }

  async create(session, fileId, suffix, writer) {
    try {
      const meta = await session.drive._createFile(
        this.name(suffix),
        { acmLiveRun: this.runId, acmLiveWriter: writer },
        `content-${writer}-${crypto.randomBytes(4).toString('hex')}`,
        'text/plain',
        fileId
      );
      if (meta && meta.id) this.created.set(meta.id, session);
      return { ...outcomeOf(null), id: meta && meta.id };
    } catch (err) {
      return outcomeOf(err);
    }
  }

  async writerOf(session, fileId) {
    try {
      const meta = await session.drive._getFileMeta(fileId);
      return meta.appProperties && meta.appProperties.acmLiveRun === this.runId ? meta.appProperties.acmLiveWriter : null;
    } catch (err) {
      return { error: outcomeOf(err) };
    }
  }

  record(name, pass, detail) {
    this.results.push({ name, pass, detail });
    console.log(`[live] ${pass === true ? 'PASS' : pass === false ? 'FAIL' : 'INFO'} ${name}`);
  }

  async cleanup() {
    const failures = [];
    for (const [fileId, session] of this.created) {
      try {
        await session.drive._deleteFile(fileId);
      } catch (err) {
        failures.push({ fileId, error: outcomeOf(err) });
      }
    }
    this.record('cleanup: delete only files created by this run', failures.length === 0, { deleted: this.created.size - failures.length, failures });
  }
}

async function runMain(args, client) {
  const runId = `${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${crypto.randomBytes(4).toString('hex')}`;
  const probe = new Probe(runId);
  const a = await newSession('A', client);
  const b = await newSession('B', client);
  try {
    // 1. generateIds(space=appDataFolder)
    const idsA = await a.drive._generateIds(args.rounds + 4);
    const idsB = await b.drive._generateIds(args.rounds);
    probe.record('generateIds returns ids for appDataFolder', idsA.length === args.rounds + 4 && idsB.length === args.rounds, { countA: idsA.length, countB: idsB.length });

    // 2. 서로 다른 세션이 같은 예약 ID에 다른 내용으로 동시에 생성: 정확히 하나만 성공해야 한다.
    for (let i = 0; i < args.rounds; i++) {
      const id = i % 2 === 0 ? idsA[i] : idsB[i];
      const [ra, rb] = await Promise.all([probe.create(a, id, `race-${i}`, 'A'), probe.create(b, id, `race-${i}`, 'B')]);
      const winners = [ra, rb].filter((r) => r.ok).length;
      const loser = [ra, rb].find((r) => !r.ok) || null;
      const stored = await probe.writerOf(a, id);
      const pass = winners === 1 && loser && loser.status === 409 && stored === (ra.ok ? 'A' : 'B');
      probe.record(`concurrent same-id create across sessions (round ${i + 1}, generated by ${i % 2 === 0 ? 'A' : 'B'})`, pass, { a: ra, b: rb, storedWriter: stored });
    }

    // 3. 응답 유실 후 재시도 모사: 같은 ID·같은 세션으로 다시 생성하면 409, 메타데이터의 작성자 표식으로 자신의 생성임을 확인
    const retryId = idsA[args.rounds];
    const first = await probe.create(a, retryId, 'retry', 'A');
    const again = await probe.create(a, retryId, 'retry', 'A');
    const retryWriter = await probe.writerOf(a, retryId);
    probe.record('retry after success returns 409 and writer marker identifies the creator', first.ok && !again.ok && again.status === 409 && retryWriter === 'A', { first, again, retryWriter });

    // 4. 삭제 후 같은 ID 재사용(정보 기록: 설계는 커밋 ID를 삭제하지 않으므로 결과에 의존하지 않는다)
    let reuse = null;
    if (first.ok) {
      try {
        await a.drive._deleteFile(retryId);
        probe.created.delete(retryId);
        reuse = await probe.create(a, retryId, 'retry-reuse', 'A');
      } catch (err) {
        reuse = outcomeOf(err);
      }
    }
    probe.record('re-create a deleted reserved id (informational)', null, { reuse });

    // 5. 발급되지 않은 ID는 거부되어야 한다(대체 경로 없이 실패 처리하는 근거)
    const bogus = await probe.create(a, `acmBogus${crypto.randomBytes(6).toString('hex')}`, 'bogus', 'A');
    probe.record('non-generated id is rejected', !bogus.ok, { bogus });

    // 6. 24시간 검증용 예약 ID(생성하지 않고 기록만)
    const pending = idsA.slice(args.rounds + 1, args.rounds + 4);
    if (args.state) {
      fs.mkdirSync(path.dirname(path.resolve(args.state)), { recursive: true });
      fs.writeFileSync(args.state, JSON.stringify({ runId, generatedAt: new Date().toISOString(), pendingIds: pending }, null, 2));
      probe.record('saved pending reserved ids for the 24h check (ids only, no tokens)', true, { state: path.resolve(args.state), count: pending.length });
    }
  } finally {
    await probe.cleanup();
  }
  return probe;
}

async function resumeMain(args, client) {
  if (!args.state || !fs.existsSync(args.state)) throw new Error('resume에는 run이 기록한 --state 파일이 필요합니다.');
  const state = JSON.parse(fs.readFileSync(args.state, 'utf-8'));
  const ageMs = Date.now() - Date.parse(state.generatedAt);
  if (!(ageMs >= DAY_MS)) {
    throw new Error(`예약 ID 발급 후 ${(ageMs / 3600000).toFixed(1)}시간 지났습니다. 24시간 이후에 다시 실행하세요.`);
  }
  const probe = new Probe(state.runId);
  const c = await newSession('C', client);
  try {
    for (const [i, id] of state.pendingIds.entries()) {
      const res = await probe.create(c, id, `aged-${i}`, 'C');
      const dup = res.ok ? await probe.create(c, id, `aged-${i}`, 'C') : null;
      probe.record(`reserved id still usable after ${(ageMs / 3600000).toFixed(1)}h by a new session (#${i + 1})`, res.ok && dup && dup.status === 409, { res, dup });
    }
  } finally {
    await probe.cleanup();
  }
  return probe;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.mode !== 'run' && args.mode !== 'resume') {
    console.log('usage: node tests/live/gdrive-reserved-id.live.cjs run [--state <file>] [--report <file>] [--rounds <n>] | resume --state <file> [--report <file>]');
    process.exit(2);
  }
  const client = resolveGoogleClient({});
  const probe = args.mode === 'run' ? await runMain(args, client) : await resumeMain(args, client);
  const failed = probe.results.filter((r) => r.pass === false);
  const report = { runId: probe.runId, mode: args.mode, finishedAt: new Date().toISOString(), results: probe.results };
  if (args.report) fs.writeFileSync(args.report, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (failed.length > 0) {
    console.log('[live] 설계 전제가 확인되지 않았습니다. Drive schema 2 사용을 중단하고 결과를 보고하세요.');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`[live] 실행 실패: ${err.code || ''} ${err.message}`);
  process.exit(1);
});
