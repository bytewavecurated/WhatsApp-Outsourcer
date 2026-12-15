import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import QRCode from 'qrcode';
import pino from 'pino';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
} from '@whiskeysockets/baileys';
import { config } from './config.js';
import { db, nowMs } from './db.js';

const logger = pino({ level: process.env.WA_LOG_LEVEL || 'silent' });

const isGroupJid = (jid) => String(jid).endsWith('@g.us');
const ignoredJid = (jid) => !jid || jid === 'status@broadcast' || jid.endsWith('@broadcast');

/** Best-effort plain text for any WhatsApp message payload. */
export function textOf(message) {
  const m = message?.message ?? message;
  if (!m) return '';
  const direct =
    m.conversation ??
    m.extendedTextMessage?.text ??
    m.imageMessage?.caption ??
    m.videoMessage?.caption ??
    m.documentMessage?.caption ??
    m.buttonsResponseMessage?.selectedDisplayText ??
    m.listResponseMessage?.title ??
    m.templateButtonReplyMessage?.selectedDisplayText;
  if (direct) return String(direct);
  if (m.reactionMessage) return `reacted ${m.reactionMessage.text || ''}`.trim();
  if (m.audioMessage) return '[voice note]';
  if (m.imageMessage) return '[image]';
  if (m.videoMessage) return '[video]';
  if (m.documentMessage) return '[document]';
  if (m.stickerMessage) return '[sticker]';
  if (m.locationMessage) return '[location]';
  if (m.contactMessage || m.contactsArrayMessage) return '[contact]';
  if (m.protocolMessage) return '';
  return '[unsupported message]';
}

function upsertChat(ownerId, jid, name, isGroup) {
  if (ignoredJid(jid)) return;
  db.prepare(
    `INSERT INTO chats (owner_id, jid, name, is_group, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(owner_id, jid) DO UPDATE SET
       name       = COALESCE(excluded.name, chats.name),
       is_group   = excluded.is_group,
       updated_at = excluded.updated_at`
  ).run(ownerId, jid, name || null, isGroup ? 1 : 0, nowMs());
}

