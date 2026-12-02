import { useEffect, useState, type FormEvent } from 'react';
import type { AccountSummary } from '@prismpop/shared';
import { CheckCheck, Clock3, Link2, LockKeyhole, Plus, Search, Trash2, Users, X } from 'lucide-react';
import { api, json, message } from './api';
import { Avatar, Feedback, Field, Modal, Spinner, Status, ZoneOptions } from './components';
import { useStudio } from './studio';
import { DeleteAccount } from './DeleteAccount';

type Listing = { accounts: AccountSummary[]; total: number; page_size: number; stats: {
  connected: number; pending: number; paused: number;
} };
export function Accounts() {
  const { navigate, guard } = useStudio();
  const [data, setData] = useState<Listing | null>(null), [query, setQuery] = useState('');
  const [filter, setFilter] = useState(''), [page, setPage] = useState(1), [version, setVersion] = useState(0);
  const [create, setCreate] = useState(false), [error, setError] = useState(''), [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState<AccountSummary | null>(null);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError('');
    const timer = window.setTimeout(() => {
      api<Listing>(`/api/accounts?page=${page}&q=${encodeURIComponent(filter)}`, { signal: controller.signal })
        .then(setData).catch((e) => { if (e.name !== 'AbortError' && !guard(e)) setError(message(e)); })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 150);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [filter, page, version]);
  return <><div className="page-heading"><div><span className="eyebrow">KHÔNG GIAN SÁNG TẠO</span><h1>Tài khoản</h1>
    <p>Thông tin, kết nối và lịch đăng. Tất cả ở cùng một nơi.</p></div><button className="button primary" onClick={() => setCreate(true)}><Plus size={19} />Thêm tài khoản</button></div>
    <div className="metrics-grid">
      {[{ label: 'Tổng tài khoản', value: data?.total ?? 0, icon: Users, tone: 'mint', note: 'Trong danh sách hiện tại' },
        { label: 'Đã kết nối', value: data?.stats?.connected ?? 0, icon: CheckCheck, tone: 'blue', note: 'Kết nối TikTok hoạt động' },
        { label: 'Chờ kết nối', value: data?.stats?.pending ?? 0, icon: Link2, tone: 'amber', note: 'Sẵn sàng để thiết lập' },
        { label: 'Tạm dừng', value: data?.stats?.paused ?? 0, icon: Clock3, tone: 'violet', note: 'Đang dừng hoặc bị hạn chế' }].map((metric) =>
        <article className="metric-card" key={metric.label}><div className="metric-label">{metric.label}<span className={`metric-icon ${metric.tone}`}><metric.icon size={18} /></span></div>
          <strong>{loading && !data ? '—' : metric.value}</strong><span className="metric-note">{metric.note}</span></article>)}
    </div>
    <section className="panel account-panel"><div className="panel-toolbar"><div><h2>Danh sách tài khoản <span className="count-badge">{data?.total ?? 0}</span></h2><p>Mỗi tài khoản, một nhịp sáng tạo riêng.</p></div>
      <form className="search-box" onSubmit={(event) => { event.preventDefault(); setPage(1); setFilter(query); }}><Search size={18} /><input aria-label="Tìm tài khoản" placeholder="Tìm tên, username hoặc tag…" value={query}
        onChange={(event) => { setQuery(event.target.value); setFilter(event.target.value); setPage(1); }} />{query && <button className="icon-button" type="button" aria-label="Xóa tìm kiếm" onClick={() => { setQuery(''); setFilter(''); }}><X size={15} /></button>}</form>
    </div><Feedback error={error} />
      {loading && !data ? <Spinner /> : data?.accounts.length ? <div className="table-scroll"><table><thead><tr><th>Tài khoản</th><th>Trạng thái</th><th>Múi giờ</th><th>Nhãn</th><th><span className="sr-only">Thao tác</span></th></tr></thead>
        <tbody>{data.accounts.map((account, index) => <tr key={account.id}>
          <td><button className="account-link" onClick={() => navigate(`/accounts/${account.id}`)}><Avatar name={account.display_name} index={index} /><span><strong>{account.display_name}</strong><small>{account.tiktok_username ? `@${account.tiktok_username.replace(/^@/, '')}` : 'Chưa có username'}</small></span></button></td>
          <td><Status value={account.status} /></td><td className="timezone-cell">{account.timezone.replace('Asia/Ho_Chi_Minh', 'Hồ Chí Minh · UTC+7')}</td>
          <td><div className="tags">{account.tags.length ? account.tags.slice(0, 3).map((tag) => <span key={tag}>{tag}</span>) : <span className="muted-plain">—</span>}</div></td>
          <td><div className="account-actions">
            <button className="detail-button" onClick={() => navigate(`/accounts/${account.id}`)}><LockKeyhole size={15} />Chi tiết</button>
            <button className="detail-button danger-text" aria-label={`Xóa tài khoản ${account.display_name}`} onClick={() => setDeleting(account)}><Trash2 size={15} />Xóa</button>
          </div></td>
        </tr>)}</tbody></table></div> : !error && <div className="empty-state"><div className="empty-art"><Users size={32} /><span /><span /></div>
        <h3>{filter ? 'Chưa tìm thấy tài khoản' : 'Một khởi đầu đầy màu sắc'}</h3><p>{filter ? 'Thử một tên, username hoặc nhãn khác.' : 'Thêm tài khoản đầu tiên để lưu thông tin và chuẩn bị lịch đăng.'}</p>
        <button className="button secondary" onClick={() => filter ? (setFilter(''), setQuery('')) : setCreate(true)}>{filter ? 'Xóa bộ lọc' : 'Thêm tài khoản đầu tiên'}</button></div>}
      {data && data.total > data.page_size && <div className="pagination"><button className="button secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Trang trước</button><span>Trang {page} / {Math.ceil(data.total / data.page_size)}</span><button className="button secondary" disabled={page * data.page_size >= data.total} onClick={() => setPage(page + 1)}>Trang sau</button></div>}
      <div className="panel-footnote"><ShieldNote />Chi tiết và mật khẩu luôn cần xác thực bổ sung.</div>
    </section>
    {create && <NewAccount onClose={() => setCreate(false)} onCreated={() => { setCreate(false); setVersion(version + 1); }} />}
    {deleting && <DeleteAccount id={deleting.id} name={deleting.display_name} onClose={() => setDeleting(null)} onDeleted={() => {
      setDeleting(null);
      if (data?.accounts.length === 1 && page > 1) setPage(page - 1);
      setVersion((current) => current + 1);
    }} />}
  </>;
}
function ShieldNote() { return <LockKeyhole size={15} />; }
function NewAccount({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { guard } = useStudio();
  const [name, setName] = useState(''), [username, setUsername] = useState(''), [tags, setTags] = useState('');
  const [zone, setZone] = useState('Asia/Ho_Chi_Minh'), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      await api('/api/accounts', json('POST', { display_name: name, tiktok_username: username.replace(/^@/, '') || null,
        tags: [...new Set(tags.split(',').map((tag) => tag.trim()).filter(Boolean))], timezone: zone })); onCreated();
    } catch (e) { if (!guard(e)) setError(message(e)); } finally { setBusy(false); }
  }
  return <Modal title="Thêm tài khoản" description="Bắt đầu với thông tin cơ bản. Bạn có thể bổ sung sau." onClose={onClose}><form onSubmit={submit}>
    <Field label="Tên hiển thị"><input autoFocus required maxLength={80} placeholder="Ví dụ: Rainbow Studio" value={name} onChange={(e) => setName(e.target.value)} /></Field>
    <Field label="Username TikTok (tùy chọn)"><input maxLength={80} placeholder="@rainbow.studio" value={username} onChange={(e) => setUsername(e.target.value)} /></Field>
    <Field label="Múi giờ"><input list="timezones" required value={zone} onChange={(e) => setZone(e.target.value)} /></Field><ZoneOptions />
    <Field label="Nhãn (tùy chọn)" hint="Ngăn cách các nhãn bằng dấu phẩy."><input maxLength={360} placeholder="Mô phỏng, Thử nghiệm" value={tags} onChange={(e) => setTags(e.target.value)} /></Field>
    <Feedback error={error} /><div className="modal-actions"><button className="button secondary" type="button" onClick={onClose}>Hủy</button><button className="button primary" disabled={busy}>{busy ? 'Đang thêm…' : 'Tạo tài khoản'}</button></div>
  </form></Modal>;
}
