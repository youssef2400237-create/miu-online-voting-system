import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { config } from '../config/env.js';
import { isDuplicateError, query, queryOne, safeInt, withTransaction } from '../config/db.js';
import { conflict, forbidden, notFound, badRequest } from '../utils/errors.js';
import { maskPhone, maskStudentId } from '../utils/phone.js';
import { recordAudit } from './auditService.js';
import { stateSql } from './lifecycle.js';
import { revokeUserSessions } from './sessionService.js';
import { removeImage } from './uploadService.js';
import { setSetting } from './settingsService.js';
import { countCompetitionVoters } from './competitionService.js';

const escapeLike = (s) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

// ------------------------------------------------------------------- dashboard

/** Every number comes from the database; nothing is hardcoded or estimated. */
export async function getDashboard() {
  const one = async (sql, params = []) => Number((await queryOne(sql, params)).n);
  const [
    totalUsers,
    verifiedUsers,
    activeUsers,
    activeClubs,
    universityOpen,
    clubOpen,
    competitionsOpen,
    eligibleVoters,
    subscriptions
  ] = await Promise.all([
    one('SELECT COUNT(*) AS n FROM users WHERE deleted_at IS NULL'),
    one('SELECT COUNT(*) AS n FROM users WHERE deleted_at IS NULL AND phone_verified_at IS NOT NULL'),
    one('SELECT COUNT(*) AS n FROM users WHERE deleted_at IS NULL AND is_active = 1'),
    one('SELECT COUNT(*) AS n FROM clubs WHERE is_active = 1'),
    one(`SELECT COUNT(*) AS n FROM events e WHERE e.event_type = 'university' AND ${stateSql('e')} = 'open'`),
    one(`SELECT COUNT(*) AS n FROM events e WHERE e.event_type = 'club' AND ${stateSql('e')} = 'open'`),
    one(`SELECT COUNT(*) AS n FROM competitions p WHERE ${stateSql('p')} = 'open'`),
    countCompetitionVoters(),
    one('SELECT COUNT(*) AS n FROM club_subscriptions')
  ]);

  const participation = await query(
    `SELECT e.id, e.title, e.event_type, ${stateSql('e')} AS state,
            (SELECT COUNT(*) FROM vote_receipts r WHERE r.event_id = e.id) AS votes_cast,
            e.final_eligible_voters
       FROM events e WHERE e.status IN ('published','closed','results_published')
      ORDER BY e.end_time DESC LIMIT 8`
  );
  const recent = await query(
    `SELECT a.id, a.actor_role, a.action, a.entity_type, a.entity_id, a.created_at, u.username AS actor_username
       FROM admin_audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id ORDER BY a.id DESC LIMIT 10`
  );
  const byFaculty = await query(
    `SELECT f.id, f.name_en, f.name_ar, COUNT(u.id) AS users
       FROM faculties f LEFT JOIN users u ON u.faculty_id = f.id AND u.deleted_at IS NULL
      GROUP BY f.id ORDER BY f.sort_order`
  );
  const clubSubs = await query(
    `SELECT c.id, c.name, COUNT(cs.id) AS subscribers
       FROM clubs c LEFT JOIN club_subscriptions cs ON cs.club_id = c.id
      WHERE c.is_active = 1 GROUP BY c.id ORDER BY subscribers DESC, c.name ASC`
  );

  return {
    totals: {
      totalUsers,
      verifiedUsers,
      activeUsers,
      activeClubs,
      activeUniversityEvents: universityOpen,
      activeClubEvents: clubOpen,
      activeCompetitions: competitionsOpen,
      eligibleVoters,
      clubSubscriptions: subscriptions
    },
    participation: await Promise.all(
      participation.map(async (p) => {
        const eligible = p.final_eligible_voters ?? (await eligibleFor(p.id));
        const votes = Number(p.votes_cast);
        return {
          eventId: p.id,
          title: p.title,
          eventType: p.event_type,
          state: p.state,
          votesCast: votes,
          eligibleVoters: eligible,
          rate: eligible > 0 ? Math.round((votes / eligible) * 1000) / 10 : 0
        };
      })
    ),
    usersByFaculty: byFaculty.map((f) => ({ id: f.id, nameEn: f.name_en, nameAr: f.name_ar, users: Number(f.users) })),
    clubSubscribers: clubSubs.map((c) => ({ id: c.id, name: c.name, subscribers: Number(c.subscribers) })),
    recentActivity: recent.map((a) => ({
      id: a.id,
      action: a.action,
      entityType: a.entity_type,
      entityId: a.entity_id,
      actorRole: a.actor_role,
      actorUsername: a.actor_username,
      createdAt: a.created_at
    }))
  };
}

