import { useState } from 'react';
import { CodeEditor } from './CodeEditor';
import { useCollab, type ConnectionStatus, type Peer } from '../lib/useCollab';
import type { Identity } from '../lib/identity';

interface Props {
  roomId: string;
  identity: Identity;
  navigate: (path: string) => void;
}

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connecting: 'Connecting…',
  connected: 'Live',
  disconnected: 'Offline: edits are kept and will sync on reconnect',
};

export function RoomPage({ roomId, identity, navigate }: Props) {
  const { session, status, hasSynced, peers } = useCollab(roomId, identity);
  const [copied, setCopied] = useState(false);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard can be blocked (insecure origin, permissions); the URL bar still works */
    }
  }

  return (
    <div className="room">
      <header className="topbar">
        <button className="brand" onClick={() => navigate('/')} title="Back to start">
          <span className="logo-mark" aria-hidden>
            {'</>'}
          </span>{' '}
          SyncRoom
        </button>
        <div className="room-id" title="Room ID">
          <span className="muted">room</span> <code data-testid="room-id">{roomId}</code>
        </div>
        <button className="btn btn-sm" onClick={copyLink} data-testid="copy-link">
          {copied ? 'Copied!' : 'Copy link'}
        </button>
        <div className="spacer" />
        <PeerList peers={peers} />
        <span className={`status status-${status}`} data-testid="status" data-status={status} role="status">
          <span className="dot" aria-hidden />
          {STATUS_LABEL[status]}
        </span>
      </header>

      <main className="workspace">
        <section className="editor-pane" aria-label="Code editor">
          {session && hasSynced ? (
            <CodeEditor text={session.text} awareness={session.provider.awareness} />
          ) : (
            // Wait for the first sync before showing the editor, so nobody types into an
            // empty document that is about to be replaced by the room's real contents.
            <div className="editor-loading">Joining room…</div>
          )}
        </section>

        <aside className="output-pane" aria-label="Output">
          <div className="pane-header">
            <span>Output</span>
            <button className="btn btn-sm" disabled title="Sandboxed code execution arrives in week 4">
              ▶ Run
            </button>
          </div>
          <pre className="output-body muted">
            Running code lands in week 4 (Docker sandbox, output streamed to everyone in the room).
          </pre>
        </aside>
      </main>
    </div>
  );
}

function PeerList({ peers }: { peers: Peer[] }) {
  return (
    <ul className="peers" aria-label={`${peers.length} people in this room`} data-testid="peers" data-count={peers.length}>
      {peers.slice(0, 6).map((p) => (
        <li key={p.clientId} className="peer" style={{ borderColor: p.color }} title={p.isMe ? `${p.name} (you)` : p.name}>
          <span style={{ background: p.color }}>{initials(p.name)}</span>
        </li>
      ))}
      {peers.length > 6 && <li className="peer more">+{peers.length - 6}</li>}
    </ul>
  );
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((w) => w[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();
}
