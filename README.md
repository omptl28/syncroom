# SyncRoom

A real-time collaborative code editor. Open a room, share the link, and everyone types in the
same file at once, with no edit ever lost. Built with React, TypeScript, CodeMirror 6, Yjs (a CRDT),
WebSockets and Node.

**Status:** weeks 1–2 of 6 complete (editor, rooms, backend, conflict-free real-time sync).
Week-by-week status: [`docs/results/README.md`](docs/results/README.md).

## Quick start

Needs Node 24 (`.nvmrc`). The Run button also needs Docker (the example uses [Colima](https://github.com/abiosoft/colima) on macOS).

```bash
npm run setup        # install dependencies + headless Chromium for browser tests
npm run dev          # → http://localhost:5173 (server on :1234, hot reload)
```

Production mode: `npm run build && npm start` → http://localhost:1234

## Verify and measure

```bash
npm run verify       # typecheck + unit/integration tests + build + browser E2E
npm run bench:week1  # backend latency, cold start, join time, bundle size, page-ready time
npm run bench:week2  # sync latency, convergence vs naive baseline, reconnect, keystroke latency
```

Benchmarks write `reports/runs/<runId>/` (tables, CSVs, SVG charts, raw JSON) and refresh the
index at [`reports/README.md`](reports/README.md).

## Documentation

| Doc | What's in it |
| --- | --- |
| [`docs/GUIDE.md`](docs/GUIDE.md) | How everything is built, bottom to top, with all the nuances |
| [`docs/results/`](docs/results/README.md) | Per-week results: goals, deliverables, numbers with CIs and baselines, checks, fixes, reproduction |
| [`docs/DEPLOY.md`](docs/DEPLOY.md) | Deploying to Render or Fly.io |

## Layout

`server/` Node backend · `client/` React app · `bench/` benchmarks + stats + charts ·
`e2e/` Playwright tests + browser benchmarks · `reports/` generated output · `docs/` documentation.
