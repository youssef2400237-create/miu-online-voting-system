import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { config } from '../config/env.js';

function build({ windowMs, max, keyGenerator, skipSuccessfulRequests = false, code = 'rate_limited' }) {
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests,
    skip: () => !config.rateLimit.enabled,
    keyGenerator,
    handler: (req, res) => {
      const retryAfter = Math.ceil(windowMs / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        success: false,
        error: { code, message: 'Too many requests. Please try again later.', details: { retryAfterSeconds: retryAfter } }
      });
    }
  });
}

const MIN = 60 * 1000;
const ip = (req) => ipKeyGenerator(req.ip);
const userOrIp = (req) => (req.user ? `u:${req.user.id}` : `ip:${ip(req)}`);

export const globalLimiter = build({ windowMs: 15 * MIN, max: config.rateLimit.global, keyGenerator: ip });
export const adminLimiter = build({ windowMs: 15 * MIN, max: config.rateLimit.admin, keyGenerator: userOrIp });

export const loginLimiter = build({
  windowMs: 15 * MIN,
  max: config.rateLimit.login,
  keyGenerator: ip,
  skipSuccessfulRequests: true,
  code: 'login_rate_limited'
});

/** Per (ip + account identifier) so one attacker cannot hammer a single account. */
export const loginIdentifierLimiter = build({
  windowMs: 15 * MIN,
  max: config.rateLimit.loginIdentifier,
  keyGenerator: (req) => `${ip(req)}|${String(req.body?.identifier ?? '').toLowerCase().slice(0, 190)}`,
  skipSuccessfulRequests: true,
  code: 'login_rate_limited'
});

export const registerLimiter = build({ windowMs: 60 * MIN, max: config.rateLimit.register, keyGenerator: ip });
export const otpRequestLimiter = build({ windowMs: 60 * MIN, max: config.rateLimit.otpRequest, keyGenerator: userOrIp, code: 'otp_rate_limited' });
export const otpVerifyLimiter = build({ windowMs: 15 * MIN, max: config.rateLimit.otpVerify, keyGenerator: userOrIp, code: 'otp_rate_limited' });
export const passwordLimiter = build({ windowMs: 60 * MIN, max: config.rateLimit.password, keyGenerator: userOrIp });
export const voteLimiter = build({ windowMs: 15 * MIN, max: config.rateLimit.vote, keyGenerator: userOrIp });
