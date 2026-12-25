import mysql from 'mysql2/promise';
import { config } from './env.js';
import { logger } from '../utils/logger.js';

/**
 * MySQL / MariaDB (XAMPP) connection pool.
 *  - dateStrings: DATETIME values come back as 'YYYY-MM-DD HH:MM:SS.mmm' strings and are
 *    converted to ISO-8601 UTC by utils/response.js, so the result never depends on the
 *    time zone of the machine running Node.
 *  - Every connection is switched to UTC so CURRENT_TIMESTAMP defaults are stored in UTC.
 */
export const pool = mysql.createPool({
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.database,
  waitForConnections: true,
  connectionLimit: config.db.connectionLimit,
  queueLimit: 0,
  charset: 'utf8mb4',
  dateStrings: true,
  supportBigNumbers: true,
  bigNumberStrings: false,
  decimalNumbers: true,
  multipleStatements: false,
  ssl: config.db.ssl ? { rejectUnauthorized: true } : undefined
});

pool.pool.on('connection', (connection) => {
  connection.query("SET time_zone = '+00:00', sql_mode = CONCAT_WS(',', @@sql_mode, 'STRICT_TRANS_TABLES')");
});

const normalize = (params) =>
  params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p instanceof Date) return toSqlDate(p);
    return p;
  });

/** Formats a Date as a UTC DATETIME(3) string. */
export function toSqlDate(date) {
  return date.toISOString().slice(0, 23).replace('T', ' ');
}

/** Runs a parameterised statement (real prepared statement) and returns the rows. */
export async function query(sql, params = [], conn = pool) {
  const [rows] = await conn.execute(sql, normalize(params));
  return rows;
}

export async function queryOne(sql, params = [], conn = pool) {
  const rows = await query(sql, params, conn);
  return rows[0] ?? null;
}

/** Builds "?,?,?" for an IN (...) list. Throws on an empty list to avoid `IN ()`. */
export function placeholders(list) {
  if (!Array.isArray(list) || list.length === 0) throw new Error('placeholders() needs a non-empty array');
  return list.map(() => '?').join(',');
}

/** Coerces a value to a safe non-negative integer for LIMIT/OFFSET (never user text). */
export function safeInt(value, fallback, { min = 0, max = 1_000_000 } = {}) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

const RETRYABLE = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);

/**
 * Runs `fn(conn)` inside a transaction. Commits on success, rolls back on error.
 * Deadlocks (expected when many students vote at the same moment) are retried.
 */
export async function withTransaction(fn, { retries = 3 } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const result = await fn(conn);
      await conn.commit();
      return result;
    } catch (err) {
      try {
        await conn.rollback();
      } catch (rollbackErr) {
        logger.warn('rollback failed', { error: rollbackErr });
      }
      if (RETRYABLE.has(err.code) && attempt < retries) {
        await new Promise((r) => setTimeout(r, 25 * (attempt + 1) + Math.random() * 25));
        continue;
      }
      throw err;
    } finally {
      conn.release();
    }
  }
}

export const isDuplicateError = (err, keyName) =>
  err?.code === 'ER_DUP_ENTRY' && (!keyName || String(err.sqlMessage || '').includes(keyName));

export async function pingDatabase() {
  await pool.query('SELECT 1');
}

export async function closePool() {
  await pool.end();
}
