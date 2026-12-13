import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startBroker, type TestBroker } from './helpers/broker.js';
import { coordinator, lightDevice, makeTempDir, sensorDevice } from './helpers/fixtures.js';
import { assertBuilt, SERVER_ENTRY } from './helpers/server-process.js';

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
    expect(client.getServerVersion()).toMatchObject({ name: 'zigbee2mqtt-mcp' });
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
