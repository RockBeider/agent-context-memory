/**
 * tests/mcp-server.test.cjs
 *
 * End-to-end stdio JSON-RPC 2.0 test suite for `acm mcp` (scripts/mcp-server.cjs).
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');
const readline = require('readline');
const vm = require('vm');
const { PassThrough } = require('stream');
const { pathToFileURL } = require('url');
const { spawn, spawnSync } = require('child_process');

console.log('=== Starting Agent Context Memory Stdio MCP Server E2E Tests ===');

const {
  ROOT_DIR,
  CLI_PATH,
  FAST_GIT_ENV,
  cloneGitRepoFast,
  pushLocalBranchFast,
  runGitFast,
  runCliSpawn,
  runAcmInProcess,
} = require('./helpers/test-env.cjs');
const { resolveGitRefInGitDirFast } = require('../scripts/acm/check-git.cjs');
const { buildMcpConfigSnippets, createMcpServer } = require('../scripts/acm/mcp-server.cjs');
const { syncIdePlugins, syncExistingIdePlugins } = require('../scripts/acm/ide-plugin-sync.cjs');

const MCP_SERVER_PATH = path.join(ROOT_DIR, 'scripts', 'acm', 'mcp-server.cjs');

function runGit(args, cwd) {
  return runGitFast(cwd, args);
}

function createMcpClient(proc, onServerRequest = null) {
  const pending = new Map();
  const nullIdWaiters = [];
  const stderrChunks = [];

  proc.stderr.on('data', (chunk) => {
    stderrChunks.push(chunk.toString('utf-8'));
  });

  const rl = readline.createInterface({
    input: proc.stdout,
    crlfDelay: Infinity,
  });

  rl.on('line', (line) => {
    const trimmed = String(line || '').trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`MCP server emitted non-JSON line on stdout: ${trimmed}\n${err.message}`);
    }

    if (typeof msg.method === 'string' && msg.id !== undefined) {
      Promise.resolve()
        .then(() => (typeof onServerRequest === 'function' ? onServerRequest(msg) : {}))
        .then((result) => {
          proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: result || {} })}\n`);
        })
        .catch((err) => {
          proc.stdin.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: err.message } })}\n`
          );
        });
      return;
    }

    if (msg.id === null && nullIdWaiters.length > 0) {
      const waiter = nullIdWaiters.shift();
      clearTimeout(waiter.timer);
      waiter.resolve(msg);
      return;
    }

    if (msg.id !== undefined && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      entry.resolve(msg);
    }
  });

  function sendRequest(method, params, id, timeoutMs = 120000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout waiting for response id=${id} method=${method}\nstderr: ${stderrChunks.join('')}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  function sendNotification(method, params) {
    proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  function sendRawLineAndAwaitNullId(rawLine, timeoutMs = 120000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timeout waiting for id=null error response\nstderr: ${stderrChunks.join('')}`));
      }, timeoutMs);
      nullIdWaiters.push({ resolve, reject, timer });
      proc.stdin.write(`${rawLine}\n`);
    });
  }

  async function close() {
    rl.close();
    const exitPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        proc.kill();
        reject(new Error(`Timeout waiting for MCP server process exit\nstderr: ${stderrChunks.join('')}`));
      }, 120000);
      proc.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    proc.stdin.end();
    return exitPromise;
  }

  return {
    sendRequest,
    sendNotification,
    sendRawLineAndAwaitNullId,
    close,
    getStderr: () => stderrChunks.join(''),
  };
}

function parseToolPayload(resp) {
  assert.ok(resp && resp.result, `Expected result payload, got: ${JSON.stringify(resp)}`);
  assert.ok(Array.isArray(resp.result.content) && resp.result.content.length > 0, 'Missing tool content array');
  return JSON.parse(resp.result.content[0].text);
}

/**
 * 보조 MCP 세션(roots, plugin cwd, 재시작 복구)을 인메모리 PassThrough 스트림으로 구동한다.
 */
function createInMemoryMcpClient({ rootDir, acmHome, onServerRequest = null }) {
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();
  const errStream = new PassThrough();

  const hadPrevHome = Object.prototype.hasOwnProperty.call(process.env, 'ACM_HOME');
  const prevHome = process.env.ACM_HOME;
  if (acmHome !== undefined && acmHome !== null) {
    process.env.ACM_HOME = acmHome;
  }

  const server = createMcpServer({
    rootDir,
    input: clientToServer,
    output: serverToClient,
    errStream,
  });

  const fakeProc = {
    stdin: clientToServer,
    stdout: serverToClient,
    stderr: errStream,
    kill: () => {
      if (!clientToServer.writableEnded) clientToServer.end();
    },
    once: (ev, cb) => {
      if (ev === 'exit') {
        server.done.then((code) => cb(code), () => cb(1));
      }
    },
  };

  const client = createMcpClient(fakeProc, onServerRequest);
  const origClose = client.close.bind(client);
  client.close = async () => {
    try {
      return await origClose();
    } finally {
      if (hadPrevHome) {
        process.env.ACM_HOME = prevHome;
      } else {
        delete process.env.ACM_HOME;
      }
    }
  };

  return client;
}

