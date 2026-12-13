# Deployment guide

The [README](README.md) covers the quick start. This guide goes into more detail on running the server permanently and connecting clients to it.

Pick one of three setups:

| Setup | Where the server runs | How the client connects | Good for |
|---|---|---|---|
| [Local](#1-local-docker-on-your-computer) | Docker on your computer | `docker exec` (stdio) | Trying it out, broker reachable from your computer |
| [Server + SSH](#2-server-client-over-ssh) | A server next to the broker | `ssh … docker exec` (stdio) | Claude Desktop, if you already use SSH; no extra open port |
| [Server + HTTP](#3-server-client-over-http) | A server next to the broker | `/mcp` with API key | Several clients, n8n, clients without SSH |

In every setup the container should run permanently. It listens to MQTT all the time, so `last_seen` and the list of recently added devices stay current. Each client session is a separate short-lived process that uses the same database.

## Getting the files

All setups use Docker Compose with the published image `ghcr.io/ichbinder/mcp2zigbee2mqtt` (amd64 and arm64). You need no checkout of the repository, only a compose file and a `.env`:

```bash
mkdir zigbee2mqtt-mcp && cd zigbee2mqtt-mcp
curl -fsSLO https://raw.githubusercontent.com/ichbinder/MCP2ZigBee2MQTT/main/docker-compose.yml           # setups 1 and 2
curl -fsSLO https://raw.githubusercontent.com/ichbinder/MCP2ZigBee2MQTT/main/docker-compose-remote.yml    # setup 3
curl -fsSL https://raw.githubusercontent.com/ichbinder/MCP2ZigBee2MQTT/main/.env.example -o .env
```

The compose files use the `latest` tag. To pin a version, change the `image:` line to e.g. `:2` (gets all 2.x updates, no breaking changes) or `:2.0.0` (exactly this release).

## Configuring MQTT inside Docker

Inside a container, `localhost` is the container itself, not the machine it runs on. So if the broker runs on the same machine as the container, use:

```env
MQTT_BROKER_URL=mqtt://host.docker.internal:1883
```

Both compose files map `host.docker.internal` to the host, on Linux as well. If the broker runs on another machine, use its IP address or hostname. For all other settings see the [configuration table in the README](README.md#configuration).

**After changing `.env`**, run `docker compose up -d` again (with `-f docker-compose-remote.yml` for the HTTP setup). `docker compose restart` keeps the old environment.

## 1. Local (Docker on your computer)

In the directory with `docker-compose.yml` and `.env` (see [Getting the files](#getting-the-files)):

```bash
nano .env   # set MQTT_BROKER_URL, MQTT_USERNAME, MQTT_PASSWORD
docker compose up -d
docker compose logs -f
```

After a few seconds the log should show something like `✓ Ready: 15 devices, 87 fields, 42 capabilities`.

Client configuration, e.g. for Claude Desktop (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS, `%APPDATA%\Claude\claude_desktop_config.json` on Windows):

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

Quit Claude Desktop completely and start it again after changing the file.

**Start the container automatically:** [`mcp-wrapper.sh`](mcp-wrapper.sh) starts the container if it isn't running and then opens the session. Put it next to `docker-compose.yml` (`curl -fsSLO https://raw.githubusercontent.com/ichbinder/MCP2ZigBee2MQTT/main/mcp-wrapper.sh && chmod +x mcp-wrapper.sh`) and use it as the command instead:

```json
{
  "mcpServers": {
    "zigbee2mqtt": {
      "command": "/path/to/zigbee2mqtt-mcp/mcp-wrapper.sh"
    }
  }
}
```

## 2. Server, client over SSH

The server runs in stdio mode, and the client starts each session over SSH. You need no open port besides SSH, and the connection is encrypted.

**On the server**, in the directory with `docker-compose.yml` and `.env` (see [Getting the files](#getting-the-files)):

```bash
nano .env   # MQTT settings, see "Configuring MQTT inside Docker"
docker compose up -d
```

Use the normal `docker-compose.yml` here, not `docker-compose-remote.yml`. In the HTTP container, `docker exec … node dist/index.js` would try to start a second HTTP server instead of a stdio session. The SSH user must be allowed to run Docker (`sudo usermod -aG docker $USER`, then log in again).

**On your computer:** Claude Desktop cannot ask for a password, so set up key-based login:

```bash
ssh-copy-id user@192.168.1.100
```

An entry in `~/.ssh/config` keeps the client configuration short and the connection alive:

```
Host zigbee-server
    HostName 192.168.1.100
    User pi
    ServerAliveInterval 60
```

```json
{
  "mcpServers": {
    "zigbee2mqtt": {
      "command": "ssh",
      "args": ["zigbee-server", "docker", "exec", "-i", "zigbee2mqtt-mcp", "node", "dist/index.js"]
    }
  }
}
```

**Test it** by running the same command in a terminal: `ssh zigbee-server docker exec -i zigbee2mqtt-mcp node dist/index.js`. It should print `=== ZigBee2MQTT MCP Server ===` and then wait for input. End it with Ctrl+C.

## 3. Server, client over HTTP

**On the server:**

In the directory with `docker-compose-remote.yml` and `.env` (see [Getting the files](#getting-the-files)):

```bash
nano .env   # MQTT settings, plus API_KEY=<output of: openssl rand -hex 32>
docker compose -f docker-compose-remote.yml up -d
curl http://localhost:3235/health
```

`docker-compose-remote.yml` sets `TRANSPORT_MODE=http` itself and refuses to start without `API_KEY`. To use a different port, set `HTTP_PORT` in `.env`. If the server runs a firewall, open the port for your local network only, e.g. `sudo ufw allow from 192.168.1.0/24 to any port 3235 proto tcp`.

`/health` needs no API key and answers with:

```json
{"status":"ok","mqtt_connected":true,"deviceCount":15,"fieldCount":87,"capabilityCount":42}
```

**Connecting clients:** see [Remote access in the README](README.md#remote-access-http). In short:

- **Clients with Streamable HTTP support** get the URL `http://<server>:3235/mcp` and the header `Authorization: Bearer <API_KEY>`. In n8n, for example, that is the MCP Client node with Bearer authentication; in Claude Code it is `claude mcp add --transport http …`.
- **Clients that only speak stdio** (Claude Desktop) use `mcp-remote` with `--allow-http`. On Windows, some clients mangle spaces inside `args`. In that case write the header as `"Authorization:${AUTH_HEADER}"` and set `"AUTH_HEADER": "Bearer <API_KEY>"` in `env`.

**Test it** from your computer with an MCP `initialize` request:

```bash
curl -i http://192.168.1.100:3235/mcp \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}}}'
```

`200 OK` with an `mcp-session-id` header means everything works. `401` means the API key doesn't match.

### Access from outside your network

Plain HTTP sends the API key unencrypted. Never forward port 3235 on your router. Use one of these instead:

- **VPN** (WireGuard, Tailscale, NetBird, …): the simplest option. Clients then connect as if they were on your LAN.
- **SSH tunnel:** run `ssh -N -L 3235:localhost:3235 zigbee-server` and connect clients to `http://localhost:3235/mcp`. `mcp-remote` accepts `localhost` without `--allow-http`.
- **HTTPS reverse proxy.** With Caddy, which also gets the certificate:

  ```
  zigbee.example.com {
      reverse_proxy localhost:3235
  }
  ```

  With nginx, turn off buffering so streamed responses arrive right away:

  ```nginx
  location / {
      proxy_pass http://127.0.0.1:3235;
      proxy_http_version 1.1;
      proxy_buffering off;
      proxy_read_timeout 1h;
  }
  ```

  Clients then use `https://zigbee.example.com/mcp`; `mcp-remote` no longer needs `--allow-http`.

## Operations

All commands run in the project directory. For the HTTP setup, add `-f docker-compose-remote.yml` after `docker compose`.

| Task | Command |
|---|---|
| Show logs | `docker compose logs -f` (more detail: `LOG_LEVEL=debug` in `.env`, then `docker compose up -d`) |
| Update | `docker compose pull && docker compose up -d` (in a checkout of the repository: `git pull && docker compose up -d --build`) |
| Back up the database | `docker compose stop`, copy `data/`, `docker compose start` |
| Reset the database | `docker compose down`, delete `data/`, `docker compose up -d` |

The database is a cache. After a reset it is rebuilt from Zigbee2MQTT's retained messages. Only the times at which devices were first seen (`created_at`, used by `get_recent_devices`) start over. The database runs in WAL mode, so copy it only while the container is stopped, or use `sqlite3 data/zigbee2mqtt.db ".backup backup.db"`.

## Troubleshooting

| Problem | Likely cause and fix |
|---|---|
| Client doesn't list the server | Check the JSON syntax, quit the client completely and start it again. Run the configured command in a terminal to see its error output. |
| `No such container: zigbee2mqtt-mcp` | The container isn't running: `docker compose up -d`. |
| MQTT doesn't connect | `localhost` inside Docker (see [above](#configuring-mqtt-inside-docker)), wrong port or credentials, missing path for `ws://`/`wss://`. For TLS with a private CA, see the [README](README.md#configuration). |
| No devices | Zigbee2MQTT isn't online, `MQTT_BASE_TOPIC` doesn't match, or the MQTT user may not read the topics. |
| HTTP container exits right away | `API_KEY` is missing. The log says `API_KEY must be set when TRANSPORT_MODE=http`. |
| `curl …/health` fails from another machine | Is the container running, is the port published (`docker compose -f docker-compose-remote.yml ps`), does a firewall block it? |
| `401 Unauthorized` | The client's key differs from `API_KEY` in `.env`, or `.env` was changed without `docker compose up -d`. |
| `404 Session not found` | The server was restarted, or the session was idle for more than 30 minutes. Reconnect the client. |
| SSH: `Permission denied (publickey)` | Run `ssh-copy-id` again. |
| SSH: `permission denied … docker.sock` | The SSH user isn't in the `docker` group. |
