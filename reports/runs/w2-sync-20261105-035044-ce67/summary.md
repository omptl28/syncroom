# Week 2: real-time sync latency, convergence and reconnect

**Run ID:** `w2-sync-20261105-035044-ce67`  
**Started (UTC):** 2026-11-05T08:50:44.420Z  
**Duration:** 406s  
**Environment:** Node v24.22.2 · Apple M4 (10 cores, 16 GB) · darwin 27.0.0 arm64

## Headline

- 2-person sync latency (loopback): p50 0.89 ms (95% CI [0.87, 0.93]), p95 1.38 ms (95% CI [1.30, 1.42]); raw-relay baseline p50 0.42 ms
- 2-person sync latency (simulated 25±5 ms network): p50 51.9 ms (95% CI [51.2, 52.8]), p95 59.9 ms
- 50-person room (loopback): p50 1.45 ms, p95 2.70 ms (95% CI [2.67, 2.73])
- Convergence (loopback): CRDT 30/30 trials (95% CI 88.6% to 100.0%), edits kept 2539/2539 (95% CI 99.85% to 100.00%); naive baseline 30/30 (95% CI 88.6% to 100.0%), edits kept 85.8%
- Convergence (wan): CRDT 30/30 trials (95% CI 88.6% to 100.0%), edits kept 2583/2583 (95% CI 99.85% to 100.00%); naive baseline 23/30 (95% CI 59.1% to 88.2%), edits kept 23.5%
- Reconnect (CRDT): edits kept 100.0%, converged 20/20
- Reconnect (naive baseline): edits kept 33.3%, converged 20/20

Every system under test runs as its own process; all clients share one benchmark process on the same machine. All randomness is seeded (base seed 2026) so the workload is identical across systems and re-runs.

## A. Sync latency: one edit → visible on every other client

One writer types 250 single-character edits (after 20 warm-up edits), 20 ms apart; every other client in the room records when each edit arrives. Samples = edits × receivers. **Baseline:** a bare WebSocket relay that forwards bytes without any CRDT work: the floor for any WebSocket design on this machine. "wan" routes every connection through a proxy adding 25 ± 5 ms each way (≈ a server 25 ms away from each user).

| Network | Room size | System | n | p50 ms | p50 95% CI | p95 ms | p95 95% CI | p99 ms | bytes up / edit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| loopback | 2 | SyncRoom (Yjs) | 250 | 0.892 | [0.869, 0.932] | 1.383 | [1.300, 1.421] | 1.527 | 20.3 |
| loopback | 2 | Raw relay (baseline) | 250 | 0.416 | [0.409, 0.432] | 0.645 | [0.591, 0.706] | 0.737 | 4.0 |
| loopback | 5 | SyncRoom (Yjs) | 1000 | 0.903 | [0.873, 0.923] | 1.417 | [1.376, 1.470] | 1.660 | 22.7 |
| loopback | 5 | Raw relay (baseline) | 1000 | 0.414 | [0.406, 0.423] | 0.679 | [0.651, 0.704] | 0.791 | 4.0 |
| loopback | 10 | SyncRoom (Yjs) | 2250 | 1.024 | [1.005, 1.035] | 1.707 | [1.665, 1.744] | 2.086 | 23.3 |
| loopback | 10 | Raw relay (baseline) | 2250 | 0.472 | [0.465, 0.478] | 0.842 | [0.815, 0.870] | 1.037 | 4.0 |
| loopback | 25 | SyncRoom (Yjs) | 6000 | 1.186 | [1.174, 1.200] | 2.057 | [2.023, 2.095] | 2.589 | 25.3 |
| loopback | 25 | Raw relay (baseline) | 6000 | 0.519 | [0.514, 0.523] | 0.950 | [0.933, 0.967] | 1.150 | 4.0 |
| loopback | 50 | SyncRoom (Yjs) | 12250 | 1.450 | [1.435, 1.466] | 2.699 | [2.672, 2.732] | 3.251 | 28.5 |
| loopback | 50 | Raw relay (baseline) | 12250 | 0.649 | [0.643, 0.654] | 1.163 | [1.148, 1.178] | 1.399 | 4.0 |
| wan | 2 | SyncRoom (Yjs) | 250 | 51.949 | [51.194, 52.839] | 59.861 | [58.904, 61.102] | 61.869 | 22.2 |
| wan | 2 | Raw relay (baseline) | 250 | 51.961 | [51.170, 52.597] | 59.403 | [58.265, 60.722] | 61.945 | 4.0 |
| wan | 10 | SyncRoom (Yjs) | 2250 | 50.627 | [50.348, 50.859] | 57.624 | [57.328, 57.808] | 59.585 | 22.8 |
| wan | 10 | Raw relay (baseline) | 2250 | 50.215 | [50.002, 50.380] | 57.151 | [56.947, 57.457] | 59.002 | 4.0 |

<sub>Table data: [`sync_latency.csv`](sync_latency.csv)</sub>

![Sync latency p50 vs room size, SyncRoom vs raw relay baseline (loopback).](latency_p50_by_room_size.svg)

*Sync latency p50 vs room size, SyncRoom vs raw relay baseline (loopback).*

![Sync latency p95 vs room size, SyncRoom vs raw relay baseline (loopback).](latency_p95_by_room_size.svg)

