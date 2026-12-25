# REST API reference

Base URL (development): `http://localhost:4000/api/v1`

All request and response bodies are JSON (except image uploads, which are `multipart/form-data`). Times are ISO-8601 strings in **UTC** (`2026-10-14T07:16:05.828Z`); the web app converts them to `Africa/Cairo` for display.

## Conventions

### Response envelope

```jsonc
// success
{ "success": true, "data": { ... }, "meta": { ... } }      // "meta" only for paginated lists
// failure
{ "success": false, "error": { "code": "otp_invalid", "message": "...", "details": { ... } } }
```

`error.code` is a stable machine-readable identifier; the web app translates it (EN/AR). `error.message` is an English developer message and is not shown to users. `details` is optional: field errors for `validation_error` (below), `{ "retryAfterSeconds": 900 }` for rate limits, `{ "clubName": "..." }` for `club_subscription_required`.

Stack traces, SQL text and secrets are never returned. (Outside production a `debug` string may be added to 500 responses.)

### Authentication, cookies and CSRF

1. `POST /auth/login` sets an **HttpOnly** session cookie (`miu_session` by default; `Secure` in production; `SameSite=Lax` by default) and returns a **`csrfToken`** in the body.
2. Browsers send the cookie automatically (`credentials: 'include'`).
3. Every state-changing request (`POST`, `PUT`, `PATCH`, `DELETE`) on an authenticated route must also send the header `X-CSRF-Token: <csrfToken>`; otherwise the API answers `403 csrf_invalid`. `GET` requests do not need it.
4. A request that carries an `Origin` header must come from an origin listed in `CORS_ORIGINS`, else `403 origin_not_allowed`.
5. Sessions are also stored server-side; logging out or deactivating a user revokes them immediately. Default lifetime: 12 hours (`SESSION_TTL_HOURS`).

`GET /auth/me` returns the current user and a fresh `csrfToken` (the web app calls it on every page load).

### Validation errors

```json
{ "success": false, "error": { "code": "validation_error", "message": "Validation failed.",
  "details": [ { "field": "email", "message": "validation.email" },
               { "field": "options.1.title", "message": "validation.required" } ] } }
```

`message` values are translation keys (`validation.*`). Request bodies are validated with **strict** schemas: unknown properties are rejected.

### Pagination

List endpoints that paginate accept `page` (default 1) and `pageSize` (default 20, max 100) and return `meta: { page, pageSize, total, totalPages }`.

### Roles

| Role | Can call |
| --- | --- |
| public | `/health`, `/faculties`, `/auth/register`, `/auth/verify-phone`, `/auth/resend-otp`, `/auth/login`, `/auth/forgot-password`, `/auth/reset-password` |
| `student`, `club_manager` ("voters") | `/users/*`, `/clubs/*`, `/events/*`, `/competitions/*`, `/results/*`, `/auth/*` (signed in) |
| `club_manager` | additionally `/manager/*` (only for clubs assigned to them, and only with the matching permission) |
| `admin` | `/admin/*`. Admins administer; they do not vote or subscribe to clubs (`role_cannot_vote`, `admin_cannot_subscribe`). |

Role checks happen on the server for every request; hiding a button in the web app is never the protection.

### Rate limits

Fixed windows, per IP unless stated (defaults; configurable through `RATE_LIMIT_*`): global 600 / 15 min; login 10 / 15 min per IP and 6 / 15 min per IP+identifier (failed attempts only); register 10 / h; OTP requests 12 / h per user or IP; OTP verification 40 / 15 min; password endpoints 10 / 15 min; votes 30 / 15 min; admin 900 / 15 min per user. Exceeded limits return `429` with `Retry-After`.

---

## Health and reference data

| Method and path | Description |
| --- | --- |
| `GET /health` | `{ "status": "ok" }` when the API and database respond. |
| `GET /faculties` | Active faculties for the registration form: `[{ id, nameEn, nameAr, ... }]`. |

## Authentication

| Method and path | Body | Result |
| --- | --- | --- |
| `POST /auth/register` | `{ username, email, phone, studentId, facultyId, password }` | Stores a **pending** registration (nothing is created yet), sends an SMS code. `201` -> `{ challengeId, maskedPhone, expiresAt, resendAvailableAt }`. |
| `POST /auth/verify-phone` | `{ challengeId, code }` | Verifies the code and **creates the account**. |
| `POST /auth/resend-otp` | `{ challengeId }` | New code for the same challenge (respects the 60 s cooldown and hourly cap). |
| `POST /auth/login` | `{ identifier, password }` (identifier = username, email or student ID) | `{ user, csrfToken }` and the session cookie. |
| `POST /auth/logout` | - | Revokes the session, clears the cookie. |
| `GET /auth/me` | - | `{ user, csrfToken }`. `401` when not signed in. |
| `POST /auth/forgot-password` | `{ identifier }` | Always answers the same way whether or not the account exists (no account enumeration). If it exists, an SMS code is sent to its verified phone. Returns `{ challengeId, ttlSeconds }`. |
| `POST /auth/reset-password` | `{ challengeId, code, newPassword, confirmPassword }` | Sets the new password and revokes all sessions. |
| `POST /auth/change-password` | `{ currentPassword, newPassword, confirmPassword }` | Signed in. Checks the current password and sends an SMS code. Returns a challenge. |
| `POST /auth/change-password/verify` | `{ challengeId, code }` | Applies the change; other sessions are revoked. |

