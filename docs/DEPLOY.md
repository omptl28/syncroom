# Deploying SyncRoom

SyncRoom deploys as **one Docker container** running **one Node process** that serves the web
app, the REST API and the WebSocket endpoint on one port. Health check: `GET /api/health`.

> **Status (end of week 2):** deploy configs are written but **not yet deployed**. No live URL
> exists yet. Deploying needs your own Render or Fly.io account, and Docker was not installed on
> the build machine, so the image build itself has not been run yet. Both are open items in
> `docs/results/WEEK1_RESULTS.md`.

## Before you deploy

1. Put the project in a Git repo and push it to GitHub (Render deploys from GitHub).
2. Optional local check, if you install Docker Desktop:
   ```bash
   docker build -t syncroom .
   docker run --rm -p 8080:8080 syncroom
   # open http://localhost:8080, create a room, open it in a second window
   ```

## Option A: Render (recommended, free tier)

1. Render dashboard → **New → Blueprint** → select the GitHub repo. Render reads `render.yaml`.
2. It builds the `Dockerfile` and starts the service. Render sets `PORT` itself; the server reads it.
3. Open `https://<service>.onrender.com`, create a room, and open the link in a second browser.
4. Optional hardening: set `ALLOWED_ORIGINS=https://<service>.onrender.com`.

Free-tier note: the service sleeps after ~15 min without traffic, and the first request then
takes a while (cold start). Sleeping drops in-memory rooms (persistence arrives in week 5).

## Option B: Fly.io

```bash
fly launch --no-deploy        # keep fly.toml, choose a unique app name when asked
fly deploy
fly scale count 1             # exactly one machine until week 5
fly open
```

## Why exactly one instance (until week 5)

Rooms live in the server's memory. Two instances would let two people in "the same" room land
on different machines and edit different copies. Week 5 adds Postgres (durable rooms) and Redis
(shared state, cross-instance fan-out), after which you can scale out.

## Why not Vercel for the backend

Vercel runs serverless functions that can't hold a WebSocket open. You *can* host the static
frontend on Vercel and the server elsewhere: build the client with
`VITE_SYNC_URL=wss://<backend>/ws VITE_API_URL=https://<backend>` and set
`ALLOWED_ORIGINS=https://<your-vercel-domain>` on the backend.

## After deploying: measure it

The week-1/2 numbers in `docs/results/` were measured on loopback (same machine). Once there's a
live URL, run the browser latency benchmark against it (open item for week 6: point
`e2e/bench/week2.browser.ts` at the deployed URL) to get real-network numbers.
