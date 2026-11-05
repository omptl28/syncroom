/**
 * WEEK 1 BENCHMARKS: is the basic app + backend fast and small?
 *
 *   1. REST latency       p50/p95 per endpoint; baseline = /api/health (the cheapest route)
 *   2. Server cold start  spawn -> first HTTP 200; baseline = bare node:http server
 *   3. Room join time     WebSocket open -> first full Yjs sync; baseline = raw WebSocket open
 *   4. Bundle size        gzipped JS per page; baseline = total if nothing were lazy-loaded
 *
 * Browser page-load timings live in e2e/bench/week1.browser.ts (needs Chromium).
 * Prerequisite: `npm run build` (benchmarks run the compiled production server).
 */
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { Run, REPO_ROOT } from './report.js';
import { startProcess, startRawRelay, startSyncRoom, sleep } from './proc.js';
import { RawClient, YjsClient } from './clients.js';
import { fmt, fmtCI, meanCI, summarizeLatency } from './stats.js';
import { dotWhiskerChart } from './charts.js';

const SEED = 2026;

/**
 * Times every endpoint ROUND-ROBIN (one request each, repeated) rather than endpoint by
 * endpoint, so JIT warm-up, GC and CPU frequency changes hit all endpoints equally instead of
 * penalizing whichever happens to be measured first.
 */
async function timeInterleaved(base: string, eps: [string, string, RequestInit][], n: number, warmup = 30): Promise<number[][]> {
  const out = eps.map(() => [] as number[]);
  for (let i = 0; i < n + warmup; i++) {
    for (const [j, [, p, init]] of eps.entries()) {
      const t0 = performance.now();
      const r = await fetch(base + p, init);
      await r.arrayBuffer(); // include body transfer
      const dt = performance.now() - t0;
      if (!r.ok) throw new Error(`${p} -> ${r.status}`);
      if (i >= warmup) out[j]!.push(dt);
    }
  }
  return out;
}