Rules: username 3-30 chars (`A-Za-z0-9._-`, starting with a letter or digit); password 8-72 bytes with upper-case, lower-case and a digit; phone = Egyptian mobile (`01[0125]xxxxxxxx`, also `+20...`/`0020...`; Arabic-Indic digits accepted) unless `ALLOW_INTERNATIONAL_PHONES=true`; student ID must match `STUDENT_ID_REGEX` (default 6-10 digits). Codes are `OTP_LENGTH` digits (default 6), valid `OTP_TTL_SECONDS` (300), at most `OTP_MAX_ATTEMPTS` (5) tries.

Example `user` object (as returned by `/auth/login` and `/auth/me`):

```json
{ "id": 2, "username": "student_one", "email": "student.one@example.com",
  "phoneMasked": "+20********07", "studentIdMasked": "****101", "role": "student",
  "avatarPath": null, "isActive": true, "phoneVerified": true,
  "createdAt": "2026-10-13T12:00:01.940Z", "lastLoginAt": "2026-10-14T07:16:05.828Z",
  "faculty": { "id": 2, "nameEn": "Faculty of Computer Science", "nameAr": "كلية علوم الحاسب" },
  "subscriptions": [ { "id": 5, "name": "ACBC", "logoPath": null, "isActive": true, "subscribedAt": "..." } ],
  "subscriptionLimit": 2, "managedClubs": [] }
```

Full phone numbers and password hashes are never returned.

## Profile (signed in)

| Method and path | Description |
| --- | --- |
| `GET /users/me` | Current user. |
| `PATCH /users/me` | `{ username?, email?, facultyId? }` (at least one). Student ID and phone cannot be changed here. |
| `POST /users/me/avatar` | `multipart/form-data`, field `file`: JPEG, PNG or WebP up to `UPLOAD_MAX_MB` (2). Returns the updated user. |
| `GET /users/me/clubs` | `{ clubs, count, limit }`. |

## Clubs (signed in)

| Method and path | Description |
| --- | --- |
| `GET /clubs` | Active clubs with `subscribed` flags: `{ clubs, count, limit }`. |
| `GET /clubs/:clubId` | One club. |
| `POST /clubs/:clubId/subscribe` | Subscribe. `409 subscription_limit_reached` after 2 clubs, `already_subscribed`, `club_inactive`. |
| `DELETE /clubs/:clubId/subscribe` | Unsubscribe. `409 unsubscribe_locked` if you have already voted in an open event of that club (allowed again after it closes). |

## Events and voting (voters)

| Method and path | Description |
| --- | --- |
| `GET /events/university?status=all\|active\|upcoming\|completed&search=` | University events visible to the user: `{ events: [...], subscriptionLimit }`. |
| `GET /events/clubs?status=&search=` | Events of the clubs the user is subscribed to. |
| `GET /events/:eventId` | Event with options, `state`, `hasVoted`, `canVote`, and `receiptCode`/`votedAt` once voted. Totals are included only when results are visible (see below). |
| `POST /events/:eventId/voting-verification` | Body `{}`. Re-checks eligibility and sends the SMS code. Returns `{ challengeId, maskedPhone, expiresAt, resendAvailableAt }`. **The chosen option is not sent here.** |
| `POST /events/:eventId/votes` | `{ optionId, challengeId, code }` -> `{ receiptCode, eventId, castVia }`. |

`state` is computed from the **database clock** on every request: `draft`, `scheduled`, `open`, `closed`, `results_published`, `cancelled`. An event whose end time has passed rejects votes immediately (`event_closed`) even if the background job has not run yet.

Voting transaction (server side): lock the voter row, re-check window, eligibility and duplicates, consume the OTP, write a **receipt** (who voted) and a **ballot** (what was chosen) in the same transaction. Unique keys make a double vote impossible even under concurrent requests (`already_voted`).

Eligibility: signed in as `student`/`club_manager`; verified phone; active account; for club events an active subscription to that club; for faculty-restricted events the matching faculty. Otherwise `403 voter_not_eligible`, `club_subscription_required` or `role_cannot_vote`.

