import { describe, expect, it } from 'vitest';
import {
  applyDraft,
  getLegalDestinations,
  getLegalDrafts,
} from '../drafting.js';
import { assertGameStateInvariants } from '../invariants.js';
import { resolveRound } from '../round.js';
import { createGameState } from '../setup.js';
import { type GameState, type PlayerSeat, type TileColor } from '../types.js';
import { TILE_COLORS } from '../types.js';
import { WALL_LAYOUT } from '../wallLayout.js';

const seats: PlayerSeat[] = [
  { seatId: 'seat-a', displayName: 'Aster' },
  { seatId: 'seat-b', displayName: 'Birch' },
];
const identityShuffle = <T>(items: readonly T[]): T[] => [...items];
const setup = () =>
  createGameState(seats, {
    roomId: 'round-test',
    random: () => 0,
    shuffle: identityShuffle,
  });

function emptyRoundState(): GameState {
  const state = setup();
  return {
    ...state,
    factories: state.factories.map(() => []),
    bag: [...state.bag, ...state.factories.flat()],
    center: [],
    discard: [],
  };
}

function takeFromBag(
  state: GameState,
  color: TileColor,
  count: number,
): GameState {
  const bag = [...state.bag];
  for (let i = 0; i < count; i += 1) {
    const index = bag.indexOf(color);
    if (index < 0) throw new Error(`Not enough ${color} tiles in bag`);
    bag.splice(index, 1);
  }
  return { ...state, bag };
}

function putPatternTiles(
  state: GameState,
  seatId: string,
  row: number,
  color: TileColor,
): GameState {
  const taken = takeFromBag(state, color, row + 1);
  return {
    ...taken,
    players: taken.players.map((player) =>
      player.seatId === seatId
        ? {
            ...player,
            board: {
              ...player.board,
              patternLines: player.board.patternLines.map((line, index) =>
                index === row ? { ...line, color, count: line.capacity } : line,
              ),
            },
          }
        : player,
    ),
  };
}

function putWallTile(
  state: GameState,
  seatId: string,
  row: number,
  column: number,
): GameState {
  const color = WALL_LAYOUT[row][column];
  const taken = takeFromBag(state, color, 1);
  return {
    ...taken,
    players: taken.players.map((player) =>
      player.seatId === seatId
        ? {
            ...player,
            board: {
              ...player.board,
              wall: player.board.wall.map((wallRow, rowIndex) =>
                rowIndex === row
                  ? wallRow.map((tile, columnIndex) =>
                      columnIndex === column ? color : tile,
                    )
                  : wallRow,
              ),
            },
          }
        : player,
    ),
  };
}

