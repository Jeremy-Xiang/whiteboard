# Load ramp (local loopback, not edge latency)

The server (`wrangler dev`) and every client ran on one machine and shared its CPU.
All local rooms run in one server process, which is not how Cloudflare runs them.

| | |
|---|---|
| date | 2026-12-22T22:57:59.006Z |
| commit | e04c7a77948706404680a9795bd6ef5a163e3574 |
| uncommittedChanges | false |
| cpu | 2 x Intel(R) Xeon(R) Processor @ 2.10GHz |
| ramGiB | 7.8 |
| os | linux 6.18.44-fc-v4990 |
| node | v22.23.5 |
| command | npm run load -- --name load-repeat --out /tmp/wb-results |
| loadAverage1mAtStart | 1.28 |

Each client sent 10 cursor moves a second and drew 50-point strokes at the rate shown, for 10 s.
A step is degraded if either p95 passes 250 ms, a delivery is missing, or a socket closes. Each ramp stops at its first degraded step.

## One room, more people

| Rooms x clients | Strokes/s each | Stroke p50 / p95 / p99 ms | Cursor p50 / p95 / p99 ms | Delivered: strokes, cursors | Late join ms | CPU cores: workerd, wrangler, generator | Degraded |
|---|---|---|---|---|---|---|---|
| 1 x 2 | 0.5 | 5.3 / 11.4 / 11.4 | 2.2 / 3.2 / 4.2 | 8/8, 198/198 | 21 | 0.05, 0.01, 0.03 | no |
| 1 x 4 | 0.5 | 4.3 / 8.8 / 9.9 | 2.2 / 3.6 / 6.4 | 48/48, 1188/1188 | 20 | 0.08, 0.01, 0.06 | no |
| 1 x 8 | 0.5 | 3.9 / 6.3 / 8.5 | 2.1 / 3.2 / 4.6 | 224/224, 5537/5537 | 21 | 0.15, 0.01, 0.09 | no |
| 1 x 16 | 0.5 | 3.9 / 7.4 / 10.7 | 2.3 / 5.2 / 15.5 | 960/960, 23745/23745 | 21 | 0.3, 0.01, 0.21 | no |
| 1 x 24 | 0.5 | 4.9 / 10.9 / 13.8 | 3 / 7 / 10.1 | 2208/2208, 54556/54556 | 40 | 0.49, 0.01, 0.37 | no |
| 1 x 32 | 0.5 | 8.6 / 16.2 / 20.2 | 5.5 / 14.4 / 19.5 | 3968/3968, 98022/98022 | 23 | 0.67, 0.01, 0.5 | no |

## One full room, more drawing

| Rooms x clients | Strokes/s each | Stroke p50 / p95 / p99 ms | Cursor p50 / p95 / p99 ms | Delivered: strokes, cursors | Late join ms | CPU cores: workerd, wrangler, generator | Degraded |
|---|---|---|---|---|---|---|---|
| 1 x 32 | 1 | 6.8 / 15.3 / 21.1 | 5.5 / 15.6 / 22.1 | 8928/8928, 98084/98084 | 41 | 0.7, 0.01, 0.5 | no |
| 1 x 32 | 2 | 5.5 / 15.8 / 30.8 | 5.2 / 16 / 26 | 18848/18848, 98053/98053 | 44 | 0.74, 0.01, 0.46 | no |
| 1 x 32 | 4 | 8.2 / 46.2 / 62.2 | 8.2 / 46.4 / 66.6 | 38688/38688, 98146/98146 | 73 | 0.8, 0.01, 0.47 | no |

## More rooms of 8

| Rooms x clients | Strokes/s each | Stroke p50 / p95 / p99 ms | Cursor p50 / p95 / p99 ms | Delivered: strokes, cursors | Late join ms | CPU cores: workerd, wrangler, generator | Degraded |
|---|---|---|---|---|---|---|---|
| 2 x 8 | 0.5 | 3.6 / 5.8 / 8.2 | 2 / 3.8 / 5.5 | 448/448, 11074/11074 | 21 | 0.25, 0.01, 0.13 | no |
| 4 x 8 | 0.5 | 4.3 / 8 / 10 | 2.4 / 5.3 / 7.3 | 896/896, 22141/22141 | 22 | 0.49, 0.01, 0.26 | no |
| 8 x 8 | 0.5 | 6.1 / 15.6 / 31.4 | 4.4 / 13 / 31 | 1792/1792, 44303/44303 | 21 | 0.69, 0.01, 0.39 | no |
| 16 x 8 | 0.5 | 1556.2 / 4649.3 / 4946.8 | 1462.8 / 4422.5 / 4893.5 | 3584/3584, 88557/88557 | 41 | 0.78, 0.01, 0.36 | slow strokes, slow cursors |
