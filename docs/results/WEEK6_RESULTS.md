# Week 6 results: polish, scale, final benchmarks, README, demo

**Status:** ✅ done (⚠️ public deployment pending) · **Dates:** 2026-11-05 · **Plan row:** "Polish, benchmarks, README, demo. Done when: latency and
concurrency numbers recorded; 2-minute demo filmed."

---

## 1. Goal

Finish the product (UI polish, robustness), record the plan's remaining metric (**concurrent users
per room**), re-run every benchmark on the final code to catch regressions, and produce the README,
and a demo video.

## 2. Deliverables

| Deliverable | Where | Status |
| --- | --- | --- |
| Scale benchmark: one room, 2→300 people, multi-process clients, end-to-end latency + server/client CPU + delivery/convergence checks | `bench/src/week6.ts`, `bench/src/scaleWorker.ts` | ✅ |
| Final regression run of all benchmarks (weeks 1–6) on the finished code | `npm run bench:all` → `reports/runs/*-20261105-035034…041306` | ✅ |
| Presence-after-reconnect fix (found while recording the demo) | `client/src/lib/awarenessEcho.ts` (`refreshPresenceOnReconnect`) | ✅ |
| UI polish: landing feature list, error boundary, focus outlines, phone layout check | `client/src/components/{Landing,ErrorBoundary}.tsx`, `styles.css` | ✅ |
| Production Docker image built and run for real (non-root, health check, Postgres, restart) | `Dockerfile` | ✅ (closes a week-1 open item) |
| Automated demo video (77 s, two browsers side by side, captions) + 8 screenshots | `docs/demo/`, `e2e/demo/record-demo.ts` | ✅ |
| README with measured results; deploy guide rewritten | `README.md`, `docs/DEPLOY.md` | ✅ |
| Public URL | n/a | ⚠️ pending (`docs/DEPLOY.md` option A or B) |

## 3. Tasks done

1. Built the people-per-room benchmark with clients in 8 child processes; every edit carries its send time.
2. Found that the first version (4 client processes) measured the harness, not the server; added client-process CPU and more processes.
3. Re-ran every week's benchmarks on the final code (≈ 36 min).
4. Built and ran the production image (`docker build`, `docker run`, `docker restart`) against Postgres.
5. Recorded the demo with Playwright; found and fixed the presence-after-reconnect bug from its screenshot; re-recorded.
6. Polished the UI, wrote the README, the deploy guide and the final docs.

## 4. Results (95% confidence intervals, each with a baseline)

### 4.1 People per room (10% typing at 5 chars/s, 15 s per size, 8 client processes)
Run `w6-scale-20261105-034149-a4ee` · replication `w6-scale-20261105-041306-a42f`

| People | typing | latency p50 ms [95% CI] | p95 ms | p99 ms | server CPU | busiest client process | all delivered · identical |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **2 (baseline)** | 1 | 1.22 | 1.78 | 2.02 | 0% | 0% | ✅ · ✅ |
| 10 | 1 | 1.61 | 2.82 | 3.28 | 1% | 1% | ✅ · ✅ |
| 25 | 3 | 2.45 | 4.79 | 5.99 | 2% | 2% | ✅ · ✅ |
| 50 | 5 | 4.22 | 8.44 | 10.44 | 4% | 4% | ✅ · ✅ |
| 100 | 10 | 4.78 | 13.26 | 16.92 | 8% | 12% | ✅ · ✅ |
| 200 | 20 | 3.35 | 11.71 | 18.61 | 13% | 34% | ✅ · ✅ |
| **300** | 30 | **7.71** [7.6, 7.8] | **38.54** | 73.48 | **26%** | 76% | ✅ · ✅ |

- **300 people in one room stay under 50 ms p95** (38.5 ms; 46.0 ms in the replication run), every edit
  reached every client, and all 300 documents were byte-identical.
