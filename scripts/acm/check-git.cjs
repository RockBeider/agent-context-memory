#!/usr/bin/env node
/**
 * scripts/check-git.cjs
 *
 * Diagnoses system Git availability and whether the target directory is a Git repository,
 * providing non-blocking guidance in the active language.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { createTranslator, resolveLanguage, parseLangFlag } = require('./i18n.cjs');

let cachedGitBinary = null; // { pathKey, available, version }

function detectGitBinary() {
  const pathKey = process.env.PATH || process.env.Path || '';
  if (cachedGitBinary && cachedGitBinary.pathKey === pathKey) {
    return cachedGitBinary;
  }

  const res = spawnSync('git', ['--version'], {
    encoding: 'utf-8',
    shell: false,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const available = !res.error && res.status === 0;
  const version = available ? String(res.stdout || '').trim() || null : null;
  cachedGitBinary = { pathKey, available, version };
  return cachedGitBinary;
}

function hasDotGitInAncestors(startDir) {
  let cur = path.resolve(startDir || process.cwd());
  while (true) {
    const candidate = path.join(cur, '.git');
    try {
      const stat = fs.statSync(candidate);
      if (stat.isDirectory()) return true;
      if (stat.isFile()) {
        const content = fs.readFileSync(candidate, 'utf-8');
        if (/^\s*gitdir:\s*\S+/im.test(content)) return true;
      }
    } catch (_) {}
    const parent = path.dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}

function checkGitEnvironment(targetDir = process.cwd()) {
  const { available, version } = detectGitBinary();
  let isRepo = false;

  if (available) {
    if (process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_CEILING_DIRECTORIES) {
      const res = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], {
        cwd: targetDir,
        encoding: 'utf-8',
        shell: false,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      if (!res.error && res.status === 0) {
        isRepo = String(res.stdout || '').trim() === 'true';
      } else {
        isRepo = hasDotGitInAncestors(targetDir);
      }
    } else {
      isRepo = hasDotGitInAncestors(targetDir);
    }
  }

  return {
    available,
    isRepo,
    version,
  };
}

function printGitNotice(status, explicitLang = null) {
  const tr = createTranslator(resolveLanguage(process.cwd(), explicitLang));

  if (status.available && status.isRepo) {
    console.log(tr('checkGit.repoActive', { version: status.version }));
    return true;
  }

  if (status.available && !status.isRepo) {
    console.log(tr('checkGit.nonRepo', { version: status.version }));
    console.log(tr('checkGit.nonRepoDesc1'));
    console.log(tr('checkGit.nonRepoDesc2'));
    console.log(tr('checkGit.nonRepoDesc3'));
    console.log(tr('checkGit.nonRepoDesc4'));
    return false;
  }

  console.warn('\n================================================================');
  console.warn(tr('checkGit.noGitHeader'));
  console.warn('----------------------------------------------------------------');
  console.warn(tr('checkGit.noGitLine1'));
  console.warn(tr('checkGit.noGitLine2'));
  console.warn(tr('checkGit.noGitFeature1'));
  console.warn(tr('checkGit.noGitFeature2'));
  console.warn(tr('checkGit.noGitFeature3'));
  console.warn(tr('checkGit.noGitInstallTip'));
  console.warn(tr('checkGit.noGitDownloadUrl'));
  console.warn('================================================================\n');

  return false;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const { lang } = parseLangFlag(args);
  const targetArg = args.find((a) => !a.startsWith('-')) || process.cwd();
  const status = checkGitEnvironment(targetArg);
  printGitNotice(status, lang || resolveLanguage(targetArg));
}

module.exports = {
  checkGitEnvironment,
  printGitNotice,
};
