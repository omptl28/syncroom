# Week 1 results: React app, embedded editor, room URLs, basic backend

**Status:** ✅ built, tested and measured · ⚠️ live deployment pending
**Dates:** 2026-11-04 · **Plan row:** "React app with an embedded code editor; a room URL; basic
backend. Done when: you can open a room and type in the editor, deployed to a live URL."

---

## 1. Goal

A person can open SyncRoom in a browser, create (or join) a room that has its own shareable URL,
and type code into a real code editor, served by a Node backend in a deployable form.

## 2. Deliverables

| Deliverable | Where | Status |
| --- | --- | --- |
| React + TypeScript app (Vite) with landing page, room page, not-found page | `client/src/` | ✅ |
| Embedded code editor (CodeMirror 6, Python highlighting, One Dark theme) | `client/src/components/CodeEditor.tsx` | ✅ |
| Shareable room URLs `/r/<id>`, create + join (accepts pasted links), copy-link button | `client/src/lib/routes.ts`, `components/Landing.tsx`, `RoomPage.tsx` | ✅ |
| Node backend: REST (`/api/health`, `/api/rooms`, `/api/rooms/:id`, `/api/metrics`), static hosting, SPA fallback, one port | `server/src/` | ✅ |
| Production build + start (`npm run build && npm start`) | root `package.json` | ✅ |
| Deployment configs: multi-stage `Dockerfile`, `render.yaml`, `fly.toml`, deploy guide | repo root, `docs/DEPLOY.md` | ✅ written · ⚠️ not deployed, image not built (no Docker here) |
| Tests (unit, integration, browser E2E) | `server/test`, `client/src/lib/lib.test.ts`, `e2e/tests/week1.spec.ts` | ✅ |
| Benchmarks + generated reports | `bench/src/week1.ts`, `e2e/bench/week1.browser.ts`, `reports/` | ✅ |
| Live public URL | n/a | ⚠️ **open**: requires your Render/Fly account + a GitHub repo |

## 3. Tasks done

1. Installed Node 24.22.2 LTS (official tarball, SHA-256 verified) to `~/.local/node`. The machine had no Node.
2. Set up an npm-workspaces monorepo (`server`, `client`, `bench`, `e2e`) with strict shared TypeScript config (TS 7).
3. Built the server: config, JSON logger, metrics, room-ID generation/validation, Express app, single-port HTTP server, graceful shutdown.
4. Built the client: three-route app without a router library, landing/join flow, room page with status bar, CodeMirror editor.
5. Code-split the editor into its own chunk loaded on demand, then replaced `React.lazy`/Suspense after measuring a 300 ms penalty (see §6). Landing page prefetches the chunk when the browser is idle.
6. Wrote the Dockerfile (non-root, healthcheck), Render blueprint, Fly config, `.env.example`, `docs/DEPLOY.md`.
7. Wrote tests and benchmarks; built the report pipeline (run IDs, CSV/JSON/SVG output, auto index).

## 4. Results (95% confidence intervals, each with a baseline)

All measured on the production build, loopback (client and server on one machine: Apple M4,
10 cores, 16 GB, Node 24.22.2). Loopback isolates *our* code's cost; real network distance
adds on top (open item §9).

### 4.1 Time until the page is usable (headless Chromium, cold cache, n = 20 each)
Run `w1-browser-20261104-191452-84b2`

| Milestone (from navigation start) | p50 ms | p50 95% CI | p95 ms | p95 95% CI |
| --- | --- | --- | --- | --- |
| Landing: first contentful paint | 32.0 | [32.0, 32.0] | 32.2 | [32.0, 36.0] |
| **Baseline:** landing "Create a room" button ready | 17.0 | [16.8, 17.2] | 17.9 | [17.2, 18.5] |
| **Room: editor synced with server and rendered** | **57.6** | [57.4, 58.7] | **60.2** | [58.8, 60.3] |

The room page costs ~41 ms more than the landing page. That covers downloading and running the
editor chunk, opening the WebSocket, syncing the document, and rendering CodeMirror.
(FCP is later than "button ready" because the paint event follows DOM insertion by about a frame.)

