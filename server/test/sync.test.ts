import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { STARTER_CODE, startServer, type RunningServer } from '../src/server.js';
import { connectClient, waitFor, waitSynced, type TestClient } from './helpers.js';

let srv: RunningServer;
let clients: TestClient[] = [];
let n = 0;
const room = () => `test-room-${process.pid}-${++n}`;
const join = (roomId: string, opts?: { connect?: boolean }) => {
  const c = connectClient(srv.wsUrl, roomId, opts);
  clients.push(c);
  return c;
};

beforeEach(async () => {
  srv = await startServer({ port: 0, host: '127.0.0.1', logLevel: 'silent', staticDir: null });
});
afterEach(async () => {
  clients.forEach((c) => c.destroy());
  clients = [];
  await srv.close();
});

describe('Yjs sync over WebSockets', () => {
  it('a new room starts with the starter code exactly once, even when two people join at once', async () => {
    const id = room();
    const [a, b] = [join(id), join(id)];
    await Promise.all([waitSynced(a), waitSynced(b)]);
    await waitFor(() => a.text.toString() === b.text.toString());
    expect(a.text.toString()).toBe(STARTER_CODE);
    expect(srv.rooms.get(id)?.text).toBe(STARTER_CODE);
  });

  it("propagates one person's edit to the other", async () => {
    const id = room();
    const [a, b] = [join(id), join(id)];
    await Promise.all([waitSynced(a), waitSynced(b)]);
    a.text.insert(0, 'x = 1\n');
    await waitFor(() => b.text.toString().startsWith('x = 1\n'), 2000, 'edit to reach B');
    expect(b.text.toString()).toBe(a.text.toString());
  });

  it('two people typing at the same position at the same time both keep their text', async () => {
    const id = room();
    const [a, b] = [join(id), join(id)];
    await Promise.all([waitSynced(a), waitSynced(b)]);
    // Both inserts happen before either can see the other's: truly concurrent.
    a.text.insert(0, 'AAAA');
    b.text.insert(0, 'BBBB');
    await waitFor(() => a.text.toString() === b.text.toString() && a.text.length === STARTER_CODE.length + 8);
    const final = a.text.toString();
    expect(final).toContain('AAAA');
    expect(final).toContain('BBBB');
    expect(final.endsWith(STARTER_CODE)).toBe(true);
  });

  it('a late joiner receives the full current document', async () => {
    const id = room();
    const a = join(id);
    await waitSynced(a);
    a.text.delete(0, a.text.length);
    a.text.insert(0, 'print("late joiner sees this")\n');
    await waitFor(() => srv.rooms.get(id)?.text === a.text.toString());
    const late = join(id);
    await waitSynced(late);
    expect(late.text.toString()).toBe('print("late joiner sees this")\n');
  });

  it('edits made while disconnected merge cleanly on reconnect (no loss, no duplication)', async () => {
    const id = room();
    const [a, b] = [join(id), join(id)];
    await Promise.all([waitSynced(a), waitSynced(b)]);

    a.provider.disconnect();
    a.text.insert(0, '# offline edit by A\n');
    b.text.insert(b.text.length, '# online edit by B\n');
    await waitFor(() => srv.rooms.get(id)?.text.includes('online edit by B') ?? false);

    a.provider.connect();
    await waitFor(() => a.text.toString() === b.text.toString(), 3000, 'convergence after reconnect');
    const final = a.text.toString();
    expect(final.match(/offline edit by A/g)).toHaveLength(1);
    expect(final.match(/online edit by B/g)).toHaveLength(1);
  });

  it('presence: others see my awareness state, and it disappears when I disconnect', async () => {
    const id = room();
    const [a, b] = [join(id), join(id)];
    await Promise.all([waitSynced(a), waitSynced(b)]);
    a.provider.awareness.setLocalStateField('user', { name: 'Ada', color: '#f00' });
    const aId = a.doc.clientID;
    await waitFor(() => b.provider.awareness.getStates().get(aId)?.user?.name === 'Ada', 2000, 'presence to arrive');
    a.provider.disconnect();
    await waitFor(() => !b.provider.awareness.getStates().has(aId), 2000, 'presence removal');
    // Presence is never written into the document itself.
    expect(srv.rooms.get(id)?.text).not.toContain('Ada');
  });
});

