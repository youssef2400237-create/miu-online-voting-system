/**
 * Creates the database and loads the reference data using the credentials in backend/.env.
 * Equivalent to importing schema.sql and seed.sql in phpMyAdmin. Safe to run repeatedly.
 *   npm run db:setup
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { config } from '../src/config/env.js';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'database');

function splitStatements(sql) {
  // Drops "-- comment" lines and splits on semicolons at statement ends (the SQL files contain no procedures).
  const cleaned = sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  return cleaned
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const conn = await mysql.createConnection({
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  charset: 'utf8mb4',
  ssl: config.db.ssl ? { rejectUnauthorized: true } : undefined
}).catch((err) => {
  console.error(`Cannot connect to MySQL at ${config.db.host}:${config.db.port} as "${config.db.user}": ${err.message}`);
  console.error('Start MySQL in the XAMPP Control Panel and check DB_* in backend/.env.');
  process.exit(1);
});

try {
  for (const file of ['schema.sql', 'seed.sql']) {
    const statements = splitStatements(await fs.readFile(path.join(dir, file), 'utf8'));
    for (const statement of statements) {
      // The SQL files use the default database name; honour DB_NAME if it was changed.
      const sql = config.db.database === 'miu_voting' ? statement : statement.replaceAll('`miu_voting`', `\`${config.db.database}\``);
      await conn.query(sql);
    }
    console.log(`Applied ${file} (${statements.length} statements)`);
  }
  console.log('Database ready. Next: npm run admin:create');
} finally {
  await conn.end();
}
