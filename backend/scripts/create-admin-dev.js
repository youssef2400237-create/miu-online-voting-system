/**
 * DEVELOPMENT-ONLY helper: creates an administrator with a RANDOM password that is printed once
 * in this terminal. Refuses to run when NODE_ENV=production. Never use it on a real server -
 * run `npm run admin:create` there instead.
 *   npm run admin:create:dev
 */
import crypto from 'node:crypto';
import { config } from '../src/config/env.js';
import { closePool, queryOne } from '../src/config/db.js';
import { createUser } from '../src/services/adminService.js';

if (config.isProd) {
  console.error('Refused: create-admin-dev is development-only. Use `npm run admin:create` in production.');
  process.exit(1);
}

try {
  if (await queryOne("SELECT id FROM users WHERE role = 'admin' AND deleted_at IS NULL LIMIT 1")) {
    console.error('An administrator already exists. Nothing to do.');
    process.exit(2);
  }
  // 18 random chars + fixed suffix guarantees upper/lower/digit for the strength rule.
  const password = `${crypto.randomBytes(9).toString('hex')}Aa1`;
  const id = await createUser(null, {
    username: 'dev_admin',
    email: 'dev_admin@localhost.test',
    phone: '+201000000000',
    studentId: null,
    facultyId: null,
    password,
    role: 'admin'
  });
  console.log('DEVELOPMENT administrator created (id %d)', id);
  console.log('  username : dev_admin');
  console.log('  password : %s   <- shown once, random, not stored anywhere in plain text', password);
} catch (err) {
  console.error(`Failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await closePool();
}
