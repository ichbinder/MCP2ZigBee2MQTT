# Zigbee2MQTT MCP Server

**English** | [Deutsch](README.de.md)

[![CI](https://github.com/ichbinder/MCP2ZigBee2MQTT/actions/workflows/ci.yml/badge.svg)](https://github.com/ichbinder/MCP2ZigBee2MQTT/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/mcp2zigbee2mqtt?logo=npm)](https://www.npmjs.com/package/mcp2zigbee2mqtt) [![Docker image](https://img.shields.io/github/v/release/ichbinder/MCP2ZigBee2MQTT?label=docker&logo=docker&logoColor=white)](https://github.com/ichbinder/MCP2ZigBee2MQTT/pkgs/container/mcp2zigbee2mqtt) [![Node.js](https://img.shields.io/node/v/mcp2zigbee2mqtt?logo=nodedotjs&logoColor=white)](https://nodejs.org) [![License: MIT](https://img.shields.io/github/license/ichbinder/MCP2ZigBee2MQTT)](LICENSE)

An [MCP](https://modelcontextprotocol.io) server that lets AI assistants find and control your Zigbee devices through [Zigbee2MQTT](https://www.zigbee2mqtt.io).

The server subscribes to your MQTT broker and learns each device's fields, capabilities and current state from Zigbee2MQTT's messages. It keeps this in a small SQLite database: only metadata and the latest state, no history. That comes to roughly 1–2 MB for 100 devices.

- **Discovery:** devices, groups, capabilities and current state
- **Control:** sends Zigbee2MQTT commands such as `{"state": "ON"}` or `{"brightness": 200}`
- **Integration help:** MQTT topics and example payloads for n8n, Home Assistant and similar tools, plus links to the official device documentation
- **Transports:** stdio, Streamable HTTP (`/mcp`) and legacy HTTP+SSE (`/sse`)
- **MQTT:** `mqtt://`, `mqtts://`, `ws://` and `wss://`

## Requirements

- Zigbee2MQTT and an MQTT broker (e.g. Mosquitto)
- Docker, or Node.js 22.12+ (Node.js 26 LTS recommended)

## Quick start (Docker)

Start the server once. It keeps running and collects device data in the background:

```bash
docker run -d --name zigbee2mqtt-mcp --restart unless-stopped \
  -e MQTT_BROKER_URL=mqtt://192.168.1.10:1883 \
  -v zigbee2mqtt-mcp-data:/data \
  ghcr.io/ichbinder/mcp2zigbee2mqtt:latest
```

Use your broker's address, and add `-e MQTT_USERNAME=… -e MQTT_PASSWORD=…` if it needs credentials. If the broker runs on the same machine, use `mqtt://host.docker.internal:1883` and add `--add-host host.docker.internal:host-gateway`.

Your MCP client opens a session in the running container. For Claude Desktop, add this to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "zigbee2mqtt": {
      "command": "docker",
      "args": ["exec", "-i", "zigbee2mqtt-mcp", "node", "dist/index.js"]
    }
  }
}
```

## Without Docker (npx)

With Node.js 22.12+ installed, the MCP client can start the server itself:

```json
{
  "mcpServers": {
    "zigbee2mqtt": {
      "command": "npx",
      "args": ["-y", "mcp2zigbee2mqtt"],
      "env": {
        "MQTT_BROKER_URL": "mqtt://192.168.1.10:1883",
        "DB_PATH": "/Users/you/zigbee2mqtt-mcp.db"
      }
    }
  }
}
```

Set `DB_PATH` to an absolute path where the database may be written; clients often start servers in a directory they cannot write to. In this mode the server only listens to MQTT while the client is running, so `last_seen` and the list of recently added devices are less complete than with Docker.

## Remote access (HTTP)

Run the server on the machine next to your broker and connect over the network:

```bash
API_KEY=$(openssl rand -hex 32) && echo "API key: $API_KEY"
docker run -d --name zigbee2mqtt-mcp --restart unless-stopped -p 3235:3235 \
  -e TRANSPORT_MODE=http -e API_KEY="$API_KEY" \
  -e MQTT_BROKER_URL=mqtt://192.168.1.10:1883 \
  -v zigbee2mqtt-mcp-data:/data \
  ghcr.io/ichbinder/mcp2zigbee2mqtt:latest
```

| Endpoint | Purpose |
|---|---|
| `/mcp` | Streamable HTTP, the current MCP transport (recommended) |
| `/sse` + `/messages` | Legacy HTTP+SSE for older clients |
| `/health` | Status check, no authentication |

All MCP endpoints require `Authorization: Bearer <API_KEY>`. In HTTP mode the server refuses to start without `API_KEY`, because anyone who can reach the port could otherwise switch your devices.

**Clients with Streamable HTTP support** connect directly. For example, Claude Code:

```bash
claude mcp add --transport http zigbee2mqtt http://192.168.1.100:3235/mcp \
  --header "Authorization: Bearer <API_KEY>"
```

**Clients that only speak stdio** (e.g. Claude Desktop) use [`mcp-remote`](https://github.com/punkpeye/mcp-remote) as a bridge. `--allow-http` is needed for plain `http://` addresses on your LAN:

```json
{
  "mcpServers": {
    "zigbee2mqtt": {
      "command": "npx",
      "args": [
        "-y", "mcp-remote", "http://192.168.1.100:3235/mcp",
        "--allow-http",
        "--header", "Authorization: Bearer ${API_KEY}"
      ],
      "env": { "API_KEY": "<your API key>" }
    }
  }
}
```

If you have a local checkout (`npm ci`), the included [`http-client.js`](http-client.js) can serve as the bridge instead; it connects to `/sse` and reads `MCP_SERVER_URL` and `MCP_API_KEY`. Plain HTTP is unencrypted, so for access from outside your home network use a VPN, an SSH tunnel or an HTTPS reverse proxy. Docker Compose files, an SSH-based alternative and reverse proxy examples: [DEPLOYMENT.md](DEPLOYMENT.md).

## Configuration

All settings are environment variables (see [`.env.example`](.env.example)):

| Variable | Default | Description |
|---|---|---|
| `MQTT_BROKER_URL` | `mqtt://localhost:1883` | `mqtt://`, `mqtts://`, `ws://` or `wss://`; WebSocket URLs often need a path such as `/mqtt` |
| `MQTT_USERNAME`, `MQTT_PASSWORD` | – | Broker credentials |
| `MQTT_BASE_TOPIC` | `zigbee2mqtt` | Must match your Zigbee2MQTT configuration |
| `DB_PATH` | `./zigbee2mqtt.db` | SQLite file (`/data/zigbee2mqtt.db` in Docker) |
| `TRANSPORT_MODE` | `stdio` | `stdio` or `http` |
| `HTTP_PORT` | `3235` | Port in HTTP mode |
| `API_KEY` | – | Required in HTTP mode |
| `LOG_LEVEL` | `error` | `debug`, `info`, `warn`, `error`, `silent` (logs go to stderr) |

**TLS (`mqtts://`, `wss://`):** certificates and hostnames are checked against the Node.js trust store. For a broker with a private CA, set [`NODE_EXTRA_CA_CERTS`](https://nodejs.org/api/cli.html#node_extra_ca_certsfile) to the CA's PEM file; with Docker, mount the file into the container. Do not use `NODE_TLS_REJECT_UNAUTHORIZED=0`, which turns off certificate checks for the whole process.

## Tools

| Tool | What it does |
|---|---|
| `list_devices` | All devices with basic information, including whether they are disabled |
| `list_groups` | Zigbee2MQTT groups with members and scenes |
| `get_device_info` | Fields, capabilities and state of a device |
| `find_devices` | Search by name, model or description |
| `get_device_state` | Current state of a device |
| `send_command` | Send a command, e.g. `{"state": "ON", "brightness": 128}` |
| `find_by_capability` | Devices with a capability: `on_off`, `brightness`, `color_temperature`, `color`, `temperature_sensor`, `occupancy_sensor`, … |
| `get_integration_info` | MQTT topics and example payloads for n8n and similar tools |
| `get_stats` | Statistics about your Zigbee network |
| `get_device_documentation` | Link to the device page on zigbee2mqtt.io |
| `get_recent_devices` | Devices added in the last N days (default 7) |

Every tool declares [MCP tool annotations](https://modelcontextprotocol.io/specification/server/tools). All tools except `send_command` are read-only, so clients can run them without asking first. They read the server's database; `get_device_documentation` also fetches the device page from zigbee2mqtt.io.

Devices are addressed by friendly name or IEEE address. Things you can ask:

- "Which lamps are in the living room?"
- "Set the hallway light to 50 %."
- "Which devices did I pair last week?"
- "How do I use the bathroom sensor in n8n?"

## Troubleshooting

- **No devices:** check that Zigbee2MQTT is online (`zigbee2mqtt/bridge/state`), that `MQTT_BASE_TOPIC` matches and that the MQTT user may read it.
- **Broker runs on the Docker host:** use `mqtt://host.docker.internal:1883` (with `docker run`, also add `--add-host host.docker.internal:host-gateway`).
- **More details:** set `LOG_LEVEL=debug` and check `docker logs -f zigbee2mqtt-mcp`.
- **Update:** `docker pull ghcr.io/ichbinder/mcp2zigbee2mqtt:latest`, then remove the container (`docker rm -f zigbee2mqtt-mcp`) and run the `docker run` command again. The data volume is kept.
- **Reset the database:** remove the container and the volume (`docker volume rm zigbee2mqtt-mcp-data`). The device list is rebuilt from Zigbee2MQTT's retained messages.

## Development

```bash
npm ci
npm test    # builds, then runs all tests with Vitest
```

The tests need no external services: an in-process MQTT broker ([Aedes](https://github.com/moscajs/aedes)) stands in for Zigbee2MQTT. GitHub Actions runs them on Node.js 22, 24 and 26 and also tests the npm package and the Docker image (amd64 and arm64). In a checkout, `docker compose up -d --build` builds the image from source.

**Releasing:** describe every change under `Unreleased` in [CHANGELOG.md](CHANGELOG.md). To release, open *Actions → Release → Run workflow* and pick `patch` (bug fixes), `minor` (new features) or `major` (breaking changes), or run `gh workflow run release.yml -f bump=minor`. The [release workflow](.github/workflows/release.yml) bumps the version, dates the changelog section, tags the release and publishes the Docker image, the npm package and the GitHub release. With *dry run* it only prepares and tests the release.

```
src/
├── index.ts             # entry point, stdio or HTTP mode
├── http-server.ts       # /mcp, /sse, /health
├── mcp-server.ts        # MCP tools
├── mqtt-listener.ts     # MQTT subscription and message handling
├── schema-discovery.ts  # learns fields and capabilities from device messages
└── database.ts          # SQLite storage
```

## License

[MIT](LICENSE)
