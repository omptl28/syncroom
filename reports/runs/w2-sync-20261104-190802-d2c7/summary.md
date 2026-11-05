# Week 2: real-time sync latency, convergence and reconnect

**Run ID:** `w2-sync-20261104-190802-d2c7`  
**Started:** 2026-11-05T00:08:02.868Z  
**Duration:** 402.2s  
**Environment:** Node v24.22.2 · Apple M4 (10 cores, 16 GB) · darwin 27.0.0 arm64

## Headline

- 2-person sync latency (loopback): p50 0.93 ms (95% CI [0.89, 0.97]), p95 1.28 ms (95% CI [1.25, 1.36]); raw-relay baseline p50 0.44 ms
- 2-person sync latency (simulated 25±5 ms network): p50 51.2 ms (95% CI [50.6, 51.9]), p95 58.1 ms
- 50-person room (loopback): p50 1.00 ms, p95 1.92 ms (95% CI [1.91, 1.95])
- Convergence (loopback): CRDT 30/30 trials (95% CI 88.6% to 100.0%), edits kept 2538/2538 (95% CI 99.85% to 100.00%); naive baseline 28/30 (95% CI 78.7% to 98.2%), edits kept 88.6%
- Convergence (wan): CRDT 30/30 trials (95% CI 88.6% to 100.0%), edits kept 2577/2577 (95% CI 99.85% to 100.00%); naive baseline 24/30 (95% CI 62.7% to 90.5%), edits kept 24.0%
- Reconnect (CRDT): edits kept 100.0%, converged 20/20
- Reconnect (naive baseline): edits kept 33.3%, converged 20/20

Every system under test runs as its own process; all clients share one benchmark process on the same machine. All randomness is seeded (base seed 2026) so the workload is identical across systems and re-runs.

## A. Sync latency: one edit → visible on every other client

One writer types 250 single-character edits (after 20 warm-up edits), 20 ms apart; every other client in the room records when each edit arrives. Samples = edits × receivers. **Baseline:** a bare WebSocket relay that forwards bytes without any CRDT work: the floor for any WebSocket design on this machine. "wan" routes every connection through a proxy adding 25 ± 5 ms each way (≈ a server 25 ms away from each user).

