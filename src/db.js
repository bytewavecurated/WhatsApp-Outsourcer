import Database from 'better-sqlite3';
import { config } from './config.js';

export const db = new Database(config.dbPath);

db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  email                TEXT    NOT NULL UNIQUE,
  password_hash        TEXT    NOT NULL,
  role                 TEXT    NOT NULL CHECK (role IN ('owner', 'member')),
  owner_id             INTEGER REFERENCES users(id) ON DELETE CASCADE,
  status               TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  must_change_password INTEGER NOT NULL DEFAULT 0,
  failed_attempts      INTEGER NOT NULL DEFAULT 0,
  locked_until         INTEGER,
  created_at           INTEGER NOT NULL,
  last_login_at        INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT    PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token  TEXT    NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  ip          TEXT,
  user_agent  TEXT
);

CREATE TABLE IF NOT EXISTS otp_codes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  challenge   TEXT    NOT NULL UNIQUE,
  code_hash   TEXT    NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  expires_at  INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chats (
  owner_id   INTEGER NOT NULL,
  jid        TEXT    NOT NULL,
  name       TEXT,
  is_group   INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, jid)
);

CREATE TABLE IF NOT EXISTS assignments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   INTEGER NOT NULL,
  jid        TEXT    NOT NULL,
  member_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (owner_id, jid, member_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id       INTEGER NOT NULL,
  jid            TEXT    NOT NULL,
  sender_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  direction      TEXT    NOT NULL CHECK (direction IN ('in', 'out')),
  body           TEXT,
  wa_id          TEXT,
  created_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id   INTEGER,
  owner_id   INTEGER,
  action     TEXT    NOT NULL,
  detail     TEXT,
  ip         TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS wa_sessions (
  owner_id   INTEGER PRIMARY KEY,
  phone      TEXT,
  status     TEXT    NOT NULL DEFAULT 'disconnected',
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user    ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_otp_user         ON otp_codes(user_id);
CREATE INDEX IF NOT EXISTS idx_messages_chat    ON messages(owner_id, jid, id);
CREATE INDEX IF NOT EXISTS idx_assign_member    ON assignments(member_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_wa
  ON messages(owner_id, wa_id) WHERE wa_id IS NOT NULL;
`);

export const nowMs = () => Date.now();

export function audit({ actorId = null, ownerId = null, action, detail = null, ip = null }) {
  db.prepare(
    'INSERT INTO audit_log (actor_id, owner_id, action, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(actorId, ownerId, action, detail ? String(detail).slice(0, 500) : null, ip, nowMs());
}

/** Is `jid` assigned to this member of this owner? */
export function isAssigned(ownerId, jid, memberId) {
  const row = db
    .prepare('SELECT 1 AS ok FROM assignments WHERE owner_id = ? AND jid = ? AND member_id = ?')
    .get(ownerId, jid, memberId);
  return Boolean(row);
}

/** All chat jids a member may touch for a given owner. */
export function assignedJids(ownerId, memberId) {
  return db
    .prepare('SELECT jid FROM assignments WHERE owner_id = ? AND member_id = ?')
    .all(ownerId, memberId)
    .map((r) => r.jid);
}
