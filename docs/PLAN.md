# Implementation plan: Live collaborative whiteboard

Status: draft. Date: 2026-12-22. Requirements and Cloudflare limits (with sources) are in `PRD.md`.

## 1. Architecture

```
Browser (React UI + Canvas 2D)
  └─ packages/client (Yjs doc, IndexedDB, WebSocket, reconnect)
        │  wss /api/boards/:id/ws
Cloudflare Worker (routes /api/*, everything else is static assets)
  └─ Durable Object "BoardRoom", one per board
        ├─ WebSocket Hibernation API
        ├─ Y.Doc in memory, rebuilt on wake
        └─ SQLite: update log + compacted snapshot
```

One Worker deployment serves the site and the API: one origin, one deploy command, no CORS.

### Decisions and tradeoffs

| Decision | Chosen | Alternatives | Why, and what it costs |
|----------|--------|--------------|------------------------|
| Merge | Yjs | Own per-property last-writer-wins protocol; server-ordered operations | Offline merge is solved and well tested. Cost: the merge itself is not the owner's work, and binary updates are hard to validate on the server |
| Room server | Own Durable Object using `y-protocols` sync | `y-partyserver`, `y-durableobjects` | Persistence, compaction, hibernation and limits are the portfolio substance. Cost: more code and more edge cases |
| Coordination | One Durable Object per board | Worker plus external database or pub/sub | Single-threaded owner per board, storage beside it. Cost: a board lives in one location, so far-away users see more latency |
| Persistence | Append each update, compact periodically | Save whole snapshot on a timer | Nothing acknowledged is lost. Cost: more rows written |
| Presence | Own small JSON messages, sent only on change | `y-protocols` awareness | Awareness renews on a timer (about every 15 s), which would wake idle rooms and spend quota. Cost: join and leave handling is ours |
| Live ink | Draft points are relayed and never stored. The stroke is committed once on pointer up | Write points into the document while drawing | One row per stroke. Cost: closing the tab mid-stroke loses that stroke |
| Rendering | Canvas 2D, `perfect-freehand` | SVG; embedding tldraw or Excalidraw | Handles many strokes, and embedding an existing whiteboard would defeat the project. Cost: own hit testing |
| UI | TypeScript, Vite, React for controls only | Svelte, Vue, plain DOM | Common in internship postings. The owner can override before M0 |

### Toolchain notes (checked 2026-12-22)

