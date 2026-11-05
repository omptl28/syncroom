/**
 * Who am I in this room? A friendly random name and a cursor color.
 * No accounts: this is presence-only identity. People can rename themselves (week 3).
 */
export interface Identity {
  name: string;
  color: string;
  /** Translucent version of `color` for selection highlights. */
  colorLight: string;
}

const ADJECTIVES = ['Swift', 'Clever', 'Brave', 'Calm', 'Bright', 'Curious', 'Lucky', 'Quiet', 'Bold', 'Witty'];
const ANIMALS = ['Otter', 'Falcon', 'Panda', 'Fox', 'Koala', 'Heron', 'Lynx', 'Orca', 'Gecko', 'Raven'];
// High-contrast hues that stay readable on the dark editor background.
export const CURSOR_COLORS = ['#f78166', '#d2a8ff', '#7ee787', '#79c0ff', '#ffa657', '#ff7b72', '#56d4dd', '#e3b341'];

const STORAGE_KEY = 'syncroom.identity';

export function randomIdentity(rand: () => number = Math.random): Identity {
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const color = pick(CURSOR_COLORS);
  return { name: `${pick(ADJECTIVES)} ${pick(ANIMALS)}`, color, colorLight: `${color}33` };
}

/**
 * Same identity across reloads of a tab, so you don't become a "new person" every refresh.
 * sessionStorage (not localStorage) is per tab: two tabs in one browser are two people,
 * which is what you want when demoing or testing a room alone.
 */
export function loadIdentity(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = safeSessionStorage()): Identity {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Identity>;
      if (parsed.name && parsed.color && parsed.colorLight) return parsed as Identity;
    }
  } catch {
    /* corrupted or blocked storage: fall through */
  }
  const id = randomIdentity();
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(id));
  } catch {
    /* private mode etc. */
  }
  return id;
}

/** Persist a changed identity (e.g. after a rename) for this tab. */
export function saveIdentity(id: Identity, storage: Pick<Storage, 'setItem'> | undefined = safeSessionStorage()): void {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(id));
  } catch {
    /* storage blocked: the rename still applies for this session */
  }
}

function safeSessionStorage(): Storage | undefined {
  try {
    return typeof sessionStorage === 'undefined' ? undefined : sessionStorage;
  } catch {
    return undefined;
  }
}
