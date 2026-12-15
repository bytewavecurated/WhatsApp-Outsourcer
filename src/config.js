import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';

const cwd = process.cwd();
const dataDir = path.resolve(cwd, process.env.DATA_DIR || 'data');
fs.mkdirSync(dataDir, { recursive: true });

const bool = (v, fallback = false) => {
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
};

export const config = {
  env: process.env.NODE_ENV === 'production' ? 'production' : 'development',
  isProd: process.env.NODE_ENV === 'production',
  port: Number(process.env.PORT || 3000),
  appUrl: (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, ''),
  trustProxy: bool(process.env.TRUST_PROXY, false),
  dataDir,
  dbPath: path.join(dataDir, 'app.db'),
  waDir: path.join(dataDir, 'wa'),
  cookieName: 'wao_sid',
  sessionHours: Number(process.env.SESSION_HOURS || 12),
  otpTtlMinutes: Number(process.env.OTP_TTL_MINUTES || 10),
  ownerEmail: (process.env.OWNER_EMAIL || '').trim().toLowerCase(),
  ownerPassword: process.env.OWNER_PASSWORD || '',
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT || 587),
    secure: bool(process.env.SMTP_SECURE, false),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || process.env.SMTP_USER || 'no-reply@localhost',
  },
};

config.smtpConfigured = Boolean(config.smtp.host && config.smtp.user && config.smtp.pass);
config.publicDir = path.resolve(cwd, 'public');

if (config.isProd && !config.smtpConfigured) {
  console.warn(
    '[config] SMTP is not configured. OTP codes will be printed in the server logs. ' +
      'Set SMTP_* variables before real use.'
  );
}
