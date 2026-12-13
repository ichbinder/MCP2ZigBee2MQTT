# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

Changes that are not released yet go under `Unreleased`. The [release workflow](.github/workflows/release.yml) turns that section into the notes of the next version.

## [Unreleased]

### Added

- The server is listed in the official [MCP Registry](https://registry.modelcontextprotocol.io) as `io.github.ichbinder/mcp2zigbee2mqtt`, with the npm package and the Docker image. Every release updates the entry.

## [2.0.0] - 2026-12-13

The first release with a ready-made Docker image and an npm package. It also brings the current MCP transport (Streamable HTTP), many fixes from the community, a test suite and much shorter documentation.

### Breaking changes

- **HTTP mode now requires `API_KEY`.** Without it the server refuses to start. Generate a key with `openssl rand -hex 32` and send it as `Authorization: Bearer <key>` (#15).
- **Node.js 22.12 or newer** is required when running without Docker. The Docker image uses Node.js 26 (#17).
- **`client.js` was removed.** Use [`mcp-remote`](https://github.com/punkpeye/mcp-remote) or the rewritten `http-client.js` (#18).
- **The setup guides were merged into [`DEPLOYMENT.md`](https://github.com/ichbinder/MCP2ZigBee2MQTT/blob/main/DEPLOYMENT.md).** `REMOTE-SETUP.md`, `HTTP-DEPLOYMENT.md` and the other guides no longer exist (#21).

Existing databases are migrated automatically on the first start; nothing to do there.

### Added

- Docker image for amd64 and arm64 (e.g. Raspberry Pi 4/5 with a 64-bit OS): `ghcr.io/ichbinder/mcp2zigbee2mqtt`. A `docker run` or a downloaded compose file is enough; no `git clone` needed.
- npm package `mcp2zigbee2mqtt`, so MCP clients can start the server with `npx -y mcp2zigbee2mqtt`.
- Streamable HTTP transport at `/mcp`, the current MCP standard. `/sse` keeps working for older clients (#19, proposed in #3).
- `list_groups` tool: Zigbee2MQTT groups with their members and scenes (#14).
- Disabled devices are marked with `disabled` instead of looking unavailable (#13, reported in #10).
- Documentation for MQTT over WebSocket (`ws://`, `wss://`) and TLS with a private CA (#12, requested in #11).
- Test suite with Vitest and GitHub Actions CI on Node.js 22, 24 and 26, including smoke tests for the Docker image and the npm package (#16).
- German README (#20).

### Changed

- Node.js 26 LTS in the Docker image; all dependencies updated, including Express 5, better-sqlite3 13 and TypeScript 7 (#17).
- SQLite runs in WAL mode, so `docker exec` sessions and the running container can use the database at the same time (#17, reported in #9).
- Failed tool calls are returned with `isError: true`, so the assistant can see and react to the error (#18).
- `last_seen` changes only when a device actually sends a message (#14).
- Devices that were removed from Zigbee2MQTT are now also removed from the database (#13, #14).
- `http-client.js` was rewritten on top of the official MCP SDK (#17).
- The Docker image keeps its database in `/data` by default and no longer needs a compiler to build.
- Much shorter README and a single deployment guide, with fixes for several wrong instructions, e.g. `mqtt://localhost` inside containers and `--allow-http` for `mcp-remote` (#20, #21).

### Fixed

- HTTP/SSE: `initialize` failed with `stream is not readable` (#6, reported in #5).
- HTTP/SSE: a second client crashed the server. Every session now gets its own server instance (#15).
- Device discovery stopped when two devices had conflicting friendly names (#7).
- `SQLITE_BUSY` errors and hangs with `docker exec` sessions (#17, reported in #9).
- The Docker build failed because `package-lock.json` was missing (#15, reported in #8).
- HTTP mode hung instead of exiting when the port was already in use (#17).
- Invalid JSON in HTTP requests returned 500 instead of 400 (#19).
- In stdio mode the process kept running after the client had disconnected. With `docker exec`, this left a process behind after every session (#22).

### Security

- The API key is mandatory in HTTP mode and compared in constant time (#15).
- Private vulnerability reporting is enabled: report security issues via the repository's Security tab (#4).
- `package-lock.json` is committed, and installs use `npm ci` (#15).

### Thanks

Thanks to @javiernaval, @stackdiver, @Zuz666, @hostrup, @paulomac1000, @bkww and @dodge1218 for pull requests, bug reports and ideas.

## [1.0.0] - 2025-10-19

First version, without a tagged release: MCP server with device discovery via MQTT, a SQLite cache, stdio and HTTP+SSE transports, and a Docker setup.

[Unreleased]: https://github.com/ichbinder/MCP2ZigBee2MQTT/compare/v2.0.0...HEAD
[2.0.0]: https://github.com/ichbinder/MCP2ZigBee2MQTT/releases/tag/v2.0.0
