import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The limiter reads its configuration when the app module is imported, so this file turns the
// limiters ON (other suites run with them off) and imports a fresh copy of the application.
let request;
let app;
let resetDb;

beforeAll(async () => {
  vi.stubEnv('RATE_LIMITS_ENABLED', 'true');
  vi.stubEnv('RATE_LIMIT_LOGIN_MAX', '3');
  vi.stubEnv('RATE_LIMIT_LOGIN_IDENTIFIER_MAX', '50');
  vi.stubEnv('RATE_LIMIT_REGISTER_MAX', '2');
  vi.resetModules();
  ({ request, app, resetDb } = await import('./helpers.js'));
  await resetDb();
});
afterAll(() => vi.unstubAllEnvs());

describe('rate limiting', () => {
  it('blocks repeated failed logins with 429 and Retry-After', async () => {
    const attempt = () => request(app).post('/api/v1/auth/login').send({ identifier: 'someone', password: 'WrongPass1' });
    for (let i = 0; i < 3; i += 1) expect((await attempt()).status).toBe(401);
    const blocked = await attempt();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('login_rate_limited');
    expect(blocked.headers['retry-after']).toBeTruthy();
  });

  it('limits registration attempts per IP', async () => {
    const attempt = (n) => request(app).post('/api/v1/auth/register').send({ username: `u${n}`, password: 'weak', email: 'x', phone: '1', studentId: '1', facultyId: 1 });
    expect((await attempt(1)).status).toBe(400);
    expect((await attempt(2)).status).toBe(400);
    expect((await attempt(3)).status).toBe(429);
  });
});
