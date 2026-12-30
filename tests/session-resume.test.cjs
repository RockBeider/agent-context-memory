/**
 * tests/session-resume.test.cjs
 *
 * 종료된 세션을 같은 ID로 재개했을 때의 태스크 재연결 회귀 스위트(TSK-YKBF74).
 * - 종료할 때 연결돼 있던 태스크가 아직 in_progress이면 첫 프롬프트에서 다시 연결하고 기준 상태를 새로 잡는다.
 * - 종료와 재개 사이의 변경은 이 세션의 이력에 남기지 않는다.
 * - 그 밖의 프롬프트와 종료 뒤 늦게 온 이벤트는 아무것도 바꾸지 않는다.
 */

const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { line, setup, runScenarios } = require('./helpers/shared-file-repo.cjs');
const { report } = require('../scripts/acm/session-hook.cjs');

const CLI = path.resolve(__dirname, '..', 'bin', 'agent-context-memory.js');
const SESSION = 's1';

function repo(name) {
  const e = setup('resume-' + name);
  const send = (payload) => e.send(SESSION, payload);
  return {
    ...e,
    end: () => send({ hook_event_name: 'SessionEnd' }),
    prompt: (text = '계속') => send({ hook_event_name: 'UserPromptSubmit', prompt: text }),
    links: (code) => e.withStore((s) => s.listTaskSessions(code).map((l) => [l.source, l.endedAt ? 'closed' : 'open'])),
    ranges: (code) => e.withStore((s) => s.db.prepare('SELECT f.confidence, f.ranges FROM session_files f JOIN session_events v ON v.id=f.event ' +
      'JOIN task_sessions t ON t.id=v.link JOIN tasks k ON k.uid=t.task_uid WHERE k.code=? ORDER BY v.id').all(code)
      .map((r) => [r.confidence, ...JSON.parse(r.ranges).map((h) => h.start)])),
    dump: () => e.withStore((s) => ['sessions', 'task_sessions', 'session_baselines', 'session_events', 'session_files']
      .map((t) => s.db.prepare(`SELECT * FROM ${t}`).all().map((r) => ({ ...r })))),
  };
}

