import type { GameState } from '@tileworks/game-engine';

export interface RoomSeat {
  seatId: string;
  displayName: string;
  connected: boolean;
  connectionId: string | null;
}

export interface PendingMove {
  actionId: string;
  actorSeatId: string;
  beforeState: GameState;
  expiresAtEpochMs: number;
  phaseVersion: number;
}

export interface GameRoom {
  roomId: string;
  hostSeatId: string;
  seats: RoomSeat[];
  state: GameState | null;
  pendingMove: PendingMove | null;
  cancelled: boolean;
  version: number;
  createdAt: number;
  lastActivityAt: number;
}

export interface GameRepository {
  get(roomId: string): GameRoom | undefined;
  create(room: GameRoom): void;
  delete(roomId: string): boolean;
  all(): GameRoom[];
}
