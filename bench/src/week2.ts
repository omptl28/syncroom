/**
 * WEEK 2 BENCHMARKS: does real-time sync work, how fast, and does it beat the naive approach?
 *
 *   A. Sync latency       edit on one client -> visible on every other client
 *                         SyncRoom (Yjs) vs BASELINE raw WebSocket relay, room sizes 2..50,
 *                         on loopback and through a simulated 25 ms (±5) one-way network.
 *   B. Convergence        k clients make concurrent random inserts/deletes; afterwards do all
 *                         copies match, and did every edit survive?
 *                         SyncRoom (CRDT) vs BASELINE naive "send whole text" (last writer wins).
 *   C. Reconnect          one client edits offline while others keep editing, then rejoins.
 *                         CRDT vs naive baseline: catch-up time and edits preserved.
 *
 * Browser keystroke-to-screen latency lives in e2e/bench/week2.browser.ts.
 * Prerequisite: `npm run build`.
 */
import { Run } from './report.js';
import { getJson, sleep, startLatencyProxy, startNaiveServer, startRawRelay, startSyncRoom, waitFor, type Service } from './proc.js';
import { NaiveClient, RawClient, YjsClient, type DocClient } from './clients.js';
import { runWorkload, settleAndAudit, tokensIn, type Audit } from './workload.js';
import { bootstrapCI, ecdf, fmt, fmtCI, mean, pct, quantile, summarizeLatency, wilson, type LatencySummary } from './stats.js';
import { dotWhiskerChart, lineChart } from './charts.js';

const SEED = 2026;
const QUICK = process.argv.includes('--quick');
const WAN = { delayMs: 25, jitterMs: 5 };

// ============================================================================ A. latency

interface LatencyResult {
  system: 'yjs' | 'raw';
  network: 'loopback' | 'wan';
  roomSize: number;
  samples: number[];
  summary: LatencySummary;
  bytesInPerEdit: number;
}

async function measureYjsLatency(wsBase: string, size: number, ops: number, warmup: number, gapMs: number) {
  const room = `lat-${size}-${Math.random().toString(36).slice(2, 8)}`;
  const clients = Array.from({ length: size }, () => new YjsClient(wsBase, room));
  await Promise.all(clients.map((c) => c.ready()));
  await sleep(300);
  const total = ops + warmup;
  const sentAt: number[] = [];
  const samples: number[] = [];
  const counts = new Array<number>(size).fill(0);
  clients.slice(1).forEach((c, idx) => {
    c.ytext.observe((e) => {
      if (e.transaction.local) return;
      const k = counts[idx + 1]!++;
      if (k >= warmup) samples.push(performance.now() - sentAt[k]!);
    });
  });
  const writer = clients[0]!;
  for (let k = 0; k < total; k++) {
    sentAt[k] = performance.now();
    writer.insert(writer.ytext.length, 'x'); // one keystroke = one transaction = one update message
    await sleep(gapMs);
  }
  const ok = await waitFor(() => counts.slice(1).every((c) => c >= total), 15000);
  if (!ok) throw new Error(`yjs latency: not all edits arrived (size ${size})`);
  const converged = clients.every((c) => c.text() === writer.text());
  clients.forEach((c) => c.close());
  if (!converged) throw new Error('yjs latency: clients diverged');
  return samples;
}

async function measureRawLatency(wsBase: string, size: number, ops: number, warmup: number, gapMs: number) {
  const room = `lat-${size}-${Math.random().toString(36).slice(2, 8)}`;
  const clients = Array.from({ length: size }, () => new RawClient(`${wsBase}/${room}`));
  await Promise.all(clients.map((c) => c.ready()));
  await sleep(300);
  const total = ops + warmup;
  const sentAt: number[] = [];
  const samples: number[] = [];
  let received = 0;
  clients.slice(1).forEach((c) => {
    c.onSeq = (seq) => {
      received++;
      if (seq >= warmup) samples.push(performance.now() - sentAt[seq]!);
    };
  });
  for (let k = 0; k < total; k++) {
    sentAt[k] = performance.now();
    clients[0]!.send(k);
    await sleep(gapMs);
  }
  const ok = await waitFor(() => received >= total * (size - 1), 15000);
  clients.forEach((c) => c.close());
  if (!ok) throw new Error('raw latency: not all messages arrived');
  return samples;
}

