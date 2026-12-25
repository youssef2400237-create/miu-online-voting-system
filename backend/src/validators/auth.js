import { z } from 'zod';
import { emailSchema, idSchema, otpCodeSchema, passwordSchema, phoneSchema, studentIdSchema, usernameSchema, uuidSchema } from './common.js';

export const registerBody = z
  .object({
    username: usernameSchema,
    password: passwordSchema,
    email: emailSchema,
    phone: phoneSchema,
    studentId: studentIdSchema,
    facultyId: idSchema
  })
  .strict();

export const verifyPhoneBody = z.object({ challengeId: uuidSchema, code: otpCodeSchema }).strict();

export const resendOtpBody = z.object({ challengeId: uuidSchema }).strict();

export const loginBody = z
  .object({
    identifier: z.string().trim().min(3, 'validation.required').max(190, 'validation.tooLong'),
    password: z.string().min(1, 'validation.required').max(200, 'validation.tooLong')
  })
  .strict();

export const forgotPasswordBody = z
  .object({ identifier: z.string().trim().min(3, 'validation.required').max(190, 'validation.tooLong') })
  .strict();

export const resetPasswordBody = z
  .object({ challengeId: uuidSchema, code: otpCodeSchema, newPassword: passwordSchema, confirmPassword: z.string() })
  .strict()
  .refine((v) => v.newPassword === v.confirmPassword, { path: ['confirmPassword'], message: 'validation.passwordMismatch' });

export const changePasswordRequestBody = z
  .object({
    currentPassword: z.string().min(1, 'validation.required').max(200, 'validation.tooLong'),
    newPassword: passwordSchema,
    confirmPassword: z.string()
  })
  .strict()
  .refine((v) => v.newPassword === v.confirmPassword, { path: ['confirmPassword'], message: 'validation.passwordMismatch' });

export const changePasswordConfirmBody = z.object({ challengeId: uuidSchema, code: otpCodeSchema }).strict();