*Sync latency p95 vs room size, SyncRoom vs raw relay baseline (loopback).*

![Latency CDF for a 2-person room (loopback). Dots mark p50, p95, p99.](latency_cdf_loopback_size2.svg)

*Latency CDF for a 2-person room (loopback). Dots mark p50, p95, p99.*

![Latency CDF for a 2-person room (wan). Dots mark p50, p95, p99.](latency_cdf_wan_size2.svg)

*Latency CDF for a 2-person room (wan). Dots mark p50, p95, p99.*

## B. Convergence and lost edits under concurrent editing

k clients each make 25 edits at random moments (exponential gaps, mean 60 ms per client), 20% deletes of an existing token, the rest inserts of a unique token at a random token boundary. 10 independent trials per cell, each in a fresh room with its own seed. After the burst we wait up to 2 s for clients to agree, then a brand-new client joins and reads the room. **Converged** = all clients and the new joiner show identical text. **Survival** = share of tokens that should exist (inserted and never deleted) that are actually in the final document. **Baseline:** naive whole-text sync with last-writer-wins, same workload, same network. When every trial keeps 100%, the per-trial bootstrap CI collapses to [100%, 100%]; the **pooled** column (every edit across all trials, Wilson interval) gives the honest lower bound.

| Network | k | System | trials | converged | converged 95% CI (Wilson) | survival mean | survival 95% CI | edits kept (pooled) | pooled 95% CI (Wilson) | lost edits | resurrected | duplicated | bytes up / edit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| loopback | 2 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 290/290 | [98.69%, 100.00%] | 0 | 0 | 0 | 29 |
| loopback | 5 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 751/751 | [99.49%, 100.00%] | 0 | 0 | 0 | 29 |
| loopback | 10 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 1498/1498 | [99.74%, 100.00%] | 0 | 0 | 0 | 30 |
| loopback | 2 | Naive whole-text (baseline) | 10 | 10/10 | [72.2%, 100.0%] | 96.7% | [95.2%, 98.4%] | 282/292 | [93.81%, 98.13%] | 10 | 1 | 0 | 117 |
| loopback | 5 | Naive whole-text (baseline) | 10 | 10/10 | [72.2%, 100.0%] | 86.2% | [83.0%, 88.9%] | 652/756 | [83.60%, 88.52%] | 104 | 14 | 0 | 233 |
| loopback | 10 | Naive whole-text (baseline) | 10 | 10/10 | [72.2%, 100.0%] | 74.5% | [71.4%, 77.7%] | 1139/1525 | [72.45%, 76.81%] | 386 | 62 | 0 | 413 |
| wan | 2 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 294/294 | [98.71%, 100.00%] | 0 | 0 | 0 | 29 |
| wan | 5 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 763/763 | [99.50%, 100.00%] | 0 | 0 | 0 | 29 |
| wan | 10 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 1526/1526 | [99.75%, 100.00%] | 0 | 0 | 0 | 29 |
| wan | 2 | Naive whole-text (baseline) | 10 | 10/10 | [72.2%, 100.0%] | 45.8% | [40.3%, 51.7%] | 139/303 | [40.35%, 51.50%] | 164 | 22 | 0 | 75 |
| wan | 5 | Naive whole-text (baseline) | 10 | 6/10 | [31.3%, 83.2%] | 16.5% | [13.3%, 20.1%] | 137/825 | [14.22%, 19.30%] | 688 | 53 | 0 | 80 |
| wan | 10 | Naive whole-text (baseline) | 10 | 7/10 | [39.7%, 89.2%] | 8.1% | [6.4%, 9.8%] | 140/1693 | [7.05%, 9.68%] | 1553 | 75 | 0 | 85 |

<sub>Table data: [`convergence.csv`](convergence.csv)</sub>

![Share of edits preserved, SyncRoom CRDT vs naive baseline (loopback).](edit_survival_loopback.svg)

*Share of edits preserved, SyncRoom CRDT vs naive baseline (loopback).*

![Share of edits preserved, SyncRoom CRDT vs naive baseline (wan).](edit_survival_wan.svg)

*Share of edits preserved, SyncRoom CRDT vs naive baseline (wan).*

## C. Reconnect: edit offline, rejoin, catch up

3 clients behind the simulated 25±5 ms network. Client A drops offline and types 10 edits; meanwhile B and C type 10 each. A reconnects. **Catch-up** = time from A reconnecting until all three show identical text (includes the reconnect handshake). 20 trials. **Baseline:** naive client that pushes its local text on reconnect so offline work is not dropped.

| System | trials | converged | converged 95% CI | edits kept (mean) | edits kept 95% CI | catch-up p50 ms | catch-up p50 95% CI | catch-up max ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| SyncRoom (Yjs CRDT) | 20 | 20/20 | [83.9%, 100.0%] | 100.0% | [100.0%, 100.0%] | 84.6 | [82.8, 87.9] | 93.9 |
| Naive whole-text (baseline) | 20 | 20/20 | [83.9%, 100.0%] | 33.3% | [33.3%, 33.3%] | 85.4 | [82.8, 87.2] | 94.8 |

<sub>Table data: [`reconnect.csv`](reconnect.csv)</sub>

---
*All intervals are 95% confidence intervals. Generated by `week2.ts`; raw numbers in [results.json](results.json), machine details in [env.json](env.json).*
