import '../app/lib/load-env.js';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { db, all, one } from '../app/lib/db.js';

const schemaPath = fileURLToPath(new URL('../app/lib/schema.sql', import.meta.url));

const sql = await readFile(schemaPath, 'utf8');
const statements = sql
  .split(';')
  .map((s) => s.replace(/--[^\n]*/g, '').trim())
  .filter(Boolean);

await db.batch(statements);

// 老库补列：CREATE TABLE IF NOT EXISTS 不会新增字段。
const alterations = [
  {
    table: 'pages',
    column: 'read_role',
    sql: "ALTER TABLE pages ADD COLUMN read_role TEXT NOT NULL DEFAULT 'public'",
  },
  {
    table: 'sites',
    column: 'invite_code',
    sql: 'ALTER TABLE sites ADD COLUMN invite_code TEXT',
  },
  {
    table: 'sites',
    column: 'join_mode',
    sql: "ALTER TABLE sites ADD COLUMN join_mode TEXT NOT NULL DEFAULT 'passcode'",
  },
  {
    table: 'sites',
    column: 'nav_top',
    sql: 'ALTER TABLE sites ADD COLUMN nav_top TEXT',
  },
  {
    table: 'sites',
    column: 'custom_css',
    sql: 'ALTER TABLE sites ADD COLUMN custom_css TEXT',
  },
  {
    table: 'sites',
    column: 'nav_side',
    sql: 'ALTER TABLE sites ADD COLUMN nav_side TEXT',
  },
  {
    table: 'users',
    column: 'is_platform_admin',
    sql: 'ALTER TABLE users ADD COLUMN is_platform_admin INTEGER NOT NULL DEFAULT 0',
  },
  {
    table: 'sites',
    column: 'rating_rules_enabled',
    sql: 'ALTER TABLE sites ADD COLUMN rating_rules_enabled INTEGER NOT NULL DEFAULT 1',
  },
  {
    table: 'sites',
    column: 'ratings_enabled',
    sql: 'ALTER TABLE sites ADD COLUMN ratings_enabled INTEGER NOT NULL DEFAULT 1',
  },
  {
    table: 'sites',
    column: 'rating_warn_threshold',
    sql: 'ALTER TABLE sites ADD COLUMN rating_warn_threshold INTEGER NOT NULL DEFAULT -1',
  },
  {
    table: 'sites',
    column: 'rating_pending_threshold',
    sql: 'ALTER TABLE sites ADD COLUMN rating_pending_threshold INTEGER NOT NULL DEFAULT -3',
  },
  {
    table: 'sites',
    column: 'rating_direct_threshold',
    sql: 'ALTER TABLE sites ADD COLUMN rating_direct_threshold INTEGER NOT NULL DEFAULT -5',
  },
  {
    table: 'sites',
    column: 'rating_grace_hours',
    sql: 'ALTER TABLE sites ADD COLUMN rating_grace_hours INTEGER NOT NULL DEFAULT 72',
  },
  {
    table: 'sites',
    column: 'rating_min_count',
    sql: 'ALTER TABLE sites ADD COLUMN rating_min_count INTEGER NOT NULL DEFAULT 3',
  },
  {
    table: 'pages',
    column: 'rating_sum',
    sql: 'ALTER TABLE pages ADD COLUMN rating_sum INTEGER NOT NULL DEFAULT 0',
  },
  {
    table: 'pages',
    column: 'rating_count',
    sql: 'ALTER TABLE pages ADD COLUMN rating_count INTEGER NOT NULL DEFAULT 0',
  },
  {
    table: 'pages',
    column: 'locked',
    sql: 'ALTER TABLE pages ADD COLUMN locked INTEGER NOT NULL DEFAULT 0',
  },
  {
    table: 'pages',
    column: 'locked_by',
    sql: 'ALTER TABLE pages ADD COLUMN locked_by INTEGER',
  },
  {
    table: 'pages',
    column: 'locked_at',
    sql: 'ALTER TABLE pages ADD COLUMN locked_at TEXT',
  },
  {
    table: 'pages',
    column: 'delete_after',
    sql: 'ALTER TABLE pages ADD COLUMN delete_after TEXT',
  },
  {
    table: 'pages',
    column: 'deleted_at',
    sql: 'ALTER TABLE pages ADD COLUMN deleted_at TEXT',
  },
  {
    table: 'users',
    column: 'totp_secret',
    sql: 'ALTER TABLE users ADD COLUMN totp_secret TEXT',
  },
  {
    table: 'users',
    column: 'setup_code_hash',
    sql: 'ALTER TABLE users ADD COLUMN setup_code_hash TEXT',
  },
  {
    table: 'users',
    column: 'setup_expires_at',
    sql: 'ALTER TABLE users ADD COLUMN setup_expires_at TEXT',
  },
  {
    table: 'users',
    column: 'totp_last_step',
    sql: 'ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0',
  },
  {
    table: 'users',
    column: 'failed_logins',
    sql: 'ALTER TABLE users ADD COLUMN failed_logins INTEGER NOT NULL DEFAULT 0',
  },
  {
    table: 'users',
    column: 'locked_until',
    sql: 'ALTER TABLE users ADD COLUMN locked_until TEXT',
  },
  {
    table: 'error_logs',
    column: 'kind',
    sql: "ALTER TABLE error_logs ADD COLUMN kind TEXT NOT NULL DEFAULT 'unknown'",
  },
];

