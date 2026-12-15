# Deploy it — free, 24/7, with HTTPS

This walks through the setup I recommend: **one Oracle Cloud "Always Free" VM**
running Docker. It stays on permanently, costs nothing, and is not a free tier
that expires or sleeps after 15 minutes of inactivity (which is what breaks
Render, Railway and Koyeb free web services — a sleeping container loses the
WhatsApp socket).

Total time: about 30 minutes. No card charges: Oracle's Always Free resources
are free indefinitely, though they do ask for a card at signup for identity
verification.

---

## 0. What you need

* An Oracle Cloud account (free).
* A GitHub account that can read this repository.
* A Gmail account (or any SMTP provider) for the login codes.
* Your phone with WhatsApp on it.

---

## 1. Create the free VM

1. Sign in to <https://cloud.oracle.com> → **Compute → Instances → Create instance**.
2. **Name:** `whatsapp-outsourcer`.
3. **Image:** *Canonical Ubuntu* **22.04** (or 24.04).
4. **Shape:** click *Change shape* → **Ampere → VM.Standard.A1.Flex** with
   **1 OCPU / 6 GB** if it is available (it is Always Free eligible and much
   better), otherwise **AMD → VM.Standard.E2.1.Micro** (1 GB, Always Free).
   If Ampere shows "out of capacity", just use the AMD micro.
5. **Networking:** keep the default VCN, and make sure **Assign a public IPv4
   address** is set to *Yes*.
6. **SSH keys:** choose *Generate a key pair for me* and **download the private
   key** (or paste your own public key). You cannot download it later.
7. Click **Create**. Wait until the instance state is **Running**, then copy its
   **Public IP address**.

---

## 2. Open ports 80 and 443

Two separate firewalls block you by default on Oracle. Do both.

**a) Cloud side** — *Networking → Virtual Cloud Networks → your VCN → Security
Lists → Default Security List → Add Ingress Rules*, twice:

| Stateless | Source | IP Protocol | Destination Port |
|---|---|---|---|
| No | `0.0.0.0/0` | TCP | `80` |
| No | `0.0.0.0/0` | TCP | `443` |

**b) Inside the VM** (Oracle's Ubuntu images ship iptables rules that drop these
ports even after the cloud rule is open). SSH in first:

```bash
chmod 600 ~/Downloads/ssh-key-*.key
ssh -i ~/Downloads/ssh-key-*.key ubuntu@<PUBLIC_IP>
```

Then:

```bash
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo netfilter-persistent save
```

---

## 3. Add swap and install Docker

The 1 GB AMD micro needs swap for the Docker build:

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

Install Docker:

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
newgrp docker
docker --version && docker compose version
```

---

## 4. Get a free domain

Caddy needs a hostname to issue a free Let's Encrypt certificate.

**DuckDNS (free, no card):**

1. Go to <https://www.duckdns.org>, sign in.
2. Create a subdomain, e.g. `myteam` → you get `myteam.duckdns.org`.
3. Set its **current IP** to your VM's public IP, and save.

(If you already own a domain on Cloudflare, point an `A` record at the IP and
use that instead — set it to *DNS only*, grey cloud, so Caddy can do its own
TLS.)

---

## 5. Clone the repository on the VM

The repo is private. Authenticate once with the GitHub CLI:

```bash
sudo apt-get update && sudo apt-get install -y gh
gh auth login
# GitHub.com → HTTPS → Yes (authenticate Git) → Login with a web browser
# open the shown URL on your laptop, enter the 8-character code, authorise

gh repo clone bytewavecurated/WhatsApp-Outsourcer
cd WhatsApp-Outsourcer
```

> Prefer plain `git clone`? Make the repository public in
> *GitHub → Settings → General → Danger zone → Change visibility*, then
> `git clone https://github.com/bytewavecurated/WhatsApp-Outsourcer.git`.
> The code contains no secrets — they live only in `.env`.

---

## 6. Configure `.env`

```bash
cp .env.example .env
nano .env
```

Fill in at least these:

```ini
NODE_ENV=production
APP_URL=https://myteam.duckdns.org
TRUST_PROXY=true

DOMAIN=myteam.duckdns.org
ACME_EMAIL=you@gmail.com

OWNER_EMAIL=you@yourcompany.com
OWNER_PASSWORD=a-long-passphrase-you-will-remember

SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=you@gmail.com
SMTP_PASS=abcd efgh ijkl mnop
MAIL_FROM=WhatsApp Outsourcer <you@gmail.com>
```

