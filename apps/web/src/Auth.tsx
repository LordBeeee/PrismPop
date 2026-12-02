import { useEffect, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Eye, EyeOff, KeyRound, ShieldCheck } from 'lucide-react';
import { api, json, message } from './api';
import { Brand, Feedback, Field } from './components';

export function Auth({ setup, onLogin, onSetup }: {
  setup: boolean; onLogin: () => Promise<void>; onSetup: () => void;
}) {
  const [key, setKey] = useState(''), [code, setCode] = useState(''), [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [show, setShow] = useState(false);
  const [created, setCreated] = useState<{ access_key: string; otpauth_uri: string } | null>(null);
  const [qr, setQr] = useState(''), [saved, setSaved] = useState(false), [copied, setCopied] = useState(false);
  useEffect(() => {
    if (created) QRCode.toDataURL(created.otpauth_uri, { width: 200, margin: 2,
      color: { dark: '#11242a', light: '#ffffff' } }).then(setQr).catch(() => setError('Chưa tạo được QR. Hãy dùng khóa nhập thủ công.'));
  }, [created]);
  async function submit(event: FormEvent) {
    event.preventDefault(); setError(''); setBusy(true);
    try {
      if (setup) {
        const result = await api<{ access_key: string; otpauth_uri: string }>('/auth/setup', {
          ...json('POST', { email }), headers: { 'X-Setup-Token': key },
        });
        setKey(''); setCreated(result);
      } else {
        await api('/auth/login', json('POST', { access_key: key, code }));
        setKey(''); setCode(''); await onLogin();
      }
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }
  return <main className="auth-page"><section className="auth-story"><Brand />
    <div className="story-content"><span className="eyebrow">MỘT KHÔNG GIAN. MỌI Ý TƯỞNG.</span>
      <h1>Bắt đầu nhỏ.<br /><span>Sáng tạo không ngừng.</span></h1>
      <p>Nơi những vòng lặp đầy màu sắc gặp một quy trình gọn gàng.</p>
      <div className="orbital-art" aria-hidden="true"><div className="orbit-ring" />
        {Array.from({ length: 24 }, (_, i) => <i key={i} className={`orb orb-${i}`} />)}
        <span className="orbit-caption">ONE BECOMES MANY</span></div>
    </div><div className="story-footer"><ShieldCheck size={17} />Không gian riêng. Bạn nắm quyền kiểm soát.</div>
  </section><section className="auth-panel"><div className="auth-form">
    <span className="section-icon"><KeyRound size={23} /></span>
    {created ? <>
      <span className="eyebrow">CHỈ HIỂN THỊ MỘT LẦN</span><h2>Lưu khóa của bạn</h2>
      <p className="muted">Lưu khóa truy cập vào trình quản lý mật khẩu, rồi thêm PrismPop vào ứng dụng xác thực.</p>
      <div className="one-time-key"><code>{created.access_key}</code><button className="icon-button" aria-label="Sao chép khóa"
        onClick={async () => { try { await navigator.clipboard.writeText(created.access_key); setCopied(true); }
          catch { setError('Hãy chọn và sao chép khóa thủ công.'); } }}>{copied ? <Check size={18} /> : <Copy size={18} />}</button></div>
      <div className="qr-block">{qr && <img src={qr} alt="Mã QR thiết lập TOTP PrismPop" width={200} height={200} />}
        <p>Quét bằng Google Authenticator, 1Password hoặc ứng dụng TOTP của bạn.</p></div>
      <details><summary>Nhập khóa TOTP thủ công</summary><code className="manual-secret">{new URL(created.otpauth_uri).searchParams.get('secret')}</code></details>
      <label className="checkbox-line"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />Tôi đã lưu khóa và thêm TOTP.</label>
      <Feedback error={error} />
      <button className="button primary full" disabled={!saved} onClick={() => { setCreated(null); setQr(''); onSetup(); }}>Đến đăng nhập</button>
    </> : <>
      <span className="eyebrow">{setup ? 'CHÀO MỪNG ĐẾN VỚI PRISMPOP' : 'CHÀO MỪNG BẠN TRỞ LẠI'}</span>
      <h2>{setup ? 'Thiết lập không gian' : 'Đăng nhập Studio'}</h2>
      <p className="muted">{setup ? 'Một lần thiết lập để bắt đầu quản lý không gian sáng tạo của bạn.' : 'Dùng khóa truy cập và mã từ ứng dụng xác thực của bạn.'}</p>
      <form onSubmit={submit}>
        {setup && <Field label="Email chủ sở hữu"><input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></Field>}
        <Field label={setup ? 'Khóa thiết lập' : 'Khóa truy cập'} hint={setup ? 'Dùng SETUP_TOKEN trong file .env trên máy của bạn.' : undefined}>
          <div className="input-with-action"><input type={show ? 'text' : 'password'} autoComplete={setup ? 'off' : 'current-password'}
            value={key} onChange={(e) => setKey(e.target.value)} required maxLength={256} />
          <button className="icon-button" type="button" aria-label={show ? 'Ẩn khóa' : 'Hiện khóa'} onClick={() => setShow(!show)}>{show ? <EyeOff size={18} /> : <Eye size={18} />}</button></div>
        </Field>
        {!setup && <Field label="Mã xác thực TOTP"><input className="otp-input" inputMode="numeric" autoComplete="one-time-code"
          pattern="[0-9]{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="000000" required /></Field>}
        <Feedback error={error} />
        <button className="button primary full" disabled={busy}>{busy ? 'Đang xử lý…' : setup ? 'Tạo không gian' : 'Đăng nhập'}</button>
      </form><p className="auth-note"><ShieldCheck size={16} />Được bảo vệ bằng khóa truy cập và TOTP.</p>
    </>}
  </div><nav className="auth-copyright auth-public-links" aria-label="Thông tin sản phẩm">
    <a href="/product">Giới thiệu</a><a href="/privacy">Quyền riêng tư</a><a href="/terms">Điều khoản</a>
  </nav></section></main>;
}
