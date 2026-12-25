import bcrypt from 'bcryptjs';
import { config } from '../config/env.js';
import { isDuplicateError, query, queryOne, withTransaction } from '../config/db.js';
import { uuid } from '../utils/crypto.js';
import { AppError, badRequest, conflict, forbidden, unauthorized } from '../utils/errors.js';
import { consumeChallenge, createChallenge, verifyChallenge } from './otpService.js';
import { createSession, revokeSession, revokeUserSessions } from './sessionService.js';

// A real bcrypt hash of a random string, used to keep response timing similar when the account does not exist.
const DUMMY_HASH = bcrypt.hashSync(uuid(), 4);

const hashPassword = (password) => bcrypt.hash(password, config.auth.bcryptRounds);

const registrationUnavailable = () =>
  conflict('registration_unavailable', 'We could not create an account with these details. Please check them or sign in if you already have an account.');

// ---------------------------------------------------------------- registration

export async function registerUser(input, { ip } = {}) {
  const faculty = await queryOne('SELECT id FROM faculties WHERE id = ? AND is_active = 1', [input.facultyId]);
  if (!faculty) throw badRequest('validation_error', 'Validation failed.', [{ field: 'facultyId', message: 'validation.faculty' }]);

  // Duplicate checks are deliberately generic: they never say WHICH field is taken.
  const existing = await queryOne(
    `SELECT id FROM users
      WHERE username = ? OR email = ? OR phone = ? OR student_id = ? LIMIT 1`,
    [input.username, input.email, input.phone, input.studentId]
  );
  if (existing) throw registrationUnavailable();

  const passwordHash = await hashPassword(input.password);
  const pendingId = uuid();

  // A newer attempt replaces older unverified attempts that reuse any of the same identifiers.
  await query(
    'DELETE FROM pending_registrations WHERE username = ? OR email = ? OR phone = ? OR student_id = ?',
    [input.username, input.email, input.phone, input.studentId]
  );
  await query(
    `INSERT INTO pending_registrations (id, username, email, phone, student_id, faculty_id, password_hash, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE))`,
    [pendingId, input.username, input.email, input.phone, input.studentId, input.facultyId, passwordHash, config.otp.pendingRegistrationTtlMinutes]
  );

  try {
    return await createChallenge({ purpose: 'register', pendingRegistrationId: pendingId, phone: input.phone, ip });
  } catch (err) {
    await query('DELETE FROM pending_registrations WHERE id = ?', [pendingId]);
    throw err;
  }
}

