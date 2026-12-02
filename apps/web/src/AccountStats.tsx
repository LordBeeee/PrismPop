import { useEffect, useState } from 'react';
import { ChartNoAxesCombined, Download } from 'lucide-react';
import type { AccountStats as Stats, StatsSnapshot } from '@prismpop/shared';
import { api, message } from './api';
import { Feedback, Spinner } from './components';

const metrics = {
  followers: 'Người theo dõi',
  following: 'Đang theo dõi',
  likes_total: 'Tổng lượt thích',
  video_count: 'Số video',
} as const;
const date = new Intl.DateTimeFormat('vi-VN', { day: 'numeric', month: 'numeric', timeZone: 'UTC' });
const number = new Intl.NumberFormat('vi-VN');
const format = (value: number | null) => value === null ? '—' : number.format(value);

function Trend({ rows, metric }: { rows: StatsSnapshot[]; metric: keyof typeof metrics }) {
  const samples = rows.filter((row) => row[metric] !== null);
  if (!samples.length) return <p className="muted">Chưa có số liệu cho chỉ số này.</p>;
  const values = samples.map((row) => row[metric]!);
  const min = Math.min(...values), max = Math.max(...values);
  const start = samples[0].taken_at, end = samples.at(-1)!.taken_at;
  const points = samples.map((row) => ({
    x: 12 + (end === start ? 288 : 576 * (row.taken_at - start) / (end - start)),
    y: max === min ? 62 : 112 - 100 * (row[metric]! - min) / (max - min),
    row,
  }));
  return <figure className="stats-trend">
    <div className="stats-axis" aria-hidden="true"><span>{number.format(max)}</span><span>{number.format(min)}</span></div>
    <div>
      <svg viewBox="0 0 600 124" role="img" aria-label={`Biểu đồ ${metrics[metric]}`}>
        <desc>{samples.map((row) => `${date.format(row.taken_at * 1000)}: ${format(row[metric])}`).join(', ')}</desc>
        <path d="M0 12H600 M0 112H600" stroke="currentColor" opacity=".2" />
        <polyline fill="none" stroke="currentColor" strokeWidth="2" points={points.map(({ x, y }) => `${x},${y}`).join(' ')} />
        {points.map(({ x, y, row }) => <circle key={row.taken_at} cx={x} cy={y} r="3" fill="currentColor">
          <title>{date.format(row.taken_at * 1000)} · {format(row[metric])}</title>
        </circle>)}
      </svg>
      <figcaption><span>{date.format(start * 1000)} UTC</span>{end !== start && <span>{date.format(end * 1000)} UTC</span>}</figcaption>
    </div>
  </figure>;
}

export function AccountStats({ id }: { id: string }) {
  const [days, setDays] = useState(14);
  const [metric, setMetric] = useState<keyof typeof metrics>('video_count');
  const [state, setState] = useState<{ path: string; result?: Stats; error?: string }>();
  const path = `/api/accounts/${encodeURIComponent(id)}/stats`;
  const request = `${path}?days=${days}`;
  useEffect(() => {
    const controller = new AbortController();
    api<Stats>(request, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setState({ path: request, result }); })
      .catch((error) => { if (!controller.signal.aborted) setState({ path: request, error: message(error) }); });
    return () => controller.abort();
  }, [request]);
  const current = state?.path === request ? state : undefined;
  const stats = current?.result;
  const latest = stats?.daily.at(-1);
  return <section className="panel form-panel stats-panel">
    <div className="section-heading"><span className="section-icon"><ChartNoAxesCombined size={20} /></span>
      <div><h2>Thống kê TikTok</h2>{stats?.source === 'mock' && <p>Dữ liệu giả lập</p>}</div>
    </div>
    <div className="stats-controls">
      <label>Khoảng thời gian <select value={days} onChange={(event) => setDays(Number(event.target.value))}>
        <option value={7}>7 ngày</option><option value={14}>14 ngày</option><option value={30}>30 ngày</option>
      </select></label>
      {latest && <a className="button secondary" href={`${path}.csv?days=${days}`}><Download size={16} />Tải CSV</a>}
    </div>
    {!current && <Spinner text="Đang tải thống kê…" />}
    {current?.error && <Feedback error={current.error} />}
    {stats?.status === 'disconnected' && <p className="muted">Kết nối TikTok để thu thập số liệu.</p>}
    {stats?.status === 'missing_scopes' && <p className="muted">Kết nối lại sau khi app được cấp quyền user.info.stats và video.list.</p>}
    {stats?.status === 'pending' && <p className="muted">Chưa có snapshot trong khoảng này. Lịch thu thập chạy lúc 00:15 UTC mỗi ngày.</p>}
    {stats && latest && <>
      <dl className="stats-totals">{Object.entries(metrics).map(([key, label]) =>
        <div key={key}><dt>{label}</dt><dd>{format(latest[key as keyof typeof metrics])}</dd></div>)}</dl>
      <div className="stats-controls"><label>Chỉ số <select value={metric} onChange={(event) => setMetric(event.target.value as keyof typeof metrics)}>
        {Object.entries(metrics).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label></div>
      <Trend rows={stats.daily} metric={metric} />
      <h3>Video gần đây</h3>
      <p className="muted">Snapshot ngày {date.format(latest.taken_at * 1000)} UTC, gồm video trong 14 ngày trước đó.</p>
      {!!latest.videos_truncated && <p className="muted">Snapshot đạt giới hạn 80 video hoặc 4 trang TikTok.</p>}
      {stats.videos.length ? <div className="stats-table"><table>
        <thead><tr><th>Video</th><th>Lượt xem</th><th>Lượt thích</th><th>Bình luận</th><th>Chia sẻ</th></tr></thead>
        <tbody>{stats.videos.map((video) => <tr key={video.tiktok_video_id}>
          <th scope="row">{video.video_title || video.tiktok_video_id}</th><td>{format(video.views)}</td>
          <td>{format(video.likes)}</td><td>{format(video.comments)}</td><td>{format(video.shares)}</td>
        </tr>)}</tbody>
      </table></div> : <p className="muted">{stats.source === 'mock' ? 'Chưa có video giả lập trong snapshot.' : 'TikTok Display API chưa trả về video công khai trong khoảng này.'}</p>}
    </>}
  </section>;
}
