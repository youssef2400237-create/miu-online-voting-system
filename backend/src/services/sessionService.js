import jwt from 'jsonwebtoken';
import { config } from '../config/env.js';
import { query, queryOne, toSqlDate } from '../config/db.js';
import { randomToken, uuid } from '../utils/crypto.js';
import { sqlToDate } from '../utils/response.js';

const ISSUER = 'miu-voting';

/**
 * Creates a server-side session row and the signed JWT that points to it.
 * The JWT carries only the session id and a CSRF token; whether the session is still
 * valid (not revoked, user still active) is always decided from the database.
 */
export async function createSession(userId, { ip, userAgent } = {}) {
  const id = uuid();
  const csrf = randomToken(24);
  const expiresAt = new Date(Date.now() + config.auth.sessionTtlHours * 3600 * 1000);
  await query(
    'INSERT INTO auth_sessions (id, user_id, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?)',
    [id, userId, toSqlDate(expiresAt), ip ? String(ip).slice(0, 64) : null, userAgent ? String(userAgent).slice(0, 255) : null]
  );
  const token = jwt.sign({ csrf }, config.auth.jwtSecret, {
    algorithm: 'HS256',
    issuer: ISSUER,
    subject: String(userId),
    jwtid: id,
    expiresIn: `${config.auth.sessionTtlHours}h`
  });
  return { token, csrf, sessionId: id, expiresAt };
}

export function verifyToken(token) {
  return jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'], issuer: ISSUER });
}

/** Returns { session, user } when the session is live, otherwise null. */
export async function loadSession(sessionId) {
  const row = await queryOne(
    `SELECT s.id AS session_id, s.expires_at, s.revoked_at,
            u.id, u.username, u.email, u.phone, u.student_id, u.faculty_id, u.role, u.avatar_path,
            u.is_active, u.phone_verified_at, u.deleted_at
       FROM auth_sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.id = ?`,
    [sessionId]
  );
  if (!row || row.revoked_at || row.deleted_at || !row.is_active || !row.phone_verified_at) return null;
  if (sqlToDate(row.expires_at).getTime() <= Date.now()) return null;
  return {
    sessionId: row.session_id,
    user: {
      id: row.id,
      username: row.username,
      email: row.email,
      phone: row.phone,
      studentId: row.student_id,
      facultyId: row.faculty_id,
      role: row.role,
      avatarPath: row.avatar_path
    }
  };
}

export async function revokeSession(sessionId) {
  await query('UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3) WHERE id = ? AND revoked_at IS NULL', [sessionId]);
}

/** Revokes all of a user's sessions, optionally keeping one (the current session). */
export async function revokeUserSessions(userId, exceptSessionId = null, conn) {
  const sql = exceptSessionId
    ? 'UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND revoked_at IS NULL AND id <> ?'
    : 'UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND revoked_at IS NULL';
  await query(sql, exceptSessionId ? [userId, exceptSessionId] : [userId], conn);
}

export function cookieOptions() {
  const { cookie } = config.auth;
  return {
    httpOnly: true,
    secure: cookie.secure,
    sameSite: cookie.sameSite,
    domain: cookie.domain,
    path: '/',
    maxAge: config.auth.sessionTtlHours * 3600 * 1000
  };
}
