#!/usr/bin/env node
import { ZigbeeDatabase } from './database.js';
import { MqttListener, MqttConfig } from './mqtt-listener.js';
import { ZigbeeMcpServer } from './mcp-server.js';
import { createHttpServer } from './http-server.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { logger } from './logger.js';
import { stdinEndsSession } from './stdio-lifecycle.js';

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

// Keep secrets out of every log line (URL credentials are redacted by the logger anyway)
logger.addSecret(config.password);
logger.addSecret(apiKey);

async function startStdioMode(db: ZigbeeDatabase, mqtt: MqttListener, shutdown: () => Promise<void>) {
  logger.debug('Starting in STDIO mode...');
  const mcpServer = new ZigbeeMcpServer(db, mqtt, config.baseTopic);
  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);
  logger.info('MCP Server ready');

  // The client ends a stdio session by closing our stdin and expects us to exit (MCP lifecycle,
  // "Shutdown"). Clients can't always send a signal instead: with `docker exec -i`, the process in the
  // container would otherwise outlive the session, together with its MQTT connection.
  // Requests that arrived before the end of stdin are already being handled at this point; shutdown()
  // lets in-flight MQTT publishes finish and flushes stdout before exiting.
  if (stdinEndsSession()) {
    process.stdin.once('end', () => {
      logger.info('Client closed stdin');
      void shutdown();
    });
  } else {
    logger.debug('stdin is not connected to a client; collecting device data only');
  }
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

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Shutting down...');
    // Don't let a hanging MQTT connection keep the process alive
    setTimeout(() => process.exit(0), 5_000).unref();
    await mqtt.disconnect();
    db.close();
    // Exit once everything written to stdout so far (e.g. the last responses) has been handed over
    process.stdout.write('', () => process.exit(0));
  };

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
      await startStdioMode(db, mqtt, shutdown);
    }

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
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
