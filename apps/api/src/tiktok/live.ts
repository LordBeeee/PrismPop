import { z } from 'zod';
import type { Bindings } from '../types';
import type { TikTokClient } from '../pipeline/tiktok';
import { decrypt, encrypt } from '../lib/crypto';
import { one, stmt } from '../pipeline/store';
import { creatorResponse, jsonRequest, requireConfig, safeCode, scopes, TikTokError, tokenResponse, type PostSettings, type Tokens } from './protocol';

const base = 'https://open.tiktokapis.com';
const envelope = <T extends z.ZodType>(data: T) => z.object({ data, error: z.object({ code: z.literal('ok') }) });
const userSchema = z.object({ open_id: z.string().min(1), display_name: z.string(), username: z.string().optional(), follower_count: z.number().int().optional(), following_count: z.number().int().optional(), likes_count: z.number().int().optional(), video_count: z.number().int().optional() });
const statusSchema = z.object({ status: z.enum(['PROCESSING_UPLOAD', 'PROCESSING_DOWNLOAD', 'SEND_TO_USER_INBOX', 'PUBLISH_COMPLETE', 'FAILED']), fail_reason: z.string().optional(), uploaded_bytes: z.number().int().nonnegative().optional(), publicaly_available_post_id: z.array(z.union([z.string().regex(/^\d+$/), z.number().int().safe().transform(String)])).optional() });
export function validateUploadUrl(raw: string) {
  let url: URL;
  try { url = new URL(raw); } catch { throw new TikTokError('INVALID_UPLOAD_URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || (url.port && url.port !== '443') ||
    !(url.hostname === 'open-upload.tiktokapis.com' || /^upload(?:\.[a-z0-9-]+)*\.tiktokapis\.com$/.test(url.hostname))) throw new TikTokError('INVALID_UPLOAD_URL');
  return url.href;
}
type Account = { id: string; connection_mode: string; connection_version: number; status: string; tiktok_open_id: string; access_token_enc: string | null; access_iv: string | null; refresh_token_enc: string | null; refresh_iv: string | null; refresh_expires_at: number | null; scopes: string | null };
export class LiveTikTokClient implements TikTokClient {
  constructor(private env: Bindings, private now: number, private http: typeof fetch = fetch) { requireConfig(env); }
  buildAuthUrl(state: string) {
    const url = new URL('https://www.tiktok.com/v2/auth/authorize/');
    url.search = new URLSearchParams({ client_key: this.env.TIKTOK_CLIENT_KEY!, response_type: 'code', scope: scopes(this.env).join(','), redirect_uri: this.env.TIKTOK_REDIRECT_URI!, state }).toString();
    return url.href;
  }
  private tokenRequest(values: Record<string, string>) {
    return jsonRequest(this.http, `${base}/v2/oauth/token/`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_key: this.env.TIKTOK_CLIENT_KEY!, client_secret: this.env.TIKTOK_CLIENT_SECRET!, ...values }) }, tokenResponse);
  }
  exchangeCode(code: string) { return this.tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: this.env.TIKTOK_REDIRECT_URI! }); }
  async revokeToken(access: string) {
    let response: Response;
    try { response = await this.http(`${base}/v2/oauth/revoke/`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_key: this.env.TIKTOK_CLIENT_KEY!, client_secret: this.env.TIKTOK_CLIENT_SECRET!, token: access }) }); }
    catch { throw new TikTokError('network_error'); }
    await response.body?.cancel();
    if (!response.ok && response.status !== 401) throw new TikTokError(response.status >= 500 ? '5xx' : 'TIKTOK_REJECTED');
  }
  private async account(id: string): Promise<Account> {
    const a = await one<Account>(this.env, 'SELECT * FROM accounts WHERE id=?', id);
    if (!a || a.connection_mode !== this.env.TIKTOK_MODE || !a.access_token_enc || !a.access_iv) throw new TikTokError('access_token_invalid');
    return a;
  }
  private async access(id: string) {
    const a = await this.account(id);
    return decrypt(a.access_token_enc!, a.access_iv!, this.env.ENCRYPTION_KEY, `account:${id}:access`);
  }
  async getUserInfoWithToken(access: string) {
    const result = await jsonRequest(this.http, `${base}/v2/user/info/?fields=open_id,display_name`, { method: 'GET', headers: { Authorization: `Bearer ${access}` } }, envelope(z.object({ user: userSchema })));
    return result.data.user;
  }
  async getUserInfo(id: string) {
    const a = await this.account(id), granted = new Set((a.scopes || '').split(','));
    const fields = ['open_id', 'display_name', ...(granted.has('user.info.profile') ? ['username'] : []), ...(granted.has('user.info.stats') ? ['follower_count', 'following_count', 'likes_count', 'video_count'] : [])];
    return (await jsonRequest(this.http, `${base}/v2/user/info/?fields=${fields.join(',')}`, { method: 'GET', headers: { Authorization: `Bearer ${await this.access(id)}` } }, envelope(z.object({ user: userSchema })))).data.user;
  }
  async listVideos(id: string, cursor?: number) {
    const video = z.object({ id: z.string(), title: z.string(), create_time: z.number().int(), duration: z.number(), share_url: z.string().url(), view_count: z.number().int(), like_count: z.number().int(), comment_count: z.number().int(), share_count: z.number().int() });
    return (await this.api(id, '/v2/video/list/?fields=id,title,create_time,duration,share_url,view_count,like_count,comment_count,share_count', { max_count: 20, cursor }, z.object({ videos: z.array(video).max(20), cursor: z.number().int(), has_more: z.boolean() }))).data;
  }
  async refreshToken(id: string) {
    const lock = crypto.randomUUID();
    const a = await stmt(this.env, `UPDATE accounts SET refresh_lock=?,refresh_until=? WHERE id=? AND connection_mode=? AND status='connected' AND COALESCE(refresh_until,0)<=? RETURNING *`, lock, this.now + 60, id, this.env.TIKTOK_MODE, this.now).first<Account>();
    if (!a) throw new TikTokError('TOKEN_REFRESH_BUSY', 60);
    try {
      if (!a.refresh_token_enc || !a.refresh_iv || (a.refresh_expires_at || 0) <= this.now) throw new TikTokError('refresh_failed');
      const refresh = await decrypt(a.refresh_token_enc, a.refresh_iv, this.env.ENCRYPTION_KEY, `account:${id}:refresh`);
      const result = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refresh });
      if (result.open_id !== a.tiktok_open_id) throw new TikTokError('refresh_failed');
      const encrypted = await encryptTokens(this.env, id, result);
      const saved = await stmt(this.env, `UPDATE accounts SET access_token_enc=?,access_iv=?,refresh_token_enc=?,refresh_iv=?,access_expires_at=?,refresh_expires_at=?,scopes=?,updated_at=? WHERE id=? AND connection_version=? AND refresh_lock=?`, encrypted.access.enc, encrypted.access.iv, encrypted.refresh.enc, encrypted.refresh.iv, this.now + result.expires_in, this.now + result.refresh_expires_in, result.scope, this.now, id, a.connection_version, lock).run();
      if (!saved.meta.changes) throw new TikTokError('CONNECTION_CHANGED');
    } catch (e) {
      if (e instanceof TikTokError && ['invalid_grant', 'access_token_invalid', 'refresh_failed'].includes(e.code)) {
        await stmt(this.env, "UPDATE accounts SET status='needs_reconnect',updated_at=? WHERE id=? AND connection_version=? AND refresh_lock=?", this.now, id, a.connection_version, lock).run();
        throw new TikTokError('refresh_failed');
      }
      throw e;
    } finally { await stmt(this.env, 'UPDATE accounts SET refresh_lock=NULL,refresh_until=NULL WHERE id=? AND refresh_lock=?', id, lock).run(); }
  }
  private async api<T extends z.ZodType>(id: string, path: string, payload: unknown, data: T) {
    return jsonRequest(this.http, base + path, { method: 'POST', headers: { Authorization: `Bearer ${await this.access(id)}`, 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify(payload) }, envelope(data));
  }
  async getCreatorInfo(id: string) {
    const { data } = await this.api(id, '/v2/post/publish/creator_info/query/', {}, creatorResponse);
    return { privacy: data.privacy_level_options, maxDuration: data.max_video_post_duration_sec, commentDisabled: data.comment_disabled, duetDisabled: data.duet_disabled, stitchDisabled: data.stitch_disabled, username: data.creator_username, nickname: data.creator_nickname };
  }
  async initDirectPost(id: string, post: string, settings: PostSettings) {
    const a = await this.account(id);
    const previous = await one<{ publish_id: string | null; init_state: string; provider_open_id: string | null }>(this.env, 'SELECT publish_id,init_state,provider_open_id FROM posts WHERE id=? AND account_id=?', post, id);
    if (previous?.publish_id && previous.provider_open_id === a.tiktok_open_id) return previous.publish_id;
    const v = await one<{ size_bytes: number }>(this.env, 'SELECT v.size_bytes FROM videos v JOIN posts p ON p.video_id=v.id WHERE p.id=?', post);
    if (!v || v.size_bytes > 60 * 1024 * 1024) throw new TikTokError('file_format_check_failed');
    const claimed = await stmt(this.env, `UPDATE posts SET init_state='requesting',provider_open_id=?,provider_mode=? WHERE id=? AND init_state='none' AND publish_id IS NULL AND status IN('queued','publishing')`, a.tiktok_open_id, a.connection_mode, post).run();
    if (!claimed.meta.changes) throw new TikTokError('INIT_OUTCOME_UNKNOWN');
    try {
      const { data } = await this.api(id, '/v2/post/publish/video/init/', {
        post_info: { title: settings.caption, privacy_level: settings.privacy, disable_comment: settings.disable_comment, disable_duet: settings.disable_duet, disable_stitch: settings.disable_stitch, video_cover_timestamp_ms: 1000, brand_content_toggle: false, brand_organic_toggle: false },
        source_info: { source: 'FILE_UPLOAD', video_size: v.size_bytes, chunk_size: v.size_bytes, total_chunk_count: 1 },
      }, z.object({ publish_id: z.string().min(1).max(256), upload_url: z.string().url().max(4096) }));
      const url = validateUploadUrl(data.upload_url), secret = await encrypt(url, this.env.ENCRYPTION_KEY, `post:${post}:upload`);
      await this.env.DB.batch([
        stmt(this.env, `INSERT INTO tiktok_uploads(publish_id,post_id,url_enc,url_iv,size_bytes,expires_at) SELECT ?,?,?,?,?,? FROM posts WHERE id=? AND init_state='requesting' AND EXISTS(SELECT 1 FROM accounts WHERE id=? AND connection_version=?)`, data.publish_id, post, secret.enc, secret.iv, v.size_bytes, this.now + 3600, post, id, a.connection_version),
        stmt(this.env, "UPDATE posts SET publish_id=?,init_state='initialized' WHERE id=? AND EXISTS(SELECT 1 FROM tiktok_uploads WHERE publish_id=?)", data.publish_id, post, data.publish_id),
      ]);
      if (!await one(this.env, 'SELECT publish_id FROM tiktok_uploads WHERE publish_id=?', data.publish_id)) throw new TikTokError('CONNECTION_CHANGED');
      return data.publish_id;
    } catch (e) {
      const knownRejection = e instanceof TikTokError && !['network_error', '5xx', 'INVALID_TIKTOK_RESPONSE', 'INVALID_UPLOAD_URL', 'CONNECTION_CHANGED'].includes(e.code);
      await stmt(this.env, "UPDATE posts SET init_state=? WHERE id=? AND publish_id IS NULL", knownRejection ? 'none' : 'unknown', post).run();
      if (!knownRejection) throw new TikTokError('INIT_OUTCOME_UNKNOWN');
      throw e;
    }
  }
  async uploadVideo(id: string, publishId: string, body: ReadableStream<Uint8Array>, size: number) {
    const a = await this.account(id);
    const session = await one<{ url_enc: string; url_iv: string; size_bytes: number; expires_at: number; post_id: string }>(this.env, 'SELECT u.* FROM tiktok_uploads u JOIN posts p ON p.id=u.post_id WHERE u.publish_id=? AND p.account_id=? AND p.provider_open_id=?', publishId, id, a.tiktok_open_id);
    if (!session || session.size_bytes !== size) throw new TikTokError('UPLOAD_SESSION_MISSING');
    if (session.expires_at <= this.now) throw new TikTokError('UPLOAD_URL_EXPIRED');
    const url = validateUploadUrl(await decrypt(session.url_enc, session.url_iv, this.env.ENCRYPTION_KEY, `post:${session.post_id}:upload`));
    let response: Response;
    try { response = await this.http(url, { method: 'PUT', headers: { 'Content-Type': 'video/mp4', 'Content-Length': `${size}`, 'Content-Range': `bytes 0-${size - 1}/${size}` }, body, redirect: 'error', signal: AbortSignal.timeout(90000) }); }
    catch { throw new TikTokError('network_error'); }
    await response.body?.cancel();
    if (response.status >= 500) throw new TikTokError('5xx');
    if (response.status === 429) throw new TikTokError('rate_limit_exceeded', 60);
    if (response.status === 403) throw new TikTokError('UPLOAD_URL_EXPIRED');
    if (response.status === 416) throw new TikTokError('UPLOAD_PROGRESS_UNKNOWN');
    if (response.status !== 201) throw new TikTokError('UPLOAD_REJECTED');
    await stmt(this.env, 'UPDATE tiktok_uploads SET uploaded_bytes=? WHERE publish_id=?', size, publishId).run();
  }
  async fetchPostStatus(id: string, publishId: string): Promise<'upload_pending' | 'processing' | 'published'> {
    const a = await this.account(id);
    const p = await one<{ provider_open_id: string; provider_mode: string }>(this.env, 'SELECT provider_open_id,provider_mode FROM posts WHERE publish_id=? AND account_id=?', publishId, id);
    if (!p || p.provider_open_id !== a.tiktok_open_id || p.provider_mode !== a.connection_mode) throw new TikTokError('CONNECTION_CHANGED');
    const { data } = await this.api(id, '/v2/post/publish/status/fetch/', { publish_id: publishId }, statusSchema);
    if (data.status === 'FAILED') throw new TikTokError(safeCode(data.fail_reason));
    if (data.status === 'PUBLISH_COMPLETE') {
      await stmt(this.env, 'UPDATE posts SET tiktok_post_id=COALESCE(?,tiktok_post_id) WHERE publish_id=?', data.publicaly_available_post_id?.[0] || null, publishId).run();
      return 'published';
    }
    if (data.status === 'PROCESSING_UPLOAD') {
      const session = await one<{ size_bytes: number; uploaded_bytes: number }>(this.env, 'SELECT size_bytes,uploaded_bytes FROM tiktok_uploads WHERE publish_id=?', publishId);
      if (!session) throw new TikTokError('UPLOAD_SESSION_MISSING');
      if ((data.uploaded_bytes || 0) >= session.size_bytes || session.uploaded_bytes >= session.size_bytes) return 'processing';
      if ((data.uploaded_bytes || 0) > 0) throw new TikTokError('UPLOAD_PARTIAL_REQUIRES_REVIEW');
      return 'upload_pending';
    }
    return 'processing';
  }
}
export async function encryptTokens(env: Bindings, id: string, result: Tokens) {
  return { access: await encrypt(result.access_token, env.ENCRYPTION_KEY, `account:${id}:access`), refresh: await encrypt(result.refresh_token, env.ENCRYPTION_KEY, `account:${id}:refresh`) };
}
