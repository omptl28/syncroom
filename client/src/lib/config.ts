import { apiBase, buildWsUrl } from './urls';

/** Resolved once at startup from the page's own location (see urls.ts for the rules). */
export const SYNC_URL = buildWsUrl(window.location, import.meta.env.VITE_SYNC_URL as string | undefined);
export const API_BASE = apiBase(import.meta.env.VITE_API_URL as string | undefined);
