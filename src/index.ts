import { ZigbeeDatabase } from './database.js';
import { MqttListener, MqttConfig } from './mqtt-listener.js';
import { ZigbeeMcpServer } from './mcp-server.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import express from 'express';
import cors from 'cors';
import { timingSafeEqual } from 'node:crypto';
import { logger } from './logger.js';

// Load environment variables
const config: MqttConfig = {
  brokerUrl: process.env.MQTT_BROKER_URL || 'mqtt://localhost:1883',
  username: process.env.MQTT_USERNAME || undefined,
  password: process.env.MQTT_PASSWORD || undefined,
  baseTopic: process.env.MQTT_BASE_TOPIC || 'zigbee2mqtt',
};

const dbPath = process.env.DB_PATH || './zigbee2mqtt.db';
const transportMode = process.env.TRANSPORT_MODE || 'stdio'; // 'stdio' or 'http'
const httpPort = parseInt(process.env.HTTP_PORT || '3235');
const apiKey = process.env.API_KEY || undefined;

// Accepts "Authorization: Bearer <key>" (or the bare key) and compares in constant time.
function isAuthorized(req: express.Request): boolean {
  if (!apiKey) {
    return false;
  }
  const header = req.headers['authorization'];
  if (typeof header !== 'string') {
    return false;
  }
  const provided = Buffer.from(header.replace(/^Bearer\s+/i, ''));
  const expected = Buffer.from(apiKey);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

async function startStdioMode(db: ZigbeeDatabase, mqtt: MqttListener) {
  logger.debug('Starting in STDIO mode...');
  const mcpServer = new ZigbeeMcpServer(db, mqtt, config.baseTopic);
  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);
  logger.info('MCP Server ready');
}

async function startHttpMode(db: ZigbeeDatabase, mqtt: MqttListener) {
  logger.debug(`Starting in HTTP/SSE mode on port ${httpPort}...`);

  const app = express();
  app.use(cors());
  app.use(express.json());

  // Active SSE transports keyed by sessionId. We need to look up the
  // right transport when POST /messages comes in for an existing session.
  const transports = new Map<string, SSEServerTransport>();

  // Health check endpoint
  app.get('/health', (req, res) => {
    const stats = db.getStats();
    res.json({
      status: 'ok',
      mqtt_connected: mqtt.isConnected(),
      ...stats,
    });
  });

  // MCP SSE endpoint
  app.get('/sse', async (req, res) => {
    if (!isAuthorized(req)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    logger.info('New SSE connection from:', req.ip);
    const transport = new SSEServerTransport('/messages', res);
    transports.set(transport.sessionId, transport);
    res.on('close', () => {
      transports.delete(transport.sessionId);
    });

    // The MCP SDK allows only one transport per server instance, so every
    // SSE session gets its own (lightweight) server sharing db and mqtt.
    // A shared instance made a second concurrent client crash the process.
    const sessionServer = new ZigbeeMcpServer(db, mqtt, config.baseTopic);
    try {
      await sessionServer.connect(transport);
    } catch (error) {
      logger.error('Failed to start SSE session:', error);
      transports.delete(transport.sessionId);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to start SSE session' });
      } else {
        res.end();
      }
    }
  });

  // MCP message endpoint (for POST requests from SSE)
  app.post('/messages', async (req, res) => {
    if (!isAuthorized(req)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    // Dispatch the POST body to the matching SSE transport. The third
    // argument tells the SDK to use the already-parsed body instead of
    // re-reading the request stream, which has already been consumed by
    // express.json() above.
    const sessionId = req.query.sessionId as string;
    const transport = transports.get(sessionId);
    if (!transport) {
      res.status(400).json({ error: 'No transport found for sessionId' });
      return;
    }
    try {
      await transport.handlePostMessage(req, res, req.body);
    } catch (error) {
      logger.error('Error handling MCP message:', error);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    // Express 5 also calls this callback with an error, e.g. when the port is already in use
    app.listen(httpPort, (error?: Error) => {
      if (error) {
        reject(error);
        return;
      }
      logger.startup(`✓ HTTP Server listening on port ${httpPort}`);
      logger.info(`  - Health: http://localhost:${httpPort}/health`);
      logger.info(`  - MCP SSE: http://localhost:${httpPort}/sse`);
      if (apiKey) {
        logger.info(`  - API Key authentication enabled`);
      }
      resolve();
    });
  });
}

async function main() {
  logger.startup('=== ZigBee2MQTT MCP Server ===');
  logger.debug(`Transport Mode: ${transportMode}`);
  logger.debug(`Database: ${dbPath}`);
  logger.debug(`MQTT Broker: ${config.brokerUrl}`);
  logger.debug(`Base Topic: ${config.baseTopic}`);

  // HTTP mode exposes device control over the network, so it requires an API key.
  if (transportMode === 'http' && !apiKey) {
    logger.error('API_KEY must be set when TRANSPORT_MODE=http (e.g. generate one with: openssl rand -hex 32)');
    process.exit(1);
  }

  // Initialize database
  const db = new ZigbeeDatabase(dbPath);
  logger.debug('Database initialized');

  // Initialize MQTT listener
  const mqtt = new MqttListener(config, db);

  try {
    // Connect to MQTT broker
    await mqtt.connect();
    logger.info('MQTT connected');

    // Wait a moment for initial retained messages to be processed
    await new Promise(resolve => setTimeout(resolve, 2000));

    // Show initial stats
    const stats = db.getStats();
    logger.startup(`✓ Ready: ${stats.deviceCount} devices, ${stats.fieldCount} fields, ${stats.capabilityCount} capabilities`);

    // Start MCP server in selected mode
    if (transportMode === 'http') {
      await startHttpMode(db, mqtt);
    } else {
      await startStdioMode(db, mqtt);
    }

    // Keep the process running
    process.on('SIGINT', async () => {
      logger.info('Shutting down...');
      await mqtt.disconnect();
      db.close();
      process.exit(0);
    });

    process.on('SIGTERM', async () => {
      logger.info('Shutting down...');
      await mqtt.disconnect();
      db.close();
      process.exit(0);
    });
  } catch (error) {
    logger.error('Fatal error:', error);
    await mqtt.disconnect();
    db.close();
    process.exit(1);
  }
}

main().catch(error => {
  logger.error('Unhandled error:', error);
  process.exit(1);
});
