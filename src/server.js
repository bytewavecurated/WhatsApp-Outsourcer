import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import path from 'node:path';

import { config } from './config.js';
import { db } from './db.js';
import { wa } from './whatsapp.js';
import { attachSession, requireAuth, csrfGuard, rateLimit } from './middleware.js';
import { bootstrapOwner, resumeWhatsAppSessions } from './bootstrap.js';

import publicRoutes from './routes/public.routes.js';
import accountRoutes from './routes/account.routes.js';
import teamRoutes from './routes/team.routes.js';
import chatRoutes from './routes/chat.routes.js';
import waRoutes from './routes/wa.routes.js';

const app = express();
app.set('trust proxy', config.trustProxy ? 1 : false);
app.disable('x-powered-by');

app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'"],
        'img-src': ["'self'", 'data:'],
        'connect-src': ["'self'"],
        'font-src': ["'self'"],
        'object-src': ["'none'"],
        'frame-ancestors': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
        ...(config.isProd ? {} : { 'upgrade-insecure-requests': null }),
      },
    },
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'no-referrer' },
    hsts: config.isProd ? { maxAge: 31_536_000, includeSubDomains: true } : false,
  })
);

app.use(express.json({ limit: '64kb' }));
app.use(cookieParser());

app.get('/healthz', (_req, res) => res.json({ ok: true }));

/* ---------------- static pages ---------------- */

app.use(
  express.static(config.publicDir, {
    index: false,
    dotfiles: 'ignore',
    maxAge: config.isProd ? '1h' : 0,
  })
);

app.get('/', (req, res) => res.sendFile(path.join(config.publicDir, 'index.html')));
app.get('/app', (req, res, next) => {
  attachSession(req, res, () => {
    if (!req.session) return res.redirect('/');
    res.sendFile(path.join(config.publicDir, 'app.html'));
  });
});

/* ---------------- API ---------------- */

app.use('/api', attachSession);

app.use(
  '/api',
  rateLimit({ name: 'api', windowMs: 60_000, max: 300 })
);

// public: login + OTP verification
app.use('/api/auth', publicRoutes);

// everything below needs a valid session AND a CSRF token
app.use('/api', requireAuth, csrfGuard);

// users on a temporary password may only change it
app.use('/api', (req, res, next) => {
  if (!req.session.must_change_password) return next();
  if (['/me', '/logout', '/password'].includes(req.path)) return next();
  return res.status(403).json({ error: 'password_change_required' });
});

app.use('/api', accountRoutes);
app.use('/api', teamRoutes);
app.use('/api', chatRoutes);
app.use('/api', waRoutes);

app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }));

/* ---------------- errors ---------------- */

app.use((err, _req, res, _next) => {
  console.error('[error]', err?.message || err);
  if (res.headersSent) return res.end();
  res.status(500).json({ error: 'server_error' });
});

/* ---------------- boot ---------------- */

bootstrapOwner();

const server = app.listen(config.port, () => {
  console.log(`[server] listening on http://0.0.0.0:${config.port} (${config.env})`);
  resumeWhatsAppSessions(wa).catch((err) => console.error('[wa] resume failed:', err.message));
});

function shutdown(signal) {
  console.log(`[server] ${signal} received, shutting down`);
  server.close(() => {
    try {
      db.close();
    } catch {
      /* ignore */
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 8_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err?.message || err));
