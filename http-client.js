#!/usr/bin/env node

/**
 * stdio <-> HTTP/SSE bridge for MCP clients that only speak stdio (e.g. Claude Desktop).
 * Connects to the server's /sse endpoint and forwards JSON-RPC messages in both directions.
 *
 * Environment variables:
 *   MCP_SERVER_URL  Base URL of the server (default: http://localhost:3235)
 *   MCP_API_KEY     The server's API key (required when the server runs in HTTP mode)
 *
 * Example: MCP_SERVER_URL=http://192.168.1.100:3235 MCP_API_KEY=... node http-client.js
 */

import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const serverUrl = (process.env.MCP_SERVER_URL || 'http://localhost:3235').replace(/\/+$/, '');
const apiKey = process.env.MCP_API_KEY || '';
const authHeaders = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};

// Upstream: the MCP server over HTTP/SSE. The API key is sent on the SSE stream (GET /sse)
// and on every message (POST /messages); the SDK takes care of the session ID.
const upstream = new SSEClientTransport(new URL(`${serverUrl}/sse`), {
  eventSourceInit: {
    fetch: (url, init) => fetch(url, { ...init, headers: { ...init?.headers, ...authHeaders } }),
  },
  requestInit: { headers: authHeaders },
});

// Downstream: the local MCP client talking to us over stdin/stdout.
const downstream = new StdioServerTransport();

let shuttingDown = false;
async function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  await Promise.allSettled([upstream.close(), downstream.close()]);
  process.exit(code);
}

downstream.onmessage = message => {
  upstream.send(message).catch(error => console.error('Failed to forward message to server:', error.message));
};
upstream.onmessage = message => {
  downstream.send(message).catch(error => console.error('Failed to forward message to client:', error.message));
};
upstream.onerror = error => console.error('Server connection error:', error.message);
upstream.onclose = () => shutdown(0);

process.stdin.on('end', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

try {
  // Connect upstream first so no message from the client arrives before we can forward it
  await upstream.start();
  await downstream.start();
  console.error(`✓ Connected to MCP server: ${serverUrl}`);
} catch (error) {
  console.error('Could not connect to MCP server:', error.message);
  await shutdown(1);
}
