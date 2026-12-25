import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { castVoteFlow, Client, createAdminClient, createEvent, eventBody, HOUR, query, registerAndLogin, resetDb, setEventTimes } from './helpers.js';
import { runLifecycleSweep } from '../src/jobs/scheduler.js';
import { pool } from '../src/config/db.js';
import { recordAudit, verifyAuditChain } from '../src/services/auditService.js';

let admin;
beforeEach(async () => {
  await resetDb();
  admin = await createAdminClient();
});

const assign = (clubId, userId, body = {}) => admin.put(`/api/v1/admin/clubs/${clubId}/managers/${userId}`, { canCreateEvents: false, canDelegateVote: false, ...body });

describe('role-based access control', () => {
  it('a student cannot reach any admin or manager endpoint', async () => {
    const { client } = await registerAndLogin();
    const gets = ['/api/v1/admin/dashboard', '/api/v1/admin/users', '/api/v1/admin/clubs', '/api/v1/admin/events', '/api/v1/admin/competitions', '/api/v1/admin/audit-logs', '/api/v1/admin/settings', '/api/v1/manager/clubs'];
    for (const url of gets) expect((await client.get(url)).status, url).toBe(403);
    expect((await client.post('/api/v1/admin/events', eventBody())).status).toBe(403);
    expect((await client.post('/api/v1/admin/clubs', { name: 'Hacker Club' })).status).toBe(403);
    expect((await client.patch('/api/v1/admin/users/1', { role: 'admin' })).status).toBe(403);
    expect((await client.patch('/api/v1/admin/settings', { delegatedVotingEnabled: true })).status).toBe(403);
  });

  it('a student cannot promote themselves through the profile endpoint', async () => {
    const { client } = await registerAndLogin();
    expect((await client.patch('/api/v1/users/me', { role: 'admin' })).status).toBe(400);
    expect((await client.get('/api/v1/admin/dashboard')).status).toBe(403);
  });

  it('a club manager is not an admin', async () => {
    const { client, userId } = await registerAndLogin();
    await assign(1, userId, { canCreateEvents: true });
    expect((await client.get('/api/v1/admin/dashboard')).status).toBe(403);
    expect((await client.get('/api/v1/admin/users')).status).toBe(403);
    expect((await client.post('/api/v1/admin/events', eventBody())).status).toBe(403);
    expect((await client.patch(`/api/v1/admin/users/${userId}`, { role: 'admin' })).status).toBe(403);
  });
});

