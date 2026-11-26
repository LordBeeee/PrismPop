import { z } from 'zod';
import type { Bindings } from '../types';

export class TikTokError extends Error {
  constructor(public code: string, public retryAfter?: number) { super(code); }
}
export const tokenResponse = z.object({ access_token: z.string().min(1).max(8192), refresh_token: z.string().min(1).max(8192), open_id: z.string().min(1).max(256), scope: z.string().max(2048), token_type: z.string().transform((v) => v.toLowerCase()).pipe(z.literal('bearer')), expires_in: z.number().int().positive(), refresh_expires_in: z.number().int().positive() });
export type Tokens = z.infer<typeof tokenResponse>;
export const privacyValues = ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'] as const;
export const creatorResponse = z.object({ privacy_level_options: z.array(z.enum(privacyValues)).min(1).max(4), max_video_post_duration_sec: z.number().int().positive(), comment_disabled: z.boolean(), duet_disabled: z.boolean(), stitch_disabled: z.boolean(), creator_username: z.string().max(256), creator_nickname: z.string().max(256) });
export type CreatorInfo = { privacy: string[]; maxDuration: number; commentDisabled?: boolean; duetDisabled?: boolean; stitchDisabled?: boolean; username?: string; nickname?: string };
export type PostSettings = { caption: string; privacy: string; disable_comment: boolean; disable_duet: boolean; disable_stitch: boolean };
export function integrationConfig(env: Bindings) {
  const mode = env.TIKTOK_MODE || 'mock';
  const missing = ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'TIKTOK_REDIRECT_URI'].filter((key) => !env[key as keyof Bindings]);
  if (!['mock', 'live', 'sandbox'].includes(mode)) missing.push('TIKTOK_MODE');
  if (mode !== 'mock' && env.TIKTOK_REDIRECT_URI) {
    try {
      const uri = new URL(env.TIKTOK_REDIRECT_URI), base = new URL(env.PUBLIC_BASE_URL);
      if (uri.protocol !== 'https:' || uri.origin !== base.origin || uri.pathname !== '/oauth/tiktok/callback' || uri.search || uri.hash || uri.username || uri.password || uri.href.length >= 512) missing.push('HTTPS_REDIRECT_URI');
    } catch { missing.push('HTTPS_REDIRECT_URI'); }
  }
  return { mode, configured: mode === 'mock' || missing.length === 0, missing: mode === 'mock' ? [] : missing };
}
export function requireConfig(env: Bindings) {
  const config = integrationConfig(env);
  if (!config.configured || config.mode === 'mock') throw new TikTokError('TIKTOK_NOT_CONFIGURED');
}
export const scopes = (env: Bindings) => (env.TIKTOK_SCOPES || 'user.info.basic,video.publish').split(',').map((s) => s.trim()).filter(Boolean);
// Raw provider messages can contain credentials or request data. Only controlled codes leave this module.
const codes = new Set(['access_token_invalid', 'scope_not_authorized', 'rate_limit_exceeded', 'spam_risk_too_many_posts', 'reached_active_user_cap', 'spam_risk_user_banned_from_posting', 'unaudited_client_can_only_post_to_private_accounts', 'url_ownership_unverified', 'file_format_check_failed', 'video_duration_check_failed', 'privacy_level_option_mismatch', 'invalid_param', 'invalid_grant', 'invalid_client', 'invalid_scope', 'access_denied', 'publish_not_found', 'internal_error', 'spam_risk', 'auth_removed', 'upload_failed']);
export function safeCode(code: unknown): string { return typeof code === 'string' && codes.has(code) ? code : 'TIKTOK_REJECTED'; }
export function retryAfter(value: string | null): number | undefined {
  if (!value) return;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isFinite(seconds) ? Math.max(1, Math.min(86400, seconds)) : undefined;
}
export async function jsonRequest<T>(http: typeof fetch, url: string, init: RequestInit, schema: z.ZodType<T>): Promise<T> {
  let response: Response;
  try { response = await http(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20000) }); }
  catch { throw new TikTokError('network_error'); }
  if (response.status === 429) { await response.body?.cancel(); throw new TikTokError('rate_limit_exceeded', retryAfter(response.headers.get('Retry-After'))); }
  if (response.status >= 500) { await response.body?.cancel(); throw new TikTokError('5xx'); }
  let data: unknown;
  // API responses are small JSON; videos are always handled separately as streams.
  try {
    const reader = response.body?.getReader(); let size = 0; const chunks: Uint8Array[] = [];
    if (!reader) throw new Error();
    for (;;) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength; if (size > 512 * 1024) { await reader.cancel(); throw new Error(); } chunks.push(next.value); }
    const joined = new Uint8Array(size); let at = 0; for (const chunk of chunks) { joined.set(chunk, at); at += chunk.length; }
    data = JSON.parse(new TextDecoder().decode(joined));
  } catch { throw new TikTokError(response.status === 401 ? 'access_token_invalid' : 'INVALID_TIKTOK_RESPONSE'); }
  const envelope = z.object({ error: z.union([z.string(), z.object({ code: z.string() })]).optional() }).passthrough().safeParse(data);
  const error = envelope.success ? envelope.data.error : undefined;
  const code = typeof error === 'string' ? error : error?.code;
  if (code && code !== 'ok') throw new TikTokError(safeCode(code));
  if (!response.ok) throw new TikTokError(response.status === 401 ? 'access_token_invalid' : 'TIKTOK_REJECTED');
  const validated = schema.safeParse(data);
  if (!validated.success) throw new TikTokError('INVALID_TIKTOK_RESPONSE');
  return validated.data;
}
