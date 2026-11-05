import { useEffect, useState, type FormEvent } from 'react';
import { API_BASE } from '../lib/config';
import { normalizeRoomInput, roomPath } from '../lib/routes';
import { prefetchRoomPage } from '../lib/roomPageLoader';

interface Props {
  navigate: (path: string) => void;
}

export function Landing({ navigate }: Props) {
  const [joinInput, setJoinInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(prefetchRoomPage, []);

  async function createRoom() {
    setCreating(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/api/rooms`, { method: 'POST' });
      if (!res.ok) throw new Error(`server answered ${res.status}`);
      const { id } = (await res.json()) as { id: string };
      navigate(roomPath(id));
    } catch (err) {
      setError(`Could not create a room (${err instanceof Error ? err.message : 'network error'}). Is the server running?`);
      setCreating(false);
    }
  }

  function join(e: FormEvent) {
    e.preventDefault();
    const id = normalizeRoomInput(joinInput);
    if (!id) {
      setError('That does not look like a room link or ID. IDs use letters, digits, - and _ (3 to 64 characters).');
      return;
    }
    navigate(roomPath(id));
  }

  return (
    <main className="landing">
      <div className="landing-card">
        <h1>
          <span className="logo-mark" aria-hidden>
            {'</>'}
          </span>{' '}
          SyncRoom
        </h1>
        <p className="tagline">Edit code together, live. Share the link and everyone types in the same file.</p>
        <ul className="features" aria-label="What you get">
          <li>
            <span aria-hidden>⚡</span> Real-time editing that never loses a keystroke
          </li>
          <li>
            <span aria-hidden>👥</span> Live cursors and names for everyone in the room
          </li>
          <li>
            <span aria-hidden>▶</span> Run Python or JavaScript in a locked-down sandbox, with output for all
          </li>
          <li>
            <span aria-hidden>💾</span> Rooms are saved: come back to the same link later
          </li>
        </ul>

        <button className="btn btn-primary btn-lg" onClick={createRoom} disabled={creating} data-testid="create-room">
          {creating ? 'Creating…' : 'Create a room'}
        </button>

        <div className="divider">
          <span>or join one</span>
        </div>

        <form onSubmit={join} className="join-form">
          <label htmlFor="join" className="sr-only">
            Room link or ID
          </label>
          <input
            id="join"
            value={joinInput}
            onChange={(e) => setJoinInput(e.target.value)}
            placeholder="Paste a room link or ID"
            autoComplete="off"
            spellCheck={false}
          />
          <button className="btn" type="submit">
            Join
          </button>
        </form>

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </main>
  );
}
