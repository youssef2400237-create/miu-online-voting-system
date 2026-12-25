import { beforeEach, describe, expect, it } from 'vitest';
import { createAdminClient, HOUR, lastOtp, query, registerAndLogin, resetDb, skipCooldown } from './helpers.js';
import { runLifecycleSweep } from '../src/jobs/scheduler.js';

let admin;
beforeEach(async () => {
  await resetDb();
  admin = await createAdminClient();
});

const iso = (ms) => new Date(Date.now() + ms).toISOString();
const compBody = (o = {}) => ({
  title: 'Best club of the semester',
  description: 'Test competition',
  startTime: iso(-HOUR),
  endTime: iso(HOUR),
  resultsPolicy: 'manual',
  liveResults: false,
  publish: true,
  clubs: [{ clubId: 1 }, { clubId: 2 }, { clubId: 3 }, { clubId: 4 }],
  ...o
});
const create = async (o) => {
  const r = await admin.post('/api/v1/admin/competitions', compBody(o));
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return r.body.data;
};
async function vote(client, phone, id, clubId) {
  await skipCooldown();
  const ver = await client.post(`/api/v1/competitions/${id}/voting-verification`, {});
  if (ver.status !== 200) return ver;
  return client.post(`/api/v1/competitions/${id}/votes`, { clubId, challengeId: ver.body.data.challengeId, code: lastOtp(phone) });
}
const setEnd = (id, startMs, endMs) =>
  query('UPDATE competitions SET start_time = ?, end_time = ? WHERE id = ?', [iso(startMs).slice(0, 23).replace('T', ' '), iso(endMs).slice(0, 23).replace('T', ' '), id]);

