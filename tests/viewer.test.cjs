/**
 * tests/viewer.test.cjs
 *
 * Read-Model, CLI/TUI(acm view), 로컬 HTTP 서버(acm ui), 정적 HTML 내보내기(--format=html) 검증 스위트.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const vm = require('vm');
const assert = require('assert');
const { spawnSync } = require('child_process');

const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { saveConfig, loadConfig } = require('../scripts/acm/storage/config.cjs');
const { openGlobalStore } = require('../scripts/acm/storage/global-store.cjs');
const {
  resolveMirrorProjectId,
  resolveDefaultExternalDbPath,
  syncToMirror,
} = require('../scripts/acm/storage/shadow-mirror.cjs');
const {
  getWorkspaceRegistryPath,
  loadRegisteredWorkspaces,
  registerWorkspace,
} = require('../scripts/acm/storage/workspace-registry.cjs');
const {
  getViewerOverview,
  computeViewerDataSignature,
  listViewerItems,
  searchViewerItems,
  getViewerItemDetail,
  buildViewerSnapshot,
  upsertViewerTask,
  deleteViewerTask,
  completeViewerTask,
  runViewerCompact,
  isIdeInternalOrPluginDir,
  listViewerWorkspaces,
} = require('../scripts/acm/viewer/read-model.cjs');
const { startViewerServer } = require('../scripts/acm/ui-viewer.cjs');
const { UI_COPY, renderViewerHtml } = require('../scripts/acm/viewer/ui-template.cjs');

const ROOT_DIR = path.resolve(__dirname, '..');
const CLI_PATH = path.join(ROOT_DIR, 'bin', 'agent-context-memory.js');

function requestHttp(url, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = http.request(
      {
        // 동기 Git 실행으로 이벤트 루프가 오래 멈추면 재사용하려던 유휴 연결이 끊겨 ECONNRESET이 난다.
        agent: false,
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (_) {}
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text,
            json,
          });
        });
      }
    );
    req.on('error', reject);
    if (body !== null && body !== undefined) {
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

function fullShaFixture() {
  return '4c83eb4a1b2c3d4e5f60718293a4b5c6d7e8f901';
}

function loadEsmViewerModule(relPath) {
  const esbuild = require('esbuild');
  const fullPath = path.join(ROOT_DIR, relPath);
  const src = fs.readFileSync(fullPath, 'utf-8');
  const transformed = esbuild.transformSync(src, { format: 'cjs', loader: 'js' });
  const mod = { exports: {} };
  const listeners = new Set();
  const postedMessages = [];
  const mockWindow = {
    addEventListener(type, fn) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'message') listeners.delete(fn);
    },
    parent: {
      postMessage(msg) {
        postedMessages.push(msg);
        if (mockWindow.__onParentPost) {
          mockWindow.__onParentPost(msg, (data) => {
            for (const fn of listeners) fn({ data });
          });
        }
      },
    },
  };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    require,
    console,
    setTimeout,
    clearTimeout,
    URL,
    AbortSignal,
    window: mockWindow,
    document: {},
    navigator: {},
    fetch: async () => {
      throw new Error('fetch not mocked');
    },
  };
  vm.runInNewContext(transformed.code, sandbox, { filename: fullPath });
  return {
    sandbox,
    exports: mod.exports,
    mockWindow,
    postedMessages,
    getListenerCount: () => listeners.size,
  };
}

async function runTests() {
  console.log('=== Starting Agent Context Memory Viewer Tests ===');

  const sqliteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-viewer-sqlite-'));
  const mdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-viewer-md-'));

  try {
    // 1. Seed SQLite workspace with tasks (active, done, archived), pattern (with XSS & secret), ADR
    saveConfig(sqliteDir, {
      storage: { provider: 'sqlite', markdownProjection: false },
      language: 'en',
    });
    const store = createMemoryStore(sqliteDir, { lang: 'en', skipProjection: true });
    let activeTask;
    let doneTask;
    let oldArchivedTask;
    let pat;
    let adr;
    try {
      activeTask = store.upsertTask({
        title: 'Active Viewer Task',
        status: 'in_progress',
        purpose: 'Verify viewer read-model listing and editing',
        results: ['Added read-model'],
        targets: ['scripts/acm/viewer/read-model.cjs'],
      });
      doneTask = store.upsertTask(
        {
          title: 'Completed Task For Secret Test',
          status: 'done',
          purpose: 'Token check ghp_1234567890abcdefghij123456',
          results: ['Verified secret scrubbing', activeTask.code + ' / ' + activeTask.code.toLowerCase()],
          targets: ['scripts/acm/storage/secret-scrubber.cjs'],
          commitSha: 'abcdef1234567',
        },
        { skipValidation: true }
      );
      oldArchivedTask = store.upsertTask(
        {
          title: 'Legacy Archived Task',
          status: 'done',
          purpose: 'Old work archived long ago',
          results: ['Archived cleanly'],
          targets: ['scripts/acm/legacy.cjs'],
          completedAt: '2025-01-01T00:00:00.000Z',
        },
        { skipValidation: true }
      );
      pat = store.upsertPattern({
        category: 'Security',
        title: 'Escape XSS </script><img src=x onerror=alert(1)>',
        summary: 'Always escape HTML output',
        symptom: 'Raw </script> tag breaks inline script',
        solution: 'Use escapeHtml and serializeInlineJson',
        relatedFiles: ['scripts/acm/viewer/ui-template.cjs'],
        tags: ['xss', 'viewer', activeTask.code, doneTask.code.toLowerCase(), activeTask.code],
      });
      adr = store.upsertAdr({
        title: 'Adopt Zero-Dependency Local Viewer',
        relatedTaskCode: activeTask.code,
        summary: 'Use Node built-in http without external frontend packages',
        relatedArea: 'scripts/acm/viewer/',
        context: 'Need offline-safe viewer',
        decision: 'Self-contained HTML template',
        impact: 'Zero extra npm dependencies',
      });
      store.compact({ dryRun: false, doneTaskFtsDays: 90, vacuum: false });
    } finally {
      store.close();
    }

    // 2. Test read-model.cjs on SQLite
    const overview = getViewerOverview(sqliteDir, { lang: 'en' });
    assert.strictEqual(overview.provider, 'sqlite');
    assert.strictEqual(overview.counts.tasks.total, 3);
    assert.strictEqual(overview.counts.tasks.archived, 1);
    assert.strictEqual(overview.counts.tasks.visible, 2);
    assert.strictEqual(overview.counts.patterns.total, 1);
    assert.strictEqual(overview.counts.adrs.total, 1);
    assert.strictEqual(overview.counts.archive, 1);

    const tasksTab = listViewerItems(sqliteDir, { tab: 'tasks', status: 'all' });
    assert.strictEqual(tasksTab.total, 2, 'tasks tab must exclude archived tasks');
    assert.ok(tasksTab.items.some((t) => t.code === activeTask.code));
    assert.ok(!tasksTab.items.some((t) => t.code === oldArchivedTask.code));

    const activeFilter = listViewerItems(sqliteDir, { tab: 'tasks', status: 'active' });
    assert.strictEqual(activeFilter.total, 1);
    assert.strictEqual(activeFilter.items[0].code, activeTask.code);

    const patTab = listViewerItems(sqliteDir, { tab: 'patterns' });
    assert.strictEqual(patTab.total, 1);
    assert.strictEqual(patTab.items[0].code, pat.code);

    const adrTab = listViewerItems(sqliteDir, { tab: 'adrs' });
    assert.strictEqual(adrTab.total, 1);
    assert.strictEqual(adrTab.items[0].code, adr.code);

    const archiveTab = listViewerItems(sqliteDir, { tab: 'archive' });
    assert.strictEqual(archiveTab.total, 1);
    assert.strictEqual(archiveTab.items[0].code, oldArchivedTask.code);

    const searchAll = searchViewerItems(sqliteDir, { query: 'Zero-Dependency' });
    assert.ok(searchAll.items.some((i) => i.code === adr.code));

    const searchArchive = searchViewerItems(sqliteDir, { query: 'Legacy Archived', kind: 'archive' });
    assert.strictEqual(searchArchive.total, 1);
    assert.strictEqual(searchArchive.items[0].code, oldArchivedTask.code);

    const detail = getViewerItemDetail(sqliteDir, { idOrCode: activeTask.code });
    assert.ok(detail && detail.code === activeTask.code);

    const links = (item) => item.relatedRecords.map((ref) => ref.code).sort();
    assert.deepStrictEqual(links(detail), [pat.code, adr.code, doneTask.code].sort());
    const incoming = detail.relatedRecords.find((ref) => ref.code === doneTask.code);
    assert.deepStrictEqual(incoming.relations, ['referenced_by']);
    assert.strictEqual(incoming.status, 'done');
    assert.ok(!('purpose' in incoming) && !('relatedRecords' in incoming));
    const doneDetail = getViewerItemDetail(sqliteDir, { kind: 'task', idOrCode: doneTask.uid });
    assert.deepStrictEqual(links(doneDetail), [activeTask.code, pat.code].sort());
    assert.deepStrictEqual(doneDetail.relatedRecords.find((ref) => ref.kind === 'task').relations, ['references']);
    const patternDetail = getViewerItemDetail(sqliteDir, { idOrCode: pat.code });
    assert.deepStrictEqual(links(patternDetail), [activeTask.code, doneTask.code].sort());
    const adrDetail = getViewerItemDetail(sqliteDir, { kind: 'adr', idOrCode: adr.uid });
    assert.deepStrictEqual(links(adrDetail), [activeTask.code]);

    const scrubbedSnap = buildViewerSnapshot(sqliteDir, { scrubSecrets: true });
    assert.ok(scrubbedSnap.redactedCount >= 1, 'Snapshot must redact ghp_ secret by default');
    const scrubbedDone = scrubbedSnap.tabs.tasks.find((t) => t.code === doneTask.code);
    assert.deepStrictEqual(links(scrubbedDone), links(doneDetail));
    assert.deepStrictEqual(links(scrubbedSnap.tabs.patterns[0]), links(patternDetail));
    assert.deepStrictEqual(links(scrubbedSnap.tabs.adrs[0]), links(adrDetail));
    assert.ok(!scrubbedDone.purpose.includes('ghp_1234567890'), 'Secret must be redacted in scrubbed snapshot');

    const rawSnap = buildViewerSnapshot(sqliteDir, { scrubSecrets: false });
    const rawDone = rawSnap.tabs.tasks.find((t) => t.code === doneTask.code);
    assert.ok(rawDone.purpose.includes('ghp_1234567890'), '--no-scrub must preserve raw text');

    console.log('[PASS] read-model.cjs overview, tabs, search, detail, and secret scrubbing verified.');

    // 3. Test CLI `acm view` (static, --json, --id, Non-TTY -i fallback)
    const viewStaticRes = spawnSync(process.execPath, [CLI_PATH, 'view', '--tab=tasks', '--no-color'], {
      cwd: sqliteDir,
      encoding: 'utf-8',
    });
    assert.strictEqual(viewStaticRes.status, 0, `acm view failed: ${viewStaticRes.stderr || viewStaticRes.stdout}`);
    assert.ok(viewStaticRes.stdout.includes(activeTask.code));

    const viewJsonRes = spawnSync(
      process.execPath,
      [CLI_PATH, 'view', '--id=' + activeTask.code, '--json'],
      { cwd: sqliteDir, encoding: 'utf-8' }
    );
    assert.strictEqual(viewJsonRes.status, 0);
    const viewJson = JSON.parse(viewJsonRes.stdout);
    assert.strictEqual(viewJson.ok, true);
    assert.strictEqual(viewJson.item.code, activeTask.code);

    const viewTuiFallbackRes = spawnSync(process.execPath, [CLI_PATH, 'view', '-i'], {
      cwd: sqliteDir,
      encoding: 'utf-8',
      timeout: 15000,
    });
    assert.strictEqual(viewTuiFallbackRes.status, 0, 'Non-TTY -i must fall back immediately without hanging');
    assert.ok(viewTuiFallbackRes.stdout.includes(activeTask.code));

    console.log('[PASS] cli-viewer.cjs (acm view static, --json, Non-TTY -i fallback) verified.');

    // 4. Test `acm export --format=html` offline HTML, XSS escaping, and secret scrubbing
    const htmlOutPath = path.join(sqliteDir, 'out', 'viewer.html');
    const exportHtmlRes = spawnSync(
      process.execPath,
      [CLI_PATH, 'export', '--format=html', `--out=${htmlOutPath}`, '--json'],
      { cwd: sqliteDir, encoding: 'utf-8' }
    );
    assert.strictEqual(
      exportHtmlRes.status,
      0,
      `acm export --format=html failed: ${exportHtmlRes.stderr || exportHtmlRes.stdout}`
    );
    const exportPayload = JSON.parse(exportHtmlRes.stdout);
    assert.strictEqual(exportPayload.format, 'html');
    assert.ok(exportPayload.redactedCount >= 1);

    const exportedHtml = fs.readFileSync(htmlOutPath, 'utf-8');
    assert.ok(!/<script[^>]+src=/i.test(exportedHtml), 'Exported HTML must have zero external script src');
    assert.ok(!/<link[^>]+href=/i.test(exportedHtml), 'Exported HTML must have zero external link href');
    assert.ok(!exportedHtml.includes('ghp_1234567890'), 'Exported HTML must scrub secrets by default');
    assert.ok(!exportedHtml.includes('</script><img'), 'Raw </script> XSS payload must be escaped in inline JSON');
    assert.ok(exportedHtml.includes('\\u003c/script\\u003e'), 'Serialized inline JSON must unicode-escape </script>');

    // 오프라인 번들의 존재 여부와 단일 인라인 스크립트의 구문을 검증한다.
    const bundlePath = path.join(ROOT_DIR, 'scripts', 'acm', 'viewer', 'ui-bundle.cjs');
    assert.ok(fs.existsSync(bundlePath), 'ui-bundle.cjs must exist');
    const exportedScripts = exportedHtml.match(/<script>/g) || [];
    assert.strictEqual(exportedScripts.length, 1, 'Exported HTML must contain exactly one inline <script>');
    const exportedScriptMatch = exportedHtml.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(exportedScriptMatch, 'Exported HTML must have extractable inline script');
    new vm.Script(exportedScriptMatch[1]);

    const htmlRawOutPath = path.join(sqliteDir, 'out', 'viewer-raw.html');
    const exportRawRes = spawnSync(
      process.execPath,
      [CLI_PATH, 'export', '--format=html', '--no-scrub', `--out=${htmlRawOutPath}`],
      { cwd: sqliteDir, encoding: 'utf-8' }
    );
    assert.strictEqual(exportRawRes.status, 0);
    assert.ok(fs.readFileSync(htmlRawOutPath, 'utf-8').includes('ghp_1234567890'));

    console.log('[PASS] acm export --format=html offline bundle, XSS safety, and scrubbing verified.');

    // 5. Test `ui-viewer.cjs` HTTP server (read APIs, security guards, governance guards, compact, --read-only)
    const srv = await startViewerServer(sqliteDir, { port: 0, lang: 'en' });
    try {
      const rootRes = await requestHttp(`${srv.url}/`);
      assert.strictEqual(rootRes.status, 200);
      assert.ok(rootRes.headers['content-security-policy'], 'CSP header must be present');
      assert.ok(rootRes.text.includes('ACM Local Viewer'));
      assert.ok(!/<script[^>]+src=/i.test(rootRes.text), 'Viewer HTML must have zero external script src');
      assert.ok(!/<link[^>]+href=/i.test(rootRes.text), 'Viewer HTML must have zero external link href');
      const rootScriptMatch = rootRes.text.match(/<script>([\s\S]*?)<\/script>/);
      assert.ok(rootScriptMatch, 'Viewer HTML must contain inline script');
      new vm.Script(rootScriptMatch[1]);

      const ovRes = await requestHttp(`${srv.url}/api/overview`);
      assert.strictEqual(ovRes.status, 200);
      assert.strictEqual(ovRes.json.provider, 'sqlite');
      assert.ok(
        typeof ovRes.json.dataSignature === 'string' && ovRes.json.dataSignature.startsWith('sqlite:1:'),
        'HTTP /api/overview must include sqlite dataSignature'
      );

      const itemsRes = await requestHttp(`${srv.url}/api/items?tab=tasks&status=all`);
      assert.strictEqual(itemsRes.status, 200);
      assert.strictEqual(itemsRes.json.total, 2);

      const searchRes = await requestHttp(`${srv.url}/api/search?q=Zero-Dependency`);
      assert.strictEqual(searchRes.status, 200);
      assert.ok(searchRes.json.items.some((i) => i.code === adr.code));

      const local = createMemoryStore(sqliteDir, { skipProjection: true });
      try {
        local.reportSession({ agent: 'codex', sessionId: 'viewer-test', cwd: sqliteDir, taskId: activeTask.code, source: 'cli' });
        require('../scripts/acm/storage/checkpoints.cjs').checkpoint(local, activeTask.code, {
          patch: { expectedVersion: 0, next: '인수인계 전용 문구' },
        });
      } finally { local.close(); }
      const archiveStatus = (token, body = { action: 'status' }) => requestHttp(`${srv.url}/api/session-archive`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ACM-Token': token },
        body,
      });
      assert.equal((await archiveStatus('')).status, 403);
      assert.equal((await archiveStatus(srv.sessionToken)).json.result.policy.mode, 'balanced');
      // 태스크를 선택하지 않아도 프로젝트 정책과 정리 미리보기를 사용할 수 있다.
      const policy = { mode: 'custom', maxMiB: 64, days: 14, overflow: 'stop', targets: ['patch'] };
      const archiveRequest = body => archiveStatus(srv.sessionToken, body);
      assert.equal((await archiveRequest({ action: 'policy', policy })).status, 200);
      assert.deepStrictEqual((await archiveRequest()).json.result.policy, policy);
      const cleanup = (await archiveRequest({ action: 'cleanup' })).json.result;
      assert.ok(cleanup.review && Array.isArray(cleanup.items));
      assert.equal((await archiveRequest({ action: 'policy', policy: { mode: 'balanced' } })).status, 200);
      const readTranscript = token => requestHttp(`${srv.url}/api/tasks/transcript`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ACM-Token': token },
        body: { idOrCode: activeTask.uid, transcript: { agent: 'codex', sessionId: 'viewer-test' } },
      });
      assert.equal((await readTranscript('')).status, 403);
      const page = (await readTranscript(srv.sessionToken)).json.item;
      assert.equal(page.status, 'unavailable');
      assert.equal(page.checkpoint.next, '인수인계 전용 문구');
      const previewHandoff = token => requestHttp(`${srv.url}/api/tasks/handoff`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ACM-Token': token },
        body: { idOrCode: activeTask.uid },
      });
      assert.equal((await previewHandoff('')).status, 403);
      const handoff = await previewHandoff(srv.sessionToken);
      assert.equal(handoff.status, 200);
      assert.match(handoff.json.item.prompt, /인수인계 전용 문구/);
      const itemRes = await requestHttp(`${srv.url}/api/item?id=${activeTask.code}`);
      assert.equal(itemRes.json.item.hasCheckpoint, true);
      assert.doesNotMatch(itemRes.text, /인수인계 전용 문구/);
      assert.strictEqual(itemRes.status, 200);
      assert.strictEqual(itemRes.json.item.code, activeTask.code);
      assert.deepStrictEqual(links(itemRes.json.item), links(detail));

      const expJsonRes = await requestHttp(`${srv.url}/api/export?format=json`);
      assert.strictEqual(expJsonRes.status, 200);
      assert.ok(Array.isArray(expJsonRes.json.tabs.tasks));
      assert.doesNotMatch(expJsonRes.text, /인수인계 전용 문구/);

      const expHtmlRes = await requestHttp(`${srv.url}/api/export?format=html`);
      assert.strictEqual(expHtmlRes.status, 200);
      assert.ok(expHtmlRes.text.includes('<!DOCTYPE html>'));

      // Security checks: missing token, bad token, bad Host, non-JSON Content-Type
      const noTokRes = await requestHttp(`${srv.url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: { title: 'Blocked' },
      });
      assert.strictEqual(noTokRes.status, 403);

      const badTokRes = await requestHttp(`${srv.url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': 'wrong-token' },
        body: { title: 'Blocked' },
      });
      assert.strictEqual(badTokRes.status, 403);

      const badHostRes = await requestHttp(`${srv.url}/api/overview`, {
        headers: { Host: 'evil.example:43821' },
      });
      assert.strictEqual(badHostRes.status, 403);

      const badCtRes = await requestHttp(`${srv.url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'X-ACM-Token': srv.sessionToken },
        body: '{"title":"x"}',
      });
      assert.strictEqual(badCtRes.status, 415);

      // Governance checks: block done transition, enforce ready 3-elements, block editing done task
      const doneBlockRes = await requestHttp(`${srv.url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { title: 'Should Fail', status: 'done' },
      });
      assert.strictEqual(doneBlockRes.status, 400);

      const readyMissingRes = await requestHttp(`${srv.url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { title: 'Incomplete Ready', status: 'ready' },
      });
      assert.strictEqual(readyMissingRes.status, 400);

      const editDoneRes = await requestHttp(`${srv.url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { idOrCode: doneTask.code, title: 'Cannot Edit Done' },
      });
      assert.strictEqual(editDoneRes.status, 400);

      // Valid create + update to ready
      const createRes = await requestHttp(`${srv.url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { title: 'Viewer Created Task', status: 'todo', purpose: 'Test create via UI API' },
      });
      assert.strictEqual(createRes.status, 200);
      assert.strictEqual(createRes.json.ok, true);
      const createdCode = createRes.json.task.code;

      const updateReadyRes = await requestHttp(`${srv.url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: {
          idOrCode: createdCode,
          status: 'ready',
          purpose: 'Ready via API',
          results: ['Verified 3-element guard'],
          targets: ['tests/viewer.test.cjs'],
        },
      });
      assert.strictEqual(updateReadyRes.status, 200);
      assert.strictEqual(updateReadyRes.json.task.status, 'ready');
      assert.ok(
        updateReadyRes.json.overview &&
          updateReadyRes.json.overview.dataSignature &&
          updateReadyRes.json.overview.dataSignature !== ovRes.json.dataSignature,
        'HTTP task update must advance dataSignature'
      );

      // Compact dry-run + execute
      const compactDryRes = await requestHttp(`${srv.url}/api/compact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { dryRun: true, days: 0 },
      });
      assert.strictEqual(compactDryRes.status, 200);
      assert.strictEqual(compactDryRes.json.result.dryRun, true);
      assert.strictEqual(compactDryRes.json.result.archivedTasksCount, 1);

      const compactExecRes = await requestHttp(`${srv.url}/api/compact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { dryRun: false, days: 0, noVacuum: true },
      });
      assert.strictEqual(compactExecRes.status, 200);
      assert.strictEqual(compactExecRes.json.result.archivedTasksCount, 1);

      const archiveAfterRes = await requestHttp(`${srv.url}/api/items?tab=archive`);
      assert.strictEqual(archiveAfterRes.status, 200);
      assert.strictEqual(archiveAfterRes.json.total, 2);

      // Task deletion, completion, confirmation guards & cleanup suggestions over HTTP API
      const apiProgRes = await requestHttp(`${srv.url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { title: 'Viewer Protected InProgress', status: 'in_progress' },
      });
      assert.strictEqual(apiProgRes.status, 200);
      const apiProgCode = apiProgRes.json.task.code;

      const apiPausedRes = await requestHttp(`${srv.url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { title: 'Viewer Empty Paused Candidate', status: 'paused' },
      });
      assert.strictEqual(apiPausedRes.status, 200);
      const apiPausedCode = apiPausedRes.json.task.code;

      const ovBeforeDel = await requestHttp(`${srv.url}/api/overview`);
      assert.strictEqual(ovBeforeDel.status, 200);
      assert.ok(Array.isArray(ovBeforeDel.json.cleanupSuggestions));
      assert.ok(ovBeforeDel.json.cleanupSuggestions.some((s) => s.code === apiPausedCode && s.reasonCode === 'empty_paused'));

      const delNoToken = await requestHttp(`${srv.url}/api/tasks/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: { idOrCode: apiPausedCode, confirm: true },
      });
      assert.strictEqual(delNoToken.status, 403);

      const delReadyErr = await requestHttp(`${srv.url}/api/tasks/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { idOrCode: createdCode, confirm: true },
      });
      assert.strictEqual(delReadyErr.status, 400);

      const delProgErr = await requestHttp(`${srv.url}/api/tasks/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { idOrCode: apiProgCode, confirm: true },
      });
      assert.strictEqual(delProgErr.status, 400);

      const delNoConfirm = await requestHttp(`${srv.url}/api/tasks/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { idOrCode: apiPausedCode },
      });
      assert.strictEqual(delNoConfirm.status, 400);

      const delPausedOk = await requestHttp(`${srv.url}/api/tasks/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { idOrCode: apiPausedCode, confirm: true },
      });
      assert.strictEqual(delPausedOk.status, 200);
      assert.strictEqual(delPausedOk.json.ok, true);
      assert.strictEqual(delPausedOk.json.deleted.code, apiPausedCode);
      assert.ok(/not reverted|원복되지/i.test(delPausedOk.json.notice));
      assert.strictEqual(
        delPausedOk.json.overview.cleanupSuggestions.some((s) => s.code === apiPausedCode),
        false
      );

      const completeNoConfirm = await requestHttp(`${srv.url}/api/tasks/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { idOrCode: apiProgCode },
      });
      assert.strictEqual(completeNoConfirm.status, 400);

      // 수동 완료는 사유가 필요하다(거부 시 상태 유지).
      const completeNoReason = await requestHttp(`${srv.url}/api/tasks/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { idOrCode: apiProgCode, confirm: true },
      });
      assert.strictEqual(completeNoReason.status, 400);
      assert.match(completeNoReason.json.error, /reason/i);

      const completeOk = await requestHttp(`${srv.url}/api/tasks/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { idOrCode: apiProgCode, confirm: true, commitSha: 'a1b2c3d', reason: 'Viewer API fixture' },
      });
      assert.strictEqual(completeOk.status, 200);
      assert.strictEqual(completeOk.json.task.status, 'done');
      assert.strictEqual(completeOk.json.task.completionType, 'manual');
      assert.strictEqual(completeOk.json.task.completionReason, 'Viewer API fixture');

      const sameTitle = await requestHttp(`${srv.url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { title: 'Viewer Protected InProgress', status: 'todo' },
      });
      assert.strictEqual(sameTitle.status, 200);
      const comparison = sameTitle.json.overview.cleanupSuggestions.find((s) => s.code === sameTitle.json.task.code);
      assert.strictEqual(comparison.relatedUid, apiProgRes.json.task.uid);
      assert.deepStrictEqual(comparison.recommendedActions, ['compare']);
      assert.doesNotMatch(comparison.reason, /a1b2c3d|delete/i);

      const linkedTask = await requestHttp(`${srv.url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: {
          title: apiProgCode + ' 후속',
          purpose: [apiProgCode, activeTask.code + 'XYZ', 'prefix' + activeTask.code, apiPausedCode].join(' '),
        },
      });
      assert.strictEqual(linkedTask.status, 200);
      const getLinked = () => getViewerItemDetail(sqliteDir, { idOrCode: linkedTask.json.task.code });
      assert.deepStrictEqual(links(getLinked()), [apiProgCode]);

      const delDoneApi = await requestHttp(`${srv.url}/api/tasks/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { idOrCode: apiProgCode, confirm: true },
      });
      assert.strictEqual(delDoneApi.status, 200);
      assert.strictEqual(delDoneApi.json.deleted.status, 'done');
      assert.deepStrictEqual(links(getLinked()), []);

      // Manual archive of a selected done task over HTTP API
      const postArchive = (body, token = srv.sessionToken) =>
        requestHttp(`${srv.url}/api/tasks/archive`, {
          method: 'POST',
          headers: token
            ? { 'Content-Type': 'application/json', 'X-ACM-Token': token }
            : { 'Content-Type': 'application/json' },
          body,
        });
      const archParent = await requestHttp(`${srv.url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { title: 'Quokka archive parent', status: 'todo', groupName: 'Quokka group' },
      });
      const archTarget = await requestHttp(`${srv.url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: {
          title: 'Quokka archive target',
          status: 'in_progress',
          purpose: 'Quokka purpose body',
          groupName: 'Quokka group',
          parentUid: archParent.json.task.uid,
        },
      });
      assert.strictEqual(archTarget.status, 200);
      const archCode = archTarget.json.task.code;

      const archOpen = await postArchive({ idOrCode: archCode, confirm: true });
      assert.strictEqual(archOpen.status, 400, 'open task must not be archived');
      assert.match(archOpen.json.error, /done/i);

      const archDone = await requestHttp(`${srv.url}/api/tasks/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': srv.sessionToken },
        body: { idOrCode: archCode, confirm: true, commitSha: 'feedc0de1234', reason: 'Archive fixture' },
      });
      assert.strictEqual(archDone.status, 200);

      assert.strictEqual((await postArchive({ idOrCode: archCode, confirm: true }, null)).status, 403);
      assert.strictEqual((await postArchive({ idOrCode: archCode })).status, 400, 'confirm is required');
      assert.strictEqual((await postArchive({ idOrCode: 'TSK-ZZZZZZ', confirm: true })).status, 404);

      const archOk = await postArchive({ idOrCode: archCode, confirm: true });
      assert.strictEqual(archOk.status, 200);
      assert.strictEqual(archOk.json.ok, true);
      assert.strictEqual(archOk.json.task.code, archCode);
      assert.strictEqual(archOk.json.task.status, 'done');
      assert.ok(archOk.json.task.archivedAt);
      assert.ok(archOk.json.overview, 'archive response must refresh the overview');

      const archDup = await postArchive({ idOrCode: archCode, confirm: true });
      assert.strictEqual(archDup.status, 400, 'archiving twice must be rejected');
      assert.match(archDup.json.error, /already archived/i);

      const tasksAfterArch = await requestHttp(`${srv.url}/api/items?tab=tasks&status=all&limit=0`);
      assert.ok(!tasksAfterArch.json.items.some((it) => it.code === archCode), 'archived task leaves the task list');
      const archiveTabAfter = await requestHttp(`${srv.url}/api/items?tab=archive&limit=0`);
      assert.ok(archiveTabAfter.json.items.some((it) => it.code === archCode), 'archived task appears in Archive');
      const archSearch = await requestHttp(`${srv.url}/api/search?q=${encodeURIComponent('Quokka purpose')}&kind=archive`);
      assert.deepStrictEqual(archSearch.json.items.map((it) => it.code), [archCode]);
      const archDetail = await requestHttp(`${srv.url}/api/item?kind=task&id=${archCode}`);
      assert.strictEqual(archDetail.status, 200);
      assert.strictEqual(archDetail.json.item.code, archCode);
      assert.strictEqual(archDetail.json.item.uid, archTarget.json.task.uid);
      assert.strictEqual(archDetail.json.item.status, 'done');
      assert.strictEqual(archDetail.json.item.purpose, 'Quokka purpose body');
      assert.strictEqual(archDetail.json.item.commitSha, 'feedc0de1234');
      assert.strictEqual(archDetail.json.item.groupName, 'Quokka group');
      assert.strictEqual(archDetail.json.item.parentUid, archParent.json.task.uid);
      assert.ok(archDetail.json.item.archivedAt);
    } finally {
      await srv.close();
    }

    // Read-only mode server verification
    const roSrv = await startViewerServer(sqliteDir, { port: 0, readOnly: true, lang: 'en' });
    try {
      const roOv = await requestHttp(`${roSrv.url}/api/overview`);
      assert.strictEqual(roOv.status, 200);

      const blockedArchive = await requestHttp(`${roSrv.url}/api/session-archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': roSrv.sessionToken },
        body: { action: 'policy', policy: { mode: 'full' } },
      });
      assert.equal(blockedArchive.status, 403);

      const roPostTask = await requestHttp(`${roSrv.url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': roSrv.sessionToken },
        body: { title: 'Blocked ReadOnly' },
      });
      assert.strictEqual(roPostTask.status, 403);

      const roPostDelete = await requestHttp(`${roSrv.url}/api/tasks/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': roSrv.sessionToken },
        body: { idOrCode: activeTask.code, confirm: true },
      });
      assert.strictEqual(roPostDelete.status, 403);

      const roPostComplete = await requestHttp(`${roSrv.url}/api/tasks/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': roSrv.sessionToken },
        body: { idOrCode: activeTask.code, confirm: true },
      });
      assert.strictEqual(roPostComplete.status, 403);

      const roPostArchive = await requestHttp(`${roSrv.url}/api/tasks/archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': roSrv.sessionToken },
        body: { idOrCode: activeTask.code, confirm: true },
      });
      assert.strictEqual(roPostArchive.status, 403);

      const roPostCompact = await requestHttp(`${roSrv.url}/api/compact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ACM-Token': roSrv.sessionToken },
        body: { dryRun: true },
      });
      assert.strictEqual(roPostCompact.status, 403);
    } finally {
      await roSrv.close();
    }

    console.log('[PASS] ui-viewer.cjs HTTP server, security tokens, governance guards, and --read-only verified.');

    // 5b. A running viewer follows config.language changes per request; an explicit --lang stays pinned
    {
      const prevAcmLang = process.env.ACM_LANG;
      delete process.env.ACM_LANG;
      const setLang = (value) => saveConfig(sqliteDir, { ...loadConfig(sqliteDir), language: value });
      const liveSrv = await startViewerServer(sqliteDir, { port: 0 });
      const pinnedSrv = await startViewerServer(sqliteDir, { port: 0, lang: 'en' });
      try {
        setLang('en');
        assert.strictEqual((await requestHttp(`${liveSrv.url}/api/overview`)).json.language, 'en');
        setLang('ko');
        assert.strictEqual(
          (await requestHttp(`${liveSrv.url}/api/overview`)).json.language,
          'ko',
          'running viewer did not pick up config.language change'
        );
        assert.ok((await requestHttp(`${liveSrv.url}/`)).text.includes('<html lang="ko">'));
        assert.strictEqual(
          (await requestHttp(`${pinnedSrv.url}/api/overview`)).json.language,
          'en',
          'viewer started with explicit --lang must stay pinned'
        );
      } finally {
        setLang('en');
        await liveSrv.close();
        await pinnedSrv.close();
        if (prevAcmLang === undefined) delete process.env.ACM_LANG;
        else process.env.ACM_LANG = prevAcmLang;
      }
      console.log('[PASS] Running viewer follows config.language per request; explicit --lang stays pinned.');
    }

    // 6. Test MarkdownProvider parity
    saveConfig(mdDir, {
      storage: { provider: 'markdown' },
      language: 'en',
    });
    const mdStore = createMemoryStore(mdDir, { lang: 'en' });
    let mdTask;
    try {
      mdTask = mdStore.upsertTask({
        title: 'Markdown Viewer Task',
        status: 'todo',
        purpose: 'Verify Markdown mode viewer parity',
      });
      for (const category of ['Storage', 'Security']) {
        mdStore.upsertPattern({
          category, title: category + ' pattern', summary: '연결 검증', solution: '테스트',
          tags: [mdTask.code, '검증, 분류'],
        }, { lang: category === 'Storage' ? 'en' : 'ko' });
      }
    } finally {
      mdStore.close();
    }

    const mdOv = getViewerOverview(mdDir, { lang: 'en' });
    assert.strictEqual(mdOv.provider, 'markdown');
    assert.strictEqual(mdOv.counts.tasks.total, 1);

    const mdList = listViewerItems(mdDir, { tab: 'tasks' });
    assert.strictEqual(mdList.total, 1);
    assert.strictEqual(mdList.items[0].code, mdTask.code);
    const mdRelated = getViewerItemDetail(mdDir, { idOrCode: mdTask.code }).relatedRecords;
    assert.strictEqual(mdRelated.length, 2);
    for (const ref of mdRelated) {
      const pattern = getViewerItemDetail(mdDir, { idOrCode: ref.code });
      assert.deepStrictEqual(pattern.tags, [mdTask.code, '검증, 분류']);
      assert.deepStrictEqual(links(pattern), [mdTask.code]);
    }

    const mdSearch = searchViewerItems(mdDir, { query: 'Markdown Viewer' });
    assert.strictEqual(mdSearch.total, 1);

    assert.throws(
      () => upsertViewerTask(mdDir, { title: 'No Done', status: 'done' }),
      /done/i
    );
    const mdCreated = upsertViewerTask(mdDir, { title: 'Markdown Created', status: 'todo' });
    assert.strictEqual(mdCreated.ok, true);
    assert.strictEqual(mdCreated.task.status, 'todo');

    assert.throws(
      () => deleteViewerTask(mdDir, { idOrCode: mdCreated.task.code }, { lang: 'en' }),
      /confirm/i
    );
    const mdCompleted = completeViewerTask(
      mdDir,
      { idOrCode: mdCreated.task.code, confirm: true, reason: 'Markdown viewer fixture' },
      { lang: 'en' }
    );
    assert.strictEqual(mdCompleted.ok, true);
    assert.strictEqual(mdCompleted.task.status, 'done');

    const mdDeleted = deleteViewerTask(mdDir, { idOrCode: mdCreated.task.code, confirm: true }, { lang: 'en' });
    assert.strictEqual(mdDeleted.ok, true);
    assert.strictEqual(mdDeleted.deleted.code, mdCreated.task.code);
    assert.ok(/not reverted/i.test(mdDeleted.notice));

    const mdCompact = runViewerCompact(mdDir, { dryRun: true });
    assert.strictEqual(mdCompact.result.skipped, true);

    console.log('[PASS] MarkdownProvider viewer parity verified.');

    // 7. Test IDE MCP App run-task prompt builder, ui/message bridge, and UI_COPY/bundle
    const runCopyKeys = [
      'runTask',
      'resumeTask',
      'runTaskNewChat',
      'runningTask',
      'taskDispatchedCurrent',
      'taskDispatchedNew',
      'appTitleCompact',
      'cloudShort',
      'cloudProjects',
      'cloudPrefer',
      'cloudProfiles',
      'cloudProfileVsPull',
      'cloudProfileUnpushed',
      'cloudProfileStale',
      'cloudProfileForked',
      'cloudProfileOutcomeUnknown',
      'cloudOtherProjects',
      'newShort',
      'targetsCount',
      'targetCountSingle',
      'notStartedMeta',
      'commitRequiresHint',
      'ideThemeSynced',
      'storageSqliteBadge',
      'storageMarkdownBadge',
      'viewTask',
      'cleanupDismiss',
      'cleanupDismissHint',
      'autoRefresh',
      'autoRefreshOn',
      'autoRefreshOff',
      'autoRefreshStateOn',
      'autoRefreshStateOff',
      'autoRefreshInterval',
      'autoRefreshTurnOn',
      'autoRefreshTurnOff',
      'lastSyncedLabel',
      'copyRunPrompt',
      'copyResumePrompt',
      'runPromptCopied',
      'copyPromptFailed',
      'globalViewRunHint',
      'localViewRunHint',
      'openFileUnsupportedHint',
      'openFileFailedHint',
    ];
    assert.deepStrictEqual(Object.keys(UI_COPY.en).sort(), Object.keys(UI_COPY.ko).sort());
    for (const k of runCopyKeys) {
      assert.ok(typeof UI_COPY.en[k] === 'string' && UI_COPY.en[k].length > 0, `Missing en copy key: ${k}`);
      assert.ok(typeof UI_COPY.ko[k] === 'string' && UI_COPY.ko[k].length > 0, `Missing ko copy key: ${k}`);
    }
    assert.strictEqual(UI_COPY.ko.lastSyncedLabel, '최종 갱신');
    assert.strictEqual(UI_COPY.ko.autoRefresh, '자동 갱신');
    assert.strictEqual(UI_COPY.ko.autoRefreshInterval, '{sec}초마다 갱신');

    const bundleMod = require('../scripts/acm/viewer/ui-bundle.cjs');
    assert.ok(typeof bundleMod.BUNDLE_JS === 'string' && bundleMod.BUNDLE_JS.length > 0);
    new vm.Script(bundleMod.BUNDLE_JS);
    assert.ok(bundleMod.BUNDLE_JS.includes('ui/message'), 'Bundle missing ui/message');
    assert.ok(
      bundleMod.BUNDLE_JS.includes('com.google.antigravity/message'),
      'Bundle missing com.google.antigravity/message'
    );
    assert.ok(bundleMod.BUNDLE_JS.includes('hostCapabilities'), 'Bundle missing hostCapabilities');
    assert.ok(bundleMod.BUNDLE_JS.includes('cloud-panel') && !bundleMod.BUNDLE_JS.includes('cloudComingSoon'));
    assert.ok(bundleMod.BUNDLE_JS.includes('cloud-profiles') && bundleMod.BUNDLE_JS.includes('cloudProfileVsPull'),
      'Bundle missing Cloud profile card');
    assert.ok(bundleMod.BUNDLE_JS.includes('commitRequiresHint'), 'Bundle missing Ready commit notice');
    assert.ok(bundleMod.BUNDLE_JS.includes('ideThemeSynced'), 'Bundle missing IDE theme sync footer');
    assert.ok(bundleMod.BUNDLE_JS.includes('Resume in-progress ACM task'), 'Bundle missing in_progress dispatch prompt');
    assert.ok(bundleMod.BUNDLE_JS.includes('globalViewRunHint'), 'Bundle missing globalViewRunHint fallback');
    assert.ok(bundleMod.BUNDLE_JS.includes('localViewRunHint'), 'Bundle missing localViewRunHint fallback');
    assert.ok(bundleMod.BUNDLE_JS.includes('openFileUnsupportedHint'), 'Bundle missing openFileUnsupportedHint');
    assert.ok(bundleMod.BUNDLE_CSS.includes('cleanup-banner-card'), 'CSS missing cleanup-banner-card');
    assert.ok(bundleMod.BUNDLE_CSS.includes('cleanup-banner-dismiss'), 'CSS missing cleanup-banner-dismiss');
    assert.ok(
      bundleMod.BUNDLE_JS.includes('acm-viewer-dismissed-cleanup'),
      'Bundle missing persisted cleanup dismiss state'
    );
    assert.ok(bundleMod.BUNDLE_CSS.includes('status-pill-btn'), 'CSS missing status-pill-btn');
    assert.ok(bundleMod.BUNDLE_CSS.includes('tone-ready'), 'CSS missing tone-ready');
    assert.ok(bundleMod.BUNDLE_CSS.includes('task-run-fallback'), 'CSS missing task-run-fallback');

    const topHeaderSrc = fs.readFileSync(path.join(ROOT_DIR, 'viewer-src', 'components', 'TopHeader.jsx'), 'utf-8');
    const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'viewer-src', 'App.jsx'), 'utf-8');
    const detailPaneSrc = fs.readFileSync(path.join(ROOT_DIR, 'viewer-src', 'components', 'DetailPane.jsx'), 'utf-8');
    assert.ok(topHeaderSrc.includes('onClick={openCloud}') && appSrc.includes('<CloudPanel'));
    const cloudPanelSrc = fs.readFileSync(path.join(ROOT_DIR, 'viewer-src', 'components', 'CloudPanel.jsx'), 'utf-8');
    assert.ok(cloudPanelSrc.includes("PROFILE_FORKED: 'cloudProfileForked'"));
    assert.ok(cloudPanelSrc.includes("PROFILE_OUTCOME_UNKNOWN: 'cloudProfileOutcomeUnknown'"));
    assert.ok(
      cloudPanelSrc.includes(
        'profileAction({ op, profileId: profile.id, revision: profile.revision, stateId: profile.stateId }, profile)'
      ) && !cloudPanelSrc.includes("if (op === 'switch') input.revision"),
      'Profile confirm (switch/reset/delete) must send the revision and stateId shown in the dialog'
    );
    assert.ok(!appSrc.includes('copy.completeTask') && !detailPaneSrc.includes('copy.completeTask'), 'Cleanup UI must use Pause/Delete instead of Mark Done');
    assert.ok(
      detailPaneSrc.includes('Boolean(canOpenWorkspaceFile) && Boolean(rootDir)') &&
        detailPaneSrc.includes('canOpenWorkspaceFile = false'),
      'Targets Open action must be opt-in via host capability (IDE hosts only)'
    );
    assert.ok(
      appSrc.includes('hostFeatures.openFile') && appSrc.includes('hostCapabilities.openFile'),
      'App.jsx must gate Targets Open action by host feature + capability'
    );
    assert.ok(
      appSrc.includes('canCopyRunPrompt') &&
        appSrc.includes('!hostFeatures.bridge') &&
        appSrc.includes('hostFeatures.chatDispatch') &&
        appSrc.includes('canOpenWorkspaceFile') &&
        appSrc.includes('auxPaneUnsupported'),
      'App.jsx missing global surface capability guards or local prompt copy support'
    );
    assert.ok(
      detailPaneSrc.includes('showRunFallback') &&
        detailPaneSrc.includes('localViewRunHint') &&
        detailPaneSrc.includes('canOpenWorkspaceFile'),
      'DetailPane.jsx missing global/local fallback or file-open guard'
    );
    // 패턴·ADR도 태스크와 같은 제목 하단 타임라인에 생성 일시를 표시한다.
    assert.ok(
      detailPaneSrc.includes('docTimeline.map') &&
        !detailPaneSrc.includes('taskTimeline') &&
        /const createdText = formatDateTime\(item\.createdAt\);\s*\n\s*if \(createdText\) docTimeline\.push/.test(detailPaneSrc) &&
        detailPaneSrc.includes("item.date !== createdText.slice(0, 10)"),
      'DetailPane.jsx must show created time under the title for every record kind'
    );

    const { buildTaskRunPrompt, getStatusTone } = loadEsmViewerModule('viewer-src/utils.js').exports;
    assert.strictEqual(getStatusTone('ready'), 'ready');
    assert.strictEqual(getStatusTone('in_progress'), 'info');
    assert.strictEqual(getStatusTone('done'), 'success');
    assert.strictEqual(getStatusTone('todo'), 'neutral');
    const koTodoPrompt = buildTaskRunPrompt(
      {
        code: 'TSK-ABC123',
        title: 'Add MCP run button',
        status: 'todo',
        purpose: 'Allow running pending tasks directly from IDE viewer',
        targets: ['viewer-src/App.jsx', 'viewer-src/transport.js'],
      },
      'ko'
    );
    assert.ok(koTodoPrompt.includes('TSK-ABC123'));
    assert.ok(koTodoPrompt.includes('Add MCP run button'));
    assert.ok(koTodoPrompt.includes('진행해줘'));
    assert.ok(koTodoPrompt.includes('Allow running pending tasks directly from IDE viewer'));
    assert.ok(koTodoPrompt.includes('viewer-src/App.jsx, viewer-src/transport.js'));
    assert.ok(koTodoPrompt.includes('in_progress'));
    assert.ok(koTodoPrompt.includes('구현 계획'));

    const koPausedPrompt = buildTaskRunPrompt(
      { code: 'TSK-PAU999', title: 'Paused work', status: 'paused' },
      'ko'
    );
    assert.ok(koPausedPrompt.includes('재개해줘'));

    const enTodoPrompt = buildTaskRunPrompt(
      { code: 'TSK-ENG111', title: 'English Todo', status: 'todo' },
      'en'
    );
    assert.ok(enTodoPrompt.includes('Proceed with ACM task TSK-ENG111'));
    assert.ok(enTodoPrompt.includes('in_progress'));

    const enPausedPrompt = buildTaskRunPrompt(
      { code: 'TSK-ENG222', title: 'English Paused', status: 'paused' },
      'en'
    );
    assert.ok(enPausedPrompt.includes('Resume paused ACM task TSK-ENG222'));

    const koInProgPrompt = buildTaskRunPrompt(
      { code: 'TSK-RUN111', title: 'InProgress KO', status: 'in_progress' },
      'ko'
    );
    assert.ok(koInProgPrompt.includes('진행 중인 ACM 태스크 TSK-RUN111'));
    assert.ok(koInProgPrompt.includes('이어서 재개해줘'));

    const enInProgPrompt = buildTaskRunPrompt(
      { code: 'TSK-RUN222', title: 'InProgress EN', status: 'in_progress' },
      'en'
    );
    assert.ok(enInProgPrompt.includes('Resume in-progress ACM task TSK-RUN222'));
    assert.ok(enInProgPrompt.includes('keep its status as in_progress'));
    for (const prompt of [koTodoPrompt, koPausedPrompt, koInProgPrompt, enTodoPrompt, enPausedPrompt, enInProgPrompt]) {
      assert.match(prompt, /파일별 변경 순서.*기대 결과|ordered file changes.*expected results/);
      assert.match(prompt, /네이티브|native tools/);
      assert.match(prompt, /구조화된 Markdown|structured Markdown/);
      assert.match(prompt, /아직 승인되지 않았다면|unless already approved/);
      assert.doesNotMatch(prompt, /implementation_plan\.md|walkthrough\.md/);
    }

    // Bridge with hostCapabilities.message enabled
    const bridgeHarness = loadEsmViewerModule('viewer-src/transport.js');
    const { createMcpBridge, createTransport } = bridgeHarness.exports;
    const offline = createTransport({ config: { mode: 'snapshot', snapshot: scrubbedSnap } });
    for (const ref of detail.relatedRecords) {
      const view = await offline.loadRelated(ref);
      assert.strictEqual(view.tab, { task: 'tasks', pattern: 'patterns', adr: 'adrs' }[ref.kind]);
      assert.ok(view.items.some((item) => item.uid === ref.uid && links(item).includes(activeTask.code)));
    }
    const archived = await offline.loadRelated(scrubbedSnap.tabs.archive[0]);
    assert.strictEqual(archived.tab, 'archive');
    assert.strictEqual(await offline.loadRelated({ ...incoming, uid: pat.uid }), null);
    for (const mode of ['vscode', 'mcp-app']) {
      const calls = [];
      let target = doneDetail;
      const bridge = createTransport({
        config: { mode },
        getRootDir: () => sqliteDir,
        mcpBridge: {
          async callServerTool(tool, args) {
            calls.push(args);
            assert.strictEqual(tool, 'acm_viewer_data');
            assert.strictEqual(args.scope, 'project');
            return args.action === 'items' ? { items: [detail] } : { item: target };
          },
        },
      });
      const view = await bridge.loadRelated(incoming);
      assert.strictEqual(view.items[1].uid, doneDetail.uid);
      assert.strictEqual(calls[0].status, 'all');
      assert.strictEqual(calls[1].idOrCode, doneDetail.uid);
      for (target of [null, detail, { ...doneDetail, source: 'mirror' }]) {
        assert.strictEqual(await bridge.loadRelated(incoming), null);
      }
    }
    let receivedCaps = null;
    let nextMockBehavior = 'ok';
    bridgeHarness.mockWindow.__onParentPost = (msg, emit) => {
      queueMicrotask(() => {
        if (msg.method === 'ui/initialize') {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: '2026-01-26',
              hostCapabilities: { message: {}, serverTools: {} },
              hostContext: { theme: 'dark' },
            },
          });
          return;
        }
        if (msg.method === 'ui/message') {
          if (nextMockBehavior === 'error') {
            emit({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                isError: true,
                content: [{ type: 'text', text: 'Denied by host' }],
              },
            });
            return;
          }
          const isNew =
            msg.params &&
            msg.params._meta &&
            msg.params._meta['com.google.antigravity/message'] &&
            msg.params._meta['com.google.antigravity/message'].target === 'new';
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            result: isNew
              ? { _meta: { 'com.google.antigravity/message': { conversationId: 'conv-new-123' } } }
              : {},
          });
        }
      });
    };

    const bridge = createMcpBridge({
      config: { mode: 'mcp-app', readOnly: false },
      onHostCapabilities(caps) {
        receivedCaps = caps;
      },
    });
    assert.strictEqual(bridge.canSendMessage(), false);
    await bridge.connect();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(receivedCaps)), { message: {}, serverTools: {} });
    assert.strictEqual(bridge.canSendMessage(), true);

    const curRes = await bridge.sendMessage('Run TSK-1', { target: 'current' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(curRes)), { ok: true, target: 'current', conversationId: null });
    const curReq = bridgeHarness.postedMessages.find(
      (m) => m.method === 'ui/message' && m.params.content[0].text === 'Run TSK-1'
    );
    assert.ok(curReq);
    assert.strictEqual(curReq.params.role, 'user');
    assert.strictEqual(curReq.params._meta, undefined);

    const transport = createTransport({
      config: { mode: 'mcp-app', readOnly: false },
      mcpBridge: bridge,
      getRootDir: () => sqliteDir,
      getSessionToken: () => '',
    });
    const newRes = await transport.dispatchTask('Run TSK-2', { target: 'new' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(newRes)), { ok: true, target: 'new', conversationId: 'conv-new-123' });
    const newReq = bridgeHarness.postedMessages.find(
      (m) => m.method === 'ui/message' && m.params.content[0].text === 'Run TSK-2'
    );
    assert.ok(newReq);
    assert.strictEqual(newReq.params._meta['com.google.antigravity/message'].target, 'new');

    nextMockBehavior = 'error';
    await assert.rejects(() => bridge.sendMessage('Run fail'), /Denied by host/);

    bridge.destroy();
    assert.strictEqual(bridgeHarness.getListenerCount(), 0);

    // Global view simulation (no hostCapabilities.message) & non-interactive transport guards
    const globalHarness = loadEsmViewerModule('viewer-src/transport.js');
    globalHarness.mockWindow.__onParentPost = (msg, emit) => {
      if (msg.method === 'ui/initialize') {
        queueMicrotask(() => {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            result: { protocolVersion: '2026-01-26', hostCapabilities: {} },
          });
        });
      }
    };
    let globalCaps = null;
    const globalBridge = globalHarness.exports.createMcpBridge({
      config: { mode: 'mcp-app', readOnly: false },
      onHostCapabilities(caps) {
        globalCaps = caps;
      },
    });
    await globalBridge.connect();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(globalCaps)), {});
    assert.strictEqual(globalBridge.canSendMessage(), false);
    globalBridge.destroy();

    // openWorkspaceFile outcome classification (ok, host_error, unsupported -32601, invalid_path)
    const fileOpenHarness = loadEsmViewerModule('viewer-src/transport.js');
    let nextAuxBehavior = 'ok';
    fileOpenHarness.mockWindow.__onParentPost = (msg, emit) => {
      queueMicrotask(() => {
        if (msg.method === 'ui/initialize') {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            result: { protocolVersion: '2026-01-26', hostCapabilities: { message: {} } },
          });
          return;
        }
        if (msg.method === 'com.google.antigravity/toggle-aux-pane') {
          if (nextAuxBehavior === 'host_error') {
            emit({ jsonrpc: '2.0', id: msg.id, result: { isError: true } });
            return;
          }
          if (nextAuxBehavior === 'unsupported') {
            emit({
              jsonrpc: '2.0',
              id: msg.id,
              error: { code: -32601, message: 'Method not found' },
            });
            return;
          }
          emit({ jsonrpc: '2.0', id: msg.id, result: {} });
        }
      });
    };
    const fileOpenBridge = fileOpenHarness.exports.createMcpBridge({
      config: { mode: 'mcp-app', readOnly: false },
    });
    await fileOpenBridge.connect();
    const invalidFileRes = await fileOpenBridge.openWorkspaceFile('', 'viewer-src/App.jsx');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(invalidFileRes)), {
      ok: false,
      reason: 'invalid_path',
    });

    const okFileRes = await fileOpenBridge.openWorkspaceFile(sqliteDir, 'viewer-src/App.jsx');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(okFileRes)), { ok: true });
    const auxReq = fileOpenHarness.postedMessages.find(
      (m) => m.method === 'com.google.antigravity/toggle-aux-pane'
    );
    assert.ok(auxReq);
    assert.strictEqual(auxReq.params.tabType, 'fileView');
    assert.ok(String(auxReq.params.uri || '').startsWith('file:///'));

    nextAuxBehavior = 'host_error';
    const hostErrRes = await fileOpenBridge.openWorkspaceFile(sqliteDir, 'viewer-src/App.jsx');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(hostErrRes)), {
      ok: false,
      reason: 'host_error',
    });

    nextAuxBehavior = 'unsupported';
    const unsupportedRes = await fileOpenBridge.openWorkspaceFile(sqliteDir, 'viewer-src/App.jsx');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(unsupportedRes)), {
      ok: false,
      reason: 'unsupported',
      error: 'Method not found',
    });
    fileOpenBridge.destroy();

    const httpTransport = globalHarness.exports.createTransport({
      config: { mode: 'http', readOnly: false },
      mcpBridge: null,
      getRootDir: () => '',
      getSessionToken: () => 'tok',
    });
    await assert.rejects(() => httpTransport.dispatchTask('Run HTTP'), /MCP App mode/i);

    console.log('[PASS] IDE MCP App run-task prompt builder, ui/message bridge, and bundle verified.');

    // 10. cli-viewer.cjs @clack/prompts 부재 시 정적 뷰 폴백 (일반 출력 & --json)
    const { runCliViewer } = require('../scripts/acm/cli-viewer.cjs');
    const captureCliView = async (argv) => {
      const captured = [];
      const origLog = console.log;
      console.log = (...args) => captured.push(args.join(' '));
      try {
        const code = await runCliViewer(argv, sqliteDir, {
          isInteractive: () => true,
          clackLoader: async () => null,
        });
        return { code, output: captured.join('\n') };
      } finally {
        console.log = origLog;
      }
    };
    const fallbackTextRes = await captureCliView(['-i']);
    assert.strictEqual(fallbackTextRes.code, 0);
    assert.ok(fallbackTextRes.output.includes('@clack/prompts'));
    assert.ok(fallbackTextRes.output.includes('[ACM View]'));

    const fallbackJsonRes = await captureCliView(['-i', '--json']);
    assert.strictEqual(fallbackJsonRes.code, 0);
    const parsedFallbackJson = JSON.parse(fallbackJsonRes.output);
    assert.strictEqual(parsedFallbackJson.ok, true);

    // 11. sync-dist-branch.cjs !제외 항목, 정제 스크립트 및 .npmignore 검증
    const {
      getPackageDistributionFiles,
      generateDistributionPackageJson,
    } = require('../scripts/sync-dist-branch.cjs');
    const distInfo = getPackageDistributionFiles();
    assert.strictEqual(distInfo.version, '0.9.0');
    assert.ok(distInfo.excludedFiles.includes('scripts/sync-dist-branch.cjs'));
    assert.ok(distInfo.excludedFiles.includes('scripts/build-viewer.cjs'));
    const sanitizedPkg = JSON.parse(generateDistributionPackageJson(path.join(ROOT_DIR, 'package.json')));
    assert.strictEqual(sanitizedPkg.version, '0.9.0');
    assert.strictEqual(sanitizedPkg.scripts['test:fast'], undefined);
    assert.strictEqual(sanitizedPkg.scripts['test:changed'], undefined);
    assert.strictEqual(sanitizedPkg.scripts['test:serial'], undefined);
    assert.strictEqual(sanitizedPkg.scripts['build:viewer'], undefined);
    assert.strictEqual(sanitizedPkg.scripts['test'], undefined);
    assert.strictEqual(sanitizedPkg.scripts['dist:sync'], undefined);
    const npmignoreContent = fs.readFileSync(path.join(ROOT_DIR, '.npmignore'), 'utf-8');
    assert.ok(npmignoreContent.includes('scripts/build-viewer.cjs'));
    assert.ok(npmignoreContent.includes('viewer-src/'));

    // 11-1. GitHub 릴리스 노트 생성기: 배포 제외, CHANGELOG 섹션 추출, 한글 병기, 비교 링크, 누락 시 실패
    assert.ok(distInfo.excludedFiles.includes('scripts/release-notes.cjs'));
    assert.ok(npmignoreContent.includes('scripts/release-notes.cjs'));
    const { buildReleaseNotes, extractChangelogSection } = require('../scripts/release-notes.cjs');
    const sampleEn = [
      '# Changelog', '', '## [Unreleased]', '', '## [1.2.0] - 2026-01-02', '', '### Added', '',
      '- New thing, see [README](README.md) and [site](https://example.com).', '',
      '## [1.1.0] - 2026-01-01', '', '### Fixed', '', '- Old fix.', '',
      '[1.2.0]: https://github.com/o/r/compare/v1.1.0...v1.2.0',
      '[1.1.0]: https://github.com/o/r/releases/tag/v1.1.0',
    ].join('\r\n');
    const sampleKo = ['# 변경 내역', '', '## [1.2.0] - 2026-01-02', '', '### 추가', '', '- 새 기능.', ''].join('\n');
    assert.deepStrictEqual(extractChangelogSection(sampleEn, '1.1.0'), { body: '### Fixed\n\n- Old fix.', date: '2026-01-01' });
    assert.strictEqual(extractChangelogSection(sampleEn, '9.9.9'), null);
    const built = buildReleaseNotes({ enText: sampleEn, koText: sampleKo, version: '1.2.0', repoUrl: 'https://github.com/o/r' });
    assert.strictEqual(built.title, 'v1.2.0 - 2026-01-02');
    assert.ok(built.notes.startsWith('### Added\n\n- New thing'));
    assert.ok(built.notes.includes('[README](https://github.com/o/r/blob/v1.2.0/README.md)'));
    assert.ok(built.notes.includes('[site](https://example.com)'));
    assert.ok(built.notes.includes('<details>\n<summary>한국어</summary>\n\n### 추가\n\n- 새 기능.\n\n</details>'));
    assert.ok(built.notes.endsWith('**Full Changelog**: https://github.com/o/r/compare/v1.1.0...v1.2.0\n'));
    assert.ok(!built.notes.includes('[1.1.0]:'));
    const firstRelease = buildReleaseNotes({ enText: sampleEn, koText: '', version: '1.1.0', repoUrl: 'https://github.com/o/r' });
    assert.ok(!firstRelease.notes.includes('<details>'));
    assert.ok(firstRelease.notes.endsWith('**Full Changelog**: https://github.com/o/r/commits/v1.1.0\n'));
    assert.throws(() => buildReleaseNotes({ enText: sampleEn, koText: '', version: '2.0.0', repoUrl: 'https://github.com/o/r' }), /no "## \[2\.0\.0\]" section/);

    // 12. viewer-src/transport.js 동적 getReadOnly 가드 및 appInfo.version 0.9.0 검증
    const dynHarness = loadEsmViewerModule('viewer-src/transport.js');
    let dynInitAppVersion = null;
    dynHarness.mockWindow.__onParentPost = (msg, emit) => {
      if (msg.method === 'ui/initialize') {
        dynInitAppVersion = msg.params && msg.params.appInfo && msg.params.appInfo.version;
        queueMicrotask(() => {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: '2026-01-26',
              hostCapabilities: { message: {} },
            },
          });
        });
      }
    };
    const dynBridge = dynHarness.exports.createMcpBridge({
      config: { mode: 'mcp-app', readOnly: false },
    });
    await dynBridge.connect();
    assert.strictEqual(dynInitAppVersion, '0.9.0');
    let dynamicReadOnly = false;
    const dynTransport = dynHarness.exports.createTransport({
      config: { mode: 'mcp-app', readOnly: false },
      mcpBridge: dynBridge,
      getRootDir: () => sqliteDir,
      getSessionToken: () => '',
      getReadOnly: () => dynamicReadOnly,
    });
    dynamicReadOnly = true;
    await assert.rejects(() => dynTransport.saveTask({ title: 'x' }), /Read-only mode/i);
    await assert.rejects(() => dynTransport.deleteTask('TSK-1'), /Read-only mode/i);
    await assert.rejects(() => dynTransport.completeTask('TSK-1'), /Read-only mode/i);
    await assert.rejects(() => dynTransport.runCompact({ dryRun: true }), /Read-only mode/i);
    await assert.rejects(() => dynTransport.dispatchTask('Run TSK-1'), /Read-only mode/i);
    await assert.rejects(() => dynTransport.runCloudPush({ dryRun: true }), /Read-only mode/i);
    await assert.rejects(() => dynTransport.runCloudPull({ dryRun: true }), /Read-only mode/i);
    await assert.rejects(() => dynTransport.runCloudProfile({ op: 'create', confirm: true }), /Read-only mode/i);
    dynBridge.destroy();

    for (const mode of ['vscode', 'mcp-app']) {
      const calls = [];
      const cloud = dynHarness.exports.createTransport({
        config: { mode },
        getRootDir: () => sqliteDir,
        mcpBridge: { callServerTool: (tool, args, opts) => calls.push({ tool, args, opts }) },
      });
      await cloud.loadCloudStatus();
      await cloud.loadCloudProjects();
      await cloud.runCloudPush({ dryRun: true, prefer: 'local' });
      await cloud.runCloudPull({ dryRun: false, prefer: 'remote', previewId: 'confirmed', strategy: 'merge' });
      assert.deepStrictEqual(calls.map(c => c.args.action), ['cloud_status', 'cloud_projects', 'cloud_push', 'cloud_pull']);
      assert.deepStrictEqual(calls.map(c => c.opts.timeoutMs), [30000, 30000, 120000, 120000]);
      assert.ok(calls.every(c => c.tool === 'acm_viewer_data' && c.args.rootDir === sqliteDir));
      assert.strictEqual(calls[2].args.payload.prefer, 'local');
      assert.strictEqual(calls[3].args.payload.previewId, 'confirmed');
      await cloud.setupCloud({ provider: 'google-drive', confirm: true });
      await cloud.cloudAuthStatus('job');
      await cloud.logoutCloud({ revoke: true, confirmRevoke: true });
      assert.deepStrictEqual(calls.slice(4).map(c => c.args.action), ['cloud_setup', 'cloud_auth_status', 'cloud_logout']);
      await cloud.loadCloudProfiles();
      await cloud.runCloudProfile({ op: 'switch', profileId: 'default', confirm: true });
      assert.deepStrictEqual(calls.slice(7).map(c => [c.args.action, c.opts.timeoutMs]),
        [['cloud_profiles', 30000], ['cloud_profile', 120000]]);
      assert.strictEqual(calls[8].args.payload.op, 'switch');
      assert.strictEqual(cloud.canEnterCloudToken, false);
    }

    // HTTP 모드: 프로필 경합 409는 사유 본문을 그대로 돌려주고, push·pull 등 다른 409는 기존대로 예외다.
    {
      const origFetch = dynHarness.sandbox.fetch;
      const responses = {
        '/api/cloud/profile': { status: 409, body: { ok: false, reason: 'PROFILE_STALE' } },
        '/api/cloud/push': { status: 409, body: { ok: false, error: 'Preview is stale' } },
        '/api/cloud/pull': { status: 409, body: { ok: false, reason: 'PROFILE_STALE', error: 'x' } },
      };
      dynHarness.sandbox.fetch = async (url) => {
        const r = responses[url];
        return { ok: r.status < 400, status: r.status, json: async () => r.body };
      };
      try {
        const httpTransport = dynHarness.exports.createTransport({
          config: { mode: 'http' }, getRootDir: () => sqliteDir, getSessionToken: () => 'tok', getReadOnly: () => false,
        });
        assert.deepStrictEqual(
          await httpTransport.runCloudProfile({ op: 'reset', confirm: true, profileId: 'default', revision: 1 }),
          { ok: false, reason: 'PROFILE_STALE' });
        await assert.rejects(() => httpTransport.runCloudPush({ previewId: 'p' }), /Preview is stale/);
        await assert.rejects(() => httpTransport.runCloudPull({ previewId: 'p' }), /x/);
        responses['/api/cloud/profile'] = { status: 409, body: { ok: false, error: 'no reason' } };
        await assert.rejects(() => httpTransport.runCloudProfile({ op: 'reset', confirm: true }), /no reason/);
      } finally {
        dynHarness.sandbox.fetch = origFetch;
      }
    }

    // 12-b. VS Code 웹뷰 모드: 호스트 기능 플래그, 브릿지, 트랜스포트, 웹뷰 HTML, --emit-assets 검증
    {
      const plain = (v) => JSON.parse(JSON.stringify(v));
      const { readNavigation, resolveSelection, recordNeighbors, pushSource, popSource, currentListView } =
        loadEsmViewerModule('viewer-src/navigation.js').exports;
      const original = {
        tab: 'tasks', selectedUid: 'U1', code: 'item1', groupFilter: '', statusFilter: 'active', query: '복원', searchOpen: true,
        searchScope: 'all_projects', patternScope: 'global', taskViewMode: 'flat', sortKey: 'updated',
        collapsedGroups: { group: true }, listTop: 325, detailTop: 184, mobileDetailOpen: true, revealSelection: false,
      };
      const groupedSource = { ...original, groupFilter: 'Core', query: '' };
      const restoredGroup = readNavigation(plain({ tab: 'patterns', returnPath: pushSource([], groupedSource) }));
      assert.strictEqual(popSource(restoredGroup.returnPath).groupFilter, 'Core');
      assert.strictEqual(readNavigation({ ...original, groupFilter: 'Core' }).groupFilter, '');
      const linked = { ...original, tab: 'patterns', selectedUid: 'U2', code: 'item2', query: '' };
      const pathToDetail = pushSource(pushSource([], original), linked);
      const saved = readNavigation(plain({ tab: 'adrs', selectedUid: 'U3', mobileDetailOpen: true, returnPath: pathToDetail }));
      // 목록 버튼은 현재 ADR을 선택하고, 돌아가기는 직전 패턴만 복원한다.
      const directList = currentListView(saved);
      assert.strictEqual(directList.tab, 'adrs');
      assert.strictEqual(directList.selectedUid, 'U3');
      assert.strictEqual(directList.mobileDetailOpen, false);
      assert.strictEqual(directList.revealSelection, true);
      assert.strictEqual(popSource(directList.returnPath), null);
      assert.deepStrictEqual(plain(currentListView({ ...original, returnPath: [] })),
        { ...original, mobileDetailOpen: false, returnPath: [] });
      const previous = popSource(saved.returnPath);
      assert.deepStrictEqual(plain(previous), { ...linked, returnPath: [original] });
      assert.deepStrictEqual(plain(popSource(previous.returnPath)), { ...original, returnPath: [] });
      assert.strictEqual(popSource([]), null);
      assert.strictEqual(resolveSelection(previous, [{ uid: 'U2' }]), previous);
      const missing = resolveSelection(previous, [{ uid: 'U3' }]);
      assert.strictEqual(missing.selectedUid, 'U3');
      assert.strictEqual(missing.mobileDetailOpen, false);
      assert.strictEqual(missing.detailTop, 0);
      assert.strictEqual(missing.returnPath.length, 0);
      assert.strictEqual(resolveSelection(previous, []).selectedUid, null);

      // 접힌 항목은 제외하고, 부모가 같은 서브태스크만 현재 표시 순서로 센다.
      const rows = ['a', 'b', 'c', 'd', 'e'].map((uid, index) =>
        ({ kind: 'task', uid, parentUid: index === 0 ? null : index === 2 ? 'other' : 'a' }));
      const visible = ['d', 'a', 'c', 'b'];
      const neighbors = (index, tab = 'tasks', query = '') =>
        plain(recordNeighbors(visible, rows, rows[index], tab, query));
      assert.deepStrictEqual(neighbors(3), { previous: null, next: 'b', position: '1 / 2' });
      assert.deepStrictEqual(neighbors(1), { previous: 'd', next: null, position: '2 / 2' });
      assert.deepStrictEqual(neighbors(2), { previous: null, next: null, position: '1 / 1' });
      assert.deepStrictEqual(neighbors(0), { previous: 'd', next: 'c', position: '' });
      assert.deepStrictEqual(neighbors(4), { previous: null, next: null, position: '' });
      for (const tab of ['patterns', 'adrs', 'archive']) {
        assert.deepStrictEqual(neighbors(2, tab), { previous: 'a', next: 'b', position: '' });
      }
      assert.deepStrictEqual(neighbors(1, 'tasks', '검색'), { previous: 'c', next: null, position: '' });
      assert.deepStrictEqual(plain(readNavigation({ tab: 'unknown' })), {});
      const sanitized = readNavigation({ tab: 'archive', returnPath: Array(100).fill(original),
        statusFilter: 'invalid', listTop: -1, detailTop: Infinity, selectedUid: {}, payload: '제외' });
      assert.strictEqual(sanitized.returnPath.length, 50);
      assert.strictEqual(sanitized.statusFilter, 'all');
      assert.strictEqual(sanitized.listTop + sanitized.detailTop, 0);
      assert.strictEqual(sanitized.selectedUid, null);
      assert.ok(!('payload' in sanitized));

      const vsHarness = loadEsmViewerModule('viewer-src/transport.js');
      const {
        getHostFeatures,
        getVsCodeApi,
        createVsCodeBridge,
        createTransport: createVsTransport,
        normalizeAgentSessions,
      } = vsHarness.exports;

      // (1) 기존 3개 모드의 기능 값 불변 + vscode 모드 값
      const fHttp = plain(getHostFeatures('http'));
      const fSnap = plain(getHostFeatures('snapshot'));
      const fMcp = plain(getHostFeatures('mcp-app'));
      const fVs = plain(getHostFeatures('vscode'));
      for (const f of [fHttp, fSnap]) {
        assert.strictEqual(f.bridge, false);
        assert.strictEqual(f.openFile, false);
        assert.strictEqual(f.chatDispatch, false);
        assert.strictEqual(f.prefStore, 'local');
        assert.strictEqual(f.themeToggle, true);
        assert.strictEqual(f.ctrlKSearch, true);
      }
      assert.strictEqual(fHttp.exportHtml, true);
      assert.strictEqual(fSnap.exportHtml, false);
      assert.deepStrictEqual(
        [fMcp.bridge, fMcp.chatDispatch, fMcp.openFile, fMcp.nativeExport, fMcp.prefStore],
        [true, true, true, false, 'none']
      );
      assert.deepStrictEqual(
        [fMcp.themeToggle, fMcp.workspacePathInput, fMcp.ctrlKSearch, fMcp.openInEditor, fMcp.exportHtml],
        [true, true, true, false, false]
      );
      assert.deepStrictEqual(
        [fVs.bridge, fVs.chatDispatch, fVs.openFile, fVs.nativeExport, fVs.exportHtml, fVs.prefStore],
        [true, false, true, true, true, 'vscode']
      );
      assert.deepStrictEqual(
        [fVs.themeToggle, fVs.workspacePathInput, fVs.ctrlKSearch, fVs.openInEditor],
        [false, false, false, true]
      );
      assert.deepStrictEqual(plain(getHostFeatures('unknown-mode')), fHttp);
      const mutated = getHostFeatures('vscode');
      mutated.chatDispatch = true;
      assert.strictEqual(getHostFeatures('vscode').chatDispatch, false, 'getHostFeatures must return a copy');

      // (2) acquireVsCodeApi 1회 호출 캐시
      assert.strictEqual(getVsCodeApi(), null, 'No VS Code API outside webview');
      let acquireCalls = 0;
      let webviewState = null;
      vsHarness.mockWindow.acquireVsCodeApi = () => {
        acquireCalls += 1;
        return {
          postMessage: (m) => vsHarness.mockWindow.parent.postMessage(m),
          getState: () => webviewState,
          setState: (st) => {
            webviewState = st;
          },
        };
      };
      const apiA = getVsCodeApi();
      const apiB = getVsCodeApi();
      assert.ok(apiA && apiA === apiB, 'getVsCodeApi must cache the acquired API');
      assert.strictEqual(acquireCalls, 1);

      // (3) 생성 가드
      assert.strictEqual(createVsCodeBridge({ config: { mode: 'mcp-app' } }), null);
      assert.strictEqual(
        createVsCodeBridge({ config: { mode: 'vscode' }, vscodeApi: { notPostMessage: true } }),
        null
      );

      // (4) 브릿지 왕복: acm/ready, tools/call, acm/* 요청, 알림
      const hostCalls = [];
      vsHarness.mockWindow.__onParentPost = (msg, emit) => {
        hostCalls.push(msg);
        const reply = (payload) => queueMicrotask(() => emit({ jsonrpc: '2.0', id: msg.id, ...payload }));
        if (msg.method === 'acm/ready') {
          reply({
            result: {
              capabilities: {
                openFile: true,
                agentSessions: [
                  { id: 'claude-code', label: 'Claude Code', available: true },
                  { id: 'vscode-chat', label: 'VS Code Chat', available: false },
                  { id: 'claude-code', label: 'dup', available: true },
                  null,
                ],
                sessionOpeners: ['codex'],
              },
              hostContext: { theme: 'dark', locale: 'ko-KR', activeRootDir: sqliteDir },
            },
          });
        } else if (msg.method === 'tools/call') {
          const a = msg.params.arguments || {};
          if (a.action === 'boom') {
            reply({
              result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: 'Host denied' }) }] },
            });
          } else if (a.action === 'hang') {
            // 응답하지 않음 (timeout 검증)
          } else {
            reply({ result: { structuredContent: { ok: true, echo: a, tool: msg.params.name } } });
          }
        } else if (msg.method === 'acm/openFile') {
          if (msg.params.relPath === 'missing.txt') {
            reply({ result: { ok: false, reason: 'not_found' } });
          } else if (msg.params.relPath === 'legacy.txt') {
            reply({ error: { code: -32601, message: 'Method not found' } });
          } else {
            reply({ result: { ok: true } });
          }
        } else if (msg.method === 'acm/export') {
          reply({ result: { ok: true, path: `C:/tmp/acm-snapshot.${msg.params.format}` } });
        } else if (msg.method === 'acm/openInEditor') {
          reply({ result: { ok: true } });
        } else if (msg.method === 'acm/copyText') {
          reply({ result: { ok: true } });
        } else if (msg.method === 'acm/resumeAgentSession') {
          reply({ result: { ok: true, location: msg.params.target } });
        } else if (msg.method === 'acm/openAgentSession') {
          if (msg.params.agent === 'vscode-chat') {
            reply({ result: { ok: false, reason: 'not_installed' } });
          } else if (msg.params.agent === 'legacy') {
            reply({ error: { code: -32601, message: 'Method not found' } });
          } else {
            reply({ result: { ok: true } });
          }
        }
      };

      let vsCaps = null;
      const vsHostCtx = [];
      const vsDataChanged = [];
      const vsCommands = [];
      const vsBridge = createVsCodeBridge({
        config: { mode: 'vscode', readOnly: false },
        onHostCapabilities: (c) => {
          vsCaps = plain(c);
        },
        onHostContext: (c) => vsHostCtx.push(plain(c)),
        onDataChanged: (p) => vsDataChanged.push(plain(p)),
        onCommand: (name) => vsCommands.push(name),
      });
      assert.ok(vsBridge, 'createVsCodeBridge should fall back to cached acquireVsCodeApi');
      assert.strictEqual(vsBridge.kind, 'vscode');
      assert.strictEqual(vsBridge.canSendMessage(), false);
      assert.strictEqual(vsBridge.hasInitialToolResult(), false);
      await vsBridge.connect();
      const readyReq = hostCalls.find((m) => m.method === 'acm/ready');
      assert.ok(readyReq && readyReq.jsonrpc === '2.0');
      assert.strictEqual(readyReq.params.appInfo.version, '0.9.0');
      assert.strictEqual(readyReq.params.surface, 'sidebar');
      assert.deepStrictEqual(vsCaps, {
        message: false,
        openFile: true,
        openLinks: false,
        agentSessions: [
          { id: 'claude-code', label: 'Claude Code', available: true },
          { id: 'vscode-chat', label: 'VS Code Chat', available: false },
        ],
        sessionOpeners: ['codex'],
      });
      assert.deepStrictEqual(plain(normalizeAgentSessions(undefined)), []);
      assert.deepStrictEqual(plain(normalizeAgentSessions([{ id: 'x' }])), [{ id: 'x', label: 'x', available: false }]);
      assert.strictEqual(vsHostCtx[0].theme, 'dark');
      assert.strictEqual(vsHostCtx[0].activeRootDir, sqliteDir);

      const vsTransport = createVsTransport({
        config: { mode: 'vscode', readOnly: false },
        mcpBridge: vsBridge,
        getRootDir: () => sqliteDir,
        getSessionToken: () => '',
        getReadOnly: () => false,
      });
      const ovRes = plain(await vsTransport.loadOverview());
      assert.strictEqual(ovRes.tool, 'acm_viewer_data');
      assert.strictEqual(ovRes.echo.action, 'overview');
      assert.strictEqual(ovRes.echo.rootDir, sqliteDir);
      const itemsRes = plain(await vsTransport.loadItems('tasks', 'active', '', 'project'));
      assert.deepStrictEqual([itemsRes.echo.action, itemsRes.echo.tab, itemsRes.echo.status], ['items', 'tasks', 'active']);
      const searchRes = plain(await vsTransport.loadItems('patterns', 'all', 'sqlite', 'all'));
      assert.deepStrictEqual([searchRes.echo.action, searchRes.echo.query, searchRes.echo.scope], ['search', 'sqlite', 'all']);
      const saveRes = plain(await vsTransport.saveTask({ title: 'VS Code task' }));
      assert.strictEqual(saveRes.echo.action, 'task_upsert');
      assert.strictEqual(saveRes.echo.payload.title, 'VS Code task');
      const wsRes = plain(await vsTransport.loadWorkspaces());
      assert.strictEqual(wsRes.echo.action, 'workspaces');
      await assert.rejects(() => vsTransport.dispatchTask('Run TSK-1'), /only available/i);
      await assert.rejects(() => vsTransport.openWorkspace('C:/elsewhere'), /only available/i);
      await assert.rejects(() => vsBridge.callServerTool('acm_viewer_data', { action: 'boom' }), /Host denied/);
      await assert.rejects(
        () => vsBridge.callServerTool('acm_viewer_data', { action: 'hang' }, { timeoutMs: 30 }),
        /VS Code bridge timeout: tools\/call/
      );
      await assert.rejects(() => vsBridge.sendMessage('x'), /not available/i);

      assert.deepStrictEqual(plain(await vsBridge.openWorkspaceFile(sqliteDir, 'README.md')), { ok: true });
      assert.deepStrictEqual(plain(await vsBridge.openWorkspaceFile(sqliteDir, 'missing.txt')), {
        ok: false,
        reason: 'not_found',
        error: '',
      });
      assert.strictEqual((await vsBridge.openWorkspaceFile(sqliteDir, 'legacy.txt')).reason, 'unsupported');
      const callsBeforeInvalid = hostCalls.length;
      assert.strictEqual((await vsBridge.openWorkspaceFile('', 'a.txt')).reason, 'invalid_path');
      assert.strictEqual(hostCalls.length, callsBeforeInvalid, 'invalid path must not reach the host');
      const openReq = hostCalls.find((m) => m.method === 'acm/openFile');
      assert.deepStrictEqual(plain(openReq.params), { rootDir: sqliteDir, relPath: 'README.md' });

      const expJson = plain(await vsBridge.exportFile('xml', null, sqliteDir));
      assert.deepStrictEqual(expJson, { ok: true, path: 'C:/tmp/acm-snapshot.json' });
      const expHtml = plain(await vsBridge.exportFile('html', null, sqliteDir));
      assert.strictEqual(expHtml.path, 'C:/tmp/acm-snapshot.html');
      const expReq = hostCalls.filter((m) => m.method === 'acm/export');
      assert.deepStrictEqual(expReq.map((m) => m.params.format), ['json', 'html']);
      assert.strictEqual(expReq[0].params.rootDir, sqliteDir);

      assert.strictEqual((await vsBridge.openInEditor({ tab: 'patterns', selectedUid: 'U1' })).ok, true);
      const editorReq = hostCalls.find((m) => m.method === 'acm/openInEditor');
      assert.deepStrictEqual(plain(editorReq.params.viewState), { tab: 'patterns', selectedUid: 'U1' });
      assert.strictEqual((await vsBridge.copyText('TSK-1')).ok, true);
      assert.strictEqual((await vsBridge.copyText('')).reason, 'empty');

      // 에이전트 새 세션 디스패치(acm/openAgentSession)
      const agentTimeouts = [];
      vsHarness.sandbox.setTimeout = (fn, ms) => {
        agentTimeouts.push(ms);
        return setTimeout(fn, ms);
      };
      assert.strictEqual((await vsBridge.openAgentSession('claude-code', 'Run TSK-1')).ok, true);
      const agentReq = hostCalls.find((m) => m.method === 'acm/openAgentSession');
      assert.deepStrictEqual(plain(agentReq.params), { agent: 'claude-code', text: 'Run TSK-1' });
      await vsBridge.openAgentSession('codex', 'Run TSK-1', '/project', 'task-uid');
      assert.deepStrictEqual(plain(hostCalls.at(-1).params),
        { agent: 'codex', text: 'Run TSK-1', rootDir: '/project', taskUid: 'task-uid' });
      assert.ok((await vsBridge.openAgentSession('gemini-cli', 'Run TSK-1', '/project', 'task-uid')).ok);
      assert.ok((await vsBridge.openAgentSession('codex-cli', 'Run TSK-1', '/project', 'task-uid')).ok);
      assert.strictEqual(hostCalls.at(-1).params.agent, 'codex-cli');
      vsHarness.sandbox.setTimeout = setTimeout;
      assert.strictEqual(agentTimeouts[0], 15000);
      assert.ok(agentTimeouts.slice(1).every(ms => ms > 600000),
        '터미널 입력 확인 10분이 끝나기 전에 웹뷰가 요청을 취소하면 안 됩니다.');
      assert.deepStrictEqual(plain(await vsBridge.openAgentSession('vscode-chat', 'Run TSK-1')), {
        ok: false,
        reason: 'not_installed',
        error: '',
      });
      assert.strictEqual((await vsBridge.openAgentSession('legacy', 'Run TSK-1')).reason, 'unsupported');
      assert.strictEqual((await vsBridge.resumeAgentSession('/project', 'task-uid', 'codex', 's1')).location, 'ide');
      assert.strictEqual((await vsBridge.resumeAgentSession('/project', 'task-uid', 'codex', 's1', 'terminal')).location, 'terminal');
      assert.deepStrictEqual(plain(hostCalls.at(-1).params),
        { rootDir: '/project', taskUid: 'task-uid', agent: 'codex', sessionId: 's1', target: 'terminal' });
      const callsBeforeEmptyAgent = hostCalls.length;
      assert.strictEqual((await vsBridge.openAgentSession('claude-code', '')).reason, 'empty');
      assert.strictEqual(hostCalls.length, callsBeforeEmptyAgent, 'empty prompt must not reach the host');

      const emitToWebview = (data) => {
        vsHarness.mockWindow.__onParentPost = (msg, emit) => emit(data);
        vsHarness.mockWindow.parent.postMessage({ probe: true });
      };
      emitToWebview({ jsonrpc: '2.0', method: 'acm/dataChanged', params: { reason: 'watch' } });
      emitToWebview({ jsonrpc: '2.0', method: 'acm/hostContext', params: { theme: 'light' } });
      emitToWebview({ jsonrpc: '1.0', method: 'acm/dataChanged', params: { reason: 'ignored' } });
      emitToWebview({ jsonrpc: '2.0', id: 9999, result: { stray: true } });
      assert.deepStrictEqual(vsDataChanged, [{ reason: 'watch' }]);
      assert.strictEqual(vsHostCtx[vsHostCtx.length - 1].theme, 'light');

      // 뷰 제목줄 명령(acm/command): 허용 목록(newTask)만 전달하고 그 외·비정상 메시지는 무시한다.
      emitToWebview({ jsonrpc: '2.0', method: 'acm/command', params: { name: 'newTask' } });
      emitToWebview({ jsonrpc: '2.0', method: 'acm/command', params: { name: 'deleteAll' } });
      emitToWebview({ jsonrpc: '2.0', method: 'acm/command', params: { name: 42 } });
      emitToWebview({ jsonrpc: '2.0', method: 'acm/command' });
      emitToWebview({ jsonrpc: '1.0', method: 'acm/command', params: { name: 'newTask' } });
      assert.deepStrictEqual(vsCommands, ['newTask']);

      vsBridge.setState({ prefs: { a: '1' } });
      vsBridge.setState({ view: { tab: 'adrs' } });
      assert.deepStrictEqual(plain(vsBridge.getState()), { prefs: { a: '1' }, view: { tab: 'adrs' } });

      vsHarness.mockWindow.__onParentPost = () => {};
      const pendingCall = vsBridge.callServerTool('acm_viewer_data', { action: 'hang' }, { timeoutMs: 5000 });
      assert.ok(vsHarness.getListenerCount() >= 1);
      vsBridge.destroy();
      await assert.rejects(() => pendingCall, /destroyed/);
      assert.strictEqual(vsHarness.getListenerCount(), 0, 'destroy must remove the message listener');

      const restored = [];
      const editorBridge = createVsCodeBridge({
        config: { mode: 'vscode', surface: 'editor' },
        onRestoreView: (view) => restored.push(plain(view)),
      });
      emitToWebview({ jsonrpc: '2.0', method: 'acm/restoreView', params: saved });
      assert.deepStrictEqual(restored, [plain(saved)]);
      editorBridge.destroy();

      const throwingBridge = createVsCodeBridge({
        config: { mode: 'vscode' },
        vscodeApi: {
          postMessage() {
            throw new Error('webview disposed');
          },
        },
      });
      await assert.rejects(() => throwingBridge.connect(), /webview disposed/);
      throwingBridge.destroy();

      // (5) VS Code 웹뷰 HTML: 엄격한 CSP + nonce + 외부 에셋
      const { renderVsCodeWebviewHtml } = require('../scripts/acm/viewer/ui-template.cjs');
      const nonce = 'AbCdEfGhIjKlMnOpQrStUv0123456789';
      const vsHtml = renderVsCodeWebviewHtml({
        lang: 'ko',
        cspSource: 'https://*.vscode-cdn.net',
        nonce,
        scriptUri: 'https://file+.vscode-resource.vscode-cdn.net/ext/media/viewer.js',
        styleUri: 'https://file+.vscode-resource.vscode-cdn.net/ext/media/viewer.css',
        hostLabel: '</script><script>alert(1)</script>',
      });
      const cspMatch = vsHtml.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
      assert.ok(cspMatch, 'Webview HTML must declare a CSP meta tag');
      const cspVal = cspMatch[1].replace(/&#39;/g, "'");
      assert.ok(cspVal.includes("default-src 'none'"));
      assert.ok(cspVal.includes(`script-src 'nonce-${nonce}'`));
      assert.ok(cspVal.includes(`style-src https://*.vscode-cdn.net 'nonce-${nonce}'`));
      assert.ok(!/unsafe-inline|unsafe-eval/.test(cspVal), 'CSP must not allow unsafe-inline/unsafe-eval');
      assert.ok(vsHtml.includes('data-host="vscode"') && vsHtml.includes('data-surface="sidebar"'));
      assert.strictEqual((vsHtml.match(/<script nonce="/g) || []).length, 2);
      assert.strictEqual((vsHtml.match(/<script/g) || []).length, 2, 'Only nonce-bearing scripts are allowed');
      assert.ok(vsHtml.includes('src="https://file+.vscode-resource.vscode-cdn.net/ext/media/viewer.js"'));
      assert.ok(vsHtml.includes('href="https://file+.vscode-resource.vscode-cdn.net/ext/media/viewer.css"'));
      assert.ok(!vsHtml.includes('<style>'), 'Webview HTML must not inline the CSS bundle');
      assert.ok(vsHtml.length < bundleMod.BUNDLE_JS.length / 2, 'Webview HTML must not inline the JS bundle');
      assert.ok(!vsHtml.includes('</script><script>alert(1)'), 'hostLabel must not break out of the config script');
      const cfgMatch = vsHtml.match(/window\.__ACM_CONFIG__ = (.+?);<\/script>/);
      const vsCfg = JSON.parse(cfgMatch[1]);
      assert.deepStrictEqual(
        [vsCfg.mode, vsCfg.surface, vsCfg.lang, vsCfg.readOnly, vsCfg.sessionToken],
        ['vscode', 'sidebar', 'ko', false, '']
      );
      assert.ok(vsCfg.copyMap.en.openInEditor && vsCfg.copyMap.ko.openInEditor);
      const vsEditorHtml = renderVsCodeWebviewHtml({
        surface: 'editor',
        readOnly: true,
        cspSource: "'self' vscode-resource:",
        nonce,
        scriptUri: 'a.js',
        styleUri: 'a.css',
      });
      assert.ok(vsEditorHtml.includes('data-surface="editor"'));
      assert.ok(vsEditorHtml.includes('"readOnly":true'));
      const baseArgs = { cspSource: 'https://*.vscode-cdn.net', nonce, scriptUri: 'a.js', styleUri: 'a.css' };
      assert.throws(() => renderVsCodeWebviewHtml({ ...baseArgs, nonce: 'short' }), /Invalid webview nonce/);
      assert.throws(
        () => renderVsCodeWebviewHtml({ ...baseArgs, cspSource: "https://x; script-src 'unsafe-inline'" }),
        /Invalid webview cspSource/
      );
      assert.throws(() => renderVsCodeWebviewHtml({ ...baseArgs, cspSource: '' }), /Invalid webview cspSource/);
      assert.throws(() => renderVsCodeWebviewHtml({ ...baseArgs, scriptUri: '' }), /requires scriptUri/);

      // (6) build:viewer --emit-assets 독립 에셋 출력 (ui-bundle.cjs는 건드리지 않음)
      const assetsTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-viewer-assets-'));
      try {
        const bundlePath = path.join(ROOT_DIR, 'scripts', 'acm', 'viewer', 'ui-bundle.cjs');
        const bundleMtimeBefore = fs.statSync(bundlePath).mtimeMs;
        const buildScript = path.join(ROOT_DIR, 'scripts', 'build-viewer.cjs');
        const emitRes = spawnSync(
          process.execPath,
          [buildScript, `--emit-assets=${path.join(assetsTmp, 'media')}`, '--assets-only'],
          { cwd: ROOT_DIR, encoding: 'utf-8' }
        );
        assert.strictEqual(emitRes.status, 0, `--emit-assets failed: ${emitRes.stderr}`);
        const assetJs = fs.readFileSync(path.join(assetsTmp, 'media', 'viewer.js'), 'utf-8');
        const assetCss = fs.readFileSync(path.join(assetsTmp, 'media', 'viewer.css'), 'utf-8');
        new vm.Script(assetJs);
        assert.ok(assetJs.includes('acm/openInEditor') && assetJs.includes('acm/dataChanged'));
        assert.ok(assetJs.includes('acm/command'), 'VS Code assets must handle acm/command (view title new task)');
        assert.ok(assetCss.includes('--vscode-sideBar-background'));
        assert.strictEqual(fs.statSync(bundlePath).mtimeMs, bundleMtimeBefore, '--assets-only must not rewrite ui-bundle.cjs');
        for (const badArgs of [['--emit-assets'], ['--emit-assets='], ['--assets-only'], ['--bogus']]) {
          const bad = spawnSync(process.execPath, [buildScript, ...badArgs], { cwd: ROOT_DIR, encoding: 'utf-8' });
          assert.strictEqual(bad.status, 1, `build-viewer ${badArgs.join(' ')} should fail`);
        }
      } finally {
        fs.rmSync(assetsTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }

      // (7) 번들·문구·스타일 정합성
      for (const k of [
        'openInEditor',
        'hostBridgeUnavailable',
        'openInEditorFailed',
        'exportSaved',
        'exportFailed',
        'vscodeRunHint',
        'runInAgentSession',
        'chooseAgent',
        'agentUnavailable',
        'agentNotInstalled',
        'agentSessionOpened',
        'agentSessionFailedCopied',
        'agentSessionFailed',
      ]) {
        assert.ok(UI_COPY.en[k] && UI_COPY.ko[k], `Missing VS Code copy key: ${k}`);
      }
      for (const k of ['runInAgentSession', 'agentNotInstalled', 'agentSessionOpened']) {
        assert.ok(UI_COPY.en[k].includes('{agent}') && UI_COPY.ko[k].includes('{agent}'), `${k} must use {agent}`);
      }
      assert.ok(bundleMod.BUNDLE_JS.includes('acm/openInEditor'), 'Bundle missing VS Code bridge');
      assert.ok(bundleMod.BUNDLE_JS.includes('acm/openAgentSession'), 'Bundle missing agent session bridge');
      assert.ok(bundleMod.BUNDLE_CSS.includes('agent-launcher'), 'CSS missing agent launcher');
      const { pickAgentSession } = loadEsmViewerModule('viewer-src/utils.js').exports;
      const agentList = [
        { id: 'claude-code', available: false },
        { id: 'codex', available: true },
        { id: 'gemini-cli', available: true },
      ];
      assert.strictEqual(pickAgentSession(agentList, 'gemini-cli').id, 'gemini-cli');
      assert.strictEqual(pickAgentSession(agentList, null).id, 'codex');
      assert.strictEqual(pickAgentSession(agentList, 'claude-code').id, 'codex', '미설치 에이전트는 기본값이 될 수 없습니다.');
      assert.strictEqual(pickAgentSession(agentList, 'removed').id, 'codex');
      assert.strictEqual(pickAgentSession(agentList.slice(0, 1), 'claude-code'), null);
      assert.strictEqual(pickAgentSession([], 'codex'), null);
      const launchSrc = appSrc.slice(appSrc.indexOf('async function handleRunInAgentSession'), appSrc.indexOf('async function handleCopyRunPrompt'));
      assert.match(launchSrc, /if \(res && res\.ok\) \{\s*setLastAgentId\(agent\.id\);\s*writePref\(/);
      assert.strictEqual(launchSrc.split('LAST_AGENT_STORAGE_KEY').length, 2, '실행에 성공했을 때만 에이전트를 기억해야 합니다.');
      assert.ok(
        appSrc.includes('handleRunInAgentSession') && appSrc.includes('agentSessionFailedCopied'),
        'App must dispatch agent sessions with clipboard fallback'
      );
      assert.ok(bundleMod.BUNDLE_CSS.includes('mode-vscode'), 'CSS missing VS Code shell layout');
      assert.ok(bundleMod.BUNDLE_CSS.includes('data-host'), 'CSS missing VS Code theme mapping');
      assert.ok(appSrc.includes('hostFeatures.ctrlKSearch'), 'Ctrl/Cmd+K must be gated for VS Code');
      assert.ok(!topHeaderSrc.includes('openInEditorBtn') && topHeaderSrc.includes('features.themeToggle'));
      assert.ok(!bundleMod.BUNDLE_JS.includes('openInEditorBtn'));
      assert.ok(bundleMod.BUNDLE_JS.includes('acm/viewState'));
      assert.ok(bundleMod.BUNDLE_JS.includes('detail-record-row'));
      assert.ok(bundleMod.BUNDLE_CSS.includes('@container detail'));
      assert.strictEqual(vsCfg.copyMap.ko.backToList, '목록으로 돌아가기');
      assert.strictEqual(vsCfg.copyMap.en.backToList, 'Back to list');
      assert.strictEqual(vsCfg.copyMap.ko.listShort, '목록');
      assert.strictEqual(vsCfg.copyMap.en.listShort, 'List');
      assert.ok(vsCfg.copyMap.ko.openCurrentList && vsCfg.copyMap.en.openCurrentList);
      console.log('[PASS] VS Code webview mode (features, bridge, transport, CSP HTML, --emit-assets) verified.');
    }

    // 13. 버전 0.9.0 일괄 정합성 및 compactor 템플릿 섹션 번호 검증
    const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));
    const lockPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package-lock.json'), 'utf-8'));
    const { ACM_MANIFEST } = require('../scripts/acm/acm-manifest.cjs');
    assert.strictEqual(rootPkg.version, '0.9.0');
    assert.strictEqual(lockPkg.version, '0.9.0');
    assert.strictEqual(lockPkg.packages[''].version, '0.9.0');
    assert.strictEqual(ACM_MANIFEST.version, '0.9.0');
    const bundleContent = fs.readFileSync(
      path.join(ROOT_DIR, 'scripts', 'acm', 'viewer', 'ui-bundle.cjs'),
      'utf-8'
    );
    assert.ok(bundleContent.includes('0.9.0'));
    for (const relCompactor of [
      '.agents/agents/acm-context-compactor.md',
    ]) {
      const md = fs.readFileSync(path.join(ROOT_DIR, relCompactor), 'utf-8');
      assert.ok(md.includes('## 4.'), `${relCompactor} missing ## 4.`);
      const sec3Count = (md.match(/^## 3\./gm) || []).length;
      assert.strictEqual(sec3Count, 1, `${relCompactor} should have exactly one ## 3. heading`);
    }

    console.log('[PASS] cli-viewer fallback, dist exclusions, dynamic readOnly guard, and v0.9.0 parity verified.');

    // 14. ui-template.cjs mtime/size 기반 핫 리로드 및 손상 번들 폴백 검증
    {
      const { renderViewerHtml, loadViewerBundle } = require('../scripts/acm/viewer/ui-template.cjs');
      const hotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-hot-bundle-'));
      try {
        const tmpBundle = path.join(hotDir, 'ui-bundle.cjs');
        fs.writeFileSync(
          tmpBundle,
          "module.exports = { BUNDLE_CSS: 'body{color:red}', BUNDLE_JS: 'window.__BUNDLE_VER__=\"v1\";' };\n",
          'utf-8'
        );
        const t1 = new Date('2026-01-01T00:00:01.000Z');
        fs.utimesSync(tmpBundle, t1, t1);
        const html1 = renderViewerHtml({ mode: 'mcp-app', lang: 'en', bundlePath: tmpBundle });
        assert.ok(html1.includes('window.__BUNDLE_VER__="v1";'), 'Initial hot bundle v1 missing');

        fs.writeFileSync(
          tmpBundle,
          "module.exports = { BUNDLE_CSS: 'body{color:blue}', BUNDLE_JS: 'window.__BUNDLE_VER__=\"v2-hot\";' };\n",
          'utf-8'
        );
        const t2 = new Date('2026-01-01T00:00:05.000Z');
        fs.utimesSync(tmpBundle, t2, t2);
        const html2 = renderViewerHtml({ mode: 'mcp-app', lang: 'en', bundlePath: tmpBundle });
        assert.ok(html2.includes('window.__BUNDLE_VER__="v2-hot";'), 'Hot reload v2 not reflected');
        assert.ok(html2.includes('body{color:blue}'), 'Hot reload CSS v2 not reflected');

        fs.writeFileSync(tmpBundle, 'syntax error {{{{', 'utf-8');
        const t3 = new Date('2026-01-01T00:00:10.000Z');
        fs.utimesSync(tmpBundle, t3, t3);
        const fallbackBundle = loadViewerBundle(tmpBundle);
        assert.strictEqual(
          fallbackBundle.BUNDLE_JS,
          'window.__BUNDLE_VER__="v2-hot";',
          'Broken bundle did not fall back to last known good bundle'
        );
      } finally {
        fs.rmSync(hotDir, { recursive: true, force: true });
      }
      console.log('[PASS] ui-template.cjs bundle hot reload and broken-bundle fallback verified.');
    }

    // 14-1. UI 문구 사전(UI_COPY) mtime/size 기반 핫 리로드, 손상 시 폴백 및 자기 모듈 식별성 유지 검증
    {
      const templatePath = require.resolve('../scripts/acm/viewer/ui-template.cjs');
      const templateMod = require(templatePath);
      const { loadUiCopy } = templateMod;

      assert.strictEqual(loadUiCopy(), templateMod.UI_COPY, 'Unchanged template should reuse in-memory UI_COPY');

      const hotCopyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-hot-copy-'));
      try {
        const tmpCopy = path.join(hotCopyDir, 'ui-copy.cjs');
        fs.writeFileSync(
          tmpCopy,
          "module.exports = { UI_COPY: { en: { appTitle: 'v1' }, ko: { appTitle: 'v1' } } };\n",
          'utf-8'
        );
        const c1 = new Date('2026-01-01T00:00:01.000Z');
        fs.utimesSync(tmpCopy, c1, c1);
        assert.strictEqual(loadUiCopy(tmpCopy).en.appTitle, 'v1');

        fs.writeFileSync(
          tmpCopy,
          "module.exports = { UI_COPY: { en: { appTitle: 'v2', newKey: 'New' }, ko: { appTitle: 'v2', newKey: '신규' } } };\n",
          'utf-8'
        );
        const c2 = new Date('2026-01-01T00:00:05.000Z');
        fs.utimesSync(tmpCopy, c2, c2);
        const reloaded = loadUiCopy(tmpCopy);
        assert.strictEqual(reloaded.ko.newKey, '신규', 'Hot reload of new UI copy key not reflected');

        fs.writeFileSync(tmpCopy, 'syntax error {{{{', 'utf-8');
        const c3 = new Date('2026-01-01T00:00:10.000Z');
        fs.utimesSync(tmpCopy, c3, c3);
        assert.strictEqual(loadUiCopy(tmpCopy), reloaded, 'Broken UI copy did not fall back to last known good copy');

        fs.writeFileSync(tmpCopy, 'module.exports = { UI_COPY: { en: {} } };\n', 'utf-8');
        const c4 = new Date('2026-01-01T00:00:15.000Z');
        fs.utimesSync(tmpCopy, c4, c4);
        assert.strictEqual(loadUiCopy(tmpCopy), reloaded, 'Invalid UI copy shape did not fall back');
      } finally {
        fs.rmSync(hotCopyDir, { recursive: true, force: true });
      }

      // 자기 파일(ui-template.cjs) 변경 감지 시 다시 읽되 require 캐시는 원래 모듈로 복원되어야 한다
      const origStat = fs.statSync(templatePath);
      try {
        const bumped = new Date(origStat.mtimeMs + 5000);
        fs.utimesSync(templatePath, origStat.atime, bumped);
        const selfReloaded = loadUiCopy();
        assert.notStrictEqual(selfReloaded, templateMod.UI_COPY, 'Self template change should re-read UI_COPY');
        assert.deepStrictEqual(selfReloaded, templateMod.UI_COPY, 'Re-read UI_COPY content mismatch');
        assert.strictEqual(require.cache[templatePath].exports, templateMod, 'Template module identity not preserved');
        const selfHtml = renderViewerHtml({ mode: 'mcp-app', lang: 'ko' });
        assert.ok(selfHtml.includes(templateMod.UI_COPY.ko.appTitle), 'Render after self reload missing ko copy');
      } finally {
        fs.utimesSync(templatePath, origStat.atime, origStat.mtime);
      }
      console.log('[PASS] ui-template.cjs UI_COPY hot reload, fallback, and module identity verified.');
    }

    // 15. Phase 2: getViewerOverview v0.9.0 메타, listViewerWorkspaces, HTTP Cloud 엔드포인트 및 readOnly 가드 검증
    {
      const ovMeta = getViewerOverview(sqliteDir, { lang: 'ko' });
      assert.strictEqual(ovMeta.acmVersion, '0.9.0');
      assert.strictEqual(ovMeta.workspaceName, path.basename(sqliteDir));
      assert.strictEqual(ovMeta.online.configured, false);

      const wsList = listViewerWorkspaces(sqliteDir, [sqliteDir, mdDir, path.join(sqliteDir, '..', 'nonexistent')]);
      assert.strictEqual(wsList.length, 2, 'listViewerWorkspaces should deduplicate and skip nonexistent dirs');
      assert.strictEqual(wsList[0].active, true);
      assert.strictEqual(wsList[0].initialized, true);

      const prevAcmHome = process.env.ACM_HOME;
      const cloudHome = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-viewer-cloudhome-'));
      const cloudVault = path.join(cloudHome, 'vault');
      process.env.ACM_HOME = cloudHome;
      try {
        const { setupCloudSync } = require('../scripts/acm/cloud/cloud-sync.cjs');
        await setupCloudSync(sqliteDir, { provider: 'local-folder', folderPath: cloudVault });

        const cloudSrv = await startViewerServer(sqliteDir, { port: 0, lang: 'en' });
        try {
          const stRes = await requestHttp(`${cloudSrv.url}/api/cloud/status`);
          assert.strictEqual(stRes.status, 200);
          assert.strictEqual(stRes.json.configured, true);
          assert.strictEqual(stRes.json.provider, 'local-folder');
          assert.strictEqual(stRes.json.token, undefined);

          const noTokPush = await requestHttp(`${cloudSrv.url}/api/cloud/push`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: { dryRun: true },
          });
          assert.strictEqual(noTokPush.status, 403);

          const sync = (direction, body) => requestHttp(cloudSrv.url + '/api/cloud/' + direction, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-ACM-Token': cloudSrv.sessionToken },
            body,
          });
          const projects = async () => (await requestHttp(cloudSrv.url + '/api/cloud/projects')).json;
          const folder = { provider: 'local-folder', folderPath: cloudVault, projectId: stRes.json.projectId };
          assert.strictEqual((await sync('logout', folder)).json.state, 'failed');
          assert.strictEqual((await sync('logout', { ...folder, confirm: true })).json.unlinked, true);
          assert.strictEqual((await sync('setup', { ...folder, confirm: true })).json.state, 'done');
          assert.strictEqual((await sync('auth_status', { jobId: 'unknown' })).json.state, 'failed');
          assert.strictEqual((await sync('pull', { dryRun: true, prefer: 'bad' })).status, 400);
          assert.strictEqual((await sync('push', { dryRun: 'true' })).status, 400);
          const first = await sync('push', { dryRun: true, prefer: 'local' });
          assert.ok(first.json.previewId, JSON.stringify(first.json));
          assert.strictEqual(first.json.target, stRes.json.target);
          assert.strictEqual(first.json.target, path.resolve(cloudVault));
          assert.strictEqual((await projects()).count, 0);
          const previewId = first.json.previewId;
          assert.strictEqual((await sync('push', { previewId, prefer: 'remote' })).status, 409);
          const pushRes = await sync('push', { previewId, prefer: 'local' });
          assert.strictEqual(pushRes.status, 200, JSON.stringify(pushRes.json));
          assert.strictEqual((await sync('push', { previewId, prefer: 'local' })).status, 409);
          const list = await projects();
          assert.strictEqual(list.count, 1);
          assert.strictEqual(list.projects[0].projectId, list.currentProjectId);
          assert.strictEqual(pushRes.json.ok, true);

          const pullRes = await requestHttp(`${cloudSrv.url}/api/cloud/pull`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-ACM-Token': cloudSrv.sessionToken },
            body: { dryRun: true, strategy: 'merge' },
          });
          assert.strictEqual(pullRes.status, 200);
          assert.strictEqual(pullRes.json.ok, true);
          assert.strictEqual(pullRes.json.dryRun, true);
          assert.ok(pullRes.json.diff.summary);
          assert.ok(Array.isArray(pullRes.json.diff.conflicts));
          const pending = await sync('push', { dryRun: true, prefer: 'remote' });
          const changed = createMemoryStore(sqliteDir, { skipProjection: true });
          try {
            changed.upsertTask({ title: 'Changed after preview', status: 'todo' });
          } finally {
            changed.close();
          }
          const stale = await sync('push', { prefer: 'remote', previewId: pending.json.previewId });
          assert.strictEqual(stale.status, 409);
          assert.strictEqual((await projects()).projects[0].revision, 1);
          const fresh = await sync('pull', { dryRun: true, prefer: 'newer' });
          const applied = await sync('pull', { previewId: fresh.json.previewId, prefer: 'newer' });
          assert.strictEqual(applied.status, 200, JSON.stringify(applied.json));
          assert.strictEqual(applied.json.strategy, 'merge');

          // Common profiles over HTTP: GET list, POST changes behind the same token guard
          const profilesRes = await requestHttp(cloudSrv.url + '/api/cloud/profiles');
          assert.strictEqual(profilesRes.status, 200);
          assert.strictEqual(profilesRes.json.currentId, 'default');
          const liveProfile = { confirm: true, projectId: profilesRes.json.projectId, currentId: 'default' };
          const noTokProfile = await requestHttp(cloudSrv.url + '/api/cloud/profile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: { ...liveProfile, op: 'create' },
          });
          assert.strictEqual(noTokProfile.status, 403);
          assert.strictEqual((await sync('profile', { op: 'create' })).json.reason, 'INVALID');
          const madeProfile = await sync('profile', { ...liveProfile, op: 'create', displayName: 'HTTP' });
          assert.strictEqual(madeProfile.json.ok, true, JSON.stringify(madeProfile.json));
          const listed = (await requestHttp(cloudSrv.url + '/api/cloud/profiles')).json.profiles;
          assert.ok(listed.some((p) => p.id === madeProfile.json.profile.id && p.displayName === 'HTTP'));
          // reset·delete는 확인 당시 리비전과 stateId가 필수이고, 리비전이나 stateId가 바뀌었으면(같은 리비전 번호로
          // 다시 만들어진 ABA 포함) PROFILE_STALE(409)로 거부해 대상을 보존한다.
          const madeId = madeProfile.json.profile.id;
          const madeStateId = listed.find((p) => p.id === madeId).stateId;
          assert.match(madeStateId, /^[0-9a-f]{32}$/);
          for (const op of ['reset', 'delete']) {
            const invalid = await sync('profile', { ...liveProfile, op, profileId: madeId });
            assert.deepStrictEqual([invalid.status, invalid.json.reason], [200, 'INVALID']);
            const noState = await sync('profile', { ...liveProfile, op, profileId: madeId, revision: 0 });
            assert.deepStrictEqual([noState.status, noState.json.reason], [200, 'INVALID'], `${op} must require stateId`);
            const staleRes = await sync('profile', { ...liveProfile, op, profileId: madeId, revision: 1, stateId: madeStateId });
            assert.deepStrictEqual([staleRes.status, staleRes.json.reason, staleRes.json.ok], [409, 'PROFILE_STALE', false]);
            const abaRes = await sync('profile', { ...liveProfile, op, profileId: madeId, revision: 0, stateId: '0'.repeat(32) });
            assert.deepStrictEqual([abaRes.status, abaRes.json.reason, abaRes.json.ok], [409, 'PROFILE_STALE', false],
              `${op}: same revision with a different stateId must be rejected`);
          }
          assert.ok((await requestHttp(cloudSrv.url + '/api/cloud/profiles')).json.profiles.some((p) => p.id === madeId),
            'rejected reset/delete must keep the profile');
          // 확인(리비전 검증) 직후 변경 직전에 다른 저장이 끼어들어도 HTTP 409 + PROFILE_STALE이고 최신 데이터를 보존한다.
          {
            const cloudSync = require('../scripts/acm/cloud/cloud-sync.cjs');
            const { LocalFolderProvider } = require('../scripts/acm/cloud/providers/local-folder.cjs');
            const defProfile = (await requestHttp(cloudSrv.url + '/api/cloud/profiles')).json.profiles.find((p) => p.id === 'default');
            const defRev = defProfile.revision;
            const origClear = LocalFolderProvider.prototype.clearProfile;
            let injected = 0;
            LocalFolderProvider.prototype.clearProfile = async function (...args) {
              LocalFolderProvider.prototype.clearProfile = origClear;
              injected += 1;
              await cloudSync.pushCloudSync(sqliteDir, { lang: 'en' });
              return origClear.apply(this, args);
            };
            let raced;
            try {
              raced = await sync('profile', { ...liveProfile, op: 'reset', profileId: 'default', revision: defRev,
                stateId: defProfile.stateId });
            } finally {
              LocalFolderProvider.prototype.clearProfile = origClear;
            }
            assert.strictEqual(injected, 1);
            assert.deepStrictEqual([raced.status, raced.json.reason], [409, 'PROFILE_STALE'], JSON.stringify(raced.json));
            const after = (await requestHttp(cloudSrv.url + '/api/cloud/profiles')).json.profiles.find((p) => p.id === 'default');
            assert.strictEqual(after.revision, defRev + 1, 'the newer revision must survive the rejected reset');
          }
          const removed = await sync('profile', { ...liveProfile, op: 'delete', profileId: madeId, revision: 0,
            stateId: madeStateId });
          assert.strictEqual(removed.json.deleted, true);
        } finally {
          await cloudSrv.close();
        }

        const roCloudSrv = await startViewerServer(sqliteDir, { port: 0, readOnly: true, lang: 'en' });
        try {
          const roPush = await requestHttp(`${roCloudSrv.url}/api/cloud/push`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-ACM-Token': roCloudSrv.sessionToken },
            body: { dryRun: true },
          });
          assert.strictEqual(roPush.status, 403);
          const roProfile = await requestHttp(`${roCloudSrv.url}/api/cloud/profile`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-ACM-Token': roCloudSrv.sessionToken },
            body: { op: 'create', confirm: true },
          });
          assert.strictEqual(roProfile.status, 403);
        } finally {
          await roCloudSrv.close();
        }
      } finally {
        if (prevAcmHome === undefined) delete process.env.ACM_HOME;
        else process.env.ACM_HOME = prevAcmHome;
        try {
          fs.rmSync(cloudHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch (_) {}
      }
      console.log('[PASS] Phase 2 overview v0.9.0 meta, workspaces, and HTTP Cloud APIs verified.');
    }

    // 16. IDE 플러그인/내부 디렉터리 필터링, 동명 폴더 label 및 미초기화 쓰기 가드 검증
    {
      const guardTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-viewer-guard-'));
      try {
        const geminiPluginDir = path.join(
          guardTemp,
          '.gemini',
          'config',
          'plugins',
          'agent-context-memory'
        );
        const genericPluginDir = path.join(guardTemp, 'custom-ext', 'my-plugin');
        const uninitDir = path.join(guardTemp, 'plain-empty-dir');
        const sameA = path.join(guardTemp, 'parent-a', 'same-app');
        const sameB = path.join(guardTemp, 'parent-b', 'same-app');

        for (const pDir of [geminiPluginDir, genericPluginDir]) {
          fs.mkdirSync(pDir, { recursive: true });
          fs.writeFileSync(path.join(pDir, 'plugin.json'), '{"name":"agent-context-memory"}\n');
          fs.writeFileSync(path.join(pDir, 'mcp_config.json'), '{"mcpServers":{}}\n');
        }
        fs.mkdirSync(uninitDir, { recursive: true });
        fs.mkdirSync(sameA, { recursive: true });
        fs.mkdirSync(sameB, { recursive: true });
        saveConfig(sameA, { storage: { provider: 'markdown' }, language: 'en' });
        saveConfig(sameB, { storage: { provider: 'markdown' }, language: 'en' });

        assert.strictEqual(isIdeInternalOrPluginDir(geminiPluginDir), true);
        assert.strictEqual(isIdeInternalOrPluginDir(genericPluginDir), true);
        assert.strictEqual(isIdeInternalOrPluginDir(uninitDir), false);
        assert.strictEqual(isIdeInternalOrPluginDir(sqliteDir), false);

        const filtered = listViewerWorkspaces(
          geminiPluginDir,
          [sqliteDir, geminiPluginDir, genericPluginDir, uninitDir],
          { excludeUninitializedFallbackRoots: [uninitDir] }
        );
        assert.strictEqual(filtered.length, 1, 'Plugin and fallback uninitialized dirs must be excluded');
        assert.strictEqual(path.resolve(filtered[0].path), path.resolve(sqliteDir));

        const sameNamed = listViewerWorkspaces(sameA, [sameA, sameB]);
        assert.strictEqual(sameNamed.length, 2);
        assert.strictEqual(sameNamed[0].name, 'same-app');
        assert.strictEqual(sameNamed[1].name, 'same-app');
        assert.strictEqual(sameNamed[0].label, 'parent-a/same-app');
        assert.strictEqual(sameNamed[1].label, 'parent-b/same-app');

        // 프로젝트 선택상자 기준: IDE가 연 폴더 → 최근 순, 활성은 위치를 옮기지 않음, 미설치는 IDE/활성일 때만
        const ordered = listViewerWorkspaces(sameB, [sameA, uninitDir, sqliteDir], {
          ideRoots: [sqliteDir, uninitDir],
        });
        assert.deepStrictEqual(
          ordered.map((w) => [path.basename(w.path), w.source, w.initialized, w.active]),
          [
            [path.basename(sqliteDir), 'ide', true, false],
            [path.basename(uninitDir), 'ide', false, false],
            ['same-app', 'recent', true, false],
            ['same-app', 'recent', true, true],
          ],
          'Workspaces must be ordered IDE roots first, then recent; active stays in place (appended when absent)'
        );
        const recentUninit = listViewerWorkspaces(sqliteDir, [uninitDir]);
        assert.strictEqual(recentUninit.length, 1, 'Uninitialized recent/registry folders must be hidden unless active');
        const activeUninit = listViewerWorkspaces(uninitDir, [sqliteDir]);
        assert.deepStrictEqual(
          activeUninit.map((w) => [path.basename(w.path), w.initialized, w.active]),
          [
            [path.basename(sqliteDir), true, false],
            [path.basename(uninitDir), false, true],
          ],
          'Active uninitialized folder must stay listed (marked not installed)'
        );
        if (process.platform === 'win32' && /^[A-Za-z]:/.test(sqliteDir)) {
          const lowerDrive = sqliteDir[0].toLowerCase() + sqliteDir.slice(1);
          const upperDrive = sqliteDir[0].toUpperCase() + sqliteDir.slice(1);
          const driveList = listViewerWorkspaces(lowerDrive, [upperDrive, lowerDrive]);
          assert.strictEqual(driveList.length, 1, 'Drive letter case variants must be deduplicated');
          assert.strictEqual(driveList[0].path[0], sqliteDir[0].toUpperCase(), 'Drive letter must be canonicalized to upper case');
          assert.strictEqual(driveList[0].active, true, 'Active flag must match regardless of drive letter case');
        }

        const pluginOv = getViewerOverview(geminiPluginDir, { lang: 'en' });
        assert.strictEqual(pluginOv.initialized, false);
        assert.strictEqual(pluginOv.isPluginOrInternalDir, true);
        assert.strictEqual(fs.existsSync(path.join(geminiPluginDir, '.agents')), false);

        for (const blockedDir of [geminiPluginDir, uninitDir]) {
          assert.throws(
            () => upsertViewerTask(blockedDir, { title: 'Blocked', status: 'todo' }, { lang: 'en' }),
            /not initialized/i
          );
          assert.throws(
            () => deleteViewerTask(blockedDir, { idOrCode: 'TSK-AAAAAA', confirm: true }, { lang: 'en' }),
            /not initialized/i
          );
          assert.throws(
            () => completeViewerTask(blockedDir, { idOrCode: 'TSK-AAAAAA', confirm: true }, { lang: 'en' }),
            /not initialized/i
          );
          assert.throws(
            () => runViewerCompact(blockedDir, { dryRun: true }, { lang: 'en' }),
            /not initialized/i
          );
          assert.strictEqual(
            fs.existsSync(path.join(blockedDir, '.agents')),
            false,
            `Write guard must prevent .agents creation in ${blockedDir}`
          );
        }

        assert.ok(UI_COPY.en.uninitializedBanner && UI_COPY.ko.uninitializedBanner);
        assert.ok(UI_COPY.en.noWorkspaceHint && UI_COPY.ko.noWorkspaceHint);
      } finally {
        try {
          fs.rmSync(guardTemp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch (_) {}
      }
      console.log('[PASS] IDE plugin/internal directory filter, duplicate label, and uninitialized write guard verified.');
    }

    // 17. 영속 워크스페이스 레지스트리(workspace-registry) 및 동적 다국어 copyMap 검증
    {
      const regTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-ws-registry-'));
      const regHome = path.join(regTemp, 'acm-home');
      const prevAcmHome = process.env.ACM_HOME;
      process.env.ACM_HOME = regHome;
      try {
        const wsOne = path.join(regTemp, 'project-alpha');
        const wsTwo = path.join(regTemp, 'project-beta');
        const wsTempDel = path.join(regTemp, 'project-deleted');
        const pluginDummy = path.join(regTemp, '.gemini', 'config', 'plugins', 'acm-dummy');
        fs.mkdirSync(wsOne, { recursive: true });
        fs.mkdirSync(wsTwo, { recursive: true });
        fs.mkdirSync(wsTempDel, { recursive: true });
        fs.mkdirSync(pluginDummy, { recursive: true });
        fs.writeFileSync(path.join(pluginDummy, 'plugin.json'), '{"name":"acm-dummy"}\n');
        fs.writeFileSync(path.join(pluginDummy, 'mcp_config.json'), '{"mcpServers":{}}\n');

        saveConfig(wsOne, { storage: { provider: 'markdown' }, language: 'ko' });
        saveConfig(wsTwo, { storage: { provider: 'markdown' }, language: 'en' });
        saveConfig(wsTempDel, { storage: { provider: 'markdown' }, language: 'en' });

        assert.strictEqual(registerWorkspace(wsOne, { force: true }), true);
        await new Promise((r) => setTimeout(r, 15));
        assert.strictEqual(registerWorkspace(wsTwo, { force: true }), true);
        await new Promise((r) => setTimeout(r, 15));
        assert.strictEqual(registerWorkspace(wsTempDel, { force: true }), true);
        // 중복 재등록 시 최신으로 상단 이동 및 중복 제거 검증
        await new Promise((r) => setTimeout(r, 15));
        assert.strictEqual(registerWorkspace(wsOne, { force: true }), true);
        // IDE 플러그인/내부 경로 등록 차단 검증
        assert.strictEqual(registerWorkspace(pluginDummy, { requireInitialized: false }), false);

        assert.ok(fs.existsSync(getWorkspaceRegistryPath()));
        let loaded = loadRegisteredWorkspaces();
        assert.strictEqual(loaded.length, 3);
        assert.strictEqual(path.resolve(loaded[0]), path.resolve(wsOne));
        assert.strictEqual(path.resolve(loaded[1]), path.resolve(wsTempDel));
        assert.strictEqual(path.resolve(loaded[2]), path.resolve(wsTwo));

        // 삭제된 디렉터리 자동 프루닝 검증
        fs.rmSync(wsTempDel, { recursive: true, force: true });
        loaded = loadRegisteredWorkspaces();
        assert.strictEqual(loaded.length, 2);
        assert.strictEqual(
          loaded.some((p) => path.resolve(p) === path.resolve(wsTempDel)),
          false
        );

        const mcpHtml = renderViewerHtml({ mode: 'mcp-app', lang: 'en', hostLabel: 'MCP App' });
        assert.ok(mcpHtml.includes('"copyMap"'), 'Rendered MCP App HTML must include copyMap');
        assert.ok(
          mcpHtml.includes(UI_COPY.ko.openWorkspace) && mcpHtml.includes(UI_COPY.en.openWorkspace),
          'copyMap must embed both English and Korean workspace open labels'
        );
      } finally {
        if (prevAcmHome === undefined) delete process.env.ACM_HOME;
        else process.env.ACM_HOME = prevAcmHome;
        try {
          fs.rmSync(regTemp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch (_) {}
      }
      console.log('[PASS] Persistent workspace registry and dynamic copyMap verified.');
    }

    // 18. 뷰어·사이드 패널 목록 최신순 정렬 회귀 검증 (Tasks / Patterns / ADRs / Archive)
    {
      const sortTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-viewer-sort-'));
      try {
        saveConfig(sortTemp, {
          storage: { provider: 'sqlite', markdownProjection: false },
          language: 'ko',
        });
        const sortStore = createMemoryStore(sortTemp, { lang: 'ko', skipProjection: true });
        let tInProg;
        let tReady;
        let tTodoOld;
        let tTodoNew;
        let tPaused;
        let tDoneNewest;
        let patNewest;
        let adrNewest;
        let archTaskOld;
        let archPatMid;
        let archTaskNew;

        try {
          // 의도적으로 역순/혼합 순서로 삽입
          sortStore.upsertTask(
            {
              code: 'TSK-2',
              title: 'Legacy Done Older Number',
              status: 'done',
              purpose: 'Legacy migration tie-break check',
              results: ['Migrated'],
              targets: ['scripts/a.cjs'],
              completedAt: '2026-11-23T00:00:00.000Z',
              createdAt: '2026-11-26T00:53:51.420Z',
              updatedAt: '2026-11-26T00:53:51.420Z',
            },
            { skipValidation: true }
          );
          sortStore.upsertTask(
            {
              code: 'TSK-5',
              title: 'Legacy Done Newer Number',
              status: 'done',
              purpose: 'Legacy migration tie-break check',
              results: ['Migrated'],
              targets: ['scripts/b.cjs'],
              completedAt: '2026-11-23T00:00:00.000Z',
              createdAt: '2026-11-26T00:53:51.400Z',
              updatedAt: '2026-11-26T00:53:51.400Z',
            },
            { skipValidation: true }
          );
          tDoneNewest = sortStore.upsertTask(
            {
              title: 'Newest Completed Task',
              status: 'done',
              purpose: 'Verify newest done task appears first',
              results: ['Done'],
              targets: ['scripts/c.cjs'],
              completedAt: '2026-12-04T06:00:00.000Z',
              createdAt: '2026-12-04T05:00:00.000Z',
              updatedAt: '2026-12-04T06:00:00.000Z',
            },
            { skipValidation: true }
          );
          tPaused = sortStore.upsertTask({
            title: 'Paused Task',
            status: 'paused',
            createdAt: '2026-12-04T03:00:00.000Z',
            updatedAt: '2026-12-04T03:00:00.000Z',
          });
          tTodoOld = sortStore.upsertTask({
            title: 'Older Todo Task',
            status: 'todo',
            createdAt: '2026-12-04T01:00:00.000Z',
            updatedAt: '2026-12-04T01:00:00.000Z',
          });
          tTodoNew = sortStore.upsertTask({
            title: 'Newer Todo Task',
            status: 'todo',
            createdAt: '2026-12-04T02:00:00.000Z',
            updatedAt: '2026-12-04T04:00:00.000Z',
          });
          tReady = sortStore.upsertTask({
            title: 'Ready Task',
            status: 'ready',
            purpose: 'Ready purpose',
            results: ['Ready result'],
            targets: ['scripts/ready.cjs'],
            createdAt: '2026-12-04T01:30:00.000Z',
            updatedAt: '2026-12-04T01:30:00.000Z',
          });
          tInProg = sortStore.upsertTask({
            title: 'In Progress Task',
            status: 'in_progress',
            createdAt: '2026-12-04T01:10:00.000Z',
            updatedAt: '2026-12-04T01:10:00.000Z',
          });

          // Patterns: 동일 시각 레거시 코드(P-01 vs P-02) + 최신 패턴
          sortStore.upsertPattern({
            code: 'P-01',
            category: 'Core',
            title: 'Older Pattern One',
            summary: 'Pattern 1',
            createdAt: '2026-10-19T00:00:00.000Z',
            updatedAt: '2026-10-19T00:00:00.000Z',
          });
          sortStore.upsertPattern({
            code: 'P-02',
            category: 'Core',
            title: 'Older Pattern Two',
            summary: 'Pattern 2',
            createdAt: '2026-10-19T00:00:00.000Z',
            updatedAt: '2026-10-19T00:00:00.000Z',
          });
          patNewest = sortStore.upsertPattern({
            category: 'Viewer',
            title: 'Newest Pattern',
            summary: 'Latest pattern',
            createdAt: '2026-12-04T05:00:00.000Z',
            updatedAt: '2026-12-04T05:30:00.000Z',
          });

          // ADRs: 날짜 + updatedAt + 레거시 번호 내림차순
          sortStore.upsertAdr({
            code: 'LOG-01',
            date: '2026-10-19',
            title: 'ADR One',
            summary: 'First ADR',
            createdAt: '2026-10-19T00:00:00.000Z',
            updatedAt: '2026-10-19T00:00:00.000Z',
          });
          sortStore.upsertAdr({
            code: 'LOG-02',
            date: '2026-11-23',
            title: 'ADR Two',
            summary: 'Second ADR',
            createdAt: '2026-11-23T00:00:00.000Z',
            updatedAt: '2026-11-23T00:00:00.000Z',
          });
          sortStore.upsertAdr({
            code: 'LOG-03',
            date: '2026-11-23',
            title: 'ADR Three',
            summary: 'Third ADR',
            createdAt: '2026-11-23T00:00:00.000Z',
            updatedAt: '2026-11-23T00:00:00.000Z',
          });
          adrNewest = sortStore.upsertAdr({
            date: '2026-12-01',
            title: 'Newest ADR',
            summary: 'Latest ADR',
            createdAt: '2026-12-01T09:00:00.000Z',
            updatedAt: '2026-12-01T09:00:00.000Z',
          });

          // Archive: 최신 archivedAt 우선
          archTaskOld = sortStore.upsertTask(
            {
              title: 'Archived Task Old',
              status: 'done',
              completedAt: '2025-01-01T00:00:00.000Z',
              archivedAt: '2025-05-01T00:00:00.000Z',
              createdAt: '2025-01-01T00:00:00.000Z',
              updatedAt: '2025-05-01T00:00:00.000Z',
            },
            { skipValidation: true }
          );
          archPatMid = sortStore.upsertPattern({
            category: 'Archive',
            title: 'Archived Pattern Mid',
            summary: 'Archived pattern',
            archivedAt: '2026-06-01T00:00:00.000Z',
            createdAt: '2025-02-01T00:00:00.000Z',
            updatedAt: '2026-06-01T00:00:00.000Z',
          });
          archTaskNew = sortStore.upsertTask(
            {
              title: 'Archived Task New',
              status: 'done',
              completedAt: '2026-08-01T00:00:00.000Z',
              archivedAt: '2026-11-01T00:00:00.000Z',
              createdAt: '2026-08-01T00:00:00.000Z',
              updatedAt: '2026-11-01T00:00:00.000Z',
            },
            { skipValidation: true }
          );
        } finally {
          sortStore.close();
        }

        const allTasksRes = listViewerItems(sortTemp, { tab: 'tasks', status: 'all' });
        assert.deepStrictEqual(
          allTasksRes.items.map((x) => x.code),
          [
            tInProg.code,
            tReady.code,
            tTodoNew.code,
            tTodoOld.code,
            tPaused.code,
            tDoneNewest.code,
            'TSK-5',
            'TSK-2',
          ],
          'Tasks must be ordered by status priority (in_progress -> ready -> todo -> paused -> done) and newest-first within each status'
        );

        const doneTasksRes = listViewerItems(sortTemp, { tab: 'tasks', status: 'done' });
        assert.deepStrictEqual(
          doneTasksRes.items.map((x) => x.code),
          [tDoneNewest.code, 'TSK-5', 'TSK-2'],
          'Done tasks filter must show newest completedAt first and higher legacy numbers first on ties'
        );

        const patSortRes = listViewerItems(sortTemp, { tab: 'patterns' });
        assert.deepStrictEqual(
          patSortRes.items.map((x) => x.code),
          [patNewest.code, 'P-02', 'P-01'],
          'Patterns must be ordered newest-first and higher legacy numbers first on ties'
        );

        const adrSortRes = listViewerItems(sortTemp, { tab: 'adrs' });
        assert.deepStrictEqual(
          adrSortRes.items.map((x) => x.code),
          [adrNewest.code, 'LOG-03', 'LOG-02', 'LOG-01'],
          'ADRs must be ordered newest date first and higher legacy numbers first on ties'
        );

        const archSortRes = listViewerItems(sortTemp, { tab: 'archive' });
        assert.deepStrictEqual(
          archSortRes.items.map((x) => x.code),
          [archTaskNew.code, archPatMid.code, archTaskOld.code],
      'Archive items must be ordered newest archivedAt first'
        );
      } finally {
        try {
          fs.rmSync(sortTemp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch (_) {}
      }
      console.log('[PASS] Viewer newest-first sorting verified for tasks, patterns, adrs, and archive.');
    }

    // 13. Test dataSignature (SQLite WAL & Markdown), createAutoRefreshController, and simplified header layout
    {
      const sigSqliteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-sig-sqlite-'));
      const sigMdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-sig-md-'));
      try {
        saveConfig(sigSqliteDir, {
          storage: { provider: 'sqlite', markdownProjection: false },
          language: 'en',
        });
        const initStore = createMemoryStore(sigSqliteDir, { lang: 'en', skipProjection: true });
        try {
          initStore.upsertTask({ title: 'Initial Sig Task', status: 'todo' });
        } finally {
          initStore.close();
        }

        const ov1 = getViewerOverview(sigSqliteDir, { lang: 'en' });
        const ov2 = getViewerOverview(sigSqliteDir, { lang: 'en' });
        assert.strictEqual(
          ov1.viewer && ov1.viewer.autoRefreshIntervalSec,
          15,
          'Default viewer.autoRefreshIntervalSec in overview must be 15'
        );
        assert.ok(typeof ov1.dataSignature === 'string' && ov1.dataSignature.startsWith('sqlite:1:'));
        assert.strictEqual(
          ov1.dataSignature,
          ov2.dataSignature,
          'Repeated getViewerOverview calls without writes must produce identical dataSignature'
        );

        saveConfig(sigSqliteDir, {
          storage: { provider: 'sqlite', markdownProjection: false },
          language: 'en',
          viewer: { autoRefreshIntervalSec: 30 },
        });
        const ovCustomInterval = getViewerOverview(sigSqliteDir, { lang: 'en' });
        assert.strictEqual(
          ovCustomInterval.viewer && ovCustomInterval.viewer.autoRefreshIntervalSec,
          30,
          'Custom viewer.autoRefreshIntervalSec must be exposed in overview.viewer'
        );

        const sigCfgPath = path.join(sigSqliteDir, '.agents', 'acm', 'config.json');
        const rawSigCfg = JSON.parse(fs.readFileSync(sigCfgPath, 'utf-8'));
        rawSigCfg.viewer = { autoRefreshIntervalSec: 1 };
        fs.writeFileSync(sigCfgPath, JSON.stringify(rawSigCfg, null, 2), 'utf-8');
        const ovInvalidInterval = getViewerOverview(sigSqliteDir, { lang: 'en' });
        assert.strictEqual(
          ovInvalidInterval.viewer && ovInvalidInterval.viewer.autoRefreshIntervalSec,
          15,
          'Out-of-range viewer.autoRefreshIntervalSec must fall back to 15'
        );
        saveConfig(sigSqliteDir, {
          storage: { provider: 'sqlite', markdownProjection: false },
          language: 'en',
        });

        const extWriter = createMemoryStore(sigSqliteDir, { lang: 'en', skipProjection: true });
        try {
          const sigBeforeWal = getViewerOverview(sigSqliteDir, { lang: 'en' }).dataSignature;
          extWriter.upsertTask({ title: 'Open Writer WAL Task', status: 'todo' });
          const sigAfterWal = getViewerOverview(sigSqliteDir, { lang: 'en' }).dataSignature;
          assert.notStrictEqual(
            sigBeforeWal,
            sigAfterWal,
            'SQLite WAL write while writer connection is open must change dataSignature'
          );
        } finally {
          extWriter.close();
        }
        const sigAfterClose = getViewerOverview(sigSqliteDir, { lang: 'en' }).dataSignature;
        assert.ok(sigAfterClose.startsWith('sqlite:1:'));

        // Markdown provider dataSignature
        saveConfig(sigMdDir, {
          storage: { provider: 'markdown', markdownProjection: false },
          language: 'en',
        });
        const mdStore = createMemoryStore(sigMdDir, { lang: 'en' });
        try {
          mdStore.upsertTask({ title: 'Markdown Sig Task', status: 'todo' });
          mdStore.upsertPattern({
            category: 'Test',
            title: 'Markdown Sig Pattern',
            summary: 'Pattern signature tracking',
          });
        } finally {
          mdStore.close();
        }

        const mdOv1 = getViewerOverview(sigMdDir, { lang: 'en' });
        const mdOv2 = getViewerOverview(sigMdDir, { lang: 'en' });
        assert.ok(mdOv1.dataSignature.startsWith('markdown:1:'));
        assert.strictEqual(mdOv1.dataSignature, mdOv2.dataSignature);

        const taskMdPath = path.join(sigMdDir, '.agents', 'acm', 'task', 'task.md');
        fs.appendFileSync(taskMdPath, '\n<!-- sig-touch -->\n', 'utf-8');
        const mdSigAfterTask = computeViewerDataSignature(sigMdDir);
        assert.notStrictEqual(mdOv1.dataSignature, mdSigAfterTask, 'Modifying task.md must change dataSignature');

        const patDir = path.join(sigMdDir, '.agents', 'acm', 'memory', 'patterns');
        const newPatPath = path.join(patDir, 'P-TEST99-sig.md');
        fs.writeFileSync(newPatPath, '# [P-TEST99] Sig Shard\n', 'utf-8');
        const mdSigAfterPat = computeViewerDataSignature(sigMdDir);
        assert.notStrictEqual(mdSigAfterTask, mdSigAfterPat, 'Adding pattern shard must change dataSignature');

        // Auto-refresh controller unit tests
        const { createAutoRefreshController, formatSyncTime } = loadEsmViewerModule('viewer-src/utils.js').exports;
        assert.strictEqual(formatSyncTime(null), '');
        assert.strictEqual(formatSyncTime('invalid-date'), '');
        assert.match(formatSyncTime('2026-12-07T09:30:05.000Z'), /^\d{2}:\d{2}:\d{2}$/);

        const winListeners = new Map();
        const docListeners = new Map();
        const mockWin = {
          addEventListener(type, fn) {
            if (!winListeners.has(type)) winListeners.set(type, new Set());
            winListeners.get(type).add(fn);
          },
          removeEventListener(type, fn) {
            if (winListeners.has(type)) winListeners.get(type).delete(fn);
          },
          emit(type) {
            for (const fn of winListeners.get(type) || []) fn();
          },
        };
        const mockDoc = {
          visibilityState: 'visible',
          addEventListener(type, fn) {
            if (!docListeners.has(type)) docListeners.set(type, new Set());
            docListeners.get(type).add(fn);
          },
          removeEventListener(type, fn) {
            if (docListeners.has(type)) docListeners.get(type).delete(fn);
          },
          emit(type) {
            for (const fn of docListeners.get(type) || []) fn();
          },
        };

        let mockNow = 10000;
        let canPollFlag = true;
        let currentSig = 'sqlite:1:aaa';
        let fetchCount = 0;
        let changeCount = 0;
        let syncChecks = [];
        let shouldFail = false;
        let currentEpoch = 1;
        let scheduledTimers = new Map();
        let nextTimerId = 1;

        const ctrl = createAutoRefreshController({
          minTriggerGapMs: 1000,
          canPoll: () => canPollFlag,
          getEpoch: () => currentEpoch,
          now: () => mockNow,
          win: mockWin,
          doc: mockDoc,
          setTimeoutFn(fn, delay) {
            const id = nextTimerId++;
            scheduledTimers.set(id, { fn, delay });
            return id;
          },
          clearTimeoutFn(id) {
            scheduledTimers.delete(id);
          },
          async fetchOverview() {
            fetchCount += 1;
            if (shouldFail) throw new Error('network hiccup');
            return {
              dataSignature: currentSig,
              generatedAt: `2026-12-07T09:30:${String(10 + fetchCount).padStart(2, '0')}.000Z`,
            };
          },
          async onSignatureChanged() {
            changeCount += 1;
          },
          onSyncChecked(ov, meta) {
            syncChecks.push({ generatedAt: ov && ov.generatedAt, ...(meta || {}) });
          },
        });

        ctrl.setSignature('sqlite:1:aaa');
        ctrl.start();
        const initialTimer = Array.from(scheduledTimers.values())[0];
        assert.ok(initialTimer && initialTimer.delay === 15000, 'Default polling interval must be 15000ms');

        // Paused (modal open / disabled) skips polling
        canPollFlag = false;
        const pausedRes = await ctrl.checkNow({ reason: 'poll' });
        assert.strictEqual(pausedRes.skipped, true);
        assert.strictEqual(pausedRes.reason, 'paused');
        assert.strictEqual(fetchCount, 0);

        // Hidden visibility skips polling
        canPollFlag = true;
        mockDoc.visibilityState = 'hidden';
        const hiddenRes = await ctrl.checkNow({ reason: 'poll' });
        assert.strictEqual(hiddenRes.skipped, true);
        assert.strictEqual(hiddenRes.reason, 'hidden');
        assert.strictEqual(fetchCount, 0);

        // Same signature triggers fetch once, zero onSignatureChanged, still invokes onSyncChecked
        mockDoc.visibilityState = 'visible';
        mockNow = 12000;
        mockWin.emit('focus');
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(fetchCount, 1);
        assert.strictEqual(changeCount, 0);
        assert.strictEqual(syncChecks.length, 1);
        assert.strictEqual(syncChecks[0].changed, false);
        assert.strictEqual(syncChecks[0].generatedAt, '2026-12-07T09:30:11.000Z');

        // Immediate visibilitychange within minTriggerGapMs is throttled
        mockNow = 12200;
        mockDoc.emit('visibilitychange');
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(fetchCount, 1, 'Focus + visibilitychange burst must be throttled');
        assert.strictEqual(syncChecks.length, 1);

        // Changed signature triggers onSignatureChanged and onSyncChecked
        mockNow = 15000;
        currentSig = 'sqlite:1:bbb';
        const changedRes = await ctrl.checkNow({ reason: 'poll' });
        assert.strictEqual(changedRes.changed, true);
        assert.strictEqual(changeCount, 1);
        assert.strictEqual(syncChecks.length, 2);
        assert.strictEqual(syncChecks[1].changed, true);
        assert.strictEqual(syncChecks[1].generatedAt, '2026-12-07T09:30:12.000Z');

        // Stale epoch discard
        let resolveStale;
        let staleSyncCount = 0;
        const staleCtrl = createAutoRefreshController({
          canPoll: () => true,
          getEpoch: () => currentEpoch,
          setTimeoutFn: () => 1,
          clearTimeoutFn: () => {},
          fetchOverview: () =>
            new Promise((r) => {
              resolveStale = () => r({ dataSignature: 'sqlite:1:ccc' });
            }),
          onSignatureChanged: () => {
            changeCount += 100;
          },
          onSyncChecked: () => {
            staleSyncCount += 1;
          },
        });
        staleCtrl.setSignature('sqlite:1:bbb');
        const stalePromise = staleCtrl.checkNow({ reason: 'poll' });
        currentEpoch = 2;
        resolveStale();
        const staleOut = await stalePromise;
        assert.strictEqual(staleOut.skipped, true);
        assert.strictEqual(staleOut.reason, 'stale-epoch');
        assert.strictEqual(changeCount, 1);
        assert.strictEqual(staleSyncCount, 0, 'Stale-epoch discard must not invoke onSyncChecked');

        // Quiet error backoff & recovery
        shouldFail = true;
        const errRes = await ctrl.checkNow({ reason: 'poll' });
        assert.strictEqual(errRes.error, true);
        assert.strictEqual(ctrl.getState().consecutiveErrors, 1);
        assert.strictEqual(syncChecks.length, 2, 'Network error must not invoke onSyncChecked');
        shouldFail = false;
        currentSig = 'sqlite:1:ddd';
        const okRes = await ctrl.checkNow({ reason: 'poll' });
        assert.strictEqual(okRes.changed, true);
        assert.strictEqual(ctrl.getState().consecutiveErrors, 0);
        assert.strictEqual(syncChecks.length, 3);
        assert.strictEqual(syncChecks[2].changed, true);
        assert.strictEqual(syncChecks[2].generatedAt, '2026-12-07T09:30:14.000Z');

        // Subsequent unchanged-signature poll must still deliver updated generatedAt via onSyncChecked
        const unchangedRes = await ctrl.checkNow({ reason: 'poll' });
        assert.strictEqual(unchangedRes.changed, false);
        assert.strictEqual(changeCount, 2);
        assert.strictEqual(syncChecks.length, 4);
        assert.strictEqual(syncChecks[3].changed, false);
        assert.strictEqual(syncChecks[3].generatedAt, '2026-12-07T09:30:15.000Z');

        ctrl.stop();
        assert.strictEqual(winListeners.get('focus').size, 0);
        assert.strictEqual(docListeners.get('visibilitychange').size, 0);

        // Header simplification & workspace fixed layout assertions
        const headerSrc = fs.readFileSync(
          path.join(ROOT_DIR, 'viewer-src', 'components', 'TopHeader.jsx'),
          'utf-8'
        );
        const viewerAppSrc = fs.readFileSync(
          path.join(ROOT_DIR, 'viewer-src', 'App.jsx'),
          'utf-8'
        );
        const cssSrc = fs.readFileSync(path.join(ROOT_DIR, 'viewer-src', 'styles.css'), 'utf-8');
        assert.ok(!headerSrc.includes('id="cloudSyncBtn"'), 'Duplicate cloud button must be removed from header');
        assert.ok(!headerSrc.includes('id="compactBtn"'), 'Duplicate compact button must be removed from header');
        assert.ok(!headerSrc.includes('id="themeToggleBtn"'), 'Duplicate theme button must be removed from header');
        assert.ok(!headerSrc.includes('class="meta-ver"'), 'Version badge next to title must be removed');
        assert.ok(!headerSrc.includes('class="meta-storage'), 'Storage mode badge next to title must be removed');
        assert.ok(!headerSrc.includes('class="mode-badge'), 'Read-only mode badge next to title must be removed');
        assert.ok(!headerSrc.includes('id="headerSyncTime"'), 'Last sync clock must be removed from header actions');
        assert.ok(headerSrc.includes('id="metaAutoRefreshRow"'), 'Meta auto-refresh row must be present in More popover');
        assert.ok(
          headerSrc.includes('metaAutoRefreshText') &&
            headerSrc.includes('${syncTimeText} (${autoRefreshIntervalText})'),
          'Meta auto-refresh row must display sync time with polling interval'
        );
        const settingsPanelSrc = headerSrc.slice(headerSrc.indexOf('{moreOpen && settingsOpen'), headerSrc.indexOf('{moreOpen && !settingsOpen'));
        const moreMenuSrc = headerSrc.slice(headerSrc.indexOf('{moreOpen && !settingsOpen'));
        assert.ok(settingsPanelSrc.includes('{refreshSwitch}'), 'Auto-refresh toggle must be in ACM settings');
        assert.ok(!moreMenuSrc.includes('{refreshSwitch}'), 'More menu must not duplicate the auto-refresh toggle');
        assert.match(settingsPanelSrc, /class="menu-divider"[^>]*\/>\s*<button[^>]*onOpenArchiveSettings\}>\s*<span>/, 'Session storage settings must follow a divider and have no icon');
        assert.strictEqual(UI_COPY.ko.viewerSettings, 'ACM 설정');
        assert.strictEqual(UI_COPY.en.viewerSettings, 'ACM settings');
        assert.ok(headerSrc.includes('id="viewerSettingsBtn"') && headerSrc.includes('class="more-popover viewer-settings"'));
        assert.ok(headerSrc.includes('id="refreshBtn"'), 'Refresh button id must be present');
        assert.ok(headerSrc.includes('id="autoRefreshToggleBtn"'), 'Auto-refresh toggle must be present');
        assert.ok(headerSrc.includes('role="switch"'), 'Auto-refresh toggle must use switch role');
        assert.ok(!headerSrc.includes('role="menuitemcheckbox"'), 'Standalone menuitemcheckbox auto-refresh button must be removed');
        assert.ok(
          viewerAppSrc.includes('overview.viewer.autoRefreshIntervalSec'),
          'App must derive auto-refresh interval from overview.viewer.autoRefreshIntervalSec'
        );
        assert.ok(
          viewerAppSrc.includes('onSyncChecked') &&
            viewerAppSrc.includes('setLastSyncedAt((nextOv && nextOv.generatedAt) || new Date().toISOString())'),
          'App must update lastSyncedAt via onSyncChecked when auto-refresh runs'
        );
        assert.ok(!cssSrc.includes('.header-sync-time'), 'Header sync time styles must be removed');
        assert.ok(
          cssSrc.includes('.menu-divider') &&
            cssSrc.includes('.menu-toggle-btn') &&
            cssSrc.includes('.toggle-track'),
          'Menu divider and toggle switch CSS classes must be defined'
        );
        assert.ok(
          cssSrc.includes('"brand ws actions"') &&
            cssSrc.includes('"nav nav nav"') &&
            cssSrc.includes('"pills pills pills"') &&
            !cssSrc.includes('"search search search"'),
          'B+ header must use 2 rows (project switcher / tabs+filter+search) plus a conditional pills row'
        );
        assert.ok(
          headerSrc.includes('buildWorkspaceSwitcherModel') &&
            headerSrc.includes('value={wsModel.value}') &&
            headerSrc.includes('copy.wsNotInstalled') &&
            !headerSrc.includes("' *'"),
          'Project switcher must resolve its value via the switcher model and label uninstalled projects explicitly'
        );
        assert.ok(
          headerSrc.includes('id="filterBtn"') &&
            headerSrc.includes('id="searchToggleBtn"') &&
            headerSrc.includes('<ActiveFilterPills'),
          'Header row 2 must provide funnel filter, search toggle, and active filter pills'
        );
        assert.ok(
          headerSrc.includes('onClick={searchOpen ? onCloseSearch : onOpenSearch}') &&
            !headerSrc.includes('search-close-btn') &&
            !cssSrc.includes('.header-area-nav.is-search-open .search-toggle-btn'),
          'Search toggle must stay in place and act as the close button so the filter button never shifts under it'
        );
        const openTabsRule = cssSrc.match(/\.header-area-nav\.is-search-open \.header-area-tabs \{([^}]*)\}/);
        assert.ok(
          openTabsRule && openTabsRule[1].includes('visibility: hidden') && !openTabsRule[1].includes('display: none'),
          'Tabs must stay in layout while search is open so the header keeps its real height'
        );
        const webviewHostSrc = fs.readFileSync(
          path.join(ROOT_DIR, 'extensions', 'vscode', 'src', 'webview-host.cjs'),
          'utf-8'
        );
        assert.ok(
          webviewHostSrc.includes('normalizeWorkspaceFolders(folders)'),
          'VS Code host context must send a realpath-normalized activeRootDir'
        );
        assert.ok(
          cssSrc.includes('.header-area-search') &&
            cssSrc.includes('clamp(330px, 38cqi, 510px)') &&
            cssSrc.includes('max-width: 510px'),
          'Wide header search input must scale 1.5x (330px..510px)'
        );
        assert.ok(!bundleMod.BUNDLE_JS.includes('headerSyncTime'), 'Bundle must not include removed headerSyncTime');
        assert.ok(bundleMod.BUNDLE_JS.includes('metaAutoRefreshRow'), 'Bundle missing metaAutoRefreshRow');
        assert.ok(bundleMod.BUNDLE_JS.includes('autoRefreshToggleBtn'), 'Bundle missing autoRefreshToggleBtn');
        assert.ok(bundleMod.BUNDLE_CSS.includes('menu-toggle-btn'), 'Bundle CSS missing menu-toggle-btn');
        assert.ok(bundleMod.BUNDLE_JS.includes('dataSignature'), 'Bundle missing dataSignature');
      } finally {
        try {
          fs.rmSync(sigSqliteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch (_) {}
        try {
          fs.rmSync(sigMdDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch (_) {}
      }
      console.log('[PASS] dataSignature, auto-refresh controller, and simplified header layout verified.');
    }

    // 17. Phase 4: Shadow mirror overview, external DB, global store, cross-project viewer scopes & CLI/HTTP E2E
    {
      const phase4Root = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-viewer-phase4-'));
      const phase4Home = path.join(phase4Root, 'acm-home');
      const projA = path.join(phase4Root, 'proj-alpha');
      const projB = path.join(phase4Root, 'proj-beta');
      const isoTmp = path.join(phase4Root, 'isolated-tmp');
      fs.mkdirSync(projA, { recursive: true });
      fs.mkdirSync(projB, { recursive: true });
      fs.mkdirSync(isoTmp, { recursive: true });

      const prevAcmHome = process.env.ACM_HOME;
      try {
        // 17-1. Temporary workspace without ACM_HOME or mirror.dir must never touch host ~/.acm/
        delete process.env.ACM_HOME;
        saveConfig(isoTmp, { storage: { provider: 'sqlite', markdownProjection: false }, language: 'en' });
        const isoStore = createMemoryStore(isoTmp, { lang: 'en', skipProjection: true });
        isoStore.close();
        const isoOv = getViewerOverview(isoTmp, { lang: 'en' });
        assert.strictEqual(isoOv.mirror.exists, false, 'os.tmpdir() without ACM_HOME must isolate mirror overview');
        assert.strictEqual(isoOv.globalStore.exists, false, 'os.tmpdir() without ACM_HOME must isolate globalStore overview');
        assert.strictEqual(
          listViewerItems(isoTmp, { tab: 'patterns', scope: 'global' }).total,
          0,
          'os.tmpdir() without ACM_HOME must not expose host global patterns'
        );

        // 17-2. Configure isolated ACM_HOME with External DB (ProjA), Mirror (ProjB), and GlobalStore
        process.env.ACM_HOME = phase4Home;
        const extDbInfo = resolveDefaultExternalDbPath(projA, null, process.env);
        saveConfig(projA, {
          storage: { provider: 'sqlite', dbPath: extDbInfo.dbPath, markdownProjection: false },
          mirror: { enabled: true, autoScrub: false, maxHistory: 3 },
          language: 'en',
        });
        const storeA = createMemoryStore(projA, { lang: 'en', skipProjection: true });
        let projPatA, projTaskA;
        try {
          projPatA = storeA.upsertPattern({
            category: 'Storage',
            title: 'Alpha Local Storage Pattern',
            summary: 'Keep local project pattern isolated',
            solution: 'Use scoped project store',
            tags: ['phase4-needle', 'alpha'],
          });
          projTaskA = storeA.upsertTask({
            title: 'Alpha Active Task',
            status: 'in_progress',
            purpose: 'Verify Phase 4 mirror and external DB overview',
          });
          syncToMirror(projA, storeA, { explicit: true, env: process.env });
        } finally {
          storeA.close();
        }

        saveConfig(projB, {
          storage: { provider: 'sqlite', markdownProjection: false },
          mirror: { enabled: true, autoScrub: false, maxHistory: 3 },
          language: 'en',
        });
        const storeB = createMemoryStore(projB, { lang: 'en', skipProjection: true });
        let mirrorPatB;
        let mirrorTaskB;
        try {
          mirrorPatB = storeB.upsertPattern({
            category: 'Resilience',
            title: 'Beta Mirror Pattern',
            summary: 'Cross-project phase4-needle pattern from beta mirror',
            solution: 'Retry idempotently across boundaries',
            tags: ['phase4-needle', 'beta', projTaskA.code],
          });
          mirrorTaskB = storeB.upsertTask({
            title: 'Beta Mirror Task',
            status: 'todo',
            purpose: 'Cross-project phase4-needle task lookup',
          });
          syncToMirror(projB, storeB, { explicit: true, env: process.env });
        } finally {
          storeB.close();
        }

        const gs = openGlobalStore({ env: process.env, lang: 'en' });
        let globalPat;
        let globalSecretPat;
        try {
          globalPat = gs.upsertPattern({
            category: 'Concurrency',
            title: 'Global Backoff Pattern',
            summary: 'Shared phase4-needle global backoff recipe',
            solution: 'Exponential backoff with jitter',
            tags: ['phase4-needle', 'global', projTaskA.code],
          });
          globalSecretPat = gs.upsertPattern({
            category: 'Security',
            title: 'Global Token Handling',
            summary: 'Never commit ghp_abcdefghijklmnopqrstuvwxyz123456',
            solution: 'Store tokens outside repo',
            tags: ['secret'],
          });
        } finally {
          gs.close();
        }

        // 17-3. Overview & dataSignature reflect external DB, mirror health, and globalStore counts
        const ovA = getViewerOverview(projA, { lang: 'en' });
        assert.strictEqual(ovA.storage.isExternalDb, true, 'Overview must report external DB');
        assert.ok(fs.existsSync(ovA.storage.dbPath), 'External DB path must exist');
        assert.strictEqual(ovA.mirror.enabled, true);
        assert.strictEqual(ovA.mirror.exists, true);
        assert.strictEqual(ovA.mirror.healthy, true);
        assert.strictEqual(ovA.mirror.projectId, resolveMirrorProjectId(projA).projectId);
        assert.strictEqual(ovA.globalStore.exists, true);
        assert.ok(ovA.globalStore.patterns.total >= 2);
        assert.strictEqual(ovA.counts.patterns.total, 1, 'Project pattern count must stay scoped to projA');

        const sigBefore = computeViewerDataSignature(projA);
        const gs2 = openGlobalStore({ env: process.env, lang: 'en' });
        try {
          gs2.upsertPattern({
            category: 'CLI',
            title: 'Signature Bump Global Pattern',
            summary: 'Trigger signature update',
            solution: 'Touch global memory.db',
          });
        } finally {
          gs2.close();
        }
        const sigAfter = computeViewerDataSignature(projA);
        assert.notStrictEqual(sigBefore, sigAfter, 'Adding global pattern must update dataSignature');

        // 17-4. Scoped listViewerItems, searchViewerItems, getViewerItemDetail & offline snapshot
        const listProj = listViewerItems(projA, { tab: 'patterns', scope: 'project' });
        assert.strictEqual(listProj.total, 1);
        assert.strictEqual(listProj.items[0].code, projPatA.code);
        assert.strictEqual(listProj.items[0].source, 'project');

        const listGlobal = listViewerItems(projA, { tab: 'patterns', scope: 'global' });
        assert.ok(listGlobal.items.some((p) => p.code === globalPat.code && p.source === 'global'));
        assert.ok(!listGlobal.items.some((p) => p.code === projPatA.code));

        const listAll = listViewerItems(projA, { tab: 'patterns', scope: 'all' });
        assert.ok(listAll.items.some((p) => p.code === projPatA.code && p.source === 'project'));
        assert.ok(listAll.items.some((p) => p.code === globalPat.code && p.source === 'global'));
        assert.ok(!listAll.items.some((p) => p.code === mirrorPatB.code));

        const listCross = listViewerItems(projA, { tab: 'patterns', scope: 'all_projects' });
        assert.ok(listCross.items.some((p) => p.code === projPatA.code && p.source === 'project'));
        assert.ok(listCross.items.some((p) => p.code === globalPat.code && p.source === 'global'));
        assert.ok(listCross.items.some((p) => p.code === mirrorPatB.code && p.source === 'mirror'));

        const searchProj = searchViewerItems(projA, { query: 'phase4-needle', scope: 'project' });
        assert.strictEqual(searchProj.items.length, 1);
        assert.strictEqual(searchProj.items[0].code, projPatA.code);

        const searchWithGlobal = searchViewerItems(projA, { query: 'phase4-needle', scope: 'all' });
        assert.ok(searchWithGlobal.items.some((i) => i.code === projPatA.code && i.source === 'project'));
        assert.ok(searchWithGlobal.items.some((i) => i.code === globalPat.code && i.source === 'global'));

        const searchCross = searchViewerItems(projA, { query: 'phase4-needle', scope: 'all_projects' });
        assert.ok(searchCross.items.some((i) => i.code === mirrorPatB.code && i.source === 'mirror'));
        assert.ok(searchCross.items.some((i) => i.code === mirrorTaskB.code && i.source === 'mirror'));

        const detailAuto = getViewerItemDetail(projA, { idOrCode: globalPat.code, scope: 'auto' });
        assert.ok(detailAuto && detailAuto.code === globalPat.code && detailAuto.source === 'global');

        assert.deepStrictEqual(detailAuto.relatedRecords, []);
        assert.deepStrictEqual(links(getViewerItemDetail(projA, { idOrCode: projTaskA.code })), []);
        const snapWithGlobal = buildViewerSnapshot(projA, { scrubSecrets: true });
        assert.ok(Array.isArray(snapWithGlobal.globalPatterns) && snapWithGlobal.globalPatterns.length >= 2);
        const scrubbedGlobal = snapWithGlobal.globalPatterns.find((p) => p.code === globalSecretPat.code);
        assert.ok(scrubbedGlobal && !scrubbedGlobal.summary.includes('ghp_abcdefghijklmnopqrstuvwxyz123456'));

        // 17-5. acm view CLI scope flags & output
        const viewCrossJson = spawnSync(
          process.execPath,
          [CLI_PATH, 'view', '--tab=patterns', '--all-projects', '--json'],
          {
            cwd: projA,
            encoding: 'utf-8',
            env: { ...process.env, ACM_HOME: phase4Home, ACM_SILENCE_LEGACY_HINT: '1' },
          }
        );
        assert.strictEqual(viewCrossJson.status, 0, viewCrossJson.stderr || viewCrossJson.stdout);
        const parsedViewJson = JSON.parse(viewCrossJson.stdout);
        assert.strictEqual(parsedViewJson.overview.storage.isExternalDb, true);
        assert.strictEqual(parsedViewJson.overview.mirror.exists, true);
        assert.ok(parsedViewJson.items.some((i) => i.code === globalPat.code && i.source === 'global'));
        assert.ok(parsedViewJson.items.some((i) => i.code === mirrorPatB.code && i.source === 'mirror'));

        const viewCrossText = spawnSync(
          process.execPath,
          [CLI_PATH, 'view', '--search=phase4-needle', '--all-projects', '--no-color'],
          {
            cwd: projA,
            encoding: 'utf-8',
            env: { ...process.env, ACM_HOME: phase4Home, ACM_SILENCE_LEGACY_HINT: '1' },
          }
        );
        assert.strictEqual(viewCrossText.status, 0, viewCrossText.stderr || viewCrossText.stdout);
        assert.ok(viewCrossText.stdout.includes('Mirror: ok'));
        assert.ok(viewCrossText.stdout.includes('[global]'));
        assert.ok(viewCrossText.stdout.includes('[mirror:proj-beta]'));

        // 17-6. acm ui HTTP API scope & overview endpoints
        const srv = await startViewerServer(projA, { port: 0, lang: 'en' });
        try {
          const httpOv = await requestHttp(`${srv.url}/api/overview`);
          assert.strictEqual(httpOv.status, 200);
          assert.strictEqual(httpOv.json.storage.isExternalDb, true);
          assert.strictEqual(httpOv.json.mirror.exists, true);
          assert.strictEqual(httpOv.json.globalStore.exists, true);

          const httpCrossItems = await requestHttp(`${srv.url}/api/items?tab=patterns&scope=all_projects`);
          assert.strictEqual(httpCrossItems.status, 200);
          assert.strictEqual(httpCrossItems.json.scope, 'all_projects');
          assert.ok(httpCrossItems.json.items.some((i) => i.code === globalPat.code && i.source === 'global'));
          assert.ok(httpCrossItems.json.items.some((i) => i.code === mirrorPatB.code && i.source === 'mirror'));

          const httpCrossSearch = await requestHttp(
            `${srv.url}/api/search?q=phase4-needle&scope=all_projects`
          );
          assert.strictEqual(httpCrossSearch.status, 200);
          assert.ok(httpCrossSearch.json.items.some((i) => i.code === mirrorTaskB.code && i.source === 'mirror'));
        } finally {
          await srv.close();
        }

        // 17-7. Phase 4 UI source & bundle symbol assertions + UI_COPY symmetry
        assert.deepStrictEqual(Object.keys(UI_COPY.en).sort(), Object.keys(UI_COPY.ko).sort());
        const recordListSrc = fs.readFileSync(
          path.join(ROOT_DIR, 'viewer-src', 'components', 'RecordList.jsx'),
          'utf-8'
        );
        const topHeaderP4Src = fs.readFileSync(
          path.join(ROOT_DIR, 'viewer-src', 'components', 'TopHeader.jsx'),
          'utf-8'
        );
        const detailPaneP4Src = fs.readFileSync(
          path.join(ROOT_DIR, 'viewer-src', 'components', 'DetailPane.jsx'),
          'utf-8'
        );
        assert.ok(
          topHeaderP4Src.includes('id="metaMirrorRow"') && topHeaderP4Src.includes('id="metaGlobalRow"'),
          'TopHeader popover must include mirror and global pattern rows'
        );
        const { buildFilterOptions } = loadEsmViewerModule('viewer-src/utils.js').exports;
        const filterOpts = buildFilterOptions(UI_COPY.en, 'mcp-app');
        assert.deepStrictEqual(JSON.parse(JSON.stringify(filterOpts.patternScope.map((o) => o.id))), ['project', 'all', 'global', 'all_projects']);
        assert.deepStrictEqual(JSON.parse(JSON.stringify(filterOpts.searchScope.map((o) => o.id))), ['project', 'all', 'all_projects']);
        assert.ok(
          !buildFilterOptions(UI_COPY.en, 'snapshot').searchScope.some((o) => o.id === 'all_projects'),
          'Snapshot mode must not offer all_projects scope'
        );
        assert.ok(recordListSrc.includes('source-pill'), 'RecordList must keep source badges');
        assert.ok(
          !recordListSrc.includes('list-filter-bar') && !recordListSrc.includes('SortSelect'),
          'RecordList must not render the legacy filter chip / sort bars (moved to header filter popover)'
        );
        assert.ok(
          detailPaneP4Src.includes('isExternalSource') &&
            detailPaneP4Src.includes('sourceExternalReadOnlyHint'),
          'DetailPane must guard global/mirror records as read-only'
        );
        const p4Bundle = require('../scripts/acm/viewer/ui-bundle.cjs');
        assert.ok(p4Bundle.BUNDLE_JS.includes('metaMirrorRow'), 'Bundle missing metaMirrorRow');
        assert.ok(p4Bundle.BUNDLE_JS.includes('metaGlobalRow'), 'Bundle missing metaGlobalRow');
        assert.ok(p4Bundle.BUNDLE_JS.includes('all_projects'), 'Bundle missing all_projects scope');
        assert.ok(p4Bundle.BUNDLE_CSS.includes('source-pill'), 'Bundle CSS missing source-pill');
      } finally {
        if (prevAcmHome === undefined) {
          delete process.env.ACM_HOME;
        } else {
          process.env.ACM_HOME = prevAcmHome;
        }
        try {
          fs.rmSync(phase4Root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch (_) {}
      }
      console.log('[PASS] Phase 4 viewer mirror overview, external DB, global/cross-project scopes, and CLI/HTTP E2E verified.');
    }

    // 18. Phase 5: Parent-subtask tree grouping, groupName, detail, upsert/delete, utils & bundle checks
    {
      const p5Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-viewer-p5-'));
      try {
        saveConfig(p5Dir, {
          version: 1,
          storage: { provider: 'sqlite', dbPath: '.agents/acm/local/memory.db', markdownProjection: false },
          language: 'ko',
        });
        const p5Parent = upsertViewerTask(
          p5Dir,
          { title: '대규모 리팩토링', status: 'in_progress', groupName: 'Core' },
          { lang: 'ko' }
        ).task;
        const p5Sub1 = upsertViewerTask(
          p5Dir,
          {
            title: 'Phase 1 완료분',
            status: 'ready',
            purpose: 'P1 목적',
            results: ['R1'],
            targets: ['a.js'],
            parentUid: p5Parent.uid,
            groupName: 'Core',
          },
          { lang: 'ko' }
        ).task;
        const p5Sub2 = upsertViewerTask(
          p5Dir,
          {
            title: 'Phase 2 진행분',
            status: 'in_progress',
            parentUid: p5Parent.uid,
            groupName: 'Core',
          },
          { lang: 'ko' }
        ).task;

        const groupOverview = getViewerOverview(p5Dir, { lang: 'ko' });
        assert.deepStrictEqual(groupOverview.taskGroups, [{ name: 'Core', count: 3 }]);
        const limited = listViewerItems(p5Dir, { groupName: ' core ', status: 'in_progress', limit: 1 });
        assert.strictEqual(limited.total, 2);
        assert.strictEqual(limited.items.length, 1);
        assert.strictEqual(listViewerItems(p5Dir, { groupName: 'Cor' }).total, 0);

        // Complete sub1 so it is 'done' while group remains active
        completeViewerTask(
          p5Dir,
          { idOrCode: p5Sub1.code, confirm: true, commitSha: 'aaa1111', reason: 'Group context fixture' },
          { lang: 'ko' }
        );

        // active filter preserves completed subtask as isGroupContext=true
        const activeList = listViewerItems(p5Dir, { tab: 'tasks', status: 'active', lang: 'ko' });
        const listedParent = activeList.items.find((i) => i.uid === p5Parent.uid);
        const listedSub1 = activeList.items.find((i) => i.uid === p5Sub1.code || i.uid === p5Sub1.uid);
        assert.ok(listedParent && listedParent.subtaskSummary);
        assert.strictEqual(listedParent.subtaskSummary.total, 2);
        assert.strictEqual(listedParent.subtaskSummary.done, 1);
        assert.strictEqual(listedParent.subtaskSummary.allDone, false);
        assert.ok(listedSub1 && listedSub1.isGroupContext === true);

        // getViewerItemDetail includes subtasks & parentTask
        const parentDetail = getViewerItemDetail(p5Dir, { kind: 'task', idOrCode: p5Parent.code, lang: 'ko' });
        assert.strictEqual(parentDetail.subtasks.length, 2);
        const sub2Detail = getViewerItemDetail(p5Dir, { kind: 'task', idOrCode: p5Sub2.code, lang: 'ko' });
        assert.ok(sub2Detail.parentTask && sub2Detail.parentTask.code === p5Parent.code);

        // 자기 참조와 반복 언급은 제거하고 두 작업이 서로 참조하는 방향은 보존한다.
        for (const [from, to] of [[p5Parent, p5Sub2], [p5Sub2, p5Parent]]) {
          upsertViewerTask(p5Dir, {
            idOrCode: from.code,
            purpose: [from.code, to.code, to.code].join(' '),
          }, { lang: 'ko' });
        }
        const mutual = getViewerItemDetail(p5Dir, { idOrCode: p5Parent.code });
        assert.deepStrictEqual(links(mutual), [p5Sub2.code]);
        assert.deepStrictEqual(mutual.relatedRecords[0].relations.slice().sort(), ['referenced_by', 'references']);
        assert.strictEqual(mutual.subtasks.length, 2);
        const { taskRelations, filterTaskGroup } = loadEsmViewerModule('viewer-src/utils.js').exports;
        const split = taskRelations(mutual.relatedRecords);
        assert.strictEqual(split.references.get(split.backlinks[0].code), split.backlinks[0]);
        assert.ok(split.knowledge.every((row) => row.kind !== 'task'));
        const incomingOnly = taskRelations(detail.relatedRecords);
        assert.deepStrictEqual(Array.from(incomingOnly.knowledge, (row) => row.kind).sort(), ['adr', 'pattern']);
        assert.strictEqual(incomingOnly.backlinks[0].code, doneTask.code);
        assert.ok(!incomingOnly.references.has(doneTask.code));
        const members = [
          { kind: 'task', groupName: 'Core' },
          { kind: 'task', groupName: ' core ', parentUid: p5Parent.uid },
          { kind: 'task', groupName: 'Core API' },
          { kind: 'task' },
        ];
        assert.deepStrictEqual(filterTaskGroup(members, 'CORE'), members.slice(0, 2));
        assert.strictEqual(filterTaskGroup(members, ''), members);
        assert.strictEqual(filterTaskGroup(members, '없는 그룹').length, 0);

        // Active subtask blocks parent deletion
        upsertViewerTask(p5Dir, { idOrCode: p5Parent.code, status: 'paused' }, { lang: 'ko' });
        assert.throws(
          () => deleteViewerTask(p5Dir, { idOrCode: p5Parent.code, confirm: true }, { lang: 'ko' }),
          /서브태스크/i
        );
        // Pause sub2 and delete parent -> detaches sub2
        upsertViewerTask(p5Dir, { idOrCode: p5Sub2.code, status: 'paused' }, { lang: 'ko' });
        const delRes = deleteViewerTask(p5Dir, { idOrCode: p5Parent.code, confirm: true }, { lang: 'ko' });
        assert.ok(delRes.detachedSubtaskCodes.includes(p5Sub2.code));
        const sub2After = getViewerItemDetail(p5Dir, { kind: 'task', idOrCode: p5Sub2.code, lang: 'ko' });
        assert.strictEqual(sub2After.parentUid, null);

        // viewer-src/utils.js buildTaskDisplayGroups, flattenVisibleTaskUids & buildTaskRunPrompt
        const {
          buildTaskDisplayGroups,
          flattenVisibleTaskUids,
          buildTaskRunPrompt: buildPromptP5,
        } = loadEsmViewerModule('viewer-src/utils.js').exports;

        const mockItems = [
          { uid: 'p1', code: 'TSK-P00001', title: 'Parent', status: 'todo', createdAt: '2026-01-01T00:00:00Z' },
          { uid: 'c2', code: 'TSK-C00002', title: 'Phase 2', status: 'in_progress', parentUid: 'p1', parentCode: 'TSK-P00001', parentTitle: 'Parent', createdAt: '2026-01-01T00:02:00Z' },
          { uid: 'c1', code: 'TSK-C00001', title: 'Phase 1', status: 'done', parentUid: 'p1', parentCode: 'TSK-P00001', parentTitle: 'Parent', createdAt: '2026-01-01T00:01:00Z' },
          { uid: 'g1', code: 'TSK-G00001', title: 'Grp Item 1', status: 'todo', groupName: 'UI', createdAt: '2026-01-01T00:03:00Z' },
          { uid: 'g2', code: 'TSK-G00002', title: 'Grp Item 2', status: 'todo', groupName: 'UI', createdAt: '2026-01-01T00:04:00Z' },
          { uid: 'd1', code: 'TSK-D00001', title: 'Done Parent', status: 'done', createdAt: '2026-01-01T00:00:00Z' },
          { uid: 'd2', code: 'TSK-D00002', title: 'Done Child', status: 'done', parentUid: 'd1', createdAt: '2026-01-01T00:01:00Z' },
        ];
        const grouped = buildTaskDisplayGroups(mockItems, { viewMode: 'grouped', statusFilter: 'all', copy: UI_COPY.ko });
        // p1 group moves into in_progress bucket because c2 is in_progress
        const inProgBucket = grouped.find((g) => g.status === 'in_progress');
        assert.ok(inProgBucket && inProgBucket.entries.some((e) => e.type === 'parent' && e.key === 'p1'));
        const p1Entry = inProgBucket.entries.find((e) => e.key === 'p1');
        assert.strictEqual(
          p1Entry.children.map((c) => c.uid).join(','),
          'c2,c1',
          'Subtasks must sort by createdAt DESC'
        );
        assert.strictEqual(p1Entry.summary.done, 1);

        // groupName virtual group in todo bucket
        const todoBucket = grouped.find((g) => g.status === 'todo');
        const uiGroupEntry = todoBucket && todoBucket.entries.find((e) => e.type === 'group' && e.groupName === 'UI');
        assert.ok(uiGroupEntry);
        assert.strictEqual(
          uiGroupEntry.children.map((c) => c.uid).join(','),
          'g2,g1',
          'Virtual group members must sort by createdAt DESC'
        );

        // Done parent group is collapsed by default unless child selected
        const visibleDefault = flattenVisibleTaskUids(grouped, {}, null);
        assert.ok(visibleDefault.includes('d1') && !visibleDefault.includes('d2'));
        const visibleSelected = flattenVisibleTaskUids(grouped, {}, 'd2');
        assert.ok(visibleSelected.includes('d2'));

        // Flat mode separates by individual status
        const flatGroups = buildTaskDisplayGroups(mockItems, { viewMode: 'flat', statusFilter: 'all', copy: UI_COPY.ko });
        assert.ok(flatGroups.every((g) => g.entries.every((e) => e.type === 'task')));

        // B+ 헤더: 프로젝트 선택상자 경로 비교·표시 모델, 조건 알약, 필터 섹션
        const {
          normalizeWorkspacePathKey,
          isSameWorkspacePath,
          buildWorkspaceSwitcherModel,
          getActiveFilterPills,
          getFilterSections,
        } = loadEsmViewerModule('viewer-src/utils.js').exports;
        // vm으로 불러온 모듈의 배열은 realm이 달라 직렬화해 비교한다.
        const eqPlain = (actual, expected, msg) =>
          assert.deepStrictEqual(JSON.parse(JSON.stringify(actual)), expected, msg);
        assert.strictEqual(normalizeWorkspacePathKey('d:\\Work Folder\\acm\\'), 'd:/work folder/acm');
        assert.ok(isSameWorkspacePath('d:\\Work Folder\\acm', 'D:\\Work Folder\\acm'), 'Drive letter case must be ignored');
        assert.ok(isSameWorkspacePath('D:/Work Folder/acm/', 'd:\\Work Folder\\acm'), 'Separators/trailing slash must be ignored');
        assert.ok(!isSameWorkspacePath('/home/u/Proj', '/home/u/proj'), 'POSIX paths stay case-sensitive');
        assert.ok(!isSameWorkspacePath('', 'D:\\a'));

        const wsFixture = [
          { path: 'D:\\Work\\alpha', name: 'alpha', label: 'alpha', initialized: true, active: false, source: 'ide' },
          { path: 'D:\\Work\\beta', name: 'beta', label: 'beta', initialized: false, active: false, source: 'recent' },
        ];
        const lowerModel = buildWorkspaceSwitcherModel(wsFixture, 'd:\\Work\\alpha');
        assert.strictEqual(lowerModel.mode, 'select');
        assert.strictEqual(lowerModel.value, 'D:\\Work\\alpha', 'Select value must resolve to the matching option path (no blank select)');
        eqPlain(lowerModel.groups.map((g) => g.id), ['ide', 'recent']);
        const missingModel = buildWorkspaceSwitcherModel(wsFixture, 'E:\\Other\\gamma');
        assert.strictEqual(missingModel.value, 'E:\\Other\\gamma', 'Unmatched active path must be added as a fallback option');
        assert.strictEqual(missingModel.options.length, 3);
        assert.strictEqual(buildWorkspaceSwitcherModel([wsFixture[0]], 'D:\\Work\\alpha').mode, 'text');
        assert.strictEqual(buildWorkspaceSwitcherModel([], '').mode, 'none');
        const flatModel = buildWorkspaceSwitcherModel(
          wsFixture.map((w) => ({ ...w, source: 'recent' })),
          'D:\\Work\\beta'
        );
        eqPlain(flatModel.groups.map((g) => g.id), ['all'], 'Single source must not use optgroups');
        assert.strictEqual(flatModel.activeEntry.initialized, false);

        const pillCopy = UI_COPY.ko;
        const pillsOf = (state) =>
          getActiveFilterPills({ copy: pillCopy, ...state }).map((p) => [p.id, p.value]);
        eqPlain(
          pillsOf({ tab: 'tasks', query: '', statusFilter: 'all', patternScope: 'project', searchScope: 'project' }),
          [],
          'Default conditions must not produce pills'
        );
        eqPlain(
          pillsOf({ tab: 'tasks', query: '', statusFilter: 'ready', patternScope: 'all', searchScope: 'all' }),
          [['status', pillCopy.filterReady]],
          'Only conditions relevant to the current tab must produce pills'
        );
        eqPlain(
          pillsOf({ tab: 'patterns', query: 'viewer', statusFilter: 'ready', patternScope: 'global', searchScope: 'all_projects' }),
          [
            ['searchScope', pillCopy.scopeAllProjects],
            ['query', 'viewer'],
          ],
          'With a query, only search scope and query pills apply'
        );
        eqPlain(getFilterSections('tasks', ''), ['status', 'sort', 'viewMode']);
        eqPlain(getFilterSections('patterns', ''), ['patternScope', 'sort']);
        eqPlain(getFilterSections('adrs', ''), []);
        eqPlain(getFilterSections('tasks', 'x'), ['searchScope']);
        eqPlain(getFilterSections('archive', 'x'), []);

        // Card list sort key (updated / created)
        const { sortRecordsByTime, normalizeRecordSortKey, getRecordTimeValue, formatCardDateTime } =
          loadEsmViewerModule('viewer-src/utils.js').exports;

        // Card datetime label (local time, compact within current year)
        const cardNow = new Date(2026, 11, 14, 12, 0);
        const sameYear = formatCardDateTime(new Date(2026, 2, 7, 9, 5).toISOString(), cardNow);
        assert.strictEqual(sameYear.short, '03-07 09:05');
        assert.strictEqual(sameYear.full, '2026-03-07 09:05');
        const pastYear = formatCardDateTime(new Date(2025, 10, 30, 23, 59).toISOString(), cardNow);
        assert.strictEqual(pastYear.short, '2025-11-30');
        assert.strictEqual(pastYear.full, '2025-11-30 23:59');
        assert.strictEqual(formatCardDateTime('', cardNow).short, '');
        assert.strictEqual(formatCardDateTime('not-a-date', cardNow).short, '');
        const doneTimeItem = { kind: 'task', status: 'done', createdAt: 'C', updatedAt: 'U', completedAt: 'D' };
        assert.strictEqual(getRecordTimeValue(doneTimeItem, 'updated'), 'D');
        assert.strictEqual(getRecordTimeValue(doneTimeItem, 'created'), 'C');
        assert.strictEqual(getRecordTimeValue({ kind: 'pattern', createdAt: 'C' }, 'updated'), 'C');
        assert.strictEqual(normalizeRecordSortKey('created'), 'created');
        assert.strictEqual(normalizeRecordSortKey('bogus'), 'updated');
        assert.strictEqual(normalizeRecordSortKey(null), 'updated');
        const sortItems = [
          { uid: 's1', code: 'TSK-S00001', kind: 'task', status: 'todo', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-05T00:00:00Z' },
          { uid: 's2', code: 'TSK-S00002', kind: 'task', status: 'todo', createdAt: '2026-01-03T00:00:00Z', updatedAt: '2026-01-03T00:00:00Z' },
          { uid: 's3', code: 'TSK-S00003', kind: 'task', status: 'todo', createdAt: '2026-01-02T00:00:00Z' },
          { uid: 's4', code: 'TSK-S00004', kind: 'task', status: 'done', createdAt: '2026-01-04T00:00:00Z', completedAt: '2026-01-06T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
        ];
        assert.strictEqual(sortRecordsByTime(sortItems, 'updated').map((x) => x.uid).join(','), 's4,s1,s2,s3', 'updated sort must use updatedAt (completedAt first for done) DESC');
        assert.strictEqual(sortRecordsByTime(sortItems, 'created').map((x) => x.uid).join(','), 's4,s2,s3,s1', 'created sort must use createdAt DESC');
        assert.strictEqual(sortItems[0].uid, 's1', 'sortRecordsByTime must not mutate the input array');

        // Subtasks follow the selected sort key while #N index keeps creation order
        const sortTreeItems = [
          { uid: 'tp', code: 'TSK-TP0001', kind: 'task', status: 'todo', createdAt: '2026-01-01T00:00:00Z' },
          { uid: 'ta', code: 'TSK-TA0001', kind: 'task', status: 'todo', parentUid: 'tp', createdAt: '2026-01-01T00:01:00Z', updatedAt: '2026-01-09T00:00:00Z' },
          { uid: 'tb', code: 'TSK-TB0001', kind: 'task', status: 'todo', parentUid: 'tp', createdAt: '2026-01-01T00:02:00Z', updatedAt: '2026-01-01T00:02:00Z' },
        ];
        const byUpdated = buildTaskDisplayGroups(sortTreeItems, { viewMode: 'grouped', statusFilter: 'all', copy: UI_COPY.ko, sortKey: 'updated' });
        const tpUpdated = byUpdated.find((g) => g.status === 'todo').entries.find((e) => e.key === 'tp');
        assert.strictEqual(tpUpdated.children.map((c) => c.uid).join(','), 'ta,tb', 'Subtasks must follow updated sort key');
        assert.strictEqual(tpUpdated.childIndex.ta, 1, 'Subtask #N must keep creation order');
        assert.strictEqual(tpUpdated.childIndex.tb, 2, 'Subtask #N must keep creation order');
        const byCreated = buildTaskDisplayGroups(sortTreeItems, { viewMode: 'grouped', statusFilter: 'all', copy: UI_COPY.ko, sortKey: 'created' });
        const tpCreated = byCreated.find((g) => g.status === 'todo').entries.find((e) => e.key === 'tp');
        assert.strictEqual(tpCreated.children.map((c) => c.uid).join(','), 'tb,ta', 'Subtasks must follow created sort key');

        const runPromptText = buildPromptP5(mockItems[1], 'ko');
        assert.ok(runPromptText.includes('TSK-P00001'), 'Subtask run prompt must include parent context');

        // Bundle & UI_COPY parity checks (reloaded fresh after build:viewer)
        const bundlePathP5 = require.resolve('../scripts/acm/viewer/ui-bundle.cjs');
        delete require.cache[bundlePathP5];
        const p5Bundle = require(bundlePathP5);
        assert.ok(p5Bundle.BUNDLE_JS.includes('filter-popover'), 'Bundle JS missing filter-popover');
        assert.ok(p5Bundle.BUNDLE_JS.includes('filter-pop-option'), 'Bundle JS missing filter popover options');
        assert.ok(p5Bundle.BUNDLE_JS.includes('acm-viewer-sort-key'), 'Bundle JS missing sort key preference');
        assert.ok(p5Bundle.BUNDLE_CSS.includes('filter-popover'), 'Bundle CSS missing filter-popover');
        assert.ok(p5Bundle.BUNDLE_CSS.includes('active-filter-pills'), 'Bundle CSS missing active-filter-pills');
        assert.ok(p5Bundle.BUNDLE_JS.includes('record-time'), 'Bundle JS missing card record-time');
        assert.ok(p5Bundle.BUNDLE_CSS.includes('record-meta-row'), 'Bundle CSS missing record-meta-row');
        assert.ok(p5Bundle.BUNDLE_JS.includes('all-subtasks-done-card'), 'Bundle JS missing all-subtasks-done-card');
        assert.ok(p5Bundle.BUNDLE_CSS.includes('subtask-branch'), 'Bundle CSS missing subtask-branch');
        assert.ok(p5Bundle.BUNDLE_CSS.includes('parent-breadcrumb'), 'Bundle CSS missing parent-breadcrumb');
      } finally {
        try {
          fs.rmSync(p5Dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch (_) {}
      }
      console.log('[PASS] Phase 5 parent-subtask viewer tree, detail, delete guard, utils, and bundle verified.');
    }

    // Phase 6. Ready task commit preview/execute via viewer HTTP API
    {
      const { previewViewerTaskCommit, commitViewerTask } = require('../scripts/acm/viewer/read-model.cjs');
      const gDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-viewer-commit-'));
      const ngDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-viewer-commit-nongit-'));
      const git = (args) => spawnSync('git', args, { cwd: gDir, encoding: 'utf-8' });
      const post = (srv, route, body, token) =>
        requestHttp(`${srv.url}${route}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-ACM-Token': token === undefined ? srv.sessionToken : token },
          body,
        });
      try {
        git(['init']);
        git(['config', 'user.email', 'acm-test@example.com']);
        git(['config', 'user.name', 'ACM Test']);
        git(['config', 'commit.gpgsign', 'false']);
        fs.writeFileSync(path.join(gDir, '.gitignore'), '.agents/\n');
        saveConfig(gDir, { storage: { provider: 'sqlite', markdownProjection: false }, language: 'en' });
        fs.writeFileSync(path.join(gDir, 'seed.txt'), 'seed\n');
        git(['add', '-A']);
        git(['commit', '-m', 'init']);

        const gs = createMemoryStore(gDir, { lang: 'en', skipProjection: true });
        let readyA;
        let readyB;
        let readyC;
        let todoT;
        try {
          readyA = gs.upsertTask({ title: 'Ready commit task A', status: 'ready', purpose: 'p', results: ['r'], targets: ['a.txt'] });
          readyB = gs.upsertTask({ title: 'Ready commit task B', status: 'ready', purpose: 'p', results: ['r'], targets: ['b.txt'] });
          readyC = gs.upsertTask({ title: 'Ready commit task C', status: 'ready', purpose: 'p', results: ['r'], targets: ['d.txt'] });
          todoT = gs.upsertTask({ title: 'Todo commit task', status: 'todo' });
        } finally {
          gs.close();
        }
        fs.writeFileSync(path.join(gDir, 'a.txt'), 'a\n');
        fs.writeFileSync(path.join(gDir, 'b.txt'), 'b\n');
        fs.writeFileSync(path.join(gDir, 'c.txt'), 'c\n');

        const srv = await startViewerServer(gDir, { port: 0, lang: 'en' });
        try {
          const pv = await post(srv, '/api/tasks/commit-preview', { mode: 'single', idOrCode: readyA.code });
          assert.strictEqual(pv.status, 200);
          assert.strictEqual(pv.json.canCommit, true);
          assert.ok(pv.json.files.some((f) => f.file === 'a.txt'));
          assert.ok(pv.json.message.header.includes(readyA.code));

          const noConfirm = await post(srv, '/api/tasks/commit', { mode: 'single', idOrCode: readyA.code });
          assert.strictEqual(noConfirm.status, 400);
          const badToken = await post(srv, '/api/tasks/commit', { mode: 'single', idOrCode: readyA.code, confirm: true }, 'wrong');
          assert.strictEqual(badToken.status, 403);
          const notReady = await post(srv, '/api/tasks/commit', { mode: 'single', idOrCode: todoT.code, confirm: true });
          assert.strictEqual(notReady.status, 400);

          const okSingle = await post(srv, '/api/tasks/commit', {
            mode: 'single',
            idOrCode: readyA.code,
            confirm: true,
            customMessage: 'feat: custom commit A\n\ncustom body',
          });
          assert.strictEqual(okSingle.status, 200, okSingle.text);
          assert.strictEqual(okSingle.json.ok, true);
          assert.strictEqual(okSingle.json.committed.length, 1);
          assert.ok(okSingle.json.committed[0].sha);
          assert.ok(okSingle.json.preservedFiles.includes('c.txt'));
          assert.ok(git(['log', '-1', '--pretty=%B']).stdout.startsWith('feat: custom commit A'));
          const headFullSha = git(['rev-parse', 'HEAD']).stdout.trim();
          assert.strictEqual(okSingle.json.committed[0].sha, headFullSha.slice(0, 7), 'Commit result keeps short SHA');
          const afterA = createMemoryStore(gDir, { lang: 'en', skipProjection: true });
          try {
            assert.strictEqual(afterA.getTask(readyA.code).status, 'done');
            assert.strictEqual(afterA.getTask(readyA.code).commitSha, headFullSha, 'Task record stores full 40-char SHA');
          } finally {
            afterA.close();
          }

          fs.writeFileSync(path.join(gDir, 'd.txt'), 'd\n');
          const emptyMsg = await post(srv, '/api/tasks/commit', {
            mode: 'single',
            idOrCode: readyC.code,
            confirm: true,
            customMessage: '   ',
          });
          assert.strictEqual(emptyMsg.status, 400);

          const allPv = await post(srv, '/api/tasks/commit-preview', { mode: 'all' });
          assert.strictEqual(allPv.status, 200);
          assert.strictEqual(allPv.json.readyGroups.length, 2);
          const allRes = await post(srv, '/api/tasks/commit', { mode: 'all', confirm: true });
          assert.strictEqual(allRes.status, 200, allRes.text);
          assert.strictEqual(allRes.json.committed.length, 2);
          const porcelain = git(['status', '--porcelain']).stdout;
          assert.ok(porcelain.includes('c.txt'));
          assert.ok(!porcelain.includes('b.txt'));
          assert.ok(!porcelain.includes('d.txt'));
          assert.ok(readyB.code);

          const emptyAll = await post(srv, '/api/tasks/commit-preview', { mode: 'all' });
          assert.strictEqual(emptyAll.json.canCommit, false);

          // 보류된 공유 파일: HTTP로 구간 확인 -> 승인 -> 커밋
          {
            const { report } = require('../scripts/acm/session-hook.cjs');
            fs.writeFileSync(path.join(gDir, 'shared.txt'), 'one\ntwo\n');
            git(['add', 'shared.txt']);
            git(['commit', '-m', 'shared']);
            const hs = createMemoryStore(gDir, { lang: 'en', skipProjection: true });
            let held;
            try {
              const fields = { status: 'in_progress', purpose: 'p', results: ['r'], targets: ['shared.txt'] };
              held = hs.upsertTask({ title: 'Held commit task', ...fields });
              hs.upsertTask({ title: 'Sharing task', ...fields });
            } finally {
              hs.close();
            }
            const shell = (command) =>
              assert.ok(
                report('claude-code', {
                  session_id: 'held', hook_event_name: 'PostToolUse', cwd: gDir, tool_name: 'Bash', tool_input: { command }, tool_response: {},
                }, gDir)
              );
            shell(`acm task update ${held.code} --status=in_progress`);
            fs.writeFileSync(path.join(gDir, 'shared.txt'), 'ONE\ntwo\n');
            shell('sed -i ...');
            const rs = createMemoryStore(gDir, { lang: 'en', skipProjection: true });
            try {
              rs.upsertTask({ code: held.code, status: 'ready' });
            } finally {
              rs.close();
            }
            const body = { mode: 'single', idOrCode: held.code };
            const heldPv = await post(srv, '/api/tasks/commit-preview', body);
            assert.strictEqual(heldPv.json.canCommit, false, heldPv.text);
            const [{ approval: approve, holds }] = heldPv.json.precheckBlocked;
            assert.deepStrictEqual(holds[0].lines, ['-one', '+ONE']);
            const approvedPv = await post(srv, '/api/tasks/commit-preview', { ...body, approve });
            assert.strictEqual(approvedPv.json.canCommit, true, approvedPv.text);
            assert.strictEqual((await post(srv, '/api/tasks/commit', { ...body, approve })).status, 400);
            const refused = await post(srv, '/api/tasks/commit', { ...body, confirm: true });
            assert.strictEqual(refused.status, 400);
            assert.strictEqual(refused.json.code, 'COMMIT_GIT_FAILED', 'The dialog reloads the preview on COMMIT_* errors');
            const approved = await post(srv, '/api/tasks/commit', { ...body, approve, confirm: true });
            assert.strictEqual(approved.status, 200, approved.text);
            assert.strictEqual(git(['show', 'HEAD:shared.txt']).stdout, 'ONE\ntwo\n');
          }
        } finally {
          await srv.close();
        }

        const roSrvC = await startViewerServer(gDir, { port: 0, readOnly: true, lang: 'en' });
        try {
          const roRes = await post(roSrvC, '/api/tasks/commit', { mode: 'all', confirm: true }, 'any');
          assert.strictEqual(roRes.status, 403);
        } finally {
          await roSrvC.close();
        }

        saveConfig(ngDir, { storage: { provider: 'sqlite', markdownProjection: false }, language: 'en' });
        assert.throws(() => previewViewerTaskCommit(ngDir, { mode: 'all' }, { lang: 'en' }), /Git/);
        assert.throws(() => commitViewerTask(ngDir, { mode: 'all', confirm: true }, { lang: 'en' }), /Git/);

        const { BUNDLE_JS } = require('../scripts/acm/viewer/ui-bundle.cjs');
        assert.ok(BUNDLE_JS.includes('/api/tasks/commit-preview'));
        assert.ok(UI_COPY.en.commitTask && UI_COPY.ko.commitTask);
        assert.ok(UI_COPY.en.commitSuccessAll && UI_COPY.ko.commitSuccessAll);

        const { commitHoldState } = loadEsmViewerModule('viewer-src/utils.js').exports;
        const state = (preview) => JSON.parse(JSON.stringify(commitHoldState(preview)));
        const holds = [{ reason: 'estimated', text: 't', file: 'a.txt' }];
        const pick = (preview) => {
          const { held, approval, bundleWith, stale, unneeded, canFallback } = state(preview);
          return [held, approval, bundleWith, stale, unneeded, canFallback];
        };
        const blockedBy = (entry, mode = 'single') => ({ mode, canCommit: false, precheckBlocked: [{ code: 'TSK-A', ...entry }] });
        assert.deepStrictEqual(pick(null), [false, null, null, false, false, false]);
        assert.deepStrictEqual(pick({ mode: 'single', canCommit: true }), [false, null, null, false, false, false]);
        assert.deepStrictEqual(pick({ mode: 'single', canCommit: false }), [false, null, null, false, false, true]);
        assert.deepStrictEqual(pick(blockedBy({ message: 'marker' })), [false, null, null, false, false, false]);
        assert.deepStrictEqual(pick(blockedBy({ holds, approval: 'c' })), [true, 'c', null, false, false, false]);
        assert.deepStrictEqual(pick(blockedBy({ holds, approval: 'c', approvalMismatch: true })), [true, 'c', null, true, false, false]);
        assert.deepStrictEqual(pick(blockedBy({ holds, bundleWith: 'TSK-B' })), [true, null, 'TSK-B', false, false, false]);
        assert.strictEqual(state(blockedBy({ holds, bundleWith: 'TSK-B', bundleDefers: true })).bundleDefers, true);
        assert.deepStrictEqual(pick(blockedBy({ holds })), [true, null, null, false, false, false]);
        assert.deepStrictEqual(pick(blockedBy({ holds: [], approvalMismatch: true })), [false, null, null, false, true, false]);
        assert.deepStrictEqual(
          pick(blockedBy({ holds, approval: 'c', bundleWith: 'TSK-B' }, 'all')),
          [true, null, null, false, false, false],
          'Batch previews never offer approval or bundling'
        );
        const modalSrc = fs.readFileSync(path.join(ROOT_DIR, 'viewer-src', 'components', 'CommitModal.jsx'), 'utf-8');
        const modalKeys = [...new Set([...modalSrc.matchAll(/copy\.(\w+)/g)].map((m) => m[1]))];
        for (const key of modalKeys) assert.ok(UI_COPY.en[key] && UI_COPY.ko[key], `Missing copy: ${key}`);
        assert.ok(BUNDLE_JS.includes('commit-hold-diff') && BUNDLE_JS.includes('approvalMismatch'), 'Bundle missing held range review');
      } finally {
        for (const d of [gDir, ngDir]) {
          try {
            fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
          } catch (_) {}
        }
      }
      console.log('[PASS] Phase 6 Ready task commit preview/execute, guards, and bundle verified.');
    }

    // Phase 7. Remote commit page links (URL normalization, upstream remote, overview, utils, bridges)
    {
      const { toCommitUrlTemplate, resolveCommitUrlTemplate } = require('../scripts/acm/check-git.cjs');
      const cases = [
        ['https://github.com/o/r.git', 'https://github.com/o/r/commit/{sha}'],
        ['git@github.com:o/r.git', 'https://github.com/o/r/commit/{sha}'],
        ['ssh://git@ssh.github.com:443/o/r.git', 'https://github.com/o/r/commit/{sha}'],
        ['https://user:token@gitlab.com/g/sub/r.git', 'https://gitlab.com/g/sub/r/-/commit/{sha}'],
        ['http://gitlab.corp.local:8080/g/r', 'http://gitlab.corp.local:8080/g/r/-/commit/{sha}'],
        ['git@bitbucket.org:o/r.git', 'https://bitbucket.org/o/r/commits/{sha}'],
        ['https://example.com/o/r.git', null],
        ['https://github.com/o/r/extra', null],
        ['file:///srv/repo.git', null],
        ['C:/repos/r.git', null],
        ['../r.git', null],
        ['javascript://github.com/o/r', null],
        ['https://github.com/o/<x>.git', null],
        ['', null],
      ];
      for (const [input, expected] of cases) {
        assert.strictEqual(toCommitUrlTemplate(input), expected, `toCommitUrlTemplate(${input})`);
      }

      const rDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-viewer-remote-'));
      const git = (args) => spawnSync('git', args, { cwd: rDir, encoding: 'utf-8' });
      // 같은 밀리초 내 config 변경도 캐시 무효화되도록 mtime을 강제로 앞당긴다.
      let bump = 0;
      const touchConfig = () => {
        const t = new Date(Date.now() + ++bump * 2000);
        fs.utimesSync(path.join(rDir, '.git', 'config'), t, t);
      };
      try {
        git(['init', '-b', 'main']);
        saveConfig(rDir, { storage: { provider: 'sqlite', markdownProjection: false }, language: 'en' });
        assert.strictEqual(resolveCommitUrlTemplate(rDir), null, 'No remote yields null');
        assert.strictEqual(getViewerOverview(rDir, { lang: 'en' }).git.commitUrlTemplate, null);

        git(['remote', 'add', 'origin', 'git@github.com:acme/app.git']);
        touchConfig();
        assert.strictEqual(resolveCommitUrlTemplate(rDir), 'https://github.com/acme/app/commit/{sha}', 'origin fallback');

        git(['remote', 'add', 'fork', 'https://gitlab.com/me/app.git']);
        git(['config', 'branch.main.remote', 'fork']);
        git(['config', 'branch.main.merge', 'refs/heads/main']);
        touchConfig();
        assert.strictEqual(
          resolveCommitUrlTemplate(rDir),
          'https://gitlab.com/me/app/-/commit/{sha}',
          'Current branch upstream remote wins over origin'
        );
        assert.strictEqual(
          getViewerOverview(rDir, { lang: 'en' }).git.commitUrlTemplate,
          'https://gitlab.com/me/app/-/commit/{sha}'
        );

        git(['config', 'branch.main.remote', '.']);
        touchConfig();
        assert.strictEqual(resolveCommitUrlTemplate(rDir), 'https://github.com/acme/app/commit/{sha}', 'Local upstream (.) falls back to origin');

        // 전체 SHA 저장 후에도 7자리 단축 SHA로 검색된다.
        const fullSha = 'abcdef0123456789abcdef0123456789abcdef01';
        const rs = createMemoryStore(rDir, { lang: 'en', skipProjection: true });
        try {
          const shaTask = rs.upsertTask({ title: 'Full SHA search probe', status: 'in_progress', purpose: 'p' });
          rs.upsertTask({ uid: shaTask.uid, commitSha: fullSha });
          const hits = rs.search('abcdef0', { kind: 'task' });
          assert.ok(hits.some((h) => h.code === shaTask.code), 'Short SHA prefix must hit full-SHA task');
        } finally {
          rs.close();
        }
      } finally {
        try {
          fs.rmSync(rDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch (_) {}
      }

      const utils = loadEsmViewerModule('viewer-src/utils.js').exports;
      const tpl = 'https://github.com/o/r/commit/{sha}';
      assert.strictEqual(utils.buildCommitUrl(tpl, '4C83EB4'), 'https://github.com/o/r/commit/4c83eb4');
      assert.strictEqual(utils.buildCommitUrl(tpl, fullShaFixture()), `https://github.com/o/r/commit/${fullShaFixture()}`);
      assert.strictEqual(utils.buildCommitUrl(tpl, 'abc12'), null, 'Too-short SHA rejected');
      assert.strictEqual(utils.buildCommitUrl(tpl, 'zzzzzzz'), null, 'Non-hex SHA rejected');
      assert.strictEqual(utils.buildCommitUrl(null, '4c83eb4'), null);
      assert.strictEqual(utils.buildCommitUrl('javascript:{sha}', '4c83eb4'), null, 'Non-http template rejected');

      const linkHarness = loadEsmViewerModule('viewer-src/transport.js');
      let linkBehavior = 'ok';
      linkHarness.mockWindow.__onParentPost = (msg, emit) => {
        queueMicrotask(() => {
          if (msg.method === 'ui/initialize') {
            emit({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2026-01-26', hostCapabilities: { openLinks: {} } } });
            return;
          }
          if (msg.method === 'ui/open-link') {
            if (linkBehavior === 'unsupported') {
              emit({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
              return;
            }
            emit({ jsonrpc: '2.0', id: msg.id, result: {} });
          }
        });
      };
      let linkCaps = null;
      const linkBridge = linkHarness.exports.createMcpBridge({
        config: { mode: 'mcp-app', readOnly: false },
        onHostCapabilities: (caps) => {
          linkCaps = caps;
        },
      });
      await linkBridge.connect();
      assert.ok(linkCaps && linkCaps.openLinks, 'MCP host openLinks capability is surfaced');
      const commitUrl = 'https://github.com/o/r/commit/4c83eb4';
      assert.deepStrictEqual(JSON.parse(JSON.stringify(await linkBridge.openExternalLink(commitUrl))), { ok: true });
      const openReq = linkHarness.postedMessages.find((m) => m.method === 'ui/open-link');
      assert.ok(openReq && openReq.params.url === commitUrl, 'ui/open-link carries the URL');
      assert.deepStrictEqual(
        JSON.parse(JSON.stringify(await linkBridge.openExternalLink('file:///etc/passwd'))),
        { ok: false, reason: 'invalid_url' }
      );
      linkBehavior = 'unsupported';
      assert.strictEqual((await linkBridge.openExternalLink(commitUrl)).reason, 'unsupported');

      const { BUNDLE_JS } = require('../scripts/acm/viewer/ui-bundle.cjs');
      assert.ok(BUNDLE_JS.includes('ui/open-link') && BUNDLE_JS.includes('acm/openExternal'), 'Bundle includes link bridges');
      assert.ok(BUNDLE_JS.includes('prop-link'), 'Bundle renders commit link');
      assert.ok(UI_COPY.en.openCommit && UI_COPY.ko.openCommit);
      assert.ok(UI_COPY.en.openCommitFailed && UI_COPY.ko.openCommitFailed);
      console.log('[PASS] Phase 7 remote commit links (normalization, upstream remote, overview, short-SHA search, bridges) verified.');
    }

    // Phase 8. List initial/page sizes, load-more windowing, unbounded viewer lists and full archive/FTS search
    {
      const {
        normalizeViewerConfig,
        validateViewerListSize,
        DEFAULT_CONFIG,
      } = require('../scripts/acm/storage/config.cjs');
      assert.deepStrictEqual(
        { i: DEFAULT_CONFIG.viewer.listInitialSize, p: DEFAULT_CONFIG.viewer.listPageSize },
        { i: 100, p: 100 },
        'Default list sizes must be 100/100'
      );
      const normDefault = normalizeViewerConfig({});
      assert.strictEqual(normDefault.listInitialSize, 100);
      assert.strictEqual(normDefault.listPageSize, 100);
      const normCustom = normalizeViewerConfig({ listInitialSize: 30, listPageSize: '250' });
      assert.strictEqual(normCustom.listInitialSize, 30, 'listInitialSize is independent');
      assert.strictEqual(normCustom.listPageSize, 250, 'listPageSize is independent');
      const normBad = normalizeViewerConfig({ listInitialSize: 5, listPageSize: 1001 });
      assert.strictEqual(normBad.listInitialSize, 100, 'Below-range value falls back to 100');
      assert.strictEqual(normBad.listPageSize, 100, 'Above-range value falls back to 100');
      for (const bad of [9, 1001, '1.5', 'abc', null, undefined, true, -10]) {
        assert.strictEqual(validateViewerListSize('listInitialSize', bad).valid, false, `reject ${bad}`);
      }
      for (const ok of [10, 100, '1000']) {
        assert.strictEqual(validateViewerListSize('listPageSize', ok).valid, true, `accept ${ok}`);
      }
      assert.strictEqual(validateViewerListSize('unknownKey', 100).valid, false);

      const pDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-viewer-paging-'));
      try {
        saveConfig(pDir, {
          storage: { provider: 'sqlite', markdownProjection: false },
          language: 'en',
          viewer: { listInitialSize: 40, listPageSize: 70 },
        });
        const ov = getViewerOverview(pDir, { lang: 'en' });
        assert.strictEqual(ov.viewer.listInitialSize, 40, 'overview.viewer exposes listInitialSize');
        assert.strictEqual(ov.viewer.listPageSize, 70, 'overview.viewer exposes listPageSize');

        // CLI config set/get/show와 범위 검증
        const cliPath = path.join(ROOT_DIR, 'scripts', 'acm', 'acm-db-cli.cjs');
        const cli = (args) => spawnSync(process.execPath, [cliPath, ...args], { cwd: pDir, encoding: 'utf-8' });
        const setRes = cli(['config', 'set', 'viewer.listPageSize', '250', '--json']);
        assert.strictEqual(setRes.status, 0, setRes.stderr);
        assert.strictEqual(JSON.parse(setRes.stdout).value, 250);
        assert.strictEqual(loadConfig(pDir).viewer.listPageSize, 250);
        assert.strictEqual(loadConfig(pDir).viewer.listInitialSize, 40, 'Setting one size keeps the other');
        assert.notStrictEqual(cli(['config', 'set', 'viewer.listInitialSize', '5']).status, 0, 'Out-of-range CLI value rejected');
        assert.ok(cli(['config', 'show']).stdout.includes('viewer.listInitialSize'), 'config show lists listInitialSize');

        // 1,150 활성 태스크 + 1,150 보관 태스크
        const ps = createMemoryStore(pDir, { lang: 'en', skipProjection: true });
        const base = Date.UTC(2026, 0, 1);
        let lateTask = null;
        let oldestArchived = null;
        try {
          for (let i = 0; i < 1150; i += 1) {
            const t = ps.upsertTask(
              {
                title: i === 0 ? 'Paging task first lateprobe' : `Paging task ${i}${i <= 130 ? ' bulkprobe' : ''}`,
                status: i % 3 === 0 ? 'done' : 'todo',
                purpose: `paging purpose ${i}`,
              },
              { skipValidation: true }
            );
            if (i === 0) lateTask = t;
          }
          for (let i = 0; i < 1150; i += 1) {
            const t = ps.upsertTask(
              {
                title: i === 0 ? 'Archived oldest oldarchiveprobe' : `Archived paging ${i}`,
                status: 'done',
                purpose: `archived purpose ${i}`,
                archivedAt: new Date(base + i * 60000).toISOString(),
              },
              { skipValidation: true }
            );
            if (i === 0) oldestArchived = t;
          }
        } finally {
          ps.close();
        }

        // 서버 목록: 외부 호출 기본 상한은 유지하고 limit=0만 전체를 돌려준다.
        const defList = listViewerItems(pDir, { tab: 'tasks', status: 'all', lang: 'en' });
        assert.strictEqual(defList.items.length, 200, 'Default list limit stays 200');
        assert.strictEqual(defList.total, 1150);
        assert.strictEqual(listViewerItems(pDir, { tab: 'tasks', limit: 5000, lang: 'en' }).items.length, 1000, 'Explicit limit cap stays 1000');
        const allList = listViewerItems(pDir, { tab: 'tasks', status: 'all', limit: 0, lang: 'en' });
        assert.strictEqual(allList.items.length, 1150, 'limit=0 returns every task');
        assert.strictEqual(new Set(allList.items.map((x) => x.uid)).size, 1150, 'No duplicate tasks');
        assert.strictEqual(listViewerItems(pDir, { tab: 'tasks', status: 'all', limit: 'all', lang: 'en' }).items.length, 1150);
        const allArchive = listViewerItems(pDir, { tab: 'archive', limit: 0, lang: 'en' });
        assert.strictEqual(allArchive.items.length, 1150, 'limit=0 returns every archived record');
        assert.strictEqual(allArchive.items[allArchive.items.length - 1].uid, oldestArchived.uid, 'Oldest archive is last (beyond 1,000)');

        // 아카이브 검색: 먼저 불러온 1,000건 밖의 기록도 찾고, limit=0이면 일치 결과 전체를 준다.
        const oldHit = searchViewerItems(pDir, { query: 'oldarchiveprobe', kind: 'archive', lang: 'en' });
        assert.strictEqual(oldHit.total, 1, 'Archive search finds a record beyond the first 1,000');
        assert.strictEqual(oldHit.items[0].uid, oldestArchived.uid);
        const archDefault = searchViewerItems(pDir, { query: 'archived paging', kind: 'archive', lang: 'en' });
        assert.strictEqual(archDefault.items.length, 50, 'External archive search default stays 50');
        assert.strictEqual(archDefault.total, 1149);
        const archAll = searchViewerItems(pDir, { query: 'archived paging', kind: 'archive', limit: 0, lang: 'en' });
        assert.strictEqual(archAll.items.length, 1149, 'Viewer archive search returns every match');
        assert.strictEqual(new Set(archAll.items.map((x) => x.uid)).size, 1149);

        // 일반(FTS) 검색: 뷰어 요청(limit=0)만 100건 상한을 해제한다. acm_search 경로(store.search)는 유지.
        const ftsDefault = searchViewerItems(pDir, { query: 'bulkprobe', lang: 'en' });
        assert.strictEqual(ftsDefault.items.length, 50, 'External viewer search default stays 50');
        const ftsAll = searchViewerItems(pDir, { query: 'bulkprobe', limit: 0, lang: 'en' });
        assert.strictEqual(ftsAll.items.length, 130, 'Viewer FTS search returns all 130 matches (over 100)');
        const ftsAllScope = searchViewerItems(pDir, { query: 'bulkprobe', scope: 'all', limit: 0, lang: 'en' });
        assert.ok(ftsAllScope.items.length >= 130, 'Cross-scope viewer search is unbounded too');
        const capStore = createMemoryStore(pDir, { lang: 'en', skipProjection: true });
        try {
          assert.strictEqual(capStore.search('bulkprobe', { kind: 'task', limit: 500 }).length, 100, 'store.search cap stays 100');
          assert.strictEqual(capStore.search('bulkprobe', { kind: 'task', unlimited: true }).length, 130);
        } finally {
          capStore.close();
        }

        // 클라이언트 표시 범위: 정렬 후 초기 40 + 더보기 70씩 이어 붙이면 중복·누락이 없고 끝에서 버튼이 숨는다.
        const utils = loadEsmViewerModule('viewer-src/utils.js').exports;
        const sorted = utils.sortRecordsByTime(allList.items, 'created');
        const lateIndex = sorted.findIndex((x) => x.uid === lateTask.uid);
        assert.ok(lateIndex >= 40, 'Earliest-created task sits outside the initial window');
        const seen = [];
        let extra = 0;
        let win = utils.computeListWindow(sorted.length, { initialSize: 40, pageSize: 70, extraCount: extra });
        assert.strictEqual(win.shown, 40);
        assert.strictEqual(win.nextCount, 70);
        seen.push(...sorted.slice(0, win.shown));
        let clicks = 0;
        while (win.hasMore) {
          const before = win.shown;
          extra += 70;
          clicks += 1;
          win = utils.computeListWindow(sorted.length, { initialSize: 40, pageSize: 70, extraCount: extra });
          const page = sorted.slice(before, win.shown);
          assert.ok(page.length > 0 && page.length <= 70);
          seen.push(...page);
        }
        assert.strictEqual(clicks, Math.ceil((1150 - 40) / 70));
        assert.strictEqual(win.shown, 1150);
        assert.strictEqual(win.nextCount, 0, 'No more records after the last page');
        assert.deepStrictEqual(seen.map((x) => x.uid), sorted.map((x) => x.uid), 'Pages concatenate to the full sorted list');
        assert.strictEqual(new Set(seen.map((x) => x.uid)).size, 1150, 'No duplicates across pages');

        // 뷰어에서 지정한 숫자만 복원하고 잘못된 값은 프로젝트 기본값에 맡긴다.
        const parseOverrides = raw => ({ ...utils.parseViewerOverrides(raw) });
        assert.deepStrictEqual(parseOverrides('broken'), {});
        assert.deepStrictEqual(parseOverrides(null), {});
        const limits = { autoRefreshIntervalSec: 300, listInitialSize: 10, listPageSize: 1000 };
        assert.deepStrictEqual(parseOverrides(JSON.stringify(limits)), limits);
        const partial = { autoRefreshIntervalSec: 4, listInitialSize: 10.5, listPageSize: 55, extra: 7 };
        assert.deepStrictEqual(parseOverrides(JSON.stringify(partial)), { listPageSize: 55 });
        assert.deepStrictEqual(parseOverrides('{"autoRefreshIntervalSec":5,"listPageSize":1001}'), { autoRefreshIntervalSec: 5 });
        assert.strictEqual(utils.normalizeListSize(undefined), 100);
        assert.strictEqual(utils.normalizeListSize(9), 100);
        assert.strictEqual(utils.normalizeListSize(250), 250);
        // 선택 항목 위치까지 더보기 단위로 범위 확장
        assert.strictEqual(utils.ensureIndexInListWindow(10, { initialSize: 40, pageSize: 70, extraCount: 0 }), 0);
        assert.strictEqual(utils.ensureIndexInListWindow(40, { initialSize: 40, pageSize: 70, extraCount: 0 }), 70);
        assert.strictEqual(utils.ensureIndexInListWindow(lateIndex, { initialSize: 40, pageSize: 70, extraCount: 0 }) + 40 > lateIndex, true);
        assert.strictEqual(utils.ensureIndexInListWindow(200, { initialSize: 40, pageSize: 70, extraCount: 280 }), 280, 'Already visible keeps range');

        // 필터는 전체 대상에 적용된 뒤 범위가 정해진다(상태 필터 결과가 표시 범위 밖 기록까지 포함).
        const doneAll = listViewerItems(pDir, { tab: 'tasks', status: 'done', limit: 0, lang: 'en' });
        assert.strictEqual(doneAll.items.length, Math.ceil(1150 / 3), 'Status filter covers the whole set');
        assert.ok(doneAll.items.some((x) => x.uid === lateTask.uid), 'Filter includes a record outside the initial window');

        // 트리 보기 잘라내기: 그리는 순서의 앞부분과 정확히 일치하고 그룹 헤더 건수는 전체 기준을 유지한다.
        const treeItems = [
          { uid: 'p1', code: 'TSK-P1', title: 'Parent', status: 'in_progress', createdAt: '2026-01-01T00:00:00Z' },
          ...Array.from({ length: 5 }, (_, k) => ({
            uid: `c${k}`, code: `TSK-C${k}`, title: `Child ${k}`, status: 'todo', parentUid: 'p1',
            createdAt: `2026-01-01T00:0${k + 1}:00Z`,
          })),
          ...Array.from({ length: 3 }, (_, k) => ({
            uid: `g${k}`, code: `TSK-G${k}`, title: `Grouped ${k}`, status: 'todo', groupName: 'Bucket',
            createdAt: `2026-01-02T00:0${k}:00Z`,
          })),
          ...Array.from({ length: 4 }, (_, k) => ({
            uid: `s${k}`, code: `TSK-S${k}`, title: `Solo ${k}`, status: k % 2 ? 'done' : 'todo',
            createdAt: `2026-01-03T00:0${k}:00Z`,
          })),
        ];
        const groups = utils.buildTaskDisplayGroups(treeItems, { viewMode: 'grouped', statusFilter: 'all', sortKey: 'created' });
        const fullOrder = utils.flattenDisplayGroupUids(groups);
        assert.strictEqual(fullOrder.length, treeItems.length, 'Each record appears exactly once in display order');
        for (let n = 0; n <= treeItems.length + 2; n += 1) {
          const limited = utils.limitDisplayGroups(groups, n);
          assert.deepStrictEqual(
            utils.flattenDisplayGroupUids(limited),
            fullOrder.slice(0, n),
            `limitDisplayGroups(${n}) keeps the display-order prefix`
          );
          for (const grp of limited) {
            const orig = groups.find((g) => g.status === grp.status);
            assert.strictEqual(grp.items.length, orig.items.length, 'Group header count stays full');
          }
        }
        assert.strictEqual(utils.limitDisplayGroups(groups, Infinity)[0], groups[0], 'Untrimmed groups are reused');

        // HTTP: 뷰어가 보내는 limit=0이 기본값(200)으로 바뀌지 않는다.
        const pSrv = await startViewerServer(pDir, { port: 0, lang: 'en' });
        try {
          const httpItems = await requestHttp(`${pSrv.url}/api/items?tab=tasks&status=all&limit=0`);
          assert.strictEqual(httpItems.json.items.length, 1150, 'HTTP items limit=0 returns all');
          const httpDefault = await requestHttp(`${pSrv.url}/api/items?tab=tasks&status=all`);
          assert.strictEqual(httpDefault.json.items.length, 200);
          const httpArch = await requestHttp(`${pSrv.url}/api/search?q=archived%20paging&kind=archive&scope=project&limit=0`);
          assert.strictEqual(httpArch.json.items.length, 1149, 'HTTP archive search limit=0 returns all');
        } finally {
          await pSrv.close();
        }

        // 스냅샷 내보내기도 탭별 1,000건에서 자르지 않는다.
        const snap = buildViewerSnapshot(pDir, { lang: 'en' });
        assert.strictEqual(snap.tabs.tasks.length, 1150, 'Snapshot keeps every task');
        assert.strictEqual(snap.tabs.archive.length, 1150, 'Snapshot keeps every archived record');
        assert.strictEqual(snap.overview.viewer.listInitialSize, 40);
      } finally {
        try {
          fs.rmSync(pDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch (_) {}
      }

      // Markdown 저장소도 unlimited 옵션을 따른다.
      const mdPagingStore = createMemoryStore(mdDir, { lang: 'en' });
      try {
        for (let i = 0; i < 12; i += 1) mdPagingStore.upsertTask({ title: `md paging mdprobe ${i}`, status: 'todo', purpose: 'p' });
        assert.strictEqual(mdPagingStore.search('mdprobe', { kind: 'task' }).length, 10, 'Markdown default limit stays 10');
        assert.strictEqual(mdPagingStore.search('mdprobe', { kind: 'task', unlimited: true }).length, 12);
      } finally {
        mdPagingStore.close();
      }

      // UI 소스·번들·문구
      const transportSrc = fs.readFileSync(path.join(ROOT_DIR, 'viewer-src', 'transport.js'), 'utf-8');
      assert.ok((transportSrc.match(/&limit=0/g) || []).length >= 2, 'HTTP transport requests unbounded items/search');
      assert.ok((transportSrc.match(/limit: 0,/g) || []).length >= 2, 'Host bridge requests unbounded items/search');
      const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'viewer-src', 'App.jsx'), 'utf-8');
      assert.ok(appSrc.includes('overview.viewer.listInitialSize') && appSrc.includes('overview.viewer.listPageSize'));
      const listSrc = fs.readFileSync(path.join(ROOT_DIR, 'viewer-src', 'components', 'RecordList.jsx'), 'utf-8');
      assert.ok(listSrc.includes('list-load-more') && listSrc.includes('onLoadMore'), 'RecordList renders the load-more button');
      const { BUNDLE_JS: pagingBundle } = require('../scripts/acm/viewer/ui-bundle.cjs');
      assert.ok(pagingBundle.includes('list-load-more'), 'Bundle includes load-more button');
      for (const key of ['loadMore', 'itemsShownOfTotal']) {
        assert.ok(UI_COPY.en[key] && UI_COPY.ko[key], `UI_COPY.${key} exists in en/ko`);
      }
      console.log('[PASS] Phase 8 list initial/page sizes, load-more windowing, full archive and unbounded viewer search verified.');
    }

    // -----------------------------------------------------------------------
    // 23. Phase 9: Subtask manual sortOrder DESC display & POST /api/tasks/reorder
    // -----------------------------------------------------------------------
    {
      const roStore = createMemoryStore(sqliteDir, { lang: 'en' });
      let roParent;
      let roA;
      let roB;
      let roC;
      try {
        roParent = roStore.upsertTask({ title: 'Viewer Reorder Parent', status: 'in_progress' });
        roA = roStore.upsertTask({ title: 'VR A', status: 'todo', parentUid: roParent.uid, createdAt: '2026-01-01T01:00:00.000Z' });
        roB = roStore.upsertTask({ title: 'VR B', status: 'todo', parentUid: roParent.uid, createdAt: '2026-01-01T02:00:00.000Z' });
        roC = roStore.upsertTask({ title: 'VR C', status: 'todo', parentUid: roParent.uid, createdAt: '2026-01-01T03:00:00.000Z' });
      } finally {
        roStore.close();
      }

      const roSrv = await startViewerServer(sqliteDir, { port: 0, noOpen: true, lang: 'en' });
      try {
        // Logical ASC: [C(#1), A(#2), B(#3)] -> Viewer DESC: [B(#3), A(#2), C(#1)]
        const postRes = await requestHttp(`${roSrv.url}/api/tasks/reorder`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-ACM-Token': roSrv.sessionToken,
          },
          body: JSON.stringify({ parentIdOrCode: roParent.uid, orderedIds: [roC.uid, roA.uid, roB.uid] }),
        });
        assert.strictEqual(postRes.status, 200);
        assert.strictEqual(postRes.json.ok, true);
        assert.deepStrictEqual(
          postRes.json.subtasks.map((s) => s.code),
          [roB.code, roA.code, roC.code],
          'Viewer detail subtasks must display in sortOrder DESC (#N -> #1)'
        );
        assert.deepStrictEqual(
          postRes.json.subtasks.map((s) => s.sortOrder),
          [2, 1, 0]
        );

        // Left tree buildTaskDisplayGroups also honors sortOrder DESC and re-numbers #N
        const { buildTaskDisplayGroups } = loadEsmViewerModule('viewer-src/utils.js').exports;
        const listed = listViewerItems(sqliteDir, { tab: 'tasks', status: 'all', limit: 0, lang: 'en' }).items;
        const treeGroups = buildTaskDisplayGroups(listed, { viewMode: 'grouped', statusFilter: 'all', sortKey: 'updated' });
        const parentEntry = treeGroups.flatMap((g) => g.entries).find((e) => e.type === 'parent' && e.item.uid === roParent.uid);
        assert.ok(parentEntry, 'Parent entry must exist in grouped tree');
        assert.strictEqual(
          parentEntry.children.map((c) => c.code).join(','),
          [roB.code, roA.code, roC.code].join(',')
        );
        assert.strictEqual(parentEntry.childIndex[roB.uid], 3);
        assert.strictEqual(parentEntry.childIndex[roA.uid], 2);
        assert.strictEqual(parentEntry.childIndex[roC.uid], 1);

        // Reset restores default ordering
        const resetRes = await requestHttp(`${roSrv.url}/api/tasks/reorder`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-ACM-Token': roSrv.sessionToken,
          },
          body: JSON.stringify({ parentIdOrCode: roParent.uid, reset: true }),
        });
        assert.strictEqual(resetRes.status, 200);
        assert.strictEqual(resetRes.json.reset, true);
        assert.ok(resetRes.json.subtasks.every((s) => s.sortOrder === null));

        const { BUNDLE_JS: roBundle, BUNDLE_CSS: roCss } = require('../scripts/acm/viewer/ui-bundle.cjs');
        assert.ok(roBundle.includes('subtask-reorder-btns') && roCss.includes('subtask-drag-handle'));
        for (const key of ['moveSubtaskUp', 'moveSubtaskDown', 'resetSubtaskOrder', 'subtasksReordered']) {
          assert.ok(UI_COPY.en[key] && UI_COPY.ko[key], `UI_COPY.${key} exists in en/ko`);
        }
      } finally {
        await roSrv.close();
      }
      console.log('[PASS] Phase 9 subtask manual sortOrder DESC display, re-numbering, POST /api/tasks/reorder and bundle verified.');
    }

    console.log('ALL VIEWER TESTS PASSED SUCCESSFULLY!');
  } finally {
    try {
      fs.rmSync(sqliteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (_) {}
    try {
      fs.rmSync(mdDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (_) {}
  }
}

runTests().catch((err) => {
  console.error('[Viewer Test Failed]', err);
  process.exit(1);
});
