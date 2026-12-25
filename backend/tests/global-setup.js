import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'database');
const split = (sql) =>
  sql
    .split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n')
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);

/** Creates a fresh test database from the real schema.sql and seed.sql. */
export default async function setup() {
  const name = process.env.TEST_DB_NAME || 'miu_voting_test';
  const conn = await mysql.createConnection({
    host: process.env.TEST_DB_HOST || process.env.DB_HOST || '127.0.0.1',
    user: process.env.TEST_DB_USER || process.env.DB_USER || 'root',
    password: process.env.TEST_DB_PASSWORD ?? process.env.DB_PASSWORD ?? ''
  });
  await conn.query(`DROP DATABASE IF EXISTS \`${name}\``);
  for (const file of ['schema.sql', 'seed.sql']) {
    for (const stmt of split(await fs.readFile(path.join(dir, file), 'utf8'))) {
      await conn.query(stmt.replaceAll('`miu_voting`', `\`${name}\``));
    }
  }
  await conn.end();
}
