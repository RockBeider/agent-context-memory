/**
 * tests/git-orphan-sync.test.cjs
 *
 * Phase 3 (TSK-22): Tests for Secret Scrubber, Git orphan branch ('acm-memory') collaboration sync,
 * deterministic code collision resolution, non-Git fallback, and audit-push local DB leak blocking.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { spawnSync } = require('child_process');

const { scrubText, scrubRecord } = require('../scripts/acm/storage/secret-scrubber.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const {
  ROOT_DIR,
  FAST_GIT_ENV,
  initGitRepoFast,
  cloneGitRepoFast,
  pushLocalBranchFast,
  runGitFast,
  runCliSpawn,
  runAcmInProcess,
} = require('./helpers/test-env.cjs');

const AUDIT_PATH = path.join(ROOT_DIR, 'scripts', 'acm', 'audit-push.cjs');

console.log('=== Starting Phase 3 Git Orphan Sync & Secret Scrubber Tests ===');

async function runTests() {
  // ---------------------------------------------------------------------------
  // 1. Secret Scrubber unit tests (masking, idempotency, immutable metadata keys)
  // ---------------------------------------------------------------------------
  {
    const sampleText = [
      'OPENAI_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz123456',
      'ANTHROPIC=sk-ant-api03-1234567890abcdef1234567890',
      'GH=ghp_1234567890abcdef1234567890abcdef1234',
      'AWS=AKIAIOSFODNN7EXAMPLE',
      'GOOG=AIzaSyDummyKeyValue123456789012345678901',
      'SLACK=xoxb-123456789012-1234567890123-abcdef',
      'DB=postgres://admin:supersecretpass@db.example.com:5432/prod',
      'AUTH=Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      'AGENTMEMORY_SECRET=my_shared_secret_987654321',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtokenbody\n-----END RSA PRIVATE KEY-----',
    ].join('\n');

    const res1 = scrubText(sampleText);
    assert.ok(res1.redactedCount >= 10, `Expected >= 10 redactions, got ${res1.redactedCount}`);
    assert.ok(!res1.text.includes('sk-proj-'), 'OpenAI key leaked');
    assert.ok(!res1.text.includes('sk-ant-'), 'Anthropic key leaked');
    assert.ok(!res1.text.includes('ghp_'), 'GitHub token leaked');
    assert.ok(!res1.text.includes('AKIAIOSFODNN7EXAMPLE'), 'AWS key leaked');
    assert.ok(!res1.text.includes('AIzaSyDummyKeyValue'), 'Google key leaked');
    assert.ok(!res1.text.includes('xoxb-'), 'Slack token leaked');
    assert.ok(!res1.text.includes('supersecretpass'), 'DB URI password leaked');
    assert.ok(!res1.text.includes('eyJhbGciOi'), 'Bearer token leaked');
    assert.ok(!res1.text.includes('my_shared_secret_987654321'), 'Generic assignment secret leaked');
    assert.ok(!res1.text.includes('MIIEowIBAAKCAQEAtokenbody'), 'Private key leaked');

    // Idempotency check
    const res2 = scrubText(res1.text);
    assert.strictEqual(res2.redactedCount, 0, 'Scrubber should be idempotent on already redacted text');
    assert.strictEqual(res2.text, res1.text);

    // 형식별 가림. 가짜 값도 저장소 비밀 검사에 걸리지 않도록 실행할 때 조립한다.
    const fake = (n) => 'aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY'.repeat(3).slice(0, n);
    const jwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', fake(43)].join('.');
    const pw = 'hunter2secret';
    const leaks = [
      ['aws_secret_access_key = ' + fake(40), fake(40), 'GENERIC_SECRET_ASSIGN'],
      ['AWS_SECRET_ACCESS_KEY=' + fake(40), fake(40), 'GENERIC_SECRET_ASSIGN'],
      ['{"SecretAccessKey": "' + fake(40) + '"}', fake(40), 'GENERIC_SECRET_ASSIGN'],
      ['토큰은 ' + jwt + ' 입니다', jwt, 'JWT'],
      ['npm_' + fake(36), fake(36), 'NPM_TOKEN'],
      ['sk_' + 'live_' + fake(24), fake(24), 'STRIPE_KEY'],
      ['rk_' + 'test_' + fake(24), fake(24), 'STRIPE_KEY'],
      ['whsec_' + fake(32), fake(32), 'STRIPE_KEY'],
      ['glpat-' + fake(20), fake(20), 'GITLAB_TOKEN'],
      ['GOCSPX-' + fake(28), fake(28), 'GOOGLE_OAUTH_SECRET'],
      ['NPM_TOKEN=' + fake(20), fake(20), 'GENERIC_SECRET_ASSIGN'],
      ['export GITHUB_TOKEN="' + fake(20) + '"', fake(20), 'GENERIC_SECRET_ASSIGN'],
      ['{"GITLAB_TOKEN": "' + fake(20) + '"}', fake(20), 'GENERIC_SECRET_ASSIGN'],
      ['{"password": "' + pw + '"}', pw, 'GENERIC_SECRET_ASSIGN'],
      ["{'apiKey': '" + pw + "'}", pw, 'GENERIC_SECRET_ASSIGN'],
      ['{"password": "$ecret12345"}', '$ecret12345', 'GENERIC_SECRET_ASSIGN'],
      ['{"password": "ab,c};d]ef12"}', 'd]ef12', 'GENERIC_SECRET_ASSIGN'],
      [JSON.stringify({ password: 'hunt"er2secret' }), 'er2secret', 'GENERIC_SECRET_ASSIGN'],
      [JSON.stringify({ body: JSON.stringify({ password: pw }) }), pw, 'GENERIC_SECRET_ASSIGN'],
      ['PASSWORD=$ecret1234', '$ecret1234', 'GENERIC_SECRET_ASSIGN'],
      ['DB_PASSWORD=${DB_PASSWORD:-' + pw + '}', pw, 'GENERIC_SECRET_ASSIGN'],
      ['DB_PASSWORD=${DB_PASSWORD:' + pw + '}', pw, 'GENERIC_SECRET_ASSIGN'],
    ];
    for (const [input, secret, type] of leaks) {
      const res = scrubText(input);
      assert.ok(!res.text.includes(secret), `${type} leaked: ${res.text}`);
      assert.deepStrictEqual([res.redactedCount, res.types], [1, [type]], res.text);
      assert.strictEqual(scrubText(res.text).text, res.text, 'must be idempotent: ' + res.text);
      if (input.startsWith('{"')) assert.doesNotThrow(() => JSON.parse(res.text), 'JSON must stay valid: ' + res.text);
    }

    // 일반 문장, 화면 문구, 환경 변수 참조는 그대로 둔다.
    for (const input of [
      '비밀번호는 8자 이상이어야 합니다',
      'sk_live_ 또는 npm_ 로 시작하는 키, eyJ로 시작하는 토큰',
      '{"password": "Enter your password"}',
      '{"password": "비밀번호를입력하세요"}',
      '{"properties":{"password":{"type":"string"}}}',
      '{"tokenBudget": 12345678}',
      'npm_config_registry=https://registry.npmjs.org',
      '{"GITHUB_TOKEN": "${env:GITHUB_TOKEN}", "apiKey": "${input:api_key}"}',
      'NPM_TOKEN=$NPM_TOKEN',
      'NPM_TOKEN: ${{ secrets.NPM_TOKEN }}',
      'GITHUB_TOKEN=<your-token-here>',
      'OPENAI_API_KEY=${OPENAI_API_KEY}',
      'AWS_SECRET_ACCESS_KEY: "${AWS_SECRET}"',
    ]) {
      assert.strictEqual(scrubText(input).text, input);
    }

    // Immutable metadata preservation check
    const recInput = {
      uid: '01ABCDEF1234567890GHJKMNPQ',
      code: 'P-01',
      createdAt: '2026-11-23T00:00:00.000Z',
      updatedAt: '2026-11-23T00:00:00.000Z',
      solution: 'Use Bearer secret_token_value_123456789 safely',
    };
    const recRes = scrubRecord(recInput);
    assert.strictEqual(recRes.record.uid, recInput.uid);
    assert.strictEqual(recRes.record.code, recInput.code);
    assert.strictEqual(recRes.redactedCount, 1);
    assert.ok(recRes.record.solution.includes('[REDACTED:BEARER_TOKEN]'));
    assert.ok(recInput.solution.includes('secret_token_value_123456789'), 'Original input must not be mutated');
    console.log('[PASS] 1. Secret Scrubber masking, idempotency, and metadata preservation verified.');
  }

  // ---------------------------------------------------------------------------
  // 2. Two-developer bare remote Git orphan branch sync & conflict resolution E2E
  // ---------------------------------------------------------------------------
  {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-orphan-collab-'));
    const bareDir = path.join(sandbox, 'remote.git');
    const devADir = path.join(sandbox, 'dev-a');
    const devBDir = path.join(sandbox, 'dev-b');

    try {
      fs.mkdirSync(bareDir, { recursive: true });
      runGitFast(bareDir, ['init', '-q', '--bare']);
      fs.writeFileSync(path.join(bareDir, 'HEAD'), 'ref: refs/heads/main\n', 'utf-8');

      initGitRepoFast(devADir, { branch: 'main', remoteUrl: bareDir });
      fs.writeFileSync(path.join(devADir, 'README.md'), '# Shared Collab Repo\n');
      runGitFast(devADir, ['add', 'README.md']);
      runGitFast(devADir, ['commit', '-q', '-m', 'chore: initial main']);
      pushLocalBranchFast(devADir, 'origin', 'main');

      // Dev A initializes ACM and pushes baseline main; Dev B clones afterwards and runs acm init
      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive'], devADir)).status, 0);
      runGitFast(devADir, ['add', '.gitignore', 'AGENTS.md']);
      runGitFast(devADir, ['commit', '-q', '-m', 'chore: setup acm on main']);
      pushLocalBranchFast(devADir, 'origin', 'main');

      cloneGitRepoFast(bareDir, devBDir);
      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive'], devBDir)).status, 0);

      const devAMainBefore = runGitFast(devADir, ['rev-parse', 'HEAD']);
      fs.writeFileSync(path.join(devADir, 'dirty-work.txt'), 'uncommitted dev A work\n');

      // Dev A registers P-XXXXXX (with secret), LOG-XXXXXX, TSK-XXXXXX (done), and local WIP task
      const storeA = createMemoryStore(devADir, { skipProjection: true });
      let patA;
      let adrA;
      let doneTaskA;
      try {
        patA = storeA.upsertPattern({
          category: 'Auth',
          title: 'API Token Configuration',
          summary: 'Store tokens in env only',
          symptom: 'Hardcoded sk-proj-secretvalue1234567890abcdef in config',
          solution: 'Use process.env.OPENAI_KEY instead of Authorization: Bearer abcdefghijklmnop1234',
          relatedFiles: ['src/auth.js'],
          createdAt: '2026-11-23T01:00:00.000Z',
          updatedAt: '2026-11-23T01:00:00.000Z',
        });
        adrA = storeA.upsertAdr({
          date: '2026-11-23',
          title: 'Adopt Orphan Branch Sync',
          summary: 'Sync shared memories via acm-memory branch',
          relatedArea: 'scripts/storage/',
          context: 'Avoid polluting main git log',
          decision: 'Use Git plumbing temporary index',
          impact: 'Zero working tree disruption',
          createdAt: '2026-11-23T01:05:00.000Z',
          updatedAt: '2026-11-23T01:05:00.000Z',
        });
        doneTaskA = storeA.upsertTask(
          {
            title: 'Completed shared baseline task',
            status: 'done',
            commitSha: '111aaaa',
            completedAt: '2026-11-23T01:10:00.000Z',
            createdAt: '2026-11-23T01:00:00.000Z',
            updatedAt: '2026-11-23T01:10:00.000Z',
          },
          { skipValidation: true }
        );
        storeA.upsertTask({
          title: 'Private WIP task that must stay local',
          status: 'in_progress',
          purpose: 'Local secret wip task',
        });
      } finally {
        storeA.close();
      }

      // 실제 CLI 스모크: Dev A runs acm sync
      const syncARes = runCliSpawn(['sync', '--json'], devADir);
      assert.strictEqual(syncARes.status, 0, `Dev A sync failed: ${syncARes.stderr || syncARes.stdout}`);
      const syncAOut = JSON.parse(syncARes.stdout);
      assert.strictEqual(syncAOut.ok, true);
      assert.ok(syncAOut.commitSha, 'Expected orphan commit SHA');
      assert.ok(syncAOut.redactedCount >= 2, `Expected >= 2 secrets scrubbed, got ${syncAOut.redactedCount}`);

      // Main branch HEAD and working tree on Dev A must remain completely untouched
      const devAMainAfter = runGitFast(devADir, ['rev-parse', 'HEAD']);
      const devABranchNow = runGitFast(devADir, ['rev-parse', '--abbrev-ref', 'HEAD']);
      assert.strictEqual(devAMainAfter, devAMainBefore, 'Main branch HEAD changed during orphan sync!');
      assert.strictEqual(devABranchNow, 'main', 'Current branch switched away from main!');
      assert.strictEqual(
        fs.readFileSync(path.join(devADir, 'dirty-work.txt'), 'utf-8'),
        'uncommitted dev A work\n',
        'Dirty working tree file disturbed by sync!'
      );

      // Inspect remote acm-memory branch directly: secrets scrubbed, private WIP task excluded
      const remotePatternsRaw = runGitFast(bareDir, ['show', 'refs/heads/acm-memory:patterns.jsonl']);
      assert.ok(!remotePatternsRaw.includes('sk-proj-'), 'Unscrubbed OpenAI key pushed to remote!');
      assert.ok(!remotePatternsRaw.includes('abcdefghijklmnop1234'), 'Unscrubbed Bearer token pushed to remote!');
      assert.ok(remotePatternsRaw.includes('[REDACTED:OPENAI_KEY]'), 'Redacted marker missing in remote patterns.jsonl');

      const remoteTasksRaw = runGitFast(bareDir, ['show', 'refs/heads/acm-memory:tasks-archived.jsonl']);
      assert.ok(remoteTasksRaw.includes('Completed shared baseline task'), 'Completed task missing from remote archive');
      assert.ok(!remoteTasksRaw.includes('Private WIP task that must stay local'), 'Private in_progress L1 task leaked!');

      // Verify true orphan commit (0 parents on first commit)
      const revParts = runGitFast(bareDir, ['rev-list', '--parents', '-n', '1', 'refs/heads/acm-memory']).split(/\s+/);
      assert.strictEqual(revParts.length, 1, `First acm-memory commit must be true orphan (0 parents), got: ${revParts.join(' ')}`);

      // Dev B independently creates pattern, ADR, and active task with short-id BEFORE pulling Dev A (0 collisions!)
      const storeB = createMemoryStore(devBDir, { skipProjection: true });
      let patB;
      let adrB;
      let wipTaskB;
      try {
        patB = storeB.upsertPattern({
          category: 'Database',
          title: 'WAL Checkpoint Tuning',
          summary: 'Prevent WAL bloat on Windows',
          symptom: 'WAL grows on busy writes',
          solution: 'Set busy_timeout=5000 and close handles cleanly',
          relatedFiles: ['scripts/storage/sqlite-provider.cjs'],
          createdAt: '2026-11-23T02:00:00.000Z',
          updatedAt: '2026-11-23T02:00:00.000Z',
        });
        adrB = storeB.upsertAdr({
          date: '2026-11-23',
          title: 'CLI JSON Input Mode',
          summary: 'Support --stdin for multiline JSON',
          relatedArea: 'scripts/acm-db-cli.cjs',
          context: 'PowerShell escaping issues',
          decision: 'Add --stdin JSON merge',
          impact: 'Reliable Korean and multiline writes',
          createdAt: '2026-11-23T02:05:00.000Z',
          updatedAt: '2026-11-23T02:05:00.000Z',
        });
        wipTaskB = storeB.upsertTask({
          title: 'Dev B local active task preserved without renumbering',
          status: 'in_progress',
          purpose: 'Verify short-id prevents sync code collision',
          createdAt: '2026-11-23T02:10:00.000Z',
          updatedAt: '2026-11-23T02:10:00.000Z',
        });
      } finally {
        storeB.close();
      }

      // 실제 CLI 스모크: Dev B syncs
      const syncBRes = runCliSpawn(['sync', '--json'], devBDir);
      assert.strictEqual(syncBRes.status, 0, `Dev B sync failed: ${syncBRes.stderr || syncBRes.stdout}`);
      const syncBOut = JSON.parse(syncBRes.stdout);
      assert.ok(syncBOut.pulled >= 3, `Expected Dev B to pull >= 3 records, got ${syncBOut.pulled}`);
      assert.strictEqual(syncBOut.conflictsResolved, 0, `Expected 0 code collisions with short-id, got ${syncBOut.conflictsResolved}`);

      const devBPatterns = JSON.parse((await runAcmInProcess(['pattern', 'list', '--json'], devBDir)).stdout).patterns;
      assert.strictEqual(devBPatterns.length, 2);
      assert.strictEqual(devBPatterns.find((p) => p.code === patA.code).title, 'API Token Configuration');
      assert.strictEqual(devBPatterns.find((p) => p.code === patB.code).title, 'WAL Checkpoint Tuning');

      const devBAdrs = JSON.parse((await runAcmInProcess(['adr', 'list', '--json'], devBDir)).stdout).adrs;
      assert.strictEqual(devBAdrs.length, 2);
      assert.strictEqual(devBAdrs.find((a) => a.code === adrA.code).title, 'Adopt Orphan Branch Sync');
      assert.strictEqual(devBAdrs.find((a) => a.code === adrB.code).title, 'CLI JSON Input Mode');

      const devBTasksAll = JSON.parse((await runAcmInProcess(['task', 'list', '--all', '--json'], devBDir)).stdout).tasks;
      assert.strictEqual(devBTasksAll.find((t) => t.code === doneTaskA.code).status, 'done');
      assert.strictEqual(devBTasksAll.find((t) => t.code === wipTaskB.code).status, 'in_progress');

      // Dev A pulls Dev B's updates (표준 git fetch 폴백 경로 1회 스모크 포함)
      const dryPullRes = await runAcmInProcess(['sync', '--pull', '--dry-run', '--json'], devADir, {
        env: { ACM_DISABLE_LOCAL_REMOTE_FASTPATH: '1' },
      });
      assert.strictEqual(dryPullRes.status, 0);
      assert.ok(JSON.parse(dryPullRes.stdout).pulled >= 2);

      const pullARes = await runAcmInProcess(['sync', '--pull', '--json'], devADir);
      assert.strictEqual(pullARes.status, 0, pullARes.stderr);
      assert.ok(JSON.parse(pullARes.stdout).pulled >= 2);

      const devAPatterns = JSON.parse((await runAcmInProcess(['pattern', 'list', '--json'], devADir)).stdout).patterns;
      const devAAdrs = JSON.parse((await runAcmInProcess(['adr', 'list', '--json'], devADir)).stdout).adrs;
      assert.strictEqual(devAPatterns.length, 2);
      assert.strictEqual(devAAdrs.length, 2);

      // 2-B. Fallback collision resolution when two clones explicitly inject colliding legacy P-01 codes
      const colStoreA = createMemoryStore(devADir, { skipProjection: true });
      try {
        colStoreA.upsertPattern({
          code: 'P-01',
          category: 'Legacy',
          title: 'Legacy Earlier P-01',
          summary: 'Earlier colliding legacy pattern',
          createdAt: '2026-11-23T03:00:00.000Z',
          updatedAt: '2026-11-23T03:00:00.000Z',
        });
      } finally {
        colStoreA.close();
      }
      assert.strictEqual((await runAcmInProcess(['sync', '--push'], devADir)).status, 0);

      const colStoreB = createMemoryStore(devBDir, { skipProjection: true });
      let colPatB;
      try {
        colPatB = colStoreB.upsertPattern({
          code: 'P-01',
          category: 'Legacy',
          title: 'Legacy Later P-01',
          summary: 'Later colliding legacy pattern',
          createdAt: '2026-11-23T03:05:00.000Z',
          updatedAt: '2026-11-23T03:05:00.000Z',
        });
      } finally {
        colStoreB.close();
      }

      const colSyncB = await runAcmInProcess(['sync', '--json'], devBDir);
      assert.strictEqual(colSyncB.status, 0, colSyncB.stderr);
      const colSyncOut = JSON.parse(colSyncB.stdout);
      assert.strictEqual(colSyncOut.conflictsResolved, 1, 'Expected explicit legacy P-01 collision to resolve');

      const devBPatternsAfterCol = JSON.parse((await runAcmInProcess(['pattern', 'list', '--json'], devBDir)).stdout).patterns;
      const keptLegacy = devBPatternsAfterCol.find((p) => p.code === 'P-01');
      const reissued = devBPatternsAfterCol.find((p) => p.uid === colPatB.uid);
      assert.strictEqual(keptLegacy.title, 'Legacy Earlier P-01');
      assert.ok(
        /^P-[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/.test(reissued.code),
        `Expected colliding later record to be reissued as short-id, got: ${reissued.code}`
      );

      // Status command verification & Fast-Path pushed bare repo integrity check
      const statusRes = await runAcmInProcess(['sync', '--status', '--json'], devADir);
      assert.strictEqual(statusRes.status, 0, statusRes.stderr);
      const statusOut = JSON.parse(statusRes.stdout);
      assert.strictEqual(statusOut.branch, 'acm-memory');
      assert.ok(statusOut.lastSyncCommit);
      assert.ok(Array.isArray(statusOut.history) && statusOut.history.length >= 2);

      const bareFsck = runGitFast(bareDir, ['fsck', '--full'], { fullResult: true });
      assert.strictEqual(bareFsck.status, 0, `Bare remote fsck failed: ${bareFsck.stderr || bareFsck.stdout}`);

      console.log('[PASS] 2. Multi-clone Git orphan sync, code collision resolution, and isolation verified.');
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Non-Git directory graceful skip for acm sync (실제 CLI 스모크)
  // ---------------------------------------------------------------------------
  {
    const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-sync-nongit-'));
    try {
      saveConfig(nonGitDir, { storage: { provider: 'sqlite' } });
      const res = runCliSpawn(['sync', '--json'], nonGitDir);
      assert.strictEqual(res.status, 0, `Non-Git sync should exit 0: ${res.stderr || res.stdout}`);
      const out = JSON.parse(res.stdout);
      assert.strictEqual(out.ok, true);
      assert.strictEqual(out.skipped, true);
      assert.strictEqual(out.reason, 'non-git');
      console.log('[PASS] 3. Non-Git graceful sync skip verified.');
    } finally {
      fs.rmSync(nonGitDir, { recursive: true, force: true });
    }
  }

  // ---------------------------------------------------------------------------
  // 4. audit-push.cjs blocks staged local SQLite DB files (.db / .db-wal)
  // ---------------------------------------------------------------------------
  {
    const auditDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-audit-db-'));
    try {
      initGitRepoFast(auditDir);
      fs.writeFileSync(path.join(auditDir, 'README.md'), '# Audit DB Test\n');
      runGitFast(auditDir, ['add', 'README.md']);
      runGitFast(auditDir, ['commit', '-q', '-m', 'chore: init']);
      const audit = () => spawnSync(process.execPath, [AUDIT_PATH], {
        cwd: auditDir, env: { ...process.env, ...FAST_GIT_ENV, ACM_ROOT_DIR: auditDir }, encoding: 'utf8',
      });
      fs.writeFileSync(path.join(auditDir, 'README.md'), '<<<<<<< branch\n');
      runGitFast(auditDir, ['add', 'README.md']);
      fs.writeFileSync(path.join(auditDir, 'README.md'), '# Audit DB Test\n');
      const staged = audit();
      assert.equal(staged.status, 1);
      assert.match(staged.stderr, /README.md:1: leftover conflict marker/);
      fs.writeFileSync(path.join(auditDir, 'README.md'), 'example:1: leftover conflict marker  \n');
      runGitFast(auditDir, ['add', 'README.md']);
      assert.equal(audit().status, 0);

      fs.mkdirSync(path.join(auditDir, '.agents', 'acm', 'local'), { recursive: true });
      fs.writeFileSync(path.join(auditDir, '.agents', 'acm', 'local', 'memory.db'), 'fake sqlite binary\n');
      fs.writeFileSync(path.join(auditDir, '.agents', 'acm', 'local', 'memory.db-wal'), 'fake wal\n');
      fs.mkdirSync(path.join(auditDir, '.agents', 'local'), { recursive: true });
      fs.writeFileSync(path.join(auditDir, '.agents', 'local', 'legacy.db'), 'fake legacy sqlite binary\n');
      runGitFast(auditDir, ['add', '-f', '.agents/acm/local/memory.db', '.agents/acm/local/memory.db-wal', '.agents/local/legacy.db']);

      const auditRes = spawnSync(process.execPath, [AUDIT_PATH], {
        cwd: auditDir,
        env: { ...process.env, ...FAST_GIT_ENV, ACM_ROOT_DIR: auditDir },
        encoding: 'utf-8',
      });
      assert.strictEqual(auditRes.status, 1, 'audit-push.cjs must block staged local SQLite DB files');
      const auditOut = auditRes.stderr || auditRes.stdout;
      assert.ok(
        auditOut.includes('.agents/acm/local/memory.db'),
        'Blocked .agents/acm/local/memory.db path missing from audit output'
      );
      assert.ok(
        auditOut.includes('.agents/local/legacy.db'),
        'Blocked legacy .agents/local/legacy.db path missing from audit output'
      );
      console.log('[PASS] 4. audit-push.cjs local SQLite DB leak blocking verified.');
    } finally {
      fs.rmSync(auditDir, { recursive: true, force: true });
    }
  }

  console.log('=== All Phase 3 Git Orphan Sync & Secret Scrubber Tests Passed (0 errors) ===\n');
}

runTests().catch((err) => {
  console.error('[TEST FAILED]', err);
  process.exit(1);
});
