# Verification checklist

This file separates **what was actually run** while building the project from **what could not be checked** in the build environment. Nothing below is claimed unless a command or a browser session really produced it.

**Build environment:** Linux, Node.js 22.22, MariaDB 10.11 (the engine XAMPP ships), mock SMS provider, Chromium driven by Playwright. Test run on 2026-10-14.

## 1. Automated checks that were run

| Check | Command | Result |
| --- | --- | --- |
| Backend API tests (real MariaDB database `miu_voting_test`, Supertest) | `cd backend && npm test` | **8 files, 122 tests passed, 0 failed** |
| Frontend tests (Vitest, jsdom, React Testing Library) | `cd frontend && npm test` | **13 files, 83 tests passed, 0 failed** |
| Translation completeness (keys used in code exist; English and Arabic have the same keys) | `node frontend/scripts/i18n-scan.mjs` | **OK** - 612 keys referenced in code, 787 keys in each language |
| Production build of the frontend | `cd frontend && npx vite build` | **Succeeded** |
| Horizontal-overflow scan in Chromium (student, manager and admin routes, English/Arabic, light/dark) | scripted | **62 routes at 390 px, 768 px and 1024 px wide: no horizontal overflow found** (a test script, not a human review) |

What the backend tests cover (from `backend/tests/`):

- **auth** - registration (OTP required, account only created after verification, duplicates answered generically, phone-format normalisation, SQL-injection-style input), login (username or email), generic error for wrong password / unknown user, logout and server-side session revocation, deactivated accounts, CSRF token required, password change and reset through OTP, OTP expiry / attempt limit / resend cooldown / hourly SMS cap / replay, only hashes stored, codes never returned in API responses, password hashes and full phone numbers never exposed.
- **voting** - open/closed window evaluated with the server clock, one vote per person (including concurrent duplicate requests and the database UNIQUE constraint), club elections limited to subscribers, admins cannot vote, option of another event rejected, an OTP issued for one election (or for registration / password change) cannot authorise another vote, receipt returned, results hidden until the election is closed and published, tie handling (shared first place, no invented winner), ballot rows carry no user reference or timestamp, scheduler auto-close and immutable final tally, early close.
- **authorization** - admin / club manager / student separation on every route family, manager limits (own club, permission to create events), audit log is written in the same transaction, hash chain verification (including entries written on a whole second and tamper detection), delegated voting disabled by default and needing the system switch, the event flag and the manager permission.
- **competitions, subscriptions, uploads, rate limits, unit tests** - 2-4 real clubs, one vote, maximum 2 club subscriptions (also under concurrency), image signature checks and size limits, rate limiter behaviour, helper functions.

What the frontend tests cover: validation and formatting helpers (including Cairo time conversion), error mapping, translation bundles (key parity), theme and language switching and persistence (including `lang`/`dir` for Arabic), registration (validation, server field errors, OTP step), login, forgot-password flow, profile (edit, password change only after OTP), the app shell (menu per role, route guards, mobile drawer), the vote confirmation -> code -> submit flow, modal focus handling, loading/empty/error states and the audit-log view.

## 2. Manual browser sessions that were run

Driven with Chromium against the real API and MariaDB (mock SMS: codes read from the API terminal log):

- [x] Register a student, verify the phone with the code, sign in.
- [x] Sign in as an administrator; create a university election with options; publish; vote as a student (confirm -> code -> receipt "VOT-...").
- [x] Results page, winner and tie display.
- [x] Profile edit, avatar upload, password change (SMS code), forgot-password reset.
- [x] Club manager panel: draft creation, delegated voting end-to-end (receipt shown, audit entry without the chosen option).
- [x] Admin: users, faculties, clubs, events, competition create + publish, system settings, audit log and "Verify integrity" (14 entries intact).
- [x] English and Arabic (right-to-left), light and dark mode, phone-width layout spot checks.

## 3. NOT verified (be explicit about this)

