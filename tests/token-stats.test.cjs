/**
 * tests/token-stats.test.cjs
 *
 * acm stats --tokens (세션 기록 기반 ACM 토큰 오버헤드 측정) 검증 스위트.
 * - 분류: 셸 명령(실행 경로·heredoc·따옴표 제외), MCP, Read, 지시문 블록 추출
 * - 분석: message.id 중복 제거, 문자 비율 배분, 재읽기 횟수 가중, 출력 비용, 기반 추정
 * - 컴팩션: compact_boundary 표식과 컨텍스트 급감 경계, sidechain·synthetic 제외
 * - 실행: 디렉터리 해석, 필터(since/until/last/session), 길이 구간, CLI 텍스트·JSON·오류
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { spawnSync } = require('child_process');

const ts = require('../scripts/acm/token-stats.cjs');
const { createTranslator } = require('../scripts/acm/i18n.cjs');

const ROOT_DIR = path.resolve(__dirname, '..');
const BIN = path.join(ROOT_DIR, 'bin', 'agent-context-memory.js');

console.log('=== Starting Token Stats Tests ===');

function closeTo(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${message}: expected ${expected}, got ${actual}`);
}

function assistant(id, usage, content, extra = {}) {
  return {
    type: 'assistant',
    timestamp: extra.timestamp || '2026-12-01T00:00:00.000Z',
    sessionId: 'sess',
    isSidechain: Boolean(extra.isSidechain),
    message: {
      id,
      model: extra.model || 'claude-test',
      usage: {
        input_tokens: usage.input || 0,
        cache_creation_input_tokens: usage.cacheWrite || 0,
        cache_read_input_tokens: usage.cacheRead || 0,
        output_tokens: usage.output || 0,
      },
      content,
    },
  };
}

function toolResult(toolUseId, text, extra = {}) {
  return {
    type: 'user',
    timestamp: extra.timestamp || '2026-12-01T00:00:01.000Z',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text }] },
  };
}

function toolUseChars(name, input) {
  return name.length + JSON.stringify(input).length;
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-token-stats-'));

try {
  // -------------------------------------------------------------------------
  // 1. 분류
  // -------------------------------------------------------------------------
  const shellCases = [
    ['cd "d:/x" && grep -n "acm stats" a.cjs', null],
    ["node - <<'EOF'\nconst a = 1;\nacm cloud branch list\nEOF\necho done", null],
    ['node "D:/Work Folder/agent-context-memory/bin/agent-context-memory.js" cloud branch list', 'acm cloud branch'],
    ['node bin/agent-context-memory.js task update TSK-1 --status=ready && acm commit', 'acm commit'],
    ['npx -y agent-context-memory task show TSK-1', 'acm task show'],
    ['node .agents/acm/runtime/acm-db-cli.cjs task list --json', 'acm task list'],
    ['acm search "keyword"', 'acm search'],
    ['git commit -m "fix: acm commit flow"', null],
    ['cat .agents/acm/ACM_GOVERNANCE.md | head -90', 'ACM_GOVERNANCE.md read'],
    ['Get-Content ".agents/acm/ACM_GOVERNANCE.md" -TotalCount 12', 'ACM_GOVERNANCE.md read'],
    ['head -9 acm-template/locales/ko/.agents/acm/ACM_GOVERNANCE.md', null],
    ["$x = @'\nacm commit\n'@; echo $x", null],
  ];
  for (const [command, expectedKey] of shellCases) {
    const result = ts.classifyShellCommand(command);
    assert.strictEqual(result ? result.key : null, expectedKey, `classifyShellCommand(${JSON.stringify(command)})`);
  }
  assert.strictEqual(ts.classifyShellCommand('acm commit').category, 'commit');
  assert.strictEqual(ts.classifyShellCommand('acm task list').category, 'task_cli');
  assert.strictEqual(ts.classifyShellCommand('acm status --compact').category, 'cli_other');
  assert.strictEqual(
    ts.classifyShellCommand('cat .agents/acm/ACM_GOVERNANCE.md && acm task list').category,
    'governance',
    'governance outranks task CLI in one command'
  );

  assert.deepStrictEqual(ts.classifyToolUse('mcp__agent-context-memory__acm_task_upsert', {}), {
    category: 'mcp',
    key: 'acm_task_upsert',
  });
  assert.strictEqual(ts.classifyToolUse('mcp__other__tool', {}), null);
  assert.strictEqual(ts.classifyToolUse('ToolSearch', { query: 'select:mcp__agent-context-memory__acm_status' }).category, 'mcp');
  assert.strictEqual(ts.classifyToolUse('ToolSearch', { query: 'select:Read' }), null);
  assert.strictEqual(ts.classifyToolUse('Read', { file_path: 'd:\\w\\.agents\\acm\\ACM_GOVERNANCE.md' }).category, 'governance');
  assert.strictEqual(ts.classifyToolUse('Read', { file_path: 'd:\\w\\acm-template\\.agents\\acm\\ACM_GOVERNANCE.md' }), null);
  assert.strictEqual(ts.classifyToolUse('PowerShell', { command: 'acm task show TSK-1' }).key, 'acm task show');
  console.log('[PASS] shell/MCP/Read classification ignores heredocs, quoted text, and template copies');

  const pointer = '# Agent Context Memory (ACM) Pointer\n- [Activation Guard] a\n- [Mandatory Read] b';
  const instructionsText = `Contents of AGENTS.md:\n\n${pointer}\n---\n\n# Project Execution Rules\n- rule\n`;
  // 블록은 끝 줄바꿈까지 포함한다
  const pointerChars = pointer.length + 1;
  assert.strictEqual(ts.measureInstructionAcmChars(instructionsText), pointerChars);
  const koPointer = '# Agent Context Memory (ACM) 열람 규칙\n- 가드';
  assert.strictEqual(ts.measureInstructionAcmChars(`${koPointer}\n# Project\n`), koPointer.length + 1);
  const legacyBlock = '# Context Memory & Execution Guardrails (STRICT)\n1. a\n2. b';
  assert.strictEqual(ts.measureInstructionAcmChars(`${legacyBlock}\nContents of other.md:\n`), legacyBlock.length + 1);
  assert.strictEqual(ts.measureInstructionAcmChars('# Something else\n- x'), 0);
  const mcpBlock = '## agent-context-memory\nAgent Context Memory (ACM) MCP server is connected.';
  const mcpText = `<system-reminder>\n# MCP Server Instructions\n\n${mcpBlock}\n\n## other-server\nOther.\n</system-reminder>`;
  assert.strictEqual(ts.measureMcpInstructionChars(mcpText), mcpBlock.length + 1, 'block runs to the next server heading');
  console.log('[PASS] entry pointer and MCP instruction blocks are measured');

  // -------------------------------------------------------------------------
  // 2. 단일 세션 분석: 중복 제거, 문자 비율 배분, 재읽기, 출력 비용, 기반 추정
  // -------------------------------------------------------------------------
  const govCommand = 'cat .agents/acm/ACM_GOVERNANCE.md';
  const govInput = { command: govCommand };
  const upsertInput = { code: 'TSK-1', status: 'in_progress' };
  const records = [
    {
      type: 'attachment',
      timestamp: '2026-12-01T00:00:00.000Z',
      attachment: { type: 'instructions' },
      rendered: [{ content: `<system-reminder>\n${instructionsText}</system-reminder>` }],
    },
    { type: 'attachment', attachment: { type: 'prompt_snapshot', systemPrompt: ['x'.repeat(5000)] } },
    { type: 'user', message: { role: 'user', content: 'start' } },
    // 호출 1: 블록별 레코드 2개(같은 message.id)
    assistant('m1', { cacheWrite: 1000, output: 100 }, [{ type: 'text', text: 'x'.repeat(60) }]),
    assistant('m1', { cacheWrite: 1000, output: 100 }, [{ type: 'tool_use', id: 't1', name: 'Bash', input: govInput }]),
    toolResult('t1', 'G'.repeat(400)),
    // 호출 2
    assistant('m2', { cacheWrite: 1000, cacheRead: 1000, output: 50 }, [
      { type: 'tool_use', id: 't2', name: 'mcp__agent-context-memory__acm_task_upsert', input: upsertInput },
    ]),
    toolResult('t2', 'R'.repeat(200)),
    // sidechain·synthetic 레코드는 호출로 세지 않는다
    assistant('side', { cacheWrite: 99999, output: 999 }, [{ type: 'text', text: 'side' }], { isSidechain: true }),
    assistant('syn', { output: 0 }, [{ type: 'text', text: 'y'.repeat(40) }], { model: '<synthetic>' }),
    // 호출 3
    assistant('m3', { cacheWrite: 500, cacheRead: 2000, output: 10 }, [{ type: 'text', text: 'done' }], {
      timestamp: '2026-12-01T00:05:00.000Z',
    }),
  ];
  const session = ts.analyzeSessionRecords(records, { sessionId: 'sess' });
  assert.strictEqual(session.calls, 3, 'calls are deduplicated by message.id and exclude sidechain/synthetic');
  assert.strictEqual(session.compactions, 0);
  assert.strictEqual(session.startedAt, '2026-12-01T00:00:00.000Z');
  assert.strictEqual(session.endedAt, '2026-12-01T00:05:00.000Z');
  closeTo(session.weightedCost, 2 * 1000 + 5 * 100 + (2 * 1000 + 0.1 * 1000 + 5 * 50) + (2 * 500 + 0.1 * 2000 + 5 * 10), 'weighted cost');

  const govToolChars = toolUseChars('Bash', govInput);
  const upsertChars = toolUseChars('mcp__agent-context-memory__acm_task_upsert', upsertInput);
  // 호출 2 증가분 1000: [text 60, governance tool_use, governance result 400], 재읽기 1회
  const seg2 = 60 + govToolChars + 400;
  const govContextTokens = (1000 * (govToolChars + 400)) / seg2;
  const govOutputTokens = (100 * govToolChars) / (60 + govToolChars);
  closeTo(session.categories.governance.tokens, govContextTokens + govOutputTokens, 'governance tokens');
  closeTo(
    session.categories.governance.cost,
    govContextTokens * (2 + 0.1 * 1) + govOutputTokens * 5,
    'governance cost uses cache write + reads until session end + output weight'
  );
  assert.strictEqual(session.categories.governance.count, 1, 'one governance invocation');
  // 호출 3 증가분 500: [synthetic text 40, mcp tool_use, mcp result 200], 재읽기 0회 / 호출 2 출력 전체가 mcp tool_use
  const seg3 = 40 + upsertChars + 200;
  const mcpContextTokens = (500 * (upsertChars + 200)) / seg3;
  closeTo(session.categories.mcp.cost, mcpContextTokens * 2 + 50 * 5, 'mcp cost');
  assert.strictEqual(session.commands.acm_task_upsert.count, 1);
  // 기반 추정: 포인터 문자 x 세션 토큰/문자 비율, 재읽기 2회
  const tokensPerChar = (1000 + 500) / (seg2 + seg3);
  closeTo(session.tokensPerChar, tokensPerChar, 'tokens per char from non-base deltas');
  closeTo(session.categories.instructions.tokens, pointerChars * tokensPerChar, 'pointer tokens estimated');
  closeTo(session.categories.instructions.cost, pointerChars * tokensPerChar * (2 + 0.1 * 2), 'pointer cost');
  assert.strictEqual(session.categories.instructions.count, 1);
  closeTo(
    session.acmRatio,
    ts.ACM_CATEGORIES.reduce((acc, cat) => acc + session.categories[cat].cost, 0) / session.weightedCost,
    'acm ratio'
  );
  console.log('[PASS] growth split by character share with cache re-read and output weights');

  const weighted = ts.analyzeSessionRecords(records, { weights: { input: 1, cacheWrite: 1, cacheRead: 1, output: 1 } });
  closeTo(weighted.weightedCost, 1000 + 100 + 1000 + 1000 + 50 + 500 + 2000 + 10, 'custom weights apply to total');
  console.log('[PASS] custom weights');

  // -------------------------------------------------------------------------
  // 3. 컴팩션 경계
  // -------------------------------------------------------------------------
  function compactionRecords(withMarker) {
    const recs = [
      assistant('c1', { cacheWrite: 10000 }, [{ type: 'tool_use', id: 'k1', name: 'Bash', input: { command: 'acm task list' } }]),
      toolResult('k1', 'L'.repeat(100)),
      assistant('c2', { cacheWrite: 2000, cacheRead: 10000 }, [{ type: 'tool_use', id: 'k2', name: 'Bash', input: { command: 'acm task show TSK-1' } }]),
      toolResult('k2', 'S'.repeat(100)),
    ];
    if (withMarker) {
      recs.push({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-12-01T01:00:00.000Z' });
      recs.push({ type: 'user', isCompactSummary: true, message: { role: 'user', content: 'summary' } });
      // 표식이 있으면 급감하지 않아도 경계로 본다
      recs.push(assistant('c3', { cacheWrite: 9000 }, [{ type: 'text', text: 'after' }]));
    } else {
      recs.push(assistant('c3', { cacheWrite: 4000 }, [{ type: 'text', text: 'after' }]));
    }
    recs.push({ type: 'user', message: { role: 'user', content: 'next' } });
    recs.push(assistant('c4', { cacheWrite: 100, cacheRead: withMarker ? 9000 : 4000 }, [{ type: 'text', text: 'end' }]));
    return recs;
  }
  for (const withMarker of [true, false]) {
    const s = ts.analyzeSessionRecords(compactionRecords(withMarker));
    assert.strictEqual(s.calls, 4);
    assert.strictEqual(s.compactions, 1, `compaction detected (marker=${withMarker})`);
    // 호출 2 증가분 2000은 전부 task show(tool_use는 호출 1 출력분 'acm task list' + 결과)이며 다음 호출이 경계라 재읽기 0회
    closeTo(s.commands['acm task list'].cost, 2000 * 2, `reads reset at compaction (marker=${withMarker})`);
    // 경계 직후 호출에는 증가분 배분이 없다: 표식이 있으면 경계 이전 내용은 버려지고,
    // 급감으로 감지되면 기반 세그먼트로서 토큰/문자 비율 추정치만 남는다.
    const showChars = toolUseChars('Bash', { command: 'acm task show TSK-1' }) + 100;
    const expectedShow = withMarker ? 0 : showChars * s.tokensPerChar;
    closeTo(s.commands['acm task show'].tokens, expectedShow, `post-compaction content is not growth (marker=${withMarker})`);
  }
  console.log('[PASS] compaction boundaries from markers and context drops reset re-reads');

  // -------------------------------------------------------------------------
  // 4. 디렉터리 해석과 실행
  // -------------------------------------------------------------------------
  assert.strictEqual(ts.encodeProjectDirName('d:\\Work Folder\\agent-context-memory'), 'd--Work-Folder-agent-context-memory');
  const projectsDir = path.join(tempRoot, 'projects');
  const workspace = path.join(tempRoot, 'My Work');
  fs.mkdirSync(workspace, { recursive: true });
  const encoded = ts.encodeProjectDirName(path.resolve(workspace));
  const sessionsDir = path.join(projectsDir, encoded.toUpperCase() === encoded ? encoded : encoded.toUpperCase());
  fs.mkdirSync(sessionsDir, { recursive: true });
  const resolvedDir = ts.resolveSessionsDir(workspace, { projectsDir });
  assert.strictEqual(resolvedDir.toLowerCase(), sessionsDir.toLowerCase(), 'project directory is matched case-insensitively');
  assert.ok(fs.existsSync(resolvedDir));
  assert.strictEqual(ts.resolveSessionsDir(workspace, { sessionsDir: '/explicit' }), path.resolve('/explicit'));
  assert.strictEqual(
    ts.resolveClaudeProjectsDir({ CLAUDE_CONFIG_DIR: path.join(tempRoot, 'cfg') }),
    path.join(tempRoot, 'cfg', 'projects')
  );

  function writeSession(name, startIso, callCount) {
    const lines = [];
    let ctx = 1000;
    for (let i = 0; i < callCount; i++) {
      const id = `${name}-${i}`;
      lines.push(
        assistant(id, { cacheWrite: i === 0 ? ctx : 100, cacheRead: i === 0 ? 0 : ctx, output: 10 }, [
          { type: 'tool_use', id: `${id}-t`, name: 'Bash', input: { command: 'acm task list' } },
        ], { timestamp: new Date(Date.parse(startIso) + i * 1000).toISOString() })
      );
      lines.push(toolResult(`${id}-t`, 'x'.repeat(50)));
      if (i > 0) ctx += 100;
    }
    fs.writeFileSync(path.join(sessionsDir, `${name}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n{broken', 'utf-8');
  }
  writeSession('aaaa1111', '2026-11-01T10:00:00.000Z', 3);
  writeSession('bbbb2222', '2026-11-10T10:00:00.000Z', 12);
  writeSession('cccc3333', '2026-11-20T10:00:00.000Z', 60);
  fs.writeFileSync(path.join(sessionsDir, 'empty.jsonl'), '', 'utf-8');
  fs.mkdirSync(path.join(sessionsDir, 'aaaa1111', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(sessionsDir, 'aaaa1111', 'subagents', 'agent.jsonl'), '', 'utf-8');

  const all = ts.runTokenStats({ cwd: workspace, projectsDir });
  assert.strictEqual(all.sessionsDir.toLowerCase(), sessionsDir.toLowerCase());
  assert.deepStrictEqual(all.sessions.map((s) => s.sessionId), ['aaaa1111', 'bbbb2222', 'cccc3333'], 'sorted by start, empty skipped');
  assert.strictEqual(all.summary.calls, 75);
  const bucketMap = Object.fromEntries(all.summary.buckets.map((b) => [b.key, b.sessions]));
  assert.deepStrictEqual(bucketMap, { '1-10': 1, '11-50': 1, '51-100': 1, '101+': 0 });
  assert.ok(all.summary.categories.task_cli.ratio > 0);
  assert.strictEqual(all.summary.commands[0].key, 'acm task list');

  const since = ts.runTokenStats({ cwd: workspace, projectsDir, since: '2026-11-10' });
  assert.deepStrictEqual(since.sessions.map((s) => s.sessionId), ['bbbb2222', 'cccc3333']);
  const until = ts.runTokenStats({ cwd: workspace, projectsDir, until: '2026-11-10' });
  assert.deepStrictEqual(until.sessions.map((s) => s.sessionId), ['aaaa1111', 'bbbb2222'], 'date-only until includes the day');
  const last = ts.runTokenStats({ cwd: workspace, projectsDir, last: '1' });
  assert.deepStrictEqual(last.sessions.map((s) => s.sessionId), ['cccc3333']);
  const one = ts.runTokenStats({ cwd: workspace, projectsDir, session: 'bbbb' });
  assert.deepStrictEqual(one.sessions.map((s) => s.sessionId), ['bbbb2222'], 'session id prefix');
  const byPath = ts.runTokenStats({ cwd: tempRoot, session: path.join(sessionsDir, 'aaaa1111.jsonl') });
  assert.deepStrictEqual(byPath.sessions.map((s) => s.sessionId), ['aaaa1111'], 'session file path works without project dir');

  assert.throws(() => ts.runTokenStats({ cwd: workspace, projectsDir, weights: '1,2' }), (err) => err.code === 'INVALID_WEIGHTS');
  assert.throws(() => ts.runTokenStats({ cwd: workspace, projectsDir, since: 'yesterday' }), (err) => err.code === 'INVALID_DATE');
  assert.throws(() => ts.runTokenStats({ cwd: workspace, projectsDir, last: '0' }), (err) => err.code === 'INVALID_INT');
  assert.throws(() => ts.runTokenStats({ cwd: path.join(tempRoot, 'nowhere'), projectsDir }), (err) => err.code === 'SESSIONS_DIR_NOT_FOUND');
  assert.deepStrictEqual(ts.parseWeights('1, 2, 0.5, 4'), { input: 1, cacheWrite: 2, cacheRead: 0.5, output: 4 });
  console.log('[PASS] directory resolution, filters, length buckets, and option validation');

  for (const lang of ['en', 'ko']) {
    const lines = ts.buildTokenReportLines(all, createTranslator(lang));
    const text = lines.join('\n');
    assert.ok(!/\{\{|dbCli\./.test(text), `all ${lang} report keys resolve`);
    assert.ok(text.includes('acm task list'));
    assert.strictEqual(lines.filter((l) => l.includes('aaaa1111')).length, 1);
    const empty = ts.buildTokenReportLines(ts.runTokenStats({ cwd: workspace, projectsDir, since: '2027-01-01' }), createTranslator(lang));
    assert.strictEqual(empty.length, 1);
  }
  console.log('[PASS] text report renders in en/ko');

  // -------------------------------------------------------------------------
  // 5. CLI 경유 (ACM 미설치 디렉터리에서도 동작)
  // -------------------------------------------------------------------------
  const env = { ...process.env, CLAUDE_CONFIG_DIR: tempRoot, ACM_LANG: '' };
  const jsonRun = spawnSync(process.execPath, [BIN, 'stats', '--tokens', '--json', '--last', '2', '--top', '1'], {
    cwd: workspace,
    env,
    encoding: 'utf-8',
  });
  assert.strictEqual(jsonRun.status, 0, jsonRun.stderr);
  const payload = JSON.parse(jsonRun.stdout);
  assert.strictEqual(payload.ok, true);
  assert.strictEqual(payload.sessions.length, 2, 'space-separated --last value is parsed');
  assert.strictEqual(payload.summary.commands.length, 1, 'space-separated --top value is parsed');
  assert.ok(!fs.existsSync(path.join(workspace, '.agents')), 'token stats never creates ACM files');

  const textRun = spawnSync(process.execPath, [BIN, 'stats', '--tokens', '--lang=en', `--sessions-dir=${sessionsDir}`], {
    cwd: tempRoot,
    env,
    encoding: 'utf-8',
  });
  assert.strictEqual(textRun.status, 0, textRun.stderr);
  assert.ok(textRun.stdout.includes('[ACM Token Overhead] sessions=3'), textRun.stdout);

  const badRun = spawnSync(process.execPath, [BIN, 'stats', '--tokens', '--lang=en', '--weights=a,b,c,d'], {
    cwd: workspace,
    env,
    encoding: 'utf-8',
  });
  assert.strictEqual(badRun.status, 1);
  assert.ok(badRun.stderr.includes('--weights'), badRun.stderr);

  const missingRun = spawnSync(process.execPath, [BIN, 'stats', '--tokens', '--json', `--sessions-dir=${path.join(tempRoot, 'missing')}`], {
    cwd: workspace,
    env,
    encoding: 'utf-8',
  });
  assert.strictEqual(missingRun.status, 1);
  assert.strictEqual(JSON.parse(missingRun.stderr).ok, false);

  const helpRun = spawnSync(process.execPath, [BIN, 'stats', '--help', '--lang=en'], { cwd: workspace, env, encoding: 'utf-8' });
  assert.strictEqual(helpRun.status, 0);
  assert.ok(helpRun.stdout.includes('--tokens'));
  console.log('[PASS] CLI runs outside ACM workspaces with JSON, text, and error output');

  console.log('=== Token Stats Tests Passed ===');
} finally {
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  } catch (_) {}
}