### 4.2 Backend REST latency (n = 500 per endpoint, interleaved round-robin, 30 warm-up rounds)
Run `w1-backend-20261104-190730-cd03`

| Endpoint | p50 ms | p50 95% CI | p95 ms | p95 95% CI |
| --- | --- | --- | --- | --- |
| **Baseline:** `GET /api/health` | 0.084 | [0.082, 0.086] | 0.179 | [0.160, 0.229] |
| `POST /api/rooms` | 0.084 | [0.082, 0.086] | 0.176 | [0.155, 0.192] |
| `GET /api/rooms/:id` | 0.080 | [0.077, 0.082] | 0.155 | [0.143, 0.185] |
| `GET /r/:id` (SPA HTML) | 0.154 | [0.149, 0.158] | 0.313 | [0.267, 0.356] |
| `GET` landing JS bundle (220 KB) | 0.207 | [0.202, 0.212] | 0.469 | [0.362, 0.513] |

Creating a room costs the same as the cheapest possible route (CIs overlap fully). Backend logic
is not a factor at this scale.

### 4.3 Server cold start: spawn → first HTTP 200 (n = 15 each, alternating)
Run `w1-backend-20261104-190730-cd03`

| Server | mean ms | 95% CI |
| --- | --- | --- |
| SyncRoom (Express + ws + Yjs) | 74.5 | [73.6, 75.3] |
| **Baseline:** bare `node:http` | 36.3 | [35.8, 36.8] |

Our dependencies add ~38 ms to startup: negligible next to a PaaS container cold start (seconds).

### 4.4 Room join: WebSocket connect → first full Yjs sync (n = 60 each)
Run `w1-backend-20261104-190730-cd03`

| Join | p50 ms | p50 95% CI | p95 ms | p95 95% CI |
| --- | --- | --- | --- | --- |
| New room (creates room + seeds starter code) | 1.05 | [0.98, 1.18] | 1.85 | [1.67, 2.29] |
| Existing room (~3 KB document) | 0.98 | [0.92, 1.02] | 1.37 | [1.32, 1.71] |
| **Baseline:** bare WebSocket open (handshake only) | 0.54 | [0.50, 0.57] | 0.76 | [0.69, 0.95] |

The full Yjs handshake (both sync steps) adds ~0.4–0.5 ms over just opening a socket.

### 4.5 Bundle size (deterministic: no CI)
Run `w1-backend-20261104-190730-cd03`

| What the browser downloads | gzip KB |
| --- | --- |
| Landing page (JS + CSS) | **69.9** |
| Room page adds (editor chunk: CodeMirror + Yjs) | 174.3 |
| **Baseline:** single bundle without code-splitting | 244.2 |

Code-splitting cuts the landing page's download by **71%** (244.2 → 69.9 KB).

## 5. Checks

| Check | Result |
| --- | --- |
| `npm run typecheck`: 4 workspaces, strict mode | ✅ 0 errors |
| Server tests (`server/test`): REST, IDs, sync, safety | ✅ 21/21 |
| Client unit tests (routes, URLs, identity) | ✅ 7/7 |
| Bench unit tests (stats, ticks, token parsing) | ✅ 8/8 |
| Week-1 E2E (Chromium, production build): create room → URL → editor; typing; deep link `/r/<id>` returns 200 + app; join via pasted link; bad input rejected; 404 page; back/forward; **no console errors** | ✅ 8/8 |
| Manual check in a browser: created room, typed, second tab saw text + colored cursor | ✅ |
| Week-1 acceptance "open a room and type in the editor" | ✅ |
| Week-1 acceptance "deployed to a live URL" | ⚠️ not yet (see §9) |

## 6. Problems found and fixed

