import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, '..', '..');

const bool = (fallback) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? fallback : ['true', '1', 'yes', 'on'].includes(v.toLowerCase())));

const int = (fallback, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? fallback : Number.parseInt(v, 10)))
    .refine((n) => Number.isInteger(n) && n >= min && n <= max, { message: `must be an integer between ${min} and ${max}` });

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: int(4000, 1, 65535),
  TRUST_PROXY: int(0, 0, 10),

  DB_HOST: z.string().default('127.0.0.1'),
  DB_PORT: int(3306, 1, 65535),
  DB_USER: z.string().default('root'),
  DB_PASSWORD: z.string().default(''),
  DB_NAME: z.string().default('miu_voting'),
  DB_CONNECTION_LIMIT: int(10, 1, 100),
  DB_SSL: bool(false),

  JWT_SECRET: z.string().optional(),
  OTP_SECRET: z.string().optional(),
  AUDIT_SECRET: z.string().optional(),
  SESSION_TTL_HOURS: int(12, 1, 24 * 30),
  BCRYPT_ROUNDS: int(12, 4, 15),

  COOKIE_NAME: z.string().default('miu_session'),
  COOKIE_SECURE: z.string().optional(),
  COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  COOKIE_DOMAIN: z.string().optional(),

  CORS_ORIGINS: z.string().default('http://localhost:5173,http://127.0.0.1:5173'),
  APP_TIMEZONE: z.string().default('Africa/Cairo'),

  STUDENT_ID_REGEX: z.string().default('^[0-9]{6,10}$'),
  ALLOW_INTERNATIONAL_PHONES: bool(false),

  OTP_LENGTH: int(6, 4, 8),
  OTP_TTL_SECONDS: int(300, 30, 3600),
  OTP_MAX_ATTEMPTS: int(5, 1, 10),
  OTP_RESEND_COOLDOWN_SECONDS: int(60, 0, 3600),
  OTP_MAX_PER_PHONE_PER_HOUR: int(6, 1, 100),
  PENDING_REGISTRATION_TTL_MINUTES: int(30, 5, 1440),

  SMS_PROVIDER: z.enum(['mock', 'twilio']).default('mock'),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_FROM_NUMBER: z.string().optional(),
  TWILIO_MESSAGING_SERVICE_SID: z.string().optional(),
  SMS_BRAND_NAME: z.string().default('MIU Voting'),

  UPLOAD_DIR: z.string().default('uploads'),
  UPLOAD_MAX_MB: int(2, 1, 20),

  RATE_LIMITS_ENABLED: bool(true),
  RATE_LIMIT_GLOBAL_MAX: int(600, 1),
  RATE_LIMIT_LOGIN_MAX: int(10, 1),
  RATE_LIMIT_LOGIN_IDENTIFIER_MAX: int(6, 1),
  RATE_LIMIT_REGISTER_MAX: int(10, 1),
  RATE_LIMIT_OTP_REQUEST_MAX: int(12, 1),
  RATE_LIMIT_OTP_VERIFY_MAX: int(40, 1),
  RATE_LIMIT_PASSWORD_MAX: int(10, 1),
  RATE_LIMIT_VOTE_MAX: int(30, 1),
  RATE_LIMIT_ADMIN_MAX: int(900, 1),

  SCHEDULER_ENABLED: bool(true),
  SCHEDULER_CRON: z.string().default('* * * * *'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info')
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  throw new Error(`Invalid environment configuration:\n${lines}`);
}
const env = parsed.data;
const isProd = env.NODE_ENV === 'production';

// Development only: secrets that were not configured are generated once and kept in
// backend/.dev-secrets.json (git-ignored) so sessions and the audit hash chain survive restarts.
// Nothing is hardcoded in the source, and production never uses this file.
const devSecretsFile = path.join(backendRoot, '.dev-secrets.json');
function devSecret(name) {
  let store = {};
  try {
    store = JSON.parse(fs.readFileSync(devSecretsFile, 'utf8'));
  } catch {
    store = {};
  }
  if (!store[name]) {
    store[name] = crypto.randomBytes(48).toString('hex');
    try {
      fs.writeFileSync(devSecretsFile, JSON.stringify(store, null, 2), { mode: 0o600 });
    } catch {
      /* read-only checkout: fall back to a per-process secret */
    }
  }
  return store[name];
}

function secret(name, value) {
  if (value && value.length >= 32) return value;
  if (value && value.length < 32) throw new Error(`${name} must be at least 32 characters long.`);
  if (isProd) {
    throw new Error(`${name} is required in production (generate one with: node -e "console.log(require('crypto').randomBytes(48).toString('hex'))").`);
  }
  if (env.NODE_ENV === 'test') return crypto.randomBytes(48).toString('hex');
  return devSecret(name);
}

