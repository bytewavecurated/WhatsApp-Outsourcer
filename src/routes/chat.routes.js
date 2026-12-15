import { Router } from 'express';
import { db, audit, nowMs, isAssigned } from '../db.js';
import { wa } from '../whatsapp.js';

const router = Router();

const ownerIdOf = (session) => (session.role === 'owner' ? session.user_id : session.owner_id);

function canAccess(session, ownerId, jid) {
  if (session.role === 'owner') return true;
  return isAssigned(ownerId, jid, session.user_id);
}

/** Chat list: everything for the owner, only assigned chats for a member. */
router.get('/chats', (req, res) => {
  const ownerId = ownerIdOf(req.session);
  const isOwner = req.session.role === 'owner';

  const rows = isOwner
    ? db
        .prepare(
          `SELECT c.jid, c.name, c.is_group, c.updated_at,
                  COALESCE((SELECT MAX(m.created_at) FROM messages m
                             WHERE m.owner_id = c.owner_id AND m.jid = c.jid), c.updated_at) AS last_at,
                  (SELECT m.body FROM messages m
                    WHERE m.owner_id = c.owner_id AND m.jid = c.jid
                    ORDER BY m.id DESC LIMIT 1) AS last_body
             FROM chats c
            WHERE c.owner_id = ?
            ORDER BY last_at DESC
            LIMIT 500`
        )
        .all(ownerId)
    : db
        .prepare(
          `SELECT c.jid, c.name, c.is_group, c.updated_at,
                  COALESCE((SELECT MAX(m.created_at) FROM messages m
                             WHERE m.owner_id = c.owner_id AND m.jid = c.jid), c.updated_at) AS last_at,
                  (SELECT m.body FROM messages m
                    WHERE m.owner_id = c.owner_id AND m.jid = c.jid
                    ORDER BY m.id DESC LIMIT 1) AS last_body
             FROM chats c
             JOIN assignments a ON a.owner_id = c.owner_id AND a.jid = c.jid
            WHERE c.owner_id = ? AND a.member_id = ?
            ORDER BY last_at DESC
            LIMIT 500`
        )
        .all(ownerId, req.session.user_id);

  const assignments = db
    .prepare(
      `SELECT a.jid, a.member_id, u.email
         FROM assignments a JOIN users u ON u.id = a.member_id
        WHERE a.owner_id = ?`
    )
    .all(ownerId);

  const byJid = new Map();
  for (const a of assignments) {
    if (!byJid.has(a.jid)) byJid.set(a.jid, []);
    byJid.get(a.jid).push({ memberId: a.member_id, email: a.email });
  }

  res.json({
    chats: rows.map((r) => ({
      jid: r.jid,
      name: r.name || null,
      isGroup: Boolean(r.is_group),
      lastAt: r.last_at,
      lastBody: r.last_body || '',
      assignedTo: isOwner ? byJid.get(r.jid) || [] : [],
    })),
  });
});

router.get('/messages', (req, res) => {
  const ownerId = ownerIdOf(req.session);
  const jid = String(req.query.jid || '');
  if (!jid) return res.status(400).json({ error: 'invalid_jid' });
  if (!canAccess(req.session, ownerId, jid)) return res.status(403).json({ error: 'not_assigned' });

  const rows = db
    .prepare(
      `SELECT m.id, m.direction, m.body, m.created_at, m.sender_user_id, u.email AS sender_email
         FROM messages m LEFT JOIN users u ON u.id = m.sender_user_id
        WHERE m.owner_id = ? AND m.jid = ?
        ORDER BY m.id DESC LIMIT 200`
    )
    .all(ownerId, jid)
    .reverse();

  res.json({
    messages: rows.map((m) => ({
      id: m.id,
      direction: m.direction,
      body: m.body,
      createdAt: m.created_at,
      senderEmail: m.sender_email || null,
    })),
  });
});

router.post('/messages', async (req, res) => {
  const ownerId = ownerIdOf(req.session);
  const jid = String(req.body?.jid || '');
  const text = String(req.body?.text || '');

  if (!jid || jid.length > 200) return res.status(400).json({ error: 'invalid_jid' });
  if (!text.trim() || text.length > 4000) return res.status(400).json({ error: 'invalid_text' });
  if (!canAccess(req.session, ownerId, jid)) return res.status(403).json({ error: 'not_assigned' });

  let sent;
  try {
    sent = await wa.sendText(ownerId, jid, text);
  } catch (err) {
    if (err.code === 'wa_not_connected') return res.status(409).json({ error: 'wa_not_connected' });
    console.error('[send] failed:', err.message);
    return res.status(502).json({ error: 'send_failed' });
  }

  const ts = nowMs();
  db.prepare(
    `INSERT OR IGNORE INTO messages
       (owner_id, jid, sender_user_id, direction, body, wa_id, created_at)
     VALUES (?, ?, ?, 'out', ?, ?, ?)`
  ).run(ownerId, jid, req.session.user_id, text, sent?.key?.id ?? null, ts);
  db.prepare('UPDATE chats SET updated_at = ? WHERE owner_id = ? AND jid = ?').run(ts, ownerId, jid);

  audit({
    actorId: req.session.user_id,
    ownerId,
    action: 'message_sent',
    detail: jid,
    ip: req.ip,
  });
  wa.broadcast(ownerId, {
    type: 'message',
    jid,
    direction: 'out',
    body: text,
    createdAt: ts,
    senderName: null,
  });

  res.json({ ok: true, message: { jid, direction: 'out', body: text, createdAt: ts } });
});

/** Owner assigns one chat to one teammate (replaces any previous assignee). */
router.post('/assign', (req, res) => {
  if (req.session.role !== 'owner') return res.status(403).json({ error: 'owner_only' });
  const ownerId = req.session.user_id;
  const jid = String(req.body?.jid || '');
  const memberId = req.body?.memberId ? Number(req.body.memberId) : null;
  if (!jid || jid.length > 200) return res.status(400).json({ error: 'invalid_jid' });

  db.prepare(
    `INSERT OR IGNORE INTO chats (owner_id, jid, name, is_group, updated_at)
     VALUES (?, ?, NULL, ?, ?)`
  ).run(ownerId, jid, jid.endsWith('@g.us') ? 1 : 0, nowMs());

  if (memberId) {
    const member = db
      .prepare("SELECT id, email FROM users WHERE id = ? AND role = 'member' AND owner_id = ? AND status = 'active'")
      .get(memberId, ownerId);
    if (!member) return res.status(404).json({ error: 'member_not_found' });

    db.prepare('DELETE FROM assignments WHERE owner_id = ? AND jid = ?').run(ownerId, jid);
    db.prepare(
      'INSERT OR IGNORE INTO assignments (owner_id, jid, member_id, created_by, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(ownerId, jid, memberId, ownerId, nowMs());
    audit({ actorId: ownerId, ownerId, action: 'chat_assigned', detail: `${jid} -> ${member.email}`, ip: req.ip });
  } else {
    db.prepare('DELETE FROM assignments WHERE owner_id = ? AND jid = ?').run(ownerId, jid);
    audit({ actorId: ownerId, ownerId, action: 'chat_unassigned', detail: jid, ip: req.ip });
  }

  res.json({ ok: true, jid, memberId: memberId || null });
});

export default router;
