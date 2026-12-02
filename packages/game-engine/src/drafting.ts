import { assertGameStateInvariants } from './invariants.js';
import {
  TILE_COLORS,
  type Destination,
  type GameState,
  type PatternRow,
  type TileColor,
  type TileSource,
} from './types.js';

export interface LegalDraft {
  source: TileSource;
  color: TileColor;
  count: number;
}

export interface DraftAction {
  actorSeatId: string;
  source: TileSource;
  color: TileColor;
  destination: Destination;
}

export type DraftErrorCode =
  | 'wrong_phase'
  | 'not_active_player'
  | 'invalid_source'
  | 'empty_source'
  | 'color_not_found'
  | 'invalid_color'
  | 'invalid_destination'
  | 'pattern_line_full'
  | 'pattern_line_color_mismatch'
  | 'color_already_on_wall';

export interface DraftError {
  code: DraftErrorCode;
  message: string;
}

export type DraftEvent =
  | { type: 'tilesTaken'; source: TileSource; color: TileColor; count: number }
  | { type: 'tilesTransferredToCenter'; count: number }
  | {
      type: 'startMarkerClaimed';
      seatId: string;
      placement: 'floor' | 'overflow';
      floorSlot: number | null;
    }
  | {
      type: 'tilesPlacedInPattern';
      row: PatternRow;
      color: TileColor;
      count: number;
    }
  | { type: 'tilesSentToFloor'; color: TileColor; count: number }
  | { type: 'tilesDiscarded'; color: TileColor; count: number };

export type ApplyDraftResult =
  | { ok: true; state: GameState; events: DraftEvent[] }
  | { ok: false; state: GameState; error: DraftError };

const isColor = (value: unknown): value is TileColor =>
  typeof value === 'string' &&
  (TILE_COLORS as readonly string[]).includes(value);

function sourceTiles(state: GameState, source: TileSource): TileColor[] | null {
  if (!source || typeof source !== 'object') return null;
  if (source.kind === 'center') return state.center;
  if (
    source.kind === 'factory' &&
    Number.isInteger(source.factoryIndex) &&
    source.factoryIndex >= 0 &&
    source.factoryIndex < state.factories.length
  ) {
    return state.factories[source.factoryIndex];
  }
  return null;
}

export function getLegalDrafts(state: GameState): LegalDraft[] {
  if (state.phase !== 'drafting' || state.activeSeatId === null) return [];
  const sources: TileSource[] = [
    ...state.factories.map((_, factoryIndex) => ({
      kind: 'factory' as const,
      factoryIndex,
    })),
    { kind: 'center' },
  ];
  return sources.flatMap((source) => {
    const tiles = sourceTiles(state, source) ?? [];
    return TILE_COLORS.flatMap((color) => {
      const count = tiles.filter((tile) => tile === color).length;
      return count ? [{ source, color, count }] : [];
    });
  });
}

function legalDestination(
  state: GameState,
  source: TileSource,
  color: TileColor,
  destination: Destination,
): DraftError | null {
  const tiles = sourceTiles(state, source);
  if (tiles === null)
    return {
      code: 'invalid_source',
      message: 'Choose a valid factory or the center.',
    };
  if (tiles.length === 0)
    return { code: 'empty_source', message: 'That source has no tiles.' };
  if (!tiles.includes(color))
    return {
      code: 'color_not_found',
      message: 'That source has no tiles of the chosen color.',
    };
  if (!destination || typeof destination !== 'object')
    return {
      code: 'invalid_destination',
      message: 'Choose a pattern line or the floor.',
    };
  if (destination.kind === 'floor') return null;
  if (
    destination.kind !== 'pattern' ||
    !Number.isInteger(destination.row) ||
    destination.row < 0 ||
    destination.row > 4
  ) {
    return {
      code: 'invalid_destination',
      message: 'Choose a valid pattern line or the floor.',
    };
  }
  const player = state.players.find(
    (item) => item.seatId === state.activeSeatId,
  );
  const line = player?.board.patternLines[destination.row];
  if (!player || !line)
    return {
      code: 'invalid_destination',
      message: 'The selected pattern line does not exist.',
    };
  if (player.board.wall[destination.row].includes(color))
    return {
      code: 'color_already_on_wall',
      message: 'That color is already on this wall row.',
    };
  if (line.color !== null && line.color !== color)
    return {
      code: 'pattern_line_color_mismatch',
      message: 'That pattern line already contains another color.',
    };
  if (line.count >= line.capacity)
    return { code: 'pattern_line_full', message: 'That pattern line is full.' };
  return null;
}

