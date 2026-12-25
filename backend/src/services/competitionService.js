import { isDuplicateError, placeholders, query, queryOne, toSqlDate, withTransaction } from '../config/db.js';
import { generateReceiptCode, uuid } from '../utils/crypto.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { recordAudit } from './auditService.js';
import { buildTally, canTransition, dbNow, stateSql } from './lifecycle.js';
import { consumeChallenge, createChallenge, verifyChallenge } from './otpService.js';

/**
 * Club competition: 2-4 real clubs compete and every verified student casts ONE vote for
 * one of the participating clubs.
 *
 * Eligibility rule (documented in docs/API_DOCUMENTATION.md): any active, phone-verified
 * Student or Club Manager account may vote once per competition. Admin accounts cannot vote.
 * Same privacy model as events: competition_vote_receipts (who) is separate from
 * competition_ballots (what), and ballots carry no user reference.
 */

const VOTER_ROLES = ['student', 'club_manager'];

const COMP_SELECT = `
  p.id, p.title, p.description, p.cover_image_path, p.start_time, p.end_time, p.status, p.results_policy,
  p.live_results, p.created_by, p.published_at, p.closed_at, p.cancelled_at, p.results_published_at,
  p.final_total_votes, p.final_eligible_voters, p.created_at, p.updated_at, ${stateSql('p')} AS state`;

const serializeBase = (r) => ({
  id: r.id,
  title: r.title,
  description: r.description,
  coverImagePath: r.cover_image_path,
  startTime: r.start_time,
  endTime: r.end_time,
  state: r.state,
  liveResults: r.live_results,
  resultsPublished: r.status === 'results_published'
});

const serializeAdmin = (r) => ({
  ...serializeBase(r),
  status: r.status,
  resultsPolicy: r.results_policy,
  createdBy: r.created_by,
  publishedAt: r.published_at,
  closedAt: r.closed_at,
  cancelledAt: r.cancelled_at,
  resultsPublishedAt: r.results_published_at,
  finalTotalVotes: r.final_total_votes,
  finalEligibleVoters: r.final_eligible_voters,
  createdAt: r.created_at,
  updatedAt: r.updated_at
});

async function loadClubs(competitionIds, conn) {
  if (!competitionIds.length) return new Map();
  const rows = await query(
    `SELECT cc.competition_id, cc.club_id, cc.position, cc.image_path, c.name, c.logo_path, c.description, c.is_active
       FROM competition_clubs cc JOIN clubs c ON c.id = cc.club_id
      WHERE cc.competition_id IN (${placeholders(competitionIds)}) ORDER BY cc.competition_id, cc.position`,
    competitionIds,
    conn
  );
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.competition_id)) map.set(r.competition_id, []);
    map.get(r.competition_id).push({
      clubId: r.club_id,
      position: r.position,
      name: r.name,
      description: r.description,
      imagePath: r.image_path || r.logo_path,
      logoPath: r.logo_path,
      isActive: r.is_active
    });
  }
  return map;
}

export async function getCompetitionRow(id, conn) {
  return queryOne(`SELECT ${COMP_SELECT} FROM competitions p WHERE p.id = ?`, [id], conn);
}

/** Tallies straight from ballots. Only for admins or when live results are explicitly enabled. */
async function liveTally(competitionId, conn) {
  const rows = await query(
    `SELECT cc.club_id AS id, COUNT(b.id) AS votes FROM competition_clubs cc
       LEFT JOIN competition_ballots b ON b.competition_id = cc.competition_id AND b.club_id = cc.club_id
      WHERE cc.competition_id = ? GROUP BY cc.club_id`,
    [competitionId],
    conn
  );
  return new Map(rows.map((r) => [r.id, Number(r.votes)]));
}

async function finalTally(competitionId, conn) {
  const rows = await query('SELECT club_id AS id, vote_count AS votes FROM competition_results WHERE competition_id = ?', [competitionId], conn);
  return new Map(rows.map((r) => [r.id, Number(r.votes)]));
}