async function main() {
  if (!existsSync(path.join(REPO_ROOT, 'server', 'dist', 'index.js')) || !existsSync(path.join(REPO_ROOT, 'client', 'dist', 'index.html'))) {
    throw new Error('Build first: npm run build');
  }
  const run = await Run.create(1, 'backend', 'Week 1: backend latency, cold start, join time, bundle size');
  run.text(
    'Measured on the compiled production build, server in its own process, client on the same machine (loopback). ' +
      'These numbers isolate our own code; network distance to a deployed server adds on top (see open items).',
  );

  // ------------------------------------------------------------------ 1. REST latency
  const srv = await startSyncRoom();
  const base = `http://127.0.0.1:${srv.port}`;
  const html = await (await fetch(`${base}/`)).text();
  const mainJs = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
  const N = 500;
  const endpoints: [string, string, RequestInit][] = [
    ['GET /api/health (baseline)', '/api/health', {}],
    ['POST /api/rooms', '/api/rooms', { method: 'POST' }],
    ['GET /api/rooms/:id', '/api/rooms/demo-room', {}],
    ['GET /r/:id (SPA html)', '/r/demo-room', {}],
    ...(mainJs ? ([['GET landing JS bundle', mainJs, {}]] as [string, string, RequestInit][]) : []),
  ];
  const rest: Record<string, ReturnType<typeof summarizeLatency>> = {};
  const timings = await timeInterleaved(base, endpoints, N);
  endpoints.forEach(([label], j) => (rest[label] = summarizeLatency(timings[j]!, SEED)));
  await srv.stop();
  run.set('restLatencyMs', rest);
  run.heading('1. REST latency (loopback, sequential keep-alive requests)');
  run.text(`n = ${N} timed requests per endpoint after 30 warm-up rounds, interleaved round-robin across endpoints so warm-up effects hit all of them equally. Baseline: \`/api/health\`, the cheapest route.`);
  await run.table(
    'rest_latency',
    ['Endpoint', 'n', 'p50 ms', 'p50 95% CI', 'p95 ms', 'p95 95% CI', 'p99 ms'],
    Object.entries(rest).map(([k, s]) => [k, s.n, fmt(s.p50, 3), fmtCI(s.p50CI, 3), fmt(s.p95, 3), fmtCI(s.p95CI, 3), fmt(s.p99, 3)]),
  );
  await run.chart(
    'rest_latency_p50',
    dotWhiskerChart({
      title: 'REST latency by endpoint (p50, 95% CI)',
      subtitle: `Loopback, n = ${N} per endpoint`,
      xLabel: 'Endpoint',
      yLabel: 'ms',
      categories: Object.keys(rest).map((k) => k.replace(' (baseline)', '*').replace('GET ', '').replace('POST ', 'POST ')),
      series: [{ name: 'p50', slot: 1, values: Object.values(rest).map((s) => ({ v: s.p50, lo: s.p50CI.lo, hi: s.p50CI.hi })) }],
      unit: ' ms',
    }),
    'Median request latency per endpoint with 95% bootstrap CI (* = baseline).',
  );
  const health = rest['GET /api/health (baseline)']!;
  const create = rest['POST /api/rooms']!;
  run.headline(
    `POST /api/rooms p50 ${fmt(create.p50, 3)} ms (95% CI ${fmtCI(create.p50CI, 3)}) vs /api/health baseline ${fmt(health.p50, 3)} ms`,
  );

  // ------------------------------------------------------------------ 2. Cold start
  const COLD = 15;
  const coldOurs: number[] = [];
  const coldBare: number[] = [];
  for (let i = 0; i < COLD; i++) {
    for (const [arr, start, probe] of [
      [coldOurs, () => startSyncRoom({ LOG_LEVEL: 'info' }), '/api/health'],
      [coldBare, () => startProcess([path.join(REPO_ROOT, 'bench', 'src', 'baselines', 'bareHttp.mjs')]), '/'],
    ] as const) {
      const t0 = performance.now();
      const s = await start();
      const r = await fetch(`http://127.0.0.1:${s.port}${probe}`);
      await r.arrayBuffer();
      arr.push(performance.now() - t0);
      await s.stop();
    }
  }
  const coldO = meanCI(coldOurs);
  const coldB = meanCI(coldBare);
  run.set('coldStartMs', { syncroom: { samples: coldOurs, ...coldO }, bareNodeHttp: { samples: coldBare, ...coldB } });
  run.heading('2. Server cold start (spawn → first HTTP 200)');
  run.text(`n = ${COLD} alternating launches of each. Baseline: a bare \`node:http\` server (the floor for any Node service).`);
  await run.table(
    'cold_start',
    ['Server', 'n', 'mean ms', '95% CI', 'min ms', 'max ms'],
    [
      ['SyncRoom (Express + ws + Yjs)', COLD, fmt(coldO.mean, 1), fmtCI(coldO, 1), fmt(Math.min(...coldOurs), 1), fmt(Math.max(...coldOurs), 1)],
      ['bare node:http (baseline)', COLD, fmt(coldB.mean, 1), fmtCI(coldB, 1), fmt(Math.min(...coldBare), 1), fmt(Math.max(...coldBare), 1)],
    ],
  );
  run.headline(`Cold start ${fmt(coldO.mean, 0)} ms (95% CI ${fmtCI(coldO, 0)}) vs bare Node HTTP ${fmt(coldB.mean, 0)} ms`);

  // ------------------------------------------------------------------ 3. Join time
  const JOIN = 60;
  const sync = await startSyncRoom();
  const relay = await startRawRelay();
  const wsBase = `ws://127.0.0.1:${sync.port}/ws`;
  const joinNew: number[] = [];
  const joinExisting: number[] = [];
  const rawOpen: number[] = [];
  // Existing room: give it a realistic ~3 KB document first.
  const host = new YjsClient(wsBase, 'join-existing');
  await host.ready();
  host.insert(0, 'x = 1  # filler line for a realistic document size\n'.repeat(60));
  await sleep(200);
  for (let i = 0; i < JOIN + 5; i++) {
    let t0 = performance.now();
    const a = new YjsClient(wsBase, `join-new-${i}`);
    await a.ready();
    const tNew = performance.now() - t0;
    a.close();

    t0 = performance.now();
    const b = new YjsClient(wsBase, 'join-existing');
    await b.ready();
    const tExisting = performance.now() - t0;
    b.close();

    t0 = performance.now();
    const r = new RawClient(`ws://127.0.0.1:${relay.port}/raw-${i}`);
    await r.ready();
    const tRaw = performance.now() - t0;
    r.close();

    if (i >= 5) {
      joinNew.push(tNew);
      joinExisting.push(tExisting);
      rawOpen.push(tRaw);
    }
    await sleep(10);
  }
  host.close();
  await sync.stop();
  await relay.stop();
  const jn = summarizeLatency(joinNew, SEED);
  const je = summarizeLatency(joinExisting, SEED);
  const jr = summarizeLatency(rawOpen, SEED);
  run.set('joinTimeMs', { newRoom: jn, existingRoom3KB: je, rawWebSocketOpen: jr });
  run.heading('3. Room join time (connect → first full sync)');
  // ready() resolves on the 'open' / 'sync' events themselves (no polling), so these are not quantized.
  run.text(
    `n = ${JOIN} joins each (5 warm-up discarded). "New room" includes creating the room and seeding the starter code. ` +
      'Baseline: opening a bare WebSocket to the raw relay (handshake only, no document).',
  );
  await run.table(
    'join_time',
    ['Join', 'n', 'p50 ms', 'p50 95% CI', 'p95 ms', 'p95 95% CI'],
    [
      ['New room', jn.n, fmt(jn.p50), fmtCI(jn.p50CI), fmt(jn.p95), fmtCI(jn.p95CI)],
      ['Existing room (~3 KB doc)', je.n, fmt(je.p50), fmtCI(je.p50CI), fmt(je.p95), fmtCI(je.p95CI)],
      ['Raw WebSocket open (baseline)', jr.n, fmt(jr.p50), fmtCI(jr.p50CI), fmt(jr.p95), fmtCI(jr.p95CI)],
    ],
  );
  run.headline(`Room join (connect → synced) p50 ${fmt(je.p50)} ms (95% CI ${fmtCI(je.p50CI)}) vs raw WebSocket open ${fmt(jr.p50)} ms`);

  // ------------------------------------------------------------------ 4. Bundle size
  const assetsDir = path.join(REPO_ROOT, 'client', 'dist', 'assets');
  const files = (await readdir(assetsDir)).filter((f) => f.endsWith('.js') || f.endsWith('.css'));
  const sizes = await Promise.all(
    files.map(async (f) => {
      const buf = await readFile(path.join(assetsDir, f));
      return { file: f, rawKB: buf.length / 1024, gzipKB: gzipSync(buf, { level: 9 }).length / 1024 };
    }),
  );
  const landing = sizes.filter((s) => s.file.startsWith('index-'));
  const room = sizes.filter((s) => s.file.startsWith('RoomPage-'));
  const sum = (xs: typeof sizes, k: 'rawKB' | 'gzipKB') => xs.reduce((a, s) => a + s[k], 0);
  run.set('bundleKB', { files: sizes });
  run.heading('4. Client bundle size');
  run.text('Deterministic (no sampling, so no CI). Baseline: everything in one bundle, i.e. what the landing page would cost without lazy-loading the editor.');
  await run.table(
    'bundle_size',
    ['Asset', 'raw KB', 'gzip KB'],
    [
      ...sizes.map((s) => [s.file, fmt(s.rawKB, 1), fmt(s.gzipKB, 1)]),
      ['Landing page total (JS+CSS)', fmt(sum(landing, 'rawKB'), 1), fmt(sum(landing, 'gzipKB'), 1)],
      ['Room page adds (editor chunk)', fmt(sum(room, 'rawKB'), 1), fmt(sum(room, 'gzipKB'), 1)],
      ['Baseline: single bundle (no lazy load)', fmt(sum(sizes, 'rawKB'), 1), fmt(sum(sizes, 'gzipKB'), 1)],
    ],
  );
  run.headline(
    `Landing page ships ${fmt(sum(landing, 'gzipKB'), 1)} KB gzip (baseline single bundle ${fmt(sum(sizes, 'gzipKB'), 1)} KB); editor chunk ${fmt(sum(room, 'gzipKB'), 1)} KB loads on room open`,
  );

  await run.finish();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
