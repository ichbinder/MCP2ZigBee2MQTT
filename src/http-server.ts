import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { Server } from 'node:http';
import express from 'express';
import cors from 'cors';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { ZigbeeDatabase } from './database.js';
import { MqttListener } from './mqtt-listener.js';
import { ZigbeeMcpServer } from './mcp-server.js';
import { logger } from './logger.js';

export interface HttpServerOptions {
  db: ZigbeeDatabase;
  mqtt: MqttListener;
  baseTopic: string;
  /** Required for every MCP endpoint (Authorization: Bearer <key>). */
  apiKey: string;
  /** Close Streamable HTTP sessions that have no open request for this long (default: 30 minutes). */
  sessionIdleTimeoutMs?: number;
  /** Maximum number of concurrent Streamable HTTP sessions (default: 100). */
  maxSessions?: number;
}

export interface HttpServer {
  app: express.Express;
  /** Starts listening. Rejects if the port cannot be bound (e.g. already in use). */
  listen(port: number, host?: string): Promise<Server>;
  /** Number of open Streamable HTTP sessions. */
  sessionCount(): number;
  /** Closes Streamable HTTP sessions that have been idle for longer than the idle timeout. */
  closeIdleSessions(): Promise<void>;
  /** Closes all sessions and stops the HTTP server. */
  close(): Promise<void>;
}

interface StreamableSession {
  transport: StreamableHTTPServerTransport;
  openRequests: number;
  lastActive: number;
}

const DEFAULT_SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_MAX_SESSIONS = 100;

/** Accepts "Authorization: Bearer <key>" (or the bare key) and compares in constant time. */
export function isAuthorized(req: express.Request, apiKey: string): boolean {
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

function sendJsonRpcError(res: express.Response, status: number, code: number, message: string): void {
  res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });
}

/**
 * HTTP mode: serves MCP over Streamable HTTP (`/mcp`, current MCP spec) and the legacy
 * HTTP+SSE transport (`/sse` + `/messages`) for older clients, plus an unauthenticated `/health`.
 *
 * The MCP SDK allows only one transport per server instance, so every session gets its own
 * (lightweight) ZigbeeMcpServer sharing the database and MQTT connection.
 */
