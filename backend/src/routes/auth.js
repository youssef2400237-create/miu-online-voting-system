import { Router } from 'express';
import { authenticate, optionalAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { loginIdentifierLimiter, loginLimiter, otpRequestLimiter, otpVerifyLimiter, passwordLimiter, registerLimiter } from '../middleware/rateLimit.js';
import * as c from '../controllers/authController.js';
import {
  changePasswordConfirmBody,
  changePasswordRequestBody,
  forgotPasswordBody,
  loginBody,
  registerBody,
  resendOtpBody,
  resetPasswordBody,
  verifyPhoneBody
} from '../validators/auth.js';

const r = Router();

r.post('/register', registerLimiter, validate({ body: registerBody }), c.register);
r.post('/verify-phone', otpVerifyLimiter, validate({ body: verifyPhoneBody }), c.verifyPhone);
r.post('/resend-otp', otpRequestLimiter, optionalAuth, validate({ body: resendOtpBody }), c.resendOtp);
r.post('/login', loginLimiter, validate({ body: loginBody }), loginIdentifierLimiter, c.login);
r.post('/logout', authenticate, c.logout);
r.get('/me', authenticate, c.me);
r.post('/forgot-password', otpRequestLimiter, validate({ body: forgotPasswordBody }), c.forgotPassword);
r.post('/reset-password', otpVerifyLimiter, validate({ body: resetPasswordBody }), c.resetPassword);
r.post('/change-password', authenticate, passwordLimiter, otpRequestLimiter, validate({ body: changePasswordRequestBody }), c.changePasswordRequest);
r.post('/change-password/verify', authenticate, passwordLimiter, otpVerifyLimiter, validate({ body: changePasswordConfirmBody }), c.changePasswordConfirm);

export default r;
