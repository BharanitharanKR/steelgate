import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const DEFAULT_PREFIX = 'sg_live_';

export interface GeneratedToken {
  rawToken: string;
  tokenHash: string;
  tokenPrefix: string;
}

/**
 * Generate a high-entropy virtual endpoint Bearer token and its SHA-256 hash.
 */
export function generateEndpointToken(prefix = DEFAULT_PREFIX): GeneratedToken {
  const randomPart = randomBytes(24).toString('base64url');
  const rawToken = `${prefix}${randomPart}`;
  return {
    rawToken,
    tokenHash: hashToken(rawToken),
    tokenPrefix: rawToken.slice(0, prefix.length + 6),
  };
}

export function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function verifyToken(rawToken: string, expectedHashHex: string): boolean {
  const actual = Buffer.from(hashToken(rawToken), 'hex');
  const expected = Buffer.from(expectedHashHex, 'hex');
  if (actual.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(actual, expected);
}
