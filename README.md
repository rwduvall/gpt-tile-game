# Tileworks

Tileworks is a local-first, two-human-player tile drafting game. The pure engine through Milestone 4, versioned two-seat WebSocket rooms, and manual seat recovery through Milestone 6 are in place. The browser UI and authoritative turn controls are planned for later milestones.

## Requirements

- Node.js 20 or newer
- pnpm 9.15.4 (Corepack can activate the version pinned in `package.json`)

## Develop

```sh
pnpm install
pnpm dev
```

This starts the Next.js app at <http://localhost:3000> and the standalone WebSocket server at <http://localhost:3001>. Set `WEB_PORT` or `PORT` to change the ports. `NEXT_PUBLIC_WS_URL` is reserved for the browser connection in a later milestone.

The server exposes `GET /health` and a version 1 WebSocket protocol at `ws://localhost:3001`. Room creation, joining, starting, presence, snapshots, and recovery are implemented; the browser homepage remains a scaffold.

Set `ALLOWED_ORIGINS` to a comma-separated origin allow-list for WebSocket upgrades. `ALLOW_MISSING_ORIGIN=false` also requires an Origin header; local development defaults to `localhost:3000` and `127.0.0.1:3000` while allowing native clients without an Origin header.

## Checks

```sh
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
```

Vitest covers setup, drafting, round resolution, protocol schemas, room lifecycle, recovery, rate limits, origins, heartbeat, and live WebSocket integration. Browser end-to-end coverage is planned for a later milestone.

## Project structure

- `apps/web` — Next.js App Router client
- `apps/server` — separate Node.js HTTP and WebSocket process
- `packages/game-engine` — framework-independent game types, drafting, scoring, and round transitions
- `packages/protocol` — versioned Zod schemas and public snapshot types
- `docs` — approved product contract and engineering decisions

## Scope and artwork

Tileworks uses original visual design. It does not include official game art or logos. See `docs/PRODUCT_SPEC.md` for the approved feature contract and milestone sequence.
