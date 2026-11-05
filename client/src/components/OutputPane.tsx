import { useEffect, useRef } from 'react';
import type { ExitReason, RunState } from '../lib/useRun';
import { LANGUAGES, type LanguageId } from '../lib/useRoomLanguage';

interface Props extends RunState {
  myName: string;
  lang: LanguageId;
  onLanguage: (id: LanguageId) => void;
  connected: boolean;
}

const BUSY_TEXT: Record<string, string> = {
  'already-running': 'A run is already in progress in this room.',
  'server-busy': 'The server is busy running other rooms’ code. Try again in a moment.',
  unavailable: 'Code execution is not available on this server.',
  'unknown-language': 'That language is not supported.',
  offline: 'You’re offline. Reconnect to run code.',
};

export function exitText(reason: ExitReason, exitCode: number | null, limits: { timeoutMs: number; memoryMb: number } | null): string {
  switch (reason) {
    case 'ok':
      return 'Finished';
    case 'error':
      return `Exited with code ${exitCode}`;
    case 'timeout':
      return `Stopped: time limit (${(limits?.timeoutMs ?? 0) / 1000} s) reached`;
    case 'oom':
      return `Stopped: memory limit (${limits?.memoryMb ?? '?'} MB) reached`;
    case 'output-limit':
      return 'Stopped: too much output';
    case 'stopped':
      return 'Stopped by a user';
    case 'unavailable':
      return 'Code execution is not available on this server';
    default:
      return 'The sandbox failed to run this code';
  }
}

/** The shared output panel: everyone in the room sees the same run, live. */
export function OutputPane({ run, busy, sandbox, start, stop, myName, lang, onLanguage, connected }: Props) {
  const bodyRef = useRef<HTMLPreElement>(null);
  const running = run?.status === 'running';
  const canRun = Boolean(sandbox?.available) && connected && !running;
  const available = new Set(sandbox?.languages.map((l) => l.id) ?? []);

  // Keep the newest output in view while it streams.
  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [run?.output, run?.status]);

  const limitsTitle = sandbox?.limits
    ? `Runs in an isolated container: no network, ${sandbox.limits.memoryMb} MB memory, ${sandbox.limits.timeoutMs / 1000} s time limit.`
    : 'Code execution is not available on this server.';

  return (
    <aside className="output-pane" aria-label="Output">
      <div className="pane-header">
        <span className="pane-title">
          Output
          <label className="sr-only" htmlFor="lang-select">
            Room language
          </label>
          <select
            id="lang-select"
            className="lang-select"
            value={lang}
            onChange={(e) => onLanguage(e.target.value as LanguageId)}
            disabled={running}
            title="Language for everyone in this room"
            data-testid="language"
          >
            {LANGUAGES.map((l) => (
              <option key={l.id} value={l.id} disabled={sandbox !== null && !available.has(l.id)}>
                {l.label}
              </option>
            ))}
          </select>
        </span>
        {running ? (
          <button className="btn btn-sm btn-stop" onClick={stop} data-testid="stop">
            ■ Stop
          </button>
        ) : (
          <button
            className="btn btn-sm btn-run"
            onClick={() => start(lang, myName)}
            disabled={!canRun}
            title={canRun ? `${limitsTitle} (Ctrl/⌘+Enter)` : limitsTitle}
            data-testid="run"
          >
            ▶ Run
          </button>
        )}
      </div>
      <pre className="output-body" ref={bodyRef} data-testid="output" data-status={run?.status ?? 'idle'} aria-live="polite">
        {!run && (
          <span className="muted">
            {sandbox?.available === false
              ? 'Code execution is not available on this server.'
              : 'Press Run (Ctrl/⌘+Enter) to execute the file. Everyone in the room sees the output live.'}
          </span>
        )}
        {run && (
          <>
            <span className="run-banner muted" data-testid="run-banner">
              ▶ {run.by} ran {run.fileName} ({run.label})
            </span>
            {'\n'}
            {run.output.map((c, i) => (
              <span key={i} className={c.s === 'e' ? 'stderr' : 'stdout'}>
                {c.d}
              </span>
            ))}
            {running && <span className="cursor-blink" aria-hidden>▍</span>}
            {run.result && (
              <span className={`run-exit exit-${run.result.reason}`} data-testid="run-exit" data-reason={run.result.reason}>
                {'\n'}— {exitText(run.result.reason, run.result.exitCode, sandbox?.limits ?? null)} · {(run.result.durationMs / 1000).toFixed(2)} s
                {run.result.truncated ? ' · output truncated' : ''}
              </span>
            )}
          </>
        )}
      </pre>
      {busy && (
        <div className="run-busy" role="alert" data-testid="run-busy">
          {BUSY_TEXT[busy] ?? busy}
        </div>
      )}
    </aside>
  );
}
