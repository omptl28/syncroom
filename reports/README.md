# Generated reports

Everything under `reports/` is written by code (`bench/` and `e2e/`). Do not edit by hand; re-run the benchmark instead.
Each run lives in `runs/<runId>/` with `summary.md` (tables + charts), `results.json`, CSVs, SVG charts and `env.json`.

## Latest run per benchmark

| Week | Benchmark | Run ID | Date (local) | Headline |
| --- | --- | --- | --- | --- |
| 1 | backend | [`w1-backend-20261105-035034-37a8`](runs/w1-backend-20261105-035034-37a8/summary.md) | 2026-11-05 | POST /api/rooms p50 0.091 ms (95% CI [0.088, 0.094]) vs /api/health baseline 0.090 ms |
| 1 | browser | [`w1-browser-20261105-035039-fc6c`](runs/w1-browser-20261105-035039-fc6c/summary.md) | 2026-11-05 | Room page usable (editor synced) at p50 67 ms (95% CI [67, 69]), p95 71 ms; landing baseline p50 18 ms |
| 2 | browser | [`w2-browser-20261105-035731-ce52`](runs/w2-browser-20261105-035731-ce52/summary.md) | 2026-11-05 | Keystroke → other browser's DOM p50 1.40 ms (95% CI [1.30, 1.40]), p95 1.90 ms (95% CI [1.80, 2.00]); local-echo baseline p50 1.00 ms |
| 2 | sync | [`w2-sync-20261105-035044-ce67`](runs/w2-sync-20261105-035044-ce67/summary.md) | 2026-11-05 | 2-person sync latency (loopback): p50 0.89 ms (95% CI [0.87, 0.93]), p95 1.38 ms (95% CI [1.30, 1.42]); raw-relay baseline p50 0.42 ms |
| 3 | browser | [`w3-browser-20261105-040514-e8f2`](runs/w3-browser-20261105-040514-e8f2/summary.md) | 2026-11-05 | Cursor move → other browser p50 1.60 ms (95% CI [1.60, 1.70]), p95 2.20 ms; typed-character baseline p50 2.60 ms |
| 3 | presence | [`w3-presence-20261105-035735-c63e`](runs/w3-presence-20261105-035735-c63e/summary.md) | 2026-11-05 | Cursor update, 2 people (loopback): p50 0.78 ms (95% CI [0.73, 0.83]), p95 1.16 ms; document-edit baseline p50 0.91 ms |
| 4 | browser | [`w4-browser-20261105-041036-23dc`](runs/w4-browser-20261105-041036-23dc/summary.md) | 2026-11-05 | Run click → output in the OTHER browser p50 94 ms (95% CI [90, 95]), p95 102 ms; clicker's own pane p50 94 ms |
| 4 | sandbox | [`w4-sandbox-20261105-040717-b40b`](runs/w4-sandbox-20261105-040717-b40b/summary.md) | 2026-11-05 | Run → first output p50 94 ms (95% CI [92, 96]), total p50 121 ms; raw docker run baseline 93 ms; unisolated local process 32 ms (total 35 ms) |
| 5 | persistence | [`w5-persistence-20261105-041058-799e`](runs/w5-persistence-20261105-041058-799e/summary.md) | 2026-11-05 | Saving to Postgres doesn't slow live sync: edit p50 0.88 ms (95% CI [0.85, 0.91]) vs in-memory 0.97 ms ([0.95, 1.00]) |
| 6 | scale | [`w6-scale-20261105-041306-a42f`](runs/w6-scale-20261105-041306-a42f/summary.md) | 2026-11-05 | 300 people in one room (30 typing): p50 8.7 ms (95% CI [8.6, 8.8]), p95 46.0 ms; 2-person baseline p50 1.28 ms |

## All runs (newest first)