const jwtSecret = secret('JWT_SECRET', env.JWT_SECRET);
const otpSecret = secret('OTP_SECRET', env.OTP_SECRET);
const auditSecret = secret('AUDIT_SECRET', env.AUDIT_SECRET);

if (isProd && env.SMS_PROVIDER === 'mock') {
  throw new Error('SMS_PROVIDER=mock is a development-only adapter and is refused in production. Configure SMS_PROVIDER=twilio.');
}
if (env.SMS_PROVIDER === 'twilio') {
  const missing = [];
  if (!env.TWILIO_ACCOUNT_SID) missing.push('TWILIO_ACCOUNT_SID');
  if (!env.TWILIO_AUTH_TOKEN) missing.push('TWILIO_AUTH_TOKEN');
  if (!env.TWILIO_FROM_NUMBER && !env.TWILIO_MESSAGING_SERVICE_SID) missing.push('TWILIO_FROM_NUMBER or TWILIO_MESSAGING_SERVICE_SID');
  if (missing.length) throw new Error(`SMS_PROVIDER=twilio requires: ${missing.join(', ')}`);
}

let studentIdRegex;
try {
  studentIdRegex = new RegExp(env.STUDENT_ID_REGEX);
} catch {
  throw new Error('STUDENT_ID_REGEX is not a valid regular expression.');
}

const cookieSecure = env.COOKIE_SECURE === undefined || env.COOKIE_SECURE === '' ? isProd : ['true', '1', 'yes'].includes(env.COOKIE_SECURE.toLowerCase());
if (env.COOKIE_SAMESITE === 'none' && !cookieSecure) {
  throw new Error('COOKIE_SAMESITE=none requires COOKIE_SECURE=true (browsers reject insecure SameSite=None cookies).');
}

const uploadRoot = path.isAbsolute(env.UPLOAD_DIR) ? env.UPLOAD_DIR : path.resolve(backendRoot, env.UPLOAD_DIR);

export const config = Object.freeze({
  env: env.NODE_ENV,
  isProd,
  isTest: env.NODE_ENV === 'test',
  port: env.PORT,
  trustProxy: env.TRUST_PROXY,
  backendRoot,
  timezone: env.APP_TIMEZONE,
  corsOrigins: env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
  db: {
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    connectionLimit: env.DB_CONNECTION_LIMIT,
    ssl: env.DB_SSL
  },
  auth: {
    jwtSecret,
    otpSecret,
    auditSecret,
    sessionTtlHours: env.SESSION_TTL_HOURS,
    bcryptRounds: env.BCRYPT_ROUNDS,
    cookie: {
      name: env.COOKIE_NAME,
      secure: cookieSecure,
      sameSite: env.COOKIE_SAMESITE,
      domain: env.COOKIE_DOMAIN || undefined
    }
  },
  validation: {
    studentIdRegex,
    studentIdPattern: env.STUDENT_ID_REGEX,
    allowInternationalPhones: env.ALLOW_INTERNATIONAL_PHONES
  },
  otp: {
    length: env.OTP_LENGTH,
    ttlSeconds: env.OTP_TTL_SECONDS,
    maxAttempts: env.OTP_MAX_ATTEMPTS,
    resendCooldownSeconds: env.OTP_RESEND_COOLDOWN_SECONDS,
    maxPerPhonePerHour: env.OTP_MAX_PER_PHONE_PER_HOUR,
    pendingRegistrationTtlMinutes: env.PENDING_REGISTRATION_TTL_MINUTES
  },
  sms: {
    provider: env.SMS_PROVIDER,
    brand: env.SMS_BRAND_NAME,
    twilio: {
      accountSid: env.TWILIO_ACCOUNT_SID,
      authToken: env.TWILIO_AUTH_TOKEN,
      fromNumber: env.TWILIO_FROM_NUMBER,
      messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID
    }
  },
  uploads: {
    root: uploadRoot,
    urlPrefix: '/uploads',
    maxBytes: env.UPLOAD_MAX_MB * 1024 * 1024
  },
  rateLimit: {
    enabled: env.RATE_LIMITS_ENABLED,
    global: env.RATE_LIMIT_GLOBAL_MAX,
    login: env.RATE_LIMIT_LOGIN_MAX,
    loginIdentifier: env.RATE_LIMIT_LOGIN_IDENTIFIER_MAX,
    register: env.RATE_LIMIT_REGISTER_MAX,
    otpRequest: env.RATE_LIMIT_OTP_REQUEST_MAX,
    otpVerify: env.RATE_LIMIT_OTP_VERIFY_MAX,
    password: env.RATE_LIMIT_PASSWORD_MAX,
    vote: env.RATE_LIMIT_VOTE_MAX,
    admin: env.RATE_LIMIT_ADMIN_MAX
  },
  scheduler: { enabled: env.SCHEDULER_ENABLED, cron: env.SCHEDULER_CRON },
  logLevel: env.LOG_LEVEL
});
