import { placeholders, query, queryOne, withTransaction } from '../config/db.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { toSqlDate } from '../config/db.js';
import { recordAudit } from './auditService.js';
import { getManagerGrant } from './clubService.js';
import { buildTally, canTransition, dbNow, stateSql } from './lifecycle.js';
import { MAX_CLUB_SUBSCRIPTIONS } from './userService.js';

const EVENT_SELECT = `
  e.id, e.event_type, e.club_id, e.category, e.title, e.description, e.question, e.cover_image_path,
  e.start_time, e.end_time, e.status, e.results_policy, e.eligible_faculty_id, e.allow_delegated_voting,
  e.created_by, e.published_at, e.closed_at, e.cancelled_at, e.results_published_at,
  e.final_total_votes, e.final_eligible_voters, e.created_at, e.updated_at,
  ${stateSql('e')} AS state,
  c.name AS club_name, c.logo_path AS club_logo_path, c.is_active AS club_is_active`;

const EVENT_FROM = 'FROM events e LEFT JOIN clubs c ON c.id = e.club_id';

export const VOTER_ROLES = ['student', 'club_manager'];

// ------------------------------------------------------------------ serializers

function baseEvent(row) {
  return {
    id: row.id,
    eventType: row.event_type,
    clubId: row.club_id,
    clubName: row.club_name ?? null,
    clubLogoPath: row.club_logo_path ?? null,
    category: row.category,
    title: row.title,
    description: row.description,
    question: row.question,
    coverImagePath: row.cover_image_path,
    startTime: row.start_time,
    endTime: row.end_time,
    state: row.state,
    resultsPublished: row.status === 'results_published'
  };
}

export function serializeOption(o) {
  return { id: o.id, position: o.position, title: o.title, description: o.description, imagePath: o.image_path };
}

export function serializeEventAdmin(row) {
  return {
    ...baseEvent(row),
    status: row.status,
    resultsPolicy: row.results_policy,
    eligibleFacultyId: row.eligible_faculty_id,
    allowDelegatedVoting: row.allow_delegated_voting,
    createdBy: row.created_by,
    publishedAt: row.published_at,
    closedAt: row.closed_at,
    cancelledAt: row.cancelled_at,
    resultsPublishedAt: row.results_published_at,
    finalTotalVotes: row.final_total_votes,
    finalEligibleVoters: row.final_eligible_voters,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export async function loadOptions(eventIds, conn) {
  if (!eventIds.length) return new Map();
  const rows = await query(
    `SELECT id, event_id, position, title, description, image_path FROM event_options
      WHERE event_id IN (${placeholders(eventIds)}) ORDER BY event_id, position`,
    eventIds,
    conn
  );
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.event_id)) map.set(r.event_id, []);
    map.get(r.event_id).push(serializeOption(r));
  }
  return map;
}

export async function getEventRow(eventId, conn) {
  return queryOne(`SELECT ${EVENT_SELECT} ${EVENT_FROM} WHERE e.id = ?`, [eventId], conn);
}

// ------------------------------------------------------------------- eligibility

/** Number of accounts that may vote in the event (verified, active, voter roles, club/faculty rules). */
export async function countEligibleVoters(event, conn) {
  const params = [];
  let sql = `SELECT COUNT(*) AS n FROM users u
              WHERE u.is_active = 1 AND u.deleted_at IS NULL AND u.phone_verified_at IS NOT NULL
                AND u.role IN ('student','club_manager')`;
  if (event.eligible_faculty_id) {
    sql += ' AND u.faculty_id = ?';
    params.push(event.eligible_faculty_id);
  }
  if (event.event_type === 'club') {
    sql += ' AND EXISTS (SELECT 1 FROM club_subscriptions cs WHERE cs.user_id = u.id AND cs.club_id = ?)';
    params.push(event.club_id);
  }
  const row = await queryOne(sql, params, conn);
  return Number(row.n);
}

/**
 * Single place that decides whether `user` may vote in `event` right now.
 * Throws a precise AppError otherwise. Called before the OTP is issued and again,
 * inside the vote transaction, right before the ballot is written.
 */
