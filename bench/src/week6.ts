/**
 * WEEK 6 BENCHMARK: how many people can share one room before it slows down?
 *
 * One room, N people, 10% of them typing (5 characters/s each, like steady typing); everyone
 * else watching. Clients are spread over WORKERS separate processes (bench/src/scaleWorker.ts)
 * so the measurement isn't limited by one benchmark event loop. Every edit carries its send
 * time; receivers measure end-to-end latency. We also record the server's CPU and outbound
 * traffic, and check that every client ends with the identical document.
 *
 * BASELINE: the 2-person room (one typist, one watcher).
 * Prerequisite: `npm run build`.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Run, REPO_ROOT } from './report.js';
import { getJson, startSyncRoom } from './proc.js';
import { fmt, fmtCI, summarizeLatency, type LatencySummary } from './stats.js';
import { dotWhiskerChart } from './charts.js';

const SEED = 2026;
const QUICK = process.argv.includes('--quick');
const SIZES = QUICK ? [2, 10, 50] : [2, 10, 25, 50, 100, 200, 300];
const RATE = 5;
const DURATION_MS = QUICK ? 6000 : 15000;
const MAX_WORKERS = 8; // client processes (the Mac has 10 cores; the server needs one)

interface WorkerHandle {
  child: ChildProcess;
  next: () => Promise<Record<string, unknown>>;
  send: (line: string) => void;
}

function startWorker(env: Record<string, string>): WorkerHandle {
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(REPO_ROOT, 'bench', 'src', 'scaleWorker.ts')], {
    cwd: path.join(REPO_ROOT, 'bench'),
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const queue: Record<string, unknown>[] = [];
  let wake: (() => void) | null = null;
  createInterface({ input: child.stdout! }).on('line', (l) => {
    try {
      queue.push(JSON.parse(l) as Record<string, unknown>);
      wake?.();
    } catch {
      /* not ours */
    }
  });
  return {
    child,
    next: async () => {
      while (queue.length === 0) await new Promise<void>((r) => (wake = r));
      return queue.shift()!;
    },
    send: (line) => child.stdin!.write(line + '\n'),
  };
}

interface Cell {
  people: number;
  writers: number;
  latency: LatencySummary;
  converged: boolean;
  allDelivered: boolean;
  serverCpuPct: number;
  serverMBOutPerS: number;
  serverRssMB: number;
  editsPerS: number;
  /** Busiest client process's CPU while typing (100% = one full core: the harness is saturated). */
  maxWorkerCpuPct: number;
}

