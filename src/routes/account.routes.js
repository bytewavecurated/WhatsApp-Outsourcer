import { Router } from 'express';
import { config } from '../config.js';
import { audit } from '../db.js';
import {
  findUserById,
  verifyPassword,
  passwordProblem,
  setPassword,
  destroySession,
  destroyAllSessions,
} from '../auth.js';
import { publicUser } from './public.routes.js';

const router = Router();

router.get('/me', (req, res) => {
  const user = findUserById(req.session.user_id);
  if (!user) return res.status(401).json({ error: 'auth_required' });
  res.json({ user: publicUser(user), csrfToken: req.session.csrf_token });
});

router.post('/logout', (req, res) => {
  destroySession(req.sessionToken);
  res.clearCookie(config.cookieName, { path: '/' });
  res.json({ ok: true });
});

router.post('/password', (req, res) => {
  const current = String(req.body?.currentPassword || '');
  const next = String(req.body?.newPassword || '');
  const user = findUserById(req.session.user_id);
  if (!user || !verifyPassword(current, user.password_hash)) {
    return res.status(401).json({ error: 'wrong_current_password' });
  }
  const problem = passwordProblem(next);
  if (problem) return res.status(400).json({ error: 'weak_password', message: problem });
  if (current === next) return res.status(400).json({ error: 'same_password' });

  setPassword(user.id, next);
  // every other device is signed out, this one gets a fresh session
  destroyAllSessions(user.id);
  audit({ actorId: user.id, action: 'password_changed', ip: req.ip });
  res.json({ ok: true, relogin: true });
});

export default router;
