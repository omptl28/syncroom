/**
 * Runs untrusted code in a throwaway Docker container and streams its output.
 *
 * The isolation story (every flag below is part of it):
 *   --network none            no network at all: can't call out, can't scan, can't exfiltrate
 *   --memory / --memory-swap  hard RAM cap with no swap; going over gets the process killed (OOM)
 *   --cpus                    CPU share cap, so one run can't starve the server
 *   --pids-limit              caps processes/threads: a fork bomb hits the wall instead of the host
 *   --read-only + --tmpfs     root filesystem is read-only; only a small in-memory /tmp is writable
 *   --user 65534:65534        runs as "nobody", not root, inside the container
 *   --cap-drop ALL            drops every Linux capability (no raw sockets, no chown, no mounts...)
 *   --security-opt no-new-privileges   setuid binaries can't escalate
 *   --ulimit nofile           caps open files
 *   wall-clock timeout        `docker kill` after N seconds (killing the docker CLI alone would
 *                             leave the container running!)
 *   output cap                kill once the program prints more than N bytes
 *   always removed            `docker rm -f` after every run, and leftovers swept at startup
 *
 * Code goes in over STDIN: nothing is written to the host's disk and nothing is mounted.
 * The sync server never executes user code itself: if Docker is unavailable, runs are refused.
 */
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { promisify } from 'node:util';
import type { Language } from './languages.js';
import type { Logger } from '../log.js';

const execFileP = promisify(execFile);

export interface SandboxLimits {
  timeoutMs: number;
  memoryMb: number;
  cpus: number;
  pids: number;
  outputBytes: number;
  tmpfsMb: number;
}

export type ExitReason =
  | 'ok' // exited with status 0
  | 'error' // exited with a non-zero status (e.g. an exception)
  | 'timeout' // hit the wall-clock limit
  | 'oom' // hit the memory limit
  | 'output-limit' // printed too much
  | 'stopped' // someone pressed Stop
  | 'failed' // the sandbox itself failed (Docker error)
  | 'unavailable'; // no Docker: code is never run

export interface RunResult {
  reason: ExitReason;
  exitCode: number | null;
  /** Spawn → container gone (ms). */
  durationMs: number;
  /** Spawn → first byte of output (ms), or null if it printed nothing. */
  firstOutputMs: number | null;
  outputBytes: number;
  detail?: string;
}

export interface RunHandlers {
  onOutput: (stream: 'stdout' | 'stderr', data: string) => void;
  onExit: (result: RunResult) => void;
}

export interface RunHandle {
  id: string;
  stop: () => void;
}

/** Finds the docker CLI: $DOCKER_BIN, then PATH, then ~/.local/bin (where this project installs it). */
export function findDockerBin(): string {
  if (process.env.DOCKER_BIN) return process.env.DOCKER_BIN;
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const p = path.join(dir, 'docker');
    if (dir && existsSync(p)) return p;
  }
  const local = path.join(homedir(), '.local', 'bin', 'docker');
  return existsSync(local) ? local : 'docker';
}

export class Sandbox {
  private available: boolean | null = null;
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  readonly docker = findDockerBin();

  constructor(
    readonly limits: SandboxLimits,
    private readonly opts: { maxConcurrent: number; maxQueued: number; log: Logger; enabled: boolean },
  ) {}

  /** Is a Docker engine reachable? Cached after the first successful check. */
  async isAvailable(): Promise<boolean> {
    if (!this.opts.enabled) return false;
    if (this.available) return true;
    try {
      await execFileP(this.docker, ['version', '--format', '{{.Server.Version}}'], { timeout: 8000 });
      this.available = true;
    } catch (err) {
      this.opts.log.warn('sandbox: docker not available; runs will be refused', { err: String(err).slice(0, 200) });
      this.available = false;
    }
    return this.available;
  }

  /**
   * Remove containers left behind by a crashed server process.
   *
   * Only containers OLDER than any legitimate run (time limit + 60 s grace) are removed: other
   * live server processes on the same Docker host (multiple instances, or parallel test files)
   * have their own runs in flight, and sweeping those would kill them. (Bug found in week 4:
   * a blanket sweep killed a concurrent test's container, which then looked like an OOM.)
   */
  async sweepLeftovers(): Promise<number> {
    if (!(await this.isAvailable())) return 0;
    try {
      const { stdout } = await execFileP(
        this.docker,
        ['ps', '-a', '--filter', 'label=syncroom.run=1', '--format', '{{.ID}} {{.Label "syncroom.started"}}'],
        { timeout: 8000 },
      );
      const cutoff = Date.now() - (this.limits.timeoutMs + 60_000);
      const stale = stdout
        .split('\n')
        .map((l) => l.trim().split(' '))
        .filter(([id, started]) => id && (!started || Number(started) < cutoff))
        .map(([id]) => id!);
      if (stale.length) await execFileP(this.docker, ['rm', '-f', ...stale], { timeout: 15000 });
      return stale.length;
    } catch {
      return 0;
    }
  }

  /** True once we KNOW runs can't happen (disabled, or Docker check failed). */
  get knownUnavailable(): boolean {
    return !this.opts.enabled || this.available === false;
  }

  get running(): number {
    return this.active;
  }
  get queued(): number {
    return this.waiting.length;
  }

