import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/** All runtime settings in one place. Every value can be overridden by an environment variable. */
export interface ServerConfig {
  /** TCP port to listen on. 0 means "pick any free port" (used by tests and benchmarks). */
  port: number;
  host: string;
  /** Folder holding the built React app (client/dist). Served as static files when it exists. */
  staticDir: string | null;
  /** How long an empty room stays in memory before it is dropped (ms). Persistence arrives in week 5. */
  roomIdleTtlMs: number;
  /** Hard cap on rooms held in memory at once. */
  maxRooms: number;
  /** Hard cap on simultaneous connections in one room. */
  maxConnsPerRoom: number;
  /** Largest single WebSocket message accepted (bytes). */
  maxMessageBytes: number;
  /** Largest presence (awareness) update accepted (bytes). Presence is tiny; anything bigger is abuse. */
  maxAwarenessBytes: number;
  /** A client whose unsent buffer grows past this is considered stuck and is dropped (bytes). */
  maxBufferedBytes: number;
  /** How often we ping every socket to find dead connections (ms). */
  heartbeatMs: number;
  /** If set, WebSocket upgrades whose Origin header is not in this list are refused. */
  allowedOrigins: string[] | null;
  logLevel: 'debug' | 'info' | 'warn' | 'error' | 'silent';
  /** Code execution: 'auto' = enable if Docker is reachable, 'off' = never run code. */
  sandbox: 'auto' | 'off';
  runTimeoutMs: number;
  runMemoryMb: number;
  runCpus: number;
  runPids: number;
  runOutputBytes: number;
  maxConcurrentRuns: number;
  maxQueuedRuns: number;
  /** Postgres connection string; unset = in-memory store (rooms survive eviction, not restarts). */
  databaseUrl: string | null;
  /** Redis connection string; set it to run several server instances for the same rooms. */
  redisUrl: string | null;
  persistDebounceMs: number;
  persistMaxPending: number;
  compactEvery: number;
}

const here = path.dirname(fileURLToPath(import.meta.url));

function readVersion(): string {
  // Works from both src/ (tsx) and dist/ (compiled): package.json is one level up either way.
  try {
    const pkg = JSON.parse(readFileSync(path.join(here, '..', 'package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export const VERSION = readVersion();

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Env ${name} must be a number, got "${raw}"`);
  return n;
}

export function loadConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const defaultStatic = path.resolve(here, '..', '..', 'client', 'dist');
  const staticFromEnv = process.env.STATIC_DIR;
  const staticDir = staticFromEnv ?? (existsSync(defaultStatic) ? defaultStatic : null);
  const origins = process.env.ALLOWED_ORIGINS;
  const base: ServerConfig = {
    port: int('PORT', 1234),
    host: process.env.HOST ?? '0.0.0.0',
    staticDir: staticDir && existsSync(staticDir) ? staticDir : null,
    roomIdleTtlMs: int('ROOM_IDLE_TTL_MS', 30 * 60 * 1000),
    maxRooms: int('MAX_ROOMS', 1000),
    maxConnsPerRoom: int('MAX_CONNS_PER_ROOM', 100),
    maxMessageBytes: int('MAX_MESSAGE_BYTES', 2 * 1024 * 1024),
    maxAwarenessBytes: int('MAX_AWARENESS_BYTES', 16 * 1024),
    maxBufferedBytes: int('MAX_BUFFERED_BYTES', 8 * 1024 * 1024),
    heartbeatMs: int('HEARTBEAT_MS', 30_000),
    allowedOrigins: origins ? origins.split(',').map((s) => s.trim()).filter(Boolean) : null,
    logLevel: (process.env.LOG_LEVEL as ServerConfig['logLevel']) ?? 'info',
    sandbox: process.env.SANDBOX === 'off' ? 'off' : 'auto',
    runTimeoutMs: int('RUN_TIMEOUT_MS', 10_000),
    runMemoryMb: int('RUN_MEMORY_MB', 256),
    runCpus: int('RUN_CPUS', 1),
    runPids: int('RUN_PIDS', 64),
    runOutputBytes: int('RUN_OUTPUT_BYTES', 64 * 1024),
    maxConcurrentRuns: int('MAX_CONCURRENT_RUNS', 4),
    maxQueuedRuns: int('MAX_QUEUED_RUNS', 16),
    databaseUrl: process.env.DATABASE_URL || null,
    redisUrl: process.env.REDIS_URL || null,
    persistDebounceMs: int('PERSIST_DEBOUNCE_MS', 50),
    persistMaxPending: int('PERSIST_MAX_PENDING', 100),
    compactEvery: int('COMPACT_EVERY', 100),
  };
  return { ...base, ...overrides };
}
