/**
 * tests/commit-scope.test.cjs
 *
 * group-status.cjs inferCommitScope 단위 검증: 경로 세그먼트 기준 분류, 변경 파일 다수결,
 * 동률 우선순위, 보조 scope(tests) 처리, 모노레포 하위 접두사 제거.
 */

const assert = require('assert');
const { inferCommitScope } = require('../scripts/acm/group-status.cjs');

console.log('=== Starting Commit Scope Inference Tests ===');

function check(label, files, expected, options) {
  const actual = inferCommitScope(files, options);
  assert.strictEqual(actual, expected, `${label}: expected "${expected}", got "${actual}"`);
  console.log(`[PASS] ${label} -> ${expected || '(none)'}`);
}

// 1. 확장 디렉터리: 하위 scripts/ 부분 문자열에 끌려가지 않고 확장 디렉터리명을 scope로 사용
check(
  'extensions/vscode with nested scripts/',
  [
    'extensions/vscode/extension.js',
    'extensions/vscode/scripts/build.cjs',
    'extensions/vscode/package.json',
    'extensions/vscode/src/backend/index.cjs',
  ],
  'vscode'
);
check('extensions root file falls back to extensions', ['extensions/README.md'], 'extensions');

// 2. 뷰어: viewer-src 및 scripts/acm/viewer 모두 viewer
check(
  'viewer-src + scripts/acm/viewer',
  ['viewer-src/App.jsx', 'viewer-src/components/TopHeader.jsx', 'scripts/acm/viewer/ui-bundle.cjs'],
  'viewer'
);
check('viewer server only', ['scripts/acm/viewer/server.cjs'], 'viewer');

// 3. 다수결: README 1개가 섞여도 다수 영역(scripts)이 우선
check(
  'majority beats single README',
  ['README.md', 'scripts/acm/a.cjs', 'scripts/acm/b.cjs'],
  'scripts'
);
check(
  'release bump majority docs',
  ['package.json', 'CHANGELOG.md', 'CHANGELOG.ko.md', 'README.md', 'README.ko.md'],
  'docs'
);

// 4. 동률: 우선순위(rules > scripts > docs)
check('tie rules vs scripts', ['AGENTS.md', 'scripts/acm/rule-composer.cjs'], 'rules');
check('tie scripts vs docs', ['scripts/acm/a.cjs', 'docs/guide.md'], 'scripts');
check('tie vscode vs scripts', ['extensions/vscode/extension.js', 'scripts/acm/a.cjs'], 'vscode');

// 5. 규칙 파일 및 rules 디렉터리
check(
  'governance and template rules',
  ['.agents/acm/ACM_GOVERNANCE.md', 'acm-template/locales/ko/AGENTS.md', '.agents/rules/x.md'],
  'rules'
);

// 6. task / memory 접두사
check('task store', ['.agents/acm/task/task.md'], 'task');
check('memory store', ['.agents/acm/memory/patterns-index.md'], 'memory');

// 7. tests는 보조 scope: 다른 scope가 있으면 제외, 단독이면 채택
check(
  'tests do not outvote primary scope',
  ['scripts/acm/a.cjs', 'tests/a.test.cjs', 'tests/b.test.cjs', 'tests/helpers/env.cjs'],
  'scripts'
);
check('tests only', ['tests/a.test.cjs', 'tests/run-tests.cjs'], 'tests');
check('spec file name', ['src/foo.spec.ts'], 'tests');

// 8. ci / config / ui / components
check('github workflows', ['.github/workflows/release.yml'], 'ci');
check('config files', ['tsconfig.base.json', 'vite.config.ts'], 'config');
check('ui styles', ['src/styles/main.scss', 'src/app.css'], 'ui');
check('components dir', ['src/components/Button.tsx'], 'components');

// 9. 부분 문자열 오탐 방지: build.cjs, guide 등에 ui/docs/scripts가 걸리지 않음
check('no substring ui false positive', ['src/build.cjs', 'src/guide.js'], '');
check('no substring scripts false positive', ['src/myscripts/run.js'], '');
check('unmatched files yield empty scope', ['src/index.ts', 'lib/util.js'], '');
check('empty list', [], '');

// 10. 모노레포 하위 접두사 제거 및 Windows 구분자 정규화
check(
  'subdir prefix stripped for task store',
  ['packages/app/.agents/acm/task/task.md'],
  'task',
  { subdirPrefix: 'packages/app' }
);
check(
  'subdir prefix with backslashes',
  ['packages\\app\\extensions\\vscode\\extension.js'],
  'vscode',
  { subdirPrefix: 'packages/app' }
);
check('prefix only stripped at start', ['other/packages/app/README.md'], 'docs', { subdirPrefix: 'packages/app' });

console.log('[PASS] Commit scope inference verified.');
