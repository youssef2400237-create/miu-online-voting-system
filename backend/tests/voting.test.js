import { beforeEach, describe, expect, it } from 'vitest';
import {
  castVoteFlow, createAdminClient, createEvent, eventBody, HOUR, lastOtp, query, registerAndLogin, request, app, resetDb, setEventTimes, skipCooldown
} from './helpers.js';
import { runLifecycleSweep } from '../src/jobs/scheduler.js';

let admin;
beforeEach(async () => {
  await resetDb();
  admin = await createAdminClient();
});

describe('university voting', () => {
  it('lets an eligible student vote once with OTP verification', async () => {
    const ev = await createEvent(admin);
    const { client, phone } = await registerAndLogin();
    const res = await castVoteFlow(client, phone, ev.id, ev.options[1].id);
    expect(res.status).toBe(201);
    expect(res.body.data.receiptCode).toMatch(/^VOT-[A-Z0-9]{10}$/);
    const detail = await client.get(`/api/v1/events/${ev.id}`);
    expect(detail.body.data.hasVoted).toBe(true);
    expect(detail.body.data.canVote).toBe(false);
    // the student's response never contains the chosen option
    expect(JSON.stringify(res.body)).not.toContain(String(ev.options[1].id) + '"');
  });

  it('rejects a second vote in the same event', async () => {
    const ev = await createEvent(admin);
    const { client, phone } = await registerAndLogin();
    expect((await castVoteFlow(client, phone, ev.id, ev.options[0].id)).status).toBe(201);
    const again = await castVoteFlow(client, phone, ev.id, ev.options[1].id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('already_voted');
    expect((await query('SELECT COUNT(*) AS n FROM ballots'))[0].n).toBe(1);
    expect((await query('SELECT COUNT(*) AS n FROM vote_receipts'))[0].n).toBe(1);
  });

  it('the database itself refuses a duplicate receipt (UNIQUE constraint)', async () => {
    const ev = await createEvent(admin);
    const { userId } = await registerAndLogin();
    await query("INSERT INTO vote_receipts (event_id, user_id, receipt_code) VALUES (?, ?, 'VOT-AAAAAAAAAA')", [ev.id, userId]);
    await expect(query("INSERT INTO vote_receipts (event_id, user_id, receipt_code) VALUES (?, ?, 'VOT-BBBBBBBBBB')", [ev.id, userId])).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
  });

  it('records only one vote when the same submission is sent concurrently', async () => {
    const ev = await createEvent(admin);
    const { client, phone } = await registerAndLogin();
    const ver = await client.post(`/api/v1/events/${ev.id}/voting-verification`, {});
    const body = { optionId: ev.options[0].id, challengeId: ver.body.data.challengeId, code: lastOtp(phone) };
    const results = await Promise.all([1, 2, 3, 4].map(() => client.post(`/api/v1/events/${ev.id}/votes`, body)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await query('SELECT COUNT(*) AS n FROM ballots'))[0].n).toBe(1);
    expect((await query('SELECT COUNT(*) AS n FROM vote_receipts'))[0].n).toBe(1);
  });

  it('rejects votes before the start and after the end, using the server clock', async () => {
    const future = await createEvent(admin, { startTime: new Date(Date.now() + HOUR).toISOString(), endTime: new Date(Date.now() + 2 * HOUR).toISOString() });
    const { client, phone } = await registerAndLogin();
    const early = await castVoteFlow(client, phone, future.id, future.options[0].id);
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('event_not_started');

    const ev = await createEvent(admin);
    await skipCooldown();
    const ver = await client.post(`/api/v1/events/${ev.id}/voting-verification`, {});
    expect(ver.status).toBe(200);
    // the tab stays open while the event ends; the scheduler has NOT run
    await setEventTimes(ev.id, -2 * HOUR, -1000);
    const late = await client.post(`/api/v1/events/${ev.id}/votes`, { optionId: ev.options[0].id, challengeId: ver.body.data.challengeId, code: lastOtp(phone) });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('event_closed');
    expect((await query('SELECT COUNT(*) AS n FROM ballots'))[0].n).toBe(0);
  });

  it('rejects draft, cancelled and unknown events', async () => {
    const draft = await createEvent(admin, { publish: false });
    const { client, phone } = await registerAndLogin();
    expect((await castVoteFlow(client, phone, draft.id, draft.options[0].id)).status).toBe(404);
    expect((await client.get(`/api/v1/events/${draft.id}`)).status).toBe(404);

    const live = await createEvent(admin);
    await admin.post(`/api/v1/admin/events/${live.id}/cancel`);
    expect((await castVoteFlow(client, phone, live.id, live.options[0].id)).status).toBe(404);
    expect((await castVoteFlow(client, phone, 99999, 1)).status).toBe(404);
  });

  it('rejects an option that belongs to another event', async () => {
    const a = await createEvent(admin);
    const b = await createEvent(admin, { title: 'Second event for tests' });
    const { client, phone } = await registerAndLogin();
    const res = await castVoteFlow(client, phone, a.id, b.options[0].id);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_option');
    expect((await query('SELECT COUNT(*) AS n FROM vote_receipts'))[0].n).toBe(0);
  });

  it('requires authentication', async () => {
    const ev = await createEvent(admin);
    const res = await request(app).post(`/api/v1/events/${ev.id}/votes`).send({ optionId: ev.options[0].id, challengeId: '00000000-0000-4000-8000-000000000000', code: '123456' });
    expect(res.status).toBe(401);
  });

  it('admins cannot vote', async () => {
    const ev = await createEvent(admin);
    const res = await admin.post(`/api/v1/events/${ev.id}/voting-verification`, {});
    expect(res.status).toBe(403);
  });
});

describe('voting OTP integrity', () => {
  it('rejects a wrong code and burns attempts, then locks', async () => {
    const ev = await createEvent(admin);
    const { client, phone } = await registerAndLogin();
    const ver = await client.post(`/api/v1/events/${ev.id}/voting-verification`, {});
    const right = lastOtp(phone);
    const wrong = right === '000000' ? '111111' : '000000';
    for (let i = 0; i < 3; i += 1) {
      const r = await client.post(`/api/v1/events/${ev.id}/votes`, { optionId: ev.options[0].id, challengeId: ver.body.data.challengeId, code: wrong });
      expect(r.status).toBeGreaterThanOrEqual(400);
    }
    const locked = await client.post(`/api/v1/events/${ev.id}/votes`, { optionId: ev.options[0].id, challengeId: ver.body.data.challengeId, code: right });
    expect(locked.status).toBeGreaterThanOrEqual(400);
    expect((await query('SELECT COUNT(*) AS n FROM ballots'))[0].n).toBe(0);
  });

  it('rejects an expired code', async () => {
    const ev = await createEvent(admin);
    const { client, phone } = await registerAndLogin();
    const ver = await client.post(`/api/v1/events/${ev.id}/voting-verification`, {});
    await query('UPDATE otp_challenges SET expires_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 SECOND)');
    const res = await client.post(`/api/v1/events/${ev.id}/votes`, { optionId: ev.options[0].id, challengeId: ver.body.data.challengeId, code: lastOtp(phone) });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('otp_expired');
  });

  it('cannot be replayed after a successful vote', async () => {
    const ev = await createEvent(admin);
    const other = await createEvent(admin, { title: 'Another open event' });
    const { client, phone } = await registerAndLogin();
    const ver = await client.post(`/api/v1/events/${ev.id}/voting-verification`, {});
    const body = { optionId: ev.options[0].id, challengeId: ver.body.data.challengeId, code: lastOtp(phone) };
    expect((await client.post(`/api/v1/events/${ev.id}/votes`, body)).status).toBe(201);
    const replay = await client.post(`/api/v1/events/${ev.id}/votes`, body);
    expect(replay.status).toBeGreaterThanOrEqual(400);
    // and the same challenge cannot be used on a different event
    const cross = await client.post(`/api/v1/events/${other.id}/votes`, { ...body, optionId: other.options[0].id });
    expect(cross.status).toBe(400);
    expect((await query('SELECT COUNT(*) AS n FROM vote_receipts'))[0].n).toBe(1);
  });

  it('an OTP issued for event A cannot authorise event B', async () => {
    const a = await createEvent(admin);
    const b = await createEvent(admin, { title: 'Event B for tests' });
    const { client, phone } = await registerAndLogin();
    const ver = await client.post(`/api/v1/events/${a.id}/voting-verification`, {});
    const res = await client.post(`/api/v1/events/${b.id}/votes`, { optionId: b.options[0].id, challengeId: ver.body.data.challengeId, code: lastOtp(phone) });
    expect(res.status).toBe(400);
  });

  it("another student's challenge cannot be used", async () => {
    const ev = await createEvent(admin);
    const alice = await registerAndLogin();
    const bob = await registerAndLogin();
    const ver = await alice.client.post(`/api/v1/events/${ev.id}/voting-verification`, {});
    const res = await bob.client.post(`/api/v1/events/${ev.id}/votes`, { optionId: ev.options[0].id, challengeId: ver.body.data.challengeId, code: lastOtp(alice.phone) });
    expect(res.status).toBe(400);
  });

  it('a registration or password OTP cannot authorise a vote', async () => {
    const ev = await createEvent(admin);
    const { client, data, phone } = await registerAndLogin();
    const start = await client.post('/api/v1/auth/change-password', { currentPassword: data.password, newPassword: 'NewPassw0rd1', confirmPassword: 'NewPassw0rd1' });
    const res = await client.post(`/api/v1/events/${ev.id}/votes`, { optionId: ev.options[0].id, challengeId: start.body.data.challengeId, code: lastOtp(phone) });
    expect(res.status).toBe(400);
  });

  it('never returns the code from the verification endpoint', async () => {
    const ev = await createEvent(admin);
    const { client, phone } = await registerAndLogin();
    const ver = await client.post(`/api/v1/events/${ev.id}/voting-verification`, {});
    expect(JSON.stringify(ver.body)).not.toContain(lastOtp(phone));
  });
});

describe('club events', () => {
  it('blocks non-subscribers at the API (list is locked, detail and vote are refused)', async () => {
    const ev = await createEvent(admin, { eventType: 'club', clubId: 1, question: 'Secret club question here?' });
    const { client, phone } = await registerAndLogin();

    const list = await client.get('/api/v1/events/clubs');
    const item = list.body.data.events.find((e) => e.id === ev.id);
    expect(item.locked).toBe(true);
    expect(item.options).toBeUndefined();
    expect(item.question).toBeUndefined();

    const detail = await client.get(`/api/v1/events/${ev.id}`);
    expect(detail.status).toBe(403);
    expect(detail.body.error.code).toBe('club_subscription_required');
    expect(JSON.stringify(detail.body)).not.toContain('Secret club question');

    const vote = await castVoteFlow(client, phone, ev.id, ev.options[0].id);
    expect(vote.status).toBe(403);
    expect(vote.body.error.code).toBe('club_subscription_required');
  });

  it('lets a subscriber vote, and they appear in the eligible count', async () => {
    const ev = await createEvent(admin, { eventType: 'club', clubId: 2 });
    const { client, phone } = await registerAndLogin();
    await client.post('/api/v1/clubs/2/subscribe');
    expect((await castVoteFlow(client, phone, ev.id, ev.options[0].id)).status).toBe(201);
    const detail = await admin.get(`/api/v1/admin/events/${ev.id}`);
    expect(detail.body.data.eligibleVoters).toBe(1);
    expect(detail.body.data.votesCast).toBe(1);
  });

  it('a student subscribed to a different club cannot vote', async () => {
    const ev = await createEvent(admin, { eventType: 'club', clubId: 3 });
    const { client, phone } = await registerAndLogin();
    await client.post('/api/v1/clubs/4/subscribe');
    expect((await castVoteFlow(client, phone, ev.id, ev.options[0].id)).status).toBe(403);
  });
});

describe('ballot privacy', () => {
  it('stores no user reference or timestamp on ballots', async () => {
    const cols = await query("SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ballots'");
    expect(cols.map((c) => c.c).sort()).toEqual(['event_id', 'id', 'option_id']);
    const receiptCols = await query("SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vote_receipts'");
    expect(receiptCols.map((c) => c.c)).not.toContain('option_id');
    const otpCols = await query("SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'otp_challenges'");
    expect(otpCols.map((c) => c.c)).not.toContain('option_id');
  });
});

describe('closing and automatic finalisation', () => {
  it('the scheduler sweep finalises ended events and writes immutable totals', async () => {
    const ev = await createEvent(admin);
    const a = await registerAndLogin();
    const b = await registerAndLogin();
    await castVoteFlow(a.client, a.phone, ev.id, ev.options[0].id);
    await castVoteFlow(b.client, b.phone, ev.id, ev.options[0].id);
    await setEventTimes(ev.id, -2 * HOUR, -1000);
    expect(await runLifecycleSweep()).toBe(1);
    expect(await runLifecycleSweep()).toBe(0); // idempotent
    const [row] = await query('SELECT status, final_total_votes, final_eligible_voters FROM events WHERE id = ?', [ev.id]);
    expect(row).toMatchObject({ status: 'closed', final_total_votes: 2, final_eligible_voters: 2 });
    const results = await query('SELECT option_id, vote_count FROM event_results WHERE event_id = ? ORDER BY option_id', [ev.id]);
    expect(results.map((r) => r.vote_count)).toEqual([2, 0, 0]);
  });

  it('auto_on_close publishes results when the event ends', async () => {
    const ev = await createEvent(admin, { resultsPolicy: 'auto_on_close' });
    await setEventTimes(ev.id, -2 * HOUR, -1000);
    await runLifecycleSweep();
    const [row] = await query('SELECT status FROM events WHERE id = ?', [ev.id]);
    expect(row.status).toBe('results_published');
  });

  it('handles ties as shared winners and zero votes as no winner', async () => {
    const tie = await createEvent(admin, { resultsPolicy: 'auto_on_close' });
    const empty = await createEvent(admin, { resultsPolicy: 'auto_on_close', title: 'Nobody votes here' });
    const a = await registerAndLogin();
    const b = await registerAndLogin();
    await castVoteFlow(a.client, a.phone, tie.id, tie.options[0].id);
    await castVoteFlow(b.client, b.phone, tie.id, tie.options[1].id);
    await setEventTimes(tie.id, -2 * HOUR, -1000);
    await setEventTimes(empty.id, -2 * HOUR, -1000);
    await runLifecycleSweep();
    const t = await a.client.get(`/api/v1/results/${tie.id}`);
    expect(t.body.data.isTie).toBe(true);
    expect(t.body.data.winners).toHaveLength(2);
    expect(t.body.data.options.filter((o) => o.isWinner)).toHaveLength(2);
    const e = await a.client.get(`/api/v1/results/${empty.id}`);
    expect(e.body.data.winners).toEqual([]);
    expect(e.body.data.totalVotes).toBe(0);
  });
});

describe('result confidentiality', () => {
  it('hides results until the event closed AND the Admin published them', async () => {
    const ev = await createEvent(admin);
    const { client, phone } = await registerAndLogin();
    await castVoteFlow(client, phone, ev.id, ev.options[0].id);

    // open event: nothing
    expect((await client.get(`/api/v1/results/${ev.id}`)).status).toBe(404);
    expect((await client.get('/api/v1/results/university')).body.data).toEqual([]);
    // event payloads for students carry no counts
    const detail = JSON.stringify((await client.get(`/api/v1/events/${ev.id}`)).body);
    expect(detail).not.toMatch(/votes|percentage|totalVotes/i);

    // closed but results withheld (manual policy)
    await setEventTimes(ev.id, -2 * HOUR, -1000);
    await runLifecycleSweep();
    expect((await client.get(`/api/v1/results/${ev.id}`)).status).toBe(404);
    // admin can already see the aggregate
    expect((await admin.get(`/api/v1/admin/events/${ev.id}`)).body.data.totalVotes).toBe(1);

    // publish
    const pub = await admin.post(`/api/v1/admin/events/${ev.id}/publish-results`);
    expect(pub.status).toBe(200);
    const res = await client.get(`/api/v1/results/${ev.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.totalVotes).toBe(1);
    expect(res.body.data.options[0]).toMatchObject({ votes: 1, percentage: 100, isWinner: true });
    const text = JSON.stringify(res.body);
    // no identity keys at all ("eligibleVoters" is an aggregate count, not an identity)
    expect(text).not.toMatch(/"(userId|user_id|voterId|voterUserId|receiptCode|username|studentId)"/);
  });

  it('club results are only visible to subscribers of that club', async () => {
    const ev = await createEvent(admin, { eventType: 'club', clubId: 5, resultsPolicy: 'auto_on_close' });
    const member = await registerAndLogin();
    const outsider = await registerAndLogin();
    await member.client.post('/api/v1/clubs/5/subscribe');
    await castVoteFlow(member.client, member.phone, ev.id, ev.options[0].id);
    await setEventTimes(ev.id, -2 * HOUR, -1000);
    await runLifecycleSweep();

    expect((await member.client.get(`/api/v1/results/${ev.id}`)).status).toBe(200);
    expect((await member.client.get('/api/v1/results/clubs')).body.data).toHaveLength(1);
    const blocked = await outsider.client.get(`/api/v1/results/${ev.id}`);
    expect(blocked.status).toBe(403);
    expect(JSON.stringify(blocked.body)).not.toMatch(/votes|percentage/i);
    expect((await outsider.client.get('/api/v1/results/clubs')).body.data).toEqual([]);
    // club results never leak through the university endpoint
    expect((await outsider.client.get('/api/v1/results/university')).body.data).toEqual([]);
  });

  it('the Admin can withhold published results again', async () => {
    const ev = await createEvent(admin, { resultsPolicy: 'auto_on_close' });
    const { client } = await registerAndLogin();
    await setEventTimes(ev.id, -2 * HOUR, -1000);
    await runLifecycleSweep();
    expect((await client.get(`/api/v1/results/${ev.id}`)).status).toBe(200);
    await admin.post(`/api/v1/admin/events/${ev.id}/withhold-results`);
    expect((await client.get(`/api/v1/results/${ev.id}`)).status).toBe(404);
  });
});

describe('event administration rules', () => {
  it('validates the number of options, dates and club consistency', async () => {
    const bad = [
      eventBody({ options: [{ title: 'only one' }] }),
      eventBody({ options: Array.from({ length: 5 }, (_, i) => ({ title: `o${i}` })) }),
      eventBody({ startTime: new Date(Date.now() + HOUR).toISOString(), endTime: new Date(Date.now()).toISOString() }),
      eventBody({ eventType: 'club', clubId: null }),
      eventBody({ eventType: 'university', clubId: 1 }),
      eventBody({ eventType: 'club', clubId: 9999 })
    ];
    for (const body of bad) expect((await admin.post('/api/v1/admin/events', body)).status).toBeGreaterThanOrEqual(400);
    // 2, 3 and 4 options are all accepted
    for (const n of [2, 3, 4]) {
      const r = await admin.post('/api/v1/admin/events', eventBody({ title: `Event with ${n} options`, options: Array.from({ length: n }, (_, i) => ({ title: `Choice ${i + 1}` })) }));
      expect(r.status).toBe(201);
      expect(r.body.data.options).toHaveLength(n);
    }
  });

  it('does not silently change options once votes exist', async () => {
    const ev = await createEvent(admin);
    const { client, phone } = await registerAndLogin();
    await castVoteFlow(client, phone, ev.id, ev.options[0].id);
    const edit = await admin.patch(`/api/v1/admin/events/${ev.id}`, { options: [{ title: 'Changed 1' }, { title: 'Changed 2' }], confirm: true });
    expect(edit.status).toBe(409);
    expect(edit.body.error.code).toBe('event_has_votes');
    const title = await admin.patch(`/api/v1/admin/events/${ev.id}`, { title: 'A clearer title' });
    expect(title.status).toBe(409);
    expect(title.body.error.code).toBe('confirmation_required');
    const confirmed = await admin.patch(`/api/v1/admin/events/${ev.id}`, { title: 'A clearer title', confirm: true });
    expect(confirmed.status).toBe(200);
  });

  it('only drafts can be deleted; published events are cancelled', async () => {
    const draft = await createEvent(admin, { publish: false });
    const live = await createEvent(admin);
    expect((await admin.delete(`/api/v1/admin/events/${live.id}`)).status).toBe(409);
    expect((await admin.delete(`/api/v1/admin/events/${draft.id}`)).status).toBe(200);
    expect((await admin.post(`/api/v1/admin/events/${live.id}/cancel`)).status).toBe(200);
  });

  it('closing early finalises immediately and rejects further votes', async () => {
    const ev = await createEvent(admin);
    const { client, phone } = await registerAndLogin();
    await castVoteFlow(client, phone, ev.id, ev.options[0].id);
    const closed = await admin.post(`/api/v1/admin/events/${ev.id}/close`);
    expect(closed.status).toBe(200);
    expect(closed.body.data.status).toBe('closed');
    const late = await registerAndLogin();
    expect((await castVoteFlow(late.client, late.phone, ev.id, ev.options[0].id)).status).toBe(409);
  });
});
