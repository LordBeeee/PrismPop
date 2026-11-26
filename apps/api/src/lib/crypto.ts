const encoder = new TextEncoder();
export const bytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
export function base64(data: Uint8Array): string {
  return btoa(String.fromCharCode(...data));
}
export function unbase64(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value), (letter) => letter.charCodeAt(0));
}
export function token(size = 32): string {
  return base64(bytes(size)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function equal(a: string, b: string): boolean {
  let difference = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length, 1); i++) {
    difference |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return difference === 0;
}
export async function sha256(value: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('');
}
export async function keyedHash(value: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const hash = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('');
}
async function encryptionKey(value: string) {
  const raw = unbase64(value);
  if (raw.length !== 32) throw new Error('Invalid encryption key');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function encrypt(value: string, keyValue: string, purpose: string) {
  const key = await encryptionKey(keyValue);
  const iv = bytes(12);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv,
    additionalData: encoder.encode(purpose) }, key, encoder.encode(value));
  return { enc: base64(new Uint8Array(ciphertext)), iv: base64(iv) };
}
export async function decrypt(enc: string, iv: string, keyValue: string, purpose: string) {
  const key = await encryptionKey(keyValue);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unbase64(iv),
    additionalData: encoder.encode(purpose) }, key, unbase64(enc));
  return new TextDecoder().decode(plaintext);
}
export function sixDigits(): string {
  // Rejection sampling avoids modulo bias over the million possible codes.
  const ceiling = Math.floor(2 ** 32 / 1_000_000) * 1_000_000;
  let value: number;
  do { value = crypto.getRandomValues(new Uint32Array(1))[0]; } while (value >= ceiling);
  return (value % 1_000_000).toString().padStart(6, '0');
}
