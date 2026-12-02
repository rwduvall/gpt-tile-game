import { describe, expect, it } from 'vitest';
import {
  assertGameStateInvariants,
  assertTileConservation,
  countTilesByColor,
} from '../invariants.js';
import { fisherYatesShuffle } from '../random.js';
import { createGameState } from '../setup.js';
import {
  createTilePool,
  dealInitialFactories,
  FACTORY_COUNT_BY_PLAYER_COUNT,
  TILES_PER_COLOR,
} from '../tiles.js';
import { TILE_COLORS, type PlayerSeat, type TileColor } from '../types.js';
import { WALL_LAYOUT } from '../wallLayout.js';

const seats: PlayerSeat[] = [
  { seatId: 'seat-a', displayName: 'Aster' },
  { seatId: 'seat-b', displayName: 'Birch' },
];
const identityShuffle = <T>(items: readonly T[]): T[] => [...items];

describe('standard game setup', () => {
  it('builds a 100-tile pool with 20 of each color', () => {
    const tiles = createTilePool();
    expect(tiles).toHaveLength(100);
    for (const color of TILE_COLORS) {
      expect(tiles.filter((tile) => tile === color)).toHaveLength(
        TILES_PER_COLOR,
      );
    }
  });

  it('defines every fixed wall target explicitly', () => {
    expect(WALL_LAYOUT).toEqual([
      ['blue', 'yellow', 'red', 'black', 'teal'],
      ['yellow', 'red', 'black', 'teal', 'blue'],
      ['red', 'black', 'teal', 'blue', 'yellow'],
      ['black', 'teal', 'blue', 'yellow', 'red'],
      ['teal', 'blue', 'yellow', 'red', 'black'],
    ]);
  });

  it('sets up two players with five four-tile factories and zero scores', () => {
    const state = createGameState(seats, {
      roomId: 'room-test',
      random: () => 0,
      shuffle: identityShuffle,
    });

    expect(state.factories).toHaveLength(5);
    expect(state.factories.every((factory) => factory.length === 4)).toBe(true);
    expect(state.bag).toHaveLength(80);
    expect(state.players.map((player) => player.board.score)).toEqual([0, 0]);
    expect(
      state.players[0].board.patternLines.map((line) => line.capacity),
    ).toEqual([1, 2, 3, 4, 5]);
    expect(
      state.players.every((player) =>
        player.board.wall.flat().every((tile) => tile === null),
      ),
    ).toBe(true);
    expect(state.activeSeatId).toBe('seat-a');
    expect(state.startMarkerAvailableInCenter).toBe(true);
    expect(state.nextStartingSeatId).toBeNull();
    expect(
      state.players.every(
        (player) => !player.board.floor.includes('startMarker'),
      ),
    ).toBe(true);
    expect(state.phase).toBe('drafting');
    expect(state.round).toBe(1);
    expect(state.version).toBe(0);
  });

  it.each([
    [2, 5],
    [3, 7],
    [4, 9],
  ] as const)(
    'supports %i players with %i factories',
    (playerCount, factoryCount) => {
      const playerSeats = Array.from({ length: playerCount }, (_, index) => ({
        seatId: `seat-${index}`,
        displayName: `Player ${index}`,
      }));
      const state = createGameState(playerSeats, {
        roomId: `room-${playerCount}`,
        random: () => 0.75,
        shuffle: identityShuffle,
      });

      expect(FACTORY_COUNT_BY_PLAYER_COUNT[playerCount]).toBe(factoryCount);
      expect(state.factories).toHaveLength(factoryCount);
      expect(state.factories.every((factory) => factory.length === 4)).toBe(
        true,
      );
    },
  );

  it('deals factory tiles in order and returns the undealt tiles', () => {
    const ordered: TileColor[] = [
      'teal',
      'blue',
      'red',
      'yellow',
      'black',
      'black',
      'red',
      'blue',
      'teal',
      'yellow',
      'red',
      'red',
      'blue',
      'blue',
      'yellow',
      'yellow',
      'black',
      'black',
      'teal',
      'teal',
      ...createTilePool().slice(20),
    ];
    const deal = dealInitialFactories(ordered, 2);

    expect(deal.factories).toHaveLength(5);
    expect(deal.factories[0]).toEqual(['teal', 'blue', 'red', 'yellow']);
    expect(deal.factories[4]).toEqual(['black', 'black', 'teal', 'teal']);
    expect(deal.remainingTiles).toEqual(ordered.slice(20));
  });

  it('conserves every color across the initial game state', () => {
    const state = createGameState(seats, {
      roomId: 'room-conservation',
      random: () => 0.5,
    });

    assertTileConservation(state);
    expect(countTilesByColor(state)).toEqual({
      blue: 20,
      yellow: 20,
      red: 20,
      black: 20,
      teal: 20,
    });
  });

  it('chooses the initial player with the injected random source', () => {
    const state = createGameState(seats, {
      roomId: 'room-starter',
      random: () => 0.99,
    });

    expect(state.activeSeatId).toBe('seat-b');
  });

  it('rejects a state that violates per-color tile conservation', () => {
    const state = createGameState(seats, {
      roomId: 'room-invalid',
      random: () => 0,
      shuffle: identityShuffle,
    });
    state.bag[0] = 'blue';

    expect(() => assertGameStateInvariants(state)).toThrow(
      /Tile conservation failed/,
    );
  });
});

describe('injected shuffle', () => {
  it('returns a repeatable permutation for a deterministic random sequence', () => {
    const makeRandom = () => {
      let value = 0;
      return () => (value += 0.137) % 1;
    };

    const first = fisherYatesShuffle([1, 2, 3, 4, 5], makeRandom());
    const second = fisherYatesShuffle([1, 2, 3, 4, 5], makeRandom());
    expect(first).toEqual(second);
    expect([...first].sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('rejects random samples outside the documented range', () => {
    expect(() => fisherYatesShuffle([1, 2, 3], () => 1)).toThrow(RangeError);
  });
});
