import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool, query } from '../src/config/db.js';
import { getSmsProvider } from '../src/services/sms/index.js';
import { createUser } from '../src/services/adminService.js';

export const app = createApp();

const TABLES = [
  'competition_ballots', 'competition_vote_receipts', 'competition_results', 'competition_clubs', 'competitions',
  'ballots', 'vote_receipts', 'event_results', 'event_options', 'events',
  'otp_challenges', 'pending_registrations', 'auth_sessions', 'club_subscriptions', 'club_managers',
  'admin_audit_logs', 'users'
];

export async function resetDb() {
  const conn = await pool.getConnection();
  try {
    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const t of TABLES) await conn.query(`TRUNCATE TABLE \`${t}\``);
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');
    await conn.query("UPDATE audit_chain_head SET last_id = 0, last_hash = REPEAT('0', 64) WHERE id = 1");
    await conn.query("UPDATE system_settings SET setting_value = 'false' WHERE setting_key = 'delegated_voting_enabled'");
    // back to exactly the seeded reference data (8 faculties, 9 clubs), all active
    await conn.query('DELETE FROM faculties WHERE id > 8');
    await conn.query('DELETE FROM clubs WHERE id > 9');
    await conn.query('UPDATE faculties SET is_active = 1');
    await conn.query('UPDATE clubs SET is_active = 1, description = NULL, logo_path = NULL');
  } finally {
    conn.release();
  }
  getSmsProvider().outbox.length = 0;
}

/** Latest 6-digit code the MOCK provider "sent" to a phone. Tests only - no HTTP route exposes this. */
export function lastOtp(phone) {
  const box = getSmsProvider().outbox.filter((m) => m.to === phone);
  const msg = box[box.length - 1];
  if (!msg) throw new Error(`no SMS captured for ${phone}`);
  return msg.body.match(/\b(\d{6})\b/)[1];
}

export const smsCount = (phone) => getSmsProvider().outbox.filter((m) => m.to === phone).length;

/** Makes every OTP challenge immediately re-sendable (skips the 60 s cooldown). */
export const skipCooldown = () => query("UPDATE otp_challenges SET resend_available_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 SECOND)");

let counter = 0;
export function newStudentData(overrides = {}) {
  counter += 1;
  const n = String(counter).padStart(4, '0');
  return {
    username: `student${n}`,
    password: 'Passw0rdOK',
    email: `student${n}@miu.test`,
    phone: `0101000${n}`.slice(0, 11),
    studentId: `20230${n}`,
    facultyId: 2,
    ...overrides
  };
}

export const e164 = (local) => `+2${local}`;

/** Authenticated client: keeps the session cookie and sends the CSRF token automatically. */
export class Client {
  constructor() {
    this.agent = request.agent(app);
    this.csrf = null;
    this.user = null;
  }
  async login(identifier, password) {
    const res = await this.agent.post('/api/v1/auth/login').send({ identifier, password });
    if (res.status === 200) {
      this.csrf = res.body.data.csrfToken;
      this.user = res.body.data.user;
    }
    return res;
  }
  get(url) { return this.agent.get(url); }
  post(url, body) { return this.agent.post(url).set('X-CSRF-Token', this.csrf ?? '').send(body ?? {}); }
  put(url, body) { return this.agent.put(url).set('X-CSRF-Token', this.csrf ?? '').send(body ?? {}); }
  patch(url, body) { return this.agent.patch(url).set('X-CSRF-Token', this.csrf ?? '').send(body ?? {}); }
  delete(url) { return this.agent.delete(url).set('X-CSRF-Token', this.csrf ?? ''); }
}

/** Full registration + phone verification through the real API, then returns a logged-in client. */
export async function registerAndLogin(overrides = {}) {
  const data = newStudentData(overrides);
  const reg = await request(app).post('/api/v1/auth/register').send(data);
  if (reg.status !== 201) throw new Error(`register failed: ${reg.status} ${JSON.stringify(reg.body)}`);
  const phone = e164(data.phone);
  const ver = await request(app).post('/api/v1/auth/verify-phone').send({ challengeId: reg.body.data.challengeId, code: lastOtp(phone) });
  if (ver.status !== 200) throw new Error(`verify failed: ${ver.status} ${JSON.stringify(ver.body)}`);
  const client = new Client();
  const res = await client.login(data.username, data.password);
  if (res.status !== 200) throw new Error(`login failed: ${res.status}`);
  return { client, data, phone, userId: client.user.id };
}

export async function createAdminClient() {
  await createUser(null, {
    username: 'root_admin', email: 'admin@miu.test', phone: '+201099999999', studentId: null, facultyId: null,
    password: 'AdminPassw0rd', role: 'admin'
  });
  const client = new Client();
  const res = await client.login('root_admin', 'AdminPassw0rd');
  if (res.status !== 200) throw new Error('admin login failed');
  return client;
}

const iso = (ms) => new Date(Date.now() + ms).toISOString();
export const HOUR = 3600 * 1000;

export function eventBody(overrides = {}) {
  return {
    eventType: 'university',
    clubId: null,
    category: 'activities',
    title: 'Choose the next university activity',
    description: 'Sample test event',
    question: 'Which activity should the university organise?',
    startTime: iso(-HOUR),
    endTime: iso(HOUR),
    resultsPolicy: 'manual',
    publish: true,
    options: [{ title: 'Option A' }, { title: 'Option B' }, { title: 'Option C' }],
    ...overrides
  };
}

export async function createEvent(admin, overrides = {}) {
  const res = await admin.post('/api/v1/admin/events', eventBody(overrides));
  if (res.status !== 201) throw new Error(`create event failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
}

/** Runs the whole self-vote flow (verification -> OTP -> vote) and returns the final response. */
export async function castVoteFlow(client, phone, eventId, optionId) {
  await skipCooldown();
  const ver = await client.post(`/api/v1/events/${eventId}/voting-verification`, {});
  if (ver.status !== 200) return ver;
  return client.post(`/api/v1/events/${eventId}/votes`, { optionId, challengeId: ver.body.data.challengeId, code: lastOtp(phone) });
}

export const setEventTimes = (eventId, startMs, endMs) =>
  query('UPDATE events SET start_time = ?, end_time = ? WHERE id = ?', [
    new Date(Date.now() + startMs).toISOString().slice(0, 23).replace('T', ' '),
    new Date(Date.now() + endMs).toISOString().slice(0, 23).replace('T', ' '),
    eventId
  ]);

export { request, query, pool };
