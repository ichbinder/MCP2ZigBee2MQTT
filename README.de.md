# Zigbee2MQTT MCP Server

[English](README.md) | **Deutsch**

[![CI](https://github.com/ichbinder/MCP2ZigBee2MQTT/actions/workflows/ci.yml/badge.svg)](https://github.com/ichbinder/MCP2ZigBee2MQTT/actions/workflows/ci.yml)

Ein [MCP](https://modelcontextprotocol.io)-Server, mit dem KI-Assistenten deine Zigbee-Geräte über [Zigbee2MQTT](https://www.zigbee2mqtt.io) finden und steuern können.

Der Server abonniert deinen MQTT-Broker und lernt aus den Nachrichten von Zigbee2MQTT, welche Felder, Fähigkeiten und welchen aktuellen Zustand jedes Gerät hat. Das speichert er in einer kleinen SQLite-Datenbank: nur Metadaten und den letzten Zustand, keinen Verlauf. Für 100 Geräte sind das etwa 1–2 MB.

- **Erkennung:** Geräte, Gruppen, Fähigkeiten und aktueller Zustand
- **Steuerung:** sendet Zigbee2MQTT-Befehle wie `{"state": "ON"}` oder `{"brightness": 200}`
- **Hilfe bei Integrationen:** MQTT-Topics und Beispiel-Payloads für n8n, Home Assistant und ähnliche Tools, dazu Links zur offiziellen Gerätedokumentation
- **Transports:** stdio, Streamable HTTP (`/mcp`) und das ältere HTTP+SSE (`/sse`)
- **MQTT:** `mqtt://`, `mqtts://`, `ws://` und `wss://`

## Voraussetzungen

- Zigbee2MQTT und ein MQTT-Broker (z. B. Mosquitto)
- Docker oder Node.js 22.12+ (empfohlen: Node.js 26 LTS)

## Schnellstart (lokal, stdio)

```bash
git clone https://github.com/ichbinder/MCP2ZigBee2MQTT.git
cd MCP2ZigBee2MQTT
cp .env.example .env   # mindestens MQTT_BROKER_URL eintragen
docker compose up -d
```

Der Container läuft dauerhaft und hält die Gerätedatenbank in `./data` aktuell. Dein MCP-Client startet darin per `docker exec` eine Sitzung. Für Claude Desktop trägst du das in `claude_desktop_config.json` ein:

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

**Ohne Docker:** `npm ci && npm run build` ausführen und den Client direkt auf Node.js zeigen lassen:

```json
{
  "mcpServers": {
    "zigbee2mqtt": {
      "command": "node",
      "args": ["/pfad/zu/MCP2ZigBee2MQTT/dist/index.js"],
      "env": {
        "MQTT_BROKER_URL": "mqtt://localhost:1883",
        "DB_PATH": "/pfad/zu/zigbee2mqtt.db"
      }
    }
  }
}
```

## Fernzugriff (HTTP)

Der Server läuft auf dem Rechner neben deinem Broker, und du verbindest dich übers Netzwerk:

```bash
cp .env.example .env   # MQTT_BROKER_URL und API_KEY setzen (openssl rand -hex 32)
docker compose -f docker-compose-remote.yml up -d
```

| Endpunkt | Zweck |
|---|---|
| `/mcp` | Streamable HTTP, der aktuelle MCP-Transport (empfohlen) |
| `/sse` + `/messages` | Älteres HTTP+SSE für ältere Clients |
| `/health` | Statusabfrage, ohne Authentifizierung |

Alle MCP-Endpunkte verlangen `Authorization: Bearer <API_KEY>`. Im HTTP-Modus startet der Server ohne `API_KEY` gar nicht erst, weil sonst jeder, der den Port erreicht, deine Geräte schalten könnte.

**Clients mit Streamable-HTTP-Unterstützung** verbinden sich direkt, zum Beispiel Claude Code:

```bash
claude mcp add --transport http zigbee2mqtt http://192.168.1.100:3235/mcp \
  --header "Authorization: Bearer <API_KEY>"
```

**Clients, die nur stdio können** (z. B. Claude Desktop), nutzen [`mcp-remote`](https://github.com/punkpeye/mcp-remote) als Brücke. Für einfache `http://`-Adressen im Heimnetz ist `--allow-http` nötig:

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
      "env": { "API_KEY": "<dein API-Key>" }
    }
  }
}
```

Wenn du das Repo lokal ausgecheckt hast (`npm ci`), kann stattdessen das mitgelieferte [`http-client.js`](http-client.js) die Brücke sein; es verbindet sich mit `/sse` und liest `MCP_SERVER_URL` und `MCP_API_KEY`. Einfaches HTTP ist unverschlüsselt. Für den Zugriff von außerhalb deines Heimnetzes nimm deshalb ein VPN, einen SSH-Tunnel oder einen HTTPS-Reverse-Proxy. Mehr dazu (auf Englisch): [HTTP-DEPLOYMENT.md](HTTP-DEPLOYMENT.md), [SERVER-DEPLOYMENT.md](SERVER-DEPLOYMENT.md) (Variante mit SSH).

## Konfiguration

Alle Einstellungen sind Umgebungsvariablen (siehe [`.env.example`](.env.example)):

| Variable | Standard | Beschreibung |
|---|---|---|
| `MQTT_BROKER_URL` | `mqtt://localhost:1883` | `mqtt://`, `mqtts://`, `ws://` oder `wss://`; WebSocket-URLs brauchen oft einen Pfad wie `/mqtt` |
| `MQTT_USERNAME`, `MQTT_PASSWORD` | – | Zugangsdaten für den Broker |
| `MQTT_BASE_TOPIC` | `zigbee2mqtt` | Muss zu deiner Zigbee2MQTT-Konfiguration passen |
| `DB_PATH` | `./zigbee2mqtt.db` | SQLite-Datei (in Docker `/data/zigbee2mqtt.db`) |
| `TRANSPORT_MODE` | `stdio` | `stdio` oder `http` |
| `HTTP_PORT` | `3235` | Port im HTTP-Modus |
| `API_KEY` | – | Pflicht im HTTP-Modus |
| `LOG_LEVEL` | `error` | `debug`, `info`, `warn`, `error`, `silent` (Logs gehen nach stderr) |

**TLS (`mqtts://`, `wss://`):** Zertifikat und Hostname werden gegen den Zertifikatsspeicher von Node.js geprüft. Nutzt dein Broker eine eigene CA, setz [`NODE_EXTRA_CA_CERTS`](https://nodejs.org/api/cli.html#node_extra_ca_certsfile) auf die PEM-Datei dieser CA; mit Docker bindest du die Datei in den Container ein. Verwende nicht `NODE_TLS_REJECT_UNAUTHORIZED=0`, denn das schaltet die Zertifikatsprüfung für den ganzen Prozess ab.

## Tools

| Tool | Was es macht |
|---|---|
| `list_devices` | Alle Geräte mit Basisinfos, auch ob sie deaktiviert sind |
| `list_groups` | Zigbee2MQTT-Gruppen mit Mitgliedern und Szenen |
| `get_device_info` | Felder, Fähigkeiten und Zustand eines Geräts |
| `find_devices` | Suche nach Name, Modell oder Beschreibung |
| `get_device_state` | Aktueller Zustand eines Geräts |
| `send_command` | Befehl senden, z. B. `{"state": "ON", "brightness": 128}` |
| `find_by_capability` | Geräte mit einer Fähigkeit: `on_off`, `brightness`, `color_temperature`, `color`, `temperature_sensor`, `occupancy_sensor`, … |
| `get_integration_info` | MQTT-Topics und Beispiel-Payloads für n8n und ähnliche Tools |
| `get_stats` | Statistiken zu deinem Zigbee-Netz |
| `get_device_documentation` | Link zur Geräteseite auf zigbee2mqtt.io |
| `get_recent_devices` | Geräte, die in den letzten N Tagen hinzugekommen sind (Standard: 7) |

Geräte sprichst du über ihren Friendly Name oder ihre IEEE-Adresse an. Mögliche Fragen:

- „Welche Lampen gibt es im Wohnzimmer?“
- „Stell das Flurlicht auf 50 %.“
- „Welche Geräte habe ich letzte Woche angelernt?“
- „Wie binde ich den Badezimmer-Sensor in n8n ein?“

## Fehlersuche

- **Keine Geräte:** Prüfe, ob Zigbee2MQTT online ist (`zigbee2mqtt/bridge/state`), ob `MQTT_BASE_TOPIC` passt und ob der MQTT-Benutzer das Topic lesen darf.
- **Broker läuft auf dem Docker-Host:** `mqtt://host.docker.internal:1883` verwenden.
- **Mehr Details:** `LOG_LEVEL=debug` setzen und `docker compose logs -f` anschauen.
- **Datenbank zurücksetzen:** Container stoppen und `./data` löschen. Die Geräteliste wird aus den Retained Messages von Zigbee2MQTT neu aufgebaut.

## Entwicklung

```bash
npm ci
npm test    # baut das Projekt und führt alle Tests mit Vitest aus
```

Die Tests brauchen keine externen Dienste: Ein MQTT-Broker im selben Prozess ([Aedes](https://github.com/moscajs/aedes)) übernimmt die Rolle von Zigbee2MQTT. GitHub Actions führt sie auf Node.js 22, 24 und 26 aus und baut das Docker-Image mit Smoke-Tests.

```
src/
├── index.ts             # Einstiegspunkt, stdio- oder HTTP-Modus
├── http-server.ts       # /mcp, /sse, /health
├── mcp-server.ts        # MCP-Tools
├── mqtt-listener.ts     # MQTT-Abo und Nachrichtenverarbeitung
├── schema-discovery.ts  # lernt Felder und Fähigkeiten aus den Gerätenachrichten
└── database.ts          # SQLite-Speicher
```

## Lizenz

[MIT](LICENSE)
