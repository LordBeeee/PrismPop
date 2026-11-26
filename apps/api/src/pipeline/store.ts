import type { Bindings, PipelineMessage } from '../types';
import { nextSlot } from './schedule';

export const stmt = (env: Bindings, sql: string, ...args: unknown[]) => env.DB.prepare(sql).bind(...args);
export const one = <T = Record<string, unknown>>(env: Bindings, sql: string, ...args: unknown[]) => stmt(env, sql, ...args).first<T>();
export async function rows<T = Record<string, unknown>>(env: Bindings, sql: string, ...args: unknown[]) { return (await stmt(env, sql, ...args).all<T>()).results; }
export function alert(env: Bindings, code: string, message: string, now: number, account: string | null = null) {
  return stmt(env, `INSERT INTO pipeline_alerts(id,account_id,code,message,at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET message=excluded.message,at=excluded.at`, `${code}:${account || 'global'}`, account, code, message, now).run();
}
export function enqueue(env: Bindings, message: PipelineMessage, at: number, key: string) {
  return stmt(env, 'INSERT OR IGNORE INTO outbox(id,kind,payload,available_at) VALUES(?,?,?,?)', key, message.kind, JSON.stringify(message), at);
}
export async function flushOutbox(env: Bindings, now: number) {
  const token = crypto.randomUUID();
  const pending = (await stmt(env, `UPDATE outbox SET lease_until=?,send_token=? WHERE id IN
    (SELECT id FROM outbox WHERE sent_at IS NULL AND available_at<=? AND COALESCE(lease_until,0)<=? ORDER BY available_at LIMIT 50) RETURNING *`, now + 60, token, now + 86400, now).all<{ id: string; kind: string; payload: string; available_at: number }>()).results;
  const sent: string[] = [];
  for (const kind of ['publish', 'status', 'maintenance']) {
    const group = pending.filter((item) => (item.kind === 'publish' || item.kind === 'status' ? item.kind : 'maintenance') === kind);
    const queue = kind === 'publish' ? env.POST_QUEUE : kind === 'status' ? env.STATUS_QUEUE : env.MAINTENANCE_QUEUE;
    try { if (!queue || !group.length) continue; await queue.sendBatch(group.map((item) => ({ body: JSON.parse(item.payload), delaySeconds: Math.max(0, item.available_at - now) }))); sent.push(...group.map((item) => item.id)); }
    catch { /* Lease expiry retries a failed send. Duplicate deliveries are safe. */ }
  }
  if (sent.length) await stmt(env, `UPDATE outbox SET sent_at=?,lease_until=NULL WHERE send_token=? AND id IN(SELECT value FROM json_each(?))`, now, token, JSON.stringify(sent)).run();
}
export async function createJobs(env: Bindings, accountIds: string[], count: number, now: number, kinds: string[] = [], replay?: unknown, replacement?: string) {
  const existing = await rows<{ id: string }>(env, 'SELECT id FROM accounts WHERE id IN(SELECT value FROM json_each(?))', JSON.stringify(accountIds));
  if (existing.length !== accountIds.length) throw new Error('ACCOUNT_NOT_FOUND');
  const jobs = accountIds.flatMap((id) => Array.from({ length: count }, () => ({ id: crypto.randomUUID(), account: id, seed: crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff })));
  await stmt(env, `INSERT OR IGNORE INTO jobs(id,account_id,map_kind,seed,params_json,replacement_for,created_at,updated_at)
    SELECT json_extract(value,'$.id'),json_extract(value,'$.account'),'auto',json_extract(value,'$.seed'),?,?,?,? FROM json_each(?)`, JSON.stringify({ map_kinds: kinds, ...(replay ? { replay } : {}) }), replacement ?? null, now, now, JSON.stringify(jobs)).run();
  return jobs.map((j) => j.id);
}
export async function allocate(env: Bindings, videoId: string, now: number, approved = false): Promise<boolean> {
  const video = await one<{ account_id: string; status: string }>(env, 'SELECT account_id,status FROM videos WHERE id=? AND r2_key IS NOT NULL', videoId);
  if (!video?.account_id || !['ready', 'scheduled'].includes(video.status)) return true;
  const token = crypto.randomUUID();
  const account = await stmt(env, `UPDATE accounts SET allocation_token=?,allocation_until=? WHERE id=? AND COALESCE(allocation_until,0)<=? RETURNING *`, token, now + 60, video.account_id, now).first<{
    id: string; auto_post: number; status: string; consent_at: number | null; approval_mode: string; timezone: string; max_posts_per_day: number;
  }>();
  if (!account) return false;
  try {
    if (!account.auto_post || account.status !== 'connected' || !account.consent_at) return true;
    const post = await one<{ id: string; status: string; version: number }>(env, 'SELECT id,status,version FROM posts WHERE video_id=?', videoId);
    if (post && !['awaiting_approval', 'approval_queued', 'missed', 'failed', 'cancelled'].includes(post.status)) return true;
    const occupied = await rows<{ scheduled_at: number; published_at: number | null }>(env, `SELECT scheduled_at,published_at FROM posts WHERE account_id=? AND video_id<>? AND status NOT IN('failed','missed','cancelled','awaiting_approval','approval_queued') AND scheduled_at>=?`, account.id, videoId, now - 86400);
    const latest = occupied.reduce((at, p) => Math.max(at, p.scheduled_at), 0);
    const slots = await rows<{ local_time: string; days_mask: number; enabled: number }>(env, 'SELECT local_time,days_mask,enabled FROM time_slots WHERE account_id=?', account.id);
    const time = nextSlot(now, latest, account.timezone, slots, account.max_posts_per_day, occupied);
    if (!time) { await alert(env, 'NO_SLOT', 'Không có khung giờ phù hợp trong 14 ngày.', now, account.id); return true; }
    const status = account.approval_mode === 'manual_batch' && !approved ? 'awaiting_approval' : 'scheduled';
    await env.DB.batch([
      stmt(env, `INSERT INTO posts(id,video_id,account_id,scheduled_at,status,approved_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(video_id) DO UPDATE SET scheduled_at=excluded.scheduled_at,status=excluded.status,approved_at=excluded.approved_at,version=posts.version+1,work_token=NULL,work_until=NULL,attempts=0,checks=0,error_code=NULL,error_message=NULL,updated_at=excluded.updated_at`, post?.id || crypto.randomUUID(), videoId, account.id, time, status, approved ? now : null, now, now),
      stmt(env, "UPDATE videos SET status='scheduled' WHERE id=?", videoId),
      stmt(env, 'DELETE FROM pipeline_alerts WHERE id=?', `NO_SLOT:${account.id}`),
    ]);
    return true;
  } finally { await stmt(env, 'UPDATE accounts SET allocation_token=NULL,allocation_until=NULL WHERE id=? AND allocation_token=?', account.id, token).run(); }
}
export async function fill(env: Bindings, id: string, now: number, limit = 2) {
  const account = await one<{ status: string; auto_post: number; consent_at: number }>(env, 'SELECT status,auto_post,consent_at FROM accounts WHERE id=?', id);
  if (!account || account.status !== 'connected' || !account.auto_post || !account.consent_at) return 0;
  // One INSERT SELECT serializes concurrent fill requests, including jobs not yet rendered.
  const result = await stmt(env, `INSERT INTO jobs(id,account_id,map_kind,seed,params_json,created_at,updated_at)
    SELECT lower(hex(randomblob(16))),?,'auto',abs(random()%2147483647),'{}',?,? FROM json_each(?) WHERE CAST(key AS INTEGER) <
    ? - (SELECT COUNT(*) FROM jobs WHERE account_id=? AND status IN('pending','claimed','uploading'))
      - (SELECT COUNT(*) FROM videos v LEFT JOIN posts p ON p.video_id=v.id WHERE v.account_id=? AND v.status IN('ready','scheduled') AND COALESCE(p.status,'ready') NOT IN('cancelled','failed','missed'))
      AND CAST(key AS INTEGER) < 200-(SELECT COUNT(*) FROM jobs WHERE created_at>=?)`, id, now, now, JSON.stringify(Array(Math.max(0, limit)).fill(0)), Math.min(2, Number(env.BUFFER_DAYS || 2)), id, id, Math.floor(now / 86400) * 86400).run();
  return result.meta.changes;
}
export async function cleanup(env: Bindings, now: number) {
  if (!env.VIDEOS) return;
  const expired = await rows<{ id: string; r2_key: string }>(env, `SELECT v.id,v.r2_key FROM videos v LEFT JOIN posts p ON p.video_id=v.id WHERE v.r2_key IS NOT NULL AND
    ((p.status='published' AND p.delete_after<=?) OR (v.created_at<=? AND COALESCE(p.work_until,0)<=? AND COALESCE(p.status,'ready') IN('ready','failed','cancelled','missed','scheduled','queued','awaiting_approval','approval_queued'))) LIMIT 20`, now, now - 7 * 86400, now);
  if (expired.length) {
    await env.VIDEOS.delete(expired.map((v) => v.r2_key));
    const ids = JSON.stringify(expired.map((v) => v.id));
    await env.DB.batch([
      stmt(env, "UPDATE videos SET r2_key=NULL,status='archived' WHERE id IN(SELECT value FROM json_each(?))", ids),
      stmt(env, "UPDATE posts SET status='cancelled',version=version+1 WHERE status<>'published' AND video_id IN(SELECT value FROM json_each(?))", ids),
    ]);
  }
  return expired.length;
}
export async function sweepOrphans(env: Bindings, now: number) {
  if (!env.VIDEOS) return;
  const saved = await one<{ value: string }>(env, "SELECT value FROM pipeline_state WHERE key='r2_cleanup_cursor'");
  const page = await env.VIDEOS.list({ prefix: 'videos/', limit: 1000, ...(saved?.value ? { cursor: saved.value } : {}) });
  const old = page.objects.filter((item) => item.uploaded.getTime() / 1000 <= now - 7 * 86400).map((item) => item.key);
  if (old.length) {
    const referenced = new Set((await rows<{ r2_key: string }>(env, 'SELECT r2_key FROM videos WHERE r2_key IN(SELECT value FROM json_each(?))', JSON.stringify(old))).map((v) => v.r2_key));
    const orphaned = old.filter((key) => !referenced.has(key));
    if (orphaned.length) await env.VIDEOS.delete(orphaned);
  }
  await stmt(env, "INSERT INTO pipeline_state(key,value) VALUES('r2_cleanup_cursor',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", page.truncated ? page.cursor : '').run();
}
