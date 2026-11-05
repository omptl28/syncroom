/**
 * BASELINE 1 (latency floor): a bare WebSocket relay.
 *
 * It forwards every message to everyone else in the same room path and does nothing else:
 * no CRDT, no document, no protocol. Whatever latency SyncRoom adds on top of this is the
 * cost of Yjs encoding, applying and re-broadcasting updates.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

const counters = { messagesIn: 0, bytesIn: 0, messagesOut: 0, bytesOut: 0 };
const rooms = new Map<string, Set<WebSocket>>();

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

wss.on('connection', (ws, req) => {
  const room = req.url ?? '/';
  let peers = rooms.get(room);
  if (!peers) rooms.set(room, (peers = new Set()));
  peers.add(ws);
  ws.on('message', (data, isBinary) => {
    const size = Buffer.isBuffer(data) ? data.length : 0;
    counters.messagesIn++;
    counters.bytesIn += size;
    for (const other of peers!) {
      if (other !== ws && other.readyState === other.OPEN) {
        other.send(data, { binary: isBinary });
        counters.messagesOut++;
        counters.bytesOut += size;
      }
    }
  });
  ws.on('close', () => peers!.delete(ws));
});

server.listen(Number(process.env.PORT ?? 0), process.env.HOST ?? '127.0.0.1', () => {
  console.log(JSON.stringify({ msg: 'raw relay listening', port: (server.address() as AddressInfo).port }));
});
process.on('SIGTERM', () => process.exit(0));
