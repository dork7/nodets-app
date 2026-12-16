import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { NextFunction, Request, Response } from 'express';

import { env } from '@/common/utils/envConfig';

export const OWNER_ID = 54894721;
const COOKIE = '__Host-owner_session';
const STATE_COOKIE = '__Host-owner_oauth';
const HOUR = 60 * 60 * 1000;

// Signed-out sessions, by CSRF value (unique per session), until they would have expired.
// Memory is enough: after a restart the GitHub token inside the cookie is still revoked.
const ended = new Map<string, number>();

type Session = { userId: number; token: string; csrf: string; expires: number };

export function configured(): boolean {
 try {
  return Boolean(
   env.GITHUB_APP_CLIENT_ID &&
   env.GITHUB_APP_CLIENT_SECRET &&
   env.OWNER_SESSION_SECRET.length >= 32 &&
   new URL(env.OWNER_DASHBOARD_ORIGIN).origin === env.OWNER_DASHBOARD_ORIGIN &&
   new URL(env.OWNER_DASHBOARD_ORIGIN).protocol === 'https:'
  );
 } catch {
  return false;
 }
}

function key(): Buffer {
 return Buffer.from(env.OWNER_SESSION_SECRET).subarray(0, 32);
}

export function seal(value: unknown): string {
 const iv = randomBytes(12);
 const cipher = createCipheriv('aes-256-gcm', key(), iv);
 const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
 return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function unseal<T>(value: string | undefined): T | null {
 if (!value || value.length > 8192 || !configured()) return null;
 try {
  const raw = Buffer.from(value, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')) as T;
 } catch {
  return null;
 }
}

function cookie(req: Request, name: string): string | undefined {
 return req.headers.cookie
  ?.split(';')
  .map((part) => part.trim())
  .find((part) => part.startsWith(`${name}=`))
  ?.slice(name.length + 1);
}

export function stateFromRequest(req: Request): { state: string; expires: number } | null {
 return unseal(cookie(req, STATE_COOKIE));
}

export function sessionFromRequest(req: Request): Session | null {
 const session = unseal<Session>(cookie(req, COOKIE));
 return session?.userId === OWNER_ID &&
  typeof session.token === 'string' &&
  typeof session.csrf === 'string' &&
  session.expires > Date.now() &&
  !ended.has(session.csrf)
  ? session
  : null;
}

export function setState(res: Response, state: string): void {
 res.cookie(STATE_COOKIE, seal({ state, expires: Date.now() + 10 * 60 * 1000 }), {
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  path: '/',
  maxAge: 10 * 60 * 1000,
 });
}

export function clearState(res: Response): void {
 res.clearCookie(STATE_COOKIE, { secure: true, sameSite: 'lax', path: '/' });
}

export function setSession(res: Response, token: string): void {
 res.cookie(
  COOKIE,
  seal({ userId: OWNER_ID, token, csrf: randomBytes(32).toString('base64url'), expires: Date.now() + HOUR }),
  // Lax, not Strict: sign-in returns from github.com, and browsers withhold Strict
  // cookies on that navigation. Writes are covered by requireMutation.
  { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: HOUR }
 );
}

export function endSession(res: Response): void {
 const session = res.locals.ownerSession as Session;
 for (const [csrf, expires] of ended) if (expires <= Date.now()) ended.delete(csrf);
 ended.set(session.csrf, session.expires);
 res.clearCookie(COOKIE, { httpOnly: true, secure: true, sameSite: 'lax', path: '/' });
}

export function requireOwner(req: Request, res: Response, next: NextFunction): void {
 res.setHeader('Cache-Control', 'no-store');
 const session = sessionFromRequest(req);
 if (!session) {
  res.status(401).json({ message: 'Owner sign-in required' });
  return;
 }
 res.locals.ownerSession = session;
 next();
}

export function requireMutation(req: Request, res: Response, next: NextFunction): void {
 const session = res.locals.ownerSession as Session;
 if (req.headers.origin !== env.OWNER_DASHBOARD_ORIGIN || req.headers['x-csrf-token'] !== session.csrf) {
  res.status(403).json({ message: 'Invalid request origin or CSRF token' });
  return;
 }
 next();
}

export function ownerToken(res: Response): string {
 return (res.locals.ownerSession as Session).token;
}

export function ownerCsrf(res: Response): string {
 return (res.locals.ownerSession as Session).csrf;
}
