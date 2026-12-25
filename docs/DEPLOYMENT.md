# Deployment guide

> **Status:** the application was built and tested in a Linux development environment (MariaDB, mock SMS, Chromium). **No production deployment, real SMS delivery, HTTPS cookie setup or GitHub Pages publish was performed during the build.** This guide describes the intended setup; test each step in a staging environment before an election.

## 1. Choose an architecture

| Option | Layout | Cookies | Recommended? |
| --- | --- | --- | --- |
| **A. One domain** | Nginx (or similar) serves `frontend/dist` and proxies `/api/` and `/uploads/` to the Node API. | Same origin: `SameSite=Lax` works with no extra settings. | **Yes** - simplest and most robust. |
| **B. Two subdomains of one site** | `vote.example.edu` (static files) + `api.example.edu` (API). | Cross-origin but **same-site**: `SameSite=Lax` still works. Needs CORS. | Yes, when the frontend must be on static hosting. |
| **C. Different sites** | e.g. `https://<user>.github.io/...` + an API on another domain. | **Cross-site**: needs `SameSite=None; Secure` and is increasingly blocked by browsers' third-party-cookie rules (Safari and Firefox block by default). Sign-in can fail for some users. | Only for demos. |

## 2. Production checklist

1. **Server:** Node.js 18.18+ (20 LTS), MySQL 8 / MariaDB 10.4+, HTTPS certificate (Let's Encrypt or the university's).
2. **Database:** create a dedicated user with rights only on the `miu_voting` database; do not expose port 3306 to the internet. Run `npm run db:setup` (or import `schema.sql` + `seed.sql`).
3. **Install:** `npm ci --omit=dev` inside `backend/`. Build the frontend on any machine: `npm ci && npm run build` inside `frontend/` (output in `frontend/dist`).
4. **Configure `backend/.env`** (see `.env.example` for every option):

   ```ini
   NODE_ENV=production
   PORT=4000
   TRUST_PROXY=1                          # number of reverse proxies in front of the API
   DB_HOST=127.0.0.1
   DB_USER=miu_app
   DB_PASSWORD=<strong password>
   JWT_SECRET=<48+ random bytes, hex>     # REQUIRED in production, 32+ characters
   OTP_SECRET=<different random value>    # REQUIRED
   AUDIT_SECRET=<different random value>  # REQUIRED - never change it later
   CORS_ORIGINS=https://vote.example.edu  # exact frontend origin(s), no trailing slash
   SMS_PROVIDER=twilio                    # "mock" is refused in production
   TWILIO_ACCOUNT_SID=...
   TWILIO_AUTH_TOKEN=...
   TWILIO_MESSAGING_SERVICE_SID=...       # or TWILIO_FROM_NUMBER=+1...
   UPLOAD_DIR=/var/lib/miu-voting/uploads # persistent disk
   ```

   Generate each secret with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`. In production the server **refuses to start** if a secret is missing or shorter than 32 characters, if `SMS_PROVIDER=mock`, or if the Twilio values are incomplete.
5. **Create the first administrator** on the server: `npm run admin:create` (password typed at the prompt; no default account exists).
6. **Run the API** under a process manager (`systemd`, `pm2`, Docker, ...): `node src/server.js` from `backend/` (or `npm start`). Check `GET /api/v1/health`.
7. **Serve the frontend** (`frontend/dist`) over HTTPS and make sure unknown paths fall back to `index.html` (browser routing) - or build with `VITE_ROUTER=hash`.
8. **Backups:** schedule `mysqldump` of the database **and** a copy of the uploads directory; test a restore.
9. **Rate limits** stay on (`RATE_LIMITS_ENABLED=true`). Behind a proxy `TRUST_PROXY` must be correct, otherwise every user appears to come from the proxy's IP and limits apply to everyone together.
10. Review [DATABASE_DESIGN.md - privacy model and its limits](DATABASE_DESIGN.md#privacy-model-and-its-limits) and restrict who can access the server and database.

### Example Nginx (architecture A)

```nginx
server {
  listen 443 ssl http2;
  server_name vote.example.edu;
  # ssl_certificate ... ; ssl_certificate_key ... ;

  root /var/www/miu-voting;            # contents of frontend/dist
  index index.html;

  location /api/     { proxy_pass http://127.0.0.1:4000; proxy_set_header Host $host;
                       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
                       proxy_set_header X-Forwarded-Proto $scheme; }
  location /uploads/ { proxy_pass http://127.0.0.1:4000; }
  location /         { try_files $uri /index.html; }
  add_header X-Content-Type-Options nosniff always;
}
```

With this layout set `VITE_API_URL=/api/v1` in `frontend/.env.production` (a relative URL is supported), keep `CORS_ORIGINS=https://vote.example.edu` and `TRUST_PROXY=1`.

### Environment variables you must decide on

| Variable | Meaning |
| --- | --- |
| `CORS_ORIGINS` | Comma-separated frontend origins allowed to call the API with cookies. |
| `COOKIE_SAMESITE` / `COOKIE_SECURE` / `COOKIE_DOMAIN` | Default `lax`, `Secure` automatic in production. `none` requires `Secure` (HTTPS) and is only for architecture C. |
| `SESSION_TTL_HOURS` | Session lifetime (default 12). There is no "remember me". |
| `STUDENT_ID_REGEX` (+ `VITE_STUDENT_ID_PATTERN` for the hint) | MIU student-ID format. Default: 6-10 digits. **Set the real MIU pattern.** |
| `ALLOW_INTERNATIONAL_PHONES` | `false` = Egyptian mobiles only. |
| `OTP_*` | Code length, lifetime (300 s), attempts (5), resend cooldown (60 s), hourly cap per phone. |
| `APP_TIMEZONE` / `VITE_APP_TIMEZONE` | Display time zone (default `Africa/Cairo`). Storage is always UTC. |
| `SCHEDULER_ENABLED`, `SCHEDULER_CRON` | The job that closes finished elections. With several API instances it is safe to leave it enabled on all of them (it locks rows), or enable it on one. |

## 3. SMS (Twilio)

The application sends one-time codes through an SMS provider adapter. `mock` prints to the server console (development only). `twilio` calls Twilio's REST API directly (no SDK).

1. Create a Twilio account and either buy/verify a sender number or create a **Messaging Service**.
2. Put `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_MESSAGING_SERVICE_SID` *or* `TWILIO_FROM_NUMBER` into the server environment only (never into the frontend or git).
3. Set `SMS_PROVIDER=twilio` and restart.
4. A delivery failure is reported to the user as `sms_delivery_failed` (HTTP 502); the provider's details are only written to the server log.

Things to check **before** launch (not verified here, because no Twilio account was available): that your sender can deliver to Egyptian carriers (regional rules for sender IDs and message templates apply and can take time to approve); that a Twilio *trial* account only sends to verified numbers; delivery speed and cost for the expected number of voters; the message text (edit `otpMessage` in `backend/src/services/sms/index.js` and `SMS_BRAND_NAME`).

An SMS gateway outage blocks registration and voting by design (a vote requires a code). Plan for it (for example a second provider adapter or an in-person fallback).

## 4. Delegated voting in production

It is **off** until an administrator turns on *System settings -> Delegated voting*. Additionally each election must opt in, and each club manager needs the permission. Use it only with the student's explicit consent: the manager chooses the option, so that choice is known to the manager (see the privacy notes). Every use appears in the audit log.

## 5. GitHub Pages (static frontend only)

GitHub Pages hosts static files only: **it cannot run the Node API or the database.** You must host the backend elsewhere (any server or PaaS that can run Node and reach a MySQL/MariaDB database) and point the frontend at it.

Preparation (already in the repo):

- `frontend/.env.ghpages` with the placeholders `VITE_API_URL`, `VITE_BASE_PATH`, `VITE_ROUTER=hash`.
- `npm run build:ghpages` in `frontend/` builds with `--mode ghpages`.
- Hash routing (`#/dashboard`) means refreshing a page never needs a server-side fallback. `public/404.html` exists for the alternative of browser routing under a repository sub-path.

Steps:

1. Edit `frontend/.env.ghpages`:
   ```ini
   VITE_API_URL=https://api.example.edu/api/v1
   VITE_BASE_PATH=/your-repository-name/
   VITE_ROUTER=hash
   ```
2. `cd frontend && npm ci && npm run build:ghpages` -> `frontend/dist`.
3. Publish `dist` (for example with `peaceiris/actions-gh-pages`, or the official Pages actions, or by pushing the folder to a `gh-pages` branch) and enable Pages for that branch/source.
4. On the API set `CORS_ORIGINS=https://<user>.github.io` (the origin only, no path) and use HTTPS everywhere.
5. **Cookies:** a `github.io` page calling an API on another domain is architecture C. Either use a custom domain for Pages and put the API on a subdomain of the same domain (architecture B - recommended), or set `COOKIE_SAMESITE=none` and `COOKIE_SECURE=true` and accept that browsers that block third-party cookies will not keep users signed in.

A minimal workflow sketch (**untested** - adjust to your repository):

```yaml
# .github/workflows/pages.yml
name: Deploy frontend to GitHub Pages
on: { push: { branches: [main] } }
permissions: { contents: read, pages: write, id-token: write }
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20, cache: npm, cache-dependency-path: frontend/package-lock.json }
      - run: npm ci
        working-directory: frontend
      - run: npm run build:ghpages
        working-directory: frontend
      - uses: actions/upload-pages-artifact@v3
        with: { path: frontend/dist }
  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment: { name: github-pages, url: '${{ steps.deployment.outputs.page_url }}' }
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
```

Never put secrets in the frontend build: everything in `frontend/dist` is public.

## 6. Logo and images

Set `VITE_LOGO_URL` (for example `logos/miu-logo.png`, file placed in `frontend/public/logos/`) before building. Club logos, option images and profile pictures are uploaded through the app and stored in `UPLOAD_DIR`, which must be on persistent storage and included in backups.

## 7. Operating notes

- **Logs:** JSON lines to stdout (`LOG_LEVEL`); secrets, codes and passwords are not logged. Collect them with your process manager.
- **Updates:** there is no migration framework yet. `schema.sql` creates missing tables only; a future schema change needs a hand-written migration - take a backup first.
- **Time:** keep the server clock correct (NTP). The database clock decides when voting opens and closes.
- **Before an election:** create a staging copy, run the full flow (register, verify by real SMS, vote, close, publish) with a few test accounts, check the audit log integrity, then clear the test data and start fresh.
