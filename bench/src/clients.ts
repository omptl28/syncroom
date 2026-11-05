/**
 * Headless collaborators used by the benchmarks. All of them expose the same small
 * interface so one workload generator can drive the CRDT system and the naive baseline
 * identically.
 */
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import WebSocket from 'ws';
import { refreshPresenceOnReconnect, sendOnlyOwnAwareness } from '../../client/src/lib/awarenessEcho.js';

// Each y-websocket provider adds a process 'exit' listener (to announce "I left" on shutdown).
// Benchmarks run dozens of providers in one process; raise the limit so Node doesn't warn.
process.setMaxListeners(0);

/** Resolves via `start(resolve)`, or with false after `timeoutMs`. */
function onceOrTimeout<T>(start: (resolve: (v: T) => void) => void, timeoutMs: number): Promise<T | false> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: T | false) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(v);
      }
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    start(finish);
  });
}

export interface DocClient {
  text(): string;
  insert(pos: number, s: string): void;
  delete(pos: number, len: number): void;
  /** Resolves once the client holds the server's current state. */
  ready(timeoutMs?: number): Promise<boolean>;
  goOffline(): void;
  goOnline(): void;
  close(): void;
}

/** A SyncRoom participant: the exact provider the browser uses, minus the editor. */
export class YjsClient implements DocClient {
  readonly doc = new Y.Doc();
  readonly ytext = this.doc.getText('code');
  readonly provider: WebsocketProvider;

  /**
   * @param opts.stockAwareness keep y-websocket's default of echoing everyone's presence back to
   *   the server (the week-3 baseline). Default false = same behavior as the SyncRoom web app.
   */
  constructor(wsBase: string, room: string, opts: { stockAwareness?: boolean } = {}) {
    this.provider = new WebsocketProvider(wsBase, room, this.doc, {
      WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
      disableBc: true, // force everything through the server (see server/test/helpers.ts)
      maxBackoffTime: 500,
    });
    if (!opts.stockAwareness) {
      sendOnlyOwnAwareness(this.provider as unknown as Parameters<typeof sendOnlyOwnAwareness>[0]);
      refreshPresenceOnReconnect(this.provider as unknown as Parameters<typeof refreshPresenceOnReconnect>[0]);
    }
  }
  text() {
    return this.ytext.toString();
  }
  insert(pos: number, s: string) {
    this.ytext.insert(pos, s);
  }
  delete(pos: number, len: number) {
    this.ytext.delete(pos, len);
  }
  /** Event-driven (not polled), so join-time measurements aren't quantized by a poll interval. */
  ready(timeoutMs = 10000) {
    return onceOrTimeout<boolean>(
      (resolve) => {
        if (this.provider.synced) return resolve(true);
        const h = (synced: boolean) => {
          if (synced) {
            this.provider.off('sync', h);
            resolve(true);
          }
        };
        this.provider.on('sync', h);
      },
      timeoutMs,
    );
  }
  goOffline() {
    this.provider.disconnect();
  }
  goOnline() {
    this.provider.connect();
  }
  close() {
    this.provider.destroy();
    this.doc.destroy();
  }
}

/**
 * Naive baseline participant (see baselines/naiveServer.ts). Sends its whole text on every
 * edit and adopts whatever text it receives. On reconnect it pushes its local copy (the
 * obvious "don't lose my offline work" choice, which instead discards everyone else's).
 */
export class NaiveClient implements DocClient {
  private local = '';
  private ws: WebSocket;
  private initialized = false;
  private onInit: (() => void) | null = null;

  constructor(
    private readonly wsBase: string,
    private readonly room: string,
  ) {
    this.ws = this.open(false);
  }

  private open(isReconnect: boolean): WebSocket {
    const ws = new WebSocket(`${this.wsBase}/${this.room}`);
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString()) as { t: 'init' | 'set'; text: string };
      if (msg.t === 'init' && isReconnect) {
        this.push(); // offline edits win
      } else {
        this.local = msg.text;
      }
      this.initialized = true;
      this.onInit?.();
    });
    ws.on('error', () => {});
    return ws;
  }
  private push() {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'set', text: this.local }));
  }
  text() {
    return this.local;
  }
  insert(pos: number, s: string) {
    this.local = this.local.slice(0, pos) + s + this.local.slice(pos);
    this.push();
  }
  delete(pos: number, len: number) {
    this.local = this.local.slice(0, pos) + this.local.slice(pos + len);
    this.push();
  }
  ready(timeoutMs = 10000) {
    return onceOrTimeout<boolean>((resolve) => {
      if (this.initialized && this.ws.readyState === WebSocket.OPEN) return resolve(true);
      this.onInit = () => resolve(true);
    }, timeoutMs);
  }
  goOffline() {
    this.ws.close();
  }
  goOnline() {
    this.initialized = false;
    this.ws = this.open(true);
  }
  close() {
    this.ws.close();
  }
}

/** Raw relay participant: sends sequence numbers, records when others' arrive. */
export class RawClient {
  readonly ws: WebSocket;
  onSeq: ((seq: number) => void) | null = null;
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (data: Buffer) => this.onSeq?.(data.readUInt32LE(0)));
  }
  ready(timeoutMs = 10000) {
    return onceOrTimeout<boolean>((resolve) => {
      if (this.ws.readyState === WebSocket.OPEN) return resolve(true);
      this.ws.once('open', () => resolve(true));
    }, timeoutMs);
  }
  send(seq: number) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(seq, 0);
    this.ws.send(b, { binary: true });
  }
  close() {
    this.ws.close();
  }
}
