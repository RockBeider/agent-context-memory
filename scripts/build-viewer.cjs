#!/usr/bin/env node
/**
 * scripts/build-viewer.cjs
 *
 * viewer-src/ 의 Preact + Lucide + Marked UI 소스를 단일 오프라인 번들
 * (scripts/acm/viewer/ui-bundle.cjs)로 컴파일한다.
 *
 * 옵션:
 *   --emit-assets=<dir>  같은 빌드 결과를 VS Code 웹뷰용 독립 에셋(<dir>/viewer.js, <dir>/viewer.css)으로도 출력
 *   --assets-only        ui-bundle.cjs는 갱신하지 않고 --emit-assets 출력만 수행
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const esbuild = require('esbuild');

const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT_DIR, 'viewer-src');
const OUT_FILE = path.join(ROOT_DIR, 'scripts', 'acm', 'viewer', 'ui-bundle.cjs');

/**
 * 인라인 HTML 태그 탈출을 막기 위해 닫는 태그 시퀀스를 안전하게 이스케이프한다.
 */
function sanitizeInlineScript(code) {
  return String(code).replace(/<\/(script)/gi, '<\\/$1');
}

function sanitizeInlineStyle(css) {
  return String(css).replace(/<\/(style)/gi, '<\\/$1');
}

/**
 * CLI 인자를 해석한다. --emit-assets는 출력 디렉터리 값이 반드시 필요하다.
 */
function parseBuildArgs(argv) {
  const opts = { emitAssetsDir: '', assetsOnly: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--assets-only') {
      opts.assetsOnly = true;
    } else if (arg === '--emit-assets') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--emit-assets 옵션에는 출력 디렉터리가 필요합니다 (예: --emit-assets=extensions/vscode/media).');
      }
      opts.emitAssetsDir = next;
      i += 1;
    } else if (arg.startsWith('--emit-assets=')) {
      const val = arg.slice('--emit-assets='.length).trim();
      if (!val) {
        throw new Error('--emit-assets 옵션에는 출력 디렉터리가 필요합니다 (예: --emit-assets=extensions/vscode/media).');
      }
      opts.emitAssetsDir = val;
    } else {
      throw new Error(`알 수 없는 옵션: ${arg}`);
    }
  }
  if (opts.assetsOnly && !opts.emitAssetsDir) {
    throw new Error('--assets-only 옵션은 --emit-assets=<dir>와 함께 사용해야 합니다.');
  }
  return opts;
}

async function buildViewer(opts = {}) {
  const jsEntry = path.join(SRC_DIR, 'main.jsx');
  const cssEntry = path.join(SRC_DIR, 'styles.css');

  if (!fs.existsSync(jsEntry)) {
    throw new Error(`엔트리 파일을 찾을 수 없습니다: ${jsEntry}`);
  }
  if (!fs.existsSync(cssEntry)) {
    throw new Error(`스타일 파일을 찾을 수 없습니다: ${cssEntry}`);
  }

  const [jsResult, cssResult] = await Promise.all([
    esbuild.build({
      entryPoints: [jsEntry],
      bundle: true,
      write: false,
      format: 'iife',
      minify: true,
      jsx: 'automatic',
      jsxImportSource: 'preact',
      target: ['es2020'],
      charset: 'utf8',
      legalComments: 'none',
    }),
    esbuild.build({
      entryPoints: [cssEntry],
      bundle: true,
      write: false,
      minify: true,
      target: ['chrome105', 'safari16', 'firefox110'],
      charset: 'utf8',
      legalComments: 'none',
    }),
  ]);

  const rawJs = jsResult.outputFiles[0].text;
  const rawCss = cssResult.outputFiles[0].text;

  const bundleJs = sanitizeInlineScript(rawJs);
  const bundleCss = sanitizeInlineStyle(rawCss);

  // 인라인 스크립트가 단일 <script> 내에서 파싱 가능한지 사전 검증
  new vm.Script(bundleJs);

  if (opts.emitAssetsDir) {
    const assetsDir = path.resolve(process.cwd(), opts.emitAssetsDir);
    fs.mkdirSync(assetsDir, { recursive: true });
    const jsOut = path.join(assetsDir, 'viewer.js');
    const cssOut = path.join(assetsDir, 'viewer.css');
    fs.writeFileSync(jsOut, rawJs, 'utf-8');
    fs.writeFileSync(cssOut, rawCss, 'utf-8');
    const displayPath = (p) => {
      const rel = path.relative(ROOT_DIR, p);
      return !rel || rel.startsWith('..') || path.isAbsolute(rel) ? p : rel;
    };
    console.log(`[build:viewer] 웹뷰 에셋 출력: ${displayPath(jsOut)}, ${displayPath(cssOut)}`);
    if (opts.assetsOnly) return;
  }

  const output =
    '/**\n' +
    ' * scripts/acm/viewer/ui-bundle.cjs\n' +
    ' *\n' +
    ' * 자동 생성된 오프라인 뷰어 번들 (직접 수정 금지 — `npm run build:viewer` 사용).\n' +
    ' */\n\n' +
    `const BUNDLE_CSS = ${JSON.stringify(bundleCss)};\n` +
    `const BUNDLE_JS = ${JSON.stringify(bundleJs)};\n\n` +
    'module.exports = {\n' +
    '  BUNDLE_CSS,\n' +
    '  BUNDLE_JS,\n' +
    '};\n';

  const written = writeIfContentChanged(OUT_FILE, output);

  const jsKb = (Buffer.byteLength(bundleJs, 'utf-8') / 1024).toFixed(2);
  const cssKb = (Buffer.byteLength(bundleCss, 'utf-8') / 1024).toFixed(2);
  const totalKb = (Buffer.byteLength(output, 'utf-8') / 1024).toFixed(2);
  const status = written ? '생성 완료' : '변경 없음(기존 파일 유지)';
  console.log(`[build:viewer] ${status}: ${path.relative(ROOT_DIR, OUT_FILE)} (JS ${jsKb} KB, CSS ${cssKb} KB, 총 ${totalKb} KB)`);
}

/**
 * 기존 파일과 줄바꿈(CRLF/LF)만 다르고 내용이 같으면 쓰기를 생략한다.
 * core.autocrlf=true 환경에서 CRLF로 체크아웃된 번들을 LF로 재기록해
 * 내용 변경 없이 Git 상태가 수정됨(M)으로 표시되는 노이즈를 막는다.
 * 번들 본문은 JSON.stringify 리터럴이라 원시 CR을 포함하지 않으므로 정규화 비교가 안전하다.
 * @returns {boolean} 실제로 파일을 썼으면 true
 */
function writeIfContentChanged(filePath, content) {
  const normalizeEol = (s) => s.replace(/\r\n/g, '\n');
  if (fs.existsSync(filePath)) {
    const existing = fs.readFileSync(filePath, 'utf-8');
    if (normalizeEol(existing) === normalizeEol(content)) return false;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf-8');
  return true;
}

let buildOpts;
try {
  buildOpts = parseBuildArgs(process.argv.slice(2));
} catch (err) {
  console.error('[build:viewer] 실패:', err.message);
  process.exit(1);
}

buildViewer(buildOpts).catch((err) => {
  console.error('[build:viewer] 실패:', err);
  process.exit(1);
});
