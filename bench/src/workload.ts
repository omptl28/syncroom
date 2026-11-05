/**
 * Concurrent editing workload shared by the CRDT and naive-baseline experiments.
 *
 * Every insert adds a unique, self-delimiting token like <c3.17> (client 3, op 17), so after
 * the run we can audit the final document exactly: which tokens survived, which vanished
 * (lost edits), which came back after being deleted (resurrected), which appear twice.
 * Inserts land only on token boundaries so a token is never split by another insert.
 */
import { mulberry32 } from './stats.js';
import { sleep, waitFor } from './proc.js';
import type { DocClient } from './clients.js';

const TOKEN_RE = /<c\d+\.\d+>/g;

export function tokensIn(text: string): string[] {
  return text.match(TOKEN_RE) ?? [];
}

function boundaries(text: string): number[] {
  const out = [0, text.length];
  for (const m of text.matchAll(TOKEN_RE)) out.push(m.index + m[0].length);
  return out;
}

export interface WorkloadOptions {
  opsPerClient: number;
  /** Mean gap between one client's consecutive edits (exponentially distributed), ms. */
  meanGapMs: number;
  /** Fraction of ops that delete an existing token instead of inserting one. */
  deleteFrac: number;
  seed: number;
}

export interface WorkloadLog {
  inserted: Set<string>;
  deleted: Set<string>;
  ops: number;
}

/** Runs all clients' edit streams concurrently and returns what was intended. */
export async function runWorkload(clients: DocClient[], o: WorkloadOptions): Promise<WorkloadLog> {
  const log: WorkloadLog = { inserted: new Set(), deleted: new Set(), ops: 0 };
  await Promise.all(
    clients.map(async (c, ci) => {
      const rand = mulberry32(o.seed * 1000 + ci);
      for (let j = 0; j < o.opsPerClient; j++) {
        await sleep(-Math.log(1 - rand()) * o.meanGapMs);
        const text = c.text();
        const present = tokensIn(text);
        if (rand() < o.deleteFrac && present.length > 0) {
          const tok = present[Math.floor(rand() * present.length)]!;
          const at = text.indexOf(tok);
          c.delete(at, tok.length);
          log.deleted.add(tok);
        } else {
          const tok = `<c${ci}.${j}>`;
          const b = boundaries(text);
          c.insert(b[Math.floor(rand() * b.length)]!, tok);
          log.inserted.add(tok);
        }
        log.ops++;
      }
    }),
  );
  return log;
}

export interface Audit {
  /** Every client shows the same text, and a fresh joiner sees that same text. */
  converged: boolean;
  /** Fraction of intended-surviving tokens present in the room's final document. */
  survival: number;
  expected: number;
  lost: number;
  resurrected: number;
  duplicated: number;
  settleMs: number;
}

/**
 * Waits for the room to go quiet, then audits it. The room's "final document" is what a
 * brand-new joiner receives: that is what anyone opening the link afterwards would see.
 */
export async function settleAndAudit(
  clients: DocClient[],
  makeJoiner: () => DocClient,
  log: WorkloadLog,
  settleTimeoutMs: number,
): Promise<Audit> {
  const t0 = performance.now();
  const allEqual = () => clients.every((c) => c.text() === clients[0]!.text());
  await waitFor(allEqual, settleTimeoutMs, 10);
  const settleMs = performance.now() - t0;
  await sleep(50); // let any trailing message land

  const joiner = makeJoiner();
  await joiner.ready();
  await sleep(50);
  const finalText = joiner.text();
  joiner.close();

  const converged = allEqual() && clients[0]!.text() === finalText;
  const final = tokensIn(finalText);
  const finalSet = new Set(final);
  const expected = [...log.inserted].filter((t) => !log.deleted.has(t));
  const present = expected.filter((t) => finalSet.has(t)).length;
  return {
    converged,
    survival: expected.length ? present / expected.length : 1,
    expected: expected.length,
    lost: expected.length - present,
    resurrected: [...log.deleted].filter((t) => finalSet.has(t)).length,
    duplicated: final.length - finalSet.size,
    settleMs,
  };
}
