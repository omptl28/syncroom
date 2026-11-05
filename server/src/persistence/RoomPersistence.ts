/**
 * Connects one live room to the store: batches its document updates into the database and
 * compacts the history from time to time.
 *
 *   doc 'update' ──► pending[] ──(after DEBOUNCE ms, or MAX_PENDING updates)──► one merged row
 *                                         every COMPACT_EVERY rows ──► compaction
 *
 * Durability trade-off: an update is in the database at most DEBOUNCE ms (default 50) after it
 * reached the server. A crash inside that window loses it from the DB, but not from the clients:
 * their copies still hold it and merge it back in when they reconnect (CRDT).
 */
import * as Y from 'yjs';
import type { RoomStore } from './RoomStore.js';
import type { Logger } from '../log.js';
import { metrics } from '../metrics.js';

/** Transaction origins whose updates must NOT be written again by this instance. */
export const ORIGIN_LOAD = 'syncroom:load';
export const ORIGIN_REMOTE = 'syncroom:remote'; // arrived from another instance (it persists its own)

export interface PersistenceOptions {
  debounceMs: number;
  maxPending: number;
  compactEvery: number;
}

export class RoomPersistence {
  private pending: Uint8Array[] = [];
  private timer: NodeJS.Timeout | null = null;
  private rowsSinceCompact = 0;
  private chain: Promise<void> = Promise.resolve(); // writes for one room happen in order
  private closed = false;

  constructor(
    private readonly roomId: string,
    private readonly doc: Y.Doc,
    private readonly store: RoomStore,
    private readonly opts: PersistenceOptions,
    private readonly log: Logger,
  ) {
    doc.on('update', this.onUpdate);
  }

  private onUpdate = (update: Uint8Array, origin: unknown) => {
    if (this.closed || origin === ORIGIN_LOAD || origin === ORIGIN_REMOTE) return;
    this.pending.push(update);
    if (this.pending.length >= this.opts.maxPending) void this.flush();
    else this.timer ??= setTimeout(() => void this.flush(), this.opts.debounceMs);
  };

  /** Write pending updates now (merged into one row). Resolves when they're in the store. */
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.pending.length === 0) return this.chain;
    const batch = this.pending.splice(0);
    const merged = batch.length === 1 ? batch[0]! : Y.mergeUpdates(batch);
    this.chain = this.chain
      .then(async () => {
        const t0 = performance.now();
        await this.store.append(this.roomId, merged);
        metrics.persistRowsWritten++;
        metrics.persistUpdatesWritten += batch.length;
        metrics.persistBytesWritten += merged.byteLength;
        metrics.persistWriteMsTotal += performance.now() - t0;
        if (++this.rowsSinceCompact >= this.opts.compactEvery) await this.compactNow();
      })
      .catch((err) => {
        metrics.persistErrors++;
        // Put the batch back so the next flush retries it (the CRDT makes re-applying harmless).
        this.pending.unshift(merged);
        this.log.error('persist: write failed (will retry)', { room: this.roomId, err: String(err) });
        this.timer ??= setTimeout(() => void this.flush(), 1000);
      });
    return this.chain;
  }

  private async compactNow() {
    const t0 = performance.now();
    const { rowsBefore } = await this.store.compact(this.roomId, Y.encodeStateAsUpdate(this.doc));
    this.rowsSinceCompact = 0;
    metrics.persistCompactions++;
    this.log.debug('persist: compacted', { room: this.roomId, rowsBefore, ms: Math.round(performance.now() - t0) });
  }

  /** Flush and compact (used when a room is evicted and on shutdown). */
  async close(compact = true): Promise<void> {
    await this.flush();
    if (compact) await (this.chain = this.chain.then(() => this.compactNow()).catch(() => {}));
    this.closed = true;
    this.doc.off('update', this.onUpdate);
  }
}

/**
 * Builds a room's starting document: stored history if the room exists, otherwise the seed
 * (which is then stored, making the room exist). Returns whether the room was new.
 */
export async function loadInto(doc: Y.Doc, roomId: string, store: RoomStore, seed: Uint8Array): Promise<{ created: boolean; rows: number }> {
  const rows = await store.load(roomId);
  if (rows === null) {
    Y.applyUpdate(doc, seed, ORIGIN_LOAD);
    await store.create(roomId, seed);
    return { created: true, rows: 0 };
  }
  // Merge first, apply once: one transaction instead of one per row.
  if (rows.length > 0) Y.applyUpdate(doc, rows.length === 1 ? rows[0]! : Y.mergeUpdates(rows), ORIGIN_LOAD);
  return { created: false, rows: rows.length };
}