function withTally(clubs, counts) {
  const tally = buildTally(clubs.map((c) => ({ ...c, id: c.clubId, votes: counts.get(c.clubId) ?? 0 })));
  return {
    clubs: tally.rows.map(({ id, ...rest }) => rest),
    winners: tally.winners,
    isTie: tally.isTie,
    totalVotes: tally.total
  };
}

export async function countCompetitionVoters(conn) {
  const row = await queryOne(
    `SELECT COUNT(*) AS n FROM users WHERE is_active = 1 AND deleted_at IS NULL AND phone_verified_at IS NOT NULL AND role IN ('student','club_manager')`,
    [],
    conn
  );
  return Number(row.n);
}

// ---------------------------------------------------------------- student views

/**
 * Students see published competitions. Totals appear only when:
 *   - results are published (final, from competition_results), or
 *   - the Admin enabled live_results for this competition (live aggregate counts).
 * Otherwise the club entries carry no vote data at all (not even null placeholders).
 */
export async function listCompetitionsForUser(user) {
  const rows = await query(
    `SELECT ${COMP_SELECT},
            (SELECT rc.receipt_code FROM competition_vote_receipts rc WHERE rc.competition_id = p.id AND rc.user_id = ?) AS my_receipt
       FROM competitions p
      WHERE p.status IN ('published','closed','results_published')
      ORDER BY FIELD(${stateSql('p')}, 'open','scheduled','closed','results_published'), p.end_time ASC, p.id DESC`,
    [user.id]
  );
  const clubsByComp = await loadClubs(rows.map((r) => r.id));
  const out = [];
  for (const r of rows) {
    out.push(await serializeForStudent(r, clubsByComp.get(r.id) ?? [], Boolean(r.my_receipt), user));
  }
  return out;
}

async function serializeForStudent(r, clubs, hasVoted, user) {
  const base = {
    ...serializeBase(r),
    hasVoted,
    canVote: VOTER_ROLES.includes(user.role) && r.state === 'open' && !hasVoted
  };
  if (r.status === 'results_published') {
    return { ...base, ...withTally(clubs, await finalTally(r.id)), resultsVisible: true, clubs: withTally(clubs, await finalTally(r.id)).clubs };
  }
  if (r.live_results && r.state === 'open') {
    const t = withTally(clubs, await liveTally(r.id));
    return { ...base, ...t, resultsVisible: true, isLive: true };
  }
  // No numbers of any kind leave the server.
  return { ...base, resultsVisible: false, clubs: clubs.map(({ clubId, position, name, description, imagePath, logoPath }) => ({ clubId, position, name, description, imagePath, logoPath })) };
}

export async function getCompetitionForUser(user, competitionId) {
  const row = await getCompetitionRow(competitionId);
  if (!row || !['published', 'closed', 'results_published'].includes(row.status)) throw notFound('competition_not_found', 'Competition not found.');
  const clubs = (await loadClubs([competitionId])).get(competitionId) ?? [];
  const receipt = await queryOne('SELECT receipt_code FROM competition_vote_receipts WHERE competition_id = ? AND user_id = ?', [competitionId, user.id]);
  const data = await serializeForStudent(row, clubs, Boolean(receipt), user);
  return { ...data, receiptCode: receipt?.receipt_code ?? null };
}

// ------------------------------------------------------------------------ voting

async function assertCompetitionVotable(user, comp, conn) {
  if (!VOTER_ROLES.includes(user.role)) throw forbidden('role_cannot_vote', 'This account type cannot vote.');
  if (!comp || ['draft', 'cancelled'].includes(comp.state)) throw notFound('competition_not_found', 'Competition not found.');
  if (comp.state === 'scheduled') throw conflict('event_not_started', 'Voting for this competition has not started yet.');
  if (comp.state !== 'open') throw conflict('event_closed', 'Voting for this competition is closed.');
  const voted = await queryOne('SELECT id FROM competition_vote_receipts WHERE competition_id = ? AND user_id = ?', [comp.id, user.id], conn);
  if (voted) throw conflict('already_voted', 'You have already voted in this competition.');
}

