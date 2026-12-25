# MIU Online Voting System

A web application for **Misr International University (MIU)** where students vote in university-wide elections, club elections and a "best club" competition, and administrators run everything from a dashboard.

- **Frontend:** React 18, Vite, React Router, Framer Motion, Recharts, Lucide icons, i18next (English + Arabic with right-to-left layout), light and dark mode
- **Backend:** Node.js (Express) REST API under `/api/v1`
- **Database:** MySQL / MariaDB (works with XAMPP), InnoDB, parameterised queries only
- **Security:** HttpOnly JWT cookie sessions + CSRF token, bcrypt, phone verification by one-time code, role checks enforced on the server, rate limits, hash-chained audit log

> The look follows the supplied reference design (burgundy sidebar, white rounded cards, burgundy buttons).
> The official MIU logo and campus photos are **not** bundled (they are the university's assets). A text wordmark is shown until you set `VITE_LOGO_URL` - see [Logo](#logo).

---

## What it does

| Area | Summary |
| --- | --- |
| Registration | Username, email, Egyptian mobile number, student ID, faculty, password. The account is created only after the phone is verified with a code sent by SMS. |
| Sign in | Username, email or student ID + password. Rate limited. Sessions are HttpOnly cookies with a server-side session row (so they can be revoked). |
| Roles | **Admin**, **Club manager** (also a normal voter), **Student**. Every endpoint checks the role on the server. |
| Faculties and clubs | 8 faculties and 9 clubs are seeded. A student can subscribe to at most **2** clubs. Admins can add/edit/deactivate both. |
| University events | Question + 2 to 4 options (text, optional description and image), start and end time, optional faculty restriction. |
| Club events | Same, but only active subscribers of the club can vote. Created by an admin or by a club manager who was given permission. |
| Club competition | 2 to 4 real clubs compete; every student votes once for one club. |
| Voting | Choose -> confirm -> SMS code -> vote recorded. One vote per person per election. The server clock (not the browser) decides if voting is open. |
| Results | Totals, percentages, rank and winner(s). Ties share first place - **no winner is invented**. Results can be published automatically at close or manually by an admin. |
| Delegated voting | **Off by default.** Needs a global switch, a per-election flag and a per-manager permission. Each use is written to the audit log. See [privacy notes](docs/DATABASE_DESIGN.md#privacy-model-and-its-limits). |
| Admin console | Overview, users, faculties, clubs (and managers), events, competitions, system settings, audit log with an integrity check. |
| Languages / themes | English and Arabic (RTL), light and dark. The choice is remembered in the browser. |
| Dates | Stored in UTC, shown and entered in `Africa/Cairo` (configurable). |

## Quick start (development)

Requirements: **Node.js 18.18 or newer** (20 LTS recommended) and **MySQL or MariaDB** (XAMPP is fine).
A step-by-step Windows/XAMPP guide is in [docs/INSTALLATION.md](docs/INSTALLATION.md).

```bash
npm run install:all                 # installs root, backend and frontend dependencies
cp backend/.env.example backend/.env      # Windows: copy backend\.env.example backend\.env
cp frontend/.env.example frontend/.env    # Windows: copy frontend\.env.example frontend\.env
npm run db:setup                    # creates the database, tables, 8 faculties and 9 clubs
npm run admin:create                # asks for the first administrator (password is typed hidden)
npm run dev                         # API on :4000 and web app on :5173
```

Open **http://localhost:5173** (use `localhost`, not `127.0.0.1` - cookies are same-site only on one host name).

In development the SMS provider is a **mock**: verification codes are printed in the terminal that runs the API and are never returned by the API. For real SMS configure Twilio (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#sms-twilio)).

## Project layout

```
backend/
  database/schema.sql, seed.sql    tables + reference data (importable in phpMyAdmin)
  scripts/                         setup-db.js, create-admin.js, create-admin-dev.js
  src/                             config, middleware, routes, controllers, services, validators, jobs
  tests/                           automated API tests (Vitest + Supertest, real database)
frontend/
  src/                             pages, components, contexts, i18n (en/ar), styles, services
  scripts/i18n-scan.mjs            fails if a translation key is missing or EN/AR differ
docs/                              installation, API, database, deployment, checklist
```

## Useful commands

| Command (repo root) | Purpose |
| --- | --- |
| `npm run dev` | API (auto-reload) + web app together |
| `npm run db:setup` | Create/update the database from `schema.sql` + `seed.sql` (safe to repeat) |
| `npm run admin:create` | Create the first administrator (refuses if one already exists) |
| `npm run build` | Production build of the frontend (`frontend/dist`) |
| `npm start` | Start the API in production mode |
| `npm test` | Backend tests, then frontend tests |
| `node frontend/scripts/i18n-scan.mjs` | Translation completeness check |

## Security and privacy in short

- No default accounts and no demo data anywhere in the product. The first admin is created by a script with a password you type (or `ADMIN_*` environment variables); in production, missing secrets stop the server from starting.
- Passwords: bcrypt. Sessions: HttpOnly, `SameSite` cookie + per-session CSRF token header + strict CORS allow-list + Origin check.
- One-time codes are stored only as an HMAC, expire after 5 minutes, allow 5 attempts, and are rate limited per phone and per IP.
- Every SQL statement is parameterised. Request bodies are validated with strict schemas. Uploaded images are checked by their real signature, re-named and served with `nosniff` and a sandbox CSP.
- **Ballot privacy:** *who voted* (`vote_receipts`) and *what was chosen* (`ballots`) live in separate tables with no link between them, and ballots carry no timestamp. The audit log never stores choices, codes or passwords.
- The audit log is hash-chained (HMAC); editing or deleting history is detected by the "Verify integrity" button.

Read [docs/DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md#privacy-model-and-its-limits) for what this does and does **not** protect against. It is a practical privacy design, not a cryptographic end-to-end verifiable voting system, and it should not be described as one.

## Logo

Place your logo file in `frontend/public/logos/` (for example `miu-logo.png`) and set in `frontend/.env`:

```
VITE_LOGO_URL=logos/miu-logo.png
```

Rebuild or restart the dev server. Without it, a neutral "miu" wordmark is shown.

## Tests

```bash
npm run test:backend     # needs the database running (creates and drops its own miu_voting_test database)
npm run test:frontend    # Vitest + React Testing Library (no database needed)
```

See [docs/VERIFICATION_CHECKLIST.md](docs/VERIFICATION_CHECKLIST.md) for what was actually run during the build, and what could not be checked in the build environment.

## Documentation

- [docs/INSTALLATION.md](docs/INSTALLATION.md) - Windows + XAMPP and general setup, troubleshooting
- [docs/API_DOCUMENTATION.md](docs/API_DOCUMENTATION.md) - every endpoint, request and response shapes, errors
- [docs/DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md) - tables, relationships, rules, privacy model and its limits
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) - production, HTTPS, SMS, GitHub Pages
- [docs/VERIFICATION_CHECKLIST.md](docs/VERIFICATION_CHECKLIST.md) - what was verified and what was not
- [PROGRESS.md](PROGRESS.md) - build notes