describe('club manager scope', () => {
  it('sees only the clubs they manage, with aggregate numbers', async () => {
    const mgr = await registerAndLogin();
    const s1 = await registerAndLogin();
    const s2 = await registerAndLogin();
    await assign(1, mgr.userId);
    await s1.client.post('/api/v1/clubs/1/subscribe');
    await s2.client.post('/api/v1/clubs/1/subscribe');
    await s2.client.post('/api/v1/clubs/2/subscribe');

    const mine = await mgr.client.get('/api/v1/manager/clubs');
    expect(mine.body.data.clubs.map((c) => c.id)).toEqual([1]);
    expect(mine.body.data.clubs[0].subscribers).toBe(2);

    const stats = await mgr.client.get('/api/v1/manager/clubs/1/stats');
    expect(stats.status).toBe(200);
    expect(stats.body.data.subscribers).toBe(2);
    // no personal data about subscribers
    expect(JSON.stringify(stats.body)).not.toMatch(/email|phone|student|username|@/i);

    expect((await mgr.client.get('/api/v1/manager/clubs/2/stats')).status).toBe(403);
    expect((await mgr.client.get('/api/v1/manager/clubs/2/events')).status).toBe(403);
  });

  it('cannot create or change events without the explicit permission, nor for other clubs', async () => {
    const mgr = await registerAndLogin();
    await assign(1, mgr.userId); // no event permission
    const body = eventBody({ eventType: 'club', clubId: 1, publish: false });
    const denied = await mgr.client.post('/api/v1/manager/events', body);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('manager_event_permission_required');

    await assign(1, mgr.userId, { canCreateEvents: true });
    const ok = await mgr.client.post('/api/v1/manager/events', body);
    expect(ok.status).toBe(201);
    expect(ok.body.data.clubId).toBe(1);

    const other = await mgr.client.post('/api/v1/manager/events', eventBody({ eventType: 'club', clubId: 2, publish: false }));
    expect(other.status).toBe(403);
    const uni = await mgr.client.post('/api/v1/manager/events', eventBody({ eventType: 'university', clubId: null, publish: false }));
    expect(uni.status).toBe(403);

    // events of another club or the university are not even readable
    const foreign = await createEvent(admin, { eventType: 'club', clubId: 2 });
    expect((await mgr.client.get(`/api/v1/manager/events/${foreign.id}`)).status).toBe(403);
    expect((await mgr.client.patch(`/api/v1/manager/events/${foreign.id}`, { title: 'Hijacked title', confirm: true })).status).toBe(403);
    const uniEvent = await createEvent(admin);
    expect((await mgr.client.get(`/api/v1/manager/events/${uniEvent.id}`)).status).toBe(403);
  });

  it('sees option-level results only after the event has closed', async () => {
    const mgr = await registerAndLogin();
    const voter = await registerAndLogin();
    await assign(1, mgr.userId);
    await voter.client.post('/api/v1/clubs/1/subscribe');
    const ev = await createEvent(admin, { eventType: 'club', clubId: 1 });
    await castVoteFlow(voter.client, voter.phone, ev.id, ev.options[0].id);

    const open = await mgr.client.get(`/api/v1/manager/events/${ev.id}`);
    expect(open.status).toBe(200);
    expect(open.body.data.resultsVisible).toBe(false);
    expect(open.body.data.votesCast).toBe(1); // participation is fine
    expect(open.body.data.options.every((o) => o.votes === undefined)).toBe(true);
    expect(open.body.data.totalVotes).toBeNull();

    await setEventTimes(ev.id, -2 * HOUR, -1000);
    await runLifecycleSweep();
    const closed = await mgr.client.get(`/api/v1/manager/events/${ev.id}`);
    expect(closed.body.data.resultsVisible).toBe(true);
    expect(closed.body.data.options[0].votes).toBe(1);
  });

  it('losing the last club assignment returns the account to a student and ends its sessions', async () => {
    const mgr = await registerAndLogin();
    await assign(1, mgr.userId);
    expect((await mgr.client.get('/api/v1/manager/clubs')).status).toBe(200);
    expect((await admin.delete(`/api/v1/admin/clubs/1/managers/${mgr.userId}`)).status).toBe(200);
    expect((await mgr.client.get('/api/v1/manager/clubs')).status).toBe(401);
    const again = new Client();
    await again.login(mgr.data.username, mgr.data.password);
    expect((await again.get('/api/v1/manager/clubs')).status).toBe(403);
    const [u] = await query('SELECT role FROM users WHERE id = ?', [mgr.userId]);
    expect(u.role).toBe('student');
  });
});

