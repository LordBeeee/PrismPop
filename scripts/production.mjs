import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

export const root = fileURLToPath(new URL('..', import.meta.url));
const wranglerCli = resolve(root, 'node_modules/wrangler/bin/wrangler.js');
export const productionConfig = resolve(process.env.PRISMPOP_PRODUCTION_CONFIG || resolve(root, 'apps/api/wrangler.production.json'));

export function wrangler(config, args, capture = false) {
  const result = spawnSync(process.execPath, [wranglerCli, ...args, '--config', config], {
    cwd: dirname(config), stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Wrangler failed: ${args.slice(0, 2).join(' ')}`);
  return result.stdout;
}

export function readTarget(config, remote) {
  const settings = JSON.parse(readFileSync(config, 'utf8'));
  const database = settings.d1_databases?.find((binding) => binding.binding === 'DB');
  const bucket = settings.r2_buckets?.find((binding) => binding.binding === 'VIDEOS')?.bucket_name;
  if (!database?.database_name || !bucket) throw new Error('Configure DB and VIDEOS bindings.');
  if (remote) {
    const origin = new URL(settings.vars?.PUBLIC_BASE_URL || 'http://localhost');
    if (settings.vars?.APP_ENV !== 'production' || origin.protocol !== 'https:' || origin.origin !== origin.href.slice(0, -1) ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(database.database_id) ||
        database.database_id === '00000000-0000-0000-0000-000000000000') {
      throw new Error('Production requires APP_ENV=production, an HTTPS origin and a real D1 database ID.');
    }
  }
  return { database: database.database_name, databaseId: database.database_id, bucket };
}

function main() {
  const [command, flag, ...extra] = process.argv.slice(2);
  if (!['deploy', 'lifecycle'].includes(command) || extra.length || (flag && flag !== '--apply')) {
    throw new Error('Use npm run deploy or npm run r2:lifecycle with optional -- --apply.');
  }
  const { database, bucket } = readTarget(productionConfig, true);
  if (command === 'deploy') {
    const vite = resolve(root, 'node_modules/vite/bin/vite.js');
    const result = spawnSync(process.execPath, [vite, 'build'], { cwd: resolve(root, 'apps/web'), stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('Studio build failed.');
    wrangler(productionConfig, ['deploy', '--dry-run', '--outdir', resolve(root, 'out/production')]);
    if (flag === '--apply') {
      wrangler(productionConfig, ['d1', 'migrations', 'apply', database, '--remote']);
      wrangler(productionConfig, ['deploy']);
    }
    return;
  }
  const rules = [['prismpop-video-safety-net', 'videos/', 7], ['prismpop-backup-retention', 'backups/', 14]];
  const lifecycle = ['r2', 'bucket', 'lifecycle'];
  const current = flag === '--apply'
    ? stripVTControlCharacters(wrangler(productionConfig, [...lifecycle, 'list', bucket], true)).split(/\r?\n\s*\r?\n/)
    : [];
  for (const [name, prefix, days] of rules) {
    const existing = current.find((rule) => rule.split(/\r?\n/).some((line) => line.replace(/\s+/g, ' ').trim() === `name: ${name}`));
    if (existing) {
      const fields = existing.split(/\r?\n/).map((line) => line.replace(/\s+/g, ' ').trim());
      if (![ 'enabled: Yes', `prefix: ${prefix}`, `action: Expire objects after ${days} days` ].every((field) => fields.includes(field))) {
        throw new Error(`Existing lifecycle rule '${name}' differs from the expected rule. Review it before retrying.`);
      }
      console.log(`Lifecycle rule already configured: ${name}.`);
      continue;
    }
    const args = [...lifecycle, 'add', bucket, name, prefix, '--expire-days', String(days)];
    if (flag === '--apply') wrangler(productionConfig, args);
    else console.log('wrangler ' + args.join(' '));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