async function eligibleFor(eventId) {
  const { countEligibleVoters, getEventRow } = await import('./eventService.js');
  const ev = await getEventRow(eventId);
  return ev ? countEligibleVoters(ev) : 0;
}

// ------------------------------------------------------------------------ users

const serializeUser = (u) => ({
  id: u.id,
  username: u.username,
  email: u.email,
  phoneMasked: maskPhone(u.phone),
  studentId: u.student_id, // admins may see the full ID; managers/students never reach this endpoint
  facultyId: u.faculty_id,
  facultyNameEn: u.faculty_name_en ?? null,
  facultyNameAr: u.faculty_name_ar ?? null,
  role: u.role,
  isActive: u.is_active,
  phoneVerified: Boolean(u.phone_verified_at),
  avatarPath: u.avatar_path,
  lastLoginAt: u.last_login_at,
  createdAt: u.created_at
});

export async function listUsers({ page, pageSize, search, facultyId, role, status }) {
  const where = ['u.deleted_at IS NULL'];
  const params = [];
  if (search) {
    where.push("(u.username LIKE ? ESCAPE '\\\\' OR u.email LIKE ? ESCAPE '\\\\' OR u.student_id LIKE ? ESCAPE '\\\\')");
    const like = `%${escapeLike(search)}%`;
    params.push(like, like, like);
  }
  if (facultyId) {
    where.push('u.faculty_id = ?');
    params.push(facultyId);
  }
  if (role) {
    where.push('u.role = ?');
    params.push(role);
  }
  if (status) {
    where.push('u.is_active = ?');
    params.push(status === 'active' ? 1 : 0);
  }
  const clause = where.join(' AND ');
  const total = Number((await queryOne(`SELECT COUNT(*) AS n FROM users u WHERE ${clause}`, params)).n);
  const limit = safeInt(pageSize, 20, { min: 1, max: 100 });
  const offset = (safeInt(page, 1, { min: 1 }) - 1) * limit;
  // LIMIT/OFFSET are coerced integers (never user text) so they are safe to inline.
  const rows = await query(
    `SELECT u.id, u.username, u.email, u.phone, u.student_id, u.faculty_id, u.role, u.avatar_path, u.is_active,
            u.phone_verified_at, u.last_login_at, u.created_at, f.name_en AS faculty_name_en, f.name_ar AS faculty_name_ar
       FROM users u LEFT JOIN faculties f ON f.id = u.faculty_id
      WHERE ${clause} ORDER BY u.created_at DESC, u.id DESC LIMIT ${limit} OFFSET ${offset}`,
    params
  );
  return { users: rows.map(serializeUser), meta: { page: Math.floor(offset / limit) + 1, pageSize: limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) } };
}

export async function getUserDetail(userId) {
  const u = await queryOne(
    `SELECT u.id, u.username, u.email, u.phone, u.student_id, u.faculty_id, u.role, u.avatar_path, u.is_active,
            u.phone_verified_at, u.last_login_at, u.created_at, f.name_en AS faculty_name_en, f.name_ar AS faculty_name_ar
       FROM users u LEFT JOIN faculties f ON f.id = u.faculty_id WHERE u.id = ? AND u.deleted_at IS NULL`,
    [userId]
  );
  if (!u) throw notFound('user_not_found', 'User not found.');
  const subs = await query('SELECT c.id, c.name FROM club_subscriptions cs JOIN clubs c ON c.id = cs.club_id WHERE cs.user_id = ?', [userId]);
  const managed = await query(
    'SELECT c.id, c.name, cm.can_create_events, cm.can_delegate_vote FROM club_managers cm JOIN clubs c ON c.id = cm.club_id WHERE cm.user_id = ?',
    [userId]
  );
  return {
    ...serializeUser(u),
    subscriptions: subs,
    managedClubs: managed.map((m) => ({ id: m.id, name: m.name, canCreateEvents: m.can_create_events, canDelegateVote: m.can_delegate_vote }))
  };
}

async function countActiveAdmins(conn, excludeId = null) {
  const row = await queryOne(
    `SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND is_active = 1 AND deleted_at IS NULL ${excludeId ? 'AND id <> ?' : ''}`,
    excludeId ? [excludeId] : [],
    conn
  );
  return Number(row.n);
}

