import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startBroker, type TestBroker } from './helpers/broker.js';
import { coordinator, lightDevice, makeTempDir, plugDevice } from './helpers/fixtures.js';
import { freePort, startServer, waitForOutput, type ServerProcess } from './helpers/server-process.js';

const API_KEY = 'e2e-test-key-0123456789';
const HTTP_CLIENT = fileURLToPath(new URL('../http-client.js', import.meta.url));

/** SSE transport options that send the given Authorization header on GET /sse and POST /messages. */
function authOptions(authorization: string) {
  return {
    eventSourceInit: {
      fetch: (url: string | URL, init?: RequestInit) =>
        fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string>), Authorization: authorization } }),
    },
    requestInit: { headers: { Authorization: authorization } },
  };
}

describe('HTTP mode (end-to-end)', () => {
  describe('startup', () => {
    it('refuses to start without API_KEY', async () => {
      const tmp = makeTempDir();
      let server: ServerProcess | undefined;
      try {
        server = startServer({
          TRANSPORT_MODE: 'http',
          HTTP_PORT: String(await freePort()),
          DB_PATH: join(tmp.dir, 'db.sqlite'),
          MQTT_BROKER_URL: 'mqtt://127.0.0.1:1',
        });
        expect(await server.exited).toBe(1);
        expect(server.output()).toContain('API_KEY must be set when TRANSPORT_MODE=http');
      } finally {
        await server?.stop();
        tmp.cleanup();
      }
    });

    it('exits with an error when the HTTP port is already in use', async () => {
      const tmp = makeTempDir();
      const broker = await startBroker();
      const port = await freePort();
      // Occupy the port the same way Express binds it (all interfaces)
      const blocker = createServer();
      await new Promise<void>(resolve => blocker.listen(port, resolve));
      let server: ServerProcess | undefined;
      try {
        server = startServer({
          TRANSPORT_MODE: 'http',
          HTTP_PORT: String(port),
          API_KEY,
          DB_PATH: join(tmp.dir, 'db.sqlite'),
          MQTT_BROKER_URL: broker.url,
        });
        expect(await server.exited).toBe(1);
        expect(server.output()).toContain('EADDRINUSE');
        expect(server.output()).not.toContain('HTTP Server listening');
      } finally {
        await server?.stop();
        await new Promise<void>(resolve => blocker.close(() => resolve()));
        await broker.close();
        tmp.cleanup();
      }
    });
  });

  describe('with a running server', () => {
    let broker: TestBroker;
    let server: ServerProcess;
    let baseUrl: string;
    let tmp: ReturnType<typeof makeTempDir>;
    const clients: Client[] = [];

    async function connectClient(name: string, authorization = `Bearer ${API_KEY}`): Promise<Client> {
      const client = new Client({ name, version: '1.0.0' });
      await client.connect(new SSEClientTransport(new URL(`${baseUrl}/sse`), authOptions(authorization)));
      clients.push(client);
      return client;
    }

    async function connectStreamable(
      name: string,
      authorization = `Bearer ${API_KEY}`
    ): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
      const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: authorization } },
      });
      const client = new Client({ name, version: '1.0.0' });
      await client.connect(transport);
      clients.push(client);
      return { client, transport };
    }

    /** Raw POST /mcp with the headers a Streamable HTTP client sends. */
    function postMcp(body: unknown, headers: Record<string, string> = {}) {
      return fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
        body: JSON.stringify(body),
      });
    }

    const initializeRequest = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '1.0.0' } },
    };

    beforeAll(async () => {
      tmp = makeTempDir();
      broker = await startBroker();
      await broker.publishRetained('zigbee2mqtt/bridge/devices', [coordinator, lightDevice(), plugDevice()]);

      const port = await freePort();
      baseUrl = `http://127.0.0.1:${port}`;
      server = startServer({
        TRANSPORT_MODE: 'http',
        HTTP_PORT: String(port),
        API_KEY,
        DB_PATH: join(tmp.dir, 'db.sqlite'),
        MQTT_BROKER_URL: broker.url,
      });
      await waitForOutput(server, 'HTTP Server listening');
    });

    afterAll(async () => {
      await Promise.allSettled(clients.map(c => c.close()));
      await server?.stop();
      await broker?.close();
      tmp?.cleanup();
    });

    it('serves /health without authentication', async () => {
      const res = await fetch(`${baseUrl}/health`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ status: 'ok', mqtt_connected: true, deviceCount: 2 });
    });

    it('rejects SSE connections without or with a wrong API key', async () => {
      expect((await fetch(`${baseUrl}/sse`)).status).toBe(401);
      expect((await fetch(`${baseUrl}/sse`, { headers: { Authorization: 'Bearer wrong' } })).status).toBe(401);
      expect((await fetch(`${baseUrl}/sse`, { headers: { Authorization: `Bearer ${API_KEY}x` } })).status).toBe(401);
    });

    it('rejects POST /messages without the API key', async () => {
      const res = await fetch(`${baseUrl}/messages?sessionId=whatever`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      expect(res.status).toBe(401);
    });

    it('returns 400 for an unknown session', async () => {
      const res = await fetch(`${baseUrl}/messages?sessionId=unknown`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      expect(res.status).toBe(400);
    });

    it('completes the MCP handshake and calls tools', async () => {
      const client = await connectClient('single');
      const { tools } = await client.listTools();
      expect(tools.length).toBe(11);

      const result = await client.callTool({ name: 'list_devices', arguments: {} });
      const devices = JSON.parse((result.content as Array<{ text: string }>)[0].text);
      expect(devices.map((d: any) => d.friendly_name)).toEqual(['coffee_plug', 'living_room_light']);
    });

    it('accepts a lowercase "bearer" prefix and the bare key', async () => {
      await expect(connectClient('lowercase', `bearer ${API_KEY}`)).resolves.toBeDefined();
      await expect(connectClient('bare', API_KEY)).resolves.toBeDefined();
    });

    it('serves several concurrent clients without crashing (regression)', async () => {
      const [a, b, c] = await Promise.all([connectClient('a'), connectClient('b'), connectClient('c')]);
      const results = await Promise.all([a, b, c].map(cl => cl.callTool({ name: 'get_stats', arguments: {} })));
      for (const r of results) {
        expect(JSON.parse((r.content as Array<{ text: string }>)[0].text).deviceCount).toBe(2);
      }

      // First client keeps working after the others connected
      await expect(a.listTools()).resolves.toBeDefined();
      expect(server.child.exitCode).toBeNull();
    });

    it('allows reconnecting after a client disconnects', async () => {
      const first = await connectClient('reconnect-1');
      await first.close();

      const second = await connectClient('reconnect-2');
      await expect(second.callTool({ name: 'get_stats', arguments: {} })).resolves.toBeDefined();
    });

    it('sends device commands to MQTT', async () => {
      const client = await connectClient('commander');
      await client.callTool({ name: 'send_command', arguments: { device: 'coffee_plug', command: { state: 'ON' } } });

      await vi.waitFor(() =>
        expect(broker.received).toContainEqual({ topic: 'zigbee2mqtt/coffee_plug/set', payload: '{"state":"ON"}' })
      );
    });

    describe('Streamable HTTP (/mcp)', () => {
      it('completes the MCP handshake and calls tools', async () => {
        const { client, transport } = await connectStreamable('streamable');
        expect(transport.sessionId).toMatch(/^[0-9a-f-]{36}$/);

        const { tools } = await client.listTools();
        expect(tools.length).toBe(11);

        const result = await client.callTool({ name: 'list_devices', arguments: {} });
        const devices = JSON.parse((result.content as Array<{ text: string }>)[0].text);
        expect(devices.map((d: any) => d.friendly_name)).toEqual(['coffee_plug', 'living_room_light']);
      });

      it('requires the API key for POST, GET and DELETE', async () => {
        expect((await postMcp(initializeRequest)).status).toBe(401);
        expect((await postMcp(initializeRequest, { Authorization: 'Bearer wrong' })).status).toBe(401);
        expect((await fetch(`${baseUrl}/mcp`, { headers: { Accept: 'text/event-stream' } })).status).toBe(401);
        expect((await fetch(`${baseUrl}/mcp`, { method: 'DELETE' })).status).toBe(401);
        await expect(connectStreamable('wrong-key', 'Bearer wrong')).rejects.toThrow();
      });

      it('rejects requests without a session that are not an initialize request', async () => {
        const res = await postMcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { Authorization: `Bearer ${API_KEY}` });
        expect(res.status).toBe(400);
      });

      it('returns 404 for unknown sessions', async () => {
        const res = await postMcp(
          { jsonrpc: '2.0', id: 1, method: 'tools/list' },
          { Authorization: `Bearer ${API_KEY}`, 'Mcp-Session-Id': 'does-not-exist' }
        );
        expect(res.status).toBe(404);
      });

      it('ends a session when the client terminates it', async () => {
        const { transport } = await connectStreamable('terminating');
        const sessionId = transport.sessionId!;
        await transport.terminateSession();

        const res = await postMcp(
          { jsonrpc: '2.0', id: 2, method: 'tools/list' },
          { Authorization: `Bearer ${API_KEY}`, 'Mcp-Session-Id': sessionId }
        );
        expect(res.status).toBe(404);
      });

      it('exposes the session ID header to browser clients (CORS)', async () => {
        const res = await postMcp(initializeRequest, {
          Authorization: `Bearer ${API_KEY}`,
          Origin: 'http://example.test',
        });
        expect(res.status).toBe(200);
        expect(res.headers.get('mcp-session-id')).toBeTruthy();
        expect(res.headers.get('access-control-expose-headers')?.toLowerCase()).toContain('mcp-session-id');
        await res.text();
      });

      it('sends device commands to MQTT', async () => {
        const { client } = await connectStreamable('streamable-commander');
        await client.callTool({ name: 'send_command', arguments: { device: 'living_room_light', command: { brightness: 42 } } });

        await vi.waitFor(() =>
          expect(broker.received).toContainEqual({ topic: 'zigbee2mqtt/living_room_light/set', payload: '{"brightness":42}' })
        );
      });

      it('serves Streamable HTTP and SSE clients at the same time', async () => {
        const [streamA, streamB, sseA, sseB] = await Promise.all([
          connectStreamable('mix-stream-a').then(c => c.client),
          connectStreamable('mix-stream-b').then(c => c.client),
          connectClient('mix-sse-a'),
          connectClient('mix-sse-b'),
        ]);
        const results = await Promise.all(
          [streamA, streamB, sseA, sseB].map(c => c.callTool({ name: 'get_stats', arguments: {} }))
        );
        for (const r of results) {
          expect(JSON.parse((r.content as Array<{ text: string }>)[0].text).deviceCount).toBe(2);
        }
      });
    });

    it('http-client.js bridges a stdio MCP client to the HTTP server', async () => {
      const client = new Client({ name: 'bridge-test', version: '1.0.0' });
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [HTTP_CLIENT],
          env: { MCP_SERVER_URL: baseUrl, MCP_API_KEY: API_KEY },
          stderr: 'pipe',
        })
      );
      clients.push(client);

      const result = await client.callTool({ name: 'list_devices', arguments: {} });
      const devices = JSON.parse((result.content as Array<{ text: string }>)[0].text);
      expect(devices.map((d: any) => d.friendly_name)).toEqual(['coffee_plug', 'living_room_light']);
    });

    it('http-client.js fails cleanly with a wrong API key', async () => {
      const client = new Client({ name: 'bridge-wrong-key', version: '1.0.0' });
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [HTTP_CLIENT],
        env: { MCP_SERVER_URL: baseUrl, MCP_API_KEY: 'wrong' },
        stderr: 'pipe',
      });
      await expect(client.connect(transport)).rejects.toThrow();
      await client.close();
    });

    it('is still running after all of the above', () => {
      expect(server.child.exitCode).toBeNull();
      expect(server.output()).not.toContain('Already connected to a transport');
    });
  });
});
