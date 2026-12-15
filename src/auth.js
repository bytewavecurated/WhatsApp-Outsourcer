import crypto from 'node:crypto';
import { db, nowMs } from './db.js';
import { config } from './config.js';

const SCRYPT_N = 16384;

export const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

/* ------------------------------------------------------------------ */
/* passwords                                                           */
/* ------------------------------------------------------------------ */

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const dk = crypto.scryptSync(password, salt, 64, { N: SCRYPT_N, r: 8, p: 1 });
  return `scrypt$${SCRYPT_N}$${salt.toString('hex')}$${dk.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [alg, n, saltHex, hashHex] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(hashHex, 'hex');
    const dk = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length, {
      N: Number(n) || SCRYPT_N,
      r: 8,
      p: 1,
    });
    return crypto.timingSafeEqual(dk, expected);
  } catch {
    return false;
  }
}

export function passwordProblem(password) {
  const pw = String(password || '');
  if (pw.length < 10) return 'Password must be at least 10 characters.';
  if (pw.length > 200) return 'Password is too long.';
  if (!/[a-zA-Z]/.test(pw) || !/[0-9]/.test(pw)) return 'Password must contain letters and numbers.';
  return null;
}

/* ------------------------------------------------------------------ */
/* users                                                               */
/* ------------------------------------------------------------------ */

export const normaliseEmail = (email) => String(email || '').trim().toLowerCase();

export function findUserByEmail(email) {
  return db.prepare('SELECT * FROM users WHERE email = ?').get(normaliseEmail(email));
}

export function findUserById(id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

export function createUser({ email, password, role, ownerId = null, mustChangePassword = false }) {
  const info = db
    .prepare(
      `INSERT INTO users (email, password_hash, role, owner_id, must_change_password, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      normaliseEmail(email),
      hashPassword(password),
      role,
      ownerId,
      mustChangePassword ? 1 : 0,
      nowMs()
    );
  return findUserById(info.lastInsertRowid);
}

export function setPassword(userId, password) {
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(
    hashPassword(password),
    userId
  );
}

export function bumpFailure(userId) {
  const user = findUserById(userId);
  if (!user) return;
  const attempts = user.failed_attempts + 1;
  const lockMs = attempts >= 5 ? 15 * 60 * 1000 : 0;
  db.prepare('UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?').run(
    attempts >= 5 ? 0 : attempts,
    lockMs ? nowMs() + lockMs : user.locked_until ?? null,
    userId
  );
}

export function clearFailures(userId) {
  db.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?').run(userId);
}

export function isLocked(user) {
  return Boolean(user.locked_until && user.locked_until > nowMs());
}

/* ------------------------------------------------------------------ */
/* sessions                                                            */
/* ------------------------------------------------------------------ */

export function createSession(userId, ip, userAgent) {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const created = nowMs();
  const expires = created + config.sessionHours * 3600 * 1000;
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(sha256(token), userId, csrf, created, expires, ip || null, String(userAgent || '').slice(0, 250));
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(created, userId);
  return { token, csrf, expiresAt: expires };
}

export function getSession(token) {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT s.token_hash, s.user_id, s.csrf_token, s.expires_at,
              u.email, u.role, u.owner_id, u.status, u.must_change_password
         FROM sessions s
         JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?`
    )
    .get(sha256(token));
  if (!row) return null;
  if (row.expires_at < nowMs()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(row.token_hash);
    return null;
  }
  if (row.status !== 'active') return null;

  // sliding expiry: extend once less than 90% of the window is left
  const full = config.sessionHours * 3600 * 1000;
  if (row.expires_at - nowMs() < full * 0.9) {
    db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(
      nowMs() + full,
      row.token_hash
    );
  }
  return row;
}

export function destroySession(token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

export function destroyAllSessions(userId) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

/* ------------------------------------------------------------------ */
/* one-time codes                                                      */
/* ------------------------------------------------------------------ */

export function issueOtp(userId) {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const challenge = randomToken(24);
  const created = nowMs();
  db.prepare('DELETE FROM otp_codes WHERE user_id = ? AND consumed_at IS NULL').run(userId);
  db.prepare(
    'INSERT INTO otp_codes (user_id, challenge, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(
    userId,
    challenge,
    sha256(`${challenge}:${code}`),
    created + config.otpTtlMinutes * 60_000,
    created
  );
  return { challenge, code };
}

/**
 * @returns {{ok:true,userId:number}|{ok:false,reason:string}}
 */
export function verifyOtp(challenge, code) {
  const row = db.prepare('SELECT * FROM otp_codes WHERE challenge = ?').get(String(challenge || ''));
  if (!row) return { ok: false, reason: 'invalid_challenge' };
  if (row.consumed_at) return { ok: false, reason: 'already_used' };
  if (row.expires_at < nowMs()) return { ok: false, reason: 'expired' };
  if (row.attempts >= 5) return { ok: false, reason: 'too_many_attempts' };

  const expected = Buffer.from(row.code_hash, 'hex');
  const given = Buffer.from(sha256(`${row.challenge}:${String(code || '').trim()}`), 'hex');
  const match = expected.length === given.length && crypto.timingSafeEqual(expected, given);

  if (!match) {
    db.prepare('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?').run(row.id);
    return { ok: false, reason: 'wrong_code' };
  }
  db.prepare('UPDATE otp_codes SET consumed_at = ? WHERE id = ?').run(nowMs(), row.id);
  return { ok: true, userId: row.user_id };
}
