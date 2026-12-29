const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ROOT_DIR, runCliSpawn } = require('./helpers/test-env.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { saveConfig, realDir } = require('../scripts/acm/storage/config.cjs');
const { selectedProducts, detectSessionProducts, installSessionHooks, removeSessionHooks } = require('../scripts/acm/session-adapters.cjs');
const { report } = require('../scripts/acm/session-hook.cjs');
const { launchRequest, parseLaunch } = require('../scripts/acm/session-launch.cjs');
const { describeSessions, normalizeSessionEvent } = require('../scripts/acm/session-adapters.cjs');
const { getViewerItemDetail, listViewerItems, buildViewerSnapshot, searchViewerItems } = require('../scripts/acm/viewer/read-model.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-session-'));
const root = path.join(tmp, 'project');
const homeDir = path.join(tmp, 'home');
let store;
try {
  const installed = path.join(tmp, 'installed');
  fs.mkdirSync(installed);
  const init = runCliSpawn(['init', '--agent=codex', '--non-interactive', '--no-restore-backup'], installed);
  assert.equal(init.status, 0, init.stderr);
  const hooks = JSON.parse(fs.readFileSync(path.join(installed, '.codex/hooks.json'))).hooks;
  assert.match(hooks.PostToolUse[0].hooks[0].command, /hook codex$/);
  assert.ok(hooks.SessionEnd);
  assert.ok(hooks.UserPromptSubmit);
  assert.ok(!fs.existsSync(path.join(installed, '.gemini/settings.json')));
  const { syncIdePlugins } = require('../scripts/acm/ide-plugin-sync.cjs');
  const sync = dryRun => syncIdePlugins({ rootDir: installed, homeDir, ide: 'vscode', scope: 'project', dryRun });
  const chatFile = path.join(installed, '.github/hooks/acm.json');
  assert.ok(sync(true).sessionHooks.changed.includes('.github/hooks/acm.json'));
  assert.ok(!fs.existsSync(chatFile));
  sync(false);
  assert.ok(fs.existsSync(chatFile));
  assert.deepEqual(sync(false).sessionHooks.changed, []);
  const gemini = path.join(installed, '.gemini/settings.json');
  fs.mkdirSync(path.dirname(gemini), { recursive: true });
  const userGroup = { hooks: [{ type: 'command', command: 'acm hook gemini-cli' }] };
  const userSettings = { theme: 'custom', hooks: { BeforeAgent: [userGroup], SessionEnd: [] } };
  fs.writeFileSync(gemini, JSON.stringify(userSettings));
  const update = () => {
    const res = runCliSpawn(['update', '--non-interactive'], installed);
    assert.equal(res.status, 0, res.stderr || res.stdout);
  };
  update();
  const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(readJson(gemini).hooks.AfterTool.length, 1);
  const codexFile = path.join(installed, '.codex/hooks.json');
  const edited = readJson(codexFile);
  edited.hooks.PostToolUse[0].hooks[0].command = 'custom';
  fs.writeFileSync(codexFile, JSON.stringify(edited));
  const transcript = path.join(installed, '.codex/user.jsonl');
  fs.writeFileSync(transcript, '사용자 기록');
  update();
  assert.deepEqual(readJson(codexFile), edited);
  assert.equal(readJson(gemini).hooks.AfterTool.length, 1);
  for (const dry of [true, false]) {
    const res = runCliSpawn(['uninstall', '--force', '--no-backup', ...(dry ? ['--dry-run'] : [])], installed);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.equal(fs.existsSync(chatFile), dry);
    if (dry) assert.deepEqual(readJson(codexFile), edited);
  }
  assert.deepEqual(readJson(gemini), userSettings);
  assert.deepEqual(readJson(codexFile), { hooks: { PostToolUse: edited.hooks.PostToolUse } });
  assert.equal(fs.readFileSync(transcript, 'utf8'), '사용자 기록');
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(homeDir, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '');
  const opts = { agentDetection: 'auto', homeDir, env: {} };
  assert.deepEqual(selectedProducts(root, opts), []);
  assert.ok(detectSessionProducts(root, opts).host.has('codex'));
  assert.deepEqual(selectedProducts(root, { ...opts, env: { CODEX_THREAD_ID: 'x' } }), ['codex']);
  assert.deepEqual(selectedProducts(root, { ...opts, agent: 'cursor' }), []);
  fs.mkdirSync(path.join(root, '.claude'));
  const settings = path.join(root, '.claude/settings.local.json');
  const original = { hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: 'existing' }] }] } };
  fs.writeFileSync(settings, JSON.stringify(original));
  assert.deepEqual(selectedProducts(root, opts), ['claude-code']);
  const products = selectedProducts(root, { agent: 'claude,codex,gemini' });
  assert.equal(installSessionHooks(root, products).changed.length, 3);
  assert.deepEqual(installSessionHooks(root, products).changed, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings)).hooks.PostToolUse[0], original.hooks.PostToolUse[0]);
  fs.writeFileSync(settings, 'invalid');
  assert.equal(installSessionHooks(root, products).skipped.length, 1);
  assert.equal(fs.readFileSync(settings, 'utf8'), 'invalid');
  // matcher가 바뀌면 소유권에 기록된 등록만 갱신하고 제거한다.
  {
    const dir = path.join(tmp, 'matcher');
    const file = path.join(dir, '.claude/settings.local.json');
    const tools = 'Read|Write|Edit|MultiEdit|read_file|write_file|replace|delete_file|apply_patch|.*acm_task_upsert)$';
    const current = '^(Bash|PowerShell|NotebookEdit|' + tools;
    const matchers = () => readJson(file).hooks.PostToolUse.map(g => g.matcher);
    const user = { theme: 'custom', hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'existing' }] }] } };
    // 이전 버전이 남긴 설정과 소유권. files가 없는 기록은 파일 도구를 포함하기 전의 설치다.
    const setup = (matcher, files, change = () => {}) => {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(user));
      const ownership = {};
      installSessionHooks(dir, ['claude-code'], ownership);
      assert.deepEqual(matchers(), ['Bash', current]);
      const { matcher: recorded, ...entry } = ownership['claude-code'].events.PostToolUse;
      assert.equal(recorded, current);
      ownership['claude-code'].events.PostToolUse = { ...entry, ...(files && { files }) };
      const config = readJson(file);
      config.hooks.PostToolUse[1].matcher = matcher;
      change(config.hooks.PostToolUse);
      fs.writeFileSync(file, JSON.stringify(config));
      return ownership;
    };
    for (const [matcher, files] of [['^(Bash|' + tools, true], ['^(Bash|.*acm_task_upsert)$', false]]) {
      const ownership = setup(matcher, files);
      const before = [fs.readFileSync(file, 'utf8'), JSON.stringify(ownership)];
      assert.equal(installSessionHooks(dir, ['claude-code'], ownership, { dryRun: true }).changed.length, 1);
      assert.equal(removeSessionHooks(dir, ownership, true).changed.length, 1);
      assert.deepEqual([fs.readFileSync(file, 'utf8'), JSON.stringify(ownership)], before, 'dryRun은 설정과 소유권을 바꾸지 않는다');
      assert.equal(installSessionHooks(dir, ['claude-code'], ownership).changed.length, 1);
      assert.deepEqual(matchers(), ['Bash', current]);
      assert.deepEqual(installSessionHooks(dir, ['claude-code'], ownership).changed, []);
      removeSessionHooks(dir, ownership);
      assert.deepEqual(readJson(file), user, '갱신 후 제거');
      removeSessionHooks(dir, setup(matcher, files));
      assert.deepEqual(readJson(file), user, '갱신 없이 제거');
    }
    const old = '^(Bash|' + tools;
    for (const change of [groups => { groups[1].matcher = 'Bash|Custom'; }, groups => { groups[1].timeout = 5; },
      groups => { groups.push(structuredClone(groups[1])); }]) {
      const ownership = setup(old, true, change);
      const edited = readJson(file).hooks.PostToolUse;
      assert.deepEqual(installSessionHooks(dir, ['claude-code'], ownership).changed, []);
      removeSessionHooks(dir, ownership);
      assert.deepEqual(readJson(file).hooks.PostToolUse, edited, '사용자가 고친 등록과 중복 등록은 건드리지 않는다');
    }
    setup(old, true);
    installSessionHooks(dir, ['claude-code'], {});
    assert.deepEqual(matchers(), ['Bash', old], '소유권 없는 등록은 갱신하지 않는다');

    // 실패 이벤트가 없던 설치에는 셸 전용 등록을 추가하고, 소유권에 기록된 등록만 제거한다.
    const failure = () => readJson(file).hooks.PostToolUseFailure;
    const added = [{ hooks: [{ type: 'command', command: 'acm hook claude-code' }], matcher: '^(Bash|PowerShell)$' }];
    const upgrade = (change = () => {}, userFailure) => {
      const ownership = setup(current, false);
      ownership['claude-code'].events.PostToolUse.matcher = current;
      delete ownership['claude-code'].events.PostToolUseFailure;
      const config = readJson(file);
      assert.deepEqual(config.hooks.PostToolUseFailure, added);
      delete config.hooks.PostToolUseFailure;
      if (userFailure) config.hooks.PostToolUseFailure = userFailure;
      change(config.hooks);
      fs.writeFileSync(file, JSON.stringify(config));
      return ownership;
    };
    {
      const ownership = upgrade();
      const before = [fs.readFileSync(file, 'utf8'), JSON.stringify(ownership)];
      assert.equal(installSessionHooks(dir, ['claude-code'], ownership, { dryRun: true }).changed.length, 1);
      assert.deepEqual([fs.readFileSync(file, 'utf8'), JSON.stringify(ownership)], before);
      assert.equal(installSessionHooks(dir, ['claude-code'], ownership).changed.length, 1);
      assert.deepEqual(failure(), added);
      assert.deepEqual(matchers(), ['Bash', current]);
      assert.deepEqual(installSessionHooks(dir, ['claude-code'], ownership).changed, []);
      removeSessionHooks(dir, ownership);
      assert.deepEqual(readJson(file), user, '실패 이벤트 추가 후 제거');
    }
    {
      const mine = [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'existing' }] }];
      const ownership = upgrade(() => {}, mine);
      installSessionHooks(dir, ['claude-code'], ownership);
      assert.deepEqual(failure(), [...mine, ...added], '사용자의 실패 이벤트 등록 뒤에 추가한다');
      removeSessionHooks(dir, ownership);
      assert.deepEqual(failure(), mine);
    }
    {
      // 추가된 등록을 사용자가 고치면 갱신도 제거도 하지 않고, 지우면 되살리지 않는다.
      const ownership = upgrade();
      installSessionHooks(dir, ['claude-code'], ownership);
      const config = readJson(file);
      config.hooks.PostToolUseFailure[0].timeout = 5;
      fs.writeFileSync(file, JSON.stringify(config));
      assert.deepEqual(installSessionHooks(dir, ['claude-code'], ownership).changed, []);
      const kept = structuredClone(ownership);
      removeSessionHooks(dir, kept);
      assert.deepEqual(failure(), config.hooks.PostToolUseFailure);
      delete config.hooks.PostToolUseFailure;
      fs.writeFileSync(file, JSON.stringify(config));
      assert.deepEqual(installSessionHooks(dir, ['claude-code'], ownership).changed, []);
    }
    {
      const edited = upgrade(hooks => { hooks.PostToolUse[1].timeout = 5; });
      installSessionHooks(dir, ['claude-code'], edited);
      assert.deepEqual(failure(), added);
      assert.equal(readJson(file).hooks.PostToolUse[1].timeout, 5);
      const removed = upgrade(hooks => { hooks.PostToolUse.pop(); });
      assert.deepEqual(installSessionHooks(dir, ['claude-code'], removed).changed, []);
      assert.equal(failure(), undefined, '도구 실행 등록을 지운 설치에는 실패 이벤트를 추가하지 않는다');
    }
    // 다른 제품의 matcher는 그대로이므로 이전 소유권의 등록을 다시 쓰지 않는다.
    const others = {};
    installSessionHooks(dir, ['codex', 'gemini-cli'], others);
    assert.equal(readJson(path.join(dir, '.codex/hooks.json')).hooks.PostToolUse[0].matcher, old);
    assert.equal(readJson(path.join(dir, '.gemini/settings.json')).hooks.AfterTool[0].matcher, old.replace('Bash', 'run_shell_command'));
    for (const [name, event] of [['codex', 'PostToolUse'], ['gemini-cli', 'AfterTool']]) {
      const { created, npx } = others[name].events[event];
      others[name].events[event] = { created, npx, files: true };
    }
    assert.deepEqual(installSessionHooks(dir, ['codex', 'gemini-cli'], others).changed, []);
    removeSessionHooks(dir, others);
    assert.ok(!fs.existsSync(path.join(dir, '.codex/hooks.json')));
    assert.ok(!fs.existsSync(path.join(dir, '.gemini/settings.json')));
  }

  saveConfig(root, { storage: { provider: 'sqlite' } });
  store = createMemoryStore(root, { skipWorkspaceRegistry: true, skipMirror: true, skipProjection: true });
  const first = store.upsertTask({ title: '첫 작업', status: 'in_progress' });
  const second = store.upsertTask({ title: '두 번째 작업', status: 'in_progress' });
  const pending = store.upsertTask({ title: '대기 작업' });
  const activity = { instance: 'client-a', label: '테스트 클라이언트' };
  store.signalActivity(activity, first.uid);
  store.signalActivity({ instance: 'client-b', label: '다른 클라이언트' }, second.uid);
  assert.equal(store.listActivity([first.uid, second.uid]).size, 2);
  store.signalActivity(activity, second.uid);
  assert.equal(store.listActivity([first.uid]).size, 0);
  store.clearActivity('client-b');
  store.db.exec('UPDATE mcp_activity SET expires_at=0');
  store.signalActivity(activity);
  assert.equal(store.listActivity([second.uid]).size, 0);
  assert.ok(!JSON.stringify(store.exportSnapshot()).includes('client-a'));
  // 기존 스키마에서 재개방할 때 기존 태스크가 유지되어야 한다.
  store.db.exec('DROP TABLE task_sessions; DROP TABLE sessions;');
  store.close();
  store.open();
  assert.equal(store.getTask(first.code).uid, first.uid);
  const cli = { session_id: 'same-id', cwd: root, hook_event_name: 'PostToolUse', tool_name: 'Bash',
    tool_input: { command: 'acm task update ' + first.code + ' --status=in_progress' },
    tool_response: { stdout: 'private-text' }, transcript_path: path.join(root, 'private.jsonl') };
  const run = input => spawnSync(process.execPath, [path.join(ROOT_DIR, 'bin/agent-context-memory.js'), 'hook', 'codex'],
    { cwd: root, input: JSON.stringify(input), encoding: 'utf8' });
  const start = cli.tool_input.command;
  const compound = start + '; rg -n settings';
  const success = '[태스크 갱신] ' + first.code + ': 첫 작업 [진행 중]\n검색 결과';
  const event = (command, tool_response = success) => ({ ...cli, tool_input: { command }, tool_response });
  for (const input of [
    event(compound, '검색 결과'), event(compound, success.replace(first.code, second.code)),
    event(compound, { exit_code: 1, stdout: success }), event(compound, success.replace('진행 중', '완료')),
    event('echo "' + compound + '"'), event('false && ' + start), event(start + ' & echo text'),
    event(start + '; acm task update ' + second.code + ' --status=in_progress'),
  ]) assert.ok(!normalizeSessionEvent('codex', input)?.taskId);
  assert.equal(normalizeSessionEvent('claude-code', event(compound)).taskId, first.code);
  assert.equal(normalizeSessionEvent('codex', event(start + ' | echo text')).taskId, first.code);
  assert.equal(normalizeSessionEvent('codex', event(start + '\r\ngit status')).taskId, first.code);
  assert.equal(normalizeSessionEvent('codex', event(start + ' && git status', {
    stdout: '[Task Updated] ' + first.code + ': Task [In Progress]\r\n',
  })).taskId, first.code);
  assert.equal(run(event(compound)).stdout.trim(), '{}');
  const card = listViewerItems(root, { tab: 'tasks' }).items.find(i => i.uid === first.uid);
  assert.equal(card.sessionSummary.label, 'Codex');
  assert.equal(run(cli).stdout.trim(), '{}');
  assert.equal(store.listTaskSessions(first.code).length, 1);
  const tool = (tool_name, file_path, agent = 'codex') => assert.ok(report(agent,
    { ...cli, tool_name, tool_input: { file_path } }, root));
  const history = () => getViewerItemDetail(root, { kind: 'task', idOrCode: first.code }).fileHistory;
  const output = path.join(root, 'result.pdf');
  fs.writeFileSync(output, 'private body');
  fs.writeFileSync(path.join(root, '.env'), 'private secret');
  tool('Write', output);
  assert.equal(history()[0].artifact, 'output');
  assert.equal(history()[0].confidence, 'confirmed');
  tool('Read', output);
  tool('Read', output);
  assert.deepEqual(history().map(f => f.action), ['reference', 'create']);
  fs.unlinkSync(output);
  tool('delete_file', output);
  assert.equal(history()[0].action, 'delete');
  assert.ok(!JSON.stringify(history()).includes('private body'));
  store.signalActivity(activity, first.uid);
  assert.equal(store.listActivity([first.uid]).size, 0);
  assert.ok(report('codex', cli, root));
  assert.equal(store.listTaskSessions(first.code).length, 1);
  // 실패한 셸은 변경만 관찰하고 태스크를 연결하지 않는다.
  const failedLink = { ...cli, tool_input: { command: start.replace(first.code, second.code) }, tool_response: { exit_code: 1 } };
  assert.ok(report('codex', failedLink, root));
  assert.equal(report('codex', { ...failedLink, session_id: 'never-linked' }, root), false);
  assert.deepEqual(store.listTaskSessions(second.code), []);
  assert.equal(report('codex', { ...cli, cwd: homeDir }, root), false);
  const mcp = id => ({ ...cli, tool_name: 'mcp__acm__acm_task_upsert', tool_input: { idOrCode: id, status: 'in_progress' } });
  assert.equal(report('codex', mcp(pending.code), root), false);
  assert.ok(report('codex', mcp(second.code), root));
  assert.ok(store.listTaskSessions(first.uid)[0].endedAt);
  assert.ok(report('codex', cli, root));
  assert.ok(report('claude-code', mcp(first.code), root));
  fs.writeFileSync(output, 'shared');
  tool('Write', output);
  tool('Write', output, 'claude-code');
  assert.ok(history().slice(0, 2).every(f => f.overlap && f.confidence === 'unknown'));
  assert.ok(report('gemini-cli', { ...cli, hook_event_name: 'AfterTool', tool_name: 'run_shell_command' }, root));
  assert.equal(store.listTaskSessions(first.uid).length, 4);
  store.upsertTask({ code: first.code, status: 'paused' });
  assert.ok(store.listTaskSessions(first.uid).every(s => s.endedAt));
  store.upsertTask({ code: first.code, status: 'in_progress' });
  assert.ok(report('codex', cli, root));
  const end = { session_id: cli.session_id, hook_event_name: 'SessionEnd' };
  assert.ok(report('codex', end, root));
  assert.equal(report('codex', end, root), false);
  assert.ok(store.listTaskSessions(first.uid).filter(s => s.agent === 'codex').every(s => s.endedAt));
  const { checkpoint } = require('../scripts/acm/storage/checkpoints.cjs');
  const read = () => checkpoint(store, first.code, { limit: 8 });
  const save = (expectedVersion, data) => checkpoint(store, first.code, { patch: { expectedVersion, ...data } });
  const viaCli = (patch) => {
    const res = runCliSpawn(['task', 'checkpoint', first.code, '--json', ...(patch ? ['--stdin'] : [])],
      root, { input: patch ? JSON.stringify(patch) : undefined });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    return JSON.parse(res.stdout);
  };
  assert.equal(viaCli().version, 0);
  const draft = { requirements: '승인된 요구', decisions: '결정', failures: '실패', verification: '검증',
    next: '후속 작업', files: ['a.txt', 'a.txt'], agent: 'codex', sessionId: cli.session_id,
    excerpt: '선택 발췌\npassword=private-text' };
  fs.writeFileSync(cli.transcript_path, '복제 금지');
  const saved = viaCli({ expectedVersion: 0, ...draft });
  assert.equal(saved.saved, true);
  assert.equal(saved.checkpoints[0].sessionId, cli.session_id);
  assert.deepEqual(saved.checkpoints[0].files, ['a.txt']);
  assert.doesNotMatch(JSON.stringify(saved), /private-text|복제 금지/);
  assert.equal(save(1, draft).saved, false);
  assert.throws(() => save(1, { next: '한'.repeat(700) }), /2048/);
  assert.throws(() => save(1, { excerpt: 'x'.repeat(1025) }), /1024/);
  assert.throws(() => save(1, { files: ['../keys'] }), /경로/);
  assert.throws(() => save(1, { sessionId: 'other', agent: 'codex' }), /세션/);
  assert.equal(checkpoint(store, second.code).version, 0);
  assert.throws(() => checkpoint(store, second.code, { patch: { expectedVersion: 0 } }), /요약/);
  fs.unlinkSync(cli.transcript_path);
  store.close();
  store.open();
  assert.equal(viaCli().checkpoints[0].next, draft.next);
  const { handoff } = require('../scripts/acm/storage/handoff.cjs');
  const manual = runCliSpawn(['task', 'handoff', first.code, '--json'], root);
  assert.equal(manual.status, 0, manual.stderr);
  const packet = JSON.parse(manual.stdout);
  assert.match(packet.prompt, /승인된 요구/);
  assert.doesNotMatch(packet.prompt, /private-text|복제 금지|private.jsonl|same-id/);
  assert.ok(packet.warnings.includes('file_missing'));
  assert.throws(() => handoff(store, second.code), /체크포인트/);
  const staleVersion = read().version;
  viaCli({ expectedVersion: staleVersion, mode: 'light', completed: '구현 완료', excerpt: '저장 금지' });
  assert.throws(() => save(staleVersion, { completed: '덮어쓰기' }), /expectedVersion/);
  assert.doesNotMatch(JSON.stringify(read()), /선택 발췌|저장 금지/);
  for (let i = 2; i < 13; i++) save(i, { remaining: String(i) });
  assert.equal(read().checkpoints.length, 8);
  assert.equal(read().checkpoints[0].completed, '구현 완료');
  assert.equal(read().checkpoints[0].remaining, '12');
  assert.equal(read().checkpoints[0].mode, 'light');
  // 트랜잭션 중 프로세스가 종료돼도 이전에 커밋된 버전은 남아야 한다.
  const crash = spawnSync(process.execPath, ['-e', [
    "const store = require(process.argv[1]).createMemoryStore(process.cwd(), {skipProjection:true});",
    "store._runInTx(() => {",
    "  require(process.argv[2]).checkpoint(store, process.argv[3], {patch:{expectedVersion:13,next:'미완료'}});",
    "  process.exit(37);",
    "});",
  ].join('\n'), require.resolve('../scripts/acm/storage/memory-store.cjs'),
    require.resolve('../scripts/acm/storage/checkpoints.cjs'), first.code], { cwd: root, encoding: 'utf8' });
  assert.equal(crash.status, 37, crash.stderr);
  assert.equal(viaCli().version, 13);
  const competing = spawnSync(process.execPath, ['-e', [
    "const codes = [];",
    "for (const next of ['A','B']) {",
    "  const child = require('node:child_process').spawn(process.execPath,",
    "    [process.argv[1],'task','checkpoint',process.argv[2],'--stdin','--json']);",
    "  let out = ''; child.stdout.on('data', chunk => out += chunk); child.stderr.on('data', chunk => out += chunk);",
    "  child.stdin.end(JSON.stringify({expectedVersion:13,next}));",
    "  child.on('close',code => {",
    "    codes.push(code); if (code && !out.includes('expectedVersion')) throw Error(out);",
    "    if (codes.length === 2) console.log(codes.sort().join(','));",
    "  });",
    "}",
  ].join('\n'), path.join(ROOT_DIR, 'bin/agent-context-memory.js'), first.code], { cwd: root, encoding: 'utf8' });
  assert.equal(competing.stdout.trim(), '0,1', competing.stderr);
  assert.equal(read().version, 14);
  assert.ok(['A', 'B'].includes(read().checkpoints[0].next));
  const snapshot = store.exportSnapshot();
  assert.doesNotMatch(JSON.stringify(snapshot), /승인된 요구/);
  const detail = getViewerItemDetail(root, { kind: 'task', idOrCode: first.code });
  assert.equal(detail.sessions.length, 3);
  assert.equal(detail.sessions.find(s => s.agent === 'codex').intervals.length, 3);
  assert.ok(detail.sessions.every(s => s.missingTranscript));
  assert.doesNotMatch(JSON.stringify(detail.sessions), /private\.jsonl|cwd|transcriptPath/);
  assert.deepEqual(detail.sessions.map(s => s.command).sort(),
    ['claude --resume same-id', 'codex resume same-id', 'gemini --resume same-id']);
  const rows = store.listTaskSessions(first.code);
  assert.ok(describeSessions(rows, () => true).every(s => s.available));
  assert.ok(describeSessions(rows, () => false).every(s => !s.available));
  assert.equal(describeSessions([{ agent: 'codex', sessionId: '--help' }], () => true)[0].command, '');
  const listed = listViewerItems(root, { tab: 'tasks' }).items.find(i => i.uid === first.uid);
  assert.equal(listed.sessionSummary.count, 3);
  const hit = searchViewerItems(root, { kind: 'task', query: first.code }).items.find(i => i.uid === first.uid);
  assert.equal(hit.sessionSummary.count, 3);
  assert.doesNotMatch(JSON.stringify(listed), /same-id|private\.jsonl/);
  assert.doesNotMatch(JSON.stringify(buildViewerSnapshot(root)), /same-id|private\.jsonl|sessionSummary/);
  assert.doesNotMatch(JSON.stringify(snapshot), /same-id|private-text|private\.jsonl/);
  store.importSnapshot(snapshot, 'replace');
  assert.equal(read().version, 14);
  assert.equal(store.listTaskSessions(first.uid).length, 5);
  store.importSnapshot({ ...snapshot, tasks: [second] }, 'replace');
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM session_checkpoints').get().n, 0);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 1);
  store.importSnapshot({ ...snapshot, workspaceId: 'another' }, 'replace');
  assert.deepEqual(store.listTaskSessions(second.code), []);
  const task = store.upsertTask({ title: '제출 전 대기' });
  const other = store.upsertTask({ title: '연결 충돌' });
  const issue = (agent = 'codex', taskUid = task.uid) => launchRequest({ agent, taskUid, rootDir: root });
  const submit = (ticket, session_id = 'fresh') => ({
    session_id, cwd: root, hook_event_name: 'UserPromptSubmit', prompt: '실행\n' + ticket.token,
  });
  const ticket = issue();
  assert.equal(ticket.hash, parseLaunch(ticket.token).hash);
  assert.equal(parseLaunch(ticket.token + ' ' + ticket.token), null);
  assert.equal(parseLaunch('형식 [acm-launch:TSK-X:nonce]\n' + ticket.token).hash, ticket.hash);
  assert.equal(parseLaunch('일반 프롬프트'), null);
  assert.equal(parseLaunch(ticket.token.slice(0, -2) + ']'), null);
  assert.equal(report('codex', submit(ticket), installed), false);
  assert.equal(report('claude-code', submit(ticket), root), false);
  assert.equal(report('codex', submit({ token: ticket.token.replace(task.code, other.code) }), root), false);
  assert.equal(JSON.stringify(store.exportSnapshot()).includes(ticket.hash), false);
  assert.equal(JSON.stringify(store.db.prepare('SELECT * FROM session_launches').all()).includes(ticket.token.split(':')[2].slice(0,-1)), false);
  assert.ok(report('codex', submit(ticket), root));
  assert.equal(store.getTask(task.uid).status, 'todo');
  store.upsertTask({ code: task.code, title: '제출 후 대기' });
  assert.equal(store.listTaskSessions(task.uid)[0].endedAt, null);
  assert.equal(report('codex', submit(ticket, 'replay'), root), false);
  assert.equal(report('codex', submit(issue('codex', other.uid)), root), false);
  assert.ok(report('codex', submit(issue()), root));
  store.upsertTask({ code: task.code, status: 'in_progress' });
  assert.ok(report('codex', { ...mcp(task.code), session_id: 'fresh' }, root));
  assert.equal(store.listTaskSessions(task.uid).length, 1);
  const expired = issue();
  store.db.prepare('UPDATE session_launches SET expires_at=0 WHERE hash=?').run(expired.hash);
  assert.equal(report('codex', submit(expired), root), false);
  const revoked = issue();
  assert.ok(launchRequest({ rootDir: root, revoke: revoked.hash }));
  assert.equal(report('codex', submit(revoked), root), false);
  assert.ok(report('claude-code', submit(issue('claude-code')), root));
  assert.ok(report('gemini-cli', { ...submit(issue('gemini-cli')), hook_event_name: 'BeforeAgent' }, root));
  assert.ok(report('vscode-chat', submit(issue('vscode-chat')), root));
  assert.ok(report('vscode-chat', { sessionId: 'copilot', cwd: root, prompt: issue('vscode-chat').token }, root));
  assert.deepEqual(installSessionHooks(root, ['vscode-chat']).changed, ['.github/hooks/acm.json']);
  assert.deepEqual(installSessionHooks(root, ['vscode-chat']).changed, []);
  const retry = issue();
  store.db.exec("CREATE TRIGGER fail_launch BEFORE DELETE ON session_launches BEGIN SELECT RAISE(ABORT,'rollback'); END;");
  assert.throws(() => report('codex', submit(retry, 'retry'), root), /rollback/);
  assert.ok(!store.listTaskSessions(task.uid).some(s => s.sessionId === 'retry'));
  store.db.exec('DROP TRIGGER fail_launch');
  assert.ok(report('codex', submit(retry, 'retry'), root));
  // 두 개의 실제 hook 프로세스에 같은 토큰을 동시에 제출한다.
  const race = spawnSync(process.execPath, ['-e', [
    "const payload=JSON.parse(require('fs').readFileSync(0,'utf8'));",
    "for(const session_id of ['race1','race2']){",
    "const child=require('child_process').spawn(process.execPath,[process.argv[1],'hook','codex']);",
    "child.stdin.end(JSON.stringify({...payload,session_id}));",
    "child.on('exit',code=>{if(code)process.exitCode=1});}",
  ].join(''), path.join(ROOT_DIR, 'bin/agent-context-memory.js')], { cwd: root, input: JSON.stringify(submit(issue())) });
  assert.equal(race.status, 0);
  assert.equal(store.listTaskSessions(task.uid).filter(s => s.sessionId.startsWith('race')).length, 1);
  // 경로의 대소문자 표기가 달라도 같은 폴더면 연결하고(TSK-AN99Z0), 다른 프로젝트는 계속 거부한다.
  {
    const launches = () => store.db.prepare('SELECT COUNT(*) AS n FROM session_launches').get().n;
    const pending = launches();
    const linked = id => store.listTaskSessions(task.uid).some(s => s.sessionId === id);
    const launchFrom = (issued, cwd, dir, id) => report('codex',
      { ...submit(launchRequest({ agent: 'codex', taskUid: task.uid, rootDir: issued }), id), cwd }, dir);
    const switchFrom = (cwd, rootDir, dir, id) => report('codex',
      { ...mcp(task.code), session_id: id, cwd, tool_input: { ...mcp(task.code).tool_input, rootDir } }, dir);
    const spellings = process.platform === 'win32'
      ? [root[0].toUpperCase() + root.slice(1), root[0].toLowerCase() + root.slice(1), path.join(tmp, 'PROJECT')]
      : [root];
    let n = 0;
    for (const a of spellings) for (const b of spellings) {
      const label = a + ' / ' + b;
      const ids = [1, 2, 3].map(() => 'spelling-' + ++n);
      assert.ok(launchFrom(a, b, b, ids[0]), '토큰: ' + label);
      assert.ok(launchFrom(a, b, a, ids[1]), '훅 cwd: ' + label);
      assert.ok(switchFrom(a, b, a, ids[2]), 'MCP rootDir: ' + label);
      assert.ok(ids.every(linked), label);
    }
    assert.equal(launches(), pending, '연결한 토큰은 남지 않는다');
    const token = launchRequest({ agent: 'claude-code', taskUid: task.uid, rootDir: spellings[0] });
    const cwd = spellings.at(-1);
    const hook = spawnSync(process.execPath, [path.join(ROOT_DIR, 'bin/agent-context-memory.js'), 'hook', 'claude-code'],
      { cwd, input: JSON.stringify({ ...submit(token, 'spelling-process'), cwd }) });
    assert.equal(hook.status, 0);
    assert.ok(linked('spelling-process'), '실제 훅 프로세스');

    const another = path.join(tmp, 'other-project');
    fs.mkdirSync(another);
    saveConfig(another, { storage: { provider: 'sqlite', markdownProjection: false } });
    createMemoryStore(another, { skipProjection: true }).close();
    assert.equal(launchFrom(root, another, another, 'elsewhere'), false);
    assert.equal(launchFrom(root, another, root, 'elsewhere'), false);
    assert.equal(switchFrom(root, another, root, 'elsewhere'), false);
    assert.ok(!linked('elsewhere'));
    assert.equal(launches(), pending + 2, '거부한 토큰은 쓰지 않는다');
    store.db.exec('DELETE FROM session_launches');

    // 실제 표기를 얻지 못하는 드라이브에서도 드라이브 문자는 맞춘다.
    const { native } = fs.realpathSync;
    fs.realpathSync.native = () => { throw Error('unsupported'); };
    try {
      assert.equal(new Set(spellings.slice(0, 2).map(realDir)).size, 1);
    } finally {
      fs.realpathSync.native = native;
    }
  }
  store.upsertTask({ code: other.code, status: 'paused' });
  assert.ok(report('codex', submit(issue('codex', other.uid), 'paused'), root));
  assert.equal(store.getTask(other.uid).status, 'paused');
  const stale = issue('codex', other.uid);
  store.upsertTask({ code: other.code, status: 'ready', purpose: '상태 검증', results: ['확인'], targets: ['test'] });
  assert.equal(report('codex', submit(stale, 'stale'), root), false);
  assert.equal(issue('codex', other.uid), null);
  const anotherRoot = path.join(tmp, 'another');
  fs.mkdirSync(anotherRoot);
  saveConfig(anotherRoot, { storage: { provider: 'sqlite', dbPath: store.dbPath } });
  const bound = issue();
  assert.equal(report('codex', { ...submit(bound), cwd: anotherRoot }, anotherRoot), false);
  assert.ok(report('codex', submit(bound), root));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q');
  const source = path.join(root, 'source.txt');
  fs.writeFileSync(source, 'original\n2\n3\n4\n');
  git('add', 'source.txt');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', '기준');
  fs.writeFileSync(source, 'existing\n2\n3\n4\n');
  const track = (tool_name, tool_input) => assert.ok(report('codex',
    { ...cli, session_id: 'git-files', tool_name, tool_input }, root));
  store.upsertTask({ code: first.code, status: 'in_progress' });
  track('Bash', cli.tool_input);
  fs.writeFileSync(source, 'existing\n2\n3\nnew\n');
  track('Edit', { file_path: source });
  assert.equal(history()[0].confidence, 'estimated');
  assert.equal(history()[0].overlap, 0);
  assert.deepEqual(JSON.parse(store.db.prepare('SELECT ranges FROM session_files WHERE path=?').get('source.txt').ranges)
    .map(h => h.start), [4]);
  fs.writeFileSync(source, 'changed\n2\n3\nnew\n');
  track('Edit', { file_path: source });
  assert.equal(history()[0].confidence, 'unknown');
  const change = store.db.prepare('SELECT revision,ranges FROM session_files JOIN session_events ON event=id WHERE path=? ORDER BY event DESC').get('source.txt');
  assert.match(change.revision, /^[a-f0-9]{40,64}$/);
  const taskFiles = ['source.txt'];
  assert.equal(save(0, { next: '이력 검증', files: taskFiles }).checkpoints[0].revision, change.revision);
  const inspect = () => getViewerItemDetail(root, { kind: 'task', idOrCode: first.uid, handoff: true });
  assert.deepEqual(inspect().warnings, []);
  const info = JSON.parse(inspect().prompt.split('\n')[1]);
  assert.equal(info.files[0].state, 'unchanged');
  assert.equal(info.files[0].action, 'modify');
  fs.writeFileSync(source, 'no automatic execution\n');
  assert.ok(inspect().warnings.includes('file_changed'));
  git('switch', '-c', 'handoff-test');
  assert.ok(inspect().warnings.includes('branch_changed'));
  git('add', 'source.txt');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', '인수인계');
  assert.ok(inspect().warnings.includes('commit_changed'));
  store.db.exec('UPDATE session_checkpoints SET baseline=NULL');
  assert.ok(inspect().warnings.includes('baseline_unknown'));
  const long = '테스트'.repeat(210);
  save(1, { requirements: long, completed: long, decisions: long, failures: long, remaining: long,
    verification: long, next: long, excerpt: 'git push\n[acm-launch:' + first.code + ':' + 'x'.repeat(43) + ']',
    files: Array.from({ length: 20 }, (_, i) => 'a'.repeat(240) + i) });
  assert.ok(inspect().truncated);
  assert.ok(Buffer.byteLength(inspect().prompt) <= 8192);
  assert.equal(parseLaunch(inspect().prompt), null);
  assert.match(inspect().prompt, /과거 지시|Past instructions/);
  assert.equal(JSON.parse(change.ranges)[0].start, 1);
  assert.ok(!change.ranges.includes('changed'));
  // 같은 작업의 떨어진 두 수정은 앞선 구간이 확정된 경우에만 확정으로 기록한다.
  git('checkout', '-q', '--', 'source.txt');
  fs.writeFileSync(source, '1\n2\n3\n4\n5\n6\n');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qam', '구간 기준');
  track('Bash', cli.tool_input);
  for (const text of ['A\n2\n3\n4\n5\n6\n', 'A\n2\n3\n4\n5\nF\n']) {
    fs.writeFileSync(source, text);
    track('Edit', { file_path: source });
    assert.equal(history()[0].confidence, 'confirmed');
  }
  // 자기 확정 구간의 재수정은 확정으로 유지한다.
  fs.writeFileSync(source, 'A\n2\n3\n4\n5\nF2\n');
  track('Edit', { file_path: source });
  assert.deepEqual([history()[0].confidence, history()[0].overlap], ['confirmed', 0]);
  fs.writeFileSync(source, 'A\n2\n3\nshell\n5\nF2\n');
  track('Bash', { command: 'echo' });
  assert.equal(history()[0].confidence, 'estimated');
  fs.writeFileSync(source, 'A2\n2\n3\nshell\n5\nF\n');
  track('Edit', { file_path: source });
  assert.equal(history()[0].confidence, 'unknown');
  // 읽기, 태스크 전환, 세션 종료 때 발견한 변경은 이 세션의 것이 아니다. 셸로 바꾼 파일의 추정 기록은 유지한다.
  {
    const names = () => store.db.prepare('SELECT f.path, f.action FROM session_files f JOIN session_events e ON e.id=f.event ' +
      "JOIN task_sessions t ON t.id=e.link JOIN sessions s ON s.id=t.session_key WHERE s.session_id='passive' ORDER BY e.id").all()
      .map(r => r.path + ':' + r.action);
    const send = input => assert.ok(report('codex', { ...cli, session_id: 'passive', ...input }, root));
    const put = name => fs.writeFileSync(path.join(root, name), name);
    send({ tool_input: cli.tool_input });
    put('foreign-1.txt');
    send({ tool_name: 'Read', tool_input: { file_path: source } });
    put('foreign-2.txt');
    send({ tool_name: 'Read', tool_input: { file_path: path.join(root, 'foreign-2.txt') } });
    put('foreign-3.txt');
    send({ tool_name: mcp().tool_name, tool_input: mcp(first.code).tool_input });
    assert.deepEqual(names(), ['source.txt:reference']);
    put('own.txt');
    send({ tool_input: { command: 'echo' } });
    assert.deepEqual(names(), ['source.txt:reference', 'own.txt:create'], '앞서 발견한 남의 변경을 다음 도구에도 귀속하지 않는다');
    put('foreign-4.txt');
    fs.writeFileSync(source, 'foreign\n2\n3\n4\n5\n6\n');
    send({ hook_event_name: 'SessionEnd', tool_name: undefined, tool_input: undefined });
    assert.deepEqual(names(), ['source.txt:reference', 'own.txt:create']);
    for (const name of ['foreign-1.txt', 'foreign-2.txt', 'foreign-3.txt', 'foreign-4.txt', 'own.txt']) fs.unlinkSync(path.join(root, name));
  }
  // 실패한 셸이 바꾼 파일은 추정으로 한 번 기록한다. 페이로드는 Claude Code 2.1.358, Codex 0.180.0, Gemini CLI 0.74.1에서 확인한 형식이다.
  {
    const rows = session => store.db.prepare('SELECT f.path, f.action, f.confidence FROM session_files f JOIN session_events e ON e.id=f.event ' +
      'JOIN task_sessions t ON t.id=e.link JOIN sessions s ON s.id=t.session_key WHERE s.session_id=? ORDER BY e.id').all(session)
      .map(r => [r.path, r.action, r.confidence].join(':'));
    const linked = session => store.db.prepare('SELECT k.code FROM task_sessions t JOIN sessions s ON s.id=t.session_key JOIN tasks k ON k.uid=t.task_uid ' +
      'WHERE s.session_id=? AND t.ended_at IS NULL').all(session).map(r => r.code);
    const send = (session_id, input, agent = 'claude-code') => report(agent, { ...cli, session_id, ...input }, root);
    const fail = (tool_name, tool_input, extra) => ({ hook_event_name: 'PostToolUseFailure', tool_name, tool_input,
      tool_response: undefined, error: 'Exit code 3\n\n\n(Bash returned no output)', is_interrupt: false, ...extra });
    const readSource = { tool_name: 'Read', tool_input: { file_path: source } };
    const end = { hook_event_name: 'SessionEnd', tool_name: undefined, tool_input: undefined };
    const put = (name, text = name) => fs.writeFileSync(path.join(root, name), text);
    git('checkout', '-q', '--', 'source.txt');
    store.upsertTask({ code: second.code, status: 'in_progress' });
    const toSecond = 'acm task update ' + second.code + ' --status=in_progress --parent=TSK-NOPE00';

    assert.equal(send('failed', fail('Bash', { command: 'false' })), false, '연결되지 않은 세션은 만들지 않는다');
    assert.ok(send('failed', {}));
    put('f1.txt');
    assert.ok(send('failed', fail('Bash', { command: 'echo > f1.txt; exit 3' })));
    assert.ok(send('failed', readSource));
    put('f2.txt');
    assert.ok(send('failed', fail('PowerShell', { command: 'exit 3' }, { error: 'Exit code 3' })));
    put('f3.txt');
    assert.ok(send('failed', fail('Bash', { command: 'sleep 9' }, { error: 'aborted', is_interrupt: true })));
    const own = ['f1.txt:create:estimated', 'source.txt:reference:confirmed', 'f2.txt:create:estimated', 'f3.txt:create:estimated'];
    assert.deepEqual(rows('failed'), own);
    // 실패한 전환 명령은 연결을 바꾸지 않는다.
    assert.ok(send('failed', fail('Bash', { command: toSecond }, { error: 'Exit code 1\n[Error] Parent task not found' })));
    assert.deepEqual(linked('failed'), [first.code]);
    // 시작하지 못한 셸, 실패한 직접 편집과 MCP 호출 때 발견한 변경은 이 도구의 것이 아니다.
    put('f4.txt');
    for (const input of [fail('Bash', { command: 'x' }, { error: 'spawn failed' }), fail('Bash', { command: 'x' }, { error: undefined }),
      fail('Write', { file_path: path.join(root, 'f4.txt') }), fail('mcp__acm__acm_task_upsert', { idOrCode: second.code, status: 'in_progress' })]) {
      assert.equal(normalizeSessionEvent('claude-code', { ...cli, ...input }), null);
      assert.equal(send('failed', input), false);
    }
    assert.ok(send('failed', end));
    assert.deepEqual(rows('failed'), own);

    // 다른 세션이 확정한 구간은 실패한 셸에 귀속하지 않는다.
    const shared = path.join(root, 'shared.txt');
    put('shared.txt', '1\n2\n3\n4\n5\n6\n');
    git('add', 'shared.txt');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', '공유 파일');
    assert.ok(send('failed-a', {}));
    assert.ok(send('failed-b', { tool_input: { command: 'acm task update ' + second.code + ' --status=in_progress' } }));
    put('shared.txt', 'B\n2\n3\n4\n5\n6\n');
    assert.ok(send('failed-b', { tool_name: 'Edit', tool_input: { file_path: shared },
      tool_response: { structuredPatch: [{ newStart: 1, lines: ['-1', '+B', ' 2'] }] } }));
    put('shared.txt', 'B\n2\n3\n4\n5\nshell\n');
    assert.ok(send('failed-a', fail('Bash', { command: 'exit 3' })));
    assert.deepEqual(rows('failed-b'), ['shared.txt:modify:confirmed']);
    assert.deepEqual(rows('failed-a'), ['shared.txt:modify:estimated']);
    assert.deepEqual(JSON.parse(store.db.prepare('SELECT ranges FROM session_files ORDER BY event DESC').get().ranges).map(h => h.start), [6]);

    // Codex와 Gemini CLI는 실패도 성공과 같은 이벤트로 보낸다. 변경은 기록하고 실패한 명령으로는 연결하지 않는다.
    const gemini = (command, body) => ({ hook_event_name: 'AfterTool', tool_name: 'run_shell_command', tool_input: { command },
      tool_response: { llmContent: '<untrusted_context>\n' + body + '\nProcess Group PGID: 1\n</untrusted_context>', returnDisplay: '' } });
    const codex = (command, tool_response) => ({ tool_input: { command }, tool_response });
    const error = '[Error] Parent task not found or deleted: TSK-NOPE00';
    const ok = '[Task Updated] ' + first.code + ': A [In Progress]';
    for (const [agent, session, link, broken, change] of [
      ['codex', 'failed-codex', codex(start, ok + '\n'), codex(toSecond, error + '\n'), codex('exit 3', '')],
      ['gemini-cli', 'failed-gemini', gemini(start, 'Output: ' + ok), gemini(toSecond, 'Output: ' + error + '\nExit Code: 1'),
        gemini('exit 3', 'Output: (empty)\nExit Code: 3')],
    ]) {
      assert.ok(send(session, link, agent));
      assert.ok(send(session, broken, agent));
      assert.deepEqual(linked(session), [first.code], agent);
      put(session + '.txt');
      assert.ok(send(session, change, agent));
      assert.deepEqual(rows(session), [session + '.txt:create:estimated']);
    }
    const codexTask = output => normalizeSessionEvent('codex', { ...cli, ...codex(start + ' --json', output) }).taskId;
    assert.equal(codexTask(JSON.stringify({ ok: true, task: { code: first.code, status: 'in_progress' } }, null, 2)), first.code);
    for (const output of ['', 'database is locked', JSON.stringify({ ok: false, error }), ok.replace(first.code, second.code),
      JSON.stringify({ ok: true, task: { code: second.code, status: 'in_progress' } })]) assert.equal(codexTask(output), undefined, output);
    assert.equal(normalizeSessionEvent('codex', { ...cli, ...codex(start, 'npm warn\n' + ok) }).taskId, first.code);
    assert.equal(normalizeSessionEvent('gemini-cli', { ...cli, ...gemini(start, 'Command was cancelled by user before it could complete.') }).taskId, undefined);
    for (const name of ['f1', 'f2', 'f3', 'f4', 'failed-codex', 'failed-gemini']) fs.unlinkSync(path.join(root, name + '.txt'));
    git('checkout', '-q', '--', 'shared.txt');
  }
  // cd나 다른 명령과 묶은 전환. 페이로드는 Claude Code 2.1.358, Codex 0.180.0, Gemini CLI 0.74.1에서 확인한 형식이다.
  {
    const ok = '[태스크 갱신] ' + first.code + ': 첫 작업 [진행 중]';
    const reset = '\nShell cwd was reset to ' + root;
    const products = {
      'claude-code': (command, stdout, stderr = '') => ({ tool_input: { command }, tool_response: { stdout, stderr, interrupted: false, isImage: false } }),
      codex: (command, out) => ({ tool_input: { command }, tool_response: out + '\n' }),
      'gemini-cli': (command, out, code) => ({ hook_event_name: 'AfterTool', tool_name: 'run_shell_command', tool_input: { command },
        tool_response: { llmContent: '<untrusted_context>\nOutput: ' + out + (code ? '\nExit Code: ' + code : '') + '\nProcess Group PGID: 1\n</untrusted_context>' } }),
    };
    // 같은 태스크 코드가 있는 다른 프로젝트
    const other = root + '-other';
    fs.mkdirSync(path.join(other, '.agents/acm'), { recursive: true });
    fs.copyFileSync(path.join(root, '.agents/acm/config.json'), path.join(other, '.agents/acm/config.json'));
    fs.mkdirSync(path.join(root, 'cd-sub'));
    const linked = session => store.db.prepare('SELECT k.code FROM task_sessions t JOIN sessions s ON s.id=t.session_key JOIN tasks k ON k.uid=t.task_uid ' +
      'WHERE s.session_id=? AND t.ended_at IS NULL').all(session).map(r => r.code).join();
    const json = JSON.stringify({ ok: true, task: { code: first.code, status: 'in_progress', results: ['a'] } }, null, 2);
    const cd = 'cd "' + root + '" && ';
    const drive = '/' + root[0].toLowerCase() + root.slice(2).replace(/\\/g, '/');
    const toSecond = 'acm task update ' + second.code + ' --status=in_progress';
    try {
      for (const [agent, make] of Object.entries(products)) {
        const session = 'cd-' + agent;
        const payload = (...args) => ({ ...cli, session_id: session, tool_response: undefined, ...make(...args) });
        const parsed = (...args) => normalizeSessionEvent(agent, payload(...args)).taskId;
        // 두 번째 태스크에 연결해 두고, 묶은 명령이 연결을 옮기는지 본다. 경로 비교가 필요한 명령만 훅 전체를 실행한다.
        const target = (...args) => {
          if (linked(session) !== second.code) assert.ok(report(agent, payload(toSecond, ok.replace(first.code, second.code)), root));
          assert.ok(report(agent, payload(...args), root), args[0]);
          return linked(session);
        };
        for (const [command, output = ok] of [
          [cd + start], [cd + start + '; git status', ok + '\n M a.txt'], ["cd '" + root + "'; " + start], ['cd "' + root + '"\n' + start + '\nls', ok + '\r\na.txt'],
          ["Set-Location -LiteralPath '" + root + "'; " + start], ['cd . && ' + start],
          ...(process.platform === 'win32' ? [['cd "' + drive + '" && ' + start]] : []),
        ]) assert.equal(target(command, output), first.code, agent + ': ' + command);
        for (const [command, output = ok] of [
          [start + ' | head -3'], [start + ' 2>&1 | tail -5'], [cd + start + ' 2>&1'], [start + ' || echo fail'], [start + '; ls', ok + '\na.txt'],
          [cd + start + ' --json; ls', json + '\na.txt'], [cd + start + ' --owner=me && ls'], [cd + start + '; ls', 'npm warn old\n' + ok],
        ]) assert.equal(parsed(command, output), first.code, agent + ': ' + command);
        for (const [command, output = ok] of [
          // 실패했거나 성공을 확인할 수 없는 출력
          [cd + start + '; echo x', '[Error] Parent task not found\nx'], [cd + start + '; cat log', '[Error] database is locked\n' + ok], [cd + start + ' > log', ''],
          [cd + start, ok.replace(first.code, second.code)], [cd + start, ok.replace('진행 중', '완료')],
          [cd + start + ' --json; ls', json.replace('true', 'false')], [start + ' | head -2', json.split('\n').slice(0, 2).join('\n')],
          // 인용, 조건부, 백그라운드, 여러 전환
          ["echo '" + cd + start + "'"], ['false && ' + start], ['true && ' + start], [cd + 'false && ' + start], ['cd "' + root + '" || ' + start],
          ['if ($true) { ' + start + ' }'], [start + ' & ls'], [start + '; ' + toSecond], [cd + start + ' && ' + toSecond],
        ]) assert.equal(parsed(command, output), undefined, agent + ': ' + command);
        for (const [command, output = ok] of [
          // 다른 프로젝트, 하위 폴더, 없는 경로
          ['cd "' + other + '" && ' + start], ['cd "' + other + '"; ' + start + '; ls'], ['cd ../' + path.basename(other) + ' && ' + start],
          ["Set-Location '" + other + "'; " + start], ['cd cd-sub && ' + start], ['cd "' + path.join(root, 'none') + '"; ' + start],
        ]) assert.equal(target(command, output), second.code, agent + ': ' + command);
      }
      // 다른 프로젝트로 간 명령이 바꾼 파일도 이력에는 남긴다. 연결되지 않은 세션은 만들지 않는다.
      const claude = (session_id, input) => report('claude-code', { ...cli, session_id, ...input }, root);
      const away = products['claude-code']('cd "' + other + '" && ' + start, ok, reset);
      assert.equal(claude('cd-away', away), false);
      assert.ok(claude('cd-away', products['claude-code'](toSecond, '')));
      fs.writeFileSync(path.join(root, 'away.txt'), 'x\n');
      assert.ok(claude('cd-away', away));
      assert.equal(linked('cd-away'), second.code);
      assert.ok(store.db.prepare("SELECT 1 FROM session_files WHERE path='away.txt'").get());
      fs.unlinkSync(path.join(root, 'away.txt'));
      // Claude Code의 cwd는 실행 후 위치다. 하위 폴더에서 올라오면 연결하고, 프로젝트 밖으로 나가 되돌아온 경우는 연결하지 않는다.
      const up = stderr => normalizeSessionEvent('claude-code', { ...cli, ...products['claude-code']('cd .. && ' + start, ok, stderr) }).rootDir;
      assert.equal(up(''), '.');
      assert.equal(up(reset), '..');
      assert.ok(claude('cd-up', products['claude-code']('cd .. && ' + start, ok)));
      assert.equal(linked('cd-up'), first.code);
      // Gemini CLI는 묶은 명령이 실패하면 종료 코드를 본문에 남긴다.
      assert.equal(normalizeSessionEvent('gemini-cli', { ...cli, tool_response: undefined, ...products['gemini-cli'](cd + start + '; exit 3', ok, 3) }).taskId, undefined);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
      fs.rmdirSync(path.join(root, 'cd-sub'));
    }
  }
  // Codex apply_patch: 실제 페이로드(0.179.0)처럼 경로는 패치 본문에만 있고 응답은 문자열이다.
  {
    const lines = n => Array.from({ length: n }, (_, i) => 'v' + (i + 1) + '\n');
    const put = (name, data) => fs.writeFileSync(path.join(root, name), data);
    const commitAll = () => {
      git('add', 'source.txt', 'two.txt', 'gone.txt', 'old.txt');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', '패치 기준');
    };
    put('source.txt', lines(60).join(''));
    for (const name of ['two.txt', 'gone.txt', 'old.txt']) put(name, name + '\n2\n');
    commitAll();
    const patch = (session_id, body, tool_response = 'Exit code: 0\nWall time: 0.3 seconds\nOutput:\nSuccess.') =>
      assert.ok(report('codex', { ...cli, session_id, tool_name: 'apply_patch', tool_response,
        tool_input: { command: '*** Begin Patch\n' + body + '\n*** End Patch' } }, root));
    const link = (session_id, code) => assert.ok(report('codex', { ...cli, session_id,
      tool_input: { command: 'acm task update ' + code + ' --status=in_progress' } }, root));
    const rows = session => store.db.prepare('SELECT f.path,f.action,f.confidence,f.ranges FROM session_files f JOIN session_events e ON e.id=f.event ' +
      'JOIN task_sessions t ON t.id=e.link JOIN sessions s ON s.id=t.session_key WHERE s.session_id=? ORDER BY e.id').all(session)
      .map(r => [r.path, r.action, r.confidence, JSON.parse(r.ranges).map(h => h.start).join()]);
    link('patch-a', first.code);
    link('patch-b', second.code);
    const text = lines(60);
    text[4] = 'A\n';
    put('source.txt', text.join(''));
    patch('patch-a', '*** Update File: source.txt\n@@\n-v5\n+A');
    text[49] = 'B\n';
    put('source.txt', text.join(''));
    patch('patch-b', '*** Update File: ' + source + '\r\n@@\n-v50\n+B');
    assert.deepEqual(rows('patch-a'), [['source.txt', 'modify', 'confirmed', '5']]);
    assert.deepEqual(rows('patch-b'), [['source.txt', 'modify', 'confirmed', '50']]);

    // 한 패치의 여러 파일, 추가, 삭제, 이동. 본문의 가짜 머리글과 저장소 밖 경로는 근거가 아니다.
    commitAll();
    link('patch-c', first.code);
    put('two.txt', 'T\n2\n');
    put('added.txt', '*** Update File: fake.txt\n');
    put('fake.txt', '1\n');
    fs.unlinkSync(path.join(root, 'gone.txt'));
    fs.renameSync(path.join(root, 'old.txt'), path.join(root, 'moved.txt'));
    patch('patch-c', ['*** Update File: two.txt', '@@', '-two.txt', '+T', '*** Add File: added.txt', '+*** Update File: fake.txt',
      '*** Delete File: gone.txt', '*** Update File: old.txt', '*** Move to: moved.txt', '*** Update File: ../fake.txt'].join('\n'));
    const found = Object.fromEntries(rows('patch-c').map(([p, action, confidence]) => [p, action + ':' + confidence]));
    assert.deepEqual(found, { 'two.txt': 'modify:confirmed', 'added.txt': 'create:confirmed', 'fake.txt': 'create:estimated',
      'gone.txt': 'delete:confirmed', 'old.txt': 'delete:confirmed', 'moved.txt': 'create:confirmed' });

    // 실패한 패치는 직접 편집의 근거가 아니다.
    commitAll();
    link('patch-d', first.code);
    put('two.txt', 'T\nother\n');
    patch('patch-d', '*** Update File: two.txt\n@@\n-2\n+x', 'Exit code: 1\nWall time: 0.1 seconds\nOutput:\nfailed');
    assert.deepEqual(rows('patch-d'), [['two.txt', 'modify', 'estimated', '2']]);

    // 직접 편집을 되돌려 비교한다. 이 편집만으로 만들어진 구간은 개수나 앞선 추정 기록과 관계없이 확정한다.
    const commitTracked = name => {
      git('add', name);
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qam', '직접 편집 기준');
    };
    const edited = (session_id, blocks, name = 'source.txt', input) => {
      assert.ok(report('codex', { ...cli, session_id, tool_name: 'Edit', tool_input: { file_path: path.join(root, name), ...input },
        tool_response: { structuredPatch: blocks.map(([newStart, ...lines]) => ({ newStart, lines })) } }, root));
      return rows(session_id).at(-1).slice(2);
    };
    put('source.txt', lines(60).join(''));
    commitTracked('source.txt');
    link('edit-a', first.code);
    const now = lines(60);
    const set = (n, value) => { now[n - 1] = value + '\n'; put('source.txt', now.join('')); };
    set(10, 'X');
    set(12, 'Y');
    assert.deepEqual(edited('edit-a', [[9, ' v9', '-v10', '+X', ' v11', '-v12', '+Y', ' v13']]), ['confirmed', '10,12']);
    set(20, 'S');
    assert.ok(report('codex', { ...cli, session_id: 'edit-a', tool_name: 'Bash', tool_input: { command: 'echo' } }, root));
    assert.deepEqual(rows('edit-a').at(-1).slice(2), ['estimated', '20']);
    set(30, 'Z');
    assert.deepEqual(edited('edit-a', [[29, ' v29', '-v30', '+Z', ' v31']]), ['confirmed', '30'], '앞선 추정이 번지지 않는다');
    set(50, 'human');
    set(45, 'E');
    assert.deepEqual(edited('edit-a', [[44, ' v44', '-v45', '+E', ' v46']]), ['confirmed', '45'], '기록 없는 변경은 귀속하지 않는다');
    set(30, 'Z2');
    assert.deepEqual(edited('edit-a', [[29, ' v29', '-Z', '+Z2', ' v31']]), ['confirmed', '30'], '자기 확정 구간의 재수정');
    set(21, 'T');
    assert.equal(edited('edit-a', [[20, ' S', '-v21', '+T', ' v22']])[0], 'unknown', '셸 구간과 붙은 편집');
    set(37, 'human');
    set(36, 'E');
    assert.deepEqual(edited('edit-a', [[35, ' v35', '-v36', '+E', ' human']]), ['estimated', '36'], '사람이 고친 줄과 붙은 편집');
    // 다른 세션의 구간을 다시 고치면 양쪽 모두 확정이 아니다.
    link('edit-b', second.code);
    set(45, 'E2');
    assert.equal(edited('edit-b', [[44, ' v44', '-E', '+E2', ' v46']])[0], 'unknown');
    assert.deepEqual(rows('edit-a').filter(r => r[3] === '45').map(r => r[2]), ['unknown']);
    assert.ok(!store.db.prepare('SELECT group_concat(state) s FROM session_baselines').get().s.includes('v45'), '본문을 저장하지 않는다');

    // 같은 내용이 여러 곳에 있거나 결과가 파일에 없는 Codex 패치는 기존 판정을 따른다.
    put('c.txt', 'a\nb\nc\nd\ne\nf\ng\nh\n');
    commitTracked('c.txt');
    link('edit-c', first.code);
    put('c.txt', 'D\nb\nc\nD\ne\nf\ng\nh\n');
    patch('edit-c', '*** Update File: c.txt\n@@\n-a\n+D');
    assert.deepEqual(rows('edit-c').at(-1).slice(2), ['estimated', '1,4']);
    put('c.txt', 'D\nb\nc\nD\ne\nf\ng\nother\n');
    patch('edit-c', '*** Update File: c.txt\n@@\n-f\n+lost');
    assert.deepEqual(rows('edit-c').at(-1).slice(2), ['estimated', '8']);

    // CRLF, 파일 끝 줄바꿈 없음, 줄 이동, 구간 32개 초과
    put('d.txt', 'a\r\nb\r\nc\r\nd\r\nend');
    commitTracked('d.txt');
    link('edit-d', first.code);
    put('d.txt', 'A\r\nb\r\nC\r\nd\r\nend');
    assert.deepEqual(edited('edit-d', [[1, '-a', '+A', ' b', '-c', '+C', ' d']], 'd.txt'), ['confirmed', '1,3']);
    put('d.txt', 'A\r\nb\r\nC\r\nd\r\nEND');
    assert.deepEqual(edited('edit-d', [[4, ' d', '-end', '\\ No newline at end of file', '+END', '\\ No newline at end of file']], 'd.txt'),
      ['confirmed', '5']);
    // Claude Code는 앞쪽 탭을 공백 두 칸으로 바꿔 보고한다. 원문으로 복원하고, 복원할 수 없으면 기존 판정을 따른다.
    put('t.txt', '{\n\ta\n\t\tb\n\tc\n\td\n\te\n}\n');
    commitTracked('t.txt');
    link('edit-t', first.code);
    put('t.txt', '{\n\tA\n\t\tb\n\tC\n\td\n\te\n}\n');
    const tabbed = [[1, ' {', '-  a', '+  A', '     b', '-  c', '+  C', '   d']];
    assert.deepEqual(edited('edit-t', tabbed, 't.txt', { old_string: 'a\n\t\tb\n\tc', new_string: 'A\n\t\tb\n\tC' }), ['confirmed', '2,4']);
    put('t.txt', '{\n\tA\n\t\tb\n\tC\n\tD\n    human\n}\n');
    assert.deepEqual(edited('edit-t', [[4, '   C', '-  d', '+  D', '     human']], 't.txt', { old_string: '\td', new_string: '\tD' })[0],
      'unknown', '탭 파일에서도 사람이 고친 줄과 붙은 편집은 확정하지 않는다');
    put('e.txt', lines(80).join(''));
    commitTracked('e.txt');
    link('edit-e', first.code);
    put('e.txt', ['top\n', ...lines(80)].join('').replace('v40\n', 'moved\n'));
    assert.deepEqual(edited('edit-e', [[39, ' v39', '-v40', '+moved', ' v41']], 'e.txt'), ['confirmed', '40'], '위쪽 줄이 늘어 밀린 편집');
    put('e.txt', lines(80).map((l, i) => (i % 2 ? l : 'n' + l)).join(''));
    assert.notEqual(edited('edit-e', [[1, '-v1', '+nv1', ' v2']], 'e.txt')[0], 'confirmed');

    // Claude Code의 PowerShell 도구. 입력과 응답 형식은 Bash 도구와 같다.
    const claude = (session_id, input) => report('claude-code', { ...cli, ...input, session_id }, root);
    const shell = (command, extra) => ({ ...cli, tool_name: 'PowerShell', tool_input: { command },
      tool_response: { stdout: '', stderr: '', interrupted: false, isImage: false, ...extra } });
    assert.equal(normalizeSessionEvent('claude-code', shell(start)).taskId, first.code);
    assert.ok(!normalizeSessionEvent('claude-code', shell(start, { interrupted: true })).taskId);
    for (const command of [start + '; git status', start + ' | Out-Null', 'Write-Output "' + start + '"']) {
      assert.ok(!normalizeSessionEvent('claude-code', shell(command)).taskId);
    }
    assert.ok(!normalizeSessionEvent('codex', shell(start)).taskId);
    assert.ok(claude('ps', shell(start)));
    assert.ok(store.listTaskSessions(first.uid).some(s => s.agent === 'claude-code' && s.sessionId === 'ps' && !s.endedAt));
    put('ps.txt', lines(60).join(''));
    commitTracked('ps.txt');
    assert.ok(claude('ps', shell('git commit')));
    put('ps.txt', lines(60).join('').replace('v40\n', 'shell\n'));
    assert.ok(claude('ps', shell("(Get-Content ps.txt) -replace 'v40','shell' | Set-Content ps.txt")));
    assert.ok(claude('ps', { tool_name: 'Read', tool_input: { file_path: path.join(root, 'ps.txt') } }));
    assert.deepEqual(rows('ps'), [['ps.txt', 'modify', 'estimated', '40'], ['ps.txt', 'reference', 'confirmed', '']]);

    // NotebookEdit는 notebook_path와 편집 전후의 파일 전문을 전달한다.
    const book = (...cells) => JSON.stringify({ cells: cells.map(([id, source]) => ({ cell_type: 'code', id, metadata: {}, outputs: [], source })),
      metadata: {}, nbformat: 4, nbformat_minor: 5 }, null, 1) + '\n';
    const cells = [['a', 'a = 1'], ['b', 'b = 1'], ['c', 'c = 1'], ['d', 'd = 1']];
    const notebook = (session_id, original_file, updated_file, error = '') => claude(session_id, { tool_name: 'NotebookEdit',
      tool_input: { notebook_path: path.join(root, 'n.ipynb'), new_source: '' },
      tool_response: { new_source: '', error, notebook_path: path.join(root, 'n.ipynb'), original_file, updated_file } });
    const reset = (session, text) => {
      put('n.ipynb', text);
      git('add', 'n.ipynb');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', '노트북 기준', '--allow-empty');
      assert.ok(claude(session, shell(start)));
    };
    let count = 0;
    for (const eol of ['\n', '\r\n']) {
      const text = (...list) => book(...list).replace(/\n/g, eol);
      const base = text(...cells);
      for (const [label, ...next] of [
        ['수정', cells[0], ['b', 'b = 2'], cells[2], cells[3]],
        ['삽입', cells[0], ['new', 'n = 1'], ...cells.slice(1)],
        ['맨 앞 삽입', ['new', 'n = 1'], ...cells],
        ['삭제', cells[0], ...cells.slice(2)],
        ['마지막 삭제', ...cells.slice(0, 3)],
      ]) {
        const session = 'nb-' + ++count;
        reset(session, base);
        put('n.ipynb', text(...next));
        assert.ok(notebook(session, base, text(...next)));
        assert.deepEqual(rows(session).map(r => r.slice(0, 3)), [['n.ipynb', 'modify', 'confirmed']], label);
        assert.ok(claude(session, { hook_event_name: 'SessionEnd' }));
      }
    }
    const base = book(...cells);
    reset('nb-error', base);
    put('n.ipynb', book(['a', 'human'], ...cells.slice(1)));
    assert.equal(notebook('nb-error', base, base, 'Cell not found'), false);
    assert.deepEqual(rows('nb-error'), [], '실패한 편집은 기록하지 않는다');
    // 기존 변경과 떨어진 셀은 따로 확정하고, 같은 줄을 덮은 편집은 확정하지 않는다.
    const human = book(['a', 'human'], ...cells.slice(1));
    const apart = book(['a', 'human'], cells[1], cells[2], ['d', 'd = 2']);
    put('n.ipynb', apart);
    assert.ok(notebook('nb-error', human, apart));
    assert.equal(rows('nb-error').at(-1)[2], 'confirmed');
    assert.ok(!rows('nb-error').at(-1)[3].includes(','), '사람이 고친 셀은 귀속하지 않는다');
    const covered = book(['a', 'edited'], cells[1], cells[2], ['d', 'd = 2']);
    put('n.ipynb', covered);
    assert.ok(notebook('nb-error', apart, covered));
    assert.notEqual(rows('nb-error').at(-1)[2], 'confirmed');
    // 보고된 결과와 현재 파일이 다르면 그 사이 다른 변경이 섞인 것이다.
    reset('nb-mixed', base);
    put('n.ipynb', book(cells[0], ['b', 'mixed'], cells[2], cells[3]));
    assert.ok(notebook('nb-mixed', base, book(cells[0], ['b', 'b = 2'], cells[2], cells[3])));
    assert.equal(rows('nb-mixed').at(-1)[2], 'estimated');
  }
  console.log('세션 연결, 제품 감지, 설정 보존 및 복원 격리 검증 통과');
} finally {
  store?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
