import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { InMemoryGameRepository } from './repositories/InMemoryGameRepository.js';
import { RoomManager } from './roomManager.js';
import { attachWebSocketRouter } from './websocketRouter.js';

export interface TileworksServerOptions {
  port?: number;
  host?: string;
  cleanupIntervalMs?: number;
  heartbeatIntervalMs?: number;
  undoWindowMs?: number;
  continueDelayMs?: number;
  manager?: RoomManager;
  allowedOrigins?: string[];
  allowMissingOrigin?: boolean;
}

export function createTileworksServer(options: TileworksServerOptions = {}) {
  const port = options.port ?? Number(process.env.PORT ?? 3001);
  const host = options.host ?? process.env.HOST ?? '0.0.0.0';
  const manager =
    options.manager ??
    new RoomManager({ repository: new InMemoryGameRepository() });
  const httpServer = createServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({ status: 'ok', service: 'tileworks-server' }),
      );
      return;
    }
    response.writeHead(404);
    response.end();
  });
  const webSocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
  });
  const allowedOrigins = new Set(
    options.allowedOrigins ??
      (process.env.ALLOWED_ORIGINS
        ? process.env.ALLOWED_ORIGINS.split(',')
            .map((origin) => origin.trim())
            .filter(Boolean)
        : ['http://localhost:3000', 'http://127.0.0.1:3000']),
  );
  const allowMissingOrigin =
    options.allowMissingOrigin ?? process.env.ALLOW_MISSING_ORIGIN !== 'false';
  httpServer.on('upgrade', (request, socket, head) => {
    const origin = request.headers.origin;
    if (
      (origin && !allowedOrigins.has(origin)) ||
      (!origin && !allowMissingOrigin)
    ) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
      webSocketServer.emit('connection', webSocket, request);
    });
  });
  const detachRouter = attachWebSocketRouter(webSocketServer, manager, {
    cleanupIntervalMs: options.cleanupIntervalMs,
    heartbeatIntervalMs: options.heartbeatIntervalMs,
    undoWindowMs: options.undoWindowMs,
    continueDelayMs: options.continueDelayMs,
  });

  const listen = (): Promise<Server> =>
    new Promise((resolveListen, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, host, () => {
        httpServer.off('error', reject);
        resolveListen(httpServer);
      });
    });

  const close = async (): Promise<void> => {
    detachRouter();
    for (const client of webSocketServer.clients) client.terminate();
    await new Promise<void>((resolveClose) =>
      webSocketServer.close(() => resolveClose()),
    );
    if (httpServer.listening)
      await new Promise<void>((resolveClose, reject) =>
        httpServer.close((error) => (error ? reject(error) : resolveClose())),
      );
  };

  return { httpServer, webSocketServer, manager, listen, close };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const server = createTileworksServer();
  await server.listen();
  const address = server.httpServer.address();
  const port =
    address && typeof address !== 'string'
      ? address.port
      : Number(process.env.PORT ?? 3001);
  console.log(`Tileworks server listening on http://0.0.0.0:${port}`);
}
