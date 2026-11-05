import { useEffect, useState } from 'react';
import { lineOf } from './presence';
import { peerHeadIndex } from '../components/editor/remotePresence';
import type { CollabSession } from './useCollab';

export interface PeerView {
  clientId: number;
  name: string;
  color: string;
  isMe: boolean;
  away: boolean;
  /** 1-based line of their cursor, or null if they haven't placed one yet. */
  line: number | null;
}

/**
 * Everyone in the room, for the people panel: name, color, away flag, and the line their
 * cursor is on. Recomputed when presence changes OR the document changes (an edit above
 * someone's cursor changes their line number), coalesced to at most once per animation frame.
 */
export function usePresence(session: CollabSession | null): PeerView[] {
  const [peers, setPeers] = useState<PeerView[]>([]);

  useEffect(() => {
    if (!session) return;
    const { provider, text, doc } = session;
    const { awareness } = provider;
    let frame = 0;

    const compute = () => {
      frame = 0;
      const content = text.toString();
      const out: PeerView[] = [];
      awareness.getStates().forEach((raw, clientId) => {
        const s = raw as { user?: { name?: string; color?: string }; away?: boolean };
        if (!s.user?.name) return;
        const head = peerHeadIndex(text, awareness, clientId);
        out.push({
          clientId,
          name: s.user.name,
          color: s.user.color ?? '#888',
          isMe: clientId === doc.clientID,
          away: Boolean(s.away),
          line: head === null ? null : lineOf(content, head),
        });
      });
      // Me first, then everyone else in a stable order.
      out.sort((a, b) => Number(b.isMe) - Number(a.isMe) || a.name.localeCompare(b.name) || a.clientId - b.clientId);
      setPeers(out);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(compute);
    };

    awareness.on('change', schedule);
    text.observe(schedule);
    compute();
    return () => {
      awareness.off('change', schedule);
      text.unobserve(schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [session]);

  return peers;
}
