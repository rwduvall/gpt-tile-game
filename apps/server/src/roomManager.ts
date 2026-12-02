import { randomBytes, randomUUID, randomInt } from 'node:crypto';
import {
  createGameState,
  fisherYatesShuffle,
  type RandomSource,
  type ShuffleFunction,
  type TileColor,
} from '@tileworks/game-engine';
import {
  publicRoomSnapshotSchema,
  type PublicRoomSnapshot,
} from '@tileworks/protocol';
import type {
  GameRepository,
  GameRoom,
  RoomSeat,
} from './repositories/GameRepository.js';

export const ROOM_IDLE_TTL_MS = 30 * 60 * 1000;

export type RoomErrorCode =
  | 'INVALID_REQUEST'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'NAME_INVALID'
  | 'NOT_AUTHORIZED'
  | 'ROOM_NOT_READY'
  | 'STALE_VERSION';

export class RoomManagerError extends Error {
  constructor(
    readonly code: RoomErrorCode,
    message: string,
    readonly currentVersion?: number,
  ) {
    super(message);
    this.name = 'RoomManagerError';
  }
}

export interface RoomManagerOptions {
  repository: GameRepository;
  now?: () => number;
  random?: RandomSource;
  shuffle?: ShuffleFunction<TileColor>;
  generateRoomId?: () => string;
  generateSeatId?: () => string;
}

interface ConnectionBinding {
  roomId: string;
  seatId: string;
}

function cryptoRandom(): number {
  return randomInt(0, 0x1_0000_0000) / 0x1_0000_0000;
}

function validDisplayName(name: string): string {
  const clean = name.trim();
  if (
    clean.length < 1 ||
    clean.length > 24 ||
    [...clean].some((character) => {
      const code = character.codePointAt(0)!;
      return code < 32 || code === 127;
    })
  ) {
    throw new RoomManagerError(
      'NAME_INVALID',
      'Display name must be 1–24 visible characters.',
    );
  }
  return clean;
}

export class RoomManager {
  private readonly now: () => number;
  private readonly random: RandomSource;
  private readonly shuffle: ShuffleFunction<TileColor>;
  private readonly generateRoomId: () => string;
  private readonly generateSeatId: () => string;
  private readonly connections = new Map<string, ConnectionBinding>();
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(private readonly options: RoomManagerOptions) {
    this.now = options.now ?? Date.now;
    this.random = options.random ?? cryptoRandom;
    this.shuffle = options.shuffle ?? fisherYatesShuffle;
    this.generateRoomId =
      options.generateRoomId ?? (() => randomBytes(24).toString('base64url'));
    this.generateSeatId = options.generateSeatId ?? randomUUID;
  }

  serialize<T>(roomId: string, task: () => Promise<T> | T): Promise<T> {
    const previous = this.queues.get(roomId) ?? Promise.resolve();
    const next = previous.then(task);
    this.queues.set(
      roomId,
      next.then(
        () => undefined,
        () => undefined,
      ),
    );
    return next;
  }

  createRoom(displayName: string, connectionId: string): GameRoom {
    this.cleanupExpired();
    if (this.connections.has(connectionId))
      throw new RoomManagerError(
        'INVALID_REQUEST',
        'This connection already occupies a room seat.',
      );
    const cleanName = validDisplayName(displayName);
    let id = this.generateRoomId();
    while (this.options.repository.get(id)) id = this.generateRoomId();
    const now = this.now();
    const seat: RoomSeat = {
      seatId: this.generateSeatId(),
      displayName: cleanName,
      connected: true,
      connectionId,
    };
    const room: GameRoom = {
      roomId: id,
      hostSeatId: seat.seatId,
      seats: [seat],
      state: null,
      version: 0,
      createdAt: now,
      lastActivityAt: now,
    };
    this.options.repository.create(room);
    this.connections.set(connectionId, { roomId: id, seatId: seat.seatId });
    return room;
  }

  joinRoom(
    roomId: string,
    displayName: string,
    connectionId: string,
  ): GameRoom {
    this.cleanupExpired();
    if (this.connections.has(connectionId))
      throw new RoomManagerError(
        'INVALID_REQUEST',
        'This connection already occupies a room seat.',
      );
    const room = this.requireRoom(roomId);
    if (room.seats.length >= 2 || room.state !== null)
      throw new RoomManagerError('ROOM_FULL', 'This room has no open seat.');
    const cleanName = validDisplayName(displayName);
    const seat: RoomSeat = {
      seatId: this.generateSeatId(),
      displayName: cleanName,
      connected: true,
      connectionId,
    };
    room.seats.push(seat);
    room.version += 1;
    room.lastActivityAt = this.now();
    this.connections.set(connectionId, { roomId, seatId: seat.seatId });
    return room;
  }