| Not verified | Why / what to do |
| --- | --- |
| **Real SMS delivery (Twilio)** | No Twilio account was available. The adapter is written against Twilio's REST API but never called it. Test with your own account and Egyptian numbers before launch. |
| **XAMPP on Windows** | Built on Linux. The SQL is MySQL/MariaDB-compatible and `npm run db:setup` was verified on MariaDB, but the Windows steps in INSTALLATION.md were not executed. |
| **Oracle MySQL 8** | Only MariaDB was used. |
| **Production deployment, HTTPS, reverse proxy, `Secure` cookies** | Never deployed. Follow DEPLOYMENT.md in a staging environment. |
| **GitHub Pages** | Build mode and hash routing exist; the workflow in DEPLOYMENT.md is an **untested sketch**. GitHub Pages cannot host the API; cross-site cookies are likely to be blocked by browsers. |
| **Browsers other than Chromium** | Firefox, Safari (including iOS) and older Edge were not tried. |
| **Real phones** | Only a Chromium viewport at 390 px was used. |
| **Screen readers / full accessibility audit** | Labels, focus handling and keyboard use were built in and partly tested, but no assistive technology was used and no WCAG audit was performed. |
| **Load / performance testing** | Not done. Concurrency of voting is covered by tests for duplicates only. |
| **Security review or penetration test** | Not done. Protections (parameterised SQL, CSRF, rate limits, upload checks, RBAC) are covered by tests, but an independent review is advisable before a real election. |
| **Browser UI paths not exercised** | Manager event edit/publish through the UI, and every combination of admin event form fields, were checked through API tests, not clicked through in the browser. |
| **Official MIU logo and photos** | Not included (university assets). A text wordmark is used until `VITE_LOGO_URL` is set. The design follows the reference image but is a re-creation, not a pixel copy. |

## 4. Known minor points

- After signing in, a club manager lands on the normal dashboard and opens the manager panel from the menu.
- For a competition that has not started yet the admin page still shows a "Close voting" button (the API refuses an invalid transition; the button should be hidden in a future polish pass).
- There is no "remember me": sessions last `SESSION_TTL_HOURS` (default 12).
- No migration framework: later schema changes need hand-written SQL.
- The privacy design (separate receipt and ballot tables) is **not** end-to-end verifiable voting. See [DATABASE_DESIGN.md](DATABASE_DESIGN.md#privacy-model-and-its-limits).

## 5. Checklist for the person deploying it

Tick each line yourself; none of it was done for you.

**Before anything else**
- [ ] `npm run test:backend`, `npm run test:frontend` and `node frontend/scripts/i18n-scan.mjs` pass on your machine.
- [ ] Set the real MIU student-ID rule (`STUDENT_ID_REGEX`, `VITE_STUDENT_ID_PATTERN`).
- [ ] Put the official logo in `frontend/public/logos/` and set `VITE_LOGO_URL`.

**Server and secrets**
- [ ] `NODE_ENV=production`; `JWT_SECRET`, `OTP_SECRET`, `AUDIT_SECRET` are different random values of 32+ characters and stored safely (never change `AUDIT_SECRET` later).
- [ ] The database user has rights only on `miu_voting`; the database port is not public.
- [ ] HTTPS everywhere; `CORS_ORIGINS` lists only the real frontend origin; `TRUST_PROXY` matches your proxy setup.
- [ ] First administrator created with `npm run admin:create` (strong password); no other admin accounts left from testing.
- [ ] `GET /api/v1/health` returns `ok`.

**SMS**
- [ ] `SMS_PROVIDER=twilio` (the server refuses `mock` in production) and a real test message arrives on an Egyptian phone within seconds.
- [ ] Message text and sender name are approved by the carrier/provider.
- [ ] A plan exists for an SMS outage during an election.

**Functional dry run on staging (with a few test accounts)**
- [ ] Register -> code -> sign in works; wrong and expired codes are rejected.
- [ ] A student can subscribe to 2 clubs and not a 3rd.
- [ ] University election: vote once; second attempt is refused; voting before the start and after the end is refused.
- [ ] Club election: a non-subscriber cannot vote.
- [ ] Club competition with 2-4 clubs works; results appear after closing.
- [ ] Delegated voting stays off until switched on, and is audited when used.
- [ ] Audit log "Verify integrity" reports all entries intact.
- [ ] Arabic layout (right-to-left), dark mode and a phone-sized screen look right in the browsers your students use.
- [ ] Timestamps appear in Cairo time; server clock is synchronised (NTP).

**Operations**
- [ ] Automatic backups of the database and the uploads folder, and one restore tested.
- [ ] Logs collected; someone is responsible for monitoring during an election.
- [ ] Test data removed (or a fresh database created) before the real election.
