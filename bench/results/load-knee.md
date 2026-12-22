# Load ramp (local loopback, not edge latency)

The server (`wrangler dev`) and every client ran on one machine and shared its CPU.
All local rooms run in one server process, which is not how Cloudflare runs them.

| | |
|---|---|
| date | 2026-12-22T22:44:58.232Z |
| commit | 1ca177c1fb6c7364d2b15cbf0d04f1a11eb4afa0 |
| uncommittedChanges | false |
| cpu | 2 x Intel(R) Xeon(R) Processor @ 2.10GHz |
| ramGiB | 7.8 |
| os | linux 6.18.44-fc-v4990 |
| node | v22.23.5 |
| command | npm run load -- --only 16x8x0.5,16x8x0.5,12x8x0.5,16x8x0.02 --name load-knee |
| loadAverage1mAtStart | 1.17 |

Each client sent 10 cursor moves a second and drew 50-point strokes at the rate shown, for 10 s.
A step is degraded if either p95 passes 250 ms, a delivery is missing, or a socket closes.

## Chosen steps

| Rooms x clients | Strokes/s each | Stroke p50 / p95 / p99 ms | Cursor p50 / p95 / p99 ms | Delivered: strokes, cursors | Late join ms | CPU cores: workerd, wrangler, generator | Degraded |
|---|---|---|---|---|---|---|---|
| 16 x 8 | 0.5 | 1957.8 / 5312.8 / 5705.8 | 1784.1 / 5124.2 / 5700.1 | 3584/3584, 78106/88557 | 21 | 0.74, 0.01, 0.35 | slow strokes, slow cursors, lost cursor deliveries |
| 16 x 8 | 0.5 | 2981.4 / 5710.9 / 5900.8 | 2127.3 / 5646.2 / 6122.6 | 3584/3584, 73395/88452 | 40 | 0.72, 0.01, 0.33 | slow strokes, slow cursors, lost cursor deliveries |
| 12 x 8 | 0.5 | 1041.5 / 1279.9 / 1454.9 | 435.7 / 1674.9 / 1904.6 | 2688/2688, 66416/66416 | 22 | 0.75, 0.01, 0.32 | slow strokes, slow cursors |
| 16 x 8 | 0.02 | null / null / null | 1445.9 / 4772.2 / 5305.1 | 0/0, 80318/88564 | 21 | 0.74, 0.01, 0.29 | slow strokes, slow cursors, lost cursor deliveries |