async function latencySuite(run: Run): Promise<LatencyResult[]> {
  const OPS = QUICK ? 60 : 250;
  const WARM = 20;
  const GAP = 20; // ms between keystrokes from the writer (~50 keys/s: a fast burst)
  const sizes = QUICK ? [2, 10] : [2, 5, 10, 25, 50];
  const wanSizes = QUICK ? [2] : [2, 10];
  const results: LatencyResult[] = [];

  for (const network of ['loopback', 'wan'] as const) {
    for (const size of network === 'loopback' ? sizes : wanSizes) {
      for (const system of ['yjs', 'raw'] as const) {
        const backend = system === 'yjs' ? await startSyncRoom({ MAX_CONNS_PER_ROOM: '200' }) : await startRawRelay();
        let proxy: Service | null = null;
        if (network === 'wan') proxy = await startLatencyProxy(backend.port, WAN.delayMs, WAN.jitterMs);
        const port = proxy?.port ?? backend.port;
        const metricsUrl = system === 'yjs' ? `http://127.0.0.1:${backend.port}/api/metrics` : `http://127.0.0.1:${backend.port}/metrics`;
        const before = await getJson<{ bytesIn: number }>(metricsUrl);
        const samples =
          system === 'yjs'
            ? await measureYjsLatency(`ws://127.0.0.1:${port}/ws`, size, OPS, WARM, GAP)
            : await measureRawLatency(`ws://127.0.0.1:${port}`, size, OPS, WARM, GAP);
        const after = await getJson<{ bytesIn: number }>(metricsUrl);
        await proxy?.stop();
        await backend.stop();
        const summary = summarizeLatency(samples, SEED);
        // bytes the server received per edit (writer upload). Includes Yjs handshake, amortized.
        const bytesInPerEdit = (after.bytesIn - before.bytesIn) / (OPS + WARM);
        results.push({ system, network, roomSize: size, samples, summary, bytesInPerEdit });
        console.log(`  latency ${system.padEnd(3)} ${network.padEnd(8)} size ${String(size).padStart(2)}: p50 ${fmt(summary.p50)} ms  p95 ${fmt(summary.p95)} ms  (n=${summary.n})`);
      }
    }
  }

  run.heading('A. Sync latency: one edit → visible on every other client');
  run.text(
    `One writer types ${OPS} single-character edits (after ${WARM} warm-up edits), ${GAP} ms apart; every other client in the room records when each edit arrives. ` +
      `Samples = edits × receivers. **Baseline:** a bare WebSocket relay that forwards bytes without any CRDT work: the floor for any WebSocket design on this machine. ` +
      `"wan" routes every connection through a proxy adding ${WAN.delayMs} ± ${WAN.jitterMs} ms each way (≈ a server 25 ms away from each user).`,
  );
  const label = (r: LatencyResult) => (r.system === 'yjs' ? 'SyncRoom (Yjs)' : 'Raw relay (baseline)');
  await run.table(
    'sync_latency',
    ['Network', 'Room size', 'System', 'n', 'p50 ms', 'p50 95% CI', 'p95 ms', 'p95 95% CI', 'p99 ms', 'bytes up / edit'],
    results.map((r) => [
      r.network,
      r.roomSize,
      label(r),
      r.summary.n,
      fmt(r.summary.p50, 3),
      fmtCI(r.summary.p50CI, 3),
      fmt(r.summary.p95, 3),
      fmtCI(r.summary.p95CI, 3),
      fmt(r.summary.p99, 3),
      fmt(r.bytesInPerEdit, 1),
    ]),
  );

  const loop = results.filter((r) => r.network === 'loopback');
  const sizesSeen = [...new Set(loop.map((r) => r.roomSize))];
  const pick = (sys: 'yjs' | 'raw', size: number, net: 'loopback' | 'wan' = 'loopback') =>
    results.find((r) => r.system === sys && r.roomSize === size && r.network === net);
  for (const q of ['p50', 'p95'] as const) {
    await run.chart(
      `latency_${q}_by_room_size`,
      dotWhiskerChart({
        title: `Sync latency ${q} by room size (loopback)`,
        subtitle: 'Point = estimate, whisker = 95% bootstrap CI',
        xLabel: 'People in the room',
        yLabel: `${q} latency (ms)`,
        categories: sizesSeen.map(String),
        series: (['yjs', 'raw'] as const).map((sys, i) => ({
          name: sys === 'yjs' ? 'SyncRoom (Yjs)' : 'Raw relay (baseline)',
          slot: i + 1,
          values: sizesSeen.map((s) => {
            const r = pick(sys, s);
            if (!r) return null;
            const ci = q === 'p50' ? r.summary.p50CI : r.summary.p95CI;
            return { v: r.summary[q], lo: ci.lo, hi: ci.hi };
          }),
        })),
        unit: ' ms',
      }),
      `Sync latency ${q} vs room size, SyncRoom vs raw relay baseline (loopback).`,
    );
  }
  for (const [net, size] of [
    ['loopback', 2],
    ['wan', 2],
  ] as const) {
    const y = pick('yjs', size, net);
    const r = pick('raw', size, net);
    if (!y || !r) continue;
    const xMax = Math.max(quantile([...y.samples].sort((a, b) => a - b), 0.99), quantile([...r.samples].sort((a, b) => a - b), 0.99));
    await run.chart(
      `latency_cdf_${net}_size${size}`,
      lineChart({
        title: `Edit latency distribution, 2 people, ${net === 'wan' ? `simulated ${WAN.delayMs}±${WAN.jitterMs} ms network` : 'loopback'}`,
        subtitle: 'Share of edits that arrived within x ms (x axis clipped at p99)',
        xLabel: 'latency (ms)',
        yLabel: 'share of edits',
        yIsFraction: true,
        xMax,
        series: [
          { name: 'SyncRoom (Yjs)', slot: 1, points: ecdf(y.samples) },
          { name: 'Raw relay (baseline)', slot: 2, points: ecdf(r.samples) },
        ],
      }),
      `Latency CDF for a 2-person room (${net}). Dots mark p50, p95, p99.`,
    );
  }
  return results;
}

