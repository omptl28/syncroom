# Week 2 results: real-time sync with Yjs over WebSockets

**Status:** ✅ done · **Dates:** 2026-11-04 · **Plan row:** "Real-time sync with Yjs over
WebSockets. Done when: two browsers in the same room see each other's edits live and converge."

---

## 1. Goal

Everyone in a room edits one shared document. Each keystroke reaches the others within a
fraction of a second, simultaneous edits never clobber each other, and every copy ends up
identical, including after someone drops offline and comes back.

## 2. Deliverables

| Deliverable | Where | Status |
| --- | --- | --- |
| Sync server speaking the y-websocket protocol (sync step1/step2/update + awareness), one Y.Doc per room | `server/src/rooms/Room.ts`, `server/src/sync/` | ✅ |
| Room lifecycle: create on join, idle eviction, caps | `server/src/rooms/RoomManager.ts` | ✅ |
| Hardening: path/ID/Origin validation before upgrade, frame cap, per-room/global caps, backpressure, heartbeat, malformed-frame isolation | `server/src/sync/wsServer.ts`, `Room.ts` | ✅ |
| Server-side, deterministic seeding of starter code | `Room.ts` (`SEED_UPDATE`) | ✅ |
| Client: Y.Doc + WebsocketProvider per room, connection status, peer count | `client/src/lib/useCollab.ts`, `RoomPage.tsx` | ✅ |
| Editor binding (CodeMirror ↔ Y.Text) with per-user undo; remote cursors render | `client/src/components/CodeEditor.tsx` | ✅ |
| Baselines for comparison: raw WebSocket relay, naive whole-text sync, network-delay proxy | `bench/src/baselines/` | ✅ |
| Integration + E2E tests, benchmarks, reports | `server/test/sync.test.ts`, `e2e/tests/week2.spec.ts`, `bench/src/week2.ts`, `e2e/bench/week2.browser.ts` | ✅ |

## 3. Tasks done

