/**
 * Creates the FIRST administrator. Production-safe:
 *   - credentials are typed at the prompt (password hidden) or read from environment variables
 *     ADMIN_USERNAME / ADMIN_EMAIL / ADMIN_PHONE / ADMIN_PASSWORD (for CI/containers)
 *   - the password is hashed with the same bcrypt settings as the application, never printed or logged
 *   - refuses to run if an administrator already exists (no accidental duplicates)
 *   - there is no default admin account anywhere in the code or SQL files
 *   npm run admin:create
 */
import readline from 'node:readline';
import { config } from '../src/config/env.js';
import { closePool, query, queryOne } from '../src/config/db.js';
import { createUser } from '../src/services/adminService.js';
import { usernameSchema, emailSchema, phoneSchema, passwordSchema } from '../src/validators/common.js';
import { withTransaction } from '../src/config/db.js';
import { recordAudit } from '../src/services/auditService.js';

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => {
        if (s.includes(question)) rl.output.write(s);
        else if (s === '\r\n' || s === '\n') rl.output.write(s);
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

function parseOrExit(schema, value, label) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const msg = parsed.error.issues[0].message;
    const hints = {
      'validation.usernameLength': 'Username must be 3-30 characters.',
      'validation.usernameChars': 'Username may contain letters, digits, dot, dash and underscore.',
      'validation.email': 'Enter a valid email address.',
      'validation.phone': 'Enter a valid Egyptian mobile number (e.g. 01012345678).',
      'validation.passwordWeak': 'Password needs 8+ characters with upper-case, lower-case and a digit.',
      'validation.passwordTooLong': 'Password must be at most 72 bytes.'
    };
    console.error(`${label}: ${hints[msg] ?? msg}`);
    process.exit(1);
  }
  return parsed.data;
}

try {
  const existing = await queryOne("SELECT id, username FROM users WHERE role = 'admin' AND deleted_at IS NULL LIMIT 1");
  if (existing) {
    console.error('An administrator already exists. Initialization refused (use the Admin dashboard to manage users).');
    process.exit(2);
  }

  const fromEnv = process.env.ADMIN_PASSWORD;
  const username = parseOrExit(usernameSchema, process.env.ADMIN_USERNAME ?? (await ask('Admin username: ')), 'Username');
  const email = parseOrExit(emailSchema, process.env.ADMIN_EMAIL ?? (await ask('Admin email: ')), 'Email');
  const phone = parseOrExit(phoneSchema, process.env.ADMIN_PHONE ?? (await ask('Admin mobile (for OTP): ')), 'Phone');
  let password = fromEnv;
  if (!password) {
    password = await ask('Admin password: ', { hidden: true });
    const confirm = await ask('Repeat password: ', { hidden: true });
    if (password !== confirm) {
      console.error('Passwords do not match.');
      process.exit(1);
    }
  }
  password = parseOrExit(passwordSchema, password, 'Password');

  const id = await createUser(null, { username, email, phone, studentId: null, facultyId: null, password, role: 'admin' });
  await withTransaction((conn) =>
    recordAudit(conn, { actor: { id, role: 'admin' }, action: 'system.initial_admin_created', entityType: 'user', entityId: id, details: { username } })
  );
  console.log(`Administrator "${username}" created (id ${id}). You can now sign in at the login page.`);
} catch (err) {
  if (err?.code === 'user_conflict') console.error('A user with that username, email or phone already exists.');
  else if (err?.code === 'ER_NO_SUCH_TABLE') console.error('Tables not found. Run: npm run db:setup');
  else console.error(`Failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await closePool();
  void config;
  void query;
}
