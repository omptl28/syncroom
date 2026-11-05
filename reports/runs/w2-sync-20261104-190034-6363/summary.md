# Week 2: real-time sync latency, convergence and reconnect

**Run ID:** `w2-sync-20261104-190034-6363`  
**Started:** 2026-11-05T00:00:34.616Z  
**Duration:** 402.2s  
**Environment:** Node v24.22.2 · Apple M4 (10 cores, 16 GB) · darwin 27.0.0 arm64

## Headline

- 2-person sync latency (loopback): p50 0.85 ms (95% CI [0.83, 0.88]), p95 1.38 ms (95% CI [1.28, 1.42]); raw-relay baseline p50 0.43 ms
- 2-person sync latency (simulated 25±5 ms network): p50 51.3 ms (95% CI [50.9, 52.2]), p95 58.5 ms
- 50-person room (loopback): p50 1.38 ms, p95 2.81 ms (95% CI [2.76, 2.86])
- Convergence (loopback): CRDT 30/30 trials (95% CI 88.6% to 100.0%), edits kept 100.0%; naive baseline 30/30 (95% CI 88.6% to 100.0%), edits kept 88.2%
- Convergence (wan): CRDT 30/30 trials (95% CI 88.6% to 100.0%), edits kept 100.0%; naive baseline 24/30 (95% CI 62.7% to 90.5%), edits kept 24.2%
- Reconnect (CRDT): edits kept 100.0%, converged 20/20
- Reconnect (naive baseline): edits kept 33.3%, converged 20/20

Every system under test runs as its own process; all clients share one benchmark process on the same machine. All randomness is seeded (base seed 2026) so the workload is identical across systems and re-runs.

## A. Sync latency: one edit → visible on every other client

One writer types 250 single-character edits (after 20 warm-up edits), 20 ms apart; every other client in the room records when each edit arrives. Samples = edits × receivers. **Baseline:** a bare WebSocket relay that forwards bytes without any CRDT work: the floor for any WebSocket design on this machine. "wan" routes every connection through a proxy adding 25 ± 5 ms each way (≈ a server 25 ms away from each user).

| Network | Room size | System | n | p50 ms | p50 95% CI | p95 ms | p95 95% CI | p99 ms | bytes up / edit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| loopback | 2 | SyncRoom (Yjs) | 250 | 0.851 | [0.830, 0.884] | 1.379 | [1.284, 1.419] | 1.969 | 22.3 |
| loopback | 2 | Raw relay (baseline) | 250 | 0.430 | [0.409, 0.454] | 0.623 | [0.574, 0.682] | 0.977 | 4.0 |
| loopback | 5 | SyncRoom (Yjs) | 1000 | 0.919 | [0.899, 0.937] | 1.513 | [1.450, 1.587] | 1.905 | 22.7 |
| loopback | 5 | Raw relay (baseline) | 1000 | 0.395 | [0.382, 0.404] | 0.656 | [0.611, 0.701] | 2.723 | 4.0 |
| loopback | 10 | SyncRoom (Yjs) | 2250 | 0.859 | [0.842, 0.874] | 1.434 | [1.410, 1.472] | 1.804 | 23.3 |
| loopback | 10 | Raw relay (baseline) | 2250 | 0.487 | [0.478, 0.494] | 0.854 | [0.823, 0.879] | 1.130 | 4.0 |
| loopback | 25 | SyncRoom (Yjs) | 6000 | 1.368 | [1.350, 1.385] | 2.486 | [2.438, 2.530] | 3.019 | 25.3 |
| loopback | 25 | Raw relay (baseline) | 6000 | 0.528 | [0.523, 0.533] | 1.064 | [1.038, 1.091] | 1.452 | 4.0 |
| loopback | 50 | SyncRoom (Yjs) | 12250 | 1.381 | [1.366, 1.398] | 2.811 | [2.759, 2.860] | 3.961 | 28.5 |
| loopback | 50 | Raw relay (baseline) | 12250 | 0.680 | [0.674, 0.686] | 1.255 | [1.241, 1.272] | 1.674 | 4.0 |
| wan | 2 | SyncRoom (Yjs) | 250 | 51.310 | [50.916, 52.197] | 58.538 | [57.593, 59.952] | 61.106 | 22.2 |
| wan | 2 | Raw relay (baseline) | 250 | 51.400 | [50.681, 52.045] | 58.494 | [57.812, 59.661] | 60.601 | 4.0 |
| wan | 10 | SyncRoom (Yjs) | 2250 | 50.320 | [50.111, 50.505] | 57.445 | [57.116, 57.663] | 59.334 | 22.8 |
| wan | 10 | Raw relay (baseline) | 2250 | 50.039 | [49.855, 50.318] | 57.506 | [57.204, 57.789] | 59.260 | 4.0 |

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