async function runTests() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-mcp-e2e-'));
  const remoteDir = path.join(tempRoot, 'remote.git');
  const repoDir = path.join(tempRoot, 'repo');
  let activeProc = null;

  try {
    // 1. CLI --help & --print-config checks
    console.log('[Stage 1] Verify acm mcp --help and --print-config');
    const helpRes = runCliSpawn(['mcp', '--help'], ROOT_DIR);
    assert.strictEqual(helpRes.status, 0, `mcp --help failed: ${helpRes.stderr || helpRes.stdout}`);
    assert.ok(helpRes.stdout.includes('--print-config'), 'mcp --help missing --print-config');

    const printCfgRes = runCliSpawn(['mcp', '--print-config', '--json'], ROOT_DIR);
    assert.strictEqual(printCfgRes.status, 0, `mcp --print-config --json failed: ${printCfgRes.stderr || printCfgRes.stdout}`);
    const snippets = JSON.parse(printCfgRes.stdout);
    assert.ok(
      snippets.recommendedNpx &&
        snippets.recommendedNpx.mcpServers &&
        snippets.recommendedNpx.mcpServers['agent-context-memory'] &&
        snippets.recommendedNpx.mcpServers['agent-context-memory'].args.includes('agent-context-memory@latest') &&
        snippets.recommendedNpx.mcpServers['agent-context-memory'].args.includes('mcp'),
      'Invalid recommendedNpx config snippet (expected agent-context-memory@latest)'
    );
    assert.ok(
      snippets.localNodeScript &&
        snippets.localNodeScript.mcpServers &&
        snippets.localNodeScript.mcpServers['agent-context-memory'] &&
        snippets.localNodeScript.mcpServers['agent-context-memory'].args[0].endsWith('/scripts/acm/mcp-server.cjs'),
      'Invalid localNodeScript config snippet in source repo (expected scripts/acm/mcp-server.cjs fallback)'
    );

    const hostSnippets = buildMcpConfigSnippets(tempRoot);
    assert.ok(
      hostSnippets.globalCli &&
        hostSnippets.globalCli.mcpServers &&
        hostSnippets.globalCli.mcpServers['agent-context-memory'] &&
        hostSnippets.globalCli.mcpServers['agent-context-memory'].command === 'acm',
      'Invalid globalCli config snippet for host project'
    );
    assert.ok(
      hostSnippets.localNodeScript &&
        hostSnippets.localNodeScript.mcpServers &&
        hostSnippets.localNodeScript.mcpServers['agent-context-memory'] &&
        hostSnippets.localNodeScript.mcpServers['agent-context-memory'].args[0].endsWith('/scripts/acm/mcp-server.cjs'),
      'Invalid localNodeScript config snippet for global-mode host project (expected package bundle scripts/acm/mcp-server.cjs)'
    );
    assert.ok(
      snippets.globalMultiWorkspace &&
        snippets.globalMultiWorkspace.mcpServers &&
        snippets.globalMultiWorkspace.mcpServers['agent-context-memory'] &&
        snippets.globalMultiWorkspace.mcpServers['agent-context-memory'].args.includes('agent-context-memory@latest') &&
        snippets.globalMultiWorkspace.mcpServers['agent-context-memory'].args.includes('mcp') &&
        !snippets.globalMultiWorkspace.mcpServers['agent-context-memory'].env,
      'Invalid globalMultiWorkspace config snippet (expected agent-context-memory@latest)'
    );
    assert.ok(
      snippets.vscodeProject &&
        snippets.vscodeProject.servers &&
        snippets.vscodeProject.servers['agent-context-memory'] &&
        snippets.vscodeProject.servers['agent-context-memory'].type === 'stdio' &&
        snippets.vscodeProject.servers['agent-context-memory'].args.includes('agent-context-memory@latest'),
      'Invalid vscodeProject config snippet (expected servers[].type=stdio)'
    );

    const printHumanRes = spawnSync(process.execPath, [MCP_SERVER_PATH, '--print-config'], {
      cwd: ROOT_DIR,
      encoding: 'utf-8',
      shell: false,
    });
    assert.strictEqual(printHumanRes.status, 0, 'mcp --print-config failed');
    assert.ok(printHumanRes.stdout.includes('mcpServers'), 'mcp --print-config output missing mcpServers');
    console.log('[PASS] acm mcp --help and --print-config verified.');

    // 2. Initialize bare Git remote + host SQLite workspace
    console.log('[Stage 2] Setup temp Git repo + bare remote and initialize ACM SQLite workspace');
    fs.mkdirSync(remoteDir, { recursive: true });
    runGit(['init', '-q', '--bare'], remoteDir);
    fs.writeFileSync(path.join(remoteDir, 'HEAD'), 'ref: refs/heads/main\n', 'utf-8');
    cloneGitRepoFast(remoteDir, repoDir, { branch: 'main' });
    fs.writeFileSync(
      path.join(repoDir, 'package.json'),
      JSON.stringify({ name: 'mcp-host-app', version: '1.0.0', scripts: {} }, null, 2)
    );
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# MCP Host App\n');
    runGit(['add', '.'], repoDir);
    runGit(['commit', '-q', '-m', 'chore: initial commit'], repoDir);
    pushLocalBranchFast(repoDir, 'origin', 'HEAD');

    const initRes = await runAcmInProcess(
      ['init', '--force', '--non-interactive', '--storage=sqlite'],
      repoDir
    );
    assert.strictEqual(initRes.status, 0, `init failed: ${initRes.stderr || initRes.stdout}`);
    assert.ok(fs.existsSync(path.join(repoDir, '.agents', 'acm', 'local', 'memory.db')), 'SQLite DB missing after init');
    const mcpCfg = JSON.parse(fs.readFileSync(path.join(repoDir, '.agents', 'acm', 'config.json'), 'utf-8'));
    assert.strictEqual(mcpCfg.storage.markdownProjection, false, 'Default sqlite MCP repo should disable markdownProjection');
    assert.ok(!fs.existsSync(path.join(repoDir, '.agents', 'acm', 'task', 'task.md')), 'Default sqlite init must not create task.md');

    // 3. Spawn stdio MCP server and test full JSON-RPC 2.0 protocol + all registered tools
    console.log('[Stage 3] Spawn stdio MCP server (`acm mcp`) and test JSON-RPC lifecycle + all registered tools');
    const acmHomeDir = path.join(tempRoot, 'acm-home');
    const proc = spawn(process.execPath, [CLI_PATH, 'mcp'], {
      cwd: repoDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      env: { ...process.env, ...FAST_GIT_ENV, ACM_HOME: acmHomeDir },
    });
    activeProc = proc;
    const client = createMcpClient(proc);

    // 3-1. initialize + notifications/initialized + ping
    const initRpc = await client.sendRequest(
      'initialize',
      { protocolVersion: '2024-11-05', clientInfo: { name: 'test-client', version: '1.0' } },
      1
    );
    assert.strictEqual(initRpc.jsonrpc, '2.0');
    assert.strictEqual(initRpc.id, 1);
    assert.strictEqual(initRpc.result.serverInfo.name, 'agent-context-memory');
    assert.ok(initRpc.result.capabilities && initRpc.result.capabilities.tools, 'capabilities.tools missing');
    assert.ok(initRpc.result.capabilities && initRpc.result.capabilities.resources, 'capabilities.resources missing');
    assert.ok(
      typeof initRpc.result.instructions === 'string' &&
        initRpc.result.instructions.includes('.agents/acm/config.json'),
      'initialize result.instructions missing workspace Activation Guard pointer'
    );

    client.sendNotification('notifications/initialized', {});
    const pingRpc = await client.sendRequest('ping', {}, 2);
    assert.strictEqual(pingRpc.id, 2, 'notifications/initialized emitted unexpected response before ping');
    assert.deepStrictEqual(pingRpc.result, {});

    // 3-2. tools/list
    const listRpc = await client.sendRequest('tools/list', {}, 3);
    const toolNames = listRpc.result.tools.map((tool) => tool.name);
    const expectedTools = [
      'acm_status',
      'acm_search',
      'acm_task_list',
      'acm_session_archive',
      'acm_task_transcript',
      'acm_task_checkpoint',
      'acm_task_upsert',
      'acm_task_complete',
      'acm_task_reorder',
      'acm_task_delete',
      'acm_pattern_save',
      'acm_pattern_get',
      'acm_adr_add',
      'acm_sync',
      'acm_compact',
      'acm_viewer',
      'acm_viewer_data',
      'acm_cloud_sync',
    ];
    assert.deepStrictEqual(toolNames, expectedTools, `Tool list mismatch: ${JSON.stringify(toolNames)}`);
    for (const tool of listRpc.result.tools) {
      assert.strictEqual(tool.inputSchema.type, 'object', `Invalid schema for ${tool.name}`);
    }
    const viewerToolMeta = listRpc.result.tools.find((t) => t.name === 'acm_viewer')._meta;
    assert.strictEqual(viewerToolMeta.ui.resourceUri, 'ui://acm/viewer.html');
    const entryTypes = viewerToolMeta['com.google.antigravity/ui'].entrypoints.map((e) => e.type);
    assert.ok(entryTypes.includes('aux_pane') && entryTypes.includes('global'), 'acm_viewer missing aux_pane/global entrypoints');
    const viewerDataMeta = listRpc.result.tools.find((t) => t.name === 'acm_viewer_data')._meta;
    assert.deepStrictEqual(viewerDataMeta.ui.visibility, ['app']);
    const toolByName = (name) => listRpc.result.tools.find((t) => t.name === name);
    const cloudEnum = toolByName('acm_cloud_sync').inputSchema.properties.action.enum;
    for (const action of ['branch_switch', 'profile_list', 'profile_create', 'profile_clone', 'profile_rename',
      'profile_switch', 'profile_reset', 'profile_delete']) {
      assert.ok(cloudEnum.includes(action), `acm_cloud_sync must expose ${action}`);
    }
    const viewerEnum = toolByName('acm_viewer_data').inputSchema.properties.action.enum;
    assert.ok(viewerEnum.includes('cloud_profiles') && viewerEnum.includes('cloud_profile'));

    // 3-3. acm_status
    const statusPayload = parseToolPayload(
      await client.sendRequest('tools/call', { name: 'acm_status', arguments: {} }, 4)
    );
    assert.strictEqual(statusPayload.provider, 'sqlite');
    assert.strictEqual(statusPayload.gitAvailable, true);
    assert.strictEqual(statusPayload.stats.tasks.total, 0);
    assert.ok(statusPayload.retention && statusPayload.retention.doneTaskProjectionLimit === 50, 'Expected retention defaults in acm_status');
    assert.strictEqual(typeof statusPayload.stats.dbSizeBytes, 'number');

    // 3-4. acm_task_upsert invalid [Ready] missing 3 elements -> isError: true
    const invalidReadyResp = await client.sendRequest(
      'tools/call',
      {
        name: 'acm_task_upsert',
        arguments: { title: 'Incomplete ready task', status: 'ready' },
      },
      5
    );
    assert.strictEqual(invalidReadyResp.result.isError, true, 'Missing 3 elements should yield isError: true');

    // 3-5. acm_task_upsert valid create (with Korean text, quotes, backticks)
    const tskShortRe = /^TSK-[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/;
    const patShortRe = /^P-[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/;
    const adrShortRe = /^LOG-[ABCDEFGHJKMNPQRSTVWXYZ][0-9ABCDEFGHJKMNPQRSTVWXYZ]{5}$/;

    const upsertCreatePayload = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_task_upsert',
          arguments: {
            title: 'MCP 한글 "quoted" `backtick` task validation',
            status: 'ready',
            purpose: 'Verify stdio MCP server writes UTF-8 and projects to task.md cleanly.',
            results: ['`scripts/mcp-server.cjs`: Created JSON-RPC 2.0 stdio transport'],
            targets: ['scripts/mcp-server.cjs'],
            owner: 'agent-mcp',
          },
        },
        6
      )
    );
    assert.strictEqual(upsertCreatePayload.action, 'created');
    const taskCode = upsertCreatePayload.task.code;
    assert.ok(tskShortRe.test(taskCode), `Expected short-id task code, got: ${taskCode}`);
    assert.strictEqual(upsertCreatePayload.task.status, 'ready');
    assert.ok(
      !fs.existsSync(path.join(repoDir, '.agents', 'acm', 'task', 'task.md')),
      'acm_task_upsert should not create .agents/acm/task/task.md when markdownProjection is false'
    );

    // 3-6. acm_task_list
    const taskListPayload = parseToolPayload(
      await client.sendRequest('tools/call', { name: 'acm_task_list', arguments: { status: 'ready' } }, 7)
    );
    assert.strictEqual(taskListPayload.count, 1);
    assert.strictEqual(taskListPayload.tasks[0].code, taskCode);
    const archiveStatus = parseToolPayload(await client.sendRequest('tools/call', {
      name: 'acm_session_archive', arguments: { action: 'status' },
    }, 9120));
    assert.equal(archiveStatus.policy.mode, 'balanced');
    const transcript = parseToolPayload(await client.sendRequest('tools/call', {
      name: 'acm_task_transcript', arguments: { idOrCode: taskCode, agent: 'codex', sessionId: 'unlinked' },
    }, 9110));
    assert.equal(transcript.status, 'denied');
    const handoff = async (patch, id) => parseToolPayload(await client.sendRequest('tools/call',
      { name: 'acm_task_checkpoint', arguments: { idOrCode: taskCode, patch } }, id));
    assert.equal((await handoff({ expectedVersion: 0, remaining: '문서 확인' }, 9101)).saved, true);
    assert.equal((await handoff(undefined, 9102)).checkpoints[0].remaining, '문서 확인');
    const transfer = parseToolPayload(await client.sendRequest('tools/call',
      { name: 'acm_task_checkpoint', arguments: { idOrCode: taskCode, handoff: true } }, 9103));
    assert.match(transfer.prompt, /문서 확인/);
    assert.equal(transfer.version, 1);
    const mixed = await client.sendRequest('tools/call', { name: 'acm_task_checkpoint',
      arguments: { idOrCode: taskCode, handoff: true, patch: { expectedVersion: 1, next: '변경' } } }, 9104);
    assert.ok(mixed.result?.isError || mixed.error);

    // 3-7. acm_task_complete (via 4-char short-id prefix)
    // 실제 커밋이 아닌 SHA나 승인 없는 완료는 코드와 함께 거부되고 상태가 유지된다.
    const rejectedComplete = await client.sendRequest(
      'tools/call',
      { name: 'acm_task_complete', arguments: { idOrCode: taskCode.slice(4, 8), commitSha: 'deadbeef' } },
      8
    );
    assert.strictEqual(rejectedComplete.result.isError, true, JSON.stringify(rejectedComplete.result));
    assert.match(JSON.parse(rejectedComplete.result.content[0].text).code, /^TASK_COMPLETION_/);
    const completePayload = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_task_complete',
          arguments: {
            idOrCode: taskCode.slice(4, 8),
            commitSha: 'deadbeef',
            completionType: 'manual',
            reason: 'MCP lifecycle fixture',
            approved: true,
          },
        },
        9008
      )
    );
    assert.strictEqual(completePayload.completed, true);
    assert.strictEqual(completePayload.completionType, 'manual');
    assert.strictEqual(completePayload.task.code, taskCode);
    assert.strictEqual(completePayload.task.status, 'done');
    assert.strictEqual(completePayload.task.commitSha, 'deadbeef');
    assert.strictEqual(completePayload.task.completionReason, 'MCP lifecycle fixture');

    // 3-8. acm_pattern_save v1 + v2 supersedes + acm_pattern_get (via prefix)
    const pat1Payload = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_pattern_save',
          arguments: {
            title: 'Stdio JSON-RPC Hygiene',
            category: 'MCP',
            summary: 'Route logs strictly to stderr when running stdio MCP',
            symptom: 'stdout log corrupts JSON-RPC parser',
            solution: 'Use process.stderr.write for diagnostics',
            relatedFiles: ['scripts/mcp-server.cjs'],
            tags: ['mcp', 'stdio'],
          },
        },
        9
      )
    );
    assert.strictEqual(pat1Payload.saved, true);
    assert.ok(patShortRe.test(pat1Payload.pattern.code), `Expected short-id pattern code, got: ${pat1Payload.pattern.code}`);
    assert.strictEqual(pat1Payload.pattern.version, 1);

    const pat2Payload = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_pattern_save',
          arguments: {
            title: 'Stdio JSON-RPC Hygiene v2',
            category: 'MCP',
            summary: 'Always close sqlite connection in finally and log to stderr',
            solution: 'Wrap executeToolCall in try/finally with store.close()',
            supersedesCode: pat1Payload.pattern.code,
            tags: ['mcp', 'sqlite'],
          },
        },
        10
      )
    );
    assert.ok(patShortRe.test(pat2Payload.pattern.code));
    assert.strictEqual(pat2Payload.pattern.version, 2);
    assert.strictEqual(pat2Payload.pattern.supersedesUid, pat1Payload.pattern.uid);

    const patGetPayload = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_pattern_get', arguments: { idOrCode: pat2Payload.pattern.code.slice(2, 6) } },
        11
      )
    );
    assert.strictEqual(patGetPayload.pattern.uid, pat2Payload.pattern.uid);

    // 3-8b. acm_task_upsert knowledgeHints: in_progress -> related patterns, ready -> L2 candidates
    const hintStartPayload = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_task_upsert', arguments: { title: 'Stdio JSON-RPC hygiene follow-up', purpose: taskCode, status: 'in_progress' } },
        901
      )
    );
    assert.ok(
      hintStartPayload.knowledgeHints &&
        hintStartPayload.knowledgeHints.related.some((r) => r.kind === 'pattern') &&
        hintStartPayload.knowledgeHints.message.includes('[Related Knowledge]'),
      `in_progress upsert must return related knowledge hints: ${JSON.stringify(hintStartPayload.knowledgeHints)}`
    );
    assert.deepStrictEqual(hintStartPayload.relatedRecords[0].relations, ['references']);
    const linkedTaskDetail = parseToolPayload(await client.sendRequest('tools/call',
      { name: 'acm_task_list', arguments: { idOrCode: taskCode } }, 9011));
    assert.strictEqual(linkedTaskDetail.count, 1);
    assert.ok(linkedTaskDetail.tasks[0].relatedRecords.some(r => r.code === hintStartPayload.task.code));
    const hintReadyPayload = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_task_upsert',
          arguments: {
            idOrCode: hintStartPayload.task.code,
            status: 'ready',
            purpose: 'Root cause: stdout logs corrupted the JSON-RPC stream; fix the regression.',
            results: ['mcp-server.cjs: log to stderr only'],
            targets: ['scripts/mcp-server.cjs'],
          },
        },
        902
      )
    );
    assert.ok(
      hintReadyPayload.knowledgeHints && hintReadyPayload.knowledgeHints.candidates.pattern.candidate === true,
      'ready upsert must return a pattern candidate hint'
    );
    assert.ok(hintReadyPayload.knowledgeHints.message.includes('[L2 Candidate]'));
    const hintNonePayload = parseToolPayload(
      await client.sendRequest('tools/call', { name: 'acm_task_upsert', arguments: { title: 'Plain todo item' } }, 903)
    );
    assert.ok(!('knowledgeHints' in hintNonePayload), 'todo upsert must not include knowledgeHints');
    const hintDeleteResp = await client.sendRequest(
      'tools/call',
      { name: 'acm_task_delete', arguments: { idOrCode: hintNonePayload.task.code } },
      904
    );
    assert.ok(!hintDeleteResp.result.isError, 'cleanup of the hint todo task failed');

    const patMissingResp = await client.sendRequest(
      'tools/call',
      { name: 'acm_pattern_get', arguments: { idOrCode: 'P-99' } },
      12
    );
    assert.strictEqual(patMissingResp.result.isError, true, 'Missing pattern should yield isError: true');

    // 3-9. acm_adr_add
    const adrPayload = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_adr_add',
          arguments: {
            title: 'Zero-dependency stdio MCP transport',
            summary: 'Use Node built-in readline for newline-delimited MCP JSON-RPC',
            relatedArea: 'scripts/mcp-server.cjs',
            relatedTaskCode: taskCode,
            branch: 'main',
          },
        },
        13
      )
    );
    assert.strictEqual(adrPayload.saved, true);
    assert.ok(adrShortRe.test(adrPayload.adr.code), `Expected short-id ADR code, got: ${adrPayload.adr.code}`);

    // 3-10. acm_search (FTS5 BM25 + tokenBudget)
    const searchPayload = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_search', arguments: { query: 'JSON-RPC stdio', kind: 'all', limit: 5, tokenBudget: 2000 } },
        14
      )
    );
    assert.ok(searchPayload.count >= 2, `Expected >= 2 search results, got ${searchPayload.count}`);

    // 3-11. acm_sync status & push to bare remote
    const syncStatusPayload = parseToolPayload(
      await client.sendRequest('tools/call', { name: 'acm_sync', arguments: { direction: 'status' } }, 15)
    );
    assert.strictEqual(syncStatusPayload.ok, true);
    assert.strictEqual(syncStatusPayload.branch, 'acm-memory');

    const syncPushPayload = parseToolPayload(
      await client.sendRequest('tools/call', { name: 'acm_sync', arguments: { direction: 'push' } }, 16)
    );
    assert.strictEqual(syncPushPayload.ok, true);
    assert.ok(syncPushPayload.commitSha, 'Expected commitSha from acm_sync push');
    assert.ok(syncPushPayload.pushed >= 3, 'Expected patterns + adr + done task pushed');

    const remoteBranchSha = resolveGitRefInGitDirFast(remoteDir, remoteDir, 'refs/heads/acm-memory');
    assert.ok(remoteBranchSha, 'acm-memory branch was not pushed to bare remote');

    // 3-11b. acm_compact (default dryRun=true, then dryRun=false)
    const compactDryPayload = parseToolPayload(
      await client.sendRequest('tools/call', { name: 'acm_compact', arguments: {} }, 20)
    );
    assert.strictEqual(compactDryPayload.ok, true);
    assert.strictEqual(compactDryPayload.dryRun, true);
    assert.strictEqual(compactDryPayload.vacuumed, false);

    const compactExecPayload = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_compact', arguments: { dryRun: false, doneTaskFtsDays: 0, vacuum: true } },
        21
      )
    );
    assert.strictEqual(compactExecPayload.ok, true);
    assert.strictEqual(compactExecPayload.dryRun, false);
    assert.strictEqual(compactExecPayload.archivedTasksCount, 1);
    assert.strictEqual(compactExecPayload.vacuumed, true);

    // 3-11c. Opt-in markdownProjection via config set -> subsequent acm_task_upsert projects task.md
    const enableProj = await runAcmInProcess(
      ['config', 'set', 'storage.markdownProjection', 'true'],
      repoDir
    );
    assert.strictEqual(enableProj.status, 0, enableProj.stderr || enableProj.stdout);
    const optInPayload = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_task_upsert',
          arguments: {
            title: 'Opt-in MCP projection verification',
            status: 'in_progress',
            purpose: 'Verify opt-in markdownProjection projects task.md on acm_task_upsert.',
          },
        },
        22
      )
    );
    const projectedTaskMd = fs.readFileSync(path.join(repoDir, '.agents', 'acm', 'task', 'task.md'), 'utf-8');
    assert.ok(
      projectedTaskMd.includes(`${optInPayload.task.code}.`),
      `${optInPayload.task.code} was not projected to .agents/acm/task/task.md after opt-in`
    );

    // 3-11d. Multi-workspace rootDir isolation on the same MCP server instance
    const repoB = path.join(tempRoot, 'repo-b');
    fs.mkdirSync(repoB, { recursive: true });
    fs.writeFileSync(
      path.join(repoB, 'package.json'),
      JSON.stringify({ name: 'mcp-host-app-b', version: '1.0.0', scripts: {} }, null, 2)
    );
    const initBRes = await runAcmInProcess(
      ['init', '--force', '--non-interactive', '--storage=sqlite', '--lang=ko'],
      repoB
    );
    assert.strictEqual(initBRes.status, 0, `repoB init failed: ${initBRes.stderr || initBRes.stdout}`);

    const statusBPayload = parseToolPayload(
      await client.sendRequest('tools/call', { name: 'acm_status', arguments: { rootDir: repoB } }, 23)
    );
    assert.strictEqual(path.resolve(statusBPayload.rootDir), path.resolve(repoB));
    assert.strictEqual(statusBPayload.stats.tasks.total, 0);

    const upsertBPayload = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_task_upsert',
          arguments: {
            rootDir: repoB,
            title: 'Isolated RepoB MultiWorkspace Task',
            status: 'in_progress',
            purpose: 'Verify rootDir isolates RepoB from RepoA',
          },
        },
        24
      )
    );
    const taskBCode = upsertBPayload.task.code;

    const listBPayload = parseToolPayload(
      await client.sendRequest('tools/call', { name: 'acm_task_list', arguments: { rootDir: repoB } }, 25)
    );
    assert.strictEqual(listBPayload.count, 1);
    assert.strictEqual(listBPayload.tasks[0].code, taskBCode);

    const searchBPayload = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_search', arguments: { rootDir: repoB, query: 'MultiWorkspace' } },
        26
      )
    );
    assert.ok(searchBPayload.results.some((r) => r.code === taskBCode), 'RepoB search did not find RepoB task');

    const listAPayload = parseToolPayload(
      await client.sendRequest('tools/call', { name: 'acm_task_list', arguments: { includeDone: true } }, 27)
    );
    assert.ok(!listAPayload.tasks.some((t) => t.code === taskBCode), 'RepoB task leaked into RepoA');

    const invalidRootResp = await client.sendRequest(
      'tools/call',
      { name: 'acm_status', arguments: { rootDir: path.join(tempRoot, 'nonexistent-workspace') } },
      28
    );
    assert.strictEqual(invalidRootResp.result.isError, true, 'Invalid rootDir should return isError=true');
    const invalidRootPayload = parseToolPayload(invalidRootResp);
    assert.ok(invalidRootPayload.error.includes('Invalid rootDir'), `Unexpected error: ${invalidRootPayload.error}`);

    // 3-11e. Phase B: MCP Apps resources/list, resources/read, acm_viewer, acm_viewer_data
    const resListRpc = await client.sendRequest('resources/list', {}, 29);
    assert.ok(Array.isArray(resListRpc.result.resources));
    assert.strictEqual(resListRpc.result.resources[0].uri, 'ui://acm/viewer.html');
    assert.strictEqual(resListRpc.result.resources[0].mimeType, 'text/html;profile=mcp-app');

    const resReadRpc = await client.sendRequest('resources/read', { uri: 'ui://acm/viewer.html' }, 30);
    const uiContent = resReadRpc.result.contents[0];
    assert.strictEqual(uiContent.mimeType, 'text/html;profile=mcp-app');
    assert.ok(!/<script[^>]+src=/i.test(uiContent.text), 'MCP App HTML must not include external script src');
    assert.ok(!/<link[^>]+href=/i.test(uiContent.text), 'MCP App HTML must not include external link href');
    assert.ok(uiContent.text.includes('ui/initialize'), 'MCP App HTML missing ui/initialize');
    assert.ok(uiContent.text.includes('com.google.antigravity/toggle-aux-pane'), 'MCP App HTML missing toggle-aux-pane');
    const scriptMatch = uiContent.text.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch, 'MCP App HTML missing inline script');
    new vm.Script(scriptMatch[1]);

    const resUnknownRpc = await client.sendRequest('resources/read', { uri: 'ui://acm/missing.html' }, 31);
    assert.strictEqual(resUnknownRpc.error.code, -32602);

    const viewerResp = await client.sendRequest('tools/call', { name: 'acm_viewer', arguments: {} }, 32);
    assert.ok(viewerResp.result.content[0].text.includes('[ACM Viewer]'));
    assert.ok(viewerResp.result.structuredContent && viewerResp.result.structuredContent.overview);
    assert.strictEqual(
      path.resolve(viewerResp.result.structuredContent.rootDir),
      path.resolve(repoDir)
    );

    const viewerBResp = await client.sendRequest(
      'tools/call',
      { name: 'acm_viewer', arguments: { rootDir: repoB } },
      33
    );
    assert.strictEqual(
      path.resolve(viewerBResp.result.structuredContent.rootDir),
      path.resolve(repoB)
    );
    assert.ok(
      viewerBResp.result.structuredContent.items.some((i) => i.code === taskBCode),
      'acm_viewer with rootDir=repoB must return RepoB tasks'
    );

    const dataOv = (
      await client.sendRequest('tools/call', { name: 'acm_viewer_data', arguments: { action: 'overview' } }, 34)
    ).result.structuredContent;
    assert.strictEqual(dataOv.provider, 'sqlite');

    const dataItemsTasks = (
      await client.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'items', tab: 'tasks' } },
        35
      )
    ).result.structuredContent;
    assert.ok(Array.isArray(dataItemsTasks.items));

    const dataItemsPat = (
      await client.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'items', tab: 'patterns' } },
        36
      )
    ).result.structuredContent;
    assert.ok(dataItemsPat.items.length >= 1);

    const dataItemsAdr = (
      await client.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'items', tab: 'adrs' } },
        37
      )
    ).result.structuredContent;
    assert.ok(dataItemsAdr.items.length >= 1);
    for (const [idOrCode, target] of [[taskCode, adrPayload.adr.code], [adrPayload.adr.code, taskCode]]) {
      const detail = await client.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'detail', idOrCode } },
        idOrCode === taskCode ? 3701 : 3702
      );
      assert.ok(detail.result.structuredContent.item.relatedRecords.some((ref) => ref.code === target));
    }

    const dataSearch = (
      await client.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'search', query: 'Stdio' } },
        38
      )
    ).result.structuredContent;
    assert.ok(dataSearch.items.length >= 1);

    const dataBlockedDone = await client.sendRequest(
      'tools/call',
      {
        name: 'acm_viewer_data',
        arguments: { action: 'task_upsert', payload: { title: 'Blocked', status: 'done' } },
      },
      39
    );
    assert.strictEqual(dataBlockedDone.result.isError, true, 'acm_viewer_data must block status=done');

    const dataCreated = (
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_viewer_data',
          arguments: { action: 'task_upsert', payload: { title: 'Created From MCP App', status: 'todo' } },
        },
        40
      )
    ).result.structuredContent;
    assert.strictEqual(dataCreated.ok, true);
    assert.strictEqual(dataCreated.task.status, 'todo');

    const dataCompact = (
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_viewer_data',
          arguments: { action: 'compact', payload: { dryRun: true } },
        },
        41
      )
    ).result.structuredContent;
    assert.strictEqual(dataCompact.ok, true);
    assert.strictEqual(dataCompact.result.dryRun, true);

    // 3-11b. acm_task_delete policy + re-confirmation + cleanup suggestions + acm_viewer_data task_delete/task_complete
    const mcpProg = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_task_upsert', arguments: { title: 'MCP InProgress Keep', status: 'in_progress' } },
        42
      )
    ).task;
    const mcpReady = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_task_upsert',
          arguments: {
            title: 'MCP Ready Keep',
            status: 'ready',
            purpose: 'Verify ready delete block',
            results: ['Blocked'],
            targets: ['scripts/acm/mcp-server.cjs'],
          },
        },
        43
      )
    ).task;
    const mcpEmptyPaused = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_task_upsert', arguments: { title: 'MCP Empty Paused Candidate', status: 'paused' } },
        44
      )
    ).task;
    const mcpDoneRef = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_task_upsert', arguments: { title: 'MCP Base Completed Work', status: 'todo' } },
        45
      )
    ).task;
    await client.sendRequest(
      'tools/call',
      {
        name: 'acm_task_complete',
        arguments: {
          idOrCode: mcpDoneRef.code,
          commitSha: 'cafebabe123456',
          completionType: 'manual',
          reason: 'cleanup fixture',
          approved: true,
        },
      },
      46
    );
    const mcpDupPaused = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_task_upsert',
          arguments: { title: mcpDoneRef.title, status: 'paused' },
        },
        47
      )
    ).task;

    const statusWithSug = parseToolPayload(
      await client.sendRequest('tools/call', { name: 'acm_status', arguments: {} }, 48)
    );
    assert.ok(Array.isArray(statusWithSug.cleanupSuggestions));
    assert.ok(statusWithSug.cleanupSuggestions.some((s) => s.code === mcpEmptyPaused.code && s.reasonCode === 'empty_paused'));

    // 3-11b2. Parent-subtask via acm_task_upsert, acm_task_list, and acm_status
    const mcpParentTask = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_task_upsert',
          arguments: { title: 'MCP Parent Group', status: 'in_progress', groupName: 'McpGroup' },
        },
        4801
      )
    ).task;
    const mcpChildTask = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_task_upsert',
          arguments: {
            title: 'MCP Child Phase 1',
            status: 'todo',
            parentCode: mcpParentTask.code,
            groupName: 'McpGroup',
          },
        },
        4802
      )
    ).task;
    assert.strictEqual(mcpChildTask.parentCode, mcpParentTask.code);
    assert.strictEqual(mcpChildTask.parentUid, mcpParentTask.uid);

    const mcpChildList = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_task_list', arguments: { parentCode: mcpParentTask.code, groupName: 'McpGroup' } },
        4803
      )
    );
    assert.strictEqual(mcpChildList.count, 1);
    assert.strictEqual(mcpChildList.tasks[0].code, mcpChildTask.code);

    const mcpStatusHier = parseToolPayload(
      await client.sendRequest('tools/call', { name: 'acm_status', arguments: {} }, 4804)
    );
    const activeChildMeta = mcpStatusHier.activeTasks.find((t) => t.code === mcpChildTask.code);
    assert.ok(activeChildMeta && activeChildMeta.parentCode === mcpParentTask.code);

    const mcpChildDetached = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_task_upsert', arguments: { idOrCode: mcpChildTask.code, parentCode: '' } },
        4805
      )
    ).task;
    assert.strictEqual(mcpChildDetached.parentCode, null);
    assert.strictEqual(mcpChildDetached.parentUid, null);
    assert.ok(
      statusWithSug.cleanupSuggestions.some(
        (s) =>
          s.code === mcpDupPaused.code &&
          s.reasonCode === 'duplicate_or_superseded' &&
          s.suggestedCommitSha === null &&
          s.recommendedActions.includes('compare') && s.relatedCode === mcpDoneRef.code
      )
    );

    const listPausedSug = parseToolPayload(
      await client.sendRequest('tools/call', { name: 'acm_task_list', arguments: { status: 'paused' } }, 49)
    );
    assert.ok(listPausedSug.cleanupSuggestions.some((s) => s.code === mcpEmptyPaused.code));

    const delProgBlocked = await client.sendRequest(
      'tools/call',
      { name: 'acm_task_delete', arguments: { idOrCode: mcpProg.code, confirm: true } },
      50
    );
    assert.strictEqual(delProgBlocked.result.isError, true, 'Expected in_progress delete to fail');

    const delReadyBlocked = await client.sendRequest(
      'tools/call',
      { name: 'acm_task_delete', arguments: { idOrCode: mcpReady.code, confirm: true } },
      51
    );
    assert.strictEqual(delReadyBlocked.result.isError, true, 'Expected ready delete to fail');

    const delNeedConfirm = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_task_delete', arguments: { idOrCode: mcpEmptyPaused.code } },
        52
      )
    );
    assert.strictEqual(delNeedConfirm.deleted, false);
    assert.strictEqual(delNeedConfirm.requiresConfirmation, true);
    assert.ok(/not reverted|원복되지/i.test(delNeedConfirm.notice));

    const delConfirmed = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_task_delete', arguments: { idOrCode: mcpEmptyPaused.code, confirm: true } },
        53
      )
    );
    assert.strictEqual(delConfirmed.deleted, true);
    assert.strictEqual(delConfirmed.task.code, mcpEmptyPaused.code);
    assert.ok(/not reverted|원복되지/i.test(delConfirmed.notice));

    const delDoneWarn = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_task_delete', arguments: { idOrCode: mcpDoneRef.code, confirm: false } },
        54
      )
    );
    assert.strictEqual(delDoneWarn.requiresConfirmation, true);
    assert.ok(delDoneWarn.warning && delDoneWarn.warning.includes(mcpDoneRef.code));

    const delDoneOk = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_task_delete', arguments: { idOrCode: mcpDoneRef.code, confirm: true } },
        55
      )
    );
    assert.strictEqual(delDoneOk.deleted, true);
    assert.strictEqual(delDoneOk.task.status, 'done');

    const dataDelBlocked = await client.sendRequest(
      'tools/call',
      { name: 'acm_viewer_data', arguments: { action: 'task_delete', payload: { idOrCode: mcpReady.code, confirm: true } } },
      56
    );
    assert.strictEqual(dataDelBlocked.result.isError, true);

    const dataDelNoConfirm = await client.sendRequest(
      'tools/call',
      { name: 'acm_viewer_data', arguments: { action: 'task_delete', payload: { idOrCode: mcpDupPaused.code } } },
      57
    );
    assert.strictEqual(dataDelNoConfirm.result.isError, true);

    const dataDelOk = (
      await client.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'task_delete', payload: { idOrCode: mcpDupPaused.code, confirm: true } } },
        58
      )
    ).result.structuredContent;
    assert.strictEqual(dataDelOk.ok, true);
    assert.strictEqual(dataDelOk.deleted.code, mcpDupPaused.code);
    assert.ok(/not reverted|원복되지/i.test(dataDelOk.notice));

    const dataCompleteNoConfirm = await client.sendRequest(
      'tools/call',
      { name: 'acm_viewer_data', arguments: { action: 'task_complete', payload: { idOrCode: mcpProg.code } } },
      59
    );
    assert.strictEqual(dataCompleteNoConfirm.result.isError, true);

    const dataCompleteOk = (
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_viewer_data',
          arguments: {
            action: 'task_complete',
            payload: { idOrCode: mcpProg.code, confirm: true, commitSha: 'feed567', reason: 'MCP app fixture' },
          },
        },
        60
      )
    ).result.structuredContent;
    assert.strictEqual(dataCompleteOk.ok, true);
    assert.strictEqual(dataCompleteOk.task.status, 'done');

    const dataArchiveNoConfirm = await client.sendRequest(
      'tools/call',
      { name: 'acm_viewer_data', arguments: { action: 'task_archive', payload: { idOrCode: mcpProg.code } } },
      9060
    );
    assert.strictEqual(dataArchiveNoConfirm.result.isError, true);

    const dataArchiveOk = (
      await client.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'task_archive', payload: { idOrCode: mcpProg.code, confirm: true } } },
        9061
      )
    ).result.structuredContent;
    assert.strictEqual(dataArchiveOk.ok, true);
    assert.strictEqual(dataArchiveOk.task.code, mcpProg.code);
    assert.strictEqual(dataArchiveOk.task.status, 'done');
    assert.ok(dataArchiveOk.task.archivedAt);
    assert.strictEqual(dataArchiveOk.task.commitSha, 'feed567');

    // 3-11c. Phase 2: acm_viewer_data cloud_status, cloud_push, cloud_pull & readOnly guard
    const cloudUnconf = (
      await client.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'cloud_status', rootDir: repoB } },
        61
      )
    ).result.structuredContent;
    assert.strictEqual(cloudUnconf.ok, true);
    assert.strictEqual(cloudUnconf.configured, false);
    assert.strictEqual(cloudUnconf.syncState, 'unconfigured');

    const vaultFolder = path.join(tempRoot, 'viewer-cloud-vault');
    const accountCall = (action, payload, id) => client.sendRequest('tools/call', {
      name: 'acm_viewer_data', arguments: { action, payload, rootDir: repoB },
    }, id).then(response => response.result);
    const setupFolder = { provider: 'local-folder', folderPath: vaultFolder, confirm: true };
    assert.ok((await accountCall('cloud_setup', { ...setupFolder, readOnly: true }, 610)).isError);
    assert.strictEqual((await accountCall('cloud_setup', setupFolder, 611)).structuredContent.state, 'done');
    assert.ok((await accountCall('cloud_logout', { readOnly: true }, 612)).isError);
    assert.strictEqual((await accountCall('cloud_auth_status', { jobId: 'unknown' }, 613)).structuredContent.state, 'failed');

    const cloudConf = (
      await client.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'cloud_status', rootDir: repoB } },
        62
      )
    ).result.structuredContent;
    assert.strictEqual(cloudConf.ok, true);
    assert.strictEqual(cloudConf.configured, true);
    assert.strictEqual(cloudConf.provider, 'local-folder');
    assert.strictEqual(cloudConf.token, undefined);

    const cloudPushDry = (
      await client.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'cloud_push', payload: { dryRun: true }, rootDir: repoB } },
        63
      )
    ).result.structuredContent;
    assert.strictEqual(cloudPushDry.ok, true);
    assert.strictEqual(cloudPushDry.dryRun, true);
    assert.ok(cloudPushDry.previewId);
    const cloudCall = (action, payload, id) => client.sendRequest('tools/call', {
      name: 'acm_viewer_data', arguments: { action, payload, rootDir: repoB },
    }, id).then((response) => response.result);
    assert.strictEqual((await cloudCall('cloud_projects', {}, 621)).structuredContent.count, 0);
    assert.ok((await cloudCall('cloud_push', { prefer: 'invalid', dryRun: true }, 622)).isError);
    const confirmed = await cloudCall('cloud_push', { previewId: cloudPushDry.previewId }, 623);
    assert.ok(confirmed.structuredContent?.ok, JSON.stringify(confirmed));
    assert.strictEqual((await cloudCall('cloud_projects', {}, 624)).structuredContent.count, 1);

    const cloudPullDry = (
      await client.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'cloud_pull', payload: { dryRun: true }, rootDir: repoB } },
        64
      )
    ).result.structuredContent;
    assert.strictEqual(cloudPullDry.ok, true);
    assert.strictEqual(cloudPullDry.dryRun, true);
    assert.ok(cloudPullDry.diff.summary);
    assert.deepStrictEqual(Object.keys(cloudPullDry.diff).sort(), ['conflicts', 'summary']);

    const cloudRoPush = await client.sendRequest(
      'tools/call',
      { name: 'acm_viewer_data', arguments: { action: 'cloud_push', payload: { readOnly: true }, rootDir: repoB } },
      65
    );
    assert.strictEqual(cloudRoPush.result.isError, true, 'cloud_push must block readOnly=true');

    // 3-11c-2. Common profiles: viewer bridge (cloud_profiles / cloud_profile) and acm_cloud_sync profile_*
    const viewerProfiles = (await cloudCall('cloud_profiles', undefined, 630)).structuredContent;
    assert.strictEqual(viewerProfiles.currentId, 'default');
    assert.strictEqual(viewerProfiles.projectId, cloudConf.projectId);
    const live = { confirm: true, projectId: viewerProfiles.projectId, currentId: 'default' };
    assert.ok((await cloudCall('cloud_profile', { ...live, op: 'create', readOnly: true }, 631)).isError,
      'cloud_profile must block readOnly=true');
    assert.strictEqual((await cloudCall('cloud_profile', { op: 'create' }, 632)).structuredContent.reason, 'INVALID');
    const viewerMade = (await cloudCall('cloud_profile', { ...live, op: 'create', displayName: 'Lab' }, 633)).structuredContent;
    assert.strictEqual(viewerMade.ok, true);
    assert.strictEqual(viewerMade.profile.displayName, 'Lab');
    // 목록(cloud_profiles)은 확인 창에서 다시 보낼 불투명한 stateId를 포함한다.
    const madeListed = (await cloudCall('cloud_profiles', undefined, 6331)).structuredContent.profiles
      .find((p) => p.id === viewerMade.profile.id);
    assert.match(madeListed.stateId, /^[0-9a-f]{32}$/);
    const staleSwitch = await cloudCall('cloud_profile',
      { ...live, currentId: viewerMade.profile.id, op: 'switch', profileId: viewerMade.profile.id, revision: 0,
        stateId: madeListed.stateId }, 634);
    assert.strictEqual(staleSwitch.structuredContent.reason, 'PROFILE_STALE');

    const cloudTool = (args, id) => client.sendRequest('tools/call', {
      name: 'acm_cloud_sync', arguments: { ...args, rootDir: repoB },
    }, id).then((response) => response.result);
    const toolList = parseToolPayload({ result: await cloudTool({ action: 'profile_list' }, 640) });
    assert.ok(toolList.profiles.some((p) => p.id === viewerMade.profile.id));
    const autoIdRes = await cloudTool({ action: 'profile_create', profileId: 'ABCDEF' }, 641);
    assert.ok(autoIdRes.isError && /omit profileId/.test(autoIdRes.content[0].text));
    const noConfirm = await cloudTool({ action: 'profile_switch', profileId: viewerMade.profile.id }, 642);
    assert.ok(noConfirm.isError && /confirm: true/.test(noConfirm.content[0].text));
    const toolSwitch = parseToolPayload({ result: await cloudTool(
      { action: 'profile_switch', profileId: viewerMade.profile.id, confirm: true }, 643) });
    assert.strictEqual(toolSwitch.switched, true);
    const toolBack = parseToolPayload({ result: await cloudTool(
      { action: 'profile_switch', profileId: 'default', confirm: true }, 644) });
    assert.strictEqual(toolBack.replaced, true);
    const toolRename = parseToolPayload({ result: await cloudTool(
      { action: 'profile_rename', profileId: viewerMade.profile.id, displayName: 'Lab 2' }, 645) });
    assert.strictEqual(toolRename.profile.displayName, 'Lab 2');
    // 뷰어 브리지의 reset·delete는 확인 당시 리비전이 필수다.
    const backLive = { ...live, currentId: 'default' };
    for (const [op, id] of [['reset', 650], ['delete', 651]]) {
      const noRev = await cloudCall('cloud_profile', { ...backLive, op, profileId: viewerMade.profile.id }, id);
      assert.strictEqual(noRev.structuredContent.reason, 'INVALID', `cloud_profile ${op} must require revision`);
    }
    // 회귀: 문자열이 아닌 액션(String() 변환 시 목록 값과 같아지는 배열 포함)은 기본 삭제로 흘러가지 않고 거부된다.
    const profileExists = async (id) => parseToolPayload({ result: await cloudTool({ action: 'profile_list' }, id) })
      .profiles.some((p) => p.id === viewerMade.profile.id);
    const badActions = [['profile_rename'], ['profile_list'], ['branch_list'], 123, {}, null, '', 'PROFILE_DELETE'];
    for (const [index, badAction] of badActions.entries()) {
      const bad = await cloudTool({ action: badAction, profileId: viewerMade.profile.id, displayName: 'Hijack',
        branch: 'cli-mcp-proj--ABCDEF' }, 660 + index);
      assert.ok(bad.isError && /Invalid cloud action/.test(bad.content[0].text),
        `action ${JSON.stringify(badAction)} must be rejected: ${JSON.stringify(bad)}`);
    }
    assert.ok(await profileExists(670), 'invalid actions must not delete the profile');
    // 명시적인 profile_delete도 confirm이 없으면 거부하고, dryRun은 변경하지 않는다.
    const deleteNoConfirm = await cloudTool({ action: 'profile_delete', profileId: viewerMade.profile.id }, 671);
    assert.ok(deleteNoConfirm.isError && /confirm: true/.test(deleteNoConfirm.content[0].text));
    const deleteDry = parseToolPayload({ result: await cloudTool(
      { action: 'profile_delete', profileId: viewerMade.profile.id, dryRun: true }, 672) });
    assert.strictEqual(deleteDry.deleted, false);
    assert.ok(await profileExists(673), 'unconfirmed or dry-run delete must keep the profile');
    const toolDelete = parseToolPayload({ result: await cloudTool(
      { action: 'profile_delete', profileId: viewerMade.profile.id, confirm: true }, 646) });
    assert.strictEqual(toolDelete.deleted, true);
    assert.ok(!(await profileExists(674)));

    // 3-11d. Phase 3: Global pattern store (scope:'global'), auto fallback get, and daemonless searchScope
    const globalPatSave = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_pattern_save',
          arguments: {
            title: 'MCP Global Reusable Backoff',
            category: 'resilience',
            summary: 'Reusable global backoff pattern across projects',
            solution: 'Exponential backoff with jitter',
            tags: ['mcp-global-needle', 'backoff'],
            scope: 'global',
          },
        },
        66
      )
    );
    assert.strictEqual(globalPatSave.saved, true);
    assert.strictEqual(globalPatSave.scope, 'global');
    assert.strictEqual(globalPatSave.pattern.scope, 'global');
    const globalMcpCode = globalPatSave.pattern.code;

    const globalPatGetExplicit = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_pattern_get', arguments: { idOrCode: globalMcpCode, scope: 'global' } },
        67
      )
    );
    assert.strictEqual(globalPatGetExplicit.source, 'global');
    assert.strictEqual(globalPatGetExplicit.pattern.code, globalMcpCode);

    const globalPatGetAuto = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_pattern_get', arguments: { idOrCode: globalMcpCode } },
        68
      )
    );
    assert.strictEqual(globalPatGetAuto.source, 'global');
    assert.strictEqual(globalPatGetAuto.pattern.uid, globalPatSave.pattern.uid);

    const searchGlobalOnly = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_search', arguments: { query: 'mcp-global-needle', searchScope: 'global' } },
        69
      )
    );
    assert.strictEqual(searchGlobalOnly.searchScope, 'global');
    assert.strictEqual(searchGlobalOnly.count, 1);
    assert.strictEqual(searchGlobalOnly.results[0].source, 'global');

    const searchWithGlobal = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_search', arguments: { query: 'mcp-global-needle', includeGlobal: true } },
        70
      )
    );
    assert.strictEqual(searchWithGlobal.includeGlobal, true);
    assert.ok(searchWithGlobal.results.some((r) => r.code === globalMcpCode));

    const searchAllProjects = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_search', arguments: { query: 'MultiWorkspace', searchScope: 'all' } },
        71
      )
    );
    assert.strictEqual(searchAllProjects.searchScope, 'all');
    assert.ok(searchAllProjects.results.some((r) => r.code === taskBCode && r.source === 'mirror'));

    const statusPhase3 = parseToolPayload(
      await client.sendRequest('tools/call', { name: 'acm_status', arguments: {} }, 72)
    );
    assert.strictEqual(statusPhase3.storage.isExternalDb, false);
    assert.strictEqual(statusPhase3.globalStore.exists, true);
    assert.ok(statusPhase3.globalStore.patterns.total >= 1);

    // 3-11e. Phase 4: acm_viewer_data mirror/globalStore overview & cross-project scopes
    const viewerOvP4 = parseToolPayload(
      await client.sendRequest('tools/call', { name: 'acm_viewer_data', arguments: { action: 'overview' } }, 73)
    );
    assert.strictEqual(viewerOvP4.storage.isExternalDb, false);
    assert.ok(viewerOvP4.mirror && typeof viewerOvP4.mirror.enabled === 'boolean');
    assert.strictEqual(viewerOvP4.globalStore.exists, true);
    assert.ok(viewerOvP4.globalStore.patterns.total >= 1);

    const viewerPatGlobal = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'items', tab: 'patterns', scope: 'global' } },
        74
      )
    );
    assert.strictEqual(viewerPatGlobal.scope, 'global');
    assert.ok(
      viewerPatGlobal.items.some((p) => p.code === globalMcpCode && p.source === 'global'),
      'acm_viewer_data items scope=global must return global pattern'
    );

    const viewerPatAll = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'items', tab: 'patterns', scope: 'all_projects' } },
        75
      )
    );
    assert.strictEqual(viewerPatAll.scope, 'all_projects');
    assert.ok(viewerPatAll.items.some((p) => p.code === globalMcpCode && p.source === 'global'));

    const viewerSearchCross = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'search', query: 'MultiWorkspace', scope: 'all_projects' } },
        76
      )
    );
    assert.strictEqual(viewerSearchCross.scope, 'all_projects');
    assert.ok(
      viewerSearchCross.items.some((i) => i.code === taskBCode && i.source === 'mirror'),
      'acm_viewer_data search scope=all_projects must surface cross-project mirror task'
    );

    // 3-11b. acm_task_reorder & acm_viewer_data(action: task_reorder)
    const mcpParent = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_task_upsert', arguments: { title: 'MCP Reorder Parent', status: 'in_progress' } },
        77
      )
    ).task;
    const mcpSub1 = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_task_upsert', arguments: { title: 'MCP Sub 1', parentCode: mcpParent.code } },
        78
      )
    ).task;
    const mcpSub2 = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        { name: 'acm_task_upsert', arguments: { title: 'MCP Sub 2', parentCode: mcpParent.code } },
        79
      )
    ).task;
    const mcpReordered = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_task_reorder',
          arguments: { parentIdOrCode: mcpParent.code, orderedIds: [mcpSub2.code, mcpSub1.code] },
        },
        80
      )
    );
    assert.strictEqual(mcpReordered.ok, true);
    assert.deepStrictEqual(
      mcpReordered.subtasks.map((s) => s.code),
      [mcpSub2.code, mcpSub1.code]
    );
    const viewerReordered = parseToolPayload(
      await client.sendRequest(
        'tools/call',
        {
          name: 'acm_viewer_data',
          arguments: {
            action: 'task_reorder',
            payload: { parentIdOrCode: mcpParent.code, moveId: mcpSub1.code, index: 1 },
          },
        },
        81
      )
    );
    assert.strictEqual(viewerReordered.ok, true);
    // 뷰어 응답은 DESC(#N -> #1)이므로 logical #1(mcpSub1)이 뒤(index 1)에 위치한다.
    assert.deepStrictEqual(
      viewerReordered.subtasks.map((s) => s.code),
      [mcpSub2.code, mcpSub1.code]
    );

    // 3-12. Error handling: unknown tool (-32602), unknown method (-32601), malformed JSON (-32700), final ping
    const unknownToolResp = await client.sendRequest(
      'tools/call',
      { name: 'acm_nonexistent', arguments: {} },
      17
    );
    assert.strictEqual(unknownToolResp.error.code, -32602);

    const unknownMethodResp = await client.sendRequest('unknown/method', {}, 18);
    assert.strictEqual(unknownMethodResp.error.code, -32601);

    const parseErrorResp = await client.sendRawLineAndAwaitNullId('{invalid json');
    assert.strictEqual(parseErrorResp.error.code, -32700);

    const finalPing = await client.sendRequest('ping', {}, 19);
    assert.deepStrictEqual(finalPing.result, {});

    const { getViewerItemDetail, listViewerItems, buildViewerSnapshot } = require('../scripts/acm/viewer/read-model.cjs');
    const activityTask = parseToolPayload(await client.sendRequest('tools/call', {
      name: 'acm_task_upsert', arguments: { title: 'MCP 활동 확인', status: 'in_progress', rootDir: repoDir },
    }, 501)).task;
    const activityDetail = () => getViewerItemDetail(repoDir, { kind: 'task', idOrCode: activityTask.uid });
    const detail = activityDetail();
    assert.equal(detail.mcpActivity.label, 'test-client');
    assert.equal(detail.mcpActivity.resumable, false);
    assert.deepEqual(detail.sessions, []);
    assert.deepEqual(Object.keys(detail.mcpActivity).sort(), ['expiresAt', 'label', 'resumable']);
    assert.equal(listViewerItems(repoDir, { tab: 'tasks' }).items.find(t => t.uid === activityTask.uid).mcpActivity.label, 'test-client');
    assert.ok(!JSON.stringify(buildViewerSnapshot(repoDir)).includes('"mcpActivity"'));

    // 4. Clean process shutdown (zero stdin/stdout hang or SQLite EBUSY lock)
    const exitCode = await client.close();
    activeProc = null;
    assert.equal(activityDetail().mcpActivity, undefined);
    assert.strictEqual(exitCode, 0, `MCP server exited with code ${exitCode}. stderr: ${client.getStderr()}`);
    const unexpectedStderr = client
      .getStderr()
      .split(/\r?\n/)
      .filter(
        (line) =>
          line.trim() !== '' &&
          !/ExperimentalWarning:\s*SQLite is an experimental feature/i.test(line) &&
          !/Use `node --trace-warnings \.\.\.` to show where the warning was created/i.test(line)
      )
      .join('\n');
    assert.strictEqual(unexpectedStderr, '', `Unexpected stderr during clean run: ${client.getStderr()}`);
    console.log('[PASS] All 13 MCP tools, JSON-RPC 2.0 error codes, FTS5 search, Git orphan sync, compact, deletion guards, and clean shutdown verified.');

    // 3-13. Phase 2: Bidirectional MCP roots/list workspace auto-selection & list_changed
    console.log('[Stage 4] Verify bidirectional MCP roots/list auto-workspace selection and list_changed');
    let advertisedRoots = [repoB];
    const rootsClient = createInMemoryMcpClient({
      rootDir: repoDir,
      acmHome: acmHomeDir,
      onServerRequest: (srvReq) => {
        if (srvReq.method === 'roots/list') {
          return {
            roots: advertisedRoots.map((p) => ({
              uri: pathToFileURL(p).href,
              name: path.basename(p),
            })),
          };
        }
        return {};
      },
    });

    const rootsInit = await rootsClient.sendRequest(
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: { roots: { listChanged: true } },
        clientInfo: { name: 'roots-test-client', version: '1.0' },
      },
      101
    );
    assert.strictEqual(rootsInit.id, 101);
    rootsClient.sendNotification('notifications/initialized', {});

    const autoViewer = (
      await rootsClient.sendRequest('tools/call', { name: 'acm_viewer', arguments: {} }, 102)
    ).result.structuredContent;
    assert.strictEqual(
      path.resolve(autoViewer.rootDir),
      path.resolve(repoB),
      'acm_viewer({}) should auto-select roots/list workspace repoB over default --root'
    );
    assert.ok(
      Array.isArray(autoViewer.workspaces) &&
        autoViewer.workspaces.some((w) => path.resolve(w.path) === path.resolve(repoB) && w.active),
      'workspaces list missing active repoB'
    );
    assert.strictEqual(autoViewer.overview.acmVersion, '0.8.0');

    advertisedRoots = [repoDir];
    rootsClient.sendNotification('notifications/roots/list_changed', {});
    const wsAfterChange = (
      await rootsClient.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'workspaces' } },
        103
      )
    ).result.structuredContent;
    assert.strictEqual(
      path.resolve(wsAfterChange.activeRootDir),
      path.resolve(repoDir),
      'notifications/roots/list_changed did not refresh activeRootDir to repoDir'
    );
    const rootsExit = await rootsClient.close();
    assert.strictEqual(rootsExit, 0);
    console.log('[PASS] Bidirectional MCP roots/list workspace switching verified.');

    // 3-13b. Plugin cwd isolation: exclude IDE plugin dir even when basename matches project dir
    console.log('[Stage 4b] Verify IDE plugin cwd exclusion and uninitialized viewer write guard');
    const pluginCwd = path.join(
      tempRoot,
      'fake-home',
      '.gemini',
      'config',
      'plugins',
      'agent-context-memory'
    );
    fs.mkdirSync(pluginCwd, { recursive: true });
    fs.writeFileSync(path.join(pluginCwd, 'plugin.json'), '{"name":"agent-context-memory"}\n');
    fs.writeFileSync(path.join(pluginCwd, 'mcp_config.json'), '{"mcpServers":{}}\n');

    const projDir = path.join(tempRoot, 'workspace', 'agent-context-memory');
    fs.mkdirSync(projDir, { recursive: true });
    fs.writeFileSync(
      path.join(projDir, 'package.json'),
      JSON.stringify({ name: 'same-basename-project', version: '1.0.0', scripts: {} }, null, 2)
    );
    const initProjRes = await runAcmInProcess(
      ['init', '--force', '--non-interactive', '--storage=sqlite', '--lang=en'],
      projDir
    );
    assert.strictEqual(initProjRes.status, 0, `projDir init failed: ${initProjRes.stderr || initProjRes.stdout}`);

    const pluginAcmHomeDir = path.join(tempRoot, 'plugin-acm-home');
    fs.mkdirSync(pluginAcmHomeDir, { recursive: true });
    const pluginClient = createInMemoryMcpClient({
      rootDir: pluginCwd,
      acmHome: pluginAcmHomeDir,
      onServerRequest: (srvReq) => {
        if (srvReq.method === 'roots/list') {
          return {
            roots: [
              {
                uri: pathToFileURL(projDir).href,
                name: path.basename(projDir),
              },
            ],
          };
        }
        return {};
      },
    });

    await pluginClient.sendRequest(
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: { roots: { listChanged: true } },
        clientInfo: { name: 'plugin-roots-test', version: '1.0' },
      },
      111
    );
    pluginClient.sendNotification('notifications/initialized', {});

    const pluginViewer = (
      await pluginClient.sendRequest('tools/call', { name: 'acm_viewer', arguments: {} }, 112)
    ).result.structuredContent;
    assert.strictEqual(
      path.resolve(pluginViewer.rootDir),
      path.resolve(projDir),
      'acm_viewer must select projDir instead of pluginCwd'
    );
    assert.strictEqual(pluginViewer.workspaces.length, 1, 'pluginCwd must be excluded from workspaces');
    assert.strictEqual(path.resolve(pluginViewer.workspaces[0].path), path.resolve(projDir));
    assert.strictEqual(pluginViewer.overview.initialized, true);
    assert.strictEqual(pluginViewer.overview.isPluginOrInternalDir, false);

    const pluginWsRes = (
      await pluginClient.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'workspaces' } },
        113
      )
    ).result.structuredContent;
    assert.strictEqual(path.resolve(pluginWsRes.activeRootDir), path.resolve(projDir));
    assert.strictEqual(pluginWsRes.workspaces.length, 1);
    assert.strictEqual(
      pluginWsRes.workspaces.some((w) => path.resolve(w.path) === path.resolve(pluginCwd)),
      false
    );

    const pluginWriteBlocked = await pluginClient.sendRequest(
      'tools/call',
      {
        name: 'acm_viewer_data',
        arguments: {
          action: 'task_upsert',
          rootDir: pluginCwd,
          payload: { title: 'Should Fail' },
        },
      },
      114
    );
    assert.strictEqual(pluginWriteBlocked.result.isError, true, 'task_upsert in pluginCwd must fail');
    assert.strictEqual(
      fs.existsSync(path.join(pluginCwd, '.agents')),
      false,
      'pluginCwd must never receive .agents directory'
    );

    const pluginCloudBlocked = await pluginClient.sendRequest(
      'tools/call',
      {
        name: 'acm_viewer_data',
        arguments: {
          action: 'cloud_push',
          rootDir: pluginCwd,
          payload: { dryRun: true },
        },
      },
      115
    );
    assert.strictEqual(pluginCloudBlocked.result.isError, true, 'cloud_push in pluginCwd must fail');

    const pluginExit = await pluginClient.close();
    assert.strictEqual(pluginExit, 0);

    const emptyAcmHomeDir = path.join(tempRoot, 'empty-acm-home');
    fs.mkdirSync(emptyAcmHomeDir, { recursive: true });
    const pluginEmptyClient = createInMemoryMcpClient({
      rootDir: pluginCwd,
      acmHome: emptyAcmHomeDir,
      onServerRequest: (srvReq) => {
        if (srvReq.method === 'roots/list') {
          return { roots: [] };
        }
        return {};
      },
    });
    await pluginEmptyClient.sendRequest(
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: { roots: { listChanged: true } },
        clientInfo: { name: 'plugin-empty-roots-test', version: '1.0' },
      },
      121
    );
    pluginEmptyClient.sendNotification('notifications/initialized', {});

    const emptyViewer = (
      await pluginEmptyClient.sendRequest('tools/call', { name: 'acm_viewer', arguments: {} }, 122)
    ).result.structuredContent;
    assert.strictEqual(emptyViewer.workspaces.length, 0);
    assert.strictEqual(emptyViewer.overview.initialized, false);
    assert.strictEqual(emptyViewer.overview.isPluginOrInternalDir, true);
    assert.strictEqual(fs.existsSync(path.join(pluginCwd, '.agents')), false);

    const emptyWsRes = (
      await pluginEmptyClient.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'workspaces' } },
        123
      )
    ).result.structuredContent;
    assert.strictEqual(emptyWsRes.workspaces.length, 0);
    assert.strictEqual(emptyWsRes.activeRootDir, '');

    const openBlockedRes = await pluginEmptyClient.sendRequest(
      'tools/call',
      {
        name: 'acm_viewer_data',
        arguments: {
          action: 'open_workspace',
          payload: { rootDir: pluginCwd },
        },
      },
      124
    );
    assert.strictEqual(openBlockedRes.result.isError, true, 'open_workspace on pluginCwd must fail');

    const openRepoBRes = (
      await pluginEmptyClient.sendRequest(
        'tools/call',
        {
          name: 'acm_viewer_data',
          arguments: {
            action: 'open_workspace',
            payload: { rootDir: repoB },
          },
        },
        125
      )
    ).result.structuredContent;
    assert.strictEqual(path.resolve(openRepoBRes.activeRootDir), path.resolve(repoB));
    assert.strictEqual(openRepoBRes.overview.initialized, true);
    assert.strictEqual(openRepoBRes.workspaces.length, 1);

    const pluginEmptyExit = await pluginEmptyClient.close();
    assert.strictEqual(pluginEmptyExit, 0);

    // 3-13c. Antigravity condition: no roots/list capability + plugin cwd + restart recovers persisted workspace
    console.log('[Stage 4c] Verify persisted workspace auto-recovery without roots/list from plugin cwd');
    const koProjDir = path.join(tempRoot, 'workspace', 'ko-project');
    fs.mkdirSync(koProjDir, { recursive: true });
    fs.writeFileSync(
      path.join(koProjDir, 'package.json'),
      JSON.stringify({ name: 'ko-project', version: '1.0.0', scripts: {} }, null, 2)
    );
    const koInitRes = await runAcmInProcess(
      ['init', '--force', '--non-interactive', '--storage=sqlite', '--lang=ko'],
      koProjDir
    );
    assert.strictEqual(koInitRes.status, 0, `koProjDir init failed: ${koInitRes.stderr || koInitRes.stdout}`);

    const persistedHomeDir = path.join(tempRoot, 'persisted-acm-home');
    fs.mkdirSync(persistedHomeDir, { recursive: true });
    const seedClient = createInMemoryMcpClient({
      rootDir: pluginCwd,
      acmHome: persistedHomeDir,
    });
    await seedClient.sendRequest(
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'seed-no-roots-client', version: '1.0' },
      },
      131
    );
    seedClient.sendNotification('notifications/initialized', {});
    await seedClient.sendRequest(
      'tools/call',
      { name: 'acm_status', arguments: { rootDir: koProjDir } },
      132
    );
    assert.strictEqual(await seedClient.close(), 0);

    const restartClient = createInMemoryMcpClient({
      rootDir: pluginCwd,
      acmHome: persistedHomeDir,
    });
    await restartClient.sendRequest(
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'restart-no-roots-client', version: '1.0' },
      },
      141
    );
    restartClient.sendNotification('notifications/initialized', {});

    const recoveredViewer = (
      await restartClient.sendRequest('tools/call', { name: 'acm_viewer', arguments: {} }, 142)
    ).result.structuredContent;
    assert.strictEqual(
      path.resolve(recoveredViewer.rootDir),
      path.resolve(koProjDir),
      'Restarted MCP server from plugin cwd must auto-recover koProjDir from ~/.acm/workspaces.json'
    );
    assert.strictEqual(recoveredViewer.overview.initialized, true);
    assert.strictEqual(recoveredViewer.overview.isPluginOrInternalDir, false);
    assert.strictEqual(recoveredViewer.overview.language, 'ko');

    const recoveredOverview = (
      await restartClient.sendRequest(
        'tools/call',
        { name: 'acm_viewer_data', arguments: { action: 'overview' } },
        143
      )
    ).result.structuredContent;
    assert.strictEqual(
      path.resolve(recoveredOverview.rootDir),
      path.resolve(koProjDir),
      'acm_viewer_data overview without rootDir must resolve persisted workspace instead of pluginCwd'
    );

    const recoveredHtmlRes = await restartClient.sendRequest(
      'resources/read',
      { uri: 'ui://acm/viewer.html' },
      144
    );
    const recoveredHtml = recoveredHtmlRes.result.contents[0].text;
    assert.ok(recoveredHtml.includes('"lang":"ko"'), 'resources/read should use recovered Korean workspace lang');
    assert.ok(recoveredHtml.includes('"copyMap"'), 'resources/read should embed copyMap');

    assert.strictEqual(await restartClient.close(), 0);
    console.log('[PASS] IDE plugin cwd exclusion and uninitialized write guards verified.');

    // 3-13b. A running server picks up `acm config set language` for its default root without restart
    {
      const liveLangDir = path.join(tempRoot, 'live-lang-proj');
      fs.mkdirSync(liveLangDir, { recursive: true });
      assert.strictEqual(
        (await runAcmInProcess(['init', '--force', '--non-interactive', '--storage=sqlite', '--lang=ko'], liveLangDir))
          .status,
        0
      );
      const prevAcmLang = process.env.ACM_LANG;
      delete process.env.ACM_LANG;
      const liveClient = createInMemoryMcpClient({ rootDir: liveLangDir, acmHome: path.join(tempRoot, 'live-lang-home') });
      try {
        await liveClient.sendRequest(
          'initialize',
          { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'live-lang', version: '1.0' } },
          151
        );
        liveClient.sendNotification('notifications/initialized', {});
        const overviewLang = async (id) =>
          (await liveClient.sendRequest('tools/call', { name: 'acm_viewer_data', arguments: { action: 'overview' } }, id))
            .result.structuredContent.language;
        assert.strictEqual(await overviewLang(152), 'ko');
        const liveStatus = async (id) =>
          parseToolPayload(await liveClient.sendRequest('tools/call', { name: 'acm_status', arguments: {} }, id));
        assert.strictEqual((await liveStatus(1521)).languageDrift, undefined, 'fresh install must not report drift');
        // config.json edited by hand: acm_status reports rule files / meta.json still in ko
        const liveCfgPath = path.join(liveLangDir, '.agents', 'acm', 'config.json');
        const liveCfg = JSON.parse(fs.readFileSync(liveCfgPath, 'utf-8'));
        fs.writeFileSync(liveCfgPath, JSON.stringify({ ...liveCfg, language: 'en' }, null, 2) + '\n', 'utf-8');
        const driftStatus = await liveStatus(1522);
        assert.ok(driftStatus.languageDrift && driftStatus.languageDrift.mismatch, 'acm_status should report languageDrift');
        assert.strictEqual(driftStatus.languageDrift.expected, 'en');
        assert.strictEqual(driftStatus.languageDrift.command, 'acm config set language en');
        assert.ok(driftStatus.languageDrift.message.includes('[WARN]'), 'languageDrift.message should be localized (en)');
        assert.strictEqual(
          (await runAcmInProcess(['config', 'set', 'language', 'en'], liveLangDir, { env: { ACM_LANG: null } })).status,
          0
        );
        assert.strictEqual(await overviewLang(153), 'en', 'running MCP server did not pick up the language change');
        assert.strictEqual((await liveStatus(1531)).languageDrift, undefined, 'drift should clear after language sync');
      } finally {
        assert.strictEqual(await liveClient.close(), 0);
        if (prevAcmLang === undefined) delete process.env.ACM_LANG;
        else process.env.ACM_LANG = prevAcmLang;
      }
      console.log('[PASS] Running MCP server follows config.language changes without restart.');
    }

    // 3-14. Phase 3: Multi-IDE MCP & Antigravity plugin sync (--sync-plugin, --dedupe-global, parse protection)
    console.log('[Stage 5] Verify multi-IDE MCP config and Antigravity plugin sync (--sync-plugin)');
    const ideHome = path.join(tempRoot, 'ide-home');
    const ideProj = path.join(tempRoot, 'ide-project');
    const emptyIdeHome = path.join(tempRoot, 'empty-ide-home');
    fs.mkdirSync(path.join(ideHome, '.gemini', 'config'), { recursive: true });
    fs.mkdirSync(path.join(ideProj, '.vscode'), { recursive: true });
    fs.mkdirSync(emptyIdeHome, { recursive: true });

    const notInstalledRes = syncExistingIdePlugins({
      homeDir: emptyIdeHome,
      rootDir: ideProj,
      env: { CI: '', GITHUB_ACTIONS: '', ACM_SKIP_PLUGIN_SYNC: '' },
    });
    assert.strictEqual(notInstalledRes.skipped, true, 'syncExistingIdePlugins must not create unrequested plugin');
    assert.strictEqual(
      fs.existsSync(path.join(emptyIdeHome, '.gemini', 'config', 'plugins', 'agent-context-memory')),
      false
    );

    const globalGeminiMcpPath = path.join(ideHome, '.gemini', 'config', 'mcp_config.json');
    fs.writeFileSync(
      globalGeminiMcpPath,
      JSON.stringify(
        {
          mcpServers: {
            figma: { command: 'npx', args: ['-y', 'figma-developer-mcp'] },
            'agent-context-memory': { command: 'node', args: ['old/mcp-server.cjs'] },
          },
        },
        null,
        2
      ) + '\n',
      'utf-8'
    );

    const syncAgyRes = runCliSpawn(
      ['mcp', '--sync-plugin', '--ide=antigravity', '--json', `--root=${ideProj}`],
      ROOT_DIR,
      { env: { ACM_IDE_HOME: ideHome } }
    );
    assert.strictEqual(syncAgyRes.status, 0, syncAgyRes.stderr || syncAgyRes.stdout);
    const syncAgyJson = JSON.parse(syncAgyRes.stdout);
    assert.strictEqual(syncAgyJson.ok, true);
    assert.strictEqual(syncAgyJson.results[0].duplicateGlobalDetected, true);

    const pluginJson = JSON.parse(
      fs.readFileSync(
        path.join(ideHome, '.gemini', 'config', 'plugins', 'agent-context-memory', 'plugin.json'),
        'utf-8'
      )
    );
    assert.strictEqual(pluginJson.name, 'agent-context-memory');
    assert.strictEqual(pluginJson.version, '0.8.0');

    // Dry-run dedupe must leave global mcp_config.json unchanged
    const dryDedupeJson = syncIdePlugins({
      rootDir: ROOT_DIR,
      homeDir: ideHome,
      ide: 'antigravity',
      dedupeGlobal: true,
      dryRun: true,
    });
    assert.strictEqual(dryDedupeJson.ok, true);
    assert.ok(
      JSON.parse(fs.readFileSync(globalGeminiMcpPath, 'utf-8')).mcpServers['agent-context-memory'],
      '--dry-run must not mutate global mcp_config.json'
    );

    // Real dedupe creates backup, removes agent-context-memory, and preserves figma
    const dedupeJson = syncIdePlugins({
      rootDir: ROOT_DIR,
      homeDir: ideHome,
      ide: 'antigravity',
      dedupeGlobal: true,
      dryRun: false,
    });
    assert.strictEqual(dedupeJson.ok, true);
    assert.strictEqual(dedupeJson.results[0].globalDedupeStatus, 'deduped');
    assert.ok(fs.existsSync(dedupeJson.results[0].globalBackupPath), 'Global backup missing after dedupe');
    const afterGlobal = JSON.parse(fs.readFileSync(globalGeminiMcpPath, 'utf-8'));
    assert.strictEqual(afterGlobal.mcpServers['agent-context-memory'], undefined);
    assert.deepStrictEqual(afterGlobal.mcpServers.figma, {
      command: 'npx',
      args: ['-y', 'figma-developer-mcp'],
    });

    // Existing Antigravity plugin auto-updates via syncExistingIdePlugins
    const pluginJsonPath = path.join(
      ideHome,
      '.gemini',
      'config',
      'plugins',
      'agent-context-memory',
      'plugin.json'
    );
    fs.writeFileSync(
      pluginJsonPath,
      JSON.stringify({ name: 'agent-context-memory', version: '0.3.0' }, null, 2),
      'utf-8'
    );
    const existingSyncRes = syncExistingIdePlugins({
      homeDir: ideHome,
      rootDir: ideProj,
      env: { CI: '', GITHUB_ACTIONS: '', ACM_SKIP_PLUGIN_SYNC: '' },
    });
    assert.strictEqual(existingSyncRes.skipped, false);
    assert.strictEqual(JSON.parse(fs.readFileSync(pluginJsonPath, 'utf-8')).version, '0.8.0');

    // VS Code, Cursor, Claude, Windsurf non-destructive sync
    const vscodePath = path.join(ideProj, '.vscode', 'mcp.json');
    fs.writeFileSync(
      vscodePath,
      JSON.stringify(
        {
          inputs: [{ id: 'demo', type: 'promptString' }],
          servers: { other: { type: 'stdio', command: 'echo' } },
        },
        null,
        2
      ),
      'utf-8'
    );
    const multiIdeJson = syncIdePlugins({
      rootDir: ideProj,
      homeDir: ideHome,
      ide: 'vscode,cursor,claude,windsurf',
    });
    assert.strictEqual(multiIdeJson.ok, true);
    const vscodeObj = JSON.parse(fs.readFileSync(vscodePath, 'utf-8'));
    assert.strictEqual(vscodeObj.servers['agent-context-memory'].type, 'stdio');
    assert.ok(vscodeObj.servers.other && Array.isArray(vscodeObj.inputs), 'VS Code existing keys lost');

    const cursorObj = JSON.parse(fs.readFileSync(path.join(ideHome, '.cursor', 'mcp.json'), 'utf-8'));
    assert.ok(cursorObj.mcpServers['agent-context-memory'].args.includes('agent-context-memory@latest'));
    const claudeObj = JSON.parse(fs.readFileSync(path.join(ideProj, '.mcp.json'), 'utf-8'));
    assert.ok(claudeObj.mcpServers['agent-context-memory'].args.includes('agent-context-memory@latest'));
    const windsurfObj = JSON.parse(
      fs.readFileSync(path.join(ideHome, '.codeium', 'windsurf', 'mcp_config.json'), 'utf-8')
    );
    assert.ok(windsurfObj.mcpServers['agent-context-memory'].args.includes('agent-context-memory@latest'));

    // Malformed JSONC/JSON must not be overwritten
    const badJson = '{ invalid json // comment\n';
    fs.writeFileSync(vscodePath, badJson, 'utf-8');
    const badSyncJson = syncIdePlugins({
      rootDir: ideProj,
      homeDir: ideHome,
      ide: 'vscode',
    });
    assert.strictEqual(badSyncJson.ok, true);
    assert.strictEqual(badSyncJson.results[0].status, 'parse_error');
    assert.strictEqual(fs.readFileSync(vscodePath, 'utf-8'), badJson, 'Malformed .vscode/mcp.json was overwritten');

    console.log('[PASS] Multi-IDE MCP & Antigravity plugin sync, dedupe backup, and parse protection verified.');

    // Phase 6. acm_viewer_data task_commit_preview / task_commit (stdio JSON-RPC must stay clean)
    {
      const cDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-mcp-commit-'));
      const cHome = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-mcp-commit-home-'));
      const cGit = (args) => runGit(args, cDir);
      let cProc = null;
      try {
        cGit(['init']);
        cGit(['config', 'user.email', 'acm-test@example.com']);
        cGit(['config', 'user.name', 'ACM Test']);
        cGit(['config', 'commit.gpgsign', 'false']);
        fs.writeFileSync(path.join(cDir, '.gitignore'), '.agents/\n');
        const { saveConfig: saveCfg } = require('../scripts/acm/storage/config.cjs');
        const { createMemoryStore: mkStore } = require('../scripts/acm/storage/memory-store.cjs');
        saveCfg(cDir, { storage: { provider: 'sqlite', markdownProjection: false }, language: 'en' });
        fs.writeFileSync(path.join(cDir, 'seed.txt'), 'seed\n');
        cGit(['add', '-A']);
        cGit(['commit', '-m', 'init']);

        const cs = mkStore(cDir, { lang: 'en', skipProjection: true });
        let cReady;
        try {
          cReady = cs.upsertTask({
            title: 'MCP ready commit task',
            status: 'ready',
            purpose: 'p',
            results: ['r'],
            targets: ['mcp-a.txt'],
          });
        } finally {
          cs.close();
        }
        fs.writeFileSync(path.join(cDir, 'mcp-a.txt'), 'a\n');

        cProc = spawn(process.execPath, [MCP_SERVER_PATH], {
          cwd: cDir,
          env: { ...process.env, ACM_HOME: cHome, ACM_ROOT_DIR: cDir },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        const cClient = createMcpClient(cProc);
        await cClient.sendRequest('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'commit-test', version: '1' } }, 9001);

        const pvResp = await cClient.sendRequest(
          'tools/call',
          { name: 'acm_viewer_data', arguments: { action: 'task_commit_preview', payload: { mode: 'single', idOrCode: cReady.code }, rootDir: cDir } },
          9002
        );
        assert.ok(!pvResp.result.isError, JSON.stringify(pvResp));
        assert.strictEqual(pvResp.result.structuredContent.canCommit, true);
        assert.ok(pvResp.result.structuredContent.files.some((f) => f.file === 'mcp-a.txt'));

        const noConfirmResp = await cClient.sendRequest(
          'tools/call',
          { name: 'acm_viewer_data', arguments: { action: 'task_commit', payload: { mode: 'single', idOrCode: cReady.code }, rootDir: cDir } },
          9003
        );
        assert.strictEqual(noConfirmResp.result.isError, true, 'task_commit must require confirm');

        const roResp = await cClient.sendRequest(
          'tools/call',
          { name: 'acm_viewer_data', arguments: { action: 'task_commit', payload: { mode: 'single', idOrCode: cReady.code, confirm: true, readOnly: true }, rootDir: cDir } },
          9004
        );
        assert.strictEqual(roResp.result.isError, true, 'task_commit must honor readOnly');

        const commitResp = await cClient.sendRequest(
          'tools/call',
          { name: 'acm_viewer_data', arguments: { action: 'task_commit', payload: { mode: 'single', idOrCode: cReady.code, confirm: true, customMessage: 'feat: mcp commit' }, rootDir: cDir } },
          9005
        );
        assert.ok(!commitResp.result.isError, JSON.stringify(commitResp));
        assert.strictEqual(commitResp.result.structuredContent.ok, true);
        assert.strictEqual(commitResp.result.structuredContent.committed.length, 1);
        assert.ok(commitResp.result.structuredContent.committed[0].sha);
        const cLog = cGit(['log', '-1', '--pretty=%s']);
        assert.strictEqual(String(cLog && cLog.stdout !== undefined ? cLog.stdout : cLog).trim(), 'feat: mcp commit');

        const doneStore = mkStore(cDir, { lang: 'en', skipProjection: true });
        try {
          assert.strictEqual(doneStore.getTask(cReady.code).status, 'done');
        } finally {
          doneStore.close();
        }
        console.log('[PASS] acm_viewer_data task_commit_preview/task_commit verified over stdio.');
      } finally {
        if (cProc && cProc.exitCode === null) {
          try {
            cProc.stdin.end();
            cProc.kill();
          } catch (_) {}
        }
        for (const d of [cDir, cHome]) {
          try {
            fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
          } catch (_) {}
        }
      }
    }

    console.log('=== All stdio MCP Server E2E tests passed (0 errors) ===\n');
  } finally {
    if (activeProc && activeProc.exitCode === null) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try {
            activeProc.kill('SIGKILL');
          } catch (_) {}
          resolve();
        }, 2000);
        activeProc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          activeProc.stdin.end();
        } catch (_) {}
      });
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch (err) {
      console.error(`[WARN] Cleanup failed: ${err.message}`);
    }
  }
}

runTests().catch((err) => {
  console.error('[TEST FAILED]', err);
  process.exit(1);
});
