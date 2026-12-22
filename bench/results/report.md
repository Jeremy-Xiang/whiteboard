# Bench report (local loopback, not edge latency)

Server (`wrangler dev`) and all clients ran on one machine and shared its CPU. These
figures say nothing about internet or Cloudflare edge latency. There is no pass or fail
threshold on speed.

| | |
|---|---|
| date | 2026-12-22T08:46:40.111Z |
| commit | bb9acfa86a468ae82b369ecce0b545e5a39d06e2 |
| uncommittedChanges | false |
| cpu | 2 x Intel(R) Xeon(R) Processor @ 2.30GHz |
| ramGiB | 7.8 |
| os | linux 6.18.44-fc-v4990 |
| node | v22.23.5 |
| wrangler | 4.124.0 |
| workerd | 1.20260815.1 |
| command | npm run bench -- --seconds 20 |
| loadAverage1mAtStart | 0.74 |

## Workload

Each client moved its cursor every 110 ms and committed one 50-point stroke every
1000 ms, for 20 s per scenario. A fresh server and storage for each scenario.

- Stroke latency: `addShape` on the sender to the shape appearing on a peer. Goes through storage.
- Cursor latency: the sender's socket send to the peer's client applying it. Relayed, not stored.
- One clock: all clients are in one process, so their own event loop delay is included.
- Percentiles are nearest rank over every delivery, in milliseconds.
- The load generator's CPU and event loop delay are listed: where they are high, latency
  includes time spent waiting inside the generator, not only in the server.

## Results

| Rooms x clients | Strokes delivered / expected | Stroke p50 / p95 / p99 (ms) | Cursor p50 / p95 / p99 (ms) | Frames/s sent, received | Generator CPU (cores) / loop delay p99 (ms) | Unexpected closes | Converged |
|---|---|---|---|---|---|---|---|
| 1 x 2 | 38 / 38 | 3.3 / 6.7 / 6.8 | 1.8 / 2.9 / 5.3 | 20, 22 | 0.03 / 10.9 | 0 | yes |
| 1 x 8 | 1064 / 1064 | 3.2 / 6.1 / 10.9 | 1.7 / 3 / 5.6 | 80, 567 | 0.09 / 11 | 0 | yes |
| 1 x 32 | 18848 / 18848 | 8.5 / 32.8 / 218.6 | 7.7 / 33.4 / 225.6 | 319, 9920 | 0.63 / 12.6 | 0 | yes |
| 4 x 8 | 4256 / 4256 | 3.4 / 7.6 / 11.4 | 2 / 6.2 / 10.5 | 319, 2265 | 0.24 / 12 | 0 | yes |
| 8 x 4 | 1824 / 1824 | 2.8 / 6.3 / 10 | 1.6 / 4.8 / 9.6 | 319, 988 | 0.15 / 11.6 | 0 | yes |

## Storage at the end of each scenario

Rows present and bytes, read from the local SQLite files. This is not a count of rows written.

| Rooms x clients | Strokes | Log rows | Snapshot rows | Stored data bytes | SQLite file bytes |
|---|---|---|---|---|---|
| 1 x 2 | 38 | 38 | 0 | 33610 | 284288 |
| 1 x 8 | 152 | 152 | 0 | 134415 | 997048 |
| 1 x 32 | 608 | 8 | 1 | 533702 | 4705832 |
| 4 x 8 | 608 | 608 | 0 | 538477 | 3988192 |
| 8 x 4 | 608 | 608 | 0 | 538016 | 4177744 |
