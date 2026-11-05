/**
 * Durable storage for rooms (week 5).
 *
 * What is stored: the room's Yjs document as a list of Yjs *updates* (binary diffs). Loading a
 * room = applying them all in order (any order works, since CRDT updates commute). Writing = appending
 * new updates. Compaction = replacing many small rows by one merged update.
 *
 * Why updates and not "the text": the text alone would lose the CRDT metadata, so a client that was
 * offline (holding the old structure) could no longer merge cleanly after a restart.
 */
import pg from 'pg';
import * as Y from 'yjs';

export interface RoomStore {
  readonly kind: 'memory' | 'postgres';
  /** All stored updates for a room, oldest first; null if the room has never been stored. */
  load(roomId: string): Promise<Uint8Array[] | null>;
  /** Mark a room as existing (idempotent). */
  create(roomId: string, initial: Uint8Array): Promise<void>;
  /** Append one (already merged) update. */
  append(roomId: string, update: Uint8Array): Promise<void>;
  /**
   * Replace all stored rows with ONE update = merge(stored rows, `current`), atomically.
   * Merging with what's stored (rather than overwriting with `current`) means rows written by
   * another server instance that this one hasn't received yet are never lost.
   */
  compact(roomId: string, current: Uint8Array): Promise<{ rowsBefore: number }>;
  rowCount(roomId: string): Promise<number>;
  close(): Promise<void>;
}

/** In-process store: the default when no DATABASE_URL is set (durable only while the process lives). */
export class MemoryStore implements RoomStore {
  readonly kind = 'memory' as const;
  private readonly rooms = new Map<string, Uint8Array[]>();
  async load(id: string) {
    const rows = this.rooms.get(id);
    return rows ? rows.slice() : null;
  }
  async create(id: string, initial: Uint8Array) {
    if (!this.rooms.has(id)) this.rooms.set(id, [initial]);
  }
  async append(id: string, update: Uint8Array) {
    (this.rooms.get(id) ?? this.rooms.set(id, []).get(id)!).push(update);
  }
  async compact(id: string, current: Uint8Array) {
    const rows = this.rooms.get(id) ?? [];
    this.rooms.set(id, [Y.mergeUpdates([...rows, current])]);
    return { rowsBefore: rows.length };
  }
  async rowCount(id: string) {
    return this.rooms.get(id)?.length ?? 0;
  }
  async close() {}
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS rooms (
  id          text PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS room_updates (
  room_id     text   NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  seq         bigserial,
  update      bytea  NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, seq)
);`;

export class PostgresStore implements RoomStore {
  readonly kind = 'postgres' as const;
  private constructor(private readonly pool: pg.Pool) {}

  static async connect(url: string): Promise<PostgresStore> {
    const pool = new pg.Pool({ connectionString: url, max: 10, idleTimeoutMillis: 30_000 });
    // Several server instances may start at once: serialize the schema setup with an advisory lock.
    const c = await pool.connect();
    try {
      await c.query('SELECT pg_advisory_lock(424242)');
      await c.query(SCHEMA);
    } finally {
      await c.query('SELECT pg_advisory_unlock(424242)').catch(() => {});
      c.release();
    }
    return new PostgresStore(pool);
  }

  async load(id: string) {
    const exists = await this.pool.query('SELECT 1 FROM rooms WHERE id = $1', [id]);
    if (exists.rowCount === 0) return null;
    const r = await this.pool.query<{ update: Buffer }>('SELECT update FROM room_updates WHERE room_id = $1 ORDER BY seq', [id]);
    return r.rows.map((row) => new Uint8Array(row.update));
  }

  async create(id: string, initial: Uint8Array) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const ins = await c.query('INSERT INTO rooms (id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
      if (ins.rowCount === 1) await c.query('INSERT INTO room_updates (room_id, update) VALUES ($1, $2)', [id, Buffer.from(initial)]);
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }

  async append(id: string, update: Uint8Array) {
    await this.pool.query(
      'WITH u AS (UPDATE rooms SET updated_at = now() WHERE id = $1) INSERT INTO room_updates (room_id, update) VALUES ($1, $2)',
      [id, Buffer.from(update)],
    );
  }

  async compact(id: string, current: Uint8Array) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      // One compaction per room at a time, across all server instances.
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [id]);
      const r = await c.query<{ seq: string; update: Buffer }>('SELECT seq, update FROM room_updates WHERE room_id = $1 ORDER BY seq', [id]);
      if (r.rows.length > 0) {
        const merged = Y.mergeUpdates([...r.rows.map((row) => new Uint8Array(row.update)), current]);
        const maxSeq = r.rows[r.rows.length - 1]!.seq;
        await c.query('DELETE FROM room_updates WHERE room_id = $1 AND seq <= $2', [id, maxSeq]);
        await c.query('INSERT INTO room_updates (room_id, update) VALUES ($1, $2)', [id, Buffer.from(merged)]);
      }
      await c.query('COMMIT');
      return { rowsBefore: r.rows.length };
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }

  async rowCount(id: string) {
    const r = await this.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM room_updates WHERE room_id = $1', [id]);
    return Number(r.rows[0]?.n ?? 0);
  }

  /** For tests and benchmarks: forget everything. */
  async truncateAll() {
    await this.pool.query('TRUNCATE room_updates, rooms');
  }

  async close() {
    await this.pool.end();
  }
}
