import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { AppEnv, Dependencies } from '../types';
import { requireStepup } from '../lib/session';
import { ApiFailure, audit } from '../lib/http';
import { decrypt, encrypt, sha256, token } from '../lib/crypto';
import { enqueue, one, stmt } from '../pipeline/store';
import { client } from '../pipeline/tiktok';
import { encryptTokens, LiveTikTokClient } from '../tiktok/live';
import { integrationConfig, scopes, TikTokError } from '../tiktok/protocol';

const flowCookie = '__Host-tiktok-oauth';
export function tiktokRoutes(deps: Dependencies = {}) {
  const app = new Hono<AppEnv>();
  app.post('/api/accounts/:id/tiktok/connect', requireStepup, async (c) => {
    const config = integrationConfig(c.env);
    if (!config.configured || config.mode === 'mock') throw new ApiFailure('TIKTOK_NOT_CONFIGURED', 'Cấu hình Client Key, Client Secret và HTTPS callback từ P0 trước khi kết nối.', 409);
    const id = c.req.param('id'), now = c.get('now');
    const account = await one<{ connection_version: number; connection_mode: string }>(c.env, 'SELECT connection_version,connection_mode FROM accounts WHERE id=?', id);
    if (!account) throw new ApiFailure('NOT_FOUND', 'Không tìm thấy tài khoản.', 404);
    if (account.connection_mode !== 'none' && account.connection_mode !== config.mode) throw new ApiFailure('MODE_MISMATCH', 'Ngắt kết nối hiện tại trước khi đổi chế độ.', 409);
    const state = token(), flow = token();
    await c.env.DB.batch([
      stmt(c.env, 'DELETE FROM oauth_states WHERE account_id=? OR session_id=? OR expires_at<=?', id, c.get('session').id, now),
      stmt(c.env, 'INSERT INTO oauth_states VALUES(?,?,?,?,?,?)', await sha256(state), id, c.get('session').id, await sha256(flow), account.connection_version, now + 600),
    ]);
    setCookie(c, flowCookie, flow, { secure: true, httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 600 });
    const url = new LiveTikTokClient(c.env, now, deps.tiktokFetch).buildAuthUrl(state);
    await audit(c, 'tiktok_connect_started', id);
    return c.json({ url });
  });
  app.get('/oauth/tiktok/callback', async (c) => {
    const state = c.req.query('state') || '', flow = getCookie(c, flowCookie) || '', now = c.get('now');
    if (!/^[A-Za-z0-9_-]{43}$/.test(state) || !/^[A-Za-z0-9_-]{43}$/.test(flow)) throw new ApiFailure('INVALID_OAUTH_STATE', 'Phiên kết nối không hợp lệ. Bắt đầu lại trong Studio.', 400);
    const pending = await stmt(c.env, `DELETE FROM oauth_states WHERE state_hash=? AND flow_hash=? AND expires_at>? AND EXISTS
      (SELECT 1 FROM sessions s WHERE s.id=oauth_states.session_id AND s.expires_at>? AND s.last_seen_at>?) RETURNING account_id,connection_version`, await sha256(state), await sha256(flow), now, now, now - 43200).first<{ account_id: string; connection_version: number }>();
    deleteCookie(c, flowCookie, { secure: true, httpOnly: true, sameSite: 'Lax', path: '/' });
    if (!pending) throw new ApiFailure('INVALID_OAUTH_STATE', 'Phiên kết nối đã hết hạn hoặc đã dùng.', 400);
    const destination = `/accounts/${encodeURIComponent(pending.account_id)}`;
    const finish = (result: string) => c.redirect(`${destination}?tiktok=${result}`, 303);
    if (c.req.query('error')) return finish('denied');
    const code = c.req.query('code');
    if (!code || code.length > 4096) return finish('failed');
    try {
      const provider = new LiveTikTokClient(c.env, now, deps.tiktokFetch);
      const result = await provider.exchangeCode(code);
      const profile = await provider.getUserInfoWithToken(result.access_token);
      if (profile.open_id !== result.open_id) throw new TikTokError('IDENTITY_MISMATCH');
      const account = await one<{ tiktok_open_id: string | null; connection_version: number }>(c.env, 'SELECT tiktok_open_id,connection_version FROM accounts WHERE id=?', pending.account_id);
      if (!account || account.connection_version !== pending.connection_version) return finish('changed');
      if (account.tiktok_open_id && account.tiktok_open_id !== result.open_id) return finish('identity_mismatch');
      const duplicate = await one(c.env, "SELECT id FROM accounts WHERE id<>? AND tiktok_open_id=? AND connection_mode IN('live','sandbox')", pending.account_id, result.open_id);
      if (duplicate) return finish('already_connected');
      const granted = new Set(result.scope.split(','));
      const complete = scopes(c.env).every((scope) => granted.has(scope)) && granted.has('user.info.basic') && granted.has('video.publish');
      const secret = await encryptTokens(c.env, pending.account_id, result);
      const updated = await stmt(c.env, `UPDATE accounts SET access_token_enc=?,access_iv=?,refresh_token_enc=?,refresh_iv=?,access_expires_at=?,refresh_expires_at=?,scopes=?,tiktok_open_id=?,tiktok_nickname=?,status=?,connection_mode=?,connection_version=connection_version+1,refresh_lock=NULL,refresh_until=NULL,auto_post=0,consent_at=NULL,consent_text_version=NULL,approval_mode='manual_batch',privacy_preference='SELF_ONLY',updated_at=? WHERE id=? AND connection_version=?`, secret.access.enc, secret.access.iv, secret.refresh.enc, secret.refresh.iv, now + result.expires_in, now + result.refresh_expires_in, result.scope, result.open_id, profile.display_name, complete ? 'connected' : 'needs_reconnect', c.env.TIKTOK_MODE, now, pending.account_id, pending.connection_version).run();
      if (!updated.meta.changes) return finish('changed');
      await c.env.DB.batch([
        stmt(c.env, "UPDATE posts SET status='cancelled',version=version+1 WHERE account_id=? AND publish_id IS NULL AND status IN('scheduled','queued','awaiting_approval','approval_queued')", pending.account_id),
        stmt(c.env, "INSERT INTO audit_log(at,actor,action,target) VALUES(?,'owner','tiktok_connected',?)", now, pending.account_id),
      ]);
      return finish(complete ? 'connected' : 'missing_scopes');
    } catch { return finish('failed'); }
  });
  app.get('/api/accounts/:id/tiktok/health', async (c) => {
    const a = await one(c.env, 'SELECT status,connection_mode,access_expires_at,refresh_expires_at,scopes,tiktok_nickname FROM accounts WHERE id=?', c.req.param('id'));
    if (!a) throw new ApiFailure('NOT_FOUND', 'Không tìm thấy tài khoản.', 404);
    return c.json({ ...a, ...integrationConfig(c.env) });
  });
  app.get('/api/accounts/:id/tiktok/creator', requireStepup, async (c) => {
    const a = await one<{ connection_mode: string; status: string; access_expires_at: number }>(c.env, 'SELECT connection_mode,status,access_expires_at FROM accounts WHERE id=?', c.req.param('id'));
    if (!a || a.status !== 'connected' || a.connection_mode !== c.env.TIKTOK_MODE) throw new ApiFailure('NOT_CONNECTED', 'Kết nối lại tài khoản trước.', 409);
    const provider = client(c.env, c.get('now'), deps.tiktokFetch);
    if (a.access_expires_at < c.get('now') + 600) await provider.refreshToken(c.req.param('id'));
    return c.json(await provider.getCreatorInfo(c.req.param('id')));
  });
  app.post('/api/accounts/:id/tiktok/disconnect', requireStepup, async (c) => {
    const id = c.req.param('id'), now = c.get('now');
    const a = await one<{ connection_mode: string; access_token_enc: string | null; access_iv: string | null }>(c.env, 'SELECT connection_mode,access_token_enc,access_iv FROM accounts WHERE id=?', id);
    if (!a) throw new ApiFailure('NOT_FOUND', 'Không tìm thấy tài khoản.', 404);
    const revocation = crypto.randomUUID();
    const access = a.access_token_enc && a.access_iv && a.connection_mode !== 'mock' ? await decrypt(a.access_token_enc, a.access_iv, c.env.ENCRYPTION_KEY, `account:${id}:access`) : null;
    const secret = access ? await encrypt(access, c.env.ENCRYPTION_KEY, `revoke:${revocation}`) : null;
    await c.env.DB.batch([
      ...(secret ? [stmt(c.env, 'INSERT INTO token_revocations VALUES(?,?,?,?)', revocation, secret.enc, secret.iv, now), enqueue(c.env, { kind: 'revoke', id: revocation }, now, `revoke:${revocation}`)] : []),
      stmt(c.env, `UPDATE accounts SET status='disconnected',connection_mode='none',connection_version=connection_version+1,auto_post=0,consent_at=NULL,consent_text_version=NULL,tiktok_open_id=NULL,tiktok_nickname=NULL,access_token_enc=NULL,access_iv=NULL,refresh_token_enc=NULL,refresh_iv=NULL,access_expires_at=NULL,refresh_expires_at=NULL,scopes=NULL,refresh_lock=NULL,refresh_until=NULL,updated_at=? WHERE id=?`, now, id),
      stmt(c.env, 'DELETE FROM oauth_states WHERE account_id=?', id),
      stmt(c.env, "UPDATE posts SET status='cancelled',version=version+1 WHERE account_id=? AND status IN('scheduled','queued','publishing','awaiting_approval','approval_queued')", id),
      stmt(c.env, "INSERT INTO audit_log(at,actor,action,target) VALUES(?,'owner','tiktok_disconnected',?)", now, id),
    ]);
    return c.json({ ok: true, revocation_pending: !!access });
  });
  // Callback deliberately uses its short-lived Lax flow cookie: the Studio cookie is Strict.
  // /api/* is already guarded by the parent app; callback validates the bound session in D1.
  return app;
}
