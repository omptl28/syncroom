# Week 4 results: code-execution sandbox with streamed output

**Status:** ✅ done · **Dates:** 2026-11-05 · **Plan row:** "Code-execution
sandbox (Docker) with streamed output. Done when: pressing Run executes code in isolation and
streams output to everyone."

---

## 1. Goal

Anyone in a room presses Run. The room's current code executes in a disposable, locked-down
container (never on the server itself), and its output streams live to everyone in the room.

## 2. Deliverables

| Deliverable | Where | Status |
| --- | --- | --- |
| Docker sandbox: no network, memory cap (no swap), CPU cap, pids limit, read-only root + small tmpfs, uid 65534, cap-drop ALL, no-new-privileges, nofile ulimit, wall-clock timeout (`docker kill`), output cap, always removed | `server/src/sandbox/Sandbox.ts` | ✅ |
| Language registry (Python 3.12 now; JavaScript added in week 5) | `server/src/sandbox/languages.ts` | ✅ |
| Run protocol on the room's WebSocket (message type 4, JSON) | `server/src/sync/runProtocol.ts` | ✅ |
| Per-room run coordinator: one run per room, output fan-out with leading-edge batching, Stop, late-joiner snapshot, request spacing | `server/src/rooms/RoomRunner.ts` | ✅ |
| Global concurrency cap (4) + FIFO queue (16); startup sweep of crashed leftovers (only stale ones) | `Sandbox.ts` | ✅ |
| `GET /api/sandbox` (available? languages, limits); `SANDBOX=off` refuses runs (code never runs on the host) | `server/src/http/app.ts`, `config.ts` | ✅ |
| Output pane: Run / Stop, Ctrl/⌘+Enter, stdout/stderr colors, exit reasons in plain words, "who ran it" banner, auto-scroll | `client/src/components/OutputPane.tsx`, `client/src/lib/useRun.ts` | ✅ |
| Docker installed headless (Colima) | `~/.local/bin` | ✅ |
| Tests + benchmarks | `server/test/sandbox.test.ts`, `e2e/tests/week4.spec.ts`, `bench/src/week4.ts`, `e2e/bench/week4.browser.ts` | ✅ |

## 3. Tasks done

1. Installed Docker without a GUI or password: docker CLI + Lima + Colima (checksums verified), VM 4 CPU / 4 GB.
2. Designed the threat model: untrusted code may try to use the network, exhaust memory/CPU/processes/disk/output, write to the system, escalate privileges, or outlive its welcome. One flag or control per threat (see `Sandbox.ts` header).
3. Code goes in over stdin, so nothing is written to the host's disk and nothing is mounted.
4. Output path: docker stdout/stderr → UTF-8-safe decoder → room broadcast (first chunk immediately, then ≤ 1 batch / 15 ms) → every client's output pane. Never stored in the Y.Doc.
5. Wrote isolation tests (Vitest, real Docker) and browser tests; benchmarked against two baselines.

## 4. Results (95% confidence intervals, each with a baseline)

Machine: Apple M4, 10 cores, 16 GB; Docker 29.9.3 in a Colima VM (Apple Virtualization.framework, 4 vCPU / 4 GB).
Sandbox limits in the benchmark: 3 s, 128 MB, 1 CPU, 64 pids, 16 KB output. Runs:
`w4-sandbox-20261105-030929-75d9` (headless), `w4-browser-20261105-030852-f586` (browsers).

### 4.1 Hello world: Run → first output (n = 40 each, interleaved, equal 520 ms idle before each)

| System | first output p50 ms [95% CI] | p95 ms | total p50 ms [95% CI] | total p95 ms |
| --- | --- | --- | --- | --- |
| **Baseline 1:** local process on the host, no isolation | 32 [31, 32] | 33 | 34 [34, 34] | 36 |
| **Baseline 2:** raw `docker run` CLI with identical flags | 93 [91, 95] | 100 | 110 [107, 112] | 117 |
| **SyncRoom:** Run press → client (WebSocket + server + sandbox) | **92** [90, 94] | 97 | **120** [115, 123] | 126 |

