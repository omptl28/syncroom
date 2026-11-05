/**
 * WEEK 3 BENCHMARKS (headless): presence (cursor) propagation.
 *
 *   A. Presence latency: a cursor update on one client -> visible in every other client's
 *      awareness. BASELINE: a document edit sent by the same client in the same run,
 *      interleaved with the cursor updates (so both see identical conditions).
 *      Room sizes 2..50 on loopback, plus the simulated 25 ± 5 ms network.
 *   B. Presence echo: stock y-websocket re-sends everyone's presence to the server; SyncRoom's
 *      fix sends only your own. Messages received per cursor update, stock vs fixed.
 *   C. Idle presence traffic (the heartbeat) per person per minute, stock vs fixed, plus bytes.
 *
 * Real-browser presence measurements (cursor-move latency, typing/drag traffic with and
 * without the throttle) live in e2e/bench/week3.browser.ts.
 * Prerequisite: `npm run build`.
 */
import * as Y from 'yjs';
import { Run } from './report.js';
import { getJson, sleep, startLatencyProxy, startSyncRoom, waitFor, type Service } from './proc.js';
import { YjsClient } from './clients.js';
import { fmt, fmtCI, meanCI, summarizeLatency, type LatencySummary } from './stats.js';
import { dotWhiskerChart } from './charts.js';

const SEED = 2026;
const QUICK = process.argv.includes('--quick');
const WAN = { delayMs: 25, jitterMs: 5 };

interface Metrics {
  awarenessMessagesIn: number;
  awarenessBytesIn: number;
  awarenessMessagesOut: number;
  awarenessBytesOut: number;
  bytesIn: number;
  messagesIn: number;
}

interface Cell {
  network: 'loopback' | 'wan';
  roomSize: number;
  presence: LatencySummary;
  edit: LatencySummary;
  bytesPerCursorUpdate: number;
  fanoutBytesPerCursorUpdate: number;
}

async function measure(port: number, metricsPort: number, size: number, ops: number, warmup: number, gapMs: number, stockAwareness = false) {
  const wsBase = `ws://127.0.0.1:${port}/ws`;
  const room = `w3-${size}-${Math.random().toString(36).slice(2, 8)}`;
  const clients = Array.from({ length: size }, () => new YjsClient(wsBase, room, { stockAwareness }));
  await Promise.all(clients.map((c) => c.ready()));
  const writer = clients[0]!;
  writer.provider.awareness.setLocalStateField('user', { name: 'Writer', color: '#2a78d6', colorLight: '#2a78d633' });
  await sleep(300);

  const total = ops + warmup;
  const cursorSentAt: number[] = [];
  const editSentAt: number[] = [];
  const presence: number[] = [];
  const edit: number[] = [];
  const presenceSeen = new Array<number>(size).fill(-1);
  const editCount = new Array<number>(size).fill(0);
  const wid = writer.doc.clientID;

  clients.slice(1).forEach((c, i) => {
    const idx = i + 1;
    c.provider.awareness.on('change', () => {
      const seq = (c.provider.awareness.getStates().get(wid) as { cursor?: { seq?: number } } | undefined)?.cursor?.seq;
      if (typeof seq === 'number' && seq > presenceSeen[idx]!) {
        presenceSeen[idx] = seq;
        if (seq >= warmup) presence.push(performance.now() - cursorSentAt[seq]!);
      }
    });
    c.ytext.observe((e) => {
      if (e.transaction.local) return;
      const k = editCount[idx]!++;
      if (k >= warmup) edit.push(performance.now() - editSentAt[k]!);
    });
  });

  const before = await getJson<Metrics>(`http://127.0.0.1:${metricsPort}/api/metrics`);
  for (let k = 0; k < total; k++) {
    // A realistic cursor payload: two Yjs relative positions (+ a sequence number to match it up).
    const len = writer.ytext.length;
    const rel = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(writer.ytext, (k * 7) % Math.max(1, len)));
    cursorSentAt[k] = performance.now();
    writer.provider.awareness.setLocalStateField('cursor', { anchor: rel, head: rel, seq: k });
    await sleep(gapMs / 2);
    editSentAt[k] = performance.now();
    writer.insert(writer.ytext.length, 'x');
    await sleep(gapMs / 2);
  }
  const ok = await waitFor(
    () => presenceSeen.slice(1).every((s) => s >= total - 1) && editCount.slice(1).every((c) => c >= total),
    15000,
  );
  const after = await getJson<Metrics>(`http://127.0.0.1:${metricsPort}/api/metrics`);
  clients.forEach((c) => c.close());
  if (!ok) throw new Error(`presence bench: not everything arrived (size ${size})`);
  const awIn = after.awarenessMessagesIn - before.awarenessMessagesIn;
  return {
    presence,
    edit,
    /** Presence messages the server RECEIVED per cursor update sent (1 = no echoes). */
    upstreamMessagesPerCursorUpdate: awIn / total,
    bytesPerCursorUpdate: (after.awarenessBytesIn - before.awarenessBytesIn) / awIn,
    fanoutBytesPerCursorUpdate: (after.awarenessBytesOut - before.awarenessBytesOut) / awIn,
  };
}

