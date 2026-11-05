import { useCallback, useEffect, useState } from 'react';
import type { CollabSession } from './useCollab';

/** Must match server/src/rooms/Room.ts (META_KEY) and server/src/sandbox/languages.ts. */
export const META_KEY = 'meta';
export const DEFAULT_LANGUAGE = 'python';
export const LANGUAGES = [
  { id: 'python', label: 'Python 3.12', fileName: 'main.py' },
  { id: 'javascript', label: 'JavaScript (Node 24)', fileName: 'main.js' },
] as const;
export type LanguageId = (typeof LANGUAGES)[number]['id'];

/**
 * The room's language is stored INSIDE the shared document (a Y.Map next to the code), so a
 * change by anyone syncs to everyone instantly, survives restarts with the code, and is what
 * the server uses when someone presses Run.
 */
export function useRoomLanguage(session: CollabSession | null): [LanguageId, (id: LanguageId) => void] {
  const [lang, setLang] = useState<LanguageId>(DEFAULT_LANGUAGE);

  useEffect(() => {
    if (!session) return;
    const meta = session.doc.getMap(META_KEY);
    const read = () => {
      const v = meta.get('language');
      setLang(LANGUAGES.some((l) => l.id === v) ? (v as LanguageId) : DEFAULT_LANGUAGE);
    };
    read();
    meta.observe(read);
    return () => meta.unobserve(read);
  }, [session]);

  const set = useCallback(
    (id: LanguageId) => {
      session?.doc.getMap(META_KEY).set('language', id);
    },
    [session],
  );
  return [lang, set];
}