export async function requestCompetitionVerification(user, competitionId, { ip } = {}) {
  const comp = await getCompetitionRow(competitionId);
  await assertCompetitionVotable(user, comp, undefined);
  const row = await queryOne('SELECT phone FROM users WHERE id = ?', [user.id]);
  return createChallenge({ purpose: 'competition_vote', userId: user.id, competitionId, phone: row.phone, ip });
}

export async function castCompetitionVote(user, competitionId, { clubId, challengeId, code }) {
  await verifyChallenge({ challengeId, code, purpose: 'competition_vote', userId: user.id, competitionId });
  return withTransaction(async (conn) => {
    await conn.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id]);
    const comp = await getCompetitionRow(competitionId, conn);
    await assertCompetitionVotable(user, comp, conn);
    const [[member]] = await conn.execute('SELECT club_id FROM competition_clubs WHERE competition_id = ? AND club_id = ?', [competitionId, clubId]);
    if (!member) throw badRequest('invalid_option', 'The selected club does not take part in this competition.');

    await consumeChallenge(conn, challengeId);
    const receiptCode = generateReceiptCode();
    try {
      await conn.execute('INSERT INTO competition_vote_receipts (competition_id, user_id, receipt_code) VALUES (?, ?, ?)', [competitionId, user.id, receiptCode]);
    } catch (err) {
      if (isDuplicateError(err, 'uq_comp_receipt_user')) throw conflict('already_voted', 'You have already voted in this competition.');
      throw err;
    }
    await conn.execute('INSERT INTO competition_ballots (id, competition_id, club_id) VALUES (?, ?, ?)', [uuid(), competitionId, clubId]);
    return { receiptCode, competitionId };
  });
}

// ------------------------------------------------------------------------- admin

export async function listCompetitionsAdmin() {
  const rows = await query(
    `SELECT ${COMP_SELECT}, (SELECT COUNT(*) FROM competition_vote_receipts rc WHERE rc.competition_id = p.id) AS votes_cast
       FROM competitions p ORDER BY p.created_at DESC, p.id DESC LIMIT 200`
  );
  const clubsByComp = await loadClubs(rows.map((r) => r.id));
  return rows.map((r) => ({ ...serializeAdmin(r), votesCast: Number(r.votes_cast), clubs: (clubsByComp.get(r.id) ?? []).map((c) => ({ clubId: c.clubId, name: c.name })) }));
}

export async function getCompetitionAdminDetail(competitionId) {
  const row = await getCompetitionRow(competitionId);
  if (!row) throw notFound('competition_not_found', 'Competition not found.');
  const clubs = (await loadClubs([competitionId])).get(competitionId) ?? [];
  const finalized = ['closed', 'results_published'].includes(row.status) && row.final_total_votes !== null;
  const counts = finalized ? await finalTally(competitionId) : await liveTally(competitionId);
  const votesCast = Number((await queryOne('SELECT COUNT(*) AS n FROM competition_vote_receipts WHERE competition_id = ?', [competitionId])).n);
  const eligible = row.final_eligible_voters ?? (await countCompetitionVoters());
  return {
    ...serializeAdmin(row),
    ...withTally(clubs, counts),
    votesCast,
    eligibleVoters: eligible,
    participationRate: eligible > 0 ? Math.round((votesCast / eligible) * 1000) / 10 : 0,
    hasVotes: votesCast > 0
  };
}

async function validateClubs(conn, clubs) {
  const ids = clubs.map((c) => c.clubId);
  const rows = await query(`SELECT id, is_active FROM clubs WHERE id IN (${placeholders(ids)})`, ids, conn);
  if (rows.length !== ids.length) {
    throw badRequest('validation_error', 'Validation failed.', [{ field: 'clubs', message: 'validation.clubNotFound' }]);
  }
  if (rows.some((r) => !r.is_active)) throw conflict('club_inactive', 'All competing clubs must be active.');
}

