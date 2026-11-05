import { Room, SEED_UPDATE } from './Room.js';
import { metrics } from '../metrics.js';
import type { Logger } from '../log.js';
import type { Sandbox } from '../sandbox/Sandbox.js';
import type { RoomStore } from '../persistence/RoomStore.js';
import { RoomPersistence, loadInto, type PersistenceOptions } from '../persistence/RoomPersistence.js';

/** Cross-instance link for a room (Redis); see scale/RedisBus.ts. */
export interface RoomBus {
  join(room: Room): Promise<void>;
  leave(room: Room): Promise<void>;
  close(): Promise<void>;
}

export interface RoomManagerOptions {
  roomIdleTtlMs: number;
  maxRooms: number;
  maxBufferedBytes: number;
  maxAwarenessBytes: number;
  sandbox: Sandbox | null;
  store: RoomStore;
  persistence: PersistenceOptions;
  bus: RoomBus | null;
  log: Logger;
}

export class RoomCapacityError extends Error {}

/**
 * Owns every live room.
 *
 * Lifecycle of a room:
 *   first join → LOAD (stored history from the RoomStore, or the seed for a brand-new room)
 *              → LIVE (in memory; updates written to the store in small batches)
 *   last leave → after `roomIdleTtlMs` → EVICT (flush + compact the stored history, drop from memory)
 *
 * Loading is asynchronous (database read), so concurrent joins of the same room share one load,
 * and a join that arrives during an eviction waits for it to finish, then loads fresh.
 */
export class RoomManager {
  private readonly rooms = new Map<string, Room>();
  private readonly loading = new Map<string, Promise<Room>>();
  private readonly evicting = new Map<string, Promise<void>>();
  private readonly evictionTimers = new Map<string, NodeJS.Timeout>();
  private readonly persisters = new Map<string, RoomPersistence>();

  constructor(private readonly opts: RoomManagerOptions) {}

  get(id: string): Room | undefined {
    return this.rooms.get(id);
  }

  has(id: string): boolean {
    return this.rooms.has(id);
  }

  get storeKind(): RoomStore['kind'] {
    return this.opts.store.kind;
  }

  async getOrCreate(id: string): Promise<Room> {
    const existing = this.rooms.get(id);
    if (existing) {
      this.cancelEviction(id);
      return existing;
    }
    const inflight = this.loading.get(id);
    if (inflight) return inflight;
    if (this.rooms.size + this.loading.size >= this.opts.maxRooms) {
      throw new RoomCapacityError(`room limit reached (${this.opts.maxRooms})`);
    }
    const p = this.load(id).finally(() => this.loading.delete(id));
    this.loading.set(id, p);
    return p;
  }

  private async load(id: string): Promise<Room> {
    await this.evicting.get(id); // never load while the previous copy is still being saved
    const t0 = performance.now();
    const room = new Room(id, {
      maxBufferedBytes: this.opts.maxBufferedBytes,
      maxAwarenessBytes: this.opts.maxAwarenessBytes,
      sandbox: this.opts.sandbox,
      log: this.opts.log,
      onEmpty: (r) => this.scheduleEviction(r),
    });
    try {
      const { created, rows } = await loadInto(room.doc, id, this.opts.store, SEED_UPDATE);
      this.persisters.set(id, new RoomPersistence(id, room.doc, this.opts.store, this.opts.persistence, this.opts.log));
      await this.opts.bus?.join(room);
      this.rooms.set(id, room);
      metrics.roomsCreated++;
      if (!created) metrics.roomsLoaded++;
      this.opts.log.info(created ? 'room created' : 'room loaded', { room: id, rows, ms: Math.round(performance.now() - t0) });
      return room;
    } catch (err) {
      this.persisters.delete(id);
      room.destroy();
      throw err;
    }
  }

  private scheduleEviction(room: Room): void {
    this.cancelEviction(room.id);
    const timer = setTimeout(() => {
      this.evictionTimers.delete(room.id);
      if (room.connectionCount > 0) return; // someone came back in the meantime
      if (room.runner.isRunning) return this.scheduleEviction(room); // let an active run finish
      const done = this.evict(room).finally(() => this.evicting.delete(room.id));
      this.evicting.set(room.id, done);
    }, this.opts.roomIdleTtlMs);
    timer.unref(); // never keep the process alive just for an eviction timer
    this.evictionTimers.set(room.id, timer);
  }

  private async evict(room: Room): Promise<void> {
    this.rooms.delete(room.id);
    try {
      await this.persisters.get(room.id)?.close(true);
      await this.opts.bus?.leave(room);
    } catch (err) {
      this.opts.log.error('evict: failed to save room', { room: room.id, err: String(err) });
    }
    this.persisters.delete(room.id);
    room.destroy();
    metrics.roomsEvicted++;
    this.opts.log.info('room evicted (idle)', { room: room.id });
  }

  private cancelEviction(id: string): void {
    const t = this.evictionTimers.get(id);
    if (t) {
      clearTimeout(t);
      this.evictionTimers.delete(id);
    }
  }

  /** Make sure every pending write is in the store (tests, benchmarks). */
  async flush(id?: string): Promise<void> {
    const targets = id ? [this.persisters.get(id)] : [...this.persisters.values()];
    await Promise.all(targets.map((p) => p?.flush()));
  }

  stats(): { rooms: number; connections: number } {
    let connections = 0;
    for (const r of this.rooms.values()) connections += r.connectionCount;
    return { rooms: this.rooms.size, connections };
  }

  /** Graceful shutdown: save every room, then drop them. */
  async closeAll(): Promise<void> {
    for (const t of this.evictionTimers.values()) clearTimeout(t);
    this.evictionTimers.clear();
    await Promise.all([...this.loading.values()].map((p) => p.catch(() => null)));
    await Promise.all([...this.evicting.values()]);
    await Promise.all(
      [...this.rooms.values()].map(async (r) => {
        try {
          await this.persisters.get(r.id)?.close(true);
          await this.opts.bus?.leave(r);
        } catch (err) {
          this.opts.log.error('shutdown: failed to save room', { room: r.id, err: String(err) });
        }
        r.destroy();
      }),
    );
    this.persisters.clear();
    this.rooms.clear();
  }
}
