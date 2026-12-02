# Protocol

Protocol version 1 is implemented with Zod schemas in `packages/protocol/src/schemas.ts`. Client messages use `{ v, type, requestId, roomId?, expectedVersion?, payload }`; server messages use `{ v, type, serverTime, roomId?, version?, requestId?, payload }`.

`game.start`, `game.draft`, `game.undo`, `game.finishTurn`, `round.continue`, `game.resign`, and `room.cancel` require `expectedVersion`. The server rejects stale commands with `STALE_VERSION` and the current version. Room creation/join responses are cached per connection; authorized room actions are cached per seat across socket recovery so retrying a request ID does not repeat its action.

Public snapshots contain both boards, factories, center, phase, active seat, starter information, round, scores, summary, and `bagRemaining`. They omit the ordered bag, discard order, connection identifiers, and recovery secrets. The game engine state remains server-only.

Milestones 5 and 6 handle room creation, invite joining, host start, presence, room sync, and manual seat recovery. Room creation and join responses deliver a high-entropy recovery code once; only its SHA-256 hash is stored, and it never appears in a public snapshot. Recovery replaces any active socket for that seat and returns the current snapshot. Wrong codes are rate-limited by room, IP, and connection. Origin checks use `ALLOWED_ORIGINS` (comma-separated) and `ALLOW_MISSING_ORIGIN`; local development defaults to localhost origins and permits clients without an Origin header. The server sends WebSocket ping frames every 30 seconds.

Milestone 7 enables serialized drafts, actor-only undo during the 3-second pending window, explicit Finish turn, server timer expiry, round scoring and summary, next-starter Continue, and disconnected-starter auto-advance after 10 seconds. Pending moves store an exact server-side state checkpoint; public messages expose the action ID and deadline without exposing the checkpoint. Action ID, phase, and version checks guard timeout callbacks against stale moves. Resignation yields a distinct result, while host cancellation marks a room unavailable and ends an active game with a cancellation result.
