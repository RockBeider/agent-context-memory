/**
 * tests/helpers/shared-file-repo.cjs
 *
 * 여러 세션이 a.txt를 함께 고치는 임시 저장소. 훅 이벤트로 세션 이력을 남기고 단독 커밋을 실행한다.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { execFileSync } = require('child_process');

const { initGitRepoFast } = require('./test-env.cjs');
const { saveConfig } = require('../../scripts/acm/storage/config.cjs');
const { createMemoryStore } = require('../../scripts/acm/storage/memory-store.cjs');
const { executeTaskCommit } = require('../../scripts/acm/group-status.cjs');
const { report } = require('../../scripts/acm/session-hook.cjs');

const tempDirs = [];
const base = 'a\n2\n3\n4\n5\n6\n7\n8\n9\n';
const line = (text, n, value) => text.split('\n').map((l, i) => (i === n - 1 ? value : l)).join('\n');

function setup(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `acm-shared-file-${name}-`));
  tempDirs.push(dir);
  initGitRepoFast(dir, { branch: 'main' });
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).replace(/\r\n/g, '\n');
  const write = (file, text) => fs.writeFileSync(path.join(dir, file), text);
  const read = () => fs.readFileSync(path.join(dir, 'a.txt'), 'utf8');
  write('.gitignore', '.agents/\n');
  for (const file of ['a.txt', 'b.txt']) write(file, base);
  git('add', '.');
  git('commit', '-qm', '기준');
  saveConfig(dir, { storage: { provider: 'sqlite', markdownProjection: false }, language: 'en' });
  const withStore = (fn) => {
    const store = createMemoryStore(dir, { lang: 'en', skipProjection: true });
    try { return fn(store); } finally { store.close(); }
  };
  const task = (title, targets = ['a.txt']) => withStore((s) => s.upsertTask({
    title, status: 'in_progress', targets, purpose: title, results: [targets[0] + ': ' + title] })).code;
  const status = (code, value) => withStore((s) => s.upsertTask({ code, status: value }));
  const send = (session, payload) => report('claude-code', { session_id: session, hook_event_name: 'PostToolUse', cwd: dir, tool_response: {}, ...payload }, dir);
  const link = (code, session = code) => assert.ok(send(session, { tool_name: 'Bash', tool_input: { command: 'acm task update ' + code + ' --status=in_progress' } }));
  const edit = (session, n, value) => {
    const old = read();
    write('a.txt', line(old, n, value));
    assert.ok(send(session, { tool_name: 'Edit', tool_input: { file_path: 'a.txt' },
      tool_response: { structuredPatch: [{ newStart: n, lines: ['-' + old.split('\n')[n - 1], '+' + value] }] } }));
  };
  const shell = (session, text) => {
    if (text !== undefined) write('a.txt', text);
    assert.ok(send(session, { tool_name: 'Bash', tool_input: { command: 'build' } }));
  };
  const state = (code) => withStore((s) => { const t = s.getTask(code); return { status: t.status, sha: t.commitSha || null }; });
  // a.txt와 무관한 커밋으로 HEAD만 옮긴다.
  let moves = 0;
  const move = () => { write('b.txt', base + ++moves + '\n'); git('commit', '-qm', '다른 파일', '--', 'b.txt'); };
  const rows = (code) => withStore((s) => s.db.prepare('SELECT f.confidence FROM session_files f JOIN session_events e ON e.id=f.event ' +
    "JOIN task_sessions t ON t.id=e.link JOIN tasks k ON k.uid=t.task_uid WHERE k.code=? AND f.path='a.txt' AND f.action<>'reference' ORDER BY e.id")
    .all(code).map((r) => r.confidence));
  const commit = (code, options = {}) => executeTaskCommit(dir, { idOrCode: code, lang: 'en', ...options });
  const refused = (code, reason, options) => {
    const snapshot = () => [git('rev-parse', 'HEAD'), git('ls-files', '-s'), git('status', '--porcelain'), git('diff')];
    const before = snapshot();
    const result = commit(code, options);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.match(result.error, reason);
    assert.deepEqual(snapshot(), before);
    return result;
  };
  return { dir, git, withStore, write, read, task, status, state, send, link, edit, shell, move, rows, commit, refused };
}

/** 이름별 시나리오를 실행하고 임시 저장소를 지운다. 인자로 이름을 주면 그 시나리오만 실행한다. */
function runScenarios(title, scenarios) {
  console.log(`=== Starting ${title} Tests ===`);
  try {
    const only = process.argv.slice(2);
    for (const [name, run] of Object.entries(scenarios)) {
      if (only.length && !only.includes(name)) continue;
      run();
      console.log('[PASS] ' + name);
    }
    console.log(`=== ${title} Tests Passed ===`);
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

module.exports = { base, line, setup, runScenarios };