async function main() {
  const run = await Run.create(6, 'scale', `Week 6: people per room (scale)${QUICK ? ' (quick)' : ''}`);
  const cells: Cell[] = [];
  for (const people of SIZES) {
    const writers = Math.max(1, Math.round(people / 10));
    const srv = await startSyncRoom({ MAX_CONNS_PER_ROOM: '1000', SANDBOX: 'off' });
    const room = `scale-${people}-${Date.now().toString(36)}`;
    const nWorkers = Math.min(MAX_WORKERS, people);
    // Spread clients and writers as evenly as possible over the workers.
    const per = Array.from({ length: nWorkers }, (_, i) => Math.floor(people / nWorkers) + (i < people % nWorkers ? 1 : 0));
    const wPer = Array.from({ length: nWorkers }, (_, i) => Math.floor(writers / nWorkers) + (i < writers % nWorkers ? 1 : 0));
    const workers = per.map((clients, i) =>
      startWorker({
        WS_BASE: `ws://127.0.0.1:${srv.port}/ws`,
        ROOM: room,
        CLIENTS: String(clients),
        WRITERS: String(wPer[i]),
        RATE: String(RATE),
        DURATION_MS: String(DURATION_MS),
        RECORDERS: String(Math.max(2, Math.ceil(40 / nWorkers))),
        WORKER: String(i),
      }),
    );
    for (const w of workers) await w.next(); // ready
    const m0 = await getJson<Record<string, number>>(`http://127.0.0.1:${srv.port}/api/metrics`);
    const t0 = performance.now();
    workers.forEach((w) => w.send('go'));
    const typed = await Promise.all(workers.map((w) => w.next()));
    const elapsed = (performance.now() - t0) / 1000;
    const m1 = await getJson<Record<string, number>>(`http://127.0.0.1:${srv.port}/api/metrics`);
    const total = typed.reduce((n, t) => n + Number(t.sent), 0);
    workers.forEach((w) => w.send(`settle ${total}`));
    const done = await Promise.all(workers.map((w) => w.next()));
    await Promise.all(workers.map((w) => new Promise((r) => (w.child.exitCode !== null ? r(null) : w.child.once('exit', r)))));
    await srv.stop();

    const samples = done.flatMap((d) => d.samples as number[]);
    const hashes = new Set(done.flatMap((d) => d.hashes as string[]));
    const cpuMicros = m1.cpuUserMicros! + m1.cpuSystemMicros! - (m0.cpuUserMicros! + m0.cpuSystemMicros!);
    const cell: Cell = {
      people,
      writers,
      latency: summarizeLatency(samples, SEED),
      converged: hashes.size === 1,
      allDelivered: done.every((d) => d.settled === true),
      serverCpuPct: (cpuMicros / 1e6 / elapsed) * 100,
      serverMBOutPerS: (m1.bytesOut! - m0.bytesOut!) / 1e6 / elapsed,
      serverRssMB: m1.memoryRssBytes! / 1e6,
      editsPerS: total / elapsed,
      maxWorkerCpuPct: Math.max(...typed.map((t) => Number(t.workerCpuPct))),
    };
    cells.push(cell);
    console.log(
      `  ${String(people).padStart(3)} people (${writers} typing): p50 ${fmt(cell.latency.p50)} p95 ${fmt(cell.latency.p95)} p99 ${fmt(cell.latency.p99)} ms · server CPU ${fmt(cell.serverCpuPct, 0)}% · busiest client process ${fmt(cell.maxWorkerCpuPct, 0)}% · converged ${cell.converged} · delivered ${cell.allDelivered}`,
    );
  }

  run.text(
    `One room; N people of whom 10% type at ${RATE} characters/s for ${DURATION_MS / 1000} s; the rest watch. Clients run in up to ${MAX_WORKERS} separate processes; ` +
      'latency = time from an edit being made to it arriving at a watcher (sampled from ~40 watchers per size). Server: one Node process, loopback. ' +
      'Server CPU and the busiest client process’s CPU are both shown: when a client process nears 100% (one core), latency growth comes from the test harness, not the server. ' +
      '**Baseline:** the 2-person room.',
  );
  await run.table(
    'scale',
    ['People', 'typing', 'edits/s', 'latency p50 ms', 'p50 95% CI', 'p95 ms', 'p95 95% CI', 'p99 ms', 'server CPU %', 'busiest client process CPU %', 'server MB/s out', 'server RSS MB', 'all delivered', 'identical docs'],
    cells.map((c) => [
      c.people + (c.people === 2 ? ' (baseline)' : ''),
      c.writers,
      fmt(c.editsPerS, 0),
      fmt(c.latency.p50, 2),
      fmtCI(c.latency.p50CI, 2),
      fmt(c.latency.p95, 2),
      fmtCI(c.latency.p95CI, 2),
      fmt(c.latency.p99, 2),
      fmt(c.serverCpuPct, 0),
      fmt(c.maxWorkerCpuPct, 0),
      fmt(c.serverMBOutPerS, 2),
      fmt(c.serverRssMB, 0),
      c.allDelivered ? 'yes' : 'NO',
      c.converged ? 'yes' : 'NO',
    ]),
  );
  for (const q of ['p50', 'p95'] as const) {
    await run.chart(
      `scale_${q}`,
      dotWhiskerChart({
        title: `Edit latency ${q} vs people in one room`,
        subtitle: `10% typing at ${RATE} chars/s; whisker = 95% bootstrap CI`,
        xLabel: 'People in the room',
        yLabel: `${q} latency (ms)`,
        categories: cells.map((c) => String(c.people)),
        series: [{ name: q, slot: 1, values: cells.map((c) => ({ v: c.latency[q], lo: c.latency[`${q}CI`].lo, hi: c.latency[`${q}CI`].hi })) }],
        unit: ' ms',
      }),
      `Edit latency ${q} as the room grows.`,
    );
  }
  run.set('scale', cells);
  const base = cells[0]!;
  const top = cells.at(-1)!;
  run.headline(
    `${top.people} people in one room (${top.writers} typing): p50 ${fmt(top.latency.p50, 1)} ms (95% CI ${fmtCI(top.latency.p50CI, 1)}), p95 ${fmt(top.latency.p95, 1)} ms; 2-person baseline p50 ${fmt(base.latency.p50, 2)} ms`,
  );
  const knee = cells.find((c) => c.latency.p95 > 50);
  run.headline(
    knee
      ? `p95 first exceeds 50 ms at ${knee.people} people (server CPU ${fmt(knee.serverCpuPct, 0)}%, busiest client process ${fmt(knee.maxWorkerCpuPct, 0)}%)`
      : `p95 stays under 50 ms up to ${top.people} people (server CPU ${fmt(top.serverCpuPct, 0)}%, busiest client process ${fmt(top.maxWorkerCpuPct, 0)}% at the top)`,
  );
  run.headline(`Every size: all edits delivered to every client = ${cells.every((c) => c.allDelivered) ? 'yes' : 'NO'}; identical documents = ${cells.every((c) => c.converged) ? 'yes' : 'NO'}`);
  await run.finish();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
