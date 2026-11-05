/**
 * Multi-instance support (week 5): Redis pub/sub links the copies of a room that live on
 * different server processes, so people connected to different instances share one room.
 *
 *   instance A ──publish──► Redis channel "syncroom:room:<id>" ──► instance B, C, …
 *
 * Every frame: [kind: 1 byte][sender instance id: 8 bytes][payload]
 *   1 DOC          a Yjs update made on the sender (applied with origin REMOTE: not re-published,
 *                  not re-persisted; the sender persists its own updates)
 *   2 AWARENESS    a presence update for clients connected to the sender
 *   3 SYNC_REQUEST the sender just loaded the room; payload = its state vector
 *   4 SYNC_REPLY   [target id: 8 bytes][update with everything the target is missing]
 *   5 RUN_FRAME    a run message (start/out/exit) to show to local clients too
 *   6 RUN_STOP     "whoever is running this room's code: stop"
 *
 * Why a SYNC handshake instead of trusting the database: an instance that loads a room from
 * Postgres can be up to one write-batch behind another instance's memory. Asking the others
 * for "what am I missing?" (the same state-vector diff Yjs clients use) closes that gap.
 *
 * Runs: one per room ACROSS instances, enforced with a Redis lock (SET NX PX).
 */
import { randomBytes } from 'node:crypto';
import { Redis } from 'ioredis';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import type { Room } from '../rooms/Room.js';
import type { RoomBus } from '../rooms/RoomManager.js';
import type { RunCoordinator } from '../rooms/RoomRunner.js';
import { ORIGIN_REMOTE } from '../persistence/RoomPersistence.js';
import { metrics } from '../metrics.js';
import type { Logger } from '../log.js';

const K_DOC = 1;
const K_AWARENESS = 2;
const K_SYNC_REQUEST = 3;
const K_SYNC_REPLY = 4;
const K_RUN_FRAME = 5;
const K_RUN_STOP = 6;
const ID_LEN = 8;

const channelOf = (roomId: string) => `syncroom:room:${roomId}`;
const lockOf = (roomId: string) => `syncroom:runlock:${roomId}`;

// Delete the lock only if we still own it (atomic compare-and-delete).
const RELEASE_LUA = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

interface Link {
  room: Room;
  detach: () => void;
}

export class RedisBus implements RoomBus {
  readonly instanceId = randomBytes(ID_LEN);
  private readonly idHex = this.instanceId.toString('hex');
  private readonly links = new Map<string, Link>();

  private constructor(
    private readonly pub: Redis,
    private readonly sub: Redis,
    private readonly runLockMs: number,
    private readonly log: Logger,
  ) {
    sub.on('messageBuffer', (channel: Buffer, message: Buffer) => this.onFrame(channel.toString(), message));
  }

  static async connect(url: string, runLockMs: number, log: Logger): Promise<RedisBus> {
    const opts = { maxRetriesPerRequest: 3, lazyConnect: true };
    const pub = new Redis(url, opts);
    const sub = new Redis(url, opts);
    await Promise.all([pub.connect(), sub.connect()]);
    return new RedisBus(pub, sub, runLockMs, log);
  }

  private publish(roomId: string, kind: number, payload: Uint8Array) {
    const frame = Buffer.allocUnsafe(1 + ID_LEN + payload.byteLength);
    frame[0] = kind;
    this.instanceId.copy(frame, 1);
    frame.set(payload, 1 + ID_LEN);
    metrics.busMessagesOut++;
    metrics.busBytesOut += frame.byteLength;
    this.pub.publish(channelOf(roomId), frame).catch((err) => this.log.warn('bus: publish failed', { err: String(err) }));
  }

