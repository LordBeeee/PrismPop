import type { Bindings } from '../types';
import { encrypt } from '../lib/crypto';
import { one, stmt } from './store';
import { LiveTikTokClient } from '../tiktok/live';
import { TikTokError, type CreatorInfo, type PostSettings } from '../tiktok/protocol';
export { TikTokError } from '../tiktok/protocol';
export interface TikTokClient {
  refreshToken(account: string): Promise<void>;
  getCreatorInfo(account: string): Promise<CreatorInfo>;
  initDirectPost(account: string, post: string, settings: PostSettings): Promise<string>;
  uploadVideo(account: string, publishId: string, body: ReadableStream<Uint8Array>, size: number): Promise<void>;
  fetchPostStatus(account: string, publishId: string): Promise<'upload_pending' | 'processing' | 'published'>;
}
export function client(env: Bindings, now: number, http: typeof fetch = fetch): TikTokClient {
  if (env.TIKTOK_MODE === 'live' || env.TIKTOK_MODE === 'sandbox') return new LiveTikTokClient(env, now, http);
  if (env.TIKTOK_MODE !== 'mock') throw new TikTokError('TIKTOK_NOT_CONFIGURED');
  async function fault(account: string, stage: string) {
    const row = await stmt(env, `UPDATE mock_faults SET remaining=remaining-1 WHERE id=(SELECT id FROM mock_faults WHERE account_id=? AND stage=? AND remaining>0 ORDER BY rowid LIMIT 1) RETURNING code,retry_after`, account, stage).first<{ code: string; retry_after: number | null }>();
    if (row) throw new TikTokError(row.code, row.retry_after || undefined);
  }
  return {
    async refreshToken(account) {
      await fault(account, 'refresh');
      const access = await encrypt(`mock-access-${crypto.randomUUID()}`, env.ENCRYPTION_KEY, `account:${account}:access`);
      await stmt(env, 'UPDATE accounts SET access_token_enc=?,access_iv=?,access_expires_at=? WHERE id=? AND connection_mode=\'mock\'', access.enc, access.iv, now + 86400, account).run();
    },
    async getCreatorInfo(account) { await fault(account, 'creator'); return { privacy: ['SELF_ONLY'], maxDuration: 600 }; },
    async initDirectPost(account, post, settings) {
      await fault(account, 'init');
      // Durable provider idempotency key: repeat init after a crashed response returns the same ID.
      await stmt(env, 'INSERT OR IGNORE INTO mock_publications(post_id,publish_id,request_json) VALUES(?,?,?)', post, `mock:${post}`, JSON.stringify(settings)).run();
      return `mock:${post}`;
    },
    async uploadVideo(account, publishId, body, size) {
      await fault(account, 'upload');
      const reader = body.getReader(); let bytes = 0;
      try { for (;;) { const part = await reader.read(); if (part.done) break; bytes += part.value.byteLength; if (bytes > size) throw new TikTokError('file_format_check_failed'); } }
      finally { reader.releaseLock(); }
      if (bytes !== size) throw new TikTokError('file_format_check_failed');
      await stmt(env, 'UPDATE mock_publications SET uploaded_bytes=?,ready_at=COALESCE(ready_at,?) WHERE publish_id=?', bytes, now + 20, publishId).run();
    },
    async fetchPostStatus(account, publishId) {
      await fault(account, 'status');
      const row = await one<{ ready_at: number | null }>(env, 'SELECT ready_at FROM mock_publications WHERE publish_id=?', publishId);
      if (!row) throw new TikTokError('publish_not_found');
      return !row.ready_at ? 'upload_pending' : now >= row.ready_at ? 'published' : 'processing';
    },
  };
}
