import { useCallback, useEffect, useRef, useState } from 'react';
import { EditorView } from '@codemirror/view';
import { CodeEditor } from './editor/CodeEditor';
import { flashPeer, peerHeadIndex } from './editor/remotePresence';
import { PeoplePanel } from './PeoplePanel';
import { useCollab, type ConnectionStatus } from '../lib/useCollab';
import { usePresence } from '../lib/usePresence';
import { useRun } from '../lib/useRun';
import { useRoomLanguage } from '../lib/useRoomLanguage';
import { OutputPane } from './OutputPane';

interface Props {
  roomId: string;
  navigate: (path: string) => void;
}

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connecting: 'Connecting…',
  connected: 'Live',
  disconnected: 'Offline: edits are kept and will sync on reconnect',
};

export function RoomPage({ roomId, navigate }: Props) {
  const { session, status, hasSynced, me, rename } = useCollab(roomId);
  const peers = usePresence(session);
  const runState = useRun(session);
  const [lang, setLang] = useRoomLanguage(session);
  const canRun = status === 'connected' && runState.run?.status !== 'running' && Boolean(runState.sandbox?.available);

  // Ctrl/⌘+Enter runs the file. Capture phase so it wins over the editor's own Mod-Enter binding.
  const { start } = runState;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        if (canRun) start(lang, me.name);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [canRun, start, me.name, lang]);
  const viewRef = useRef<EditorView | null>(null);
  const [copied, setCopied] = useState(false);

  const onView = useCallback((v: EditorView | null) => {
    viewRef.current = v;
  }, []);

  /** Scroll to a collaborator's cursor and re-show their name label (without moving my own cursor). */
  const jumpTo = useCallback(
    (clientId: number) => {
      const view = viewRef.current;
      if (!view || !session) return;
      const index = peerHeadIndex(session.text, session.provider.awareness, clientId);
      if (index === null) return;
      view.dispatch({
        effects: [EditorView.scrollIntoView(Math.min(index, view.state.doc.length), { y: 'center' }), flashPeer.of(clientId)],
      });
    },
    [session],
  );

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
        <PeoplePanel peers={peers} myName={me.name} onRename={rename} onJump={jumpTo} />
        <span className={`status status-${status}`} data-testid="status" data-status={status} role="status">
          <span className="dot" aria-hidden />
          {STATUS_LABEL[status]}
        </span>
      </header>

      <main className="workspace">
        <section className="editor-pane" aria-label="Code editor">
          {session && hasSynced ? (
            <CodeEditor text={session.text} awareness={session.provider.awareness} onView={onView} language={lang} />
          ) : (
            // Wait for the first sync before showing the editor, so nobody types into an
            // empty document that is about to be replaced by the room's real contents.
            <div className="editor-loading">Joining room…</div>
          )}
        </section>

        <OutputPane {...runState} myName={me.name} lang={lang} onLanguage={setLang} connected={status === 'connected'} />
      </main>
    </div>
  );
}
