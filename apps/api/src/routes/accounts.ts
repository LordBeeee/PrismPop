import { Hono } from 'hono';
import { AccountInput, AccountPatch, SlotsInput } from '@prismpop/shared';
import type { AppEnv, Ctx } from '../types';
import { decrypt, encrypt } from '../lib/crypto';
import { all, ApiFailure, audit, body, first, timed } from '../lib/http';
import { requireStepup } from '../lib/session';

type RecordRow = Record<string, unknown> & {
  id: string; tags: string; password_enc: string | null; password_iv: string | null;
};
const summaryColumns = 'id,display_name,tiktok_username,status,tags,timezone,auto_post,created_at,updated_at';
function summary(row: Record<string, unknown>) {
  return { ...row, tags: JSON.parse(row.tags as string), auto_post: !!row.auto_post };
}
function detail(row: RecordRow) {
  return { id: row.id, display_name: row.display_name, tiktok_username: row.tiktok_username,
    status: row.status, tags: JSON.parse(row.tags), timezone: row.timezone, auto_post: !!row.auto_post,
    created_at: row.created_at, updated_at: row.updated_at, email_note: row.email_note,
    phone_note: row.phone_note, notes: row.notes, has_password: !!row.password_enc,
    caption_template: row.caption_template, disable_comment: !!row.disable_comment,
    disable_duet: !!row.disable_duet, disable_stitch: !!row.disable_stitch,
    max_posts_per_day: row.max_posts_per_day };
}
async function account(c: Ctx) {
  const id = c.req.param('id');
  if (!id || id.length > 80) throw new ApiFailure('INVALID_ID', 'Mã tài khoản không hợp lệ.');
  const row = await first<RecordRow>(c, 'SELECT * FROM accounts WHERE id=?', id);
  if (!row) throw new ApiFailure('NOT_FOUND', 'Không tìm thấy tài khoản.', 404);
  return row;
}
function fields(input: Record<string, unknown>) {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'password') continue;
    output[key] = key === 'tags' ? JSON.stringify(value) : typeof value === 'boolean' ? +value : value;
  }
  return output;
}

export function accountRoutes() {
  const app = new Hono<AppEnv>();
  app.get('/', async (c) => {
    const page = Number(c.req.query('page') ?? 1), q = c.req.query('q')?.trim() ?? '';
    if (!Number.isInteger(page) || page < 1 || page > 10000 || q.length > 80) {
      throw new ApiFailure('INVALID_INPUT', 'Bộ lọc không hợp lệ.');
    }
    const where = q ? 'WHERE display_name LIKE ? OR tiktok_username LIKE ? OR tags LIKE ?' : '';
    const filters = q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [];
    const rows = await all(c, `SELECT ${summaryColumns} FROM accounts ${where}
      ORDER BY created_at DESC,id DESC LIMIT 50 OFFSET ?`, ...filters, (page - 1) * 50);
    const count = await first<{ total: number; connected: number; pending: number; paused: number }>(c,
      `SELECT COUNT(*) AS total, COALESCE(SUM(status='connected'),0) AS connected,
      COALESCE(SUM(status IN ('disconnected','needs_reconnect')),0) AS pending,
      COALESCE(SUM(status IN ('paused','banned')),0) AS paused FROM accounts ${where}`, ...filters);
    return c.json({ accounts: rows.map(summary), total: count!.total, page, page_size: 50,
      stats: { connected: count!.connected, pending: count!.pending, paused: count!.paused } });
  });
  app.post('/', async (c) => {
    const input = await body(c, AccountInput), id = crypto.randomUUID(), now = c.get('now');
    const values = fields(input);
    const secret = input.password ? await encrypt(input.password, c.env.ENCRYPTION_KEY,
      `account:${id}:password`) : null;
    const row = { id, ...values, password_enc: secret?.enc ?? null, password_iv: secret?.iv ?? null,
      created_at: now, updated_at: now };
    const names = Object.keys(row), data = Object.values(row);
    await timed(c, c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO accounts(${names.join(',')}) VALUES(${names.map(() => '?').join(',')})`).bind(...data),
      c.env.DB.prepare(`INSERT INTO time_slots(account_id,local_time,days_mask,enabled)
        VALUES(?,'19:00',127,1)`).bind(id),
      c.env.DB.prepare(`INSERT INTO audit_log(at,actor,action,target) VALUES(?,'owner','account_created',?)`).bind(now, id),
    ]));
    return c.json({ id }, 201);
  });
  app.get('/:id/slots', async (c) => {
    await account(c);
    const slots = await all(c, `SELECT id,local_time,days_mask,enabled FROM time_slots
      WHERE account_id=? ORDER BY local_time`, c.req.param('id'));
    return c.json({ slots: slots.map((s) => ({ ...s, enabled: !!s.enabled })) });
  });
  app.put('/:id/slots', async (c) => {
    const row = await account(c), slots = await body(c, SlotsInput);
    await timed(c, c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM time_slots WHERE account_id=?').bind(row.id),
      ...slots.map((s) => c.env.DB.prepare(`INSERT INTO time_slots(account_id,local_time,days_mask,enabled)
        VALUES(?,?,?,?)`).bind(row.id, s.local_time, s.days_mask, +s.enabled)),
      c.env.DB.prepare(`INSERT INTO audit_log(at,actor,action,target) VALUES(?,'owner','slots_updated',?)`)
        .bind(c.get('now'), row.id),
    ]));
    return c.json({ ok: true });
  });
  app.get('/:id', requireStepup, async (c) => c.json({ account: detail(await account(c)) }));
  app.patch('/:id', requireStepup, async (c) => {
    const row = await account(c), input = await body(c, AccountPatch);
    const update = fields(input);
    if (input.password !== undefined) {
      const secret = input.password ? await encrypt(input.password, c.env.ENCRYPTION_KEY,
        `account:${row.id}:password`) : null;
      update.password_enc = secret?.enc ?? null;
      update.password_iv = secret?.iv ?? null;
    }
    update.updated_at = c.get('now');
    await timed(c, c.env.DB.batch([
      c.env.DB.prepare(`UPDATE accounts SET ${Object.keys(update).map((k) => `${k}=?`).join(',')}
        WHERE id=?`).bind(...Object.values(update), row.id),
      c.env.DB.prepare(`INSERT INTO audit_log(at,actor,action,target) VALUES(?,'owner','account_updated',?)`)
        .bind(c.get('now'), row.id),
    ]));
    return c.json({ ok: true });
  });
  app.post('/:id/reveal', requireStepup, async (c) => {
    const row = await account(c);
    const password = row.password_enc ? await decrypt(row.password_enc, row.password_iv!,
      c.env.ENCRYPTION_KEY, `account:${row.id}:password`) : null;
    await audit(c, 'password_revealed', row.id);
    return c.json({ password });
  });
  app.delete('/:id', requireStepup, async (c) => {
    const row = await account(c);
    await timed(c, c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM stats_snapshots WHERE account_id=?').bind(row.id),
      c.env.DB.prepare('DELETE FROM accounts WHERE id=?').bind(row.id),
      c.env.DB.prepare(`INSERT INTO audit_log(at,actor,action,target) VALUES(?,'owner','account_deleted',?)`)
        .bind(c.get('now'), row.id),
    ]));
    return c.json({ ok: true });
  });
  return app;
}
