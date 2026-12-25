import { isDuplicateError, query, queryOne } from '../config/db.js';
import { conflict, notFound } from '../utils/errors.js';
import { maskPhone, maskStudentId } from '../utils/phone.js';
import { removeImage } from './uploadService.js';

export const MAX_CLUB_SUBSCRIPTIONS = 2;

/** Public/own-profile representation. Never contains password hashes or OTP data. */
export async function getUserProfile(userId) {
  const user = await queryOne(
    `SELECT u.id, u.username, u.email, u.phone, u.student_id, u.faculty_id, u.role, u.avatar_path,
            u.is_active, u.phone_verified_at, u.created_at, u.last_login_at,
            f.name_en AS faculty_name_en, f.name_ar AS faculty_name_ar
       FROM users u LEFT JOIN faculties f ON f.id = u.faculty_id
      WHERE u.id = ? AND u.deleted_at IS NULL`,
    [userId]
  );
  if (!user) throw notFound('user_not_found', 'User not found.');

  const subscriptions = await query(
    `SELECT c.id, c.name, c.logo_path, c.is_active, cs.created_at AS subscribed_at
       FROM club_subscriptions cs JOIN clubs c ON c.id = cs.club_id
      WHERE cs.user_id = ? ORDER BY cs.created_at ASC`,
    [userId]
  );
  const managedClubs = await query(
    `SELECT c.id, c.name, c.logo_path, cm.can_create_events, cm.can_delegate_vote
       FROM club_managers cm JOIN clubs c ON c.id = cm.club_id
      WHERE cm.user_id = ? ORDER BY c.name ASC`,
    [userId]
  );

  return {
    id: user.id,
    username: user.username,
    email: user.email,
    phoneMasked: maskPhone(user.phone),
    studentIdMasked: maskStudentId(user.student_id),
    role: user.role,
    avatarPath: user.avatar_path,
    isActive: user.is_active,
    phoneVerified: Boolean(user.phone_verified_at),
    phoneVerifiedAt: user.phone_verified_at,
    createdAt: user.created_at,
    lastLoginAt: user.last_login_at,
    faculty: user.faculty_id
      ? { id: user.faculty_id, nameEn: user.faculty_name_en, nameAr: user.faculty_name_ar }
      : null,
    subscriptions: subscriptions.map((s) => ({
      id: s.id,
      name: s.name,
      logoPath: s.logo_path,
      isActive: s.is_active,
      subscribedAt: s.subscribed_at
    })),
    subscriptionLimit: MAX_CLUB_SUBSCRIPTIONS,
    managedClubs: managedClubs.map((c) => ({
      id: c.id,
      name: c.name,
      logoPath: c.logo_path,
      canCreateEvents: c.can_create_events,
      canDelegateVote: c.can_delegate_vote
    }))
  };
}

/**
 * Editable fields: username, email, faculty.
 * Student ID and the verified phone number are immutable here (changing them would
 * break voting eligibility and OTP delivery); an Admin must handle those cases.
 */
export async function updateUserProfile(userId, input) {
  const sets = [];
  const params = [];
  if (input.username !== undefined) {
    sets.push('username = ?');
    params.push(input.username);
  }
  if (input.email !== undefined) {
    sets.push('email = ?');
    params.push(input.email);
  }
  if (input.facultyId !== undefined) {
    const faculty = await queryOne('SELECT id FROM faculties WHERE id = ? AND is_active = 1', [input.facultyId]);
    if (!faculty) throw notFound('faculty_not_found', 'The selected faculty does not exist.');
    sets.push('faculty_id = ?');
    params.push(input.facultyId);
  }
  try {
    await query(`UPDATE users SET ${sets.join(', ')} WHERE id = ? AND deleted_at IS NULL`, [...params, userId]);
  } catch (err) {
    if (isDuplicateError(err)) throw conflict('profile_conflict', 'That username or email is not available.');
    throw err;
  }
  return getUserProfile(userId);
}

export async function setAvatar(userId, newPath) {
  const current = await queryOne('SELECT avatar_path FROM users WHERE id = ?', [userId]);
  await query('UPDATE users SET avatar_path = ? WHERE id = ?', [newPath, userId]);
  if (current?.avatar_path && current.avatar_path !== newPath) await removeImage(current.avatar_path);
  return getUserProfile(userId);
}
