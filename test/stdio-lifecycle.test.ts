import { afterEach, describe, expect, it } from 'vitest';
import { closeSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stdinEndsSession } from '../src/stdio-lifecycle.js';
import { makeTempDir } from './helpers/fixtures.js';

describe('stdinEndsSession', () => {
  const fds: number[] = [];
  const open = (path: string) => {
    const fd = openSync(path, 'r');
    fds.push(fd);
    return fd;
  };

  afterEach(() => {
    fds.splice(0).forEach(fd => closeSync(fd));
  });

  it('is false for /dev/null, where stdin was never connected to a client', () => {
    expect(stdinEndsSession(open('/dev/null'), false)).toBe(false);
  });

  it('is true for a terminal', () => {
    // A TTY is a character device as well, but Ctrl+D there does end the session
    expect(stdinEndsSession(open('/dev/null'), true)).toBe(true);
  });

  it('is true for a regular file (e.g. requests piped in from a file)', () => {
    const tmp = makeTempDir();
    try {
      const file = join(tmp.dir, 'requests.jsonl');
      writeFileSync(file, '');
      expect(stdinEndsSession(open(file), false)).toBe(true);
    } finally {
      tmp.cleanup();
    }
  });

  it('is true if stdin cannot be inspected', () => {
    expect(stdinEndsSession(987_654, false)).toBe(true);
  });
});
