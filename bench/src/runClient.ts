/**
 * A headless room participant that can press Run (week 4+) and records run messages
 * (start / out / exit / busy / snapshot) with their arrival times.
 */
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { sleep, waitFor } from './proc.js';
import { YjsClient } from './clients.js';

export const MESSAGE_RUN = 4;
/** Idle time before every measured run (the server ignores Run presses < 500 ms apart from one connection). */
export const IDLE_MS = 520;

export type Msg = { t: string; at: number; [k: string]: unknown };

/** A headless room participant that can press Run and records run messages with arrival times. */
export class Runner extends YjsClient {
  msgs: Msg[] = [];
  constructor(wsBase: string, room: string) {
    super(wsBase, room);
    (this.provider as unknown as { messageHandlers: unknown[] }).messageHandlers[MESSAGE_RUN] = (_e: unknown, d: decoding.Decoder) => {
      const m = JSON.parse(decoding.readVarString(d)) as Msg;
      m.at = performance.now();
      this.msgs.push(m);
    };
  }
  send(m: object) {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_RUN);
    encoding.writeVarString(enc, JSON.stringify(m));
    this.provider.ws!.send(encoding.toUint8Array(enc));
  }
  setCode(code: string) {
    this.ytext.delete(0, this.ytext.length);
    this.ytext.insert(0, code);
  }
  output(from = 0) {
    return this.msgs
      .slice(from)
      .filter((m) => m.t === 'out')
      .map((m) => m.d as string)
      .join('');
  }
  /** Press Run, wait for the exit; returns timings relative to the press. */
  async run(timeoutMs = 20000) {
    const from = this.msgs.length;
    await sleep(IDLE_MS); // the server ignores Run presses < 500 ms apart from one connection
    const t0 = performance.now();
    this.send({ t: 'run', lang: 'python', by: 'bench' });
    const ok = await waitFor(() => this.msgs.slice(from).some((m) => m.t === 'exit' || m.t === 'busy'), timeoutMs, 2);
    const mine = this.msgs.slice(from);
    const exit = mine.find((m) => m.t === 'exit');
    const firstOut = mine.find((m) => m.t === 'out');
    return {
      ok: ok && Boolean(exit),
      exit,
      busy: mine.find((m) => m.t === 'busy'),
      firstOutputMs: firstOut ? firstOut.at - t0 : NaN,
      totalMs: exit ? exit.at - t0 : NaN,
      output: this.output(from),
      msgsFrom: from,
    };
  }
}