- The server uses ~26% of one core at 300 people (≈150 edits/s fanned out to 299 people each). Latency
  growth at the top tracks the **client** processes (76% busy) as much as the server, since all 300 clients
  and the server share one laptop. A real deployment spreads clients over 300 machines; the server's own
  limit (one core on fan-out) is roughly 3–4× further out, by extrapolation (not measured).
- p50 isn't monotonic (200 < 100): at this level, scheduling noise on a shared machine dominates;
  the replication run shows the same shape with different values.

### 4.2 Final regression run (all weeks, final code)
Each row: the week's own result vs the final-code run (`*-20261105-035034` … `041306`).

| Metric | Week result | Final code | Verdict |
| --- | --- | --- | --- |
| Room page usable (browser, p50) | 57.6 ms (W1) | 67 ms | slower by design: editor chunk 174 → 212 KB gz (presence, output pane, JavaScript) |
| Server cold start (mean) | 74.5 ms (W1) | 96 ms | +22 ms: Postgres/Redis/sandbox modules load at startup |
| Room join, connect → synced (p50) | 0.98 ms (W1) | 0.93 ms | ✅ same |
| Keystroke → other browser DOM (p50) | 1.2 ms (W2) | 1.4 ms [1.3, 1.4] | within W2's own run-to-run range (1.1–1.4 ms) |
| 2-person sync latency (p50) | 0.93 ms (W2) | 0.89 ms | ✅ same |
| Concurrent edits kept (CRDT, both networks) | 5,115 / 5,115 (W2) | 5,122 / 5,122 | ✅ |
| Naive baseline edits kept, 25 ms network | 24.0% (W2) | 23.5% | ✅ same |
| Cursor move → other browser (p50) | 1.8 ms (W3) | 1.6 ms | ✅ |
| Presence echo (server msgs per move, 50 people) | 1 vs 50 (W3) | 1 vs 50 | ✅ |
| Run → first output (p50) | 92 ms (W4) | 94 ms (raw docker 93) | ✅ same |
| Isolation checks | 80/80 (W4) | 80/80 | ✅ |
| Run click → output in other browser (p50) | 90 ms (W4) | 94 ms | ✅ within noise |
| Rooms survive restart / hard kill | 10/10 · 10/10 (W5) | 10/10 · 10/10 | ✅ |
| Write batching (rows per 1000 edits) | 25 (W5) | 25 | ✅ |
| Two instances: converged / edits kept | 10/10 · 625/625 (W5) | 10/10 · 625/625 | ✅ |
| 300-person p95 | 38.5 ms (W6) | 46.0 ms | run-to-run variance at the edge; both < 50 ms |

**No functional regressions**; the two latency increases are explained by features added after week 1.

### 4.3 Production image (deterministic checks)

| Check | Result |
| --- | --- |
| `docker build` | ✅ 382 MB image (`node:24-bookworm-slim` + production deps + build output) |
| Runs as non-root | ✅ `uid=1000(node)` |
| Health check / page / API | ✅ `/api/health` ok (store: postgres), `/r/<id>` 200 |
| Live sync through the container | ✅ |
| Room survives `docker restart` (Postgres) | ✅ |
| Sandbox inside a plain container | correctly **unavailable** (no Docker inside); runs refused, never executed on the host |

## 5. Checks

| Check | Result |
| --- | --- |
| Week-6 acceptance: "latency and concurrency numbers recorded" | ✅ §4.1, §4.2, every week's results file |
| Week-6 acceptance: "2-minute demo filmed" | ✅ automated 77 s video covering every feature (shorter than 2 min; pacing can be slowed in `record-demo.ts`) |
| Presence returns immediately after a reconnect (both directions) | ✅ integration (stock bug pinned by its own test) + E2E |
| Landing page features; phone width has no horizontal scroll and Run is reachable | ✅ E2E |
| `npm run verify` | ✅ typecheck · 57 server · 19 client · 8 bench · 37 E2E |

