import argon2 from 'argon2';

/**
 * OWASP recommended Argon2id parameters:
 * - memoryCost: 64 MiB (65536 KiB)
 * - timeCost: 3 iterations
 * - parallelism: 4 threads
 */
const ARGON2_OPTIONS: argon2.Options = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
};

// Precomputed valid Argon2id hash (matching production parameters) used when username
// is not found, eliminating username-enumeration timing side channels.
let cachedDummyHash: string | null = null;

async function getDummyHash(): Promise<string> {
  if (!cachedDummyHash) {
    cachedDummyHash = await argon2.hash(
      'dummy-password-for-constant-time-login-verification',
      ARGON2_OPTIONS
    );
  }
  return cachedDummyHash;
}

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

export function validatePasswordStrength(password: string): { valid: boolean; reason?: string } {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      valid: false,
      reason: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long`,
    };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      valid: false,
      reason: `Password must not exceed ${MAX_PASSWORD_LENGTH} characters`,
    };
  }
  const hasLetter = /[a-zA-Z]/.test(password);
  const hasDigit = /\d/.test(password);
  if (!hasLetter || !hasDigit) {
    return {
      valid: false,
      reason: 'Password must contain at least one letter and one number',
    };
  }
  return { valid: true };
}

export async function hashPassword(plaintext: string): Promise<string> {
  return argon2.hash(plaintext, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, plaintext: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plaintext);
  } catch {
    return false;
  }
}

/**
 * Always executes Argon2id verification even if no stored hash exists,
 * preventing timing-based username enumeration on /api/auth/login.
 */
export async function verifyPasswordConstantTime(
  storedHash: string | null | undefined,
  plaintext: string
): Promise<boolean> {
  if (!storedHash) {
    const dummy = await getDummyHash();
    await verifyPassword(dummy, plaintext);
    return false;
  }
  return verifyPassword(storedHash, plaintext);
}
