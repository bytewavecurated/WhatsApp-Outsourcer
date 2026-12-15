import crypto from 'node:crypto';
import { Router } from 'express';
import { config } from '../config.js';
import { db, audit, nowMs } from '../db.js';
import {
  createUser,
  findUserByEmail,
  normaliseEmail,
  passwordProblem,
  setPassword,
  destroyAllSessions,
  randomToken,
} from '../auth.js';
import { sendWelcomeEmail } from '../mailer.js';

const router = Router();
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;

// every route in this file is owner-only (mounted paths, not global)
const ownerOnly = (req, res, next) => {
  if (req.session.role !== 'owner') return res.status(403).json({ error: 'owner_only' });
  next();
};
router.use(['/team', '/audit'], ownerOnly);

const tempPassword = () => `${randomToken(8)}${crypto.randomInt(10, 99)}`;

function memberOf(ownerId, id) {
  return db
    .prepare("SELECT * FROM users WHERE id = ? AND role = 'member' AND owner_id = ?")
    .get(Number(id), ownerId);
}

router.get('/team', (req, res) => {
  const ownerId = req.session.user_id;
  const members = db
    .prepare(
      `SELECT u.id, u.email, u.status, u.must_change_password, u.created_at, u.last_login_at,
              (SELECT COUNT(*) FROM assignments a WHERE a.member_id = u.id) AS chat_count
         FROM users u
        WHERE u.role = 'member' AND u.owner_id = ?
        ORDER BY u.created_at`
    )
    .all(ownerId)
    .map((m) => ({
      id: m.id,
      email: m.email,
      status: m.status,
      mustChangePassword: Boolean(m.must_change_password),
      createdAt: m.created_at,
      lastLoginAt: m.last_login_at,
      chatCount: m.chat_count,
    }));
  res.json({ members });
});

/** Owner creates a teammate. Owner may set the password, or let the server make one. */
router.post('/team', async (req, res) => {
  const ownerId = req.session.user_id;
  const email = normaliseEmail(req.body?.email);
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'invalid_email' });
  if (findUserByEmail(email)) return res.status(409).json({ error: 'email_taken' });

  const wanted = String(req.body?.password || '').trim();
  if (wanted) {
    const problem = passwordProblem(wanted);
    if (problem) return res.status(400).json({ error: 'weak_password', message: problem });
  }
  const password = wanted || tempPassword();

  const member = createUser({
    email,
    password,
    role: 'member',
    ownerId,
    mustChangePassword: true,
  });

  sendWelcomeEmail(email, { tempPassword: password, url: config.appUrl }).catch((err) =>
    console.error('[mail] welcome email failed:', err.message)
  );
  audit({ actorId: ownerId, ownerId, action: 'member_created', detail: email, ip: req.ip });

  res.status(201).json({
    member: {
      id: member.id,
      email: member.email,
      status: member.status,
      mustChangePassword: true,
      createdAt: member.created_at,
      lastLoginAt: null,
      chatCount: 0,
    },
    // returned once so the owner can copy it if email is not set up
    tempPassword: password,
  });
});

router.post('/team/:id/password', (req, res) => {
  const ownerId = req.session.user_id;
  const member = memberOf(ownerId, req.params.id);
  if (!member) return res.status(404).json({ error: 'not_found' });

  const wanted = String(req.body?.password || '').trim();
  if (wanted) {
    const problem = passwordProblem(wanted);
    if (problem) return res.status(400).json({ error: 'weak_password', message: problem });
  }
  const password = wanted || tempPassword();

  setPassword(member.id, password);
  db.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?').run(member.id);
  destroyAllSessions(member.id);
  audit({ actorId: ownerId, ownerId, action: 'member_password_reset', detail: member.email, ip: req.ip });
  res.json({ ok: true, tempPassword: password });
});

router.post('/team/:id/status', (req, res) => {
  const ownerId = req.session.user_id;
  const member = memberOf(ownerId, req.params.id);
  if (!member) return res.status(404).json({ error: 'not_found' });
  const status = req.body?.status === 'disabled' ? 'disabled' : 'active';

  db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, member.id);
  if (status === 'disabled') destroyAllSessions(member.id);
  audit({ actorId: ownerId, ownerId, action: `member_${status}`, detail: member.email, ip: req.ip });
  res.json({ ok: true, status });
});

router.delete('/team/:id', (req, res) => {
  const ownerId = req.session.user_id;
  const member = memberOf(ownerId, req.params.id);
  if (!member) return res.status(404).json({ error: 'not_found' });

  db.prepare('DELETE FROM assignments WHERE member_id = ?').run(member.id);
  db.prepare('DELETE FROM users WHERE id = ?').run(member.id);
  audit({ actorId: ownerId, ownerId, action: 'member_deleted', detail: member.email, ip: req.ip });
  res.json({ ok: true });
});

router.get('/audit', (req, res) => {
  const ownerId = req.session.user_id;
  const rows = db
    .prepare(
      `SELECT a.id, a.action, a.detail, a.ip, a.created_at, u.email AS actor_email
         FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
        WHERE a.owner_id = ? OR a.actor_id = ?
        ORDER BY a.id DESC LIMIT 200`
    )
    .all(ownerId, ownerId);
  res.json({ entries: rows });
});

export default router;
