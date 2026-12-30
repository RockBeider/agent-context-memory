const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runCliSpawn } = require('./helpers/test-env.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');
const { checkpoint } = require('../scripts/acm/storage/checkpoints.cjs');
const { transcript } = require('../scripts/acm/session-transcript.cjs');
const { getViewerItemDetail } = require('../scripts/acm/viewer/read-model.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-transcript-'));
const root = path.join(tmp, 'project');
process.env.CODEX_HOME = path.join(tmp, '.codex');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, '.claude');
const originalHome = os.homedir;
os.homedir = () => tmp;
const dir = path.join(process.env.CODEX_HOME, 'sessions');
const file = path.join(dir, 'rollout-date-abc.jsonl');
const header = JSON.stringify({ type: 'session_meta', payload: { id: 'abc' } }) + '\n';
const line = (text, role = 'user') => JSON.stringify({ type: 'response_item',
  payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } }) + '\n';
let store;
try {
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(root);
  saveConfig(root, { storage: { provider: 'sqlite' } });
  store = createMemoryStore(root, { skipWorkspaceRegistry: true, skipMirror: true, skipProjection: true });
  const task = store.upsertTask({ title: '원문 조회', status: 'in_progress' });
  const second = store.upsertTask({ title: '별도 작업', status: 'in_progress' });
  const session = { agent: 'codex', sessionId: 'abc' };
  const link = (transcriptPath, product = session) => store.reportSession({
    ...product, cwd: root, transcriptPath, taskId: task.code, source: 'cli',
  });
  const read = (options = {}) => transcript(store, task.code, { ...session, ...options });
  checkpoint(store, task.code, { patch: { expectedVersion: 0, next: '복구' } });
  link();
  assert.equal(read().status, 'unavailable');
  store.reportSession({ ...session, cwd: root, transcriptPath: file });
  assert.equal(read().status, 'missing');
  fs.writeFileSync(file, '');
  assert.equal(read().status, 'pending');
  assert.deepEqual(transcript(store, second.code, session).messages, []);
  assert.equal(transcript(store, second.code, session).checkpoint, undefined);

  const initial = header + line('첫 한글') + line('내부', 'developer') + line('Agent', 'assistant') +
    line('API_KEY=private-key') + line('-----BEGIN PRIVATE KEY-----\nprivate-key') +
    '{"type":"response_item","payload":{"type":"function_call_output","output":"private-key"}}\n';
  fs.writeFileSync(file, initial);
  const changes = store.db.prepare('SELECT total_changes() AS n').get().n;
  const all = read();
  assert.equal(all.messages.length, 4);
  assert.doesNotMatch(JSON.stringify(all), /private-key|내부|rollout-date/);
  assert.equal(read({ search: 'private-key' }).messages.length, 0);
  assert.equal(read({ search: 'agent' }).messages.length, 1);
  assert.equal(read({ search: 'agent', caseSensitive: true }).messages.length, 0);
  assert.equal(store.db.prepare('SELECT total_changes() AS n').get().n, changes);
  assert.equal(fs.readFileSync(file, 'utf8'), initial);
  assert.throws(() => read({ limit: 101 }));
  assert.throws(() => read({ cursor: 'bad' }));
  assert.throws(() => read({ search: 'a'.repeat(257) }));
  const first = read({ limit: 2 });
  fs.appendFileSync(file, line('추가'));
  const next = read({ cursor: first.nextCursor });
  assert.deepEqual([...first.messages, ...next.messages], all.messages);
  assert.equal(read().messages[0].text, '추가');
  assert.equal(read({ cursor: first.nextCursor, search: '다른 검색' }).status, 'changed');
  const detail = getViewerItemDetail(root, { kind: 'task', scope: 'project', idOrCode: task.code, transcript: session });
  assert.equal(detail.messages[0].text, '추가');
  const cli = runCliSpawn(['task', 'transcript', task.code, '--agent=codex', '--session=abc', '--search=한글', '--json'], root);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).messages[0].text, '첫 한글');
  fs.writeFileSync(file, header);
  assert.equal(read({ cursor: first.nextCursor }).status, 'changed');
  fs.writeFileSync(file, '{"type":"unknown"}\n');
  assert.equal(read().status, 'unsupported');
  fs.writeFileSync(file, header.replace('abc', 'different') + line('노출 금지'));
  assert.equal(read().status, 'denied');
  fs.writeFileSync(file, header.replace('"abc"', '"abc","extra":"' + 'a'.repeat(32000) + '"') + line('정상'));
  assert.equal(read().messages[0].text, '정상');
  const current = read({ limit: 1 });
  fs.renameSync(file, file + '.old');
  fs.copyFileSync(file + '.old', file);
  assert.equal(read({ cursor: current.nextCursor }).status, 'changed');
  fs.writeFileSync(file, header + 'bad\n' + line('정상') + '{"type":');
  assert.deepEqual(read().warnings, ['pending', 'malformed']);
  assert.equal(read().messages[0].text, '정상');
  fs.writeFileSync(file, header + line('한글'.repeat(8000) + '찾기'));
  const excerpt = read({ search: '찾기' }).messages[0];
  assert.ok(excerpt.truncated && excerpt.text.includes('찾기') && !excerpt.text.includes('\uFFFD'));
  const wide = Array.from({ length: 40 }, (_, i) => line('경계' + i + '한'.repeat(9000)));
  fs.writeFileSync(file, header + wide.join(''));
  const seen = [];
  let cursor;
  do {
    const part = read({ search: '경계', limit: 100, cursor });
    assert.ok(Buffer.byteLength(JSON.stringify(part)) <= 128 * 1024);
    seen.push(...part.messages.map(m => Number(/^경계(\d+)/.exec(m.text)[1])));
    cursor = part.nextCursor;
    assert.ok(seen.length <= 40);
  } while (cursor);
  assert.deepEqual(seen, wide.map((_, i) => 39 - i));
  fs.writeFileSync(file, header + line('앞') + line('가'.repeat(400000)) + line('뒤'));
  let page = read();
  const entries = [...page.messages];
  for (let i = 0; page.hasMore && i < 6; i++) {
    page = read({ cursor: page.nextCursor });
    entries.push(...page.messages);
  }
  assert.deepEqual(entries.map(m => m.text), ['뒤', '앞']);
  fs.writeFileSync(file, header);
  fs.truncateSync(file, 101 * 1024 * 1024);
  fs.appendFileSync(file, '\n' + line('대용량 확인'));
  const originalRead = fs.readSync;
  let bytes = 0;
  try {
    fs.readSync = (...args) => { const n = originalRead(...args); bytes += n; return n; };
    const result = read({ search: '확인' });
    assert.equal(result.messages[0].text, '대용량 확인');
    assert.ok(result.hasMore);
    assert.ok(bytes > 0 && bytes <= 1024 * 1024, String(bytes));
  } finally { fs.readSync = originalRead; }

  const outside = path.join(tmp, 'rollout-date-abc.jsonl');
  fs.writeFileSync(outside, initial);
  link(outside);
  assert.equal(read().status, 'denied');
  link('rollout-date-abc.jsonl');
  assert.equal(read().status, 'denied');
  const junction = path.join(dir, 'outside');
  fs.symlinkSync(tmp, junction, 'junction');
  link(path.join(junction, path.basename(outside)));
  assert.equal(read().status, 'denied');
  fs.unlinkSync(junction);
  link(file);
  fs.unlinkSync(file);
  assert.equal(read().checkpoint.next, '복구');
  assert.equal(transcript(store, second.uid).checkpoint, null);
  const claude = { agent: 'claude-code', sessionId: 'claude' };
  const c = path.join(tmp, '.claude/projects/project/claude.jsonl');
  fs.mkdirSync(path.dirname(c), { recursive: true });
  fs.writeFileSync(c, JSON.stringify({ type: 'assistant', sessionId: 'claude', message: {
    role: 'assistant', content: [{ type: 'thinking', text: '비공개' }, { type: 'text', text: '답변' }],
  } }) + '\n');
  link(c, claude);
  assert.equal(read(claude).messages[0].text, '답변');
  assert.equal(transcript(store, task.uid).status, 'select');
  const gemini = { agent: 'gemini-cli', sessionId: 'gemini' };
  const g = path.join(tmp, '.gemini/tmp/project/chats/session-test.jsonl');
  fs.mkdirSync(path.dirname(g), { recursive: true });
  fs.writeFileSync(g, '{"sessionId":"gemini","projectHash":"project"}\n{"type":"gemini","content":"답변"}\n');
  link(g, gemini);
  assert.equal(read(gemini).messages[0].text, '답변');
  const vscode = { agent: 'vscode-chat', sessionId: 'chat' };
  link(g, vscode);
  assert.equal(read(vscode).status, 'unsupported');
  console.log('세션 원문 조회 및 검색 검증 완료');
} finally {
  os.homedir = originalHome;
  store?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
