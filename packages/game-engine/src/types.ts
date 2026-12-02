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
export type PatternRow = 0 | 1 | 2 | 3 | 4;
export type TileSource =
  { kind: 'factory'; factoryIndex: number } | { kind: 'center' };
export type Destination =
  { kind: 'pattern'; row: PatternRow } | { kind: 'floor' };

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

export interface RoundPlayerSummary {
  wallPoints: number;
  floorPenalty: number;
  endBonuses: number;
  scoreAfterRound: number;
}

export interface RoundSummary {
  previousRound: number;
  nextStartingSeatId: string;
  playerResults: Record<string, RoundPlayerSummary>;
  gameEnd: boolean;
}

export interface GameResult {
  kind: 'score' | 'resignation' | 'cancelled';
  winners: string[];
  scores?: Record<string, number>;
  resignedSeatId?: string;
}

export interface GameState {
  roomId: string;
  phase: GamePhase;
  players: Player[];
  activeSeatId: string | null;
  roundStartingSeatId: string;
  nextStartingSeatId: string | null;
  startMarkerAvailableInCenter: boolean;
  startMarkerOverflowSeatId: string | null;
  lastRoundSummary: RoundSummary | null;
  result: GameResult | null;
  factories: TileColor[][];
  center: TileColor[];
  bag: TileColor[];
  discard: TileColor[];
  round: number;
  version: number;
}
