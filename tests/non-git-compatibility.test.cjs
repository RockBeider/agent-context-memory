/**
 * tests/non-git-compatibility.test.cjs
 *
 * Non-Git environment (uninitialized or no-Git directory) E2E compatibility test suite
 * covering both English default and Korean (--lang=ko) installations.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { runCliSpawn, runGroupStatusDirect, runAcmInProcess } = require('./helpers/test-env.cjs');

console.log('=== Starting Non-Git Environment Compatibility E2E Tests ===');

async function runTests() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nongit-test-'));
  console.log(`[Setup] Created temporary Non-Git test directory: ${tempDir}`);

  try {
    fs.writeFileSync(
      path.join(tempDir, 'package.json'),
      JSON.stringify({ name: 'dummy-nongit-app', version: '1.0.0', scripts: {} }, null, 2)
    );

    // 1. Default English init in non-Git directory (실제 CLI 스모크)
    console.log('[Step 1] Running init (English default)');
    const initRes = runCliSpawn(['init', '--force', '--non-interactive'], tempDir);

    assert.strictEqual(initRes.status, 0, `init failed (status: ${initRes.status}): ${initRes.stderr || initRes.stdout}`);
    const initCfg = JSON.parse(fs.readFileSync(path.join(tempDir, '.agents', 'acm', 'config.json'), 'utf-8'));
    assert.strictEqual(initCfg.storage.provider, 'sqlite', 'Default Non-Git init should use sqlite');
    assert.strictEqual(initCfg.storage.markdownProjection, false, 'Default sqlite Non-Git init should disable markdownProjection');
    assert.ok(fs.existsSync(path.join(tempDir, '.agents', 'acm', 'local', 'memory.db')), '.agents/acm/local/memory.db missing');
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents', 'acm', 'task', 'task.md')), 'Default sqlite init should not create .agents/acm/task/task.md');
    assert.ok(fs.existsSync(path.join(tempDir, '.agents', 'acm', 'ACM_GOVERNANCE.md')), '.agents/acm/ACM_GOVERNANCE.md missing');
    assert.ok(fs.existsSync(path.join(tempDir, 'AGENTS.md')), 'AGENTS.md missing');
    assert.ok(initRes.stdout.includes('Not a Git repository: skipping .gitignore sync'), 'Non-repo .gitignore notice missing');
    assert.ok(initRes.stdout.includes('[Note] Not a Git repository; commit tools'), 'Non-repo next-step note missing');
    assert.ok(!/not installed|cannot be run/i.test(initRes.stdout + initRes.stderr), 'Installed Git must not be reported as missing');
    console.log('[PASS] init completed and pure SQLite non-Git setup verified.');

    // 2. status (Non-Git Memory Viewer mode)
    console.log('[Step 2] Running status (Non-Git Memory Viewer mode)');
    const statusRes = runGroupStatusDirect([], tempDir);

    assert.strictEqual(statusRes.status, 0, `status failed: ${statusRes.stderr || statusRes.stdout}`);
    assert.ok(
      statusRes.stdout.includes('Non-Git Mode') || statusRes.stdout.includes('Not a Git repository'),
      'Non-Git viewer notice missing'
    );
    assert.ok(statusRes.stdout.includes('Working Memory'), 'Working Memory section missing');
    console.log('[PASS] status Non-Git Memory Viewer verified.');

    // 3. status --compact (단일 프로세스 직접 실행)
    console.log('[Step 3] Running status --compact');
    const compactRes = runGroupStatusDirect(['--compact'], tempDir);

    assert.strictEqual(compactRes.status, 0, `status --compact failed: ${compactRes.stderr || compactRes.stdout}`);
    assert.ok(compactRes.stdout.includes('[Non-Git]'), 'Compact Non-Git prefix missing');
    console.log('[PASS] status --compact verified.');

    // 4. commit graceful skip in Non-Git
    console.log('[Step 4] Running commit (Non-Git graceful guard)');
    const commitRes = runCliSpawn(['commit'], tempDir);

    assert.strictEqual(commitRes.status, 0, `commit failed: ${commitRes.stderr || commitRes.stdout}`);
    assert.ok(
      commitRes.stdout.includes('skipping Git commit') || commitRes.stdout.includes('Cannot execute Git commit'),
      'commit Non-Git skip message missing'
    );
    console.log('[PASS] commit Non-Git graceful skip verified.');

    // 5. pull graceful skip in Non-Git
    console.log('[Step 5] Running pull (Non-Git graceful guard)');
    const pullRes = runCliSpawn(['pull'], tempDir);

    assert.strictEqual(pullRes.status, 0, `pull failed: ${pullRes.stderr || pullRes.stdout}`);
    assert.ok(pullRes.stdout.includes('skipping pull tool'), 'pull Non-Git skip message missing');
    console.log('[PASS] pull Non-Git guard verified.');

    // 6. audit graceful skip in Non-Git
    console.log('[Step 6] Running audit (Non-Git graceful guard)');
    const auditRes = runCliSpawn(['audit'], tempDir);

    assert.strictEqual(auditRes.status, 0, `audit failed: ${auditRes.stderr || auditRes.stdout}`);
    assert.ok(auditRes.stdout.includes('skipping audit tool'), 'audit Non-Git skip message missing');
    console.log('[PASS] audit Non-Git guard verified.');

    // 7. Korean (--lang=ko) Non-Git viewer verification
    console.log('[Step 7] Running Korean (--lang=ko) Non-Git viewer check');
    const koInitRes = await runAcmInProcess(['init', '--lang=ko', '--force', '--non-interactive'], tempDir);
    assert.strictEqual(koInitRes.status, 0, 'Korean Non-Git init failed');
    assert.ok(koInitRes.stdout.includes('Git 저장소가 아니므로 .gitignore 동기화를 건너뜁니다'), 'Korean non-repo .gitignore notice missing');
    assert.ok(koInitRes.stdout.includes('[주의] Git 저장소가 아니므로 Git 커밋 도구는'), 'Korean non-repo next-step note missing');
    assert.ok(!/미설치|설치되어 있지|실행할 수 없어/.test(koInitRes.stdout + koInitRes.stderr), 'Korean init must not report installed Git as missing');

    const koStatusRes = runGroupStatusDirect([], tempDir);
    assert.strictEqual(koStatusRes.status, 0, 'Korean Non-Git status failed');
    assert.ok(koStatusRes.stdout.includes('비-Git 모드'), 'Korean Non-Git viewer header missing');
    assert.ok(koStatusRes.stdout.includes('작업 기억 정본'), 'Korean Working Memory label missing');

    const koCompactRes = runGroupStatusDirect(['--compact'], tempDir);
    assert.strictEqual(koCompactRes.status, 0, 'Korean Non-Git status --compact failed');
    assert.ok(koCompactRes.stdout.includes('[비-Git 환경]'), 'Korean compact header missing');
    console.log('[PASS] Korean Non-Git viewer verified.');

    // 7.5 acm id command in Non-Git directory
    console.log('[Step 7.5] Running acm id in Non-Git directory');
    const idRes = await runAcmInProcess(['id', 'pattern', '--count=2', '--json'], tempDir);
    assert.strictEqual(idRes.status, 0, `acm id failed in Non-Git directory: ${idRes.stderr || idRes.stdout}`);
    const idOut = JSON.parse(idRes.stdout);
    assert.strictEqual(idOut.ok, true);
    assert.strictEqual(idOut.codes.length, 2);
    assert.ok(idOut.codes.every((c) => /^P-[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/.test(c)));
    console.log('[PASS] acm id Non-Git verified.');

    // 7.6 --storage=markdown Non-Git fallback verification
    console.log('[Step 7.6] Verifying --storage=markdown Non-Git fallback');
    const mdInitRes = await runAcmInProcess(
      ['init', '--storage=markdown', '--force', '--non-interactive'],
      tempDir
    );
    assert.strictEqual(mdInitRes.status, 0, 'Markdown Non-Git init failed');
    assert.ok(fs.existsSync(path.join(tempDir, '.agents', 'acm', 'task', 'task.md')), 'Markdown Non-Git mode missing task.md');
    const mdStatusRes = runGroupStatusDirect([], tempDir);
    assert.strictEqual(mdStatusRes.status, 0, 'Markdown Non-Git status failed');
    assert.ok(mdStatusRes.stdout.includes('Non-Git Mode'), 'Markdown Non-Git viewer header missing');
    console.log('[PASS] Markdown Non-Git fallback verified.');

    // 7.7 PATH에서 Git을 뺀 환경의 안내 문구
    console.log('[Step 7.7] Running init without Git on PATH');
    const emptyPathDir = path.join(tempDir, 'empty-path');
    fs.mkdirSync(emptyPathDir);
    const noGitEnv = { PATH: emptyPathDir, ACM_GIT_BIN_CACHE: '' };
    for (const key of Object.keys(process.env)) {
      if (/^path$/i.test(key)) noGitEnv[key] = emptyPathDir;
    }
    for (const [lang, gitignoreText, nextText] of [
      ['en', 'Git cannot be run: skipping .gitignore sync', '[Note] Git cannot be run; commit tools'],
      ['ko', 'Git을 실행할 수 없어 .gitignore 동기화를 건너뜁니다', '[주의] Git을 실행할 수 없어 Git 커밋 도구는'],
    ]) {
      const noGitRes = runCliSpawn(['init', `--lang=${lang}`, '--force', '--non-interactive'], tempDir, { env: noGitEnv });
      assert.strictEqual(noGitRes.status, 0, `init without Git failed (${lang}): ${noGitRes.stderr || noGitRes.stdout}`);
      assert.ok(noGitRes.stdout.includes(gitignoreText), `No-Git .gitignore notice missing (${lang})`);
      assert.ok(noGitRes.stdout.includes(nextText), `No-Git next-step note missing (${lang})`);
    }
    console.log('[PASS] init without Git verified.');

    // 8. uninstall --force rollback
    console.log('[Step 8] Running uninstall (rollback verification)');
    const uninstallRes = await runAcmInProcess(['uninstall', '--force', '--no-backup'], tempDir);

    assert.strictEqual(uninstallRes.status, 0, `uninstall failed: ${uninstallRes.stderr || uninstallRes.stdout}`);
    assert.ok(!fs.existsSync(path.join(tempDir, '.agents')), '.agents directory was not deleted');
    console.log('[PASS] uninstall rollback verified.');

    console.log('=== All Non-Git Environment Compatibility Tests Passed ===\n');
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
      console.log(`[Cleanup] Removed temporary test directory: ${tempDir}`);
    } catch (_) {}
  }
}

runTests().catch((err) => {
  console.error('[TEST FAILED]', err);
  process.exit(1);
});
