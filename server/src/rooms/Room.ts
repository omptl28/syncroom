import * as Y from 'yjs';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import WebSocket from 'ws';
import {
  MESSAGE_AWARENESS,
  MESSAGE_QUERY_AWARENESS,
  MESSAGE_SYNC,
  encodeAwareness,
  encodeSyncStep1,
  encodeSyncUpdate,
} from '../sync/messages.js';
import { metrics } from '../metrics.js';
import type { Logger } from '../log.js';
import { MESSAGE_RUN, readClientRunMessage } from '../sync/runProtocol.js';
import { RoomRunner } from './RoomRunner.js';
import type { Sandbox } from '../sandbox/Sandbox.js';
import { DEFAULT_LANGUAGE } from '../sandbox/languages.js';

/** The shared text lives under this name inside the Y.Doc. Client and server must agree on it. */
export const TEXT_KEY = 'code';
/** Room settings shared through the document (currently: { language }). */
export const META_KEY = 'meta';

export const STARTER_CODE = `# Welcome to SyncRoom!
# Share this page's URL. Everyone with the link edits this file together, live.

def greet(name: str) -> str:
    return f"Hello, {name}!"

print(greet("SyncRoom"))
`;

/**
 * The starter code as a Yjs update, built ONCE with a fixed clientID (0).
 *
 * Every Yjs insert is identified by (clientID, clock). Building the seed with a fixed
 * clientID makes it the *same* insert every time a room is created. That matters when a room
 * is re-created (evicted after idling, or the server restarted) while someone still has the
 * old document open: when their tab reconnects and merges, Yjs sees the seed it already has
 * (same IDs) and keeps one copy. With a random clientID it would be a "different" insert of
 * the same text, and the CRDT would correctly keep both: duplicated starter code.
 */
export const SEED_CLIENT_ID = 0;
export const SEED_UPDATE: Uint8Array = (() => {
  const seed = new Y.Doc();
  seed.clientID = SEED_CLIENT_ID;
  seed.getText(TEXT_KEY).insert(0, STARTER_CODE);
  const update = Y.encodeStateAsUpdate(seed);
  seed.destroy();
  return update;
})();

export interface RoomOptions {
  maxBufferedBytes: number;
  maxAwarenessBytes: number;
  /** Code-execution sandbox shared by all rooms; null = running code is disabled. */
  sandbox: Sandbox | null;
  log: Logger;
  /** Called whenever the last connection leaves (lets the manager schedule eviction). */
  onEmpty: (room: Room) => void;
}

/**
 * One collaborative room: a Yjs document, an awareness (presence) instance, and the
 * set of WebSocket connections currently in it.
 *
 * The server keeps its own full copy of the document. That copy is what late joiners
 * sync from, and what week 5 will save to Postgres.
 */
export class Room {
  readonly doc: Y.Doc;
  readonly awareness: awarenessProtocol.Awareness;
  /** connection -> the awareness client IDs that connection controls (usually exactly one). */
  readonly conns = new Map<WebSocket, Set<number>>();
  readonly createdAt = Date.now();
  lastActiveAt = Date.now();
  readonly runner: RoomRunner;

  constructor(
    readonly id: string,
    private readonly opts: RoomOptions,
  ) {
    this.doc = new Y.Doc({ gc: true });
    // The document starts EMPTY here. RoomManager fills it before anyone connects: from the
    // store for an existing room, or with SEED_UPDATE for a new one. Seeding happens on the
    // server: if each browser seeded an empty document itself, two people opening a new room
    // together would each insert the template and the CRDT would (correctly!) keep both copies.

    this.awareness = new awarenessProtocol.Awareness(this.doc);
    // The server is not a participant, so it publishes no presence of its own.
    this.awareness.setLocalState(null);

    this.doc.on('update', this.onDocUpdate);
    this.awareness.on('update', this.onAwarenessUpdate);

    this.runner = new RoomRunner(
      opts.sandbox,
      () => this.text,
      () => this.language,
      (msg) => {
        for (const ws of this.conns.keys()) this.send(ws, msg);
      },
      (ws, msg) => this.send(ws, msg),
    );
  }

  get text(): string {
    return this.doc.getText(TEXT_KEY).toString();
  }

  /** The room's language lives IN the shared document (Y.Map "meta"), so it syncs and persists like code. */
  get language(): string {
    const v = this.doc.getMap(META_KEY).get('language');
    return typeof v === 'string' ? v : DEFAULT_LANGUAGE;
  }

  get connectionCount(): number {
    return this.conns.size;
  }

  // ---------------------------------------------------------------- connections

  addConnection(ws: WebSocket): void {
    this.conns.set(ws, new Set());
    this.lastActiveAt = Date.now();

    ws.on('message', (data: WebSocket.RawData, isBinary: boolean) => this.receive(ws, data, isBinary));
    ws.on('close', () => this.removeConnection(ws));
    ws.on('error', (err) => this.opts.log.warn('ws error', { room: this.id, err: String(err) }));

    // Handshake: tell the client what we have. It answers with step2 (whatever we're missing)
    // and sends its own step1, to which we reply with step2 (whatever it is missing).
    this.send(ws, encodeSyncStep1(this.doc));
    if (this.awareness.getStates().size > 0) this.send(ws, encodeAwareness(this.awareness));
    this.runner.snapshotFor(ws); // show the current / last run's output to late joiners
  }

