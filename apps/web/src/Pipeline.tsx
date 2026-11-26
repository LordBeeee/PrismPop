import { useEffect, useState } from 'react';
import { api, json, message } from './api';
import { Feedback, Field, Modal, Status } from './components';
import { useStudio } from './studio';

type Item = { id: string; status: string; display_name: string | null; map_id?: string; title?: string; duration_ms?: number; available?: number; scheduled_at?: number; error_code?: string; error?: string; attempts?: number; publish_id?: string; video_id?: string };
const time = (at?: number) => at ? new Date(at * 1000).toLocaleString('vi-VN') : '—';
export function Pipeline({ videos = false }: { videos?: boolean }) {
  const { guard } = useStudio();
  const [tab, setTab] = useState<'jobs' | 'posts'>('posts'), [items, setItems] = useState<Item[]>([]);
  const [page, setPage] = useState(1), [total, setTotal] = useState(0), [filter, setFilter] = useState('');
  const [summary, setSummary] = useState<{ mode: string; alerts: { id: string; message: string }[] } | null>(null);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false);
  const [create, setCreate] = useState(false), [preview, setPreview] = useState<Item | null>(null), [selected, setSelected] = useState<string[]>([]);
  const [reschedule, setReschedule] = useState<Item | null>(null), [newTime, setNewTime] = useState('');
  const kind = videos ? 'videos' : tab;
  async function load() {
    try {
      const [result, state] = await Promise.all([api<Record<string, Item[]> & { total: number }>(`/api/${kind}?page=${page}&status=${encodeURIComponent(filter)}`), api<{ mode: string; alerts: { id: string; message: string }[] }>('/api/pipeline')]);
      setItems(result[kind]); setTotal(result.total); setSummary(state); setSelected((ids) => ids.filter((id) => result[kind].some((item) => item.id === id && item.status === 'awaiting_approval')));
    } catch (e) { if (!guard(e)) setError(message(e)); }
  }
  useEffect(() => {
    void load(); const refresh = () => { if (document.visibilityState === 'visible') void load(); };
    const timer = setInterval(refresh, 15000); window.addEventListener('focus', refresh);
    return () => { clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [kind, page, filter]);
  async function action(path: string, data = {}, method = 'POST') {
    setBusy(true); setError(''); setNotice('');
    try { await api(path, json(method, data)); setNotice('Đã xử lý yêu cầu.'); setReschedule(null); await load(); }
    catch (e) { if (!guard(e, () => action(path, data, method))) setError(message(e)); }
    finally { setBusy(false); }
  }
  return <><div className="page-heading"><div><span className="eyebrow">SẢN XUẤT NỘI DUNG</span><h1>{videos ? 'Thư viện video' : 'Hàng đợi'}</h1>
    <p>{videos ? 'Xem video, phân lịch và render lại từ thông số đã lưu.' : 'Theo dõi render, duyệt bài và lịch đăng theo múi giờ tài khoản.'}</p></div>
    <button className="button primary" onClick={() => setCreate(true)}>Tạo job render</button></div>
    <div className="feedback"><strong>{summary?.mode === 'mock' ? 'TikTok giả lập' : 'Chưa cấu hình giả lập'}</strong><span> P4 mô phỏng việc đăng; bài thử dùng quyền riêng tư SELF_ONLY.</span></div>
    <Feedback error={error} success={notice} />
    {summary?.alerts.map((a) => <Feedback key={a.id} error={a.message} />)}
    <section className="panel"><div className="panel-toolbar">
      {!videos && <div className="segmented">{(['posts', 'jobs'] as const).map((t) => <button key={t} className={tab === t ? 'selected' : ''} onClick={() => { setTab(t); setPage(1); setFilter(''); }}>{t === 'posts' ? 'Bài đăng' : 'Render'}</button>)}</div>}
      <Field label="Lọc trạng thái"><select value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }}><option value="">Tất cả</option>
        {(kind === 'jobs' ? ['pending', 'claimed', 'uploading', 'done', 'failed'] : kind === 'videos' ? ['ready', 'scheduled', 'posted', 'archived', 'failed'] : ['awaiting_approval', 'approval_queued', 'scheduled', 'queued', 'publishing', 'published', 'failed', 'missed', 'cancelled']).map((s) => <option key={s}>{s}</option>)}</select></Field>
      {kind === 'posts' && <button className="button primary" disabled={busy || !selected.length} onClick={() => void action('/api/posts/approve', { ids: selected })}>Duyệt {selected.length} bài</button>}
    </div><div className="table-scroll"><table><thead><tr>{kind === 'posts' && <th>Duyệt</th>}<th>Tài khoản / nội dung</th><th>Trạng thái</th><th>{kind === 'posts' ? 'Lịch đăng' : 'Thông tin'}</th><th>Thao tác</th></tr></thead><tbody>
      {items.map((item) => <tr key={item.id}>{kind === 'posts' && <td><input type="checkbox" aria-label={`Chọn ${item.id}`} disabled={item.status !== 'awaiting_approval'} checked={selected.includes(item.id)} onChange={(e) => setSelected((ids) => e.target.checked ? [...ids, item.id] : ids.filter((id) => id !== item.id))} /></td>}
        <td><strong>{item.display_name || 'Tài khoản đã xóa'}</strong><p>{item.title || item.map_id || item.id.slice(0, 12)}</p></td><td><Status value={item.status} />{(item.error_code || item.error) && <p>{item.error_code || item.error}</p>}</td>
        <td>{kind === 'posts' ? time(item.scheduled_at) : kind === 'videos' ? `${((item.duration_ms || 0) / 1000).toFixed(1)} giây` : `Lần thử ${item.attempts || 0}/3`}</td>
        <td><div className="pipeline-actions">{kind === 'videos' ? <>
          {!!item.available && <button className="button secondary" onClick={() => setPreview(item)}>Xem video</button>}
          {item.status === 'ready' && <button className="button secondary" disabled={busy} onClick={() => void action(`/api/videos/${item.id}/schedule`)}>Phân lịch</button>}
          <button className="button secondary" disabled={busy} onClick={() => void action(`/api/videos/${item.id}/rerender`)}>Render lại</button>
        </> : kind === 'posts' ? <>
          {!item.publish_id && ['scheduled', 'awaiting_approval'].includes(item.status) && <button className="button secondary" disabled={busy} onClick={() => { setReschedule(item); setNewTime(''); }}>Đổi lịch</button>}
          {['failed', 'missed', 'cancelled'].includes(item.status) && <button className="button secondary" disabled={busy} onClick={() => void action(`/api/posts/${item.id}/retry`)}>Thử lại</button>}
          {!item.publish_id && ['scheduled', 'queued', 'awaiting_approval', 'approval_queued'].includes(item.status) && <button className="button secondary" disabled={busy} onClick={() => void action(`/api/posts/${item.id}/cancel`)}>Hủy bài</button>}
        </> : '—'}</div></td></tr>)}
      {!items.length && <tr><td colSpan={5}>Chưa có nội dung trong danh sách này.</td></tr>}
    </tbody></table></div><div className="panel-toolbar"><span>{total} mục · Trang {page}</span><button className="button secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Trước</button><button className="button secondary" disabled={page * 50 >= total} onClick={() => setPage(page + 1)}>Sau</button></div></section>
    {create && <CreateJobs onClose={() => setCreate(false)} onCreated={async () => { setCreate(false); await load(); }} />}
    {reschedule && <Modal title="Đổi lịch đăng" description="Giờ theo thiết bị của bạn. Chọn sau ít nhất 10 phút, trong 14 ngày; giới hạn bài mỗi ngày vẫn áp dụng." onClose={() => setReschedule(null)}>
      <Field label="Ngày giờ đăng"><input type="datetime-local" value={newTime} onChange={(e) => setNewTime(e.target.value)} /></Field><Feedback error={error} />
      <div className="modal-actions"><button className="button primary" disabled={busy || !newTime} onClick={() => void action(`/api/posts/${reschedule.id}/schedule`, { scheduled_at: Math.floor(new Date(newTime).getTime() / 1000) }, 'PATCH')}>Lưu lịch</button></div></Modal>}
    {preview && <Modal title={preview.title || 'Video'} onClose={() => setPreview(null)}><video className="video-preview" controls autoPlay playsInline src={`/api/videos/${preview.id}/content`} /><p>Video đã đăng được dọn sau 3 ngày. Metadata vẫn giữ để render lại.</p></Modal>}
  </>;
}
function CreateJobs({ onClose, onCreated }: { onClose: () => void; onCreated: () => Promise<void> }) {
  const { guard } = useStudio();
  const [accounts, setAccounts] = useState<{ id: string; display_name: string }[]>([]), [ids, setIds] = useState<string[]>([]), [count, setCount] = useState(1);
  const [page, setPage] = useState(1), [total, setTotal] = useState(0), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => { api<{ accounts: typeof accounts; total: number }>(`/api/accounts?page=${page}`).then((r) => { setAccounts(r.accounts); setTotal(r.total); }).catch((e) => setError(message(e))); }, [page]);
  async function submit() {
    setBusy(true); setError('');
    try { await api('/api/jobs', json('POST', { account_ids: ids, count })); await onCreated(); }
    catch (e) { if (!guard(e, submit)) setError(message(e)); } finally { setBusy(false); }
  }
  return <Modal title="Tạo job render" description="Tối đa 200 job mỗi lần. Renderer tự chọn map khác video trước." onClose={onClose}>
    <div className="pipeline-accounts">{accounts.map((a) => <label key={a.id}><input type="checkbox" checked={ids.includes(a.id)} onChange={(e) => setIds((old) => e.target.checked ? [...old, a.id] : old.filter((id) => id !== a.id))} />{a.display_name}</label>)}</div>
    <div className="modal-actions"><button className="button secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Trước</button><span>Trang {page}</span><button className="button secondary" disabled={page * 50 >= total} onClick={() => setPage(page + 1)}>Sau</button></div>
    <Field label="Số video mỗi tài khoản"><input type="number" min={1} max={10} value={count} onChange={(e) => setCount(Number(e.target.value))} /></Field>
    <Feedback error={error} /><div className="modal-actions"><span>{ids.length * count} job</span><button className="button primary" disabled={busy || !ids.length || ids.length * count > 200 || count < 1 || count > 10} onClick={() => void submit()}>Tạo job</button></div>
  </Modal>;
}

