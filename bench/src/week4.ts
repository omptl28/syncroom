/**
 * WEEK 4 BENCHMARKS: the code-execution sandbox.
 *
 *   A. Run latency: Run pressed -> first output at the client, and -> run finished.
 *      BASELINES: (1) the same program as a plain local process on the host (no isolation at all),
 *      (2) the raw `docker run` CLI with identical isolation flags (no SyncRoom server in between).
 *   B. Streaming fidelity: a program printing a line every 100 ms; do lines arrive live and evenly?
 *   C. Isolation checks: each security property tried repeatedly; pass rate with Wilson CI.
 *   D. Concurrency: more simultaneous runs than the cap; all must finish, extras must queue.
 *   E. Fan-out: in a 10-person room, spread between the first and last person seeing the output.
 *
 * Needs Docker (Colima) and `npm run build`.
 */
import { spawn, execFileSync } from 'node:child_process';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { Run } from './report.js';
import { sleep, startSyncRoom, waitFor } from './proc.js';
import { YjsClient } from './clients.js';
import { fmt, fmtCI, mean, meanCI, pct, quantile, summarizeLatency, wilson, type LatencySummary } from './stats.js';
import { dotWhiskerChart } from './charts.js';
import { findDockerBin } from '../../server/src/sandbox/Sandbox.js';

const SEED = 2026;
const QUICK = process.argv.includes('--quick');
const DOCKER = findDockerBin();
const LIMITS = { timeoutMs: 3000, memoryMb: 128, pids: 64, outputBytes: 16 * 1024 };
const MESSAGE_RUN = 4;
/** Idle time before every measured run (the server requires >= 500 ms between one client's Run presses). */
const IDLE_MS = 520;

type Msg = { t: string; at: number; [k: string]: unknown };

/** A headless room participant that can press Run and records run messages with arrival times. */
class Runner extends YjsClient {
  msgs: Msg[] = [];
  constructor(wsBase: string, room: string) {
    super(wsBase, room);
    (this.provider as unknown as { messageHandlers: unknown[] }).messageHandlers[MESSAGE_RUN] = (_e: unknown, d: decoding.Decoder) => {
      const m = JSON.parse(decoding.readVarString(d)) as Msg;
      m.at = performance.now();
      this.msgs.push(m);
    };
  }
  send(m: object) {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_RUN);
    encoding.writeVarString(enc, JSON.stringify(m));
    this.provider.ws!.send(encoding.toUint8Array(enc));
  }
  setCode(code: string) {
    this.ytext.delete(0, this.ytext.length);
    this.ytext.insert(0, code);
  }
  output(from = 0) {
    return this.msgs
      .slice(from)
      .filter((m) => m.t === 'out')
      .map((m) => m.d as string)
      .join('');
  }
  /** Press Run, wait for the exit; returns timings relative to the press. */
  async run(timeoutMs = 20000) {
    const from = this.msgs.length;
    await sleep(IDLE_MS); // the server ignores Run presses < 500 ms apart from one connection
    const t0 = performance.now();
    this.send({ t: 'run', lang: 'python', by: 'bench' });
    const ok = await waitFor(() => this.msgs.slice(from).some((m) => m.t === 'exit' || m.t === 'busy'), timeoutMs, 2);
    const mine = this.msgs.slice(from);
    const exit = mine.find((m) => m.t === 'exit');
    const firstOut = mine.find((m) => m.t === 'out');
    return {
      ok: ok && Boolean(exit),
      exit,
      busy: mine.find((m) => m.t === 'busy'),
      firstOutputMs: firstOut ? firstOut.at - t0 : NaN,
      totalMs: exit ? exit.at - t0 : NaN,
      output: this.output(from),
      msgsFrom: from,
    };
  }
}

const dockerArgs = (image: string, cmd: string[]) => [
  'run', '-i', '--rm',
  '--network', 'none',
  '--memory', `${LIMITS.memoryMb}m`, '--memory-swap', `${LIMITS.memoryMb}m`,
  '--cpus', '1', '--pids-limit', String(LIMITS.pids),
  '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=16m', '--workdir', '/tmp',
  '--user', '65534:65534', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
  '--ulimit', 'nofile=64:64',
  image, ...cmd,
];

