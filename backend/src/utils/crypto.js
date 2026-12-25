import crypto from 'node:crypto';
import { config } from '../config/env.js';

export const uuid = () => crypto.randomUUID();

/** Cryptographically secure numeric one-time code, zero padded. */
export function generateOtp(length = config.otp.length) {
  return String(crypto.randomInt(0, 10 ** length)).padStart(length, '0');
}

export function hmacHex(secret, data) {
  return crypto.createHmac('sha256', secret).update(data).digest('hex');
}

/** HMAC of the code bound to the challenge id; the code itself is never stored. */
export function hashOtp(challengeId, code) {
  return hmacHex(config.auth.otpSecret, `${challengeId}:${code}`);
}

export function safeEqualHex(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

const RECEIPT_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Opaque public vote receipt like VOT-7K3M9QX2AB (14 chars). Unrelated to the chosen option. */
export function generateReceiptCode() {
  let out = 'VOT-';
  for (let i = 0; i < 10; i += 1) out += RECEIPT_ALPHABET[crypto.randomInt(0, RECEIPT_ALPHABET.length)];
  return out;
}

export const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
