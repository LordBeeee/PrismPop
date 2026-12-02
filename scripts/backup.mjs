import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { appendFile, open } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout } from 'node:timers/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { productionConfig, readTarget, root, wrangler } from './production.mjs';

const header = Buffer.from('PrismPopBackup1');
const nonceSize = 12;
const tagSize = 16;
const day = () => new Date().toISOString().slice(0, 10);
const objectKey = (bucket, date) => `${bucket}/backups/${date}/d1.sql.gz.enc`;

function encryptionKey() {
  const value = process.env.BACKUP_ENCRYPTION_KEY || '';
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32 || key.toString('base64') !== value) {
    throw new Error('Set BACKUP_ENCRYPTION_KEY to a base64-encoded 32-byte key.');
  }
  return key;
}

async function encryptBackup(sql, artifact, key) {
  const nonce = randomBytes(nonceSize);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(header);
  await appendFile(artifact, Buffer.concat([header, nonce]), { mode: 0o600, flag: 'wx' });
  await pipeline(createReadStream(sql), createGzip(), cipher, createWriteStream(artifact, { flags: 'a' }));
  await appendFile(artifact, cipher.getAuthTag());
}

async function decryptBackup(artifact, compressed, sql, key) {
  const file = await open(artifact);
  const offset = header.length + nonceSize;
  try {
    const { size } = await file.stat();
    if (size <= offset + tagSize) throw new Error('Backup is incomplete.');
    const prefix = Buffer.alloc(offset), tag = Buffer.alloc(tagSize);
    await file.read(prefix, 0, offset, 0);
    if (!prefix.subarray(0, header.length).equals(header)) throw new Error('Unsupported backup format.');
    await file.read(tag, 0, tagSize, size - tagSize);
    const decipher = createDecipheriv('aes-256-gcm', key, prefix.subarray(header.length));
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    await pipeline(createReadStream(artifact, { start: offset, end: size - tagSize - 1 }),
      decipher, createWriteStream(compressed, { mode: 0o600, flags: 'wx' }));
  } finally { await file.close(); }
  await pipeline(createReadStream(compressed), createGunzip(), createWriteStream(sql, { mode: 0o600, flags: 'wx' }));
}

async function run(config, remote, date, restore, key, targetConfig) {
  const { database, bucket } = readTarget(config, remote);
  const mode = remote ? '--remote' : '--local';
  const state = resolve(root, '.state');
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const scratch = mkdtempSync(join(state, 'd1-backup-'));
  try {
    const artifact = join(scratch, 'd1.sql.gz.enc');
    const sql = join(scratch, 'd1.sql');
    if (!restore) {
      wrangler(config, ['d1', 'export', database, mode, '--output', sql, '--skip-confirmation'], true);
      await encryptBackup(sql, artifact, key);
      wrangler(config, ['r2', 'object', 'put', objectKey(bucket, date), mode, '--file', artifact,
        '--content-type', 'application/octet-stream'], true);
      console.log(`D1 backup uploaded for ${date}.`);
      return;
    }
    wrangler(config, ['r2', 'object', 'get', objectKey(bucket, date), mode, '--file', artifact], true);
    await decryptBackup(artifact, join(scratch, 'd1.sql.gz'), sql, key);
    const isolated = join(scratch, 'restore');
    wrangler(config, ['d1', 'execute', database, '--local', '--persist-to', isolated, '--file', sql], true);
    const check = JSON.parse(wrangler(config, ['d1', 'execute', database, '--local', '--persist-to', isolated, '--json',
      '--command', 'SELECT (SELECT COUNT(*) FROM owner) AS owners, (SELECT COUNT(*) FROM accounts) AS accounts, (SELECT COUNT(*) FROM posts) AS posts, (SELECT COUNT(*) FROM stats_snapshots) AS snapshots'], true));
    console.log(JSON.stringify({ date, restored: check[0].results[0] }, null, 2));
    if (targetConfig) {
      const target = readTarget(targetConfig, true);
      const source = readTarget(config, remote);
      if (target.databaseId === source.databaseId || target.database === source.database) {
        throw new Error('Choose a newly created recovery database with a different ID and name.');
      }
      const existing = JSON.parse(wrangler(targetConfig, ['d1', 'execute', target.database, '--remote', '--json',
        '--command', "SELECT COUNT(*) AS count FROM sqlite_schema WHERE type='table' AND name NOT IN ('_cf_KV','sqlite_sequence')"], true));
      if (existing[0].results[0].count !== 0) throw new Error('Recovery database already contains tables.');
      wrangler(targetConfig, ['d1', 'execute', target.database, '--remote', '--file', sql, '--yes'], true);
      console.log('Backup imported into the recovery database.');
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const restore = args[0] === '--restore';
  const nightly = args[0] === '--nightly';
  if (restore || nightly) args.shift();
  const local = args[0] === '--local-config';
  const config = local ? resolve(args[1] || '') : productionConfig;
  if (local) args.splice(0, 2);
  const date = restore ? args.shift() : day();
  const targetFlag = restore && !local && args[0] === '--apply-to' && args[1];
  const targetConfig = targetFlag ? resolve(args.splice(0, 2)[1]) : undefined;
  if (args.length || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error('Restore requires YYYY-MM-DD. For a local drill pass --local-config <path> before the date.');
  }
  const key = encryptionKey();
  if (!nightly) return run(config, !local, date, restore, key, targetConfig);
  readTarget(config, !local);
  let lastSuccess;
  for (;;) {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    if (now.getUTCHours() >= 1 && lastSuccess !== today) {
      try {
        await run(config, !local, today, false, key);
        lastSuccess = today;
      } catch (error) { console.error(`Nightly backup failed: ${error.message}`); }
    }
    await setTimeout(5 * 60 * 1000);
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
