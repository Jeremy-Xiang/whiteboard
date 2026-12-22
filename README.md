# whiteboard

A live collaborative whiteboard. Open a link and draw with other people, with no signup. Boards sync in real time, keep working offline, and are stored on the server.

Stack: TypeScript, React (controls only), Canvas 2D, [Yjs](https://github.com/yjs/yjs), Cloudflare Workers and Durable Objects.

## Run it

Needs Node 22.19 or later. No Cloudflare account.

```sh
npm ci
npm run dev          # builds the app and serves it with the API at http://127.0.0.1:8787
```

For live reload while working on the UI, also run `npx vite` in `apps/web` and open http://127.0.0.1:5173.

## Test

```sh
npm test             # type check, then unit, Workers pool, integration and web tests
```

The integration tests include one headless browser check. It uses Playwright's Chromium (`npx playwright install chromium`), or the browser named by `WHITEBOARD_CHROMIUM`.

Three further browser scripts are not part of `npm test`. Run them with `npm run dev` and `vite` both running, and set `CHROMIUM` if needed:

```sh
BASE=http://127.0.0.1:5173 node apps/web/e2e/verify.mjs   # tools, touch and layout
BASE=http://127.0.0.1:5173 node apps/web/e2e/sync.mjs     # two browsers, offline and reconnect
BASE=http://127.0.0.1:5173 node apps/web/e2e/together.mjs # a laptop and a phone drawing on one board
```

## Deploy

```sh
npm run build
cd apps/server
npx wrangler deploy --dry-run   # checks the bundle, needs no login
npx wrangler deploy             # needs your Cloudflare account
```

## Architecture

```
Browser: React controls and Canvas 2D
  packages/client: Yjs document, IndexedDB, WebSocket, reconnect
        |  wss /api/boards/:id/ws
Worker: routes /api/*, serves everything else as static assets
  Durable Object "BoardRoom", one per board
        hibernating WebSockets, Y.Doc rebuilt on wake
        SQLite: update log and compacted snapshot
```

`packages/protocol` holds the message and document contract used by both sides.

## Design

The paper is the interface. Its dot grid swells and takes on a person's ink wherever their pointer is, so you see where everyone is without reading a name. A ring passes through the dots when ink lands and when someone first shows up, and fresh ink has a bleed that draws in as it dries. With reduced motion set, the rings, the drying and the gliding are off.

The resting grid is a CSS background. One small canvas paints only the dots being touched and is sized to that patch, so an idle board draws nothing.

## Tradeoffs

- **Yjs does the merging.** It is a CRDT library; this project did not write one. In exchange, offline merging is well tested, and binary updates are harder for the server to inspect.
- **One Durable Object per board.** Each board has a single coordinator with storage beside it. A board lives in one location, so users far from it see more latency.
- **Every change is stored before it is acknowledged,** then the log is compacted. This costs more row writes than saving on a timer.
- **Live strokes are relayed, not stored.** A stroke is saved when the pointer lifts, so closing the tab mid-stroke loses it.
- **Own presence messages instead of Yjs awareness,** so an idle board sends only keepalives and can hibernate.

## What happens when two people edit at once

- Objects added at the same time all survive.
- Changes to different properties of one object both survive, for example one person recolors it while another moves it.
- **Changes to the same property of one object keep only one.** If two people drag one shape at once, everyone ends up with the same position, and the other move is discarded.
- Deleting an object beats a concurrent edit of it.
- Offline edits merge by the same rules on reconnect.

## Limits

These are design choices, not measurements.

| Limit | Value | Enforced by |
|-------|-------|-------------|
| Connections per board | 32 | server |
| Messages per socket | 30 per second, burst 60 | server |
| Binary and text frames | 3 MiB and 16 KiB | server |
| Board size | new shapes stop at 1.5 MiB, growth is refused past 2 MiB | client, then server |
| Cursor and draft updates | 10 per second sent, 15 per second (burst 60) relayed | client, then server, which drops the extra |
| Requests for the whole board | burst 4, then one per 10 seconds, per socket | server |
| Points per stroke | 2,000, then a new stroke starts | client splits; server removes a longer one |

What breaks first under load, and what is still open, is in [docs/SCALING.md](docs/SCALING.md).

## Privacy

Anyone with a board's link can read, draw on and erase it. There are no accounts or analytics. A board with no connection for 30 days is deleted. A browser that still holds a local copy can upload it again if it reopens the link.

## Measurements

All of these are **local**: server and clients shared one machine. They say nothing about internet or Cloudflare edge latency.

Machine: 2 x Intel Xeon @ 2.30GHz (virtual), 7.8 GiB RAM, Linux 6.18, Node 22.23.5.

Relay latency from `npm run bench -- --seconds 20` at commit `bb9acfa`, 2026-12-22 ([full report](bench/results/report.md)). Times are p50 / p95 / p99 in milliseconds.

| Rooms x clients | Strokes delivered | Stroke latency | Cursor latency |
|-----------------|-------------------|----------------|----------------|
| 1 x 2 | 38 of 38 | 3.3 / 6.7 / 6.8 | 1.8 / 2.9 / 5.3 |
| 1 x 8 | 1064 of 1064 | 3.2 / 6.1 / 10.9 | 1.7 / 3 / 5.6 |
| 1 x 32 | 18848 of 18848 | 8.5 / 32.8 / 218.6 | 7.7 / 33.4 / 225.6 |
| 4 x 8 | 4256 of 4256 | 3.4 / 7.6 / 11.4 | 2 / 6.2 / 10.5 |
| 8 x 4 | 1824 of 1824 | 2.8 / 6.3 / 10 | 1.6 / 4.8 / 9.6 |

Drawing on a full board (657 shapes), headless Chromium at 1440x900 with no GPU assumed, commit `16c1ec0` ([output](bench/results/frames.txt)): panning had a median frame time of 16.7 ms and a p95 of 83.3 ms. So on this machine some frames are slow when panning a full board.

After the front end redesign, same method and machine, commit `50ff0cc` ([output](bench/results/frames-design.txt)): panning had a median of 16.7 ms and a p95 of 100.0 ms, and drawing one long stroke a median of 16.7 ms and a p95 of 16.7 ms. Runs of the old front end on the same day gave a panning p95 between 83 and 183 ms, so the difference is within the noise of this machine.

The load ramp (`npm run load`) and what it found are in [docs/SCALING.md](docs/SCALING.md).

## Credits

[Yjs](https://github.com/yjs/yjs) for merging, [perfect-freehand](https://github.com/steveruizok/perfect-freehand) for stroke shapes, and the [Shantell Sans](apps/web/src/fonts/LICENSE-ShantellSans.txt) font.