- `@cloudflare/vitest-pool-workers` 0.23.0 declares Vitest `^4.1.0` as a peer, while the latest Vitest is 5.x. Pin Vitest 4. Eviction helpers (`evictDurableObject`) need pool version 0.16.20 or later. Fake timers do not fire Durable Object alarms; use `runDurableObjectAlarm()` ([known issues](https://developers.cloudflare.com/workers/testing/vitest-integration/known-issues/)).
- Wrangler requires Node 22.19 or later.
- The Playwright browser CDN is blocked in the build environment. A Chromium is already at `/opt/pw-browsers` and Chrome at `/usr/bin/google-chrome`. Take the executable path from an environment variable and do not run `playwright install`. Elsewhere, the normal Playwright install applies.
- Local `wrangler dev` and the test pool have not been run yet. M0 proves them before anything else is built.
- Pin exact versions and commit the lockfile. Check that TypeScript's latest major works with the toolchain before adopting it.

## 2. Repository layout and lanes

```
whiteboard/
  package.json, lockfile, tsconfig base      Lane A
  packages/protocol/   contract in code      Lane A (frozen after M1)
  packages/client/     headless sync client  Lane A
  apps/server/         Worker, DO, wrangler  Lane A
  tests/integration/   multi-client tests    Lane A
  bench/               load and latency      Lane A
  apps/web/            UI                    Lane B
  tests/e2e/           browser tests         Lane B
  README.md                                  Lane B at M7, Lane A supplies its sections as text
  docs/                                      planner and manager only
```

- A builder edits only its own paths. A change needed elsewhere is written as a request to the manager.
- Lane A starts first. Lane B starts after the M1 gate. From then on both may run in parallel.
- Lockfile: Lane A adds all of Lane B's foreseeable dependencies in M0. Later dependency changes are made one lane at a time through the manager.
- Commits are local and small. No push and no deploy by any builder.

## 3. Contract between back end and front end (v1)

The front end imports only from `packages/client` and `packages/protocol`. It never opens a socket itself.

### 3.1 Routes
- `GET /api/health` returns `{ ok: true, protocol: 1 }`.
- `GET /api/boards/:boardId/ws?v=1` upgrades to WebSocket. `boardId` matches `^[A-Za-z0-9_-]{22,64}$`. The Worker checks the ID and the `Origin` header.
- `/` and `/b/:boardId` serve the single-page app. Only `/api/*` runs the Worker first.

### 3.2 Frames
- **Binary:** `y-protocols` sync messages (step 1, step 2, update). Both sides send step 1 on connect.
- **Text:** JSON with a `t` field. The literal strings `ping` and `pong` use the auto-response so keepalive does not wake the object.

| Direction | Message | Fields |
|-----------|---------|--------|
| C to S | `hello` | `name` (1 to 32 chars), `color` (palette token) |
| C to S | `presence` | `cursor: [x,y] or null`, `draft: {id, kind, color, size, from, points} or null` |
| S to C | `welcome` | `peerId`, `peers[]`, `limits` |
| S to C | `peer-join`, `peer-leave` | peer identity or `peerId` |
| S to C | `presence` | `peerId` plus the client fields |
| S to C | `ack` | `n`: running count of sync step 2 and update frames from this socket that have been processed, with any change stored |
| S to C | `error` | `code`, `message` |

`from` is the index of the first point in this batch. A receiver that joined mid-stroke ignores a draft it cannot complete.

Close codes: `4000` bad message, `4001` unsupported version (accept, then close, so the browser can read it; client asks for a reload), `4002` rate limited (back off), `4003` board full (no automatic retry), `4004` room full (slow retry), `4005` message too large (no automatic retry).

### 3.3 Document schema

Root `Y.Map` named `shapes`: ID to `Y.Map`.

| Key | Type | Notes |
|-----|------|-------|
| `kind` | `stroke`, `rect`, `ellipse`, `arrow` | |
| `pos` | `[x, y]` | One key, so two concurrent moves cannot mix x from one and y from the other |
| `dim` | `[w, h]` | rect and ellipse |
| `points` | flat number array, relative to `pos` | stroke: x, y, pressure triples. arrow: x1, y1, x2, y2. Set once |
| `color` | palette token | Tokens, not hex, so themes can restyle |
| `size` | `s`, `m`, `l` | |
| `z` | number | Highest seen plus 1 on create. Ties break by ID |

Every write is one Yjs transaction. A drag or an erase gesture previews locally and commits once at the end. Readers validate every shape and skip invalid ones without crashing.

### 3.4 Client API (shape, not code)

`openBoard(boardId, identity)` returns an object with: a read view of valid shapes in z order plus change subscription; `addShape`, `updateShape`, `deleteShapes`; `undo`, `redo` (local changes only); `setPresence`; a peer list subscription; `status` of `connecting`, `offline`, `syncing`, `saved`, `readOnly(reason)`; and `destroy`. `openMemoryBoard` implements the same interface with no server, with scriptable fake peers, for UI work and tests.

`saved` means: connected, initial sync done, and every local update acknowledged.

### 3.5 Starting limits (design choices, tune after M4 measurements)
- 32 connections per board.
- Presence at most 10 messages per second, none when alone.
- Server rate limit per socket: 30 messages per second sustained, burst 60.
- Text frame 16 KiB. Binary frame 3 MiB.
- Board size: client blocks new shapes at 1.5 MiB encoded (delete still works); server closes with `4003` past 2 MiB.
- 2,000 points per stroke; the client starts a new stroke beyond that.

Where each limit is enforced (checked at review, 2026-12-22):
- Server and client: connections, message rate, frame sizes, board size (server 2 MiB, client 1.5 MiB).
- Client only: presence at 10 per second (the server applies only the general 30 per second rate) and 2,000 points per stored stroke. The server checks the point limit on drafts, but does not inspect stored shapes. An over-long stroke from a modified client is stored, counts against the board size, and is skipped by every reader.

After M1, contract changes need a written request, manager approval, and a note in this section.

### 3.6 Server rules
- Store an update before relaying and acknowledging it. Confirm in M2 that the Durable Object output gate gives the ordering assumed here.
- Use integer primary keys and no secondary indexes.
- Compact when the log passes a row or byte threshold: write the snapshot in chunks of 1 MiB or less and delete the log, in one transaction.
- Keep per-socket identity in the socket attachment. Never keep drafts there.
- Use `new_sqlite_classes` in the Durable Object migration (required on the free plan).

### 3.7 Review notes: behavior in the code that 3.1 to 3.6 do not spell out
- Drafts for rect, ellipse and arrow carry `[x1, y1, x2, y2]` with `from` 0, and each batch replaces the last.
- A bad board ID is accepted and closed with `4000`; a wrong or missing Origin gets HTTP 403. `ALLOWED_ORIGINS` adds origins for local development.
- A storage failure closes the socket with `1011`. The client retries after `4000`, `4002`, `4004` and `1011` with backoff.
- The client also has `setIdentity`, `reconnect`, `isFull`, `canUndo`, `canRedo` and `whenLoaded`. `offline` can carry `room-full` or `rate-limited`; `readOnly` reasons are `board-full`, `unsupported-version`, `message-too-large` and `bad-board-id`.
- The client sends at most 20 messages per second (burst 30), under the server limit.
- Compaction runs at 200 log rows or 256 KiB. An update over 1 MiB goes straight into the chunked snapshot.
- A board with no connection for 30 days is deleted by alarm.

## 4. Milestones

Each gate requires: listed criteria pass from a clean clone, type check and tests are green, and the reviewer checklist is applied to the diff.

### M0 Scaffold and toolchain proof (Lane A)
- [ ] `npm ci` then `npm test` succeeds with only the package registry reachable and no Cloudflare login. Wrangler metrics are off.
- [ ] `npm run dev` serves a placeholder page and `/api/health` locally.
- [ ] A test in the Workers pool writes to Durable Object SQLite and reads it back after eviction.
- [ ] A headless browser smoke test runs using the preinstalled browser.

### M1 Contract freeze (Lane A). Unblocks Lane B
- [ ] `packages/protocol` has types, constants, codec and shape validator, with tests for valid and invalid input.
- [ ] `openMemoryBoard` implements section 3.4, including fake peers and every status value.
- [ ] Two in-memory boards with a controllable link pass tests for each of the five guarantees in PRD section 4.
- [ ] Manager confirms section 3 matches the code.

### M2 Room server (Lane A)
- [ ] Two real WebSocket clients on one board converge; a client on another board receives nothing.
- [ ] After eviction, a new client receives the full board.
- [ ] Compaction preserves the document exactly, verified by comparing decoded content before and after.
- [ ] Presence and drafts are relayed and leave no rows in storage.
- [ ] `ack` counts both step 2 and update frames, and is never sent before the change is stored.
- [ ] Close codes for bad ID, wrong origin handling, wrong version and bad frame are each tested.

### M3 Client resilience (Lane A)
- [ ] Reconnect uses exponential backoff with jitter and follows the close code rules.
- [ ] Both clients edit while one is disconnected; after reconnect both match and nothing is missing.
- [ ] Edit offline, destroy the client, create it again on the same IndexedDB (a fake one in Node), reconnect: the edits reach the server.
- [ ] Server restart during editing: no acknowledged edit is lost.
- [ ] A randomized test (seeded, seed printed on failure) with several clients, random edits and disconnects ends with identical documents.

### M4 Limits and measurement (Lane A)
- [ ] Each limit in 3.5 has a test that exceeds it and sees the documented result.
- [ ] Idle connected clients send nothing but keepalive; a test shows the room can be evicted with sockets open and resume correctly.
- [ ] `npm run bench` reports, for stated client and room counts: relay latency p50, p95, p99 (send to peer receipt, one clock), messages per second, errors, convergence check, storage rows and bytes.
- [ ] Report records commit, date, CPU, RAM, OS, Node and Wrangler versions, and says "local loopback, not edge latency".
- [ ] No pass or fail threshold on speed. The numbers are recorded as found.

### M5 Drawing UI (Lane B, may start after M1)
- [ ] All version 1 tools work with mouse and touch against `openMemoryBoard`.
- [ ] Undo and redo affect only the local user's actions.
- [ ] Pan and zoom keep drawing coordinates correct (tested at two zoom levels).
- [ ] After M3: switched to the real client, and two browser contexts see each other's shapes, cursors and drafts.

### M6 Polish (Lane B)
- [ ] Every item in PRD section 6 passes; screenshots at 1440 px and 360 px in both themes are saved for the owner.
- [ ] Status indicator shows offline, syncing, saved and read-only correctly in browser tests that cut the network.
- [ ] Share button copies the link and states that anyone with it can edit.
- [ ] A board generated at the size limit is still usable; record the measured frame time and method.

### M7 Release readiness (both lanes, then review)
- [ ] End-to-end tests: two browsers draw, one goes offline, edits, returns, both match.
- [ ] `npm run build` then `wrangler deploy --dry-run` succeeds with no login.
- [ ] Static headers from PRD section 9 are present.
- [ ] README: what it is, run and deploy steps, architecture, tradeoffs, guarantee and its limit, measured numbers with links to the report.
- [ ] No secrets or personal data in the repository.
- [ ] Owner review of screenshots and a local run.

### After owner approval (not a builder task)
Push to the repository the owner names. The owner deploys with their own Cloudflare account, then: checks two devices on different networks, optionally runs a small latency probe (a few clients, short, well inside quota) reported separately as deployed latency, and checks the dashboard to see how WebSocket messages count against the daily limit.

### If time runs short, cut in this order
Stretch items, arrow and ellipse, dark theme, undo across reload. Never cut M2, M3 or M4.

## 5. Reviewer checklist

**Correctness**
- [ ] No code path replaces the server document with a client snapshot.
- [ ] Every mutation goes through a Yjs transaction with the correct origin, so undo stays local.
- [ ] Nothing in memory is required after hibernation without being rebuilt from storage or the attachment.
- [ ] Compaction is atomic, and a failure mid-way loses nothing.
- [ ] No reconnect loop after `4001`, `4003` or `4005`.

**Security and abuse**
- [ ] Peer names and shape fields are validated and never inserted as HTML.
- [ ] Malformed binary and JSON frames close that socket only and do not crash the room.
- [ ] Limits are enforced on the server, not only in the UI.
- [ ] Board IDs come from a cryptographic random source and are not logged.

**Quota**
- [ ] No server timers or intervals that block hibernation.
- [ ] No presence traffic when idle or alone.
- [ ] One stored row per committed gesture, not per pointer event.

**Honesty**
- [ ] Every number in docs or UI traces to a committed script and its output.
- [ ] "Conflict-free" wording matches PRD section 4, and Yjs is credited.
- [ ] Skipped or failing tests are listed, not hidden.

**Scope and lanes**
- [ ] Only the lane's paths changed. No unrequested features. Contract unchanged or change recorded.

## 6. Manager notes

Check each gate by running the commands, not by reading a builder's summary. Start Lane B only after M1 passes. Report to the owner at M1, M4 and M7, listing what failed or was skipped. A builder never pushes, deploys or creates accounts.

## 7. Open questions for the owner

None of these block M0. Each has a default the builders use unless told otherwise.

| # | Question | Default |
|---|----------|---------|
| 1 | Product name? | Working name "whiteboard" |
| 2 | Which GitHub repository to push to, new or existing, public or private? Push access is needed only at the end | New repository, decided at review |
| 3 | Custom domain or subdomain, or the free `workers.dev` address? | `workers.dev` first |
| 4 | How long are boards kept? Deleting idle boards needs an alarm, and an old browser copy can restore a deleted board | Delete after 30 days with no connection |
| 5 | React acceptable? | Yes |
| 6 | Are text objects required for version 1? | No, stretch |
| 7 | Is it acceptable that two people changing the same property of one object keeps only one change? | Yes, documented |
| 8 | Is there a deadline, such as an application date? | None assumed; use the cut order in section 4 |
