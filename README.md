# SyncRoom

**A real-time collaborative code editor.** Open a room, share the link, and everyone types in the
same file at once (live cursors, no lost edits), presses Run, and sees the output together. Code
runs in a locked-down Docker sandbox; rooms are saved in Postgres; several servers can share a room
through Redis.

React · TypeScript · CodeMirror 6 · Yjs (CRDT) · WebSockets · Node · Docker · Postgres · Redis

![Two people editing and running code together](docs/demo/05-run.png)

▶ **Demo video (77 s, recorded automatically):** [`docs/demo/syncroom-demo.webm`](docs/demo/syncroom-demo.webm)
(opens in Chrome, Firefox or VLC; QuickTime doesn't play WebM).

**Status:** all six planned weeks built, tested and measured ([`docs/results/`](docs/results/README.md)).
Not yet deployed to a public URL; see [`docs/DEPLOY.md`](docs/DEPLOY.md) for how to host it.

## What it does

| | |
| --- | --- |
| **Shared editor** | Every keystroke reaches everyone else in ~1 ms (local); simultaneous typing never loses or overwrites anyone's edit (Yjs CRDT). |
| **Live presence** | Colored cursors + selections with names, who's here, which line each person is on, jump to someone's cursor, away status, rename yourself. |
| **Run code** | Python 3.12 or JavaScript (Node 24) in a throwaway container: no network, memory/CPU/process caps, read-only filesystem, non-root, time limit, output cap. Output streams live to the whole room. |
| **Rooms** | Shareable URLs; rooms persist in Postgres and survive restarts (even a hard kill); offline edits merge back on reconnect. |
| **Scale-out** | Multiple server instances serve the same room via Redis (edits, presence, run output, one run per room). |

## Measured results

All on one Apple M4 laptop (loopback, or a simulated 25 ms network where noted); 95% confidence
intervals and a baseline for every number are in [`docs/results/`](docs/results/README.md).

| What | Result | Baseline |
| --- | --- | --- |
| Keystroke → other person's screen (2 real browsers) | **1.2 ms** p50 · 1.6 ms p95 | local echo 0.9 ms |
| Concurrent edits kept, 25 ms network, 2–10 people | **5,115 / 5,115 (100%)**, 60/60 trials converged | naive "send whole text": 9–45% kept |
| People per room (10% typing) | **300 people: p95 under 50 ms** (38.5 / 46.0 ms in two runs); server at ~26% of one core | 2 people: 1.2 ms p50 |
| Cursor move → other screen | **1.8 ms** p50 | typed character 2.7 ms (same run) |
| Presence traffic (y-websocket echo fixed) | **1** server message per cursor move at 50 people | stock y-websocket: 50 |
| Run → first output | **92 ms** p50 | raw `docker run` 93 ms (no overhead added) |
| Isolation checks (no net/DNS, memory, time, fork bomb, read-only, non-root, output cap) | **80 / 80** passed | — |
| Rooms survive a restart / a hard kill | **10/10 · 10/10** | in-memory store 0/10 |
| Two server instances, concurrent editing | **10/10** converged, 625/625 edits kept | — |

## Quick start

Needs Node 24 (`.nvmrc`). The Run button also needs Docker (the example uses [Colima](https://github.com/abiosoft/colima) on macOS).

```bash
npm run setup            # dependencies + headless Chromium for browser tests
npm run dev              # → http://localhost:5173 (hot reload; in-memory rooms)
```

Everything on (persistence, Run button):

```bash
colima start --vm-type vz --cpu 4 --memory 4 --disk 30 --runtime docker   # Docker engine
npm run services:up      # Postgres :5433 + Redis :6380 (local dev credentials)
npm run build
DATABASE_URL=postgres://syncroom:syncroom-dev@127.0.0.1:5433/syncroom npm start   # → http://localhost:1234
```

## Verify and measure

```bash
npm run verify           # typecheck + 57 server / 19 client / 8 bench tests + build + 37 browser E2E tests
npm run bench:all        # all benchmarks (~35 min) → reports/runs/<runId>/ (tables, CSV, SVG charts, JSON)
npm run demo -w e2e      # re-record the demo video + screenshots → docs/demo/
```

Tests that need Docker, Postgres or Redis skip themselves automatically when those aren't running.

## How it works

```mermaid
flowchart LR
  subgraph Browsers
    A["Ada: CodeMirror ⇄ Y.Doc"]
    B["Bob: CodeMirror ⇄ Y.Doc"]
  end
  subgraph "Node server (one port)"
    WS["WebSocket /ws/:room<br/>sync · presence · run"]
    R["Room: Y.Doc + Awareness + RoomRunner"]
  end
  A <--> WS
  B <--> WS
  WS --> R
  R -- "batched Yjs updates" --> PG[(Postgres)]
  R <-- "pub/sub (multi-instance)" --> RD[(Redis)]
  R -- "docker run --network none …" --> D[["Sandbox container"]]
```

Edits are Yjs CRDT updates: every character has a permanent ID, so concurrent inserts merge
deterministically everywhere and nothing is lost. Cursors ride a separate, throwaway "awareness"
channel. Run output is a third message type on the same socket, never stored in the document.
Full explanation, bottom to top, with every design decision and gotcha: **[`docs/GUIDE.md`](docs/GUIDE.md)**.

## Documentation

| Doc | What's in it |
| --- | --- |
| [`docs/GUIDE.md`](docs/GUIDE.md) | How everything is built, bottom to top, with all the nuances (48 numbered gotchas) |
| [`docs/results/`](docs/results/README.md) | Per-week results: goal, deliverables, tasks, numbers with CIs and baselines, checks, problems fixed, artifacts, reproduction, open items |
| [`docs/DEPLOY.md`](docs/DEPLOY.md) | Deploying (VM with Docker for the full app, or a PaaS without the Run button) |
| [`reports/`](reports/README.md) | Every benchmark run (generated) |

## Layout

`server/` Node backend (rooms, sync, sandbox, persistence, Redis bus) · `client/` React app ·
`bench/` benchmarks, stats, charts · `e2e/` Playwright tests, browser benchmarks, demo recorder ·
`scripts/` dev services · `reports/` generated output · `docs/` documentation.
