# PRD: Live collaborative whiteboard

Status: draft for owner review. Date: 2026-12-22. Companion document: `PLAN.md`.

## 1. Purpose

A portfolio project for software engineering internship applications. Anyone opens a link and draws with other people in real time, with no signup. The engineering story is the back end (sync, offline, persistence, measurement). The front end has to be good enough that a reviewer wants to try it.

## 2. Users and main flow

- Visitor (often a recruiter or interviewer, short attention span): opens the site, gets a fresh board, draws within seconds, copies the link, opens it in a second window or on a phone, and sees both update live.
- Collaborator: opens a shared link and joins. Gets a random display name and color, both editable.

## 3. Scope

### In version 1
- Boards addressed by an unguessable ID in the URL (at least 128 random bits). Visiting `/` creates one.
- Tools: pen, rectangle, ellipse, arrow, select (move and delete), eraser (deletes whole objects).
- A small fixed palette, three stroke sizes, pan and zoom, local undo and redo.
- Live cursors, names, and in-progress strokes of other people.
- Automatic reconnect, editing while offline, unsynced changes kept across a tab reload.
- Server persistence.
- Connection status that is honest: offline, syncing, saved.
- Light and dark theme. Works with mouse, pen, and touch.
- A reproducible latency and load report.

### Stretch (only after every version 1 criterion passes)
Text objects, PNG export, resize handles, follow mode.

### Out
Accounts, permissions, read-only links, board lists, images and file upload, comments, chat, version history, opening the app itself while offline (no service worker), co-editing the characters of one text box.

## 4. What "conflict-free" means here

The merge algorithm is Yjs (a CRDT library). The project does not claim to have written a CRDT. The guarantee to state and test:

1. Objects added concurrently all survive.
2. Concurrent changes to different properties of one object both survive (one person recolors while another moves).
3. Concurrent changes to the same property of one object converge to the same single value on every client. One of the two is discarded. Example: two people drag the same shape at once.
4. Delete beats a concurrent edit of the deleted object.
5. Offline edits merge by the same rules on reconnect. Nothing is replaced wholesale.

"Never overwrite each other" is true for points 1, 2 and 5, not for point 3. The README must say so plainly.

## 5. Requirements

| ID | Requirement |
|----|-------------|
| R1 | Join by link with no signup |
| R2 | All connected clients on a board converge to identical document state |
| R3 | Edits made while disconnected reach the server after reconnect, including after a tab reload |
| R4 | An edit reported as "saved" survives a server restart or hibernation |
| R5 | Limits on message size, message rate, board size and connections per board, with a clear message to the user |
| R6 | Latency and load figures come from a committed script, with method and machine recorded |
| R7 | Runs and tests locally with only package registry access and no accounts |
| R8 | Deployable to the Cloudflare free plan |
| R9 | Uncluttered interface: the canvas is the page, with one toolbar and a small share and presence area |

## 6. Quality bar for the front end

- First screen is a usable canvas. No landing page, no modal.
- At 360 px wide there is no overlap or horizontal scroll, and every tool is reachable.
- Toolbar controls have accessible names, visible focus, and keyboard shortcuts.
- Text contrast meets WCAG AA in both themes.
- The owner approves screenshots at desktop and phone widths, both themes. This is the "looks good" test and it is a human judgment.

## 7. Metrics policy

No number appears in the README, a resume line, or the UI unless a committed script produced it, with the commit, date, machine and command recorded. Local loopback results are labeled as local. They are not internet or edge latency. Design limits (caps and throttles) are choices, not measurements.

## 8. Cloudflare free plan facts

Read from Cloudflare documentation on 2026-12-22. Re-check before deploy.

| Item | Free plan | Source |
|------|-----------|--------|
| Worker requests | 100,000 per day, resets 00:00 UTC | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| Worker CPU | 10 ms per HTTP request | same |
| Static assets | 20,000 files per version, 25 MiB per file | same |
| Static asset requests | Free and unlimited, except paths that run the Worker first | [Assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) |
| Durable Objects | Available, SQLite-backed only | [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| DO requests | 100,000 per day | same |
| DO duration | 13,000 GB-s per day, billed at 128 MB per active object | same |
| SQLite rows | 5 million read and 100,000 written per day. Deletes and `setAlarm()` count as writes | same |
| SQLite storage | 5 GB total on the pricing page. The limits page also mentions 1 GB in an FAQ. Plan for 1 GB | [DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/) |
| Over a limit | Operations fail with an error | [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| Per object | Soft limit 1,000 requests per second, row or BLOB up to 8 MB, received WebSocket message up to 32 MiB | [DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/) |
| Hibernation | Idle hibernatable objects are not billed for duration. In-memory state is lost. Per-socket attachment up to 16,384 bytes | [DO WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) |

Incoming WebSocket messages are billed to requests at 20:1. The pricing page attaches that footnote to the Paid plan entry only, so whether it applies to the free daily limit is **unconfirmed**.

### What this means (arithmetic from the table, not measurements)

- Cursor traffic is the tightest limit. At 10 messages per second, one person moving continuously sends 36,000 messages per hour. Against 100,000 per day that is under 3 hours if counted 1:1, or about 55 hours at 20:1. So: send presence only when it changed, send nothing when alone on a board, and batch cursor and draft points into one message.
- Writes: one committed action costs about one row written plus one later delete at compaction, so roughly 50,000 actions per day at most.
- Duration: 13,000 GB-s at 0.128 GB is about 28 hours of active object time per day. Idle boards must hibernate.
- Load tests run locally only. Running one against the deployment could exhaust the daily quota.
- On the free plan, abuse causes an outage until the daily reset rather than a bill.

## 9. Privacy and abuse

Anyone with the link can read and edit, and the UI says so near the share button. No accounts, no analytics, no IP logging by the app. Pages send `Referrer-Policy: no-referrer` and `noindex`. Board contents are untrusted input to every client.

## 10. Success criteria

1. All milestone acceptance criteria in `PLAN.md` pass.
2. The deployed URL works on two devices on different networks (checked by the owner).
3. The README explains the architecture, the tradeoffs, the guarantee in section 4, and links the measurement report.

## 11. Open questions

See the last section of `PLAN.md`.
