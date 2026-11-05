/**
 * WEEK 5 BENCHMARKS: persistence, restarts, reconnects, multiple instances, second language.
 *
 *   A. Does saving to Postgres slow down live sync?   edit latency, Postgres vs in-memory (BASELINE)
 *   B. Write batching                                  rows / DB time per 1000 edits, batched vs one-row-per-update (BASELINE)
 *   C. Restarts                                        does a room survive (graceful + hard kill)? vs in-memory store (BASELINE);
 *                                                      an open tab reconnecting with offline edits; catch-up time
 *   D. Compaction                                      cold load time of a long history, compacted vs not (BASELINE)
 *   E. Two instances                                   edit latency across instances vs same instance (BASELINE); convergence
 *   F. Second language                                 JavaScript vs Python (BASELINE) run latency
 *
 * Needs: `npm run build`, `npm run services:up` (Postgres + Redis), Docker (for F).
 */
import net from 'node:net';
import pg from 'pg';
import { Run } from './report.js';
import { getJson, sleep, startSyncRoom, waitFor, type Service } from './proc.js';
import { YjsClient } from './clients.js';
import { Runner } from './runClient.js';
import { runWorkload, settleAndAudit, tokensIn } from './workload.js';
import { fmt, fmtCI, pct, summarizeLatency, wilson } from './stats.js';
import { dotWhiskerChart } from './charts.js';

const SEED = 2026;
const QUICK = process.argv.includes('--quick');
const DB = process.env.DATABASE_URL ?? 'postgres://syncroom:syncroom-dev@127.0.0.1:5433/syncroom';
const REDIS = process.env.REDIS_URL ?? 'redis://127.0.0.1:6380';

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
const uid = (p: string) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

/** One writer on `writerBase`, one reader on `readerBase`; single-char edits; latency samples (ms). */
async function editLatency(writerBase: string, readerBase: string, ops: number, warm = 20, gapMs = 20): Promise<number[]> {
  const room = uid('lat');
  const w = new YjsClient(writerBase, room);
  const r = new YjsClient(readerBase, room);
  await Promise.all([w.ready(), r.ready()]);
  await waitFor(() => w.text() === r.text(), 5000);
  await sleep(200);
  const sent: number[] = [];
  const out: number[] = [];
  let got = 0;
  r.ytext.observe((e) => {
    if (e.transaction.local) return;
    const k = got++;
    if (k >= warm) out.push(performance.now() - sent[k]!);
  });
  for (let k = 0; k < ops + warm; k++) {
    sent[k] = performance.now();
    w.insert(w.ytext.length, 'x');
    await sleep(gapMs);
  }
  const ok = await waitFor(() => got >= ops + warm, 10000);
  w.close();
  r.close();
  if (!ok) throw new Error('edit latency: not all edits arrived');
  return out;
}

const startDb = (env: Record<string, string> = {}) => startSyncRoom({ DATABASE_URL: DB, SANDBOX: 'off', ...env });

