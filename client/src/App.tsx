import { useCallback, useEffect, useMemo, useState } from 'react';
import { Landing } from './components/Landing';
import { parseRoute } from './lib/routes';
import { loadIdentity } from './lib/identity';

import { useRoomPageModule } from './lib/roomPageLoader';
import type { Identity } from './lib/identity';

export function App() {
  const [pathname, setPathname] = useState(window.location.pathname);
  const identity = useMemo(() => loadIdentity(), []);

  useEffect(() => {
    const onPop = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((path: string) => {
    window.history.pushState(null, '', path);
    setPathname(path);
  }, []);

  const route = parseRoute(pathname);
  const title = route.name === 'room' ? `${route.roomId} · SyncRoom` : 'SyncRoom';

  useEffect(() => {
    document.title = title;
  }, [title]);

  switch (route.name) {
    case 'home':
      return <Landing navigate={navigate} />;
    case 'room':
      // key={roomId}: switching rooms fully remounts, so no state leaks between rooms.
      return <RoomRoute key={route.roomId} roomId={route.roomId} identity={identity} navigate={navigate} />;
    default:
      return (
        <main className="landing">
          <div className="landing-card">
            <h1>Page not found</h1>
            <p className="tagline">Room links look like /r/abc123.</p>
            <button className="btn btn-primary" onClick={() => navigate('/')}>
              Go to start
            </button>
          </div>
        </main>
      );
  }
}

/**
 * The editor (CodeMirror + Yjs) is most of the JavaScript, so it is split into its own chunk
 * and loaded only when a room opens (see lib/roomPageLoader.ts for why this isn't React.lazy).
 */
function RoomRoute(props: { roomId: string; identity: Identity; navigate: (path: string) => void }) {
  const mod = useRoomPageModule();
  if (!mod) return <div className="editor-loading">Loading editor…</div>;
  return <mod.RoomPage {...props} />;
}
