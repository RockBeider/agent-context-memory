#!/usr/bin/env node
/**
 * extensions/vscode/scripts/build.cjs
 *
 * VS Code 확장 빌드:
 *   1) 루트 scripts/build-viewer.cjs --emit-assets 로 웹뷰 에셋(media/viewer.js, media/viewer.css) 생성
 *   2) ACM 런타임(scripts/acm/)을 dist/acm/ 으로 복사 (In-Process / Worker 백엔드 공용, 외부 의존성 없음)
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const EXT_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(EXT_DIR, '..', '..');
const RUNTIME_SRC = path.join(REPO_ROOT, 'scripts', 'acm');
const RUNTIME_DST = path.join(EXT_DIR, 'dist', 'acm');
const MEDIA_DIR = path.join(EXT_DIR, 'media');

function emitViewerAssets() {
  const res = spawnSync(
    process.execPath,
    [path.join(REPO_ROOT, 'scripts', 'build-viewer.cjs'), `--emit-assets=${MEDIA_DIR}`, '--assets-only'],
    { cwd: REPO_ROOT, stdio: 'inherit' }
  );
  if (res.status !== 0) {
    throw new Error(`build-viewer --emit-assets failed (exit ${res.status})`);
  }
}

function copyRuntime() {
  if (!fs.existsSync(path.join(RUNTIME_SRC, 'mcp-server.cjs'))) {
    throw new Error(`ACM runtime source not found: ${RUNTIME_SRC}`);
  }
  fs.rmSync(RUNTIME_DST, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(RUNTIME_DST), { recursive: true });
  fs.cpSync(RUNTIME_SRC, RUNTIME_DST, {
    recursive: true,
    filter: (src) => !/[\\/](node_modules|\.DS_Store)$/.test(src),
  });
  let count = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
      else count += 1;
    }
  };
  walk(RUNTIME_DST);
  console.log(`[vscode-ext:build] ACM 런타임 복사: ${path.relative(REPO_ROOT, RUNTIME_DST)} (${count} files)`);
}

/**
 * 루트 LICENSE를 확장 루트로 복사한다 (VSIX에 MIT 고지 포함, vsce 대화형 프롬프트 방지).
 */
function copyLicense() {
  const src = path.join(REPO_ROOT, 'LICENSE');
  if (!fs.existsSync(src)) {
    throw new Error(`LICENSE not found: ${src}`);
  }
  fs.copyFileSync(src, path.join(EXT_DIR, 'LICENSE'));
}

function main() {
  emitViewerAssets();
  copyRuntime();
  copyLicense();
  console.log('[vscode-ext:build] 완료');
}

try {
  main();
} catch (err) {
  console.error(`[vscode-ext:build] 실패: ${err.message}`);
  process.exit(1);
}