describe('delegated voting (disabled by default)', () => {
  async function setup({ globalSwitch = true, eventFlag = true, grant = true } = {}) {
    const mgr = await registerAndLogin();
    const member = await registerAndLogin();
    const outsider = await registerAndLogin();
    await assign(1, mgr.userId, { canDelegateVote: grant });
    await member.client.post('/api/v1/clubs/1/subscribe');
    if (globalSwitch) await admin.patch('/api/v1/admin/settings', { delegatedVotingEnabled: true });
    const ev = await createEvent(admin, { eventType: 'club', clubId: 1, allowDelegatedVoting: eventFlag });
    return { mgr, member, outsider, ev };
  }

  it('is off out of the box', async () => {
    expect((await admin.get('/api/v1/admin/settings')).body.data.delegatedVotingEnabled).toBe(false);
    const { mgr, member, ev } = await setup({ globalSwitch: false });
    const res = await mgr.client.post(`/api/v1/manager/events/${ev.id}/delegated-votes`, { voterUserId: member.userId, optionId: ev.options[0].id });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('delegated_voting_disabled');
    expect((await query('SELECT COUNT(*) AS n FROM vote_receipts'))[0].n).toBe(0);
  });

  it('needs the event flag and the manager grant as well', async () => {
    for (const opts of [{ eventFlag: false }, { grant: false }]) {
      await resetDb();
      admin = await createAdminClient();
      const { mgr, member, ev } = await setup(opts);
      const res = await mgr.client.post(`/api/v1/manager/events/${ev.id}/delegated-votes`, { voterUserId: member.userId, optionId: ev.options[0].id });
      expect(res.status).toBe(403);
    }
  });

  it('records one vote for a subscriber, links the acting manager, writes an audit entry and blocks repeats', async () => {
    const { mgr, member, ev } = await setup();
    const list = await mgr.client.get(`/api/v1/manager/events/${ev.id}/eligible-voters`);
    expect(list.status).toBe(200);
    expect(list.body.data.map((v) => v.id)).toEqual([member.userId]);
    expect(JSON.stringify(list.body)).not.toMatch(/email|phone|@/);

    const res = await mgr.client.post(`/api/v1/manager/events/${ev.id}/delegated-votes`, { voterUserId: member.userId, optionId: ev.options[0].id });
    expect(res.status).toBe(201);
    const [receipt] = await query('SELECT user_id, acting_manager_id, cast_via FROM vote_receipts');
    expect(receipt).toMatchObject({ user_id: member.userId, acting_manager_id: mgr.userId, cast_via: 'delegated' });
    const audit = await query("SELECT actor_user_id, details FROM admin_audit_logs WHERE action = 'vote.delegated'");
    expect(audit).toHaveLength(1);
    expect(audit[0].actor_user_id).toBe(mgr.userId);
    expect(audit[0].details).not.toMatch(/option/i);

    const again = await mgr.client.post(`/api/v1/manager/events/${ev.id}/delegated-votes`, { voterUserId: member.userId, optionId: ev.options[1].id });
    expect(again.status).toBe(409);
    // the represented student cannot vote a second time themselves either
    const self = await castVoteFlow(member.client, member.phone, ev.id, ev.options[1].id);
    expect(self.status).toBe(409);
    expect((await query('SELECT COUNT(*) AS n FROM ballots'))[0].n).toBe(1);
    expect((await mgr.client.get(`/api/v1/manager/events/${ev.id}/eligible-voters`)).body.data).toEqual([]);
  });

  it('never allows voting for unsubscribed users, admins, or for the manager themself', async () => {
    const { mgr, outsider, ev } = await setup();
    const body = (id) => ({ voterUserId: id, optionId: ev.options[0].id });
    const o = await mgr.client.post(`/api/v1/manager/events/${ev.id}/delegated-votes`, body(outsider.userId));
    expect(o.status).toBe(403);
    expect(o.body.error.code).toBe('voter_not_eligible');
    expect((await mgr.client.post(`/api/v1/manager/events/${ev.id}/delegated-votes`, body(mgr.userId))).status).toBe(403);
    const adminId = (await query("SELECT id FROM users WHERE role = 'admin'"))[0].id;
    expect((await mgr.client.post(`/api/v1/manager/events/${ev.id}/delegated-votes`, body(adminId))).status).toBe(403);
    expect((await query('SELECT COUNT(*) AS n FROM vote_receipts'))[0].n).toBe(0);
  });

  it('a manager of another club cannot represent these subscribers', async () => {
    const { member, ev } = await setup();
    const other = await registerAndLogin();
    await assign(2, other.userId, { canDelegateVote: true });
    const res = await other.client.post(`/api/v1/manager/events/${ev.id}/delegated-votes`, { voterUserId: member.userId, optionId: ev.options[0].id });
    expect(res.status).toBe(403);
  });

  it('plain students cannot call the delegated endpoints', async () => {
    const { member, ev } = await setup();
    expect((await member.client.post(`/api/v1/manager/events/${ev.id}/delegated-votes`, { voterUserId: member.userId, optionId: ev.options[0].id })).status).toBe(403);
  });
});

