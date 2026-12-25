import { query, queryOne } from '../config/db.js';

const DEFAULTS = { delegated_voting_enabled: 'false' };

export async function getSetting(key, conn) {
  const row = await queryOne('SELECT setting_value FROM system_settings WHERE setting_key = ?', [key], conn);
  return row ? row.setting_value : (DEFAULTS[key] ?? null);
}

export async function setSetting(conn, key, value, userId) {
  await query(
    `INSERT INTO system_settings (setting_key, setting_value, updated_by) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)`,
    [key, String(value), userId],
    conn
  );
}

/** Delegated voting is OFF unless an Admin has explicitly switched it on. */
export async function isDelegatedVotingEnabled(conn) {
  return (await getSetting('delegated_voting_enabled', conn)) === 'true';
}