async function main() {
  // Preflight: the services must be up.
  const c = new pg.Client({ connectionString: DB, connectionTimeoutMillis: 3000 });
  await c.connect().catch(() => {
    throw new Error('Postgres not reachable: run `npm run services:up`');
  });
  const rowCount = async (room: string) => Number((await c.query('SELECT count(*)::int AS n FROM room_updates WHERE room_id = $1', [room])).rows[0]?.n ?? 0);

  const run = await Run.create(5, 'persistence', `Week 5: persistence, restarts, multiple instances, second language${QUICK ? ' (quick)' : ''}`);
  run.text(
    'Postgres 17 and Redis 7 run in Docker (Colima) on the same Mac; each SyncRoom server is its own process; clients are headless. ' +
      'Default persistence settings: updates batched for 50 ms (or 100 updates) per database row; history compacted every 100 rows and when a room is evicted or the server shuts down.',
  );

  // ------------------------------------------------------------------ A. persistence overhead
  const OPS = QUICK ? 80 : 300;
  const memSrv = await startSyncRoom({ SANDBOX: 'off' });
  const dbSrv = await startDb();
  const memLat: number[] = [];
  const dbLat: number[] = [];
  for (let rep = 0; rep < 2; rep++) {
    // alternate, so drift affects both equally
    memLat.push(...(await editLatency(`ws://127.0.0.1:${memSrv.port}/ws`, `ws://127.0.0.1:${memSrv.port}/ws`, OPS / 2)));
    dbLat.push(...(await editLatency(`ws://127.0.0.1:${dbSrv.port}/ws`, `ws://127.0.0.1:${dbSrv.port}/ws`, OPS / 2)));
  }
  await memSrv.stop();
  await dbSrv.stop();
  const sm = summarizeLatency(memLat, SEED);
  const sd = summarizeLatency(dbLat, SEED);
  run.heading('A. Does saving to Postgres slow down live sync?');
  run.text(`2 clients, ${OPS} single-character edits each way of measurement, 20 ms apart. **Baseline:** the in-memory store (no database).`);
  await run.table(
    'persist_overhead',
    ['Store', 'n', 'edit p50 ms', 'p50 95% CI', 'edit p95 ms', 'p95 95% CI'],
    [
      ['In-memory (baseline)', sm.n, fmt(sm.p50, 3), fmtCI(sm.p50CI, 3), fmt(sm.p95, 3), fmtCI(sm.p95CI, 3)],
      ['Postgres', sd.n, fmt(sd.p50, 3), fmtCI(sd.p50CI, 3), fmt(sd.p95, 3), fmtCI(sd.p95CI, 3)],
    ],
  );
  run.set('persistOverhead', { memory: sm, postgres: sd });

  // ------------------------------------------------------------------ B. write batching
  const EDITS = QUICK ? 300 : 1000;
  const batching: { label: string; rows: number; updates: number; bytes: number; msPerRow: number; msTotal: number }[] = [];
  for (const [label, env] of [
    ['One row per update (baseline)', { PERSIST_DEBOUNCE_MS: '0', PERSIST_MAX_PENDING: '1', COMPACT_EVERY: '1000000' }],
    ['Batched (SyncRoom default: 50 ms / 100 updates)', { COMPACT_EVERY: '1000000' }],
  ] as const) {
    const srv = await startDb(env);
    const room = uid('batch');
    const w = new YjsClient(`ws://127.0.0.1:${srv.port}/ws`, room);
    await w.ready();
    await sleep(300);
    const before = await getJson<Record<string, number>>(`http://127.0.0.1:${srv.port}/api/metrics`);
    for (let i = 0; i < EDITS; i++) {
      w.insert(w.ytext.length, 'x');
      if (i % 5 === 4) await sleep(5); // a fast typist: ~1000 chars/s in bursts
    }
    await sleep(500);
    const after = await getJson<Record<string, number>>(`http://127.0.0.1:${srv.port}/api/metrics`);
    w.close();
    await srv.stop();
    const rows = after.persistRowsWritten! - before.persistRowsWritten!;
    const msTotal = after.persistWriteMsTotal! - before.persistWriteMsTotal!;
    batching.push({
      label,
      rows,
      updates: after.persistUpdatesWritten! - before.persistUpdatesWritten!,
      bytes: after.persistBytesWritten! - before.persistBytesWritten!,
      msPerRow: msTotal / rows,
      msTotal,
    });
  }
  run.heading('B. Write batching');
  run.text(`${EDITS} single-character edits typed in fast bursts (5 edits, then 5 ms). Deterministic counts (no CI). **Baseline:** one database row per Yjs update.`);
  await run.table(
    'write_batching',
    ['Mode', 'updates saved', 'database rows', 'rows per 1000 edits', 'bytes written', 'total DB time ms', 'DB ms per row'],
    batching.map((b) => [b.label, b.updates, b.rows, fmt((b.rows / b.updates) * 1000, 0), b.bytes, fmt(b.msTotal, 0), fmt(b.msPerRow, 2)]),
  );
  run.set('batching', batching);

  // ------------------------------------------------------------------ C. restarts
  const TRIALS = QUICK ? 3 : 10;
  const TOKENS = 50;
  const restart: Record<string, { survived: number; trials: number; catchUp: number[] }> = {};
  for (const mode of ['memory-graceful', 'postgres-graceful', 'postgres-crash'] as const) {
    restart[mode] = { survived: 0, trials: 0, catchUp: [] };
    for (let t = 0; t < TRIALS; t++) {
      const port = await freePort();
      const env: Record<string, string> = { PORT: String(port), SANDBOX: 'off', ...(mode.startsWith('postgres') ? { DATABASE_URL: DB } : {}) };
      let srv: Service = await startSyncRoom(env);
      const room = uid('restart');
      const a = new YjsClient(`ws://127.0.0.1:${port}/ws`, room);
      await a.ready();
      for (let i = 0; i < TOKENS; i++) a.insert(a.ytext.length, `<c0.${i}>`);
      await sleep(300); // > the 50 ms write batch: everything should be in the database now
      a.close(); // nobody is in the room any more...
      await sleep(100);
      if (mode === 'postgres-crash') srv.child.kill('SIGKILL');
      else await srv.stop(); // SIGTERM → graceful shutdown (flush + compact)
      await new Promise<void>((r) => (srv.child.exitCode !== null || srv.child.signalCode !== null ? r() : srv.child.once('exit', () => r())));
      srv = await startSyncRoom(env); // ...the server restarts...
      const t0 = performance.now();
      const b = new YjsClient(`ws://127.0.0.1:${port}/ws`, room); // ...and someone opens the link again
      await b.ready();
      restart[mode]!.catchUp.push(performance.now() - t0);
      const toks = tokensIn(b.text());
      const ok = toks.length === TOKENS && new Set(toks).size === TOKENS;
      restart[mode]!.trials++;
      if (ok) restart[mode]!.survived++;
      b.close();
      await srv.stop();
    }
    console.log(`  restart ${mode}: ${restart[mode]!.survived}/${restart[mode]!.trials}`);
  }

  // Reconnect with an open tab across a restart (Postgres): offline edits + others' edits.
  const recon = { ok: 0, trials: 0, catchUp: [] as number[] };
  for (let t = 0; t < TRIALS; t++) {
    const port = await freePort();
    const env = { PORT: String(port), SANDBOX: 'off', DATABASE_URL: DB };
    let srv = await startSyncRoom(env);
    const room = uid('reconnect');
    const a = new YjsClient(`ws://127.0.0.1:${port}/ws`, room);
    await a.ready();
    for (let i = 0; i < 10; i++) a.insert(a.ytext.length, `<c0.${i}>`);
    await sleep(200);
    await srv.stop();
    for (let i = 10; i < 20; i++) a.insert(a.ytext.length, `<c0.${i}>`); // typed while the server is down
    srv = await startSyncRoom(env);
    const b = new YjsClient(`ws://127.0.0.1:${port}/ws`, room);
    await b.ready();
    for (let i = 0; i < 10; i++) b.insert(0, `<c1.${i}>`);
    const t0 = performance.now();
    const converged = await waitFor(() => a.provider.synced && a.text() === b.text() && tokensIn(a.text()).length === 30, 10000, 5);
    recon.catchUp.push(performance.now() - t0);
    const toks = tokensIn(a.text());
    recon.trials++;
    if (converged && toks.length === 30 && new Set(toks).size === 30) recon.ok++;
    a.close();
    b.close();
    await srv.stop();
  }
  run.heading('C. Restarts and reconnects');
  run.text(
    `Each trial: a client types ${TOKENS} unique tokens into a fresh room, leaves (room empty), the server restarts, then someone opens the room again. ` +
      '"Survived" = all tokens present exactly once. **Baseline:** the in-memory store. "Crash" = the server process is SIGKILLed (no shutdown hook) 300 ms after the last edit. ' +
      'Reconnect trial: client A keeps the tab open through a graceful restart, types 10 tokens while the server is down, B joins the restarted server and types 10; both must end identical with all 30 tokens once.',
  );
  await run.table(
    'restarts',
    ['Scenario', 'survived', '95% CI (Wilson)', 'reopen → synced p50 ms'],
    [
      ...(['memory-graceful', 'postgres-graceful', 'postgres-crash'] as const).map((m) => {
        const r = restart[m]!;
        const w = wilson(r.survived, r.trials);
        const label = { 'memory-graceful': 'In-memory store, graceful restart (baseline)', 'postgres-graceful': 'Postgres, graceful restart', 'postgres-crash': 'Postgres, hard kill (SIGKILL)' }[m];
        return [label, `${r.survived}/${r.trials}`, `[${pct(w.lo)}, ${pct(w.hi)}]`, fmt(summarizeLatency(r.catchUp, SEED).p50, 1)];
      }),
      (() => {
        const w = wilson(recon.ok, recon.trials);
        return ['Open tab reconnects across a restart (offline + others’ edits)', `${recon.ok}/${recon.trials}`, `[${pct(w.lo)}, ${pct(w.hi)}]`, fmt(summarizeLatency(recon.catchUp, SEED).p50, 1)];
      })(),
    ],
  );
  run.set('restarts', { restart, reconnect: recon });

  // ------------------------------------------------------------------ D. compaction
  const HISTORY = QUICK ? 500 : 2000;
  const LOADS = QUICK ? 3 : 8;
  const room = uid('history');
  {
    // Build a long uncompacted history: one row per update, no compaction, then a hard kill
    // (so the shutdown compaction never runs).
    const srv = await startDb({ PERSIST_DEBOUNCE_MS: '0', PERSIST_MAX_PENDING: '1', COMPACT_EVERY: '1000000000' });
    const w = new YjsClient(`ws://127.0.0.1:${srv.port}/ws`, room);
    await w.ready();
    for (let i = 0; i < HISTORY; i++) {
      w.insert(w.ytext.length, i % 40 === 39 ? '\n' : 'x');
      if (i % 50 === 49) await sleep(10);
    }
    await sleep(1500);
    w.close();
    srv.child.kill('SIGKILL');
    await sleep(300);
  }
  const coldLoad = async () => {
    const srv = await startDb({ COMPACT_EVERY: '1000000000' });
    const t0 = performance.now();
    const cl = new YjsClient(`ws://127.0.0.1:${srv.port}/ws`, room);
    await cl.ready();
    const ms = performance.now() - t0;
    const len = cl.ytext.length;
    cl.close();
    srv.child.kill('SIGKILL'); // don't let shutdown compaction change the history between loads
    await sleep(200);
    return { ms, len };
  };
  const rowsBefore = await rowCount(room);
  const unc: number[] = [];
  let lenUnc = 0;
  for (let i = 0; i < LOADS; i++) {
    const r = await coldLoad();
    unc.push(r.ms);
    lenUnc = r.len;
  }
  { // compact once via a graceful shutdown
    const srv = await startDb();
    const cl = new YjsClient(`ws://127.0.0.1:${srv.port}/ws`, room);
    await cl.ready();
    cl.close();
    await srv.stop();
  }
  const rowsAfter = await rowCount(room);
  const cmp: number[] = [];
  let lenCmp = 0;
  for (let i = 0; i < LOADS; i++) {
    const r = await coldLoad();
    cmp.push(r.ms);
    lenCmp = r.len;
  }
  const su = summarizeLatency(unc, SEED);
  const sc = summarizeLatency(cmp, SEED);
  run.heading('D. Compaction: loading a long history');
  run.text(
    `A room built from ${HISTORY} single-character edits, stored one row per edit, never compacted. Cold load = a fresh server process, first person joins → fully synced. ${LOADS} cold loads each. ` +
      '**Baseline:** the uncompacted history.',
  );
  await run.table(
    'compaction',
    ['History', 'database rows', 'cold load p50 ms', 'p50 95% CI', 'document chars after load'],
    [
      ['Uncompacted (baseline)', rowsBefore, fmt(su.p50, 1), fmtCI(su.p50CI, 1), lenUnc],
      ['Compacted', rowsAfter, fmt(sc.p50, 1), fmtCI(sc.p50CI, 1), lenCmp],
    ],
  );
  run.set('compaction', { rowsBefore, rowsAfter, uncompacted: su, compacted: sc, lenUnc, lenCmp });

  // ------------------------------------------------------------------ E. two instances
  const i1 = await startDb({ REDIS_URL: REDIS });
  const i2 = await startDb({ REDIS_URL: REDIS });
  const b1 = `ws://127.0.0.1:${i1.port}/ws`;
  const b2 = `ws://127.0.0.1:${i2.port}/ws`;
  const same: number[] = [];
  const cross: number[] = [];
  for (let rep = 0; rep < 2; rep++) {
    same.push(...(await editLatency(b1, b1, OPS / 2)));
    cross.push(...(await editLatency(b1, b2, OPS / 2)));
  }
  const CONV_TRIALS = QUICK ? 3 : 10;
  const audits = [];
  for (let t = 0; t < CONV_TRIALS; t++) {
    const r = uid('xinst');
    const people = [new YjsClient(b1, r), new YjsClient(b2, r), new YjsClient(b1, r), new YjsClient(b2, r)];
    await Promise.all(people.map((p) => p.ready()));
    await sleep(200);
    const log = await runWorkload(people, { opsPerClient: 25, meanGapMs: 40, deleteFrac: 0.2, seed: SEED + t });
    // The late joiner alternates instances, so both copies of the room are checked.
    audits.push(await settleAndAudit(people, () => new YjsClient(t % 2 ? b1 : b2, r), log, 3000));
    people.forEach((p) => p.close());
  }
  const busMetrics = await getJson<Record<string, number>>(`http://127.0.0.1:${i1.port}/api/metrics`);
  await i1.stop();
  await i2.stop();
  const ss = summarizeLatency(same, SEED);
  const sx = summarizeLatency(cross, SEED);
  const conv = audits.filter((a) => a.converged).length;
  const kept = audits.reduce((n, a) => n + (a.expected - a.lost), 0);
  const expected = audits.reduce((n, a) => n + a.expected, 0);
  run.heading('E. Two server instances (Redis pub/sub)');
  run.text(
    `Two SyncRoom processes sharing Postgres + Redis. Latency: writer on instance 1, reader on instance 1 (**baseline**) or instance 2. ` +
      `Convergence: 4 people (2 per instance), 25 random edits each, ${CONV_TRIALS} trials; a late joiner (alternating instances) must see the same document.`,
  );
  await run.table(
    'two_instances',
    ['Path', 'n', 'edit p50 ms', 'p50 95% CI', 'edit p95 ms', 'p95 95% CI'],
    [
      ['Same instance (baseline)', ss.n, fmt(ss.p50, 3), fmtCI(ss.p50CI, 3), fmt(ss.p95, 3), fmtCI(ss.p95CI, 3)],
      ['Across instances via Redis', sx.n, fmt(sx.p50, 3), fmtCI(sx.p50CI, 3), fmt(sx.p95, 3), fmtCI(sx.p95CI, 3)],
    ],
  );
  const wc = wilson(conv, CONV_TRIALS);
  const wk = wilson(kept, expected);
  await run.table(
    'two_instances_convergence',
    ['Metric', 'value', '95% CI (Wilson)'],
    [
      ['Trials converged (all clients + late joiner identical)', `${conv}/${CONV_TRIALS}`, `[${pct(wc.lo)}, ${pct(wc.hi)}]`],
      ['Edits kept (pooled)', `${kept}/${expected}`, `[${pct(wk.lo, 2)}, ${pct(wk.hi, 2)}]`],
    ],
  );
  await run.chart(
    'two_instances_latency',
    dotWhiskerChart({
      title: 'Edit latency: same instance vs across instances',
      subtitle: 'p50 and p95 with 95% bootstrap CIs (loopback)',
      xLabel: 'Percentile',
      yLabel: 'ms',
      categories: ['p50', 'p95'],
      series: [
        { name: 'Same instance (baseline)', slot: 1, values: [ss, ss].map((x, i) => (i === 0 ? { v: x.p50, lo: x.p50CI.lo, hi: x.p50CI.hi } : { v: x.p95, lo: x.p95CI.lo, hi: x.p95CI.hi })) },
        { name: 'Across instances (Redis)', slot: 2, values: [sx, sx].map((x, i) => (i === 0 ? { v: x.p50, lo: x.p50CI.lo, hi: x.p50CI.hi } : { v: x.p95, lo: x.p95CI.lo, hi: x.p95CI.hi })) },
      ],
      unit: ' ms',
    }),
    'Cross-instance edit latency vs same-instance baseline.',
  );
  run.set('twoInstances', { same: ss, cross: sx, audits, busMetrics });

  // ------------------------------------------------------------------ F. JavaScript vs Python
  const LN = QUICK ? 8 : 25;
  const langSrv = await startSyncRoom({ RUN_TIMEOUT_MS: '5000' });
  const runner = new Runner(`ws://127.0.0.1:${langSrv.port}/ws`, uid('lang'));
  await runner.ready();
  const langLat: Record<string, { first: number[]; total: number[] }> = { python: { first: [], total: [] }, javascript: { first: [], total: [] } };
  for (let i = 0; i < LN + 2; i++) {
    for (const [lang, code] of [
      ['python', 'print("hi")\n'],
      ['javascript', 'console.log("hi")\n'],
    ] as const) {
      runner.doc.getMap('meta').set('language', lang);
      runner.setCode(code);
      await sleep(100);
      const r = await runner.run();
      if (r.exit?.reason !== 'ok') throw new Error(`${lang} run failed: ${JSON.stringify(r.exit ?? r.busy)}`);
      if (i >= 2) {
        langLat[lang]!.first.push(r.firstOutputMs);
        langLat[lang]!.total.push(r.totalMs);
      }
    }
  }
  runner.close();
  await langSrv.stop();
  const py = summarizeLatency(langLat.python!.first, SEED);
  const js = summarizeLatency(langLat.javascript!.first, SEED);
  const pyT = summarizeLatency(langLat.python!.total, SEED);
  const jsT = summarizeLatency(langLat.javascript!.total, SEED);
  run.heading('F. Second language: JavaScript (Node 24)');
  run.text(`Hello world, ${LN} runs each, interleaved, same sandbox limits and idle gaps. **Baseline:** Python 3.12.`);
  await run.table(
    'languages',
    ['Language', 'n', 'first output p50 ms', 'p50 95% CI', 'total p50 ms', 'total p50 95% CI'],
    [
      ['Python 3.12 (baseline)', py.n, fmt(py.p50, 0), fmtCI(py.p50CI, 0), fmt(pyT.p50, 0), fmtCI(pyT.p50CI, 0)],
      ['JavaScript (Node 24)', js.n, fmt(js.p50, 0), fmtCI(js.p50CI, 0), fmt(jsT.p50, 0), fmtCI(jsT.p50CI, 0)],
    ],
  );
  run.set('languages', { python: { first: py, total: pyT }, javascript: { first: js, total: jsT } });
  await c.end();

  // ------------------------------------------------------------------ headlines
  run.headline(
    `Saving to Postgres doesn't slow live sync: edit p50 ${fmt(sd.p50, 2)} ms (95% CI ${fmtCI(sd.p50CI, 2)}) vs in-memory ${fmt(sm.p50, 2)} ms (${fmtCI(sm.p50CI, 2)})`,
  );
  const [bBase, bDef] = batching;
  run.headline(`Batching: ${fmt((bDef!.rows / bDef!.updates) * 1000, 0)} database rows per 1000 edits vs ${fmt((bBase!.rows / bBase!.updates) * 1000, 0)} one-row-per-update; DB time ${fmt(bDef!.msTotal, 0)} vs ${fmt(bBase!.msTotal, 0)} ms`);
  const pgr = restart['postgres-graceful']!;
  const pk = restart['postgres-crash']!;
  const mem = restart['memory-graceful']!;
  run.headline(
    `Rooms survive restarts: ${pgr.survived}/${pgr.trials} graceful, ${pk.survived}/${pk.trials} after a hard kill (in-memory baseline ${mem.survived}/${mem.trials}); open tabs reconnect cleanly ${recon.ok}/${recon.trials}`,
  );
  run.headline(`Compaction: ${rowsBefore} → ${rowsAfter} rows; cold load p50 ${fmt(su.p50, 0)} → ${fmt(sc.p50, 0)} ms`);
  run.headline(
    `Two instances: cross-instance edit p50 ${fmt(sx.p50, 2)} ms (95% CI ${fmtCI(sx.p50CI, 2)}) vs same-instance ${fmt(ss.p50, 2)} ms; converged ${conv}/${CONV_TRIALS}, edits kept ${kept}/${expected}`,
  );
  run.headline(`JavaScript run → first output p50 ${fmt(js.p50, 0)} ms vs Python ${fmt(py.p50, 0)} ms`);
  await run.finish();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
