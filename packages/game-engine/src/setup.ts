import { assertGameStateInvariants } from './invariants.js';
import {
  chooseIndex,
  fisherYatesShuffle,
  type RandomSource,
  type ShuffleFunction,
} from './random.js';
import {
  createTilePool,
  dealInitialFactories,
  type FactoryDeal,
} from './tiles.js';
import type {
  GameState,
  PatternLine,
  Player,
  PlayerBoard,
  PlayerCount,
  PlayerSeat,
} from './types.js';
import { createEmptyWall } from './wallLayout.js';

export interface SetupOptions {
  roomId: string;
  random: RandomSource;
  shuffle?: ShuffleFunction<ReturnType<typeof createTilePool>[number]>;
}

function createPatternLines(): PatternLine[] {
  return [1, 2, 3, 4, 5].map((capacity) => ({
    color: null,
    count: 0,
    capacity: capacity as PatternLine['capacity'],
  }));
}

export function createPlayerBoard(): PlayerBoard {
  return {
    patternLines: createPatternLines(),
    wall: createEmptyWall(),
    floor: [],
    score: 0,
  };
}

export function createGameState(
  seats: readonly PlayerSeat[],
  options: SetupOptions,
): GameState {
  const playerCount = seats.length;
  if (playerCount !== 2 && playerCount !== 3 && playerCount !== 4) {
    throw new RangeError('A game must have 2, 3, or 4 players.');
  }
  if (!options.roomId) throw new Error('Room ID is required.');

  const players: Player[] = seats.map((seat) => ({
    ...seat,
    board: createPlayerBoard(),
  }));
  const shuffledTiles = (options.shuffle ?? fisherYatesShuffle)(
    createTilePool(),
    options.random,
  );
  const deal: FactoryDeal = dealInitialFactories(
    shuffledTiles,
    playerCount as PlayerCount,
  );
  const startingPlayerIndex = chooseIndex(playerCount, options.random);

  const state: GameState = {
    roomId: options.roomId,
    phase: 'drafting',
    players,
    activeSeatId: players[startingPlayerIndex].seatId,
    roundStartingSeatId: players[startingPlayerIndex].seatId,
    nextStartingSeatId: null,
    startMarkerAvailableInCenter: true,
    startMarkerOverflowSeatId: null,
    lastRoundSummary: null,
    result: null,
    factories: deal.factories,
    center: [],
    bag: deal.remainingTiles,
    discard: [],
    round: 1,
    version: 0,
  };

  assertGameStateInvariants(state);
  return state;
}
