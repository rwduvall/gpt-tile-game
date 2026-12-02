import { assertGameStateInvariants } from './invariants.js';
import {
  fisherYatesShuffle,
  type RandomSource,
  type ShuffleFunction,
} from './random.js';
import {
  TILE_COLORS,
  type GameState,
  type GameResult,
  type RoundPlayerSummary,
  type TileColor,
} from './types.js';
import { WALL_LAYOUT } from './wallLayout.js';

const FLOOR_PENALTIES = [1, 1, 2, 2, 2, 3, 3] as const;

export type RoundEvent =
  | {
      type: 'wallTilePlaced';
      seatId: string;
      row: number;
      column: number;
      color: TileColor;
      points: number;
      score: number;
    }
  | {
      type: 'patternRemainderDiscarded';
      seatId: string;
      row: number;
      color: TileColor;
      count: number;
    }
  | {
      type: 'floorPenalized';
      seatId: string;
      penalty: number;
      score: number;
      discardedTiles: number;
    }
  | { type: 'factoryRefilled'; factoryIndex: number; count: number }
  | {
      type: 'endBonusAwarded';
      seatId: string;
      rows: number;
      columns: number;
      colorSets: number;
      points: number;
      score: number;
    }
  | { type: 'roundResolved'; round: number; nextStartingSeatId: string }
  | { type: 'gameFinished'; result: GameResult };

export type RoundResolutionResult =
  | { ok: true; state: GameState; events: RoundEvent[] }
  | {
      ok: false;
      state: GameState;
      error: { code: 'wrong_phase' | 'tiles_remain'; message: string };
    };

export interface RoundResolutionOptions {
  random: RandomSource;
  shuffle?: ShuffleFunction<TileColor>;
}

function scoreWallPlacement(
  wall: (TileColor | null)[][],
  row: number,
  column: number,
): number {
  let horizontal = 0;
  for (let index = column; index >= 0 && wall[row][index] !== null; index -= 1)
    horizontal += 1;
  for (
    let index = column + 1;
    index < 5 && wall[row][index] !== null;
    index += 1
  )
    horizontal += 1;
  let vertical = 0;
  for (let index = row; index >= 0 && wall[index][column] !== null; index -= 1)
    vertical += 1;
  for (
    let index = row + 1;
    index < 5 && wall[index][column] !== null;
    index += 1
  )
    vertical += 1;
  const hasHorizontalNeighbor = horizontal > 1;
  const hasVerticalNeighbor = vertical > 1;
  if (!hasHorizontalNeighbor && !hasVerticalNeighbor) return 1;
  return (
    (hasHorizontalNeighbor ? horizontal : 0) +
    (hasVerticalNeighbor ? vertical : 0)
  );
}

function countCompleteRows(wall: (TileColor | null)[][]): number {
  return wall.filter((row) => row.every((color) => color !== null)).length;
}

function countCompleteColumns(wall: (TileColor | null)[][]): number {
  return Array.from({ length: 5 }, (_, column) =>
    wall.every((row) => row[column] !== null),
  ).filter(Boolean).length;
}

function countCompleteColorSets(wall: (TileColor | null)[][]): number {
  return TILE_COLORS.filter(
    (color) => wall.flat().filter((tile) => tile === color).length === 5,
  ).length;
}

function endBonus(wall: (TileColor | null)[][]): {
  rows: number;
  columns: number;
  colorSets: number;
  points: number;
} {
  const rows = countCompleteRows(wall);
  const columns = countCompleteColumns(wall);
  const colorSets = countCompleteColorSets(wall);
  return {
    rows,
    columns,
    colorSets,
    points: rows * 2 + columns * 7 + colorSets * 10,
  };
}

function scoreResult(state: GameState): GameResult {
  const scores = Object.fromEntries(
    state.players.map((player) => [player.seatId, player.board.score]),
  );
  const maximumScore = Math.max(...Object.values(scores));
  const candidates = state.players.filter(
    (player) => player.board.score === maximumScore,
  );
  const maximumRows = Math.max(
    ...candidates.map((player) => countCompleteRows(player.board.wall)),
  );
  return {
    kind: 'score',
    winners: candidates
      .filter((player) => countCompleteRows(player.board.wall) === maximumRows)
      .map((player) => player.seatId),
    scores,
  };
}

