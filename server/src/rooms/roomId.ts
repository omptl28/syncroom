import { randomInt } from 'node:crypto';

/**
 * Generated IDs avoid look-alike characters (0/o, 1/l/i) so a link read aloud in an
 * interview still works. 31 symbols ^ 10 chars ≈ 8e14 combinations (~49 bits): far too many to guess.
 */
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
export const GENERATED_ID_LENGTH = 10;

/** Any ID typed into a URL must match this. Letters, digits, '-' and '_', 3 to 64 chars. */
export const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{3,64}$/;

export function generateRoomId(length = GENERATED_ID_LENGTH): string {
  let out = '';
  // crypto.randomInt is uniform (no modulo bias) and cryptographically random.
  for (let i = 0; i < length; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

export function isValidRoomId(id: unknown): id is string {
  return typeof id === 'string' && ROOM_ID_PATTERN.test(id);
}
