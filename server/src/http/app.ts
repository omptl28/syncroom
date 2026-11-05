import path from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import { generateRoomId, isValidRoomId } from '../rooms/roomId.js';
import type { RoomManager } from '../rooms/RoomManager.js';
import { TEXT_KEY } from '../rooms/Room.js';
import type { Sandbox } from '../sandbox/Sandbox.js';
import { LANGUAGES } from '../sandbox/languages.js';
import { metrics } from '../metrics.js';
import { VERSION, type ServerConfig } from '../config.js';

const startedAt = Date.now();

/**
 * REST API + static file hosting.
 *
 *   GET  /api/health        liveness probe for the hosting platform
 *   POST /api/rooms         create a room, returns { id, url }
 *   GET  /api/rooms/:id     is this room live? how many people are in it?
 *   GET  /api/metrics       counters for debugging and benchmarks
 *   GET  /api/sandbox       can this server run code? which languages? what limits?
 *   GET  /*                 the built React app (SPA fallback to index.html)
 */
export function createApp(rooms: RoomManager, config: ServerConfig, sandbox?: Sandbox): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // exactly one proxy hop (Render/Fly) in front of us

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  const api = express.Router();
  api.use(express.json({ limit: '16kb' }));

  api.get('/health', (_req, res) => {
    res.json({ status: 'ok', version: VERSION, uptimeS: Math.round((Date.now() - startedAt) / 1000), store: rooms.storeKind, ...rooms.stats() });
  });

  api.post('/rooms', (_req, res) => {
    // Creating a room only reserves a fresh unguessable ID. The room is materialized
    // in memory when the first WebSocket joins it.
    let id = generateRoomId();
    while (rooms.has(id)) id = generateRoomId(); // astronomically unlikely, but cheap to guard
    res.status(201).json({ id, url: `/r/${id}` });
  });

  api.get('/rooms/:id', (req, res) => {
    const { id } = req.params;
    if (!isValidRoomId(id)) {
      res.status(400).json({ error: 'invalid room id' });
      return;
    }
    const room = rooms.get(id);
    res.json({
      id,
      active: Boolean(room),
      connections: room?.connectionCount ?? 0,
      docChars: room ? room.doc.getText(TEXT_KEY).length : 0,
    });
  });

  api.get('/sandbox', async (_req, res) => {
    const available = sandbox ? await sandbox.isAvailable() : false;
    res.json({
      available,
      running: sandbox?.running ?? 0,
      queued: sandbox?.queued ?? 0,
      languages: Object.values(LANGUAGES).map(({ id, label, fileName }) => ({ id, label, fileName })),
      limits: sandbox
        ? { timeoutMs: sandbox.limits.timeoutMs, memoryMb: sandbox.limits.memoryMb, cpus: sandbox.limits.cpus, outputBytes: sandbox.limits.outputBytes, network: false }
        : null,
    });
  });

  api.get('/metrics', (_req, res) => {
    const cpu = process.cpuUsage();
    res.json({
      ...metrics,
      ...rooms.stats(),
      memoryRssBytes: process.memoryUsage().rss,
      // Cumulative CPU time of this process (µs): benchmarks diff two samples to get CPU %.
      cpuUserMicros: cpu.user,
      cpuSystemMicros: cpu.system,
    });
  });

  api.use((_req, res) => {
    res.status(404).json({ error: 'not found' });
  });

  app.use('/api', api);

  if (config.staticDir) {
    const staticDir = config.staticDir;
    // Hashed asset files never change, so the browser may cache them for a year.
    app.use('/assets', express.static(path.join(staticDir, 'assets'), { immutable: true, maxAge: '1y' }));
    app.use(express.static(staticDir, { index: false }));
    // SPA fallback: /r/<id> has no file on disk; the React app reads the URL itself.
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res
        .type('text')
        .send('SyncRoom server is running. The web app is not built: run `npm run build`, or use `npm run dev`.');
    });
  }

  return app;
}
