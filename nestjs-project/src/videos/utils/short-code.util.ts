import { randomBytes } from 'node:crypto';

const URL_SAFE_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export const SHORT_CODE_LENGTH = 11;

/**
 * Generates a cryptographically random, URL-safe short code.
 * Uses bitmask `byte & 63` against a 64-character alphabet for zero modulo bias.
 */
export function generateShortCode(length = SHORT_CODE_LENGTH): string {
  const bytes = randomBytes(length);
  let result = '';

  for (let i = 0; i < length; i += 1) {
    result += URL_SAFE_ALPHABET[bytes[i] & 63];
  }

  return result;
}