async function columnsOf(table) {
  const rows = await all(`SELECT name FROM pragma_table_info('${table}')`);
  return new Set(rows.map((row) => row.name));
}

const existing = {
  users: await columnsOf('users'),
  sites: await columnsOf('sites'),
  pages: await columnsOf('pages'),
  error_logs: await columnsOf('error_logs'),
};

for (const { table, column, sql } of alterations) {
  if (existing[table].has(column)) continue;
  try {
    await db.execute(sql);
    console.log(`applied: ${sql}`);
  } catch (error) {
    if (!/duplicate column name/i.test(String(error))) throw error;
  }
}

await db.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_sites_invite ON sites(invite_code)');
await db.execute('CREATE INDEX IF NOT EXISTS idx_pages_delete_after ON pages(delete_after)');
await db.execute('CREATE INDEX IF NOT EXISTS idx_pages_site_deleted ON pages(site_id, deleted_at)');

// 论坛：允许帖子作者注销后保留内容；页面讨论每个页面只允许一条未删除线程。
const postColumns = await db.execute('PRAGMA table_info(forum_posts)');
const postUserId = postColumns.rows.find((row) => row.name === 'user_id');
if (postUserId && Number(postUserId.notnull) === 1) {
  await db.execute('ALTER TABLE forum_posts RENAME TO forum_posts_old');
  await db.execute(
    `CREATE TABLE forum_posts (
       id           INTEGER PRIMARY KEY AUTOINCREMENT,
       thread_id    INTEGER NOT NULL REFERENCES forum_threads(id),
       user_id      INTEGER REFERENCES users(id),
       content      TEXT    NOT NULL,
       content_html TEXT    NOT NULL DEFAULT '',
       reply_to_id  INTEGER REFERENCES forum_posts(id),
       created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
       deleted_at   TEXT
     )`
  );
  await db.execute(
    `INSERT INTO forum_posts (id, thread_id, user_id, content, content_html, reply_to_id, created_at, deleted_at)
     SELECT id, thread_id, user_id, content, content_html, reply_to_id, created_at, deleted_at
       FROM forum_posts_old`
  );
  await db.execute('DROP TABLE forum_posts_old');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_posts_thread ON forum_posts(thread_id, id)');
}
await db.execute(
  `UPDATE forum_threads SET deleted_at = datetime('now')
    WHERE page_id IS NOT NULL AND deleted_at IS NULL
      AND id NOT IN (
        SELECT MIN(id) FROM forum_threads
         WHERE page_id IS NOT NULL AND deleted_at IS NULL
         GROUP BY page_id
      )`
);
await db.execute(
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_threads_page_unique ON forum_threads(page_id) WHERE page_id IS NOT NULL AND deleted_at IS NULL'
);

// 老站点补默认论坛分类：页面讨论容器 + 综合讨论。
await db.execute(
  `INSERT INTO forum_categories (site_id, slug, name, is_page_discussion, sort_order)
   SELECT s.id, 'page-discussion', '页面讨论', 1, 0
     FROM sites s
    WHERE NOT EXISTS (
      SELECT 1 FROM forum_categories c
       WHERE c.site_id = s.id AND (c.slug = 'page-discussion' OR c.is_page_discussion = 1)
    )`
);
await db.execute(
  `INSERT INTO forum_categories (site_id, slug, name, is_page_discussion, sort_order)
   SELECT s.id, 'general', '综合讨论', 0, 1
     FROM sites s
    WHERE NOT EXISTS (
      SELECT 1 FROM forum_categories c WHERE c.site_id = s.id AND c.slug = 'general'
    )`
);

// 首次迁移时把已有页面灌入全文索引；之后由保存路径增量同步。
const fts = await one('SELECT COUNT(*) AS count FROM pages_fts');
if (Number(fts?.count ?? 0) === 0) {
  await db.execute(
    `INSERT INTO pages_fts (title, content, slug, site_id, page_id)
     SELECT title, content, slug, site_id, id FROM pages WHERE deleted_at IS NULL`
  );
}

console.log(`schema applied: ${statements.length} statements`);
process.exit(0);
