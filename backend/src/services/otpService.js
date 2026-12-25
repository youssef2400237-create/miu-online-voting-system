import { config } from '../config/env.js';
import { pool, query, queryOne } from '../config/db.js';
import { generateOtp, hashOtp, safeEqualHex, uuid } from '../utils/crypto.js';
import { badRequest, tooMany } from '../utils/errors.js';
import { maskPhone } from '../utils/phone.js';
import { otpMessage, sendSms } from './sms/index.js';

const invalidOtp = (details) => badRequest('otp_invalid', 'The verification code is incorrect or no longer valid.', details);

/**
 * Creates a one-time-password challenge and sends the code by SMS.
 *
 * Security properties
 *  - code from crypto.randomInt, stored only as HMAC-SHA256(secret, challengeId:code)
 *  - bound to a purpose and to its subject (user / pending registration / event / competition)
 *  - older active challenges for the same subject+purpose are invalidated
 *  - resend cooldown and a per-phone hourly cap protect against SMS abuse / provider cost
 *  - the code is never returned by this function or any API
 */
export async function createChallenge({
  purpose,
  userId = null,
  pendingRegistrationId = null,
  eventId = null,
  competitionId = null,
  phone,
  payloadHash = null,
  ip = null
}) {
  const subject = [userId, pendingRegistrationId, eventId, competitionId];
  const subjectSql = 'user_id <=> ? AND pending_registration_id <=> ? AND event_id <=> ? AND competition_id <=> ?';

  const latest = await queryOne(
    `SELECT TIMESTAMPDIFF(MICROSECOND, UTC_TIMESTAMP(3), resend_available_at) / 1000000 AS wait
       FROM otp_challenges
      WHERE purpose = ? AND ${subjectSql} AND consumed_at IS NULL AND invalidated_at IS NULL
      ORDER BY created_at DESC LIMIT 1`,
    [purpose, ...subject]
  );
  if (latest && Number(latest.wait) > 0) {
    throw tooMany('otp_cooldown', 'Please wait before requesting another code.', {
      retryAfterSeconds: Math.ceil(Number(latest.wait))
    });
  }

  const recent = await queryOne(
    `SELECT COUNT(*) AS n FROM otp_challenges WHERE phone = ? AND created_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 HOUR)`,
    [phone]
  );
  if (Number(recent.n) >= config.otp.maxPerPhonePerHour) {
    throw tooMany('otp_rate_limited', 'Too many verification codes were requested for this phone number. Try again later.', {
      retryAfterSeconds: 3600
    });
  }

  await query(
    `UPDATE otp_challenges SET invalidated_at = UTC_TIMESTAMP(3)
      WHERE purpose = ? AND ${subjectSql} AND consumed_at IS NULL AND invalidated_at IS NULL`,
    [purpose, ...subject]
  );

  const id = uuid();
  const code = generateOtp();
  await query(
    `INSERT INTO otp_challenges
       (id, purpose, user_id, pending_registration_id, event_id, competition_id, phone, code_hash, payload_hash,
        max_attempts, expires_at, resend_available_at, request_ip)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
             DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? SECOND),
             DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? SECOND), ?)`,
    [
      id,
      purpose,
      userId,
      pendingRegistrationId,
      eventId,
      competitionId,
      phone,
      hashOtp(id, code),
      payloadHash,
      config.otp.maxAttempts,
      config.otp.ttlSeconds,
      config.otp.resendCooldownSeconds,
      ip ? String(ip).slice(0, 64) : null
    ]
  );

  try {
    await sendSms({ to: phone, body: otpMessage(code, Math.ceil(config.otp.ttlSeconds / 60)) });
  } catch (err) {
    await query('UPDATE otp_challenges SET invalidated_at = UTC_TIMESTAMP(3) WHERE id = ?', [id]);
    throw err;
  }

  const row = await queryOne('SELECT expires_at, resend_available_at FROM otp_challenges WHERE id = ?', [id]);
  return {
    challengeId: id,
    expiresAt: row.expires_at,
    resendAvailableAt: row.resend_available_at,
    ttlSeconds: config.otp.ttlSeconds,
    maskedPhone: maskPhone(phone)
  };
}

/**
 * Verifies a code. Every call that reaches the comparison burns one attempt atomically
 * (so parallel guessing cannot exceed max_attempts). Returns the challenge row; the caller
 * must consume it with consumeChallenge() inside the transaction that applies the action.
 */
export async function verifyChallenge({ challengeId, code, purpose, userId = null, eventId = null, competitionId = null }) {
  const row = await queryOne('SELECT * FROM otp_challenges WHERE id = ?', [challengeId]);
  if (!row || row.purpose !== purpose) throw invalidOtp();
  if (userId !== null && row.user_id !== userId) throw invalidOtp();
  if (eventId !== null && row.event_id !== eventId) throw invalidOtp();
  if (competitionId !== null && row.competition_id !== competitionId) throw invalidOtp();
  if (row.consumed_at || row.invalidated_at) throw invalidOtp();

  const [result] = await pool.execute(
    `UPDATE otp_challenges SET attempts = attempts + 1
      WHERE id = ? AND consumed_at IS NULL AND invalidated_at IS NULL
        AND attempts < max_attempts AND expires_at > UTC_TIMESTAMP(3)`,
    [challengeId]
  );
  if (result.affectedRows !== 1) {
    const fresh = await queryOne(
      'SELECT attempts, max_attempts, expires_at > UTC_TIMESTAMP(3) AS live FROM otp_challenges WHERE id = ?',
      [challengeId]
    );
    if (fresh && !Number(fresh.live)) throw badRequest('otp_expired', 'The verification code has expired. Request a new one.');
    if (fresh && fresh.attempts >= fresh.max_attempts) {
      throw tooMany('otp_attempts_exceeded', 'Too many incorrect attempts. Request a new code.');
    }
    throw invalidOtp();
  }

  const expected = hashOtp(row.id, String(code));
  if (!safeEqualHex(expected, row.code_hash)) {
    const remaining = Math.max(row.max_attempts - (row.attempts + 1), 0);
    if (remaining === 0) {
      await query('UPDATE otp_challenges SET invalidated_at = UTC_TIMESTAMP(3) WHERE id = ?', [challengeId]);
    }
    throw invalidOtp({ attemptsRemaining: remaining });
  }
  return row;
}

/** Marks the challenge used. Run inside the transaction that applies the guarded action. */
export async function consumeChallenge(conn, challengeId) {
  const [result] = await conn.execute(
    `UPDATE otp_challenges SET consumed_at = UTC_TIMESTAMP(3)
      WHERE id = ? AND consumed_at IS NULL AND invalidated_at IS NULL AND expires_at > UTC_TIMESTAMP(3)`,
    [challengeId]
  );
  if (result.affectedRows !== 1) throw invalidOtp();
}

/** Housekeeping used by the scheduler. */
export async function purgeExpiredSecurityData() {
  const [a] = await pool.execute('DELETE FROM pending_registrations WHERE expires_at < UTC_TIMESTAMP(3)');
  const [b] = await pool.execute('DELETE FROM otp_challenges WHERE expires_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 DAY)');
  const [c] = await pool.execute('DELETE FROM auth_sessions WHERE expires_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 7 DAY)');
  return { pendingRegistrations: a.affectedRows, otpChallenges: b.affectedRows, sessions: c.affectedRows };
}
