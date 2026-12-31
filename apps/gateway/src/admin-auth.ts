import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

/**
 * Optional constant-time admin token verification for /api/* routes when STEELGATE_ADMIN_TOKEN is set.
 */
export function isAdminAuthorized(req: IncomingMessage, expectedToken?: string): boolean {
  if (!expectedToken) {
    return true;
  }
  const headerAuth = req.headers.authorization ?? '';
  const bearer = headerAuth.startsWith('Bearer ') ? headerAuth.slice(7).trim() : '';
  const headerKey = typeof req.headers['x-steelgate-admin'] === 'string'
    ? req.headers['x-steelgate-admin'].trim()
    : '';
  const candidate = bearer || headerKey;
  if (!candidate) {
    return false;
  }
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}
