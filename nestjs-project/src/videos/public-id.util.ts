import { randomBytes } from 'crypto';

// URL-safe base62 alphabet — no look-alike-sensitive separators, safe in a path.
const ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const DEFAULT_LENGTH = 11;

/**
 * Generates a short, unique-by-construction public id for a video URL.
 *
 * 11 base62 chars ≈ 65 bits of entropy, so collisions are astronomically
 * unlikely. The database still carries a UNIQUE constraint as the source of
 * truth; the service retries on the rare conflict.
 */
export function generatePublicId(length = DEFAULT_LENGTH): string {
  const bytes = randomBytes(length);
  let id = '';
  for (let i = 0; i < length; i++) {
    id += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return id;
}