k clients each make 25 edits at random moments (exponential gaps, mean 60 ms per client), 20% deletes of an existing token, the rest inserts of a unique token at a random token boundary. 10 independent trials per cell, each in a fresh room with its own seed. After the burst we wait up to 2 s for clients to agree, then a brand-new client joins and reads the room. **Converged** = all clients and the new joiner show identical text. **Survival** = share of tokens that should exist (inserted and never deleted) that are actually in the final document. **Baseline:** naive whole-text sync with last-writer-wins, same workload, same network.

| Network | k | System | trials | converged | converged 95% CI (Wilson) | survival mean | survival 95% CI | lost edits | resurrected | duplicated | bytes up / edit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| loopback | 2 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 0 | 0 | 0 | 29 |
| loopback | 5 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 0 | 0 | 0 | 29 |
| loopback | 10 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 0 | 0 | 0 | 30 |
| loopback | 2 | Naive whole-text (baseline) | 10 | 10/10 | [72.2%, 100.0%] | 96.2% | [93.9%, 98.1%] | 11 | 1 | 0 | 115 |
| loopback | 5 | Naive whole-text (baseline) | 10 | 10/10 | [72.2%, 100.0%] | 89.3% | [87.3%, 91.3%] | 79 | 13 | 0 | 241 |
| loopback | 10 | Naive whole-text (baseline) | 10 | 10/10 | [72.2%, 100.0%] | 79.1% | [76.3%, 81.9%] | 314 | 41 | 0 | 435 |
| wan | 2 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 0 | 0 | 0 | 29 |
| wan | 5 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 0 | 0 | 0 | 29 |
| wan | 10 | SyncRoom (Yjs CRDT) | 10 | 10/10 | [72.2%, 100.0%] | 100.0% | [100.0%, 100.0%] | 0 | 0 | 0 | 29 |
| wan | 2 | Naive whole-text (baseline) | 10 | 10/10 | [72.2%, 100.0%] | 46.7% | [42.0%, 52.0%] | 163 | 27 | 0 | 75 |
| wan | 5 | Naive whole-text (baseline) | 10 | 6/10 | [31.3%, 83.2%] | 17.5% | [15.3%, 19.7%] | 682 | 65 | 0 | 82 |
| wan | 10 | Naive whole-text (baseline) | 10 | 8/10 | [49.0%, 94.3%] | 8.5% | [7.2%, 9.8%] | 1538 | 83 | 0 | 87 |

<sub>Table data: [`convergence.csv`](convergence.csv)</sub>

![Share of edits preserved, SyncRoom CRDT vs naive baseline (loopback).](edit_survival_loopback.svg)

*Share of edits preserved, SyncRoom CRDT vs naive baseline (loopback).*

![Share of edits preserved, SyncRoom CRDT vs naive baseline (wan).](edit_survival_wan.svg)

*Share of edits preserved, SyncRoom CRDT vs naive baseline (wan).*

## C. Reconnect: edit offline, rejoin, catch up

3 clients behind the simulated 25±5 ms network. Client A drops offline and types 10 edits; meanwhile B and C type 10 each. A reconnects. **Catch-up** = time from A reconnecting until all three show identical text (includes the reconnect handshake). 20 trials. **Baseline:** naive client that pushes its local text on reconnect so offline work is not dropped.

| System | trials | converged | converged 95% CI | edits kept (mean) | edits kept 95% CI | catch-up p50 ms | catch-up p50 95% CI | catch-up max ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| SyncRoom (Yjs CRDT) | 20 | 20/20 | [83.9%, 100.0%] | 100.0% | [100.0%, 100.0%] | 83.7 | [80.5, 88.8] | 91.7 |
| Naive whole-text (baseline) | 20 | 20/20 | [83.9%, 100.0%] | 33.3% | [33.3%, 33.3%] | 83.3 | [80.2, 86.5] | 92.8 |

<sub>Table data: [`reconnect.csv`](reconnect.csv)</sub>

---
*All intervals are 95% confidence intervals. Generated by `week2.ts`; raw numbers in [results.json](results.json), machine details in [env.json](env.json).*
