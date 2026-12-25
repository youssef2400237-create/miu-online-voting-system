/**
 * Application error. `code` is a stable machine-readable identifier the frontend
 * translates (errors.<code>); `message` is an English fallback.
 */
export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message || code);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (code, message, details) => new AppError(400, code, message, details);
export const unauthorized = (code = 'unauthorized', message = 'Authentication required.') => new AppError(401, code, message);
export const forbidden = (code = 'forbidden', message = 'You do not have permission to perform this action.', details) =>
  new AppError(403, code, message, details);
export const notFound = (code = 'not_found', message = 'The requested resource was not found.') => new AppError(404, code, message);
export const conflict = (code = 'conflict', message = 'The request conflicts with the current state.', details) =>
  new AppError(409, code, message, details);
export const tooMany = (code = 'rate_limited', message = 'Too many requests. Please try again later.', details) =>
  new AppError(429, code, message, details);
