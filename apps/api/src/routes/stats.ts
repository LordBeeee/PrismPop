import { Hono } from 'hono';
import type { AccountStats, StatsSnapshot } from '@prismpop/shared';
import { all, ApiFailure, first } from '../lib/http';
import { statsDay } from '../pipeline/stats';
import type { AppEnv, Ctx } from '../types';

const columns = 'taken_at,tiktok_video_id,video_title,followers,following,likes_total,video_count,views,likes,comments,shares,videos_truncated';

async function query(c: Ctx) {
  const id = c.req.param('id');
  const days = Number(c.req.query('days') ?? 14);
  if (!Number.isInteger(days) || days < 1 || days > 30) {
    throw new ApiFailure('INVALID_INPUT', 'Chọn khoảng thời gian từ 1 đến 30 ngày.');
  }
  const account = await first<{ status: string; connection_mode: string; scopes: string | null; tiktok_open_id: string | null }>(c,
    'SELECT status,connection_mode,scopes,tiktok_open_id FROM accounts WHERE id=?', id);
  if (!account) throw new ApiFailure('NOT_FOUND', 'Không tìm thấy tài khoản.', 404);
  const source = c.env.TIKTOK_MODE || 'mock';
  const end = statsDay(c.get('now'));
  const identity = source === 'mock' ? '' : account.tiktok_open_id || '';
  const values = [id, source, identity, end - (days - 1) * 86400, end];
  const filter = 'account_id=? AND source=? AND provider_identity=? AND taken_at BETWEEN ? AND ?';
  const scopes = new Set((account.scopes || '').split(',').map((scope) => scope.trim()));
  const status = account.status !== 'connected' || account.connection_mode !== source ? 'disconnected'
    : source !== 'mock' && (!scopes.has('user.info.stats') || !scopes.has('video.list')) ? 'missing_scopes'
    : 'pending';
  return { source, status, values, filter } as const;
}

function csvCell(value: string | number | null) {
  if (value === null) return '';
  if (typeof value === 'number') return String(value);
  const safe = /^[\s\uFEFF]*[=+@\-]|^[\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function statsRoutes() {
  const app = new Hono<AppEnv>();
  app.get('/:id/stats', async (c) => {
    const { source, status, values, filter } = await query(c);
    const daily = await all<StatsSnapshot>(c, `SELECT ${columns} FROM stats_snapshots
      WHERE ${filter} AND tiktok_video_id IS NULL ORDER BY taken_at`, ...values);
    const latest = daily.at(-1);
    const videos = latest ? await all<StatsSnapshot>(c, `SELECT ${columns} FROM stats_snapshots
      WHERE account_id=? AND source=? AND provider_identity=? AND taken_at=? AND tiktok_video_id IS NOT NULL ORDER BY views DESC,tiktok_video_id`,
    ...values.slice(0, 3), latest.taken_at) : [];
    return c.json<AccountStats>({ source, status: status === 'pending' && latest ? 'ready' : status, daily, videos });
  });
  app.get('/:id/stats.csv', async (c) => {
    const { source, values, filter } = await query(c);
    const snapshots = await all<StatsSnapshot>(c, `SELECT ${columns} FROM stats_snapshots
      WHERE ${filter} ORDER BY taken_at,tiktok_video_id`, ...values);
    const fields = columns.split(',') as (keyof StatsSnapshot)[];
    const lines = snapshots.map((snapshot) => [source, ...fields.map((field) =>
      field === 'taken_at' ? new Date(snapshot.taken_at * 1000).toISOString().slice(0, 10) : snapshot[field])]
      .map(csvCell).join(','));
    return c.body('\uFEFF' + ['source,date_utc,' + fields.slice(1).join(','), ...lines].join('\r\n') + '\r\n', 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="tiktok-stats.csv"',
    });
  });
  return app;
}
