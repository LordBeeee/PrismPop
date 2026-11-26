import { bytes, equal } from './crypto';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(data: Uint8Array): string {
  let buffer = 0, bits = 0, output = '';
  for (const value of data) {
    buffer = (buffer << 8) | value;
    bits += 8;
    while (bits >= 5) { output += alphabet[(buffer >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) output += alphabet[(buffer << (5 - bits)) & 31];
  return output;
}
function decode(value: string): Uint8Array<ArrayBuffer> {
  let buffer = 0, bits = 0;
  const output: number[] = [];
  for (const char of value.toUpperCase().replace(/=+$/, '')) {
    const v = alphabet.indexOf(char);
    if (v < 0) throw new Error('Invalid TOTP secret');
    buffer = (buffer << 5) | v; bits += 5;
    if (bits >= 8) { output.push((buffer >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(output);
}
export const newTotpSecret = () => base32(bytes(20));
export function otpUri(secret: string, email: string) {
  return `otpauth://totp/${encodeURIComponent(`PrismPop:${email}`)}?secret=${secret}` +
    '&issuer=PrismPop&algorithm=SHA1&digits=6&period=30';
}
export async function totp(secret: string, counter: number, digits = 6) {
  const data = new Uint8Array(8);
  const view = new DataView(data.buffer);
  view.setBigUint64(0, BigInt(counter));
  const key = await crypto.subtle.importKey('raw', decode(secret),
    { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const hash = new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
  const offset = hash[hash.length - 1] & 15;
  const number = new DataView(hash.buffer).getUint32(offset) & 0x7fffffff;
  return (number % 10 ** digits).toString().padStart(digits, '0');
}
export async function verifyTotp(secret: string, code: string, now: number) {
  const counters = [-1, 0, 1].map((offset) => Math.floor(now / 30) + offset).filter((n) => n >= 0);
  const codes = await Promise.all(counters.map((n) => totp(secret, n)));
  let matched: number | null = null;
  codes.forEach((candidate, i) => { if (equal(code, candidate)) matched = counters[i]; });
  return matched;
}
