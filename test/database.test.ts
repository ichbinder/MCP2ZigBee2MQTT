import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { ZigbeeDatabase } from '../src/database.js';
import { makeTempDir } from './helpers/fixtures.js';

const lamp = { ieee_address: '0x01', friendly_name: 'lamp', model: 'M1', vendor: 'V1', description: 'Ceiling lamp', device_type: 'Router', disabled: false };
const plug = { ieee_address: '0x02', friendly_name: 'plug', model: 'M2', vendor: 'V2', description: 'Smart plug', device_type: 'Router', disabled: false };

describe('ZigbeeDatabase', () => {
  let db: ZigbeeDatabase;

  beforeEach(() => {
    db = new ZigbeeDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  describe('devices', () => {
    it('starts empty', () => {
      expect(db.getAllDevices()).toEqual([]);
      expect(db.getStats()).toEqual({ deviceCount: 0, fieldCount: 0, capabilityCount: 0 });
    });

    it('stores a device and finds it by IEEE address or friendly name', () => {
      db.upsertDevice(lamp);

      const byIeee = db.getDevice('0x01');
      const byName = db.getDevice('lamp');
      expect(byIeee).toMatchObject({ ...lamp, disabled: false });
      expect(byName).toEqual(byIeee);
      expect(byIeee?.created_at).toBeTypeOf('number');
      expect(byIeee?.updated_at).toBeTypeOf('number');
    });

    it('returns null for unknown devices', () => {
      expect(db.getDevice('does-not-exist')).toBeNull();
    });

    it('returns disabled as a boolean and updates it on later upserts', () => {
      db.upsertDevice({ ...lamp, disabled: true });
      expect(db.getDevice('lamp')?.disabled).toBe(true);

      db.upsertDevice({ ...lamp, disabled: false });
      expect(db.getDevice('lamp')?.disabled).toBe(false);
    });

    it('updates metadata on re-upsert but keeps created_at', () => {
      db.upsertDevice(lamp);
      const before = db.getDevice('lamp')!;

      db.upsertDevice({ ...lamp, model: 'M1-v2', description: 'Updated' });
      const after = db.getDevice('lamp')!;

      expect(after.model).toBe('M1-v2');
      expect(after.description).toBe('Updated');
      expect(after.created_at).toBe(before.created_at);
      expect(db.getAllDevices()).toHaveLength(1);
    });

    it('lists devices ordered by friendly name', () => {
      db.upsertDevice(plug);
      db.upsertDevice(lamp);
      expect(db.getAllDevices().map(d => d.friendly_name)).toEqual(['lamp', 'plug']);
    });

    it('searches by friendly name, model and description', () => {
      db.upsertDevice(lamp);
      db.upsertDevice(plug);

      expect(db.searchDevices('lam').map(d => d.friendly_name)).toEqual(['lamp']);
      expect(db.searchDevices('M2').map(d => d.friendly_name)).toEqual(['plug']);
      expect(db.searchDevices('Ceiling').map(d => d.friendly_name)).toEqual(['lamp']);
      expect(db.searchDevices('nothing-matches')).toEqual([]);
    });

    it('does not fake last_seen: it stays null until a real message arrives', () => {
      db.upsertDevice(lamp);
      expect(db.getDevice('lamp')?.last_seen).toBeNull();

      db.updateDeviceLastSeen('0x01');
      const seen = db.getDevice('lamp')?.last_seen;
      expect(seen).toBeTypeOf('number');

      // A later bridge/devices sync (without last_seen) must not reset it
      db.upsertDevice(lamp);
      expect(db.getDevice('lamp')?.last_seen).toBe(seen);
    });

    it('handles a friendly name moving to another device (rename / re-pair)', () => {
      db.upsertDevice(lamp);
      // A new device takes over the name "lamp"
      expect(() => db.upsertDevice({ ...lamp, ieee_address: '0x99' })).not.toThrow();

      expect(db.getDevice('lamp')?.ieee_address).toBe('0x99');
      expect(db.getDevice('0x01')).toBeNull();
    });

    it('handles two devices swapping their friendly names', () => {
      db.upsertDevice(lamp);
      db.upsertDevice(plug);

      // Same batch order as a bridge/devices message after the swap
      db.upsertDevice({ ...lamp, friendly_name: 'plug' });
      db.upsertDevice({ ...plug, friendly_name: 'lamp' });

      expect(db.getDevice('0x01')?.friendly_name).toBe('plug');
      expect(db.getDevice('0x02')?.friendly_name).toBe('lamp');
      expect(db.getAllDevices()).toHaveLength(2);
    });

    it('lists devices created within the last N days', () => {
      db.upsertDevice(lamp);
      expect(db.getRecentDevices(7).map(d => d.friendly_name)).toEqual(['lamp']);
    });
  });

  describe('pruning', () => {
    it('removes devices that are no longer known and cascades to their data', () => {
      db.upsertDevice(lamp);
      db.upsertDevice(plug);
      db.upsertDeviceField({ ieee_address: '0x02', field_name: 'state', field_type: 'enum' });
      db.upsertDeviceCapability({ ieee_address: '0x02', capability_name: 'state', capability_type: 'on_off' });
      db.updateDeviceState('0x02', { state: 'ON' });

      const removed = db.pruneDevicesNotIn(['0x01']);

      expect(removed).toBe(1);
      expect(db.getAllDevices().map(d => d.ieee_address)).toEqual(['0x01']);
      expect(db.getDeviceFields('0x02')).toEqual([]);
      expect(db.getDeviceCapabilities('0x02')).toEqual([]);
      expect(db.getDeviceState('0x02')).toBeNull();
    });

    it('keeps everything when all devices are still present', () => {
      db.upsertDevice(lamp);
      db.upsertDevice(plug);
      expect(db.pruneDevicesNotIn(['0x01', '0x02', '0x01'])).toBe(0);
      expect(db.getAllDevices()).toHaveLength(2);
    });

    it('can be called repeatedly (temp table is reused)', () => {
      db.upsertDevice(lamp);
      db.upsertDevice(plug);
      expect(db.pruneDevicesNotIn(['0x01', '0x02'])).toBe(0);
      expect(db.pruneDevicesNotIn(['0x02'])).toBe(1);
      expect(db.pruneDevicesNotIn([])).toBe(1);
      expect(db.getAllDevices()).toEqual([]);
    });
  });

  describe('fields, capabilities and state', () => {
    beforeEach(() => {
      db.upsertDevice(lamp);
    });

    it('stores fields including enum values, ranges and units', () => {
      db.upsertDeviceField({ ieee_address: '0x01', field_name: 'brightness', field_type: 'number', value_min: 0, value_max: 254 });
      db.upsertDeviceField({ ieee_address: '0x01', field_name: 'state', field_type: 'boolean', enum_values: ['ON', 'OFF'] });
      db.upsertDeviceField({ ieee_address: '0x01', field_name: 'color_temp', field_type: 'number', unit: 'mired' });

      const fields = db.getDeviceFields('0x01');
      expect(fields).toHaveLength(3);
      expect(fields.find(f => f.field_name === 'brightness')).toMatchObject({ field_type: 'number', value_min: 0, value_max: 254 });
      expect(fields.find(f => f.field_name === 'state')?.enum_values).toEqual(['ON', 'OFF']);
      expect(fields.find(f => f.field_name === 'color_temp')?.unit).toBe('mired');
    });

    it('updates an existing field instead of duplicating it', () => {
      db.upsertDeviceField({ ieee_address: '0x01', field_name: 'brightness', field_type: 'number', value_max: 100 });
      db.upsertDeviceField({ ieee_address: '0x01', field_name: 'brightness', field_type: 'number', value_max: 254 });

      const fields = db.getDeviceFields('0x01');
      expect(fields).toHaveLength(1);
      expect(fields[0].value_max).toBe(254);
    });

    it('stores capabilities and finds devices by capability type', () => {
      db.upsertDevice(plug);
      db.upsertDeviceCapability({ ieee_address: '0x01', capability_name: 'brightness', capability_type: 'brightness', access: 'read,write' });
      db.upsertDeviceCapability({ ieee_address: '0x01', capability_name: 'state', capability_type: 'on_off' });
      db.upsertDeviceCapability({ ieee_address: '0x02', capability_name: 'state', capability_type: 'on_off' });

      expect(db.getDeviceCapabilities('0x01')).toHaveLength(2);
      expect(db.findDevicesByCapability('on_off').map(d => d.friendly_name)).toEqual(['lamp', 'plug']);
      expect(db.findDevicesByCapability('brightness').map(d => d.friendly_name)).toEqual(['lamp']);
      expect(db.findDevicesByCapability('brightness')[0].disabled).toBe(false);
      expect(db.getStats()).toEqual({ deviceCount: 2, fieldCount: 0, capabilityCount: 3 });
    });

    it('stores and replaces the current state', () => {
      expect(db.getDeviceState('0x01')).toBeNull();

      db.updateDeviceState('0x01', { state: 'ON', brightness: 100 });
      expect(db.getDeviceState('0x01')).toEqual({ state: 'ON', brightness: 100 });

      db.updateDeviceState('0x01', { state: 'OFF' });
      expect(db.getDeviceState('0x01')).toEqual({ state: 'OFF' });
    });
  });

  describe('groups', () => {
    it('replaces the whole group set on every update', () => {
      db.replaceGroups([
        { id: 1, friendly_name: 'living_room', members: [{ ieee_address: '0x01', endpoint: 1 }], scenes: [{ id: 1, name: 'Movie' }] },
        { id: 2, friendly_name: 'bedroom' },
      ]);

      expect(db.getAllGroups()).toMatchObject([
        { id: 2, friendly_name: 'bedroom', members: [], scenes: [] },
        { id: 1, friendly_name: 'living_room', members: [{ ieee_address: '0x01', endpoint: 1 }], scenes: [{ id: 1, name: 'Movie' }] },
      ]);

      db.replaceGroups([{ id: 3, friendly_name: 'kitchen' }]);
      expect(db.getAllGroups().map(g => g.friendly_name)).toEqual(['kitchen']);

      db.replaceGroups([]);
      expect(db.getAllGroups()).toEqual([]);
    });
  });
});

describe('ZigbeeDatabase schema migration', () => {
  let tmp: ReturnType<typeof makeTempDir>;

  beforeEach(() => {
    tmp = makeTempDir();
  });

  afterEach(() => {
    tmp.cleanup();
  });

  it('adds the disabled column to a database created before it existed', () => {
    const path = join(tmp.dir, 'legacy.db');
    const legacy = new Database(path);
    legacy.exec(`
      CREATE TABLE devices (
        ieee_address TEXT PRIMARY KEY,
        friendly_name TEXT NOT NULL UNIQUE,
        model TEXT, vendor TEXT, description TEXT, device_type TEXT,
        last_seen INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    legacy.prepare('INSERT INTO devices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('0x01', 'old_lamp', 'M', 'V', 'D', 'Router', 1, 1, 1);
    legacy.close();

    const db = new ZigbeeDatabase(path);
    expect(db.getDevice('old_lamp')).toMatchObject({ ieee_address: '0x01', disabled: false, created_at: 1 });

    db.upsertDevice({ ieee_address: '0x01', friendly_name: 'old_lamp', disabled: true });
    expect(db.getDevice('old_lamp')?.disabled).toBe(true);
    db.close();

    // Re-opening must not try to add the column again
    const reopened = new ZigbeeDatabase(path);
    expect(reopened.getDevice('old_lamp')?.disabled).toBe(true);
    reopened.close();
  });

  it('uses WAL mode and a generous busy timeout for shared access (#9)', () => {
    const path = join(tmp.dir, 'wal.db');
    const db = new ZigbeeDatabase(path);

    const other = new Database(path);
    expect(other.pragma('journal_mode', { simple: true })).toBe('wal');
    other.close();

    // White-box check: the connection waits up to 15s for locks held by other processes
    expect((db as any).db.pragma('busy_timeout', { simple: true })).toBe(15_000);
    db.close();
  });

  it('can write while another connection holds an open read transaction (#9)', () => {
    const path = join(tmp.dir, 'concurrent.db');
    const db = new ZigbeeDatabase(path);
    db.upsertDevice(lamp);

    // Simulates a second process (e.g. `docker exec`) reading the same file
    const reader = new Database(path);
    reader.exec('BEGIN');
    expect((reader.prepare('SELECT COUNT(*) AS c FROM devices').get() as { c: number }).c).toBe(1);

    // Without WAL this write would need an exclusive lock and fail with SQLITE_BUSY
    expect(() => db.upsertDevice(plug)).not.toThrow();

    // The reader keeps its consistent snapshot until it finishes
    expect((reader.prepare('SELECT COUNT(*) AS c FROM devices').get() as { c: number }).c).toBe(1);
    reader.exec('COMMIT');
    reader.close();

    expect(db.getAllDevices()).toHaveLength(2);
    db.close();
  });

  it('persists data across restarts', () => {
    const path = join(tmp.dir, 'persist.db');
    const db = new ZigbeeDatabase(path);
    db.upsertDevice(lamp);
    db.replaceGroups([{ id: 1, friendly_name: 'living_room' }]);
    db.close();

    const reopened = new ZigbeeDatabase(path);
    expect(reopened.getDevice('lamp')?.ieee_address).toBe('0x01');
    expect(reopened.getAllGroups()).toHaveLength(1);
    reopened.close();
  });

  it('excludes devices older than the requested window from recent devices', () => {
    const path = join(tmp.dir, 'recent.db');
    const db = new ZigbeeDatabase(path);
    db.upsertDevice(lamp);
    db.upsertDevice(plug);
    db.close();

    const raw = new Database(path);
    const tenDaysAgo = Date.now() - 10 * 24 * 60 * 60 * 1000;
    raw.prepare('UPDATE devices SET created_at = ? WHERE ieee_address = ?').run(tenDaysAgo, '0x02');
    raw.close();

    const reopened = new ZigbeeDatabase(path);
    expect(reopened.getRecentDevices(7).map(d => d.friendly_name)).toEqual(['lamp']);
    expect(reopened.getRecentDevices(30).map(d => d.friendly_name).sort()).toEqual(['lamp', 'plug']);
    reopened.close();
  });
});
