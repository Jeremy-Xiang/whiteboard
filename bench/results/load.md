# Load ramp (local loopback, not edge latency)

The server (`wrangler dev`) and every client ran on one machine and shared its CPU.
All local rooms run in one server process, which is not how Cloudflare runs them.

| | |
|---|---|
| date | 2026-12-22T22:55:07.626Z |
| commit | e04c7a77948706404680a9795bd6ef5a163e3574 |
| uncommittedChanges | false |
| cpu | 2 x Intel(R) Xeon(R) Processor @ 2.10GHz |
| ramGiB | 7.8 |
| os | linux 6.18.44-fc-v4990 |
| node | v22.23.5 |
| command | npm run load -- --out /tmp/wb-results |
| loadAverage1mAtStart | 1.9 |

Each client sent 10 cursor moves a second and drew 50-point strokes at the rate shown, for 10 s.
A step is degraded if either p95 passes 250 ms, a delivery is missing, or a socket closes. Each ramp stops at its first degraded step.

## One room, more people

| Rooms x clients | Strokes/s each | Stroke p50 / p95 / p99 ms | Cursor p50 / p95 / p99 ms | Delivered: strokes, cursors | Late join ms | CPU cores: workerd, wrangler, generator | Degraded |
|---|---|---|---|---|---|---|---|
| 1 x 2 | 0.5 | 4.8 / 13.4 / 13.4 | 2.3 / 3.5 / 8.7 | 8/8, 198/198 | 20 | 0.05, 0.01, 0.03 | no |
| 1 x 4 | 0.5 | 3.9 / 8.1 / 8.1 | 2.1 / 3.6 / 5.9 | 48/48, 1188/1188 | 20 | 0.08, 0.01, 0.05 | no |
| 1 x 8 | 0.5 | 4 / 10.6 / 19.8 | 2 / 3.5 / 6.3 | 224/224, 5537/5537 | 20 | 0.14, 0.04, 0.09 | no |
| 1 x 16 | 0.5 | 4 / 8 / 9.2 | 2.2 / 4.2 / 8.8 | 960/960, 23730/23730 | 41 | 0.31, 0.01, 0.22 | no |
| 1 x 24 | 0.5 | 5.5 / 11.2 / 25.7 | 3.2 / 7.9 / 13.4 | 2208/2208, 54579/54579 | 25 | 0.51, 0.01, 0.38 | no |
| 1 x 32 | 0.5 | 6.9 / 14.6 / 18.7 | 5.1 / 12.5 / 17 | 3968/3968, 98022/98022 | 41 | 0.67, 0.01, 0.47 | no |

## One full room, more drawing

| Rooms x clients | Strokes/s each | Stroke p50 / p95 / p99 ms | Cursor p50 / p95 / p99 ms | Delivered: strokes, cursors | Late join ms | CPU cores: workerd, wrangler, generator | Degraded |
|---|---|---|---|---|---|---|---|
| 1 x 32 | 1 | 7.6 / 18.8 / 28.2 | 7 / 19.3 / 27.6 | 8928/8928, 98022/98022 | 42 | 0.68, 0.01, 0.49 | no |
| 1 x 32 | 2 | 7 / 36 / 107.7 | 7.4 / 35 / 110.3 | 18848/18848, 97960/97960 | 47 | 0.75, 0.01, 0.48 | no |
| 1 x 32 | 4 | 8.5 / 29.9 / 51 | 8.5 / 29.8 / 50.7 | 38657/38657, 98146/98146 | 80 | 0.82, 0.01, 0.48 | no |

## More rooms of 8

| Rooms x clients | Strokes/s each | Stroke p50 / p95 / p99 ms | Cursor p50 / p95 / p99 ms | Delivered: strokes, cursors | Late join ms | CPU cores: workerd, wrangler, generator | Degraded |
|---|---|---|---|---|---|---|---|
| 2 x 8 | 0.5 | 3.6 / 5.8 / 6.9 | 1.9 / 3.6 / 5.7 | 448/448, 11081/11081 | 22 | 0.27, 0.01, 0.15 | no |
| 4 x 8 | 0.5 | 4.9 / 9.3 / 12.7 | 2.7 / 6.4 / 10.9 | 896/896, 22141/22141 | 23 | 0.51, 0.01, 0.26 | no |
| 8 x 8 | 0.5 | 6.8 / 15.4 / 26.5 | 5.8 / 14.7 / 21.1 | 1792/1792, 44268/44268 | 42 | 0.65, 0.01, 0.4 | no |
| 16 x 8 | 0.5 | 3620.3 / 6537.7 / 7140.4 | 2359.2 / 6493.4 / 7081 | 3514/3584, 87920/88361 | 21 | 0.76, 0.01, 0.33 | slow strokes, slow cursors, lost stroke deliveries, lost cursor deliveries, strokes missing for a late joiner, unexpected closes |
