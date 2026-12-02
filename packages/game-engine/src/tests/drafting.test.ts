import { describe, expect, it } from 'vitest';
import {
  applyDraft,
  getLegalDestinations,
  getLegalDrafts,
} from '../drafting.js';
import { assertGameStateInvariants } from '../invariants.js';
import { createGameState } from '../setup.js';
import { type GameState, type PlayerSeat, type TileColor } from '../types.js';

const seats: PlayerSeat[] = [
  { seatId: 'seat-a', displayName: 'Aster' },
  { seatId: 'seat-b', displayName: 'Birch' },
];
const identityShuffle = <T>(items: readonly T[]): T[] => [...items];
const setup = () =>
  createGameState(seats, {
    roomId: 'draft-test',
    random: () => 0,
    shuffle: identityShuffle,
  });
const activeId = (state: GameState) => state.activeSeatId!;

function putBagTileInCenter(state: GameState, color: TileColor): GameState {
  const bag = [...state.bag];
  const index = bag.indexOf(color);
  if (index < 0) throw new Error(`No ${color} tile in bag`);
  bag.splice(index, 1);
  return { ...state, bag, center: [...state.center, color] };
}

function swapFactorySlot(
  state: GameState,
  factoryIndex: number,
  slot: number,
  color: TileColor,
): GameState {
  const factories = state.factories.map((factory) => [...factory]);
  const bag = [...state.bag];
  const index = bag.indexOf(color);
  if (index < 0) throw new Error(`No ${color} tile in bag`);
  bag[index] = factories[factoryIndex][slot];
  factories[factoryIndex][slot] = color;
  return { ...state, factories, bag };
}

function fillFloor(state: GameState, count: number): GameState {
  const bag = [...state.bag];
  const floor: TileColor[] = [];
  while (floor.length < count) floor.push(bag.shift()!);
  const players = state.players.map((player) =>
    player.seatId === state.activeSeatId
      ? { ...player, board: { ...player.board, floor } }
      : player,
  );
  return { ...state, bag, players };
}

describe('legal draft offers', () => {
  it('offers one color at a time with all matching tiles counted', () => {
    let state = swapFactorySlot(setup(), 0, 0, 'red');
    state = putBagTileInCenter(state, 'teal');
    const drafts = getLegalDrafts(state);
    expect(
      drafts.find(
        (draft) =>
          draft.source.kind === 'factory' &&
          draft.source.factoryIndex === 0 &&
          draft.color === 'blue',
      )?.count,
    ).toBe(3);
    expect(drafts).toContainEqual({
      source: { kind: 'factory', factoryIndex: 0 },
      color: 'red',
      count: 1,
    });
    expect(drafts).toContainEqual({
      source: { kind: 'center' },
      color: 'teal',
      count: 1,
    });
  });

  it('lists compatible rows and always includes the floor', () => {
    const state = setup();
    expect(
      getLegalDestinations(state, { kind: 'factory', factoryIndex: 0 }, 'blue'),
    ).toEqual([
      { kind: 'pattern', row: 0 },
      { kind: 'pattern', row: 1 },
      { kind: 'pattern', row: 2 },
      { kind: 'pattern', row: 3 },
      { kind: 'pattern', row: 4 },
      { kind: 'floor' },
    ]);
    const changed = state.players.map((player) =>
      player.seatId === state.activeSeatId
        ? {
            ...player,
            board: {
              ...player.board,
              patternLines: player.board.patternLines.map((line, index) =>
                index === 0
                  ? { ...line, color: 'red' as const, count: 1 }
                  : line,
              ),
              wall: player.board.wall.map((row, index) =>
                index === 0 ? ['blue', ...row.slice(1)] : row,
              ),
            },
          }
        : player,
    );
    const restricted = { ...state, players: changed };
    expect(
      getLegalDestinations(
        restricted,
        { kind: 'factory', factoryIndex: 0 },
        'blue',
      ),
    ).not.toContainEqual({ kind: 'pattern', row: 0 });
    expect(
      getLegalDestinations(
        restricted,
        { kind: 'factory', factoryIndex: 0 },
        'red',
      ),
    ).not.toContainEqual({ kind: 'pattern', row: 0 });
    expect(
      getLegalDestinations(
        fillFloor(state, 7),
        { kind: 'factory', factoryIndex: 0 },
        'blue',
      ),
    ).toContainEqual({ kind: 'floor' });
  });
});

