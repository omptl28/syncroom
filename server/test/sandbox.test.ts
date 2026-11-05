/**
 * Week 4: code execution in the Docker sandbox, end to end through the room WebSocket.
 * Needs a reachable Docker engine (Colima/Docker Desktop); skipped automatically otherwise.
 */
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { startServer, type RunningServer } from '../src/server.js';
import { findDockerBin } from '../src/sandbox/Sandbox.js';
import { MESSAGE_RUN } from '../src/sync/runProtocol.js';
import { connectClient, waitFor, waitSynced, type TestClient } from './helpers.js';

const DOCKER = findDockerBin();
const dockerUp = (() => {
  try {
    execFileSync(DOCKER, ['version', '--format', '{{.Server.Version}}'], { stdio: 'pipe', timeout: 8000 });
    return true;
  } catch {
    return false;
  }
})();

type Msg = { t: string; [k: string]: unknown };
interface RunClient extends TestClient {
  msgs: Msg[];
  send: (m: object) => void;
  output: () => string;
  exit: () => Msg | undefined;
}

let srv: RunningServer;
const clients: RunClient[] = [];
let n = 0;

function join(roomId: string): RunClient {
  const c = connectClient(srv.wsUrl, roomId) as RunClient;
  c.msgs = [];
  (c.provider as unknown as { messageHandlers: unknown[] }).messageHandlers[MESSAGE_RUN] = (_e: unknown, d: decoding.Decoder) => {
    c.msgs.push(JSON.parse(decoding.readVarString(d)) as Msg);
  };
  c.send = (m) => {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_RUN);
    encoding.writeVarString(enc, JSON.stringify(m));
    c.provider.ws!.send(encoding.toUint8Array(enc));
  };
  c.output = () =>
    c.msgs
      .filter((m) => m.t === 'out')
      .map((m) => m.d as string)
      .join('');
  c.exit = () => c.msgs.findLast((m) => m.t === 'exit');
  clients.push(c);
  return c;
}

/** Puts `code` into a fresh room, runs it, waits for the exit message. */
async function runIn(code: string, timeoutMs = 20000): Promise<{ a: RunClient; b: RunClient; exit: Msg; room: string }> {
  const room = `sandbox-${process.pid}-${++n}`;
  const a = join(room);
  const b = join(room);
  await Promise.all([waitSynced(a), waitSynced(b)]);
  a.text.delete(0, a.text.length);
  a.text.insert(0, code);
  await waitFor(() => srv.rooms.get(room)?.text === code);
  a.send({ t: 'run', lang: 'python', by: 'Tester' });
  await waitFor(() => Boolean(a.exit()) && Boolean(b.exit()), timeoutMs, 'run to finish');
  return { a, b, exit: a.exit()!, room };
}

