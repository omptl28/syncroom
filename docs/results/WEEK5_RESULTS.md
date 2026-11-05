# Week 5 results: persistence, reconnects, multiple instances, a second language

**Status:** ✅ done · **Dates:** 2026-11-05 · **Plan row:** "Persistence (Postgres),
reconnect handling, a second language. Done when: rooms survive restarts; a dropped client rejoins cleanly."

---

## 1. Goal

A room's code is saved durably and is there after a server restart, even after a crash. A
client that drops (or whose server restarts) rejoins and catches up without losing or
duplicating edits. Several server instances can serve the same room. A second language
(JavaScript) runs in the same sandbox.

## 2. Deliverables

| Deliverable | Where | Status |
| --- | --- | --- |
| `RoomStore` interface; `PostgresStore` (rooms + append-only `room_updates`, advisory-locked schema setup and compaction) and `MemoryStore` | `server/src/persistence/RoomStore.ts` | ✅ |
| Write batching (50 ms / 100 updates → one merged row), periodic + eviction + shutdown compaction, retry on write failure | `server/src/persistence/RoomPersistence.ts` | ✅ |
| Async room loading (load from DB, or seed a brand-new room), shared loads, load-after-evict ordering, graceful shutdown that saves every room | `server/src/rooms/RoomManager.ts` | ✅ |
| Messages that arrive while a room is loading are queued and replayed | `server/src/sync/wsServer.ts` | ✅ |
| Multi-instance: Redis pub/sub relay of doc updates, presence and run output; state-vector catch-up for late-loading instances; one run per room across instances (Redis lock); cross-instance Stop | `server/src/scale/RedisBus.ts`, `RoomRunner.ts` | ✅ |
| JavaScript (Node 24) in the sandbox; the room's language stored in the shared document (syncs + persists); language selector; live highlighter swap | `server/src/sandbox/languages.ts`, `client/src/lib/useRoomLanguage.ts`, `CodeEditor.tsx`, `OutputPane.tsx` | ✅ |
| Local Postgres + Redis containers (`npm run services:up`) | `scripts/dev-services.sh` | ✅ |
| Tests + benchmarks | `server/test/{persistence,scale,sandbox}.test.ts`, `e2e/tests/week5.spec.ts`, `bench/src/week5.ts` | ✅ |

## 3. Tasks done

1. Chose the storage model: **Yjs updates, not text**, so restored rooms keep the CRDT structure and clients that were offline still merge cleanly after a restart.
2. Batched writes + compaction; made compaction **merge** with whatever is stored (never overwrite), so it can't drop rows another instance wrote.
3. Made room creation asynchronous and safe: shared in-flight loads, no load during an eviction, early-message queue.
4. Built the Redis bus with a Yjs-style state-vector handshake so instances don't depend on database timing.
5. Added JavaScript; moved "which language" into the shared document so the server's copy is authoritative for Run.
6. Tested restarts, hard kills, reconnects, two instances, compaction; benchmarked each against a baseline.

## 4. Results (95% confidence intervals, each with a baseline)

Postgres 17 + Redis 7 in Docker (Colima) on the same Mac; each server its own process. Run: `w5-persistence-20261105-032525-c354`.

### 4.1 Rooms survive restarts (10 trials each; Wilson CI)

Each trial: type 50 unique tokens, leave (room empty), restart the server, reopen the room.

| Scenario | Survived | 95% CI | reopen → synced p50 |
| --- | --- | --- | --- |
| **Baseline:** in-memory store, graceful restart | 0/10 | [0%, 27.8%] | 3.9 ms |
| **Postgres, graceful restart** | **10/10** | [72.2%, 100%] | 5.9 ms |
| **Postgres, hard kill (SIGKILL)** 300 ms after the last edit | **10/10** | [72.2%, 100%] | 6.4 ms |
| **Open tab reconnects across a restart** (10 edits typed while the server was down + 10 by someone on the restarted server; all 30 present once, identical copies) | **10/10** | [72.2%, 100%] | 60.2 ms (includes the client's reconnect back-off) |

### 4.2 Saving doesn't slow live sync (2 clients, n = 300 each)

| Store | edit p50 ms [95% CI] | edit p95 ms [95% CI] |
| --- | --- | --- |
| **Baseline:** in-memory | 0.91 [0.87, 0.94] | 1.28 [1.22, 1.32] |
| Postgres | 0.85 [0.81, 0.89] | 1.18 [1.15, 1.22] |

Database writes happen off the sync path (batched, asynchronous), so edit latency is unchanged (CIs overlap or favor Postgres; this is noise).

### 4.3 Write batching (1,000 edits typed in fast bursts; deterministic counts)

| Mode | DB rows | bytes written | total DB time |
| --- | --- | --- | --- |
| **Baseline:** one row per update | 1,000 | 19,740 | 536 ms |
| **Batched (default 50 ms / 100 updates)** | **25** | **10,114** | **79 ms** |

40× fewer rows, half the bytes (merged Yjs updates compress structure), 6.8× less database time.

### 4.4 Compaction: cold-loading a long history (8 cold loads each)

| History | DB rows | cold load p50 ms [95% CI] | document after load |
| --- | --- | --- | --- |
| **Baseline:** 2,000 single-edit rows, never compacted | 2,001 | 48.4 [47.4, 49.1] | 2,188 chars |
| **Compacted** | **1** | **6.2** [5.7, 6.6] | 2,188 chars (identical) |

### 4.5 Two server instances (Redis)

| Path | edit p50 ms [95% CI] | edit p95 ms [95% CI] |
| --- | --- | --- |
| **Baseline:** writer and reader on the same instance | 0.71 [0.69, 0.73] | 1.06 [1.02, 1.12] |
| Writer on instance 1, reader on instance 2 | 2.24 [2.14, 2.33] | 3.24 [3.15, 3.41] |

Concurrent editing across instances (4 people, 2 per instance, 25 random edits each, 10 trials):
**10/10 converged** (95% CI [72.2%, 100%]); **625/625 edits kept** ([99.39%, 100%]).
The Redis hop costs ~1.5 ms on loopback, small next to a real network's round trip.

### 4.6 Second language (hello world, n = 25 each, interleaved)

| Language | first output p50 ms [95% CI] | total p50 ms [95% CI] |
| --- | --- | --- |
| **Baseline:** Python 3.12 | 94 [92, 96] | 122 [115, 125] |
| JavaScript (Node 24) | 100 [97, 103] | 129 [125, 132] |

## 5. Checks

| Check | Result |
| --- | --- |
| Week-5 acceptance: "rooms survive restarts" | ✅ integration (`persistence.test.ts`) + 20/20 benchmark trials incl. hard kill |
| Week-5 acceptance: "a dropped client rejoins cleanly" | ✅ integration: open tab across a restart, offline + others' edits, nothing duplicated; 10/10 benchmark trials; week-2 E2E offline/online |
| Batching: 200 quick edits → < 20 rows | ✅ integration |
| Compaction shortens history without changing the document; never drops another instance's rows | ✅ integration (both) |
| Two people opening the same brand-new room at once → one seed | ✅ integration |
| Two instances: edits both ways, late-loading instance catches up via Redis before the DB has the data, presence crosses and is removed, concurrent edits converge, cross-instance run streaming + lock + Stop + snapshot | ✅ integration (`scale.test.ts`, 5 tests) |
| JavaScript runs in the same isolation (uid 65534, no network, timeout); the room's language (not the client's) picks the runtime | ✅ integration |
| Language change syncs to everyone, survives reload, swaps highlighting without recreating the editor | ✅ E2E (3) |
| `npm run verify` | ✅ typecheck · 55 server · 19 client · 8 bench · 34 E2E |

