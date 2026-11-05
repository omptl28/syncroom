/**
 * BASELINE 2 (correctness): naive "send the whole text" syncing, last writer wins.
 *
 * This is what most people build first:
 *   - on every local edit, a client sends its ENTIRE text to the server;
 *   - the server stores it as the truth and forwards it to everyone else;
 *   - a client receiving text replaces its own text with it.
 *
 * It looks fine when one person types at a time. When two people type within one network
 * round-trip of each other, one person's edit overwrites the other's (lost edit), and
 * because each client only hears about *other* people's writes, clients can even end up
 * permanently disagreeing (divergence). Week 2 measures how often both happen, using the
 * exact same workload that SyncRoom's CRDT path gets.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

interface RoomState {
  text: string;
  peers: Set<WebSocket>;
}
const counters = { messagesIn: 0, bytesIn: 0, messagesOut: 0, bytesOut: 0 };
const rooms = new Map<string, RoomState>();

const server = http.createServer((req, res) => {
  if (req.url === '/metrics') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(counters));
    return;
  }
  res.statusCode = 404;
  res.end();
});
const wss = new WebSocketServer({ server });

const send = (ws: WebSocket, payload: string) => {
  if (ws.readyState !== ws.OPEN) return;
  ws.send(payload);
  counters.messagesOut++;
  counters.bytesOut += Buffer.byteLength(payload);
};

wss.on('connection', (ws, req) => {
  const key = req.url ?? '/';
  let room = rooms.get(key);
  if (!room) rooms.set(key, (room = { text: '', peers: new Set() }));
  room.peers.add(ws);
  send(ws, JSON.stringify({ t: 'init', text: room.text }));

  ws.on('message', (data) => {
    const raw = data.toString();
    counters.messagesIn++;
    counters.bytesIn += Buffer.byteLength(raw);
    const msg = JSON.parse(raw) as { t: 'set'; text: string };
    if (msg.t !== 'set') return;
    room!.text = msg.text; // last writer wins
    const out = JSON.stringify({ t: 'set', text: msg.text });
    for (const other of room!.peers) if (other !== ws) send(other, out);
  });
  ws.on('close', () => room!.peers.delete(ws));
});

server.listen(Number(process.env.PORT ?? 0), process.env.HOST ?? '127.0.0.1', () => {
  console.log(JSON.stringify({ msg: 'naive server listening', port: (server.address() as AddressInfo).port }));
});
process.on('SIGTERM', () => process.exit(0));
