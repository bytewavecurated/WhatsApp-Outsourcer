import { Router } from 'express';
import { config } from '../config.js';
import { audit } from '../db.js';
import {
  findUserByEmail,
  findUserById,
  verifyPassword,
  createSession,
  issueOtp,
  verifyOtp,
  bumpFailure,
  clearFailures,
  isLocked,
} from '../auth.js';
import { sendOtpEmail } from '../mailer.js';
import { rateLimit } from '../middleware.js';

const router = Router();

export const publicUser = (u) => ({
  id: u.id,
  email: u.email,
  role: u.role,
  ownerId: u.owner_id ?? null,
  mustChangePassword: Boolean(u.must_change_password),
});

/**
 * Step 1 — email + password.
 * Never says whether the email exists; always the same error.
 */
router.post(
  '/login',
  rateLimit({ name: 'login-ip', windowMs: 10 * 60_000, max: 30 }),
  rateLimit({ name: 'login-email', by: 'email', windowMs: 10 * 60_000, max: 10 }),
  async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) return res.status(400).json({ error: 'missing_fields' });

    const user = findUserByEmail(email);
    if (!user) return res.status(401).json({ error: 'invalid_credentials' });
    if (user.status !== 'active') return res.status(403).json({ error: 'account_disabled' });
    if (isLocked(user)) return res.status(429).json({ error: 'account_locked' });

    if (!verifyPassword(password, user.password_hash)) {
      bumpFailure(user.id);
      audit({ actorId: user.id, action: 'login_failed', detail: email, ip: req.ip });
      return res.status(401).json({ error: 'invalid_credentials' });
    }
    clearFailures(user.id);

    const { challenge, code } = issueOtp(user.id);
    try {
      await sendOtpEmail(user.email, code);
    } catch (err) {
      console.error('[mail] OTP delivery failed:', err.message);
      return res.status(502).json({ error: 'otp_delivery_failed' });
    }

    const payload = { challenge, email: user.email, otpSent: config.smtpConfigured };
    // Only ever expose the code locally, when no mailer exists at all.
    if (!config.smtpConfigured && !config.isProd) payload.devCode = code;
    res.json(payload);
  }
);

/** Step 2 — the 6-digit code from the email. */
router.post(
  '/verify',
  rateLimit({ name: 'verify', windowMs: 10 * 60_000, max: 40 }),
  (req, res) => {
    const challenge = String(req.body?.challenge || '');
    const code = String(req.body?.code || '').trim();
    const result = verifyOtp(challenge, code);
    if (!result.ok) return res.status(401).json({ error: result.reason });

    const user = findUserById(result.userId);
    if (!user || user.status !== 'active') return res.status(403).json({ error: 'account_disabled' });

    const session = createSession(user.id, req.ip, req.get('user-agent'));
    res.cookie(config.cookieName, session.token, {
      httpOnly: true,
      secure: config.isProd,
      sameSite: 'lax',
      path: '/',
      maxAge: config.sessionHours * 3600 * 1000,
    });
    audit({
      actorId: user.id,
      ownerId: user.role === 'owner' ? user.id : user.owner_id,
      action: 'login',
      ip: req.ip,
    });
    res.json({ user: publicUser(user), csrfToken: session.csrf });
  }
);

export default router;
