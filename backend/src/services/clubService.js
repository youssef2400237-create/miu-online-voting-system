import { isDuplicateError, query, queryOne, withTransaction } from '../config/db.js';
import { conflict, forbidden, notFound } from '../utils/errors.js';
import { stateSql } from './lifecycle.js';
import { MAX_CLUB_SUBSCRIPTIONS } from './userService.js';

const serializeClub = (c) => ({
  id: c.id,
  name: c.name,
  description: c.description,
  logoPath: c.logo_path,
  isActive: c.is_active,
  subscribed: Boolean(c.subscribed_at),
  subscribedAt: c.subscribed_at ?? null
});

/** Active clubs plus any inactive club the student is still subscribed to (so they can leave it). */
export async function listClubsForUser(userId) {
  const rows = await query(
    `SELECT c.id, c.name, c.description, c.logo_path, c.is_active, cs.created_at AS subscribed_at
       FROM clubs c
       LEFT JOIN club_subscriptions cs ON cs.club_id = c.id AND cs.user_id = ?
      WHERE c.is_active = 1 OR cs.id IS NOT NULL
      ORDER BY c.name ASC`,
    [userId]
  );
  const clubs = rows.map(serializeClub);
  return { clubs, count: clubs.filter((c) => c.subscribed).length, limit: MAX_CLUB_SUBSCRIPTIONS };
}

export async function getClubForUser(userId, clubId) {
  const row = await queryOne(
    `SELECT c.id, c.name, c.description, c.logo_path, c.is_active, cs.created_at AS subscribed_at
       FROM clubs c LEFT JOIN club_subscriptions cs ON cs.club_id = c.id AND cs.user_id = ?
      WHERE c.id = ? AND (c.is_active = 1 OR cs.id IS NOT NULL)`,
    [userId, clubId]
  );
  if (!row) throw notFound('club_not_found', 'Club not found.');
  const events = await queryOne(
    `SELECT COUNT(*) AS n FROM events e WHERE e.club_id = ? AND ${stateSql('e')} = 'open'`,
    [clubId]
  );
  return { ...serializeClub(row), openEvents: Number(events.n) };
}

/**
 * Subscribes a student. The two-club ceiling cannot be a plain constraint, so the user's
 * row is locked (SELECT ... FOR UPDATE) before the count: concurrent subscribe requests
 * from the same student are serialised and the third one always sees two rows.
 */
export async function subscribe(user, clubId) {
  if (!['student', 'club_manager'].includes(user.role)) {
    throw forbidden('admin_cannot_subscribe', 'Administrator accounts cannot subscribe to clubs.');
  }
  return withTransaction(async (conn) => {
    await conn.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id]);
    const [clubRows] = await conn.execute('SELECT id, is_active FROM clubs WHERE id = ?', [clubId]);
    const club = clubRows[0];
    if (!club) throw notFound('club_not_found', 'Club not found.');
    if (!club.is_active) throw conflict('club_inactive', 'This club is not accepting subscriptions.');

    const [countRows] = await conn.execute('SELECT COUNT(*) AS n FROM club_subscriptions WHERE user_id = ?', [user.id]);
    const [dupRows] = await conn.execute('SELECT id FROM club_subscriptions WHERE user_id = ? AND club_id = ?', [user.id, clubId]);
    if (dupRows.length) throw conflict('already_subscribed', 'You are already subscribed to this club.');
    if (Number(countRows[0].n) >= MAX_CLUB_SUBSCRIPTIONS) {
      throw conflict('subscription_limit_reached', `You can subscribe to at most ${MAX_CLUB_SUBSCRIPTIONS} clubs. Unsubscribe from one first.`, {
        limit: MAX_CLUB_SUBSCRIPTIONS
      });
    }
    try {
      await conn.execute('INSERT INTO club_subscriptions (user_id, club_id) VALUES (?, ?)', [user.id, clubId]);
    } catch (err) {
      if (isDuplicateError(err)) throw conflict('already_subscribed', 'You are already subscribed to this club.');
      throw err;
    }
    return { subscribed: true, count: Number(countRows[0].n) + 1, limit: MAX_CLUB_SUBSCRIPTIONS };
  });
}

/**
 * Unsubscribe rule: while one of the club's events is open and the student has already voted
 * in it, they must stay subscribed until it closes. This stops "vote, leave, join another club,
 * vote again" within the same voting window and keeps the receipt <-> eligibility link intact.
 */
export async function unsubscribe(user, clubId) {
  return withTransaction(async (conn) => {
    await conn.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id]);
    const [subRows] = await conn.execute('SELECT id FROM club_subscriptions WHERE user_id = ? AND club_id = ?', [user.id, clubId]);
    if (!subRows.length) throw notFound('not_subscribed', 'You are not subscribed to this club.');

    const [locked] = await conn.execute(
      `SELECT e.id FROM events e
         JOIN vote_receipts r ON r.event_id = e.id AND r.user_id = ?
        WHERE e.club_id = ? AND ${stateSql('e')} = 'open' LIMIT 1`,
      [user.id, clubId]
    );
    if (locked.length) {
      throw conflict('unsubscribe_locked', 'You have already voted in an open event of this club. You can unsubscribe after it closes.');
    }
    await conn.execute('DELETE FROM club_subscriptions WHERE user_id = ? AND club_id = ?', [user.id, clubId]);
    const [countRows] = await conn.execute('SELECT COUNT(*) AS n FROM club_subscriptions WHERE user_id = ?', [user.id]);
    return { subscribed: false, count: Number(countRows[0].n), limit: MAX_CLUB_SUBSCRIPTIONS };
  });
}

/** The manager grant row for (user, club) or null. */
export async function getManagerGrant(userId, clubId, conn) {
  return queryOne(
    'SELECT user_id, club_id, can_create_events, can_delegate_vote FROM club_managers WHERE user_id = ? AND club_id = ?',
    [userId, clubId],
    conn
  );
}

export async function listManagedClubIds(userId) {
  const rows = await query('SELECT club_id FROM club_managers WHERE user_id = ?', [userId]);
  return rows.map((r) => r.club_id);
}
