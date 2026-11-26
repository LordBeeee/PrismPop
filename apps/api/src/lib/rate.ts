import type { Ctx } from '../types';
import { ApiFailure, first, run } from './http';

export async function reserve(c: Ctx, key: string, limit: number, window: number, global = false) {
  const now = c.get('now'), id = crypto.randomUUID();
  const entry = await first<{ id: string }>(c, `
    INSERT INTO auth_attempts(id,key,at,ok)
    SELECT ?,?,?,0 WHERE
      (SELECT COUNT(*) FROM auth_attempts WHERE key=? AND at>? AND ok=0) < ?
      AND (?=0 OR NOT EXISTS(SELECT 1 FROM auth_locks WHERE key='login' AND until_at>?))
      AND (?=0 OR (SELECT COUNT(*) FROM auth_attempts WHERE key LIKE 'login:%' AND at>? AND ok=0)<10)
    RETURNING id`, id, key, now, key, now - window, limit, +global, now, +global, now - 900);
  if (!entry) {
    c.header('Retry-After', String(window));
    throw new ApiFailure('RATE_LIMITED', 'Đã thử quá nhiều lần. Vui lòng thử lại sau.', 429);
  }
  return id;
}
export async function finishAttempt(c: Ctx, id: string, success: boolean, global = false) {
  if (success) await run(c, 'UPDATE auth_attempts SET ok=1 WHERE id=?', id);
  else if (global) await run(c, `INSERT INTO auth_locks(key,until_at)
    SELECT 'login',? WHERE (SELECT COUNT(*) FROM auth_attempts
      WHERE key LIKE 'login:%' AND at>? AND ok=0)>=10
    ON CONFLICT(key) DO UPDATE SET until_at=MAX(until_at,excluded.until_at)`,
  c.get('now') + 900, c.get('now') - 900);
}
