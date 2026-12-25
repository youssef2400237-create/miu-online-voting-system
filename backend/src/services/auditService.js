import { config } from '../config/env.js';
import { pool, toSqlDate } from '../config/db.js';
import { hmacHex } from '../utils/crypto.js';

const GENESIS = '0'.repeat(64);

function chainHash(prevHash, fields) {
  return hmacHex(config.auth.auditSecret, JSON.stringify([prevHash, ...fields]));
}

/**
 * Appends a tamper-evident audit entry. Must be called with the connection of the
 * transaction that performs the audited action, so the action and its audit record
 * commit (or roll back) together.
 *
 * NEVER pass passwords, OTPs, tokens or ballot choices in `details`.
 */
export async function recordAudit(conn, { actor, action, entityType = null, entityId = null, details = null, ip = null }) {
  const [heads] = await conn.execute('SELECT last_id, last_hash FROM audit_chain_head WHERE id = 1 FOR UPDATE');
  const head = heads[0] ?? { last_id: 0, last_hash: GENESIS };
  const createdAt = toSqlDate(new Date());
  const actorId = actor?.id ?? null;
  const actorRole = actor?.role ?? 'system';
  const detailsJson = details ? JSON.stringify(details).slice(0, 4000) : null;
  const fields = [actorId, actorRole, action, entityType, entityId === null ? null : String(entityId), detailsJson, createdAt];
  const entryHash = chainHash(head.last_hash, fields);

  const [result] = await conn.execute(
    `INSERT INTO admin_audit_logs
       (actor_user_id, actor_role, action, entity_type, entity_id, details, ip, created_at, prev_hash, entry_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [actorId, actorRole, action, entityType, entityId === null ? null : String(entityId), detailsJson, ip ? String(ip).slice(0, 64) : null, createdAt, head.last_hash, entryHash]
  );
  await conn.execute('UPDATE audit_chain_head SET last_id = ?, last_hash = ? WHERE id = 1', [result.insertId, entryHash]);
  return result.insertId;
}

/**
 * Rebuilds the exact text that was hashed at insert time ("YYYY-MM-DD HH:mm:ss.SSS").
 * The MySQL driver returns a DATETIME(3) value read through a prepared statement WITHOUT its fraction when the
 * milliseconds are exactly zero ("2026-05-01 10:00:00"), so the fraction is restored here.
 */
function canonicalTimestamp(value) {
  const text = value instanceof Date ? toSqlDate(value) : String(value);
  const [head, fraction = ''] = text.split('.');
  return `${head}.${fraction.padEnd(3, '0').slice(0, 3)}`;
}

/** Recomputes the whole chain. Returns { valid, checked, brokenAtId? }. */
export async function verifyAuditChain() {
  const [rows] = await pool.execute(
    `SELECT id, actor_user_id, actor_role, action, entity_type, entity_id, details, created_at, prev_hash, entry_hash
       FROM admin_audit_logs ORDER BY id ASC`
  );
  let prev = GENESIS;
  let lastId = 0;
  for (const row of rows) {
    const expected = chainHash(prev, [
      row.actor_user_id,
      row.actor_role,
      row.action,
      row.entity_type,
      row.entity_id,
      row.details,
      canonicalTimestamp(row.created_at)
    ]);
    if (row.prev_hash !== prev || row.entry_hash !== expected) {
      return { valid: false, checked: rows.length, brokenAtId: row.id };
    }
    prev = row.entry_hash;
    lastId = row.id;
  }
  const [heads] = await pool.execute('SELECT last_id, last_hash FROM audit_chain_head WHERE id = 1');
  const head = heads[0];
  if (head && (head.last_hash !== prev || Number(head.last_id) !== lastId)) {
    return { valid: false, checked: rows.length, brokenAtId: lastId + 1, reason: 'chain_head_mismatch' };
  }
  return { valid: true, checked: rows.length };
}
