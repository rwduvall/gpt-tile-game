# Rules matrix

The complete MVP rules contract is in `PRODUCT_SPEC.md` §2. This matrix tracks engine behavior through Milestone 4, room/protocol through Milestone 5, recovery/transport safeguards through Milestone 6, and authoritative turns through Milestone 7.

| Area           | Standard rule                                                                                       | Setup coverage                                                           |
| -------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Tile supply    | Five colors, 20 tiles each (100 total); start marker is separate.                                   | `createTilePool` and tile-conservation assertions.                       |
| Factory count  | 2 players: 5; 3 players: 7; 4 players: 9.                                                           | `FACTORY_COUNT_BY_PLAYER_COUNT`.                                         |
| Opening deal   | Four randomly drawn tiles per factory; remaining colored tiles stay in the bag.                     | Injectable shuffle, `dealInitialFactories`, and setup tests.             |
| Player board   | Five pattern lines with capacities 1–5; fixed 5×5 colored wall; seven floor slots; initial score 0. | `createPlayerBoard` and game-state invariant checks.                     |
| Wall targets   | Rows are explicitly rotated through blue, yellow, red, black, and teal.                             | `WALL_LAYOUT`, asserted against all 25 expected targets.                 |
| First player   | Digital setup randomly chooses the initial active seat.                                             | Injected random source; no engine use of `Math.random()`.                |
| Factory draft  | Take every tile of one chosen color; move all other factory tiles to the center.                    | `getLegalDrafts` and `applyDraft` tests.                                 |
| Center draft   | Take every tile of one chosen color; first picker claims the start marker before colored tiles.     | Pure transition emits marker placement or full-floor overflow.           |
| Destination    | Put picked tiles into one compatible pattern line or deliberately into the floor.                   | `getLegalDestinations` includes valid rows and always offers floor.      |
| Line overflow  | Fill the selected line, then floor slots, then discard any excess.                                  | Transition events account for placement, floor, and discard counts.      |
| Wall tiling    | Complete pattern rows tile top-to-bottom into their fixed wall color; incomplete rows persist.      | `resolveRound` tests row order and remainder discard.                    |
| Wall scoring   | Score every tile immediately using horizontal/vertical adjacency.                                   | Isolated and adjacent scoring scenarios.                                 |
| Floor penalty  | Apply indexed penalties after wall scoring; marker occupies and penalizes a physical slot.          | Floor is cleared and score is clamped at zero.                           |
| Refill         | Refill each factory to four; shuffle discard into bag only when the bag runs out.                   | Injected shuffle/RNG; short supplies leave empty slots.                  |
| Game ending    | A completed wall row ends the game; award row, column, and color-set bonuses.                       | Score tie-break: score, then horizontal rows, then shared win.           |
| Room lifecycle | A host creates a private room; one guest joins and the host starts.                                 | Serialized in-memory manager with two-seat cap and idle expiry.          |
| Protocol       | Versioned messages have request IDs; game commands carry expected versions.                         | Zod validates client/server unions; replays return cached responses.     |
| Public state   | Players see boards/offers but not bag order or private recovery material.                           | Snapshot projects `bagRemaining`; omits bag, discard and connection IDs. |
| Recovery       | High-entropy seat codes reclaim one seat and replace its active socket.                             | Hash-only storage, constant-time comparison, rate limits, and resync.    |
| Transport      | Origins are checked; dead sockets are removed by heartbeat.                                         | Configurable origin allow-list; ping/pong heartbeat tests.               |
| Draft lifecycle      | One authoritative draft is pending at a time; its actor may undo for 3 seconds or finish early. | Serialized commands; exact checkpoint restoration and stale timer checks. |
| Round lifecycle      | Finalize before tiling; score and summarize, then wait for the next starter to continue.         | Round resolution integration and starter authorization checks.           |
| Disconnected starter | Auto-advance after 10 seconds only when the next starter is disconnected.                         | Deadline carries phase version and starter identity; reconnect cancels it. |
| Exit results         | Resignation and host cancellation are distinct from score victory.                                | Result kind is explicit in the snapshot and cancellation broadcast.      |

The engine is framework-independent and deterministic when given the same state, draft action, and random source. Rejected transitions preserve the original state. Undo and turn advancement remain server responsibilities.
