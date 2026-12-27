const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, 'vocalyze.db'));

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT    NOT NULL,
    email         TEXT    UNIQUE NOT NULL,
    password_hash TEXT    NOT NULL,
    is_pro        INTEGER NOT NULL DEFAULT 0,
    upload_count  INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id          INTEGER NOT NULL,
    date             TEXT    NOT NULL,
    overall          INTEGER NOT NULL,
    accuracy         INTEGER NOT NULL,
    stability        INTEGER NOT NULL,
    range_text       TEXT,
    semis            INTEGER,
    notes_detected   INTEGER,
    duration         REAL,
    avg_cents_signed INTEGER,
    cents_stdev      INTEGER,
    recording_id     TEXT,
    created_at       TEXT    NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
`);

module.exports = db;
