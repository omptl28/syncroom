import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig, type ServerConfig } from './config.js';
import { createLogger, type Logger } from './log.js';
import { RoomManager } from './rooms/RoomManager.js';
import { createApp } from './http/app.js';
import { attachSyncServer } from './sync/wsServer.js';
import { Sandbox } from './sandbox/Sandbox.js';
import { MemoryStore, PostgresStore, type RoomStore } from './persistence/RoomStore.js';
import { RedisBus } from './scale/RedisBus.js';

export { TEXT_KEY, STARTER_CODE } from './rooms/Room.js';
export { generateRoomId, isValidRoomId } from './rooms/roomId.js';
export { metrics, resetMetrics } from './metrics.js';
export type { ServerConfig } from './config.js';

export interface RunningServer {
  /** e.g. http://127.0.0.1:53211 */
  httpUrl: string;
  /** e.g. ws://127.0.0.1:53211/ws  (append /<roomId>) */
  wsUrl: string;
  port: number;
  rooms: RoomManager;
  sandbox: Sandbox;
  store: RoomStore;
  config: ServerConfig;
  close: () => Promise<void>;
}

/**
 * Builds and starts the whole backend: one HTTP server carrying REST, static files and
 * WebSocket upgrades. Used by the CLI entry point (index.ts), the tests and the benchmarks.
 */
export async function startServer(overrides: Partial<ServerConfig> = {}, logger?: Logger): Promise<RunningServer> {
  const config = loadConfig(overrides);
  const log = logger ?? createLogger(config.logLevel);
  const sandbox = new Sandbox(
    {
      timeoutMs: config.runTimeoutMs,
      memoryMb: config.runMemoryMb,
      cpus: config.runCpus,
      pids: config.runPids,
      outputBytes: config.runOutputBytes,
      tmpfsMb: 16,
    },
    { maxConcurrent: config.maxConcurrentRuns, maxQueued: config.maxQueuedRuns, log, enabled: config.sandbox !== 'off' },
  );
  // Check Docker in the background (never block startup on it) and clear leftovers from a crash.
  void (async () => {
    const available = await sandbox.isAvailable();
    const swept = await sandbox.sweepLeftovers();
    log.info('sandbox status', { available, docker: sandbox.docker, sweptLeftovers: swept });
  })();
  // Explicitly configured storage must work: fail loudly at startup rather than silently losing data.
  const store: RoomStore = config.databaseUrl ? await PostgresStore.connect(config.databaseUrl) : new MemoryStore();
  const bus = config.redisUrl ? await RedisBus.connect(config.redisUrl, config.runTimeoutMs + 15_000, log) : null;
  log.info('room store', { kind: store.kind, multiInstance: Boolean(bus) });
  const rooms = new RoomManager({
    roomIdleTtlMs: config.roomIdleTtlMs,
    maxRooms: config.maxRooms,
    maxBufferedBytes: config.maxBufferedBytes,
    maxAwarenessBytes: config.maxAwarenessBytes,
    sandbox,
    store,
    persistence: { debounceMs: config.persistDebounceMs, maxPending: config.persistMaxPending, compactEvery: config.compactEvery },
    bus,
    log,
  });
  const app = createApp(rooms, config, sandbox);
  const httpServer = http.createServer(app);
  const sync = attachSyncServer(httpServer, rooms, config, log);

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(config.port, config.host, () => resolve());
  });
  const port = (httpServer.address() as AddressInfo).port;
  const shownHost = config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host;
  log.info('server listening', { port, staticDir: config.staticDir });

  return {
    httpUrl: `http://${shownHost}:${port}`,
    wsUrl: `ws://${shownHost}:${port}/ws`,
    port,
    rooms,
    sandbox,
    store,
    config,
    close: async () => {
      sync.close(); // stop accepting + drop sockets (clients will reconnect elsewhere / later)
      await rooms.closeAll(); // save every room
      await bus?.close();
      await store.close();
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