export function AutoPost({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { guard } = useStudio();
  const [data, setData] = useState<{ mode: string; connection_mode: string; auto_post: number; approval_mode: string } | null>(null);
  const [mode, setMode] = useState('auto'), [consent, setConsent] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  async function load() { const r = await api<NonNullable<typeof data>>(`/api/accounts/${id}/pipeline`); setData(r); setMode(r.approval_mode); }
  useEffect(() => { void load().catch((e) => setError(message(e))); }, [id]);
  async function perform(connect = false) {
    setBusy(true); setError('');
    try {
      await api(`/api/accounts/${id}/${connect ? 'mock-connect' : 'auto-post'}`, json(connect ? 'POST' : 'PUT', connect ? {} : { enabled: !data?.auto_post, approval_mode: mode, consent }));
      await load(); onChanged(); setConsent(false);
    } catch (e) { if (!guard(e, () => perform(connect))) setError(message(e)); } finally { setBusy(false); }
  }
  return <section className="panel pipeline-settings"><h2>Kết nối và tự động đăng</h2><p>{data?.connection_mode === 'mock' ? 'Đang kết nối TikTok giả lập · SELF_ONLY.' : 'P4 sử dụng TikTok giả lập để kiểm tra toàn bộ quy trình.'}</p>
    {data?.mode === 'mock' && <button className="button secondary" disabled={busy} onClick={() => void perform(true)}>Kết nối giả lập</button>}
    <Field label="Chế độ duyệt"><select disabled={!!data?.auto_post} value={mode} onChange={(e) => setMode(e.target.value)}><option value="auto">Tự động theo lịch</option><option value="manual_batch">Duyệt từng đợt trước khi đăng</option></select></Field>
    {!data?.auto_post && <label><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> Tôi đồng ý tạo video và đăng theo lịch, caption cùng tùy chọn của tài khoản này. P4 chỉ giả lập việc đăng.</label>}
    <div className="modal-actions"><button className="button primary" disabled={busy || (!data?.auto_post && !consent)} onClick={() => void perform()}>{data?.auto_post ? 'Tắt tự động đăng' : 'Bật tự động đăng'}</button></div><Feedback error={error} />
  </section>;
}
