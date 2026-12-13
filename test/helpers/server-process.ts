import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

export const SERVER_ENTRY = fileURLToPath(new URL('../../dist/index.js', import.meta.url));

export function assertBuilt(): void {
  if (!existsSync(SERVER_ENTRY)) {
    throw new Error(`${SERVER_ENTRY} not found - run "npm run build" first (npm test does this automatically)`);
  }
}

/** Finds a free TCP port on localhost. */
export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

export interface ServerProcess {
  child: ChildProcess;
  /** Everything the server wrote to stderr so far (logs). */
  output(): string;
  /** Resolves with the exit code once the process has exited. */
  exited: Promise<number | null>;
  stop(): Promise<void>;
}

/** Starts the built server (dist/index.js) with the given environment variables. */
export function startServer(env: Record<string, string>): ServerProcess {
  assertBuilt();
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    env: { PATH: process.env.PATH ?? '', LOG_LEVEL: 'info', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr!.on('data', chunk => (stderr += chunk.toString()));
  child.stdout!.on('data', chunk => (stderr += chunk.toString()));

  const exited = new Promise<number | null>(resolve => child.on('exit', code => resolve(code)));

  return {
    child,
    output: () => stderr,
    exited,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        const timeout = setTimeout(() => child.kill('SIGKILL'), 5_000);
        await exited;
        clearTimeout(timeout);
      }
    },
  };
}

/** Waits until the server output contains `text` (or fails if the process exits first). */
export async function waitForOutput(server: ServerProcess, text: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!server.output().includes(text)) {
    if (server.child.exitCode !== null) {
      throw new Error(`Server exited with code ${server.child.exitCode} before printing "${text}":\n${server.output()}`);
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for "${text}". Output so far:\n${server.output()}`);
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}