async function insertClubs(conn, competitionId, clubs) {
  for (let i = 0; i < clubs.length; i += 1) {
    await conn.execute('INSERT INTO competition_clubs (competition_id, club_id, position, image_path) VALUES (?, ?, ?, ?)', [
      competitionId,
      clubs[i].clubId,
      i + 1,
      clubs[i].imagePath
    ]);
  }
}

export async function createCompetition(actor, input, { ip } = {}) {
  return withTransaction(async (conn) => {
    await validateClubs(conn, input.clubs);
    const now = await dbNow(conn);
    if (input.publish && input.endTime <= now) {
      throw badRequest('validation_error', 'Validation failed.', [{ field: 'endTime', message: 'validation.endInFuture' }]);
    }
    const [result] = await conn.execute(
      `INSERT INTO competitions (title, description, cover_image_path, start_time, end_time, status, results_policy, live_results, created_by, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.title,
        input.description,
        input.coverImagePath,
        toSqlDate(input.startTime),
        toSqlDate(input.endTime),
        input.publish ? 'published' : 'draft',
        input.resultsPolicy,
        input.liveResults ? 1 : 0,
        actor.id,
        input.publish ? toSqlDate(now) : null
      ]
    );
    await insertClubs(conn, result.insertId, input.clubs);
    await recordAudit(conn, {
      actor,
      action: input.publish ? 'competition.create_and_publish' : 'competition.create',
      entityType: 'competition',
      entityId: result.insertId,
      details: { title: input.title, clubIds: input.clubs.map((c) => c.clubId), liveResults: input.liveResults },
      ip
    });
    return result.insertId;
  });
}

const toDate = (v) => new Date(`${String(v).replace(' ', 'T')}${String(v).includes('.') ? '' : '.000'}Z`);

async function lockCompetition(conn, id) {
  const [rows] = await conn.execute('SELECT * FROM competitions WHERE id = ? FOR UPDATE', [id]);
  if (!rows[0]) throw notFound('competition_not_found', 'Competition not found.');
  return rows[0];
}

export async function updateCompetition(actor, competitionId, input, { ip } = {}) {
  return withTransaction(async (conn) => {
    const comp = await lockCompetition(conn, competitionId);
    const now = await dbNow(conn);
    const ended = comp.status === 'published' && toDate(comp.end_time) <= now;
    if (!['draft', 'published'].includes(comp.status) || ended) throw conflict('event_not_editable', 'This competition can no longer be edited.');

    const { confirm, ...changes } = input;
    const keys = Object.keys(changes);
    const [[{ n: votes }]] = await conn.execute('SELECT COUNT(*) AS n FROM competition_vote_receipts WHERE competition_id = ?', [competitionId]);
    const sensitive = keys.filter((k) => ['clubs', 'startTime', 'liveResults'].includes(k));
    if (comp.status === 'published') {
      if (Number(votes) > 0 && sensitive.length) {
        throw conflict('event_has_votes', 'Votes have already been cast. Participating clubs, the start time and live-result visibility can no longer be changed.', { fields: sensitive });
      }
      if (!confirm) throw conflict('confirmation_required', 'This competition is already published. Confirm to apply the change.', { fields: keys });
    }
    const start = changes.startTime ?? toDate(comp.start_time);
    const end = changes.endTime ?? toDate(comp.end_time);
    if (end <= start) throw badRequest('validation_error', 'Validation failed.', [{ field: 'endTime', message: 'validation.endAfterStart' }]);
    if (comp.status === 'published' && end <= now) throw badRequest('validation_error', 'Validation failed.', [{ field: 'endTime', message: 'validation.endInFuture' }]);
    if (changes.clubs) await validateClubs(conn, changes.clubs);

    const map = {
      title: ['title', (v) => v],
      description: ['description', (v) => v],
      coverImagePath: ['cover_image_path', (v) => v],
      startTime: ['start_time', toSqlDate],
      endTime: ['end_time', toSqlDate],
      resultsPolicy: ['results_policy', (v) => v],
      liveResults: ['live_results', (v) => (v ? 1 : 0)]
    };
    const sets = [];
    const params = [];
    for (const k of keys) {
      if (k === 'clubs') continue;
      sets.push(`${map[k][0]} = ?`);
      params.push(map[k][1](changes[k]));
    }
    if (sets.length) await conn.execute(`UPDATE competitions SET ${sets.join(', ')} WHERE id = ?`, [...params, competitionId]);
    if (changes.clubs) {
      await conn.execute('DELETE FROM competition_clubs WHERE competition_id = ?', [competitionId]);
      await insertClubs(conn, competitionId, changes.clubs);
    }
    await recordAudit(conn, {
      actor,
      action: 'competition.update',
      entityType: 'competition',
      entityId: competitionId,
      details: { fields: keys, status: comp.status, sensitive, confirmed: Boolean(confirm) },
      ip
    });
  });
}

export async function publishCompetition(actor, competitionId, { ip } = {}) {
  return withTransaction(async (conn) => {
    const comp = await lockCompetition(conn, competitionId);
    if (comp.status !== 'draft' || !canTransition('draft', 'published')) throw conflict('invalid_transition', `A ${comp.status} competition cannot be published.`);
    const now = await dbNow(conn);
    if (toDate(comp.end_time) <= now) throw badRequest('validation_error', 'Validation failed.', [{ field: 'endTime', message: 'validation.endInFuture' }]);
    const [[{ n }]] = await conn.execute('SELECT COUNT(*) AS n FROM competition_clubs WHERE competition_id = ?', [competitionId]);
    if (Number(n) < 2 || Number(n) > 4) throw badRequest('validation_error', 'Validation failed.', [{ field: 'clubs', message: 'validation.competitionClubs' }]);
    await conn.execute("UPDATE competitions SET status = 'published', published_at = UTC_TIMESTAMP(3) WHERE id = ?", [competitionId]);
    await recordAudit(conn, { actor, action: 'competition.publish', entityType: 'competition', entityId: competitionId, details: { title: comp.title }, ip });
  });
}

export async function cancelCompetition(actor, competitionId, { ip } = {}) {
  return withTransaction(async (conn) => {
    const comp = await lockCompetition(conn, competitionId);
    const now = await dbNow(conn);
    const ended = comp.status === 'published' && toDate(comp.end_time) <= now;
    if (!['draft', 'published'].includes(comp.status) || ended) throw conflict('invalid_transition', `A ${comp.status} competition cannot be cancelled.`);
    const [[{ n }]] = await conn.execute('SELECT COUNT(*) AS n FROM competition_vote_receipts WHERE competition_id = ?', [competitionId]);
    await conn.execute("UPDATE competitions SET status = 'cancelled', cancelled_at = UTC_TIMESTAMP(3) WHERE id = ?", [competitionId]);
    await recordAudit(conn, { actor, action: 'competition.cancel', entityType: 'competition', entityId: competitionId, details: { title: comp.title, votesAlreadyCast: Number(n) }, ip });
  });
}

/** Writes final totals once and moves published -> closed (or results_published with auto policy). Idempotent. */
export async function finalizeCompetition(conn, competitionId, { actor = null, ip = null, reason = 'scheduled' } = {}) {
  const [rows] = await conn.execute('SELECT * FROM competitions WHERE id = ? FOR UPDATE', [competitionId]);
  const comp = rows[0];
  if (!comp || comp.status !== 'published') return false;
  const [counts] = await conn.execute(
    `SELECT cc.club_id, COUNT(b.id) AS votes FROM competition_clubs cc
       LEFT JOIN competition_ballots b ON b.competition_id = cc.competition_id AND b.club_id = cc.club_id
      WHERE cc.competition_id = ? GROUP BY cc.club_id`,
    [competitionId]
  );
  let total = 0;
  for (const c of counts) {
    total += Number(c.votes);
    await conn.execute(
      `INSERT INTO competition_results (competition_id, club_id, vote_count) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE vote_count = VALUES(vote_count), finalized_at = UTC_TIMESTAMP(3)`,
      [competitionId, c.club_id, Number(c.votes)]
    );
  }
  const eligible = await countCompetitionVoters(conn);
  const auto = comp.results_policy === 'auto_on_close';
  await conn.execute(
    `UPDATE competitions SET status = ?, closed_at = UTC_TIMESTAMP(3), final_total_votes = ?, final_eligible_voters = ?,
            results_published_at = ${auto ? 'UTC_TIMESTAMP(3)' : 'results_published_at'} WHERE id = ?`,
    [auto ? 'results_published' : 'closed', total, eligible, competitionId]
  );
  await recordAudit(conn, {
    actor,
    action: auto ? 'competition.close_and_publish_results' : 'competition.close',
    entityType: 'competition',
    entityId: competitionId,
    details: { title: comp.title, reason, totalVotes: total, eligibleVoters: eligible },
    ip
  });
  return true;
}

export async function closeCompetition(actor, competitionId, { ip } = {}) {
  return withTransaction(async (conn) => {
    const comp = await lockCompetition(conn, competitionId);
    if (comp.status !== 'published') throw conflict('invalid_transition', `A ${comp.status} competition cannot be closed.`);
    const now = await dbNow(conn);
    if (toDate(comp.start_time) >= now) throw conflict('event_not_open', 'The competition has not started. Cancel it instead of closing it.');
    if (toDate(comp.end_time) > now) await conn.execute('UPDATE competitions SET end_time = ? WHERE id = ?', [toSqlDate(now), competitionId]);
    await finalizeCompetition(conn, competitionId, { actor, ip, reason: 'manual' });
  });
}

export async function publishCompetitionResults(actor, competitionId, { ip } = {}) {
  return withTransaction(async (conn) => {
    const comp = await lockCompetition(conn, competitionId);
    const now = await dbNow(conn);
    if (comp.status === 'published' && toDate(comp.end_time) <= now) {
      await finalizeCompetition(conn, competitionId, { actor, ip, reason: 'results_publication' });
    }
    const [fresh] = await conn.execute('SELECT status FROM competitions WHERE id = ?', [competitionId]);
    if (fresh[0].status === 'results_published') return;
    if (fresh[0].status !== 'closed') throw conflict('event_not_closed', 'Results can only be published after the competition has closed.');
    await conn.execute("UPDATE competitions SET status = 'results_published', results_published_at = UTC_TIMESTAMP(3) WHERE id = ?", [competitionId]);
    await recordAudit(conn, { actor, action: 'competition.results_publish', entityType: 'competition', entityId: competitionId, details: { title: comp.title }, ip });
  });
}

export async function withholdCompetitionResults(actor, competitionId, { ip } = {}) {
  return withTransaction(async (conn) => {
    const comp = await lockCompetition(conn, competitionId);
    if (comp.status !== 'results_published') throw conflict('invalid_transition', 'Results are not published.');
    await conn.execute("UPDATE competitions SET status = 'closed', results_published_at = NULL WHERE id = ?", [competitionId]);
    await recordAudit(conn, { actor, action: 'competition.results_withhold', entityType: 'competition', entityId: competitionId, details: { title: comp.title }, ip });
  });
}

export async function deleteDraftCompetition(actor, competitionId, { ip } = {}) {
  return withTransaction(async (conn) => {
    const comp = await lockCompetition(conn, competitionId);
    if (comp.status !== 'draft') throw conflict('event_not_deletable', 'Only draft competitions can be deleted. Cancel a published one instead.');
    await conn.execute('DELETE FROM competitions WHERE id = ?', [competitionId]);
    await recordAudit(conn, { actor, action: 'competition.delete_draft', entityType: 'competition', entityId: competitionId, details: { title: comp.title }, ip });
  });
}