async function idleTraffic(seconds: number, people: number, stockAwareness: boolean) {
  const srv = await startSyncRoom();
  const clients = Array.from({ length: people }, () => new YjsClient(`ws://127.0.0.1:${srv.port}/ws`, 'idle-room', { stockAwareness }));
  await Promise.all(clients.map((c) => c.ready()));
  clients.forEach((c, i) => c.provider.awareness.setLocalStateField('user', { name: `P${i}`, color: '#2a78d6' }));
  await sleep(1000);
  const before = await getJson<Metrics>(`http://127.0.0.1:${srv.port}/api/metrics`);
  await sleep(seconds * 1000);
  const after = await getJson<Metrics>(`http://127.0.0.1:${srv.port}/api/metrics`);
  clients.forEach((c) => c.close());
  await srv.stop();
  const msgs = after.awarenessMessagesIn - before.awarenessMessagesIn;
  const bytes = after.awarenessBytesIn - before.awarenessBytesIn;
  return {
    stockAwareness,
    seconds,
    people,
    messagesPerPersonPerMin: (msgs / people) * (60 / seconds),
    bytesPerPersonPerMin: (bytes / people) * (60 / seconds),
    fanoutBytesPerMin: (after.awarenessBytesOut - before.awarenessBytesOut) * (60 / seconds),
  };
}