describe('connection safety', () => {
  it('rejects upgrades with an invalid room id', async () => {
    const ws = new WebSocket(`${srv.wsUrl}/bad%20id`);
    const status = await new Promise<number>((resolve) => {
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.on('open', () => resolve(101));
    });
    expect(status).toBe(400);
  });

  it('rejects upgrades on paths other than /ws/', async () => {
    const ws = new WebSocket(srv.wsUrl.replace('/ws', '/other') + '/abc');
    const status = await new Promise<number>((resolve) => {
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.on('open', () => resolve(101));
    });
    expect(status).toBe(404);
  });

  it('closes a client that sends garbage, and the room keeps working', async () => {
    const id = room();
    const a = join(id);
    await waitSynced(a);
    const raw = new WebSocket(`${srv.wsUrl}/${id}`);
    await new Promise((r) => raw.on('open', r));
    const code = await new Promise<number>((resolve) => {
      raw.on('close', (c) => resolve(c));
      raw.send(Buffer.from([0, 7, 255, 255, 255, 255, 255]), { binary: true }); // sync msg, bogus sub-type
    });
    expect(code).toBe(1007);
    const b = join(id);
    await waitSynced(b);
    a.text.insert(0, 'still alive ');
    await waitFor(() => b.text.toString().startsWith('still alive '));
  });

  it('enforces the per-room connection cap with close code 4429', async () => {
    await srv.close();
    srv = await startServer({ port: 0, host: '127.0.0.1', logLevel: 'silent', staticDir: null, maxConnsPerRoom: 2 });
    const id = room();
    await Promise.all([waitSynced(join(id)), waitSynced(join(id))]);
    const third = new WebSocket(`${srv.wsUrl}/${id}`);
    const code = await new Promise<number>((resolve) => third.on('close', (c) => resolve(c)));
    expect(code).toBe(4429);
  });

  it('enforces the Origin allow-list when configured', async () => {
    await srv.close();
    srv = await startServer({
      port: 0,
      host: '127.0.0.1',
      logLevel: 'silent',
      staticDir: null,
      allowedOrigins: ['https://syncroom.example'],
    });
    const status = (origin: string) =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(`${srv.wsUrl}/origin-room`, { headers: { Origin: origin } });
        ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ws.on('open', () => {
          ws.close();
          resolve(101);
        });
      });
    expect(await status('https://evil.example')).toBe(403);
    expect(await status('https://syncroom.example')).toBe(101);
  });

  it('a tab that outlives its room (evicted, then re-created) reconnects without duplicating the starter code', async () => {
    await srv.close();
    srv = await startServer({ port: 0, host: '127.0.0.1', logLevel: 'silent', staticDir: null, roomIdleTtlMs: 30 });
    const id = room();
    const a = join(id);
    await waitSynced(a);
    a.text.insert(a.text.length, 'kept = True\n');
    await waitFor(() => srv.rooms.get(id)?.text.includes('kept = True') ?? false);

    a.provider.disconnect(); // tab still open, but the room empties...
    await waitFor(() => !srv.rooms.has(id), 2000, 'eviction'); // ...and is dropped from memory

    a.provider.connect(); // the room is re-created with a fresh seed, then merged with A's copy
    await waitFor(() => srv.rooms.get(id)?.text === a.text.toString() && a.provider.synced, 3000, 'resync');
    const text = a.text.toString();
    expect(text.split('Welcome to SyncRoom').length - 1).toBe(1); // exactly one starter
    expect(text).toContain('kept = True'); // and A's edit was restored to the server
  });

  it('evicts a room from memory after it has been empty for the idle TTL', async () => {
    await srv.close();
    srv = await startServer({ port: 0, host: '127.0.0.1', logLevel: 'silent', staticDir: null, roomIdleTtlMs: 50 });
    const id = room();
    const a = join(id);
    await waitSynced(a);
    expect(srv.rooms.has(id)).toBe(true);
    a.destroy();
    clients = clients.filter((c) => c !== a);
    await waitFor(() => !srv.rooms.has(id), 2000, 'eviction');
  });
});