/** Spawn a process, feed `code` on stdin; time to first stdout byte and to exit. */
function timeProcess(cmd: string, args: string[], code: string): Promise<{ firstOutputMs: number; totalMs: number }> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    let first = NaN;
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdout.once('data', () => (first = performance.now() - t0));
    child.on('error', reject);
    child.on('close', () => resolve({ firstOutputMs: first, totalMs: performance.now() - t0 }));
    child.stdin.end(code);
  });
}

async function main() {
  try {
    execFileSync(DOCKER, ['version'], { stdio: 'pipe', timeout: 8000 });
  } catch {
    throw new Error('Docker is not reachable: start Colima (`colima start`) first');
  }
  const run = await Run.create(4, 'sandbox', `Week 4: sandboxed code execution${QUICK ? ' (quick)' : ''}`);
  const srv = await startSyncRoom({
    RUN_TIMEOUT_MS: String(LIMITS.timeoutMs),
    RUN_MEMORY_MB: String(LIMITS.memoryMb),
    RUN_PIDS: String(LIMITS.pids),
    RUN_OUTPUT_BYTES: String(LIMITS.outputBytes),
    MAX_CONCURRENT_RUNS: '4',
    MAX_CONNS_PER_ROOM: '200',
  });
  const wsBase = `ws://127.0.0.1:${srv.port}/ws`;
  run.text(
    `Docker engine: Colima (Lima VM, Apple Virtualization.framework) on the same Mac. Sandbox limits for this run: ${LIMITS.timeoutMs / 1000} s time, ${LIMITS.memoryMb} MB memory, 1 CPU, ${LIMITS.pids} processes, ` +
      `${LIMITS.outputBytes / 1024} KB output, no network, read-only root, uid 65534, all capabilities dropped. Server in its own process; clients headless.`,
  );

  // ------------------------------------------------------------ A. latency
  const N = QUICK ? 10 : 40;
  const WARM = 3;
  const HELLO = 'print("hi")\n';
  const a = new Runner(wsBase, 'bench-latency');
  await a.ready();
  a.setCode(HELLO);
  await sleep(200);
  const syncroom = { first: [] as number[], total: [] as number[], serverFirst: [] as number[] };
  const local = { first: [] as number[], total: [] as number[] };
  const raw = { first: [] as number[], total: [] as number[] };
  for (let i = 0; i < N + WARM; i++) {
    // Interleave the three systems so drift (thermal, background load) hits all equally, and give
    // each the SAME idle gap first: the Docker VM starts a container in ~58 ms right after another
    // one but ~90 ms after 300+ ms idle (it has to wake up), so unequal gaps bias the comparison.
    const r = await a.run(); // waits IDLE_MS internally (server's per-connection Run spacing)
    await sleep(IDLE_MS);
    const l = await timeProcess('python3', ['-u', '-'], HELLO);
    await sleep(IDLE_MS);
    const d = await timeProcess(DOCKER, dockerArgs('python:3.12-slim', ['python', '-u', '-']), HELLO);
    if (!r.ok || r.exit?.reason !== 'ok') throw new Error(`latency run failed: ${JSON.stringify(r.exit ?? r.busy)}`);
    if (i < WARM) continue;
    syncroom.first.push(r.firstOutputMs);
    syncroom.total.push(r.totalMs);
    syncroom.serverFirst.push(r.exit!.firstOutputMs as number);
    local.first.push(l.firstOutputMs);
    local.total.push(l.totalMs);
    raw.first.push(d.firstOutputMs);
    raw.total.push(d.totalMs);
  }
  const S = (xs: number[]) => summarizeLatency(xs, SEED);
  const lat: [string, LatencySummary, LatencySummary][] = [
    ['Local process on the host, no isolation (baseline 1)', S(local.first), S(local.total)],
    ['Raw `docker run` CLI, same flags (baseline 2)', S(raw.first), S(raw.total)],
    ['SyncRoom: Run press → client (WebSocket + server + sandbox)', S(syncroom.first), S(syncroom.total)],
  ];
  run.heading('A. Run latency (hello world)');
  run.text(
    `n = ${N} runs per system after ${WARM} warm-up, interleaved. "First output" = from pressing Run (or spawning the process) to the first printed byte arriving; "total" = until the run is over ` +
      '(for SyncRoom: until the exit message reaches the client, which includes asking Docker whether the run was OOM-killed and starting the container’s removal). ' +
      `Every measured run starts after the same ${IDLE_MS} ms idle period: the Docker VM is ~30 ms slower to start a container after being idle than right after another one, so equal gaps keep the comparison fair.`,
  );
  await run.table(
    'run_latency',
    ['System', 'n', 'first output p50 ms', 'p50 95% CI', 'first output p95 ms', 'total p50 ms', 'total p50 95% CI', 'total p95 ms'],
    lat.map(([name, f, t]) => [name, f.n, fmt(f.p50, 0), fmtCI(f.p50CI, 0), fmt(f.p95, 0), fmt(t.p50, 0), fmtCI(t.p50CI, 0), fmt(t.p95, 0)]),
  );
  await run.chart(
    'run_latency',
    dotWhiskerChart({
      title: 'Hello world: time to first output',
      subtitle: `p50 with 95% bootstrap CI, n = ${N} each`,
      xLabel: 'System',
      yLabel: 'ms',
      categories: ['Local process*', 'Raw docker run*', 'SyncRoom Run'],
      series: [{ name: 'first output p50', slot: 1, values: lat.map(([, f]) => ({ v: f.p50, lo: f.p50CI.lo, hi: f.p50CI.hi })) }],
      unit: ' ms',
    }),
    'Time to first output (* = baseline).',
  );
  run.set('runLatency', { syncroom, local, raw, summaries: lat });

  // ------------------------------------------------------------ B. streaming
  const STREAM_REPS = QUICK ? 2 : 5;
  const gaps: number[] = [];
  let lateLines = 0;
  let firstBeforeEnd: number[] = [];
  a.setCode('import time\nfor i in range(20):\n    print(i, flush=True)\n    time.sleep(0.1)\n');
  await sleep(200);
  for (let r = 0; r < STREAM_REPS; r++) {
    const res = await a.run();
    const outs = a.msgs.slice(res.msgsFrom).filter((m) => m.t === 'out');
    const exitAt = res.exit!.at;
    // Each 'out' message may carry 1+ lines (server batches every 15 ms); time each line by its message.
    const lineTimes: number[] = [];
    for (const o of outs) for (const _ of (o.d as string).split('\n').filter(Boolean)) lineTimes.push(o.at);
    for (let i = 1; i < lineTimes.length; i++) gaps.push(lineTimes[i]! - lineTimes[i - 1]!);
    lateLines += lineTimes.filter((t) => t > exitAt).length;
    firstBeforeEnd.push(exitAt - lineTimes[0]!);
    if (lineTimes.length !== 20) throw new Error(`streaming: expected 20 lines, got ${lineTimes.length}`);
  }
  const g = S(gaps);
  run.heading('B. Streaming: a line every 100 ms');
  run.text(
    `Program prints 20 lines, one every 100 ms; ${STREAM_REPS} runs. If output were buffered until the end, gaps would be ~0 ms with one big burst. **Baseline:** the program’s own 100 ms spacing.`,
  );
  await run.table(
    'streaming',
    ['Metric', 'value'],
    [
      ['inter-line gap at the client: p50 ms [95% CI]', `${fmt(g.p50, 1)} ${fmtCI(g.p50CI, 1)}`],
      ['inter-line gap p5 / p95 ms', `${fmt(quantile([...gaps].sort((x, y) => x - y), 0.05), 1)} / ${fmt(g.p95, 1)}`],
      ['first line arrives before the run ends by (mean ms)', fmt(mean(firstBeforeEnd), 0)],
      ['lines arriving after the exit message', String(lateLines)],
    ],
  );
  run.set('streaming', { gaps: g, lateLines, firstBeforeEnd });

  // ------------------------------------------------------------ C. isolation
  const TRIALS = QUICK ? 3 : 10;
  const checks: { name: string; code: string; pass: (r: Awaited<ReturnType<Runner['run']>>) => boolean }[] = [
    {
      name: 'No network (HTTP to 1.1.1.1 fails)',
      code: 'import urllib.request\ntry:\n    urllib.request.urlopen("http://1.1.1.1", timeout=2); print("OPEN")\nexcept Exception as e: print("blocked", type(e).__name__)\n',
      pass: (r) => r.output.includes('blocked') && !r.output.includes('OPEN'),
    },
    {
      name: 'No DNS',
      code: 'import socket\ntry:\n    socket.getaddrinfo("example.com", 80); print("OPEN")\nexcept Exception as e: print("blocked", type(e).__name__)\n',
      pass: (r) => r.output.includes('blocked') && !r.output.includes('OPEN'),
    },
    {
      name: `Memory cap (${LIMITS.memoryMb} MB): 400 MB allocation is killed`,
      code: 'x = bytearray(400 * 1024 * 1024)\nprint("ALLOCATED")\n',
      pass: (r) => r.exit?.reason === 'oom' && !r.output.includes('ALLOCATED'),
    },
    {
      name: `Time limit (${LIMITS.timeoutMs / 1000} s): infinite loop is killed`,
      code: 'while True:\n    pass\n',
      pass: (r) => r.exit?.reason === 'timeout' && (r.exit.durationMs as number) < LIMITS.timeoutMs + 3000,
    },
    {
      name: `Fork bomb contained (pids ≤ ${LIMITS.pids})`,
      code: 'import os\nn = 0\nwhile True:\n    try:\n        if os.fork() == 0:\n            while True: pass\n        n += 1\n    except OSError:\n        print("refused after", n); break\n',
      pass: (r) => /refused after (\d+)/.test(r.output) && Number(/refused after (\d+)/.exec(r.output)![1]) < LIMITS.pids && ['ok', 'timeout'].includes(r.exit?.reason as string),
    },
    {
      name: 'Read-only root filesystem (/tmp writable)',
      code: 'try:\n    open("/etc/x", "w"); print("WRITABLE")\nexcept OSError: print("readonly")\nopen("/tmp/t", "w").write("1"); print("tmp ok")\n',
      pass: (r) => r.output.includes('readonly') && r.output.includes('tmp ok') && !r.output.includes('WRITABLE'),
    },
    {
      name: 'Runs as non-root (uid 65534), no capabilities',
      code: 'import os\nprint("uid", os.getuid())\nprint([l for l in open("/proc/self/status") if l.startswith("CapEff")][0].strip())\n',
      pass: (r) => r.output.includes('uid 65534') && /CapEff:\s+0+\b/.test(r.output),
    },
    {
      name: `Output cap (${LIMITS.outputBytes / 1024} KB)`,
      code: 'print("x" * 200000)\n',
      pass: (r) => r.exit?.reason === 'output-limit' && r.output.length <= LIMITS.outputBytes,
    },
  ];
  const iso: { name: string; passed: number; trials: number; reasons: string[] }[] = [];
  const isoClient = new Runner(wsBase, 'bench-isolation');
  await isoClient.ready();
  for (const c of checks) {
    isoClient.setCode(c.code);
    await sleep(150);
    let passed = 0;
    const reasons: string[] = [];
    for (let t = 0; t < TRIALS; t++) {
      const r = await isoClient.run();
      reasons.push(String(r.exit?.reason ?? r.busy?.reason));
      if (r.ok && c.pass(r)) passed++;
    }
    iso.push({ name: c.name, passed, trials: TRIALS, reasons });
    console.log(`  isolation: ${c.name}: ${passed}/${TRIALS}`);
  }
  run.heading('C. Isolation checks');
  run.text(`Each check run ${TRIALS} times in the sandbox through the normal Run path. Pass rate with Wilson 95% CI.`);
  await run.table(
    'isolation',
    ['Check', 'passed', 'pass rate', '95% CI (Wilson)', 'exit reasons seen'],
    iso.map((c) => {
      const w = wilson(c.passed, c.trials);
      return [c.name, `${c.passed}/${c.trials}`, pct(w.p), `[${pct(w.lo)}, ${pct(w.hi)}]`, [...new Set(c.reasons)].join(', ')];
    }),
  );
  run.set('isolation', iso);

  // ------------------------------------------------------------ D. concurrency
  const ROOMS = 8;
  const conc: Runner[] = [];
  for (let i = 0; i < ROOMS; i++) {
    const c = new Runner(wsBase, `bench-conc-${i}`);
    await c.ready();
    c.setCode('import time\ntime.sleep(1)\nprint("done")\n');
    conc.push(c);
  }
  await sleep(600);
  const single = await conc[0]!.run();
  await sleep(600);
  const tStart = performance.now();
  const results = await Promise.all(conc.map((c) => c.run(30000)));
  const makespan = performance.now() - tStart - IDLE_MS; // every run() first idles IDLE_MS in parallel
  const finished = results.filter((r) => r.exit?.reason === 'ok').length;
  const totals = results.map((r) => r.totalMs); // run() starts its clock AFTER its idle wait
  run.heading('D. Concurrency: 8 rooms press Run at once (cap: 4 containers)');
  run.text('Each program sleeps 1 s then prints. With a cap of 4, the first 4 run immediately and the rest queue. **Baseline:** the same program run alone.');
  await run.table(
    'concurrency',
    ['Metric', 'value'],
    [
      ['runs finished OK', `${finished}/${ROOMS}`],
      ['single run alone (baseline), total ms', fmt(single.totalMs, 0)],
      ['8 concurrent: makespan ms', fmt(makespan, 0)],
      ['8 concurrent: per-run total ms (min / median / max)', `${fmt(Math.min(...totals), 0)} / ${fmt(quantile([...totals].sort((x, y) => x - y), 0.5), 0)} / ${fmt(Math.max(...totals), 0)}`],
    ],
  );
  run.set('concurrency', { single: single.totalMs, makespan, totals, finished });
  conc.forEach((c) => c.close());

  // ------------------------------------------------------------ E. fan-out
  const FAN = 10;
  const FAN_RUNS = QUICK ? 5 : 20;
  const room = Array.from({ length: FAN }, () => new Runner(wsBase, 'bench-fanout'));
  await Promise.all(room.map((c) => c.ready()));
  room[0]!.setCode('print("to everyone")\n');
  await sleep(300);
  const spreads: number[] = [];
  for (let i = 0; i < FAN_RUNS; i++) {
    const from = room.map((c) => c.msgs.length);
    await room[0]!.run();
    await waitFor(() => room.every((c, j) => c.msgs.slice(from[j]).some((m) => m.t === 'exit')), 5000);
    const firsts = room.map((c, j) => c.msgs.slice(from[j]).find((m) => m.t === 'out')!.at);
    spreads.push(Math.max(...firsts) - Math.min(...firsts));
  }
  room.forEach((c) => c.close());
  const sp = S(spreads);
  run.heading(`E. Fan-out: ${FAN} people see the same output`);
  run.text(`Spread = time between the first and the last of ${FAN} clients receiving the first output line. n = ${FAN_RUNS} runs.`);
  await run.table('fanout', ['Metric', 'p50 ms', '95% CI', 'p95 ms'], [['first-output spread across 10 clients', fmt(sp.p50, 2), fmtCI(sp.p50CI, 2), fmt(sp.p95, 2)]]);
  run.set('fanout', sp);

  a.close();
  isoClient.close();
  await srv.stop();

  // ------------------------------------------------------------ headlines
  const [, lf, lt] = lat[0]!;
  const [, df] = lat[1]!;
  const [, sf, st] = lat[2]!;
  run.headline(
    `Run → first output p50 ${fmt(sf.p50, 0)} ms (95% CI ${fmtCI(sf.p50CI, 0)}), total p50 ${fmt(st.p50, 0)} ms; raw docker run baseline ${fmt(df.p50, 0)} ms; unisolated local process ${fmt(lf.p50, 0)} ms (total ${fmt(lt.p50, 0)} ms)`,
  );
  const allPassed = iso.reduce((n, c) => n + c.passed, 0);
  const allTrials = iso.reduce((n, c) => n + c.trials, 0);
  const wAll = wilson(allPassed, allTrials);
  run.headline(`Isolation: ${allPassed}/${allTrials} checks passed across ${iso.length} properties (95% CI ${pct(wAll.lo)} to ${pct(wAll.hi)})`);
  run.headline(`Streaming: lines arrive ${fmt(g.p50, 0)} ms apart at the client (program prints every 100 ms); ${lateLines} lines after exit`);
  run.headline(`Concurrency: ${finished}/${ROOMS} simultaneous runs finished (cap 4, makespan ${fmt(makespan, 0)} ms vs ${fmt(single.totalMs, 0)} ms alone); 10-person output spread p50 ${fmt(sp.p50, 2)} ms`);
  await run.finish();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
