/**
 * Languages the sandbox can run. Each one is a Docker image plus a command that reads the
 * program from STDIN (so code never touches the host's disk and needs no bind mount).
 */
export interface Language {
  id: string;
  label: string;
  image: string;
  /** Command run inside the container; the program text arrives on stdin. */
  cmd: string[];
  /** Extra environment variables for the container. */
  env: Record<string, string>;
  /** File name shown in the UI. */
  fileName: string;
}

export const LANGUAGES: Record<string, Language> = {
  python: {
    id: 'python',
    label: 'Python 3.12',
    image: 'python:3.12-slim',
    // -u: unbuffered, so output streams line by line instead of arriving all at the end.
    cmd: ['python', '-u', '-'],
    env: { PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' },
    fileName: 'main.py',
  },
};

export const DEFAULT_LANGUAGE = 'python';

export function getLanguage(id: unknown): Language | null {
  return typeof id === 'string' && Object.hasOwn(LANGUAGES, id) ? LANGUAGES[id]! : null;
}
