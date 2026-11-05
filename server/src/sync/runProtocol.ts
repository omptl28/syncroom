/**
 * "Run" messages ride the room's existing WebSocket as message type 4, next to y-websocket's
 * types 0-3. The payload is a JSON string (runs are rare and small, so readability beats
 * compactness here). Run output is NEVER stored in the Y.Doc: it is ephemeral, like presence.
 *
 * Client -> server
 *   { t: 'run', lang?: 'python', by?: 'Ada' }     run the room's CURRENT document
 *   { t: 'stop' }                                  stop the room's active run
 *
 * Server -> every client in the room
 *   { t: 'start', runId, by, lang, label, fileName, at }
 *   { t: 'out', runId, s: 'o' | 'e', d: '...' }    stdout / stderr text, batched every ~15 ms
 *   { t: 'exit', runId, reason, exitCode, durationMs, firstOutputMs, outputBytes, truncated }
 *   { t: 'snapshot', run }                         sent to someone joining mid-run or after one
 * Server -> the requester only
 *   { t: 'busy', reason }                          already running / queue full / unavailable
 */
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';

export const MESSAGE_RUN = 4;

export type ClientRunMessage = { t: 'run'; lang?: string; by?: string } | { t: 'stop' };

export function encodeRunMessage(msg: object): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_RUN);
  encoding.writeVarString(enc, JSON.stringify(msg));
  return encoding.toUint8Array(enc);
}

/** Parses a client run message; returns null for anything malformed. */
export function readClientRunMessage(decoder: decoding.Decoder): ClientRunMessage | null {
  try {
    const raw = JSON.parse(decoding.readVarString(decoder)) as Record<string, unknown>;
    if (raw.t === 'stop') return { t: 'stop' };
    if (raw.t === 'run') {
      return {
        t: 'run',
        lang: typeof raw.lang === 'string' ? raw.lang.slice(0, 32) : undefined,
        by: typeof raw.by === 'string' ? raw.by.slice(0, 64) : undefined,
      };
    }
  } catch {
    /* fall through */
  }
  return null;
}
