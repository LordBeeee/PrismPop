import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { MiddlewareHandler } from 'hono';
import type { AppEnv, Ctx, Session } from '../types';
import { keyedHash, token } from './crypto';
import { ApiFailure, first, run } from './http';

export const COOKIE = '__Host-session';
export async function createSession(c: Ctx) {
  const raw = token(), id = await keyedHash(raw, c.env.SESSION_SECRET), now = c.get('now');
  await run(c, `INSERT INTO sessions(id,created_at,last_seen_at,expires_at,stepup_until)
    VALUES(?,?,?,?,0)`, id, now, now, now + 7 * 86400);
  setCookie(c, COOKIE, raw, { httpOnly: true, secure: true, sameSite: 'Strict',
    path: '/', maxAge: 7 * 86400 });
}
export function clearSessionCookie(c: Ctx) {
  deleteCookie(c, COOKIE, { httpOnly: true, secure: true, sameSite: 'Strict', path: '/' });
}
export const requireSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  const raw = getCookie(c, COOKIE);
  if (!raw || !/^[A-Za-z0-9_-]{43}$/.test(raw)) {
    throw new ApiFailure('UNAUTHENTICATED', 'Vui lòng đăng nhập.', 401);
  }
  const id = await keyedHash(raw, c.env.SESSION_SECRET);
  const session = await first<Session>(c, 'SELECT * FROM sessions WHERE id=?', id);
  const now = c.get('now');
  if (!session || now >= session.expires_at || now - session.last_seen_at >= 12 * 3600) {
    if (session) await run(c, 'DELETE FROM sessions WHERE id=?', id);
    clearSessionCookie(c);
    throw new ApiFailure('UNAUTHENTICATED', 'Phiên đã hết hạn. Vui lòng đăng nhập lại.', 401);
  }
  // Throttle writes while keeping the idle boundary checked against the last request.
  if (now - session.last_seen_at >= 60) {
    await run(c, 'UPDATE sessions SET last_seen_at=? WHERE id=?', now, id);
    session.last_seen_at = now;
  }
  c.set('session', session);
  await next();
};
export const requireStepup: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get('session').stepup_until <= c.get('now')) {
    throw new ApiFailure('STEPUP_REQUIRED', 'Xác thực bổ sung để tiếp tục.', 403);
  }
  await next();
};