// ============================================================================ B. convergence

interface ConvergenceCell {
  system: 'crdt' | 'naive';
  network: 'loopback' | 'wan';
  k: number;
  trials: Audit[];
  bytesPerEdit: number;
}

async function convergenceSuite(run: Run): Promise<ConvergenceCell[]> {
  const TRIALS = QUICK ? 3 : 10;
  const OPS = QUICK ? 15 : 25;
  const GAP = 60;
  const DEL = 0.2;
  const ks = QUICK ? [2, 5] : [2, 5, 10];
  const cells: ConvergenceCell[] = [];

  for (const network of ['loopback', 'wan'] as const) {
    for (const system of ['crdt', 'naive'] as const) {
      const backend = system === 'crdt' ? await startSyncRoom({ MAX_CONNS_PER_ROOM: '200' }) : await startNaiveServer();
      const proxy = network === 'wan' ? await startLatencyProxy(backend.port, WAN.delayMs, WAN.jitterMs) : null;
      const port = proxy?.port ?? backend.port;
      const wsBase = system === 'crdt' ? `ws://127.0.0.1:${port}/ws` : `ws://127.0.0.1:${port}`;
      const make = (room: string): DocClient => (system === 'crdt' ? new YjsClient(wsBase, room) : new NaiveClient(wsBase, room));
      const metricsUrl = system === 'crdt' ? `http://127.0.0.1:${backend.port}/api/metrics` : `http://127.0.0.1:${backend.port}/metrics`;

      for (const k of ks) {
        const trials: Audit[] = [];
        const before = await getJson<{ bytesIn: number }>(metricsUrl);
        let edits = 0;
        for (let t = 0; t < TRIALS; t++) {
          const room = `conv-${network}-${k}-${t}-${Math.random().toString(36).slice(2, 7)}`;
          const clients = Array.from({ length: k }, () => make(room));
          await Promise.all(clients.map((c) => c.ready()));
          const log = await runWorkload(clients, { opsPerClient: OPS, meanGapMs: GAP, deleteFrac: DEL, seed: SEED + t * 31 + k });
          edits += log.ops;
          trials.push(await settleAndAudit(clients, () => make(room), log, 2000));
          clients.forEach((c) => c.close());
        }
        const after = await getJson<{ bytesIn: number }>(metricsUrl);
        const cell: ConvergenceCell = { system, network, k, trials, bytesPerEdit: (after.bytesIn - before.bytesIn) / edits };
        cells.push(cell);
        const conv = trials.filter((a) => a.converged).length;
        console.log(
          `  convergence ${system.padEnd(5)} ${network.padEnd(8)} k=${String(k).padStart(2)}: converged ${conv}/${TRIALS}, survival ${pct(mean(trials.map((a) => a.survival)))}`,
        );
      }
      await proxy?.stop();
      await backend.stop();
    }
  }

  run.heading('B. Convergence and lost edits under concurrent editing');
  run.text(
    `k clients each make ${OPS} edits at random moments (exponential gaps, mean ${GAP} ms per client), ${pct(DEL, 0)} deletes of an existing token, the rest inserts of a unique token at a random token boundary. ` +
      `${TRIALS} independent trials per cell, each in a fresh room with its own seed. After the burst we wait up to 2 s for clients to agree, then a brand-new client joins and reads the room. ` +
      '**Converged** = all clients and the new joiner show identical text. **Survival** = share of tokens that should exist (inserted and never deleted) that are actually in the final document. ' +
      '**Baseline:** naive whole-text sync with last-writer-wins, same workload, same network. ' +
      'When every trial keeps 100%, the per-trial bootstrap CI collapses to [100%, 100%]; the **pooled** column (every edit across all trials, Wilson interval) gives the honest lower bound.',
  );
  const sysLabel = (s: 'crdt' | 'naive') => (s === 'crdt' ? 'SyncRoom (Yjs CRDT)' : 'Naive whole-text (baseline)');
  await run.table(
    'convergence',
    ['Network', 'k', 'System', 'trials', 'converged', 'converged 95% CI (Wilson)', 'survival mean', 'survival 95% CI', 'edits kept (pooled)', 'pooled 95% CI (Wilson)', 'lost edits', 'resurrected', 'duplicated', 'bytes up / edit'],
    cells.map((c) => {
      const conv = c.trials.filter((a) => a.converged).length;
      const w = wilson(conv, c.trials.length);
      const surv = c.trials.map((a) => a.survival);
      const sci = bootstrapCI(surv, (x) => mean(x), { seed: SEED });
      const exp = c.trials.reduce((a, t) => a + t.expected, 0);
      const kept = exp - c.trials.reduce((a, t) => a + t.lost, 0);
      const pw = wilson(kept, exp);
      return [
        c.network,
        c.k,
        sysLabel(c.system),
        c.trials.length,
        `${conv}/${c.trials.length}`,
        `[${pct(w.lo)}, ${pct(w.hi)}]`,
        pct(mean(surv)),
        `[${pct(sci.lo)}, ${pct(sci.hi)}]`,
        `${kept}/${exp}`,
        `[${pct(pw.lo, 2)}, ${pct(pw.hi, 2)}]`,
        c.trials.reduce((a, t) => a + t.lost, 0),
        c.trials.reduce((a, t) => a + t.resurrected, 0),
        c.trials.reduce((a, t) => a + t.duplicated, 0),
        fmt(c.bytesPerEdit, 0),
      ];
    }),
  );
  for (const network of ['loopback', 'wan'] as const) {
    const ksSeen = [...new Set(cells.filter((c) => c.network === network).map((c) => c.k))];
    await run.chart(
      `edit_survival_${network}`,
      dotWhiskerChart({
        title: `Edits that survived concurrent editing (${network === 'wan' ? `simulated ${WAN.delayMs}±${WAN.jitterMs} ms network` : 'loopback'})`,
        subtitle: 'Mean per-trial survival, whisker = 95% bootstrap CI over trials',
        xLabel: 'Clients editing at once (k)',
        yLabel: 'edits surviving',
        yIsFraction: true,
        yMin: 0,
        yMax: 1,
        categories: ksSeen.map(String),
        series: (['crdt', 'naive'] as const).map((sys, i) => ({
          name: sysLabel(sys),
          slot: i + 1,
          values: ksSeen.map((k) => {
            const c = cells.find((x) => x.system === sys && x.network === network && x.k === k);
            if (!c) return null;
            const s = c.trials.map((a) => a.survival);
            const ci = bootstrapCI(s, (x) => mean(x), { seed: SEED });
            return { v: mean(s), lo: ci.lo, hi: ci.hi };
          }),
        })),
      }),
      `Share of edits preserved, SyncRoom CRDT vs naive baseline (${network}).`,
    );
  }
  return cells;
}

