# WhatsApp Outsourcer

A self-hosted team inbox for **one** WhatsApp account.

The owner links their own WhatsApp once (by scanning a QR code, exactly like
WhatsApp Web). Chats then appear in the dashboard. The owner adds teammates and
assigns individual contacts or groups to them. A teammate can read and reply to
only the chats assigned to them, and **every reply leaves from the owner's
number** — the recipient sees the owner, not the teammate. Every outbound
message is recorded against the teammate who sent it.

It is built to run for free, 24/7, on a single small VM.

---

## What it does

| | |
|---|---|
| **Owner login** | Email + password + 6-digit code sent to that email (2FA). |
| **Bootstrap** | The first owner account is created from `OWNER_EMAIL` / `OWNER_PASSWORD` on first boot. |
| **Team** | Owner adds teammates by email, with a password they set or one the server generates. Teammates must change it on first login, and every login also needs an emailed code. |
| **WhatsApp link** | Owner scans a QR from *WhatsApp → Linked devices*. The session is stored on the server and reconnects automatically after restarts. |
| **Assignment** | Owner assigns any chat (contact or group) to one teammate, or unassigns it. |
| **Replies** | Teammates send from the owner's number, inside assigned chats only. The server enforces this — not the UI. |
| **Audit** | Logins, assignments, member changes and every sent message are logged. |
| **Live** | Server-Sent Events push new messages and QR updates without polling. |

## Architecture

```
Browser ──HTTPS──► Caddy (TLS) ──► Node/Express ──► SQLite (data/app.db)
                                        │
                                        └──► Baileys socket ──► WhatsApp Web protocol
                                              (linked device of the owner's phone)
```

* **Express 4** — HTTP + SSE.
* **better-sqlite3** — one file, no database server to run or pay for.
* **Baileys** — the WhatsApp Web multi-device protocol, so messages genuinely
  come from the owner's own number.
* **Vanilla JS frontend** — no build step, no framework, nothing to keep
  upgrading. Strict CSP, no inline scripts, no third-party CDNs.

## Repository layout

```
src/
  server.js            express app, security headers, route mounting
  config.js            env parsing, paths
  db.js                schema + small query helpers
  auth.js              scrypt passwords, sessions, OTPs
  middleware.js        session attach, auth guards, CSRF, rate limits
  mailer.js            SMTP (OTP + invites)
  whatsapp.js          Baileys manager: QR, send, receive, reconnect
  bootstrap.js         first-run owner, session resume on boot
  routes/
    public.routes.js   POST /api/auth/login, /api/auth/verify
    account.routes.js  /api/me, /api/logout, /api/password
    team.routes.js     /api/team*  (owner only)
    chat.routes.js     /api/chats, /api/messages, /api/assign
    wa.routes.js       /api/wa/*, /api/events (SSE)
public/
  index.html login.js      login + OTP screens
  app.html  app.js         dashboard
  styles.css               dark theme
Dockerfile, docker-compose.yml, Caddyfile
DEPLOY.md  SECURITY.md
```

## Run locally

```bash
cp .env.example .env      # set OWNER_EMAIL, OWNER_PASSWORD, leave SMTP empty for now
npm install
npm run dev               # http://localhost:3000
```

With no SMTP configured, the OTP is printed in the console *and* returned to the
login page as `devCode` — development only, never in `NODE_ENV=production`.

## Environment variables

| Variable | Purpose |
|---|---|
| `NODE_ENV` | `production` in real deployments (enables secure cookies, HSTS). |
| `PORT` | Listen port, default `3000`. |
| `APP_URL` | Public URL, e.g. `https://chat.example.com`. |
| `TRUST_PROXY` | `true` when behind Caddy / Cloudflare Tunnel. |
| `DATA_DIR` | Where SQLite + WhatsApp credentials live. Default `./data`. |
| `SESSION_HOURS` | Session lifetime, default 12. |
| `OTP_TTL_MINUTES` | Code lifetime, default 10. |
| `OWNER_EMAIL`, `OWNER_PASSWORD` | First-run owner account (min 10 chars). |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | OTP + invite email. |
| `DOMAIN`, `ACME_EMAIL` | Used by the bundled Caddy service. |

## Deploy

See **[DEPLOY.md](DEPLOY.md)** — a complete walkthrough for Oracle Cloud's
Always Free VM (genuinely free, always on), with Docker, automatic HTTPS and a
free domain.

## Tests

```bash
npm test
```

`test/smoke.mjs` boots the real server on a throwaway database and checks 30
behaviours: OTP flow, wrong-code rejection, CSRF enforcement, owner-only routes,
member isolation (cannot read or send in an unassigned chat), password-change
gating, session death after logout, and the security headers. It is also the
regression test for the authorisation rules described in SECURITY.md.

## Read this before you use it

* **This is not the official WhatsApp Business API.** It drives WhatsApp Web, the
  same protocol as the browser client. WhatsApp's Terms of Service prohibit
  unofficial clients, and a number used this way **can be banned**. Test with a
  spare number before pointing it at a number your business depends on. If you
  need contractual reliability, use the official Cloud API — it changes the
  architecture (messages come from a Business number, not the owner's personal
  number) but it is the supported path.
* **Only the chats you assign are visible to a teammate**, and the server checks
  that on every request. But the WhatsApp session itself belongs to the owner:
  whoever controls the server can read everything the account receives. Run it
  on a machine you control, not a shared one.
* **Message bodies are stored unencrypted in SQLite** so the team inbox can show
  history. Protect the disk (see SECURITY.md).
* **One owner, one WhatsApp number per deployment.** Running two owners needs two
  instances.

## Licence

MIT. Use it, change it, self-host it.
