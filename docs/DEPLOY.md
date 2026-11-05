# Deploying SyncRoom

SyncRoom is one Node process (web app + REST API + WebSocket sync on one port), plus:

| Piece | Needed for | Without it |
| --- | --- | --- |
| **Postgres** (`DATABASE_URL`) | rooms survive restarts | rooms live in memory only |
| **Redis** (`REDIS_URL`) | running 2+ server instances for the same rooms | run exactly one instance |
| **Docker on the same machine** | the Run button (sandboxed code execution) | Run is refused (`SANDBOX=off` or no Docker); code never runs on the host |

> **Status (end of week 6):** not deployed to a public host yet. The
> production image **was built and tested locally** on 2026-11-05: `docker build -t syncroom .`
> (382 MB, runs as non-root `node`), health check passes, Postgres persistence works from inside
> the container, a room survived `docker restart`. Inside a plain container there is no Docker, so
> the sandbox is (correctly) unavailable there.

## The one decision: where does code execution run?

Platforms like Render, Fly.io and Railway run your app *inside* a container and don't let it start
more containers, so the Docker sandbox can't work there.

| Option | Sandbox | Effort | Cost |
| --- | --- | --- | --- |
| **A. One small Linux VM** (any VPS: Hetzner, DigitalOcean, Lightsail…) with Docker; Postgres + Redis as containers; the app as a service on the host | ✅ full | medium | ~$5–10/month |
| **B. PaaS (Render/Fly) for the app + managed Postgres**, `SANDBOX=off` | ❌ Run disabled (editing, cursors, persistence all work) | low | free tier possible |
| C. PaaS app + a separate run service on a VM | ✅ | high (needs a small run API) | VM cost |

**For a portfolio demo that shows everything: option A.** For a free always-on link that shows the
collaboration part: option B.

## Option A: one VM with Docker (everything works)

On an Ubuntu VM with Docker installed (as a user in the `docker` group):

```bash
git clone <your repo> syncroom && cd syncroom
# Node 24 (e.g. from nodejs.org or nvm), then:
npm ci && npm run build
docker pull python:3.12-slim && docker pull node:24-slim     # sandbox images

# Postgres + Redis (pick your own strong password)
docker network create syncroom-net
docker run -d --name syncroom-postgres --restart unless-stopped --network syncroom-net \
  -e POSTGRES_USER=syncroom -e POSTGRES_PASSWORD='<strong password>' -e POSTGRES_DB=syncroom \
  -p 127.0.0.1:5432:5432 -v syncroom-pg:/var/lib/postgresql/data postgres:17-alpine
docker run -d --name syncroom-redis --restart unless-stopped -p 127.0.0.1:6379:6379 redis:7-alpine

# The app (put this in a systemd unit for restarts on boot)
PORT=8080 DATABASE_URL='postgres://syncroom:<strong password>@127.0.0.1:5432/syncroom' \
  ALLOWED_ORIGINS='https://your-domain.example' node server/dist/index.js
```

Put Caddy or nginx in front for HTTPS (WebSockets pass through both; Caddy needs no extra config).
The app talks to Docker through the docker CLI on the host: the sandbox flags (no network, memory,
CPU, pids, read-only root, non-root, capabilities dropped, time limit) apply to every run.
**Use a dedicated VM**: anyone who can run code here gets a container on this machine.

## Option B: Render (no sandbox)

1. Push to GitHub. Render → New → **Blueprint** → pick the repo (`render.yaml`).
2. Add a Render Postgres instance; set `DATABASE_URL` on the web service. Set `SANDBOX=off`.
3. Open `https://<service>.onrender.com`. Set `ALLOWED_ORIGINS` to that URL.

Free-tier services sleep after inactivity; with `DATABASE_URL` set, rooms survive that.

Fly.io: `fly launch --no-deploy` (keep `fly.toml`), `fly postgres create` + attach, `fly secrets set SANDBOX=off`, `fly deploy`.

## Scaling out (2+ instances)

Set the same `DATABASE_URL` **and** a `REDIS_URL` on every instance; any load balancer works (no
sticky sessions needed: instances relay updates, presence and run output through Redis, and a
Redis lock keeps one run per room). Without `REDIS_URL`, run exactly one instance.

## Why not Vercel for the backend

Vercel's serverless functions can't hold WebSockets open. You can host the static frontend there
with `VITE_SYNC_URL=wss://<backend>/ws VITE_API_URL=https://<backend>` and set `ALLOWED_ORIGINS`
on the backend.

## Settings reference

All settings and defaults: `.env.example`. The important ones: `PORT`, `DATABASE_URL`, `REDIS_URL`,
`SANDBOX`, `RUN_TIMEOUT_MS`, `RUN_MEMORY_MB`, `MAX_CONCURRENT_RUNS`, `ALLOWED_ORIGINS`.

## After deploying: measure it

All numbers in `docs/results/` are from one Mac (loopback, or a simulated 25 ms network). To get
real-network numbers, run the browser benchmarks against the live URL (e.g. adapt
`e2e/bench/week2.browser.ts` to open two contexts on the deployed site).
