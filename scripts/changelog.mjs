#!/usr/bin/env node
// Used by the release workflow (.github/workflows/release.yml):
//   node scripts/changelog.mjs release <version> <date>   turn "## [Unreleased]" into "## [<version>] - <date>"
//   node scripts/changelog.mjs notes <version>            print the notes of a version
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO_URL = 'https://github.com/ichbinder/MCP2ZigBee2MQTT';

const isLinkDefinition = (line) => /^\[[^\]]+\]: /.test(line);

/** The body of the "## [<version>]" section, without its heading. */
export function sectionNotes(changelog, version) {
  const lines = changelog.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
  if (start === -1) throw new Error(`CHANGELOG.md has no "## [${version}]" section`);
  // A section ends at the next version heading or at the link definitions at the bottom
  const end = lines.findIndex((line, i) => i > start && (line.startsWith('## [') || isLinkDefinition(line)));
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n').trim();
}

/** Moves the "Unreleased" notes into a new "## [<version>] - <date>" section and updates the links. */
export function releaseChangelog(changelog, version, date) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Invalid version "${version}", expected e.g. 2.1.0`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Invalid date "${date}", expected YYYY-MM-DD`);
  if (changelog.split('\n').some((line) => line.startsWith(`## [${version}]`))) {
    throw new Error(`CHANGELOG.md already has a section for ${version}`);
  }
  if (sectionNotes(changelog, 'Unreleased') === '') {
    throw new Error('The "Unreleased" section in CHANGELOG.md is empty. Describe the changes there first.');
  }

  const released = changelog.replace(/^## \[Unreleased\].*$/m, `## [Unreleased]\n\n## [${version}] - ${date}`);
  const links = `[Unreleased]: ${REPO_URL}/compare/v${version}...HEAD\n[${version}]: ${REPO_URL}/releases/tag/v${version}`;
  return /^\[Unreleased\]: .*$/m.test(released)
    ? released.replace(/^\[Unreleased\]: .*$/m, links)
    : `${released.trimEnd()}\n\n${links}\n`;
}

function main([command, version, date]) {
  const file = new URL('../CHANGELOG.md', import.meta.url);
  const changelog = readFileSync(file, 'utf8');
  if (command === 'release') {
    writeFileSync(file, releaseChangelog(changelog, version, date));
  } else if (command === 'notes') {
    process.stdout.write(`${sectionNotes(changelog, version)}\n`);
  } else {
    throw new Error('Usage: node scripts/changelog.mjs release <version> <date> | notes <version>');
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`${process.env.GITHUB_ACTIONS ? '::error::' : ''}${error.message}`);
    process.exit(1);
  }
}
