# Security notes

Written plainly: what is protected, what is not, and where the real risk sits.
No system is "free from all threats", so this file tells you which ones are
handled and which are yours to manage.

## The one thing to understand first

**Nothing on the frontend is a security boundary.** Anyone can open dev tools,
edit the JavaScript, change a URL, or replay an API call. That is true of every
web app, including this one. What actually protects the data is that **the
server checks every request**: who you are (session), what your role is
(owner/member), and whether the specific chat you asked for is assigned to you.
Hiding a button proves nothing; `GET /api/messages?jid=…` on someone else's chat
returns `403` even if you type it by hand. The included test suite asserts
exactly these cases.

## Authentication

* **Passwords** are hashed with **scrypt** (N=16384, r=8, p=1, 64-byte key,
  16-byte random salt per password). Verification is constant-time.
* **Every login needs two factors**: password, then a 6-digit code emailed to
  the account address.
  * The code is stored only as `sha256(challenge + ":" + code)`.
  * It expires after 10 minutes, is single-use, and dies after 5 wrong attempts.
  * Only one live code per account — a new login invalidates the old one.
* **Lockout**: 5 wrong passwords locks the account for 15 minutes.
* **No account enumeration**: a wrong email and a wrong password return the same
  error.
* **Teammates** get a temporary password from the owner. It must be changed on
  first login, and the server blocks every API call except `/me`, `/logout` and
  `/password` until it is. Resetting or changing a password destroys all that
  user's other sessions.
* **Disabled users** are rejected at session lookup, so disabling someone takes
  effect immediately, even on an open tab.

## Sessions

* A 32-byte random token in an **HttpOnly, SameSite=Lax, Secure** cookie. The
  token is never readable by JavaScript, so an XSS bug cannot steal it.
* Only its SHA-256 hash is stored in the database — a database leak does not hand
  over live sessions.
* Sliding 12-hour expiry (configurable), revoked on logout, password change or
  disable.

## Request forgery (CSRF)

Two independent checks on every state-changing request:

1. **Origin/Host** must match the app's own host.
2. **Double-submit token**: an `X-CSRF-Token` header that must equal the token
   stored server-side with that session.

A form on another website cannot satisfy either.

## Cross-site scripting (XSS)

* Strict **Content-Security-Policy**: `default-src 'self'`, no inline scripts,
  no inline styles, no third-party origins, `object-src 'none'`,
  `frame-ancestors 'none'`.
* The frontend builds DOM nodes and assigns `textContent` — message bodies are
  never inserted as HTML, so a WhatsApp message containing `<img onerror=…>`
  renders as text.
* `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and HSTS in
  production.

## Brute force and abuse

In-memory rate limits: 30 login attempts per IP / 10 minutes, 10 per email,
40 OTP verifications, 300 API calls per minute. Plus the per-account lockout
above. (These reset if the process restarts — acceptable for a small team; put
Cloudflare in front if you want durable limits.)

## Authorisation model

| Action | Owner | Member |
|---|---|---|
| Read any chat | yes | only chats assigned to them |
| Send in a chat | yes | only chats assigned to them |
| Assign / unassign chats | yes | no |
| Add, reset, disable, remove teammates | yes | no |
| Link / unlink WhatsApp | yes | no |
| See the QR code / session status | yes | no |
| Read the audit log | yes | no |

Enforcement lives in `src/routes/*.js` (`canAccess`, `isAssigned`,
`requireOwner`), not in `public/app.js`.

## Audit trail

`audit_log` records logins, failed logins, member creation/password
reset/disable/delete, chat assignment, WhatsApp link/unlink, and every sent
message with the sending user's id. The `messages` table keeps `sender_user_id`
for each outbound message, so "who replied to this customer" is answerable.

## What is NOT protected — read this

1. **WhatsApp message history is stored in plaintext** in `data/app.db` (needed
   for the shared inbox). Anyone with the file or the disk can read it.
   Mitigations: full-disk encryption on the VM, restrictive file permissions,
   encrypted backups, and deleting old rows you do not need.
2. **The WhatsApp credentials in `data/wa/` are as powerful as the phone.** They
   are the linked-device keys. Anyone who copies that folder can act as the
   account. Treat the server as you would treat the phone.
3. **The host is trusted.** If someone has root on the VM, they can read
   everything. Use key-only SSH, keep the OS patched, and do not run other
   services on the same box.
4. **Email is the weak link for OTPs.** Use a dedicated mailbox with 2FA and an
   app password. If the mailbox is compromised, so is the login.
5. **No per-message encryption between the server and WhatsApp beyond what the
   protocol provides.** Baileys speaks the same end-to-end encrypted protocol as
   WhatsApp Web; the server sees plaintext because it must, to display and send.
6. **A ban is a real risk, and it is a WhatsApp policy risk, not a bug here.**
   Unofficial clients are against the Terms of Service. No amount of app-level
   hardening changes that. Test on a spare number.

## Hardening checklist for the deployment

```bash
# key-only SSH, no root password login
sudo sed -i 's/^#*PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
sudo sed -i 's/^#*PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config
sudo systemctl restart ssh

# automatic security updates
sudo apt-get install -y unattended-upgrades
sudo dpkg-reconfigure --priority=low unattended-upgrades

# firewall: only 22, 80, 443
sudo iptables -A INPUT -p tcp --dport 22 -j ACCEPT
sudo iptables -A INPUT -p tcp --dport 80 -j ACCEPT
sudo iptables -A INPUT -p tcp --dport 443 -j ACCEPT
sudo iptables -A INPUT -j DROP          # after allowing established/related
sudo netfilter-persistent save
```

Also: `docker compose` binds the app to `127.0.0.1` only, so port 3000 is never
exposed directly; Caddy is the only public listener. The container runs as the
non-root `node` user with `cap_drop: ALL` and `no-new-privileges`.

## Reporting

Found a hole? Open an issue marked **security**, or email the repository owner
privately before publishing details.