export function getLegalDestinations(
  state: GameState,
  source: TileSource,
  color: TileColor,
): Destination[] {
  if (
    state.phase !== 'drafting' ||
    state.activeSeatId === null ||
    !isColor(color)
  )
    return [];
  const tiles = sourceTiles(state, source);
  if (!tiles?.length || !tiles.includes(color)) return [];
  // The floor is always available, even when it has no remaining capacity.
  return [
    ...([0, 1, 2, 3, 4] as const).flatMap((row) =>
      legalDestination(state, source, color, { kind: 'pattern', row }) === null
        ? [{ kind: 'pattern' as const, row }]
        : [],
    ),
    { kind: 'floor' },
  ];
}

function error(
  state: GameState,
  code: DraftErrorCode,
  message: string,
): ApplyDraftResult {
  return { ok: false, state, error: { code, message } };
}

export function applyDraft(
  state: GameState,
  action: DraftAction,
): ApplyDraftResult {
  if (state.phase !== 'drafting')
    return error(
      state,
      'wrong_phase',
      'Tiles can only be drafted during the drafting phase.',
    );
  if (state.activeSeatId === null || action.actorSeatId !== state.activeSeatId)
    return error(
      state,
      'not_active_player',
      'Only the active player may draft.',
    );
  if (!isColor(action.color))
    return error(state, 'invalid_color', 'Choose a valid tile color.');
  const selected = sourceTiles(state, action.source);
  if (selected === null)
    return error(
      state,
      'invalid_source',
      'Choose a valid factory or the center.',
    );
  if (selected.length === 0)
    return error(state, 'empty_source', 'That source has no tiles.');
  if (!selected.includes(action.color))
    return error(
      state,
      'color_not_found',
      'That source has no tiles of the chosen color.',
    );
  const destinationError = legalDestination(
    state,
    action.source,
    action.color,
    action.destination,
  );
  if (destinationError) return { ok: false, state, error: destinationError };

  const playerIndex = state.players.findIndex(
    (player) => player.seatId === action.actorSeatId,
  );
  const players = state.players.map((player) => ({
    ...player,
    board: {
      ...player.board,
      patternLines: player.board.patternLines.map((line) => ({ ...line })),
      floor: [...player.board.floor],
    },
  }));
  const player = players[playerIndex];
  const factories = state.factories.map((factory) => [...factory]);
  let center = [...state.center];
  const bag = [...state.bag];
  const discard = [...state.discard];
  const events: DraftEvent[] = [];
  const picked = selected.filter((tile) => tile === action.color);
  if (action.source.kind === 'factory') {
    const leftovers = selected.filter((tile) => tile !== action.color);
    factories[action.source.factoryIndex] = [];
    center = [...center, ...leftovers];
    if (leftovers.length)
      events.push({
        type: 'tilesTransferredToCenter',
        count: leftovers.length,
      });
  } else {
    center = center.filter((tile) => tile !== action.color);
  }
  events.unshift({
    type: 'tilesTaken',
    source: { ...action.source },
    color: action.color,
    count: picked.length,
  });

  let nextStartingSeatId = state.nextStartingSeatId;
  let markerAvailable = state.startMarkerAvailableInCenter;
  let overflowSeatId = state.startMarkerOverflowSeatId;
  if (action.source.kind === 'center' && markerAvailable) {
    markerAvailable = false;
    nextStartingSeatId = action.actorSeatId;
    if (player.board.floor.length < 7) {
      const slot = player.board.floor.length;
      player.board.floor.push('startMarker');
      events.push({
        type: 'startMarkerClaimed',
        seatId: action.actorSeatId,
        placement: 'floor',
        floorSlot: slot,
      });
    } else {
      overflowSeatId = action.actorSeatId;
      events.push({
        type: 'startMarkerClaimed',
        seatId: action.actorSeatId,
        placement: 'overflow',
        floorSlot: null,
      });
    }
  }

  let remaining = picked.length;
  if (action.destination.kind === 'pattern') {
    const line = player.board.patternLines[action.destination.row];
    const placed = Math.min(remaining, line.capacity - line.count);
    line.color = action.color;
    line.count += placed;
    remaining -= placed;
    if (placed)
      events.push({
        type: 'tilesPlacedInPattern',
        row: action.destination.row,
        color: action.color,
        count: placed,
      });
  }
  const toFloor = Math.min(remaining, 7 - player.board.floor.length);
  for (let index = 0; index < toFloor; index += 1)
    player.board.floor.push(action.color);
  remaining -= toFloor;
  if (toFloor)
    events.push({
      type: 'tilesSentToFloor',
      color: action.color,
      count: toFloor,
    });
  if (remaining) {
    for (let index = 0; index < remaining; index += 1)
      discard.push(action.color);
    events.push({
      type: 'tilesDiscarded',
      color: action.color,
      count: remaining,
    });
  }

  const nextState: GameState = {
    ...state,
    players,
    factories,
    center,
    bag,
    discard,
    nextStartingSeatId,
    startMarkerAvailableInCenter: markerAvailable,
    startMarkerOverflowSeatId: overflowSeatId,
    version: state.version + 1,
  };
  assertGameStateInvariants(nextState);
  return { ok: true, state: nextState, events };
}