## 6. Problems found and fixed

| # | Problem | How it was found | Fix |
| --- | --- | --- | --- |
| 1 | **Messages lost while a room loads.** With async loading, a client's first frames (its sync step 1, its presence) arrived before the room had attached listeners | Design review when making loads async | The upgrade handler queues frames until the room is ready, then replays them in order |
| 2 | **Compaction could delete another instance's update** (overwrite-with-my-state loses rows this instance hasn't received) | Reasoning about two instances | Compaction merges all stored rows with the current state inside a per-room advisory lock; regression test simulates the race |
| 3 | **A freshly-loaded instance can be behind** (another instance's updates may still be in its 50 ms write batch) | Same | State-vector SYNC_REQUEST/REPLY over Redis; test sets a 5 s write delay to prove catch-up doesn't use the DB |
| 4 | A join during eviction could load the room before its final save | Design review | Loads wait for an in-progress eviction of the same room |
| 5 | Run language must be authoritative | Design review | Stored in the Y.Doc ("meta"); the server uses its own copy, ignores the client's hint when the room has one |
| 6 | Benchmark variable shadowed the `pg` module | Typecheck | Renamed |
| 7 | E2E highlighting test assumed Python doesn't style `const` (it does, as a name) | Test failure | Compare the token's computed color before/after instead |

## 7. Artifacts

| Artifact | Path / ID |
| --- | --- |
| Benchmark | `reports/runs/w5-persistence-20261105-032525-c354/` (`restarts.csv`, `persist_overhead.csv`, `write_batching.csv`, `compaction.csv`, `two_instances.csv`, `two_instances_convergence.csv`, `two_instances_latency.svg`, `languages.csv`, `results.json`) |
| Code | `server/src/persistence/*`, `server/src/scale/RedisBus.ts`, `server/src/rooms/{RoomManager,RoomRunner}.ts`, `server/src/sync/wsServer.ts`, `client/src/lib/useRoomLanguage.ts` |
| Tests | `server/test/persistence.test.ts` (6), `server/test/scale.test.ts` (5), `server/test/sandbox.test.ts` (+2 JS), `e2e/tests/week5.spec.ts` (3) |
| Services | `scripts/dev-services.sh` (Postgres :5433, Redis :6380; local dev credentials only) |
| Explanation | `docs/GUIDE.md` §15 |

## 8. How to reproduce

```bash
colima status || colima start --vm-type vz --cpu 4 --memory 4 --disk 30 --runtime docker
npm run services:up        # Postgres + Redis containers
npm run build
npm run bench:week5        # ≈ 2 min
npm run verify             # DB/Redis/Docker tests skip automatically if a service is down
# Run the app with persistence:  DATABASE_URL=postgres://syncroom:syncroom-dev@127.0.0.1:5433/syncroom npm start
# Two instances: add REDIS_URL=redis://127.0.0.1:6380 and start a second one with another PORT
```

## 9. Open items

1. **Load balancing two instances in front of users** (sticky or not, any works now) and a deployment with managed Postgres/Redis: week 6 / deploy time.
2. Presence of people on an instance that *crashes* lingers on the other instances until the 30 s awareness timeout (no "instance died" signal). A per-instance heartbeat key in Redis could clear them faster.
3. Durability window: a hard kill loses at most the last 50 ms of edits *from the database* (the clients still hold them and re-send on reconnect). `PERSIST_DEBOUNCE_MS=0` trades write volume for a zero window.
4. No document-size cap yet; long-lived rooms rely on compaction (tombstones still grow slowly).
5. Room deletion / retention policy (rooms are kept forever).