  startGame(roomId: string, seatId: string, expectedVersion: number): GameRoom {
    const room = this.requireRoom(roomId);
    this.checkVersion(room, expectedVersion);
    if (seatId !== room.hostSeatId)
      throw new RoomManagerError(
        'NOT_AUTHORIZED',
        'Only the host can start the game.',
      );
    if (room.seats.length !== 2 || room.state !== null)
      throw new RoomManagerError(
        'ROOM_NOT_READY',
        'Two players must be seated before the host can start.',
      );
    const state = createGameState(
      room.seats.map(({ seatId: id, displayName }) => ({
        seatId: id,
        displayName,
      })),
      { roomId, random: this.random, shuffle: this.shuffle },
    );
    state.version = room.version + 1;
    room.state = state;
    room.version = state.version;
    room.lastActivityAt = this.now();
    return room;
  }

  syncRoom(roomId: string, connectionId: string): GameRoom {
    this.cleanupExpired();
    const room = this.requireRoom(roomId);
    this.authorize(roomId, connectionId);
    room.lastActivityAt = this.now();
    return room;
  }

  authorize(
    roomId: string,
    connectionId: string,
  ): { seatId: string; room: GameRoom } {
    const binding = this.connections.get(connectionId);
    if (!binding || binding.roomId !== roomId)
      throw new RoomManagerError(
        'NOT_AUTHORIZED',
        'This connection does not occupy a seat in this room.',
      );
    const room = this.requireRoom(roomId);
    room.lastActivityAt = this.now();
    return { seatId: binding.seatId, room };
  }

  binding(connectionId: string): ConnectionBinding | undefined {
    return this.connections.get(connectionId);
  }

  disconnect(connectionId: string): { roomId: string; seatId: string } | null {
    const binding = this.connections.get(connectionId);
    if (!binding) return null;
    this.connections.delete(connectionId);
    const room = this.options.repository.get(binding.roomId);
    const seat = room?.seats.find((item) => item.seatId === binding.seatId);
    if (!room || !seat) return null;
    seat.connected = false;
    seat.connectionId = null;
    room.lastActivityAt = this.now();
    return { roomId: room.roomId, seatId: seat.seatId };
  }

  cleanupExpired(now = this.now()): string[] {
    const expired: string[] = [];
    for (const room of this.options.repository.all()) {
      if (now - room.lastActivityAt < ROOM_IDLE_TTL_MS) continue;
      for (const seat of room.seats) {
        if (seat.connectionId) this.connections.delete(seat.connectionId);
      }
      this.options.repository.delete(room.roomId);
      expired.push(room.roomId);
    }
    return expired;
  }

  getRoom(roomId: string): GameRoom | undefined {
    return this.options.repository.get(roomId);
  }

  allRooms(): GameRoom[] {
    return this.options.repository.all();
  }

  deleteRoom(roomId: string): boolean {
    const room = this.options.repository.get(roomId);
    if (!room) return false;
    for (const seat of room.seats) {
      if (seat.connectionId) this.connections.delete(seat.connectionId);
    }
    return this.options.repository.delete(roomId);
  }

  snapshot(room: GameRoom): PublicRoomSnapshot {
    const game = room.state;
    const snapshot: PublicRoomSnapshot = {
      roomId: room.roomId,
      hostSeatId: room.hostSeatId,
      seats: room.seats.map(({ seatId, displayName, connected }) => ({
        seatId,
        displayName,
        connected,
      })),
      game: game
        ? {
            phase: game.phase,
            players: game.players,
            activeSeatId: game.activeSeatId,
            roundStartingSeatId: game.roundStartingSeatId,
            nextStartingSeatId: game.nextStartingSeatId,
            startMarkerAvailableInCenter: game.startMarkerAvailableInCenter,
            factories: game.factories,
            center: game.center,
            bagRemaining: game.bag.length,
            round: game.round,
            version: game.version,
            lastRoundSummary: game.lastRoundSummary,
            result: game.result,
          }
        : null,
      version: room.version,
    };
    return publicRoomSnapshotSchema.parse(snapshot);
  }

  private requireRoom(roomId: string): GameRoom {
    const room = this.options.repository.get(roomId);
    if (!room)
      throw new RoomManagerError(
        'ROOM_NOT_FOUND',
        'That room does not exist or has expired.',
      );
    if (this.now() - room.lastActivityAt >= ROOM_IDLE_TTL_MS) {
      this.deleteRoom(roomId);
      throw new RoomManagerError(
        'ROOM_NOT_FOUND',
        'That room does not exist or has expired.',
      );
    }
    return room;
  }

  private checkVersion(room: GameRoom, expectedVersion: number): void {
    if (expectedVersion !== room.version) {
      throw new RoomManagerError(
        'STALE_VERSION',
        'The room changed. Refresh the game state and try again.',
        room.version,
      );
    }
  }
}
