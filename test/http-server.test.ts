import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ZigbeeDatabase } from '../src/database.js';
import { SchemaDiscovery } from '../src/schema-discovery.js';
import { createHttpServer, isAuthorized, type HttpServer } from '../src/http-server.js';
import type { MqttListener } from '../src/mqtt-listener.js';
import { plugDevice } from './helpers/fixtures.js';

const API_KEY = 'unit-test-key';

function initializeBody(id = 1) {
  return {
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '1.0.0' } },
  };
}

describe('isAuthorized', () => {
  const req = (authorization?: string) => ({ headers: authorization ? { authorization } : {} }) as express.Request;

  it('accepts the key with or without a (case-insensitive) Bearer prefix', () => {
    expect(isAuthorized(req(`Bearer ${API_KEY}`), API_KEY)).toBe(true);
    expect(isAuthorized(req(`bearer ${API_KEY}`), API_KEY)).toBe(true);
    expect(isAuthorized(req(API_KEY), API_KEY)).toBe(true);
  });

  it('rejects missing, wrong or partial keys', () => {
    expect(isAuthorized(req(), API_KEY)).toBe(false);
    expect(isAuthorized(req('Bearer wrong'), API_KEY)).toBe(false);
    expect(isAuthorized(req(`Bearer ${API_KEY.slice(0, -1)}`), API_KEY)).toBe(false);
    expect(isAuthorized(req(`Bearer ${API_KEY}x`), API_KEY)).toBe(false);
  });

  it('never authorizes when no key is configured', () => {
    expect(isAuthorized(req('Bearer '), '')).toBe(false);
  });
});

describe('createHttpServer (Streamable HTTP sessions)', () => {
  let db: ZigbeeDatabase;
  let http: HttpServer;
  let baseUrl: string;
  const clients: Client[] = [];

  async function start(options: { sessionIdleTimeoutMs?: number; maxSessions?: number } = {}) {
    const mqtt = { publishCommand: vi.fn(async () => {}), isConnected: () => true } as unknown as MqttListener;
    http = createHttpServer({ db, mqtt, baseTopic: 'zigbee2mqtt', apiKey: API_KEY, ...options });
    const server = await http.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  async function connect(): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${API_KEY}` } },
    });
    const client = new Client({ name: 'unit', version: '1.0.0' });
    await client.connect(transport);
    clients.push(client);
    return { client, transport };
  }

  beforeEach(() => {
    db = new ZigbeeDatabase(':memory:');
    new SchemaDiscovery(db).processDevice(plugDevice());
  });

  afterEach(async () => {
    await Promise.allSettled(clients.splice(0).map(c => c.close()));
    await http?.close();
    db.close();
  });

  it('tracks sessions and serves tool calls', async () => {
    await start();
    expect(http.sessionCount()).toBe(0);

    const { client } = await connect();
    expect(http.sessionCount()).toBe(1);

    const result = await client.callTool({ name: 'get_stats', arguments: {} });
    expect(JSON.parse((result.content as Array<{ text: string }>)[0].text).deviceCount).toBe(1);
  });

  it('removes a session when the client terminates it', async () => {
    await start();
    const { transport } = await connect();
    expect(http.sessionCount()).toBe(1);

    await transport.terminateSession();
    await vi.waitFor(() => expect(http.sessionCount()).toBe(0));
  });

  /** Opens a session with plain HTTP requests (no listening GET stream, like a client that went away). */
  async function rawSession(): Promise<string> {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify(initializeBody()),
    });
    expect(res.status).toBe(200);
    await res.text();
    return res.headers.get('mcp-session-id')!;
  }

  it('closes sessions without activity after the idle timeout', async () => {
    await start({ sessionIdleTimeoutMs: 50 });
    const sessionId = await rawSession();
    expect(http.sessionCount()).toBe(1);

    await new Promise(resolve => setTimeout(resolve, 100));
    await http.closeIdleSessions();
    expect(http.sessionCount()).toBe(0);

    // The old session ID is no longer accepted
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${API_KEY}`,
        'Mcp-Session-Id': sessionId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(res.status).toBe(404);
  });

  it('keeps idle sessions while the client listens on its stream, and closes them once it is gone', async () => {
    await start({ sessionIdleTimeoutMs: 50 });
    const { client } = await connect(); // the SDK client keeps a GET stream open for notifications

    await new Promise(resolve => setTimeout(resolve, 100));
    await http.closeIdleSessions();
    expect(http.sessionCount()).toBe(1);

    // Client disappears without terminating the session (closes its streams only)
    await client.close();
    await new Promise(resolve => setTimeout(resolve, 100));
    await http.closeIdleSessions();
    expect(http.sessionCount()).toBe(0);
  });

  it('keeps recently active sessions', async () => {
    await start({ sessionIdleTimeoutMs: 60_000 });
    await connect();
    await http.closeIdleSessions();
    expect(http.sessionCount()).toBe(1);
  });

  it('limits the number of concurrent sessions', async () => {
    await start({ maxSessions: 2 });
    await connect();
    await connect();

    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify(initializeBody()),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: { message: 'Too many open sessions' } });
    expect(http.sessionCount()).toBe(2);
  });

  it('answers invalid JSON with a 400 parse error, not a server error', async () => {
    await start();
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: '{"jsonrpc": "2.0", "id": 1, "method": ',
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ jsonrpc: '2.0', error: { code: -32700 } });
  });

  it('closes all sessions on shutdown', async () => {
    await start();
    await connect();
    await connect();
    expect(http.sessionCount()).toBe(2);

    await http.close();
    expect(http.sessionCount()).toBe(0);
  });
});
