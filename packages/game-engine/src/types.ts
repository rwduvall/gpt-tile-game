export const TILE_COLORS = ['blue', 'yellow', 'red', 'black', 'teal'] as const;

export type TileColor = (typeof TILE_COLORS)[number];
export type PlayerCount = 2 | 3 | 4;
export type GamePhase =
  | 'waiting'
  | 'drafting'
  | 'pendingUndo'
  | 'roundSummary'
  | 'finished'
  | 'cancelled';
export type FloorItem = TileColor | 'startMarker';
export type Wall = (TileColor | null)[][];

export interface PatternLine {
  color: TileColor | null;
  count: number;
  capacity: 1 | 2 | 3 | 4 | 5;
}

export interface PlayerBoard {
  patternLines: PatternLine[];
  wall: Wall;
  floor: FloorItem[];
  score: number;
}

export interface PlayerSeat {
  seatId: string;
  displayName: string;
}

export interface Player extends PlayerSeat {
  board: PlayerBoard;
}

export interface GameState {
  roomId: string;
  phase: GamePhase;
  players: Player[];
  activeSeatId: string | null;
  nextStartingSeatId: string | null;
  startMarkerAvailableInCenter: boolean;
  factories: TileColor[][];
  center: TileColor[];
  bag: TileColor[];
  discard: TileColor[];
  round: number;
  version: number;
}
