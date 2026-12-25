import { z } from 'zod';
import { config } from '../config/env.js';
import { normalizePhone } from '../utils/phone.js';

// Error messages are i18n keys: the frontend translates them (validation.*).

export const usernameSchema = z
  .string({ required_error: 'validation.required', invalid_type_error: 'validation.required' })
  .trim()
  .min(3, 'validation.usernameLength')
  .max(30, 'validation.usernameLength')
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'validation.usernameChars');

export const passwordSchema = z
  .string({ required_error: 'validation.required', invalid_type_error: 'validation.required' })
  .min(8, 'validation.passwordWeak')
  .superRefine((value, ctx) => {
    if (Buffer.byteLength(value, 'utf8') > 72) {
      ctx.addIssue({ code: 'custom', message: 'validation.passwordTooLong' });
      return;
    }
    if (!/[a-z]/.test(value) || !/[A-Z]/.test(value) || !/\d/.test(value)) {
      ctx.addIssue({ code: 'custom', message: 'validation.passwordWeak' });
    }
  });

export const emailSchema = z
  .string({ required_error: 'validation.required', invalid_type_error: 'validation.required' })
  .trim()
  .toLowerCase()
  .max(190, 'validation.email')
  .email('validation.email');

export const phoneSchema = z
  .string({ required_error: 'validation.required', invalid_type_error: 'validation.required' })
  .trim()
  .max(30, 'validation.phone')
  .transform((value, ctx) => {
    const normalized = normalizePhone(value, { allowInternational: config.validation.allowInternationalPhones });
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: 'validation.phone' });
      return z.NEVER;
    }
    return normalized;
  });

export const studentIdSchema = z
  .string({ required_error: 'validation.required', invalid_type_error: 'validation.required' })
  .trim()
  .max(20, 'validation.studentId')
  .refine((v) => config.validation.studentIdRegex.test(v), 'validation.studentId');

export const idSchema = z.coerce
  .number({ invalid_type_error: 'validation.invalidId' })
  .int('validation.invalidId')
  .positive('validation.invalidId')
  .max(Number.MAX_SAFE_INTEGER, 'validation.invalidId');

export const uuidSchema = z.string().uuid('validation.invalidId');

export const otpCodeSchema = z
  .string({ required_error: 'validation.otp' })
  .trim()
  .regex(new RegExp(`^\\d{${config.otp.length}}$`), 'validation.otp');

export const isoDateSchema = z
  .string({ required_error: 'validation.required', invalid_type_error: 'validation.required' })
  .datetime({ offset: true, message: 'validation.date' })
  .transform((v) => new Date(v));

/** Optional free text that is trimmed; empty string becomes null. */
export const optionalText = (max) =>
  z
    .string()
    .trim()
    .max(max, 'validation.tooLong')
    .nullish()
    .transform((v) => (v === undefined || v === null || v === '' ? null : v));

export const requiredText = (min, max) =>
  z
    .string({ required_error: 'validation.required', invalid_type_error: 'validation.required' })
    .trim()
    .min(min, 'validation.required')
    .max(max, 'validation.tooLong');

/** Reference to a file previously stored by the upload endpoint (never an arbitrary URL/path). */
export const uploadPathSchema = z
  .string()
  .regex(/^\/uploads\/(avatars|options|clubs|events|competitions)\/[a-f0-9]{32}\.(jpg|png|webp)$/, 'validation.imagePath')
  .nullish()
  .transform((v) => v ?? null);

export const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(60).optional()
});

export const booleanQuery = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1')
  .optional();
