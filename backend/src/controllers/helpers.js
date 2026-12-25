/** Request context passed to services (client IP only; never headers or bodies). */
export const ctx = (req) => ({ ip: req.ip });
