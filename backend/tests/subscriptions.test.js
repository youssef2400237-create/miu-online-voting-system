import { beforeEach, describe, expect, it } from 'vitest';
import { createAdminClient, createEvent, query, registerAndLogin, resetDb, setEventTimes, castVoteFlow } from './helpers.js';

beforeEach(resetDb);

describe('club subscriptions (two-club limit)', () => {
  it('lists the nine seeded clubs from the database', async () => {
    const { client } = await registerAndLogin();
    const res = await client.get('/api/v1/clubs');
    expect(res.status).toBe(200);
    expect(res.body.data.clubs.map((c) => c.name).sort()).toEqual(['ACBC', 'Citer', 'Dimas', 'El Warsh', 'MSP', 'SMS', 'Sport Club', 'Toners', 'Utopia']);
    expect(res.body.data.limit).toBe(2);
    expect(res.body.data.count).toBe(0);
  });

  it('allows the first and second subscription, rejects the third', async () => {
    const { client } = await registerAndLogin();
    const first = await client.post('/api/v1/clubs/1/subscribe');
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ count: 1, limit: 2 });
    const second = await client.post('/api/v1/clubs/2/subscribe');
    expect(second.status).toBe(200);
    expect(second.body.data.count).toBe(2);
    const third = await client.post('/api/v1/clubs/3/subscribe');
    expect(third.status).toBe(409);
    expect(third.body.error.code).toBe('subscription_limit_reached');
    expect((await query('SELECT COUNT(*) AS n FROM club_subscriptions'))[0].n).toBe(2);
  });

  it('rejects a duplicate subscription', async () => {
    const { client } = await registerAndLogin();
    await client.post('/api/v1/clubs/1/subscribe');
    const again = await client.post('/api/v1/clubs/1/subscribe');
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('already_subscribed');
  });

  it('enforces the limit under concurrent requests', async () => {
    const { client } = await registerAndLogin();
    const results = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map((id) => client.post(`/api/v1/clubs/${id}/subscribe`)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(2);
    expect(results.filter((r) => r.status === 409)).toHaveLength(6);
    expect((await query('SELECT COUNT(*) AS n FROM club_subscriptions'))[0].n).toBe(2);
  });

  it('allows subscribing to another club after unsubscribing', async () => {
    const { client } = await registerAndLogin();
    await client.post('/api/v1/clubs/1/subscribe');
    await client.post('/api/v1/clubs/2/subscribe');
    expect((await client.delete('/api/v1/clubs/1/subscribe')).status).toBe(200);
    expect((await client.post('/api/v1/clubs/3/subscribe')).status).toBe(200);
    expect((await client.delete('/api/v1/clubs/9/subscribe')).status).toBe(404); // not subscribed
  });

  it('does not allow subscribing to inactive or unknown clubs, and admins cannot subscribe', async () => {
    const { client } = await registerAndLogin();
    await query('UPDATE clubs SET is_active = 0 WHERE id = 4');
    expect((await client.post('/api/v1/clubs/4/subscribe')).status).toBe(409);
    expect((await client.post('/api/v1/clubs/999/subscribe')).status).toBe(404);
    const admin = await createAdminClient();
    expect((await admin.post('/api/v1/clubs/1/subscribe')).status).toBe(403);
  });

  it('two different students are limited independently', async () => {
    const a = await registerAndLogin();
    const b = await registerAndLogin();
    await a.client.post('/api/v1/clubs/1/subscribe');
    await a.client.post('/api/v1/clubs/2/subscribe');
    expect((await b.client.post('/api/v1/clubs/1/subscribe')).status).toBe(200);
  });

  it('keeps a student subscribed while they have voted in an open event of that club', async () => {
    const admin = await createAdminClient();
    const { client, phone } = await registerAndLogin();
    await client.post('/api/v1/clubs/1/subscribe');
    const ev = await createEvent(admin, { eventType: 'club', clubId: 1 });
    const vote = await castVoteFlow(client, phone, ev.id, ev.options[0].id);
    expect(vote.status).toBe(201);
    const leave = await client.delete('/api/v1/clubs/1/subscribe');
    expect(leave.status).toBe(409);
    expect(leave.body.error.code).toBe('unsubscribe_locked');
    await setEventTimes(ev.id, -2 * 3600e3, -3600e3); // event ended
    expect((await client.delete('/api/v1/clubs/1/subscribe')).status).toBe(200);
  });
});
