import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startBroker, type TestBroker } from './helpers/broker.js';
import { coordinator, lightDevice, makeTempDir, sensorDevice } from './helpers/fixtures.js';
import {
  assertBuilt,
  exitWithin,
  SERVER_ENTRY,
  startServer,
  waitForOutput,
  type ServerProcess,
} from './helpers/server-process.js';
import pkg from '../package.json' with { type: 'json' };

describe('stdio mode (end-to-end)', () => {
  let broker: TestBroker;
  let tmp: ReturnType<typeof makeTempDir>;
  let client: Client;

  beforeAll(async () => {
    assertBuilt();
    tmp = makeTempDir();
    broker = await startBroker();
    await broker.publishRetained('zigbee2mqtt/bridge/devices', [coordinator, lightDevice(), sensorDevice()]);
    await broker.publishRetained('zigbee2mqtt/living_room_light', { state: 'ON', brightness: 80 });

    // No API_KEY: stdio mode must not require one
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_ENTRY],
      env: {
        MQTT_BROKER_URL: broker.url,
        DB_PATH: join(tmp.dir, 'db.sqlite'),
        LOG_LEVEL: 'silent',
      },
      stderr: 'pipe',
    });
    client = new Client({ name: 'stdio-test', version: '1.0.0' });
    await client.connect(transport);
  });

  afterAll(async () => {
    await client?.close();
    await broker?.close();
    tmp?.cleanup();
  });

  it('completes the MCP handshake without an API key', () => {
    expect(client.getServerVersion()).toMatchObject({ name: 'zigbee2mqtt-mcp', version: pkg.version });
  });

  it('lists tools', async () => {
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name)).toContain('list_devices');
  });

  it('returns devices and retained state discovered via MQTT', async () => {
    const devices = await client.callTool({ name: 'list_devices', arguments: {} });
    const list = JSON.parse((devices.content as Array<{ text: string }>)[0].text);
    expect(list.map((d: any) => d.friendly_name)).toEqual(['bathroom_sensor', 'living_room_light']);

    const state = await client.callTool({ name: 'get_device_state', arguments: { device: 'living_room_light' } });
    expect(JSON.parse((state.content as Array<{ text: string }>)[0].text)).toEqual({ state: 'ON', brightness: 80 });
  });
});

// MCP lifecycle for stdio: the client ends a session by closing the server's stdin and expects the
// server to exit. This matters for `docker exec -i`, where the client cannot signal the process in the
// container; a server that ignores the closed stdin is left behind with its own MQTT connection.
describe('stdio mode shutdown', () => {
  let broker: TestBroker;
  let tmp: ReturnType<typeof makeTempDir>;
  let server: ServerProcess | undefined;

  const env = (name: string) => ({ MQTT_BROKER_URL: broker.url, DB_PATH: join(tmp.dir, `${name}.sqlite`) });

  beforeAll(async () => {
    tmp = makeTempDir();
    broker = await startBroker();
    await broker.publishRetained('zigbee2mqtt/bridge/devices', [coordinator, lightDevice(), sensorDevice()]);
  });

  afterEach(async () => {
    await server?.stop();
    server = undefined;
  });

  afterAll(async () => {
    await broker?.close();
    tmp?.cleanup();
  });

  it('exits when the client closes stdin', async () => {
    server = startServer(env('closed'), { stdin: 'pipe' });
    await waitForOutput(server, 'MCP Server ready');

    server.child.stdin!.end();

    expect(await exitWithin(server, 5_000)).toBe(0);
  });

  it('answers requests that arrive right before stdin closes, then exits', async () => {
    server = startServer(env('pending'), { stdin: 'pipe' });
    const messages = [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'pipe', version: '1.0.0' } },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_devices', arguments: {} } },
      // send_command waits for the broker's PUBACK (QoS 1), so its answer comes last
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'send_command', arguments: { device: 'living_room_light', command: { state: 'OFF' } } },
      },
    ];
    // Like `cat requests.jsonl | node dist/index.js`: everything is written and stdin is closed at once.
    server.child.stdin!.end(messages.map(m => JSON.stringify(m) + '\n').join(''));

    expect(await exitWithin(server, 10_000)).toBe(0);
    const responses = server
      .stdout()
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(responses.map(r => r.id)).toEqual([1, 2, 3]);
    const devices = JSON.parse(responses[1].result.content[0].text);
    expect(devices.map((d: any) => d.friendly_name)).toEqual(['bathroom_sensor', 'living_room_light']);
    expect(responses[2].result.isError).toBeUndefined();
    expect(broker.received).toContainEqual({ topic: 'zigbee2mqtt/living_room_light/set', payload: '{"state":"OFF"}' });
  });

  it('keeps running and collecting data when stdin is /dev/null', async () => {
    // e.g. `docker run -d` without -i, or a systemd service: stdin was never connected to a client
    server = startServer(env('devnull'));
    await waitForOutput(server, 'MCP Server ready');

    expect(await exitWithin(server, 1_500)).toBe('timeout');
  });
});