// ============================================================================ C. reconnect

interface ReconnectResult {
  system: 'crdt' | 'naive';
  trials: { catchUpMs: number; converged: boolean; survival: number; lost: number }[];
}

async function reconnectSuite(run: Run): Promise<ReconnectResult[]> {
  const TRIALS = QUICK ? 5 : 20;
  const OFFLINE_EDITS = 10;
  const ONLINE_EDITS = 10;
  const out: ReconnectResult[] = [];

  for (const system of ['crdt', 'naive'] as const) {
    const backend = system === 'crdt' ? await startSyncRoom() : await startNaiveServer();
    const proxy = await startLatencyProxy(backend.port, WAN.delayMs, WAN.jitterMs);
    const wsBase = system === 'crdt' ? `ws://127.0.0.1:${proxy.port}/ws` : `ws://127.0.0.1:${proxy.port}`;
    const make = (room: string): DocClient => (system === 'crdt' ? new YjsClient(wsBase, room) : new NaiveClient(wsBase, room));
    const trials: ReconnectResult['trials'] = [];
    for (let t = 0; t < TRIALS; t++) {
      const room = `reconnect-${t}-${Math.random().toString(36).slice(2, 7)}`;
      const [a, b, c] = [make(room), make(room), make(room)];
      await Promise.all([a, b, c].map((x) => x.ready()));
      const expected = new Set<string>();
      a.goOffline();
      await sleep(WAN.delayMs * 3);
      for (let i = 0; i < OFFLINE_EDITS; i++) {
        const tok = `<c0.${i}>`;
        a.insert(a.text().length, tok);
        expected.add(tok);
      }
      for (let i = 0; i < ONLINE_EDITS; i++) {
        for (const [ci, x] of [
          [1, b],
          [2, c],
        ] as const) {
          const tok = `<c${ci}.${i}>`;
          x.insert(0, tok);
          expected.add(tok);
          await sleep(15);
        }
      }
      await sleep(WAN.delayMs * 4); // B and C's edits have reached the server
      const t0 = performance.now();
      a.goOnline();
      const allEqual = () => a.text() === b.text() && b.text() === c.text();
      const settled = await waitFor(() => allEqual() && tokensIn(a.text()).length > 0, 5000, 2);
      const catchUpMs = performance.now() - t0;
      await sleep(100);
      const finalSet = new Set(tokensIn(b.text()));
      const present = [...expected].filter((x) => finalSet.has(x)).length;
      trials.push({ catchUpMs: settled ? catchUpMs : NaN, converged: settled && allEqual(), survival: present / expected.size, lost: expected.size - present });
      [a, b, c].forEach((x) => x.close());
    }
    await proxy.stop();
    await backend.stop();
    out.push({ system, trials });
    console.log(`  reconnect ${system}: survival ${pct(mean(trials.map((x) => x.survival)))}, converged ${trials.filter((x) => x.converged).length}/${TRIALS}`);
  }

  run.heading('C. Reconnect: edit offline, rejoin, catch up');
  run.text(
    `3 clients behind the simulated ${WAN.delayMs}±${WAN.jitterMs} ms network. Client A drops offline and types ${OFFLINE_EDITS} edits; meanwhile B and C type ${ONLINE_EDITS} each. ` +
      `A reconnects. **Catch-up** = time from A reconnecting until all three show identical text (includes the reconnect handshake). ${TRIALS} trials. ` +
      '**Baseline:** naive client that pushes its local text on reconnect so offline work is not dropped.',
  );
  await run.table(
    'reconnect',
    ['System', 'trials', 'converged', 'converged 95% CI', 'edits kept (mean)', 'edits kept 95% CI', 'catch-up p50 ms', 'catch-up p50 95% CI', 'catch-up max ms'],
    out.map((r) => {
      const conv = r.trials.filter((x) => x.converged).length;
      const w = wilson(conv, r.trials.length);
      const s = r.trials.map((x) => x.survival);
      const sci = bootstrapCI(s, (x) => mean(x), { seed: SEED });
      const cu = r.trials.map((x) => x.catchUpMs).filter(Number.isFinite);
      const cus = summarizeLatency(cu, SEED);
      return [
        r.system === 'crdt' ? 'SyncRoom (Yjs CRDT)' : 'Naive whole-text (baseline)',
        r.trials.length,
        `${conv}/${r.trials.length}`,
        `[${pct(w.lo)}, ${pct(w.hi)}]`,
        pct(mean(s)),
        `[${pct(sci.lo)}, ${pct(sci.hi)}]`,
        cu.length ? fmt(cus.p50, 1) : '—',
        cu.length ? fmtCI(cus.p50CI, 1) : '—',
        cu.length ? fmt(cus.max, 1) : '—',
      ];
    }),
  );
  return out;
}

