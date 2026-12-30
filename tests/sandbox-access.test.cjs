/**
 * tests/sandbox-access.test.cjs
 *
 * 에이전트 샌드박스처럼 DB 쓰기나 Git 실행이 거부된 환경의 안내 검증(TSK-MV5YVC).
 * - DB: SQLITE_READONLY와 SQLITE_CANTOPEN이면 원인과 해결 방법을 알리고, 다른 오류는 그대로 전달한다.
 * - Git: 실행이 거부되면 비-Git 환경으로 보지 않고 1로 끝난다. Git이 없으면 기존처럼 건너뛴다.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { setup, runScenarios } = require('./helpers/shared-file-repo.cjs');
const { SqliteProvider } = require('../scripts/acm/storage/sqlite-provider.cjs');
const { executeTaskCommit } = require('../scripts/acm/group-status.cjs');

const CLI = path.resolve(__dirname, '..', 'bin', 'agent-context-memory.js');

/** preload로 실패를 주입해 CLI를 실행한다. 하위 프로세스에도 적용된다. */
function runner(e, source) {
  const preload = path.join(e.dir, '.git', 'preload.cjs');
  fs.writeFileSync(preload, source);
  const env = { ...process.env, NODE_OPTIONS: `--require "${preload.replace(/\\/g, '/')}"` };
  delete env.ACM_GIT_BIN_CACHE;
  return (...args) => {
    const run = spawnSync(process.execPath, [CLI, ...args], { cwd: e.dir, env, encoding: 'utf-8' });
    return { ...run, text: run.stdout + run.stderr };
  };
}

const failGit = (code) => `const cp = require('child_process'); const real = cp.spawnSync;
cp.spawnSync = (file, ...rest) => /(^|[\\\\/])git(\\.exe)?$/i.test(file)
  ? { status: null, stdout: null, stderr: null, error: Object.assign(new Error('spawnSync git ${code}'), { code: '${code}' }) }
  : real(file, ...rest);`;
const failDb = `const { DatabaseSync } = require('node:sqlite');
DatabaseSync.prototype.exec = () => { throw Object.assign(new Error('unable to open database file'), { code: 'ERR_SQLITE_ERROR', errcode: 14 }); };`;

