# Installation guide

This guide sets up the project on a developer machine. It starts with **Windows + XAMPP** (the most likely setup at the university) and then lists the differences for macOS/Linux.

> **Not tested in the build environment:** Windows and XAMPP themselves. The project was built and tested on Linux with MariaDB (the database engine XAMPP ships). The SQL is plain MySQL/MariaDB-compatible SQL, so the steps below should work as written, but if something differs on your machine please check [Troubleshooting](#troubleshooting).

## 1. What you need

| Tool | Version | Notes |
| --- | --- | --- |
| Node.js | 18.18 or newer (20 LTS recommended) | Includes `npm`. Check with `node -v`. |
| XAMPP (or any MySQL 5.7+/8 / MariaDB 10.4+) | any recent | Only the **MySQL** module is needed. Apache is optional. |
| A browser | recent Chrome, Edge or Firefox | |
| Git | optional | Only if you clone instead of unzipping. |

## 2. Get the code

Unzip the project (for example to `C:\projects\miu-online-voting-system`) or clone it, then open a terminal in that folder.

## 3. Start the database

1. Open the **XAMPP Control Panel** and click **Start** next to **MySQL**. (If port 3306 is taken by another MySQL, stop that service first or change the port in `backend/.env`.)
2. By default XAMPP's MySQL has user `root` with an **empty password**. That is what `backend/.env.example` expects.

## 4. Install dependencies

```bash
npm run install:all
```

This installs the root, `backend` and `frontend` packages (a few minutes the first time).

> **Windows PowerShell:** if you see "running scripts is disabled on this system", either use **Command Prompt (cmd)** or run once: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

## 5. Configure the environment

Copy the two example files (they are never committed with real values):

```bat
copy backend\.env.example backend\.env
copy frontend\.env.example frontend\.env
```

(macOS/Linux: `cp backend/.env.example backend/.env && cp frontend/.env.example frontend/.env`.)

For local development the defaults work as they are:

- `backend/.env`: XAMPP database settings, `SMS_PROVIDER=mock`, `CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173`.
- Secrets (`JWT_SECRET`, `OTP_SECRET`, `AUDIT_SECRET`) may be left empty **in development only**: the server generates random ones on first start and stores them in `backend/.dev-secrets.json` (git-ignored). In production they are required and must be at least 32 characters - see [DEPLOYMENT.md](DEPLOYMENT.md).
- `frontend/.env`: `VITE_API_URL=http://localhost:4000/api/v1`.

Every variable is documented inside the `.env.example` files.

## 6. Create the database

**Option A - one command (recommended):**

```bash
npm run db:setup
```

It reads the credentials from `backend/.env`, creates the database `miu_voting` (utf8mb4), all tables, the **8 faculties** and the **9 clubs**. It is safe to run again; it never deletes data.

**Option B - phpMyAdmin:** open `http://localhost/phpmyadmin`, choose **Import**, select `backend/database/schema.sql` and run it, then import `backend/database/seed.sql`.

No users, events or votes are created by either option.

## 7. Create the first administrator

```bash
npm run admin:create
```

You are asked for a username, email, an Egyptian mobile number and a password (typed hidden). The script refuses to run if an administrator already exists, never prints the password, and there is **no** default admin password anywhere in the project.

For automation (CI/containers) you can instead set `ADMIN_USERNAME`, `ADMIN_EMAIL`, `ADMIN_PHONE` and `ADMIN_PASSWORD` in the environment of that one command.

> For throw-away local testing there is `npm --prefix backend run admin:create:dev`, which creates `dev_admin` with a random password printed once. It refuses to run when `NODE_ENV=production`. Do not use it on a real server.

## 8. Run it

```bash
npm run dev
```

- API: http://localhost:4000/api/v1 (health check: `/api/v1/health`)
- Web app: **http://localhost:5173**

> Always open the site as `http://localhost:5173`, not `http://127.0.0.1:5173`. The API runs on `localhost:4000`; browsers only treat the two as the same site when the host name matches, and the session cookie would otherwise be dropped ("Your session has ended" right after signing in).

### Where do verification codes appear?

With `SMS_PROVIDER=mock` no SMS is sent. The code is printed in the terminal that runs the API, like this:

```
[MOCK SMS - NOT DELIVERED - development only] to +20********78
  MIU Voting: your verification code is 482913. It expires in 5 minutes. Never share this code with anyone.
```

The API never returns a code in any response. The mock is refused in production.

## 9. Try it

1. Open http://localhost:5173 and **Create an account** (any Egyptian mobile number format, e.g. `01012345678`, and a student ID with 6-10 digits). Enter the code from the API terminal.
2. Sign in as the administrator, open **Events -> New**, create an election with 2-4 options and publish it.
3. Sign in as the student and vote (confirm -> code from the terminal -> receipt).

## 10. Run the tests

```bash
npm run test:backend      # needs MySQL running; creates and drops its own database miu_voting_test
npm run test:frontend     # no database needed
node frontend/scripts/i18n-scan.mjs     # translation completeness check
```

The backend tests use the same credentials as `backend/.env` (override with `TEST_DB_HOST`, `TEST_DB_USER`, `TEST_DB_PASSWORD`, `TEST_DB_NAME`). They never touch your `miu_voting` database.

## macOS / Linux notes

- Install MySQL or MariaDB with your package manager and start it (`sudo systemctl start mariadb`, or `brew services start mysql`).
- If your `root` account uses socket authentication (common on Linux), create a dedicated user and put it in `backend/.env`:
  ```sql
  CREATE USER 'miu'@'localhost' IDENTIFIED BY 'a-strong-password';
  GRANT ALL PRIVILEGES ON miu_voting.* TO 'miu'@'localhost';
  GRANT ALL PRIVILEGES ON miu_voting_test.* TO 'miu'@'localhost';
  ```
  `npm run db:setup` additionally needs the right to `CREATE DATABASE`; if your user cannot, create the empty `miu_voting` database as root first.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `Invalid environment configuration` when the API starts | A value in `backend/.env` is malformed (the message names it). Compare with `.env.example`. |
| `ECONNREFUSED 127.0.0.1:3306` | MySQL is not running. Start it in XAMPP, or fix `DB_HOST`/`DB_PORT`. |
| `Access denied for user 'root'` | Your MySQL root password is not empty. Set `DB_PASSWORD` in `backend/.env`. |
| `Unknown database 'miu_voting'` | Run `npm run db:setup` (or import `schema.sql`). |
| Port 4000 or 5173 already in use (`EADDRINUSE`) | Another program uses it. Change `PORT` in `backend/.env` (and `VITE_API_URL`), or stop the other program. |
| Signed in, then "Your session has ended" immediately | You opened `http://127.0.0.1:5173`. Use `http://localhost:5173` (see step 8). |
| Browser console: CORS error / `origin_not_allowed` | The address you use is not listed in `CORS_ORIGINS`. Add it (no trailing slash) and restart the API. |
| "The code is incorrect" although you typed the code from the terminal | Codes expire after 5 minutes and each new request invalidates the old code. Use the latest line in the API terminal. |
| Many requests blocked (`429`) while testing | Rate limits are intentional. Wait a minute, or set `RATE_LIMITS_ENABLED=false` **in development only**. |
| Changing `AUDIT_SECRET` later | Do not. The audit chain is signed with it; a different value makes "Verify integrity" report a break. |
| `npm run admin:create` says an administrator already exists | By design. Manage users from the admin console, or remove the admin row manually if this is a fresh test database. |
| Arabic text shows in a fallback font | The Cairo font is bundled via npm; re-run `npm run install:all` if `node_modules` was copied from another machine. |