describe('club competition', () => {
  it('accepts 2-4 existing clubs and rejects anything else', async () => {
    for (const n of [2, 3, 4]) {
      const r = await admin.post('/api/v1/admin/competitions', compBody({ title: `Competition with ${n} clubs`, clubs: Array.from({ length: n }, (_, i) => ({ clubId: i + 1 })) }));
      expect(r.status).toBe(201);
      expect(r.body.data.clubs).toHaveLength(n);
    }
    const bad = [
      compBody({ clubs: [{ clubId: 1 }] }),
      compBody({ clubs: [1, 2, 3, 4, 5].map((clubId) => ({ clubId })) }),
      compBody({ clubs: [{ clubId: 1 }, { clubId: 1 }] }),
      compBody({ clubs: [{ clubId: 1 }, { clubId: 9999 }] }),
      compBody({ startTime: iso(HOUR), endTime: iso(-HOUR) })
    ];
    for (const b of bad) expect((await admin.post('/api/v1/admin/competitions', b)).status).toBeGreaterThanOrEqual(400);
    await query('UPDATE clubs SET is_active = 0 WHERE id = 2');
    expect((await admin.post('/api/v1/admin/competitions', compBody({ clubs: [{ clubId: 1 }, { clubId: 2 }] }))).status).toBe(409);
  });

  it('lets each student vote once and rejects clubs outside the competition', async () => {
    const c = await create({ clubs: [{ clubId: 1 }, { clubId: 2 }] });
    const a = await registerAndLogin();
    expect((await vote(a.client, a.phone, c.id, 3)).status).toBe(400);
    const ok = await vote(a.client, a.phone, c.id, 1);
    expect(ok.status).toBe(201);
    const dup = await vote(a.client, a.phone, c.id, 2);
    expect(dup.status).toBe(409);
    expect((await query('SELECT COUNT(*) AS n FROM competition_ballots'))[0].n).toBe(1);
    const cols = await query("SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'competition_ballots'");
    expect(cols.map((x) => x.c).sort()).toEqual(['club_id', 'competition_id', 'id']);
  });

  it('rejects votes outside the window, and when unpublished', async () => {
    const draft = await create({ publish: false });
    const a = await registerAndLogin();
    expect((await vote(a.client, a.phone, draft.id, 1)).status).toBe(404);
    const future = await create({ title: 'Future competition', startTime: iso(HOUR), endTime: iso(2 * HOUR) });
    expect((await vote(a.client, a.phone, future.id, 1)).status).toBe(409);
    const past = await create({ title: 'Past competition' });
    await setEnd(past.id, -2 * HOUR, -1000);
    expect((await vote(a.client, a.phone, past.id, 1)).status).toBe(409);
  });

  it('exposes no totals to students while voting is open (hidden from the API payload)', async () => {
    const c = await create();
    const a = await registerAndLogin();
    const b = await registerAndLogin();
    await vote(a.client, a.phone, c.id, 1);
    await vote(b.client, b.phone, c.id, 1);
    const list = await a.client.get('/api/v1/competitions');
    const one = await a.client.get(`/api/v1/competitions/${c.id}`);
    for (const body of [JSON.stringify(list.body), JSON.stringify(one.body)]) {
      expect(body).not.toMatch(/votes|percentage|totalVotes|winners/);
    }
    expect(one.body.data.resultsVisible).toBe(false);
    expect(one.body.data.hasVoted).toBe(true);
    // but the Admin sees the aggregate
    expect((await admin.get(`/api/v1/admin/competitions/${c.id}`)).body.data.totalVotes).toBe(2);
  });

  it('shows live aggregates only when the Admin enabled live results', async () => {
    const c = await create({ liveResults: true });
    const a = await registerAndLogin();
    await vote(a.client, a.phone, c.id, 2);
    const one = await a.client.get(`/api/v1/competitions/${c.id}`);
    expect(one.body.data.resultsVisible).toBe(true);
    expect(one.body.data.isLive).toBe(true);
    expect(one.body.data.clubs.find((x) => x.clubId === 2).votes).toBe(1);
    expect(JSON.stringify(one.body)).not.toMatch(/userId|username|receipt_code/);
  });

  it('closes automatically, ranks clubs and names the winner once results are published', async () => {
    const c = await create({ resultsPolicy: 'manual' });
    const voters = [await registerAndLogin(), await registerAndLogin(), await registerAndLogin()];
    await vote(voters[0].client, voters[0].phone, c.id, 3);
    await vote(voters[1].client, voters[1].phone, c.id, 3);
    await vote(voters[2].client, voters[2].phone, c.id, 1);
    await setEnd(c.id, -2 * HOUR, -1000);
    await runLifecycleSweep();
    // closed but not published: students still see nothing
    expect(JSON.stringify((await voters[0].client.get(`/api/v1/competitions/${c.id}`)).body)).not.toMatch(/votes|winners/);
    expect((await voters[0].client.get('/api/v1/results/competitions')).body.data).toEqual([]);

    await admin.post(`/api/v1/admin/competitions/${c.id}/publish-results`);
    const res = await voters[0].client.get(`/api/v1/competitions/${c.id}`);
    expect(res.body.data.resultsVisible).toBe(true);
    expect(res.body.data.totalVotes).toBe(3);
    expect(res.body.data.winners).toEqual([3]);
    const ranked = [...res.body.data.clubs].sort((a, b) => a.rank - b.rank);
    expect(ranked[0]).toMatchObject({ clubId: 3, votes: 2, rank: 1, isWinner: true });
    expect(ranked[1]).toMatchObject({ clubId: 1, votes: 1, rank: 2 });
    expect((await voters[0].client.get('/api/v1/results/competitions')).body.data).toHaveLength(1);

    await admin.post(`/api/v1/admin/competitions/${c.id}/withhold-results`);
    expect(JSON.stringify((await voters[0].client.get(`/api/v1/competitions/${c.id}`)).body)).not.toMatch(/winners/);
  });

  it('shares the win on a tie', async () => {
    const c = await create({ resultsPolicy: 'auto_on_close', clubs: [{ clubId: 1 }, { clubId: 2 }] });
    const a = await registerAndLogin();
    const b = await registerAndLogin();
    await vote(a.client, a.phone, c.id, 1);
    await vote(b.client, b.phone, c.id, 2);
    await setEnd(c.id, -2 * HOUR, -1000);
    await runLifecycleSweep();
    const res = await a.client.get(`/api/v1/competitions/${c.id}`);
    expect(res.body.data.isTie).toBe(true);
    expect(res.body.data.winners.sort()).toEqual([1, 2]);
  });

  it('does not allow changing clubs once votes exist and never lets students administer competitions', async () => {
    const c = await create();
    const a = await registerAndLogin();
    await vote(a.client, a.phone, c.id, 1);
    const edit = await admin.patch(`/api/v1/admin/competitions/${c.id}`, { clubs: [{ clubId: 5 }, { clubId: 6 }], confirm: true });
    expect(edit.status).toBe(409);
    expect((await a.client.post('/api/v1/admin/competitions', compBody())).status).toBe(403);
  });
});
