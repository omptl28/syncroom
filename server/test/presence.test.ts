/**
 * Week 3: presence (awareness) on the server: relayed, size-capped, cleaned up, counted.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import WebSocket from 'ws';
import { startServer, metrics, resetMetrics, type RunningServer } from '../src/server.js';
import { MESSAGE_AWARENESS } from '../src/sync/messages.js';
import * as encoding from 'lib0/encoding';
import { connectClient, waitFor, waitSynced, type TestClient } from './helpers.js';
import { refreshPresenceOnReconnect, sendOnlyOwnAwareness } from '../../client/src/lib/awarenessEcho.js';

let srv: RunningServer;
let clients: TestClient[] = [];
let n = 0;
const room = () => `presence-${process.pid}-${++n}`;
const join = (id: string) => {
  const c = connectClient(srv.wsUrl, id);
  clients.push(c);
  return c;
};
const start = async (extra: Parameters<typeof startServer>[0] = {}) => {
  srv = await startServer({ port: 0, host: '127.0.0.1', logLevel: 'silent', staticDir: null, ...extra });
};

beforeEach(async () => {
  resetMetrics();
  await start();
});
afterEach(async () => {
  clients.forEach((c) => c.destroy());
  clients = [];
  await srv.close();
});

/** A raw awareness frame carrying `state` for a fresh client id (bypasses the provider). */
function awarenessFrame(state: Record<string, unknown>): { frame: Buffer; clientId: number } {
  const doc = new Y.Doc();
  const aw = new awarenessProtocol.Awareness(doc);
  aw.setLocalState(state);
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_AWARENESS);
  encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(aw, [doc.clientID]));
  aw.destroy();
  return { frame: Buffer.from(encoding.toUint8Array(enc)), clientId: doc.clientID };
}

describe('presence relay', () => {
  it('a rename reaches the other person without reconnecting', async () => {
    const id = room();
    const [a, b] = [join(id), join(id)];
    await Promise.all([waitSynced(a), waitSynced(b)]);
    a.provider.awareness.setLocalStateField('user', { name: 'Ada', color: '#f00' });
    await waitFor(() => b.provider.awareness.getStates().get(a.doc.clientID)?.user?.name === 'Ada');
    const wsBefore = a.provider.ws;
    a.provider.awareness.setLocalStateField('user', { name: 'Ada Lovelace', color: '#f00' });
    await waitFor(() => b.provider.awareness.getStates().get(a.doc.clientID)?.user?.name === 'Ada Lovelace');
    expect(a.provider.ws).toBe(wsBefore); // same socket: no reconnect
  });

  it("a cursor stored as a relative position stays on the same character when text is inserted above it", async () => {
    const id = room();
    const [a, b] = [join(id), join(id)];
    await Promise.all([waitSynced(a), waitSynced(b)]);
    const target = a.text.toString().indexOf('def greet');
    const rel = Y.createRelativePositionFromTypeIndex(a.text, target);
    a.provider.awareness.setLocalStateField('cursor', { anchor: Y.relativePositionToJSON(rel), head: Y.relativePositionToJSON(rel) });
    await waitFor(() => Boolean(b.provider.awareness.getStates().get(a.doc.clientID)?.cursor));

    b.text.insert(0, '# three\n# new\n# lines\n'); // B edits ABOVE A's cursor
    await waitFor(() => a.text.toString() === b.text.toString());

    const cursor = b.provider.awareness.getStates().get(a.doc.clientID)!.cursor;
    const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(cursor.head), b.doc)!;
    expect(b.text.toString().slice(abs.index, abs.index + 9)).toBe('def greet');
    expect(abs.index).toBe(target + '# three\n# new\n# lines\n'.length);
  });

  it('counts presence traffic separately from document traffic', async () => {
    const id = room();
    const [a, b] = [join(id), join(id)];
    await Promise.all([waitSynced(a), waitSynced(b)]);
    const before = { in: metrics.awarenessMessagesIn, out: metrics.awarenessMessagesOut };
    a.provider.awareness.setLocalStateField('user', { name: 'Counted', color: '#0f0' });
    await waitFor(() => b.provider.awareness.getStates().get(a.doc.clientID)?.user?.name === 'Counted');
    expect(metrics.awarenessMessagesIn).toBeGreaterThan(before.in);
    expect(metrics.awarenessMessagesOut).toBeGreaterThan(before.out);
    const res = (await (await fetch(`${srv.httpUrl}/api/metrics`)).json()) as Record<string, number>;
    expect(res.awarenessMessagesIn).toBe(metrics.awarenessMessagesIn);
  });
});

