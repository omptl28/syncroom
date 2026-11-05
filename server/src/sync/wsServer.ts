import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { isValidRoomId } from '../rooms/roomId.js';
import { RoomCapacityError, type RoomManager } from '../rooms/RoomManager.js';
import { metrics } from '../metrics.js';
import type { ServerConfig } from '../config.js';
import type { Logger } from '../log.js';

/** WebSocket path prefix. The browser connects to  ws(s)://host/ws/<roomId>. */
export const WS_PATH_PREFIX = '/ws/';

/** Application close code: room is at its connection cap. (4000-4999 are free for apps.) */
export const CLOSE_ROOM_FULL = 4429;

interface AliveSocket extends WebSocket {
  isAlive?: boolean;
}

/**
 * Attaches the sync endpoint to an existing HTTP server.
 *
 * We use `noServer: true` and handle the HTTP "upgrade" event ourselves, so the same port
 * serves the REST API, the static React app, and WebSockets (hosting platforms usually
 * expose exactly one port), and so we can reject bad requests *before* the upgrade.
 */
export function attachSyncServer(
  httpServer: Server,
  rooms: RoomManager,
  config: ServerConfig,
  log: Logger,
): { wss: WebSocketServer; close: () => void } {
  const wss = new WebSocketServer({ noServer: true, maxPayload: config.maxMessageBytes });

  httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const reject = (status: number, reason: string) => {
      metrics.connectionsRejected++;
      socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };

    const url = new URL(req.url ?? '/', 'http://placeholder');
    if (!url.pathname.startsWith(WS_PATH_PREFIX)) return reject(404, 'Not Found');
    const roomId = decodeURIComponent(url.pathname.slice(WS_PATH_PREFIX.length));
    if (!isValidRoomId(roomId)) return reject(400, 'Bad Room Id');

    if (config.allowedOrigins) {
      // Browsers always send Origin on WebSocket upgrades. Checking it stops another
      // website from opening sockets to us from a visitor's browser.
      const origin = req.headers.origin;
      if (!origin || !config.allowedOrigins.includes(origin)) return reject(403, 'Forbidden');
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      let room;
      try {
        room = rooms.getOrCreate(roomId);
      } catch (err) {
        metrics.connectionsRejected++;
        const reason = err instanceof RoomCapacityError ? 'server full' : 'internal error';
        ws.close(1013, reason); // 1013 = "try again later"
        return;
      }
      if (room.connectionCount >= config.maxConnsPerRoom) {
        metrics.connectionsRejected++;
        ws.close(CLOSE_ROOM_FULL, 'room full');
        return;
      }
      metrics.connectionsTotal++;
      const alive = ws as AliveSocket;
      alive.isAlive = true;
      ws.on('pong', () => {
        alive.isAlive = true;
      });
      room.addConnection(ws);
      log.debug('client joined', { room: roomId, conns: room.connectionCount });
    });
  });

  // Heartbeat: TCP can silently die (laptop sleeps, Wi-Fi drops) without a close event.
  // Ping everyone periodically; anyone who did not answer the previous ping is terminated,
  // which fires 'close' -> Room.removeConnection -> their cursor disappears for others.
  const interval = setInterval(() => {
    for (const client of wss.clients) {
      const ws = client as AliveSocket;
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, config.heartbeatMs);
  interval.unref();

  return {
    wss,
    close: () => {
      clearInterval(interval);
      for (const c of wss.clients) c.terminate();
      wss.close();
    },
  };
}
