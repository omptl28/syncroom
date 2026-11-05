/**
 * Week 5: rooms survive restarts (Postgres), reconnecting clients merge cleanly, history is
 * batched and compacted. Needs the dev Postgres (`npm run services:up`); skipped otherwise.
 */
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import * as Y from 'yjs';
import { startServer, metrics, STARTER_CODE, type RunningServer } from '../src/server.js';
import { PostgresStore } from '../src/persistence/RoomStore.js';
import { connectClient, waitFor, waitSynced, type TestClient } from './helpers.js';

const DB = process.env.TEST_DATABASE_URL ?? 'postgres://syncroom:syncroom-dev@127.0.0.1:5433/syncroom';
const dbUp = await (async () => {
  const c = new pg.Client({ connectionString: DB, connectionTimeoutMillis: 2000 });
  try {
    await c.connect();
    await c.end();
    return true;
  } catch {
    return false;
  }
})();

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });

const clients: TestClient[] = [];
const join = (srv: RunningServer, room: string) => {
  const c = connectClient(srv.wsUrl, room);
  clients.push(c);
  return c;
};
const room = (name: string) => `persist-${name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const start = (port: number, extra: Parameters<typeof startServer>[0] = {}) =>
  startServer({ port, host: '127.0.0.1', logLevel: 'silent', staticDir: null, databaseUrl: DB, sandbox: 'off', ...extra });

describe.skipIf(!dbUp)('persistence (Postgres)', () => {
  afterAll(() => clients.forEach((c) => c.destroy()));

  it('a room’s code survives a server restart', async () => {
    const port = await freePort();
    const id = room('restart');
    let srv = await start(port);
    const a = join(srv, id);
    await waitSynced(a);
    a.text.insert(a.text.length, 'saved = "across restarts"\n');
    await waitFor(() => srv.rooms.get(id)?.text.includes('across restarts') ?? false);
    await srv.close(); // graceful: flushes + compacts

    srv = await start(port);
    const b = join(srv, id);
    await waitSynced(b);
    expect(b.text.toString()).toBe(STARTER_CODE + 'saved = "across restarts"\n');
    await srv.close();
  });

  it('an open tab reconnects to the restarted server: offline edits and others’ edits both survive, nothing duplicated', async () => {
    const port = await freePort();
    const id = room('reconnect');
    let srv = await start(port);
    const a = join(srv, id);
    await waitSynced(a);
    a.text.insert(a.text.length, '# A before restart\n');
    await waitFor(() => srv.rooms.get(id)?.text.includes('A before restart') ?? false);
    await srv.close();

    // Server is down: A keeps typing (the provider is retrying in the background).
    a.text.insert(a.text.length, '# A while server was down\n');

    srv = await start(port);
    const b = join(srv, id); // B joins the restarted server and edits too
    await waitSynced(b);
    b.text.insert(0, '# B after restart\n');

    await waitFor(() => a.provider.synced && a.text.toString() === b.text.toString(), 10000, 'A to reconnect and converge');
    const text = a.text.toString();
    for (const line of ['# A before restart', '# A while server was down', '# B after restart']) {
      expect(text.split(line).length - 1).toBe(1);
    }
    expect(text.split('Welcome to SyncRoom').length - 1).toBe(1);
    await srv.close();
  }, 30000);

  it('batches many quick edits into few database rows', async () => {
    const port = await freePort();
    const id = room('batch');
    const srv = await start(port, { persistDebounceMs: 50, compactEvery: 10_000 });
    const a = join(srv, id);
    await waitSynced(a);
    const before = { rows: metrics.persistRowsWritten, updates: metrics.persistUpdatesWritten };
    for (let i = 0; i < 200; i++) a.text.insert(a.text.length, 'x'); // 200 separate updates
    await waitFor(() => srv.rooms.get(id)?.text.endsWith('x'.repeat(200)) ?? false);
    await srv.rooms.flush(id);
    const rows = metrics.persistRowsWritten - before.rows;
    const updates = metrics.persistUpdatesWritten - before.updates;
    expect(updates).toBe(200);
    expect(rows).toBeLessThan(20);
    await srv.close();
  });

  it('compaction keeps the history short without changing the document', async () => {
    const port = await freePort();
    const id = room('compact');
    let srv = await start(port, { persistDebounceMs: 1, persistMaxPending: 1, compactEvery: 5 });
    const a = join(srv, id);
    await waitSynced(a);
    for (let i = 0; i < 40; i++) {
      a.text.insert(a.text.length, `line ${i}\n`);
      await new Promise((r) => setTimeout(r, 5));
    }
    await waitFor(() => srv.rooms.get(id)?.text.includes('line 39') ?? false);
    await srv.rooms.flush(id);
    const rows = await srv.store.rowCount(id);
    expect(rows).toBeLessThanOrEqual(6);
    const expected = srv.rooms.get(id)!.text;
    await srv.close();

    srv = await start(port);
    const b = join(srv, id);
    await waitSynced(b);
    expect(b.text.toString()).toBe(expected);
    await srv.close();
  });

  it('compaction never drops rows another instance wrote (merges instead of overwriting)', async () => {
    const store = await PostgresStore.connect(DB);
    const id = room('merge');
    const seed = new Y.Doc();
    seed.getText('code').insert(0, 'base\n');
    await store.create(id, Y.encodeStateAsUpdate(seed));
    // "Instance 2" appends an update that "instance 1" never saw.
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(seed));
    const before = Y.encodeStateVector(other);
    other.getText('code').insert(5, 'from instance 2\n');
    await store.append(id, Y.encodeStateAsUpdate(other, before));
    // "Instance 1" compacts with only its own (older) state.
    await store.compact(id, Y.encodeStateAsUpdate(seed));
    const rows = (await store.load(id))!;
    expect(rows).toHaveLength(1);
    const check = new Y.Doc();
    Y.applyUpdate(check, rows[0]!);
    expect(check.getText('code').toString()).toBe('base\nfrom instance 2\n');
    await store.close();
  });

  it('two people opening the same brand-new room at the same moment get one seed, one room row', async () => {
    const port = await freePort();
    const id = room('race');
    const srv = await start(port);
    const [a, b] = [join(srv, id), join(srv, id)];
    await Promise.all([waitSynced(a), waitSynced(b)]);
    expect(a.text.toString()).toBe(STARTER_CODE);
    expect(b.text.toString()).toBe(STARTER_CODE);
    await srv.close();
  });
});
