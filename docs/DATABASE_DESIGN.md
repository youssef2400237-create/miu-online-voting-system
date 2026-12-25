# Database design

Engine: **MySQL 5.7+/8.x or MariaDB 10.4+** (XAMPP compatible). All tables are **InnoDB**, `utf8mb4` / `utf8mb4_unicode_ci` (Arabic and emoji safe). The schema is in `backend/database/schema.sql`, the reference data in `backend/database/seed.sql`. Both are idempotent (`CREATE TABLE IF NOT EXISTS`, `INSERT ... ON DUPLICATE KEY UPDATE`).

Verified on **MariaDB** (Linux). It was not run on Oracle MySQL 8 or on XAMPP for Windows; the SQL uses only features both engines support (one deliberate MariaDB/MySQL compatibility note: see `fk_events_club` in the schema).

## Entity overview

```
faculties 1---* users *---* clubs              (club_subscriptions: max 2 per user, enforced in a transaction)
                  |  \
                  |   *---* clubs              (club_managers: per-club permissions)
                  |
   events *---1 clubs (club events)        competitions 1---* competition_clubs *---1 clubs
   events 1---* event_options              (2-4 clubs, one vote per user)
   events 1---* vote_receipts  (WHO voted - has user_id, no option)
   events 1---* ballots        (WHAT was chosen - has option_id, no user_id)
   events 1---* event_results  (final tally written once when the event closes)
   competitions: competition_vote_receipts / competition_ballots / competition_results (same split)

   otp_challenges, pending_registrations, auth_sessions   (security state)
   system_settings, admin_audit_logs + audit_chain_head   (configuration and tamper-evident history)
```

## Tables

| Table | Purpose | Notes |
| --- | --- | --- |
| `faculties` | The 8 faculties (English name + Arabic display name). | `name_en` unique; can be deactivated, not deleted while users reference them. |
| `clubs` | The 9 seeded clubs. | `name` unique; `is_active` hides a club from new subscriptions/elections. |
| `users` | Accounts. | Unique `username`, `email`, `phone` (E.164), `student_id`. `role` enum `admin`/`club_manager`/`student`. `password_hash` is bcrypt. `deleted_at` = soft removal (personal data scrubbed, rows kept for vote integrity). |
| `pending_registrations` | Sign-ups waiting for phone verification. | Becomes a `users` row only after the code is verified; purged after `PENDING_REGISTRATION_TTL_MINUTES`. |
| `auth_sessions` | Server-side sessions behind the JWT cookie. | Revoking a row (logout, password change, deactivation) ends the session immediately. |
| `club_subscriptions` | Student <-> club. | Unique (`user_id`, `club_id`). The **two-club limit** is enforced in the service layer inside a transaction that locks the user row (`SELECT ... FOR UPDATE`) before counting, so concurrent requests cannot exceed it. |
| `club_managers` | Manager <-> club with `can_create_events` and `can_delegate_vote`. | Unique (`user_id`, `club_id`). |
| `events` | University and club elections. | `status`: `draft`, `published`, `cancelled`, `closed`, `results_published`. CHECK `end_time > start_time`; CHECK club events have a `club_id` and university events do not. `final_total_votes` / `final_eligible_voters` are snapshots taken when the event is finalised. |
| `event_options` | 2-4 options per event. | `position` 1-4 (CHECK); unique (`event_id`, `position`); unique (`id`, `event_id`) so a ballot can reference the pair. 2-4 is enforced by the API (a CHECK cannot count rows). |
| `event_results` | Final tallies. | Written when the event is closed (by the scheduler or an admin). |
| `vote_receipts` | **Who** voted. | Unique (`event_id`, `user_id`) = one vote per person per event. Unique `receipt_code` (shown to the voter). `cast_via` is `self` or `delegated`; for delegated votes `acting_manager_id` records the manager. **No option column.** |
| `ballots` | **What** was chosen. | Random UUID primary key, `event_id`, `option_id`. **No user column and no timestamp.** The foreign key (`option_id`, `event_id`) makes it impossible to attach an option of another event. |
| `competitions`, `competition_clubs` | Club competitions (2-4 contenders). | `competition_clubs` unique per club and per position. |
| `competition_vote_receipts`, `competition_ballots`, `competition_results` | Same receipt/ballot split for competitions. | |
| `otp_challenges` | One-time-code state. | Stores only `code_hash` (HMAC-SHA256 with `OTP_SECRET`), attempt counters, expiry, resend time and consumed/invalidated flags. A *vote* challenge is bound to (user, event or competition, purpose). **The selected option is never stored here.** `payload_hash` holds the bcrypt hash of a *new* password during change/reset, never plain text. |
| `system_settings` | Key/value switches. | Currently `delegated_voting_enabled` (default `false`). |
| `admin_audit_logs` | Append-only, hash-chained history. | See below. |
| `audit_chain_head` | Single row with the last id and hash. | Locked during every audit write to serialise the chain and to detect truncation. |

