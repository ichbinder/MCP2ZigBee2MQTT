FROM node:26-alpine

WORKDIR /app

# Copy package files
COPY package*.json ./
COPY tsconfig.json ./

# Install dependencies. --ignore-scripts: no install scripts are needed, and it stops npm from
# compiling better-sqlite3 from source - it ships prebuilt binaries for Alpine (linuxmusl) that
# are loaded at runtime, so no compiler toolchain is required in the image.
RUN npm ci --ignore-scripts

# Copy source code
COPY src ./src

# Build TypeScript
RUN npm run build

# Drop build/test tooling (TypeScript, Vitest, ...) from the final image
RUN npm prune --omit=dev

# Create data directory
RUN mkdir -p /data

# Expose MCP server (stdio mode, no port needed)
# Health check endpoint could be added later

CMD ["node", "dist/index.js"]
