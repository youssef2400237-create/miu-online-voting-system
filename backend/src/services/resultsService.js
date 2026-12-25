import { query, queryOne } from '../config/db.js';
import { forbidden, notFound } from '../utils/errors.js';
import { finalTally, loadOptions } from './eventService.js';
import { buildTally } from './lifecycle.js';

/**
 * Student-facing results. Visibility rules enforced HERE (and therefore by the API):
 *   - event status must be `results_published` (closed + Admin publication policy satisfied)
 *   - club events: the student must currently be subscribed to that club
 *   - numbers come from the immutable event_results snapshot written at close time
 * Nothing in these responses links a person to a choice.
 */

function shapeResult(ev, tally, extra = {}) {
  return {
    id: ev.id,
    eventType: ev.event_type,
    clubId: ev.club_id,
    clubName: ev.club_name ?? null,
    clubLogoPath: ev.club_logo_path ?? null,
    category: ev.category,
    title: ev.title,
    description: ev.description,
    question: ev.question,
    coverImagePath: ev.cover_image_path,
    closedAt: ev.closed_at,
    endTime: ev.end_time,
    resultsPublishedAt: ev.results_published_at,
    publicationStatus: 'published',
    totalVotes: tally.total,
    eligibleVoters: ev.final_eligible_voters,
    participationRate: ev.final_eligible_voters > 0 ? Math.round((tally.total / ev.final_eligible_voters) * 1000) / 10 : 0,
    options: tally.rows,
    winners: tally.winners,
    isTie: tally.isTie,
    ...extra
  };
}

const RESULT_SELECT = `e.id, e.event_type, e.club_id, e.category, e.title, e.description, e.question, e.cover_image_path,
  e.end_time, e.closed_at, e.results_published_at, e.final_total_votes, e.final_eligible_voters, e.status,
  c.name AS club_name, c.logo_path AS club_logo_path`;

async function tallyFor(eventId) {
  return buildTally(await finalTally(eventId));
}

export async function listUniversityResults() {
  const events = await query(
    `SELECT ${RESULT_SELECT} FROM events e LEFT JOIN clubs c ON c.id = e.club_id
      WHERE e.event_type = 'university' AND e.status = 'results_published'
      ORDER BY e.results_published_at DESC, e.id DESC LIMIT 100`
  );
  const out = [];
  for (const ev of events) out.push(shapeResult(ev, await tallyFor(ev.id)));
  return out;
}

export async function listClubResults(user) {
  const events = await query(
    `SELECT ${RESULT_SELECT} FROM events e
       JOIN clubs c ON c.id = e.club_id
       JOIN club_subscriptions cs ON cs.club_id = e.club_id AND cs.user_id = ?
      WHERE e.event_type = 'club' AND e.status = 'results_published'
      ORDER BY e.results_published_at DESC, e.id DESC LIMIT 100`,
    [user.id]
  );
  const out = [];
  for (const ev of events) out.push(shapeResult(ev, await tallyFor(ev.id)));
  return out;
}

export async function getResult(user, eventId) {
  const ev = await queryOne(
    `SELECT ${RESULT_SELECT} FROM events e LEFT JOIN clubs c ON c.id = e.club_id WHERE e.id = ?`,
    [eventId]
  );
  // Unknown, unpublished and cancelled events are indistinguishable from "does not exist".
  if (!ev || ev.status !== 'results_published') throw notFound('results_not_available', 'Results are not available.');
  if (ev.event_type === 'club') {
    const sub = await queryOne('SELECT id FROM club_subscriptions WHERE user_id = ? AND club_id = ?', [user.id, ev.club_id]);
    if (!sub) throw forbidden('club_subscription_required', 'You must subscribe to this club to see its results.', { clubId: ev.club_id, clubName: ev.club_name });
  }
  const options = (await loadOptions([eventId])).get(eventId) ?? [];
  const tally = await tallyFor(eventId);
  return shapeResult(ev, tally, { optionCount: options.length });
}
