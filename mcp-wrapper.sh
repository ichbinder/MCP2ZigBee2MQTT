#!/bin/bash

# Starts the zigbee2mqtt-mcp container if it isn't running, then opens an MCP stdio session in it.
# Use this script as the "command" in your MCP client configuration (see DEPLOYMENT.md).

set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTAINER_NAME="zigbee2mqtt-mcp"

is_running() {
    docker ps --format '{{.Names}}' | grep -qx "$CONTAINER_NAME"
}

if ! is_running; then
    echo "Container ${CONTAINER_NAME} is not running, starting it..." >&2
    # stdout is reserved for MCP messages, so send all compose output to stderr
    (cd "$PROJECT_DIR" && docker compose up -d) >&2

    for _ in 1 2 3 4 5 6 7 8 9 10; do
        is_running && break
        sleep 1
    done

    if ! is_running; then
        echo "ERROR: could not start container ${CONTAINER_NAME}" >&2
        exit 1
    fi
fi

exec docker exec -i "$CONTAINER_NAME" node dist/index.js