| Network | Room size | System | n | p50 ms | p50 95% CI | p95 ms | p95 95% CI | p99 ms | bytes up / edit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| loopback | 2 | SyncRoom (Yjs) | 250 | 0.929 | [0.889, 0.975] | 1.284 | [1.254, 1.358] | 1.547 | 22.3 |
| loopback | 2 | Raw relay (baseline) | 250 | 0.438 | [0.416, 0.460] | 0.664 | [0.642, 0.709] | 1.256 | 4.0 |
| loopback | 5 | SyncRoom (Yjs) | 1000 | 0.778 | [0.756, 0.806] | 1.383 | [1.332, 1.409] | 1.619 | 22.7 |
| loopback | 5 | Raw relay (baseline) | 1000 | 0.458 | [0.448, 0.464] | 0.640 | [0.623, 0.654] | 0.765 | 4.0 |
| loopback | 10 | SyncRoom (Yjs) | 2250 | 1.010 | [0.993, 1.023] | 1.574 | [1.540, 1.589] | 1.802 | 23.3 |
| loopback | 10 | Raw relay (baseline) | 2250 | 0.422 | [0.415, 0.428] | 0.694 | [0.675, 0.719] | 0.875 | 4.0 |
| loopback | 25 | SyncRoom (Yjs) | 6000 | 0.762 | [0.753, 0.770] | 1.751 | [1.703, 1.810] | 2.379 | 25.3 |
| loopback | 25 | Raw relay (baseline) | 6000 | 0.437 | [0.433, 0.442] | 0.744 | [0.731, 0.756] | 1.026 | 4.0 |
| loopback | 50 | SyncRoom (Yjs) | 12250 | 0.995 | [0.985, 1.006] | 1.925 | [1.906, 1.949] | 2.365 | 28.5 |
| loopback | 50 | Raw relay (baseline) | 12250 | 0.539 | [0.534, 0.543] | 0.950 | [0.939, 0.961] | 1.224 | 4.0 |
| wan | 2 | SyncRoom (Yjs) | 250 | 51.203 | [50.649, 51.873] | 58.108 | [57.463, 59.194] | 60.139 | 22.2 |
| wan | 2 | Raw relay (baseline) | 250 | 51.304 | [50.483, 52.122] | 57.852 | [57.201, 59.064] | 60.194 | 4.0 |
| wan | 10 | SyncRoom (Yjs) | 2250 | 49.990 | [49.741, 50.224] | 57.137 | [56.822, 57.282] | 59.051 | 22.8 |
| wan | 10 | Raw relay (baseline) | 2250 | 49.660 | [49.417, 49.956] | 56.937 | [56.408, 57.080] | 58.948 | 4.0 |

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
| loopback | 5 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 750/750 | [99.49%, 100.00%] | 0 | 0 | 0 | 29 |
| loopback | 10 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 1498/1498 | [99.74%, 100.00%] | 0 | 0 | 0 | 30 |
| loopback | 2 | Naive whole-text (baseline) | 10 | 10/10 | [72.2%, 100.0%] | 96.2% | [94.2%, 98.1%] | 279/290 | [93.34%, 97.87%] | 11 | 2 | 0 | 115 |
| loopback | 5 | Naive whole-text (baseline) | 10 | 9/10 | [59.6%, 98.2%] | 89.6% | [87.7%, 91.5%] | 682/759 | [87.50%, 91.81%] | 77 | 20 | 0 | 243 |
| loopback | 10 | Naive whole-text (baseline) | 10 | 9/10 | [59.6%, 98.2%] | 79.9% | [78.3%, 81.7%] | 1214/1519 | [77.83%, 81.86%] | 305 | 60 | 0 | 441 |
| wan | 2 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 295/295 | [98.71%, 100.00%] | 0 | 0 | 0 | 29 |
| wan | 5 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 759/759 | [99.50%, 100.00%] | 0 | 0 | 0 | 29 |
| wan | 10 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 1523/1523 | [99.75%, 100.00%] | 0 | 0 | 0 | 29 |
| wan | 2 | Naive whole-text (baseline) | 10 | 10/10 | [72.2%, 100.0%] | 45.3% | [40.3%, 50.8%] | 138/304 | [39.89%, 51.01%] | 166 | 23 | 0 | 75 |
| wan | 5 | Naive whole-text (baseline) | 10 | 6/10 | [31.3%, 83.2%] | 18.0% | [13.9%, 22.3%] | 152/832 | [15.79%, 21.04%] | 680 | 64 | 0 | 85 |
| wan | 10 | Naive whole-text (baseline) | 10 | 8/10 | [49.0%, 94.3%] | 8.8% | [7.2%, 10.3%] | 148/1670 | [7.59%, 10.32%] | 1522 | 84 | 0 | 87 |

<sub>Table data: [`convergence.csv`](convergence.csv)</sub>

![Share of edits preserved, SyncRoom CRDT vs naive baseline (loopback).](edit_survival_loopback.svg)

*Share of edits preserved, SyncRoom CRDT vs naive baseline (loopback).*

![Share of edits preserved, SyncRoom CRDT vs naive baseline (wan).](edit_survival_wan.svg)

*Share of edits preserved, SyncRoom CRDT vs naive baseline (wan).*

## C. Reconnect: edit offline, rejoin, catch up

3 clients behind the simulated 25±5 ms network. Client A drops offline and types 10 edits; meanwhile B and C type 10 each. A reconnects. **Catch-up** = time from A reconnecting until all three show identical text (includes the reconnect handshake). 20 trials. **Baseline:** naive client that pushes its local text on reconnect so offline work is not dropped.

| System | trials | converged | converged 95% CI | edits kept (mean) | edits kept 95% CI | catch-up p50 ms | catch-up p50 95% CI | catch-up max ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| SyncRoom (Yjs CRDT) | 20 | 20/20 | [83.9%, 100.0%] | 100.0% | [100.0%, 100.0%] | 82.4 | [79.5, 87.0] | 92.0 |
| Naive whole-text (baseline) | 20 | 20/20 | [83.9%, 100.0%] | 33.3% | [33.3%, 33.3%] | 84.1 | [81.3, 86.4] | 93.7 |

<sub>Table data: [`reconnect.csv`](reconnect.csv)</sub>

---
*All intervals are 95% confidence intervals. Generated by `week2.ts`; raw numbers in [results.json](results.json), machine details in [env.json](env.json).*
