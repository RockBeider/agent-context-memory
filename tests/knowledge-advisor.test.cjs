/**
 * tests/knowledge-advisor.test.cjs
 *
 * L2 지식(패턴·ADR) 판정기 검증:
 * 1. assessTask 신호별 후보 판정·제외 규칙·기연결 제외
 * 2. 키워드 추출과 착수 시 관련 지식 검색(findRelatedKnowledge), 상태 전환 힌트
 * 3. L2 축적 정체 진단(summarizeKnowledgeHealth)과 출력 포맷
 * 4. CLI(task add/update --json, 텍스트 힌트, stats)와 acm commit 후 후보 힌트
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { initGitRepoFast, runGitFast, runCliSpawn, runAcmInProcess } = require('./helpers/test-env.cjs');
const ka = require('../scripts/acm/knowledge-advisor.cjs');
const { createMemoryStore } = require('../scripts/acm/storage/memory-store.cjs');
const { createTranslator } = require('../scripts/acm/i18n.cjs');
const { saveConfig } = require('../scripts/acm/storage/config.cjs');

console.log('=== Starting Knowledge Advisor (L2 pattern/ADR judgment) Tests ===');

function checkRelations(store) {
  const { taskRelations, relationLines } = require('../scripts/acm/task-relations.cjs');
  const a = store.upsertTask({ title: '출발' });
  assert.deepStrictEqual(taskRelations(store, a), {});
  const b = store.upsertTask({ title: '연결', purpose: a.code, results: [a.code] });
  const c = store.upsertTask({ title: '간접 ' + b.code });
  const p = store.upsertPattern({ title: '연결 패턴', category: 'Test', tags: [a.code], summary: '요약', symptom: '증상', solution: '해결' });
  const d = store.upsertAdr({ title: '연결 결정', summary: '요약', decision: '결정', relatedTaskCode: a.code });
  const summary = taskRelations(store, store.getTask(a.code));
  assert.deepStrictEqual(summary.relatedRecords.map(r => r.code).sort(), [p.code, d.code, b.code].sort());
  assert.deepStrictEqual(summary.relatedRecords.find(r => r.code === b.code).relations, ['referenced_by']);
  assert.ok(summary.relatedRecords.every(r => Object.keys(r).length === 3));
  assert.ok(!JSON.stringify(summary).includes(c.code));
  for (let i = 0; i < 4; i++) store.upsertTask({ title: a.code + ' 후속 ' + i });
  const many = taskRelations(store, a);
  assert.strictEqual(many.relatedRecords.length, 5);
  assert.strictEqual(many.remainingRelatedRecords, 2);
  assert.ok(relationLines(many, 'ko')[0].includes('외 2건'));
}

async function runTests() {
  // -------------------------------------------------------------------------
  // 1. assessTask
  // -------------------------------------------------------------------------
  {
    const rootCauseFix = ka.assessTask({
      code: 'TSK-AAAAA1',
      title: 'Fix git commit hang',
      purpose: 'Root cause: the interactive pager blocked the child process.',
      results: ['check-git.cjs: set GIT_PAGER=cat'],
      targets: ['scripts/check-git.cjs'],
    });
    assert.strictEqual(rootCauseFix.pattern.candidate, true, 'root cause + fix must be a pattern candidate');
    assert.ok(rootCauseFix.pattern.reasons.some((r) => r.kind === 'rootCause' && r.terms.includes('root cause')));
    assert.ok(rootCauseFix.pattern.reasons.some((r) => r.kind === 'fix'));
    assert.strictEqual(rootCauseFix.adr.candidate, false, 'a local bug fix must not be an ADR candidate');

    const koRecurring = ka.assessTask({
      code: 'TSK-AAAAA2',
      title: 'Windows 한글 인코딩 깨짐 재발 방지',
      purpose: '콘솔 코드페이지 차이가 원인이었다.',
      results: [],
      targets: ['scripts/a.cjs'],
    });
    assert.strictEqual(koRecurring.pattern.candidate, true, 'two root-cause terms must be a pattern candidate');

    const reuse = ka.assessTask({ code: 'TSK-AAAAA3', title: '공용 재시도 헬퍼 공통화', purpose: '', results: [], targets: [] });
    assert.strictEqual(reuse.pattern.candidate, true, 'a reusable solution must be a pattern candidate');

    const typo = ka.assessTask({ code: 'TSK-AAAAA4', title: 'Fix typo in README', purpose: 'Fix a typo', results: [], targets: ['README.md'] });
    assert.strictEqual(typo.pattern.candidate, false, 'a typo fix must not be a pattern candidate');
    assert.strictEqual(typo.adr.candidate, false);

    const feature = ka.assessTask({
      code: 'TSK-AAAAA5',
      title: '뷰어 카드 정렬 기준 선택',
      purpose: '목록을 최종 변경 일시로 정렬한다.',
      results: ['ui.js: 정렬 select 추가'],
      targets: ['scripts/viewer/ui.js', 'README.md', 'tests/viewer.test.cjs'],
    });
    assert.strictEqual(feature.pattern.candidate, false, 'a plain feature must not be a pattern candidate');
    assert.strictEqual(feature.adr.candidate, false, 'breadth alone must not make an ADR candidate');

    const bump = ka.assessTask({
      code: 'TSK-AAAAA6',
      title: 'v1.2.0 release',
      purpose: 'Bump versions and changelog.',
      results: [],
      targets: ['package.json', 'package-lock.json', 'CHANGELOG.md', 'docs/x.md', 'extensions/vscode/package.json'],
    });
    assert.strictEqual(bump.adr.candidate, false, 'config paths + breadth without structural terms must not be an ADR candidate');
    assert.strictEqual(bump.adr.score, 2);

    // 릴리스 태스크는 다른 태스크의 변경(개편, 스키마 등)을 요약하므로 후보에서 제외한다.
    const releaseSummary = ka.assessTask({
      code: 'TSK-AAAAB1',
      title: 'v0.7.0 마이너 버전 상향 및 동시 배포',
      purpose: '글로벌 엔진 개편, 스키마 마이그레이션 등 누적 변경을 릴리스한다.',
      results: [],
      targets: ['package.json', 'CHANGELOG.md', 'docs/a.md', 'extensions/vscode/package.json'],
    });
    assert.strictEqual(releaseSummary.release, true);
    assert.ok(releaseSummary.adr.score >= 3, 'release summaries still score structural terms');
    assert.strictEqual(releaseSummary.adr.candidate, false, 'release tasks must not be ADR candidates');
    const releaseMode = ka.assessTask({ code: 'TSK-AAAAB2', title: 'Release-mode build flag', purpose: '', results: [], targets: [] });
    assert.strictEqual(releaseMode.release, false, 'hyphenated compounds are not release tasks');

    const schema = ka.assessTask({
      code: 'TSK-AAAAA7',
      title: 'SQLite 스키마 v4 마이그레이션',
      purpose: '태스크 테이블에 컬럼을 추가한다.',
      results: [],
      targets: ['scripts/acm/storage/sqlite-provider.cjs'],
    });
    assert.strictEqual(schema.adr.candidate, true, 'two structural terms must be an ADR candidate');

    const depSwitch = ka.assessTask({
      code: 'TSK-AAAAA8',
      title: 'Replace the YAML parser dependency',
      purpose: '',
      results: [],
      targets: ['package.json', 'package-lock.json'],
    });
    assert.strictEqual(depSwitch.adr.candidate, true, 'structural term + config path must be an ADR candidate');
    assert.ok(depSwitch.adr.reasons.some((r) => r.kind === 'configPath' && r.terms.includes('package.json')));

    const backslashTargets = ka.assessTask({
      code: 'TSK-AAAAA9',
      title: 'Config schema change',
      purpose: '',
      results: [],
      targets: ['`.\\.agents\\acm\\config.json`'],
    });
    assert.ok(
      backslashTargets.adr.reasons.some((r) => r.kind === 'configPath' && r.terms.includes('.agents/acm/config.json')),
      'target paths must be normalized (backticks, backslashes, ./)'
    );

    // 이미 연결된 기록은 후보에서 제외한다.
    const linked = ka.assessTask(
      { code: 'TSK-AAAAA7', title: 'SQLite 스키마 v4 마이그레이션', purpose: '', results: [], targets: [] },
      { adrs: [{ code: 'LOG-ZZZZZ1', relatedTaskCode: 'tsk-aaaaa7' }], patterns: [] }
    );
    assert.strictEqual(linked.adr.candidate, false, 'a task already linked to an ADR must not be flagged');
    assert.strictEqual(linked.adr.linked, 'LOG-ZZZZZ1');
    const linkedPattern = ka.assessTask(
      { code: 'TSK-AAAAA1', title: 'Fix git commit hang', purpose: 'Root cause found', results: [], targets: [] },
      { patterns: [{ code: 'P-ZZZZZ1', tags: ['git', 'TSK-AAAAA1'] }], adrs: [] }
    );
    assert.strictEqual(linkedPattern.pattern.candidate, false, 'a task tagged on a pattern must not be flagged');
    assert.strictEqual(ka.hasCandidate(linkedPattern), false);
  }
  console.log('[PASS] 1. assessTask signals, exclusions, and linked-record exclusion verified.');

  // -------------------------------------------------------------------------
  // 2. Keywords, related knowledge, and transition hints (sqlite store)
  // -------------------------------------------------------------------------
  assert.deepStrictEqual(ka.extractKeywords('ACM 개선 Phase 3: Git pager 멈춤 및 TSK-AB12CD 처리'), [
    'git',
    'pager',
    '멈춤',
    'ab12cd',
  ]);

  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-knowledge-store-'));
  let store = null;
  try {
    saveConfig(storeDir, { storage: { provider: 'sqlite', markdownProjection: false } });
    store = createMemoryStore(storeDir, { lang: 'en' });
    assert.strictEqual(store.providerName, 'sqlite');
    const pattern = store.upsertPattern({
      title: 'Prevent Git CLI freezes caused by interactive pagers',
      category: 'Git',
      summary: 'Child git processes hang waiting for the pager.',
      symptom: 'git log never returns in spawned processes',
      solution: 'Set GIT_PAGER=cat and --no-pager',
      tags: ['git', 'pager'],
    });
    const adr = store.upsertAdr({
      title: 'Local-first SQLite storage architecture',
      date: '2026-01-01',
      summary: 'SQLite is the canonical store.',
      decision: 'Use node:sqlite with FTS5.',
    });

    const related = ka.findRelatedKnowledge(store, { title: 'Git pager freeze during commit' });
    assert.ok(related.length >= 1 && related[0].code === pattern.code, `pattern must be found: ${JSON.stringify(related)}`);
    const relatedAdr = ka.findRelatedKnowledge(store, { title: 'SQLite storage schema migration' });
    assert.ok(relatedAdr.some((r) => r.code === adr.code && r.kind === 'adr'), 'ADR must be found');
    assert.deepStrictEqual(ka.findRelatedKnowledge(store, { title: 'Viewer card sort order' }), [], 'unrelated titles find nothing');
    // 짧은 영문 키워드는 단어 단위로만 일치해야 한다("en"이 "engine"에 일치하지 않음).
    assert.deepStrictEqual(ka.findRelatedKnowledge(store, { title: 'en ko' }), []);

    const started = store.upsertTask({ title: 'Git pager freeze during commit', status: 'in_progress' });
    const startHints = ka.buildTransitionHints(store, started, 'todo');
    assert.ok(startHints && startHints.related[0].code === pattern.code, 'in_progress transition must return related knowledge');
    assert.strictEqual(ka.buildTransitionHints(store, started, 'in_progress'), null, 'no hint without a status change');

    const ready = store.upsertTask({
      uid: started.uid,
      code: started.code,
      status: 'ready',
      purpose: 'Root cause: the pager blocked spawned git; fix the hang.',
      results: ['check-git.cjs: force GIT_PAGER=cat'],
      targets: ['scripts/check-git.cjs'],
    });
    const readyHints = ka.buildTransitionHints(store, ready, 'in_progress');
    assert.ok(readyHints && readyHints.candidates.pattern.candidate, 'ready transition must return pattern candidate');
    const serialized = ka.serializeHints(readyHints);
    assert.ok(serialized.candidates.pattern.candidate && !('score' in serialized.candidates.pattern), 'serialized hints omit scores');
    assert.ok(ka.assessTaskInStore(store, ready.code), 'assessTaskInStore must flag the ready task');

    // 3. 정체 진단: 패턴·ADR 생성 이후 완료된 태스크 수
    store.completeTask(ready.code, 'abc1234');
    for (let i = 0; i < 2; i++) {
      const t = store.upsertTask({ title: `Plain feature ${i}`, status: 'ready', purpose: 'p', results: ['r'], targets: ['a.js'] });
      store.completeTask(t.code, `def${i}`);
    }
    const health = ka.summarizeKnowledgeHealth(store, { threshold: 3 });
    assert.strictEqual(health.patterns, 1);
    assert.strictEqual(health.adrs, 1);
    assert.strictEqual(health.doneTasks, 3);
    assert.strictEqual(health.doneSinceLastKnowledge, 3);
    assert.strictEqual(health.stale, true);
    assert.deepStrictEqual(health.candidates.map((c) => c.code), [ready.code], 'only the flagged done task is a candidate');
    assert.strictEqual(ka.summarizeKnowledgeHealth(store, { threshold: 4 }).stale, false);

    // 후보 태스크를 패턴에 연결하면 회고 후보에서 빠진다.
    store.upsertPattern({ title: 'Pager hang follow-up', summary: 's', tags: [ready.code] });
    const afterLink = ka.summarizeKnowledgeHealth(store, { threshold: 3 });
    assert.strictEqual(afterLink.doneSinceLastKnowledge, 0, 'a new pattern resets the counter');
    assert.strictEqual(afterLink.candidates.length, 0, 'linked tasks are no longer candidates');

    // 출력 포맷
    for (const lang of ['en', 'ko']) {
      const tr = createTranslator(lang);
      const relLines = ka.formatRelatedLines(startHints.related, tr);
      assert.strictEqual(relLines.length, 2);
      assert.ok(relLines[0].includes(pattern.code) && !relLines.join('').includes('{{'), `${lang} related lines`);
      const candLines = ka.formatCandidateLines(readyHints.candidates, tr);
      assert.ok(candLines.length >= 2 && candLines.every((l) => !l.includes('{{')), `${lang} candidate lines`);
      assert.ok(candLines[candLines.length - 1].includes(`--tag=${ready.code}`), `${lang} hint names the link flags`);
      const healthLines = ka.formatHealthLines(health, tr);
      assert.ok(healthLines.length >= 4 && healthLines.every((l) => !l.includes('{{')), `${lang} health lines`);
      assert.strictEqual(ka.formatHealthLines(afterLink, tr).length, 1, `${lang} healthy state prints only the summary line`);
    }
    checkRelations(store);
  } finally {
    if (store) store.close();
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
  console.log('[PASS] 2-3. Related knowledge search, transition hints, health diagnosis, and formatting verified.');

  // markdown 저장소에서도 검색·힌트·진단이 동작해야 한다(날짜는 일 단위로 기록된다).
  const mdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-knowledge-md-'));
  let mdStore = null;
  try {
    saveConfig(mdDir, { language: 'en', storage: { provider: 'markdown' } });
    mdStore = createMemoryStore(mdDir, { lang: 'en' });
    assert.strictEqual(mdStore.providerName, 'markdown');
    const mdPattern = mdStore.upsertPattern({
      title: 'Prevent Git CLI freezes caused by interactive pagers',
      category: 'Git',
      summary: 'Spawned git waits for the pager.',
      symptom: 'git log hangs',
      solution: 'Set GIT_PAGER=cat',
    });
    const mdTask = mdStore.upsertTask({ title: 'Git pager freeze during commit', status: 'in_progress' });
    const mdHints = ka.buildTransitionHints(mdStore, mdTask, 'todo');
    assert.ok(mdHints && mdHints.related.some((r) => r.code === mdPattern.code), 'markdown related knowledge must be found');
    assert.strictEqual(ka.buildTransitionHints(mdStore, mdTask, 'paused', [mdPattern]), null);
    assert.strictEqual(ka.buildTransitionHints(mdStore, mdTask, 'paused', Array(5).fill({})), null);
    const mdReady = mdStore.upsertTask({
      uid: mdTask.uid,
      code: mdTask.code,
      status: 'ready',
      purpose: 'Root cause: pager blocked git; fix the hang.',
      results: ['check-git.cjs: GIT_PAGER=cat'],
      targets: ['scripts/check-git.cjs'],
    });
    const mdReadyHints = ka.buildTransitionHints(mdStore, mdReady, 'in_progress');
    assert.ok(mdReadyHints && mdReadyHints.candidates.pattern.candidate, 'markdown ready transition must flag a pattern');
    const mdHealth = ka.summarizeKnowledgeHealth(mdStore);
    assert.strictEqual(mdHealth.patterns, 1);
    assert.strictEqual(mdHealth.stale, false);
    checkRelations(mdStore);
  } finally {
    if (mdStore) mdStore.close();
    fs.rmSync(mdDir, { recursive: true, force: true });
  }
  console.log('[PASS] 3b. Markdown storage related search, hints, and health verified.');

  // -------------------------------------------------------------------------
  // 4. CLI and acm commit integration
  // -------------------------------------------------------------------------
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-knowledge-cli-'));
  try {
    initGitRepoFast(workDir);
    fs.writeFileSync(path.join(workDir, 'package.json'), JSON.stringify({ name: 'knowledge-app', version: '1.0.0' }, null, 2));
    runGitFast(workDir, ['add', '.']);
    runGitFast(workDir, ['commit', '-q', '-m', 'chore: init']);
    const initRes = await runAcmInProcess(['init', '--non-interactive', '--lang=en'], workDir);
    assert.strictEqual(initRes.status, 0, `init failed: ${initRes.stderr || initRes.stdout}`);

    const adrRes = await runAcmInProcess(
      ['adr', 'add', 'YAML parser dependency policy', '--summary=Parsers stay dependency-free', '--decision=Use a bundled parser', '--json'],
      workDir
    );
    assert.strictEqual(adrRes.status, 0, adrRes.stderr);

    const addRes = await runAcmInProcess(['task', 'add', 'Replace YAML parser dependency', '--status=in_progress', '--json'], workDir);
    assert.strictEqual(addRes.status, 0, addRes.stderr);
    const added = JSON.parse(addRes.stdout);
    assert.ok(added.knowledgeHints && added.knowledgeHints.related.length >= 1, `task add must return related hints: ${addRes.stdout}`);
    const code = added.task.code;

    const plainAdd = await runAcmInProcess(['task', 'add', 'Viewer card sort order', '--purpose=' + code, '--json'], workDir);
    const shown = await runAcmInProcess(['task', 'show', code, '--json'], workDir);
    assert.deepStrictEqual(JSON.parse(shown.stdout).relatedRecords[0].relations, ['referenced_by']);
    assert.ok(!('knowledgeHints' in JSON.parse(plainAdd.stdout)), 'todo tasks get no hints');

    fs.writeFileSync(
      path.join(workDir, 'package.json'),
      JSON.stringify({ name: 'knowledge-app', version: '1.0.0', dependencies: { yaml: '^2.0.0' } }, null, 2)
    );
    const readyRes = await runAcmInProcess(
      [
        'task',
        'update',
        code,
        '--status=ready',
        '--purpose=Replace the YAML parser dependency to keep the schema loader small',
        '--result=package.json: switch the parser dependency',
        '--target=package.json',
      ],
      workDir
    );
    assert.strictEqual(readyRes.status, 0, readyRes.stderr);
    assert.ok(readyRes.stdout.includes('[L2 Candidate]') && readyRes.stdout.includes('ADR (LOG-)'), `ready text hint: ${readyRes.stdout}`);

    const commitRes = runCliSpawn(['commit'], workDir);
    assert.strictEqual(commitRes.status, 0, commitRes.stderr || commitRes.stdout);
    assert.ok(commitRes.stdout.includes('[L2 Candidate]'), `commit must print the candidate hint: ${commitRes.stdout}`);
    assert.ok(commitRes.stdout.includes(`--task=${code}`), 'commit hint must name the link flag');

    const statsRes = await runAcmInProcess(['stats', '--json'], workDir);
    assert.strictEqual(statsRes.status, 0, statsRes.stderr);
    const stats = JSON.parse(statsRes.stdout);
    assert.ok(stats.knowledgeHealth && stats.knowledgeHealth.adrs === 1, 'stats JSON must include knowledgeHealth');
    assert.strictEqual(stats.knowledgeHealth.stale, false, 'one done task is below the stale threshold');
    const statsText = await runAcmInProcess(['stats'], workDir);
    assert.ok(statsText.stdout.includes('L2 Knowledge'), 'stats text must print the L2 summary line');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
  console.log('[PASS] 4. CLI task hints, acm commit candidate hint, and stats knowledgeHealth verified.');
}

runTests()
  .then(() => {
    console.log('=== Knowledge Advisor Tests Passed ===');
  })
  .catch((err) => {
    console.error('[TEST FAILED]', err);
    process.exit(1);
  });