describe('admin user management', () => {
  it('lists, searches, filters and paginates users without secrets', async () => {
    for (let i = 0; i < 5; i += 1) await registerAndLogin();
    const target = await registerAndLogin({ facultyId: 6 });
    const all = await admin.get('/api/v1/admin/users?pageSize=3&page=2');
    expect(all.status).toBe(200);
    expect(all.body.meta).toMatchObject({ page: 2, pageSize: 3, total: 7 });
    const byName = await admin.get(`/api/v1/admin/users?search=${target.data.username}`);
    expect(byName.body.data).toHaveLength(1);
    const byStudentId = await admin.get(`/api/v1/admin/users?search=${target.data.studentId}`);
    expect(byStudentId.body.data[0].username).toBe(target.data.username);
    expect((await admin.get('/api/v1/admin/users?facultyId=6')).body.data).toHaveLength(1);
    expect((await admin.get('/api/v1/admin/users?role=admin')).body.data).toHaveLength(1);
    expect(JSON.stringify(all.body)).not.toMatch(/password|\$2[aby]\$|otp|token/i);
    // LIKE wildcards in the search box are treated literally
    expect((await admin.get('/api/v1/admin/users?search=%25')).body.data).toHaveLength(0);
  });

  it('deactivates users (their session stops working) and protects the last admin and self', async () => {
    const { client, userId } = await registerAndLogin();
    expect((await admin.patch(`/api/v1/admin/users/${userId}`, { isActive: false })).status).toBe(200);
    expect((await client.get('/api/v1/auth/me')).status).toBe(401);
    expect((await new Client().login(client.user.username, 'Passw0rdOK')).status).toBe(403);
    const adminId = (await query("SELECT id FROM users WHERE role = 'admin'"))[0].id;
    expect((await admin.patch(`/api/v1/admin/users/${adminId}`, { isActive: false })).status).toBe(403);
    expect((await admin.patch(`/api/v1/admin/users/${adminId}`, { role: 'student' })).status).toBe(403);
    expect((await admin.delete(`/api/v1/admin/users/${adminId}`)).status).toBe(403);
  });

  it('removes accounts safely: personal data scrubbed, votes and integrity kept', async () => {
    const ev = await createEvent(admin);
    const { client, phone, userId, data } = await registerAndLogin();
    await castVoteFlow(client, phone, ev.id, ev.options[0].id);
    expect((await admin.delete(`/api/v1/admin/users/${userId}`)).status).toBe(200);
    const [u] = await query('SELECT username, email, phone, deleted_at, is_active FROM users WHERE id = ?', [userId]);
    expect(u.username).toBe(`removed_${userId}`);
    expect(u.phone).toBeNull();
    expect(u.deleted_at).not.toBeNull();
    expect((await query('SELECT COUNT(*) AS n FROM vote_receipts'))[0].n).toBe(1);
    expect((await new Client().login(data.username, data.password)).status).toBe(401);
    expect((await admin.get(`/api/v1/admin/users/${userId}`)).status).toBe(404);
  });

  it('manages faculties and refuses to delete one that is in use', async () => {
    const pub = await new Client().get('/api/v1/faculties');
    expect(pub.status).toBe(200);
    expect(pub.body.data.map((f) => f.nameEn)).toEqual([
      'Faculty of Engineering Sciences & Arts (Architecture)',
      'Faculty of Computer Science',
      'Faculty of Al-Alsun and Mass Communication (Al-Alsun)',
      'Faculty of Business Administration and International Trade',
      'Faculty of Engineering Sciences & Arts (Electronics & Communication)',
      'Faculty of Oral and Dental Medicine',
      'Faculty of Al-Alsun and Mass Communication (Department of Mass Communication)',
      'Faculty of Pharmacy'
    ]);
    await registerAndLogin({ facultyId: 8 });
    expect((await admin.delete('/api/v1/admin/faculties/8')).status).toBe(409);
    const created = await admin.post('/api/v1/admin/faculties', { nameEn: 'Faculty of Testing', nameAr: null, isActive: true, sortOrder: 9 });
    expect(created.status).toBe(201);
    expect((await admin.post('/api/v1/admin/faculties', { nameEn: 'Faculty of Testing' })).status).toBe(409);
    expect((await admin.patch(`/api/v1/admin/faculties/${created.body.data.id}`, { isActive: false })).status).toBe(200);
    expect((await new Client().get('/api/v1/faculties')).body.data).toHaveLength(8); // inactive hidden from the registration form
    expect((await admin.delete(`/api/v1/admin/faculties/${created.body.data.id}`)).status).toBe(200);
  });

  it('creates, edits and deactivates clubs; inactive clubs disappear for students', async () => {
    const created = await admin.post('/api/v1/admin/clubs', { name: 'Chess Club', description: 'Weekly games' });
    expect(created.status).toBe(201);
    expect((await admin.post('/api/v1/admin/clubs', { name: 'Chess Club' })).status).toBe(409);
    const { client } = await registerAndLogin();
    expect((await client.get('/api/v1/clubs')).body.data.clubs.map((c) => c.name)).toContain('Chess Club');
    await admin.patch(`/api/v1/admin/clubs/${created.body.data.id}`, { isActive: false });
    expect((await client.get('/api/v1/clubs')).body.data.clubs.map((c) => c.name)).not.toContain('Chess Club');
    expect((await admin.post('/api/v1/admin/clubs', { name: 'Bad Logo', logoPath: 'https://evil.example/x.png' })).status).toBe(400);
  });
});