class WhatsAppManager extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
    /** ownerId -> { sock, status, qr, phone, lastError } */
    this.sessions = new Map();
    this.retries = new Map();
  }

  /* ---------------- state helpers ---------------- */

  status(ownerId) {
    const live = this.sessions.get(ownerId);
    const row = db.prepare('SELECT * FROM wa_sessions WHERE owner_id = ?').get(ownerId);
    return {
      status: live?.status || row?.status || 'disconnected',
      qr: live?.qr || null,
      phone: live?.phone || row?.phone || null,
      lastError: live?.lastError || null,
    };
  }

  persist(ownerId, status, phone = null) {
    db.prepare(
      `INSERT INTO wa_sessions (owner_id, phone, status, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(owner_id) DO UPDATE SET
         phone      = COALESCE(excluded.phone, wa_sessions.phone),
         status     = excluded.status,
         updated_at = excluded.updated_at`
    ).run(ownerId, phone, status, nowMs());
  }

  broadcast(ownerId, event) {
    this.emit('event', { ownerId, ...event });
  }

  /* ---------------- lifecycle ---------------- */

  async start(ownerId, { fresh = false } = {}) {
    const existing = this.sessions.get(ownerId);
    if (existing && !fresh && ['connecting', 'connected', 'qr'].includes(existing.status)) {
      return this.status(ownerId);
    }

    const dir = path.join(config.waDir, String(ownerId));
    if (fresh) {
      fs.rmSync(dir, { recursive: true, force: true });
      this.retries.set(ownerId, 0);
    }
    fs.mkdirSync(dir, { recursive: true });

    const { state, saveCreds } = await useMultiFileAuthState(dir);
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));

    const sock = makeWASocket({
      version,
      auth: state,
      logger,
      printQRInTerminal: false,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
      getMessage: async () => ({ conversation: '' }),
    });

    const session = { sock, status: 'connecting', qr: null, phone: null, lastError: null };
    this.sessions.set(ownerId, session);
    this.persist(ownerId, 'connecting');
    this.broadcast(ownerId, { type: 'status', status: 'connecting' });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        try {
          session.qr = await QRCode.toDataURL(qr, { margin: 1, width: 320 });
          session.status = 'qr';
          this.persist(ownerId, 'qr');
          this.broadcast(ownerId, { type: 'qr', qr: session.qr });
        } catch (err) {
          logger.warn({ err }, 'qr render failed');
        }
      }

      if (connection === 'open') {
        session.status = 'connected';
        session.qr = null;
        session.lastError = null;
        session.phone = sock.user?.id
          ? String(sock.user.id).split('@')[0].split(':')[0]
          : null;
        this.retries.set(ownerId, 0);
        this.persist(ownerId, 'connected', session.phone);
        this.broadcast(ownerId, { type: 'status', status: 'connected', phone: session.phone });
        this.hydrateGroups(ownerId, sock).catch(() => {});
      }

      if (connection === 'close') {
        const code = lastDisconnect?.error?.output?.statusCode;
        const loggedOut = code === DisconnectReason.loggedOut;
        session.qr = null;

        if (loggedOut) {
          session.status = 'logged_out';
          this.sessions.delete(ownerId);
          this.persist(ownerId, 'logged_out');
          this.broadcast(ownerId, { type: 'status', status: 'logged_out' });
          try {
            fs.rmSync(dir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
          return;
        }

        session.status = 'reconnecting';
        this.persist(ownerId, 'reconnecting');
        this.broadcast(ownerId, { type: 'status', status: 'reconnecting' });

        const tries = (this.retries.get(ownerId) || 0) + 1;
        this.retries.set(ownerId, tries);
        const delay = Math.min(30_000, 2_000 * tries);
        setTimeout(() => {
          this.start(ownerId).catch((err) => logger.warn({ err }, 'reconnect failed'));
        }, delay);
      }
    });

    sock.ev.on('messages.upsert', ({ messages }) => {
      for (const m of messages || []) {
        try {
          this.recordMessage(ownerId, m);
        } catch (err) {
          logger.warn({ err }, 'record message failed');
        }
      }
    });

    sock.ev.on('messaging-history.set', ({ chats, contacts }) => {
      for (const c of chats || []) {
        if (c?.id) upsertChat(ownerId, c.id, c.name || c.subject || null, isGroupJid(c.id));
      }
      for (const c of contacts || []) {
        if (c?.id) upsertChat(ownerId, c.id, c.name || c.notify || c.verifiedName || null, false);
      }
      this.broadcast(ownerId, { type: 'chats' });
    });

    for (const evt of ['contacts.upsert', 'contacts.update']) {
      sock.ev.on(evt, (contacts) => {
        for (const c of contacts || []) {
          if (c?.id) upsertChat(ownerId, c.id, c.name || c.notify || c.verifiedName || null, false);
        }
        this.broadcast(ownerId, { type: 'chats' });
      });
    }

    for (const evt of ['groups.upsert', 'groups.update']) {
      sock.ev.on(evt, (groups) => {
        for (const g of groups || []) {
          if (g?.id) upsertChat(ownerId, g.id, g.subject || null, true);
        }
        this.broadcast(ownerId, { type: 'chats' });
      });
    }

    return this.status(ownerId);
  }

  recordMessage(ownerId, m) {
    const jid = m?.key?.remoteJid;
    if (ignoredJid(jid)) return;

    const body = textOf(m.message);
    if (!body) return; // receipts, deletes, protocol noise

    const fromMe = Boolean(m.key.fromMe);
    let ts = nowMs();
    try {
      if (m.messageTimestamp) ts = Number(m.messageTimestamp) * 1000;
    } catch {
      /* keep now */
    }

    upsertChat(ownerId, jid, isGroupJid(jid) ? null : m.pushName || null, isGroupJid(jid));

    const info = db
      .prepare(
        `INSERT OR IGNORE INTO messages
           (owner_id, jid, sender_user_id, direction, body, wa_id, created_at)
         VALUES (?, ?, NULL, ?, ?, ?, ?)`
      )
      .run(ownerId, jid, fromMe ? 'out' : 'in', body, m.key.id || null, ts);

    if (info.changes > 0) {
      this.broadcast(ownerId, {
        type: 'message',
        jid,
        direction: fromMe ? 'out' : 'in',
        body,
        createdAt: ts,
        senderName: fromMe ? null : m.pushName || null,
      });
    }
  }

  async hydrateGroups(ownerId, sock) {
    const groups = await sock.groupFetchAllParticipating();
    for (const [jid, meta] of Object.entries(groups || {})) {
      upsertChat(ownerId, jid, meta?.subject || null, true);
    }
    this.broadcast(ownerId, { type: 'chats' });
  }

  /* ---------------- actions ---------------- */

  async sendText(ownerId, jid, text) {
    const session = this.sessions.get(ownerId);
    if (!session || session.status !== 'connected') {
      const err = new Error('WhatsApp is not connected');
      err.code = 'wa_not_connected';
      throw err;
    }
    return session.sock.sendMessage(jid, { text });
  }

  async stop(ownerId, { logout = false } = {}) {
    const session = this.sessions.get(ownerId);
    this.sessions.delete(ownerId);
    this.retries.set(ownerId, 0);
    try {
      if (session?.sock) {
        if (logout) await session.sock.logout();
        else session.sock.end(undefined);
      }
    } catch {
      /* ignore */
    }
    if (logout) {
      try {
        fs.rmSync(path.join(config.waDir, String(ownerId)), { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
    this.persist(ownerId, logout ? 'logged_out' : 'disconnected');
    this.broadcast(ownerId, { type: 'status', status: logout ? 'logged_out' : 'disconnected' });
  }
}

export const wa = new WhatsAppManager();
