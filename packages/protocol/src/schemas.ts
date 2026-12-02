import { z } from 'zod';

export const PROTOCOL_VERSION = 1 as const;
export const TILE_COLORS = ['blue', 'yellow', 'red', 'black', 'teal'] as const;
const tileColor = z.enum(TILE_COLORS);
const requestId = z.string().min(1).max(128);
const roomId = z.string().regex(/^[A-Za-z0-9_-]{22,}$/);
const version = z.number().int().nonnegative();
const base = { v: z.literal(PROTOCOL_VERSION), requestId };
const roomBase = { ...base, roomId };
const versionedRoomBase = { ...roomBase, expectedVersion: version };
const patternRow = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
]);
const source = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('factory'),
      factoryIndex: z.number().int().nonnegative(),
    })
    .strict(),
  z.object({ kind: z.literal('center') }).strict(),
]);
const destination = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pattern'), row: patternRow }).strict(),
  z.object({ kind: z.literal('floor') }).strict(),
]);

const clientMessages = [
  z
    .object({
      ...base,
      type: z.literal('room.create'),
      payload: z
        .object({ displayName: z.string().trim().min(1).max(24) })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...roomBase,
      type: z.literal('room.join'),
      payload: z
        .object({ displayName: z.string().trim().min(1).max(24) })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...roomBase,
      type: z.literal('seat.recover'),
      payload: z.object({ recoveryCode: z.string().min(16).max(80) }).strict(),
    })
    .strict(),
  z
    .object({
      ...versionedRoomBase,
      type: z.literal('game.start'),
      payload: z.object({}).strict(),
    })
    .strict(),
  z
    .object({
      ...versionedRoomBase,
      type: z.literal('game.draft'),
      payload: z.object({ source, color: tileColor, destination }).strict(),
    })
    .strict(),
  z
    .object({
      ...versionedRoomBase,
      type: z.literal('game.undo'),
      payload: z.object({ actionId: z.string().min(1).max(128) }).strict(),
    })
    .strict(),
  z
    .object({
      ...versionedRoomBase,
      type: z.literal('game.finishTurn'),
      payload: z.object({}).strict(),
    })
    .strict(),
  z
    .object({
      ...versionedRoomBase,
      type: z.literal('round.continue'),
      payload: z.object({}).strict(),
    })
    .strict(),
  z
    .object({
      ...versionedRoomBase,
      type: z.literal('game.resign'),
      payload: z.object({}).strict(),
    })
    .strict(),
  z
    .object({
      ...versionedRoomBase,
      type: z.literal('room.cancel'),
      payload: z.object({}).strict(),
    })
    .strict(),
  z
    .object({
      ...roomBase,
      type: z.literal('room.sync'),
      payload: z.object({}).strict(),
    })
    .strict(),
] as const;

export const clientMessageSchema = z.discriminatedUnion('type', clientMessages);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

const floorItem = z.union([tileColor, z.literal('startMarker')]);
const patternLine = z.object({
  color: tileColor.nullable(),
  count: z.number().int().min(0).max(5),
  capacity: z.union([
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
    z.literal(5),
  ]),
});
const wall = z.array(z.array(tileColor.nullable()).length(5)).length(5);
const playerBoard = z.object({
  patternLines: z.array(patternLine).length(5),
  wall,
  floor: z.array(floorItem).max(7),
  score: z.number().int().nonnegative(),
});
const player = z.object({
  seatId: z.string().min(1),
  displayName: z.string(),
  board: playerBoard,
});
const playerResults = z.record(
  z.string(),
  z.object({
    wallPoints: z.number().int().nonnegative(),
    floorPenalty: z.number().int().nonnegative(),
    endBonuses: z.number().int().nonnegative(),
    scoreAfterRound: z.number().int().nonnegative(),
  }),
);
const roundSummary = z.object({
  previousRound: z.number().int().positive(),
  nextStartingSeatId: z.string().min(1),
  playerResults,
  gameEnd: z.boolean(),
  autoAdvanceAtEpochMs: z.number().int().nullable().optional(),
});
const gameResult = z.object({
  kind: z.enum(['score', 'resignation', 'cancelled']),
  winners: z.array(z.string()),
  scores: z.record(z.string(), z.number().int()).optional(),
  resignedSeatId: z.string().optional(),
});
export const publicGameStateSchema = z.object({
  phase: z.enum([
    'waiting',
    'drafting',
    'pendingUndo',
    'roundSummary',
    'finished',
    'cancelled',
  ]),
  players: z.array(player),
  activeSeatId: z.string().nullable(),
  roundStartingSeatId: z.string(),
  nextStartingSeatId: z.string().nullable(),
  startMarkerAvailableInCenter: z.boolean(),
  factories: z.array(z.array(tileColor).max(4)),
  center: z.array(tileColor),
  bagRemaining: z.number().int().nonnegative(),
  round: z.number().int().positive(),
  version,
  lastRoundSummary: roundSummary.nullable(),
  result: gameResult.nullable(),
});
export const publicRoomSnapshotSchema = z.object({
  roomId,
  hostSeatId: z.string().min(1),
  seats: z
    .array(
      z
        .object({
          seatId: z.string().min(1),
          displayName: z.string(),
          connected: z.boolean(),
        })
        .strict(),
    )
    .max(2),
  game: publicGameStateSchema.nullable(),
  cancelled: z.boolean(),
  version,
});
export type PublicRoomSnapshot = z.infer<typeof publicRoomSnapshotSchema>;

