import {
  createHash,
  randomBytes,
  randomUUID,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';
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
export const RECOVERY_WINDOW_MS = 15 * 60 * 1000;
export const MAX_RECOVERY_ATTEMPTS = 5;

export type RoomErrorCode =
  | 'INVALID_REQUEST'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'NAME_INVALID'
  | 'NOT_AUTHORIZED'
  | 'ROOM_NOT_READY'
  | 'STALE_VERSION'
  | 'RECOVERY_FAILED'
  | 'RATE_LIMITED';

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
  generateRecoveryCode?: () => string;
}

interface ConnectionBinding {
  roomId: string;
  seatId: string;
}

export interface RoomSeatGrant {
  room: GameRoom;
  seatId: string;
  recoveryCode: string;
}

export interface SeatRecovery {
  room: GameRoom;
  seatId: string;
  displacedConnectionId: string | null;
  wasConnected: boolean;
}

function cryptoRandom(): number {
  return randomInt(0, 0x1_0000_0000) / 0x1_0000_0000;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function createRecoveryCode(): string {
  const bytes = randomBytes(20);
  let bits = 0;
  let value = 0;
  let encoded = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      encoded += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) encoded += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return encoded.match(/.{1,4}/gu)!.join('-');
}

function recoveryHash(code: string): Buffer {
  const normalized = code.replace(/[\s-]/gu, '').toUpperCase();
  return createHash('sha256').update(normalized).digest();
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
  private readonly generateRecoveryCode: () => string;
  private readonly connections = new Map<string, ConnectionBinding>();
  private readonly recoveryHashes = new Map<string, Buffer>();
  private readonly recoveryAttempts = new Map<
    string,
    { count: number; expiresAt: number }
  >();
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(private readonly options: RoomManagerOptions) {
    this.now = options.now ?? Date.now;
    this.random = options.random ?? cryptoRandom;
    this.shuffle = options.shuffle ?? fisherYatesShuffle;
    this.generateRoomId =
      options.generateRoomId ?? (() => randomBytes(24).toString('base64url'));
    this.generateSeatId = options.generateSeatId ?? randomUUID;
    this.generateRecoveryCode =
      options.generateRecoveryCode ?? createRecoveryCode;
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

  createRoom(displayName: string, connectionId: string): RoomSeatGrant {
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
    const recoveryCode = this.generateRecoveryCode();
    this.recoveryHashes.set(seat.seatId, recoveryHash(recoveryCode));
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
    return { room, seatId: seat.seatId, recoveryCode };
  }

  joinRoom(
    roomId: string,
    displayName: string,
    connectionId: string,
  ): RoomSeatGrant {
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
    const recoveryCode = this.generateRecoveryCode();
    this.recoveryHashes.set(seat.seatId, recoveryHash(recoveryCode));
    room.seats.push(seat);
    room.version += 1;
    room.lastActivityAt = this.now();
    this.connections.set(connectionId, { roomId, seatId: seat.seatId });
    return { room, seatId: seat.seatId, recoveryCode };
  }

  recoverSeat(
    roomId: string,
    recoveryCode: string,
    connectionId: string,
    rateLimitKey: string,
  ): SeatRecovery {
    if (this.connections.has(connectionId))
      throw new RoomManagerError(
        'INVALID_REQUEST',
        'This connection already occupies a room seat.',
      );
    const room = this.requireRoom(roomId);
    const attemptKeys = [
      `room:${roomId}:ip:${rateLimitKey}`,
      `room:${roomId}:connection:${connectionId}`,
    ];
    this.checkRecoveryRateLimit(attemptKeys);
    const candidateHash = recoveryHash(recoveryCode);
    const dummyHash = Buffer.alloc(32, 0);
    let matchedSeat: RoomSeat | null = null;
    for (const seat of room.seats) {
      const expectedHash = this.recoveryHashes.get(seat.seatId) ?? dummyHash;
      if (timingSafeEqual(candidateHash, expectedHash)) matchedSeat = seat;
    }
    if (!matchedSeat) {
      this.recordRecoveryFailure(attemptKeys);
      throw new RoomManagerError(
        'RECOVERY_FAILED',
        'The recovery code is invalid or expired.',
      );
    }
    for (const key of attemptKeys) this.recoveryAttempts.delete(key);
    const displacedConnectionId = matchedSeat.connectionId;
    const wasConnected = matchedSeat.connected;
    if (displacedConnectionId) this.connections.delete(displacedConnectionId);
    matchedSeat.connectionId = connectionId;
    matchedSeat.connected = true;
    this.connections.set(connectionId, { roomId, seatId: matchedSeat.seatId });
    room.lastActivityAt = this.now();
    return {
      room,
      seatId: matchedSeat.seatId,
      displacedConnectionId,
      wasConnected,
    };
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
      this.deleteRoom(room.roomId);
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
      this.recoveryHashes.delete(seat.seatId);
    }
    for (const key of this.recoveryAttempts.keys()) {
      if (key.startsWith(`room:${roomId}:`)) this.recoveryAttempts.delete(key);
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

  private checkRecoveryRateLimit(keys: string[]): void {
    const now = this.now();
    for (const key of keys) {
      const bucket = this.recoveryAttempts.get(key);
      if (!bucket) continue;
      if (bucket.expiresAt <= now) {
        this.recoveryAttempts.delete(key);
        continue;
      }
      if (bucket.count >= MAX_RECOVERY_ATTEMPTS)
        throw new RoomManagerError(
          'RATE_LIMITED',
          'Too many recovery attempts. Try again later.',
        );
    }
  }

  private recordRecoveryFailure(keys: string[]): void {
    const now = this.now();
    for (const key of keys) {
      const existing = this.recoveryAttempts.get(key);
      if (!existing || existing.expiresAt <= now) {
        this.recoveryAttempts.set(key, {
          count: 1,
          expiresAt: now + RECOVERY_WINDOW_MS,
        });
      } else {
        existing.count += 1;
      }
    }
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
