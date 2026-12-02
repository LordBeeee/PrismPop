import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import type { AppEnv, Dependencies, Owner } from './types';
import { all, ApiFailure, first } from './lib/http';
import { requireSession } from './lib/session';
import { authRoutes } from './routes/auth';
import { accountRoutes } from './routes/accounts';
import { statsRoutes } from './routes/stats';
import { pipelineRoutes } from './routes/pipeline';
import { rendererRoutes } from './routes/renderer';
import { tiktokRoutes } from './routes/tiktok';
import { TikTokError } from './tiktok/protocol';
import { queueHandler, scheduledHandler } from './pipeline/worker';
import type { Bindings, PipelineMessage } from './types';

export function createApp(deps: Dependencies = {}) {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    const started = performance.now();
    c.set('now', Math.floor(deps.now?.() ?? Date.now() / 1000));
    c.set('metrics', { dbWait: 0 });
    if (c.env.APP_ENV === 'production' && new URL(c.env.PUBLIC_BASE_URL).protocol !== 'https:') {
      throw new ApiFailure('INVALID_CONFIG', 'Ứng dụng chưa được cấu hình HTTPS.', 503);
    }
    await next();
    c.header('Cache-Control', 'no-store');
    c.header('Server-Timing', `application;dur=${Math.max(0,
      performance.now() - started - c.get('metrics').dbWait).toFixed(3)}`);
  });
  app.use('*', secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'], fontSrc: ["'self'"], connectSrc: ["'self'"],
      objectSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'self'"] },
    referrerPolicy: 'no-referrer', xFrameOptions: 'DENY',
  }));
  app.use('*', async (c, next) => {
    if (!c.req.path.startsWith('/internal/') && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.req.method)) {
      const origins = [new URL(c.env.PUBLIC_BASE_URL).origin];
      if (c.env.APP_ENV !== 'production' && c.env.DEV_WEB_ORIGIN) {
        origins.push(new URL(c.env.DEV_WEB_ORIGIN).origin);
      }
      if (c.req.header('X-Requested-With') !== 'fetch' || !origins.includes(c.req.header('Origin') ?? '')) {
        throw new ApiFailure('ORIGIN_REJECTED', 'Yêu cầu không cùng nguồn.', 403);
      }
    }
    await next();
  });
  const limit = bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.json({
    error: { code: 'BODY_TOO_LARGE', message: 'Nội dung yêu cầu quá lớn.' },
  }, 413) });
  app.use('*', async (c, next) => {
    if (c.req.method === 'PUT' && /^\/internal\/jobs\/[^/]+\/video$/.test(c.req.path)) return next();
    return limit(c, next);
  });
  app.route('/internal', rendererRoutes());
  app.route('/auth', authRoutes(deps));
  app.use('/api/*', requireSession);
  app.get('/api/me', async (c) => {
    const owner = await first<Owner>(c, 'SELECT email FROM owner WHERE id=1');
    const session = c.get('session');
    return c.json({ owner: { email: owner!.email },
      session: { expires_at: session.expires_at, stepup_until: session.stepup_until },
      email_stepup_available: !!c.env.RESEND_API_KEY || !!deps.sendMail,
      timezone: c.env.DEFAULT_TZ || 'Asia/Ho_Chi_Minh' });
  });
  app.get('/api/health', async (c) => {
    await first(c, 'SELECT 1');
    return c.json({ ok: true, phase: 'P7', environment: c.env.APP_ENV });
  });
  app.get('/api/audit-log', async (c) => {
    const before = Number(c.req.query('before') || Number.MAX_SAFE_INTEGER);
    if (!Number.isSafeInteger(before) || before < 1) throw new ApiFailure('INVALID_INPUT', 'Con trỏ không hợp lệ.');
    const entries = await all(c, `SELECT id,at,action,target,detail FROM audit_log
      WHERE id<? ORDER BY id DESC LIMIT 50`, before);
    return c.json({ entries, next_cursor: entries.length === 50 ? entries[entries.length - 1].id : null });
  });
  app.route('/api/accounts', accountRoutes());
  app.route('/api/accounts', statsRoutes());
  app.route('/api', pipelineRoutes(deps));
  app.route('/', tiktokRoutes(deps));
  app.all('/api/*', () => { throw new ApiFailure('NOT_FOUND', 'Đường dẫn không tồn tại.', 404); });
  app.all('/auth/*', () => { throw new ApiFailure('NOT_FOUND', 'Đường dẫn không tồn tại.', 404); });
  app.all('/internal/*', () => { throw new ApiFailure('NOT_FOUND', 'Đường dẫn không tồn tại.', 404); });
  app.all('/oauth/*', () => { throw new ApiFailure('NOT_FOUND', 'TikTok sẽ được kết nối ở P5.', 404); });
  app.get('*', async (c) => {
    if (!c.env.ASSETS) return c.json({
      error: { code: 'ASSETS_UNAVAILABLE', message: 'Chạy npm run build để tạo giao diện.' },
    }, 503);
    // Asset binding responses have immutable headers; middleware needs a mutable copy.
    const response = await c.env.ASSETS.fetch(c.req.raw);
    return new Response(response.body, response);
  });
  app.notFound((c) => c.json({ error: { code: 'NOT_FOUND', message: 'Đường dẫn không tồn tại.' } }, 404));
  app.onError((error, c) => {
    if (error instanceof TikTokError) return c.json({ error: { code: error.code, message: 'Không thể hoàn tất yêu cầu TikTok. Kiểm tra trạng thái kết nối và thử lại.' } }, 502);
    const known = error instanceof ApiFailure;
    return c.json({ error: { code: known ? error.code : 'INTERNAL_ERROR',
      message: known ? error.message : 'Có lỗi xử lý. Vui lòng thử lại.' } },
    (known ? error.status : 500) as 400);
  });
  return app;
}

const app = createApp();
export default {
  fetch: app.fetch,
  queue: (batch: MessageBatch<PipelineMessage>, env: Bindings) => queueHandler(batch, env),
  scheduled: (event: ScheduledController, env: Bindings) => scheduledHandler(event.cron, env),
};
