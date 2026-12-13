import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ZigbeeDatabase } from '../src/database.js';
import { SchemaDiscovery } from '../src/schema-discovery.js';
import { ZigbeeMcpServer } from '../src/mcp-server.js';
import type { MqttListener } from '../src/mqtt-listener.js';
import { lightDevice, plugDevice, sensorDevice } from './helpers/fixtures.js';
import pkg from '../package.json' with { type: 'json' };

const EXPECTED_TOOLS = [
  'list_devices',
  'list_groups',
  'get_device_info',
  'find_devices',
  'get_device_state',
  'send_command',
  'find_by_capability',
  'get_integration_info',
  'get_stats',
  'get_device_documentation',
  'get_recent_devices',
];

describe('ZigbeeMcpServer tools', () => {
  let db: ZigbeeDatabase;
  let client: Client;
  let publishCommand: ReturnType<typeof vi.fn>;

  /** Calls a tool and returns its text content (parsed as JSON when possible). */
  async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ type: string; text: string }>)[0].text;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  beforeEach(async () => {
    db = new ZigbeeDatabase(':memory:');
    const discovery = new SchemaDiscovery(db);
    discovery.processDevice(lightDevice());
    discovery.processDevice(sensorDevice(undefined, undefined, { disabled: true }));
    discovery.processDevice(plugDevice());
    db.updateDeviceState('0x0000000000000001', { state: 'ON', brightness: 200 });
    db.replaceGroups([{ id: 1, friendly_name: 'living_room', members: [{ ieee_address: '0x0000000000000001', endpoint: 1 }] }]);

    publishCommand = vi.fn(async () => {});
    const mqtt = { publishCommand, isConnected: () => true } as unknown as MqttListener;

    const server = new ZigbeeMcpServer(db, mqtt, 'zigbee2mqtt');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    db.close();
    vi.unstubAllGlobals();
  });

  it('identifies itself during initialize', () => {
    expect(client.getServerVersion()).toMatchObject({ name: 'zigbee2mqtt-mcp', version: pkg.version });
    expect(client.getServerCapabilities()?.tools).toBeDefined();
  });

  it('lists all tools with an input schema', async () => {
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name).sort()).toEqual([...EXPECTED_TOOLS].sort());
    for (const tool of tools) {
      expect(tool.description, tool.name).toBeTruthy();
      expect(tool.inputSchema.type, tool.name).toBe('object');
    }
  });

  it('declares all four annotation hints on every tool', async () => {
    const { tools } = await client.listTools();
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toMatchObject({
        readOnlyHint: expect.any(Boolean),
        destructiveHint: expect.any(Boolean),
        idempotentHint: expect.any(Boolean),
        openWorldHint: expect.any(Boolean),
        title: expect.any(String),
      });
    }
  });

  it('marks only send_command as changing state, and only it and the documentation lookup as reaching out', async () => {
    const expected: Record<string, object> = {
      send_command: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      // fetches the device page from zigbee2mqtt.io
      get_device_documentation: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    };
    const databaseRead = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
    const { tools } = await client.listTools();
    for (const tool of tools) {
      const { title: _title, ...hints } = tool.annotations ?? {};
      expect(hints, tool.name).toEqual(expected[tool.name] ?? databaseRead);
    }
  });

  it('list_devices returns all devices including the disabled flag', async () => {
    const devices = await call('list_devices');
    expect(devices.map((d: any) => d.friendly_name)).toEqual(['bathroom_sensor', 'coffee_plug', 'living_room_light']);
    expect(devices.find((d: any) => d.friendly_name === 'bathroom_sensor')).toMatchObject({
      ieee_address: '0x0000000000000002',
      model: 'WSDCGQ11LM',
      vendor: 'Aqara',
      type: 'EndDevice',
      disabled: true,
    });
    expect(devices.find((d: any) => d.friendly_name === 'coffee_plug').disabled).toBe(false);
  });

  it('list_groups returns groups with their members', async () => {
    const groups = await call('list_groups');
    expect(groups).toMatchObject([{ id: 1, friendly_name: 'living_room', members: [{ ieee_address: '0x0000000000000001' }] }]);
  });

  it('get_device_info returns fields, capabilities and current state (by name or IEEE)', async () => {
    const byName = await call('get_device_info', { device: 'living_room_light' });
    const byIeee = await call('get_device_info', { device: '0x0000000000000001' });

    expect(byName).toEqual(byIeee);
    expect(byName).toMatchObject({
      friendly_name: 'living_room_light',
      model: 'LED1545G12',
      disabled: false,
      current_state: { state: 'ON', brightness: 200 },
    });
    expect(byName.capabilities).toEqual(expect.arrayContaining(['light', 'on_off', 'brightness', 'color_temperature']));
    expect(byName.fields).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'brightness', type: 'number', min: 0, max: 254 })]));
  });

  it('get_device_info reports unknown devices', async () => {
    expect(await call('get_device_info', { device: 'nope' })).toBe('Error: Device not found: nope');
  });

  it('find_devices searches name, model and description', async () => {
    expect((await call('find_devices', { query: 'plug' })).map((d: any) => d.friendly_name)).toEqual(['coffee_plug']);
    expect((await call('find_devices', { query: 'Temperature' })).map((d: any) => d.friendly_name)).toEqual(['bathroom_sensor']);
    expect(await call('find_devices', { query: 'nothing' })).toEqual([]);
  });

  it('get_device_state returns the stored state or an empty object', async () => {
    expect(await call('get_device_state', { device: 'living_room_light' })).toEqual({ state: 'ON', brightness: 200 });
    expect(await call('get_device_state', { device: 'coffee_plug' })).toEqual({});
    expect(await call('get_device_state', { device: 'nope' })).toBe('Error: Device not found: nope');
  });

  it('send_command publishes via MQTT using the friendly name', async () => {
    const text = await call('send_command', { device: '0x0000000000000003', command: { state: 'ON' } });

    expect(publishCommand).toHaveBeenCalledWith('coffee_plug', { state: 'ON' });
    expect(text).toBe('Command sent to coffee_plug: {"state":"ON"}');
  });

  it('send_command does not publish for unknown devices', async () => {
    expect(await call('send_command', { device: 'nope', command: { state: 'ON' } })).toBe('Error: Device not found: nope');
    expect(publishCommand).not.toHaveBeenCalled();
  });

  it('send_command reports MQTT errors', async () => {
    publishCommand.mockRejectedValueOnce(new Error('MQTT client not connected'));
    expect(await call('send_command', { device: 'coffee_plug', command: { state: 'ON' } })).toBe('Error: MQTT client not connected');
  });

  it('find_by_capability finds devices by capability type', async () => {
    expect((await call('find_by_capability', { capability: 'on_off' })).map((d: any) => d.friendly_name)).toEqual(['coffee_plug', 'living_room_light']);
    expect((await call('find_by_capability', { capability: 'temperature_sensor' })).map((d: any) => d.friendly_name)).toEqual(['bathroom_sensor']);
    expect(await call('find_by_capability', { capability: 'teleport' })).toEqual([]);
  });

  it('get_integration_info builds MQTT topics and example commands', async () => {
    const info = await call('get_integration_info', { device: 'living_room_light' });
    expect(info).toMatchObject({
      device: 'living_room_light',
      mqtt_topic_get: 'zigbee2mqtt/living_room_light',
      mqtt_topic_set: 'zigbee2mqtt/living_room_light/set',
      available_commands: {
        turn_on: { state: 'ON' },
        turn_off: { state: 'OFF' },
        toggle: { state: 'TOGGLE' },
        set_brightness: { brightness: 128 },
        set_color_temp: { color_temp: 300 },
      },
    });

    const sensor = await call('get_integration_info', { device: 'bathroom_sensor' });
    expect(sensor.available_commands).toEqual({});
  });

  it('get_stats returns counts', async () => {
    const stats = await call('get_stats');
    expect(stats.deviceCount).toBe(3);
    expect(stats.fieldCount).toBeGreaterThan(0);
    expect(stats.capabilityCount).toBeGreaterThan(0);
  });

  it('get_recent_devices defaults to 7 days', async () => {
    const recent = await call('get_recent_devices');
    expect(recent).toMatchObject({ days_ago: 7, device_count: 3 });

    const custom = await call('get_recent_devices', { days: 1 });
    expect(custom.days_ago).toBe(1);
  });

  it('get_device_documentation includes parsed zigbee2mqtt.io content when available', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        '<html><head><title>IKEA LED1545G12 | Zigbee2MQTT</title></head><body>' +
          '<h2>Description</h2><p>TRADFRI bulb &amp; more</p><h2>Exposes</h2></body></html>',
        { status: 200 }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const doc = await call('get_device_documentation', { device: 'living_room_light' });

    expect(fetchMock).toHaveBeenCalledWith('https://www.zigbee2mqtt.io/devices/LED1545G12.html');
    expect(doc).toMatchObject({
      device: 'living_room_light',
      model: 'LED1545G12',
      documentation_url: 'https://www.zigbee2mqtt.io/devices/LED1545G12.html',
      zigbee2mqtt_documentation: { page_title: 'IKEA LED1545G12 | Zigbee2MQTT', description: 'TRADFRI bulb & more' },
    });
  });

  it('get_device_documentation falls back to local data when the website is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));

    const doc = await call('get_device_documentation', { device: 'coffee_plug' });
    expect(doc).toMatchObject({ device: 'coffee_plug', model: 'E1603', vendor: 'IKEA' });
    expect(doc.device_info.capabilities).toEqual(expect.arrayContaining(['on_off']));
    expect(doc.zigbee2mqtt_documentation).toBeUndefined();
  });

  it('reports unknown tools', async () => {
    expect(await call('self_destruct')).toBe('Error: Unknown tool: self_destruct');
  });

  it('marks failed tool calls with isError so clients can tell them apart from results', async () => {
    const failures: Array<[string, Record<string, unknown>]> = [
      ['get_device_info', { device: 'nope' }],
      ['get_device_state', { device: 'nope' }],
      ['send_command', { device: 'nope', command: { state: 'ON' } }],
      ['get_integration_info', { device: 'nope' }],
      ['get_device_documentation', { device: 'nope' }],
      ['self_destruct', {}],
    ];
    for (const [name, args] of failures) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, name).toBe(true);
    }

    publishCommand.mockRejectedValueOnce(new Error('MQTT client not connected'));
    const mqttFailure = await client.callTool({ name: 'send_command', arguments: { device: 'coffee_plug', command: { state: 'ON' } } });
    expect(mqttFailure.isError).toBe(true);
  });

  it('does not set isError on successful tool calls', async () => {
    for (const name of ['list_devices', 'list_groups', 'get_stats', 'get_recent_devices']) {
      const result = await client.callTool({ name, arguments: {} });
      expect(result.isError, name).toBeFalsy();
    }
    const command = await client.callTool({ name: 'send_command', arguments: { device: 'coffee_plug', command: { state: 'ON' } } });
    expect(command.isError).toBeFalsy();
  });
});
