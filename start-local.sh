#!/bin/bash

# Starts the server locally with Node.js (without Docker), using the settings from .env.
# Note: .env.example sets DB_PATH=/data/zigbee2mqtt.db for Docker; use a local path such as
# ./zigbee2mqtt.db here.

set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

if [ ! -f .env ]; then
    echo "❌ .env not found. Create it from .env.example first." >&2
    exit 1
fi

# Export every variable defined in .env
set -a
. ./.env
set +a

# Status output goes to stderr: in stdio mode, stdout is reserved for MCP messages
{
    echo "=== ZigBee2MQTT MCP Server (local) ==="
    echo "MQTT Broker: ${MQTT_BROKER_URL:-}"
    echo "Base Topic: ${MQTT_BASE_TOPIC:-}"
    echo "Database: ${DB_PATH:-}"
    echo ""
} >&2

if [ ! -d dist ]; then
    echo "Building TypeScript..." >&2
    npm run build >&2
fi

exec node dist/index.js
