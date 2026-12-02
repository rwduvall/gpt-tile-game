import { TILE_COLORS, type PlayerCount, type TileColor } from './types.js';

export const TILES_PER_COLOR = 20;
export const TOTAL_TILE_COUNT = TILE_COLORS.length * TILES_PER_COLOR;
export const TILES_PER_FACTORY = 4;

export const FACTORY_COUNT_BY_PLAYER_COUNT: Readonly<
  Record<PlayerCount, number>
> = {
  2: 5,
  3: 7,
  4: 9,
};

export function createTilePool(): TileColor[] {
  return TILE_COLORS.flatMap((color) =>
    Array<TileColor>(TILES_PER_COLOR).fill(color),
  );
}

export interface FactoryDeal {
  factories: TileColor[][];
  remainingTiles: TileColor[];
}

/** Deals the opening factories in order from a previously shuffled pool. */
export function dealInitialFactories(
  orderedTiles: readonly TileColor[],
  playerCount: PlayerCount,
): FactoryDeal {
  const factoryCount = FACTORY_COUNT_BY_PLAYER_COUNT[playerCount];
  let nextTile = 0;
  const factories = Array.from({ length: factoryCount }, () => {
    const factory = orderedTiles.slice(nextTile, nextTile + TILES_PER_FACTORY);
    nextTile += factory.length;
    return factory;
  });

  return { factories, remainingTiles: orderedTiles.slice(nextTile) };
}
