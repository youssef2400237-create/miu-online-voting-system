import { queryOne } from '../config/db.js';
import { sqlToDate } from '../utils/response.js';

/**
 * Effective lifecycle state, derived from the stored status AND the database clock.
 *
 *   draft | cancelled | closed | results_published   -> stored status as-is
 *   published + now < start                          -> scheduled
 *   published + start <= now < end                   -> open
 *   published + now >= end                           -> closed   (even if the scheduler has not run yet)
 *
 * Because "open" is computed from UTC_TIMESTAMP(3) on every request, an expired event
 * rejects votes immediately regardless of the background job or the client's clock.
 */
export const stateSql = (alias = 'e') => `(CASE
  WHEN ${alias}.status IN ('draft','cancelled','closed','results_published') THEN ${alias}.status
  WHEN ${alias}.start_time > UTC_TIMESTAMP(3) THEN 'scheduled'
  WHEN ${alias}.end_time > UTC_TIMESTAMP(3) THEN 'open'
  ELSE 'closed' END)`;

export const VALID_TRANSITIONS = Object.freeze({
  draft: ['published', 'cancelled'],
  published: ['closed', 'cancelled'],
  closed: ['results_published'],
  results_published: ['closed'], // results can be withheld again
  cancelled: []
});

export const canTransition = (from, to) => (VALID_TRANSITIONS[from] ?? []).includes(to);

/** Current database time as a Date (the single source of truth for "now"). */
export async function dbNow(conn) {
  const row = conn
    ? (await conn.execute('SELECT UTC_TIMESTAMP(3) AS now'))[0][0]
    : await queryOne('SELECT UTC_TIMESTAMP(3) AS now');
  return sqlToDate(row.now);
}

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * Builds a tally. Ties produce shared winners (every item with the highest non-zero count).
 * With zero votes nobody wins. `rank` uses standard competition ranking (1,1,3).
 */
export function buildTally(items) {
  const total = items.reduce((sum, i) => sum + i.votes, 0);
  const max = items.reduce((m, i) => Math.max(m, i.votes), 0);
  const sorted = [...items].sort((a, b) => b.votes - a.votes);
  const rankOf = new Map();
  sorted.forEach((item) => {
    rankOf.set(item.id, sorted.findIndex((s) => s.votes === item.votes) + 1);
  });
  const rows = items.map((i) => ({
    ...i,
    percentage: total > 0 ? round1((i.votes / total) * 100) : 0,
    rank: rankOf.get(i.id),
    isWinner: total > 0 && i.votes === max
  }));
  const winners = rows.filter((r) => r.isWinner).map((r) => r.id);
  return { total, rows, winners, isTie: winners.length > 1 };
}