describe.skipIf(!dockerUp)('sandboxed code execution (Docker)', () => {
  beforeAll(async () => {
    srv = await startServer({
      port: 0,
      host: '127.0.0.1',
      logLevel: 'silent',
      staticDir: null,
      runTimeoutMs: 4000,
      runMemoryMb: 128,
      runOutputBytes: 8 * 1024,
    });
    expect(await srv.sandbox.isAvailable()).toBe(true);
  }, 30000);
  afterAll(async () => {
    clients.forEach((c) => c.destroy());
    await srv.close();
  });

  it('runs the room’s code and streams the output to EVERYONE in the room', async () => {
    const { a, b, exit } = await runIn('print("hello from the sandbox")\nfor i in range(3): print(i)\n');
    expect(exit.reason).toBe('ok');
    expect(exit.exitCode).toBe(0);
    expect(a.output()).toBe('hello from the sandbox\n0\n1\n2\n');
    expect(b.output()).toBe(a.output());
    const start = b.msgs.find((m) => m.t === 'start')!;
    expect(start.by).toBe('Tester');
    expect(start.label).toBe('Python 3.12');
  }, 30000);

  it('separates stderr and reports a non-zero exit for an exception', async () => {
    const { a, exit } = await runIn('print("before")\nraise ValueError("boom")\n');
    expect(exit.reason).toBe('error');
    expect(exit.exitCode).toBe(1);
    const err = a.msgs.filter((m) => m.t === 'out' && m.s === 'e').map((m) => m.d).join('');
    expect(err).toContain('ValueError: boom');
  }, 30000);

  it('ISOLATION: has no network access', async () => {
    const { a, exit } = await runIn(
      [
        'import socket, urllib.request',
        'try:',
        '    urllib.request.urlopen("http://1.1.1.1", timeout=2); print("NETWORK OPEN")',
        'except Exception as e: print("blocked:", type(e).__name__)',
        'try:',
        '    socket.getaddrinfo("example.com", 80); print("DNS OPEN")',
        'except Exception as e: print("dns blocked:", type(e).__name__)',
      ].join('\n'),
    );
    expect(exit.reason).toBe('ok');
    expect(a.output()).toContain('blocked:');
    expect(a.output()).toContain('dns blocked:');
    expect(a.output()).not.toContain('OPEN');
  }, 30000);

  it('ISOLATION: memory cap kills a program that allocates too much', async () => {
    const { exit } = await runIn('x = bytearray(400 * 1024 * 1024)\nprint("allocated")\n');
    expect(exit.reason).toBe('oom');
  }, 30000);

  it('ISOLATION: time limit stops an infinite loop', async () => {
    const { exit } = await runIn('while True:\n    pass\n');
    expect(exit.reason).toBe('timeout');
    expect(exit.durationMs as number).toBeLessThan(4000 + 3000);
  }, 30000);

  it('ISOLATION: a fork bomb is contained by the process limit', async () => {
    const { a, exit } = await runIn(
      [
        'import os',
        'n = 0',
        'while True:',
        '    try:',
        '        if os.fork() == 0:',
        '            while True: pass',
        '        n += 1',
        '    except OSError:',
        '        print("fork refused after", n); break',
      ].join('\n'),
    );
    expect(a.output()).toMatch(/fork refused after \d+/);
    const forks = Number(/after (\d+)/.exec(a.output())![1]);
    expect(forks).toBeLessThan(64);
    expect(['timeout', 'ok']).toContain(exit.reason); // parent ends or children spin until the time limit
  }, 30000);

  it('ISOLATION: root filesystem is read-only, /tmp is writable, and code runs as nobody', async () => {
    const { a, exit } = await runIn(
      [
        'import os',
        'print("uid", os.getuid())',
        'try:',
        '    open("/etc/pwned", "w"); print("ROOTFS WRITABLE")',
        'except OSError as e: print("rootfs:", type(e).__name__)',
        'open("/tmp/ok.txt", "w").write("hi"); print("tmp:", open("/tmp/ok.txt").read())',
      ].join('\n'),
    );
    expect(exit.reason).toBe('ok');
    expect(a.output()).toContain('uid 65534');
    expect(a.output()).toContain('rootfs:');
    expect(a.output()).not.toContain('ROOTFS WRITABLE');
    expect(a.output()).toContain('tmp: hi');
  }, 30000);

  it('ISOLATION: output is capped', async () => {
    const { a, exit } = await runIn('print("x" * 100000)\n');
    expect(exit.reason).toBe('output-limit');
    expect(exit.truncated).toBe(true);
    expect(a.output().length).toBeLessThanOrEqual(8 * 1024);
  }, 30000);

  it('Stop ends a run for everyone; a second Run while one is active is refused', async () => {
    const room = `sandbox-stop-${++n}`;
    const a = join(room);
    const b = join(room);
    await Promise.all([waitSynced(a), waitSynced(b)]);
    a.text.delete(0, a.text.length);
    a.text.insert(0, 'import time\nwhile True:\n    print("tick", flush=True); time.sleep(0.2)\n');
    await waitFor(() => srv.rooms.get(room)?.text.includes('tick') ?? false);
    a.send({ t: 'run', by: 'A' });
    await waitFor(() => b.output().includes('tick'), 15000, 'first tick');
    b.send({ t: 'run', by: 'B' });
    await waitFor(() => b.msgs.some((m) => m.t === 'busy'));
    expect(b.msgs.find((m) => m.t === 'busy')!.reason).toBe('already-running');
    b.send({ t: 'stop' });
    await waitFor(() => Boolean(a.exit()), 10000, 'stop');
    expect(a.exit()!.reason).toBe('stopped');
  }, 30000);

  it('someone who joins after a run sees its output (snapshot)', async () => {
    const { room } = await runIn('print("for latecomers")\n');
    const late = join(room);
    await waitSynced(late);
    await waitFor(() => late.msgs.some((m) => m.t === 'snapshot'));
    const snap = late.msgs.find((m) => m.t === 'snapshot')!.run as { output: { d: string }[]; result: { reason: string } };
    expect(snap.output.map((o) => o.d).join('')).toBe('for latecomers\n');
    expect(snap.result.reason).toBe('ok');
  }, 30000);

  it('another server starting up does NOT sweep away this server’s live run', async () => {
    const room = `sandbox-sweep-${++n}`;
    const a = join(room);
    await waitSynced(a);
    a.text.delete(0, a.text.length);
    a.text.insert(0, 'import time\nprint("start", flush=True)\ntime.sleep(1.5)\nprint("survived")\n');
    await waitFor(() => srv.rooms.get(room)?.text.includes('survived') ?? false);
    a.send({ t: 'run', by: 'A' });
    await waitFor(() => a.output().includes('start'), 15000);
    const other = await startServer({ port: 0, host: '127.0.0.1', logLevel: 'silent', staticDir: null });
    await other.sandbox.sweepLeftovers(); // what every server does at startup
    await waitFor(() => Boolean(a.exit()), 15000);
    await other.close();
    expect(a.exit()!.reason).toBe('ok');
    expect(a.output()).toContain('survived');
  }, 30000);

  it('leaves no containers behind', async () => {
    await new Promise((r) => setTimeout(r, 1500)); // `docker rm` is fire-and-forget after each run
    const out = execFileSync(DOCKER, ['ps', '-aq', '--filter', 'label=syncroom.run=1']).toString().trim();
    expect(out).toBe('');
  }, 30000);

  it('JavaScript: the room’s language (stored in the shared doc) picks the runtime; same isolation', async () => {
    const room = `sandbox-js-${++n}`;
    const a = join(room);
    await waitSynced(a);
    a.doc.getMap('meta').set('language', 'javascript');
    a.text.delete(0, a.text.length);
    a.text.insert(
      0,
      [
        'console.log("node", process.version.split(".")[0]);',
        'console.log("uid", process.getuid());',
        'require("http").get("http://1.1.1.1", () => console.log("NETWORK OPEN")).on("error", (e) => console.log("blocked", e.code));',
      ].join('\n'),
    );
    await waitFor(() => srv.rooms.get(room)?.language === 'javascript' && (srv.rooms.get(room)?.text.includes('blocked') ?? false));
    a.send({ t: 'run', lang: 'python', by: 'A' }); // the client's lang is ignored: the room says javascript
    await waitFor(() => Boolean(a.exit()), 20000);
    expect(a.msgs.find((m) => m.t === 'start')!.label).toBe('JavaScript (Node 24)');
    expect(a.exit()!.reason).toBe('ok');
    expect(a.output()).toContain('node v24');
    expect(a.output()).toContain('uid 65534');
    expect(a.output()).toContain('blocked');
    expect(a.output()).not.toContain('NETWORK OPEN');
  }, 30000);

  it('JavaScript: an infinite loop hits the time limit', async () => {
    const room = `sandbox-js-loop-${++n}`;
    const a = join(room);
    await waitSynced(a);
    a.doc.getMap('meta').set('language', 'javascript');
    a.text.delete(0, a.text.length);
    a.text.insert(0, 'while (true) {}\n');
    await waitFor(() => srv.rooms.get(room)?.language === 'javascript' && (srv.rooms.get(room)?.text.includes('while') ?? false));
    a.send({ t: 'run', by: 'A' });
    await waitFor(() => Boolean(a.exit()), 20000);
    expect(a.exit()!.reason).toBe('timeout');
  }, 30000);

  it('GET /api/sandbox reports availability and limits', async () => {
    const info = (await (await fetch(`${srv.httpUrl}/api/sandbox`)).json()) as Record<string, any>;
    expect(info.available).toBe(true);
    expect(info.limits).toMatchObject({ timeoutMs: 4000, memoryMb: 128, network: false });
    expect(info.languages.map((l: { id: string }) => l.id)).toEqual(['python', 'javascript']);
  });
});

describe('sandbox disabled', () => {
  it('refuses to run code when SANDBOX=off (code never runs on the host)', async () => {
    const off = await startServer({ port: 0, host: '127.0.0.1', logLevel: 'silent', staticDir: null, sandbox: 'off' });
    const prev = srv;
    srv = off;
    const a = join(`sandbox-off-${++n}`);
    await waitSynced(a);
    a.send({ t: 'run' });
    await waitFor(() => a.msgs.some((m) => m.t === 'busy'));
    expect(a.msgs.find((m) => m.t === 'busy')!.reason).toBe('unavailable');
    expect(a.msgs.some((m) => m.t === 'start')).toBe(false);
    a.destroy();
    await off.close();
    srv = prev;
  });
});
