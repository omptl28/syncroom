/**
 * Per-room "Run" coordinator: one run at a time per room, output streamed to everyone,
 * last run kept in memory so someone joining later still sees it.
 */
import type WebSocket from 'ws';
import { DEFAULT_LANGUAGE, getLanguage } from '../sandbox/languages.js';
import type { RunHandle, RunResult, Sandbox } from '../sandbox/Sandbox.js';
import { encodeRunMessage, type ClientRunMessage } from '../sync/runProtocol.js';
import { metrics } from '../metrics.js';

interface OutputChunk {
  s: 'o' | 'e';
  d: string;
}

export interface RunSnapshot {
  runId: string;
  by: string;
  lang: string;
  label: string;
  fileName: string;
  at: number;
  status: 'running' | 'done';
  output: OutputChunk[];
  result: (RunResult & { truncated: boolean }) | null;
}

/** During bursts, output is broadcast in small batches rather than per chunk: fewer messages, same feel. */
const FLUSH_MS = 15;
/** Minimum gap between run requests from one connection (stops Run-button spamming). */
const MIN_REQUEST_GAP_MS = 500;

export class RoomRunner {
  private current: RunSnapshot | null = null;
  private handle: RunHandle | null = null;
  private pending: OutputChunk[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private lastFlushAt = 0;
  private readonly lastRequest = new WeakMap<WebSocket, number>();

  constructor(
    private readonly sandbox: Sandbox | null,
    private readonly getCode: () => string,
    private readonly broadcast: (msg: Uint8Array) => void,
    private readonly sendTo: (ws: WebSocket, msg: Uint8Array) => void,
  ) {}

  get isRunning(): boolean {
    return this.current?.status === 'running';
  }

  /** What a newly joined client should see in its output pane. */
  snapshotFor(ws: WebSocket): void {
    if (this.current) this.sendTo(ws, encodeRunMessage({ t: 'snapshot', run: this.current }));
  }

  handle_(ws: WebSocket, msg: ClientRunMessage): void {
    if (msg.t === 'stop') {
      this.handle?.stop();
      return;
    }
    const now = Date.now();
    if (now - (this.lastRequest.get(ws) ?? 0) < MIN_REQUEST_GAP_MS) return;
    this.lastRequest.set(ws, now);

    if (this.isRunning) return this.sendTo(ws, encodeRunMessage({ t: 'busy', reason: 'already-running' }));
    if (!this.sandbox || this.sandbox.knownUnavailable) return this.sendTo(ws, encodeRunMessage({ t: 'busy', reason: 'unavailable' }));
    const lang = getLanguage(msg.lang ?? DEFAULT_LANGUAGE);
    if (!lang) return this.sendTo(ws, encodeRunMessage({ t: 'busy', reason: 'unknown-language' }));

    // Run the SERVER's copy of the document: the merged, authoritative version everyone shares,
    // not whatever the requesting client happens to have.
    const code = this.getCode();
    const handle = this.sandbox.run(lang, code, {
      onOutput: (stream, data) => this.queueOutput({ s: stream === 'stdout' ? 'o' : 'e', d: data }),
      onExit: (result) => this.finish(result),
    });
    if (!handle) return this.sendTo(ws, encodeRunMessage({ t: 'busy', reason: 'server-busy' }));

    metrics.runsStarted++;
    this.handle = handle;
    this.current = {
      runId: handle.id,
      by: (msg.by ?? 'Someone').trim() || 'Someone',
      lang: lang.id,
      label: lang.label,
      fileName: lang.fileName,
      at: now,
      status: 'running',
      output: [],
      result: null,
    };
    const { output: _o, result: _r, status: _s, ...start } = this.current;
    this.broadcast(encodeRunMessage({ t: 'start', ...start }));
  }

  private queueOutput(chunk: OutputChunk) {
    // Merge consecutive chunks from the same stream to keep the history compact.
    const last = this.pending.at(-1);
    if (last && last.s === chunk.s) last.d += chunk.d;
    else this.pending.push({ ...chunk });
    // Leading edge: the first output after a quiet spell goes out immediately (no added latency);
    // during a burst, chunks are merged and sent at most every FLUSH_MS.
    if (!this.flushTimer && Date.now() - this.lastFlushAt >= FLUSH_MS) return this.flush();
    this.flushTimer ??= setTimeout(() => this.flush(), FLUSH_MS);
  }

  private flush() {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    const run = this.current;
    if (!run || this.pending.length === 0) return;
    this.lastFlushAt = Date.now();
    for (const chunk of this.pending.splice(0)) {
      const last = run.output.at(-1);
      if (last && last.s === chunk.s) last.d += chunk.d;
      else run.output.push({ ...chunk });
      this.broadcast(encodeRunMessage({ t: 'out', runId: run.runId, ...chunk }));
    }
  }

  private finish(result: RunResult) {
    this.flush(); // output always arrives before the exit message
    const run = this.current;
    this.handle = null;
    if (!run) return;
    metrics.runsFinished++;
    if (result.reason === 'timeout') metrics.runsTimedOut++;
    if (result.reason === 'oom') metrics.runsOom++;
    const full = { ...result, truncated: result.reason === 'output-limit' };
    run.status = 'done';
    run.result = full;
    this.broadcast(encodeRunMessage({ t: 'exit', runId: run.runId, ...full }));
  }

  destroy(): void {
    this.handle?.stop();
    if (this.flushTimer) clearTimeout(this.flushTimer);
  }
}
