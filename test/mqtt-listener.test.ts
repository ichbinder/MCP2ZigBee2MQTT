import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZigbeeDatabase } from '../src/database.js';
import { MqttListener } from '../src/mqtt-listener.js';
import { startBroker, type TestBroker } from './helpers/broker.js';
import { coordinator, lightDevice, plugDevice, sensorDevice } from './helpers/fixtures.js';

describe('MqttListener', () => {
  let broker: TestBroker;
  let db: ZigbeeDatabase;
  let listener: MqttListener;

  beforeEach(async () => {
    broker = await startBroker();
    db = new ZigbeeDatabase(':memory:');
    listener = new MqttListener({ brokerUrl: broker.url, baseTopic: 'zigbee2mqtt' }, db);
  });

  afterEach(async () => {
    await listener.disconnect();
    db.close();
    await broker.close();
  });

  it('connects to the broker', async () => {
    expect(listener.isConnected()).toBe(false);
    await listener.connect();
    expect(listener.isConnected()).toBe(true);
  });

  it('discovers devices from the retained bridge/devices message and skips the coordinator', async () => {
    await broker.publishRetained('zigbee2mqtt/bridge/devices', [coordinator, lightDevice(), sensorDevice()]);
    await listener.connect();

    await vi.waitFor(() => expect(db.getAllDevices()).toHaveLength(2));
    expect(db.getDevice('Coordinator')).toBeNull();
    expect(db.getDeviceFields('0x0000000000000001').length).toBeGreaterThan(0);
  });

  it('prunes devices that were removed from Zigbee2MQTT', async () => {
    await listener.connect();
    await broker.publish('zigbee2mqtt/bridge/devices', [coordinator, lightDevice(), sensorDevice(), plugDevice()]);
    await vi.waitFor(() => expect(db.getAllDevices()).toHaveLength(3));

    await broker.publish('zigbee2mqtt/bridge/devices', [coordinator, lightDevice(), plugDevice()]);
    await vi.waitFor(() => expect(db.getAllDevices()).toHaveLength(2));
    expect(db.getDevice('bathroom_sensor')).toBeNull();
  });

  it('keeps processing the batch when a single device fails', async () => {
    await listener.connect();
    // friendly_name is NOT NULL in the database, so this device cannot be stored
    const broken = { ...plugDevice(), friendly_name: null };
    await broker.publish('zigbee2mqtt/bridge/devices', [broken, lightDevice(), sensorDevice()]);

    await vi.waitFor(() => expect(db.getAllDevices().map(d => d.friendly_name).sort()).toEqual(['bathroom_sensor', 'living_room_light']));
  });

  it('survives malformed JSON on bridge topics', async () => {
    await listener.connect();
    await broker.publish('zigbee2mqtt/bridge/devices', 'this is not json');
    await broker.publish('zigbee2mqtt/bridge/groups', '{"broken": ');
    await broker.publish('zigbee2mqtt/bridge/devices', [lightDevice()]);

    await vi.waitFor(() => expect(db.getAllDevices()).toHaveLength(1));
    expect(listener.isConnected()).toBe(true);
  });

  it('stores device state, updates last_seen and learns new fields', async () => {
    await broker.publishRetained('zigbee2mqtt/bridge/devices', [sensorDevice()]);
    await listener.connect();
    await vi.waitFor(() => expect(db.getDevice('bathroom_sensor')).not.toBeNull());
    expect(db.getDevice('bathroom_sensor')?.last_seen).toBeNull();

    await broker.publish('zigbee2mqtt/bathroom_sensor', { temperature: 21.5, humidity: 48, voltage: 3005 });

    await vi.waitFor(() => expect(db.getDeviceState('0x0000000000000002')).toEqual({ temperature: 21.5, humidity: 48, voltage: 3005 }));
    expect(db.getDevice('bathroom_sensor')?.last_seen).toBeTypeOf('number');
    expect(db.getDeviceFields('0x0000000000000002').map(f => f.field_name)).toContain('voltage');
  });

  it('ignores state messages for unknown devices and non-JSON payloads', async () => {
    await broker.publishRetained('zigbee2mqtt/bridge/devices', [sensorDevice()]);
    await listener.connect();
    await vi.waitFor(() => expect(db.getDevice('bathroom_sensor')).not.toBeNull());

    await broker.publish('zigbee2mqtt/ghost_device', { state: 'ON' });
    await broker.publish('zigbee2mqtt/bathroom_sensor', 'plain text');
    await broker.publish('zigbee2mqtt/bathroom_sensor', { temperature: 20 });

    await vi.waitFor(() => expect(db.getDeviceState('0x0000000000000002')).toEqual({ temperature: 20 }));
    expect(db.getAllDevices()).toHaveLength(1);
  });

  it('merges availability into the device state', async () => {
    await broker.publishRetained('zigbee2mqtt/bridge/devices', [plugDevice()]);
    await listener.connect();
    await vi.waitFor(() => expect(db.getDevice('coffee_plug')).not.toBeNull());

    await broker.publish('zigbee2mqtt/coffee_plug', { state: 'ON' });
    await vi.waitFor(() => expect(db.getDeviceState('0x0000000000000003')).toEqual({ state: 'ON' }));

    await broker.publish('zigbee2mqtt/coffee_plug/availability', { state: 'offline' });
    await vi.waitFor(() => expect(db.getDeviceState('0x0000000000000003')).toEqual({ state: 'ON', availability: 'offline' }));
  });

  it('stores groups from bridge/groups', async () => {
    await broker.publishRetained('zigbee2mqtt/bridge/groups', [
      { id: 1, friendly_name: 'living_room', members: [{ ieee_address: '0x0000000000000001', endpoint: 1 }], scenes: [] },
    ]);
    await listener.connect();

    await vi.waitFor(() => expect(db.getAllGroups()).toMatchObject([{ id: 1, friendly_name: 'living_room' }]));

    await broker.publish('zigbee2mqtt/bridge/groups', []);
    await vi.waitFor(() => expect(db.getAllGroups()).toEqual([]));
  });

  it('publishes commands to <baseTopic>/<device>/set', async () => {
    await listener.connect();
    await listener.publishCommand('coffee_plug', { state: 'TOGGLE' });

    await vi.waitFor(() =>
      expect(broker.received).toContainEqual({ topic: 'zigbee2mqtt/coffee_plug/set', payload: '{"state":"TOGGLE"}' })
    );
  });

  it('rejects commands while not connected', async () => {
    await expect(listener.publishCommand('coffee_plug', { state: 'ON' })).rejects.toThrow('MQTT client not connected');
  });

  it('respects a custom base topic', async () => {
    await listener.disconnect();
    listener = new MqttListener({ brokerUrl: broker.url, baseTopic: 'z2m-home' }, db);

    await broker.publishRetained('zigbee2mqtt/bridge/devices', [sensorDevice()]);
    await broker.publishRetained('z2m-home/bridge/devices', [lightDevice()]);
    await listener.connect();

    await vi.waitFor(() => expect(db.getAllDevices().map(d => d.friendly_name)).toEqual(['living_room_light']));

    await listener.publishCommand('living_room_light', { state: 'ON' });
    await vi.waitFor(() => expect(broker.received.map(m => m.topic)).toContain('z2m-home/living_room_light/set'));
  });

  it('rejects the initial connect when the broker is unreachable', async () => {
    const port = broker.port;
    await broker.close();
    const unreachable = new MqttListener({ brokerUrl: `mqtt://127.0.0.1:${port}`, baseTopic: 'zigbee2mqtt' }, db);

    await expect(unreachable.connect()).rejects.toThrow();
    await unreachable.disconnect();

    // afterEach closes the broker again; give it a fresh one so cleanup works
    broker = await startBroker();
  });
});
