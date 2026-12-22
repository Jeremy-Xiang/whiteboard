# Scaling and abuse

All measurements are **local loopback**: the server and every client shared one 2 CPU virtual machine.
They say nothing about internet or Cloudflare edge latency. Runs are from 2026-12-22 with `npm run load`.
Full tables, commit, machine and command: [run 1](../bench/results/load.md), [run 2](../bench/results/load-repeat.md),
[near the edge](../bench/results/load-knee.md), [same steps on main](../bench/results/load-main.md).

## What breaks first

One local server process falling behind as rooms are added, not one full room.

| Step | Result |
|------|--------|
| 1 room, 32 people, up to 4 strokes a second each | p95 stayed under 250 ms in both full runs |
| 8 rooms of 8 | p95 under 250 ms in both full runs |
| 12 rooms of 8 | the edge: 198 ms p95 strokes on this branch, 1,630 ms on main |
| 16 rooms of 8 | p95 of several seconds; some runs also closed sockets and lost deliveries |

Why: every incoming frame is handled and fanned out on one thread. Cursor traffic alone (almost no strokes)
was enough to fall behind at 16 rooms, so storage is not needed to cause it. I did not profile further.
The server used under one core while behind, and I do not know what it was waiting on.
Cloudflare gives each board its own Durable Object, so these many-room results do not predict production.

Runs vary a lot near the edge. Earlier runs while I was writing this (not kept) sometimes failed at
12 rooms, and once at one full room with 4 strokes a second.
Main shows the same collapse, so it is not caused by the new checks.

## What I changed

- **Over-long strokes.** A stored stroke over 2,000 points is deleted by the server, and everyone,
  the author included, gets the delete. Refusing the update instead would leave the author's copy
  different from the server's, and it would be resent on every reconnect. Readers already skipped
  such strokes, so nothing visible disappears. Stored boards are not rewritten on load.
- **Presence.** Cursor and draft frames are relayed at 15 a second per socket, burst 60. Extra ones are
  dropped, not punished: they are never stored, so a drop cannot desync a document.
  A dropped draft batch can hide that live preview until the stroke is committed.
- **A finding from the load test.** A burst of 30 dropped honest cursors when the server read a backlog
  in one clump. The burst now equals the general message burst. Severe overload can still drop some.
- **Whole-board requests.** Each can return the entire board, so a socket gets 4, then one per 10 seconds.
- **Repeated hello.** An unchanged name and color is no longer relayed, because each join makes peers resend drafts.

Already there: frame size caps, 32 connections per board, 30 messages a second, a 2 MiB board cap,
and rejection of malformed frames (now tested).

## Still weak

- No accounts. Anyone with the link can erase everything or fill the board to its cap.
- One person can hold all 32 places, and can create any number of boards.
- A modified client can forge another client's Yjs ID, which can make that person's later edits ignored.
- Near the size cap, the server copies the whole board to test each change that might not fit.
- Presence is limited by count, not bytes, and a slow reader's backlog is not watched.
- Under overload, honest clients can be disconnected, on main too. I did not record close codes; the
  likely cause is the message rate limit seeing a backlog as a burst. The real client reconnects and resends.

## What I would do next

1. Record close codes and server processing time in the load test, then profile the hot path.
2. Batch cursor updates on a short tick, so each person gets one frame per tick, not one per peer move.
   That needs a protocol change the deployed client can live with.
3. If the profile points there, cache socket state instead of reading it back on every broadcast.
4. Run a small test against a deployed copy, within quota, to get real edge latency.

## Interview questions

**Why not reject a bad update?** Later updates from that client build on the rejected one, so they cannot
apply and the copies drift. A delete is a normal CRDT change that every copy converges on.

**Why can presence be dropped but document updates cannot?** The next cursor position replaces the last.
A missing document update is a hole that later updates depend on.

**Why does a repeat of the bad stroke not bring it back?** Yjs remembers which operations it has seen and
that the entry was deleted, so applying it again changes nothing.

**How does one room scale?** It does not split. Fan-out grows with the square of the people in it, which
is why there is a connection cap. More boards means more Durable Objects.

**What would you distrust about your own load test?** One shared machine, a load generator competing for
CPU, short runs, large variation between runs, and all local rooms in one process.
