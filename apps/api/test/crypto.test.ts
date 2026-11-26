import { describe, expect, it } from 'vitest';
import { decrypt, encrypt, equal, sha256, sixDigits } from '../src/lib/crypto';
import { base32, totp, verifyTotp } from '../src/lib/totp';

describe('WebCrypto and TOTP', () => {
  it('matches SHA256 and RFC6238 SHA1 vectors', async () => {
    expect(await sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    const secret = base32(new TextEncoder().encode('12345678901234567890'));
    for (const [time, code] of [[59, '94287082'], [1111111109, '07081804'],
      [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'],
      [20000000000, '65353130']] as const) {
      expect(await totp(secret, Math.floor(time / 30), 8)).toBe(code);
    }
  });
  it('accepts only the current counter and its immediate neighbours', async () => {
    const secret = base32(new Uint8Array(20).fill(42));
    for (const n of [999, 1000, 1001]) {
      expect(await verifyTotp(secret, await totp(secret, n), 30000)).toBe(n);
    }
    expect(await verifyTotp(secret, await totp(secret, 1002), 30000)).toBe(null);
  });
  it('uses unique IVs and authenticated field-specific ciphertext', async () => {
    const key = btoa('12345678901234567890123456789012');
    const a = await encrypt('private-value', key, 'field:a');
    const b = await encrypt('private-value', key, 'field:a');
    expect(a.iv === b.iv).toBe(false);
    expect(a.enc.includes('private-value')).toBe(false);
    expect(await decrypt(a.enc, a.iv, key, 'field:a')).toBe('private-value');
    await expect(decrypt(a.enc, a.iv, key, 'field:b')).rejects.toThrow();
    await expect(decrypt(a.enc.slice(0, -4) + 'AAAA', a.iv, key, 'field:a')).rejects.toThrow();
  });
  it('compares lengths and generates complete six-digit codes', () => {
    expect(equal('a', 'a')).toBe(true);
    expect(equal('a', 'ab')).toBe(false);
    expect(equal('abc', 'abd')).toBe(false);
    const codes = new Set(Array.from({ length: 100 }, sixDigits));
    expect([...codes].every((code) => /^\d{6}$/.test(code))).toBe(true);
    expect(codes.size).toBeGreaterThan(90);
  });
});
