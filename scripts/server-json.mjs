#!/usr/bin/env node
// Used by the release workflow (.github/workflows/release.yml):
//   node scripts/server-json.mjs <version>   set the version in server.json (MCP Registry entry)
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Returns server.json for the given version: the server version, the npm version and the image tag. */
export function setServerVersion(server, version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Invalid version "${version}", expected e.g. 2.1.0`);
  const packages = server.packages.map((entry) => {
    if (entry.registryType !== 'oci') return { ...entry, version };
    // registry/namespace/image:tag; the registry host may contain a port, so the tag is after the last slash
    const image = /^(.+\/[^/:]+):[^/:]+$/.exec(entry.identifier);
    if (!image) throw new Error(`Image "${entry.identifier}" has no tag`);
    return { ...entry, identifier: `${image[1]}:${version}` };
  });
  return { ...server, version, packages };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const file = new URL('../server.json', import.meta.url);
    const server = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, `${JSON.stringify(setServerVersion(server, process.argv[2]), null, 2)}\n`);
  } catch (error) {
    console.error(`${process.env.GITHUB_ACTIONS ? '::error::' : ''}${error.message}`);
    process.exit(1);
  }
}