const errorCode = z.enum([
  'MALFORMED_MESSAGE',
  'UNSUPPORTED_VERSION',
  'INVALID_REQUEST',
  'ROOM_NOT_FOUND',
  'ROOM_FULL',
  'NAME_INVALID',
  'NOT_AUTHORIZED',
  'NOT_ACTIVE_PLAYER',
  'ROOM_NOT_READY',
  'STALE_VERSION',
  'GAME_NOT_STARTED',
  'WRONG_PHASE',
  'INVALID_MOVE',
  'INVALID_SOURCE',
  'EMPTY_SOURCE',
  'COLOR_NOT_FOUND',
  'INVALID_DESTINATION',
  'PATTERN_LINE_FULL',
  'PATTERN_LINE_COLOR_MISMATCH',
  'COLOR_ALREADY_ON_WALL',
  'UNDO_NOT_ALLOWED',
  'ACTION_MISMATCH',
  'NOT_STARTER',
  'GAME_ALREADY_FINISHED',
  'NOT_IMPLEMENTED',
  'RATE_LIMITED',
  'RECOVERY_FAILED',
  'ROOM_EXPIRED',
  'INTERNAL_ERROR',
]);
const messageBase = {
  v: z.literal(PROTOCOL_VERSION),
  serverTime: z.string().datetime(),
};
const withRoom = { ...messageBase, roomId, version };
const serverMessages = [
  z
    .object({
      ...messageBase,
      type: z.literal('server.hello'),
      payload: z.object({ service: z.literal('tileworks-server') }).strict(),
    })
    .strict(),
  z
    .object({
      ...withRoom,
      type: z.literal('request.accepted'),
      requestId,
      payload: z.object({ requestType: z.string() }).strict(),
    })
    .strict(),
  z
    .object({
      ...messageBase,
      type: z.literal('request.rejected'),
      requestId,
      roomId: roomId.optional(),
      version: version.optional(),
      payload: z
        .object({
          code: errorCode,
          message: z.string(),
          currentVersion: version.optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...withRoom,
      type: z.literal('room.created'),
      requestId,
      payload: z
        .object({
          seatId: z.string(),
          recoveryCode: z.string().min(16),
          snapshot: publicRoomSnapshotSchema,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...withRoom,
      type: z.literal('room.joined'),
      requestId,
      payload: z
        .object({
          seatId: z.string(),
          recoveryCode: z.string().min(16),
          snapshot: publicRoomSnapshotSchema,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...withRoom,
      type: z.literal('seat.recovered'),
      requestId,
      payload: z
        .object({ seatId: z.string(), snapshot: publicRoomSnapshotSchema })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...withRoom,
      type: z.literal('game.snapshot'),
      payload: publicRoomSnapshotSchema,
    })
    .strict(),
  z
    .object({
      ...withRoom,
      type: z.literal('presence.changed'),
      payload: z
        .object({ seatId: z.string(), connected: z.boolean() })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...withRoom,
      type: z.literal('game.pendingMove'),
      payload: z
        .object({
          actionId: z.string(),
          actorSeatId: z.string(),
          expiresAtEpochMs: z.number().int(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...withRoom,
      type: z.literal('round.summary'),
      payload: roundSummary,
    })
    .strict(),
  z
    .object({
      ...withRoom,
      type: z.literal('game.finished'),
      payload: gameResult,
    })
    .strict(),
  z
    .object({
      ...withRoom,
      type: z.literal('room.cancelled'),
      payload: z.object({ hostSeatId: z.string() }).strict(),
    })
    .strict(),
  z
    .object({
      ...messageBase,
      type: z.literal('room.expired'),
      roomId,
      payload: z.object({ reason: z.literal('idle') }).strict(),
    })
    .strict(),
] as const;
export const serverMessageSchema = z.discriminatedUnion('type', serverMessages);
export type ServerMessage = z.infer<typeof serverMessageSchema>;