export function createHttpServer(options: HttpServerOptions): HttpServer {
  const { db, mqtt, baseTopic, apiKey } = options;
  const idleTimeoutMs = options.sessionIdleTimeoutMs ?? DEFAULT_SESSION_IDLE_TIMEOUT_MS;
  const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;

  const app = express();
  // Browser-based clients need to read the session ID returned by the server
  app.use(cors({ exposedHeaders: ['Mcp-Session-Id'] }));
  app.use(express.json());

  const requireApiKey: express.RequestHandler = (req, res, next) => {
    if (isAuthorized(req, apiKey)) {
      next();
      return;
    }
    res.status(401).json({ error: 'Unauthorized' });
  };

  // Health check endpoint (no authentication, no sensitive data)
  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      mqtt_connected: mqtt.isConnected(),
      ...db.getStats(),
    });
  });

  // --- Streamable HTTP transport (/mcp) ---------------------------------------------------

  const sessions = new Map<string, StreamableSession>();

  const handleStreamableRequest: express.RequestHandler = async (req, res) => {
    const header = req.headers['mcp-session-id'];
    const sessionId = typeof header === 'string' ? header : undefined;
    const session = sessionId ? sessions.get(sessionId) : undefined;

    if (session) {
      // Count open requests so a long-running call or a listening GET stream is not treated as idle
      session.openRequests++;
      session.lastActive = Date.now();
      res.on('close', () => {
        session.openRequests--;
        session.lastActive = Date.now();
      });
      await session.transport.handleRequest(req, res, req.body);
      return;
    }

    if (sessionId) {
      // Unknown or expired session: the client has to start a new one
      sendJsonRpcError(res, 404, -32001, 'Session not found');
      return;
    }

    if (req.method === 'POST' && isInitializeRequest(req.body)) {
      if (sessions.size >= maxSessions) {
        sendJsonRpcError(res, 503, -32000, 'Too many open sessions');
        return;
      }

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: id => {
          sessions.set(id, { transport, openRequests: 0, lastActive: Date.now() });
          logger.info(`New Streamable HTTP session ${id} from ${req.ip}`);
        },
      });
      // Set before connect(): the SDK chains its own close handling onto this one
      transport.onclose = () => {
        if (transport.sessionId) {
          sessions.delete(transport.sessionId);
        }
      };

      await new ZigbeeMcpServer(db, mqtt, baseTopic).connect(transport);
      await transport.handleRequest(req, res, req.body);
      return;
    }

    sendJsonRpcError(res, 400, -32000, 'Bad Request: Mcp-Session-Id header is required');
  };

  app.post('/mcp', requireApiKey, handleStreamableRequest);
  app.get('/mcp', requireApiKey, handleStreamableRequest);
  app.delete('/mcp', requireApiKey, handleStreamableRequest);

  // --- Legacy HTTP+SSE transport (/sse + /messages) ---------------------------------------

  // Active SSE transports keyed by sessionId, to route POST /messages to the right session
  const sseTransports = new Map<string, SSEServerTransport>();

  app.get('/sse', requireApiKey, async (req, res) => {
    logger.info('New SSE connection from:', req.ip);
    const transport = new SSEServerTransport('/messages', res);
    sseTransports.set(transport.sessionId, transport);
    res.on('close', () => {
      sseTransports.delete(transport.sessionId);
    });

    try {
      await new ZigbeeMcpServer(db, mqtt, baseTopic).connect(transport);
    } catch (error) {
      logger.error('Failed to start SSE session:', error);
      sseTransports.delete(transport.sessionId);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to start SSE session' });
      } else {
        res.end();
      }
    }
  });

  app.post('/messages', requireApiKey, async (req, res) => {
    const transport = sseTransports.get(req.query.sessionId as string);
    if (!transport) {
      res.status(400).json({ error: 'No transport found for sessionId' });
      return;
    }
    // Pass the body express.json() already parsed; the request stream has been consumed
    await transport.handlePostMessage(req, res, req.body);
  });

  // Errors thrown by async handlers end up here (Express 5 forwards rejected promises), as do
  // client errors such as invalid JSON bodies from express.json()
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const err = error as { status?: unknown; type?: unknown; message?: unknown };
    const status = typeof err.status === 'number' && err.status >= 400 && err.status < 600 ? err.status : 500;

    if (status >= 500) {
      logger.error('Error handling HTTP request:', error);
    } else {
      logger.debug('Rejected HTTP request:', err.message);
    }
    if (res.headersSent) {
      res.end();
    } else if (err.type === 'entity.parse.failed') {
      sendJsonRpcError(res, 400, -32700, 'Parse error: invalid JSON');
    } else {
      res.status(status).json({ error: status >= 500 ? 'Internal server error' : String(err.message ?? 'Bad Request') });
    }
  });

  // --- Lifecycle ----------------------------------------------------------------------------

  let httpServer: Server | undefined;
  let idleTimer: NodeJS.Timeout | undefined;

  async function closeIdleSessions(): Promise<void> {
    const cutoff = Date.now() - idleTimeoutMs;
    const idle = [...sessions.values()].filter(s => s.openRequests === 0 && s.lastActive <= cutoff);
    await Promise.allSettled(idle.map(s => s.transport.close()));
  }

  return {
    app,
    sessionCount: () => sessions.size,
    closeIdleSessions,

    listen(port, host) {
      return new Promise((resolve, reject) => {
        // Express 5 also calls this callback with an error, e.g. when the port is already in use
        const callback = (error?: Error) => {
          if (error) {
            reject(error);
            return;
          }
          idleTimer = setInterval(() => void closeIdleSessions(), Math.min(idleTimeoutMs, 60_000));
          idleTimer.unref();
          resolve(server);
        };
        const server = host ? app.listen(port, host, callback) : app.listen(port, callback);
        httpServer = server;
      });
    },

    async close() {
      if (idleTimer) {
        clearInterval(idleTimer);
      }
      await Promise.allSettled([...sessions.values()].map(s => s.transport.close()));
      await Promise.allSettled([...sseTransports.values()].map(t => t.close()));
      if (httpServer?.listening) {
        const closed = new Promise<void>(resolve => httpServer!.close(() => resolve()));
        // Don't wait for idle keep-alive connections to time out
        httpServer.closeAllConnections();
        await closed;
      }
    },
  };
}
