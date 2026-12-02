import {
  TILE_COLORS,
  type FloorItem,
  type GameState,
  type TileColor,
} from './types.js';
import { WALL_LAYOUT } from './wallLayout.js';
import {
  FACTORY_COUNT_BY_PLAYER_COUNT,
  TILES_PER_COLOR,
  TILES_PER_FACTORY,
} from './tiles.js';

const tileColorSet = new Set<string>(TILE_COLORS);

export function countTilesByColor(state: GameState): Record<TileColor, number> {
  const counts: Record<TileColor, number> = {
    blue: 0,
    yellow: 0,
    red: 0,
    black: 0,
    teal: 0,
  };
  const count = (color: TileColor) => {
    counts[color] += 1;
  };

  state.bag.forEach(count);
  state.factories.flat().forEach(count);
  state.center.forEach(count);
  state.discard.forEach(count);
  for (const player of state.players) {
    player.board.patternLines.forEach((line) => {
      if (line.color !== null) {
        for (let tile = 0; tile < line.count; tile += 1) count(line.color);
      }
    });
    player.board.wall.flat().forEach((color) => {
      if (color !== null) count(color);
    });
    player.board.floor.forEach((item: FloorItem) => {
      if (item !== 'startMarker') count(item);
    });
  }

  return counts;
}

export function assertTileConservation(state: GameState): void {
  const counts = countTilesByColor(state);
  for (const color of TILE_COLORS) {
    if (counts[color] !== TILES_PER_COLOR) {
      throw new Error(
        `Tile conservation failed for ${color}: expected ${TILES_PER_COLOR}, got ${counts[color]}.`,
      );
    }
  }
}

export function assertGameStateInvariants(state: GameState): void {
  const playerCount = state.players.length;
  if (playerCount !== 2 && playerCount !== 3 && playerCount !== 4) {
    throw new Error('A game must have 2, 3, or 4 players.');
  }

  const seatIds = state.players.map((player) => player.seatId);
  if (
    seatIds.some((seatId) => seatId.length === 0) ||
    new Set(seatIds).size !== playerCount
  ) {
    throw new Error('Player seat IDs must be non-empty and unique.');
  }
  if (state.activeSeatId !== null && !seatIds.includes(state.activeSeatId)) {
    throw new Error('The active seat must belong to a player.');
  }
  if (
    state.nextStartingSeatId !== null &&
    !seatIds.includes(state.nextStartingSeatId)
  ) {
    throw new Error('The next starting seat must belong to a player.');
  }
  if (!seatIds.includes(state.roundStartingSeatId)) {
    throw new Error('The round starting seat must belong to a player.');
  }
  if (
    state.startMarkerOverflowSeatId !== null &&
    !seatIds.includes(state.startMarkerOverflowSeatId)
  ) {
    throw new Error('The overflow marker owner must belong to a player.');
  }
  if (
    state.startMarkerAvailableInCenter &&
    state.startMarkerOverflowSeatId !== null
  ) {
    throw new Error(
      'The overflow marker cannot be assigned while available in the center.',
    );
  }
  if (
    !state.startMarkerAvailableInCenter &&
    state.nextStartingSeatId === null
  ) {
    throw new Error('An unavailable start marker must have an assigned owner.');
  }
  if (state.round < 1 || !Number.isInteger(state.round)) {
    throw new Error('Round must be a positive integer.');
  }
  if (state.version < 0 || !Number.isInteger(state.version)) {
    throw new Error('Version must be a non-negative integer.');
  }

  if (
    state.factories.length !==
    FACTORY_COUNT_BY_PLAYER_COUNT[playerCount as 2 | 3 | 4]
  ) {
    throw new Error('Factory count does not match the number of players.');
  }
  if (state.factories.some((factory) => factory.length > TILES_PER_FACTORY)) {
    throw new Error('A factory cannot hold more than four tiles.');
  }

  let markerCount = 0;
  for (const player of state.players) {
    const { patternLines, wall, floor, score } = player.board;
    if (patternLines.length !== 5)
      throw new Error('Each player must have five pattern lines.');
    patternLines.forEach((line, index) => {
      const capacity = index + 1;
      if (
        line.capacity !== capacity ||
        !Number.isInteger(line.count) ||
        line.count < 0 ||
        line.count > capacity ||
        (line.count === 0) !== (line.color === null)
      ) {
        throw new Error(`Invalid pattern line at row ${index}.`);
      }
    });

    if (wall.length !== 5 || wall.some((row) => row.length !== 5)) {
      throw new Error('Each player wall must be five by five.');
    }
    wall.forEach((row, rowIndex) => {
      const placedColors = row.filter(
        (color): color is TileColor => color !== null,
      );
      if (new Set(placedColors).size !== placedColors.length) {
        throw new Error(`Wall row ${rowIndex} contains a duplicate color.`);
      }
      row.forEach((color, columnIndex) => {
        if (color !== null && color !== WALL_LAYOUT[rowIndex][columnIndex]) {
          throw new Error(
            `Wall tile at ${rowIndex}, ${columnIndex} does not match its fixed target.`,
          );
        }
      });
    });

    if (floor.length > 7)
      throw new Error('Floor line cannot exceed seven physical slots.');
    if (!Number.isInteger(score) || score < 0) {
      throw new Error('Player score must be a non-negative integer.');
    }
    markerCount += floor.filter((item) => item === 'startMarker').length;
  }
  if (markerCount > 1)
    throw new Error('The start-player marker can appear at most once.');
  const markerOwner = state.players.find((player) =>
    player.board.floor.includes('startMarker'),
  );
  if (markerOwner && state.startMarkerOverflowSeatId !== null) {
    throw new Error(
      'The start marker cannot be on a floor and overflowed at once.',
    );
  }
  if (markerOwner && state.startMarkerAvailableInCenter) {
    throw new Error('The available start marker cannot also be on a floor.');
  }
  if (markerOwner && markerOwner.seatId !== state.nextStartingSeatId) {
    throw new Error(
      'The floor marker must belong to the assigned next starting player.',
    );
  }
  if (
    state.startMarkerOverflowSeatId !== null &&
    (state.startMarkerOverflowSeatId !== state.nextStartingSeatId ||
      state.players.find(
        (player) => player.seatId === state.startMarkerOverflowSeatId,
      )?.board.floor.length !== 7)
  ) {
    throw new Error(
      'An overflow marker must belong to the starter with a full floor.',
    );
  }
  if (
    !state.startMarkerAvailableInCenter &&
    markerOwner === undefined &&
    state.startMarkerOverflowSeatId === null
  ) {
    throw new Error(
      'The claimed start marker must be tracked on a floor or as overflow.',
    );
  }

  const colorsInZones = [
    state.bag,
    state.center,
    state.discard,
    ...state.factories,
  ].flat();
  const colorsOnBoards = state.players.flatMap((player) => [
    ...player.board.patternLines.flatMap((line) =>
      line.color === null ? [] : [line.color],
    ),
    ...player.board.wall.flatMap((row) =>
      row.filter((color): color is TileColor => color !== null),
    ),
    ...player.board.floor.filter(
      (item): item is TileColor => item !== 'startMarker',
    ),
  ]);
  if (
    [...colorsInZones, ...colorsOnBoards].some(
      (color) => !tileColorSet.has(color),
    )
  ) {
    throw new Error('Game state contains an unknown tile color.');
  }

  assertTileConservation(state);
}
