import type { Bindings, PipelineMessage } from '../types';
import { allocate, alert, cleanup, createJobs, enqueue, fill, flushOutbox, one, stmt, sweepOrphans } from './store';
import { client, TikTokError } from './tiktok';
import { collectStats, queueStats, statsCron } from './stats';

export async function dispatch(env: Bindings, now: number) {
  await stmt(env, `UPDATE jobs SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'pending' END,claim_hash=NULL,claimed_by=NULL,lease_until=NULL,error='LEASE_EXPIRED',updated_at=? WHERE status IN('claimed','uploading') AND lease_until<=?`, now, now).run();
  await env.DB.batch([
    stmt(env, `INSERT OR IGNORE INTO outbox(id,kind,payload,available_at) SELECT 'missed:'||id,'allocate',json_object('kind','allocate','id',video_id),? FROM posts WHERE status IN('scheduled','queued') AND scheduled_at<? AND missed_reschedules=0 LIMIT 50`, now, now - 1800),
    stmt(env, `UPDATE posts SET status='missed',version=version+1,work_token=NULL,work_until=NULL,missed_reschedules=missed_reschedules+1,error_code='MISSED',updated_at=? WHERE id IN(SELECT id FROM posts WHERE status IN('scheduled','queued') AND scheduled_at<? LIMIT 50)`, now, now - 1800),
  ]);
  // Outbox and post transition commit together. An unacknowledged send can only duplicate a fenced message.
  await env.DB.batch([
    stmt(env, `INSERT OR IGNORE INTO outbox(id,kind,payload,available_at)
      SELECT 'publish:'||id||':'||version,'publish',json_object('kind','publish','id',id,'version',version),? FROM posts WHERE status='scheduled' AND scheduled_at<=? ORDER BY scheduled_at LIMIT 50`, now, now),
    stmt(env, `UPDATE posts SET status='queued',updated_at=? WHERE status='scheduled' AND id IN
      (SELECT json_extract(payload,'$.id') FROM outbox WHERE kind='publish' AND sent_at IS NULL)`, now),
    enqueueRecovery(env, now),
  ]);
  await cleanup(env, now);
  await flushOutbox(env, now);
}
function enqueueRecovery(env: Bindings, now: number) {
  return stmt(env, `INSERT OR IGNORE INTO outbox(id,kind,payload,available_at)
    SELECT 'recover:'||v.id||':'||?,'allocate',json_object('kind','allocate','id',v.id),? FROM videos v
    JOIN accounts a ON a.id=v.account_id LEFT JOIN posts p ON p.video_id=v.id
    WHERE v.status='ready' AND v.r2_key IS NOT NULL AND p.id IS NULL AND a.auto_post=1 AND a.status='connected'
    ORDER BY v.created_at LIMIT 20`, Math.floor(now / 600), now);
}
type Post = { id: string; video_id: string; account_id: string; status: string; version: number; publish_id: string | null; attempts: number; checks: number; scheduled_at: number };
type Account = { status: string; auto_post: number; consent_at: number | null; approval_mode: string; connection_mode: string; access_expires_at: number | null; caption_template: string; privacy_preference: string; disable_comment: number; disable_duet: number; disable_stitch: number };
export async function consume(env: Bindings, message: PipelineMessage, now: number): Promise<number | void> {
  if (message.kind === 'stats') return collectStats(env, message, now);
  if (message.kind === 'fill') { await fill(env, message.id, now); return; }
  if (message.kind === 'allocate') {
    const post = await one<{ approved_at: number | null }>(env, 'SELECT approved_at FROM posts WHERE video_id=?', message.id);
    if (!await allocate(env, message.id, now, !!post?.approved_at)) return 30;
    return;
  }
  if (message.kind === 'refresh') {
    const a = await one<Account>(env, 'SELECT * FROM accounts WHERE id=?', message.id);
    if (a?.status === 'connected' && a.connection_mode === 'mock' && (a.access_expires_at || 0) < now + 600) {
      try { await client(env, now).refreshToken(message.id); }
      catch { await stmt(env, "UPDATE accounts SET status='needs_reconnect' WHERE id=?", message.id).run(); }
    }
    return;
  }
  const token = crypto.randomUUID();
  const p = await stmt(env, `UPDATE posts SET work_token=?,work_until=? WHERE id=? AND version=? AND status IN('queued','publishing') AND COALESCE(work_until,0)<=? RETURNING *`, token, now + 120, message.id, message.version ?? -1, now).first<Post>();
  if (!p) {
    const busy = await one<Post>(env, 'SELECT status,version FROM posts WHERE id=?', message.id);
    if (busy && busy.version === message.version && ['queued', 'publishing'].includes(busy.status)) return 120;
    return;
  }
  const update = async (sql: string, ...args: unknown[]) => stmt(env, `UPDATE posts SET ${sql} WHERE id=? AND work_token=?`, ...args, p.id, token).run();
  try {
    if ((message.kind === 'publish' && p.checks > 0) || (message.kind === 'status' && message.check !== undefined && message.check !== p.checks)) return;
    if (p.scheduled_at > now) return Math.min(86400, p.scheduled_at - now);
    const a = await one<Account & { approved_at: number | null }>(env, 'SELECT a.*,p.approved_at FROM accounts a JOIN posts p ON p.account_id=a.id WHERE p.id=?', p.id);
    if (!a || a.status !== 'connected' || !a.auto_post || !a.consent_at || (a.approval_mode === 'manual_batch' && !a.approved_at)) {
      await update("status='cancelled',version=version+1,updated_at=?", now); return;
    }
    if (a.connection_mode !== 'mock') throw new TikTokError('LIVE_CLIENT_UNAVAILABLE');
    const tiktok = client(env, now);
    let refreshed = false;
    async function call<T>(action: () => Promise<T>): Promise<T> {
      try {
        if (!refreshed && (a!.access_expires_at || 0) < now + 600) { refreshed = true; await tiktok.refreshToken(p!.account_id); }
        return await action();
      } catch (e) {
        if (e instanceof TikTokError && e.code === 'access_token_invalid' && !refreshed) {
          refreshed = true;
          try { await tiktok.refreshToken(p!.account_id); } catch { throw new TikTokError('refresh_failed'); }
          return action();
        }
        throw e;
      }
    }
    const video = await one<{ r2_key: string | null; size_bytes: number; duration_ms: number; title: string }>(env, 'SELECT r2_key,size_bytes,duration_ms,title FROM videos WHERE id=?', p.video_id);
    if (!video?.r2_key || !env.VIDEOS) throw new TikTokError('VIDEO_UNAVAILABLE');
    await update("status='publishing',updated_at=?", now);
    let publishId = p.publish_id;
    if (!publishId) {
      const info = await call(() => tiktok.getCreatorInfo(p.account_id));
      const privacy = a.privacy_preference.split(',').find((v) => info.privacy.includes(v));
      if (!privacy || video.duration_ms / 1000 > info.maxDuration) throw new TikTokError('CREATOR_SETTINGS_REJECTED');
      publishId = await call(() => tiktok.initDirectPost(p.account_id, p.id, {
        caption: a.caption_template.replaceAll('{title}', video.title).slice(0, 2200), privacy,
        disable_comment: !!a.disable_comment, disable_duet: !!a.disable_duet, disable_stitch: !!a.disable_stitch,
      }));
      await update('publish_id=?,privacy_level=?,updated_at=?', publishId, privacy, now);
    }
    let state = await call(() => tiktok.fetchPostStatus(p.account_id, publishId!));
    if (state === 'upload_pending') {
      await call(async () => {
        const object = await env.VIDEOS!.get(video.r2_key!);
        if (!object) throw new TikTokError('VIDEO_UNAVAILABLE');
        await tiktok.uploadVideo(p.account_id, publishId!, object.body, video.size_bytes);
      });
      state = 'processing';
    }
    if (state === 'published') {
      await env.DB.batch([
        stmt(env, `UPDATE posts SET status='published',published_at=?,delete_after=?,tiktok_post_id=?,updated_at=? WHERE id=? AND work_token=?`, now, now + 3 * 86400, `mock-video:${p.id}`, now, p.id, token),
        stmt(env, "UPDATE videos SET status='posted' WHERE id=? AND EXISTS(SELECT 1 FROM posts WHERE id=? AND status='published')", p.video_id, p.id),
      ]);
    } else {
      if (p.checks >= 12) throw new TikTokError('STATUS_TIMEOUT');
      const delay = [20, 60, 180, 300][Math.min(p.checks, 3)];
      await env.DB.batch([
        stmt(env, 'UPDATE posts SET checks=checks+1 WHERE id=? AND work_token=?', p.id, token),
        enqueue(env, { kind: 'status', id: p.id, version: p.version, check: p.checks + 1 }, now + delay, `status:${p.id}:${p.version}:${p.checks + 1}`),
      ]);
    }
  } catch (error) {
    const code = error instanceof TikTokError ? error.code : 'network_error';
    const attempts = p.attempts + 1;
    await update('attempts=?,error_code=?,error_message=?,updated_at=?', attempts, code, code, now);
    if (['rate_limit_exceeded', '429', '5xx', 'network_error'].includes(code) && attempts <= 5) {
      return Math.min(86400, (error instanceof TikTokError && error.retryAfter) || 60 * 2 ** (attempts - 1));
    }
    if (['spam_risk_too_many_posts', 'reached_active_user_cap'].includes(code) && attempts <= 5) {
      const tomorrow = Math.floor(now / 86400) * 86400 + 86400;
      await update("status='scheduled',scheduled_at=?,version=version+1", tomorrow + 600);
      await alert(env, code, 'Đã dời bài đăng sang ngày kế tiếp.', now, p.account_id); return;
    }
    if (['access_token_invalid', 'refresh_failed', 'scope_not_authorized'].includes(code)) await stmt(env, "UPDATE accounts SET status='needs_reconnect' WHERE id=?", p.account_id).run();
    if (code === 'spam_risk_user_banned_from_posting') await stmt(env, "UPDATE accounts SET status='paused' WHERE id=?", p.account_id).run();
    await update("status='failed'");
    if (code === 'file_format_check_failed') {
      await stmt(env, "UPDATE videos SET status='failed' WHERE id=?", p.video_id).run();
      await createJobs(env, [p.account_id], 1, now, [], undefined, p.video_id);
    }
    await alert(env, code, code === 'unaudited_client_can_only_post_to_private_accounts' ? 'Ứng dụng chưa audit chỉ được đăng riêng tư.' : `Đăng bài thất bại: ${code}`, now, p.account_id);
  } finally {
    await stmt(env, 'UPDATE posts SET work_token=NULL,work_until=NULL WHERE id=? AND work_token=?', p.id, token).run();
  }
}
export async function queueHandler(batch: MessageBatch<PipelineMessage>, env: Bindings, now = Math.floor(Date.now() / 1000)) {
  for (const message of batch.messages) {
    try { const delay = await consume(env, message.body, now); if (delay) message.retry({ delaySeconds: delay }); else message.ack(); }
    catch {
      if (message.attempts >= 6 && ['publish', 'status'].includes(message.body.kind)) {
        await stmt(env, "UPDATE posts SET status='failed',error_code='QUEUE_RETRIES_EXHAUSTED',error_message='Không thể xử lý sau 5 lần thử lại.',updated_at=? WHERE id=? AND version=? AND status IN('queued','publishing')", now, message.body.id, message.body.version ?? -1).run();
        await alert(env, 'QUEUE_RETRIES_EXHAUSTED', 'Một bài đăng đã hết số lần thử lại. Kiểm tra hàng đợi.', now);
        message.ack();
      } else message.retry({ delaySeconds: 60 });
    }
  }
  await flushOutbox(env, now);
}
export async function scheduledHandler(cron: string, env: Bindings, now = Math.floor(Date.now() / 1000)) {
  if (cron === '* * * * *') { await dispatch(env, now); return; }
  if (cron === statsCron) { await queueStats(env, now); await flushOutbox(env, now); return; }
  const kind = cron === '0 */6 * * *' ? 'refresh' : 'fill';
  await stmt(env, `INSERT OR IGNORE INTO outbox(id,kind,payload,available_at) SELECT ?||':'||id||':'||?, ?,json_object('kind',?,'id',id),? FROM accounts WHERE status='connected' AND connection_mode='mock' AND (?='refresh' OR auto_post=1)`, kind, Math.floor(now / (kind === 'fill' ? 86400 : 21600)), kind, kind, now, kind).run();
  await env.DB.batch([
    stmt(env, 'DELETE FROM sessions WHERE expires_at<=? OR last_seen_at<=?', now, now - 43200),
    stmt(env, 'DELETE FROM auth_attempts WHERE at<?', now - 86400),
    stmt(env, 'DELETE FROM email_codes WHERE expires_at<?', now),
    stmt(env, 'DELETE FROM auth_locks WHERE until_at<?', now),
    stmt(env, 'DELETE FROM outbox WHERE sent_at<?', now - 7 * 86400),
  ]);
  await cleanup(env, now);
  if (kind === 'fill') {
    await sweepOrphans(env, now);
    if (env.APP_ENV === 'production' && env.VIDEOS) {
      const yesterday = new Date((now - 86400) * 1000).toISOString().slice(0, 10);
      let available = false;
      try { available = !!await env.VIDEOS.head(`backups/${yesterday}/d1.sql.gz.enc`); }
      catch { /* Treat an unavailable bucket as an unverified backup. */ }
      if (available) await stmt(env, 'DELETE FROM pipeline_alerts WHERE id=?', 'BACKUP_MISSING:global').run();
      else await alert(env, 'BACKUP_MISSING', `Chưa xác nhận được bản sao lưu D1 ngày ${yesterday} (UTC).`, now);
    }
  }
  await flushOutbox(env, now);
}