export async function assertCanVote(user, event, conn) {
  if (!VOTER_ROLES.includes(user.role)) throw forbidden('role_cannot_vote', 'This account type cannot vote.');
  if (['draft', 'cancelled'].includes(event.state)) throw notFound('event_not_found', 'Event not found.');
  if (event.state === 'scheduled') throw conflict('event_not_started', 'Voting for this event has not started yet.');
  if (event.state !== 'open') throw conflict('event_closed', 'Voting for this event is closed.');

  if (event.event_type === 'club') {
    if (!event.club_is_active) throw conflict('club_inactive', 'This club is not active.');
    const sub = await queryOne('SELECT id FROM club_subscriptions WHERE user_id = ? AND club_id = ?', [user.id, event.club_id], conn);
    if (!sub) throw clubSubscriptionRequired(event);
  }
  if (event.eligible_faculty_id) {
    const u = await queryOne('SELECT faculty_id FROM users WHERE id = ?', [user.id], conn);
    if (!u || u.faculty_id !== event.eligible_faculty_id) {
      throw forbidden('not_eligible', 'This event is restricted to another faculty.');
    }
  }
  const voted = await queryOne('SELECT id FROM vote_receipts WHERE event_id = ? AND user_id = ?', [event.id, user.id], conn);
  if (voted) throw conflict('already_voted', 'You have already voted in this event.');
}

function clubSubscriptionRequired(event) {
  return forbidden('club_subscription_required', 'You must subscribe to this club to access its voting events.', {
    clubId: event.club_id,
    clubName: event.club_name,
    limit: MAX_CLUB_SUBSCRIPTIONS
  });
}

// ------------------------------------------------------------- student listings

const escapeLike = (s) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

function matchesStatus(state, status) {
  if (status === 'all') return true;
  if (status === 'active') return state === 'open';
  if (status === 'upcoming') return state === 'scheduled';
  return state === 'closed' || state === 'results_published';
}

/**
 * Lists published events of one type for a user.
 * Club events of clubs the user has NOT subscribed to are returned "locked":
 * only title/club/time are exposed, never the question, options or images.
 */
export async function listEventsForUser(user, eventType, { status = 'all', search } = {}) {
  const params = [user.id, user.id];
  let where = `e.event_type = ? AND e.status IN ('published','closed','results_published')`;
  params.push(eventType);
  if (eventType === 'club') where += ' AND c.is_active = 1';
  const me = await queryOne('SELECT faculty_id FROM users WHERE id = ?', [user.id]);
  where += ' AND (e.eligible_faculty_id IS NULL OR e.eligible_faculty_id <=> ?)';
  params.push(me?.faculty_id ?? null);
  if (search) {
    where += " AND e.title LIKE ? ESCAPE '\\\\'";
    params.push(`%${escapeLike(search)}%`);
  }

  const rows = await query(
    `SELECT ${EVENT_SELECT},
            (SELECT r.receipt_code FROM vote_receipts r WHERE r.event_id = e.id AND r.user_id = ?) AS my_receipt,
            (SELECT 1 FROM club_subscriptions cs WHERE cs.club_id = e.club_id AND cs.user_id = ?) AS is_subscribed
       ${EVENT_FROM}
      WHERE ${where}
      ORDER BY FIELD(${stateSql('e')}, 'open', 'scheduled', 'closed', 'results_published'), e.end_time ASC, e.id DESC`,
    params
  );

  const visible = rows.filter((r) => matchesStatus(r.state, status));
  const accessible = visible.filter((r) => eventType === 'university' || r.is_subscribed);
  const optionsByEvent = await loadOptions(accessible.map((r) => r.id));

  const events = visible.map((r) => {
    const hasVoted = Boolean(r.my_receipt);
    if (eventType === 'club' && !r.is_subscribed) {
      return {
        id: r.id,
        eventType: r.event_type,
        clubId: r.club_id,
        clubName: r.club_name,
        clubLogoPath: r.club_logo_path,
        title: r.title,
        startTime: r.start_time,
        endTime: r.end_time,
        state: r.state,
        locked: true,
        hasVoted: false,
        canVote: false
      };
    }
    return {
      ...baseEvent(r),
      options: optionsByEvent.get(r.id) ?? [],
      locked: false,
      hasVoted,
      canVote: VOTER_ROLES.includes(user.role) && r.state === 'open' && !hasVoted
    };
  });

  let subscriptionCount;
  if (eventType === 'club') {
    subscriptionCount = Number((await queryOne('SELECT COUNT(*) AS n FROM club_subscriptions WHERE user_id = ?', [user.id])).n);
  }
  return { events, subscriptionCount, subscriptionLimit: MAX_CLUB_SUBSCRIPTIONS };
}