  /**
   * Start a run. Returns null if the global queue is full (caller reports "busy").
   * Concurrency: at most `maxConcurrent` containers at once; extra runs wait in a FIFO queue.
   */
  run(lang: Language, code: string, handlers: RunHandlers): RunHandle | null {
    if (this.active >= this.opts.maxConcurrent && this.waiting.length >= this.opts.maxQueued) return null;
    const id = randomBytes(6).toString('hex');
    let stopRequested = false;
    let kill: ((reason: ExitReason) => void) | null = null;

    const begin = () => {
      this.active++;
      void this.execute(id, lang, code, handlers, (k) => {
        kill = k;
        if (stopRequested) k('stopped');
      }).finally(() => {
        this.active--;
        this.waiting.shift()?.();
      });
    };
    if (this.active < this.opts.maxConcurrent) begin();
    else this.waiting.push(begin);

    return {
      id,
      stop: () => {
        stopRequested = true;
        kill?.('stopped');
      },
    };
  }

  private async execute(
    id: string,
    lang: Language,
    code: string,
    handlers: RunHandlers,
    registerKill: (kill: (reason: ExitReason) => void) => void,
  ): Promise<void> {
    const t0 = performance.now();
    if (!(await this.isAvailable())) {
      handlers.onExit({ reason: 'unavailable', exitCode: null, durationMs: 0, firstOutputMs: null, outputBytes: 0 });
      return;
    }
    const L = this.limits;
    const name = `syncroom-run-${id}`;
    const args = [
      'run', '-i',
      '--name', name,
      '--label', 'syncroom.run=1',
      '--label', `syncroom.started=${Date.now()}`,
      '--network', 'none',
      '--memory', `${L.memoryMb}m`,
      '--memory-swap', `${L.memoryMb}m`,
      '--cpus', String(L.cpus),
      '--pids-limit', String(L.pids),
      '--read-only',
      '--tmpfs', `/tmp:rw,nosuid,nodev,size=${L.tmpfsMb}m`,
      '--workdir', '/tmp',
      '--user', '65534:65534',
      '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges',
      '--ulimit', 'nofile=64:64',
      ...Object.entries(lang.env).flatMap(([k, v]) => ['--env', `${k}=${v}`]),
      lang.image,
      ...lang.cmd,
    ];

    let killedFor: ExitReason | null = null;
    let outputBytes = 0;
    let firstOutputMs: number | null = null;
    const child: ChildProcess = spawn(this.docker, args, { stdio: ['pipe', 'pipe', 'pipe'] });

    const kill = (reason: ExitReason) => {
      if (killedFor) return;
      killedFor = reason;
      // Kill the CONTAINER, not just the CLI: killing `docker run` leaves the container running.
      execFile(this.docker, ['kill', name], () => {});
      setTimeout(() => child.kill('SIGKILL'), 2000).unref();
    };
    registerKill(kill);
    const timer = setTimeout(() => kill('timeout'), L.timeoutMs);

    for (const stream of ['stdout', 'stderr'] as const) {
      const decoder = new StringDecoder('utf8'); // never split a multi-byte character across chunks
      child[stream]!.on('data', (buf: Buffer) => {
        if (killedFor === 'output-limit') return;
        if (firstOutputMs === null) firstOutputMs = performance.now() - t0;
        const room = L.outputBytes - outputBytes;
        outputBytes += buf.length;
        if (buf.length > room) {
          const part = decoder.write(buf.subarray(0, Math.max(0, room)));
          if (part) handlers.onOutput(stream, part);
          kill('output-limit');
          return;
        }
        const text = decoder.write(buf);
        if (text) handlers.onOutput(stream, text);
      });
    }

    child.stdin!.on('error', () => {}); // container may exit before reading all input
    child.stdin!.end(code);

    const exitCode: number | null = await new Promise((resolve) => {
      child.on('error', (err) => {
        this.opts.log.error('sandbox: failed to spawn docker', { err: String(err) });
        resolve(null);
      });
      child.on('close', (c) => resolve(c));
    });
    clearTimeout(timer);

    // Ask Docker what really happened (OOM kills look like a plain exit 137 to the CLI), then remove it.
    let oom = false;
    let containerExit: number | null = exitCode;
    try {
      const { stdout } = await execFileP(this.docker, ['inspect', '-f', '{{.State.OOMKilled}} {{.State.ExitCode}}', name], { timeout: 8000 });
      const [o, c] = stdout.trim().split(' ');
      oom = o === 'true';
      containerExit = Number(c);
    } catch {
      /* container never got created (e.g. image missing) */
    }
    execFile(this.docker, ['rm', '-f', name], () => {});

    // Docker's OOMKilled flag is the only reliable OOM signal: an OOM kill and an external
    // `docker kill` BOTH exit with 137 (checked on Colima: OOMKilled true vs false).
    let reason: ExitReason;
    let detail: string | undefined;
    if (killedFor) reason = killedFor;
    else if (oom) reason = 'oom';
    else if (containerExit === 137) {
      reason = 'failed';
      detail = 'killed from outside the sandbox';
    } else if (exitCode === null || exitCode === 125) reason = 'failed'; // 125 = docker itself failed
    else reason = containerExit === 0 ? 'ok' : 'error';

    handlers.onExit({
      reason,
      exitCode: containerExit,
      durationMs: performance.now() - t0,
      firstOutputMs,
      outputBytes,
      ...(detail ? { detail } : {}),
    });
  }
}
