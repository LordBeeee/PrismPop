import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const limits = {
  workers_requests_day: 100_000,
  workers_cpu_ms: 10,
  d1_reads_day: 5_000_000,
  d1_writes_day: 100_000,
  d1_database_bytes: 500_000_000,
  queue_operations_day: 10_000,
  r2_storage_gb_month: 10,
  r2_class_a_month: 1_000_000,
  r2_class_b_month: 10_000_000,
};

function report() {
  const { values } = parseArgs({ options: {
    accounts: { type: 'string', default: '100' }, observed: { type: 'string' },
    'backup-mb': { type: 'string', default: '0' },
  } });
  const accounts = Number(values.accounts);
  const backupMB = Number(values['backup-mb']);
  if (!Number.isSafeInteger(accounts) || accounts < 1 || !Number.isFinite(backupMB) || backupMB < 0) {
    throw new Error('Use --accounts with a positive integer and --backup-mb with a nonnegative number.');
  }
  const observed = values.observed ? JSON.parse(readFileSync(values.observed, 'utf8')) : {};
  if (!observed || Array.isArray(observed) || typeof observed !== 'object' ||
      Object.entries(observed).some(([key, value]) => !Object.hasOwn(limits, key) || !Number.isFinite(value) || value < 0)) {
    throw new Error('Observed usage must be an object with known metrics and nonnegative numbers.');
  }
  const p4 = JSON.parse(readFileSync(new URL('../docs/p4-validation.json', import.meta.url), 'utf8'));
  const video = JSON.parse(readFileSync(new URL('../docs/p4-render-validation.json', import.meta.url), 'utf8'));
  const ratio = accounts / p4.accounts;
  const estimates = {
    d1_reads_day: Math.ceil(p4.measured.reads * ratio),
    d1_writes_day: Math.ceil(p4.measured.writes * ratio + accounts * (14 + 1) * 3 + 5000),
    queue_operations_day: Math.ceil(p4.queue_operations * ratio + 3 * accounts),
    r2_storage_gb_month: Number(((accounts * video.size_bytes * 5 + backupMB * 1e6 * 14) / 1e9).toFixed(3)),
  };
  const metrics = Object.entries(limits).map(([name, freeLimit]) => {
    const value = observed[name] ?? estimates[name] ?? null;
    return { metric: name, value, free_limit: freeLimit, basis: observed[name] !== undefined ? 'observed' : value === null ? 'unmeasured' : 'estimate',
      percent: value === null ? null : Number((value / freeLimit * 100).toFixed(2)), at_or_over_limit: value === null ? null : value >= freeLimit };
  });
  console.log(JSON.stringify({ accounts, videos_per_account_per_day: 1, video_residency_days: 5, backup_size_mb: backupMB, metrics }, null, 2));
  if (metrics.some((metric) => metric.at_or_over_limit)) process.exitCode = 2;
}

try { report(); } catch (error) { console.error(error.message); process.exitCode = 1; }
