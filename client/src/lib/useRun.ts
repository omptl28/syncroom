import { useCallback, useEffect, useState } from 'react';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { API_BASE } from './config';
import type { CollabSession } from './useCollab';

/** Must match server/src/sync/runProtocol.ts. */
export const MESSAGE_RUN = 4;

export type ExitReason = 'ok' | 'error' | 'timeout' | 'oom' | 'output-limit' | 'stopped' | 'failed' | 'unavailable';

export interface RunResult {
  reason: ExitReason;
  exitCode: number | null;
  durationMs: number;
  firstOutputMs: number | null;
  outputBytes: number;
  truncated: boolean;
}

export interface OutputChunk {
  s: 'o' | 'e';
  d: string;
}

export interface RunView {
  runId: string;
  by: string;
  lang: string;
  label: string;
  fileName: string;
  at: number;
  status: 'running' | 'done';
  output: OutputChunk[];
  result: RunResult | null;
}

export interface SandboxInfo {
  available: boolean;
  languages: { id: string; label: string; fileName: string }[];
  limits: { timeoutMs: number; memoryMb: number; cpus: number; outputBytes: number; network: boolean } | null;
}

export interface RunState {
  run: RunView | null;
  /** Why my last Run press was refused, if it was. */
  busy: string | null;
  sandbox: SandboxInfo | null;
  start: (lang: string, by: string) => void;
  stop: () => void;
}

type ServerMsg =
  | ({ t: 'start' } & Omit<RunView, 'status' | 'output' | 'result'>)
  | { t: 'out'; runId: string; s: 'o' | 'e'; d: string }
  | ({ t: 'exit'; runId: string } & RunResult)
  | { t: 'snapshot'; run: RunView }
  | { t: 'busy'; reason: string };

/**
 * Run code + see output. Messages ride the room's WebSocket as type 4, handled by a custom
 * entry in y-websocket's per-provider `messageHandlers` table (y-websocket itself only knows 0-3).
 */
export function useRun(session: CollabSession | null): RunState {
  const [run, setRun] = useState<RunView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sandbox, setSandbox] = useState<SandboxInfo | null>(null);

  useEffect(() => {
    let alive = true;
    fetch(`${API_BASE}/api/sandbox`)
      .then((r) => r.json() as Promise<SandboxInfo>)
      .then((info) => alive && setSandbox(info))
      .catch(() => alive && setSandbox({ available: false, languages: [], limits: null }));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!session) return;
    const { provider } = session;
    const handlers = (provider as unknown as { messageHandlers: unknown[] }).messageHandlers;
    handlers[MESSAGE_RUN] = (_enc: unknown, decoder: decoding.Decoder) => {
      let msg: ServerMsg;
      try {
        msg = JSON.parse(decoding.readVarString(decoder)) as ServerMsg;
      } catch {
        return;
      }
      switch (msg.t) {
        case 'snapshot':
          setRun(msg.run);
          break;
        case 'start': {
          const { t: _t, ...rest } = msg;
          setRun({ ...rest, status: 'running', output: [], result: null });
          setBusy(null);
          break;
        }
        case 'out':
          setRun((r) => {
            if (!r || r.runId !== msg.runId) return r;
            const output = r.output.slice();
            const last = output.at(-1);
            if (last && last.s === msg.s) output[output.length - 1] = { s: last.s, d: last.d + msg.d };
            else output.push({ s: msg.s, d: msg.d });
            return { ...r, output };
          });
          break;
        case 'exit': {
          const { t: _t, runId, ...result } = msg;
          setRun((r) => (r && r.runId === runId ? { ...r, status: 'done', result } : r));
          break;
        }
        case 'busy':
          setBusy(msg.reason);
          break;
      }
    };
    return () => {
      delete handlers[MESSAGE_RUN];
    };
  }, [session]);

  const send = useCallback(
    (msg: object) => {
      const ws = session?.provider.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        setBusy('offline');
        return;
      }
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MESSAGE_RUN);
      encoding.writeVarString(enc, JSON.stringify(msg));
      ws.send(encoding.toUint8Array(enc));
    },
    [session],
  );

  const start = useCallback((lang: string, by: string) => send({ t: 'run', lang, by }), [send]);
  const stop = useCallback(() => send({ t: 'stop' }), [send]);

  return { run, busy, sandbox, start, stop };
}
