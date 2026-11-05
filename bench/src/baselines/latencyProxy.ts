/**
 * Network-delay simulator: a WebSocket proxy that holds every message for
 * DELAY_MS ± JITTER_MS before forwarding it, in both directions.
 *
 * On one laptop the "network" is ~0.1 ms, so two people essentially never type within one
 * round-trip of each other, and concurrency bugs stay hidden. Real users are tens of ms from
 * the server. Putting this proxy between clients and server recreates that window, for every
 * system under test alike (CRDT, naive, raw relay).
 *
 * Messages in one direction are delivered in FIFO order even with jitter (like TCP):
 * a message is never delivered before the one sent ahead of it.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket, type RawData } from 'ws';

const target = Number(process.env.TARGET_PORT);
const delay = Number(process.env.DELAY_MS ?? 25);
const jitter = Number(process.env.JITTER_MS ?? 0);
if (!target) throw new Error('TARGET_PORT required');

let seed = 987654321;
const rand = () => {
  // xorshift32: deterministic jitter so runs are repeatable
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 4294967296;
};

function delayedPipe(to: () => WebSocket | null) {
  let lastAt = 0;
  return (data: RawData, isBinary: boolean) => {
    const now = performance.now();
    const at = Math.max(lastAt, now + delay + (rand() * 2 - 1) * jitter);
    lastAt = at;
    setTimeout(() => {
      const ws = to();
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(data, { binary: isBinary });
    }, at - now);
  };
}

const server = http.createServer((_req, res) => {
  res.statusCode = 404;
  res.end();
});
const wss = new WebSocketServer({ server });

wss.on('connection', (client, req) => {
  const upstream = new WebSocket(`ws://127.0.0.1:${target}${req.url ?? '/'}`);
  const pending: [RawData, boolean][] = [];
  const toServer = delayedPipe(() => upstream);
  const toClient = delayedPipe(() => client);

  client.on('message', (d, b) => (upstream.readyState === WebSocket.OPEN ? toServer(d, b) : pending.push([d, b])));
  upstream.on('open', () => pending.splice(0).forEach(([d, b]) => toServer(d, b)));
  upstream.on('message', toClient);
  // Closing is also delayed, so a close never overtakes data still "in flight".
  client.on('close', () => setTimeout(() => upstream.close(), delay + jitter + 1));
  upstream.on('close', (code) => setTimeout(() => client.close(code >= 1000 && code < 5000 && code !== 1005 && code !== 1006 ? code : 1000), delay + jitter + 1));
  upstream.on('error', () => client.terminate());
  client.on('error', () => upstream.terminate());
});

server.listen(Number(process.env.PORT ?? 0), '127.0.0.1', () => {
  console.log(JSON.stringify({ msg: 'latency proxy listening', port: (server.address() as AddressInfo).port, delay, jitter }));
});
process.on('SIGTERM', () => process.exit(0));