Save with `Ctrl+O`, `Enter`, `Ctrl+X`.

**Gmail app password** (a normal Gmail password will not work):

1. Google Account → **Security** → turn on **2-Step Verification**.
2. Then **Security → App passwords** → app: *Mail*, device: *Other* → generate.
3. Paste the 16 characters (spaces are fine) into `SMTP_PASS`.

Any SMTP provider works — Brevo, Mailjet, Zoho and Resend all have free tiers.

> **Note on the owner password:** it is hashed with scrypt the first time the
> server boots. Changing `OWNER_PASSWORD` in `.env` afterwards does **not**
> change the existing account — use *Sign in → change password* (the app forces
> a change when the password is temporary) or delete `data/app.db` and start
> over.

---

## 7. Start it

```bash
docker compose up -d --build
```

First build takes 3–6 minutes on the micro instance. Then:

```bash
docker compose ps
docker compose logs -f caddy     # wait for "certificate obtained successfully"
```

Open `https://myteam.duckdns.org` — you should see the login page over HTTPS.

---

## 8. First login and linking WhatsApp

1. Sign in with `OWNER_EMAIL` and `OWNER_PASSWORD`. The 6-digit code arrives by
   email (if mail is misconfigured, it also appears in `docker compose logs app`).
2. Open the **WhatsApp** tab → **Link WhatsApp**. A QR code appears.
3. On the owner's phone: **WhatsApp → Settings → Linked devices → Link a device**
   → scan the code.
4. The badge turns **connected**, and chats start filling the **Chats** tab.
5. **Team** tab → add a teammate's email → copy the temporary password shown →
   send it to them over a safe channel.
6. In **Chats**, open a chat and use **Assigned to** in the header to give it to
   that teammate.

Done. Teammates can now sign in from anywhere, see only their assigned chats,
and reply as the owner's number.

---

## Day-2 operations

**Update to a newer version**

```bash
cd ~/WhatsApp-Outsourcer
git pull
docker compose up -d --build
```

**Back up** (database + WhatsApp session files, i.e. everything):

```bash
docker compose stop app
docker run --rm -v whatsapp-outsourcer_wao-data:/data -v $PWD:/backup alpine \
  tar czf /backup/wao-backup-$(date +%F).tar.gz -C /data .
docker compose start app
```

Confirm the volume name with `docker volume ls` (it is `<folder>_wao-data`).

**Restore**

```bash
docker compose stop app
docker run --rm -v whatsapp-outsourcer_wao-data:/data -v $PWD:/backup alpine \
  sh -c "rm -rf /data/* && tar xzf /backup/wao-backup-YYYY-MM-DD.tar.gz -C /data"
docker compose start app
```

**Re-pair WhatsApp** (if the phone was reset or the device was unlinked)

WhatsApp tab → **Unlink this WhatsApp** → **Link WhatsApp** → scan again.

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Page does not load, `curl -I http://IP` hangs | Ports 80/443 not open — redo step 2, both halves. |
| Caddy logs `no such host` / `could not get certificate` | DNS not pointing at the VM yet, or the Cloudflare record is proxied (orange). Wait for DNS, set it to DNS-only. |
| Login says "Could not send the email code" | Wrong SMTP credentials. Gmail needs an app password, port 587, `SMTP_SECURE=false`. |
| QR appears then expires | Normal — a QR is valid ~20 s. Click **Link WhatsApp** again. |
| Status stuck on `reconnecting` | The VM lost network, or WhatsApp rejected the session. Unlink and pair again. |
| `SQLITE_BUSY` or crash loop on the micro VM | Out of memory — confirm the 2 GB swap from step 3. |
| Messages send but the recipient sees nothing | The number is likely restricted by WhatsApp (see the warning in the README). |

---

## Alternatives, and why I did not pick them

| Option | Verdict |
|---|---|
| **Render / Railway / Koyeb free web service** | The container sleeps after inactivity and the disk is wiped on redeploy — the WhatsApp session dies every time. Not usable for this. |
| **Vercel / Netlify / Cloudflare Workers** | Serverless: no long-lived socket, no SQLite file. Cannot host this. |
| **Fly.io** | No longer has a real free allowance. |
| **Oracle Always Free VM** | Always on, free indefinitely, full control. **Recommended.** |
| **Old laptop / Raspberry Pi at home + Cloudflare Tunnel** | Also free forever and works well. Install Docker, run `cloudflared tunnel --url http://localhost:3000` for a public HTTPS URL, and keep the machine powered. |
