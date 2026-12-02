import { once } from 'node:events';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { createTileworksServer } from '../index.js';

interface WireMessage {
  type: string;
  [key: string]: unknown;
}

class TestClient {
  readonly messages: WireMessage[] = [];
  private readonly waiters: Array<{
    predicate: (message: WireMessage) => boolean;
    resolve: (message: WireMessage) => void;
    reject: (error: Error) => void;
  }> = [];

  constructor(readonly socket: WebSocket) {
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString()) as WireMessage;
      const index = this.waiters.findIndex((waiter) =>
        waiter.predicate(message),
      );
      if (index < 0) {
        this.messages.push(message);
        return;
      }
      const waiter = this.waiters.splice(index, 1)[0];
      waiter.resolve(message);
    });
  }

  next(type: string, timeoutMs = 3000): Promise<WireMessage> {
    return this.nextAny([type], timeoutMs);
  }

  nextAny(types: string[], timeoutMs = 3000): Promise<WireMessage> {
    const index = this.messages.findIndex((message) =>
      types.includes(message.type),
    );
    if (index >= 0) return Promise.resolve(this.messages.splice(index, 1)[0]);
    return new Promise((resolveMessage, reject) => {
      const predicate = (message: WireMessage) => types.includes(message.type);
      const timer = setTimeout(() => {
        const index = this.waiters.findIndex(
          (candidate) => candidate.predicate === predicate,
        );
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error(`Timed out waiting for ${types.join(' or ')}`));
      }, timeoutMs);
      const waiter = {
        predicate,
        resolve: (message: WireMessage) => {
          clearTimeout(timer);
          resolveMessage(message);
        },
        reject,
      };
      this.waiters.push(waiter);
    });
  }

  send(message: unknown): void {
    this.socket.send(JSON.stringify(message));
  }
}

