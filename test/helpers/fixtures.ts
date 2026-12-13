import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Z2MDevice } from '../../src/types.js';

export const coordinator: Z2MDevice = {
  ieee_address: '0x0000000000000000',
  friendly_name: 'Coordinator',
  type: 'Coordinator',
  supported: true,
};

/** A dimmable, colour-temperature light (composite "light" expose). */
export function lightDevice(ieee = '0x0000000000000001', name = 'living_room_light', extra: Partial<Z2MDevice> = {}): Z2MDevice {
  return {
    ieee_address: ieee,
    friendly_name: name,
    type: 'Router',
    supported: true,
    definition: {
      model: 'LED1545G12',
      vendor: 'IKEA',
      description: 'TRADFRI bulb E26/E27, white spectrum',
      exposes: [
        {
          type: 'light',
          features: [
            { type: 'binary', name: 'state', property: 'state', access: 7, values: ['ON', 'OFF'] },
            { type: 'numeric', name: 'brightness', property: 'brightness', access: 7, value_min: 0, value_max: 254 },
            { type: 'numeric', name: 'color_temp', property: 'color_temp', access: 7, value_min: 250, value_max: 454, unit: 'mired' },
          ],
        },
        { type: 'numeric', name: 'linkquality', property: 'linkquality', access: 1, unit: 'lqi' },
      ],
    },
    ...extra,
  };
}

/** A battery powered temperature/humidity sensor. */
export function sensorDevice(ieee = '0x0000000000000002', name = 'bathroom_sensor', extra: Partial<Z2MDevice> = {}): Z2MDevice {
  return {
    ieee_address: ieee,
    friendly_name: name,
    type: 'EndDevice',
    supported: true,
    definition: {
      model: 'WSDCGQ11LM',
      vendor: 'Aqara',
      description: 'Temperature, humidity and pressure sensor',
      exposes: [
        { type: 'numeric', name: 'temperature', property: 'temperature', access: 1, unit: '°C' },
        { type: 'numeric', name: 'humidity', property: 'humidity', access: 1, unit: '%' },
        { type: 'numeric', name: 'battery', property: 'battery', access: 1, unit: '%', value_min: 0, value_max: 100 },
        { type: 'enum', name: 'power_mode', property: 'power_mode', access: 1, values: ['battery', 'mains'] },
      ],
    },
    ...extra,
  };
}

/** A simple on/off smart plug. */
export function plugDevice(ieee = '0x0000000000000003', name = 'coffee_plug', extra: Partial<Z2MDevice> = {}): Z2MDevice {
  return {
    ieee_address: ieee,
    friendly_name: name,
    type: 'Router',
    supported: true,
    definition: {
      model: 'E1603',
      vendor: 'IKEA',
      description: 'TRADFRI control outlet',
      exposes: [
        {
          type: 'switch',
          features: [{ type: 'binary', name: 'state', property: 'state', access: 7, values: ['ON', 'OFF'] }],
        },
      ],
    },
    ...extra,
  };
}

/** Creates a temporary directory and returns it with a cleanup function. */
export function makeTempDir(prefix = 'z2m-mcp-test-'): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