describe('audit trail', () => {
  it('records administrative actions and never secrets', async () => {
    const ev = await createEvent(admin);
    await admin.post(`/api/v1/admin/events/${ev.id}/close`);
    await admin.post(`/api/v1/admin/events/${ev.id}/publish-results`);
    const { userId } = await registerAndLogin();
    await assign(3, userId, { canCreateEvents: true });
    await admin.patch('/api/v1/admin/settings', { delegatedVotingEnabled: true });
    await admin.patch(`/api/v1/admin/users/${userId}`, { isActive: false });

    const actions = (await query('SELECT action FROM admin_audit_logs')).map((r) => r.action);
    for (const a of ['user.create', 'event.create_and_publish', 'event.close', 'event.results_publish', 'club_manager.assign', 'settings.delegated_voting_enable', 'user.deactivate']) {
      expect(actions, a).toContain(a);
    }
    const dump = JSON.stringify(await query('SELECT * FROM admin_audit_logs'));
    expect(dump).not.toMatch(/AdminPassw0rd|\$2[aby]\$|password"/);
    const logs = await admin.get('/api/v1/admin/audit-logs?pageSize=5');
    expect(logs.status).toBe(200);
    expect(logs.body.data[0].id).toBeGreaterThan(logs.body.data[1].id);
  });

  it('is hash-chained, and tampering is detected', async () => {
    await createEvent(admin);
    await createEvent(admin, { title: 'Second audited event' });
    expect(await verifyAuditChain()).toMatchObject({ valid: true });
    expect((await admin.get('/api/v1/admin/audit-logs/verify')).body.data.valid).toBe(true);

    await query("UPDATE admin_audit_logs SET action = 'nothing.happened' WHERE id = 2");
    const broken = await verifyAuditChain();
    expect(broken.valid).toBe(false);
    expect(broken.brokenAtId).toBe(2);
  });

  it('stays valid for entries written exactly on a whole second (fraction .000 is not dropped when read back)', async () => {
    // Regression: the driver omits a zero fraction on DATETIME(3) values read through prepared statements,
    // which made roughly one entry in a thousand look tampered with.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const iso of ['2026-05-01T10:00:00.000Z', '2026-05-01T10:00:01.500Z', '2026-05-01T10:00:02.000Z', '2026-05-01T10:00:02.010Z']) {
        vi.setSystemTime(new Date(iso));
        const conn = await pool.getConnection();
        try {
          await conn.beginTransaction();
          await recordAudit(conn, { actor: null, action: 'test.whole_second', entityType: 'test', entityId: iso });
          await conn.commit();
        } finally {
          conn.release();
        }
      }
    } finally {
      vi.useRealTimers();
    }
    const [{ n }] = await query("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'test.whole_second'");
    expect(Number(n)).toBe(4);
    expect(await verifyAuditChain()).toMatchObject({ valid: true });
  });

  it('detects deleted entries', async () => {
    await createEvent(admin);
    await createEvent(admin, { title: 'Second audited event' });
    await query('DELETE FROM admin_audit_logs WHERE id = (SELECT m FROM (SELECT MAX(id) AS m FROM admin_audit_logs) t)');
    expect((await verifyAuditChain()).valid).toBe(false);
  });
});
