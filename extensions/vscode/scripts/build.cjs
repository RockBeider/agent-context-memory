#!/usr/bin/env node
/**
 * extensions/vscode/scripts/build.cjs
 *
 * VS Code 확장 빌드:
 *   1) 루트 scripts/build-viewer.cjs --emit-assets 로 웹뷰 에셋(media/viewer.js, media/viewer.css) 생성
 *   2) 터미널 입력 준비 판정에 쓰는 @xterm/headless를 dist/xterm-headless.cjs로 복사
 *   3) ACM 런타임(scripts/acm/)을 dist/acm/ 으로 복사 (In-Process / Worker 백엔드 공용, 외부 의존성 없음)
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const EXT_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(EXT_DIR, '..', '..');
const RUNTIME_SRC = path.join(REPO_ROOT, 'scripts', 'acm');
const RUNTIME_DST = path.join(EXT_DIR, 'dist', 'acm');
const MEDIA_DIR = path.join(EXT_DIR, 'media');

const XTERM_LICENSE = `/*!
@xterm/headless (MIT)

Copyright (c) 2017-2019, The xterm.js authors (https://github.com/xtermjs/xterm.js)
Copyright (c) 2014-2016, SourceLair Private Company (https://www.sourcelair.com)
Copyright (c) 2012-2013, Christopher Jeffrey (https://github.com/chjj/)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
*/
`;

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

/** 원본 소스맵은 넣지 않는다. 패키지에 라이선스 파일이 없어 MIT 고지를 앞에 붙인다. */
function copyTerminalEmulator() {
  const src = require.resolve('@xterm/headless', { paths: [REPO_ROOT] });
  const code = fs.readFileSync(src, 'utf8').replace(/\n?\/\/# sourceMappingURL=.*\s*$/, '\n');
  fs.writeFileSync(path.join(EXT_DIR, 'dist', 'xterm-headless.cjs'), XTERM_LICENSE + code);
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
  copyTerminalEmulator();
  copyLicense();
  console.log('[vscode-ext:build] 완료');
}

try {
  main();
} catch (err) {
  console.error(`[vscode-ext:build] 실패: ${err.message}`);
  process.exit(1);
}