describe('presence echo (client fix in client/src/lib/awarenessEcho.ts)', () => {
  async function upstreamPerUpdate(fix: boolean): Promise<number> {
    const id = room();
    const people = [join(id), join(id), join(id), join(id)];
    if (fix) people.forEach((p) => sendOnlyOwnAwareness(p.provider as unknown as Parameters<typeof sendOnlyOwnAwareness>[0]));
    await Promise.all(people.map((p) => waitSynced(p)));
    await new Promise((r) => setTimeout(r, 100));
    const before = metrics.awarenessMessagesIn;
    const mover = people[0]!;
    for (let i = 0; i < 10; i++) {
      mover.provider.awareness.setLocalStateField('cursor', { seq: i });
      await waitFor(() => people.slice(1).every((p) => p.provider.awareness.getStates().get(mover.doc.clientID)?.cursor?.seq === i));
    }
    await new Promise((r) => setTimeout(r, 100));
    return (metrics.awarenessMessagesIn - before) / 10;
  }

  it('stock y-websocket echoes each update back from every other person (N per update)', async () => {
    expect(await upstreamPerUpdate(false)).toBeCloseTo(4, 0);
  });

  it('with the fix the server receives each update exactly once, and presence still flows', async () => {
    expect(await upstreamPerUpdate(true)).toBe(1);
  });
});

describe('presence after a reconnect', () => {
  const withFix = (c: TestClient) => {
    refreshPresenceOnReconnect(c.provider as unknown as Parameters<typeof refreshPresenceOnReconnect>[0]);
    return c;
  };

  it('stock behavior (the bug): after a reconnect the presence of others does NOT come back promptly', async () => {
    const id = room();
    const [a, b] = [join(id), join(id)];
    await Promise.all([waitSynced(a), waitSynced(b)]);
    a.provider.awareness.setLocalStateField('user', { name: 'Ada', color: '#f00' });
    await waitFor(() => b.provider.awareness.getStates().has(a.doc.clientID));
    b.provider.disconnect();
    b.provider.connect();
    await waitSynced(b);
    await new Promise((r) => setTimeout(r, 1000));
    expect(b.provider.awareness.getStates().has(a.doc.clientID)).toBe(false);
  });

  it('with refreshPresenceOnReconnect: a client that reconnects WITHOUT changing anything sees the others, and they see it, right away', async () => {
    const id = room();
    const [a, b] = [withFix(join(id)), withFix(join(id))];
    await Promise.all([waitSynced(a), waitSynced(b)]);
    a.provider.awareness.setLocalStateField('user', { name: 'Ada', color: '#f00' });
    b.provider.awareness.setLocalStateField('user', { name: 'Bob', color: '#00f' });
    await waitFor(() => a.provider.awareness.getStates().has(b.doc.clientID) && b.provider.awareness.getStates().has(a.doc.clientID));

    b.provider.disconnect();
    await waitFor(() => !a.provider.awareness.getStates().has(b.doc.clientID), 3000, 'A notices B left');
    b.provider.connect();
    await waitSynced(b);
    // Well under the 15 s heartbeat: presence must come back because of the reconnect itself.
    await waitFor(() => b.provider.awareness.getStates().get(a.doc.clientID)?.user?.name === 'Ada', 2000, 'B sees A again');
    await waitFor(() => a.provider.awareness.getStates().get(b.doc.clientID)?.user?.name === 'Bob', 2000, 'A sees B again');
  });
});

describe('presence safety', () => {
  it('drops an oversized presence update but keeps the connection open', async () => {
    await srv.close();
    await start({ maxAwarenessBytes: 1024 });
    const id = room();
    const watcher = join(id);
    await waitSynced(watcher);

    const raw = new WebSocket(`${srv.wsUrl}/${id}`);
    await new Promise((r) => raw.on('open', r));
    const big = awarenessFrame({ user: { name: 'x'.repeat(5000), color: '#fff' } });
    raw.send(big.frame);
    const small = awarenessFrame({ user: { name: 'Small', color: '#fff' } });
    raw.send(small.frame);

    await waitFor(() => watcher.provider.awareness.getStates().get(small.clientId)?.user?.name === 'Small');
    expect(watcher.provider.awareness.getStates().has(big.clientId)).toBe(false);
    expect(metrics.oversizedAwarenessDropped).toBe(1);
    expect(raw.readyState).toBe(WebSocket.OPEN);
    raw.close();
  });

  it("a silently dead client's cursor is removed once the heartbeat notices", async () => {
    await srv.close();
    await start({ heartbeatMs: 50 });
    const id = room();
    const [a, b] = [join(id), join(id)];
    await Promise.all([waitSynced(a), waitSynced(b)]);
    a.provider.awareness.setLocalStateField('user', { name: 'Ghost', color: '#999' });
    await waitFor(() => b.provider.awareness.getStates().get(a.doc.clientID)?.user?.name === 'Ghost');

    // Simulate a laptop lid closing: A's socket stops reading (so it never answers pings)
    // but never sends a close frame either.
    const sock = (a.provider.ws as unknown as { _socket: import('node:net').Socket })._socket;
    sock.pause();

    await waitFor(() => !b.provider.awareness.getStates().has(a.doc.clientID), 3000, 'ghost removal');
    expect(srv.rooms.get(id)?.connectionCount).toBe(1);
  });
});
