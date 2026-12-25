import { query, queryOne } from '../config/db.js';
import { forbidden, notFound } from '../utils/errors.js';
import { maskStudentId } from '../utils/phone.js';
import { getManagerGrant, listManagedClubIds } from './clubService.js';
import { assertEventScope, countEligibleVoters, getEventAdminDetail, getEventRow, listEventsAdmin } from './eventService.js';
import { stateSql } from './lifecycle.js';
import { isDelegatedVotingEnabled } from './settingsService.js';

/**
 * Club Manager read model. Strictly scoped to clubs the Admin assigned to the manager.
 * Managers only ever receive aggregates (counts) - never subscriber lists, emails, phone
 * numbers, or who voted for what. The single exception is the minimal "eligible voter" list
 * (id, username, masked student id) used for delegated voting, which is available only when
 * the Admin enabled delegated voting for the event and granted this manager the permission.
 */

export async function assertManagesClub(user, clubId) {
  const grant = await getManagerGrant(user.id, clubId);
  if (!grant) throw forbidden('forbidden_scope', 'You do not manage this club.');
  return grant;
}

export async function listMyManagedClubs(user) {
  const rows = await query(
    `SELECT c.id, c.name, c.description, c.logo_path, c.is_active, cm.can_create_events, cm.can_delegate_vote,
            (SELECT COUNT(*) FROM club_subscriptions cs WHERE cs.club_id = c.id) AS subscribers,
            (SELECT COUNT(*) FROM events e WHERE e.club_id = c.id AND ${stateSql('e')} = 'open') AS open_events
       FROM club_managers cm JOIN clubs c ON c.id = cm.club_id
      WHERE cm.user_id = ? ORDER BY c.name ASC`,
    [user.id]
  );
  const delegatedEnabled = await isDelegatedVotingEnabled();
  return {
    delegatedVotingEnabled: delegatedEnabled,
    clubs: rows.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      logoPath: c.logo_path,
      isActive: c.is_active,
      canCreateEvents: c.can_create_events,
      canDelegateVote: c.can_delegate_vote && delegatedEnabled,
      subscribers: Number(c.subscribers),
      openEvents: Number(c.open_events)
    }))
  };
}

export async function getClubStats(user, clubId) {
  const grant = await assertManagesClub(user, clubId);
  const club = await queryOne('SELECT id, name, description, logo_path, is_active FROM clubs WHERE id = ?', [clubId]);
  if (!club) throw notFound('club_not_found', 'Club not found.');
  const subscribers = Number((await queryOne('SELECT COUNT(*) AS n FROM club_subscriptions WHERE club_id = ?', [clubId])).n);
  const eligible = Number(
    (
      await queryOne(
        `SELECT COUNT(*) AS n FROM club_subscriptions cs JOIN users u ON u.id = cs.user_id
          WHERE cs.club_id = ? AND u.is_active = 1 AND u.deleted_at IS NULL AND u.phone_verified_at IS NOT NULL`,
        [clubId]
      )
    ).n
  );
  const events = await listEventsAdmin({ type: 'club', clubId });
  const withParticipation = [];
  for (const e of events) {
    const eligibleVoters = e.finalEligibleVoters ?? (await countEligibleVoters(await getEventRow(e.id)));
    withParticipation.push({
      id: e.id,
      title: e.title,
      state: e.state,
      status: e.status,
      startTime: e.startTime,
      endTime: e.endTime,
      resultsPublished: e.resultsPublished,
      votesCast: e.votesCast,
      eligibleVoters,
      participationRate: eligibleVoters > 0 ? Math.round((e.votesCast / eligibleVoters) * 1000) / 10 : 0
    });
  }
  return {
    club: { id: club.id, name: club.name, description: club.description, logoPath: club.logo_path, isActive: club.is_active },
    permissions: { canCreateEvents: Boolean(grant.can_create_events), canDelegateVote: Boolean(grant.can_delegate_vote) },
    subscribers,
    eligibleVoters: eligible,
    events: withParticipation
  };
}

export async function listClubEvents(user, clubId) {
  await assertManagesClub(user, clubId);
  return listEventsAdmin({ type: 'club', clubId });
}

/**
 * Event detail for a manager. Vote totals per option are revealed only AFTER the event has closed;
 * before that the manager sees participation (count of ballots cast) but no option-level numbers.
 */
export async function getEventForManager(user, eventId) {
  const ev = await getEventRow(eventId);
  if (!ev) throw notFound('event_not_found', 'Event not found.');
  await assertEventScope(user, ev, { write: false });
  const detail = await getEventAdminDetail(eventId);
  const closed = ['closed', 'results_published'].includes(detail.state);
  if (closed) return { ...detail, resultsVisible: true };
  return {
    ...detail,
    resultsVisible: false,
    winners: [],
    isTie: false,
    totalVotes: null,
    options: detail.options.map((o) => ({ id: o.id, position: o.position, title: o.title, description: o.description, imagePath: o.imagePath }))
  };
}

/** Minimal list for delegated voting. Gated by the global switch, the event flag and the manager grant. */
export async function listDelegableVoters(user, eventId, { search } = {}) {
  const ev = await getEventRow(eventId);
  if (!ev || ev.event_type !== 'club') throw notFound('event_not_found', 'Event not found.');
  const grant = await assertManagesClub(user, ev.club_id);
  if (!(await isDelegatedVotingEnabled()) || !ev.allow_delegated_voting || !grant.can_delegate_vote) {
    throw forbidden('delegated_voting_disabled', 'Delegated voting is not enabled for you on this event.');
  }
  const params = [ev.club_id, eventId, user.id];
  let extra = '';
  if (search) {
    extra = " AND u.username LIKE ? ESCAPE '\\\\'";
    params.push(`%${search.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
  }
  const rows = await query(
    `SELECT u.id, u.username, u.student_id FROM club_subscriptions cs
       JOIN users u ON u.id = cs.user_id
      WHERE cs.club_id = ? AND u.is_active = 1 AND u.deleted_at IS NULL AND u.phone_verified_at IS NOT NULL AND u.role = 'student'
        AND NOT EXISTS (SELECT 1 FROM vote_receipts r WHERE r.event_id = ? AND r.user_id = u.id)
        AND u.id <> ?${extra}
      ORDER BY u.username ASC LIMIT 100`,
    params
  );
  return rows.map((r) => ({ id: r.id, username: r.username, studentIdMasked: maskStudentId(r.student_id) }));
}

export { listManagedClubIds };