## Club competitions (voters)

| Method and path | Description |
| --- | --- |
| `GET /competitions` | Published competitions: `clubs`, `state`, `hasVoted`, `canVote`, `resultsVisible`. |
| `GET /competitions/:competitionId` | One competition. |
| `POST /competitions/:competitionId/voting-verification` | Same as for events. |
| `POST /competitions/:competitionId/votes` | `{ clubId, challengeId, code }`. |

## Results (voters)

| Method and path | Description |
| --- | --- |
| `GET /results/university`, `GET /results/clubs`, `GET /results/competitions` | Closed elections whose results are **published**. Each has `totalVotes`, `eligibleVoters`, `participationRate`, `options[]` (`votes`, `percentage`, `rank`, `isWinner`), `winners[]`, `isTie`. |
| `GET /results/:eventId` | One result; `404 results_not_available` until published. |

Tie policy: every option with the highest non-zero count is a winner (`isTie: true`); with zero votes nobody wins. The software never picks a winner by itself. Ranks use standard competition ranking (1, 1, 3).

Visibility: running totals are hidden from students while voting is open (competitions can opt in with `liveResults`). Admins always see current totals. Final results appear when the results policy is `auto_on_close` or after an admin publishes them (they can also be withheld again).

## Club manager (`club_manager` only)

A manager can act only on clubs assigned to them (`forbidden_scope` otherwise); creating or changing events additionally needs the *can create events* permission (`manager_event_permission_required`).

| Method and path | Description |
| --- | --- |
| `GET /manager/clubs` | Assigned clubs with permissions and counters. |
| `GET /manager/clubs/:clubId/stats` | Subscribers and eligible voters. |
| `GET /manager/clubs/:clubId/events` | Events of the club with votes cast. |
| `POST /manager/events` | Create (body below; `clubId` required, `eventType: "club"`). |
| `GET/PATCH /manager/events/:eventId` | Read / edit. |
| `POST /manager/events/:eventId/publish\|cancel\|close` | Lifecycle. |
| `GET /manager/events/:eventId/eligible-voters?search=` | Eligible subscribers who have not voted yet (usernames and masked IDs only). |
| `POST /manager/events/:eventId/delegated-votes` | `{ voterUserId, optionId }`. Needs: system switch on, event flag on, manager's *can delegate* permission, voter eligible and subscribed. A manager cannot use it for themselves (`delegated_self_vote`). |
| `POST /manager/uploads/options` | Image upload for option/cover images (managers may use the `options` kind only; the returned `path` goes into the event body). |

Managers see vote totals for their events only after they close, like students.

## Admin (`admin` only)

### Overview and settings

| Method and path | Description |
| --- | --- |
| `GET /admin/dashboard` | `{ totals, participation[], usersByFaculty[], clubSubscribers[], recentActivity[] }`. |
| `GET /admin/settings` | `{ delegatedVotingEnabled }` (default `false`). |
| `PATCH /admin/settings` | `{ delegatedVotingEnabled: boolean }`. Audited. |

### Users

| Method and path | Description |
| --- | --- |
| `GET /admin/users?page&pageSize&search&facultyId&role&status` | Paginated list (`status`: `active`/`inactive`). |
| `POST /admin/users` | `{ username, email, phone, studentId?, facultyId?, password, role: "student"\|"admin" }`. |
| `GET /admin/users/:userId` | One user. |
| `PATCH /admin/users/:userId` | `{ isActive?, role? ("admin"\|"student"), facultyId?, username?, email? }`. Cannot change your own role/status (`cannot_modify_self`); the last admin cannot be demoted or deactivated (`last_admin`). Club-manager status is granted only by assigning a club (`manager_role_via_assignment`). |
| `DELETE /admin/users/:userId` | Soft removal: personal data is scrubbed, rows needed for vote integrity are kept. |

### Faculties and clubs

| Method and path | Body |
| --- | --- |
| `GET /admin/faculties`, `POST /admin/faculties` | `{ nameEn, nameAr?, isActive?, sortOrder? }` |
| `PATCH /admin/faculties/:id`, `DELETE /admin/faculties/:id` | partial update; delete only when unused (`faculty_in_use`) |
| `GET /admin/clubs`, `POST /admin/clubs` | `{ name, description?, logoPath?, isActive? }` |
| `PATCH /admin/clubs/:clubId` | partial update (deactivate instead of delete) |
| `PUT /admin/clubs/:clubId/managers/:userId` | `{ canCreateEvents?, canDelegateVote? }` - assigns or updates a manager (promotes the user to `club_manager`) |
| `DELETE /admin/clubs/:clubId/managers/:userId` | revokes (returns the user to `student` when no clubs remain) |

### Events and competitions

Event body (create; `PATCH` accepts any subset plus `confirm`):

