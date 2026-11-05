import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { PeerView } from '../lib/usePresence';
import { initials, MAX_NAME_LENGTH } from '../lib/presence';

interface Props {
  peers: PeerView[];
  myName: string;
  onRename: (name: string) => boolean;
  /** Scroll the editor to this person's cursor. */
  onJump: (clientId: number) => void;
}

/**
 * "Who's here": avatar stack in the top bar; clicking it opens a panel listing everyone with
 * their color, name, cursor line, and away status. Your own row lets you rename yourself.
 */
export function PeoplePanel({ peers, myName, onRename, onJump }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // Close on outside click or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !rootRef.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const count = peers.length;
  return (
    <div className="people" ref={rootRef}>
      <button
        className="people-toggle"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`${count} ${count === 1 ? 'person' : 'people'} in this room. Show list`}
        data-testid="peers"
        data-count={count}
      >
        <span className="avatars" aria-hidden>
          {peers.slice(0, 5).map((p) => (
            <span key={p.clientId} className={`avatar${p.away ? ' away' : ''}`} style={{ background: p.color }} title={p.name}>
              {initials(p.name)}
            </span>
          ))}
          {count > 5 && <span className="avatar more">+{count - 5}</span>}
        </span>
        <span className="people-count">{count}</span>
      </button>

      {open && (
        <div className="people-panel" role="dialog" aria-label="People in this room" data-testid="people-panel">
          <div className="people-panel-title">In this room</div>
          <ul>
            {peers.map((p) => (
              <li key={p.clientId} className="peer-row" data-testid="peer-row" data-me={p.isMe} data-line={p.line ?? ''} data-away={p.away}>
                <span className="dot" style={{ background: p.color }} aria-hidden />
                {p.isMe ? (
                  <RenameField name={myName} onRename={onRename} />
                ) : (
                  <button
                    className="peer-name linkish"
                    onClick={() => onJump(p.clientId)}
                    disabled={p.line === null}
                    title={p.line === null ? 'No cursor yet' : `Jump to ${p.name}'s cursor`}
                  >
                    {p.name}
                  </button>
                )}
                <span className="peer-meta muted">
                  {p.isMe ? 'you' : p.away ? 'away' : p.line === null ? 'no cursor yet' : `line ${p.line}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function RenameField({ name, onRename }: { name: string; onRename: (n: string) => boolean }) {
  const [value, setValue] = useState(name);
  const [error, setError] = useState(false);
  useEffect(() => setValue(name), [name]);

  const commit = (e?: FormEvent) => {
    e?.preventDefault();
    if (value === name) return;
    const ok = onRename(value);
    setError(!ok);
    if (!ok) setValue(name);
  };

  return (
    <form onSubmit={commit} className="rename-form">
      <label htmlFor="my-name" className="sr-only">
        Your display name
      </label>
      <input
        id="my-name"
        data-testid="rename-input"
        value={value}
        maxLength={MAX_NAME_LENGTH * 2}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => commit()}
        aria-invalid={error}
        spellCheck={false}
        autoComplete="off"
      />
    </form>
  );
}