describe('applyDraft', () => {
  it('takes all chosen factory tiles, transfers the rest, and fills one pattern line immutably', () => {
    const state = swapFactorySlot(setup(), 0, 0, 'red');
    const result = applyDraft(state, {
      actorSeatId: activeId(state),
      source: { kind: 'factory', factoryIndex: 0 },
      color: 'blue',
      destination: { kind: 'pattern', row: 1 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(state.factories[0]).toHaveLength(4);
    expect(result.state.factories[0]).toEqual([]);
    expect(result.state.center).toEqual(['red']);
    expect(result.state.players[0].board.patternLines[1]).toMatchObject({
      color: 'blue',
      count: 2,
    });
    expect(result.state.version).toBe(state.version + 1);
    expect(result.events).toContainEqual({
      type: 'tilesPlacedInPattern',
      row: 1,
      color: 'blue',
      count: 2,
    });
    expect(result.events).toContainEqual({
      type: 'tilesTransferredToCenter',
      count: 1,
    });
    assertGameStateInvariants(result.state);
  });

  it('claims the marker before center tiles and does not claim it twice', () => {
    let state = putBagTileInCenter(setup(), 'red');
    state = putBagTileInCenter(state, 'red');
    const first = applyDraft(state, {
      actorSeatId: activeId(state),
      source: { kind: 'center' },
      color: 'red',
      destination: { kind: 'pattern', row: 0 },
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.state.players[0].board.floor).toEqual(['startMarker', 'red']);
    expect(first.state.players[0].board.patternLines[0]).toMatchObject({
      color: 'red',
      count: 1,
    });
    expect(first.state.nextStartingSeatId).toBe(activeId(state));
    expect(first.events[0]).toMatchObject({ type: 'tilesTaken', count: 2 });
    expect(first.events[1]).toMatchObject({
      type: 'startMarkerClaimed',
      placement: 'floor',
      floorSlot: 0,
    });
    const blueFactories = first.state.factories.map((factory) => [...factory]);
    blueFactories[0].pop();
    const withBlueInCenter = {
      ...first.state,
      factories: blueFactories,
      center: [...first.state.center, 'blue' as const],
    };
    const second = applyDraft(withBlueInCenter, {
      actorSeatId: activeId(state),
      source: { kind: 'center' },
      color: 'blue',
      destination: { kind: 'floor' },
    });
    expect(second.ok).toBe(true);
    if (second.ok)
      expect(
        second.events.some((event) => event.type === 'startMarkerClaimed'),
      ).toBe(false);
  });

  it('sends pattern overflow to floor and excess to discard', () => {
    let state = setup();
    // Move five blue tiles from factories into the center.
    const factories = state.factories.map((factory) => [...factory]);
    factories[0] = [];
    factories[1].shift();
    factories[2].shift();
    state = {
      ...state,
      factories,
      center: ['blue', 'blue', 'blue', 'blue', 'blue'],
    };
    const player = state.players.find(
      (item) => item.seatId === state.activeSeatId,
    )!;
    const players = state.players.map((item) =>
      item.seatId === state.activeSeatId
        ? {
            ...item,
            board: {
              ...item.board,
              patternLines: item.board.patternLines.map((line, index) =>
                index === 1
                  ? { ...line, color: 'blue' as const, count: 1 }
                  : line,
              ),
              floor: [
                'red' as const,
                'yellow' as const,
                'teal' as const,
                'black' as const,
                'red' as const,
                'yellow' as const,
              ],
            },
          }
        : item,
    );
    state = { ...state, players };
    expect(player).toBeDefined();
    // Remove the line tile and six floor tiles from the bag so inventory remains conserved.
    const floorColors = players.find(
      (item) => item.seatId === state.activeSeatId,
    )!.board.floor as TileColor[];
    const bag = [...state.bag];
    for (const color of floorColors) bag.splice(bag.indexOf(color), 1);
    state = { ...state, bag };
    const result = applyDraft(state, {
      actorSeatId: activeId(state),
      source: { kind: 'center' },
      color: 'blue',
      destination: { kind: 'pattern', row: 1 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      result.state.players.find((item) => item.seatId === activeId(state))!
        .board.patternLines[1].count,
    ).toBe(2);
    expect(
      result.state.players.find((item) => item.seatId === activeId(state))!
        .board.floor,
    ).toHaveLength(7);
    expect(result.state.discard).toEqual(['blue', 'blue', 'blue', 'blue']);
    expect(result.events).toContainEqual({
      type: 'tilesDiscarded',
      color: 'blue',
      count: 4,
    });
    assertGameStateInvariants(result.state);
  });

  it('allows deliberate floor discard and tracks a marker overflow when the floor is full', () => {
    let state = fillFloor(setup(), 7);
    // Exchange one bag tile for a center tile to retain conservation.
    state = putBagTileInCenter(state, 'red');
    const action = {
      actorSeatId: activeId(state),
      source: { kind: 'center' } as const,
      color: 'red' as const,
      destination: { kind: 'floor' } as const,
    };
    const result = applyDraft(state, action);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      result.state.players.find((player) => player.seatId === activeId(state))!
        .board.floor,
    ).toHaveLength(7);
    expect(result.state.startMarkerOverflowSeatId).toBe(activeId(state));
    expect(result.state.nextStartingSeatId).toBe(activeId(state));
    expect(result.events).toContainEqual({
      type: 'startMarkerClaimed',
      seatId: activeId(state),
      placement: 'overflow',
      floorSlot: null,
    });
    expect(result.state.discard).toContain('red');
    assertGameStateInvariants(result.state);
  });

  it('rejects a conflicting line color and a color already on that wall row', () => {
    const state = setup();
    const conflict = {
      ...state,
      players: state.players.map((player) =>
        player.seatId === state.activeSeatId
          ? {
              ...player,
              board: {
                ...player.board,
                patternLines: player.board.patternLines.map((line, index) =>
                  index === 1
                    ? { ...line, color: 'red' as const, count: 1 }
                    : line,
                ),
              },
            }
          : player,
      ),
    };
    const lineResult = applyDraft(conflict, {
      ...baseAction(conflict),
      destination: { kind: 'pattern', row: 1 },
    });
    expect(lineResult).toMatchObject({
      ok: false,
      error: { code: 'pattern_line_color_mismatch' },
    });
    expect(lineResult.state).toBe(conflict);

    const blockedWall = {
      ...state,
      players: state.players.map((player) =>
        player.seatId === state.activeSeatId
          ? {
              ...player,
              board: {
                ...player.board,
                wall: player.board.wall.map((row, index) =>
                  index === 0 ? ['blue' as const, ...row.slice(1)] : row,
                ),
              },
            }
          : player,
      ),
    };
    const wallResult = applyDraft(blockedWall, {
      ...baseAction(blockedWall),
      destination: { kind: 'pattern', row: 0 },
    });
    expect(wallResult).toMatchObject({
      ok: false,
      error: { code: 'color_already_on_wall' },
    });
    expect(wallResult.state).toBe(blockedWall);
  });

  it('rejects invalid actions without mutating or replacing the state', () => {
    const state = setup();
    const cases = [
      [{ ...baseAction(state), actorSeatId: 'seat-b' }, 'not_active_player'],
      [
        { ...baseAction(state), source: { kind: 'factory', factoryIndex: 99 } },
        'invalid_source',
      ],
      [
        {
          ...baseAction(state),
          source: { kind: 'factory', factoryIndex: 0 },
          color: 'teal',
        },
        'color_not_found',
      ],
      [
        { ...baseAction(state), destination: { kind: 'pattern', row: 0 } },
        'pattern_line_full',
      ],
      [
        { ...baseAction(state), destination: { kind: 'pattern', row: 8 } },
        'invalid_destination',
      ],
      [{ ...baseAction(state), color: 'orange' }, 'invalid_color'],
    ] as const;
    const fullLineState = {
      ...state,
      players: state.players.map((player) =>
        player.seatId === state.activeSeatId
          ? {
              ...player,
              board: {
                ...player.board,
                patternLines: player.board.patternLines.map((line, index) =>
                  index === 0
                    ? { ...line, color: 'blue' as const, count: 1 }
                    : line,
                ),
              },
            }
          : player,
      ),
    };
    for (const [action, code] of cases) {
      const before = structuredClone(state);
      const testedState = code === 'pattern_line_full' ? fullLineState : state;
      const result = applyDraft(testedState, action as never);
      expect(result).toMatchObject({ ok: false, error: { code } });
      expect(result.state).toBe(testedState);
      expect(testedState).toEqual(
        code === 'pattern_line_full' ? fullLineState : before,
      );
    }
    const wrongPhase = { ...state, phase: 'roundSummary' as const };
    const phaseResult = applyDraft(wrongPhase, baseAction(wrongPhase));
    expect(phaseResult).toMatchObject({
      ok: false,
      error: { code: 'wrong_phase' },
    });
    const emptySource = {
      ...state,
      factories: state.factories.map((factory, index) =>
        index === 0 ? [] : factory,
      ),
    };
    const emptyResult = applyDraft(emptySource, {
      ...baseAction(emptySource),
      source: { kind: 'factory', factoryIndex: 0 },
    });
    expect(emptyResult).toMatchObject({
      ok: false,
      error: { code: 'empty_source' },
    });
  });
});

function baseAction(state: GameState) {
  return {
    actorSeatId: activeId(state),
    source: { kind: 'factory' as const, factoryIndex: 0 },
    color: 'blue' as const,
    destination: { kind: 'floor' as const },
  };
}