/** Detail for the voting page. Enforces visibility and club eligibility server-side. */
export async function getEventForUser(user, eventId) {
  const row = await getEventRow(eventId);
  if (!row || ['draft', 'cancelled'].includes(row.state)) throw notFound('event_not_found', 'Event not found.');

  if (row.event_type === 'club') {
    if (!row.club_is_active) throw notFound('event_not_found', 'Event not found.');
    const sub = await queryOne('SELECT id FROM club_subscriptions WHERE user_id = ? AND club_id = ?', [user.id, row.club_id]);
    if (!sub) throw clubSubscriptionRequired(row);
  }
  if (row.eligible_faculty_id) {
    const me = await queryOne('SELECT faculty_id FROM users WHERE id = ?', [user.id]);
    if (me?.faculty_id !== row.eligible_faculty_id) throw forbidden('not_eligible', 'This event is restricted to another faculty.');
  }
  const receipt = await queryOne('SELECT receipt_code, created_at FROM vote_receipts WHERE event_id = ? AND user_id = ?', [eventId, user.id]);
  const options = (await loadOptions([eventId])).get(eventId) ?? [];
  const hasVoted = Boolean(receipt);
  return {
    ...baseEvent(row),
    options,
    hasVoted,
    receiptCode: receipt?.receipt_code ?? null,
    votedAt: receipt?.created_at ?? null,
    canVote: VOTER_ROLES.includes(user.role) && row.state === 'open' && !hasVoted
  };
}

// ------------------------------------------------------------------ admin reads

export async function listEventsAdmin({ type, status, clubId, search, scopeClubIds } = {}) {
  const where = [];
  const params = [];
  if (type) {
    where.push('e.event_type = ?');
    params.push(type);
  }
  if (status) {
    where.push('e.status = ?');
    params.push(status);
  }
  if (clubId) {
    where.push('e.club_id = ?');
    params.push(clubId);
  }
  if (scopeClubIds) {
    if (!scopeClubIds.length) return [];
    where.push(`e.club_id IN (${placeholders(scopeClubIds)})`);
    params.push(...scopeClubIds);
  }
  if (search) {
    where.push("e.title LIKE ? ESCAPE '\\\\'");
    params.push(`%${escapeLike(search)}%`);
  }
  const rows = await query(
    `SELECT ${EVENT_SELECT},
            (SELECT COUNT(*) FROM vote_receipts r WHERE r.event_id = e.id) AS votes_cast
       ${EVENT_FROM}
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY e.created_at DESC, e.id DESC LIMIT 500`,
    params
  );
  return rows.map((r) => ({ ...serializeEventAdmin(r), votesCast: Number(r.votes_cast) }));
}

/** Counts per option straight from the ballots (admin/manager only - may be unpublished). */
export async function liveTally(eventId, conn) {
  const rows = await query(
    `SELECT o.id, o.position, o.title, o.description, o.image_path, COUNT(b.id) AS votes
       FROM event_options o LEFT JOIN ballots b ON b.option_id = o.id AND b.event_id = o.event_id
      WHERE o.event_id = ? GROUP BY o.id ORDER BY o.position`,
    [eventId],
    conn
  );
  return rows.map((o) => ({ id: o.id, position: o.position, title: o.title, description: o.description, imagePath: o.image_path, votes: Number(o.votes) }));
}

export async function finalTally(eventId, conn) {
  const rows = await query(
    `SELECT o.id, o.position, o.title, o.description, o.image_path, r.vote_count AS votes
       FROM event_options o JOIN event_results r ON r.option_id = o.id AND r.event_id = o.event_id
      WHERE o.event_id = ? ORDER BY o.position`,
    [eventId],
    conn
  );
  return rows.map((o) => ({ id: o.id, position: o.position, title: o.title, description: o.description, imagePath: o.image_path, votes: Number(o.votes) }));
}

