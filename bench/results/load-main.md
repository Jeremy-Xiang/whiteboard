# Load ramp (local loopback, not edge latency)

The server (`wrangler dev`) and every client ran on one machine and shared its CPU.
All local rooms run in one server process, which is not how Cloudflare runs them.

| | |
|---|---|
| date | 2026-12-22T23:01:45.100Z |
| commit | cc7b3c8a51d9573f4a0681f1e3b789ed32d757ea |
| uncommittedChanges | true |
| cpu | 2 x Intel(R) Xeon(R) Processor @ 2.10GHz |
| ramGiB | 7.8 |
| os | linux 6.18.44-fc-v4990 |
| node | v22.23.5 |
| command | npm run load -- --only 16x8x0.5,16x8x0.5,12x8x0.5,16x8x0.02 --name load-main --out /tmp/wb-results |
| loadAverage1mAtStart | 1.98 |

Each client sent 10 cursor moves a second and drew 50-point strokes at the rate shown, for 10 s.
A step is degraded if either p95 passes 250 ms, a delivery is missing, or a socket closes.

## Chosen steps

| Rooms x clients | Strokes/s each | Stroke p50 / p95 / p99 ms | Cursor p50 / p95 / p99 ms | Delivered: strokes, cursors | Late join ms | CPU cores: workerd, wrangler, generator | Degraded |
|---|---|---|---|---|---|---|---|
| 16 x 8 | 0.5 | 886.2 / 3080.4 / 3190.7 | 400.1 / 2632.8 / 3102.9 | 3584/3584, 88557/88557 | 22 | 0.8, 0.01, 0.36 | slow strokes, slow cursors |
| 16 x 8 | 0.5 | 3106.7 / 6963.4 / 7570 | 2456.7 / 6792.7 / 7370.5 | 3563/3584, 88102/88515 | 25 | 0.77, 0.01, 0.35 | slow strokes, slow cursors, lost stroke deliveries, lost cursor deliveries, unexpected closes |
| 12 x 8 | 0.5 | 930.6 / 1630.4 / 1869.3 | 555.2 / 1968.4 / 2316.2 | 2688/2688, 66346/66346 | 23 | 0.77, 0.01, 0.34 | slow strokes, slow cursors |
| 16 x 8 | 0.02 | null / null / null | 1878.2 / 5424.8 / 6006.5 | 0/0, 88585/88585 | 21 | 0.8, 0.01, 0.33 | slow cursors |
