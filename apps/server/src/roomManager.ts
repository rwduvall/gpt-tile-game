import {
  createHash,
  randomBytes,
  randomUUID,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';
import {
  applyDraft,
  createGameState,
  fisherYatesShuffle,
  resolveRound,
  type DraftAction,
  type DraftEvent,
  type GameState,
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
  | 'RATE_LIMITED'
  | 'GAME_NOT_STARTED'
  | 'NOT_ACTIVE_PLAYER'
  | 'WRONG_PHASE'
  | 'INVALID_MOVE'
  | 'INVALID_SOURCE'
  | 'EMPTY_SOURCE'
  | 'COLOR_NOT_FOUND'
  | 'INVALID_DESTINATION'
  | 'PATTERN_LINE_FULL'
  | 'PATTERN_LINE_COLOR_MISMATCH'
  | 'COLOR_ALREADY_ON_WALL'
  | 'UNDO_NOT_ALLOWED'
  | 'ACTION_MISMATCH'
  | 'NOT_STARTER'
  | 'GAME_ALREADY_FINISHED'
  | 'ROOM_EXPIRED';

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

export interface PendingDraftTransition {
  room: GameRoom;
  actionId: string;
  actorSeatId: string;
  expiresAtEpochMs: number;
  events: DraftEvent[];
}

export interface FinalizedDraftTransition {
  room: GameRoom;
  roundResolved: boolean;
  gameFinished: boolean;
}

const DRAFT_ERROR_CODE: Record<string, RoomErrorCode> = {
  wrong_phase: 'WRONG_PHASE',
  not_active_player: 'NOT_ACTIVE_PLAYER',
  invalid_source: 'INVALID_SOURCE',
  empty_source: 'EMPTY_SOURCE',
  color_not_found: 'COLOR_NOT_FOUND',
  invalid_color: 'INVALID_MOVE',
  invalid_destination: 'INVALID_DESTINATION',
  pattern_line_full: 'PATTERN_LINE_FULL',
  pattern_line_color_mismatch: 'PATTERN_LINE_COLOR_MISMATCH',
  color_already_on_wall: 'COLOR_ALREADY_ON_WALL',
};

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
      pendingMove: null,
      cancelled: false,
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
    if (room.cancelled)
      throw new RoomManagerError('ROOM_EXPIRED', 'This room was cancelled.');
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
    if (room.cancelled)
      throw new RoomManagerError('ROOM_EXPIRED', 'This room was cancelled.');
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

  submitDraft(
    roomId: string,
    actorSeatId: string,
    expectedVersion: number,
    action: Omit<DraftAction, 'actorSeatId'>,
    undoWindowMs: number,
  ): PendingDraftTransition {
    const room = this.requireRoom(roomId);
    this.checkVersion(room, expectedVersion);
    const state = room.state;
    if (!state)
      throw new RoomManagerError(
        'GAME_NOT_STARTED',
        'The game has not started.',
      );
    if (state.phase !== 'drafting' || room.pendingMove)
      throw new RoomManagerError(
        'WRONG_PHASE',
        'A draft cannot be submitted now.',
        room.version,
      );
    const outcome = applyDraft(state, { ...action, actorSeatId });
    if (!outcome.ok)
      throw new RoomManagerError(
        DRAFT_ERROR_CODE[outcome.error.code] ?? 'INVALID_MOVE',
        outcome.error.message,
        room.version,
      );
    const actionId = randomUUID();
    const expiresAtEpochMs = this.now() + undoWindowMs;
    const pendingState: GameState = { ...outcome.state, phase: 'pendingUndo' };
    room.state = pendingState;
    room.pendingMove = {
      actionId,
      actorSeatId,
      beforeState: state,
      expiresAtEpochMs,
      phaseVersion: pendingState.version,
    };
    room.version = pendingState.version;
    room.lastActivityAt = this.now();
    return {
      room,
      actionId,
      actorSeatId,
      expiresAtEpochMs,
      events: outcome.events,
    };
  }

  undoDraft(
    roomId: string,
    actorSeatId: string,
    actionId: string,
    expectedVersion: number,
  ): GameRoom {
    const room = this.requireRoom(roomId);
    this.checkVersion(room, expectedVersion);
    const pending = room.pendingMove;
    if (!pending || room.state?.phase !== 'pendingUndo')
      throw new RoomManagerError(
        'UNDO_NOT_ALLOWED',
        'There is no draft available to undo.',
        room.version,
      );
    if (pending.actorSeatId !== actorSeatId)
      throw new RoomManagerError(
        'NOT_AUTHORIZED',
        'Only the player who drafted may undo.',
      );
    if (pending.actionId !== actionId)
      throw new RoomManagerError(
        'ACTION_MISMATCH',
        'That draft is no longer pending.',
      );
    if (this.now() >= pending.expiresAtEpochMs)
      throw new RoomManagerError(
        'UNDO_NOT_ALLOWED',
        'The undo window has expired.',
        room.version,
      );
    if (pending.phaseVersion !== room.state.version)
      throw new RoomManagerError(
        'STALE_VERSION',
        'The pending draft changed.',
        room.version,
      );
    room.state = { ...pending.beforeState, version: room.version + 1 };
    room.version = room.state.version;
    room.pendingMove = null;
    room.lastActivityAt = this.now();
    return room;
  }

  finishTurn(
    roomId: string,
    actorSeatId: string,
    expectedVersion: number,
  ): FinalizedDraftTransition {
    const room = this.requireRoom(roomId);
    this.checkVersion(room, expectedVersion);
    const pending = room.pendingMove;
    if (!pending || pending.actorSeatId !== actorSeatId)
      throw new RoomManagerError(
        'NOT_AUTHORIZED',
        'Only the drafting player can finish this turn.',
        room.version,
      );
    const finalized = this.finalizePendingMove(
      roomId,
      pending.actionId,
      expectedVersion,
    );
    if (!finalized)
      throw new RoomManagerError(
        'WRONG_PHASE',
        'The pending draft has already resolved.',
        room.version,
      );
    return finalized;
  }

  finalizePendingMove(
    roomId: string,
    actionId: string,
    expectedVersion: number,
  ): FinalizedDraftTransition | null {
    const room = this.options.repository.get(roomId);
    const state = room?.state;
    const pending = room?.pendingMove;
    if (
      !room ||
      !state ||
      !pending ||
      pending.actionId !== actionId ||
      state.phase !== 'pendingUndo' ||
      state.version !== expectedVersion ||
      pending.phaseVersion !== expectedVersion
    )
      return null;

    const actorIndex = state.players.findIndex(
      (player) => player.seatId === pending.actorSeatId,
    );
    if (actorIndex < 0) return null;
    const nextSeatId =
      state.players[(actorIndex + 1) % state.players.length].seatId;
    const draftFinalized: GameState = {
      ...state,
      phase: 'drafting',
      activeSeatId: nextSeatId,
    };
    const roundResolved =
      draftFinalized.factories.every((factory) => factory.length === 0) &&
      draftFinalized.center.length === 0;
    let finalState = draftFinalized;
    if (roundResolved) {
      const resolution = resolveRound(draftFinalized, {
        random: this.random,
        shuffle: this.shuffle,
      });
      if (!resolution.ok) return null;
      finalState = resolution.state;
    } else {
      finalState = { ...draftFinalized, version: state.version + 1 };
    }
    room.state = finalState;
    room.version = finalState.version;
    room.pendingMove = null;
    room.lastActivityAt = this.now();
    return {
      room,
      roundResolved,
      gameFinished: finalState.phase === 'finished',
    };
  }

  continueRound(
    roomId: string,
    actorSeatId: string,
    expectedVersion: number,
  ): GameRoom {
    const room = this.requireRoom(roomId);
    this.checkVersion(room, expectedVersion);
    if (!room.state)
      throw new RoomManagerError(
        'GAME_NOT_STARTED',
        'The game has not started.',
      );
    if (room.state.phase !== 'roundSummary')
      throw new RoomManagerError(
        'WRONG_PHASE',
        'The game is not waiting at a round summary.',
        room.version,
      );
    if (room.state.nextStartingSeatId !== actorSeatId)
      throw new RoomManagerError(
        'NOT_STARTER',
        'Only the next starting player can continue.',
      );
    return this.advanceRound(room);
  }

  continueDisconnectedRound(
    roomId: string,
    expectedVersion: number,
    starterSeatId: string,
  ): GameRoom | null {
    const room = this.options.repository.get(roomId);
    if (
      !room ||
      !room.state ||
      room.state.phase !== 'roundSummary' ||
      room.state.version !== expectedVersion ||
      room.state.nextStartingSeatId !== starterSeatId ||
      room.seats.find((seat) => seat.seatId === starterSeatId)?.connected !==
        false
    )
      return null;
    return this.advanceRound(room);
  }

  resign(
    roomId: string,
    actorSeatId: string,
    expectedVersion: number,
  ): GameRoom {
    const room = this.requireRoom(roomId);
    this.checkVersion(room, expectedVersion);
    const state = room.state;
    if (!state)
      throw new RoomManagerError(
        'GAME_NOT_STARTED',
        'The game has not started.',
      );
    if (state.phase === 'finished' || state.phase === 'cancelled')
      throw new RoomManagerError(
        'GAME_ALREADY_FINISHED',
        'The game is already over.',
      );
    if (!state.players.some((player) => player.seatId === actorSeatId))
      throw new RoomManagerError(
        'NOT_AUTHORIZED',
        'This seat does not belong to the game.',
      );
    const scores = Object.fromEntries(
      state.players.map((player) => [player.seatId, player.board.score]),
    );
    room.state = {
      ...state,
      phase: 'finished',
      activeSeatId: null,
      version: state.version + 1,
      result: {
        kind: 'resignation',
        winners: state.players
          .filter((player) => player.seatId !== actorSeatId)
          .map((player) => player.seatId),
        scores,
        resignedSeatId: actorSeatId,
      },
    };
    room.version = room.state.version;
    room.pendingMove = null;
    room.lastActivityAt = this.now();
    return room;
  }

  cancelRoom(
    roomId: string,
    actorSeatId: string,
    expectedVersion: number,
  ): GameRoom {
    const room = this.requireRoom(roomId);
    this.checkVersion(room, expectedVersion);
    if (room.hostSeatId !== actorSeatId)
      throw new RoomManagerError(
        'NOT_AUTHORIZED',
        'Only the host can cancel this room.',
      );
    if (room.state?.phase === 'finished' || room.state?.phase === 'cancelled')
      throw new RoomManagerError(
        'GAME_ALREADY_FINISHED',
        'The game is already over.',
      );
    room.cancelled = true;
    if (room.state) {
      room.state = {
        ...room.state,
        phase: 'cancelled',
        activeSeatId: null,
        version: room.state.version + 1,
        result: { kind: 'cancelled', winners: [] },
      };
      room.version = room.state.version;
    } else {
      room.version += 1;
    }
    room.pendingMove = null;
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
      cancelled: room.cancelled,
      version: room.version,
    };
    return publicRoomSnapshotSchema.parse(snapshot);
  }

  isSeatConnected(roomId: string, seatId: string): boolean {
    return (
      this.options.repository
        .get(roomId)
        ?.seats.find((seat) => seat.seatId === seatId)?.connected === true
    );
  }

  private advanceRound(room: GameRoom): GameRoom {
    const state = room.state!;
    const starterSeatId = state.nextStartingSeatId!;
    room.state = {
      ...state,
      phase: 'drafting',
      activeSeatId: starterSeatId,
      roundStartingSeatId: starterSeatId,
      nextStartingSeatId: null,
      startMarkerAvailableInCenter: true,
      startMarkerOverflowSeatId: null,
      round: state.round + 1,
      version: state.version + 1,
    };
    room.version = room.state.version;
    room.lastActivityAt = this.now();
    return room;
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