| Run ID | Title | Started (UTC) | Duration |
| --- | --- | --- | --- |
| [`w6-scale-20261105-041306-a42f`](runs/w6-scale-20261105-041306-a42f/summary.md) | Week 6: people per room (scale) | 2026-11-05T09:13:06.393Z | 266.4s |
| [`w5-persistence-20261105-041058-799e`](runs/w5-persistence-20261105-041058-799e/summary.md) | Week 5: persistence, restarts, multiple instances, second language | 2026-11-05T09:10:58.928Z | 127s |
| [`w4-browser-20261105-041036-23dc`](runs/w4-browser-20261105-041036-23dc/summary.md) | Week 4: Run click → output in another browser | 2026-11-05T09:10:36.682Z | 21.9s |
| [`w4-sandbox-20261105-040717-b40b`](runs/w4-sandbox-20261105-040717-b40b/summary.md) | Week 4: sandboxed code execution | 2026-11-05T09:07:17.453Z | 198.4s |
| [`w3-browser-20261105-040514-e8f2`](runs/w3-browser-20261105-040514-e8f2/summary.md) | Week 3: live cursors in real browsers (latency + traffic) | 2026-11-05T09:05:14.736Z | 122.3s |
| [`w3-presence-20261105-035735-c63e`](runs/w3-presence-20261105-035735-c63e/summary.md) | Week 3: presence (cursor) latency and wire cost | 2026-11-05T08:57:35.591Z | 458.1s |
| [`w2-browser-20261105-035731-ce52`](runs/w2-browser-20261105-035731-ce52/summary.md) | Week 2: keystroke-to-screen latency between two browsers | 2026-11-05T08:57:31.103Z | 4.2s |
| [`w2-sync-20261105-035044-ce67`](runs/w2-sync-20261105-035044-ce67/summary.md) | Week 2: real-time sync latency, convergence and reconnect | 2026-11-05T08:50:44.420Z | 406s |
| [`w1-browser-20261105-035039-fc6c`](runs/w1-browser-20261105-035039-fc6c/summary.md) | Week 1: page-ready times in headless Chromium | 2026-11-05T08:50:39.962Z | 4.2s |
| [`w1-backend-20261105-035034-37a8`](runs/w1-backend-20261105-035034-37a8/summary.md) | Week 1: backend latency, cold start, join time, bundle size | 2026-11-05T08:50:34.006Z | 5.2s |
| [`w6-scale-20261105-034149-a4ee`](runs/w6-scale-20261105-034149-a4ee/summary.md) | Week 6: people per room (scale) | 2026-11-05T08:41:49.410Z | 267s |
| [`w5-persistence-20261105-032525-c354`](runs/w5-persistence-20261105-032525-c354/summary.md) | Week 5: persistence, restarts, multiple instances, second language | 2026-11-05T08:25:25.472Z | 126.1s |
| [`w4-sandbox-20261105-030929-75d9`](runs/w4-sandbox-20261105-030929-75d9/summary.md) | Week 4: sandboxed code execution | 2026-11-05T08:09:29.817Z | 198.6s |
| [`w4-browser-20261105-030852-f586`](runs/w4-browser-20261105-030852-f586/summary.md) | Week 4: Run click → output in another browser | 2026-11-05T08:08:52.328Z | 21.9s |
| [`w3-browser-20261105-025304-567b`](runs/w3-browser-20261105-025304-567b/summary.md) | Week 3: live cursors in real browsers (latency + traffic) | 2026-11-05T07:53:04.697Z | 122.9s |
| [`w3-presence-20261105-024048-36d9`](runs/w3-presence-20261105-024048-36d9/summary.md) | Week 3: presence (cursor) latency and wire cost | 2026-11-05T07:40:48.377Z | 456.2s |
| [`w2-browser-20261104-191523-4c21`](runs/w2-browser-20261104-191523-4c21/summary.md) | Week 2: keystroke-to-screen latency between two browsers | 2026-11-05T00:15:23.958Z | 4.1s |
| [`w1-browser-20261104-191452-84b2`](runs/w1-browser-20261104-191452-84b2/summary.md) | Week 1: page-ready times in headless Chromium | 2026-11-05T00:14:52.915Z | 3.8s |
| [`w2-sync-20261104-190802-d2c7`](runs/w2-sync-20261104-190802-d2c7/summary.md) | Week 2: real-time sync latency, convergence and reconnect | 2026-11-05T00:08:02.868Z | 402.2s |
| [`w1-backend-20261104-190730-cd03`](runs/w1-backend-20261104-190730-cd03/summary.md) | Week 1: backend latency, cold start, join time, bundle size | 2026-11-05T00:07:30.032Z | 4.7s |
| [`w2-browser-20261104-190717-47d6`](runs/w2-browser-20261104-190717-47d6/summary.md) | Week 2: keystroke-to-screen latency between two browsers | 2026-11-05T00:07:17.497Z | 4.2s |
| [`w2-sync-20261104-190034-6363`](runs/w2-sync-20261104-190034-6363/summary.md) | Week 2: real-time sync latency, convergence and reconnect | 2026-11-05T00:00:34.616Z | 402.2s |
| [`w1-browser-20261104-190030-7658`](runs/w1-browser-20261104-190030-7658/summary.md) | Week 1: page-ready times in headless Chromium | 2026-11-05T00:00:30.580Z | 3.7s |
| [`w1-backend-20261104-190023-b53a`](runs/w1-backend-20261104-190023-b53a/summary.md) | Week 1: backend latency, cold start, join time, bundle size | 2026-11-05T00:00:23.837Z | 6.1s |
