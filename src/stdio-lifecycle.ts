import { fstatSync } from 'node:fs';

/**
 * Whether the end of stdin means that the MCP client has ended the session.
 *
 * True for pipes, sockets, files and terminals. False for /dev/null and similar devices: there stdin was
 * never connected to a client (e.g. `docker run -d` without `-i`, or a systemd service), and the process
 * should keep running to collect device data.
 */
export function stdinEndsSession(fd = 0, isTTY = Boolean(process.stdin.isTTY)): boolean {
  try {
    return !(fstatSync(fd).isCharacterDevice() && !isTTY);
  } catch {
    return true;
  }
}
