import { generateKeyPairSync } from 'node:crypto';

export const validKey = (value) =>
  typeof value === 'string' &&
  /^[A-Za-z0-9+/]{43}=$/.test(value) &&
  Buffer.from(value, 'base64').length === 32;

export function wireGuardKeys() {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  const raw = privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32);
  // WireGuard stores the clamped Curve25519 scalar, as produced by wg genkey.
  raw[0] &= 248;
  raw[31] &= 127;
  raw[31] |= 64;
  return {
    privateKey: raw.toString('base64'),
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64'),
  };
}
