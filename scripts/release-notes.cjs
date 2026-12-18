#!/usr/bin/env node
/**
 * scripts/release-notes.cjs
 *
 * Builds GitHub release notes for one version from CHANGELOG.md (English) and
 * CHANGELOG.ko.md (Korean, folded in a <details> block), followed by the compare link.
 * Used by .github/workflows/release-dist.yml; source-only (excluded from npm and dist).
 *
 * Usage:
 *   node scripts/release-notes.cjs [--tag=v0.8.0 | --version=0.8.0] [--out=<file>] [--github-output=<file>]
 *
 * - Without --tag/--version, the package.json version is used.
 * - --tag must match the package.json version, so a mistagged release stops before publishing.
 * - Exits 1 when CHANGELOG.md has no section for the version.
 * - --github-output appends `title=<tag> - <date>` and `notes_file=<out>` (GitHub Actions outputs).
 */

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..');

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Returns { body, date } for `## [version] - date`, or null. The section ends at the next
 * `## [` heading or the reference link block (`[x.y.z]: url`).
 */
function extractChangelogSection(text, version) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const headingRe = new RegExp(`^## \\[${escapeRegExp(version)}\\](?:\\s*-\\s*(\\S+))?\\s*$`);
  const start = lines.findIndex((line) => headingRe.test(line));
  if (start < 0) return null;
  const date = lines[start].match(headingRe)[1] || null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^## \[/.test(lines[i]) || /^\[[^\]]+\]:\s+\S+/.test(lines[i])) {
      end = i;
      break;
    }
  }
  const body = lines.slice(start + 1, end).join('\n').trim();
  return { body, date };
}

/** Returns the `[version]: url` reference link from the changelog, or null. */
function extractCompareLink(text, version) {
  const re = new RegExp(`^\\[${escapeRegExp(version)}\\]:\\s+(\\S+)\\s*$`, 'm');
  const match = String(text || '').replace(/\r\n/g, '\n').match(re);
  return match ? match[1] : null;
}

/** Rewrites relative Markdown links to blob URLs at the tag (release pages have no base path). */
function absolutizeLinks(body, repoUrl, tag) {
  return body.replace(
    /\]\((?!https?:|#|mailto:)([^)\s]+)\)/g,
    (_, target) => `](${repoUrl}/blob/${tag}/${target.replace(/^\.\//, '')})`
  );
}

function normalizeRepoUrl(url) {
  return String(url || '')
    .replace(/^git\+/, '')
    .replace(/\.git$/, '')
    .replace(/\/$/, '');
}

/**
 * Builds { title, notes } for a version. Throws when CHANGELOG.md has no section for it.
 */
function buildReleaseNotes({ enText, koText, version, repoUrl }) {
  const tag = `v${version}`;
  const en = extractChangelogSection(enText, version);
  if (!en || !en.body) {
    throw new Error(`CHANGELOG.md has no "## [${version}]" section with content.`);
  }
  const parts = [absolutizeLinks(en.body, repoUrl, tag)];
  const ko = koText ? extractChangelogSection(koText, version) : null;
  if (ko && ko.body) {
    parts.push(`<details>\n<summary>한국어</summary>\n\n${absolutizeLinks(ko.body, repoUrl, tag)}\n\n</details>`);
  }
  const link = extractCompareLink(enText, version);
  const changelogUrl = link && link.includes('/compare/') ? link : `${repoUrl}/commits/${tag}`;
  parts.push(`**Full Changelog**: ${changelogUrl}`);
  return {
    tag,
    title: en.date ? `${tag} - ${en.date}` : tag,
    notes: `${parts.join('\n\n')}\n`,
  };
}

function parseArgs(argv) {
  const options = {};
  for (const arg of argv) {
    const match = arg.match(/^--([a-z-]+)=(.*)$/);
    if (match) options[match[1]] = match[2];
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

  let version = options.version || pkg.version;
  if (options.tag) {
    if (!/^v\d+\.\d+\.\d+$/.test(options.tag)) {
      throw new Error(`Tag "${options.tag}" is not a release tag (expected vX.Y.Z).`);
    }
    version = options.tag.slice(1);
    if (version !== pkg.version) {
      throw new Error(`Tag ${options.tag} does not match package.json version ${pkg.version}.`);
    }
  }

  const repoUrl = process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}`
    : normalizeRepoUrl(pkg.repository && pkg.repository.url);

  const koPath = path.join(REPO_ROOT, 'CHANGELOG.ko.md');
  const result = buildReleaseNotes({
    enText: readText(path.join(REPO_ROOT, 'CHANGELOG.md')),
    koText: fs.existsSync(koPath) ? readText(koPath) : '',
    version,
    repoUrl,
  });

  if (options.out) {
    fs.writeFileSync(options.out, result.notes);
    console.log(`[release-notes] ${result.title} -> ${options.out} (${result.notes.length} chars)`);
  } else {
    process.stdout.write(result.notes);
  }
  if (options['github-output']) {
    fs.appendFileSync(
      options['github-output'],
      `title=${result.title}\n${options.out ? `notes_file=${options.out}\n` : ''}`
    );
  }
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`[release-notes] ${error.message}`);
    process.exit(1);
  }
}

module.exports = {
  extractChangelogSection,
  extractCompareLink,
  absolutizeLinks,
  buildReleaseNotes,
};
