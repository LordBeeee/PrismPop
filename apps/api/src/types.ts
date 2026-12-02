import type { Context } from 'hono';

export interface Bindings {
  DB: D1Database;
  ASSETS?: Fetcher;
  APP_ENV: 'development' | 'production' | 'test';
  PUBLIC_BASE_URL: string;
  DEV_WEB_ORIGIN?: string;
  ENCRYPTION_KEY: string;
  SESSION_SECRET: string;
  SETUP_TOKEN: string;
  OWNER_EMAIL?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM?: string;
  DEFAULT_TZ?: string;
  VIDEOS?: R2Bucket;
  POST_QUEUE?: Queue<PipelineMessage>;
  STATUS_QUEUE?: Queue<PipelineMessage>;
  MAINTENANCE_QUEUE?: Queue<PipelineMessage>;
  RENDERER_SECRET?: string;
  TIKTOK_MODE?: string;
  BUFFER_DAYS?: string;
  TIKTOK_CLIENT_KEY?: string;
  TIKTOK_CLIENT_SECRET?: string;
  TIKTOK_REDIRECT_URI?: string;
  TIKTOK_SCOPES?: string;
}
export type PipelineMessage = { kind: 'publish' | 'status' | 'fill' | 'allocate' | 'refresh' | 'revoke' | 'stats'; id: string; version?: number; check?: number; at?: number };
export interface Session {
  id: string; created_at: number; last_seen_at: number; expires_at: number; stepup_until: number;
}
export interface Owner {
  id: number; email: string; access_key_hash: string; totp_secret_enc: string;
  totp_iv: string; last_totp_counter: number; created_at: number;
}
export type AppEnv = {
  Bindings: Bindings;
  Variables: { session: Session; now: number; metrics: { dbWait: number } };
};
export type Ctx = Context<AppEnv>;
export interface Dependencies {
  now?: () => number;
  sendMail?: (to: string, code: string, env: Bindings) => Promise<void>;
  tiktokFetch?: typeof fetch;
}
