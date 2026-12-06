CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  username        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email           TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash   TEXT NOT NULL,            -- scrypt: "salt:hash"
  totp_secret     TEXT,                     -- base32，离线动态码密钥
  setup_code_hash TEXT,                     -- 一次性种子码的 SHA-256
  setup_expires_at TEXT,
  totp_last_step  INTEGER NOT NULL DEFAULT 0, -- 防重放：已接受的最大时间步
  is_platform_admin INTEGER NOT NULL DEFAULT 0,
  failed_logins   INTEGER NOT NULL DEFAULT 0,
  locked_until    TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS recovery_codes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  code_hash  TEXT NOT NULL,
  used_at    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_recovery_codes_user ON recovery_codes(user_id);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,              -- SHA-256(token)
  user_id    INTEGER NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS sites (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  slug         TEXT NOT NULL UNIQUE,        -- [a-z0-9-]{3,32}
  display_name TEXT NOT NULL,
  owner_id     INTEGER NOT NULL REFERENCES users(id),
  status       TEXT NOT NULL DEFAULT 'active',  -- active | hidden
  invite_code  TEXT,                          -- 暗号
  join_mode    TEXT NOT NULL DEFAULT 'passcode', -- apply | passcode | open | closed | public_edit
  nav_top      TEXT,                          -- nav:top 自定义导航（wikitext）
  nav_side     TEXT,                          -- nav:side 自定义导航（wikitext）
  custom_css   TEXT,                          -- css:custom 站点自定义样式
  rating_rules_enabled   INTEGER NOT NULL DEFAULT 1,
  ratings_enabled        INTEGER NOT NULL DEFAULT 1,
  rating_warn_threshold  INTEGER NOT NULL DEFAULT -1,
  rating_pending_threshold INTEGER NOT NULL DEFAULT -3,
  rating_direct_threshold INTEGER NOT NULL DEFAULT -5,
  rating_grace_hours     INTEGER NOT NULL DEFAULT 72,
  rating_min_count       INTEGER NOT NULL DEFAULT 3,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS pages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id    INTEGER NOT NULL REFERENCES sites(id),
  slug       TEXT NOT NULL,
  title      TEXT NOT NULL,
  content    TEXT NOT NULL DEFAULT '',      -- wikitext 源
  html       TEXT NOT NULL DEFAULT '',      -- 渲染结果
  read_role  TEXT NOT NULL DEFAULT 'public',-- public | member | editor
  rating_sum   INTEGER NOT NULL DEFAULT 0,
  rating_count INTEGER NOT NULL DEFAULT 0,
  locked       INTEGER NOT NULL DEFAULT 0,
  locked_by    INTEGER,
  locked_at    TEXT,
  delete_after TEXT,
  deleted_at   TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by INTEGER NOT NULL,
  UNIQUE(site_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_pages_site_updated ON pages(site_id, updated_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(
  title,
  content,
  slug UNINDEXED,
  site_id UNINDEXED,
  page_id UNINDEXED,
  tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS revisions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  page_id    INTEGER NOT NULL REFERENCES pages(id),
  site_id    INTEGER NOT NULL,
  title      TEXT NOT NULL,
  content    TEXT NOT NULL,
  author_id  INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_revisions_page ON revisions(page_id, id DESC);

CREATE TABLE IF NOT EXISTS redirects (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id    INTEGER NOT NULL REFERENCES sites(id),
  from_slug  TEXT NOT NULL,
  to_slug    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(site_id, from_slug)
);

CREATE TABLE IF NOT EXISTS page_tags (
  site_id INTEGER NOT NULL REFERENCES sites(id),
  page_id INTEGER NOT NULL REFERENCES pages(id),
  tag     TEXT NOT NULL,
  PRIMARY KEY (page_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_page_tags_site_tag ON page_tags(site_id, tag);

CREATE TABLE IF NOT EXISTS page_ratings (
  page_id    INTEGER NOT NULL REFERENCES pages(id),
  user_id    INTEGER NOT NULL REFERENCES users(id),
  value      INTEGER NOT NULL,             -- 1 | -1
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (page_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_page_ratings_user ON page_ratings(user_id);

CREATE TABLE IF NOT EXISTS editor_ratings (
  page_id    INTEGER NOT NULL REFERENCES pages(id),
  editor_id  INTEGER NOT NULL REFERENCES users(id),
  user_id    INTEGER NOT NULL REFERENCES users(id),
  value      INTEGER NOT NULL,             -- 1 | -1
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (page_id, editor_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_editor_ratings_editor ON editor_ratings(editor_id);

CREATE TABLE IF NOT EXISTS forum_categories (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id            INTEGER NOT NULL REFERENCES sites(id),
  slug               TEXT    NOT NULL,
  name               TEXT    NOT NULL,
  description        TEXT    NOT NULL DEFAULT '',
  sort_order         INTEGER NOT NULL DEFAULT 0,
  is_page_discussion INTEGER NOT NULL DEFAULT 0,
  min_read_role      TEXT    NOT NULL DEFAULT 'reader',
  UNIQUE(site_id, slug)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_forum_categories_discussion
  ON forum_categories(site_id) WHERE is_page_discussion = 1;

CREATE TABLE IF NOT EXISTS forum_threads (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id      INTEGER NOT NULL REFERENCES sites(id),
  category_id  INTEGER NOT NULL REFERENCES forum_categories(id),
  page_id      INTEGER REFERENCES pages(id),
  title        TEXT    NOT NULL,
  created_by   INTEGER NOT NULL REFERENCES users(id),
  created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  post_count   INTEGER NOT NULL DEFAULT 0,
  last_post_at TEXT,
  last_post_by INTEGER,
  is_locked    INTEGER NOT NULL DEFAULT 0,
  is_pinned    INTEGER NOT NULL DEFAULT 0,
  deleted_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_threads_site_cat
  ON forum_threads(site_id, category_id, is_pinned DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_threads_page
  ON forum_threads(page_id) WHERE page_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS forum_posts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id    INTEGER NOT NULL REFERENCES forum_threads(id),
  user_id      INTEGER REFERENCES users(id),
  content      TEXT    NOT NULL,
  content_html TEXT    NOT NULL DEFAULT '',
  reply_to_id  INTEGER REFERENCES forum_posts(id),
  created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  deleted_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_posts_thread ON forum_posts(thread_id, id);

CREATE TABLE IF NOT EXISTS error_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  site_slug  TEXT,
  method     TEXT NOT NULL,
  path       TEXT NOT NULL,
  status     INTEGER NOT NULL DEFAULT 500,
  kind       TEXT NOT NULL DEFAULT 'unknown',
  message    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_error_logs_created ON error_logs(id DESC);

CREATE TABLE IF NOT EXISTS site_members (
  site_id    INTEGER NOT NULL REFERENCES sites(id),
  user_id    INTEGER NOT NULL REFERENCES users(id),
  role       TEXT NOT NULL DEFAULT 'editor', -- admin | editor
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (site_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_site_members_user ON site_members(user_id);

CREATE TABLE IF NOT EXISTS join_requests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id     INTEGER NOT NULL REFERENCES sites(id),
  user_id     INTEGER NOT NULL REFERENCES users(id),
  message     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_by INTEGER,
  reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_join_requests_site ON join_requests(site_id, status, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_join_requests_pending
  ON join_requests(site_id, user_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS site_activity (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id    INTEGER NOT NULL REFERENCES sites(id),
  kind       TEXT NOT NULL,                  -- rename | delete
  page_slug  TEXT NOT NULL,
  title      TEXT NOT NULL,
  read_role  TEXT NOT NULL DEFAULT 'public',
  user_id    INTEGER,
  detail     TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_site_activity_site ON site_activity(site_id, created_at DESC);
