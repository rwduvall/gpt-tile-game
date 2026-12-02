# Rules matrix

The complete MVP rules contract is in `PRODUCT_SPEC.md` §2. This matrix tracks the setup rules implemented in Milestone 2; later milestones add drafting, scoring, refill, and ending behavior.

| Area          | Standard rule                                                                                       | Setup coverage                                               |
| ------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Tile supply   | Five colors, 20 tiles each (100 total); start marker is separate.                                   | `createTilePool` and tile-conservation assertions.           |
| Factory count | 2 players: 5; 3 players: 7; 4 players: 9.                                                           | `FACTORY_COUNT_BY_PLAYER_COUNT`.                             |
| Opening deal  | Four randomly drawn tiles per factory; remaining colored tiles stay in the bag.                     | Injectable shuffle, `dealInitialFactories`, and setup tests. |
| Player board  | Five pattern lines with capacities 1–5; fixed 5×5 colored wall; seven floor slots; initial score 0. | `createPlayerBoard` and game-state invariant checks.         |
| Wall targets  | Rows are explicitly rotated through blue, yellow, red, black, and teal.                             | `WALL_LAYOUT`, asserted against all 25 expected targets.     |
| First player  | Digital setup randomly chooses the initial active seat.                                             | Injected random source; no engine use of `Math.random()`.    |

The engine is framework-independent and deterministic when given the same seats, room ID, shuffle, and random source. No drafting or scoring rules are implemented in this milestone.
