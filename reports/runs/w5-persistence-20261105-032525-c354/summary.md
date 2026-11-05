# Week 5: persistence, restarts, multiple instances, second language

**Run ID:** `w5-persistence-20261105-032525-c354`  
**Started (UTC):** 2026-11-05T08:25:25.472Z  
**Duration:** 126.1s  
**Environment:** Node v24.22.2 · Apple M4 (10 cores, 16 GB) · darwin 27.0.0 arm64

## Headline

- Saving to Postgres doesn't slow live sync: edit p50 0.85 ms (95% CI [0.81, 0.89]) vs in-memory 0.91 ms ([0.87, 0.94])
- Batching: 25 database rows per 1000 edits vs 1000 one-row-per-update; DB time 79 vs 536 ms
- Rooms survive restarts: 10/10 graceful, 10/10 after a hard kill (in-memory baseline 0/10); open tabs reconnect cleanly 10/10
- Compaction: 2001 → 1 rows; cold load p50 48 → 6 ms
- Two instances: cross-instance edit p50 2.24 ms (95% CI [2.14, 2.33]) vs same-instance 0.71 ms; converged 10/10, edits kept 625/625
- JavaScript run → first output p50 100 ms vs Python 94 ms

Postgres 17 and Redis 7 run in Docker (Colima) on the same Mac; each SyncRoom server is its own process; clients are headless. Default persistence settings: updates batched for 50 ms (or 100 updates) per database row; history compacted every 100 rows and when a room is evicted or the server shuts down.

## A. Does saving to Postgres slow down live sync?

2 clients, 300 single-character edits each way of measurement, 20 ms apart. **Baseline:** the in-memory store (no database).

| Store | n | edit p50 ms | p50 95% CI | edit p95 ms | p95 95% CI |
| --- | --- | --- | --- | --- | --- |
| In-memory (baseline) | 300 | 0.913 | [0.872, 0.943] | 1.275 | [1.219, 1.320] |
| Postgres | 300 | 0.847 | [0.811, 0.887] | 1.180 | [1.151, 1.223] |

<sub>Table data: [`persist_overhead.csv`](persist_overhead.csv)</sub>

## B. Write batching

1000 single-character edits typed in fast bursts (5 edits, then 5 ms). Deterministic counts (no CI). **Baseline:** one database row per Yjs update.

| Mode | updates saved | database rows | rows per 1000 edits | bytes written | total DB time ms | DB ms per row |
| --- | --- | --- | --- | --- | --- | --- |
| One row per update (baseline) | 1000 | 1000 | 1000 | 19740 | 536 | 0.54 |
| Batched (SyncRoom default: 50 ms / 100 updates) | 1000 | 25 | 25 | 10114 | 79 | 3.14 |

<sub>Table data: [`write_batching.csv`](write_batching.csv)</sub>

## C. Restarts and reconnects

Each trial: a client types 50 unique tokens into a fresh room, leaves (room empty), the server restarts, then someone opens the room again. "Survived" = all tokens present exactly once. **Baseline:** the in-memory store. "Crash" = the server process is SIGKILLed (no shutdown hook) 300 ms after the last edit. Reconnect trial: client A keeps the tab open through a graceful restart, types 10 tokens while the server is down, B joins the restarted server and types 10; both must end identical with all 30 tokens once.

| Scenario | survived | 95% CI (Wilson) | reopen → synced p50 ms |
| --- | --- | --- | --- |
| In-memory store, graceful restart (baseline) | 0/10 | [0.0%, 27.8%] | 3.9 |
| Postgres, graceful restart | 10/10 | [72.2%, 100.0%] | 5.9 |
| Postgres, hard kill (SIGKILL) | 10/10 | [72.2%, 100.0%] | 6.4 |
| Open tab reconnects across a restart (offline + others’ edits) | 10/10 | [72.2%, 100.0%] | 60.2 |

<sub>Table data: [`restarts.csv`](restarts.csv)</sub>

## D. Compaction: loading a long history

A room built from 2000 single-character edits, stored one row per edit, never compacted. Cold load = a fresh server process, first person joins → fully synced. 8 cold loads each. **Baseline:** the uncompacted history.

| History | database rows | cold load p50 ms | p50 95% CI | document chars after load |
| --- | --- | --- | --- | --- |
| Uncompacted (baseline) | 2001 | 48.4 | [47.4, 49.1] | 2188 |
| Compacted | 1 | 6.2 | [5.7, 6.6] | 2188 |

<sub>Table data: [`compaction.csv`](compaction.csv)</sub>

## E. Two server instances (Redis pub/sub)

Two SyncRoom processes sharing Postgres + Redis. Latency: writer on instance 1, reader on instance 1 (**baseline**) or instance 2. Convergence: 4 people (2 per instance), 25 random edits each, 10 trials; a late joiner (alternating instances) must see the same document.

| Path | n | edit p50 ms | p50 95% CI | edit p95 ms | p95 95% CI |
| --- | --- | --- | --- | --- | --- |
| Same instance (baseline) | 300 | 0.706 | [0.687, 0.732] | 1.061 | [1.016, 1.117] |
| Across instances via Redis | 300 | 2.239 | [2.143, 2.332] | 3.242 | [3.147, 3.414] |

<sub>Table data: [`two_instances.csv`](two_instances.csv)</sub>

| Metric | value | 95% CI (Wilson) |
| --- | --- | --- |
| Trials converged (all clients + late joiner identical) | 10/10 | [72.2%, 100.0%] |
| Edits kept (pooled) | 625/625 | [99.39%, 100.00%] |

<sub>Table data: [`two_instances_convergence.csv`](two_instances_convergence.csv)</sub>

![Cross-instance edit latency vs same-instance baseline.](two_instances_latency.svg)

*Cross-instance edit latency vs same-instance baseline.*

## F. Second language: JavaScript (Node 24)

Hello world, 25 runs each, interleaved, same sandbox limits and idle gaps. **Baseline:** Python 3.12.

| Language | n | first output p50 ms | p50 95% CI | total p50 ms | total p50 95% CI |
| --- | --- | --- | --- | --- | --- |
| Python 3.12 (baseline) | 25 | 94 | [92, 96] | 122 | [115, 125] |
| JavaScript (Node 24) | 25 | 100 | [97, 103] | 129 | [125, 132] |

<sub>Table data: [`languages.csv`](languages.csv)</sub>

---
*All intervals are 95% confidence intervals. Generated by `week5.ts`; raw numbers in [results.json](results.json), machine details in [env.json](env.json).*
