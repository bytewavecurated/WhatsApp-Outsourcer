import { Router } from 'express';
import { db, isAssigned, audit } from '../db.js';
import { wa } from '../whatsapp.js';

const router = Router();

router.get('/wa/status', (req, res) => {
  if (req.session.role !== 'owner') return res.status(403).json({ error: 'owner_only' });
  res.json(wa.status(req.session.user_id));
});

router.post('/wa/connect', async (req, res) => {
  if (req.session.role !== 'owner') return res.status(403).json({ error: 'owner_only' });
  const ownerId = req.session.user_id;
  try {
    const status = await wa.start(ownerId, { fresh: Boolean(req.body?.fresh) });
    audit({ actorId: ownerId, ownerId, action: 'wa_connect', detail: String(status.status), ip: req.ip });
    res.json(status);
  } catch (err) {
    console.error('[wa] connect failed:', err.message);
    res.status(500).json({ error: 'wa_connect_failed' });
  }
});

router.post('/wa/logout', async (req, res) => {
  if (req.session.role !== 'owner') return res.status(403).json({ error: 'owner_only' });
  const ownerId = req.session.user_id;
  await wa.stop(ownerId, { logout: true });
  audit({ actorId: ownerId, ownerId, action: 'wa_logout', ip: req.ip });
  res.json({ ok: true });
});

/**
 * Live stream (Server-Sent Events): QR codes, connection state and new messages.
 * Members only ever receive messages for chats assigned to them.
 */
router.get('/events', (req, res) => {
  const isOwner = req.session.role === 'owner';
  const ownerId = isOwner ? req.session.user_id : req.session.owner_id;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');

  const send = (payload) => {
    try {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    } catch {
      /* client gone */
    }
  };

  const handler = (event) => {
    if (event.ownerId !== ownerId) return;
    if (!isOwner) {
      if (event.type !== 'message') return;
      if (!isAssigned(ownerId, event.jid, req.session.user_id)) return;
    }
    send(event);
  };

  wa.on('event', handler);

  // keep intermediaries from closing an idle stream
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  ping.unref?.();

  const cleanup = () => {
    clearInterval(ping);
    wa.off('event', handler);
  };
  req.on('close', cleanup);
  req.on('aborted', cleanup);

  // initial snapshot so the UI is correct immediately
  if (isOwner) send({ type: 'status', ...wa.status(ownerId) });
});

export default router;
