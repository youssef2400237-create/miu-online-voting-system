import { beforeEach, describe, expect, it } from 'vitest';
import { app, Client, e164, lastOtp, newStudentData, query, registerAndLogin, request, resetDb, skipCooldown, smsCount } from './helpers.js';
import { setSmsProviderForTests, getSmsProvider } from '../src/services/sms/index.js';

beforeEach(resetDb);

const register = (data) => request(app).post('/api/v1/auth/register').send(data);

describe('registration', () => {
  it('registers, texts an OTP (never returned by the API) and activates the account after verification', async () => {
    const data = newStudentData();
    const reg = await register(data);
    expect(reg.status).toBe(201);
    expect(reg.body.data.challengeId).toBeTruthy();
    expect(JSON.stringify(reg.body)).not.toMatch(/\b\d{6}\b/); // no code anywhere in the response
    expect(reg.body.data.maskedPhone).toMatch(/\*/);

    // not usable before verification
    expect((await new Client().login(data.username, data.password)).status).toBe(401);

    const code = lastOtp(e164(data.phone));
    const ver = await request(app).post('/api/v1/auth/verify-phone').send({ challengeId: reg.body.data.challengeId, code });
    expect(ver.status).toBe(200);

    const client = new Client();
    const login = await client.login(data.username, data.password);
    expect(login.status).toBe(200);
    expect(login.body.data.user.phoneVerified).toBe(true);
    expect(login.body.data.user.role).toBe('student');
  });

  it('stores only a hash of the OTP and the password', async () => {
    const data = newStudentData();
    await register(data);
    const code = lastOtp(e164(data.phone));
    const [row] = await query('SELECT code_hash FROM otp_challenges LIMIT 1');
    expect(row.code_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(row.code_hash).not.toContain(code);
    const [pending] = await query('SELECT password_hash FROM pending_registrations LIMIT 1');
    expect(pending.password_hash).not.toContain(data.password);
    expect(pending.password_hash.startsWith('$2')).toBe(true);
  });

  it.each([
    ['short username', { username: 'ab' }],
    ['bad username characters', { username: 'bad name!' }],
    ['weak password', { password: 'alllowercase1' }],
    ['invalid email', { email: 'not-an-email' }],
    ['invalid phone', { phone: '12345' }],
    ['invalid student id', { studentId: 'ABC' }],
    ['unknown faculty', { facultyId: 9999 }],
    ['extra unexpected field (mass assignment)', { role: 'admin' }]
  ])('rejects %s', async (_label, patch) => {
    const res = await register({ ...newStudentData(), ...patch });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('rejects SQL-injection style input without side effects', async () => {
    const res = await register({ ...newStudentData(), username: "x'; DROP TABLE users;--" });
    expect(res.status).toBe(400);
    expect((await query('SHOW TABLES LIKE "users"')).length).toBe(1);
  });

  it('gives a generic error for duplicates and does not say which field exists', async () => {
    const first = await registerAndLogin();
    for (const patch of [{ username: first.data.username }, { email: first.data.email }, { studentId: first.data.studentId }, { phone: first.data.phone }]) {
      const res = await register({ ...newStudentData(), ...patch });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('registration_unavailable');
      expect(res.body.error.message).not.toMatch(/username|email|student|phone/i);
    }
  });

  it('normalises Egyptian phone formats to the same number', async () => {
    const a = newStudentData({ phone: '+201012345678' });
    expect((await register(a)).status).toBe(201);
    const b = newStudentData({ phone: '01012345678' });
    expect((await register(b)).status).toBe(201); // replaces the unverified pending attempt
    // both spellings are the same E.164 number, so the newer attempt replaced the older pending one
    expect((await query('SELECT COUNT(*) AS n FROM pending_registrations'))[0].n).toBe(1);
  });
});

describe('OTP rules', () => {
  it('rejects a wrong code and counts the attempt', async () => {
    const data = newStudentData();
    const reg = await register(data);
    const res = await request(app).post('/api/v1/auth/verify-phone').send({ challengeId: reg.body.data.challengeId, code: '000000' === lastOtp(e164(data.phone)) ? '111111' : '000000' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('otp_invalid');
    expect(res.body.error.details.attemptsRemaining).toBe(2);
  });

  it('locks the challenge after the maximum number of attempts, even for the right code', async () => {
    const data = newStudentData();
    const reg = await register(data);
    const right = lastOtp(e164(data.phone));
    const wrong = right === '123456' ? '654321' : '123456';
    for (let i = 0; i < 3; i += 1) {
      await request(app).post('/api/v1/auth/verify-phone').send({ challengeId: reg.body.data.challengeId, code: wrong });
    }
    const res = await request(app).post('/api/v1/auth/verify-phone').send({ challengeId: reg.body.data.challengeId, code: right });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await query('SELECT COUNT(*) AS n FROM users'))[0].n).toBe(0);
  });

  it('rejects an expired code', async () => {
    const data = newStudentData();
    const reg = await register(data);
    await query("UPDATE otp_challenges SET expires_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 SECOND)");
    const res = await request(app).post('/api/v1/auth/verify-phone').send({ challengeId: reg.body.data.challengeId, code: lastOtp(e164(data.phone)) });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('otp_expired');
  });

  it('cannot be reused once verified (replay)', async () => {
    const data = newStudentData();
    const reg = await register(data);
    const code = lastOtp(e164(data.phone));
    const body = { challengeId: reg.body.data.challengeId, code };
    expect((await request(app).post('/api/v1/auth/verify-phone').send(body)).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/verify-phone').send(body)).status).toBe(400);
  });

  it('enforces the resend cooldown and invalidates the previous code on resend', async () => {
    const data = newStudentData();
    const reg = await register(data);
    const first = lastOtp(e164(data.phone));
    const tooSoon = await request(app).post('/api/v1/auth/resend-otp').send({ challengeId: reg.body.data.challengeId });
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.body.error.code).toBe('otp_cooldown');

    await skipCooldown();
    const resent = await request(app).post('/api/v1/auth/resend-otp').send({ challengeId: reg.body.data.challengeId });
    expect(resent.status).toBe(200);
    expect(resent.body.data.challengeId).not.toBe(reg.body.data.challengeId);
    // old challenge no longer works
    const old = await request(app).post('/api/v1/auth/verify-phone').send({ challengeId: reg.body.data.challengeId, code: first });
    expect(old.status).toBe(400);
    const fresh = await request(app).post('/api/v1/auth/verify-phone').send({ challengeId: resent.body.data.challengeId, code: lastOtp(e164(data.phone)) });
    expect(fresh.status).toBe(200);
  });

  it('caps the number of SMS sent to one phone per hour', async () => {
    const data = newStudentData();
    let res = await register(data);
    let id = res.body.data.challengeId;
    for (let i = 0; i < 5; i += 1) {
      await skipCooldown();
      res = await request(app).post('/api/v1/auth/resend-otp').send({ challengeId: id });
      id = res.body.data.challengeId;
    }
    await skipCooldown();
    const blocked = await request(app).post('/api/v1/auth/resend-otp').send({ challengeId: id });
    expect(blocked.status).toBe(429);
    expect(smsCount(e164(data.phone))).toBe(6);
  });

  it('does not send an SMS when the provider fails and reports the failure', async () => {
    const original = getSmsProvider();
    setSmsProviderForTests({ name: 'broken', outbox: [], send: async () => { throw Object.assign(new Error('x'), { status: 502, code: 'sms_delivery_failed' }); } });
    const res = await register(newStudentData());
    expect(res.status).toBeGreaterThanOrEqual(500);
    setSmsProviderForTests(original);
    expect((await query('SELECT COUNT(*) AS n FROM pending_registrations'))[0].n).toBe(0);
  });
});

describe('login and sessions', () => {
  it('logs in with username or email and sets an HttpOnly cookie', async () => {
    const { data } = await registerAndLogin();
    for (const identifier of [data.username, data.email]) {
      const res = await request(app).post('/api/v1/auth/login').send({ identifier, password: data.password });
      expect(res.status).toBe(200);
      const cookie = res.headers['set-cookie'].join(';');
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
      expect(JSON.stringify(res.body)).not.toMatch(/password|hash/i);
    }
  });

  it('gives the same generic error for wrong password and unknown user', async () => {
    const { data } = await registerAndLogin();
    const wrong = await request(app).post('/api/v1/auth/login').send({ identifier: data.username, password: 'WrongPass1' });
    const unknown = await request(app).post('/api/v1/auth/login').send({ identifier: 'nobody_here', password: 'WrongPass1' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.code).toBe(unknown.body.error.code);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
  });

  it('rejects unauthenticated access to protected endpoints', async () => {
    for (const url of ['/api/v1/auth/me', '/api/v1/users/me', '/api/v1/clubs', '/api/v1/events/university', '/api/v1/results/university', '/api/v1/admin/dashboard']) {
      expect((await request(app).get(url)).status).toBe(401);
    }
  });

  it('requires the CSRF token for state-changing requests', async () => {
    const { client } = await registerAndLogin();
    const noToken = await client.agent.post('/api/v1/clubs/1/subscribe').send({});
    expect(noToken.status).toBe(403);
    expect(noToken.body.error.code).toBe('csrf_invalid');
    expect((await client.post('/api/v1/clubs/1/subscribe')).status).toBe(200);
  });

  it('logout revokes the session server-side', async () => {
    const { client } = await registerAndLogin();
    expect((await client.get('/api/v1/auth/me')).status).toBe(200);
    expect((await client.post('/api/v1/auth/logout')).status).toBe(200);
    expect((await client.get('/api/v1/auth/me')).status).toBe(401);
  });

  it('deactivated accounts cannot use an existing session', async () => {
    const { client, userId } = await registerAndLogin();
    await query('UPDATE users SET is_active = 0 WHERE id = ?', [userId]);
    expect((await client.get('/api/v1/auth/me')).status).toBe(401);
  });
});

describe('profile and password change', () => {
  it('never exposes password hashes or the full phone/student id', async () => {
    const { client, data } = await registerAndLogin();
    const res = await client.get('/api/v1/users/me');
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/password_hash|passwordHash|\$2[aby]\$/);
    expect(text).not.toContain(data.studentId);
    expect(text).not.toContain(e164(data.phone));
    expect(res.body.data.studentIdMasked).toMatch(/^\*+\d{3}$/);
  });

  it('changes the password only after the OTP is verified and revokes other sessions', async () => {
    const { client, data, phone } = await registerAndLogin();
    const other = new Client();
    await other.login(data.username, data.password);
    expect((await other.get('/api/v1/auth/me')).status).toBe(200);

    const bad = await client.post('/api/v1/auth/change-password', { currentPassword: 'WrongPass1', newPassword: 'NewPassw0rd1', confirmPassword: 'NewPassw0rd1' });
    expect(bad.status).toBe(401);
    const mismatch = await client.post('/api/v1/auth/change-password', { currentPassword: data.password, newPassword: 'NewPassw0rd1', confirmPassword: 'Different1Aa' });
    expect(mismatch.status).toBe(400);

    const start = await client.post('/api/v1/auth/change-password', { currentPassword: data.password, newPassword: 'NewPassw0rd1', confirmPassword: 'NewPassw0rd1' });
    expect(start.status).toBe(200);
    // password is NOT changed yet
    expect((await new Client().login(data.username, 'NewPassw0rd1')).status).toBe(401);

    const wrongCode = await client.post('/api/v1/auth/change-password/verify', { challengeId: start.body.data.challengeId, code: lastOtp(phone) === '111111' ? '222222' : '111111' });
    expect(wrongCode.status).toBe(400);

    const done = await client.post('/api/v1/auth/change-password/verify', { challengeId: start.body.data.challengeId, code: lastOtp(phone) });
    expect(done.status).toBe(200);
    expect((await new Client().login(data.username, 'NewPassw0rd1')).status).toBe(200);
    expect((await new Client().login(data.username, data.password)).status).toBe(401);
    expect((await other.get('/api/v1/auth/me')).status).toBe(401); // other session revoked
    expect((await client.get('/api/v1/auth/me')).status).toBe(200); // current kept
  });

  it('a registration OTP cannot authorise a password change', async () => {
    const { client, data, phone } = await registerAndLogin();
    const start = await client.post('/api/v1/auth/change-password', { currentPassword: data.password, newPassword: 'NewPassw0rd1', confirmPassword: 'NewPassw0rd1' });
    await query("UPDATE otp_challenges SET purpose = 'register' WHERE id = ?", [start.body.data.challengeId]);
    const res = await client.post('/api/v1/auth/change-password/verify', { challengeId: start.body.data.challengeId, code: lastOtp(phone) });
    expect(res.status).toBe(400);
  });

  it('updates editable fields but not the student id or phone', async () => {
    const { client, data } = await registerAndLogin();
    const ok = await client.patch('/api/v1/users/me', { username: 'renamed_user', facultyId: 3 });
    expect(ok.status).toBe(200);
    expect(ok.body.data.username).toBe('renamed_user');
    expect(ok.body.data.faculty.id).toBe(3);
    expect((await client.patch('/api/v1/users/me', { studentId: '9999999' })).status).toBe(400);
    expect((await client.patch('/api/v1/users/me', { phone: '01099999999' })).status).toBe(400);
    expect((await client.patch('/api/v1/users/me', { role: 'admin' })).status).toBe(400);
    void data;
  });
});

describe('forgot password', () => {
  it('answers identically for existing and unknown accounts', async () => {
    const { data } = await registerAndLogin();
    const known = await request(app).post('/api/v1/auth/forgot-password').send({ identifier: data.username });
    const unknown = await request(app).post('/api/v1/auth/forgot-password').send({ identifier: 'nobody_here' });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(Object.keys(known.body.data).sort()).toEqual(Object.keys(unknown.body.data).sort());
  });

  it('resets the password with a valid code', async () => {
    const { data, phone } = await registerAndLogin();
    const start = await request(app).post('/api/v1/auth/forgot-password').send({ identifier: data.email });
    const done = await request(app).post('/api/v1/auth/reset-password').send({
      challengeId: start.body.data.challengeId, code: lastOtp(phone), newPassword: 'ResetPassw0rd', confirmPassword: 'ResetPassw0rd'
    });
    expect(done.status).toBe(200);
    expect((await new Client().login(data.username, 'ResetPassw0rd')).status).toBe(200);
  });
});
