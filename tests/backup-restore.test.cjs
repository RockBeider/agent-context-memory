/**
 * tests/backup-restore.test.cjs
 *
 * 압축 백업(.zip, .tar.gz, dir), SQLite WAL/SHM 백업, UTF-8/PAX 장경로,
 * Git 고아 브랜치 백업/프루닝 및 복원(로컬/Git/원격/Markdown/레거시 v1/Zip-Slip) 검증 스위트.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { spawnSync } = require('child_process');
const {
  readZipEntries,
  readTarGzEntries,
  writeZipArchive,
} = require('../scripts/acm/backup-archive.cjs');
const {
  pushBackupToGit,
  discoverGitBackups,
  readGitBackupBuffer,
} = require('../scripts/acm/backup-git.cjs');
const { resolveGitRefInGitDirFast } = require('../scripts/acm/check-git.cjs');
const {
  runGitFast,
  initGitRepoFast,
  cloneGitRepoFast,
  pushLocalBranchFast,
  runCliSpawn,
  runAcmInProcess,
} = require('./helpers/test-env.cjs');

console.log('=== Starting ACM Backup & Restore Verification Tests ===');

async function runTests() {
  // ---------------------------------------------------------------------------
  // 1. Compressed backups (zip, tar.gz, dir), SQLite WAL/SHM, UTF-8/long paths, Git orphan backups
  // ---------------------------------------------------------------------------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-archive-'));
    const remoteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-remote-'));
    try {
      // 1a. Default .zip backup with SQLite WAL/SHM, UTF-8 Korean path, and empty dir
      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive'], dir)).status, 0);
      const localDir = path.join(dir, '.agents', 'acm', 'local');
      const dbBytes = fs.readFileSync(path.join(localDir, 'memory.db'));
      const walBytes = Buffer.from('WAL-SIDECAR-BYTES-\x00\xff-한글', 'utf-8');
      const shmBytes = Buffer.from('SHM-SIDECAR-BYTES-\x01\xfe', 'utf-8');
      fs.writeFileSync(path.join(localDir, 'memory.db-wal'), walBytes);
      fs.writeFileSync(path.join(localDir, 'memory.db-shm'), shmBytes);

      const utf8Rel = '.agents/acm/memory/patterns/P-한글-패턴-테스트.md';
      fs.mkdirSync(path.join(dir, '.agents', 'acm', 'memory', 'patterns'), { recursive: true });
      fs.writeFileSync(path.join(dir, utf8Rel), '# 한글 UTF-8 패턴\n', 'utf-8');
      const emptySubDir = '.agents/acm/empty-빈폴더';
      fs.mkdirSync(path.join(dir, emptySubDir), { recursive: true });

      const unZipRes = await runAcmInProcess(['uninstall', '--force'], dir);
      assert.strictEqual(unZipRes.status, 0, unZipRes.stderr || unZipRes.stdout);
      const zipName = fs.readdirSync(dir).find((f) => f.startsWith('.acm-backup-') && f.endsWith('.zip'));
      assert.ok(zipName, 'Default zip archive missing');

      const zipEntries = readZipEntries(fs.readFileSync(path.join(dir, zipName)));
      const entryMap = new Map(zipEntries.map((e) => [e.name, e]));
      assert.ok(Buffer.compare(entryMap.get('.agents/acm/local/memory.db').data, dbBytes) === 0);
      assert.ok(Buffer.compare(entryMap.get('.agents/acm/local/memory.db-wal').data, walBytes) === 0);
      assert.ok(Buffer.compare(entryMap.get('.agents/acm/local/memory.db-shm').data, shmBytes) === 0);
      assert.strictEqual(entryMap.get(utf8Rel).data.toString('utf-8'), '# 한글 UTF-8 패턴\n');
      assert.ok(entryMap.get(`${emptySubDir}/`) && entryMap.get(`${emptySubDir}/`).isDirectory);

      // 1b. --backup-format=tar.gz with >100 byte PAX long path + UTF-8 + system tar check
      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive'], dir)).status, 0);
      fs.writeFileSync(path.join(dir, '.agents', 'acm', 'local', 'memory.db-wal'), walBytes);
      fs.writeFileSync(path.join(dir, '.agents', 'acm', 'local', 'memory.db-shm'), shmBytes);
      const longRel = `.agents/acm/memory/patterns/${'segment-'.repeat(12)}한글-장경로.md`;
      assert.ok(Buffer.byteLength(longRel, 'utf-8') > 100);
      fs.mkdirSync(path.dirname(path.join(dir, longRel)), { recursive: true });
      fs.writeFileSync(path.join(dir, longRel), 'long-pax-content\n', 'utf-8');

      const unTarRes = await runAcmInProcess(['uninstall', '--force', '--backup-format=tar.gz'], dir);
      assert.strictEqual(unTarRes.status, 0, unTarRes.stderr || unTarRes.stdout);
      const tarName = fs.readdirSync(dir).find((f) => f.startsWith('.acm-backup-') && f.endsWith('.tar.gz'));
      assert.ok(tarName, 'tar.gz archive missing');
      const tarEntries = readTarGzEntries(fs.readFileSync(path.join(dir, tarName)));
      const tarMap = new Map(tarEntries.map((e) => [e.name, e]));
      assert.ok(Buffer.compare(tarMap.get('.agents/acm/local/memory.db-wal').data, walBytes) === 0);
      assert.ok(Buffer.compare(tarMap.get('.agents/acm/local/memory.db-shm').data, shmBytes) === 0);
      assert.strictEqual(tarMap.get(longRel).data.toString('utf-8'), 'long-pax-content\n');

      const sysTarCheck = spawnSync('tar', ['-tzf', tarName], { cwd: dir, encoding: 'utf-8' });
      if (sysTarCheck.status === 0) {
        assert.ok(sysTarCheck.stdout.includes('.agents/acm/local/memory.db-wal'), 'System tar missing WAL entry');
      }

      // 1c. --backup-format=dir, --dry-run, --no-backup, invalid args (실제 CLI 스모크), non-Git git-target rejection
      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive'], dir)).status, 0);
      const dryRes = await runAcmInProcess(['uninstall', '--dry-run', '--backup-format=tar.gz'], dir);
      assert.strictEqual(dryRes.status, 0);
      assert.ok(dryRes.stdout.includes('[DRY-RUN]'), 'Dry-run output missing');

      const badFmt = runCliSpawn(['uninstall', '--force', '--backup-format=rar'], dir);
      assert.strictEqual(badFmt.status, 1, 'Invalid backup format must fail');
      const badTgt = runCliSpawn(['uninstall', '--force', '--backup-target=ftp'], dir);
      assert.strictEqual(badTgt.status, 1, 'Invalid backup target must fail');
      const nonGitTgt = await runAcmInProcess(['uninstall', '--force', '--backup-target=git'], dir);
      assert.strictEqual(nonGitTgt.status, 1, 'Non-Git dir with --backup-target=git must fail');

      const dirRes = await runAcmInProcess(['uninstall', '--force', '--backup-format=dir'], dir);
      assert.strictEqual(dirRes.status, 0, dirRes.stderr || dirRes.stdout);
      const dirBackup = fs
        .readdirSync(dir)
        .find((f) => f.startsWith('.acm-backup-') && !f.endsWith('.zip') && !f.endsWith('.tar.gz'));
      assert.ok(dirBackup && fs.statSync(path.join(dir, dirBackup)).isDirectory(), 'Directory backup missing');
      assert.ok(fs.existsSync(path.join(dir, dirBackup, '.agents', 'acm', 'ACM_GOVERNANCE.md')));

      // 1d. Git backup target ('git' & 'both'), .gitignore coverage & legacy /.acm-backup-*/ rollback, pruning
      runGitFast(remoteDir, ['init', '-q', '--bare']);
      initGitRepoFast(dir, { remoteUrl: remoteDir });
      fs.writeFileSync(path.join(dir, 'README.md'), '# Git Backup Test\n', 'utf-8');
      fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n# Agent Context Memory Ignored Entries\n/.acm-backup-*/\n', 'utf-8');
      runGitFast(dir, ['add', '.']);
      runGitFast(dir, ['commit', '-q', '-m', 'chore: init']);

      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive'], dir)).status, 0);
      const giCheck = runGitFast(dir, ['status', '--porcelain']);
      assert.ok(!giCheck.includes('.acm-backup-'), `Backups should be gitignored, got:\n${giCheck}`);

      const headBefore = runGitFast(dir, ['rev-parse', 'HEAD']);
      const gitBothRes = await runAcmInProcess(['uninstall', '--force', '--backup-target=both'], dir);
      assert.strictEqual(gitBothRes.status, 0, gitBothRes.stderr || gitBothRes.stdout);
      assert.strictEqual(runGitFast(dir, ['rev-parse', 'HEAD']), headBefore, 'Main branch HEAD mutated by Git backup');

      const gitDiscovered = discoverGitBackups(dir, { fetchRemote: false });
      assert.strictEqual(gitDiscovered.length, 1, 'Expected 1 backup on acm-backups orphan branch');
      const remoteBackupSha = resolveGitRefInGitDirFast(remoteDir, remoteDir, 'refs/heads/acm-backups');
      assert.ok(remoteBackupSha, 'acm-backups branch not pushed to bare remote');
      const bareFsck = runGitFast(remoteDir, ['fsck', '--full'], { fullResult: true });
      assert.strictEqual(bareFsck.status, 0, `Bare remote fsck failed: ${bareFsck.stderr || bareFsck.stdout}`);

      // 표준 git fetch(ls-remote 제거 단일 fetch) 폴백 경로 호환성 1회 스모크 검증
      const prevDisableFastPath = process.env.ACM_DISABLE_LOCAL_REMOTE_FASTPATH;
      process.env.ACM_DISABLE_LOCAL_REMOTE_FASTPATH = '1';
      try {
        const fallbackDiscovered = discoverGitBackups(dir, { fetchRemote: true });
        assert.strictEqual(fallbackDiscovered.length, 1, 'Fallback git fetch discovery failed');
      } finally {
        if (prevDisableFastPath === undefined) {
          delete process.env.ACM_DISABLE_LOCAL_REMOTE_FASTPATH;
        } else {
          process.env.ACM_DISABLE_LOCAL_REMOTE_FASTPATH = prevDisableFastPath;
        }
      }

      const gitBuf = readGitBackupBuffer(dir, gitDiscovered[0]);
      assert.ok(readZipEntries(gitBuf).some((e) => e.name === '.agents/acm/local/memory.db'));

      // 프루닝 루프는 원격이 없는 독립 로컬 저장소에서 수행해 불필요한 원격 push 3회 제거
      const pruneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-prune-'));
      try {
        initGitRepoFast(pruneDir);
        for (let k = 1; k <= 3; k += 1) {
          pushBackupToGit(pruneDir, {
            archiveBuffer: Buffer.from(`dummy-${k}`),
            filename: `.acm-backup-20261125_15000${k}.zip`,
            format: 'zip',
            branch: 'acm-prune-test',
            maxRetained: 2,
          });
        }
        const pruned = discoverGitBackups(pruneDir, { branch: 'acm-prune-test' });
        assert.strictEqual(pruned.length, 2, 'Git backup pruning did not cap retained count at maxRetained');
        assert.strictEqual(pruned[0].name, '.acm-backup-20261125_150003.zip');
      } finally {
        fs.rmSync(pruneDir, { recursive: true, force: true });
      }

      const giAfterLegacy = fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8');
      assert.ok(!giAfterLegacy.includes('/.acm-backup-*/'), 'Legacy /.acm-backup-*/ remained in .gitignore');

      console.log('[PASS] 1. Compressed backups (.zip/.tar.gz/dir), WAL/UTF-8/PAX, Git orphan push & pruning verified.');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(remoteDir, { recursive: true, force: true });
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Init backup discovery & restore (Local .zip/.tar.gz/dir, Git local+remote, Markdown, legacy v1, Zip-Slip)
  // ---------------------------------------------------------------------------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-restore-'));
    const remoteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-restore-remote-'));
    const cloneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-restore-clone-'));
    try {
      runGitFast(remoteDir, ['init', '-q', '--bare']);
      initGitRepoFast(dir, { remoteUrl: remoteDir });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'restore-app', version: '1.0.0' }, null, 2));
      fs.writeFileSync(path.join(dir, 'README.md'), '# Restore Test\n', 'utf-8');
      runGitFast(dir, ['add', '.']);
      runGitFast(dir, ['commit', '-q', '-m', 'chore: init']);
      pushLocalBranchFast(dir, 'origin', 'HEAD');

      // 2a. SQLite task + pattern -> uninstall --backup-target=both -> delete local zip -> restore from git
      assert.strictEqual((await runAcmInProcess(['init', '--non-interactive'], dir)).status, 0);
      const addTask = await runAcmInProcess(['task', 'add', 'Restore Verification Task', '--purpose=Verify restore'], dir);
      assert.strictEqual(addTask.status, 0, addTask.stderr || addTask.stdout);
      const addedTaskCode = addTask.stdout.match(/TSK-[A-Z0-9]+/)[0];
      const addPat = await runAcmInProcess(['pattern', 'add', 'Backup Pattern', '--summary=Survives uninstall/reinstall'], dir);
      assert.strictEqual(addPat.status, 0, addPat.stderr || addPat.stdout);

      assert.strictEqual((await runAcmInProcess(['uninstall', '--force', '--backup-target=both'], dir)).status, 0);
      for (const f of fs.readdirSync(dir)) {
        if (f.startsWith('.acm-backup-')) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
      }

      const hintRes = await runAcmInProcess(['init', '--non-interactive'], dir);
      assert.strictEqual(hintRes.status, 0);
      assert.ok(hintRes.stdout.includes('--restore-backup'), 'Non-interactive hint missing when Git backup exists');
      const emptyList = await runAcmInProcess(['task', 'list', '--json'], dir);
      assert.strictEqual(JSON.parse(emptyList.stdout).count, 0, 'Non-interactive init auto-restored unexpectedly');

      assert.strictEqual((await runAcmInProcess(['uninstall', '--force', '--no-backup'], dir)).status, 0);
      const noHintRes = await runAcmInProcess(['init', '--non-interactive', '--no-restore-backup'], dir);
      assert.strictEqual(noHintRes.status, 0);
      assert.ok(!noHintRes.stdout.includes('--restore-backup'), '--no-restore-backup did not suppress hint');
      assert.strictEqual((await runAcmInProcess(['uninstall', '--force', '--no-backup'], dir)).status, 0);

      // 실제 CLI 스폰 스모크: --restore-backup=git
      const gitRestoreRes = runCliSpawn(['init', '--non-interactive', '--restore-backup=git'], dir);
      assert.strictEqual(gitRestoreRes.status, 0, gitRestoreRes.stderr || gitRestoreRes.stdout);
      const showRestored = await runAcmInProcess(['task', 'show', addedTaskCode, '--json'], dir);
      assert.strictEqual(showRestored.status, 0, 'Restored task missing after --restore-backup=git');
      assert.strictEqual(JSON.parse(showRestored.stdout).title, 'Restore Verification Task');
      const restoreMeta = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'acm', 'meta.json'), 'utf-8'));
      assert.strictEqual(restoreMeta.restoredFromBackup && restoreMeta.restoredFromBackup.source, 'git');

      // 2b. Fresh clone from remote fetches acm-backups and restores automatically via --restore-backup=git
      cloneGitRepoFast(remoteDir, cloneDir);
      const cloneRestoreRes = await runAcmInProcess(['init', '--non-interactive', '--restore-backup=git'], cloneDir);
      assert.strictEqual(cloneRestoreRes.status, 0, cloneRestoreRes.stderr || cloneRestoreRes.stdout);
      const cloneShow = await runAcmInProcess(['task', 'show', addedTaskCode, '--json'], cloneDir);
      assert.strictEqual(cloneShow.status, 0, 'Fresh clone did not restore task from remote acm-backups');

      // 2c. Local .tar.gz restore preserves archive & cleans stale WAL
      const utf8Long = `.agents/acm/memory/patterns/${'abc-'.repeat(28)}한글.md`;
      fs.mkdirSync(path.dirname(path.join(dir, utf8Long)), { recursive: true });
      fs.writeFileSync(path.join(dir, utf8Long), '# Restored UTF-8 Long Pattern\n', 'utf-8');
      assert.strictEqual((await runAcmInProcess(['uninstall', '--force', '--backup-format=tar.gz'], dir)).status, 0);
      const tarBackup = fs.readdirSync(dir).find((f) => f.startsWith('.acm-backup-') && f.endsWith('.tar.gz'));
      assert.ok(tarBackup);
      fs.mkdirSync(path.join(dir, '.agents', 'acm', 'local'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.agents', 'acm', 'local', 'memory.db-wal'), 'STALE-CORRUPT-WAL');

      const tarRestoreRes = await runAcmInProcess(['init', '--non-interactive', `--restore-backup=${tarBackup}`], dir);
      assert.strictEqual(tarRestoreRes.status, 0, tarRestoreRes.stderr || tarRestoreRes.stdout);
      assert.strictEqual(fs.readFileSync(path.join(dir, utf8Long), 'utf-8'), '# Restored UTF-8 Long Pattern\n');
      assert.ok(fs.existsSync(path.join(dir, tarBackup)), 'Original tar.gz backup was deleted during restore');
      assert.strictEqual((await runAcmInProcess(['task', 'show', addedTaskCode, '--json'], dir)).status, 0);

      // 2d. Missing backup error (CLI 스모크) & Zip-Slip security guard
      const missingRes = runCliSpawn(['init', '--non-interactive', '--restore-backup=does-not-exist.zip'], dir);
      assert.strictEqual(missingRes.status, 1, 'Missing backup did not fail');
      assert.strictEqual((await runAcmInProcess(['uninstall', '--force', '--no-backup'], dir)).status, 0);
      const evilZipPath = path.join(dir, '.acm-backup-20261125_235959.zip');
      writeZipArchive(evilZipPath, [
        { name: '.agents/acm/task/task.md', isDirectory: false, data: Buffer.from('# ok\n') },
        { name: '../../evil.txt', isDirectory: false, data: Buffer.from('pwned') },
      ]);
      const evilRes = await runAcmInProcess(['init', '--non-interactive', `--restore-backup=${path.basename(evilZipPath)}`], dir);
      assert.strictEqual(evilRes.status, 1, 'Zip-Slip archive was not rejected');
      assert.ok(!fs.existsSync(path.resolve(dir, '..', '..', 'evil.txt')), 'Zip-Slip escaped target dir');
      assert.ok(!fs.existsSync(path.resolve(dir, 'evil.txt')), 'Zip-Slip wrote evil.txt');
      fs.unlinkSync(evilZipPath);

      // 2e. Markdown backup + --force --restore-backup preserves user task.md instead of blank sample
      const mdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-md-restore-'));
      try {
        assert.strictEqual((await runAcmInProcess(['init', '--non-interactive', '--storage=markdown'], mdDir)).status, 0);
        const mdTaskPath = path.join(mdDir, '.agents', 'acm', 'task', 'task.md');
        fs.writeFileSync(mdTaskPath, '# Task Master\n- [ ] **TSK-MD9999: Custom User Task**\n', 'utf-8');
        assert.strictEqual((await runAcmInProcess(['uninstall', '--force'], mdDir)).status, 0);

        const mdRestoreRes = await runAcmInProcess(['init', '--force', '--non-interactive', '--restore-backup'], mdDir);
        assert.strictEqual(mdRestoreRes.status, 0, mdRestoreRes.stderr || mdRestoreRes.stdout);
        const restoredMdTask = fs.readFileSync(mdTaskPath, 'utf-8');
        assert.ok(restoredMdTask.includes('TSK-MD9999'), '--force --restore-backup overwrote restored user task.md');
        const restoredMdCfg = JSON.parse(fs.readFileSync(path.join(mdDir, '.agents', 'acm', 'config.json'), 'utf-8'));
        assert.strictEqual(restoredMdCfg.storage.provider, 'markdown', 'Inferred storage provider should be markdown');
        assert.strictEqual((await runAcmInProcess(['uninstall', '--force', '--no-backup'], mdDir)).status, 0);
        assert.ok(!fs.existsSync(path.join(mdDir, 'scripts', 'acm')), 'Uninstall after restore failed to clean scripts/acm');
      } finally {
        fs.rmSync(mdDir, { recursive: true, force: true });
      }

      // 2f. Legacy v1 backup auto-mapping into v2 .agents/acm/
      const v1Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-nd-v1-restore-'));
      try {
        const v1Zip = path.join(v1Dir, '.acm-backup-20261125_101010.zip');
        writeZipArchive(v1Zip, [
          {
            name: '.agents/config.json',
            isDirectory: false,
            data: Buffer.from(JSON.stringify({ version: 1, storage: { provider: 'markdown', dbPath: '.agents/local/memory.db' } })),
          },
          { name: '.agents/task/task.md', isDirectory: false, data: Buffer.from('# Legacy Task\n- [ ] **TSK-LEG1: Old Task**\n') },
          { name: '.agents/memory/patterns-index.md', isDirectory: false, data: Buffer.from('# Legacy Patterns\n') },
          { name: '.agents/MEMORY_GOVERNANCE.md', isDirectory: false, data: Buffer.from('# Old Gov Should Not Overwrite\n') },
        ]);
        const v1RestoreRes = await runAcmInProcess(['init', '--non-interactive', '--restore-backup'], v1Dir);
        assert.strictEqual(v1RestoreRes.status, 0, v1RestoreRes.stderr || v1RestoreRes.stdout);
        assert.ok(
          fs.readFileSync(path.join(v1Dir, '.agents', 'acm', 'task', 'task.md'), 'utf-8').includes('TSK-LEG1'),
          'Legacy v1 task.md not mapped into .agents/acm/task/task.md'
        );
        const mappedCfg = JSON.parse(fs.readFileSync(path.join(v1Dir, '.agents', 'acm', 'config.json'), 'utf-8'));
        assert.strictEqual(mappedCfg.storage.dbPath, '.agents/acm/local/memory.db', 'Legacy dbPath not normalized');
        assert.ok(!fs.existsSync(path.join(v1Dir, '.agents', 'MEMORY_GOVERNANCE.md')), 'Legacy system file leaked during v1 restore');
      } finally {
        fs.rmSync(v1Dir, { recursive: true, force: true });
      }

      console.log('[PASS] 2. Init backup discovery & restore (Local/Git/Remote/Markdown/v1/Zip-Slip) verified.');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(remoteDir, { recursive: true, force: true });
      fs.rmSync(cloneDir, { recursive: true, force: true });
    }
  }

  console.log('=== All ACM Backup & Restore Tests Passed ===\n');
}

runTests().catch((err) => {
  console.error('[Backup & Restore Test Failed]', err);
  process.exit(1);
});