- **SyncRoom adds no measurable latency on top of Docker itself** (92 vs 93 ms; CIs overlap). The
  isolation costs ~60 ms over an unisolated process: that's the price of a fresh container per run.
- "Total" is ~10 ms longer than raw Docker because SyncRoom asks Docker whether the run was
  OOM-killed (`docker inspect`) before announcing the result.

### 4.2 In real browsers: click Run → output visible (n = 25)

| Measurement | p50 ms [95% CI] | p95 ms [95% CI] |
| --- | --- | --- |
| **Baseline:** the clicker's own output pane | 90.1 [87.8, 92.1] | 96.1 [93.0, 97.0] |
| **The other person's output pane** | **90.3** [87.9, 92.1] | **96.3** [93.1, 97.3] |

Everyone sees the output at the same moment as the person who clicked.

### 4.3 Streaming: a program printing a line every 100 ms (5 runs × 20 lines)

| Metric | Value |
| --- | --- |
| Gap between lines at the client, p50 [95% CI] (**baseline:** the program's own 100 ms) | 106.5 ms [104.9, 108.1] (p5 100.8, p95 110.4) |
| First line arrives before the run ends by | 2,168 ms (mean) |
| Lines arriving after the exit message | 0 |

Output is live, not buffered until the end. (The ~6 ms over 100 ms is Python's `sleep` + print inside the VM.)

### 4.4 Isolation checks (10 trials each through the normal Run path; Wilson 95% CI)

| Check | Passed | 95% CI |
| --- | --- | --- |
| No network (HTTP to 1.1.1.1 fails) | 10/10 | [72.2%, 100%] |
| No DNS | 10/10 | [72.2%, 100%] |
| Memory cap: 400 MB allocation killed (reported as "memory limit") | 10/10 | [72.2%, 100%] |
| Time limit: infinite loop killed | 10/10 | [72.2%, 100%] |
| Fork bomb contained (< 64 processes) | 10/10 | [72.2%, 100%] |
| Read-only root filesystem, /tmp writable | 10/10 | [72.2%, 100%] |
| Non-root (uid 65534) with zero effective capabilities | 10/10 | [72.2%, 100%] |
| Output cap enforced | 10/10 | [72.2%, 100%] |
| **All properties** | **80/80** | **[95.4%, 100%]** |

### 4.5 Concurrency and fan-out

| Metric | Value |
| --- | --- |
| 8 rooms press Run at once (cap 4), each program sleeps 1 s | **8/8 finished** |
| **Baseline:** one run alone, total | 1,153 ms |
| 8 at once: makespan / per-run min · median · max | 2,324 ms / 1,157 · 1,739 · 2,318 ms (two batches of 4, as designed) |
| Output spread across 10 people in a room, p50 [95% CI] / p95 | 0.11 ms [0.11, 0.13] / 0.14 ms |

## 5. Checks

| Check | Result |
| --- | --- |
| Week-4 acceptance: Run executes in isolation and streams output to everyone | ✅ E2E (two browsers) + integration |
| Ctrl/⌘+Enter runs (and doesn't insert a newline) | ✅ E2E |
| Early lines visible to others before the program ends | ✅ E2E |
| Anyone can Stop; everyone sees "Stopped by a user" | ✅ E2E + integration |
| Exceptions → stderr (red) + exit code | ✅ E2E + integration |
| Infinite loop → "time limit" message | ✅ E2E + integration |
| Late joiner sees the last run's output | ✅ E2E + integration |
| No network, OOM, timeout, fork bomb, read-only root, nobody, output cap | ✅ integration (+ 80/80 benchmark trials) |
| A second Run while one is active is refused ("already running") | ✅ integration |
| Another server starting up does not kill this server's live run | ✅ integration (regression for §6 #1) |
| No containers left behind | ✅ integration |
| `SANDBOX=off` refuses runs; nothing executes | ✅ integration |
| `npm run verify` | ✅ see §8 run (typecheck, 42 server, 19 client, 8 bench, 31 E2E) |

## 6. Problems found and fixed

| # | Problem | How it was found | Fix |
| --- | --- | --- | --- |
| 1 | **Startup sweep killed other live servers' runs.** Each server removed *all* SyncRoom containers at startup, including runs belonging to another live server on the same Docker host (parallel test files; multiple instances in week 5) | A hello-world test run came back as "out of memory" only when the whole suite ran in parallel | Containers carry a `syncroom.started` label; the sweep removes only those older than the time limit + 60 s. Regression test starts a second server mid-run |
| 2 | **External kills were reported as "out of memory"** (both exit with 137) | Same investigation | Verified on Colima that `State.OOMKilled` is true only for real OOM; now the sole OOM signal; an external kill reads "failed: killed from outside the sandbox" |
| 3 | **Unfair latency comparison**: SyncRoom looked 30 ms slower than raw Docker | Timed flag variants (no difference), then the Sandbox class alone (first run 62 ms, later ~90 ms) | The Colima VM starts containers ~30 ms slower after ≥ 300 ms idle than back-to-back. Every system now gets the same 520 ms idle gap; SyncRoom = raw Docker (92 vs 93 ms) |
| 4 | Output batching delayed the first line by up to 15 ms | Same latency investigation | Leading-edge flush: first output after a quiet spell is sent immediately; bursts still batched |
| 5 | Concurrency table subtracted the idle wait from per-run times that never included it (min 645 ms for a 1 s program) | Implausible number | Corrected; rerun |
| 6 | E2E helper waited for the starter text in a room whose code had been replaced | Test failure | Helper accepts the text to wait for |
| 7 | Startup log printed whether a *function* existed instead of Docker availability | Code review | Logs the awaited result + sweep count |

## 7. Artifacts

| Artifact | Path / ID |
| --- | --- |
| Headless sandbox benchmark | `reports/runs/w4-sandbox-20261105-030929-75d9/` (`run_latency.csv`, `run_latency.svg`, `streaming.csv`, `isolation.csv`, `concurrency.csv`, `fanout.csv`, `results.json`) |
| Browser benchmark | `reports/runs/w4-browser-20261105-030852-f586/` (`run_to_output.csv`, `run_to_output_cdf.svg`) |
| Code | `server/src/sandbox/{Sandbox,languages}.ts`, `server/src/rooms/RoomRunner.ts`, `server/src/sync/runProtocol.ts`, `client/src/lib/useRun.ts`, `client/src/components/OutputPane.tsx` |
| Tests | `server/test/sandbox.test.ts` (14), `e2e/tests/week4.spec.ts` (8) |
| Explanation | `docs/GUIDE.md` §14 |

## 8. How to reproduce

```bash
colima status || colima start --vm-type vz --cpu 4 --memory 4 --disk 30 --runtime docker
npm run build
npm run bench:week4        # ≈ 4 min → reports/runs/w4-sandbox-*/ and w4-browser-*/
npm run verify             # includes the Docker-backed tests (skipped automatically without Docker)
```

## 9. Open items

1. **Hosting the sandbox**: Render/Fly containers can't run Docker inside themselves. Options for a live deployment: a small VPS with Docker running the whole app; or the sync server on a PaaS calling a separate run service on a VM (the run path is already isolated behind `Sandbox`). Decide at deploy time (week 6 / user).
2. Cold-start cost: ~60 ms per run is Docker container creation. A warm pool of pre-created containers could cut it, at the cost of complexity and idle resources. Not needed at current numbers.
3. Stronger isolation for hostile, public use: gVisor (`--runtime=runsc`) or Firecracker microVMs, seccomp profile review, per-user rate limits.
4. stdin for programs (`input()`) is not supported: stdin carries the program itself.
