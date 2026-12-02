import { randomUUID } from 'node:crypto';
import { WebSocket, type RawData, type WebSocketServer } from 'ws';
import {
  clientMessageSchema,
  PROTOCOL_VERSION,
  serverMessageSchema,
  type ServerMessage,
} from '@tileworks/protocol';
import {
  ROOM_IDLE_TTL_MS,
  RoomManager,
  RoomManagerError,
} from './roomManager.js';

type ServerErrorCode = Extract<
  ServerMessage,
  { type: 'request.rejected' }
>['payload']['code'];

const MAX_CACHED_REQUESTS = 256;

function rawText(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function send(socket: WebSocket, message: ServerMessage): void {
  const validated = serverMessageSchema.parse(message);
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(validated));
}

export interface WebSocketRouterOptions {
  cleanupIntervalMs?: number;
  heartbeatIntervalMs?: number;
  now?: () => number;
}

export function attachWebSocketRouter(
  webSocketServer: WebSocketServer,
  manager: RoomManager,
  options: WebSocketRouterOptions = {},
): () => void {
  const sockets = new Map<string, WebSocket>();
  const cache = new Map<string, Map<string, ServerMessage[]>>();
  const inflight = new Map<string, Map<string, Promise<void>>>();
  const now = options.now ?? Date.now;

  const snapshotMessage = (
    room: ReturnType<RoomManager['getRoom']> & object,
  ): ServerMessage => ({
    v: PROTOCOL_VERSION,
    type: 'game.snapshot',
    roomId: room.roomId,
    serverTime: new Date(now()).toISOString(),
    version: room.version,
    payload: manager.snapshot(room),
  });
  const broadcast = (
    roomId: string,
    message: ServerMessage,
    exceptConnectionId?: string,
  ): void => {
    const room = manager.getRoom(roomId);
    if (!room) return;
    for (const seat of room.seats) {
      if (!seat.connectionId || seat.connectionId === exceptConnectionId)
        continue;
      const socket = sockets.get(seat.connectionId);
      if (socket) send(socket, message);
    }
  };

  const handle = async (
    socket: WebSocket,
    connectionId: string,
    text: string,
  ): Promise<void> => {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      send(socket, {
        v: PROTOCOL_VERSION,
        type: 'request.rejected',
        requestId: 'invalid',
        serverTime: new Date(now()).toISOString(),
        payload: {
          code: 'MALFORMED_MESSAGE',
          message: 'Message must be valid JSON.',
        },
      });
      return;
    }
    const requestId =
      typeof raw === 'object' &&
      raw !== null &&
      'requestId' in raw &&
      typeof raw.requestId === 'string'
        ? raw.requestId
        : 'invalid';
    const requestScope = scopeFor(connectionId, raw);
    const cached = cache.get(requestScope)?.get(requestId);
    if (cached) {
      for (const message of cached) send(socket, message);
      return;
    }
    const pending = inflight.get(requestScope)?.get(requestId);
    if (pending) {
      await pending;
      for (const message of cache.get(requestScope)?.get(requestId) ?? [])
        send(socket, message);
      return;
    }
    const parsed = clientMessageSchema.safeParse(raw);
    if (!parsed.success) {
      const versionValue =
        typeof raw === 'object' && raw !== null && 'v' in raw
          ? raw.v
          : undefined;
      const rejected: ServerMessage = {
        v: PROTOCOL_VERSION,
        type: 'request.rejected',
        requestId,
        serverTime: new Date(now()).toISOString(),
        payload: {
          code:
            versionValue !== undefined && versionValue !== PROTOCOL_VERSION
              ? 'UNSUPPORTED_VERSION'
              : parsed.error.issues.some((issue) =>
                    issue.path.includes('displayName'),
                  )
                ? 'NAME_INVALID'
                : 'MALFORMED_MESSAGE',
          message:
            versionValue !== undefined && versionValue !== PROTOCOL_VERSION
              ? 'Protocol version is not supported.'
              : parsed.error.issues.some((issue) =>
                    issue.path.includes('displayName'),
                  )
                ? 'Display name must be 1–24 visible characters.'
                : 'Message does not match the protocol schema.',
        },
      };
      send(socket, rejected);
      remember(requestScope, requestId, [rejected]);
      return;
    }

    const message = parsed.data;
    let finishRequest!: () => void;
    const requestFinished = new Promise<void>((resolveRequest) => {
      finishRequest = resolveRequest;
    });
    const requestMap = inflight.get(requestScope) ?? new Map();
    requestMap.set(message.requestId, requestFinished);
    inflight.set(requestScope, requestMap);
    const ownMessages: ServerMessage[] = [];
    let extraCacheScope: string | undefined;
    const sendOwn = (outgoing: ServerMessage) => {
      ownMessages.push(outgoing);
      send(socket, outgoing);
    };
    const reject = (
      code: ServerErrorCode,
      detail: string,
      roomId?: string,
      currentVersion?: number,
    ) => {
      const outgoing: ServerMessage = {
        v: PROTOCOL_VERSION,
        type: 'request.rejected',
        requestId: message.requestId,
        ...(roomId ? { roomId } : {}),
        ...(currentVersion !== undefined ? { version: currentVersion } : {}),
        serverTime: new Date(now()).toISOString(),
        payload: {
          code,
          message: detail,
          ...(currentVersion !== undefined ? { currentVersion } : {}),
        },
      };
      sendOwn(outgoing);
    };

    try {
      if (message.type === 'room.create') {
        const grant = manager.createRoom(
          message.payload.displayName,
          connectionId,
        );
        const { room } = grant;
        sendOwn({
          v: PROTOCOL_VERSION,
          type: 'room.created',
          requestId: message.requestId,
          roomId: room.roomId,
          serverTime: new Date(now()).toISOString(),
          version: room.version,
          payload: {
            seatId: grant.seatId,
            recoveryCode: grant.recoveryCode,
            snapshot: manager.snapshot(room),
          },
        });
      } else if (message.type === 'room.join') {
        await manager.serialize(message.roomId, () => {
          const grant = manager.joinRoom(
            message.roomId,
            message.payload.displayName,
            connectionId,
          );
          const { room } = grant;
          sendOwn({
            v: PROTOCOL_VERSION,
            type: 'room.joined',
            requestId: message.requestId,
            roomId: room.roomId,
            serverTime: new Date(now()).toISOString(),
            version: room.version,
            payload: {
              seatId: grant.seatId,
              recoveryCode: grant.recoveryCode,
              snapshot: manager.snapshot(room),
            },
          });
          broadcast(
            room.roomId,
            {
              v: PROTOCOL_VERSION,
              type: 'presence.changed',
              roomId: room.roomId,
              serverTime: new Date(now()).toISOString(),
              version: room.version,
              payload: { seatId: room.seats[1].seatId, connected: true },
            },
            connectionId,
          );
          broadcast(room.roomId, snapshotMessage(room), connectionId);
        });
      } else if (message.type === 'game.start') {
        await manager.serialize(message.roomId, () => {
          const { seatId } = manager.authorize(message.roomId, connectionId);
          const room = manager.startGame(
            message.roomId,
            seatId,
            message.expectedVersion,
          );
          sendOwn({
            v: PROTOCOL_VERSION,
            type: 'request.accepted',
            requestId: message.requestId,
            roomId: room.roomId,
            serverTime: new Date(now()).toISOString(),
            version: room.version,
            payload: { requestType: message.type },
          });
          broadcast(room.roomId, snapshotMessage(room));
        });
      } else if (message.type === 'room.sync') {
        const room = manager.syncRoom(message.roomId, connectionId);
        sendOwn(snapshotMessage(room));
      } else if (message.type === 'seat.recover') {
        await manager.serialize(message.roomId, () => {
          const recovery = manager.recoverSeat(
            message.roomId,
            message.payload.recoveryCode,
            connectionId,
            peerIpFor(connectionId),
          );
          if (
            recovery.displacedConnectionId &&
            recovery.displacedConnectionId !== connectionId
          ) {
            sockets
              .get(recovery.displacedConnectionId)
              ?.close(4001, 'Seat recovered');
          }
          sendOwn({
            v: PROTOCOL_VERSION,
            type: 'seat.recovered',
            requestId: message.requestId,
            roomId: recovery.room.roomId,
            serverTime: new Date(now()).toISOString(),
            version: recovery.room.version,
            payload: {
              seatId: recovery.seatId,
              snapshot: manager.snapshot(recovery.room),
            },
          });
          extraCacheScope = `seat:${recovery.seatId}`;
          if (!recovery.wasConnected) {
            broadcast(
              recovery.room.roomId,
              {
                v: PROTOCOL_VERSION,
                type: 'presence.changed',
                roomId: recovery.room.roomId,
                serverTime: new Date(now()).toISOString(),
                version: recovery.room.version,
                payload: { seatId: recovery.seatId, connected: true },
              },
              connectionId,
            );
          }
          broadcast(
            recovery.room.roomId,
            snapshotMessage(recovery.room),
            connectionId,
          );
        });
      } else {
        if ('roomId' in message)
          manager.authorize(message.roomId, connectionId);
        reject(
          'NOT_IMPLEMENTED',
          'This command is defined in the protocol and will be enabled in its assigned milestone.',
          'roomId' in message ? message.roomId : undefined,
        );
      }
    } catch (error) {
      if (error instanceof RoomManagerError)
        reject(
          error.code,
          error.message,
          'roomId' in message ? message.roomId : undefined,
          error.currentVersion,
        );
      else
        reject(
          'INTERNAL_ERROR',
          'The request could not be completed safely.',
          'roomId' in message ? message.roomId : undefined,
        );
    }
    remember(requestScope, message.requestId, ownMessages);
    if (extraCacheScope)
      remember(extraCacheScope, message.requestId, ownMessages);
    requestMap.delete(message.requestId);
    finishRequest();
  };

  const peerIps = new Map<string, string>();
  webSocketServer.on('connection', (socket, request) => {
    const connectionId = randomUUID();
    sockets.set(connectionId, socket);
    peerIps.set(connectionId, request.socket.remoteAddress ?? 'unknown');
    send(socket, {
      v: PROTOCOL_VERSION,
      type: 'server.hello',
      serverTime: new Date(now()).toISOString(),
      payload: { service: 'tileworks-server' },
    });
    socket.on('message', (data) => {
      void handle(socket, connectionId, rawText(data));
    });
    socket.on('close', () => {
      const disconnected = manager.disconnect(connectionId);
      sockets.delete(connectionId);
      cache.delete(`connection:${connectionId}`);
      inflight.delete(`connection:${connectionId}`);
      peerIps.delete(connectionId);
      if (!disconnected) return;
      const room = manager.getRoom(disconnected.roomId);
      if (!room) return;
      const presence: ServerMessage = {
        v: PROTOCOL_VERSION,
        type: 'presence.changed',
        roomId: room.roomId,
        serverTime: new Date(now()).toISOString(),
        version: room.version,
        payload: { seatId: disconnected.seatId, connected: false },
      };
      broadcast(room.roomId, presence);
      broadcast(room.roomId, snapshotMessage(room));
    });
  });

  const cleanupIntervalMs = options.cleanupIntervalMs ?? 60_000;
  const cleanupTimer =
    cleanupIntervalMs > 0
      ? setInterval(() => {
          const cutoff = now() - ROOM_IDLE_TTL_MS;
          const expiredRooms = manager
            .allRooms()
            .filter((room) => room.lastActivityAt <= cutoff);
          for (const room of expiredRooms) {
            const notice: ServerMessage = {
              v: PROTOCOL_VERSION,
              type: 'room.expired',
              roomId: room.roomId,
              serverTime: new Date(now()).toISOString(),
              payload: { reason: 'idle' },
            };
            broadcast(room.roomId, notice);
            manager.deleteRoom(room.roomId);
          }
          const activeSeatScopes = new Set(
            manager
              .allRooms()
              .flatMap((room) =>
                room.seats.map((seat) => `seat:${seat.seatId}`),
              ),
          );
          for (const scope of cache.keys()) {
            if (scope.startsWith('seat:') && !activeSeatScopes.has(scope))
              cache.delete(scope);
          }
          for (const scope of inflight.keys()) {
            if (scope.startsWith('seat:') && !activeSeatScopes.has(scope))
              inflight.delete(scope);
          }
        }, cleanupIntervalMs)
      : null;
  cleanupTimer?.unref();

  const aliveSockets = new WeakSet<WebSocket>();
  for (const socket of webSocketServer.clients) aliveSockets.add(socket);
  webSocketServer.on('connection', (socket) => {
    aliveSockets.add(socket);
    socket.on('pong', () => aliveSockets.add(socket));
  });
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 30_000;
  const heartbeatTimer =
    heartbeatIntervalMs > 0
      ? setInterval(() => {
          for (const socket of webSocketServer.clients) {
            if (!aliveSockets.has(socket)) {
              socket.terminate();
              continue;
            }
            aliveSockets.delete(socket);
            socket.ping();
          }
        }, heartbeatIntervalMs)
      : null;
  heartbeatTimer?.unref();

  function remember(
    scope: string,
    requestId: string,
    messages: ServerMessage[],
  ): void {
    if (requestId === 'invalid') return;
    const requests = cache.get(scope) ?? new Map<string, ServerMessage[]>();
    requests.set(requestId, [...messages]);
    cache.set(scope, requests);
    while (requests.size > MAX_CACHED_REQUESTS)
      requests.delete(requests.keys().next().value!);
  }

  function scopeFor(connectionId: string, raw: unknown): string {
    const type =
      typeof raw === 'object' && raw !== null && 'type' in raw
        ? raw.type
        : undefined;
    if (type === 'room.create' || type === 'room.join')
      return `connection:${connectionId}`;
    const binding = manager.binding(connectionId);
    if (binding) return `seat:${binding.seatId}`;
    return `connection:${connectionId}`;
  }

  function peerIpFor(connectionId: string): string {
    return peerIps.get(connectionId) ?? 'unknown';
  }

  return () => {
    if (cleanupTimer) clearInterval(cleanupTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
  };
}
