import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { REPO_ROOT } from './report.js';

export interface Service {
  port: number;
  child: ChildProcess;
  stop: () => Promise<void>;
}

/**
 * Starts a server in its OWN process and waits for it to print a JSON line containing
 * `"port"`. Separate processes matter for measurement: if the server shared the benchmark's
 * event loop, client work and server work would delay each other and inflate latencies.
 */
export function startProcess(
  args: string[],
  env: Record<string, string> = {},
  { timeoutMs = 15000 }: { timeoutMs?: number } = {},
): Promise<Service> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: REPO_ROOT,
      env: { ...process.env, PORT: '0', HOST: '127.0.0.1', LOG_LEVEL: 'info', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let buf = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        reject(new Error(`timed out starting ${args.join(' ')}`));
      }
    }, timeoutMs);
    child.stdout!.on('data', (chunk: Buffer) => {
      if (settled) return;
      buf += chunk.toString();
      for (const line of buf.split('\n')) {
        try {
          const j = JSON.parse(line) as { port?: number };
          if (typeof j.port === 'number') {
            settled = true;
            clearTimeout(timer);
            resolve({
              port: j.port,
              child,
              stop: () =>
                new Promise<void>((res) => {
                  if (child.exitCode !== null) return res();
                  child.once('exit', () => res());
                  child.kill('SIGTERM');
                  setTimeout(() => child.kill('SIGKILL'), 3000).unref();
                }),
            });
            return;
          }
        } catch {
          /* not a JSON line yet */
        }
      }
    });
    child.stderr!.on('data', (d: Buffer) => {
      const s = d.toString();
      if (!/dropping slow consumer|malformed/.test(s)) process.stderr.write(`[${path.basename(args.at(-1) ?? '')}] ${s}`);
    });
    child.once('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`${args.join(' ')} exited early with code ${code}`));
      }
    });
  });
}

const tsxArgs = (file: string) => ['--import', 'tsx', path.join(REPO_ROOT, 'bench', 'src', file)];

/** The real SyncRoom server, compiled (run `npm run build` first). */
export const startSyncRoom = (env: Record<string, string> = {}) =>
  // LOG_LEVEL must stay 'info': we learn the port from the "server listening" log line.
  startProcess([path.join(REPO_ROOT, 'server', 'dist', 'index.js')], { ...env, LOG_LEVEL: 'info' });

export const startRawRelay = () => startProcess(tsxArgs('baselines/rawRelay.ts'));
export const startNaiveServer = () => startProcess(tsxArgs('baselines/naiveServer.ts'));
export const startLatencyProxy = (targetPort: number, delayMs: number, jitterMs: number) =>
  startProcess(tsxArgs('baselines/latencyProxy.ts'), {
    TARGET_PORT: String(targetPort),
    DELAY_MS: String(delayMs),
    JITTER_MS: String(jitterMs),
  });

export async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  return (await r.json()) as T;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function waitFor(pred: () => boolean, timeoutMs: number, pollMs = 5): Promise<boolean> {
  const start = performance.now();
  while (!pred()) {
    if (performance.now() - start > timeoutMs) return false;
    await sleep(pollMs);
  }
  return true;
}
