import type { Bindings, PipelineMessage } from '../types';
import { LiveTikTokClient } from '../tiktok/live';
import { TikTokError } from '../tiktok/protocol';
import { alert, one, rows, stmt } from './store';

const day = 86400;
export const statsCron = '15 0 * * *';
export const statsDay = (now: number) => Math.floor(now / day) * day;

export async function queueStats(env: Bindings, now: number) {
  const at = statsDay(now);
  await stmt(env, `INSERT OR IGNORE INTO outbox(id,kind,payload,available_at)
    SELECT 'stats:'||id||':'||connection_version||':'||?,'stats',
      json_object('kind','stats','id',id,'version',connection_version,'at',?),?
    FROM accounts WHERE status='connected' AND connection_mode=?`,
  at, at, now, env.TIKTOK_MODE || 'mock').run();
}

type VideoStats = {
  id: string; title: string; create_time: number; view_count: number;
  like_count: number; comment_count: number; share_count: number;
};

export async function collectStats(env: Bindings, message: PipelineMessage, now: number, http = fetch) {
  const { id, version, at } = message;
  if (at === undefined || version === undefined || at !== statsDay(at) || at !== statsDay(now)) return;
  const mode = env.TIKTOK_MODE || 'mock';
  const account = await one<{ scopes: string | null; access_expires_at: number | null; tiktok_open_id: string | null }>(env,
    "SELECT scopes,access_expires_at,tiktok_open_id FROM accounts WHERE id=? AND connection_version=? AND connection_mode=? AND status='connected'",
    id, version, mode);
  if (!account) return;
  const identity = mode === 'mock' ? '' : account.tiktok_open_id || '';
  if (await one(env, `SELECT 1 FROM stats_snapshots
    WHERE account_id=? AND source=? AND provider_identity=? AND taken_at=? AND tiktok_video_id IS NULL`,
  id, mode, identity, at)) return;

  const cutoff = now - 14 * day;
  let totals: { follower_count?: number; following_count?: number; likes_count?: number; video_count?: number };
  let videos: VideoStats[] = [];
  let truncated = false;
  if (mode === 'mock') {
    totals = (await one<{ video_count: number }>(env, `SELECT COUNT(*) AS video_count FROM posts
      WHERE account_id=? AND status='published' AND publish_id LIKE 'mock:%'`, id))!;
    videos = await rows<VideoStats>(env, `SELECT p.publish_id AS id,COALESCE(v.title,'') AS title,p.published_at AS create_time,
      0 AS view_count,0 AS like_count,0 AS comment_count,0 AS share_count
      FROM posts p JOIN videos v ON v.id=p.video_id WHERE p.account_id=? AND p.status='published'
      AND p.publish_id LIKE 'mock:%' AND p.published_at BETWEEN ? AND ? ORDER BY p.published_at DESC,p.id LIMIT 81`, id, cutoff, now);
    truncated = videos.length > 80;
    videos = videos.slice(0, 80);
  } else {
    const scopes = new Set((account.scopes || '').split(',').map((scope) => scope.trim()));
    if (!scopes.has('user.info.stats') || !scopes.has('video.list')) return;
    try {
      const client = new LiveTikTokClient(env, now, http);
      let refreshed = false;
      if ((account.access_expires_at || 0) <= now) {
        await client.refreshToken(id);
        refreshed = true;
      }
      try { totals = await client.getUserInfo(id); }
      catch (error) {
        if (refreshed || !(error instanceof TikTokError) || error.code !== 'access_token_invalid') throw error;
        await client.refreshToken(id);
        totals = await client.getUserInfo(id);
      }
      let cursor: number | undefined;
      for (let page = 0; page < 4; page++) {
        const result = await client.listVideos(id, cursor);
        videos.push(...result.videos.filter((video) => video.create_time >= cutoff && video.create_time <= now));
        truncated = result.has_more && result.cursor > cutoff * 1000;
        if (!truncated) break;
        if (cursor !== undefined && result.cursor >= cursor) throw new TikTokError('INVALID_TIKTOK_RESPONSE');
        cursor = result.cursor;
      }
    } catch (error) {
      if (!(error instanceof TikTokError)) throw error;
      if (['rate_limit_exceeded', 'network_error', '5xx', 'TOKEN_REFRESH_BUSY'].includes(error.code)) {
        return Math.min(43200, error.retryAfter || 60);
      }
      await alert(env, 'STATS_COLLECTION_FAILED', `Không thể lấy thống kê TikTok (${error.code}).`, now, id);
      return;
    }
  }
  const data = [{ id: null, followers: totals.follower_count, following: totals.following_count,
    likes_total: totals.likes_count, video_count: totals.video_count, videos_truncated: Number(truncated) }, ...videos];
  await stmt(env, `INSERT OR IGNORE INTO stats_snapshots(account_id,source,provider_identity,taken_at,tiktok_video_id,followers,
      following,likes_total,video_count,video_title,views,likes,comments,shares,videos_truncated)
    SELECT a.id,?,?,?,json_extract(value,'$.id'),json_extract(value,'$.followers'),json_extract(value,'$.following'),
      json_extract(value,'$.likes_total'),json_extract(value,'$.video_count'),json_extract(value,'$.title'),
      json_extract(value,'$.view_count'),json_extract(value,'$.like_count'),json_extract(value,'$.comment_count'),
      json_extract(value,'$.share_count'),COALESCE(json_extract(value,'$.videos_truncated'),0)
    FROM accounts a CROSS JOIN json_each(?) WHERE a.id=? AND a.connection_version=?
      AND a.connection_mode=? AND a.status='connected' AND NOT EXISTS (
        SELECT 1 FROM stats_snapshots WHERE account_id=a.id AND source=? AND provider_identity=?
          AND taken_at=? AND tiktok_video_id IS NULL
      )`, mode, identity, at, JSON.stringify(data), id, version, mode, mode, identity, at).run();
}
