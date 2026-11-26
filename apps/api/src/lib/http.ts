import type { z } from 'zod';
import type { Ctx } from '../types';

export class ApiFailure extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}
export async function body<T>(c: Ctx, schema: z.ZodType<T>): Promise<T> {
  let input: unknown;
  try { input = await c.req.json(); } catch {
    throw new ApiFailure('INVALID_JSON', 'Nội dung yêu cầu phải là JSON.');
  }
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiFailure('INVALID_INPUT', 'Kiểm tra lại các trường đã nhập.');
  return result.data;
}
export async function timed<T>(c: Ctx, action: Promise<T>): Promise<T> {
  const start = performance.now();
  try { return await action; } finally { c.get('metrics').dbWait += performance.now() - start; }
}
export function first<T>(c: Ctx, sql: string, ...values: unknown[]) {
  return timed(c, c.env.DB.prepare(sql).bind(...values).first<T>());
}
export function run(c: Ctx, sql: string, ...values: unknown[]) {
  return timed(c, c.env.DB.prepare(sql).bind(...values).run());
}
export async function all<T = Record<string, unknown>>(c: Ctx, sql: string, ...values: unknown[]) {
  const result = await timed(c, c.env.DB.prepare(sql).bind(...values).all<T>());
  return result.results;
}
export function audit(c: Ctx, action: string, target: string | null = null, detail: string | null = null) {
  return run(c, 'INSERT INTO audit_log(at,actor,action,target,detail) VALUES(?,?,?,?,?)',
    c.get('now'), 'owner', action, target, detail);
}
