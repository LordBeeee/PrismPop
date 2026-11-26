import { useEffect, useId, useRef, type ReactNode } from 'react';
import { AlertCircle, Check, LoaderCircle, X } from 'lucide-react';

export function Brand({ compact = false }: { compact?: boolean }) {
  return <div className="brand"><span className="brand-mark"><i /><i /><i /></span>
    {!compact && <span>PrismPop<span className="brand-studio">STUDIO</span></span>}</div>;
}
export function Spinner({ text = 'Đang tải…' }: { text?: string }) {
  return <div className="loading"><LoaderCircle className="spin" size={22} /><span>{text}</span></div>;
}
export function Feedback({ error, success }: { error?: string; success?: string }) {
  if (error) return <div className="feedback error" role="alert"><AlertCircle size={18} /><span>{error}</span></div>;
  if (success) return <div className="feedback success" role="status"><Check size={18} /><span>{success}</span></div>;
  return null;
}
export function Modal({ title, description, children, onClose }: {
  title: string; description?: string; children: ReactNode; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => { dialog.current?.showModal(); return () => dialog.current?.close(); }, []);
  return <dialog ref={dialog} aria-labelledby={titleId} className="modal" onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <div className="modal-head"><div><h2 id={titleId}>{title}</h2>{description && <p>{description}</p>}</div>
      <button className="icon-button" aria-label="Đóng" onClick={onClose}><X size={21} /></button></div>
    {children}
  </dialog>;
}
const statuses: Record<string, { label: string; style: string }> = {
  pending: { label: 'Chờ render', style: 'neutral' }, claimed: { label: 'Đang render', style: 'warning' }, uploading: { label: 'Đang tải', style: 'warning' },
  done: { label: 'Đã render', style: 'positive' }, ready: { label: 'Sẵn sàng', style: 'positive' }, scheduled: { label: 'Đã lên lịch', style: 'positive' },
  awaiting_approval: { label: 'Chờ duyệt', style: 'warning' }, approval_queued: { label: 'Đang phân lịch', style: 'warning' },
  queued: { label: 'Trong hàng đợi', style: 'warning' }, publishing: { label: 'Đang đăng', style: 'warning' }, published: { label: 'Đã đăng giả lập', style: 'positive' },
  posted: { label: 'Đã đăng', style: 'positive' }, archived: { label: 'Đã dọn file', style: 'neutral' },
  failed: { label: 'Thất bại', style: 'negative' }, missed: { label: 'Lỡ lịch', style: 'warning' }, cancelled: { label: 'Đã hủy', style: 'neutral' },
  disconnected: { label: 'Chưa kết nối', style: 'neutral' },
  connected: { label: 'Đã kết nối', style: 'positive' },
  needs_reconnect: { label: 'Cần kết nối lại', style: 'warning' },
  paused: { label: 'Tạm dừng', style: 'warning' }, banned: { label: 'Bị hạn chế', style: 'negative' },
};
export function Status({ value }: { value: string }) {
  const status = statuses[value] || statuses.disconnected;
  return <span className={`status ${status.style}`}>{status.label}</span>;
}
export function Avatar({ name, index = 0 }: { name: string; index?: number }) {
  return <span className={`avatar tone-${index % 4}`}>{name.trim().slice(0, 2).toUpperCase()}</span>;
}
export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}
export const zones = ['Asia/Ho_Chi_Minh', 'Asia/Bangkok', 'Asia/Tokyo', 'Asia/Singapore',
  'Europe/London', 'Europe/Paris', 'America/New_York', 'America/Los_Angeles', 'UTC'];
export function ZoneOptions() {
  return <datalist id="timezones">{zones.map((zone) => <option key={zone} value={zone} />)}</datalist>;
}