1. Implemented the y-websocket wire protocol on the server directly with `y-protocols` (≈200 lines, fully explainable) instead of using a prebuilt server.
2. Broadcast updates to everyone except the author (transaction origin = socket); tracked awareness ownership per socket and removed it on disconnect.
3. Wired the client: `WebsocketProvider` with `disableBc: true`, editor mounted only after first sync, `yCollab` with a `Y.UndoManager` (CodeMirror's own history removed).
4. Built three baselines plus a delay proxy (25 ± 5 ms each way, FIFO) so every system is tested under identical, realistic network conditions.
5. Wrote a seeded concurrent-edit workload with exact auditing (unique tokens → lost / resurrected / duplicated counts).
6. Measured: sync latency vs room size (2–50), simulated-WAN latency, convergence + edit survival vs the naive baseline, reconnect catch-up, and real-browser keystroke-to-screen latency.

## 4. Results (95% confidence intervals, each with a baseline)

Machine: Apple M4, 10 cores, 16 GB, Node 24.22.2, Chromium headless shell 156. Each server in
its own process. Main run: `w2-sync-20261104-190802-d2c7`; browser run:
`w2-browser-20261104-191523-4c21`; replication run: `w2-sync-20261104-190034-6363`.

### 4.1 Keystroke on one screen → visible on another (real browsers, n = 200)

| Measurement | p50 ms | p50 95% CI | p95 ms | p95 95% CI |
| --- | --- | --- | --- | --- |
| **Baseline:** local echo (same keystroke in the typist's own editor) | 0.90 | [0.80, 0.90] | 1.10 | [1.10, 1.20] |
| **Other browser: character in the editor DOM** | **1.20** | [1.20, 1.30] | **1.60** | [1.50, 1.70] |
| Other browser: next animation frame (≈ painted) | 10.85 | [10.60, 11.10] | 12.30 | [12.10, 12.41] |

Sync adds ~0.3 ms over the editor's own local rendering. The "next frame" figure reflects
headless Chromium's frame scheduling (~60 Hz), not sync cost. Both documents were identical at
the end. Values are quantized to 0.1 ms because Chrome coarsens its timers.

### 4.2 Sync latency vs room size (headless clients, loopback)
One writer, single-character edits 20 ms apart, 250 edits × every receiver.

| People in room | SyncRoom p50 ms [95% CI] | SyncRoom p95 ms [95% CI] | **Baseline** raw relay p50 / p95 ms | Yjs bytes up / edit |
| --- | --- | --- | --- | --- |
| 2 | 0.93 [0.89, 0.98] | 1.28 [1.25, 1.36] | 0.44 / 0.66 | 22.3 |
| 5 | 0.78 [0.76, 0.81] | 1.38 [1.33, 1.41] | 0.46 / 0.64 | 22.7 |
| 10 | 1.01 [0.99, 1.02] | 1.57 [1.54, 1.59] | 0.42 / 0.69 | 23.3 |
| 25 | 0.76 [0.75, 0.77] | 1.75 [1.70, 1.81] | 0.44 / 0.74 | 25.3 |
| 50 | 1.00 [0.99, 1.01] | 1.93 [1.91, 1.95] | 0.54 / 0.95 | 28.5 |

- The CRDT path costs ~0.4–0.6 ms over a bare relay at the median. p95 grows gently with room
  size (1.28 → 1.93 ms from 2 to 50 people); no cliff up to 50.
- A keystroke is ~22–29 bytes on the wire (the raw relay's 4-byte payload is the floor).
- **Replication** (`w2-sync-20261104-190034-6363`, same command): 2 people p50 0.85 ms
  [0.83, 0.88], p95 1.38; 50 people p50 1.38 ms, p95 2.81 ms [2.76, 2.86]. The between-run
  difference at 50 people is larger than either run's CI. Within-run bootstrap CIs understate
  run-to-run variation (shared GC/OS scheduling), so treat sub-millisecond differences as noise.

### 4.3 Sync latency over a simulated network (25 ± 5 ms each way)

| People | SyncRoom p50 ms [95% CI] | SyncRoom p95 ms | **Baseline** raw relay p50 [95% CI] / p95 |
| --- | --- | --- | --- |
| 2 | 51.2 [50.6, 51.9] | 58.1 | 51.3 [50.5, 52.1] / 57.9 |
| 10 | 50.0 [49.7, 50.2] | 57.1 | 49.7 [49.4, 50.0] / 56.9 |

With realistic network delay, **SyncRoom is indistinguishable from a bare relay** (CIs overlap):
latency is entirely the network's two ~25 ms hops.

### 4.4 Convergence and lost edits under concurrent editing (the core claim)
k clients, 25 random edits each (20% deletes), 10 seeded trials per cell. "Kept" = edits that
should exist and do, pooled over all trials, with a Wilson 95% CI.

| Network | k | SyncRoom converged | SyncRoom edits kept [95% CI] | **Baseline** naive converged | **Baseline** naive edits kept [95% CI] |
| --- | --- | --- | --- | --- | --- |
| loopback | 2 | 10/10 | 290/290 [98.69%, 100%] | 10/10 | 279/290 = 96.2% [93.3%, 97.9%] |
| loopback | 5 | 10/10 | 750/750 [99.49%, 100%] | 9/10 | 682/759 = 89.9% [87.5%, 91.8%] |
| loopback | 10 | 10/10 | 1498/1498 [99.74%, 100%] | 9/10 | 1214/1519 = 79.9% [77.8%, 81.9%] |
| wan | 2 | 10/10 | 295/295 [98.71%, 100%] | 10/10 | 138/304 = 45.4% [39.9%, 51.0%] |
| wan | 5 | 10/10 | 759/759 [99.50%, 100%] | 6/10 | 152/832 = 18.3% [15.8%, 21.0%] |
| wan | 10 | 10/10 | 1523/1523 [99.75%, 100%] | 8/10 | 148/1670 = 8.9% [7.6%, 10.3%] |

- **SyncRoom: 60/60 trials converged; 5,115 of 5,115 edits kept; 0 resurrected, 0 duplicated.**
  Converged 95% CI per network: 30/30 → [88.6%, 100%].
- **Naive baseline:** loses edits even on loopback, and with a 25 ms network keeps only
  **9–45%** of edits; 8 of 60 trials ended with clients permanently disagreeing; 253 deleted
  edits came back ("resurrected"). Its bytes per edit (75–441) also grow with document size,
  vs a constant ~29 for Yjs.

### 4.5 Reconnect: offline edits + others' edits merge (25 ± 5 ms network, 20 trials)

| System | converged | edits kept | catch-up p50 ms [95% CI] | catch-up max ms |
| --- | --- | --- | --- | --- |
| **SyncRoom** | 20/20 [83.9%, 100%] | **100%** (all 30 per trial) | 82.4 [79.5, 87.0] | 92.0 |
| **Baseline** naive (pushes local copy on reconnect) | 20/20 [83.9%, 100%] | 33.3% (only the offline client's 10) | 84.1 [81.3, 86.4] | 93.7 |

A client that was offline rejoins and is fully caught up in ~82 ms (≈ reconnect handshake +
1.5 round-trips at 50 ms RTT) with nothing lost. The naive client "converges" only by wiping the
other two people's 20 edits.

## 5. Checks

| Check | Result |
| --- | --- |
| Week-2 acceptance: two browsers see each other's edits live and converge | ✅ E2E `edits typed in one browser appear in the other, both ways` |
| Simultaneous typing at the same spot (2 real browsers) → identical docs, all 20 chars kept | ✅ E2E |
| Peer count updates on join/leave | ✅ E2E |
| Offline → type → reconnect: both people's edits on both screens | ✅ E2E + integration test |
| Late joiner and page reload get the current document | ✅ E2E |
| Undo only reverts your own edits, never a collaborator's | ✅ E2E |
| Starter code exactly once when 2 people open a new room together | ✅ integration |
| Starter code exactly once after a room is evicted and re-created under an open tab | ✅ integration (verified to **fail** without the fix) |
| Presence removed for others on disconnect; never written into the doc | ✅ integration |
| Garbage frame closes only that socket (1007); room keeps working | ✅ integration |
| Invalid room id → 400, wrong path → 404, bad Origin → 403, room full → 4429 | ✅ integration |
| Full suite (`npm run verify`) | ✅ typecheck clean; 21 + 7 + 8 unit/integration; 14/14 E2E |
| Benchmark self-checks: every latency run asserts all edits arrived and all copies equal | ✅ (a run fails loudly otherwise) |

## 6. Problems found and fixed

| # | Problem | How it was found | Fix |
| --- | --- | --- | --- |
| 1 | **Duplicated starter code** if a room is evicted (or the server restarts) while a tab is still open: the re-created room's seed and the tab's old seed are different CRDT inserts of the same text, so the merge keeps both | Reasoning through reconnect paths while writing the guide; reproduced by a new integration test (2 copies) | Seed is a pre-built update with a **fixed clientID 0**, identical every time, so Yjs dedupes it. Test now passes; with the old code it fails |
| 2 | Same-browser tabs could sync through `BroadcastChannel`, bypassing the server (and Node's global `BroadcastChannel` could make tests pass falsely) | y-websocket docs/source review | `disableBc: true` everywhere |
| 3 | CodeMirror's undo would revert collaborators' edits | Design review of the binding | Removed `history()`; `Y.UndoManager` via `yCollab`; E2E test |
| 4 | Users could type into an empty placeholder before the room loaded | Design review | Editor mounts only after first sync |
| 5 | When the CRDT kept 100% of edits, the per-trial bootstrap CI collapsed to [100%, 100%], overstating certainty | Reading run `w2-sync-20261104-190034-6363` | Added pooled per-edit Wilson CI (e.g. 1523/1523 → [99.75%, 100%]); rerun as `…190802-d2c7` |
| 6 | `__name is not defined` in Playwright benchmarks | First browser-bench run | tsx/esbuild helper doesn't exist in the page; injected a no-op shim |
| 7 | Keystroke CDF axis sized from a series not on the chart (curves squashed) | Visual check of the SVG | Axis sized from the plotted series; rerun `w2-browser-20261104-191523-4c21` |
| 8 | `MaxListenersExceededWarning` in benchmarks (each headless provider adds an exit hook) | Benchmark log | `process.setMaxListeners(0)` in the bench client module (cosmetic) |

## 7. Artifacts

| Artifact | Path / ID |
| --- | --- |
| Sync benchmark (final) | `reports/runs/w2-sync-20261104-190802-d2c7/`: `summary.md`, `sync_latency.csv`, `convergence.csv`, `reconnect.csv`, charts `latency_p50_by_room_size.svg`, `latency_p95_by_room_size.svg`, `latency_cdf_loopback_size2.svg`, `latency_cdf_wan_size2.svg`, `edit_survival_loopback.svg`, `edit_survival_wan.svg`, `results.json`, `env.json` |
| Browser keystroke benchmark (final) | `reports/runs/w2-browser-20261104-191523-4c21/`: `keystroke_latency.csv`, `keystroke_latency_cdf.svg` |
| Replication / superseded runs | `w2-sync-20261104-190034-6363` (replication; lacks pooled CI column), `w2-browser-20261104-190717-47d6` (axis issue) |
| Code | `server/src/rooms/Room.ts`, `server/src/sync/*`, `client/src/lib/useCollab.ts`, `client/src/components/CodeEditor.tsx`, `bench/src/{week2,workload,clients}.ts`, `bench/src/baselines/*`, `e2e/tests/week2.spec.ts`, `e2e/bench/week2.browser.ts` |
| Explanation | `docs/GUIDE.md` §4 (CRDT + protocol), §5.5 (Room), §8 (benchmark method) |

## 8. How to reproduce

```bash
npm run build
npm run bench:week2                         # ≈ 7 min → reports/runs/w2-sync-*/ and w2-browser-*/
npx tsx bench/src/week2.ts --quick          # (from bench/) ≈ 1 min smoke version, fewer trials
npm test -w server && npm run e2e           # the correctness checks
```
Workloads, jitter and bootstrap resampling are seeded (base seed 2026), so the *workload* is
identical across runs; timings vary with machine load.

## 9. Open items

1. **Real-network numbers**: everything here is loopback or simulated delay. Measure keystroke latency between two real machines against the deployed URL (week 6; needs week-1 deployment).
2. **Larger rooms / many rooms**: 50 people per room is fine; find the knee (100–500 per room, many concurrent rooms) and the first bottleneck (server CPU on fan-out vs client apply). Week 6.
3. Bench clients share one Node process, so at 50 clients client-side processing adds to measured latency. Use worker threads or several processes for the week-6 scale test.
4. No document-size cap beyond the 2 MB frame limit; add a per-room size guard (week 5 with persistence).
5. Presence is relayed and cursors render, but week 3 owns naming, the who's-here list, cursor polish and presence-latency measurement.
