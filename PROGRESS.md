# Build notes (final)

Status of the MIU Online Voting System at hand-over. Only items marked "run" were actually executed in the build environment (Linux, Node 22, MariaDB 10.11, Chromium). The full list of what was and was not verified is in [docs/VERIFICATION_CHECKLIST.md](docs/VERIFICATION_CHECKLIST.md).

## Done
- [x] Database schema + seed (8 faculties, 9 clubs); `npm run db:setup` run on MariaDB
- [x] Backend API: auth, OTP + SMS adapters (mock / Twilio), clubs, events, voting, competitions, results, admin, club manager, delegated voting, scheduler, hash-chained audit log
- [x] Admin setup scripts: `npm run admin:create`, `npm run admin:create:dev`, `npm run db:setup`
- [x] Frontend: public site, registration + OTP, login, student area (dashboard, elections, voting flow, clubs, competition, results, profile, settings), club-manager panel, admin console
- [x] English + Arabic (RTL), light + dark mode, responsive layout, design based on the supplied reference image
- [x] Documentation: README, INSTALLATION, API_DOCUMENTATION, DATABASE_DESIGN, DEPLOYMENT, VERIFICATION_CHECKLIST

## Run results (2026-10-14)
- Backend tests: 8 files, **122 passed**, 0 failed (real MariaDB test database)
- Frontend tests: 13 files, **83 passed**, 0 failed
- Translation scan: OK (787 keys in English and in Arabic)
- Frontend production build: succeeded
- Overflow scan in Chromium: 62 routes at 390, 768 and 1024 px, no horizontal overflow
- Manual browser sessions against the real API: registration, login, voting with OTP and receipt, results, password change/reset, profile + avatar, manager panel, delegated voting, admin pages, audit integrity check

## Not verified / limitations
- Real SMS (Twilio): never called; only the mock provider (codes are printed in the API terminal, never returned by the API)
- XAMPP / Windows, Oracle MySQL 8, production HTTPS deployment, GitHub Pages workflow
- Browsers other than Chromium, real phones, screen readers, load tests, external security review
- The official MIU logo and photos are not included. Set `VITE_LOGO_URL` (see README)
- Not end-to-end verifiable voting: the privacy design separates receipts and ballots but is not cryptographically anonymous (see docs/DATABASE_DESIGN.md)
- No "remember me" (fixed-length HttpOnly cookie sessions); no migration framework

## Ideas for later
- Hide "Close voting" for competitions that have not started
- Send club managers straight to their panel after sign-in
- Second SMS provider / fallback for outages
- Migration tooling for schema changes
