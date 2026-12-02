import { useEffect, useState, type FormEvent } from 'react';
import type { AccountDetail, Slot } from '@prismpop/shared';
import { ArrowLeft, CalendarClock, Check, Copy, Eye, EyeOff, LockKeyhole, Plus, Save, ShieldCheck, Trash2 } from 'lucide-react';
import { api, json, message } from './api';
import { Avatar, Feedback, Field, Modal, Spinner, Status, ZoneOptions } from './components';
import { useStudio } from './studio';
import { AutoPost } from './Pipeline';
import { AccountStats } from './AccountStats';

export function AccountPage({ id }: { id: string }) {
  const { me, navigate, guard, unlock } = useStudio();
  const [account, setAccount] = useState<AccountDetail | null>(null), [slots, setSlots] = useState<Slot[]>([]);
  const [error, setError] = useState(''), [loading, setLoading] = useState(false), [tick, setTick] = useState(Date.now());
  const [version, setVersion] = useState(0);
  const authorized = me.session.stepup_until > tick / 1000;
  useEffect(() => { const timer = setInterval(() => setTick(Date.now()), 1000); return () => clearInterval(timer); }, []);
  useEffect(() => {
    if (!authorized) { setAccount(null); setSlots([]); return; }
    const controller = new AbortController(); setLoading(true); setError('');
    Promise.all([api<{ account: AccountDetail }>(`/api/accounts/${id}`, { signal: controller.signal }),
      api<{ slots: Slot[] }>(`/api/accounts/${id}/slots`, { signal: controller.signal })])
      .then(([detail, schedule]) => { setAccount(detail.account); setSlots(schedule.slots); })
      .catch((e) => { if (e.name !== 'AbortError' && !guard(e, () => setVersion((v) => v + 1))) setError(message(e)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [id, me.session.stepup_until, authorized, version]);
  return <><button className="back-link" onClick={() => navigate('/accounts')}><ArrowLeft size={16} />Tất cả tài khoản</button>
    {!authorized ? <section className="panel protected-state"><div className="protected-illustration"><LockKeyhole size={35} /><span /></div>
      <span className="eyebrow">THÔNG TIN ĐƯỢC BẢO VỆ</span><h1>Mở chi tiết tài khoản</h1><p>Xác thực thêm một lần để xem và chỉnh sửa thông tin nhạy cảm.<br />Quyền truy cập có hiệu lực trong 10 phút.</p>
      <button className="button primary" onClick={() => unlock()}><ShieldCheck size={18} />Xác thực bổ sung</button></section>
      : loading ? <Spinner text="Đang mở tài khoản…" /> : account ? <AccountEditor initial={account} initialSlots={slots}
        onSaved={() => setVersion((v) => v + 1)} /> : <Feedback error={error || 'Không tìm thấy tài khoản.'} />}
    {authorized && account && <><AutoPost id={id} onChanged={() => setVersion((v) => v + 1)} /><AccountStats key={`${id}:${version}`} id={id} /></>}
  </>;
}

function AccountEditor({ initial, initialSlots, onSaved }: {
  initial: AccountDetail; initialSlots: Slot[]; onSaved: () => void;
}) {
  const { navigate, guard, me } = useStudio();
  const [form, setForm] = useState(initial), [tags, setTags] = useState(initial.tags.join(', '));
  const [newPassword, setNewPassword] = useState(''), [clearPassword, setClearPassword] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null), [copied, setCopied] = useState(false);
  const [slots, setSlots] = useState(initialSlots), [busy, setBusy] = useState(false), [deleting, setDeleting] = useState(false);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [slotError, setSlotError] = useState('');
  const [slotNotice, setSlotNotice] = useState('');
  useEffect(() => { setForm(initial); setTags(initial.tags.join(', ')); }, [initial]);
  useEffect(() => { setSlots(initialSlots); }, [initialSlots]);
  useEffect(() => {
    if (revealed === null) return;
    const clear = () => { setRevealed(null); setCopied(false); };
    const timer = setTimeout(clear, 30000);
    window.addEventListener('blur', clear);
    return () => { clearTimeout(timer); window.removeEventListener('blur', clear); };
  }, [revealed]);
  function update<K extends keyof AccountDetail>(key: K, value: AccountDetail[K]) {
    setForm((current) => ({ ...current, [key]: value })); setNotice('');
  }
  async function save(event?: FormEvent) {
    event?.preventDefault(); setBusy(true); setError(''); setNotice('');
    try {
      await api(`/api/accounts/${form.id}`, json('PATCH', {
        display_name: form.display_name, tiktok_username: form.tiktok_username,
        email_note: form.email_note, phone_note: form.phone_note, notes: form.notes,
        tags: [...new Set(tags.split(',').map((s) => s.trim()).filter(Boolean))], timezone: form.timezone,
        ...(form.status === 'paused' || form.status === 'disconnected' ? { status: form.status } : {}),
        caption_template: form.caption_template, disable_comment: form.disable_comment,
        disable_duet: form.disable_duet, disable_stitch: form.disable_stitch,
        max_posts_per_day: form.max_posts_per_day,
        ...(clearPassword ? { password: null } : newPassword ? { password: newPassword } : {}),
      }));
      setNewPassword(''); setClearPassword(false); setRevealed(null); setNotice('Đã lưu thông tin tài khoản.');
      setForm((current) => ({ ...current, has_password: clearPassword ? false : !!newPassword || current.has_password }));
    } catch (e) { if (!guard(e, () => save())) setError(message(e)); } finally { setBusy(false); }
  }
  async function reveal() {
    if (revealed !== null) { setRevealed(null); return; }
    setError('');
    try { const result = await api<{ password: string | null }>(`/api/accounts/${form.id}/reveal`, json('POST', {}));
      setRevealed(result.password); if (!result.password) setNotice('Tài khoản chưa lưu mật khẩu.'); }
    catch (e) { if (!guard(e, reveal)) setError(message(e)); }
  }
  async function saveSlots() {
    setBusy(true); setSlotError(''); setSlotNotice('');
    try { await api(`/api/accounts/${form.id}/slots`, json('PUT', slots.map(({ local_time, days_mask, enabled }) => ({ local_time, days_mask, enabled }))));
      setSlotNotice('Đã lưu lịch đăng.'); }
    catch (e) { if (!guard(e, saveSlots)) setSlotError(message(e)); } finally { setBusy(false); }
  }
  async function remove() {
    setBusy(true); setError('');
    try { await api(`/api/accounts/${form.id}`, json('DELETE', {})); navigate('/accounts'); }
    catch (e) { setDeleting(false); if (!guard(e, remove)) setError(message(e)); } finally { setBusy(false); }
  }
  return <><div className="page-heading detail-heading"><div className="account-heading"><Avatar name={form.display_name} /><div><span className="eyebrow">CHI TIẾT TÀI KHOẢN</span><h1>{form.display_name}</h1><Status value={form.status} /></div></div>
      <span className="verification-badge"><ShieldCheck size={16} />Đã xác thực đến {new Date(me.session.stepup_until * 1000).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</span></div>
    <Feedback error={error} success={notice} />
    <div className="detail-grid"><div className="detail-primary"><form onSubmit={(e) => void save(e)}>
      <section className="panel form-panel"><div className="section-heading"><span className="section-icon"><UsersIcon /></span><div><h2>Thông tin tài khoản</h2><p>Giữ mọi thông tin cần thiết ở cùng một nơi.</p></div></div>
        <div className="form-grid"><Field label="Tên hiển thị"><input required maxLength={80} value={form.display_name} onChange={(e) => update('display_name', e.target.value)} /></Field>
          <Field label="Username TikTok"><input maxLength={80} value={form.tiktok_username || ''} placeholder="@username" onChange={(e) => update('tiktok_username', e.target.value.replace(/^@/, '') || null)} /></Field>
          <Field label="Email ghi chú"><input maxLength={254} type="text" value={form.email_note || ''} onChange={(e) => update('email_note', e.target.value || null)} /></Field>
          <Field label="Số điện thoại ghi chú"><input maxLength={40} type="tel" value={form.phone_note || ''} onChange={(e) => update('phone_note', e.target.value || null)} /></Field>
          <Field label="Múi giờ"><input list="timezones" required value={form.timezone} onChange={(e) => update('timezone', e.target.value)} /></Field>
          <Field label="Nhãn"><input maxLength={360} value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Ngăn cách bằng dấu phẩy" /></Field>
        </div><ZoneOptions /><Field label="Ghi chú"><textarea rows={3} maxLength={4000} value={form.notes || ''} onChange={(e) => update('notes', e.target.value || null)} placeholder="Ý tưởng nội dung, phong cách và những điều cần nhớ…" /></Field>
      </section>
      <section className="panel form-panel"><div className="section-heading"><span className="section-icon"><LockKeyhole size={20} /></span><div><h2>Mật khẩu lưu trữ</h2><p>Được mã hóa. Chỉ hiện khi bạn yêu cầu.</p></div></div>
        {form.has_password && <div className="stored-password"><code>{revealed ?? '••••••••••••••••'}</code><div>
          <button className="icon-button" type="button" aria-label={revealed !== null ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'} onClick={() => void reveal()}>{revealed !== null ? <EyeOff size={18} /> : <Eye size={18} />}</button>
          {revealed !== null && <button className="icon-button" type="button" aria-label="Sao chép mật khẩu" onClick={async () => {
            try { await navigator.clipboard.writeText(revealed); setCopied(true); } catch { setError('Hãy sao chép mật khẩu thủ công.'); }
          }}>{copied ? <Check size={18} /> : <Copy size={18} />}</button>}</div></div>}
        <Field label={form.has_password ? 'Thay mật khẩu (tùy chọn)' : 'Mật khẩu (tùy chọn)'} hint="Để trống để giữ nguyên. Mật khẩu được hiện tối đa 30 giây.">
          <input type="password" autoComplete="new-password" maxLength={512} disabled={clearPassword} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} /></Field>
        {form.has_password && <label className="checkbox-line"><input type="checkbox" checked={clearPassword} onChange={(e) => setClearPassword(e.target.checked)} />Xóa mật khẩu đã lưu khi lưu thay đổi.</label>}
      </section>
      <section className="panel form-panel"><div className="section-heading"><span className="section-icon"><CalendarClock size={20} /></span><div><h2>Tùy chọn nội dung</h2><p>Chuẩn bị các thiết lập mặc định cho tài khoản.</p></div></div>
        <Field label="Mẫu caption" hint="Dùng {title} để chèn tên video."><textarea rows={2} maxLength={2200} value={form.caption_template} onChange={(e) => update('caption_template', e.target.value)} /></Field>
        <div className="form-grid"><Field label="Số bài tối đa mỗi ngày"><input type="number" required min={1} max={15} value={form.max_posts_per_day} onChange={(e) => update('max_posts_per_day', Number(e.target.value))} /></Field>
          <Field label="Trạng thái quản lý"><select value={form.status} onChange={(e) => update('status', e.target.value as AccountDetail['status'])}><option value="disconnected">Chưa kết nối</option><option value="paused">Tạm dừng</option>{!['disconnected', 'paused'].includes(form.status) && <option value={form.status} disabled>Đã kết nối</option>}</select></Field></div>
        <div className="checkbox-group"><label className="checkbox-line"><input type="checkbox" checked={!form.disable_comment} onChange={(e) => update('disable_comment', !e.target.checked)} />Cho phép bình luận</label>
          <label className="checkbox-line"><input type="checkbox" checked={!form.disable_duet} onChange={(e) => update('disable_duet', !e.target.checked)} />Cho phép Duet</label>
          <label className="checkbox-line"><input type="checkbox" checked={!form.disable_stitch} onChange={(e) => update('disable_stitch', !e.target.checked)} />Cho phép Stitch</label></div>
        <div className="form-actions"><button className="button primary" disabled={busy}><Save size={17} />{busy ? 'Đang lưu…' : 'Lưu thay đổi'}</button></div>
      </section></form></div>
      <aside className="detail-aside"><section className="panel form-panel"><div className="section-heading"><span className="section-icon"><CalendarClock size={21} /></span><div><h2>Khung giờ đăng</h2><p>Theo múi giờ của tài khoản.</p></div></div>
        <div className="timezone-note">{form.timezone}</div><div className="slot-list">{slots.map((slot, index) => <div className="slot-card" key={index}>
          <div className="slot-top"><label className="sr-only" htmlFor={`slot-${index}`}>Giờ đăng {index + 1}</label><input id={`slot-${index}`} type="time" value={slot.local_time} required onChange={(e) => setSlots(slots.map((s, i) => i === index ? { ...s, local_time: e.target.value } : s))} />
            <button className="icon-button danger-text" aria-label={`Xóa giờ đăng ${index + 1}`} onClick={() => setSlots(slots.filter((_, i) => i !== index))}><Trash2 size={16} /></button></div>
          <div className="day-picker">{['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map((day, dayIndex) => <button key={day} className={slot.days_mask & (1 << dayIndex) ? 'chosen' : ''}
            aria-pressed={!!(slot.days_mask & (1 << dayIndex))} aria-label={`${day}, giờ đăng ${index + 1}`}
            onClick={() => setSlots(slots.map((s, i) => i === index ? { ...s, days_mask: s.days_mask ^ (1 << dayIndex) } : s))}>{day}</button>)}</div>
          <label className="checkbox-line"><input type="checkbox" checked={slot.enabled} onChange={(e) => setSlots(slots.map((s, i) => i === index ? { ...s, enabled: e.target.checked } : s))} />Bật khung giờ này</label>
        </div>)}</div>
        {slots.length === 0 && <p className="muted">Chưa có khung giờ đăng.</p>}
        <button className="button dashed full" disabled={slots.length >= 24} onClick={() => setSlots([...slots, { local_time: '12:00', days_mask: 127, enabled: true }])}><Plus size={16} />Thêm khung giờ</button>
        <Feedback error={slotError} success={slotNotice} /><button className="button secondary full" disabled={busy} onClick={() => void saveSlots()}>Lưu lịch đăng</button>
      </section><section className="connection-note"><ShieldCheck size={21} /><h3>Chuẩn bị theo nhịp của bạn</h3><p>Bạn có thể lưu thông tin và lịch đăng trước khi kết nối TikTok.</p></section>
      <button className="button danger-outline full" onClick={() => setDeleting(true)}><Trash2 size={16} />Xóa tài khoản</button></aside>
    </div>
    {deleting && <Modal title="Xóa tài khoản này?" description={`Thông tin và lịch đăng của ${form.display_name} sẽ bị xóa.`} onClose={() => setDeleting(false)}>
      <p className="muted">Thao tác này không xóa tài khoản trên TikTok.</p><div className="modal-actions"><button className="button secondary" onClick={() => setDeleting(false)}>Giữ lại</button><button className="button danger" disabled={busy} onClick={() => void remove()}>Xác nhận xóa</button></div></Modal>}
  </>;
}
function UsersIcon() { return <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21v-2a8 8 0 0 1 16 0v2" /></svg>; }

