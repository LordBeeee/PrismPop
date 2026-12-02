import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

export const root = fileURLToPath(new URL('..', import.meta.url));
export function ensureDev() {
  const path = join(root, '.env');
  if (!existsSync(path)) {
    const text = readFileSync(join(root, '.env.example'), 'utf8')
      .replace('ENCRYPTION_KEY=', `ENCRYPTION_KEY=${randomBytes(32).toString('base64')}`)
      .replace('SESSION_SECRET=', `SESSION_SECRET=${randomBytes(32).toString('base64url')}`)
      .replace('SETUP_TOKEN=', `SETUP_TOKEN=${randomBytes(32).toString('base64url')}`)
      .replace('RENDERER_SECRET=', `RENDERER_SECRET=${randomBytes(32).toString('base64url')}`);
    writeFileSync(path, text, { mode: 0o600 });
    console.log('Đã tạo .env với khóa ngẫu nhiên. Dùng SETUP_TOKEN trong file này để thiết lập lần đầu.');
  }
  const config = parseEnv(readFileSync(path, 'utf8'));
  if (Buffer.from(config.ENCRYPTION_KEY || '', 'base64').length !== 32 ||
      (config.SESSION_SECRET?.length || 0) < 32 || (config.SETUP_TOKEN?.length || 0) < 24) {
    throw new Error('Cấu hình .env thiếu khóa hợp lệ. Xem .env.example và README; không chia sẻ các khóa.');
  }
  const keys = ['APP_ENV', 'PUBLIC_BASE_URL', 'DEV_WEB_ORIGIN', 'ENCRYPTION_KEY', 'SESSION_SECRET',
    'SETUP_TOKEN', 'OWNER_EMAIL', 'RESEND_API_KEY', 'RESEND_FROM', 'DEFAULT_TZ', 'RENDERER_SECRET',
    'TIKTOK_MODE', 'TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'TIKTOK_REDIRECT_URI', 'TIKTOK_SCOPES', 'BUFFER_DAYS'];
  mkdirSync(join(root, 'apps/api'), { recursive: true });
  writeFileSync(join(root, 'apps/api/.dev.vars'), '# Generated from .env; do not commit.\n' +
    keys.filter((key) => config[key]).map((key) => `${key}=${JSON.stringify(config[key])}`).join('\n') + '\n', { mode: 0o600 });
  return config;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) ensureDev();