```json
{ "eventType": "university" | "club", "clubId": 5, "category": "Student Council",
  "title": "...", "description": "...", "question": "...", "coverImagePath": "/uploads/events/....png",
  "startTime": "2026-10-20T08:00:00.000Z", "endTime": "2026-10-22T20:00:00.000Z",
  "resultsPolicy": "manual" | "auto_on_close", "eligibleFacultyId": null,
  "allowDelegatedVoting": false,
  "options": [ { "title": "Option A", "description": "...", "imagePath": null }, { "title": "Option B" } ],
  "publish": false }
```

Rules: 2-4 options; `endTime` after `startTime`; club events need `clubId`; university events must not have one and cannot allow delegated voting. After the first vote, the type, club, question, options, eligibility, delegated flag and start time are locked (`event_has_votes`/`event_not_editable`). Editing a **published** event requires `confirm: true` (`confirmation_required`).

| Method and path | Description |
| --- | --- |
| `GET /admin/events?type=university\|club&status=draft\|published\|cancelled\|closed\|results_published&clubId&search` | All events (the `state` field is computed from the DB clock). |
| `POST /admin/events` | Create (draft, or published with `publish: true`). |
| `GET/PATCH/DELETE /admin/events/:eventId` | Read, edit, delete (drafts only). |
| `POST /admin/events/:eventId/publish\|cancel\|close` | Lifecycle (`invalid_transition` otherwise). Closing writes the final tally once. |
| `POST /admin/events/:eventId/publish-results\|withhold-results` | Control result visibility. |

Competitions are analogous under `/admin/competitions` (body: `{ title, description?, coverImagePath?, startTime, endTime, resultsPolicy?, liveResults?, clubs: [{ clubId, imagePath? }] (2-4 distinct active clubs), publish? }`, same lifecycle and publish/withhold-results endpoints).

### Audit log and uploads

| Method and path | Description |
| --- | --- |
| `GET /admin/audit-logs?page&pageSize&action&entityType` | Newest first: `{ id, actorUserId, actorUsername, actorRole, action, entityType, entityId, details, createdAt, entryHash }`. |
| `GET /admin/audit-logs/verify` | Recomputes the HMAC chain: `{ valid, checked }` or `{ valid: false, brokenAtId }`. |
| `POST /admin/uploads/:kind` | Images; `:kind` is one of `options`, `clubs`, `events`, `competitions` (profile pictures use `/users/me/avatar`). Returns `{ path }`. |

Audit entries never contain passwords, codes, session data or the option chosen in a ballot. Delegated votes are logged as `vote.delegated` with the acting manager, the represented user and the receipt code only.

## Uploaded files

Images are served from `GET /uploads/<kind>/<random>.(jpg|png|webp)` with `X-Content-Type-Options: nosniff` and a `sandbox` CSP. File names are generated by the server; the real file type is detected from its bytes (SVG and everything else is rejected).

## Error codes

`400` `validation_error`, `invalid_json`, `invalid_option`, `invalid_image`, `invalid_upload`, `file_required`, `confirmation_required`, `invalid_transition`, `bad_request` ·
`401` `unauthorized`, `invalid_credentials`, `account_disabled`, `user_inactive` ·
`403` `forbidden`, `forbidden_role`, `forbidden_scope`, `csrf_invalid`, `origin_not_allowed`, `role_cannot_vote`, `voter_not_eligible`, `club_subscription_required`, `not_eligible`, `delegated_voting_disabled`, `delegated_voting_not_authorized`, `delegated_self_vote`, `manager_event_permission_required`, `cannot_modify_self`, `cannot_assign_admin` ·
`404` `not_found`, `route_not_found`, `event_not_found`, `competition_not_found`, `club_not_found`, `faculty_not_found`, `user_not_found`, `manager_not_found`, `results_not_available` ·
`409` `already_voted`, `already_subscribed`, `subscription_limit_reached`, `not_subscribed`, `unsubscribe_locked`, `event_closed`, `event_not_open`, `event_not_started`, `event_not_closed`, `event_has_votes`, `event_not_editable`, `event_not_deletable`, `user_conflict`, `profile_conflict`, `club_conflict`, `faculty_conflict`, `faculty_in_use`, `last_admin`, `conflict`, `manager_role_via_assignment`, `registration_unavailable` ·
`400` also `otp_invalid`, `otp_expired`, `password_unchanged` · `410` `registration_expired` ·
`413` `file_too_large`, `payload_too_large` ·
`429` `rate_limited`, `login_rate_limited`, `otp_rate_limited`, `otp_cooldown`, `otp_attempts_exceeded` ·
`502` `sms_delivery_failed` ·
`500` `internal_error`.

(The HTTP status for each code is set where it is raised; clients should rely on `error.code`, not on the exact status class.)
