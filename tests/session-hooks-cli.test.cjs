/**
 * tests/session-hooks-cli.test.cjs
 *
 * `acm hook install|uninstall`: 템플릿 없이 세션 훅만 설치·제거하고 소유권을 기록한다.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ROOT_DIR } = require('./helpers/test-env.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { installSessionHooks } = require('../scripts/acm/session-adapters.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-hooks-cli-'));
const CLAUDE = '.claude/settings.local.json';
const CODEX = '.codex/hooks.json';
const LOCAL = '.agents/acm/local/session-hooks.json';
const META = '.agents/acm/meta.json';
const cli = path.join(ROOT_DIR, 'bin/agent-context-memory.js');
// 에이전트 안에서 실행해도 제품 감지 결과가 달라지지 않도록 환경변수를 비운다.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CODEX|GEMINI|CURSOR|AI_AGENT|ANTIGRAVITY|ACM_)/i.test(k)));
// 사용자의 실제 Codex 설정을 읽지 않는다.
const codexConfig = path.join(tmp, 'codex-home', 'config.toml');
env.CODEX_HOME = path.dirname(codexConfig);

let count = 0;
function project({ self = true, provider = 'sqlite', meta } = {}) {
  const dir = path.join(tmp, 'p' + ++count);
  fs.mkdirSync(dir);
  const at = file => path.join(dir, file);
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), typeof value === 'string' ? value : JSON.stringify(value));
  };
  const text = file => (fs.existsSync(at(file)) ? fs.readFileSync(at(file), 'utf8') : null);
  const json = file => JSON.parse(text(file));
  write('package.json', { name: self ? 'agent-context-memory' : 'host' });
  saveConfig(dir, { storage: { provider }, language: 'en' });
  if (meta) write(META, meta);
  const run = (action, ...args) => {
    const r = spawnSync(process.execPath, [cli, 'hook', action, '--json', ...args], { cwd: dir, env, encoding: 'utf8' });
    assert.ok(r.stdout, r.stderr);
    return { status: r.status, ...JSON.parse(r.stdout) };
  };
  return { dir, write, text, json, run };
}
const events = p => Object.keys(p.json(CLAUDE).hooks).sort();
const all = ['PostToolUse', 'PostToolUseFailure', 'SessionEnd', 'UserPromptSubmit'];

const scenarios = {
  '소스 저장소: 설치, 재설치, 제거, 다시 설치'() {
    const p = project();
    const preview = p.run('install', '--agent=claude,codex', '--dry-run');
    assert.deepEqual([preview.status, preview.changed], [0, [CLAUDE, CODEX]]);
    assert.deepEqual([p.text(CLAUDE), p.text(CODEX), p.text(LOCAL)], [null, null, null]);
    assert.deepEqual(p.run('install', '--agent=claude,codex').changed, [CLAUDE, CODEX]);
    assert.deepEqual(events(p), all);
    assert.deepEqual(Object.keys(p.json(LOCAL)), ['claude-code', 'codex']);
    assert.equal(p.text(META), null, '일반 설치로 보일 meta.json을 만들지 않는다');
    assert.ok(!fs.existsSync(path.join(p.dir, 'AGENTS.md')));
    const again = p.run('install', '--agent=claude,codex');
    assert.deepEqual([again.changed, again.adopted, again.kept], [[], [], []]);
    const before = p.text(CLAUDE);
    assert.deepEqual(p.run('uninstall', '--dry-run').changed, [CLAUDE, CODEX]);
    assert.equal(p.text(CLAUDE), before);
    assert.deepEqual(p.run('uninstall', '--agent=codex').changed, [CODEX]);
    assert.deepEqual(p.run('uninstall').changed, [CLAUDE]);
    assert.deepEqual([p.text(CLAUDE), p.text(CODEX)], [null, null]);
    assert.deepEqual(p.run('uninstall').changed, []);
    // 기록이 남아 있어도 직접 실행한 설치는 다시 만들고, 깨끗하게 제거된다.
    assert.deepEqual(p.run('install', '--agent=claude').changed, [CLAUDE]);
    assert.deepEqual(events(p), all);
    p.run('uninstall');
    assert.equal(p.text(CLAUDE), null);
  },
  '소유권 없는 기존 등록 인수'() {
    const p = project();
    installSessionHooks(p.dir, ['claude-code', 'codex'], {});
    const old = p.json(CLAUDE);
    delete old.hooks.PostToolUseFailure;
    old.hooks.PostToolUse[0].matcher = old.hooks.PostToolUse[0].matcher.replace('|PowerShell|NotebookEdit', '');
    p.write(CLAUDE, old);
    const codex = p.text(CODEX);
    assert.deepEqual(p.run('uninstall', '--agent=claude,codex').kept, [CLAUDE, CODEX], '기록이 없으면 제거하지 않는다');
    const preview = p.run('install', '--agent=claude,codex', '--dry-run');
    assert.deepEqual([preview.changed, preview.adopted, p.text(LOCAL)], [[CLAUDE], [CLAUDE, CODEX], null]);
    const r = p.run('install', '--agent=claude,codex');
    assert.deepEqual([r.changed, r.adopted, r.kept], [[CLAUDE], [CLAUDE, CODEX], []]);
    assert.deepEqual(events(p), all);
    assert.match(p.json(CLAUDE).hooks.PostToolUse[0].matcher, /PowerShell/);
    assert.equal(p.text(CODEX), codex, '소유권만 기록할 때는 파일을 다시 쓰지 않는다');
    p.run('uninstall');
    assert.deepEqual([p.text(CLAUDE), p.text(CODEX)], [null, null]);
  },
  '사용자 설정과 직접 고친 등록 보존'() {
    const p = project();
    const mine = { hooks: [{ type: 'command', command: 'existing' }] };
    const user = { theme: 'custom', hooks: { PostToolUse: [mine] } };
    p.write(CLAUDE, user);
    p.run('install', '--agent=claude');
    p.run('uninstall');
    assert.deepEqual(p.json(CLAUDE), user);
    installSessionHooks(p.dir, ['claude-code'], {});
    fs.rmSync(path.join(p.dir, LOCAL));
    p.run('install', '--agent=claude');
    p.run('uninstall');
    assert.deepEqual(p.json(CLAUDE), user, '인수한 등록을 제거해도 사용자 설정은 남는다');

    p.run('install', '--agent=claude');
    const edited = p.json(CLAUDE);
    edited.hooks.PostToolUse[1].timeout = 5;
    edited.hooks.SessionEnd[0].hooks[0].command = 'D:/tools/acm.cmd hook claude-code';
    delete edited.hooks.UserPromptSubmit;
    p.write(CLAUDE, edited);
    assert.deepEqual(p.run('install', '--agent=claude').changed, [CLAUDE]);
    const now = p.json(CLAUDE).hooks;
    assert.deepEqual([now.PostToolUse, now.SessionEnd], [edited.hooks.PostToolUse, edited.hooks.SessionEnd]);
    assert.equal(now.UserPromptSubmit.length, 1, '지운 등록은 다시 설치한다');
    const removed = p.run('uninstall');
    assert.deepEqual([removed.changed, removed.kept], [[CLAUDE], [CLAUDE]]);
    assert.deepEqual(p.json(CLAUDE), { theme: 'custom',
      hooks: { PostToolUse: edited.hooks.PostToolUse, SessionEnd: edited.hooks.SessionEnd } });
  },
  '일반 프로젝트: meta.json을 함께 쓰고 이후 update가 되살리지 않음'() {
    const p = project({ self: false, meta: { version: '0.8.0', ruleFiles: ['AGENTS.md'] } });
    p.run('install', '--agent=claude');
    const meta = p.json(META);
    assert.deepEqual([meta.version, meta.ruleFiles, Object.keys(meta.sessionHooks)], ['0.8.0', ['AGENTS.md'], ['claude-code']]);
    assert.equal(p.text(LOCAL), null);
    // init/update가 쓰는 호출
    assert.deepEqual(installSessionHooks(p.dir, ['claude-code'], meta.sessionHooks).changed, []);
    p.run('uninstall');
    assert.equal(p.text(CLAUDE), null);
    assert.deepEqual(installSessionHooks(p.dir, ['claude-code'], p.json(META).sessionHooks).changed, []);
    assert.equal(p.text(CLAUDE), null);
  },
  '거부 조건은 아무 파일도 바꾸지 않음'() {
    const fails = (p, reason, ...args) => {
      const r = p.run(...args);
      assert.deepEqual([r.status, r.ok, r.reason], [1, false, reason]);
      assert.deepEqual([p.text(CLAUDE), p.text(CODEX)], [null, null]);
    };
    const p = project();
    fails(p, 'invalid_agent', 'install', '--agent=claude,cursor');
    fails(p, 'invalid_agent', 'install', '--agent=');
    fails(p, 'unknown_option', 'install', '--agnet=claude');
    fails(p, 'no_agent', 'install');
    p.write(LOCAL, '{');
    fails(p, 'ownership_unreadable', 'install', '--agent=claude');
    fails(project({ provider: 'markdown' }), 'sqlite_required', 'install', '--agent=claude');
    fails(project({ self: false }), 'not_installed', 'install', '--agent=claude');
    const none = project();
    fs.rmSync(path.join(none.dir, '.agents'), { recursive: true });
    fails(none, 'no_workspace', 'install', '--agent=claude');
    const broken = project();
    broken.write(CLAUDE, 'invalid');
    const r = broken.run('install', '--agent=claude,codex');
    assert.deepEqual([r.status, r.skipped, r.changed, broken.text(CLAUDE)], [1, [CLAUDE], [CODEX], 'invalid']);
  },
  'Codex 훅 승인 상태를 읽기만 하고 알린다'() {
    const p = project();
    const file = path.join(fs.realpathSync.native(p.dir), '.codex', 'hooks.json');
    const approve = (saved, { events: names = ['post_tool_use', 'session_end', 'user_prompt_submit'], hash = true, quote = JSON.stringify } = {}) =>
      '[features]\nhooks = true\n\n' + names.map(e => '[hooks.state.' + quote(saved + ':' + e + ':0:0') + ']\n' +
        (hash ? 'trusted_hash = "sha256:0"\n' : 'enabled = true\n')).join('\n') + '\n[projects."x"]\ntrusted_hash = "x"\n';
    const state = config => {
      fs.rmSync(env.CODEX_HOME, { recursive: true, force: true });
      if (config !== undefined) {
        fs.mkdirSync(env.CODEX_HOME);
        fs.writeFileSync(codexConfig, config);
      }
      const { codexApproval } = manageApproval();
      if (config !== undefined) assert.equal(fs.readFileSync(codexConfig, 'utf8'), config, 'Codex 설정은 바꾸지 않는다');
      return codexApproval;
    };
    const root = path.dirname(path.dirname(file));
    const manageApproval = () => {
      const r = spawnSync(process.execPath, [cli, 'hook', 'install', '--agent=codex', '--json'], { cwd: root, env, encoding: 'utf8' });
      return JSON.parse(r.stdout);
    };
    assert.equal(state().status, 'missing', '설정 파일이 없어도 설치는 된다');
    assert.deepEqual(state(approve(file)), { status: 'approved', path: file });
    assert.equal(state(approve(file, { quote: s => "'" + s + "'" })).status, 'approved');
    assert.equal(state(approve(file).replace(/\n/g, '\r\n')).status, 'approved');
    for (const config of ['', '[[[broken\n"', '[hooks.state."\\q:post_tool_use:0:0"]\ntrusted_hash = "x"\n', approve(file, { hash: false }),
      approve(file, { events: ['post_tool_use'] }), approve(path.join(root, 'other', 'hooks.json'))]) {
      assert.equal(state(config).status, 'missing', config);
    }
    if (process.platform === 'win32') {
      const other = file.replace(/^[A-Z]/i, c => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
      assert.deepEqual(state(approve(other)), { status: 'path_mismatch', path: file, approvedPath: other });
    }
    // 사람용 출력
    const out = (...args) => spawnSync(process.execPath, [cli, 'hook', ...args], { cwd: root, env, encoding: 'utf8' }).stdout;
    state(approve(file));
    assert.match(out('install', '--agent=codex', '--lang=ko'), /\[Codex 훅 승인됨\]/);
    assert.doesNotMatch(out('install', '--agent=codex', '--dry-run', '--lang=en'), /\[Codex hooks/);
    assert.doesNotMatch(out('install', '--agent=claude', '--lang=en'), /\[Codex hooks/);
    out('uninstall', '--agent=codex');
    assert.match(out('install', '--agent=codex', '--lang=en'), /\[Codex hooks need approval again\].*\/hooks/, '새로 쓴 훅은 다시 승인해야 한다');
    fs.rmSync(codexConfig);
    assert.match(out('install', '--agent=codex', '--lang=en'), /\[Codex hooks need approval\].*\/hooks/);
  },
  'init과 update 결과에도 Codex 승인 안내를 표시한다'() {
    fs.rmSync(env.CODEX_HOME, { recursive: true, force: true });
    const host = (name, ...agent) => {
      const dir = path.join(tmp, name);
      fs.mkdirSync(dir);
      return (action) => {
        const r = spawnSync(process.execPath, [cli, action, '--non-interactive', '--lang=en', ...(action === 'init' ? ['--no-restore-backup', ...agent] : [])],
          { cwd: dir, env: { ...env, ACM_HOME: path.join(tmp, 'acm-home') }, encoding: 'utf8' });
        assert.equal(r.status, 0, r.stdout + r.stderr);
        return r.stdout;
      };
    };
    const codex = host('host-codex', '--agent=codex');
    assert.match(codex('init'), /\[Codex hooks need approval\].*\/hooks/);
    assert.match(codex('update'), /\[Codex hooks need approval\].*\/hooks/);
    assert.doesNotMatch(host('host-claude', '--agent=claude')('init'), /\[Codex hooks/);
    assert.ok(!fs.existsSync(env.CODEX_HOME), 'Codex 설정을 만들지 않는다');
  },
  '제품 감지, 사람용 출력, 기존 이벤트 명령'() {
    const p = project();
    fs.mkdirSync(path.join(p.dir, '.codex'));
    const out = (...args) => spawnSync(process.execPath, [cli, 'hook', ...args], { cwd: p.dir, env, encoding: 'utf8', input: '{}' });
    const ko = out('install', '--lang=ko');
    assert.equal(ko.status, 0, ko.stderr);
    assert.match(ko.stdout, /\[훅 설치\] \.codex\/hooks\.json/);
    assert.equal(p.text(CLAUDE), null);
    assert.match(out('install', '--lang', 'en').stdout, /\[No changes\] Agents: Codex/);
    assert.match(out('uninstall', '--dry-run').stdout, /\[Preview\] Hooks would be removed/);
    assert.equal(out('codex').stdout.trim(), '{}');
    for (const action of ['init', 'update', 'uninstall']) {
      const r = spawnSync(process.execPath, [cli, action, '--non-interactive', '--lang=en'], { cwd: p.dir, env, encoding: 'utf8' });
      assert.equal(r.status, 1);
      assert.match(r.stderr + r.stdout, action === 'uninstall' ? /acm hook uninstall/ : /acm hook install/);
    }
  },
};

try {
  for (const [name, run] of Object.entries(scenarios)) {
    run();
    console.log('[PASS] ' + name);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}