export async function verifyRegistration({ challengeId, code }) {
  const challenge = await verifyChallenge({ challengeId, code, purpose: 'register' });
  if (!challenge.pending_registration_id) throw badRequest('otp_invalid', 'The verification code is incorrect or no longer valid.');

  try {
    await withTransaction(async (conn) => {
      const [pendingRows] = await conn.execute(
        'SELECT * FROM pending_registrations WHERE id = ? AND expires_at > UTC_TIMESTAMP(3) FOR UPDATE',
        [challenge.pending_registration_id]
      );
      const pending = pendingRows[0];
      if (!pending) throw new AppError(410, 'registration_expired', 'This registration has expired. Please register again.');

      await consumeChallenge(conn, challengeId);
      await conn.execute(
        `INSERT INTO users (username, email, phone, student_id, faculty_id, password_hash, role, phone_verified_at, password_changed_at)
         VALUES (?, ?, ?, ?, ?, ?, 'student', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
        [pending.username, pending.email, pending.phone, pending.student_id, pending.faculty_id, pending.password_hash]
      );
      await conn.execute('DELETE FROM pending_registrations WHERE id = ?', [pending.id]);
    });
  } catch (err) {
    if (isDuplicateError(err)) throw registrationUnavailable();
    throw err;
  }
  return { verified: true };
}

const RESENDABLE = new Set(['register', 'password_reset', 'password_change']);

/**
 * Issues a fresh code for an earlier challenge (registration, password reset, password change).
 * The previous challenge is invalidated by createChallenge().
 */
export async function resendOtp({ challengeId }, { ip, userId = null } = {}) {
  const old = await queryOne('SELECT * FROM otp_challenges WHERE id = ?', [challengeId]);
  if (!old || !RESENDABLE.has(old.purpose) || old.consumed_at) {
    throw badRequest('otp_invalid', 'This verification request is no longer valid. Please start again.');
  }
  if (old.purpose === 'password_change' && old.user_id !== userId) throw forbidden();

  if (old.purpose === 'register') {
    const pending = await queryOne('SELECT id FROM pending_registrations WHERE id = ? AND expires_at > UTC_TIMESTAMP(3)', [old.pending_registration_id]);
    if (!pending) throw new AppError(410, 'registration_expired', 'This registration has expired. Please register again.');
  }
  return createChallenge({
    purpose: old.purpose,
    userId: old.user_id,
    pendingRegistrationId: old.pending_registration_id,
    phone: old.phone,
    payloadHash: old.payload_hash,
    ip
  });
}

// ----------------------------------------------------------------- login/logout

export async function login({ identifier, password }, { ip, userAgent } = {}) {
  const user = await queryOne(
    `SELECT id, password_hash, is_active, phone_verified_at, deleted_at
       FROM users WHERE (username = ? OR email = ?) LIMIT 1`,
    [identifier, identifier.toLowerCase()]
  );
  const passwordOk = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !passwordOk || user.deleted_at || !user.phone_verified_at) {
    throw unauthorized('invalid_credentials', 'Incorrect username/email or password.');
  }
  if (!user.is_active) throw forbidden('account_disabled', 'This account has been deactivated. Contact the administration.');

  await query('UPDATE users SET last_login_at = UTC_TIMESTAMP(3) WHERE id = ?', [user.id]);
  const session = await createSession(user.id, { ip, userAgent });
  return { userId: user.id, ...session };
}

export const logout = (sessionId) => revokeSession(sessionId);
export const logoutEverywhere = (userId) => revokeUserSessions(userId);

// -------------------------------------------------------------- password reset

/**
 * Always answers the same way whether or not the account exists (no account enumeration).
 * For unknown accounts a decoy challenge id is returned; verifying it fails like a wrong code.
 */
export async function forgotPassword({ identifier }, { ip } = {}) {
  const user = await queryOne(
    `SELECT id, phone FROM users
      WHERE (username = ? OR email = ?) AND is_active = 1 AND deleted_at IS NULL AND phone IS NOT NULL LIMIT 1`,
    [identifier, identifier.toLowerCase()]
  );
  const generic = (challengeId) => ({ challengeId, ttlSeconds: config.otp.ttlSeconds });
  if (!user) return generic(uuid());
  try {
    const challenge = await createChallenge({ purpose: 'password_reset', userId: user.id, phone: user.phone, ip });
    return generic(challenge.challengeId);
  } catch (err) {
    // Cooldown/rate limits would reveal that the account exists; answer generically instead.
    if (err instanceof AppError && err.status === 429) return generic(uuid());
    throw err;
  }
}

export async function resetPassword({ challengeId, code, newPassword }) {
  const challenge = await verifyChallenge({ challengeId, code, purpose: 'password_reset' });
  const hash = await hashPassword(newPassword);
  await withTransaction(async (conn) => {
    await consumeChallenge(conn, challengeId);
    await conn.execute('UPDATE users SET password_hash = ?, password_changed_at = UTC_TIMESTAMP(3) WHERE id = ?', [hash, challenge.user_id]);
    await revokeUserSessions(challenge.user_id, null, conn);
  });
  return { reset: true };
}

// ------------------------------------------------------------- password change

/** Step 1: validate the current password, store the NEW password hash with the challenge, text the code. */
export async function requestPasswordChange(user, { currentPassword, newPassword }, { ip } = {}) {
  const row = await queryOne('SELECT password_hash, phone FROM users WHERE id = ?', [user.id]);
  if (!row || !(await bcrypt.compare(currentPassword, row.password_hash))) {
    throw unauthorized('invalid_credentials', 'Your current password is incorrect.');
  }
  if (await bcrypt.compare(newPassword, row.password_hash)) {
    throw badRequest('password_unchanged', 'The new password must be different from the current one.');
  }
  const payloadHash = await hashPassword(newPassword);
  return createChallenge({ purpose: 'password_change', userId: user.id, phone: row.phone, payloadHash, ip });
}

/** Step 2: verify the code, apply the stored hash, revoke every other session. */
export async function confirmPasswordChange(user, sessionId, { challengeId, code }) {
  const challenge = await verifyChallenge({ challengeId, code, purpose: 'password_change', userId: user.id });
  if (!challenge.payload_hash) throw badRequest('otp_invalid', 'The verification code is incorrect or no longer valid.');
  await withTransaction(async (conn) => {
    await consumeChallenge(conn, challengeId);
    await conn.execute('UPDATE users SET password_hash = ?, password_changed_at = UTC_TIMESTAMP(3) WHERE id = ?', [challenge.payload_hash, user.id]);
    await revokeUserSessions(user.id, sessionId, conn);
  });
  return { changed: true };
}