runScenarios('Session Resume', {
  // 재개 전후의 편집은 확정으로 남고, 사이에 사람이 고친 구간은 이 태스크의 커밋에 들어가지 않는다.
  'edits after resuming are confirmed and changes made in between are not'() {
    const e = repo('edits');
    const [a, b] = [e.task('재개할 작업'), e.task('다른 작업')];
    e.link(a, SESSION);
    e.edit(SESSION, 1, 'before');
    assert.ok(e.end());
    const mine = e.read();
    e.write('a.txt', line(mine, 5, 'human'));
    assert.ok(e.prompt());
    assert.deepEqual(e.links(a), [['resume', 'open'], ['cli', 'closed']]);
    assert.deepEqual(e.ranges(a), [['confirmed', 1]], '재개만으로는 변경을 기록하지 않는다');
    e.edit(SESSION, 9, 'after');
    e.shell(SESSION);
    assert.deepEqual(e.ranges(a), [['confirmed', 1], ['confirmed', 9]]);

    // 사이에 생긴 구간은 기록이 없으므로 공유 파일 커밋을 보류한다.
    e.status(a, 'ready');
    e.refused(a, /a\.txt: near line 5 .* not recorded for any task/);
    e.link(b, 's2');
    e.write('a.txt', line(e.read(), 5, '5'));
    const result = e.commit(a);
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(e.git('show', 'HEAD:a.txt'), line(mine, 9, 'after'));
  },

  // 종료 전에 확정한 자기 구간을 재개 후 다시 고쳐도 확정을 유지한다.
  'reworking a range from before the end stays confirmed'() {
    const e = repo('rework');
    const a = e.task('작업');
    e.link(a, SESSION);
    e.edit(SESSION, 1, 'one');
    e.end();
    e.prompt();
    e.edit(SESSION, 1, 'two');
    assert.deepEqual(e.ranges(a), [['confirmed', 1], ['confirmed', 1]]);
  },

  'a session can end and resume repeatedly'() {
    const e = repo('repeat');
    const a = e.task('작업');
    e.link(a, SESSION);
    for (const n of [1, 5, 9]) {
      e.edit(SESSION, n, 'v' + n);
      assert.ok(e.end());
      assert.equal(e.end(), false);
      assert.ok(e.prompt());
    }
    assert.deepEqual(e.links(a).map((l) => l[1]), ['open', 'closed', 'closed', 'closed']);
    assert.deepEqual(e.ranges(a), [['confirmed', 1], ['confirmed', 5], ['confirmed', 9]]);
  },

  'a task that is no longer in progress is not linked again'() {
    for (const value of ['paused', 'ready', 'done', 'deleted']) {
      const e = repo('status-' + value);
      const a = e.task('작업', ['b.txt']);
      e.link(a, SESSION);
      e.end();
      if (value === 'deleted') e.withStore((s) => { s.upsertTask({ code: a, status: 'paused' }); s.deleteTask(a); });
      else if (value === 'done') { e.status(a, 'ready'); e.withStore((s) => s.completeTask(a, e.git('rev-parse', 'HEAD').trim())); }
      else e.status(a, value);
      const before = e.dump();
      assert.equal(e.prompt(), false, value);
      assert.deepEqual(e.dump(), before, value);
    }
  },

  // 종료하기 전에 연결이 끊긴 태스크는 다시 진행 중이 되어도 이 세션의 것으로 보지 않는다.
  'a task released before the end is not linked again'() {
    const e = repo('released');
    const [a, b] = [e.task('먼저 작업'), e.task('나중 작업')];
    e.link(a, SESSION);
    e.status(a, 'paused');
    e.end();
    e.status(a, 'in_progress');
    assert.equal(e.prompt(), false);
    // 여러 태스크를 오갔으면 마지막에 연결된 태스크로만 돌아간다.
    e.link(a, SESSION);
    e.link(b, SESSION);
    e.end();
    assert.ok(e.prompt());
    assert.deepEqual([e.links(a)[0][1], e.links(b)[0]], ['closed', ['resume', 'open']]);
  },

  'other events change nothing'() {
    const e = repo('noop');
    const a = e.task('작업');
    let before = e.dump();
    assert.equal(e.prompt(), false, '연결된 적 없는 세션');
    assert.deepEqual(e.dump(), before);
    e.link(a, SESSION);
    before = e.dump();
    assert.equal(e.prompt(), false, '열려 있는 세션');
    assert.deepEqual(e.dump(), before);
    e.end();
    before = e.dump();
    assert.equal(e.send(SESSION, { tool_name: 'Bash', tool_input: { command: 'late' } }), false, '종료 뒤 늦게 온 도구 이벤트');
    assert.equal(e.send('s2', { hook_event_name: 'UserPromptSubmit', prompt: '계속' }), false, '다른 세션');
    assert.equal(report('claude-code', { session_id: SESSION, hook_event_name: 'UserPromptSubmit', prompt: '계속' }, e.dir), false, 'cwd 없음');
    assert.deepEqual(e.dump(), before);
  },

  'every agent resumes, and the prompt text is not stored'() {
    const e = repo('agents');
    const a = e.task('작업');
    const agents = [['claude-code', 'PostToolUse', 'Bash', 'UserPromptSubmit'], ['codex', 'PostToolUse', 'Bash', 'UserPromptSubmit'],
      ['gemini-cli', 'AfterTool', 'run_shell_command', 'BeforeAgent']];
    for (const [agent, post, tool, submit] of agents) {
      const send = (payload) => report(agent, { session_id: 'id-' + agent, cwd: e.dir, ...payload }, e.dir);
      assert.ok(send({ hook_event_name: post, tool_name: tool, tool_response: {},
        tool_input: { command: `acm task update ${a} --status=in_progress` } }), agent);
      assert.ok(send({ hook_event_name: 'SessionEnd' }), agent);
      const run = spawnSync(process.execPath, [CLI, 'hook', agent], { cwd: e.dir, encoding: 'utf-8',
        input: JSON.stringify({ session_id: 'id-' + agent, cwd: e.dir, hook_event_name: submit, prompt: 'private-prompt' }) });
      assert.deepEqual([run.status, run.stdout.trim()], [0, '{}'], agent);
      assert.deepEqual(e.links(a)[0], ['resume', 'open'], agent);
    }
    assert.ok(!JSON.stringify(e.dump()).includes('private-prompt'));
  },
});
