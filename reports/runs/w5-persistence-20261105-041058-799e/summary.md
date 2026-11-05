# Week 5: persistence, restarts, multiple instances, second language

**Run ID:** `w5-persistence-20261105-041058-799e`  
**Started (UTC):** 2026-11-05T09:10:58.928Z  
**Duration:** 127s  
**Environment:** Node v24.22.2 · Apple M4 (10 cores, 16 GB) · darwin 27.0.0 arm64

## Headline

- Saving to Postgres doesn't slow live sync: edit p50 0.88 ms (95% CI [0.85, 0.91]) vs in-memory 0.97 ms ([0.95, 1.00])
- Batching: 25 database rows per 1000 edits vs 1000 one-row-per-update; DB time 79 vs 545 ms
- Rooms survive restarts: 10/10 graceful, 10/10 after a hard kill (in-memory baseline 0/10); open tabs reconnect cleanly 10/10
- Compaction: 2001 → 1 rows; cold load p50 47 → 6 ms
- Two instances: cross-instance edit p50 2.62 ms (95% CI [2.53, 2.69]) vs same-instance 0.82 ms; converged 10/10, edits kept 625/625
- JavaScript run → first output p50 102 ms vs Python 93 ms

Postgres 17 and Redis 7 run in Docker (Colima) on the same Mac; each SyncRoom server is its own process; clients are headless. Default persistence settings: updates batched for 50 ms (or 100 updates) per database row; history compacted every 100 rows and when a room is evicted or the server shuts down.

## A. Does saving to Postgres slow down live sync?

2 clients, 300 single-character edits each way of measurement, 20 ms apart. **Baseline:** the in-memory store (no database).

| Store | n | edit p50 ms | p50 95% CI | edit p95 ms | p95 95% CI |
| --- | --- | --- | --- | --- | --- |
| In-memory (baseline) | 300 | 0.971 | [0.945, 0.998] | 1.439 | [1.375, 1.566] |
| Postgres | 300 | 0.881 | [0.852, 0.906] | 1.268 | [1.218, 1.303] |

<sub>Table data: [`persist_overhead.csv`](persist_overhead.csv)</sub>

## B. Write batching

1000 single-character edits typed in fast bursts (5 edits, then 5 ms). Deterministic counts (no CI). **Baseline:** one database row per Yjs update.

| Mode | updates saved | database rows | rows per 1000 edits | bytes written | total DB time ms | DB ms per row |
| --- | --- | --- | --- | --- | --- | --- |
| One row per update (baseline) | 1000 | 1000 | 1000 | 19740 | 545 | 0.54 |
| Batched (SyncRoom default: 50 ms / 100 updates) | 1000 | 25 | 25 | 10114 | 79 | 3.15 |

<sub>Table data: [`write_batching.csv`](write_batching.csv)</sub>

## C. Restarts and reconnects

Each trial: a client types 50 unique tokens into a fresh room, leaves (room empty), the server restarts, then someone opens the room again. "Survived" = all tokens present exactly once. **Baseline:** the in-memory store. "Crash" = the server process is SIGKILLed (no shutdown hook) 300 ms after the last edit. Reconnect trial: client A keeps the tab open through a graceful restart, types 10 tokens while the server is down, B joins the restarted server and types 10; both must end identical with all 30 tokens once.

| Scenario | survived | 95% CI (Wilson) | reopen → synced p50 ms |
| --- | --- | --- | --- |
| In-memory store, graceful restart (baseline) | 0/10 | [0.0%, 27.8%] | 4.4 |
| Postgres, graceful restart | 10/10 | [72.2%, 100.0%] | 5.6 |
| Postgres, hard kill (SIGKILL) | 10/10 | [72.2%, 100.0%] | 6.0 |
| Open tab reconnects across a restart (offline + others’ edits) | 10/10 | [72.2%, 100.0%] | 61.0 |

<sub>Table data: [`restarts.csv`](restarts.csv)</sub>

## D. Compaction: loading a long history

A room built from 2000 single-character edits, stored one row per edit, never compacted. Cold load = a fresh server process, first person joins → fully synced. 8 cold loads each. **Baseline:** the uncompacted history.

| History | database rows | cold load p50 ms | p50 95% CI | document chars after load |
| --- | --- | --- | --- | --- |
| Uncompacted (baseline) | 2001 | 47.3 | [43.6, 48.0] | 2188 |
| Compacted | 1 | 5.7 | [5.0, 6.1] | 2188 |

<sub>Table data: [`compaction.csv`](compaction.csv)</sub>

## E. Two server instances (Redis pub/sub)

Two SyncRoom processes sharing Postgres + Redis. Latency: writer on instance 1, reader on instance 1 (**baseline**) or instance 2. Convergence: 4 people (2 per instance), 25 random edits each, 10 trials; a late joiner (alternating instances) must see the same document.

| Path | n | edit p50 ms | p50 95% CI | edit p95 ms | p95 95% CI |
| --- | --- | --- | --- | --- | --- |
| Same instance (baseline) | 300 | 0.820 | [0.785, 0.853] | 1.183 | [1.137, 1.223] |
| Across instances via Redis | 300 | 2.619 | [2.528, 2.692] | 3.559 | [3.448, 3.700] |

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
| Python 3.12 (baseline) | 25 | 93 | [90, 96] | 121 | [115, 125] |
| JavaScript (Node 24) | 25 | 102 | [97, 105] | 129 | [127, 134] |

<sub>Table data: [`languages.csv`](languages.csv)</sub>

---
*All intervals are 95% confidence intervals. Generated by `week5.ts`; raw numbers in [results.json](results.json), machine details in [env.json](env.json).*
