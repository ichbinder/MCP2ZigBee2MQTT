# Build stage. It runs on the build machine's own architecture, also when building the arm64 image:
# nothing in node_modules is architecture-specific, because better-sqlite3 ships prebuilt binaries for
# all platforms (including Alpine/linuxmusl x64 and arm64) and loads the matching one at runtime.
FROM --platform=$BUILDPLATFORM node:26-alpine AS build

WORKDIR /app

COPY package*.json tsconfig.json ./

# --ignore-scripts: no install scripts are needed, and it stops npm from compiling better-sqlite3
# from source, so no compiler toolchain is required.
RUN npm ci --ignore-scripts

COPY src ./src

# Build, then drop build/test tooling (TypeScript, Vitest, ...) from node_modules
RUN npm run build && npm prune --omit=dev

# Runtime image
FROM node:26-alpine

LABEL org.opencontainers.image.title="mcp2zigbee2mqtt" \
      org.opencontainers.image.description="MCP server for Zigbee2MQTT: device discovery and control for AI assistants" \
      org.opencontainers.image.source="https://github.com/ichbinder/MCP2ZigBee2MQTT" \
      org.opencontainers.image.licenses="MIT" \
      io.modelcontextprotocol.server.name="io.github.ichbinder/mcp2zigbee2mqtt"

WORKDIR /app

COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

RUN mkdir -p /data

# Keep the database on the /data volume by default
ENV DB_PATH=/data/zigbee2mqtt.db

# Used in HTTP mode (TRANSPORT_MODE=http); stdio mode needs no port
EXPOSE 3235

CMD ["node", "dist/index.js"]
