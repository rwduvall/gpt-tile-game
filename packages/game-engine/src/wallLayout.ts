import type { TileColor } from './types.js';

/** Fixed colored-wall targets for standard mode. */
export const WALL_LAYOUT: readonly (readonly TileColor[])[] = [
  ['blue', 'yellow', 'red', 'black', 'teal'],
  ['yellow', 'red', 'black', 'teal', 'blue'],
  ['red', 'black', 'teal', 'blue', 'yellow'],
  ['black', 'teal', 'blue', 'yellow', 'red'],
  ['teal', 'blue', 'yellow', 'red', 'black'],
];

export function createEmptyWall(): (TileColor | null)[][] {
  return Array.from({ length: 5 }, () => Array<TileColor | null>(5).fill(null));
}
