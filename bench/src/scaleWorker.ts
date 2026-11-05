/**
 * Child process for the week-6 scale benchmark: runs a SHARE of a big room's clients, so
 * hundreds of clients don't all compete for one benchmark event loop.
 *
 * Each edit is a token  ‹w<writer>.<seq>@<send time, ms since epoch>›  appended to the shared text.
 * Clocks agree because all processes are on one machine (performance.timeOrigin + now()).
 * Receivers parse tokens out of each remote insert and record (receive time − send time).
 *
 * Protocol (stdin/stdout, one JSON per line):
 *   env: WS_BASE, ROOM, CLIENTS, WRITERS, RATE (edits/s per writer), DURATION_MS, RECORDERS, WORKER
 *   → {"ready":true}      once all clients are synced
 *   ← "go"                start typing
 *   → {"typed":true, sent} when this worker's writers are done
 *   ← "settle <N>"        N = edits sent by ALL workers; wait until every client has them all
 *   → {"done":true, samples, received, settled, hashes}
 */
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { YjsClient } from './clients.js';
import { sleep, waitFor } from './proc.js';

const env = (k: string, d?: string) => process.env[k] ?? d ?? '';
const WS_BASE = env('WS_BASE');
const ROOM = env('ROOM');
const CLIENTS = Number(env('CLIENTS'));
const WRITERS = Number(env('WRITERS'));
const RATE = Number(env('RATE', '5'));
const DURATION = Number(env('DURATION_MS', '15000'));
const RECORDERS = Number(env('RECORDERS', '20'));
const WORKER = env('WORKER', '0');

const abs = () => performance.timeOrigin + performance.now();
const TOKEN = /‹w([\w-]+)\.(\d+)@([\d.]+)›/g;

const clients = Array.from({ length: CLIENTS }, () => new YjsClient(WS_BASE, ROOM));
const samples: number[] = [];
const received = new Array<number>(CLIENTS).fill(0);
const written = new Array<number>(CLIENTS).fill(0);

await Promise.all(clients.map((c) => c.ready(30000)));
clients.forEach((c, i) => {
  c.ytext.observe((e) => {
    if (e.transaction.local) return;
    const now = abs();
    for (const op of e.delta) {
      if (typeof op.insert !== 'string') continue;
      for (const m of op.insert.matchAll(TOKEN)) {
        received[i]!++;
        if (i < RECORDERS) samples.push(now - Number(m[3]));
      }
    }
  });
});
process.stdout.write(JSON.stringify({ ready: true }) + '\n');

const rl = createInterface({ input: process.stdin });
const lines: string[] = [];
let wake: (() => void) | null = null;
rl.on('line', (l) => {
  lines.push(l);
  wake?.();
});
const nextLine = async () => {
  while (lines.length === 0) await new Promise<void>((r) => (wake = r));
  return lines.shift()!;
};
await nextLine(); // "go"

let sent = 0;
const cpu0 = process.cpuUsage();
const tStart = abs();
const end = tStart + DURATION;
await Promise.all(
  clients.slice(0, WRITERS).map(async (c, w) => {
    // Stagger writers so they don't all fire on the same tick.
    await sleep((w / Math.max(1, WRITERS)) * (1000 / RATE));
    let seq = 0;
    while (abs() < end) {
      c.insert(c.ytext.length, `‹w${WORKER}-${w}.${seq++}@${abs().toFixed(3)}›`);
      sent++;
      written[w]!++;
      await sleep(1000 / RATE);
    }
  }),
);

// Workers without typists still measure over the full window, so every worker's CPU % is comparable.
await sleep(Math.max(0, end - abs()));
const cpu = process.cpuUsage(cpu0);
// How busy THIS client process was while typing: if ~100%, the harness (not the server) is the bottleneck.
const workerCpuPct = ((cpu.user + cpu.system) / 1000 / (abs() - tStart)) * 100;
process.stdout.write(JSON.stringify({ typed: true, sent, workerCpuPct }) + '\n');
const total = Number((await nextLine()).split(' ')[1]);
// Every client must end up with every edit: the ones it received plus the ones it wrote.
const settled = await waitFor(() => received.every((r, i) => r + written[i]! >= total), 30000, 20);
await sleep(300);
const hashes = [...new Set(clients.map((c) => createHash('sha1').update(c.text()).digest('hex')))];
process.stdout.write(JSON.stringify({ done: true, samples, received, settled, hashes }) + '\n');
clients.forEach((c) => c.close());
setTimeout(() => process.exit(0), 200);