All `DATETIME(3)` values are stored in **UTC**. The API returns ISO strings with `Z`; the frontend converts to `Africa/Cairo` (configurable via `APP_TIMEZONE` / `VITE_APP_TIMEZONE`). "Is voting open?" is evaluated with `UTC_TIMESTAMP(3)` **in SQL on every request**, never from the client's clock and not only from the background job.

## Integrity rules and where they are enforced

| Rule | Enforced by |
| --- | --- |
| One vote per person per election | Unique key `uq_receipt_event_user` (and the competition equivalent) + a transaction that locks the voter row. Concurrent duplicate requests: one succeeds, the other gets `already_voted` (covered by tests). |
| Votes only inside the window | SQL comparison with the database clock inside the voting transaction. |
| Voter eligibility (role, verified phone, active, club subscription, faculty) | Re-checked in the voting transaction, not just when the code is requested. |
| 2-4 options / 2-4 contender clubs | API validation (strict schemas) + `position BETWEEN 1 AND 4` CHECK + unique positions. |
| Max 2 club subscriptions | Service layer in a locked transaction (cannot be a plain constraint). |
| Option belongs to the event | Composite foreign keys (`option_id`, `event_id`). |
| Edits locked after the first vote | Service layer (`event_has_votes`), including the start time and the options. |
| Valid lifecycle transitions | `lifecycle.js` transition table (`draft -> published -> closed -> results_published`, withholding returns to `closed`, `cancelled` is terminal). |
| Final results written once | Finalisation locks the row and only acts on `published` items, so several app instances cannot double-count. |
| No default admin / demo data | Seed files contain reference data only. The first admin is created by `npm run admin:create`. |

Background job (`SCHEDULER_CRON`, default every minute): closes events/competitions that passed their end time, writes the final tally, and purges old security data (expired pending registrations immediately, OTP challenges one day after they expire, sessions seven days after they expire).

## Audit log

`admin_audit_logs` is written in the **same transaction** as the action it records, so an action and its audit entry commit or roll back together. Each entry stores `prev_hash` and `entry_hash = HMAC-SHA256(AUDIT_SECRET, [prev_hash, actor, role, action, entity, details, created_at])`. Because the key lives only in the application's environment, someone with database access alone cannot recompute the chain after editing history; editing or deleting any earlier row breaks every later hash, and deleting the newest rows is caught by comparing with `audit_chain_head`. `GET /api/v1/admin/audit-logs/verify` (the "Verify integrity" button) recomputes the chain.

It never stores passwords, codes, tokens or the option chosen in a ballot. Keep `AUDIT_SECRET` stable for the life of the database; if it changes, verification reports a break.

## Privacy model and its limits

What the design does:

- **Receipts and ballots are separate tables.** The receipt says *that* person X voted in election E; the ballot says *that* someone chose option O in E. No column links the two, ballot ids are random UUIDs, and ballots have no timestamp, so ordinary queries and the admin console cannot show how a particular person voted.
- Totals are computed from ballots only. Admins and managers cannot see an individual's choice in the application. Running totals are hidden from students (and managers) until the election closes.
- The OTP table and the audit log deliberately do not contain the chosen option, so they cannot be used to re-link a receipt to a ballot. The voting request that carries the option is separate from the request that sends the code.
- Personal data is minimised in responses: phone numbers and student IDs are masked for the user themselves and for managers.

What it does **not** do (be honest about this when describing the system):

- It is **not end-to-end verifiable** and not cryptographically anonymous. A person with enough access to the **running server or database** (for example the operator reading database/binary logs, taking snapshots at the moment of a single vote, or modifying the application code) could in principle correlate a receipt with a ballot or change the software. The design protects against casual or accidental exposure and against anyone using only the product's interfaces, not against a malicious operator with full infrastructure control.
- Voters cannot independently verify that their ballot was counted. The receipt code proves a vote was recorded for them, not what it contained.
- **Delegated voting** necessarily exposes the choice to the manager who casts it for the student. It is off by default, needs three switches (system setting, per-election flag, per-manager permission), should only be used with the student's explicit consent, and every use is recorded (acting manager + represented student + receipt code, never the option).
- Tiny elections leak by arithmetic (for example, a unanimous result of one voter).
- Database backups contain both tables. Protect backups like the live database, and restrict direct database access to the minimum number of people.

## Backups and maintenance

- Back up with `mysqldump --single-transaction miu_voting > backup.sql` (or XAMPP's phpMyAdmin export) **and** the `uploads/` directory. Restore both together.
- Do not edit `admin_audit_logs`, `vote_receipts` or `ballots` by hand; the first breaks the integrity check, the others break the vote guarantees.
- Changing the faculty/club lists is done in the admin console (they are referenced by users and elections), not by editing the seed file.
