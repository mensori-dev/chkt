CREATE TABLE IF NOT EXISTS users (
  chat_id INTEGER PRIMARY KEY,
  grp TEXT,
  remind INTEGER NOT NULL DEFAULT 1,
  digest INTEGER NOT NULL DEFAULT 1,
  notify INTEGER NOT NULL DEFAULT 1,
  created TEXT,
  last_seen TEXT
);

CREATE TABLE IF NOT EXISTS pings (
  day TEXT NOT NULL,
  grp TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, grp)
);

CREATE TABLE IF NOT EXISTS reminded (
  chat_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (chat_id, day, n)
);

CREATE TABLE IF NOT EXISTS digest_sent (
  chat_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  PRIMARY KEY (chat_id, day)
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS announce_sent (
  chat_id INTEGER NOT NULL,
  announce_id TEXT NOT NULL,
  PRIMARY KEY (chat_id, announce_id)
);

CREATE INDEX IF NOT EXISTS idx_users_last_seen ON users(last_seen);
CREATE INDEX IF NOT EXISTS idx_pings_day ON pings(day);
