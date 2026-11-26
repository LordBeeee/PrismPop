// Benchmark-only Worker entry. Never imported by the production Worker.
import { createApp } from '../src';
import type { Bindings } from '../src/types';
import { decrypt, encrypt } from '../src/lib/crypto';
import { newTotpSecret, totp, verifyTotp } from '../src/lib/totp';

let clock = 1_800_000_000, accessKey = '', secret = '', cookie = '';
const app = createApp({ now: () => clock });
const origin = 'http://benchmark.local';
async function call(env: Bindings, path: string, value: unknown) {
  return app.request(origin + path, { method: 'POST', headers: {
    Origin: origin, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: cookie,
  }, body: JSON.stringify(value) }, env);
}
export default {
  async fetch(request: Request, env: Bindings) {
    const url = new URL(request.url);
    if (url.pathname === '/init') {
      const response = await app.request(origin + '/auth/setup', { method: 'POST', headers: {
        Origin: origin, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'X-Setup-Token': env.SETUP_TOKEN,
      }, body: JSON.stringify({ email: 'benchmark@example.com' }) }, env);
      if (response.status !== 201) return new Response('Initialization failed', { status: 500 });
      const result = await response.json() as { access_key: string; otpauth_uri: string };
      accessKey = result.access_key;
      secret = new URL(result.otpauth_uri).searchParams.get('secret')!;
      return Response.json({ ok: true });
    }
    const count = Number(url.searchParams.get('count')), kind = url.searchParams.get('kind');
    if (!Number.isInteger(count) || count < 1 || count > 1000 || !['crypto', 'login', 'stepup'].includes(kind ?? '')) {
      return new Response('Invalid benchmark', { status: 400 });
    }
    for (let n = 0; n < count; n++) {
      clock += 30;
      if (kind === 'crypto') {
        const encrypted = await encrypt('benchmark-only', env.ENCRYPTION_KEY, 'benchmark');
        await decrypt(encrypted.enc, encrypted.iv, env.ENCRYPTION_KEY, 'benchmark');
        const localSecret = newTotpSecret();
        const code = await totp(localSecret, Math.floor(clock / 30));
        if (await verifyTotp(localSecret, code, clock) === null) return new Response('Crypto failed', { status: 500 });
      } else {
        const code = await totp(secret, Math.floor(clock / 30));
        const response = await call(env, kind === 'login' ? '/auth/login' : '/auth/stepup',
          kind === 'login' ? { access_key: accessKey, code } : { method: 'totp', code });
        if (response.status !== 200) return new Response('Auth benchmark failed', { status: 500 });
        if (kind === 'login') cookie = response.headers.get('set-cookie')!.split(';')[0];
        await response.arrayBuffer();
      }
    }
    return Response.json({ kind, count });
  },
};
