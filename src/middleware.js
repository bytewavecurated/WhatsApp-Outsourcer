import { config } from './config.js';
import { getSession } from './auth.js';

/** Reads the session cookie and attaches req.session (or null). */
export function attachSession(req, _res, next) {
  const token = req.cookies?.[config.cookieName];
  req.sessionToken = token || null;
  req.session = token ? getSession(token) : null;
  next();
}

export function requireAuth(req, res, next) {
  if (!req.session) return res.status(401).json({ error: 'auth_required' });
  next();
}

export function requireOwner(req, res, next) {
  if (!req.session) return res.status(401).json({ error: 'auth_required' });
  if (req.session.role !== 'owner') return res.status(403).json({ error: 'owner_only' });
  next();
}

/**
 * Two independent defences for state-changing requests:
 *  1. Origin/Host must match (blocks cross-site form posts).
 *  2. Double-submit CSRF token: header value must equal the token stored
 *     server-side with the session.
 */
export function csrfGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

  const origin = req.get('origin');
  if (origin) {
    let originHost = '';
    try {
      originHost = new URL(origin).host;
    } catch {
      return res.status(403).json({ error: 'bad_origin' });
    }
    const allowed = new Set([req.get('host'), new URL(config.appUrl).host].filter(Boolean));
    if (!allowed.has(originHost)) return res.status(403).json({ error: 'bad_origin' });
  }

  const sent = req.get('x-csrf-token');
  if (!req.session || !sent || sent !== req.session.csrf_token) {
    return res.status(403).json({ error: 'csrf_failed' });
  }
  next();
}

/* ---------------- tiny in-memory rate limiter ---------------- */

const buckets = new Map();

setInterval(() => {
  const t = Date.now();
  for (const [k, v] of buckets) if (v.reset < t) buckets.delete(k);
}, 60_000).unref();

export function rateLimit({ name = 'default', windowMs = 60_000, max = 20, by = 'ip' } = {}) {
  return (req, res, next) => {
    const key =
      by === 'email'
        ? `${name}:${String(req.body?.email || '').toLowerCase()}`
        : `${name}:${req.ip}`;
    const t = Date.now();
    let b = buckets.get(key);
    if (!b || b.reset < t) {
      b = { count: 0, reset: t + windowMs };
      buckets.set(key, b);
    }
    b.count += 1;
    if (b.count > max) {
      res.set('Retry-After', String(Math.ceil((b.reset - t) / 1000)));
      return res.status(429).json({ error: 'too_many_requests' });
    }
    next();
  };
}