/** Full admin/manager view: options, tallies (even unpublished), eligible voters, participation. */
export async function getEventAdminDetail(eventId) {
  const row = await getEventRow(eventId);
  if (!row) throw notFound('event_not_found', 'Event not found.');
  const finalized = row.status === 'closed' || row.status === 'results_published';
  const items = finalized && row.final_total_votes !== null ? await finalTally(eventId) : await liveTally(eventId);
  const tally = buildTally(items);
  const votesCast = Number((await queryOne('SELECT COUNT(*) AS n FROM vote_receipts WHERE event_id = ?', [eventId])).n);
  const eligibleVoters = row.final_eligible_voters ?? (await countEligibleVoters(row));
  return {
    ...serializeEventAdmin(row),
    options: tally.rows,
    winners: tally.winners,
    isTie: tally.isTie,
    totalVotes: tally.total,
    votesCast,
    eligibleVoters,
    participationRate: eligibleVoters > 0 ? Math.round((votesCast / eligibleVoters) * 1000) / 10 : 0,
    hasVotes: votesCast > 0
  };
}

// ------------------------------------------------------------------- scope rules

/**
 * Admins may act on any event. Club managers only on events of clubs they manage,
 * and only to create/edit when the Admin granted can_create_events for that club.
 */
export async function assertEventScope(actor, event, { write = false } = {}, conn) {
  if (actor.role === 'admin') return;
  if (actor.role !== 'club_manager' || event.event_type !== 'club') throw forbidden('forbidden_scope');
  const grant = await getManagerGrant(actor.id, event.club_id, conn);
  if (!grant) throw forbidden('forbidden_scope', 'You do not manage this club.');
  if (write && !grant.can_create_events) throw forbidden('manager_event_permission_required', 'An Admin has not granted you permission to manage events for this club.');
}

async function assertClubUsable(clubId, conn) {
  const club = await queryOne('SELECT id, is_active FROM clubs WHERE id = ?', [clubId], conn);
  if (!club) throw badRequest('validation_error', 'Validation failed.', [{ field: 'clubId', message: 'validation.clubNotFound' }]);
  if (!club.is_active) throw conflict('club_inactive', 'This club is not active.');
}

async function assertFacultyExists(facultyId, conn) {
  if (!facultyId) return;
  const f = await queryOne('SELECT id FROM faculties WHERE id = ?', [facultyId], conn);
  if (!f) throw badRequest('validation_error', 'Validation failed.', [{ field: 'eligibleFacultyId', message: 'validation.faculty' }]);
}

// ----------------------------------------------------------------------- writes