export async function createUser(actor, input, { ip } = {}) {
  const hash = await bcrypt.hash(input.password, config.auth.bcryptRounds);
  try {
    return await withTransaction(async (conn) => {
      if (input.facultyId) {
        const f = await queryOne('SELECT id FROM faculties WHERE id = ?', [input.facultyId], conn);
        if (!f) throw badRequest('validation_error', 'Validation failed.', [{ field: 'facultyId', message: 'validation.faculty' }]);
      }
      const [r] = await conn.execute(
        `INSERT INTO users (username, email, phone, student_id, faculty_id, password_hash, role, phone_verified_at, password_changed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
        [input.username, input.email, input.phone, input.studentId, input.facultyId, hash, input.role]
      );
      await recordAudit(conn, {
        actor,
        action: 'user.create',
        entityType: 'user',
        entityId: r.insertId,
        details: { username: input.username, role: input.role },
        ip
      });
      return r.insertId;
    });
  } catch (err) {
    if (isDuplicateError(err)) throw conflict('user_conflict', 'A user with the same username, email, phone or student ID already exists.');
    throw err;
  }
}

export async function updateUser(actor, userId, input, { ip } = {}) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL FOR UPDATE', [userId]);
    const user = rows[0];
    if (!user) throw notFound('user_not_found', 'User not found.');

    const self = user.id === actor.id;
    if (self && (input.isActive === false || (input.role && input.role !== user.role))) {
      throw forbidden('cannot_modify_self', 'You cannot deactivate your own account or change your own role.');
    }
    const demotes = user.role === 'admin' && input.role === 'student';
    const deactivates = user.role === 'admin' && input.isActive === false;
    if ((demotes || deactivates) && (await countActiveAdmins(conn, user.id)) === 0) {
      throw conflict('last_admin', 'At least one active Administrator must remain.');
    }
    if (input.role && user.role === 'club_manager') {
      throw conflict('manager_role_via_assignment', 'Remove the user\'s club-manager assignments to change this role.');
    }
    if (input.facultyId) {
      const f = await queryOne('SELECT id FROM faculties WHERE id = ?', [input.facultyId], conn);
      if (!f) throw badRequest('validation_error', 'Validation failed.', [{ field: 'facultyId', message: 'validation.faculty' }]);
    }

    const sets = [];
    const params = [];
    const map = { isActive: ['is_active', (v) => (v ? 1 : 0)], role: ['role', (v) => v], facultyId: ['faculty_id', (v) => v], username: ['username', (v) => v], email: ['email', (v) => v] };
    for (const [k, v] of Object.entries(input)) {
      sets.push(`${map[k][0]} = ?`);
      params.push(map[k][1](v));
    }
    try {
      await conn.execute(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, [...params, userId]);
    } catch (err) {
      if (isDuplicateError(err)) throw conflict('user_conflict', 'That username or email is already in use.');
      throw err;
    }
    if (input.isActive === false || (input.role && input.role !== user.role)) await revokeUserSessions(userId, null, conn);
    await recordAudit(conn, {
      actor,
      action: input.role && input.role !== user.role ? 'user.role_change' : input.isActive !== undefined ? (input.isActive ? 'user.activate' : 'user.deactivate') : 'user.update',
      entityType: 'user',
      entityId: userId,
      details: { fields: Object.keys(input), ...(input.role ? { from: user.role, to: input.role } : {}) },
      ip
    });
  });
}

/**
 * Safe removal. The row is kept (vote receipts reference it and must stay consistent) but all
 * personal data is scrubbed. The student ID is retained on purpose so that a removed account
 * cannot simply be re-registered to vote a second time in an event it already voted in.
 */
export async function removeUser(actor, userId, { ip } = {}) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL FOR UPDATE', [userId]);
    const user = rows[0];
    if (!user) throw notFound('user_not_found', 'User not found.');
    if (user.id === actor.id) throw forbidden('cannot_modify_self', 'You cannot remove your own account.');
    if (user.role === 'admin' && (await countActiveAdmins(conn, user.id)) === 0) throw conflict('last_admin', 'At least one active Administrator must remain.');

    const scrubbedHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 4);
    await conn.execute(
      `UPDATE users SET username = ?, email = ?, phone = NULL, password_hash = ?, avatar_path = NULL, role = 'student',
              is_active = 0, deleted_at = UTC_TIMESTAMP(3) WHERE id = ?`,
      [`removed_${userId}`, `removed_${userId}@removed.invalid`, scrubbedHash, userId]
    );
    await conn.execute('DELETE FROM club_subscriptions WHERE user_id = ?', [userId]);
    await conn.execute('DELETE FROM club_managers WHERE user_id = ?', [userId]);
    await conn.execute('DELETE FROM otp_challenges WHERE user_id = ?', [userId]);
    await revokeUserSessions(userId, null, conn);
    await recordAudit(conn, { actor, action: 'user.remove', entityType: 'user', entityId: userId, details: { previousRole: user.role }, ip });
    return user.avatar_path;
  }).then(async (avatar) => {
    if (avatar) await removeImage(avatar);
  });
}

// --------------------------------------------------------------------- faculties

export async function listFaculties({ includeInactive = false } = {}) {
  const rows = await query(
    `SELECT f.id, f.name_en, f.name_ar, f.is_active, f.sort_order, COUNT(u.id) AS users
       FROM faculties f LEFT JOIN users u ON u.faculty_id = f.id AND u.deleted_at IS NULL
      ${includeInactive ? '' : 'WHERE f.is_active = 1'} GROUP BY f.id ORDER BY f.sort_order, f.id`
  );
  return rows.map((f) => ({ id: f.id, nameEn: f.name_en, nameAr: f.name_ar, isActive: f.is_active, sortOrder: f.sort_order, userCount: Number(f.users) }));
}

export async function createFaculty(actor, input, { ip } = {}) {
  try {
    return await withTransaction(async (conn) => {
      const [r] = await conn.execute('INSERT INTO faculties (name_en, name_ar, is_active, sort_order) VALUES (?, ?, ?, ?)', [
        input.nameEn,
        input.nameAr,
        input.isActive ? 1 : 0,
        input.sortOrder
      ]);
      await recordAudit(conn, { actor, action: 'faculty.create', entityType: 'faculty', entityId: r.insertId, details: { nameEn: input.nameEn }, ip });
      return r.insertId;
    });
  } catch (err) {
    if (isDuplicateError(err)) throw conflict('faculty_conflict', 'A faculty with this name already exists.');
    throw err;
  }
}

export async function updateFaculty(actor, facultyId, input, { ip } = {}) {
  const map = { nameEn: 'name_en', nameAr: 'name_ar', isActive: 'is_active', sortOrder: 'sort_order' };
  try {
    await withTransaction(async (conn) => {
      const f = await queryOne('SELECT id FROM faculties WHERE id = ? FOR UPDATE', [facultyId], conn);
      if (!f) throw notFound('faculty_not_found', 'Faculty not found.');
      const sets = Object.keys(input).map((k) => `${map[k]} = ?`);
      const params = Object.entries(input).map(([k, v]) => (k === 'isActive' ? (v ? 1 : 0) : v));
      await conn.execute(`UPDATE faculties SET ${sets.join(', ')} WHERE id = ?`, [...params, facultyId]);
      await recordAudit(conn, { actor, action: 'faculty.update', entityType: 'faculty', entityId: facultyId, details: { fields: Object.keys(input) }, ip });
    });
  } catch (err) {
    if (isDuplicateError(err)) throw conflict('faculty_conflict', 'A faculty with this name already exists.');
    throw err;
  }
}

/** Faculties still referenced by users, events or pending registrations are deactivated instead of deleted. */
export async function deleteFaculty(actor, facultyId, { ip } = {}) {
  return withTransaction(async (conn) => {
    const f = await queryOne('SELECT id, name_en FROM faculties WHERE id = ? FOR UPDATE', [facultyId], conn);
    if (!f) throw notFound('faculty_not_found', 'Faculty not found.');
    const refs = await queryOne(
      `SELECT (SELECT COUNT(*) FROM users WHERE faculty_id = ?) +
              (SELECT COUNT(*) FROM events WHERE eligible_faculty_id = ?) +
              (SELECT COUNT(*) FROM pending_registrations WHERE faculty_id = ?) AS n`,
      [facultyId, facultyId, facultyId],
      conn
    );
    if (Number(refs.n) > 0) {
      throw conflict('faculty_in_use', 'This faculty is referenced by existing records. Deactivate it instead of deleting it.');
    }
    await conn.execute('DELETE FROM faculties WHERE id = ?', [facultyId]);
    await recordAudit(conn, { actor, action: 'faculty.delete', entityType: 'faculty', entityId: facultyId, details: { nameEn: f.name_en }, ip });
  });
}

// -------------------------------------------------------------------------- clubs

export async function listClubsAdmin() {
  const rows = await query(
    `SELECT c.id, c.name, c.description, c.logo_path, c.is_active, c.created_at,
            (SELECT COUNT(*) FROM club_subscriptions cs WHERE cs.club_id = c.id) AS subscribers,
            (SELECT COUNT(*) FROM events e WHERE e.club_id = c.id) AS events_total,
            (SELECT COUNT(*) FROM events e WHERE e.club_id = c.id AND ${stateSql('e')} = 'open') AS events_open,
            (SELECT COUNT(*) FROM vote_receipts r JOIN events e ON e.id = r.event_id WHERE e.club_id = c.id) AS votes_cast
       FROM clubs c ORDER BY c.name ASC`
  );
  const managers = await query(
    `SELECT cm.club_id, cm.user_id, cm.can_create_events, cm.can_delegate_vote, u.username
       FROM club_managers cm JOIN users u ON u.id = cm.user_id WHERE u.deleted_at IS NULL`
  );
  return rows.map((c) => ({
    id: c.id,
    name: c.name,
    description: c.description,
    logoPath: c.logo_path,
    isActive: c.is_active,
    createdAt: c.created_at,
    subscribers: Number(c.subscribers),
    eventsTotal: Number(c.events_total),
    eventsOpen: Number(c.events_open),
    votesCast: Number(c.votes_cast),
    managers: managers
      .filter((m) => m.club_id === c.id)
      .map((m) => ({ userId: m.user_id, username: m.username, canCreateEvents: m.can_create_events, canDelegateVote: m.can_delegate_vote }))
  }));
}

export async function createClub(actor, input, { ip } = {}) {
  try {
    return await withTransaction(async (conn) => {
      const [r] = await conn.execute('INSERT INTO clubs (name, description, logo_path, is_active) VALUES (?, ?, ?, ?)', [
        input.name,
        input.description,
        input.logoPath,
        input.isActive ? 1 : 0
      ]);
      await recordAudit(conn, { actor, action: 'club.create', entityType: 'club', entityId: r.insertId, details: { name: input.name }, ip });
      return r.insertId;
    });
  } catch (err) {
    if (isDuplicateError(err)) throw conflict('club_conflict', 'A club with this name already exists.');
    throw err;
  }
}

export async function updateClub(actor, clubId, input, { ip } = {}) {
  const map = { name: 'name', description: 'description', logoPath: 'logo_path', isActive: 'is_active' };
  let oldLogo = null;
  try {
    await withTransaction(async (conn) => {
      const club = await queryOne('SELECT id, logo_path FROM clubs WHERE id = ? FOR UPDATE', [clubId], conn);
      if (!club) throw notFound('club_not_found', 'Club not found.');
      oldLogo = input.logoPath !== undefined && club.logo_path !== input.logoPath ? club.logo_path : null;
      const sets = Object.keys(input).map((k) => `${map[k]} = ?`);
      const params = Object.entries(input).map(([k, v]) => (k === 'isActive' ? (v ? 1 : 0) : v));
      await conn.execute(`UPDATE clubs SET ${sets.join(', ')} WHERE id = ?`, [...params, clubId]);
      await recordAudit(conn, {
        actor,
        action: input.isActive === false ? 'club.deactivate' : input.isActive === true ? 'club.activate' : 'club.update',
        entityType: 'club',
        entityId: clubId,
        details: { fields: Object.keys(input) },
        ip
      });
    });
  } catch (err) {
    if (isDuplicateError(err)) throw conflict('club_conflict', 'A club with this name already exists.');
    throw err;
  }
  if (oldLogo) await removeImage(oldLogo);
}

// ----------------------------------------------------------------- club managers

/**
 * Assigns (or updates) a club manager grant. Only student accounts can become managers;
 * the account's role is switched to club_manager. Permissions are explicit and default to false.
 */
export async function assignManager(actor, clubId, userId, { canCreateEvents, canDelegateVote }, { ip } = {}) {
  return withTransaction(async (conn) => {
    const club = await queryOne('SELECT id, name FROM clubs WHERE id = ? FOR UPDATE', [clubId], conn);
    if (!club) throw notFound('club_not_found', 'Club not found.');
    const [rows] = await conn.execute('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL FOR UPDATE', [userId]);
    const user = rows[0];
    if (!user) throw notFound('user_not_found', 'User not found.');
    if (user.role === 'admin') throw conflict('cannot_assign_admin', 'Administrators cannot be club managers.');
    if (!user.is_active || !user.phone_verified_at) throw conflict('user_inactive', 'Only active, verified accounts can manage a club.');

    await conn.execute(
      `INSERT INTO club_managers (user_id, club_id, can_create_events, can_delegate_vote, assigned_by) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE can_create_events = VALUES(can_create_events), can_delegate_vote = VALUES(can_delegate_vote), assigned_by = VALUES(assigned_by)`,
      [userId, clubId, canCreateEvents ? 1 : 0, canDelegateVote ? 1 : 0, actor.id]
    );
    if (user.role !== 'club_manager') await conn.execute("UPDATE users SET role = 'club_manager' WHERE id = ?", [userId]);
    await recordAudit(conn, {
      actor,
      action: 'club_manager.assign',
      entityType: 'club',
      entityId: clubId,
      details: { userId, canCreateEvents, canDelegateVote, roleChanged: user.role !== 'club_manager' },
      ip
    });
  });
}

export async function revokeManager(actor, clubId, userId, { ip } = {}) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute('SELECT id, role FROM users WHERE id = ? FOR UPDATE', [userId]);
    if (!rows[0]) throw notFound('user_not_found', 'User not found.');
    const [del] = await conn.execute('DELETE FROM club_managers WHERE user_id = ? AND club_id = ?', [userId, clubId]);
    if (del.affectedRows === 0) throw notFound('manager_not_found', 'This user does not manage this club.');
    const [[{ n }]] = await conn.execute('SELECT COUNT(*) AS n FROM club_managers WHERE user_id = ?', [userId]);
    let roleChanged = false;
    if (Number(n) === 0 && rows[0].role === 'club_manager') {
      await conn.execute("UPDATE users SET role = 'student' WHERE id = ?", [userId]);
      await revokeUserSessions(userId, null, conn);
      roleChanged = true;
    }
    await recordAudit(conn, { actor, action: 'club_manager.revoke', entityType: 'club', entityId: clubId, details: { userId, roleChanged }, ip });
  });
}

// ---------------------------------------------------------------------- settings

export async function getSettings() {
  const { getSetting } = await import('./settingsService.js');
  return { delegatedVotingEnabled: (await getSetting('delegated_voting_enabled')) === 'true' };
}

export async function updateSettings(actor, { delegatedVotingEnabled }, { ip } = {}) {
  return withTransaction(async (conn) => {
    await setSetting(conn, 'delegated_voting_enabled', delegatedVotingEnabled ? 'true' : 'false', actor.id);
    await recordAudit(conn, {
      actor,
      action: delegatedVotingEnabled ? 'settings.delegated_voting_enable' : 'settings.delegated_voting_disable',
      entityType: 'settings',
      entityId: 'delegated_voting_enabled',
      details: { delegatedVotingEnabled },
      ip
    });
  });
}

// --------------------------------------------------------------------- audit logs

export async function listAuditLogs({ page, pageSize, action, entityType }) {
  const where = [];
  const params = [];
  if (action) {
    where.push("a.action LIKE ? ESCAPE '\\\\'");
    params.push(`${escapeLike(action)}%`);
  }
  if (entityType) {
    where.push('a.entity_type = ?');
    params.push(entityType);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = Number((await queryOne(`SELECT COUNT(*) AS n FROM admin_audit_logs a ${clause}`, params)).n);
  const limit = safeInt(pageSize, 20, { min: 1, max: 100 });
  const offset = (safeInt(page, 1, { min: 1 }) - 1) * limit;
  const rows = await query(
    `SELECT a.id, a.actor_user_id, a.actor_role, a.action, a.entity_type, a.entity_id, a.details, a.created_at, a.entry_hash, u.username AS actor_username
       FROM admin_audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id ${clause}
      ORDER BY a.id DESC LIMIT ${limit} OFFSET ${offset}`,
    params
  );
  return {
    logs: rows.map((r) => ({
      id: r.id,
      actorUserId: r.actor_user_id,
      actorUsername: r.actor_username,
      actorRole: r.actor_role,
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id,
      details: r.details ? safeParse(r.details) : null,
      createdAt: r.created_at,
      entryHash: r.entry_hash
    })),
    meta: { page: Math.floor(offset / limit) + 1, pageSize: limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) }
  };
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export { maskStudentId };
