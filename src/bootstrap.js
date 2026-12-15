import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { db } from './db.js';
import { createUser, findUserByEmail } from './auth.js';

/**
 * Creates the single owner account on first boot, from OWNER_EMAIL /
 * OWNER_PASSWORD. Runs only when no owner exists yet, so restarting never
 * overwrites a changed password.
 */
export function bootstrapOwner() {
  const existing = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'owner'").get().c;
  if (existing > 0) return;

  if (!config.ownerEmail || !config.ownerPassword) {
    console.warn(
      '[bootstrap] No owner account exists yet. Set OWNER_EMAIL and OWNER_PASSWORD in .env, then restart.'
    );
    return;
  }
  if (config.ownerPassword.length < 10) {
    throw new Error('OWNER_PASSWORD must be at least 10 characters.');
  }
  if (findUserByEmail(config.ownerEmail)) {
    console.warn('[bootstrap] That email already exists but is not an owner; skipping.');
    return;
  }

  createUser({
    email: config.ownerEmail,
    password: config.ownerPassword,
    role: 'owner',
    ownerId: null,
  });
  console.log(`[bootstrap] Owner account created: ${config.ownerEmail}`);
}

/** Restart WhatsApp sockets that already have saved credentials. */
export async function resumeWhatsAppSessions(wa) {
  const owners = db.prepare("SELECT id, email FROM users WHERE role = 'owner' AND status = 'active'").all();
  for (const owner of owners) {
    const creds = path.join(config.waDir, String(owner.id), 'creds.json');
    if (!fs.existsSync(creds)) continue;
    try {
      await wa.start(owner.id);
      console.log(`[wa] Resuming session for ${owner.email}`);
    } catch (err) {
      console.error(`[wa] Could not resume session for ${owner.email}:`, err.message);
    }
  }
}
