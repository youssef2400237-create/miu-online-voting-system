import multer from 'multer';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export function notFoundHandler(req, _res, next) {
  next(new AppError(404, 'route_not_found', `Route ${req.method} ${req.path} does not exist.`));
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  let status = 500;
  let code = 'internal_error';
  let message = 'An unexpected error occurred.';
  let details;

  if (err instanceof AppError) {
    status = err.status;
    code = err.code;
    message = err.message;
    details = err.details;
  } else if (err instanceof multer.MulterError) {
    status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    code = err.code === 'LIMIT_FILE_SIZE' ? 'file_too_large' : 'invalid_upload';
    message = err.code === 'LIMIT_FILE_SIZE' ? `File exceeds the ${config.uploads.maxBytes / 1024 / 1024} MB limit.` : 'Invalid upload.';
  } else if (err?.type === 'entity.parse.failed') {
    status = 400;
    code = 'invalid_json';
    message = 'Request body is not valid JSON.';
  } else if (err?.type === 'entity.too.large') {
    status = 413;
    code = 'payload_too_large';
    message = 'Request body is too large.';
  } else if (err?.name === 'JsonWebTokenError' || err?.name === 'TokenExpiredError') {
    status = 401;
    code = 'unauthorized';
    message = 'Authentication required.';
  } else if (Number.isInteger(err?.status) && err.status >= 400 && err.status < 500) {
    // client errors raised by Express/serve-static/body-parser (http-errors)
    status = err.status;
    code = err.status === 404 ? 'not_found' : 'bad_request';
    message = err.status === 404 ? 'The requested resource was not found.' : 'The request could not be processed.';
  } else if (err?.code === 'ER_DUP_ENTRY') {
    status = 409;
    code = 'conflict';
    message = 'The request conflicts with existing data.';
  }

  if (status >= 500) {
    logger.error('Unhandled error', { method: req.method, path: req.path, error: err });
  }

  const body = { success: false, error: { code, message } };
  if (details !== undefined) body.error.details = details;
  // Stack traces and SQL messages are never sent to clients.
  if (!config.isProd && status >= 500 && err?.stack) body.error.debug = String(err.message);
  res.status(status).json(body);
}
