# Zigbee2MQTT MCP Server

**English** | [Deutsch](README.de.md)

[![CI](https://github.com/ichbinder/MCP2ZigBee2MQTT/actions/workflows/ci.yml/badge.svg)](https://github.com/ichbinder/MCP2ZigBee2MQTT/actions/workflows/ci.yml)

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

## Quick start (local, stdio)

```bash
git clone https://github.com/ichbinder/MCP2ZigBee2MQTT.git
cd MCP2ZigBee2MQTT
cp .env.example .env   # set at least MQTT_BROKER_URL
docker compose up -d
```

The container runs permanently and keeps the device database in `./data` up to date. Your MCP client starts a session inside it with `docker exec`. For Claude Desktop, add this to `claude_desktop_config.json`:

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

**Without Docker:** run `npm ci && npm run build`, then point the client at Node.js directly:

```json
{
  "mcpServers": {
    "zigbee2mqtt": {
      "command": "node",
      "args": ["/path/to/MCP2ZigBee2MQTT/dist/index.js"],
      "env": {
        "MQTT_BROKER_URL": "mqtt://localhost:1883",
        "DB_PATH": "/path/to/zigbee2mqtt.db"
      }
    }
  }
}
```

## Remote access (HTTP)

Run the server on the machine next to your broker and connect over the network:

```bash
cp .env.example .env   # set MQTT_BROKER_URL and API_KEY (openssl rand -hex 32)
docker compose -f docker-compose-remote.yml up -d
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

If you have a local checkout (`npm ci`), the included [`http-client.js`](http-client.js) can serve as the bridge instead; it connects to `/sse` and reads `MCP_SERVER_URL` and `MCP_API_KEY`. Plain HTTP is unencrypted, so for access from outside your home network use a VPN, an SSH tunnel or an HTTPS reverse proxy. More details: [HTTP-DEPLOYMENT.md](HTTP-DEPLOYMENT.md), [SERVER-DEPLOYMENT.md](SERVER-DEPLOYMENT.md) (SSH variant).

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

Devices are addressed by friendly name or IEEE address. Things you can ask:

- "Which lamps are in the living room?"
- "Set the hallway light to 50 %."
- "Which devices did I pair last week?"
- "How do I use the bathroom sensor in n8n?"

## Troubleshooting

- **No devices:** check that Zigbee2MQTT is online (`zigbee2mqtt/bridge/state`), that `MQTT_BASE_TOPIC` matches and that the MQTT user may read it.
- **Broker runs on the Docker host:** use `mqtt://host.docker.internal:1883`.
- **More details:** set `LOG_LEVEL=debug` and check `docker compose logs -f`.
- **Reset the database:** stop the container and delete `./data`. The device list is rebuilt from Zigbee2MQTT's retained messages.

## Development

```bash
npm ci
npm test    # builds, then runs all tests with Vitest
```

The tests need no external services: an in-process MQTT broker ([Aedes](https://github.com/moscajs/aedes)) stands in for Zigbee2MQTT. GitHub Actions runs them on Node.js 22, 24 and 26 and builds the Docker image with smoke tests.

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
