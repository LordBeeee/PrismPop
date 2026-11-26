import { useEffect, useState } from 'react';
import { Activity, Clock3, Mail, ShieldCheck } from 'lucide-react';
import { api, message } from './api';
import { Feedback, Spinner } from './components';
import { useStudio } from './studio';

type Entry = { id: number; at: number; action: string; target: string | null; detail: string | null };
const labels: Record<string, string> = { setup: 'Thiết lập không gian', login: 'Đăng nhập', login_failed: 'Đăng nhập không thành công',
  logout: 'Đăng xuất', stepup: 'Xác thực bổ sung', stepup_failed: 'Xác thực không thành công', email_code_sent: 'Gửi mã email',
  account_created: 'Thêm tài khoản', account_updated: 'Sửa tài khoản', account_deleted: 'Xóa tài khoản',
  password_revealed: 'Xem mật khẩu', slots_updated: 'Cập nhật lịch đăng' };

export function Settings({ activity }: { activity: boolean }) {
  const { me, guard, unlock } = useStudio();
  const [entries, setEntries] = useState<Entry[]>([]), [cursor, setCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState('');
  async function load(before?: number) {
    setLoading(true); setError('');
    try { const result = await api<{ entries: Entry[]; next_cursor: number | null }>(`/api/audit-log${before ? `?before=${before}` : ''}`);
      setEntries((old) => before ? [...old, ...result.entries] : result.entries); setCursor(result.next_cursor); }
    catch (e) { if (!guard(e)) setError(message(e)); } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  return <><div className="page-heading"><div><span className="eyebrow">KHÔNG GIAN CỦA BẠN</span><h1>{activity ? 'Hoạt động' : 'Cài đặt'}</h1>
    <p>{activity ? 'Theo dõi các thay đổi và lần truy cập vào không gian.' : 'Tài khoản chủ sở hữu và cách không gian của bạn được bảo vệ.'}</p></div></div>
    {!activity && <div className="settings-grid"><section className="panel form-panel"><div className="section-heading"><span className="section-icon"><ShieldCheck size={22} /></span><div><h2>Bảo mật truy cập</h2><p>Khóa truy cập kết hợp xác thực TOTP.</p></div></div>
      <dl className="settings-list"><div><dt><Mail size={16} />Email chủ sở hữu</dt><dd>{me.owner.email}</dd></div><div><dt><Clock3 size={16} />Múi giờ mặc định</dt><dd>{me.timezone}</dd></div>
        <div><dt>Hết hạn phiên tối đa</dt><dd>{new Date(me.session.expires_at * 1000).toLocaleString('vi-VN')}</dd></div><div><dt>Mã email dự phòng</dt><dd>{me.email_stepup_available ? 'Đã cấu hình' : 'Chưa cấu hình'}</dd></div></dl>
      <div className="settings-info">Phiên hết hạn sau 12 giờ không hoạt động, tối đa 7 ngày. Các thao tác nhạy cảm cần xác thực bổ sung mỗi 10 phút.</div>
      <button className="button secondary" onClick={() => unlock()}><ShieldCheck size={17} />Xác thực bổ sung</button>
    </section><section className="panel form-panel safety-card"><span className="section-icon"><ShieldCheck size={24} /></span><h2>Thông tin thuộc về bạn</h2><p>Mật khẩu được mã hóa trước khi lưu. Khóa truy cập và token không xuất hiện trong danh sách hay nhật ký hoạt động.</p>
      <div className="safety-decoration" aria-hidden="true"><i /><i /><i /></div></section></div>}
    <section className="panel audit-panel"><div className="panel-toolbar"><div><h2><Activity size={19} />Nhật ký hoạt động</h2><p>Các thao tác gần đây, mới nhất ở trên.</p></div><button className="button secondary" onClick={() => void load()} disabled={loading}>Làm mới</button></div>
      <Feedback error={error} />{loading && !entries.length ? <Spinner /> : entries.length ? <ol className="audit-list">{entries.map((entry) => <li key={entry.id}><span className="audit-symbol"><ShieldCheck size={17} /></span><div><strong>{labels[entry.action] || entry.action}</strong><span>{entry.target ? `Tài khoản ${entry.target.slice(0, 8)}` : 'Chủ sở hữu'}{entry.detail ? ` · ${entry.detail === 'totp' ? 'TOTP' : entry.detail === 'email' ? 'Email' : entry.detail}` : ''}</span></div><time dateTime={new Date(entry.at * 1000).toISOString()}>{new Date(entry.at * 1000).toLocaleString('vi-VN')}</time></li>)}</ol>
        : <div className="empty-state"><h3>Chưa có hoạt động</h3><p>Các thao tác của bạn sẽ được hiển thị ở đây.</p></div>}
      {cursor && <div className="pagination"><button className="button secondary" disabled={loading} onClick={() => void load(cursor)}>Xem hoạt động cũ hơn</button></div>}
    </section></>;
}
