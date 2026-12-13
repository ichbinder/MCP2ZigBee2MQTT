import { ZigbeeDatabase } from './database.js';
import { MqttListener, MqttConfig } from './mqtt-listener.js';
import { ZigbeeMcpServer } from './mcp-server.js';
import { createHttpServer } from './http-server.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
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

async function startStdioMode(db: ZigbeeDatabase, mqtt: MqttListener) {
  logger.debug('Starting in STDIO mode...');
  const mcpServer = new ZigbeeMcpServer(db, mqtt, config.baseTopic);
  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);
  logger.info('MCP Server ready');
}

async function startHttpMode(db: ZigbeeDatabase, mqtt: MqttListener) {
  logger.debug(`Starting in HTTP mode on port ${httpPort}...`);
  if (!apiKey) {
    throw new Error('API_KEY must be set when TRANSPORT_MODE=http');
  }

  const http = createHttpServer({ db, mqtt, baseTopic: config.baseTopic, apiKey });
  await http.listen(httpPort);

  logger.startup(`✓ HTTP Server listening on port ${httpPort}`);
  logger.info(`  - Health: http://localhost:${httpPort}/health`);
  logger.info(`  - MCP (Streamable HTTP): http://localhost:${httpPort}/mcp`);
  logger.info(`  - MCP (legacy SSE): http://localhost:${httpPort}/sse`);
  logger.info('  - API key authentication enabled');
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