  async join(room: Room): Promise<void> {
    const id = room.id;
    const onDoc = (update: Uint8Array, origin: unknown) => {
      if (origin !== ORIGIN_REMOTE) this.publish(id, K_DOC, update);
    };
    const onAwareness = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      if (origin === ORIGIN_REMOTE) return;
      const changed = [...added, ...updated, ...removed];
      if (changed.length) this.publish(id, K_AWARENESS, awarenessProtocol.encodeAwarenessUpdate(room.awareness, changed));
    };
    room.doc.on('update', onDoc);
    room.awareness.on('update', onAwareness);

    const coordinator: RunCoordinator = {
      acquire: async () => (await this.pub.set(lockOf(id), this.idHex, 'PX', this.runLockMs, 'NX')) === 'OK',
      release: async () => {
        await this.pub.eval(RELEASE_LUA, 1, lockOf(id), this.idHex).catch(() => {});
      },
      publish: (frame) => this.publish(id, K_RUN_FRAME, frame),
      requestStop: () => this.publish(id, K_RUN_STOP, new Uint8Array()),
    };
    room.runner.setCoordinator(coordinator);

    this.links.set(id, {
      room,
      detach: () => {
        room.doc.off('update', onDoc);
        room.awareness.off('update', onAwareness);
        room.runner.setCoordinator(null);
      },
    });
    await this.sub.subscribe(channelOf(id));
    // Ask the other instances for anything we're missing (they answer with a diff).
    this.publish(id, K_SYNC_REQUEST, Y.encodeStateVector(room.doc));
  }

  async leave(room: Room): Promise<void> {
    const link = this.links.get(room.id);
    if (!link) return;
    link.detach();
    this.links.delete(room.id);
    await this.sub.unsubscribe(channelOf(room.id)).catch(() => {});
  }

  private onFrame(channel: string, frame: Buffer) {
    if (frame.length < 1 + ID_LEN) return;
    const sender = frame.subarray(1, 1 + ID_LEN);
    if (sender.equals(this.instanceId)) return; // our own message, echoed back by Redis
    const roomId = channel.slice('syncroom:room:'.length);
    const link = this.links.get(roomId);
    if (!link) return;
    const { room } = link;
    const payload = new Uint8Array(frame.buffer, frame.byteOffset + 1 + ID_LEN, frame.length - 1 - ID_LEN);
    metrics.busMessagesIn++;
    metrics.busBytesIn += frame.byteLength;
    try {
      switch (frame[0]) {
        case K_DOC:
          Y.applyUpdate(room.doc, payload, ORIGIN_REMOTE);
          break;
        case K_AWARENESS:
          awarenessProtocol.applyAwarenessUpdate(room.awareness, payload, ORIGIN_REMOTE);
          break;
        case K_SYNC_REQUEST: {
          const diff = Y.encodeStateAsUpdate(room.doc, payload);
          const reply = new Uint8Array(ID_LEN + diff.byteLength);
          reply.set(sender, 0);
          reply.set(diff, ID_LEN);
          this.publish(roomId, K_SYNC_REPLY, reply);
          // Also send our presence so the newcomer's people list is complete right away.
          const states = [...room.awareness.getStates().keys()];
          if (states.length) this.publish(roomId, K_AWARENESS, awarenessProtocol.encodeAwarenessUpdate(room.awareness, states));
          break;
        }
        case K_SYNC_REPLY: {
          const target = Buffer.from(payload.subarray(0, ID_LEN));
          if (target.equals(this.instanceId)) Y.applyUpdate(room.doc, payload.subarray(ID_LEN), ORIGIN_REMOTE);
          break;
        }
        case K_RUN_FRAME:
          room.runner.applyRemoteFrame(payload);
          break;
        case K_RUN_STOP:
          room.runner.stopLocal();
          break;
      }
    } catch (err) {
      metrics.malformedMessages++;
      this.log.warn('bus: bad frame', { room: roomId, kind: frame[0], err: String(err) });
    }
  }

  async close(): Promise<void> {
    for (const link of this.links.values()) link.detach();
    this.links.clear();
    await Promise.all([this.sub.quit().catch(() => {}), this.pub.quit().catch(() => {})]);
  }
}
