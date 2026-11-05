/**
 * Week 5: several server instances serve the same room (Redis pub/sub + shared Postgres).
 * Needs the dev services (`npm run services:up`); skipped otherwise.
 */
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { Redis } from 'ioredis';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { startServer, type RunningServer } from '../src/server.js';
import { findDockerBin } from '../src/sandbox/Sandbox.js';
import { MESSAGE_RUN } from '../src/sync/runProtocol.js';
import { sendOnlyOwnAwareness } from '../../client/src/lib/awarenessEcho.js';
import { connectClient, waitFor, waitSynced, type TestClient } from './helpers.js';

const DB = process.env.TEST_DATABASE_URL ?? 'postgres://syncroom:syncroom-dev@127.0.0.1:5433/syncroom';
const REDIS = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6380';
const servicesUp = await (async () => {
  try {
    const c = new pg.Client({ connectionString: DB, connectionTimeoutMillis: 2000 });
    await c.connect();
    await c.end();
    const r = new Redis(REDIS, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2000 });
    await r.connect();
    await r.quit();
    return true;
  } catch {
    return false;
  }
})();
const dockerUp = (() => {
  try {
    execFileSync(findDockerBin(), ['version'], { stdio: 'pipe', timeout: 8000 });
    return true;
  } catch {
    return false;
  }
})();

type Msg = { t: string; [k: string]: unknown };
type RunClient = TestClient & { msgs: Msg[]; send: (m: object) => void };

let s1: RunningServer;
let s2: RunningServer;
const clients: TestClient[] = [];
let n = 0;
const room = () => `scale-${Date.now().toString(36)}-${++n}`;
function join(srv: RunningServer, id: string): RunClient {
  const c = connectClient(srv.wsUrl, id) as RunClient;
  sendOnlyOwnAwareness(c.provider as unknown as Parameters<typeof sendOnlyOwnAwareness>[0]);
  c.msgs = [];
  (c.provider as unknown as { messageHandlers: unknown[] }).messageHandlers[MESSAGE_RUN] = (_e: unknown, d: decoding.Decoder) =>
    c.msgs.push(JSON.parse(decoding.readVarString(d)) as Msg);
  c.send = (m) => {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_RUN);
    encoding.writeVarString(enc, JSON.stringify(m));
    c.provider.ws!.send(encoding.toUint8Array(enc));
  };
  clients.push(c);
  return c;
}

describe.skipIf(!servicesUp)('two server instances, one room', () => {
  beforeAll(async () => {
    const common = { host: '127.0.0.1', logLevel: 'silent' as const, staticDir: null, databaseUrl: DB, redisUrl: REDIS, runTimeoutMs: 4000 };
    // A long write delay proves instances sync through Redis, not through the database.
    s1 = await startServer({ port: 0, ...common, persistDebounceMs: 5000 });
    s2 = await startServer({ port: 0, ...common, persistDebounceMs: 5000 });
  });
  afterAll(async () => {
    clients.forEach((c) => c.destroy());
    await s1.close();
    await s2.close();
  });

  it('people on different instances see each other’s edits, both ways', async () => {
    const id = room();
    const a = join(s1, id);
    const b = join(s2, id);
    await Promise.all([waitSynced(a), waitSynced(b)]);
    a.text.insert(0, '# from instance 1\n');
    await waitFor(() => b.text.toString().includes('# from instance 1'), 3000, 'A→B');
    b.text.insert(b.text.length, '# from instance 2\n');
    await waitFor(() => a.text.toString().includes('# from instance 2'), 3000, 'B→A');
    expect(a.text.toString()).toBe(b.text.toString());
  });

  it('an instance that loads the room late catches up from the other instance (before anything is in the DB)', async () => {
    const id = room();
    const a = join(s1, id);
    await waitSynced(a);
    a.text.insert(0, 'only in instance 1 memory\n'); // persist delay is 5 s: NOT in Postgres yet
    await waitFor(() => s1.rooms.get(id)?.text.includes('only in instance 1') ?? false);
    const b = join(s2, id); // s2 loads from Postgres (stale), then syncs via Redis
    await waitSynced(b);
    await waitFor(() => b.text.toString().includes('only in instance 1 memory'), 3000, 'catch-up via Redis');
  });

  it('presence crosses instances, and disappears when the person leaves', async () => {
    const id = room();
    const a = join(s1, id);
    const b = join(s2, id);
    await Promise.all([waitSynced(a), waitSynced(b)]);
    a.provider.awareness.setLocalStateField('user', { name: 'Ada on 1', color: '#f00' });
    await waitFor(() => b.provider.awareness.getStates().get(a.doc.clientID)?.user?.name === 'Ada on 1', 3000);
    a.provider.disconnect();
    await waitFor(() => !b.provider.awareness.getStates().has(a.doc.clientID), 3000, 'presence removal across instances');
  });

  it('concurrent edits on two instances converge with nothing lost', async () => {
    const id = room();
    const people = [join(s1, id), join(s2, id), join(s1, id), join(s2, id)];
    await Promise.all(people.map((p) => waitSynced(p)));
    for (let r = 0; r < 20; r++) people.forEach((p, i) => p.text.insert(0, `<${i}.${r}>`));
    await waitFor(() => people.every((p) => p.text.toString() === people[0]!.text.toString()), 5000, 'convergence');
    const text = people[0]!.text.toString();
    for (let i = 0; i < 4; i++) for (let r = 0; r < 20; r++) expect(text.split(`<${i}.${r}>`).length - 1).toBe(1);
  });

  it.skipIf(!dockerUp)('a run started on instance 1 streams to people on instance 2; one run per room across instances; stop from instance 2 works', async () => {
    const id = room();
    const a = join(s1, id);
    const b = join(s2, id);
    await Promise.all([waitSynced(a), waitSynced(b)]);
    a.text.delete(0, a.text.length);
    a.text.insert(0, 'import time\nwhile True:\n    print("tick", flush=True)\n    time.sleep(0.2)\n');
    await waitFor(() => b.text.toString().includes('tick'));
    a.send({ t: 'run', by: 'A' });
    await waitFor(() => b.msgs.some((m) => m.t === 'out' && String(m.d).includes('tick')), 15000, 'output on instance 2');
    expect(b.msgs.find((m) => m.t === 'start')!.by).toBe('A');

    b.send({ t: 'run', by: 'B' }); // B is on the OTHER instance: the Redis lock must refuse
    await waitFor(() => b.msgs.some((m) => m.t === 'busy'), 5000);
    expect(b.msgs.find((m) => m.t === 'busy')!.reason).toBe('already-running');

    b.send({ t: 'stop' }); // forwarded to instance 1, which owns the container
    await waitFor(() => a.msgs.some((m) => m.t === 'exit') && b.msgs.some((m) => m.t === 'exit'), 10000, 'stop across instances');
    expect(a.msgs.find((m) => m.t === 'exit')!.reason).toBe('stopped');

    // A latecomer on instance 2 sees the finished run (state mirrored from instance 1).
    const c = join(s2, id);
    await waitSynced(c);
    await waitFor(() => c.msgs.some((m) => m.t === 'snapshot'));
    expect((c.msgs.find((m) => m.t === 'snapshot')!.run as { result: { reason: string } }).result.reason).toBe('stopped');
  }, 40000);
});