/** Resolves a completed draft offer, scores boards and floors, then refills factories unless a row ended the game. */
export function resolveRound(
  state: GameState,
  options: RoundResolutionOptions,
): RoundResolutionResult {
  if (state.phase !== 'drafting') {
    return {
      ok: false,
      state,
      error: {
        code: 'wrong_phase',
        message: 'A round can only resolve after drafting.',
      },
    };
  }
  if (
    state.factories.some((factory) => factory.length > 0) ||
    state.center.length > 0
  ) {
    return {
      ok: false,
      state,
      error: {
        code: 'tiles_remain',
        message: 'Factories and center must be empty before round resolution.',
      },
    };
  }

  const players = state.players.map((player) => ({
    ...player,
    board: {
      ...player.board,
      patternLines: player.board.patternLines.map((line) => ({ ...line })),
      wall: player.board.wall.map((row) => [...row]),
      floor: [...player.board.floor],
    },
  }));
  const discard = [...state.discard];
  const events: RoundEvent[] = [];
  const resultBySeat: Record<string, RoundPlayerSummary> = {};

  for (const player of players) {
    let wallPoints = 0;
    for (let row = 0; row < player.board.patternLines.length; row += 1) {
      const line = player.board.patternLines[row];
      if (line.count !== line.capacity || line.color === null) continue;
      const column = WALL_LAYOUT[row].indexOf(line.color);
      if (column < 0 || player.board.wall[row][column] !== null) {
        return {
          ok: false,
          state,
          error: {
            code: 'wrong_phase',
            message: `Completed row ${row} cannot tile this wall.`,
          },
        };
      }
      player.board.wall[row][column] = line.color;
      const points = scoreWallPlacement(player.board.wall, row, column);
      player.board.score += points;
      wallPoints += points;
      events.push({
        type: 'wallTilePlaced',
        seatId: player.seatId,
        row,
        column,
        color: line.color,
        points,
        score: player.board.score,
      });
      if (line.count > 1) {
        discard.push(...Array<TileColor>(line.count - 1).fill(line.color));
        events.push({
          type: 'patternRemainderDiscarded',
          seatId: player.seatId,
          row,
          color: line.color,
          count: line.count - 1,
        });
      }
      line.color = null;
      line.count = 0;
    }
  }

  for (const player of players) {
    const penalty = player.board.floor.reduce(
      (total, _item, slot) => total + FLOOR_PENALTIES[slot],
      0,
    );
    const discardedTiles = player.board.floor.filter(
      (item) => item !== 'startMarker',
    ).length;
    discard.push(
      ...player.board.floor.filter(
        (item): item is TileColor => item !== 'startMarker',
      ),
    );
    player.board.score = Math.max(0, player.board.score - penalty);
    player.board.floor = [];
    events.push({
      type: 'floorPenalized',
      seatId: player.seatId,
      penalty,
      score: player.board.score,
      discardedTiles,
    });
    resultBySeat[player.seatId] = {
      wallPoints: 0,
      floorPenalty: penalty,
      endBonuses: 0,
      scoreAfterRound: player.board.score,
    };
  }
  for (const event of events) {
    if (event.type === 'wallTilePlaced')
      resultBySeat[event.seatId].wallPoints += event.points;
  }

  const gameEnd = players.some(
    (player) => countCompleteRows(player.board.wall) > 0,
  );
  let result: GameResult | null = null;
  if (gameEnd) {
    for (const player of players) {
      const bonus = endBonus(player.board.wall);
      player.board.score += bonus.points;
      resultBySeat[player.seatId].endBonuses = bonus.points;
      resultBySeat[player.seatId].scoreAfterRound = player.board.score;
      events.push({
        type: 'endBonusAwarded',
        seatId: player.seatId,
        ...bonus,
        score: player.board.score,
      });
    }
    result = scoreResult({ ...state, players });
    events.push({ type: 'gameFinished', result });
  }

  let bag = [...state.bag];
  let refillDiscard = [...discard];
  const factories = state.factories.map(() => [] as TileColor[]);
  if (!gameEnd) {
    const shuffle = options.shuffle ?? fisherYatesShuffle;
    for (
      let factoryIndex = 0;
      factoryIndex < factories.length;
      factoryIndex += 1
    ) {
      while (factories[factoryIndex].length < 4) {
        if (bag.length === 0 && refillDiscard.length > 0) {
          bag = shuffle(refillDiscard, options.random);
          refillDiscard = [];
        }
        if (bag.length === 0) break;
        factories[factoryIndex].push(bag.shift()!);
      }
      events.push({
        type: 'factoryRefilled',
        factoryIndex,
        count: factories[factoryIndex].length,
      });
    }
  }

  const nextStartingSeatId =
    state.nextStartingSeatId ?? state.roundStartingSeatId;
  const nextState: GameState = {
    ...state,
    players,
    activeSeatId: null,
    roundStartingSeatId: state.roundStartingSeatId,
    nextStartingSeatId,
    startMarkerAvailableInCenter: true,
    startMarkerOverflowSeatId: null,
    factories,
    center: [],
    bag,
    discard: refillDiscard,
    phase: gameEnd ? 'finished' : 'roundSummary',
    lastRoundSummary: {
      previousRound: state.round,
      nextStartingSeatId,
      playerResults: resultBySeat,
      gameEnd,
    },
    result,
    version: state.version + 1,
  };
  events.push({
    type: 'roundResolved',
    round: state.round,
    nextStartingSeatId,
  });
  assertGameStateInvariants(nextState);
  return { ok: true, state: nextState, events };
}
