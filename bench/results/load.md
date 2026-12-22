# Load ramp (local loopback, not edge latency)

The server (`wrangler dev`) and every client ran on one machine and shared its CPU.
All local rooms run in one server process, which is not how Cloudflare runs them.

| | |
|---|---|
| date | 2026-12-22T22:41:38.818Z |
| commit | c2c92299e390c03bfcfb0daae14f01729ff5ce22 |
| uncommittedChanges | false |
| cpu | 2 x Intel(R) Xeon(R) Processor @ 2.10GHz |
| ramGiB | 7.8 |
| os | linux 6.18.44-fc-v4990 |
| node | v22.23.5 |
| command | npm run load -- --seconds 10 |
| loadAverage1mAtStart | 0.19 |

Each client sent 10 cursor moves a second and drew 50-point strokes at the rate shown, for 10 s.
A step is degraded if either p95 passes 250 ms, a delivery is missing, or a socket closes. Each ramp stops at its first degraded step.

## One room, more people

| Rooms x clients | Strokes/s each | Stroke p50 / p95 / p99 ms | Cursor p50 / p95 / p99 ms | Delivered: strokes, cursors | Late join ms | CPU cores: workerd, wrangler, generator | Degraded |
|---|---|---|---|---|---|---|---|
| 1 x 2 | 0.5 | 4.7 / 9.8 / 9.8 | 2.2 / 3.4 / 4.3 | 8/8, 198/198 | 21 | 0.05, 0.01, 0.04 | no |
| 1 x 4 | 0.5 | 4.2 / 11.8 / 11.8 | 2.3 / 3.7 / 6.9 | 48/48, 1185/1185 | 21 | 0.09, 0.02, 0.06 | no |
| 1 x 8 | 0.5 | 3.8 / 6.4 / 6.8 | 2.1 / 3.5 / 4.8 | 224/224, 5537/5537 | 20 | 0.15, 0.01, 0.09 | no |
| 1 x 16 | 0.5 | 4.6 / 7.3 / 8.5 | 2.4 / 5.1 / 11.5 | 960/960, 23715/23715 | 21 | 0.32, 0.01, 0.22 | no |
| 1 x 24 | 0.5 | 4.8 / 9 / 10.7 | 2.9 / 6.5 / 8.8 | 2208/2208, 54625/54625 | 21 | 0.47, 0.01, 0.35 | no |
| 1 x 32 | 0.5 | 6.4 / 12.3 / 19.1 | 3.9 / 9.9 / 16.5 | 3968/3968, 98177/98177 | 26 | 0.65, 0.01, 0.49 | no |

## One full room, more drawing

| Rooms x clients | Strokes/s each | Stroke p50 / p95 / p99 ms | Cursor p50 / p95 / p99 ms | Delivered: strokes, cursors | Late join ms | CPU cores: workerd, wrangler, generator | Degraded |
|---|---|---|---|---|---|---|---|
| 1 x 32 | 1 | 6.4 / 14.6 / 59.9 | 5.1 / 14.7 / 57.4 | 8928/8928, 98177/98177 | 42 | 0.69, 0.01, 0.49 | no |
| 1 x 32 | 2 | 5.5 / 15.5 / 22.3 | 5.4 / 14.9 / 22.1 | 18848/18848, 98115/98115 | 41 | 0.74, 0.01, 0.45 | no |
| 1 x 32 | 4 | 5.8 / 30.3 / 57.7 | 5.9 / 27.8 / 53.3 | 38688/38688, 98084/98084 | 60 | 0.81, 0.01, 0.46 | no |

## More rooms of 8

| Rooms x clients | Strokes/s each | Stroke p50 / p95 / p99 ms | Cursor p50 / p95 / p99 ms | Delivered: strokes, cursors | Late join ms | CPU cores: workerd, wrangler, generator | Degraded |
|---|---|---|---|---|---|---|---|
| 2 x 8 | 0.5 | 4 / 7 / 19.1 | 2 / 4 / 6 | 448/448, 11081/11081 | 21 | 0.28, 0.01, 0.15 | no |
| 4 x 8 | 0.5 | 4.2 / 7.5 / 9.1 | 2.8 / 38.8 / 347 | 896/896, 22155/22155 | 21 | 0.47, 0.01, 0.25 | no |
| 8 x 8 | 0.5 | 9.1 / 27.9 / 39 | 7.9 / 37.4 / 51.8 | 1792/1792, 44289/44289 | 21 | 0.68, 0.02, 0.38 | no |
| 16 x 8 | 0.5 | 3355.5 / 6048.1 / 6556.5 | 2497.7 / 6048.2 / 6544.2 | 3584/3584, 70980/88431 | 43 | 0.75, 0.01, 0.32 | slow strokes, slow cursors, lost cursor deliveries |
