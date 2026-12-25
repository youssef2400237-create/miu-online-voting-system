import crypto from 'node:crypto';
import { config } from '../config/env.js';
import { forbidden, unauthorized } from '../utils/errors.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { loadSession, verifyToken } from '../services/sessionService.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function csrfMatches(expected, provided) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function resolveAuth(req) {
  const token = req.cookies?.[config.auth.cookie.name];
  if (!token) return null;
  let payload;
  try {
    payload = verifyToken(token);
  } catch {
    return null;
  }
  const live = await loadSession(payload.jti);
  if (!live || String(live.user.id) !== String(payload.sub)) return null;
  return { ...live, csrf: payload.csrf };
}

/**
 * Requires a valid session cookie. State-changing requests must also present the
 * session's CSRF token in the X-CSRF-Token header (double protection on top of
 * SameSite cookies and the strict CORS allow-list).
 */
export const authenticate = asyncHandler(async (req, _res, next) => {
  const auth = await resolveAuth(req);
  if (!auth) throw unauthorized();
  if (!SAFE_METHODS.has(req.method) && !csrfMatches(auth.csrf, req.get('x-csrf-token'))) {
    throw forbidden('csrf_invalid', 'Missing or invalid CSRF token.');
  }
  req.user = auth.user;
  req.sessionId = auth.sessionId;
  req.csrfToken = auth.csrf;
  next();
});

/** Never fails: attaches req.user when a valid session exists. */
export const optionalAuth = asyncHandler(async (req, _res, next) => {
  const auth = await resolveAuth(req);
  if (auth) {
    req.user = auth.user;
    req.sessionId = auth.sessionId;
    req.csrfToken = auth.csrf;
  }
  next();
});

/** Backend-enforced role check. Always mount after `authenticate`. */
export const requireRoles =
  (...roles) =>
  (req, _res, next) => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) return next(forbidden('forbidden_role'));
    return next();
  };

export const requireAdmin = requireRoles('admin');
export const requireStaff = requireRoles('admin', 'club_manager');
export const requireVoterRole = requireRoles('student', 'club_manager');
