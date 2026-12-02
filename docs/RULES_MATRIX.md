# Rules matrix

The complete MVP rules contract is in `PRODUCT_SPEC.md` §2. This matrix tracks setup and drafting behavior implemented through Milestone 3; later milestones add scoring, refill, and ending behavior.

| Area          | Standard rule                                                                                       | Setup coverage                                                      |
| ------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Tile supply   | Five colors, 20 tiles each (100 total); start marker is separate.                                   | `createTilePool` and tile-conservation assertions.                  |
| Factory count | 2 players: 5; 3 players: 7; 4 players: 9.                                                           | `FACTORY_COUNT_BY_PLAYER_COUNT`.                                    |
| Opening deal  | Four randomly drawn tiles per factory; remaining colored tiles stay in the bag.                     | Injectable shuffle, `dealInitialFactories`, and setup tests.        |
| Player board  | Five pattern lines with capacities 1–5; fixed 5×5 colored wall; seven floor slots; initial score 0. | `createPlayerBoard` and game-state invariant checks.                |
| Wall targets  | Rows are explicitly rotated through blue, yellow, red, black, and teal.                             | `WALL_LAYOUT`, asserted against all 25 expected targets.            |
| First player  | Digital setup randomly chooses the initial active seat.                                             | Injected random source; no engine use of `Math.random()`.           |
| Factory draft | Take every tile of one chosen color; move all other factory tiles to the center.                    | `getLegalDrafts` and `applyDraft` tests.                            |
| Center draft  | Take every tile of one chosen color; first picker claims the start marker before colored tiles.     | Pure transition emits marker placement or full-floor overflow.      |
| Destination   | Put picked tiles into one compatible pattern line or deliberately into the floor.                   | `getLegalDestinations` includes valid rows and always offers floor. |
| Line overflow | Fill the selected line, then floor slots, then discard any excess.                                  | Transition events account for placement, floor, and discard counts. |

The engine is framework-independent and deterministic when given the same state and draft action. Rejected drafts preserve the original state; no undo, scoring, refill, or turn advancement is implemented in this milestone.
