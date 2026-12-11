CREATE TABLE IF NOT EXISTS users (
  chat_id INTEGER PRIMARY KEY,
  grp TEXT,
  remind INTEGER NOT NULL DEFAULT 1,
  digest INTEGER NOT NULL DEFAULT 1,
  notify INTEGER NOT NULL DEFAULT 1,
  digest_at INTEGER NOT NULL DEFAULT 450,
  remind_min INTEGER NOT NULL DEFAULT 15,
  after_next INTEGER NOT NULL DEFAULT 0,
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

CREATE TABLE IF NOT EXISTS after_sent (
  chat_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (chat_id, day, n)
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

-- Апдейты, которые уже обработали. Телеграм повторяет доставку, если не
-- получил ответ вовремя, и без этой таблицы бот здоровался с чатом дважды.
CREATE TABLE IF NOT EXISTS updates_seen (
  update_id INTEGER PRIMARY KEY,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_users (
  uid TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  grp TEXT,
  created TEXT,
  last_seen TEXT
);

CREATE TABLE IF NOT EXISTS app_visits (
  uid TEXT NOT NULL,
  day TEXT NOT NULL,
  grp TEXT,
  PRIMARY KEY (uid, day)
);

CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL,
  chat_id INTEGER,
  grp TEXT,
  text TEXT NOT NULL,
  created TEXT NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0,
  answer TEXT
);

-- Групповые чаты: бот живёт в чате класса, у чата своя учебная группа
-- и свои уведомления. В users такие чаты не пишем, чтобы не считать их людьми.
CREATE TABLE IF NOT EXISTS group_chats (
  chat_id INTEGER PRIMARY KEY,
  title TEXT,
  grp TEXT,
  digest INTEGER NOT NULL DEFAULT 1,
  digest_at INTEGER NOT NULL DEFAULT 450,
  notify INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created TEXT,
  last_seen TEXT
);

-- Журнал проверок сайта колледжа. Пишет функция автосборки после каждого
-- запуска, чтобы в админке было видно, как часто источник реально отвечает.
CREATE TABLE IF NOT EXISTS source_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  ok INTEGER NOT NULL DEFAULT 0,
  ms INTEGER NOT NULL DEFAULT 0,
  days INTEGER NOT NULL DEFAULT 0,
  changed INTEGER NOT NULL DEFAULT 0,
  exams INTEGER NOT NULL DEFAULT 0,
  note TEXT
);

CREATE INDEX IF NOT EXISTS idx_users_last_seen ON users(last_seen);
CREATE INDEX IF NOT EXISTS idx_users_grp ON users(grp);
CREATE INDEX IF NOT EXISTS idx_pings_day ON pings(day);
-- Крон каждую минуту спрашивает «что уже отправили за сегодня». Без индекса
-- по day это полный скан таблицы на каждом запуске, и D1 упирается в лимит
-- 5 млн прочитанных строк в сутки (11.12: 89% к утру).
CREATE INDEX IF NOT EXISTS idx_reminded_day ON reminded(day);
CREATE INDEX IF NOT EXISTS idx_after_sent_day ON after_sent(day);
CREATE INDEX IF NOT EXISTS idx_digest_sent_day ON digest_sent(day);
CREATE INDEX IF NOT EXISTS idx_announce_sent_ann ON announce_sent(announce_id, chat_id);
CREATE INDEX IF NOT EXISTS idx_app_users_grp ON app_users(grp);
CREATE INDEX IF NOT EXISTS idx_app_users_last_seen ON app_users(last_seen);
CREATE INDEX IF NOT EXISTS idx_app_visits_day ON app_visits(day);
CREATE INDEX IF NOT EXISTS idx_feedback_seen ON feedback(seen);
CREATE INDEX IF NOT EXISTS idx_source_checks_at ON source_checks(at);
CREATE INDEX IF NOT EXISTS idx_group_chats_grp ON group_chats(grp);
CREATE INDEX IF NOT EXISTS idx_group_chats_active ON group_chats(active);
CREATE INDEX IF NOT EXISTS idx_updates_seen_at ON updates_seen(at);
