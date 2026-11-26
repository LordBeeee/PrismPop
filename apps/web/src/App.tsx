import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { Me } from '@prismpop/shared';
import { Activity, ChevronRight, CircleHelp, Film, ListVideo, LockKeyhole, LogOut, Mail, Settings2, ShieldCheck, Users } from 'lucide-react';
import { api, json, message, RequestError } from './api';
import { Auth } from './Auth';
import { Accounts } from './Accounts';
import { Pipeline } from './Pipeline';
import { AccountPage } from './AccountPage';
import { Settings } from './Settings';
import { Brand, Feedback, Field, Modal, Spinner } from './components';
import { StudioContext } from './studio';

export default function App() {
  const [me, setMe] = useState<Me | null>(null), [setup, setSetup] = useState(false);
  const [loading, setLoading] = useState(true), [bootError, setBootError] = useState('');
  const [path, setPath] = useState(window.location.pathname), [globalError, setGlobalError] = useState('');
  const [challenge, setChallenge] = useState(false);
  const after = useRef<(() => void | Promise<void>) | undefined>(undefined);
  const lastFocus = useRef(0);
  const navigate = useCallback((next: string) => {
    window.history.pushState({}, '', next); setPath(next); setGlobalError('');
  }, []);
  useEffect(() => { const pop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', pop); return () => window.removeEventListener('popstate', pop); }, []);
  const refresh = useCallback(async () => {
    try { setMe(await api<Me>('/api/me')); }
    catch (error) { if (error instanceof RequestError && error.code === 'UNAUTHENTICATED') setMe(null); else throw error; }
  }, []);
  const boot = useCallback(async () => {
    setBootError(''); setLoading(true);
    try {
      const status = await api<{ setup_required: boolean }>('/auth/status');
      setSetup(status.setup_required);
      if (!status.setup_required) await refresh();
    } catch (error) { setBootError(message(error)); } finally { setLoading(false); }
  }, [refresh]);
  useEffect(() => { void boot(); }, [boot]);
  useEffect(() => {
    const focus = () => {
      if (me && Date.now() - lastFocus.current >= 15000) {
        lastFocus.current = Date.now(); void refresh().catch((error) => setGlobalError(message(error)));
      }
    };
    window.addEventListener('focus', focus); return () => window.removeEventListener('focus', focus);
  }, [me, refresh]);
  function unlock(callback?: () => void | Promise<void>) { after.current = callback; setChallenge(true); }
  function guard(error: unknown, retry?: () => void | Promise<void>) {
    if (error instanceof RequestError && error.code === 'UNAUTHENTICATED') { setMe(null); return true; }
    if (error instanceof RequestError && error.code === 'STEPUP_REQUIRED') { unlock(retry); return true; }
    return false;
  }
  async function logout() {
    try { await api('/auth/logout', json('POST', {})); setMe(null); navigate('/login'); }
    catch (e) { if (!guard(e)) setGlobalError(message(e)); }
  }
  if (loading) return <div className="boot-screen"><Brand /><Spinner text="Đang mở không gian của bạn…" /></div>;
  if (bootError) return <div className="boot-screen"><Brand /><Feedback error={bootError} /><button className="button primary" onClick={() => void boot()}>Thử lại</button></div>;
  if (!me) return <Auth setup={setup} onSetup={() => { setSetup(false); navigate('/accounts'); }}
    onLogin={async () => { await refresh(); navigate('/accounts'); }} />;
  const detailId = path.startsWith('/accounts/') ? decodeURIComponent(path.split('/')[2]) : null;
  const section = path.startsWith('/queue') ? 'queue' : path.startsWith('/videos') ? 'videos' : path.startsWith('/settings') ? 'settings' : path.startsWith('/activity') ? 'activity' : 'accounts';
  return <StudioContext.Provider value={{ me, navigate, unlock, guard, refresh }}><div className="app-shell">
    <aside className="sidebar"><Brand /><div className="workspace-label"><span className="workspace-avatar">P</span><div><strong>Không gian của tôi</strong><span>Không gian riêng</span></div></div>
      <span className="nav-label">KHÔNG GIAN LÀM VIỆC</span><nav aria-label="Điều hướng chính">
        {([{ id: 'accounts', label: 'Tài khoản', icon: Users, to: '/accounts' },
          { id: 'queue', label: 'Hàng đợi', icon: ListVideo, to: '/queue' },
          { id: 'videos', label: 'Video', icon: Film, to: '/videos' },
          { id: 'activity', label: 'Hoạt động', icon: Activity, to: '/activity' },
          { id: 'settings', label: 'Cài đặt', icon: Settings2, to: '/settings' }] as const).map((item) =>
          <a key={item.id} href={item.to} className={section === item.id ? 'nav-item active' : 'nav-item'}
            onClick={(event) => { event.preventDefault(); navigate(item.to); }}><item.icon size={19} />{item.label}</a>)}
      </nav><div className="sidebar-bottom"><div className="secure-note"><ShieldCheck size={19} /><div><strong>Chỉ bạn có quyền truy cập</strong><span>Phiên đăng nhập được bảo vệ.</span></div></div>
      <button className="nav-item logout" onClick={() => void logout()}><LogOut size={18} />Đăng xuất</button></div></aside>
    <div className="main-shell"><header className="topbar"><div className="breadcrumb">Studio<ChevronRight size={14} /><span>{section === 'queue' ? 'Hàng đợi' : section === 'videos' ? 'Video' : section === 'settings' ? 'Cài đặt' : section === 'activity' ? 'Hoạt động' : 'Tài khoản'}</span></div>
      <div className="owner-label"><span className="owner-dot">O</span><span>{me.owner.email}</span><span className="owner-badge">Chủ sở hữu</span><button className="icon-button mobile-logout" aria-label="Đăng xuất" onClick={() => void logout()}><LogOut size={17} /></button></div></header>
      <main className="main-content"><Feedback error={globalError} />
        {detailId ? <AccountPage key={detailId} id={detailId} /> : section === 'queue' || section === 'videos' ? <Pipeline key={section} videos={section === 'videos'} /> : section === 'accounts' ? <Accounts /> : <Settings activity={section === 'activity'} />}
        <footer className="page-footer"><span><span className="footer-mark" />PrismPop Studio</span><span><CircleHelp size={14} />Múi giờ mặc định: {me.timezone}</span></footer>
      </main>
    </div>
    {challenge && <Stepup emailAvailable={me.email_stepup_available} onClose={() => { setChallenge(false); after.current = undefined; }} onSuccess={async () => {
      await refresh(); setChallenge(false); const callback = after.current; after.current = undefined; await callback?.();
    }} />}
  </div></StudioContext.Provider>;
}

function Stepup({ emailAvailable, onClose, onSuccess }: {
  emailAvailable: boolean; onClose: () => void; onSuccess: () => Promise<void>;
}) {
  const [method, setMethod] = useState<'totp' | 'email'>('totp'), [code, setCode] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { await api('/auth/stepup', json('POST', { method, code })); setCode(''); await onSuccess(); }
    catch (e) { setError(message(e)); } finally { setBusy(false); }
  }
  return <Modal title="Xác thực bổ sung" description="Mở các thao tác nhạy cảm trong 10 phút." onClose={onClose}>
    <form onSubmit={submit}><div className="challenge-icon"><LockKeyhole size={27} /></div>
      <div className="segmented"><button type="button" className={method === 'totp' ? 'selected' : ''} onClick={() => { setMethod('totp'); setCode(''); }}>Ứng dụng TOTP</button>
        <button type="button" disabled={!emailAvailable} className={method === 'email' ? 'selected' : ''} onClick={() => { setMethod('email'); setCode(''); }}>Mã email</button></div>
      {method === 'email' && <button type="button" className="button secondary full" disabled={busy} onClick={async () => {
        setBusy(true); setError(''); try { await api('/auth/email-code', json('POST', {})); setNotice('Đã gửi mã đến email chủ sở hữu. Mã có hiệu lực 10 phút.'); }
        catch (e) { setError(message(e)); } finally { setBusy(false); }
      }}><Mail size={17} />Gửi mã email</button>}
      <Field label="Mã xác thực 6 chữ số" hint={method === 'totp' ? 'Dùng mã mới, chưa sử dụng để đăng nhập hoặc xác thực trước đó.' : 'Mỗi mã chỉ dùng được một lần.'}>
        <input className="otp-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" autoFocus
          value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required placeholder="000000" /></Field>
      <Feedback error={error} success={notice} /><div className="modal-actions"><button type="button" className="button secondary" onClick={onClose}>Hủy</button>
        <button className="button primary" disabled={busy}>{busy ? 'Đang xác thực…' : 'Xác nhận'}</button></div>
    </form></Modal>;
}