runScenarios('Sandbox Access', {
  'the provider explains an unwritable database'() {
    const e = setup('sandbox-db');
    e.task('기존');
    const db = path.join(e.dir, '.agents', 'acm', 'local', 'memory.db');
    const open = (dbPath) => {
      const provider = new SqliteProvider(e.dir, { dbPath, config: {} });
      try {
        provider.open();
      } catch (err) {
        assert.strictEqual(provider.db, null);
        return err;
      } finally {
        provider.close();
      }
      return null;
    };
    fs.mkdirSync(path.join(e.dir, 'folder.db'));
    const cannotOpen = open(path.join(e.dir, 'folder.db'));
    assert.strictEqual(cannotOpen.code, 'STORAGE_NOT_WRITABLE');
    assert.strictEqual(cannotOpen.errcode & 0xff, 14);
    // 관리자는 읽기 전용 속성을 무시하므로 건너뛴다.
    if (!process.getuid || process.getuid() !== 0) {
      fs.chmodSync(db, 0o444);
      const readOnly = open(db);
      fs.chmodSync(db, 0o644);
      // 읽기 전용 연결은 -wal·-shm을 지우지 못한다. Linux에서는 이 파일도 읽기 전용이라 다음 열기를 막는다.
      for (const suffix of ['-wal', '-shm']) fs.rmSync(db + suffix, { force: true });
      assert.strictEqual(readOnly.code, 'STORAGE_NOT_WRITABLE');
      assert.strictEqual(readOnly.errcode & 0xff, 8);
      assert.ok(readOnly.message.includes('writable_roots') && readOnly.message.includes(path.dirname(db)), readOnly.message);
    }
    fs.writeFileSync(path.join(e.dir, 'broken.db'), 'not a database '.repeat(200));
    const broken = open(path.join(e.dir, 'broken.db'));
    assert.ok(/not a database/.test(broken.message) && broken.code !== 'STORAGE_NOT_WRITABLE');
    assert.strictEqual(open(db), null, '권한이 돌아오면 다시 열린다');
  },

  'CLI commands print the guidance without a stack trace'() {
    const e = setup('sandbox-cli');
    const code = e.task('작업', ['b.txt']);
    e.write('b.txt', 'changed\n');
    const acm = runner(e, failDb);
    for (const args of [['task', 'list'], ['search', 'x'], ['status'], ['status', '--compact'], ['commit', `--commit=${code}`], ['view']]) {
      const run = acm(...args);
      assert.strictEqual(run.status, 1, `${args.join(' ')}: ${run.text}`);
      assert.ok(run.stderr.includes('MCP acm_* tools') && run.stderr.includes('writable_roots'), `${args.join(' ')}: ${run.text}`);
      assert.doesNotMatch(run.text, /^\s+at /m, args.join(' '));
    }
    const commitJson = acm('commit', `--commit=${code}`, '--json');
    assert.strictEqual(commitJson.status, 1);
    assert.match(JSON.parse(commitJson.stdout).error, /MCP acm_\* tools/);
    const json = acm('task', 'list', '--json');
    assert.strictEqual(json.status, 1);
    assert.match(JSON.parse(json.stdout || json.stderr).error, /MCP acm_\* tools/);
    assert.match(acm('task', 'list', '--lang=ko').stderr, /메모리 DB를 열거나 쓸 수 없습니다|cannot be opened or written/);
  },

  'a denied Git is not reported as a non-Git folder'() {
    const e = setup('sandbox-git');
    const code = e.task('작업', ['b.txt']);
    e.status(code, 'ready');
    e.write('b.txt', 'changed\n');
    for (const denied of ['EPERM', 'EACCES']) {
      const acm = runner(e, failGit(denied));
      for (const args of [['commit'], ['commit', `--commit=${code}`], ['commit', '--all', '--dry-run'], ['status'], ['pull'], ['audit']]) {
        const run = acm(...args);
        assert.strictEqual(run.status, 1, `${args.join(' ')}: ${run.text}`);
        assert.match(run.stderr, /running Git was denied/, args.join(' '));
        assert.doesNotMatch(run.text, /non-Git|task complete/i, args.join(' '));
      }
      const json = acm('commit', '--json');
      assert.strictEqual(json.status, 1, json.text);
      assert.match(JSON.parse(json.stdout).error, /running Git was denied/);
    }
    assert.match(runner(e, failGit('EPERM'))('commit', '--lang=ko').stderr, /Git 실행이 거부되어/);
    assert.strictEqual(e.state(code).status, 'ready');

    // Git이 설치되지 않은 환경은 기존처럼 건너뛴다.
    const missing = runner(e, failGit('ENOENT'));
    const commit = missing('commit');
    assert.strictEqual(commit.status, 0, commit.text);
    assert.match(commit.stdout, /skipping Git commit/);
    assert.strictEqual(missing('status').status, 0);
  },

  'init and check-git tell a denied Git from a missing one'() {
    const e = setup('sandbox-init');
    const texts = {
      en: { denied: /Running Git was denied in this environment/, retry: /run `acm init` again outside the agent sandbox/, missing: /Git is not installed or not available in PATH/ },
      ko: { denied: /이 환경에서 Git 실행이 거부되었습니다/, retry: /샌드박스 밖에서 `acm init`을 다시 실행/, missing: /Git이 설치되어 있지 않거나 PATH에 없습니다/ },
    };
    const download = /git-scm\.com/;
    for (const code of ['EPERM', 'EACCES', 'ENOENT']) {
      const acm = runner(e, failGit(code));
      for (const [lang, text] of Object.entries(texts)) {
        for (const args of [['init', '--non-interactive'], ['check-git']]) {
          const run = acm(...args, `--lang=${lang}`);
          const label = `${code} ${args[0]} ${lang}: ${run.text}`;
          assert.strictEqual(run.status, 0, label);
          if (code === 'ENOENT') {
            assert.match(run.text, text.missing, label);
            assert.match(run.text, download, label);
            assert.doesNotMatch(run.text, text.denied, label);
          } else {
            assert.match(run.text, text.denied, label);
            assert.match(run.text, text.retry, label);
            assert.doesNotMatch(run.text, text.missing, label);
            assert.doesNotMatch(run.text, download, label);
          }
        }
      }
    }
  },

  'the commit API reports a denied Git too'() {
    const e = setup('sandbox-api');
    const code = e.task('작업', ['b.txt']);
    const script = path.join(e.dir, '.git', 'api.cjs');
    fs.writeFileSync(script, `const { executeTaskCommit } = require(${JSON.stringify(path.resolve(__dirname, '../scripts/acm/group-status.cjs'))});
console.log(JSON.stringify(executeTaskCommit(${JSON.stringify(e.dir)}, { idOrCode: '${code}', lang: 'en' })));`);
    const env = { ...process.env };
    delete env.ACM_GIT_BIN_CACHE;
    const preload = path.join(e.dir, '.git', 'preload.cjs');
    fs.writeFileSync(preload, failGit('EPERM'));
    const run = spawnSync(process.execPath, ['--require', preload, script], { cwd: e.dir, env, encoding: 'utf-8' });
    const result = JSON.parse(run.stdout);
    assert.strictEqual(result.ok, false);
    assert.match(result.error, /running Git was denied/);
    // Git 저장소가 아니면 기존 안내를 유지한다.
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-shared-file-plain-'));
    try {
      assert.match(executeTaskCommit(plain, { idOrCode: code, lang: 'en' }).error, /non-Git/);
    } finally {
      fs.rmSync(plain, { recursive: true, force: true });
    }
  },
});
