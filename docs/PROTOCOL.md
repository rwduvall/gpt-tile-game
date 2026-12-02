# Protocol

Protocol version 1 is implemented with Zod schemas in `packages/protocol/src/schemas.ts`. Client messages use `{ v, type, requestId, roomId?, expectedVersion?, payload }`; server messages use `{ v, type, serverTime, roomId?, version?, requestId?, payload }`.

`game.start`, `game.draft`, `game.undo`, `game.finishTurn`, `round.continue`, `game.resign`, and `room.cancel` require `expectedVersion`. The server rejects stale commands with `STALE_VERSION` and the current version. Each connection caches recent request responses so retrying a request ID does not repeat its action.

Public snapshots contain both boards, factories, center, phase, active seat, starter information, round, scores, summary, and `bagRemaining`. They omit the ordered bag, discard order, connection identifiers, and recovery secrets. The game engine state remains server-only.

Milestone 5 currently handles room creation, invite joining, host start, presence, and room sync. Recovery is added in Milestone 6; game moves, timers, undo, summaries, resignation, and cancellation are enabled in Milestone 7. Other defined commands receive a typed `NOT_IMPLEMENTED` response until their milestone.