describe('round resolution', () => {
  it('tiles a completed isolated pattern row, clears it, and refills factories', () => {
    const state = putPatternTiles(emptyRoundState(), 'seat-a', 0, 'blue');
    const result = resolveRound(state, {
      random: () => 0.25,
      shuffle: identityShuffle,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const player = result.state.players.find(
      (item) => item.seatId === 'seat-a',
    )!;
    expect(player.board.wall[0][0]).toBe('blue');
    expect(player.board.score).toBe(1);
    expect(player.board.patternLines[0]).toMatchObject({
      color: null,
      count: 0,
    });
    expect(result.state.phase).toBe('roundSummary');
    expect(
      result.state.factories.every((factory) => factory.length === 4),
    ).toBe(true);
    expect(
      result.state.lastRoundSummary?.playerResults['seat-a'],
    ).toMatchObject({ wallPoints: 1, floorPenalty: 0, scoreAfterRound: 1 });
    assertGameStateInvariants(result.state);
  });

  it('scores horizontal, vertical, and two-axis runs using each new tile placement', () => {
    let horizontal = emptyRoundState();
    horizontal = putWallTile(horizontal, 'seat-a', 2, 0);
    horizontal = putPatternTiles(horizontal, 'seat-a', 2, 'black');
    const horizontalResult = resolveRound(horizontal, {
      random: () => 0.2,
      shuffle: identityShuffle,
    });
    expect(
      horizontalResult.ok &&
        horizontalResult.events.find(
          (event) =>
            event.type === 'wallTilePlaced' && event.seatId === 'seat-a',
        )?.points,
    ).toBe(2);

    let vertical = emptyRoundState();
    vertical = putWallTile(vertical, 'seat-a', 0, 1);
    vertical = putPatternTiles(vertical, 'seat-a', 1, 'red');
    const verticalResult = resolveRound(vertical, {
      random: () => 0.2,
      shuffle: identityShuffle,
    });
    expect(
      verticalResult.ok &&
        verticalResult.events.find(
          (event) =>
            event.type === 'wallTilePlaced' && event.seatId === 'seat-a',
        )?.points,
    ).toBe(2);

    let both = emptyRoundState();
    both = putWallTile(both, 'seat-a', 2, 1);
    both = putWallTile(both, 'seat-a', 1, 2);
    both = putPatternTiles(both, 'seat-a', 2, 'teal');
    const bothResult = resolveRound(both, {
      random: () => 0.2,
      shuffle: identityShuffle,
    });
    expect(
      bothResult.ok &&
        bothResult.events.find(
          (event) =>
            event.type === 'wallTilePlaced' && event.seatId === 'seat-a',
        )?.points,
    ).toBe(4);
  });

  it('tiles multiple complete rows top-to-bottom so later placements see earlier adjacency', () => {
    let state = putPatternTiles(emptyRoundState(), 'seat-a', 0, 'blue');
    state = putPatternTiles(state, 'seat-a', 1, 'yellow');
    const result = resolveRound(state, {
      random: () => 0.2,
      shuffle: identityShuffle,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const placements = result.events.filter(
      (event) => event.type === 'wallTilePlaced' && event.seatId === 'seat-a',
    );
    expect(
      placements.map((event) =>
        event.type === 'wallTilePlaced' ? [event.row, event.points] : null,
      ),
    ).toEqual([
      [0, 1],
      [1, 2],
    ]);
  });

  it('preserves incomplete pattern lines across a round boundary', () => {
    let state = takeFromBag(emptyRoundState(), 'red', 2);
    state = {
      ...state,
      players: state.players.map((player) =>
        player.seatId === 'seat-a'
          ? {
              ...player,
              board: {
                ...player.board,
                patternLines: player.board.patternLines.map((line, index) =>
                  index === 3
                    ? { ...line, color: 'red' as const, count: 2 }
                    : line,
                ),
              },
            }
          : player,
      ),
    };
    const result = resolveRound(state, {
      random: () => 0.2,
      shuffle: identityShuffle,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      result.state.players.find((player) => player.seatId === 'seat-a')?.board
        .patternLines[3],
    ).toMatchObject({ color: 'red', count: 2, capacity: 4 });
  });

  it('discards pattern leftovers and applies floor penalties including the marker after wall scoring', () => {
    let state = putPatternTiles(emptyRoundState(), 'seat-a', 1, 'yellow');
    state = takeFromBag(state, 'red', 1);
    state = takeFromBag(state, 'yellow', 1);
    state = {
      ...state,
      players: state.players.map((player) =>
        player.seatId === 'seat-a'
          ? {
              ...player,
              board: {
                ...player.board,
                score: 2,
                floor: ['red', 'startMarker', 'yellow'],
              },
            }
          : player,
      ),
      nextStartingSeatId: 'seat-b',
      startMarkerAvailableInCenter: false,
    };
    const result = resolveRound(state, {
      random: () => 0.2,
      shuffle: identityShuffle,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const player = result.state.players.find(
      (item) => item.seatId === 'seat-a',
    )!;
    expect(player.board.score).toBe(0);
    expect(player.board.floor).toEqual([]);
    expect(
      result.state.discard.filter((color) => color === 'yellow'),
    ).toHaveLength(2);
    expect(
      result.state.discard.filter((color) => color === 'red'),
    ).toHaveLength(1);
    expect(
      result.state.lastRoundSummary?.playerResults['seat-a'],
    ).toMatchObject({ wallPoints: 1, floorPenalty: 4, scoreAfterRound: 0 });
    expect(result.state.nextStartingSeatId).toBe('seat-b');
    expect(result.state.startMarkerAvailableInCenter).toBe(true);
    assertGameStateInvariants(result.state);
  });

  it('shuffles the discard pile back into an empty bag while refilling', () => {
    const state = {
      ...emptyRoundState(),
      bag: [],
      discard: [...setup().factories.flat(), ...setup().bag],
    };
    const result = resolveRound(state, {
      random: () => 0.4,
      shuffle: identityShuffle,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.factories.flat()).toHaveLength(20);
    expect(result.state.bag).toHaveLength(80);
    expect(result.state.discard).toEqual([]);
    assertGameStateInvariants(result.state);
  });

  it('applies all seven indexed floor penalties including a physical marker slot', () => {
    let state = emptyRoundState();
    state = takeFromBag(state, 'blue', 2);
    for (const color of ['yellow', 'red', 'black', 'teal'] as const)
      state = takeFromBag(state, color, 1);
    state = {
      ...state,
      players: state.players.map((player) =>
        player.seatId === 'seat-a'
          ? {
              ...player,
              board: {
                ...player.board,
                score: 20,
                floor: [
                  'blue',
                  'yellow',
                  'red',
                  'black',
                  'teal',
                  'blue',
                  'startMarker',
                ],
              },
            }
          : player,
      ),
      nextStartingSeatId: 'seat-a',
      startMarkerAvailableInCenter: false,
    };
    const result = resolveRound(state, {
      random: () => 0.2,
      shuffle: identityShuffle,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      result.state.lastRoundSummary?.playerResults['seat-a'],
    ).toMatchObject({ floorPenalty: 14, scoreAfterRound: 6 });
  });

  it('leaves remaining factory slots empty when both bag and discard run out', () => {
    const playerSeats: PlayerSeat[] = Array.from({ length: 4 }, (_, index) => ({
      seatId: `seat-${index}`,
      displayName: `Player ${index}`,
    }));
    let state = createGameState(playerSeats, {
      roomId: 'short-refill',
      random: () => 0,
      shuffle: identityShuffle,
    });
    const available = [...state.bag, ...state.factories.flat()];
    const players = state.players.map((player, playerIndex) => {
      const wall = player.board.wall.map((row) => [...row]);
      for (let row = 0; row < 5; row += 1) {
        const missingColumn = (playerIndex + row) % 5;
        for (let column = 0; column < 5; column += 1) {
          if (column === missingColumn) continue;
          const color = WALL_LAYOUT[row][column];
          const tileIndex = available.indexOf(color);
          expect(tileIndex).toBeGreaterThanOrEqual(0);
          available.splice(tileIndex, 1);
          wall[row][column] = color;
        }
      }
      return {
        ...player,
        board: {
          ...player.board,
          wall,
        },
      };
    });
    for (const color of TILE_COLORS) {
      let remaining = available.filter((tile) => tile === color).length;
      for (let row = 4; row >= 1 && remaining > 0; row -= 1) {
        for (const player of players) {
          if (
            remaining === 0 ||
            player.board.wall[row].some((tile) => tile === color)
          )
            continue;
          const line = player.board.patternLines[row];
          const count = Math.min(remaining, line.capacity - 1);
          line.color = color;
          line.count = count;
          for (let tile = 0; tile < count; tile += 1) {
            available.splice(available.indexOf(color), 1);
          }
          remaining -= count;
        }
      }
      expect(remaining).toBe(0);
    }
    state = {
      ...state,
      players,
      factories: state.factories.map(() => []),
      center: [],
      bag: [],
      discard: available,
    };
    expect(available).toEqual([]);
    const result = resolveRound(state, {
      random: () => 0.2,
      shuffle: identityShuffle,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.factories.flat()).toHaveLength(0);
    expect(
      result.state.factories.every((factory) => factory.length === 0),
    ).toBe(true);
    expect(result.state.bag).toEqual([]);
    expect(result.state.discard).toEqual([]);
    assertGameStateInvariants(result.state);
  });

  it('awards end bonuses and breaks a score tie by completed horizontal rows', () => {
    let state = emptyRoundState();
    const wallTiles: Array<[number, number]> = [
      [0, 1],
      [0, 2],
      [0, 3],
      [0, 4],
      [1, 0],
      [1, 4],
      [2, 0],
      [2, 4],
      [3, 0],
      [3, 3],
      [4, 0],
      [4, 2],
    ];
    for (const [row, column] of wallTiles)
      state = putWallTile(state, 'seat-a', row, column);
    state = putPatternTiles(state, 'seat-a', 0, 'blue');
    // Seat B ties on points, but has no complete row, so A wins the specified row-count tiebreak.
    const players = state.players.map((player) =>
      player.seatId === 'seat-b'
        ? { ...player, board: { ...player.board, score: 29 } }
        : player,
    );
    state = { ...state, players };
    // Blue completes a five-tile row, then receives +2 row, +7 column, +10 yellow-set bonuses.
    const result = resolveRound(state, {
      random: () => 0.3,
      shuffle: identityShuffle,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.phase).toBe('finished');
    expect(result.state.result).toMatchObject({
      kind: 'score',
      winners: ['seat-a'],
    });
    expect(
      result.state.players.find((player) => player.seatId === 'seat-a')?.board
        .score,
    ).toBe(29);
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: 'endBonusAwarded',
        seatId: 'seat-a',
        rows: 1,
        columns: 1,
        colorSets: 1,
        points: 19,
      }),
    );
    expect(
      result.state.factories.every((factory) => factory.length === 0),
    ).toBe(true);
    assertGameStateInvariants(result.state);
  });

  it('rejects premature resolution without changing state', () => {
    const state = setup();
    const result = resolveRound(state, { random: () => 0 });
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'tiles_remain' },
    });
    expect(result.state).toBe(state);
  });

  it('plays a deterministic two-player game to completion with legal drafts', () => {
    let state = setup();
    let seatIndex = state.players.findIndex(
      (player) => player.seatId === state.roundStartingSeatId,
    );
    let drafts = 0;
    while (state.phase !== 'finished' && state.round < 80 && drafts < 2500) {
      while (
        state.factories.some((factory) => factory.length) ||
        state.center.length
      ) {
        const actor = state.players[seatIndex].seatId;
        state = { ...state, activeSeatId: actor };
        const offer = getLegalDrafts(state)[0];
        expect(offer).toBeDefined();
        if (!offer) throw new Error('Tiles remain without a legal source.');
        const destinations = getLegalDestinations(
          state,
          offer.source,
          offer.color,
        );
        const destination = destinations.find(
          (item) => item.kind === 'pattern',
        ) ?? { kind: 'floor' as const };
        const applied = applyDraft(state, {
          actorSeatId: actor,
          source: offer.source,
          color: offer.color,
          destination,
        });
        expect(applied.ok).toBe(true);
        if (!applied.ok) throw new Error(applied.error.message);
        state = applied.state;
        seatIndex = (seatIndex + 1) % state.players.length;
        drafts += 1;
      }
      const resolved = resolveRound(state, { random: () => 0.37 });
      expect(resolved.ok).toBe(true);
      if (!resolved.ok) throw new Error(resolved.error.message);
      state = resolved.state;
      assertGameStateInvariants(state);
      if (state.phase === 'roundSummary') {
        seatIndex = state.players.findIndex(
          (player) => player.seatId === state.nextStartingSeatId,
        );
        state = {
          ...state,
          phase: 'drafting',
          activeSeatId: state.nextStartingSeatId,
          roundStartingSeatId: state.nextStartingSeatId!,
          nextStartingSeatId: null,
          round: state.round + 1,
          version: state.version + 1,
        };
      }
    }
    expect(state.phase).toBe('finished');
    expect(state.result?.kind).toBe('score');
    expect(drafts).toBeLessThan(2500);
    assertGameStateInvariants(state);
  });
});
