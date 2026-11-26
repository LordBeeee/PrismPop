// Test-only entry point. Clock/queue controls are never imported by the production entry.
import { createApp } from '../src';
import { consume, dispatch, scheduledHandler } from '../src/pipeline/worker';
import { cleanup, flushOutbox } from '../src/pipeline/store';
import type { Bindings, PipelineMessage } from '../src/types';
let now = 1800000000;
let pending: { body: PipelineMessage; at: number; attempts: number }[] = [];
let sends = 0, deliveries = 0, retries = 0, acks = 0, writes = 0, reads = 0, failSend = false;
const app = createApp({ now: () => now });
function instrument(db: D1Database): D1Database {
  function wrap(statement: D1PreparedStatement): D1PreparedStatement {
    function count<T>(result: D1Result<T>) { writes += result.meta.rows_written || 0; reads += result.meta.rows_read || 0; return result; }
    return {
      bind: (...args: unknown[]) => wrap(statement.bind(...args)),
      all: async <T>() => count(await statement.all<T>()),
      run: async <T>() => count(await statement.run<T>()),
      first: async <T>(column?: string) => { const r = count(await statement.all<Record<string, unknown>>()); return (r.results[0] ? column ? r.results[0][column] : r.results[0] : null) as T | null; },
      raw: statement.raw.bind(statement),
    };
  }
  // batch needs the underlying statements, while individual calls use instrumented wrappers.
  const originals = new WeakMap<object, D1PreparedStatement>();
  function tracked(statement: D1PreparedStatement): D1PreparedStatement {
    const result = wrap(statement); result.bind = (...args: unknown[]) => tracked(statement.bind(...args)); originals.set(result, statement); return result;
  }
  return {
    prepare: (sql: string) => tracked(db.prepare(sql)),
    batch: async <T>(statements: D1PreparedStatement[]) => {
      const result = await db.batch<T>(statements.map((s) => originals.get(s)!));
      for (const item of result) { writes += item.meta.rows_written || 0; reads += item.meta.rows_read || 0; }
      return result;
    },
    exec: db.exec.bind(db), dump: db.dump.bind(db), withSession: db.withSession.bind(db),
  } as D1Database;
}
export default { async fetch(request: Request, env: Bindings, ctx: ExecutionContext) {
  async function send(body: PipelineMessage, options?: { delaySeconds?: number }) {
    if (failSend) { failSend = false; throw new Error('injected queue send failure'); }
    pending.push({ body, at: now + (options?.delaySeconds || 0), attempts: 0 }); sends++;
  }
  const queue = { send, async sendBatch(items: { body: PipelineMessage; delaySeconds?: number }[]) {
    if (failSend) { failSend = false; throw new Error('injected queue send failure'); }
    for (const item of items) await send(item.body, item);
  } } as unknown as Queue<PipelineMessage>;
  const runtime = { ...env, DB: instrument(env.DB), POST_QUEUE: queue, STATUS_QUEUE: queue, MAINTENANCE_QUEUE: queue };
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/__test/')) return app.fetch(request, runtime, ctx);
  const input = request.method === 'POST' ? await request.json() as { now?: number; cron?: string; message?: PipelineMessage } : {};
  if (input.now !== undefined) now = input.now;
  if (url.pathname === '/__test/reset') { pending = []; sends = deliveries = retries = acks = writes = reads = 0; failSend = false; }
  if (url.pathname === '/__test/fail-send') failSend = true;
  if (url.pathname === '/__test/dispatch') await dispatch(runtime, now);
  if (url.pathname === '/__test/scheduled') await scheduledHandler(input.cron || '30 0 * * *', runtime, now);
  if (url.pathname === '/__test/cleanup') await cleanup(runtime, now);
  if (url.pathname === '/__test/message' && input.message) await consume(runtime, input.message, now);
  if (url.pathname === '/__test/drain') {
    await flushOutbox(runtime, now);
    for (let i = 0; i < 2000; i++) {
      const index = pending.findIndex((p) => p.at <= now);
      if (index < 0) break;
      const [next] = pending.splice(index, 1); deliveries++;
      const delay = await consume(runtime, next.body, now);
      if (delay && next.attempts < 5) { next.attempts++; next.at = now + delay; pending.push(next); retries++; } else acks++;
      await flushOutbox(runtime, now);
    }
  }
  return Response.json({ now, pending: pending.length, sends, deliveries, retries, acks, writes, reads });
} };