// ============================================================================ main

async function main() {
  const run = await Run.create(2, 'sync', `Week 2: real-time sync latency, convergence and reconnect${QUICK ? ' (quick)' : ''}`);
  run.text(
    'Every system under test runs as its own process; all clients share one benchmark process on the same machine. ' +
      'All randomness is seeded (base seed ' + SEED + ') so the workload is identical across systems and re-runs.',
  );
  const latency = await latencySuite(run);
  const conv = await convergenceSuite(run);
  const rec = await reconnectSuite(run);

  run.set('latency', latency.map(({ samples, ...rest }) => ({ ...rest, samplesHead: samples.slice(0, 50) })));
  run.set('convergence', conv);
  run.set('reconnect', rec);

  const y2 = latency.find((r) => r.system === 'yjs' && r.roomSize === 2 && r.network === 'loopback')!;
  const r2 = latency.find((r) => r.system === 'raw' && r.roomSize === 2 && r.network === 'loopback')!;
  run.headline(
    `2-person sync latency (loopback): p50 ${fmt(y2.summary.p50, 2)} ms (95% CI ${fmtCI(y2.summary.p50CI, 2)}), p95 ${fmt(y2.summary.p95, 2)} ms (95% CI ${fmtCI(y2.summary.p95CI, 2)}); raw-relay baseline p50 ${fmt(r2.summary.p50, 2)} ms`,
  );
  const yW = latency.find((r) => r.system === 'yjs' && r.roomSize === 2 && r.network === 'wan');
  if (yW) run.headline(`2-person sync latency (simulated ${WAN.delayMs}±${WAN.jitterMs} ms network): p50 ${fmt(yW.summary.p50, 1)} ms (95% CI ${fmtCI(yW.summary.p50CI, 1)}), p95 ${fmt(yW.summary.p95, 1)} ms`);
  const big = latency.filter((r) => r.system === 'yjs' && r.network === 'loopback').sort((a, b) => b.roomSize - a.roomSize)[0];
  if (big) run.headline(`${big.roomSize}-person room (loopback): p50 ${fmt(big.summary.p50, 2)} ms, p95 ${fmt(big.summary.p95, 2)} ms (95% CI ${fmtCI(big.summary.p95CI, 2)})`);
  for (const network of ['loopback', 'wan'] as const) {
    const crdt = conv.filter((c) => c.system === 'crdt' && c.network === network);
    const naive = conv.filter((c) => c.system === 'naive' && c.network === network);
    const cTrials = crdt.flatMap((c) => c.trials);
    const nTrials = naive.flatMap((c) => c.trials);
    const cw = wilson(cTrials.filter((a) => a.converged).length, cTrials.length);
    const cExp = cTrials.reduce((a, t) => a + t.expected, 0);
    const cKept = cExp - cTrials.reduce((a, t) => a + t.lost, 0);
    const cPool = wilson(cKept, cExp);
    const nw = wilson(nTrials.filter((a) => a.converged).length, nTrials.length);
    run.headline(
      `Convergence (${network}): CRDT ${cTrials.filter((a) => a.converged).length}/${cTrials.length} trials (95% CI ${pct(cw.lo)} to ${pct(cw.hi)}), edits kept ${cKept}/${cExp} (95% CI ${pct(cPool.lo, 2)} to ${pct(cPool.hi, 2)}); naive baseline ${nTrials.filter((a) => a.converged).length}/${nTrials.length} (95% CI ${pct(nw.lo)} to ${pct(nw.hi)}), edits kept ${pct(mean(nTrials.map((a) => a.survival)))}`,
    );
  }
  for (const r of rec) {
    run.headline(
      `Reconnect (${r.system === 'crdt' ? 'CRDT' : 'naive baseline'}): edits kept ${pct(mean(r.trials.map((x) => x.survival)))}, converged ${r.trials.filter((x) => x.converged).length}/${r.trials.length}`,
    );
  }
  await run.finish();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