export async function createEvent(actor, input, { ip } = {}) {
  if (actor.role === 'club_manager') {
    if (input.eventType !== 'club') throw forbidden('forbidden_scope', 'Club managers can only create club events.');
    await assertEventScope(actor, { event_type: 'club', club_id: input.clubId }, { write: true });
  }
  return withTransaction(async (conn) => {
    if (input.eventType === 'club') await assertClubUsable(input.clubId, conn);
    await assertFacultyExists(input.eligibleFacultyId, conn);
    const now = await dbNow(conn);
    if (input.publish && input.endTime <= now) {
      throw badRequest('validation_error', 'Validation failed.', [{ field: 'endTime', message: 'validation.endInFuture' }]);
    }
    const [result] = await conn.execute(
      `INSERT INTO events
         (event_type, club_id, category, title, description, question, cover_image_path, start_time, end_time,
          status, results_policy, eligible_faculty_id, allow_delegated_voting, created_by, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.eventType,
        input.clubId,
        input.category,
        input.title,
        input.description,
        input.question,
        input.coverImagePath,
        toSqlDate(input.startTime),
        toSqlDate(input.endTime),
        input.publish ? 'published' : 'draft',
        input.resultsPolicy,
        input.eligibleFacultyId,
        input.allowDelegatedVoting ? 1 : 0,
        actor.id,
        input.publish ? toSqlDate(now) : null
      ]
    );
    const eventId = result.insertId;
    await insertOptions(conn, eventId, input.options);
    await recordAudit(conn, {
      actor,
      action: input.publish ? 'event.create_and_publish' : 'event.create',
      entityType: 'event',
      entityId: eventId,
      details: { title: input.title, eventType: input.eventType, clubId: input.clubId, optionCount: input.options.length },
      ip
    });
    return eventId;
  });
}

async function insertOptions(conn, eventId, options) {
  for (let i = 0; i < options.length; i += 1) {
    const o = options[i];
    await conn.execute(
      'INSERT INTO event_options (event_id, position, title, description, image_path) VALUES (?, ?, ?, ?, ?)',
      [eventId, i + 1, o.title, o.description, o.imagePath]
    );
  }
}

const SENSITIVE_KEYS = ['eventType', 'clubId', 'question', 'eligibleFacultyId', 'options', 'allowDelegatedVoting', 'startTime'];
const ZERO_VOTE_SAFE = ['category', 'title', 'description', 'coverImagePath', 'endTime', 'resultsPolicy'];

export async function updateEvent(actor, eventId, input, { ip } = {}) {
  return withTransaction(async (conn) => {
    const [locked] = await conn.execute('SELECT * FROM events WHERE id = ? FOR UPDATE', [eventId]);
    const ev = locked[0];
    if (!ev) throw notFound('event_not_found', 'Event not found.');
    await assertEventScope(actor, ev, { write: true }, conn);

    const now = await dbNow(conn);
    const ended = ev.status === 'published' && new Date(`${ev.end_time.replace(' ', 'T')}Z`) <= now;
    if (!['draft', 'published'].includes(ev.status) || ended) {
      throw conflict('event_not_editable', 'This event can no longer be edited.');
    }

    const [[{ n: votes }]] = await conn.execute('SELECT COUNT(*) AS n FROM vote_receipts WHERE event_id = ?', [eventId]);
    const { confirm, ...changes } = input;
    const keys = Object.keys(changes);

    if (ev.status === 'published') {
      const touchedSensitive = keys.filter((k) => SENSITIVE_KEYS.includes(k));
      if (Number(votes) > 0 && touchedSensitive.length) {
        throw conflict('event_has_votes', 'Votes have already been cast. Voting options, eligibility and the start time can no longer be changed.', {
          fields: touchedSensitive
        });
      }
      if (!confirm) {
        throw conflict('confirmation_required', 'This event is already published. Confirm to apply the change.', { fields: keys });
      }
    }

    const nextType = changes.eventType ?? ev.event_type;
    const nextClub = changes.clubId !== undefined ? changes.clubId : ev.club_id;
    if (actor.role === 'club_manager' && (nextType !== 'club' || nextClub !== ev.club_id)) {
      throw forbidden('forbidden_scope', 'Club managers cannot move events between clubs.');
    }
    if (nextType === 'club' && !nextClub) throw badRequest('validation_error', 'Validation failed.', [{ field: 'clubId', message: 'validation.clubRequired' }]);
    if (nextType === 'university' && nextClub) throw badRequest('validation_error', 'Validation failed.', [{ field: 'clubId', message: 'validation.clubNotAllowed' }]);
    if (nextType === 'club') await assertClubUsable(nextClub, conn);
    if (changes.eligibleFacultyId !== undefined) await assertFacultyExists(changes.eligibleFacultyId, conn);

    const start = changes.startTime ?? new Date(`${ev.start_time.replace(' ', 'T')}Z`);
    const end = changes.endTime ?? new Date(`${ev.end_time.replace(' ', 'T')}Z`);
    if (end <= start) throw badRequest('validation_error', 'Validation failed.', [{ field: 'endTime', message: 'validation.endAfterStart' }]);
    if (ev.status === 'published' && end <= now) throw badRequest('validation_error', 'Validation failed.', [{ field: 'endTime', message: 'validation.endInFuture' }]);
    const delegated = changes.allowDelegatedVoting ?? Boolean(ev.allow_delegated_voting);
    if (nextType === 'university' && delegated) {
      throw badRequest('validation_error', 'Validation failed.', [{ field: 'allowDelegatedVoting', message: 'validation.delegatedClubOnly' }]);
    }

    const columnMap = {
      eventType: ['event_type', (v) => v],
      clubId: ['club_id', (v) => v],
      category: ['category', (v) => v],
      title: ['title', (v) => v],
      description: ['description', (v) => v],
      question: ['question', (v) => v],
      coverImagePath: ['cover_image_path', (v) => v],
      startTime: ['start_time', (v) => toSqlDate(v)],
      endTime: ['end_time', (v) => toSqlDate(v)],
      resultsPolicy: ['results_policy', (v) => v],
      eligibleFacultyId: ['eligible_faculty_id', (v) => v],
      allowDelegatedVoting: ['allow_delegated_voting', (v) => (v ? 1 : 0)]
    };
    const sets = [];
    const params = [];
    for (const key of keys) {
      if (key === 'options') continue;
      const [col, fmt] = columnMap[key];
      sets.push(`${col} = ?`);
      params.push(fmt(changes[key]));
    }
    // Moving to a university event drops club-only state.
    if (nextType === 'university') {
      if (!sets.some((s) => s.startsWith('club_id'))) {
        sets.push('club_id = ?');
        params.push(null);
      }
    }
    if (sets.length) await conn.execute(`UPDATE events SET ${sets.join(', ')} WHERE id = ?`, [...params, eventId]);

    if (changes.options) {
      await conn.execute('DELETE FROM event_options WHERE event_id = ?', [eventId]);
      await insertOptions(conn, eventId, changes.options);
    }

    await recordAudit(conn, {
      actor,
      action: 'event.update',
      entityType: 'event',
      entityId: eventId,
      details: {
        fields: keys,
        status: ev.status,
        sensitive: keys.filter((k) => SENSITIVE_KEYS.includes(k)),
        confirmed: Boolean(confirm)
      },
      ip
    });
    return eventId;
  });
}

async function lockEvent(conn, eventId) {
  const [rows] = await conn.execute('SELECT * FROM events WHERE id = ? FOR UPDATE', [eventId]);
  if (!rows[0]) throw notFound('event_not_found', 'Event not found.');
  return rows[0];
}

const sqlToDateLocal = (v) => new Date(`${String(v).replace(' ', 'T')}${String(v).includes('.') ? '' : '.000'}Z`);

export async function publishEvent(actor, eventId, { ip } = {}) {
  return withTransaction(async (conn) => {
    const ev = await lockEvent(conn, eventId);
    await assertEventScope(actor, ev, { write: true }, conn);
    if (!canTransition(ev.status, 'published') || ev.status !== 'draft') {
      throw conflict('invalid_transition', `A ${ev.status} event cannot be published.`);
    }
    const now = await dbNow(conn);
    if (sqlToDateLocal(ev.end_time) <= now) {
      throw badRequest('validation_error', 'Validation failed.', [{ field: 'endTime', message: 'validation.endInFuture' }]);
    }
    const [[{ n }]] = await conn.execute('SELECT COUNT(*) AS n FROM event_options WHERE event_id = ?', [eventId]);
    if (Number(n) < 2 || Number(n) > 4) throw badRequest('validation_error', 'Validation failed.', [{ field: 'options', message: 'validation.optionsCount' }]);
    if (ev.event_type === 'club') await assertClubUsable(ev.club_id, conn);
    await conn.execute("UPDATE events SET status = 'published', published_at = UTC_TIMESTAMP(3) WHERE id = ?", [eventId]);
    await recordAudit(conn, { actor, action: 'event.publish', entityType: 'event', entityId: eventId, details: { title: ev.title }, ip });
  });
}

export async function cancelEvent(actor, eventId, { ip } = {}) {
  return withTransaction(async (conn) => {
    const ev = await lockEvent(conn, eventId);
    await assertEventScope(actor, ev, { write: true }, conn);
    const now = await dbNow(conn);
    const ended = ev.status === 'published' && sqlToDateLocal(ev.end_time) <= now;
    if (!['draft', 'published'].includes(ev.status) || ended) {
      throw conflict('invalid_transition', `A ${ev.status} event cannot be cancelled.`);
    }
    const [[{ n }]] = await conn.execute('SELECT COUNT(*) AS n FROM vote_receipts WHERE event_id = ?', [eventId]);
    await conn.execute("UPDATE events SET status = 'cancelled', cancelled_at = UTC_TIMESTAMP(3) WHERE id = ?", [eventId]);
    await recordAudit(conn, {
      actor,
      action: 'event.cancel',
      entityType: 'event',
      entityId: eventId,
      details: { title: ev.title, previousStatus: ev.status, votesAlreadyCast: Number(n) },
      ip
    });
  });
}

/**
 * Writes the immutable final tally and moves a published event to `closed`
 * (or straight to `results_published` when the policy is auto_on_close).
 * Idempotent: only acts on events still in `published`.
 */
export async function finalizeEvent(conn, eventId, { actor = null, ip = null, reason = 'scheduled' } = {}) {
  const [rows] = await conn.execute('SELECT * FROM events WHERE id = ? FOR UPDATE', [eventId]);
  const ev = rows[0];
  if (!ev || ev.status !== 'published') return false;

  const [counts] = await conn.execute(
    `SELECT o.id, COUNT(b.id) AS votes FROM event_options o
       LEFT JOIN ballots b ON b.option_id = o.id AND b.event_id = o.event_id
      WHERE o.event_id = ? GROUP BY o.id`,
    [eventId]
  );
  let total = 0;
  for (const c of counts) {
    total += Number(c.votes);
    await conn.execute(
      `INSERT INTO event_results (event_id, option_id, vote_count) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE vote_count = VALUES(vote_count), finalized_at = UTC_TIMESTAMP(3)`,
      [eventId, c.id, Number(c.votes)]
    );
  }
  const eligible = await countEligibleVoters(ev, conn);
  const auto = ev.results_policy === 'auto_on_close';
  await conn.execute(
    `UPDATE events SET status = ?, closed_at = UTC_TIMESTAMP(3), final_total_votes = ?, final_eligible_voters = ?,
            results_published_at = ${auto ? 'UTC_TIMESTAMP(3)' : 'results_published_at'}
      WHERE id = ?`,
    [auto ? 'results_published' : 'closed', total, eligible, eventId]
  );
  await recordAudit(conn, {
    actor,
    action: auto ? 'event.close_and_publish_results' : 'event.close',
    entityType: 'event',
    entityId: eventId,
    details: { title: ev.title, reason, totalVotes: total, eligibleVoters: eligible },
    ip
  });
  return true;
}

export async function closeEvent(actor, eventId, { ip } = {}) {
  return withTransaction(async (conn) => {
    const ev = await lockEvent(conn, eventId);
    await assertEventScope(actor, ev, { write: true }, conn);
    if (ev.status !== 'published') throw conflict('invalid_transition', `A ${ev.status} event cannot be closed.`);
    const now = await dbNow(conn);
    if (sqlToDateLocal(ev.start_time) >= now) {
      throw conflict('event_not_open', 'The event has not started. Cancel it instead of closing it.');
    }
    if (sqlToDateLocal(ev.end_time) > now) {
      await conn.execute('UPDATE events SET end_time = ? WHERE id = ?', [toSqlDate(now), eventId]);
    }
    await finalizeEvent(conn, eventId, { actor, ip, reason: 'manual' });
  });
}

export async function publishResults(actor, eventId, { ip } = {}) {
  return withTransaction(async (conn) => {
    const ev = await lockEvent(conn, eventId);
    await assertEventScope(actor, ev, { write: false }, conn);
    if (actor.role !== 'admin') throw forbidden('forbidden_role');
    const now = await dbNow(conn);
    if (ev.status === 'published' && sqlToDateLocal(ev.end_time) <= now) {
      await finalizeEvent(conn, eventId, { actor, ip, reason: 'results_publication' });
    }
    const [fresh] = await conn.execute('SELECT status FROM events WHERE id = ?', [eventId]);
    if (fresh[0].status === 'results_published') return;
    if (fresh[0].status !== 'closed') throw conflict('event_not_closed', 'Results can only be published after the event has closed.');
    await conn.execute("UPDATE events SET status = 'results_published', results_published_at = UTC_TIMESTAMP(3) WHERE id = ?", [eventId]);
    await recordAudit(conn, { actor, action: 'event.results_publish', entityType: 'event', entityId: eventId, details: { title: ev.title }, ip });
  });
}

export async function withholdResults(actor, eventId, { ip } = {}) {
  if (actor.role !== 'admin') throw forbidden('forbidden_role');
  return withTransaction(async (conn) => {
    const ev = await lockEvent(conn, eventId);
    if (ev.status !== 'results_published') throw conflict('invalid_transition', 'Results are not published.');
    await conn.execute("UPDATE events SET status = 'closed', results_published_at = NULL WHERE id = ?", [eventId]);
    await recordAudit(conn, { actor, action: 'event.results_withhold', entityType: 'event', entityId: eventId, details: { title: ev.title }, ip });
  });
}

export async function deleteDraftEvent(actor, eventId, { ip } = {}) {
  if (actor.role !== 'admin') throw forbidden('forbidden_role');
  return withTransaction(async (conn) => {
    const ev = await lockEvent(conn, eventId);
    if (ev.status !== 'draft') throw conflict('event_not_deletable', 'Only draft events can be deleted. Cancel a published event instead.');
    await conn.execute('DELETE FROM events WHERE id = ?', [eventId]);
    await recordAudit(conn, { actor, action: 'event.delete_draft', entityType: 'event', entityId: eventId, details: { title: ev.title }, ip });
  });
}