describe('WebSocket room lifecycle', () => {
  const servers: ReturnType<typeof createTileworksServer>[] = [];
  const clients: TestClient[] = [];

  afterEach(async () => {
    for (const client of clients.splice(0)) client.socket.terminate();
    for (const server of servers.splice(0)) await server.close();
  });

  async function startServer(
    options: Parameters<typeof createTileworksServer>[0] = {},
  ) {
    const app = createTileworksServer({
      port: 0,
      host: '127.0.0.1',
      cleanupIntervalMs: 0,
      ...options,
    });
    servers.push(app);
    await app.listen();
    const address = app.httpServer.address();
    if (!address || typeof address === 'string')
      throw new Error('Server did not bind a TCP port.');
    return `ws://127.0.0.1:${address.port}`;
  }

  async function connect(url: string, origin?: string): Promise<TestClient> {
    const socket = new WebSocket(url, origin ? { origin } : {});
    const client = new TestClient(socket);
    clients.push(client);
    await once(socket, 'open');
    await client.next('server.hello');
    return client;
  }

  it('creates and joins private two-seat rooms, broadcasts snapshots, and starts for the host', async () => {
    const url = await startServer();
    const host = await connect(url);
    const guest = await connect(url);
    const third = await connect(url);

    const create = {
      v: 1,
      type: 'room.create',
      requestId: 'create-1',
      payload: { displayName: 'Host' },
    };
    host.send(create);
    const created = await host.next('room.created');
    expect(created.version).toBe(0);
    const roomId = created.roomId as string;
    const hostSeatId = (created.payload as { seatId: string }).seatId;
    expect(
      (created.payload as { snapshot: { seats: unknown[] } }).snapshot.seats,
    ).toHaveLength(1);

    host.send(create);
    expect((await host.next('room.created')).roomId).toBe(roomId);
    const joinMessage = {
      v: 1,
      type: 'room.join',
      requestId: 'join-1',
      roomId,
      payload: { displayName: 'Guest' },
    };
    guest.send(joinMessage);
    guest.send(joinMessage);
    const joined = await guest.next('room.joined');
    const duplicateJoin = await guest.next('room.joined');
    expect(joined.version).toBe(1);
    expect(duplicateJoin.version).toBe(1);
    expect(
      (joined.payload as { snapshot: { seats: unknown[] } }).snapshot.seats,
    ).toHaveLength(2);
    expect((await host.next('presence.changed')).type).toBe('presence.changed');
    expect((await host.next('game.snapshot')).version).toBe(1);

    third.send({
      v: 1,
      type: 'room.join',
      requestId: 'join-third',
      roomId,
      payload: { displayName: 'Third' },
    });
    expect((await third.next('request.rejected')).payload).toMatchObject({
      code: 'ROOM_FULL',
    });

    host.send({
      v: 1,
      type: 'game.start',
      requestId: 'start-1',
      roomId,
      expectedVersion: 1,
      payload: {},
    });
    expect((await host.next('request.accepted')).version).toBe(2);
    const hostSnapshot = await host.next('game.snapshot');
    const guestSnapshot = await guest.next('game.snapshot');
    expect(hostSnapshot.version).toBe(guestSnapshot.version);
    expect(
      (
        hostSnapshot.payload as {
          game: { phase: string; players: Array<{ seatId: string }> };
        }
      ).game.phase,
    ).toBe('drafting');
    expect(
      (
        hostSnapshot.payload as { game: { players: Array<{ seatId: string }> } }
      ).game.players.map((player) => player.seatId),
    ).toContain(hostSeatId);
    expect(JSON.stringify(hostSnapshot)).not.toContain('discard');
  });

  it('serializes simultaneous room joins so only one guest claims the open seat', async () => {
    const url = await startServer();
    const host = await connect(url);
    const guestA = await connect(url);
    const guestB = await connect(url);
    host.send({
      v: 1,
      type: 'room.create',
      requestId: 'create-race',
      payload: { displayName: 'Host' },
    });
    const created = await host.next('room.created');
    const roomId = created.roomId as string;
    const join = (requestId: string, displayName: string) => ({
      v: 1,
      type: 'room.join',
      requestId,
      roomId,
      payload: { displayName },
    });
    guestA.send(join('join-a', 'A'));
    guestB.send(join('join-b', 'B'));
    const [a, b] = await Promise.all([
      guestA
        .nextAny(['room.joined', 'request.rejected'])
        .then((message) => message.type),
      guestB
        .nextAny(['room.joined', 'request.rejected'])
        .then((message) => message.type),
    ]);
    expect([a, b].filter((value) => value === 'room.joined')).toHaveLength(1);
    expect([a, b].filter((value) => value === 'request.rejected')).toHaveLength(
      1,
    );
    const room = servers[servers.length - 1].manager.getRoom(roomId);
    expect(room?.seats).toHaveLength(2);
  });

  it('recovers a disconnected seat with its secret code and restores an authoritative snapshot', async () => {
    const url = await startServer();
    const host = await connect(url);
    const guest = await connect(url);
    host.send({
      v: 1,
      type: 'room.create',
      requestId: 'recover-create',
      payload: { displayName: 'Host' },
    });
    const created = await host.next('room.created');
    const roomId = created.roomId as string;
    const hostGrant = created.payload as {
      seatId: string;
      recoveryCode: string;
    };
    guest.send({
      v: 1,
      type: 'room.join',
      requestId: 'recover-join',
      roomId,
      payload: { displayName: 'Guest' },
    });
    const joined = await guest.next('room.joined');
    await host.next('presence.changed');
    await host.next('game.snapshot');
    const guestGrant = joined.payload as {
      seatId: string;
      recoveryCode: string;
    };
    expect(hostGrant.recoveryCode).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){7}$/);
    expect(guestGrant.recoveryCode).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){7}$/);

    host.send({
      v: 1,
      type: 'game.start',
      requestId: 'recover-start',
      roomId,
      expectedVersion: 1,
      payload: {},
    });
    await host.next('request.accepted');
    expect((await host.next('game.snapshot')).payload).toMatchObject({
      game: { phase: 'drafting' },
    });
    expect((await guest.next('game.snapshot')).payload).toMatchObject({
      game: { phase: 'drafting' },
    });

    const guestClosed = once(guest.socket, 'close');
    guest.socket.close();
    await guestClosed;
    expect((await host.next('presence.changed')).payload).toMatchObject({
      seatId: guestGrant.seatId,
      connected: false,
    });
    await host.next('game.snapshot');

    const reclaimed = await connect(url);
    reclaimed.send({
      v: 1,
      type: 'seat.recover',
      requestId: 'recover-guest',
      roomId,
      payload: { recoveryCode: guestGrant.recoveryCode },
    });
    const recovered = await reclaimed.next('seat.recovered');
    expect(recovered.payload).toMatchObject({ seatId: guestGrant.seatId });
    expect(
      (
        recovered.payload as {
          snapshot: {
            seats: Array<{ seatId: string; connected: boolean }>;
            game: { phase: string; version: number };
          };
        }
      ).snapshot.seats.find((seat) => seat.seatId === guestGrant.seatId)
        ?.connected,
    ).toBe(true);
    expect(
      (
        recovered.payload as {
          snapshot: { game: { phase: string; version: number } };
        }
      ).snapshot.game,
    ).toMatchObject({ phase: 'drafting', version: 2 });
    expect((await host.next('presence.changed')).payload).toMatchObject({
      seatId: guestGrant.seatId,
      connected: true,
    });
    await host.next('game.snapshot');

    const serialized = JSON.stringify(recovered);
    expect(serialized).not.toContain('recoveryCode');
    expect(serialized).not.toContain(guestGrant.recoveryCode);
    const room = servers[servers.length - 1].manager.getRoom(roomId)!;
    expect(JSON.stringify(room)).not.toContain(guestGrant.recoveryCode);
    reclaimed.send({
      v: 1,
      type: 'room.sync',
      requestId: 'sync-reclaimed',
      roomId,
      payload: {},
    });
    expect((await reclaimed.next('game.snapshot')).payload).toMatchObject({
      roomId,
      seats: expect.any(Array),
    });
  });

  it('invalidates an old connected socket when a seat is reclaimed elsewhere', async () => {
    const url = await startServer();
    const host = await connect(url);
    const guest = await connect(url);
    host.send({
      v: 1,
      type: 'room.create',
      requestId: 'takeover-create',
      payload: { displayName: 'Host' },
    });
    const created = await host.next('room.created');
    const roomId = created.roomId as string;
    const hostGrant = created.payload as {
      seatId: string;
      recoveryCode: string;
    };
    guest.send({
      v: 1,
      type: 'room.join',
      requestId: 'takeover-join',
      roomId,
      payload: { displayName: 'Guest' },
    });
    await guest.next('room.joined');
    await host.next('presence.changed');
    await host.next('game.snapshot');
    const start = {
      v: 1,
      type: 'game.start',
      requestId: 'takeover-start',
      roomId,
      expectedVersion: 1,
      payload: {},
    };
    host.send(start);
    await host.next('request.accepted');
    await host.next('game.snapshot');
    await guest.next('game.snapshot');
    const reclaimed = await connect(url);
    const hostClosed = once(host.socket, 'close');
    reclaimed.send({
      v: 1,
      type: 'seat.recover',
      requestId: 'takeover-recover',
      roomId,
      payload: { recoveryCode: hostGrant.recoveryCode },
    });
    expect((await reclaimed.next('seat.recovered')).payload).toMatchObject({
      seatId: hostGrant.seatId,
    });
    const [closeCode] = await hostClosed;
    expect(closeCode).toBe(4001);
    reclaimed.send(start);
    expect((await reclaimed.next('request.accepted')).version).toBe(2);
    expect(
      servers[servers.length - 1].manager.getRoom(roomId)?.state?.version,
    ).toBe(2);
  });

  it('throttles repeated invalid recovery codes without revealing whether a seat exists', async () => {
    const url = await startServer();
    const host = await connect(url);
    host.send({
      v: 1,
      type: 'room.create',
      requestId: 'rate-create',
      payload: { displayName: 'Host' },
    });
    const created = await host.next('room.created');
    const roomId = created.roomId as string;
    const attacker = await connect(url);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      attacker.send({
        v: 1,
        type: 'seat.recover',
        requestId: `wrong-${attempt}`,
        roomId,
        payload: { recoveryCode: 'AAAAAAAAAAAAAAAA' },
      });
      expect((await attacker.next('request.rejected')).payload).toMatchObject({
        code: 'RECOVERY_FAILED',
        message: 'The recovery code is invalid or expired.',
      });
    }
    attacker.send({
      v: 1,
      type: 'seat.recover',
      requestId: 'wrong-6',
      roomId,
      payload: { recoveryCode: 'AAAAAAAAAAAAAAAA' },
    });
    expect((await attacker.next('request.rejected')).payload).toMatchObject({
      code: 'RATE_LIMITED',
    });
    expect(attacker.socket.readyState).toBe(WebSocket.OPEN);
  });

  it('allows configured local origins, rejects unlisted browser origins, and keeps pinged sockets alive', async () => {
    const url = await startServer({
      heartbeatIntervalMs: 10,
      allowedOrigins: ['http://tileworks.local'],
    });
    const allowed = await connect(url, 'http://tileworks.local');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(allowed.socket.readyState).toBe(WebSocket.OPEN);

    const denied = new WebSocket(url, { origin: 'https://untrusted.example' });
    const [error] = await once(denied, 'error');
    expect(error).toBeInstanceOf(Error);
    denied.terminate();
  });

  it('rejects malformed and unsupported messages, stale versions, and non-host starts without dropping sockets', async () => {
    const url = await startServer();
    const host = await connect(url);
    const guest = await connect(url);
    host.socket.send('{');
    expect((await host.next('request.rejected')).payload).toMatchObject({
      code: 'MALFORMED_MESSAGE',
    });
    host.send({
      v: 2,
      type: 'room.create',
      requestId: 'wrong-version',
      payload: { displayName: 'Host' },
    });
    expect((await host.next('request.rejected')).payload).toMatchObject({
      code: 'UNSUPPORTED_VERSION',
    });
    host.send({
      v: 1,
      type: 'room.create',
      requestId: 'bad-name',
      payload: { displayName: ' ' },
    });
    expect((await host.next('request.rejected')).payload).toMatchObject({
      code: 'NAME_INVALID',
    });

    host.send({
      v: 1,
      type: 'room.create',
      requestId: 'create-2',
      payload: { displayName: 'Host' },
    });
    const created = await host.next('room.created');
    const roomId = created.roomId as string;
    guest.send({
      v: 1,
      type: 'room.join',
      requestId: 'join-2',
      roomId,
      payload: { displayName: 'Guest' },
    });
    await guest.next('room.joined');

    host.send({
      v: 1,
      type: 'game.start',
      requestId: 'stale-start',
      roomId,
      expectedVersion: 0,
      payload: {},
    });
    expect((await host.next('request.rejected')).payload).toMatchObject({
      code: 'STALE_VERSION',
      currentVersion: 1,
    });
    guest.send({
      v: 1,
      type: 'game.start',
      requestId: 'guest-start',
      roomId,
      expectedVersion: 1,
      payload: {},
    });
    expect((await guest.next('request.rejected')).payload).toMatchObject({
      code: 'NOT_AUTHORIZED',
    });
    host.send({
      v: 1,
      type: 'game.start',
      requestId: 'good-start',
      roomId,
      expectedVersion: 1,
      payload: {},
    });
    expect((await host.next('request.accepted')).payload).toMatchObject({
      requestType: 'game.start',
    });
    expect((await guest.next('game.snapshot')).payload).toMatchObject({
      game: { phase: 'drafting' },
    });
    expect(host.socket.readyState).toBe(WebSocket.OPEN);
  });
});
