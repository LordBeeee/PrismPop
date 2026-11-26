import type { ApiError } from '@prismpop/shared';

export class RequestError extends Error {
  constructor(public code: string, message: string, public status: number) { super(message); }
}
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.method && options.method !== 'GET') {
    headers.set('X-Requested-With', 'fetch');
    if (options.body) headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(path, { ...options, headers, credentials: 'same-origin', cache: 'no-store' });
  let payload: unknown;
  try { payload = await response.json(); } catch {
    throw new RequestError('INVALID_RESPONSE', 'Máy chủ chưa sẵn sàng. Hãy thử lại.', response.status);
  }
  if (!response.ok) {
    const error = (payload as ApiError).error;
    throw new RequestError(error?.code || 'REQUEST_FAILED', error?.message || 'Yêu cầu chưa thực hiện được.', response.status);
  }
  return payload as T;
}
export function message(error: unknown): string {
  return error instanceof Error ? error.message : 'Có lỗi xảy ra. Hãy thử lại.';
}
export const json = (method: string, value?: unknown): RequestInit => ({
  method, ...(value !== undefined ? { body: JSON.stringify(value) } : {}),
});
