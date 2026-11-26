import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../types';
import { equal, sha256 as hash, token } from '../lib/crypto';
import { ApiFailure, body } from '../lib/http';
import { allocate, enqueue, one, stmt } from '../pipeline/store';

const registry = z.array(z.object({ id: z.string().regex(/^[a-z0-9_]{1,80}$/), kind: z.string().max(80), name: z.string().max(120) }).strict()).min(2).max(100);
const metadata = z.object({ map_id: z.string().max(80), effective_seed: z.number().int().nonnegative(), ring_limit: z.number().int().min(1000).max(1500), duration_ms: z.number().int().min(30000).max(42000), explode_ms: z.number().int().nonnegative().nullable().optional(), size_bytes: z.number().int().positive(), title: z.string().max(150).optional(), sim_params_json: z.unknown(), schema_version: z.literal(2) }).passthrough();
export function rendererRoutes() {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    const supplied = c.req.header('X-Renderer-Secret') || '';
    if (!c.env.RENDERER_SECRET || !equal(await hash(supplied), await hash(c.env.RENDERER_SECRET))) throw new ApiFailure('UNAUTHORIZED', 'Renderer chưa được xác thực.', 401);
    await next();
  });
  app.post('/maps', async (c) => {
    const maps = await body(c, registry);
    await c.env.DB.batch([
      stmt(c.env, 'UPDATE renderer_maps SET active=0'),
      stmt(c.env, `INSERT INTO renderer_maps(id,kind,name,active) SELECT json_extract(value,'$.id'),json_extract(value,'$.kind'),json_extract(value,'$.name'),1 FROM json_each(?) WHERE 1 ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,name=excluded.name,active=1`, JSON.stringify(maps)),
    ]);
    return c.json({ ok: true });
  });
  app.post('/jobs/claim', async (c) => {
    const input = await body(c, z.object({ worker_id: z.string().min(1).max(100) }).strict());
    const now = c.get('now'), lease = token(), digest = await hash(lease);
    const job = await stmt(c.env, `UPDATE jobs SET status='claimed',claimed_by=?,claim_hash=?,lease_until=?,attempts=attempts+1,updated_at=? WHERE id=(SELECT id FROM jobs WHERE status='pending' AND attempts<3 ORDER BY created_at,id LIMIT 1) RETURNING *`, input.worker_id, digest, now + 900, now).first<{ id: string; account_id: string; seed: number; params_json: string; map_id: string | null }>();
    if (!job) return c.json({ job: null });
    // Selection and previous-map update are one transaction, so concurrent claims cannot repeat a map.
    await c.env.DB.batch([
      stmt(c.env, `UPDATE jobs SET map_id=COALESCE(json_extract(params_json,'$.replay.map.id'),(SELECT m.id FROM renderer_maps m WHERE active=1
        AND m.id<>COALESCE((SELECT last_map_id FROM accounts WHERE id=jobs.account_id),'')
        AND (COALESCE(json_array_length(jobs.params_json,'$.map_kinds'),0)=0 OR m.kind IN(SELECT value FROM json_each(jobs.params_json,'$.map_kinds')))
        ORDER BY random() LIMIT 1)) WHERE id=? AND claim_hash=?`, job.id, digest),
      stmt(c.env, 'UPDATE accounts SET last_map_id=(SELECT map_id FROM jobs WHERE id=?) WHERE id=? AND (SELECT map_id FROM jobs WHERE id=?) IS NOT NULL', job.id, job.account_id, job.id),
    ]);
    const selected = await one<{ map_id: string | null }>(c.env, 'SELECT map_id FROM jobs WHERE id=?', job.id);
    if (!selected?.map_id) {
      await stmt(c.env, "UPDATE jobs SET status='failed',error='NO_ALTERNATIVE_MAP',claim_hash=NULL WHERE id=?", job.id).run();
      throw new ApiFailure('NO_MAP', 'Renderer chưa đăng ký đủ map khác nhau.', 409);
    }
    return c.json({ job: { id: job.id, account_id: job.account_id, seed: job.seed, map_id: selected.map_id, params: JSON.parse(job.params_json), lease, lease_until: now + 900 } });
  });
  app.post('/jobs/:id/heartbeat', async (c) => {
    const now = c.get('now');
    const changed = await stmt(c.env, `UPDATE jobs SET lease_until=?,updated_at=? WHERE id=? AND claim_hash=? AND status IN('claimed','uploading') AND lease_until>?`, now + 900, now, c.req.param('id'), await hash(c.req.header('X-Job-Lease') || ''), now).run();
    if (!changed.meta.changes) throw new ApiFailure('LEASE_LOST', 'Lease không còn hiệu lực.', 409);
    return c.json({ ok: true });
  });
  app.post('/jobs/:id/fail', async (c) => {
    const input = await body(c, z.object({ error: z.enum(['RENDER_FAILED', 'UPLOAD_FAILED']) }).strict()), now = c.get('now');
    const result = await stmt(c.env, `UPDATE jobs SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'pending' END,error=?,claim_hash=NULL,lease_until=NULL,updated_at=? WHERE id=? AND claim_hash=? AND lease_until>? AND status IN('claimed','uploading')`, input.error, now, c.req.param('id'), await hash(c.req.header('X-Job-Lease') || ''), now).run();
    if (!result.meta.changes) throw new ApiFailure('LEASE_LOST', 'Lease không còn hiệu lực.', 409);
    return c.json({ ok: true });
  });
  app.put('/jobs/:id/video', async (c) => {
    if (!c.env.VIDEOS) throw new ApiFailure('R2_UNAVAILABLE', 'Chưa cấu hình R2.', 503);
    const size = Number(c.req.header('Content-Length'));
    if (!Number.isSafeInteger(size) || size < 1 || size > 60 * 1024 * 1024 || c.req.header('Content-Type') !== 'video/mp4') throw new ApiFailure('INVALID_VIDEO', 'Cần video MP4 có Content-Length, tối đa 60 MB.', 413);
    let data: z.infer<typeof metadata>;
    try {
      const raw = c.req.header('X-Video-Metadata') || '';
      if (raw.length > 44000) throw new Error();
      data = metadata.parse(JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw), (ch) => ch.charCodeAt(0)))));
      if (data.size_bytes !== size || !c.req.raw.body) throw new Error();
    } catch { throw new ApiFailure('INVALID_METADATA', 'Metadata video không hợp lệ.'); }
    const id = c.req.param('id'), digest = await hash(c.req.header('X-Job-Lease') || ''), now = c.get('now');
    const existing = await one<{ id: string }>(c.env, "SELECT v.id FROM videos v JOIN jobs j ON j.id=v.job_id WHERE j.id=? AND j.claim_hash=? AND j.status='done'", id, digest);
    if (existing) return c.json({ video_id: existing.id });
    const job = await stmt(c.env, `UPDATE jobs SET status='uploading',lease_until=?,updated_at=? WHERE id=? AND claim_hash=? AND lease_until>? AND status='claimed' AND map_id=? RETURNING account_id`, now + 900, now, id, digest, now, data.map_id).first<{ account_id: string }>();
    if (!job) throw new ApiFailure('LEASE_LOST', 'Lease đã mất hoặc job đang được tải.', 409);
    const videoId = crypto.randomUUID(), key = `videos/${videoId}.mp4`;
    try {
      await c.env.VIDEOS.put(key, c.req.raw.body!, { httpMetadata: { contentType: 'video/mp4' } });
      // Check wall clock again after streaming; an expired renderer cannot finalize another worker's job.
      const finish = Math.max(now, Math.floor(Date.now() / 1000));
      const at = c.env.APP_ENV === 'test' ? now : finish;
      await c.env.DB.batch([
        stmt(c.env, `INSERT INTO videos(id,job_id,account_id,map_id,effective_seed,ring_limit,duration_ms,explode_ms,size_bytes,r2_key,title,sim_params_json,created_at)
          SELECT ?,id,account_id,?,?,?,?,?,?,?,?,?,? FROM jobs WHERE id=? AND claim_hash=? AND status='uploading' AND lease_until>?`, videoId, data.map_id, data.effective_seed, data.ring_limit, data.duration_ms, data.explode_ms ?? null, size, key, data.title || data.map_id, JSON.stringify(data), at, id, digest, at),
        stmt(c.env, "UPDATE jobs SET status='done',updated_at=? WHERE id=? AND claim_hash=? AND EXISTS(SELECT 1 FROM videos WHERE id=?)", at, id, digest, videoId),
      ]);
      if (!await one(c.env, 'SELECT id FROM videos WHERE id=?', videoId)) { await c.env.VIDEOS.delete(key); throw new ApiFailure('LEASE_LOST', 'Lease hết hạn trong lúc tải video.', 409); }
    } catch (e) {
      // A failed R2 put may be retried with the same lease; a committed upload is left intact.
      if (!await one(c.env, 'SELECT id FROM videos WHERE id=?', videoId)) {
        await c.env.VIDEOS.delete(key);
        await stmt(c.env, "UPDATE jobs SET status='claimed' WHERE id=? AND claim_hash=? AND status='uploading'", id, digest).run();
      }
      throw e;
    }
    try { if (!await allocate(c.env, videoId, now)) await enqueue(c.env, { kind: 'allocate', id: videoId }, now + 30, `allocate:${videoId}`).run(); }
    catch { await enqueue(c.env, { kind: 'allocate', id: videoId }, now + 30, `allocate:${videoId}`).run(); }
    return c.json({ video_id: videoId }, 201);
  });
  return app;
}

