import { ok, created } from '../utils/response.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import * as auth from '../services/authService.js';
import { cookieOptions } from '../services/sessionService.js';
import { getUserProfile } from '../services/userService.js';
import { config } from '../config/env.js';
import { ctx } from './helpers.js';

export const register = asyncHandler(async (req, res) => {
  const challenge = await auth.registerUser(req.body, ctx(req));
  created(res, challenge);
});

export const verifyPhone = asyncHandler(async (req, res) => {
  ok(res, await auth.verifyRegistration(req.body));
});

export const resendOtp = asyncHandler(async (req, res) => {
  ok(res, await auth.resendOtp(req.body, { ...ctx(req), userId: req.user?.id ?? null }));
});

export const login = asyncHandler(async (req, res) => {
  const session = await auth.login(req.body, { ip: req.ip, userAgent: req.get('user-agent') });
  res.cookie(config.auth.cookie.name, session.token, cookieOptions());
  const user = await getUserProfile(session.userId);
  ok(res, { user, csrfToken: session.csrf });
});

export const logout = asyncHandler(async (req, res) => {
  await auth.logout(req.sessionId);
  res.clearCookie(config.auth.cookie.name, { ...cookieOptions(), maxAge: undefined });
  ok(res, { loggedOut: true });
});

/** Also returns the CSRF token so a page reload can resume the session. */
export const me = asyncHandler(async (req, res) => {
  ok(res, { user: await getUserProfile(req.user.id), csrfToken: req.csrfToken });
});

export const forgotPassword = asyncHandler(async (req, res) => {
  ok(res, await auth.forgotPassword(req.body, ctx(req)));
});

export const resetPassword = asyncHandler(async (req, res) => {
  ok(res, await auth.resetPassword(req.body));
});

export const changePasswordRequest = asyncHandler(async (req, res) => {
  ok(res, await auth.requestPasswordChange(req.user, req.body, ctx(req)));
});

export const changePasswordConfirm = asyncHandler(async (req, res) => {
  ok(res, await auth.confirmPasswordChange(req.user, req.sessionId, req.body));
});
