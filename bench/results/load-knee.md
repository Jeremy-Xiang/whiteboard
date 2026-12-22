# Load ramp (local loopback, not edge latency)

The server (`wrangler dev`) and every client ran on one machine and shared its CPU.
All local rooms run in one server process, which is not how Cloudflare runs them.

| | |
|---|---|
| date | 2026-12-22T23:00:43.333Z |
| commit | e04c7a77948706404680a9795bd6ef5a163e3574 |
| uncommittedChanges | false |
| cpu | 2 x Intel(R) Xeon(R) Processor @ 2.10GHz |
| ramGiB | 7.8 |
| os | linux 6.18.44-fc-v4990 |
| node | v22.23.5 |
| command | npm run load -- --only 16x8x0.5,16x8x0.5,12x8x0.5,16x8x0.02 --name load-knee --out /tmp/wb-results |
| loadAverage1mAtStart | 1.56 |

Each client sent 10 cursor moves a second and drew 50-point strokes at the rate shown, for 10 s.
A step is degraded if either p95 passes 250 ms, a delivery is missing, or a socket closes.

## Chosen steps

| Rooms x clients | Strokes/s each | Stroke p50 / p95 / p99 ms | Cursor p50 / p95 / p99 ms | Delivered: strokes, cursors | Late join ms | CPU cores: workerd, wrangler, generator | Degraded |
|---|---|---|---|---|---|---|---|
| 16 x 8 | 0.5 | 1812.8 / 5529.4 / 5903.6 | 1321.1 / 5269.1 / 5874.4 | 3584/3584, 88536/88536 | 44 | 0.78, 0.01, 0.37 | slow strokes, slow cursors |
| 16 x 8 | 0.5 | 2101.6 / 4834.9 / 5084.3 | 1517.9 / 4801 / 5385.9 | 3584/3584, 88585/88585 | 41 | 0.79, 0.01, 0.35 | slow strokes, slow cursors |
| 12 x 8 | 0.5 | 22.9 / 197.6 / 250.1 | 22.2 / 197.3 / 280.5 | 2688/2688, 66444/66444 | 21 | 0.75, 0.01, 0.38 | no |
| 16 x 8 | 0.02 | null / null / null | 453.8 / 1398.6 / 1622.9 | 0/0, 88550/88550 | 22 | 0.79, 0.01, 0.29 | slow cursors |