async function main() {
  const run = await Run.create(3, 'presence', `Week 3: presence (cursor) latency and wire cost${QUICK ? ' (quick)' : ''}`);
  run.text(
    'Every server in its own process; headless clients share one benchmark process. ' +
      'The writer alternates a cursor update and a one-character edit every 10 ms, so presence and document traffic are measured under identical conditions.',
  );

  const OPS = QUICK ? 60 : 200;
  const WARM = 20;
  const GAP = 20;
  const cells: Cell[] = [];
  const plan: [Cell['network'], number][] = QUICK
    ? [
        ['loopback', 2],
        ['loopback', 10],
        ['wan', 2],
      ]
    : [
        ['loopback', 2],
        ['loopback', 10],
        ['loopback', 50],
        ['wan', 2],
        ['wan', 10],
      ];
  for (const [network, size] of plan) {
    const srv = await startSyncRoom({ MAX_CONNS_PER_ROOM: '200' });
    let proxy: Service | null = null;
    if (network === 'wan') proxy = await startLatencyProxy(srv.port, WAN.delayMs, WAN.jitterMs);
    const r = await measure(proxy?.port ?? srv.port, srv.port, size, OPS, WARM, GAP);
    await proxy?.stop();
    await srv.stop();
    const cell: Cell = {
      network,
      roomSize: size,
      presence: summarizeLatency(r.presence, SEED),
      edit: summarizeLatency(r.edit, SEED),
      bytesPerCursorUpdate: r.bytesPerCursorUpdate,
      fanoutBytesPerCursorUpdate: r.fanoutBytesPerCursorUpdate,
    };
    cells.push(cell);
    console.log(
      `  ${network.padEnd(8)} size ${String(size).padStart(2)}: cursor p50 ${fmt(cell.presence.p50)} p95 ${fmt(cell.presence.p95)} | edit p50 ${fmt(cell.edit.p50)} p95 ${fmt(cell.edit.p95)} ms`,
    );
  }

  run.heading('A. Presence latency: cursor update → visible to everyone else');
  run.text(
    `One writer, ${OPS} cursor updates + ${OPS} edits (after ${WARM} warm-up of each), interleaved ${GAP / 2} ms apart. Samples = updates × receivers. ` +
      '**Baseline:** the document-edit latency measured in the same run from the same writer. ' +
      `"wan" = every connection through a proxy adding ${WAN.delayMs} ± ${WAN.jitterMs} ms each way.`,
  );
  await run.table(
    'presence_latency',
    ['Network', 'Room size', 'n', 'cursor p50 ms', 'cursor p50 95% CI', 'cursor p95 ms', 'cursor p95 95% CI', 'edit (baseline) p50 ms', 'edit p50 95% CI', 'edit p95 ms', 'bytes up / cursor update', 'server bytes out / cursor update'],
    cells.map((c) => [
      c.network,
      c.roomSize,
      c.presence.n,
      fmt(c.presence.p50, 3),
      fmtCI(c.presence.p50CI, 3),
      fmt(c.presence.p95, 3),
      fmtCI(c.presence.p95CI, 3),
      fmt(c.edit.p50, 3),
      fmtCI(c.edit.p50CI, 3),
      fmt(c.edit.p95, 3),
      fmt(c.bytesPerCursorUpdate, 0),
      fmt(c.fanoutBytesPerCursorUpdate, 0),
    ]),
  );
  const loop = cells.filter((c) => c.network === 'loopback');
  for (const q of ['p50', 'p95'] as const) {
    await run.chart(
      `presence_${q}_by_room_size`,
      dotWhiskerChart({
        title: `Cursor vs edit latency ${q} by room size (loopback)`,
        subtitle: 'Point = estimate, whisker = 95% bootstrap CI',
        xLabel: 'People in the room',
        yLabel: `${q} latency (ms)`,
        categories: loop.map((c) => String(c.roomSize)),
        series: [
          { name: 'Cursor update', slot: 1, values: loop.map((c) => ({ v: c.presence[q], lo: c.presence[`${q}CI`].lo, hi: c.presence[`${q}CI`].hi })) },
          { name: 'Document edit (baseline)', slot: 2, values: loop.map((c) => ({ v: c.edit[q], lo: c.edit[`${q}CI`].lo, hi: c.edit[`${q}CI`].hi })) },
        ],
        unit: ' ms',
      }),
      `Cursor-update latency vs document-edit latency (${q}), loopback.`,
    );
  }

  // ------------------------------------------------------------------ B. echo amplification
  const ECHO_OPS = QUICK ? 40 : 100;
  const echoSizes = QUICK ? [2, 10] : [2, 10, 50];
  const echo: { size: number; stock: number; fixed: number }[] = [];
  for (const size of echoSizes) {
    const row = { size, stock: 0, fixed: 0 };
    for (const stock of [true, false]) {
      const srv = await startSyncRoom({ MAX_CONNS_PER_ROOM: '200' });
      const r = await measure(srv.port, srv.port, size, ECHO_OPS, 0, GAP, stock);
      await srv.stop();
      row[stock ? 'stock' : 'fixed'] = r.upstreamMessagesPerCursorUpdate;
    }
    echo.push(row);
    console.log(`  echo size ${size}: stock ${fmt(row.stock, 2)} vs fixed ${fmt(row.fixed, 2)} upstream msgs per cursor update`);
  }
  run.heading('B. Presence echo: stock y-websocket vs SyncRoom fix');
  run.text(
    'Stock y-websocket re-sends every presence update it *receives* back to the server, so one cursor move by one person arrives at the server once from them and once more from every other person. ' +
      'SyncRoom replaces that handler so a client only sends its own presence (`client/src/lib/awarenessEcho.ts`). ' +
      `Measured: presence messages the server receives per cursor update (${ECHO_OPS} updates; deterministic counts, so no CI). **Baseline:** stock y-websocket.`,
  );
  await run.table(
    'presence_echo',
    ['People in room', 'stock y-websocket (baseline)', 'SyncRoom (own presence only)', 'reduction'],
    echo.map((e) => [e.size, fmt(e.stock, 2), fmt(e.fixed, 2), `${fmt(e.stock / e.fixed, 1)}×`]),
  );

  // ------------------------------------------------------------------ C. idle traffic
  const IDLE_S = QUICK ? 20 : 65;
  const IDLE_PEOPLE = 10;
  const REPS = QUICK ? 1 : 3;
  const idleRuns: Awaited<ReturnType<typeof idleTraffic>>[] = [];
  for (let i = 0; i < REPS; i++) {
    idleRuns.push(await idleTraffic(IDLE_S, IDLE_PEOPLE, false));
    idleRuns.push(await idleTraffic(IDLE_S, IDLE_PEOPLE, true));
  }
  const pick = (stock: boolean) => idleRuns.filter((r) => r.stockAwareness === stock);
  const idleMsgs = meanCI(pick(false).map((r) => r.messagesPerPersonPerMin));
  const idleBytes = meanCI(pick(false).map((r) => r.bytesPerPersonPerMin));
  const stockMsgs = meanCI(pick(true).map((r) => r.messagesPerPersonPerMin));
  const stockBytes = meanCI(pick(true).map((r) => r.bytesPerPersonPerMin));
  run.heading('C. Idle presence traffic (the awareness heartbeat)');
  run.text(
    `${IDLE_PEOPLE} people in a room doing nothing for ${IDLE_S} s, repeated ${REPS}× per variant (alternating). Each client re-announces its presence about every 15 s so others know it is still there ` +
      '(states expire after 30 s without one). **Baseline:** stock y-websocket (with echoes).',
  );
  await run.table(
    'idle_presence',
    ['Variant', 'presence msgs / person / min', '95% CI', 'presence bytes up / person / min', '95% CI'],
    [
      ['SyncRoom (own presence only)', fmt(idleMsgs.mean, 2), fmtCI(idleMsgs, 2), fmt(idleBytes.mean, 0), fmtCI(idleBytes, 0)],
      ['stock y-websocket (baseline)', fmt(stockMsgs.mean, 2), fmtCI(stockMsgs, 2), fmt(stockBytes.mean, 0), fmtCI(stockBytes, 0)],
    ],
  );
  run.set('presenceEcho', echo);
  run.set('presenceLatency', cells);
  run.set('idleTraffic', idleRuns);

  const c2 = cells.find((c) => c.network === 'loopback' && c.roomSize === 2)!;
  run.headline(
    `Cursor update, 2 people (loopback): p50 ${fmt(c2.presence.p50, 2)} ms (95% CI ${fmtCI(c2.presence.p50CI, 2)}), p95 ${fmt(c2.presence.p95, 2)} ms; document-edit baseline p50 ${fmt(c2.edit.p50, 2)} ms`,
  );
  const big = loop.at(-1)!;
  run.headline(`${big.roomSize}-person room: cursor p95 ${fmt(big.presence.p95, 2)} ms (95% CI ${fmtCI(big.presence.p95CI, 2)}) vs edit p95 ${fmt(big.edit.p95, 2)} ms`);
  const w2 = cells.find((c) => c.network === 'wan' && c.roomSize === 2);
  if (w2) run.headline(`Simulated 25±5 ms network, 2 people: cursor p50 ${fmt(w2.presence.p50, 1)} ms vs edit p50 ${fmt(w2.edit.p50, 1)} ms`);
  run.headline(
    `A cursor update is ${fmt(c2.bytesPerCursorUpdate, 0)} bytes; an idle person costs ${fmt(idleMsgs.mean, 1)} presence messages/min (95% CI ${fmtCI(idleMsgs, 1)}) vs ${fmt(stockMsgs.mean, 1)} with stock y-websocket`,
  );
  const e50 = echo.at(-1)!;
  run.headline(`Presence echo fix: ${fmt(e50.fixed, 2)} vs ${fmt(e50.stock, 2)} server-received messages per cursor move in a ${e50.size}-person room (${fmt(e50.stock / e50.fixed, 0)}× less)`);
  await run.finish();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
