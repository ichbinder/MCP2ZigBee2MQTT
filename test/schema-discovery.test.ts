import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ZigbeeDatabase } from '../src/database.js';
import { SchemaDiscovery } from '../src/schema-discovery.js';
import { lightDevice, plugDevice, sensorDevice } from './helpers/fixtures.js';

describe('SchemaDiscovery', () => {
  let db: ZigbeeDatabase;
  let discovery: SchemaDiscovery;

  beforeEach(() => {
    db = new ZigbeeDatabase(':memory:');
    discovery = new SchemaDiscovery(db);
  });

  afterEach(() => {
    db.close();
  });

  describe('processDevice', () => {
    it('stores the basic device information from the definition', () => {
      discovery.processDevice(lightDevice());

      expect(db.getDevice('living_room_light')).toMatchObject({
        ieee_address: '0x0000000000000001',
        model: 'LED1545G12',
        vendor: 'IKEA',
        description: 'TRADFRI bulb E26/E27, white spectrum',
        device_type: 'Router',
        disabled: false,
        last_seen: null,
      });
    });

    it('stores the disabled flag from Zigbee2MQTT', () => {
      discovery.processDevice(lightDevice(undefined, undefined, { disabled: true }));
      expect(db.getDevice('living_room_light')?.disabled).toBe(true);
    });

    it('handles devices without a definition (e.g. unsupported or still interviewing)', () => {
      discovery.processDevice({ ieee_address: '0xabc', friendly_name: 'unknown_device', type: 'EndDevice', supported: false });

      expect(db.getDevice('unknown_device')).toMatchObject({ model: null, vendor: null, disabled: false });
      expect(db.getDeviceFields('0xabc')).toEqual([]);
    });

    it('extracts fields with types, ranges, units and enum values', () => {
      discovery.processDevice(lightDevice());
      discovery.processDevice(sensorDevice());

      const light = Object.fromEntries(db.getDeviceFields('0x0000000000000001').map(f => [f.field_name, f]));
      expect(light.state).toMatchObject({ field_type: 'boolean', enum_values: ['ON', 'OFF'] });
      expect(light.brightness).toMatchObject({ field_type: 'number', value_min: 0, value_max: 254 });
      expect(light.color_temp).toMatchObject({ field_type: 'number', unit: 'mired' });

      const sensor = Object.fromEntries(db.getDeviceFields('0x0000000000000002').map(f => [f.field_name, f]));
      expect(sensor.temperature).toMatchObject({ field_type: 'number', unit: '°C' });
      expect(sensor.power_mode).toMatchObject({ field_type: 'enum', enum_values: ['battery', 'mains'] });
    });

    it('derives capabilities from composite exposes and known properties', () => {
      discovery.processDevice(lightDevice());
      discovery.processDevice(sensorDevice());
      discovery.processDevice(plugDevice());

      const types = (ieee: string) => db.getDeviceCapabilities(ieee).map(c => c.capability_type).sort();
      expect(types('0x0000000000000001')).toEqual(['brightness', 'color_temperature', 'light', 'on_off']);
      expect(types('0x0000000000000002')).toEqual(['battery', 'humidity_sensor', 'temperature_sensor']);
      expect(types('0x0000000000000003')).toEqual(['on_off', 'switch']);
    });

    it('translates the access bitmask into readable flags', () => {
      discovery.processDevice(lightDevice());
      discovery.processDevice(sensorDevice());

      const access = (ieee: string, name: string) =>
        db.getDeviceCapabilities(ieee).find(c => c.capability_name === name)?.access;
      expect(access('0x0000000000000001', 'state')).toBe('read,write,publish');
      expect(access('0x0000000000000001', 'light')).toBe('unknown');
      expect(access('0x0000000000000002', 'temperature')).toBe('read');
    });

    it('processes nested composite features as separate fields', () => {
      discovery.processDevice({
        ieee_address: '0xc0',
        friendly_name: 'color_light',
        type: 'Router',
        supported: true,
        definition: {
          model: 'X',
          vendor: 'Y',
          description: 'Z',
          exposes: [
            {
              type: 'composite',
              name: 'color_xy',
              property: 'color',
              features: [
                { type: 'numeric', name: 'x', property: 'x', access: 7 },
                { type: 'numeric', name: 'y', property: 'y', access: 7 },
              ],
            },
          ],
        },
      });

      expect(db.getDeviceFields('0xc0').map(f => f.field_name).sort()).toEqual(['x', 'y']);
    });

    it('is idempotent when the same device is processed again', () => {
      discovery.processDevice(lightDevice());
      const stats = db.getStats();
      discovery.processDevice(lightDevice());
      expect(db.getStats()).toEqual(stats);
    });
  });

  describe('processDeviceState', () => {
    beforeEach(() => {
      discovery.processDevice(sensorDevice());
    });

    it('learns new fields from real state messages', () => {
      discovery.processDeviceState('0x0000000000000002', { temperature: 21.5, device_temperature: 30, voltage: 3005 });

      const names = db.getDeviceFields('0x0000000000000002').map(f => f.field_name);
      expect(names).toContain('device_temperature');
      expect(names).toContain('voltage');
    });

    it('infers types from values and flattens nested objects', () => {
      discovery.processDeviceState('0x0000000000000002', {
        tamper: true,
        mode: 'ON',
        firmware: 'v1.2',
        color: { x: 0.3, y: 0.4 },
      });

      const fields = Object.fromEntries(db.getDeviceFields('0x0000000000000002').map(f => [f.field_name, f.field_type]));
      expect(fields).toMatchObject({
        tamper: 'boolean',
        mode: 'enum',
        firmware: 'string',
        'color.x': 'number',
        'color.y': 'number',
      });
    });

    it('ignores internal fields like linkquality, last_seen and elapsed', () => {
      discovery.processDeviceState('0x0000000000000002', { linkquality: 120, last_seen: 123, elapsed: 5 });

      const names = db.getDeviceFields('0x0000000000000002').map(f => f.field_name);
      expect(names).not.toContain('linkquality');
      expect(names).not.toContain('last_seen');
      expect(names).not.toContain('elapsed');
    });

    it('does not overwrite fields that came from the device definition', () => {
      discovery.processDeviceState('0x0000000000000002', { temperature: 'not-a-number' });

      const temperature = db.getDeviceFields('0x0000000000000002').find(f => f.field_name === 'temperature');
      expect(temperature).toMatchObject({ field_type: 'number', unit: '°C' });
    });
  });
});
