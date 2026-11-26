import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Dependencies } from '../types';
import { client } from '../pipeline/tiktok';
import { privacyValues } from '../tiktok/protocol';
import { ApiFailure, audit, body } from '../lib/http';
import { encrypt } from '../lib/crypto';
import { requireStepup } from '../lib/session';
import { allocate, createJobs, enqueue, one, rows, stmt } from '../pipeline/store';
import { localDay } from '../pipeline/schedule';

export function pipelineRoutes(deps: Dependencies = {}) {
  const app = new Hono<AppEnv>();
  app.get('/pipeline', async (c) => c.json({ mode: c.env.TIKTOK_MODE || 'unconfigured',
    jobs: await rows(c.env, 'SELECT status,COUNT(*) AS count FROM jobs GROUP BY status'),
    posts: await rows(c.env, 'SELECT status,COUNT(*) AS count FROM posts GROUP BY status'),
    alerts: await rows(c.env, 'SELECT * FROM pipeline_alerts ORDER BY at DESC LIMIT 20') }));
  app.get('/maps', async (c) => c.json({ maps: await rows(c.env, 'SELECT id,kind,name FROM renderer_maps WHERE active=1 ORDER BY id') }));
  for (const table of ['jobs', 'videos', 'posts'] as const) {
    app.get(`/${table}`, async (c) => {
      const page = Number(c.req.query('page') || 1), status = c.req.query('status') || '';
      if (!Number.isInteger(page) || page < 1 || page > 10000 || status.length > 40) throw new ApiFailure('INVALID_INPUT', 'Bộ lọc không hợp lệ.');
      const columns = table === 'jobs' ? 't.id,t.account_id,t.map_id,t.seed,t.status,t.attempts,t.error,t.created_at,t.lease_until' : table === 'videos' ? 't.id,t.account_id,t.map_id,t.effective_seed,t.ring_limit,t.duration_ms,t.size_bytes,t.title,t.status,t.created_at,(t.r2_key IS NOT NULL) AS available' : 't.id,t.video_id,t.account_id,t.scheduled_at,t.status,t.attempts,t.checks,t.publish_id,t.privacy_level,t.error_code,t.error_message,t.published_at,t.delete_after,t.created_at,v.title';
      const where = status ? 'WHERE t.status=?' : '', args = status ? [status] : [];
      const result = await rows(c.env, `SELECT ${columns},a.display_name FROM ${table} t LEFT JOIN accounts a ON a.id=t.account_id ${table === 'posts' ? 'JOIN videos v ON v.id=t.video_id' : ''} ${where} ORDER BY t.created_at DESC,t.id DESC LIMIT 50 OFFSET ?`, ...args, (page - 1) * 50);
      const count = await one<{ total: number }>(c.env, `SELECT COUNT(*) AS total FROM ${table} t ${where}`, ...args);
      return c.json({ [table]: result, total: count!.total, page });
    });
  }
  app.post('/jobs', requireStepup, async (c) => {
    const input = await body(c, z.object({ account_ids: z.array(z.string().max(80)).min(1).max(100), count: z.number().int().min(1).max(10).default(1), map_kinds: z.array(z.string().max(80)).max(20).default([]) }).strict());
    const ids = [...new Set(input.account_ids)];
    if (ids.length * input.count > 200) throw new ApiFailure('TOO_MANY_JOBS', 'Mỗi lần tối đa 200 job.');
    if ((await one<{ n: number }>(c.env, 'SELECT COUNT(*) AS n FROM renderer_maps WHERE active=1'))!.n < 2) throw new ApiFailure('RENDERER_OFFLINE', 'Khởi động renderer để đăng ký map trước.', 409);
    if ((await rows(c.env, 'SELECT id FROM accounts WHERE id IN(SELECT value FROM json_each(?))', JSON.stringify(ids))).length !== ids.length) throw new ApiFailure('NOT_FOUND', 'Tài khoản không tồn tại.', 404);
    const jobs = await createJobs(c.env, ids, input.count, c.get('now'), input.map_kinds);
    await audit(c, 'jobs_created', null, `${jobs.length}`);
    return c.json({ jobs }, 201);
  });
  app.post('/accounts/:id/mock-connect', requireStepup, async (c) => {
    if (c.env.TIKTOK_MODE !== 'mock') throw new ApiFailure('MOCK_DISABLED', 'Chế độ giả lập chưa bật.', 409);
    const id = c.req.param('id'), now = c.get('now');
    const access = await encrypt(`mock-access:${id}`, c.env.ENCRYPTION_KEY, `account:${id}:access`);
    const refresh = await encrypt(`mock-refresh:${id}`, c.env.ENCRYPTION_KEY, `account:${id}:refresh`);
    const result = await stmt(c.env, `UPDATE accounts SET status='connected',connection_mode='mock',tiktok_open_id=?,access_token_enc=?,access_iv=?,refresh_token_enc=?,refresh_iv=?,access_expires_at=?,refresh_expires_at=?,updated_at=? WHERE id=?`, `mock:${id}`, access.enc, access.iv, refresh.enc, refresh.iv, now + 86400, now + 30 * 86400, now, id).run();
    if (!result.meta.changes) throw new ApiFailure('NOT_FOUND', 'Không tìm thấy tài khoản.', 404);
    await audit(c, 'mock_connected', id);
    return c.json({ ok: true, mode: 'mock' });
  });
  app.get('/accounts/:id/pipeline', async (c) => {
    const account = await one(c.env, 'SELECT connection_mode,auto_post,approval_mode,consent_at FROM accounts WHERE id=?', c.req.param('id'));
    if (!account) throw new ApiFailure('NOT_FOUND', 'Không tìm thấy tài khoản.', 404);
    return c.json({ ...account, mode: c.env.TIKTOK_MODE || 'unconfigured' });
  });
  app.put('/accounts/:id/auto-post', requireStepup, async (c) => {
    const input = await body(c, z.object({ enabled: z.boolean(), approval_mode: z.enum(['auto', 'manual_batch']), consent: z.boolean(), privacy: z.enum(privacyValues).optional() }).strict());
    const id = c.req.param('id'), now = c.get('now');
    if (input.enabled && !input.consent) throw new ApiFailure('CONSENT_REQUIRED', 'Cần đồng ý trước khi tự động đăng.');
    const account = await one<{ status: string; connection_mode: string; access_expires_at: number }>(c.env, 'SELECT status,connection_mode,access_expires_at FROM accounts WHERE id=?', id);
    if (!account) throw new ApiFailure('NOT_FOUND', 'Không tìm thấy tài khoản.', 404);
    if (input.enabled && account.status !== 'connected') throw new ApiFailure('NOT_CONNECTED', 'Kết nối tài khoản trước.', 409);
    const real = ['live', 'sandbox'].includes(account.connection_mode);
    if (input.enabled && account.connection_mode !== c.env.TIKTOK_MODE) throw new ApiFailure('MODE_MISMATCH', 'Chế độ kết nối không khớp cấu hình hiện tại.', 409);
    if (input.enabled && real) {
      if (!input.privacy) throw new ApiFailure('PRIVACY_REQUIRED', 'Chọn quyền riêng tư trước khi bật đăng thật.');
      const provider = client(c.env, now, deps.tiktokFetch);
      if (account.access_expires_at < now + 600) await provider.refreshToken(id);
      const creator = await provider.getCreatorInfo(id);
      if (!creator.privacy.includes(input.privacy)) throw new ApiFailure('PRIVACY_UNAVAILABLE', 'Quyền riêng tư này không còn được TikTok cho phép.', 409);
    }
    await c.env.DB.batch([
      stmt(c.env, 'UPDATE accounts SET auto_post=?,approval_mode=?,consent_at=?,consent_text_version=?,privacy_preference=COALESCE(?,privacy_preference),updated_at=? WHERE id=?', +input.enabled, input.approval_mode, input.enabled ? now : null, input.enabled ? real ? 'p5-v1' : 'p4-v1' : null, input.privacy || null, now, id),
      stmt(c.env, "UPDATE posts SET status='cancelled',version=version+1 WHERE account_id=? AND publish_id IS NULL AND status IN('scheduled','queued','awaiting_approval','approval_queued') AND ?=0", id, +input.enabled),
      enqueue(c.env, { kind: 'fill', id }, now, `fill:${id}:${crypto.randomUUID()}`),
    ]);
    await audit(c, 'auto_post_updated', id, input.enabled ? input.approval_mode : 'disabled');
    return c.json({ ok: true });
  });
  app.post('/posts/approve', requireStepup, async (c) => {
    const { ids } = await body(c, z.object({ ids: z.array(z.string().max(80)).min(1).max(100) }).strict()), now = c.get('now');
    // Persist approval and allocation work atomically; stale preview times are recalculated.
    await c.env.DB.batch([
      stmt(c.env, `INSERT OR IGNORE INTO outbox(id,kind,payload,available_at) SELECT 'approve:'||id||':'||version,'allocate',json_object('kind','allocate','id',video_id),? FROM posts WHERE id IN(SELECT value FROM json_each(?)) AND status='awaiting_approval'`, now, JSON.stringify(ids)),
      stmt(c.env, "UPDATE posts SET status='approval_queued',approved_at=?,version=version+1 WHERE id IN(SELECT value FROM json_each(?)) AND status='awaiting_approval'", now, JSON.stringify(ids)),
    ]);
    await audit(c, 'posts_approved', null, `${ids.length}`);
    return c.json({ ok: true });
  });
  app.post('/posts/:id/cancel', requireStepup, async (c) => {
    const result = await stmt(c.env, "UPDATE posts SET status='cancelled',version=version+1,updated_at=? WHERE id=? AND publish_id IS NULL AND COALESCE(work_until,0)<=? AND status IN('scheduled','queued','awaiting_approval','approval_queued','missed','failed')", c.get('now'), c.req.param('id'), c.get('now')).run();
    if (!result.meta.changes) throw new ApiFailure('CANNOT_CANCEL', 'Bài đã bắt đầu đăng hoặc không còn có thể hủy.', 409);
    await audit(c, 'post_cancelled', c.req.param('id')); return c.json({ ok: true });
  });
  app.post('/posts/:id/retry', requireStepup, async (c) => {
    const p = await one<{ video_id: string; publish_id: string | null; version: number; init_state: string }>(c.env, "SELECT video_id,publish_id,version,init_state FROM posts WHERE id=? AND status IN('failed','missed','cancelled')", c.req.param('id'));
    if (!p) throw new ApiFailure('CANNOT_RETRY', 'Trạng thái bài đăng không cho phép thử lại.', 409);
    if (['unknown', 'requesting'].includes(p.init_state)) throw new ApiFailure('INIT_OUTCOME_UNKNOWN', 'Chưa rõ TikTok đã khởi tạo bài chưa. Kiểm tra tài khoản TikTok trước; hệ thống sẽ không khởi tạo trùng.', 409);
    if (!await allocate(c.env, p.video_id, c.get('now'), true)) throw new ApiFailure('BUSY', 'Tài khoản đang phân lịch. Thử lại sau.', 409);
    await audit(c, 'post_retried', c.req.param('id')); return c.json({ ok: true });
  });
  app.patch('/posts/:id/schedule', requireStepup, async (c) => {
    const { scheduled_at: at } = await body(c, z.object({ scheduled_at: z.number().int() }).strict()), now = c.get('now');
    if (at < now + 600 || at > now + 14 * 86400) throw new ApiFailure('INVALID_TIME', 'Chọn thời gian sau ít nhất 10 phút và trong 14 ngày.');
    const post = await one<{ account_id: string; status: string }>(c.env, "SELECT account_id,status FROM posts WHERE id=? AND publish_id IS NULL AND status IN('scheduled','awaiting_approval')", c.req.param('id'));
    if (!post) throw new ApiFailure('CANNOT_RESCHEDULE', 'Bài đã bắt đầu đăng hoặc không thể đổi lịch.', 409);
    const token = crypto.randomUUID();
    const a = await stmt(c.env, 'UPDATE accounts SET allocation_token=?,allocation_until=? WHERE id=? AND COALESCE(allocation_until,0)<=? RETURNING timezone,max_posts_per_day', token, now + 60, post.account_id, now).first<{ timezone: string; max_posts_per_day: number }>();
    if (!a) throw new ApiFailure('BUSY', 'Tài khoản đang phân lịch. Thử lại sau.', 409);
    try {
      const others = await rows<{ scheduled_at: number; published_at: number | null }>(c.env, "SELECT scheduled_at,published_at FROM posts WHERE account_id=? AND id<>? AND status NOT IN('failed','cancelled','missed','awaiting_approval','approval_queued') AND scheduled_at BETWEEN ? AND ?", post.account_id, c.req.param('id'), at - 86400, at + 86400);
      if (others.filter((p) => localDay(p.published_at || p.scheduled_at, a.timezone) === localDay(at, a.timezone)).length >= a.max_posts_per_day) throw new ApiFailure('DAILY_CAP', 'Ngày này đã đủ số bài cho phép.', 409);
      const changed = await stmt(c.env, "UPDATE posts SET scheduled_at=?,version=version+1,updated_at=? WHERE id=? AND publish_id IS NULL AND COALESCE(work_until,0)<=? AND status IN('scheduled','awaiting_approval')", at, now, c.req.param('id'), now).run();
      if (!changed.meta.changes) throw new ApiFailure('CANNOT_RESCHEDULE', 'Bài vừa thay đổi trạng thái.', 409);
      await audit(c, 'post_rescheduled', c.req.param('id'));
    } finally { await stmt(c.env, 'UPDATE accounts SET allocation_token=NULL,allocation_until=NULL WHERE id=? AND allocation_token=?', post.account_id, token).run(); }
    return c.json({ ok: true });
  });
  app.post('/videos/:id/schedule', requireStepup, async (c) => {
    if (!await allocate(c.env, c.req.param('id'), c.get('now'))) throw new ApiFailure('BUSY', 'Đang phân lịch. Thử lại sau.', 409);
    return c.json({ ok: true });
  });
  app.post('/videos/:id/rerender', requireStepup, async (c) => {
    const video = await one<{ account_id: string | null; sim_params_json: string }>(c.env, 'SELECT account_id,sim_params_json FROM videos WHERE id=?', c.req.param('id'));
    if (!video?.account_id) throw new ApiFailure('NOT_FOUND', 'Video không còn tài khoản để render lại.', 404);
    const jobs = await createJobs(c.env, [video.account_id], 1, c.get('now'), [], JSON.parse(video.sim_params_json));
    await audit(c, 'video_rerendered', c.req.param('id')); return c.json({ jobs }, 201);
  });
  app.get('/videos/:id/content', async (c) => {
    const v = await one<{ r2_key: string | null }>(c.env, 'SELECT r2_key FROM videos WHERE id=?', c.req.param('id'));
    if (!v) throw new ApiFailure('NOT_FOUND', 'Không tìm thấy video.', 404);
    if (!v.r2_key || !c.env.VIDEOS) throw new ApiFailure('ARCHIVED', 'Video đã được dọn. Có thể render lại từ metadata.', 410);
    const head = await c.env.VIDEOS.head(v.r2_key);
    if (!head) throw new ApiFailure('NOT_FOUND', 'Không tìm thấy file video.', 404);
    let start = 0, end = head.size - 1;
    const range = c.req.header('Range');
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${head.size}` } });
      if (!match[1]) start = Math.max(0, head.size - Number(match[2]));
      else { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])); }
      if (start > end || start >= head.size || !Number.isSafeInteger(start) || end < 0) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${head.size}` } });
    }
    const object = await c.env.VIDEOS.get(v.r2_key, { range: { offset: start, length: end - start + 1 } });
    if (!object) throw new ApiFailure('NOT_FOUND', 'Video vừa được dọn.', 404);
    const headers = new Headers({ 'Content-Type': 'video/mp4', 'Content-Length': `${end - start + 1}`, 'Accept-Ranges': 'bytes', ETag: head.httpEtag });
    if (range) headers.set('Content-Range', `bytes ${start}-${end}/${head.size}`);
    return new Response(object.body, { status: range ? 206 : 200, headers });
  });
  return app;
}
