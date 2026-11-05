import { Room } from './Room.js';
import { metrics } from '../metrics.js';
import type { Logger } from '../log.js';
import type { Sandbox } from '../sandbox/Sandbox.js';

export interface RoomManagerOptions {
  roomIdleTtlMs: number;
  maxRooms: number;
  maxBufferedBytes: number;
  maxAwarenessBytes: number;
  sandbox: Sandbox | null;
  log: Logger;
}

export class RoomCapacityError extends Error {}

/**
 * Owns every in-memory room. Rooms are created on first use and dropped after they have
 * been empty for `roomIdleTtlMs`.
 *
 * Until week 5 (Postgres), memory is the only store: a room's code survives people leaving
 * and coming back within the idle window, but not a server restart. That limit is deliberate.
 */
export class RoomManager {
  private readonly rooms = new Map<string, Room>();
  private readonly evictionTimers = new Map<string, NodeJS.Timeout>();

  constructor(private readonly opts: RoomManagerOptions) {}

  get(id: string): Room | undefined {
    return this.rooms.get(id);
  }

  has(id: string): boolean {
    return this.rooms.has(id);
  }

  getOrCreate(id: string): Room {
    const existing = this.rooms.get(id);
    if (existing) {
      this.cancelEviction(id);
      return existing;
    }
    if (this.rooms.size >= this.opts.maxRooms) {
      throw new RoomCapacityError(`room limit reached (${this.opts.maxRooms})`);
    }
    const room = new Room(id, {
      maxBufferedBytes: this.opts.maxBufferedBytes,
      maxAwarenessBytes: this.opts.maxAwarenessBytes,
      sandbox: this.opts.sandbox,
      log: this.opts.log,
      onEmpty: (r) => this.scheduleEviction(r),
    });
    this.rooms.set(id, room);
    metrics.roomsCreated++;
    this.opts.log.info('room created', { room: id });
    return room;
  }

  private scheduleEviction(room: Room): void {
    this.cancelEviction(room.id);
    const timer = setTimeout(() => {
      this.evictionTimers.delete(room.id);
      if (room.connectionCount > 0) return; // someone came back in the meantime
      if (room.runner.isRunning) return this.scheduleEviction(room); // let an active run finish
      room.destroy();
      this.rooms.delete(room.id);
      metrics.roomsEvicted++;
      this.opts.log.info('room evicted (idle)', { room: room.id });
    }, this.opts.roomIdleTtlMs);
    timer.unref(); // never keep the process alive just for an eviction timer
    this.evictionTimers.set(room.id, timer);
  }

  private cancelEviction(id: string): void {
    const t = this.evictionTimers.get(id);
    if (t) {
      clearTimeout(t);
      this.evictionTimers.delete(id);
    }
  }

  stats(): { rooms: number; connections: number } {
    let connections = 0;
    for (const r of this.rooms.values()) connections += r.connectionCount;
    return { rooms: this.rooms.size, connections };
  }

  destroyAll(): void {
    for (const t of this.evictionTimers.values()) clearTimeout(t);
    this.evictionTimers.clear();
    for (const r of this.rooms.values()) r.destroy();
    this.rooms.clear();
  }
}
