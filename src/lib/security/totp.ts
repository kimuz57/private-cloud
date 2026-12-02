import { randomBytes } from 'crypto';
import * as OTPAuth from 'otpauth';
import QRCode from 'qrcode';

const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_WINDOW = 1; // Accept previous/current/next 30s step for mild clock drift

export interface TotpSetupPayload {
  secretBase32: string;
  otpauthUri: string;
  qrCodeDataUrl: string;
}

export interface TotpVerifyResult {
  valid: boolean;
  step?: number;
}

function buildTotpInstance(username: string, secretBase32: string, issuer?: string): OTPAuth.TOTP {
  return new OTPAuth.TOTP({
    issuer: issuer || process.env.TOTP_ISSUER || 'Private Media Cloud',
    label: username,
    algorithm: 'SHA1', // Standard Authenticator app compatibility (Google Auth, Authy, 1Password)
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
}

/**
 * Generate a fresh 160-bit TOTP secret and locally render its QR code Data URL.
 * Secrets are NEVER sent to any external QR API.
 */
export async function generateTotpSetup(
  username: string,
  issuer?: string
): Promise<TotpSetupPayload> {
  const secretBytes = randomBytes(20);
  const secret = new OTPAuth.Secret({
    buffer: secretBytes.buffer.slice(
      secretBytes.byteOffset,
      secretBytes.byteOffset + secretBytes.byteLength
    ),
  });
  const secretBase32 = secret.base32;
  const totp = buildTotpInstance(username, secretBase32, issuer);
  const otpauthUri = totp.toString();

  const qrCodeDataUrl = await QRCode.toDataURL(otpauthUri, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 240,
    color: {
      dark: '#111827',
      light: '#FFFFFF',
    },
  });

  return {
    secretBase32,
    otpauthUri,
    qrCodeDataUrl,
  };
}

/**
 * Verify a 6-digit TOTP code with replay protection (rejecting any step <= lastUsedStep).
 */
export function verifyTotpCode(
  username: string,
  secretBase32: string,
  rawCode: string,
  lastUsedStep?: number | null,
  timestampMs = Date.now(),
  issuer?: string
): TotpVerifyResult {
  const normalizedCode = rawCode.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalizedCode)) {
    return { valid: false };
  }

  const totp = buildTotpInstance(username, secretBase32, issuer);
  const delta = totp.validate({
    token: normalizedCode,
    window: TOTP_WINDOW,
    timestamp: timestampMs,
  });

  if (delta === null) {
    return { valid: false };
  }

  const currentStep = Math.floor(timestampMs / 1000 / TOTP_PERIOD_SECONDS);
  const matchedStep = currentStep + delta;

  // Replay protection: prevent reusing the same or older TOTP code within the validity window
  if (typeof lastUsedStep === 'number' && matchedStep <= lastUsedStep) {
    return { valid: false };
  }

  return {
    valid: true,
    step: matchedStep,
  };
}

/**
 * Generate a TOTP code for a given timestamp (useful in deterministic unit tests).
 */
export function generateTotpTokenForTest(
  username: string,
  secretBase32: string,
  timestampMs = Date.now(),
  issuer?: string
): string {
  const totp = buildTotpInstance(username, secretBase32, issuer);
  return totp.generate({ timestamp: timestampMs });
}
