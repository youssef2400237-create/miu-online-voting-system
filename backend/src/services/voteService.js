import { isDuplicateError, queryOne, withTransaction } from '../config/db.js';
import { generateReceiptCode, uuid } from '../utils/crypto.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { recordAudit } from './auditService.js';
import { getManagerGrant } from './clubService.js';
import { assertCanVote, getEventRow, VOTER_ROLES } from './eventService.js';
import { consumeChallenge, createChallenge, verifyChallenge } from './otpService.js';
import { isDelegatedVotingEnabled } from './settingsService.js';

/**
 * Step 1 of voting. Runs every eligibility check, then sends an OTP bound to
 * (this user, this event, purpose 'vote'). The chosen option is NOT part of the challenge:
 * ballot choices are only ever written to the `ballots` table, never next to an identity.
 */
export async function requestVotingVerification(user, eventId, { ip } = {}) {
  const event = await getEventRow(eventId);
  if (!event) throw notFound('event_not_found', 'Event not found.');
  await assertCanVote(user, event);
  const row = await queryOne('SELECT phone FROM users WHERE id = ?', [user.id]);
  return createChallenge({ purpose: 'vote', userId: user.id, eventId, phone: row.phone, ip });
}

/**
 * Step 2: verify the OTP, then record the vote in ONE transaction:
 *   lock user row -> re-check event window/eligibility/duplicate -> consume OTP
 *   -> INSERT vote_receipt (UNIQUE event+user) -> INSERT anonymous ballot.
 * The UNIQUE(event_id, user_id) constraint is the final guard against duplicates even if
 * every application check were bypassed.
 */
export async function castVote(user, eventId, { optionId, challengeId, code }) {
  await verifyChallenge({ challengeId, code, purpose: 'vote', userId: user.id, eventId });
  return withTransaction(async (conn) => {
    // Serialises concurrent submissions of the same voter; a second request waits here and then
    // sees the first receipt.
    await conn.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id]);
    const event = await getEventRow(eventId, conn);
    if (!event) throw notFound('event_not_found', 'Event not found.');
    await assertCanVote(user, event, conn);

    const [[option]] = await conn.execute('SELECT id FROM event_options WHERE id = ? AND event_id = ?', [optionId, eventId]);
    if (!option) throw badRequest('invalid_option', 'The selected option does not belong to this event.');

    await consumeChallenge(conn, challengeId);
    return writeVote(conn, { event, voterId: user.id, optionId, castVia: 'self', actingManagerId: null });
  });
}

async function writeVote(conn, { event, voterId, optionId, castVia, actingManagerId }) {
  const receiptCode = generateReceiptCode();
  try {
    await conn.execute(
      'INSERT INTO vote_receipts (event_id, user_id, receipt_code, cast_via, acting_manager_id) VALUES (?, ?, ?, ?, ?)',
      [event.id, voterId, receiptCode, castVia, actingManagerId]
    );
  } catch (err) {
    if (isDuplicateError(err, 'uq_receipt_event_user')) throw conflict('already_voted', 'You have already voted in this event.');
    throw err;
  }
  // The ballot carries a random id, no user reference and no timestamp, so it cannot be
  // joined back to a voter or to the order in which receipts were created.
  await conn.execute('INSERT INTO ballots (id, event_id, option_id) VALUES (?, ?, ?)', [uuid(), event.id, optionId]);
  return { receiptCode, eventId: event.id, castVia };
}

// ------------------------------------------------------------------ delegated voting

/**
 * Delegated voting (Club Manager votes on behalf of ONE subscriber) - disabled by default.
 * Allowed only when ALL of these hold, each checked server-side in the transaction:
 *   1. the Admin enabled the global switch (system_settings.delegated_voting_enabled)
 *   2. the event is a club event with allow_delegated_voting = 1
 *   3. the manager's grant for that club has can_delegate_vote = 1
 *   4. the represented voter is an active, verified student SUBSCRIBED to that club
 *   5. the voter has not voted yet (UNIQUE(event_id,user_id) + transaction)
 * The manager is recorded in vote_receipts.acting_manager_id and in the audit chain.
 */
export async function castDelegatedVote(manager, eventId, { voterUserId, optionId }, { ip } = {}) {
  if (manager.role !== 'club_manager') throw forbidden('forbidden_role');
  return withTransaction(async (conn) => {
    if (!(await isDelegatedVotingEnabled(conn))) {
      throw forbidden('delegated_voting_disabled', 'Delegated voting is not enabled.');
    }
    const event = await getEventRow(eventId, conn);
    if (!event || event.event_type !== 'club') throw notFound('event_not_found', 'Event not found.');
    if (!event.allow_delegated_voting) throw forbidden('delegated_voting_disabled', 'Delegated voting is not enabled for this event.');
    const grant = await getManagerGrant(manager.id, event.club_id, conn);
    if (!grant || !grant.can_delegate_vote) {
      throw forbidden('delegated_voting_not_authorized', 'You are not authorized to vote on behalf of this club\'s subscribers.');
    }
    if (voterUserId === manager.id) {
      throw forbidden('delegated_self_vote', 'Managers cast their own vote through the normal voting flow.');
    }

    await conn.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [voterUserId]);
    const [[voter]] = await conn.execute(
      `SELECT id, role, is_active, deleted_at, phone_verified_at FROM users WHERE id = ?`,
      [voterUserId]
    );
    if (!voter || voter.deleted_at || !voter.is_active || !voter.phone_verified_at || voter.role !== 'student') {
      throw forbidden('voter_not_eligible', 'This student cannot vote in this event.');
    }
    // assertCanVote performs the subscription, window, faculty and duplicate checks for the REPRESENTED voter
    await assertCanVote({ id: voter.id, role: voter.role }, event, conn).catch((err) => {
      if (err.code === 'club_subscription_required') {
        throw forbidden('voter_not_eligible', 'Only subscribers of your club can be represented.');
      }
      throw err;
    });
    const [[option]] = await conn.execute('SELECT id FROM event_options WHERE id = ? AND event_id = ?', [optionId, eventId]);
    if (!option) throw badRequest('invalid_option', 'The selected option does not belong to this event.');

    const result = await writeVote(conn, { event, voterId: voter.id, optionId, castVia: 'delegated', actingManagerId: manager.id });
    // Audit: who acted, on behalf of whom - never the chosen option.
    await recordAudit(conn, {
      actor: manager,
      action: 'vote.delegated',
      entityType: 'event',
      entityId: eventId,
      details: { representedUserId: voter.id, clubId: event.club_id, receiptCode: result.receiptCode },
      ip
    });
    return result;
  });
}

export { VOTER_ROLES };
