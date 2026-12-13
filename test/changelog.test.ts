import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { releaseChangelog, sectionNotes } from '../scripts/changelog.mjs';

const REPO_URL = 'https://github.com/ichbinder/MCP2ZigBee2MQTT';
const SCRIPT = fileURLToPath(new URL('../scripts/changelog.mjs', import.meta.url));

const changelog = `# Changelog

Intro text.

## [Unreleased]

### Fixed

- Something broken (#30).

## [2.0.0] - 2026-12-13

### Added

- Docker image.

## [1.0.0] - 2025-10-19

First version.

[Unreleased]: ${REPO_URL}/compare/v2.0.0...HEAD
[2.0.0]: ${REPO_URL}/releases/tag/v2.0.0
`;

describe('sectionNotes', () => {
  it('returns the body of a section without its heading', () => {
    expect(sectionNotes(changelog, '2.0.0')).toBe('### Added\n\n- Docker image.');
    expect(sectionNotes(changelog, 'Unreleased')).toBe('### Fixed\n\n- Something broken (#30).');
  });

  it('stops the last section before the link definitions', () => {
    expect(sectionNotes(changelog, '1.0.0')).toBe('First version.');
  });

  it('throws when the section does not exist', () => {
    expect(() => sectionNotes(changelog, '3.0.0')).toThrow('no "## [3.0.0]" section');
  });
});

describe('releaseChangelog', () => {
  it('moves the unreleased notes into a dated section and updates the links', () => {
    expect(releaseChangelog(changelog, '2.0.1', '2027-01-05')).toBe(`# Changelog

Intro text.

## [Unreleased]

## [2.0.1] - 2027-01-05

### Fixed

- Something broken (#30).

## [2.0.0] - 2026-12-13

### Added

- Docker image.

## [1.0.0] - 2025-10-19

First version.

[Unreleased]: ${REPO_URL}/compare/v2.0.1...HEAD
[2.0.1]: ${REPO_URL}/releases/tag/v2.0.1
[2.0.0]: ${REPO_URL}/releases/tag/v2.0.0
`);
  });

  it('adds the links when there are none yet', () => {
    const first = '# Changelog\n\n## [Unreleased]\n\n- First release.\n';
    expect(releaseChangelog(first, '2.0.0', '2026-12-14')).toBe(
      '# Changelog\n\n## [Unreleased]\n\n## [2.0.0] - 2026-12-14\n\n- First release.\n\n' +
        `[Unreleased]: ${REPO_URL}/compare/v2.0.0...HEAD\n[2.0.0]: ${REPO_URL}/releases/tag/v2.0.0\n`,
    );
  });

  it('refuses to release without notes', () => {
    const empty = releaseChangelog(changelog, '2.0.1', '2027-01-05');
    expect(() => releaseChangelog(empty, '2.0.2', '2027-01-06')).toThrow('"Unreleased" section in CHANGELOG.md is empty');
  });

  it('refuses a version that already has a section', () => {
    expect(() => releaseChangelog(changelog, '2.0.0', '2027-01-05')).toThrow('already has a section for 2.0.0');
  });

  it('rejects malformed versions and dates', () => {
    expect(() => releaseChangelog(changelog, 'v2.0.1', '2027-01-05')).toThrow('Invalid version');
    expect(() => releaseChangelog(changelog, '2.0.1', '05.01.2027')).toThrow('Invalid date');
  });
});

describe('CHANGELOG.md', () => {
  it('has an "Unreleased" section for the release workflow', () => {
    const actual = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
    expect(() => sectionNotes(actual, 'Unreleased')).not.toThrow();
  });
});

describe('command line', () => {
  it('prints the notes of a version', () => {
    expect(execFileSync('node', [SCRIPT, 'notes', '1.0.0'], { encoding: 'utf8' })).toContain('First version');
  });

  it('fails with a usage message on unknown commands', () => {
    const result = spawnSync('node', [SCRIPT, 'publish'], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Usage: node scripts/changelog.mjs');
  });
});