## 6. Problems found and fixed

| # | Problem | How it was found | Fix |
| --- | --- | --- | --- |
| 1 | **Presence vanished after a reconnect for up to 15 s.** Awareness ignores states whose clock it has seen; y-websocket deletes peers' states on disconnect but keeps their clocks, so the server's snapshot was ignored | The demo screenshot showed Bob alone in the people list after reconnecting | `refreshPresenceOnReconnect()`: forget removed peers' clocks on disconnect, bump my own clock on connect. Integration test pins the stock bug; E2E verifies the fix |
| 2 | **The scale test measured itself**: 4 client processes saturated at 300 people (p95 60 ms, server only 22% CPU) | CPU accounting | 8 client processes + the busiest client's CPU reported next to the server's |
| 3 | Client-process CPU showed 5,000% for small rooms | Implausible number | Every worker measures over the same full window |
| 4 | Scale-worker token pattern didn't match hyphenated writer IDs | Code review before the first run | Regex fixed |
| 5 | Demo: typed code got double-indented (auto-indent + typed spaces) → IndentationError in the recording | Screenshot review | Newlines inserted as text, other keys typed |
| 6 | Demo: a helper clicked the editor and moved the cursor before typing | Screenshot review | Helper types at the current cursor |
| 7 | Demo: `reload()` inside a cross-origin iframe is blocked | Recording failed | Re-assign the iframe's `src` |
| 8 | Demo was 46 s | Measured the file | Slower pacing + reconnect segment → 77 s |

## 7. Artifacts

| Artifact | Path / ID |
| --- | --- |
| Scale benchmark | `reports/runs/w6-scale-20261105-034149-a4ee/` (`scale.csv`, `scale_p50.svg`, `scale_p95.svg`), replication `w6-scale-20261105-041306-a42f` |
| Final regression runs | `w1-backend-20261105-035034-37a8`, `w1-browser-20261105-035039-fc6c`, `w2-sync-20261105-035044-ce67`, `w2-browser-20261105-035731-ce52`, `w3-presence-20261105-035735-c63e`, `w3-browser-20261105-040514-e8f2`, `w4-sandbox-20261105-040717-b40b`, `w4-browser-20261105-041036-23dc`, `w5-persistence-20261105-041058-799e`, `w6-scale-20261105-041306-a42f` |
| Demo | `docs/demo/syncroom-demo.webm` (77 s), `docs/demo/01-room.png` … `08-reconnect.png` |
| Code | `bench/src/{week6,scaleWorker}.ts`, `e2e/demo/record-demo.ts`, `client/src/lib/awarenessEcho.ts`, `client/src/components/ErrorBoundary.tsx` |
| Tests | `server/test/presence.test.ts` (reconnect: 2), `e2e/tests/week6.spec.ts` (3) |
| Docs | `README.md`, `docs/DEPLOY.md`, `docs/GUIDE.md` §16 |

## 8. How to reproduce

```bash
colima status || colima start --vm-type vz --cpu 4 --memory 4 --disk 30 --runtime docker
npm run services:up && npm run build
npm run bench:week6        # ≈ 4.5 min (people per room)
npm run bench:all          # ≈ 36 min (every benchmark)
npm run demo -w e2e        # re-record docs/demo/
docker build -t syncroom . # production image
```

## 9. Open items

1. **Deploy**: `docs/DEPLOY.md`. Option A (VM + Docker) for everything; option B (Render, `SANDBOX=off`) for a free link without Run.
2. **Real-network numbers** from the deployed URL (two machines, different networks).
3. Rate limiting / auth before public sharing; document-size cap; room retention policy.
4. Stretch goals from the plan: chat, edit-history replay, host lock, snapshot links, tests mode.
5. Demo video is WebM; convert to MP4 (e.g. with ffmpeg) if you need QuickTime/LinkedIn.