| # | Problem | How it was found | Fix | Effect |
| --- | --- | --- | --- | --- |
| 1 | Opening a room took **356 ms** (p50, 95% CI [354, 359]) even on loopback | Week-1 browser benchmark; a trace showed the editor chunk arrived at ~50 ms but the WebSocket was only created at ~365 ms | React 19 throttles revealing Suspense content by ~300 ms. Replaced `React.lazy`/`<Suspense>` with a plain dynamic import + state (`client/src/lib/roomPageLoader.ts`); landing page prefetches the chunk when idle | **57.6 ms** p50 (6.2× faster). The pre-fix measurement came from a trial run that wasn't kept; the trace is described in `docs/GUIDE.md` §6.7 |
| 2 | Single 774 KB (251 KB gzip) bundle on every page | Vite build output | Split the editor into its own chunk | Landing 69.9 KB gzip |
| 3 | Two tabs in one browser showed the same person | Manual two-tab test | Identity moved from localStorage to sessionStorage (per tab) | Each tab is its own participant |
| 4 | Join-time benchmark was quantized: readiness was polled every 5 ms, so a loopback socket open read as ~5.6 ms | Implausible number in run `w1-backend-20261104-190023-b53a` | Clients resolve on the `open`/`sync` events themselves | Raw open 0.54 ms, join 0.98 ms (run `…190730-cd03`) |
| 5 | REST baseline measured *slower* than room creation | Same superseded run: `/api/health` p50 0.150 vs POST 0.099 ms | Order effect (measured first, during warm-up). Endpoints now timed round-robin | Both 0.084 ms |
| 6 | Browser FCP row empty (n = 0) | Run `w1-browser-20261104-190030-7658` | Paint timing arrives asynchronously; captured with a `PerformanceObserver` | FCP 32.0 ms, n = 20 |
| 7 | Chart axes stopped short of the largest value | Unit test `niceTicks` failed | Compute the last tick as `ceil(max/step)·step` | Correct axes |
| 8 | `npm install -w <ws> <pkg>` didn't record dependencies (npm 11 quirk) | `npm ls` / missing `node_modules` | Dependencies declared in each `package.json` explicitly | Clean `npm install` |
| 9 | Vite config rejected a `test` key under TS 7 types; E2E files needed `.js` import extensions under NodeNext | `npm run typecheck` | Removed the key; fixed imports | Typecheck clean |
| 10 | Benchmark couldn't detect server start when `LOG_LEVEL=warn` | Browser bench timed out starting the server | Bench always launches the server at `info` (it reads the port from the "listening" line) | — |

## 7. Artifacts

| Artifact | Path / ID |
| --- | --- |
| Backend benchmark (final) | `reports/runs/w1-backend-20261104-190730-cd03/` (`summary.md`, `rest_latency.csv`, `cold_start.csv`, `join_time.csv`, `bundle_size.csv`, `rest_latency_p50.svg`, `results.json`, `env.json`) |
| Browser benchmark (final) | `reports/runs/w1-browser-20261104-191452-84b2/` (`page_ready.csv`, `page_ready.svg`) |
| Superseded runs (kept for the record, see §6) | `w1-backend-20261104-190023-b53a` (polling/order flaws), `w1-browser-20261104-190030-7658` (FCP missing) |
| Reports index | `reports/README.md` |
| Code | `server/`, `client/`, `bench/src/week1.ts`, `e2e/bench/week1.browser.ts`, `e2e/tests/week1.spec.ts` |
| Deploy | `Dockerfile`, `.dockerignore`, `render.yaml`, `fly.toml`, `.env.example`, `docs/DEPLOY.md` |

## 8. How to reproduce

```bash
npm run setup              # deps + Chromium (first time only)
npm run verify             # typecheck + unit/integration + build + E2E
npm run bench:week1        # → reports/runs/w1-backend-*/ and w1-browser-*/
```
Expect small run-to-run differences (other apps' CPU use, thermal state). Compare against the
run IDs above; `env.json` in each run records the machine and package versions.

## 9. Open items

1. **Deploy to a live URL** (week-1 acceptance). Push to GitHub, then Render Blueprint or `fly deploy` (`docs/DEPLOY.md`).
2. **Build the Docker image once** (`docker build -t syncroom .`). Docker isn't installed here, so the Dockerfile is unverified.
3. **Measure page-ready and REST latency against the deployed URL** (real network, TLS). Week 6 benchmark task.
4. Rate limiting for `POST /api/rooms` and WebSocket connects before sharing publicly.
5. Optional: put the project under git (needed for Render anyway).
