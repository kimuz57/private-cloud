import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'crypto';
import { getEnv } from '@/lib/env';

const ENCRYPTION_VERSION = 'v1';
const IV_BYTES = 12; // Standard 96-bit IV for AES-256-GCM
const AUTH_TAG_BYTES = 16;
// 32+ random bytes encoded as base64url is at least 43 URL-safe chars
const OPAQUE_TOKEN_FORMAT = /^[A-Za-z0-9_-]{43,128}$/;

/**
 * Fast O(1) in-memory format check for opaque session/MFA tokens before hitting PostgreSQL.
 */
export function isValidOpaqueTokenFormat(token: string | null | undefined): token is string {
  return typeof token === 'string' && OPAQUE_TOKEN_FORMAT.test(token);
}

/**
 * Generate a cryptographically secure opaque token (default 32 bytes = 256 bits entropy).
 */
export function generateOpaqueToken(byteLength = 32): string {
  if (byteLength < 32) {
    throw new Error('Opaque tokens must have at least 32 bytes (256 bits) of entropy');
  }
  return randomBytes(byteLength).toString('base64url');
}

/**
 * Compute SHA-256 hex digest of an opaque token for database storage.
 * Raw session tokens are NEVER persisted in PostgreSQL.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Constant-time string equality check to prevent timing attacks.
 */
export function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Compare against self to avoid leaking length quickly via early return
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function resolveKeyBuffer(hexKey?: string): Buffer {
  const raw = hexKey ?? getEnv().APP_ENCRYPTION_KEY;
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) {
    throw new Error('Encryption key must be a 64-character hex string (32 bytes)');
  }
  return Buffer.from(raw, 'hex');
}

/**
 * Encrypt sensitive secrets at rest (e.g., TOTP secrets) using AES-256-GCM.
 * Format: v1:<ivHex>:<authTagHex>:<ciphertextHex>
 */
export function encryptSecret(plaintext: string, keyHexOverride?: string): string {
  const key = resolveKeyBuffer(keyHexOverride);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    ENCRYPTION_VERSION,
    iv.toString('hex'),
    authTag.toString('hex'),
    encrypted.toString('hex'),
  ].join(':');
}

/**
 * Decrypt AES-256-GCM encrypted payload produced by encryptSecret.
 */
export function decryptSecret(payload: string, keyHexOverride?: string): string {
  const parts = payload.split(':');
  if (parts.length !== 4) {
    throw new Error('Malformed encrypted payload');
  }

  const [version, ivHex, tagHex, ciphertextHex] = parts;
  if (version !== ENCRYPTION_VERSION || !ivHex || !tagHex || !ciphertextHex) {
    throw new Error('Unsupported or malformed encrypted payload version');
  }

  const key = resolveKeyBuffer(keyHexOverride);
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(tagHex, 'hex');
  const ciphertext = Buffer.from(ciphertextHex, 'hex');

  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES) {
    throw new Error('Invalid encryption metadata lengths');
  }

  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}