  removeConnection(ws: WebSocket): void {
    const controlled = this.conns.get(ws);
    if (!controlled) return; // already removed
    this.conns.delete(ws);
    // Presence is throwaway state: when a socket goes away, its cursor must vanish for
    // everyone else. Removing the states triggers onAwarenessUpdate, which broadcasts it.
    if (controlled.size > 0) {
      awarenessProtocol.removeAwarenessStates(this.awareness, Array.from(controlled), null);
    }
    this.lastActiveAt = Date.now();
    if (this.conns.size === 0) this.opts.onEmpty(this);
  }

  // ---------------------------------------------------------------- inbound

  /** Handle one inbound frame (public so frames that arrived while the room was loading can be replayed). */
  receive(ws: WebSocket, data: WebSocket.RawData, isBinary: boolean): void {
    if (!isBinary) {
      metrics.malformedMessages++;
      return; // the Yjs protocol is binary-only; ignore stray text frames
    }
    const bytes = toUint8Array(data);
    metrics.messagesIn++;
    metrics.bytesIn += bytes.byteLength;
    this.lastActiveAt = Date.now();

    try {
      const decoder = decoding.createDecoder(bytes);
      const type = decoding.readVarUint(decoder);
      switch (type) {
        case MESSAGE_SYNC: {
          const reply = encoding.createEncoder();
          encoding.writeVarUint(reply, MESSAGE_SYNC);
          // Applies step2/update payloads to our doc with `ws` as the transaction origin,
          // and writes a step2 reply if the client sent a step1.
          syncProtocol.readSyncMessage(decoder, reply, this.doc, ws);
          // Length 1 means only the type byte was written: nothing to reply.
          if (encoding.length(reply) > 1) this.send(ws, encoding.toUint8Array(reply));
          break;
        }
        case MESSAGE_AWARENESS: {
          const update = decoding.readVarUint8Array(decoder);
          metrics.awarenessMessagesIn++;
          metrics.awarenessBytesIn += bytes.byteLength;
          // Presence is a name, a color and two cursor positions: a few hundred bytes. A huge
          // update would be re-broadcast to everyone, so drop it (but keep the connection).
          if (update.byteLength > this.opts.maxAwarenessBytes) {
            metrics.oversizedAwarenessDropped++;
            break;
          }
          awarenessProtocol.applyAwarenessUpdate(this.awareness, update, ws);
          break;
        }
        case MESSAGE_QUERY_AWARENESS: {
          this.send(ws, encodeAwareness(this.awareness));
          break;
        }
        case MESSAGE_RUN: {
          const msg = readClientRunMessage(decoder);
          if (msg) this.runner.handle_(ws, msg);
          else metrics.malformedMessages++;
          break;
        }
        default:
          metrics.malformedMessages++;
      }
    } catch (err) {
      // A malformed frame should never take down the room. Drop that one client instead.
      metrics.malformedMessages++;
      this.opts.log.warn('malformed message; closing connection', { room: this.id, err: String(err) });
      ws.close(1007, 'malformed message');
    }
  }

  // ---------------------------------------------------------------- outbound

  /** Fires for every change to the server's doc: forward it to everyone except its author. */
  private onDocUpdate = (update: Uint8Array, origin: unknown): void => {
    const msg = encodeSyncUpdate(update);
    for (const ws of this.conns.keys()) {
      if (ws !== origin) this.send(ws, msg);
    }
  };

  private onAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ): void => {
    // Remember which awareness IDs belong to which socket, so we can clean up on disconnect.
    if (origin instanceof WebSocket) {
      const controlled = this.conns.get(origin);
      if (controlled) {
        added.forEach((id) => controlled.add(id));
        removed.forEach((id) => controlled.delete(id));
      }
    }
    const changed = [...added, ...updated, ...removed];
    if (changed.length === 0) return;
    const msg = encodeAwareness(this.awareness, changed);
    for (const ws of this.conns.keys()) {
      if (ws !== origin) {
        metrics.awarenessMessagesOut++;
        metrics.awarenessBytesOut += msg.byteLength;
        this.send(ws, msg);
      }
    }
  };

  private send(ws: WebSocket, msg: Uint8Array): void {
    if (ws.readyState !== WebSocket.OPEN) {
      // CONNECTING sockets never reach a room; CLOSING/CLOSED ones are cleaned up here.
      this.removeConnection(ws);
      return;
    }
    // Backpressure: a client that stopped reading (frozen tab, dead network) would make
    // the server buffer messages for it forever. Drop it; it will reconnect and resync.
    if (ws.bufferedAmount > this.opts.maxBufferedBytes) {
      metrics.slowConsumersDropped++;
      this.opts.log.warn('dropping slow consumer', { room: this.id, buffered: ws.bufferedAmount });
      ws.terminate();
      this.removeConnection(ws);
      return;
    }
    metrics.messagesOut++;
    metrics.bytesOut += msg.byteLength;
    ws.send(msg, { binary: true }, (err) => {
      if (err) this.removeConnection(ws);
    });
  }

  destroy(): void {
    this.runner.destroy();
    for (const ws of this.conns.keys()) ws.close(1001, 'room closed');
    this.conns.clear();
    this.doc.off('update', this.onDocUpdate);
    this.awareness.off('update', this.onAwarenessUpdate);
    this.awareness.destroy();
    this.doc.destroy();
  }
}

function toUint8Array(data: WebSocket.RawData): Uint8Array {
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}
