import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Dependencies, Owner } from '../types';
import { decrypt, encrypt, equal, keyedHash, sha256, sixDigits, token } from '../lib/crypto';
import { ApiFailure, audit, body, first, run } from '../lib/http';
import { finishAttempt, reserve } from '../lib/rate';
import { clearSessionCookie, createSession, requireSession } from '../lib/session';
import { newTotpSecret, otpUri, verifyTotp } from '../lib/totp';

const loginSchema = z.object({ access_key: z.string().min(1).max(256), code: z.string().max(20) }).strict();
const stepupSchema = z.object({ method: z.enum(['totp', 'email']), code: z.string().max(20) }).strict();

export function authRoutes(deps: Dependencies) {
  const app = new Hono<AppEnv>();
  app.get('/status', async (c) => {
    const owner = await first<{ id: number }>(c, 'SELECT id FROM owner WHERE id=1');
    return c.json({ setup_required: !owner });
  });
  app.post('/setup', async (c) => {
    const supplied = c.req.header('X-Setup-Token') ?? '';
    if (!c.env.SETUP_TOKEN || !equal(await sha256(supplied), await sha256(c.env.SETUP_TOKEN))) {
      throw new ApiFailure('INVALID_SETUP_TOKEN', 'Khóa thiết lập không hợp lệ.', 403);
    }
    const input = await body(c, z.object({ email: z.email().max(254) }).strict());
    if (c.env.OWNER_EMAIL && input.email.toLowerCase() !== c.env.OWNER_EMAIL.toLowerCase()) {
      throw new ApiFailure('EMAIL_MISMATCH', 'Email phải khớp với cấu hình chủ sở hữu.');
    }
    const accessKey = token(), secret = newTotpSecret();
    const encrypted = await encrypt(secret, c.env.ENCRYPTION_KEY, 'owner:totp');
    const created = await first<{ id: number }>(c, `INSERT INTO owner
      (id,email,access_key_hash,totp_secret_enc,totp_iv,last_totp_counter,created_at)
      VALUES(1,?,?,?,?, -1,?) ON CONFLICT(id) DO NOTHING RETURNING id`,
    input.email.toLowerCase(), await sha256(accessKey), encrypted.enc, encrypted.iv, c.get('now'));
    if (!created) throw new ApiFailure('ALREADY_CONFIGURED', 'Ứng dụng đã được thiết lập.', 409);
    await audit(c, 'setup');
    return c.json({ access_key: accessKey, otpauth_uri: otpUri(secret, input.email) }, 201);
  });
  app.post('/login', async (c) => {
    const input = await body(c, loginSchema);
    const ip = c.req.header('CF-Connecting-IP') ?? 'local';
    const key = `login:${await keyedHash(ip, c.env.SESSION_SECRET)}`;
    const attempt = await reserve(c, key, 5, 900, true);
    const owner = await first<Owner>(c, 'SELECT * FROM owner WHERE id=1');
    let success = false;
    if (owner && equal(await sha256(input.access_key), owner.access_key_hash)) {
      const secret = await decrypt(owner.totp_secret_enc, owner.totp_iv,
        c.env.ENCRYPTION_KEY, 'owner:totp');
      const counter = await verifyTotp(secret, input.code, c.get('now'));
      if (counter !== null) {
        const used = await first<{ id: number }>(c, `UPDATE owner SET last_totp_counter=?
          WHERE id=1 AND last_totp_counter<? RETURNING id`, counter, counter);
        success = !!used;
      }
    }
    await finishAttempt(c, attempt, success, true);
    await audit(c, success ? 'login' : 'login_failed');
    if (!success) throw new ApiFailure('INVALID_CREDENTIALS', 'Khóa hoặc mã xác thực không đúng, hoặc mã đã được sử dụng.', 401);
    await createSession(c);
    return c.json({ ok: true });
  });
  app.use('/logout', requireSession);
  app.post('/logout', async (c) => {
    await run(c, 'DELETE FROM sessions WHERE id=?', c.get('session').id);
    clearSessionCookie(c);
    await audit(c, 'logout');
    return c.json({ ok: true });
  });
  app.use('/email-code', requireSession);
  app.post('/email-code', async (c) => {
    if (!c.env.RESEND_API_KEY && !deps.sendMail) {
      throw new ApiFailure('EMAIL_UNAVAILABLE', 'Email chưa được cấu hình. Hãy dùng TOTP.', 503);
    }
    const session = c.get('session'), now = c.get('now');
    const owner = await first<Owner>(c, 'SELECT * FROM owner WHERE id=1');
    const id = crypto.randomUUID(), code = sixDigits();
    // One owner-wide limit prevents bypass by creating more sessions.
    const inserted = await first<{ id: string }>(c, `INSERT INTO email_codes
      (id,session_id,code_hash,created_at,expires_at,used)
      SELECT ?,?,?,?,?,0 WHERE (SELECT COUNT(*) FROM email_codes WHERE created_at>?)<3 RETURNING id`,
    id, session.id, await keyedHash(`${session.id}:${id}:${code}`, c.env.SESSION_SECRET),
    now, now + 600, now - 3600);
    if (!inserted) throw new ApiFailure('RATE_LIMITED', 'Chỉ được gửi tối đa 3 mã email mỗi giờ.', 429);
    await run(c, 'UPDATE email_codes SET used=1 WHERE session_id=? AND id<>?', session.id, id);
    try {
      if (deps.sendMail) await deps.sendMail(owner!.email, code, c.env);
      else {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST', headers: { Authorization: `Bearer ${c.env.RESEND_API_KEY}`,
            'Content-Type': 'application/json' },
          body: JSON.stringify({ from: c.env.RESEND_FROM || 'PrismPop <onboarding@resend.dev>',
            to: [owner!.email], subject: 'Mã xác thực PrismPop',
            text: `Mã xác thực của bạn là ${code}. Mã có hiệu lực 10 phút và chỉ sử dụng một lần.` }),
        });
        if (!response.ok) throw new Error('Delivery failed');
      }
    } catch {
      await run(c, 'UPDATE email_codes SET used=1 WHERE id=?', id);
      throw new ApiFailure('EMAIL_FAILED', 'Chưa gửi được email. Hãy dùng TOTP hoặc thử lại sau.', 503);
    }
    await audit(c, 'email_code_sent');
    return c.json({ ok: true, expires_in: 600 });
  });
  app.use('/stepup', requireSession);
  app.post('/stepup', async (c) => {
    const input = await body(c, stepupSchema), session = c.get('session');
    const attempt = await reserve(c, `stepup:${session.id}`, 5, 900);
    let success = false;
    if (input.method === 'totp') {
      const owner = await first<Owner>(c, 'SELECT * FROM owner WHERE id=1');
      const secret = await decrypt(owner!.totp_secret_enc, owner!.totp_iv,
        c.env.ENCRYPTION_KEY, 'owner:totp');
      const counter = await verifyTotp(secret, input.code, c.get('now'));
      if (counter !== null) {
        success = !!await first(c, `UPDATE owner SET last_totp_counter=?
          WHERE id=1 AND last_totp_counter<? RETURNING id`, counter, counter);
      }
    } else {
      const entry = await first<{ id: string; code_hash: string }>(c, `SELECT id,code_hash
        FROM email_codes WHERE session_id=? AND used=0 AND expires_at>?
        ORDER BY created_at DESC, rowid DESC LIMIT 1`, session.id, c.get('now'));
      if (entry && equal(entry.code_hash,
        await keyedHash(`${session.id}:${entry.id}:${input.code}`, c.env.SESSION_SECRET))) {
        success = !!await first(c, 'UPDATE email_codes SET used=1 WHERE id=? AND used=0 RETURNING id', entry.id);
      }
    }
    await finishAttempt(c, attempt, success);
    await audit(c, success ? 'stepup' : 'stepup_failed', null, input.method);
    if (!success) throw new ApiFailure('INVALID_CODE', 'Mã không đúng, đã dùng hoặc đã hết hạn.', 401);
    const until = c.get('now') + 600;
    await run(c, 'UPDATE sessions SET stepup_until=? WHERE id=?', until, session.id);
    return c.json({ ok: true, stepup_until: until });
  });
  return app;
}
