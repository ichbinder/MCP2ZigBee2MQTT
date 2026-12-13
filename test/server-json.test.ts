import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { setServerVersion } from '../scripts/server-json.mjs';
import pkg from '../package.json' with { type: 'json' };
import server from '../server.json' with { type: 'json' };

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('setServerVersion', () => {
  const before = {
    name: 'io.github.example/server',
    version: '1.0.0',
    packages: [
      { registryType: 'npm', identifier: 'server', version: '1.0.0', transport: { type: 'stdio' } },
      { registryType: 'oci', identifier: 'ghcr.io/example/server:1.0.0', transport: { type: 'stdio' } },
    ],
  };

  it('sets the server version, the npm version and the image tag', () => {
    expect(setServerVersion(before, '1.1.0')).toEqual({
      name: 'io.github.example/server',
      version: '1.1.0',
      packages: [
        { registryType: 'npm', identifier: 'server', version: '1.1.0', transport: { type: 'stdio' } },
        { registryType: 'oci', identifier: 'ghcr.io/example/server:1.1.0', transport: { type: 'stdio' } },
      ],
    });
  });

  it('keeps the key order, so the release commit only changes the version lines', () => {
    expect(JSON.stringify(setServerVersion(before, '1.1.0'))).toBe(JSON.stringify(before).replaceAll('1.0.0', '1.1.0'));
  });

  it('handles registries with a port', () => {
    const local = { ...before, packages: [{ registryType: 'oci', identifier: 'localhost:5000/server:1.0.0', transport: { type: 'stdio' } }] };
    expect(setServerVersion(local, '2.0.0').packages[0].identifier).toBe('localhost:5000/server:2.0.0');
  });

  it('rejects images without a tag and malformed versions', () => {
    const untagged = { ...before, packages: [{ registryType: 'oci', identifier: 'ghcr.io/example/server', transport: { type: 'stdio' } }] };
    expect(() => setServerVersion(untagged, '1.1.0')).toThrow('has no tag');
    expect(() => setServerVersion(before, 'v1.1.0')).toThrow('Invalid version');
  });
});

describe('server.json', () => {
  it('matches package.json', () => {
    expect(server.name).toBe(pkg.mcpName);
    expect(server.version).toBe(pkg.version);
    expect(server.packages.find(p => p.registryType === 'npm')).toMatchObject({ identifier: pkg.name, version: pkg.version });
  });

  it('points at the image of the same version', () => {
    expect(server.packages.find(p => p.registryType === 'oci')?.identifier).toBe(`ghcr.io/ichbinder/mcp2zigbee2mqtt:${pkg.version}`);
  });

  it('keeps the description within the 100 characters the registry allows', () => {
    expect(server.description.length).toBeLessThanOrEqual(100);
  });

  it('labels the image with the server name, which the registry checks', () => {
    expect(read('Dockerfile')).toContain(`io.modelcontextprotocol.server.name="${pkg.mcpName}"`);
  });

  it('only lists environment variables the server reads', () => {
    const sources = readdirSync(new URL('../src', import.meta.url)).map(file => read(`src/${file}`)).join('\n');
    const names = server.packages.flatMap(p => (p.environmentVariables ?? []).map(v => v.name));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(sources).toContain(`process.env.${name}`);
  });
});
