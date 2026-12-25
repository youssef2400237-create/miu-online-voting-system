import { ZodError } from 'zod';
import { AppError } from '../utils/errors.js';

export function toIssues(error) {
  return error.issues.map((issue) => ({
    field: issue.path.join('.') || '_',
    message: issue.message,
    code: issue.code
  }));
}

/**
 * validate({ body, query, params }) parses with zod schemas and replaces the request
 * parts with the parsed (stripped, coerced) values. Body schemas are `.strict()`, so
 * unexpected keys are rejected - this is the mass-assignment protection.
 */
export const validate = (schemas) => (req, _res, next) => {
  try {
    if (schemas.params) req.params = schemas.params.parse(req.params);
    if (schemas.query) req.query = schemas.query.parse(req.query);
    if (schemas.body) {
      if (req.body === undefined || req.body === null || typeof req.body !== 'object' || Array.isArray(req.body)) {
        req.body = {};
      }
      req.body = schemas.body.parse(req.body);
    }
    next();
  } catch (err) {
    if (err instanceof ZodError) {
      next(new AppError(400, 'validation_error', 'Validation failed.', toIssues(err)));
    } else {
      next(err);
    }
  }
};
