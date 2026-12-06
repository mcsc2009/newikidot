import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, scryptSync } from 'node:crypto';
import { splitSqlStatements } from '../scripts/sql-split.js';
import { clientIp } from '../app/lib/ratelimit.js';
import { resolveDbTarget } from '../app/lib/db-target.js';

const dir = mkdtempSync(join(tmpdir(), 'newikidot-test-'));
const dbPath = join(dir, 'test.db');
process.env.TURSO_DATABASE_URL = `file:${dbPath}`;
process.env.COOKIE_SECURE = 'false';

execFileSync(process.execPath, ['scripts/migrate.js'], {
  cwd: process.cwd(),
  env: process.env,
  stdio: 'pipe',
});

const { app } = await import('../app/app.js');
const { all, one, run } = await import('../app/lib/db.js');

after(() => rmSync(dir, { recursive: true, force: true }));

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

async function addUser(username) {
  const existing = await one('SELECT id FROM users WHERE username = ?', [username]);
  if (existing) return Number(existing.id);
  const result = await run(
    'INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)',
    [username, `${username}@test.invalid`, 'salt:hash']
  );
  return Number(result.lastInsertRowid);
}

async function login(userId) {
  const token = randomBytes(24).toString('hex');
  await run(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES (?, ?, datetime('now', '+30 days'))`,
    [sha256(token), userId]
  );
  return `sid=${token}`;
}

async function addPage(siteId, slug, title, content, readRole, authorId) {
  await run(
    `INSERT INTO pages (site_id, slug, title, content, html, read_role, updated_by)
     VALUES (?, ?, ?, ?, '', ?, ?)`,
    [siteId, slug, title, content, readRole, authorId]
  );
  const page = await one('SELECT id FROM pages WHERE site_id = ? AND slug = ?', [siteId, slug]);
  await run(
    `INSERT INTO revisions (page_id, site_id, title, content, author_id)
     VALUES (?, ?, ?, ?, ?)`,
    [page.id, siteId, title, content, authorId]
  );
  return Number(page.id);
}

const csrfTokens = new Map();

async function csrfTokenFor(cookie) {
  const key = cookie || '';
  if (csrfTokens.has(key)) return csrfTokens.get(key);
  const res = await app.fetch(
    new Request('http://localhost/', { headers: cookie ? { cookie } : {} })
  );
  const lines = res.headers.getSetCookie
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie') || ''];
  let token = '';
  for (const line of lines) {
    const match = /(?:^|,\s*)csrf=([a-f0-9]{64})/.exec(line);
    if (match) {
      token = match[1];
      break;
    }
  }
  csrfTokens.set(key, token);
  return token;
}

async function api(path, { method = 'GET', cookie = '', body = null, json = false } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== null) {
    headers['content-type'] = json ? 'application/json' : 'application/x-www-form-urlencoded';
  }
  if (method !== 'GET' && method !== 'HEAD') {
    const token = await csrfTokenFor(cookie);
    if (token) {
      headers['x-csrf-token'] = token;
      headers.cookie = cookie ? `${cookie}; csrf=${token}` : `csrf=${token}`;
    }
  }
  return app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      body: body === null ? undefined : json ? JSON.stringify(body) : new URLSearchParams(body).toString(),
    })
  );
}

// ---- fixtures -------------------------------------------------------------
const ownerId = await addUser('owner');
const adminId = await addUser('admin');
const editorId = await addUser('editor');
const voter1 = await addUser('voter1');
const voter2 = await addUser('voter2');
const voter3 = await addUser('voter3');
const voter4 = await addUser('voter4');
const voter5 = await addUser('voter5');

const ownerCookie = await login(ownerId);
const adminCookie = await login(adminId);
const editorCookie = await login(editorId);
const voterCookies = await Promise.all([voter1, voter2, voter3, voter4, voter5].map(login));

await run(
  `INSERT INTO sites (slug, display_name, owner_id, invite_code, join_mode)
   VALUES ('test', 'Test Site', ?, 'secret', 'closed')`,
  [ownerId]
);
const site = await one("SELECT * FROM sites WHERE slug = 'test'");
await run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'admin')", [site.id, adminId]);
await run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'editor')", [site.id, editorId]);

await addPage(site.id, 'start', 'Start', 'welcome', 'public', ownerId);
const docId = await addPage(site.id, 'doc', 'Doc', 'doc body', 'public', editorId);
await addPage(site.id, 'secret', 'Secret', 'SECRET-CONTENT', 'member', editorId);
await addPage(site.id, 'rated', 'Rated', 'rated body', 'public', editorId);
await addPage(site.id, 'toxic', 'Toxic', 'toxic body', 'public', editorId);
await addPage(site.id, 'duepage', 'Due', 'due body', 'public', editorId);
await addPage(site.id, 'loved', 'Loved', 'loved body', 'public', editorId);
await run(
  `INSERT INTO forum_categories (site_id, slug, name, is_page_discussion, sort_order)
   VALUES (?, 'general', '综合讨论', 0, 1)`,
  [site.id]
);

// ---- page ratings ---------------------------------------------------------
test('页面评分：聚合、取消、作者不能评分、评分者接口', async () => {
  let res = await api('/api/test/doc/rate', {
    method: 'POST',
    cookie: voterCookies[0],
    body: { value: '1' },
  });
  assert.equal(res.status, 303);

  res = await api('/api/test/doc/rate', {
    method: 'POST',
    cookie: voterCookies[0],
    body: { value: '-1' },
  });
  assert.equal(res.status, 303);

  let doc = await one('SELECT rating_sum, rating_count FROM pages WHERE id = ?', [docId]);
  assert.equal(Number(doc.rating_sum), -1);
  assert.equal(Number(doc.rating_count), 1);

  res = await api('/api/test/doc/rate', {
    method: 'POST',
    cookie: editorCookie,
    body: { value: '1' },
  });
  assert.equal(res.status, 403);

  res = await api('/api/test/doc/ratings', { cookie: voterCookies[0] });
  assert.equal(res.status, 200);
  const payload = await res.json();
  assert.equal(payload.rating_sum, -1);
  assert.equal(payload.rating_count, 1);
  assert.equal(payload.down.length, 1);
  assert.equal(payload.down[0].username, 'voter1');

  res = await api('/api/test/doc/rate', {
    method: 'POST',
    cookie: voterCookies[0],
    body: { value: '0' },
  });
  assert.equal(res.status, 303);
  doc = await one('SELECT rating_sum, rating_count FROM pages WHERE id = ?', [docId]);
  assert.equal(Number(doc.rating_sum), 0);
  assert.equal(Number(doc.rating_count), 0);
});

test('评分状态机：警告 / 待删除 / 倒计时到期删除', async () => {
  await run('UPDATE sites SET rating_warn_threshold = -1, rating_pending_threshold = -2, rating_direct_threshold = -4 WHERE id = ?', [site.id]);

  for (const cookie of voterCookies.slice(0, 1)) {
    await api('/api/test/rated/rate', { method: 'POST', cookie, body: { value: '-1' } });
  }
  // 票数未达最低票数，不触发警告。
  let rated = await one("SELECT rating_sum, rating_count, delete_after FROM pages WHERE slug = 'rated'");
  assert.equal(Number(rated.rating_count), 1);
  assert.equal(rated.delete_after, null);

  for (const cookie of voterCookies.slice(1, 3)) {
    await api('/api/test/rated/rate', { method: 'POST', cookie, body: { value: '-1' } });
  }
  rated = await one("SELECT rating_sum, rating_count, delete_after FROM pages WHERE slug = 'rated'");
  assert.equal(Number(rated.rating_sum), -3);
  assert.equal(Number(rated.rating_count), 3);
  assert.ok(rated.delete_after, '应进入待删除区间并设置倒计时');

  const pageRes = await api('/test/rated');
  assert.equal(pageRes.status, 200);
  assert.match(await pageRes.text(), /待删除区间/);

  // 评分回升到警告区间，倒计时清除。
  for (const cookie of voterCookies.slice(3, 5)) {
    await api('/api/test/rated/rate', { method: 'POST', cookie, body: { value: '1' } });
  }
  rated = await one("SELECT rating_sum, delete_after FROM pages WHERE slug = 'rated'");
  assert.equal(Number(rated.rating_sum), -1);
  assert.equal(rated.delete_after, null);

  // 倒计时到期，读取时惰性删除（保持待删除区间）。
  for (const cookie of voterCookies.slice(0, 3)) {
    await api('/api/test/duepage/rate', { method: 'POST', cookie, body: { value: '-1' } });
  }
  await run("UPDATE pages SET delete_after = datetime('now', '-1 hour') WHERE slug = 'duepage'");
  const expired = await api('/test/duepage');
  assert.equal(expired.status, 410);
  assert.ok(await one("SELECT deleted_at FROM pages WHERE slug = 'duepage'"));
  assert.ok(await one("SELECT id FROM site_activity WHERE kind = 'auto_delete' AND page_slug = 'duepage'"));
});

test('评分状态机：直接删除区间立即删除，start 页受保护', async () => {
  for (const cookie of voterCookies.slice(0, 3)) {
    await api('/api/test/toxic/rate', { method: 'POST', cookie, body: { value: '-1' } });
  }
  assert.ok(await one("SELECT id FROM pages WHERE slug = 'toxic' AND deleted_at IS NULL"), '未到直接删除阈值前应保留');

  await api('/api/test/toxic/rate', {
    method: 'POST',
    cookie: voterCookies[3],
    body: { value: '-1' },
  });
  assert.ok(await one("SELECT deleted_at FROM pages WHERE slug = 'toxic'"));

  for (const cookie of voterCookies.slice(0, 3)) {
    await api('/api/test/start/rate', { method: 'POST', cookie, body: { value: '-1' } });
  }
  const start = await one("SELECT rating_sum, rating_count, delete_after FROM pages WHERE slug = 'start'");
  assert.equal(Number(start.rating_sum), -3);
  assert.equal(start.delete_after, null);
  assert.ok(await one("SELECT id FROM pages WHERE slug = 'start' AND deleted_at IS NULL"));
});

// ---- editor ratings -------------------------------------------------------
test('编辑者评分：独立计分、不能给自己或非编辑者评分', async () => {
  let res = await api('/api/test/doc/rate-editor', {
    method: 'POST',
    cookie: voterCookies[0],
    body: { editor_id: String(editorId), value: '1' },
  });
  assert.equal(res.status, 303);

  let row = await one(
    'SELECT value FROM editor_ratings WHERE page_id = ? AND editor_id = ? AND user_id = ?',
    [docId, editorId, voter1]
  );
  assert.equal(Number(row.value), 1);

  res = await api('/api/test/doc/rate-editor', {
    method: 'POST',
    cookie: editorCookie,
    body: { editor_id: String(editorId), value: '1' },
  });
  assert.equal(res.status, 403);

  res = await api('/api/test/doc/rate-editor', {
    method: 'POST',
    cookie: voterCookies[0],
    body: { editor_id: String(ownerId), value: '1' },
  });
  assert.equal(res.status, 404);

  res = await api('/test/doc');
  const html = await res.text();
  assert.match(html, /编辑者评分/);
  assert.match(html, /editor/);
});

// ---- lock -----------------------------------------------------------------
test('页面锁定：只允许站长/管理员编辑与切换', async () => {
  let res = await api('/test/doc/edit', { cookie: editorCookie });
  assert.equal(res.status, 200);

  res = await api('/api/test/doc/lock', { method: 'POST', cookie: editorCookie });
  assert.equal(res.status, 403);

  res = await api('/api/test/doc/lock', { method: 'POST', cookie: ownerCookie });
  assert.equal(res.status, 303);
  let page = await one("SELECT locked FROM pages WHERE slug = 'doc'");
  assert.equal(Number(page.locked), 1);

  res = await api('/test/doc/edit', { cookie: editorCookie });
  assert.equal(res.status, 403);

  res = await api('/api/test/doc', {
    method: 'POST',
    cookie: editorCookie,
    json: true,
    body: { title: 'Doc', content: 'hacked', read_role: 'public' },
  });
  assert.equal(res.status, 403);

  res = await api('/test/doc/edit', { cookie: adminCookie });
  assert.equal(res.status, 200);

  res = await api('/api/test/doc', {
    method: 'POST',
    cookie: adminCookie,
    json: true,
    body: { title: 'Doc', content: 'admin edit', read_role: 'public' },
  });
  assert.equal(res.status, 200);

  res = await api('/api/test/doc/lock', { method: 'POST', cookie: adminCookie });
  assert.equal(res.status, 303);
  page = await one("SELECT locked FROM pages WHERE slug = 'doc'");
  assert.equal(Number(page.locked), 0);

  res = await api('/test/doc/edit', { cookie: editorCookie });
  assert.equal(res.status, 200);
});

// ---- export ---------------------------------------------------------------
test('导出：登录要求、权限过滤、受限占位、Markdown ZIP', async () => {
  let res = await api('/test/_export?format=json');
  assert.equal(res.status, 303);

  res = await api('/test/_export?format=json', { cookie: voterCookies[0] });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.ok(json.pages.find((page) => page.slug === 'doc'));
  const secret = json.pages.find((page) => page.slug === 'secret');
  assert.deepEqual(secret, { slug: 'secret', restricted: true });
  assert.ok(!JSON.stringify(json).includes('SECRET-CONTENT'));
  assert.ok(json.site.nav_top !== undefined);

  res = await api('/test/_export?format=json', { cookie: editorCookie });
  assert.equal(res.status, 200);
  const memberJson = await res.json();
  const visibleSecret = memberJson.pages.find((page) => page.slug === 'secret');
  assert.equal(visibleSecret.title, 'Secret');
  assert.equal(visibleSecret.content, 'SECRET-CONTENT');

  res = await api('/test/_export?format=md', { cookie: editorCookie });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/zip');
  const zip = new Uint8Array(await res.arrayBuffer());
  assert.equal(zip[0], 0x50);
  assert.equal(zip[1], 0x4b);
  const text = Buffer.from(zip).toString('latin1');
  assert.ok(text.includes('pages/doc.md'));
  assert.ok(text.includes('revisions/doc/'));
});

test('ListPages：按评分排序与最低票数门槛', async () => {
  // loved 页获得 1 个正票；未评分页面应被 min_ratings 默认门槛过滤。
  await api('/api/test/loved/rate', {
    method: 'POST',
    cookie: voterCookies[0],
    body: { value: '1' },
  });

  await addPage(
    site.id,
    'listing',
    'Listing',
    '[[module ListPages order="rating_desc" limit="10"]]',
    'public',
    ownerId
  );

  const res = await api('/test/listing');
  assert.equal(res.status, 200);
  const html = await res.text();
  const lovedAt = html.indexOf('Loved');
  assert.ok(lovedAt >= 0, '带评分的页面应出现在列表里');
  assert.ok(!html.includes('>Due<'), '没有评分的页面默认不进入评分排序列表');
});

test('管理员可以完全关闭页面评分，阈值仍可配置', async () => {
  const settings = {
    enabled: '1',
    rating_warn_threshold: '-1',
    rating_pending_threshold: '-2',
    rating_direct_threshold: '-4',
    rating_grace_hours: '72',
    rating_min_count: '3',
  };

  // 不提交 ratings_enabled 即关闭评分功能。
  let res = await api('/api/test/rating-settings', {
    method: 'POST',
    cookie: ownerCookie,
    body: settings,
  });
  assert.equal(res.status, 303);
  let siteRow = await one("SELECT ratings_enabled FROM sites WHERE slug = 'test'");
  assert.equal(Number(siteRow.ratings_enabled), 0);

  res = await api('/test/doc', { cookie: ownerCookie });
  const html = await res.text();
  assert.ok(!html.includes('id="ratings"'), '关闭后页面不应显示评分区');
  assert.match(html, /本站未启用页面评分/);

  res = await api('/api/test/doc/rate', {
    method: 'POST',
    cookie: voterCookies[0],
    body: { value: '1' },
  });
  assert.equal(res.status, 403);

  res = await api('/test/_manage', { cookie: ownerCookie });
  assert.match(await res.text(), /启用页面评分/);

  // 重新开启，保留配置的阈值。
  res = await api('/api/test/rating-settings', {
    method: 'POST',
    cookie: ownerCookie,
    body: { ...settings, ratings_enabled: '1' },
  });
  assert.equal(res.status, 303);
  siteRow = await one(
    'SELECT ratings_enabled, rating_warn_threshold, rating_pending_threshold, rating_direct_threshold FROM sites WHERE slug = ?',
    ['test']
  );
  assert.equal(Number(siteRow.ratings_enabled), 1);
  assert.equal(Number(siteRow.rating_warn_threshold), -1);
  assert.equal(Number(siteRow.rating_pending_threshold), -2);
  assert.equal(Number(siteRow.rating_direct_threshold), -4);

  res = await api('/test/doc');
  assert.ok((await res.text()).includes('id="ratings"'));
});

// ---- forum / page discussion ---------------------------------------------
test('页面讨论：惰性建线程、首帖、回跳讨论入口', async () => {
  let res = await api('/test/doc/_discuss', { cookie: voterCookies[0] });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /发起讨论/);

  res = await api('/api/test/doc/_discuss/reply', {
    method: 'POST',
    cookie: voterCookies[0],
    body: { content: 'hello **forum**' },
  });
  assert.equal(res.status, 303);
  const location = res.headers.get('location');
  assert.match(location, /\/test\/_forum\/thread\/\d+/);

  const thread = await one("SELECT * FROM forum_threads WHERE page_id = ? AND deleted_at IS NULL", [
    docId,
  ]);
  assert.ok(thread);
  assert.equal(Number(thread.post_count), 1);
  const category = await one('SELECT * FROM forum_categories WHERE id = ?', [thread.category_id]);
  assert.equal(Number(category.is_page_discussion), 1);
  assert.ok(
    await one("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_threads_page_unique'"),
    '页面讨论应有唯一索引'
  );

  res = await api('/test/doc/_discuss', { cookie: voterCookies[0] });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), `/test/_forum/thread/${thread.id}`);

  res = await api(`/test/_forum/thread/${thread.id}`);
  assert.equal(res.status, 200);
  const threadHtml = await res.text();
  assert.match(threadHtml, /hello/);
  assert.match(threadHtml, /forum/);

  res = await api('/test/doc');
  assert.match(await res.text(), /讨论 \(1\)/);
});

test('独立论坛：建帖、回帖、锁定、软删', async () => {
  let res = await api('/api/test/_forum/thread', {
    method: 'POST',
    cookie: voterCookies[1],
    body: { category_slug: 'general', title: '独立帖', content: '独立正文' },
  });
  assert.equal(res.status, 303);
  const thread = await one(
    "SELECT * FROM forum_threads WHERE title = '独立帖' AND page_id IS NULL"
  );
  assert.ok(thread);
  assert.equal(Number(thread.post_count), 1);

  res = await api('/test/_forum');
  assert.equal(res.status, 200);
  const indexHtml = await res.text();
  assert.match(indexHtml, /综合讨论/);
  assert.match(indexHtml, /独立帖/);
  assert.ok(!indexHtml.includes('/test/_forum/page-discussion'), '页面讨论容器不应出现在论坛首页');

  res = await api('/test/_forum/page-discussion');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/test/_forum');

  res = await api('/test/_forum/general');
  assert.equal(res.status, 200);
  assert.match(await res.text(), /独立帖/);

  res = await api(`/api/test/_forum/thread/${thread.id}/reply`, {
    method: 'POST',
    cookie: voterCookies[2],
    body: { content: '回复内容' },
  });
  assert.equal(res.status, 303);
  let updated = await one('SELECT post_count FROM forum_threads WHERE id = ?', [thread.id]);
  assert.equal(Number(updated.post_count), 2);

  res = await api(`/api/test/_forum/thread/${thread.id}/lock`, {
    method: 'POST',
    cookie: ownerCookie,
  });
  assert.equal(res.status, 303);
  res = await api(`/api/test/_forum/thread/${thread.id}/reply`, {
    method: 'POST',
    cookie: voterCookies[3],
    body: { content: '锁定后回复' },
  });
  assert.equal(res.status, 403);
  res = await api(`/test/_forum/thread/${thread.id}`);
  assert.equal(res.status, 200);

  // 作者删除自己的帖子，帖子数回落。
  const ownPost = await one(
    'SELECT id FROM forum_posts WHERE thread_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1',
    [thread.id, voter3]
  );
  res = await api(`/api/test/_forum/post/${ownPost.id}/delete`, {
    method: 'POST',
    cookie: voterCookies[2],
  });
  assert.equal(res.status, 303);
  updated = await one('SELECT post_count FROM forum_threads WHERE id = ?', [thread.id]);
  assert.equal(Number(updated.post_count), 1);

  res = await api(`/api/test/_forum/post/${ownPost.id}/delete`, {
    method: 'POST',
    cookie: voterCookies[3],
  });
  assert.equal(res.status, 404);

  res = await api(`/api/test/_forum/thread/${thread.id}/delete`, {
    method: 'POST',
    cookie: ownerCookie,
  });
  assert.equal(res.status, 303);
  const deleted = await one('SELECT deleted_at FROM forum_threads WHERE id = ?', [thread.id]);
  assert.ok(deleted.deleted_at);
  res = await api('/test/_forum/general');
  assert.ok(!(await res.text()).includes('独立帖'));
});

test('论坛权限：页面讨论继承页面权限，分类阅读角色生效', async () => {
  let res = await api('/test/secret/_discuss', { cookie: voterCookies[0] });
  assert.equal(res.status, 403);

  res = await api('/test/secret/_discuss', { cookie: editorCookie });
  assert.equal(res.status, 200);

  await run("UPDATE forum_categories SET min_read_role = 'member' WHERE site_id = ? AND slug = 'general'", [
    site.id,
  ]);
  res = await api('/test/_forum/general');
  assert.equal(res.status, 403);
  res = await api('/test/_forum/general', { cookie: voterCookies[0] });
  assert.equal(res.status, 403);
  res = await api('/test/_forum/general', { cookie: editorCookie });
  assert.equal(res.status, 200);
  await run("UPDATE forum_categories SET min_read_role = 'reader' WHERE site_id = ? AND slug = 'general'", [
    site.id,
  ]);

  // 页面讨论只看页面权限，忽略容器分类的 min_read_role。
  const disc = await one('SELECT id, category_id FROM forum_threads WHERE page_id = ?', [docId]);
  await run("UPDATE forum_categories SET min_read_role = 'editor' WHERE id = ?", [disc.category_id]);
  res = await api(`/test/_forum/thread/${disc.id}`);
  assert.equal(res.status, 200);
  await run("UPDATE forum_categories SET min_read_role = 'reader' WHERE id = ?", [disc.category_id]);

  // 注销作者后帖子保留，显示名降级为 [已注销]。
  const discPost = await one('SELECT id FROM forum_posts WHERE thread_id = ? ORDER BY id LIMIT 1', [
    disc.id,
  ]);
  await run('UPDATE forum_posts SET user_id = NULL WHERE id = ?', [discPost.id]);
  res = await api(`/test/_forum/thread/${disc.id}`);
  assert.match(await res.text(), /\[已注销\]/);
  await run('UPDATE forum_posts SET user_id = ? WHERE id = ?', [voter1, discPost.id]);
});

test('论坛模块：ForumStart 与 ForumCategory 可嵌入页面', async () => {
  await addPage(
    site.id,
    'forummod',
    'Forum Mod',
    '[[module ForumStart]]\n\n[[module ForumCategory category="general"]]',
    'public',
    ownerId
  );
  const res = await api('/test/forummod');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /论坛/);
  assert.match(html, /综合讨论/);
});

test('编辑器预览：NewThread / join 不输出嵌套表单', async () => {
  const preview = (wikitext) =>
    api('/api/preview', {
      method: 'POST',
      cookie: editorCookie,
      json: true,
      body: { site: 'test', page: 'doc', wikitext },
    });

  let res = await preview('[[module NewThread category="general"]]');
  assert.equal(res.status, 200);
  let html = (await res.json()).html;
  assert.ok(!html.includes('<form'), '预览里不能出现表单，避免破坏外层编辑器');
  assert.match(html, /发帖表单会在页面发布后显示/);

  res = await preview('[[module join]]');
  html = (await res.json()).html;
  assert.ok(!html.includes('<form'), 'join 预览也不能输出表单');

  await addPage(site.id, 'newthreadmod', 'New Thread Mod', '[[module NewThread category="general"]]', 'public', ownerId);
  res = await api('/test/newthreadmod', { cookie: ownerCookie });
  html = await res.text();
  assert.match(html, /forum-form/, '正式页面仍应渲染发帖表单');
});

test('页面删除按钮：创建者和管理员可见，其他用户 403', async () => {
  await addPage(site.id, 'createdbyeditor', 'Created By Editor', 'creator page', 'public', editorId);

  let res = await api('/test/createdbyeditor', { cookie: editorCookie });
  let html = await res.text();
  assert.match(html, /page-action-danger/);
  res = await api('/test/createdbyeditor', { cookie: adminCookie });
  assert.match(await res.text(), /page-action-danger/);
  res = await api('/test/createdbyeditor', { cookie: voterCookies[0] });
  assert.ok(!(await res.text()).includes('page-action-danger'));

  res = await api('/api/test/createdbyeditor/delete', {
    method: 'POST',
    cookie: voterCookies[0],
    body: { confirm: 'createdbyeditor' },
  });
  assert.equal(res.status, 403);
  assert.ok(await one("SELECT id FROM pages WHERE slug = 'createdbyeditor' AND deleted_at IS NULL"));

  res = await api('/api/test/createdbyeditor/delete', {
    method: 'POST',
    cookie: editorCookie,
    body: { confirm: 'createdbyeditor' },
  });
  assert.equal(res.status, 303);
  assert.ok(await one("SELECT deleted_at FROM pages WHERE slug = 'createdbyeditor'"));
});

test('页面软删与恢复：回收站保留修订和讨论，恢复后线程回来', async () => {
  await addPage(site.id, 'trashme', 'Trash Me', 'to be trashed', 'public', ownerId);

  let res = await api('/api/test/trashme/_discuss/reply', {
    method: 'POST',
    cookie: voterCookies[0],
    body: { content: 'trash thread' },
  });
  assert.equal(res.status, 303);
  const thread = await one(
    "SELECT t.* FROM forum_threads t JOIN pages p ON p.id = t.page_id WHERE p.slug = 'trashme'"
  );
  assert.ok(thread);

  res = await api('/api/test/trashme/delete', {
    method: 'POST',
    cookie: ownerCookie,
    body: { confirm: 'trashme' },
  });
  assert.equal(res.status, 303);

  res = await api('/test/trashme');
  assert.equal(res.status, 404);
  res = await api(`/test/_forum/thread/${thread.id}`);
  assert.equal(res.status, 403);

  res = await api('/test/_manage', { cookie: ownerCookie });
  const manageHtml = await res.text();
  assert.match(manageHtml, /回收站/);
  assert.match(manageHtml, /trashme/);

  res = await api('/api/test/trashme/restore', { method: 'POST', cookie: ownerCookie });
  assert.equal(res.status, 303);

  res = await api('/test/trashme');
  assert.equal(res.status, 200);
  res = await api(`/test/_forum/thread/${thread.id}`);
  assert.equal(res.status, 200);
  const revisions = await one(
    "SELECT COUNT(*) AS count FROM revisions r JOIN pages p ON p.id = r.page_id WHERE p.slug = 'trashme'"
  );
  assert.ok(Number(revisions.count) >= 1);
});

test('错误日志：公开聚合分类、路径转义与平台管理员原文', async () => {
  await run(
    `INSERT INTO error_logs (site_slug, method, path, status, kind, message)
     VALUES ('test', 'GET', '/test/doc', 500, 'database', ?)`,
    ['D1_ERROR: boom alice@example.com token=abc']
  );
  await run(
    `INSERT INTO error_logs (site_slug, method, path, status, kind, message)
     VALUES ('test', 'GET', '/test/doc', 500, 'database', 'D1_ERROR: second')`
  );
  await run(
    `INSERT INTO error_logs (site_slug, method, path, status, kind, message)
     VALUES ('test', 'GET', ?, 500, 'render', 'TypeError: render failed')`,
    ['/test/<script>alert(1)</script>']
  );

  let res = await api('/api/error-logs');
  assert.equal(res.status, 200);
  const payload = await res.json();
  assert.ok(payload.ok);
  assert.equal(payload.window_hours, 24);
  const database = payload.errors.find((entry) => entry.kind === 'database');
  assert.equal(database.description, '数据库暂时不可用');
  assert.equal(database.count, 2);
  assert.ok(!Object.hasOwn(database, 'message'), '公开接口不返回原始错误信息');
  const render = payload.errors.find((entry) => entry.kind === 'render');
  assert.equal(render.description, '页面渲染出错');
  assert.ok(!JSON.stringify(payload).includes('alice@example.com'));

  res = await api('/');
  assert.equal(res.status, 200);
  const home = await res.text();
  assert.match(home, /错误日志/);
  assert.match(home, /数据库暂时不可用/);
  assert.match(home, /页面渲染出错/);
  assert.match(home, /最近 24 小时聚合/);
  assert.match(home, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.ok(!home.includes('<script>alert(1)</script>'));
  assert.ok(!home.includes('alice@example.com'));

  res = await api('/_platform/logs', { cookie: ownerCookie });
  assert.equal(res.status, 404);

  await run('UPDATE users SET is_platform_admin = 1 WHERE id = ?', [ownerId]);
  res = await api('/_platform/logs', { cookie: ownerCookie });
  assert.equal(res.status, 200);
  const raw = await res.text();
  assert.match(raw, /D1_ERROR/);
  assert.match(raw, /alice@example\.com/);
  await run('UPDATE users SET is_platform_admin = 0 WHERE id = ?', [ownerId]);
});

// ---- search / user profile / feeds / discovery / custom css ---------------
test('搜索：FTS5 同步、站点过滤与阅读权限过滤', async () => {
  let res = await api('/api/test/searcha', {
    method: 'POST',
    cookie: ownerCookie,
    body: {
      title: 'Search Alpha',
      content: 'unique needlealpha content',
      read_role: 'public',
      tags: '',
    },
  });
  assert.equal(res.status, 303);

  res = await api('/api/test/searchb', {
    method: 'POST',
    cookie: ownerCookie,
    body: {
      title: 'Search Beta',
      content: 'unique needlebeta content',
      read_role: 'member',
      tags: '',
    },
  });
  assert.equal(res.status, 303);

  res = await api('/test/_search?q=needlealpha');
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Search Alpha/);

  res = await api('/test/_search?q=needlebeta');
  const anonymous = await res.text();
  assert.ok(!anonymous.includes('Search Beta'), '受限页面不能出现在匿名搜索结果里');

  res = await api('/test/_search?q=needlebeta', { cookie: editorCookie });
  assert.match(await res.text(), /Search Beta/);

  res = await api('/api/test/searcha/delete', {
    method: 'POST',
    cookie: ownerCookie,
    body: { confirm: 'searcha' },
  });
  assert.equal(res.status, 303);
  res = await api('/test/_search?q=needlealpha');
  assert.ok(!(await res.text()).includes('Search Alpha'), '删除后应从全文索引移除');
});

test('用户页：聚合修订、论坛帖子与评分，并过滤受限内容', async () => {
  let res = await api('/test/_user/editor');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /editor/);
  assert.match(html, /Doc/);
  assert.ok(!html.includes('SECRET-CONTENT'), '用户页不能泄露受限页面正文');

  res = await api('/test/_user/voter1');
  assert.equal(res.status, 200);
  const voter = await res.text();
  assert.match(voter, /Doc/);
  assert.match(voter, /页面评分|-1|\+1/);

  res = await api('/test/_user/nobody');
  assert.equal(res.status, 404);
});

test('Atom：最近更改与论坛订阅源，按阅读权限过滤', async () => {
  let res = await api('/test/_recent.xml');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /application\/atom\+xml/);
  const recent = await res.text();
  assert.ok(recent.startsWith('<?xml'));
  assert.match(recent, /Doc/);
  assert.ok(!recent.includes('Secret'), '受限页面不进最近更改订阅源');

  res = await api('/test/_forum/feed.xml');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /application\/atom\+xml/);
  assert.match(await res.text(), /Doc/);
});

test('首页发现：最近活跃、最近创建、随机站点', async () => {
  const res = await api('/');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /最近活跃/);
  assert.match(html, /最近创建/);
  assert.match(html, /随机去一个站/);
  assert.match(html, /Test Site/);
});

test('站点自定义 CSS：仅本站生效并阻断标签注入', async () => {
  let res = await api('/api/test/nav', {
    method: 'POST',
    cookie: ownerCookie,
    body: {
      nav_top: '',
      nav_side: '',
      custom_css: '.custom-marker { color: red; }\n</style><script>alert(1)</script>\n@import url("https://evil.test/x.css");',
    },
  });
  assert.equal(res.status, 303);

  const siteRow = await one("SELECT custom_css FROM sites WHERE slug = 'test'");
  assert.ok(!siteRow.custom_css.includes('<script'));
  assert.ok(!siteRow.custom_css.includes('@import'));

  res = await api('/test/doc');
  assert.equal(res.status, 200);
  const pageHtml = await res.text();
  assert.match(pageHtml, /data-site="test"/);
  assert.match(pageHtml, /custom-marker/);
  assert.ok(!pageHtml.includes('<script>alert(1)</script>'));

  res = await api('/');
  assert.ok(!(await res.text()).includes('custom-marker'), '自定义 CSS 不能泄漏到全站首页');
});

test('CSRF：跨站来源与缺失 token 的写请求被拒绝，页面表单自动带 token', async () => {
  const token = await csrfTokenFor(editorCookie);

  // 跨站 Origin：即使权限足够也拒绝。
  let res = await app.fetch(
    new Request('http://localhost/api/test/doc/rate', {
      method: 'POST',
      headers: {
        cookie: `${editorCookie}; csrf=${token}`,
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://evil.example.com',
        'x-csrf-token': token,
      },
      body: 'value=1',
    })
  );
  assert.equal(res.status, 403);

  // 同源但没有 token：拒绝。
  res = await app.fetch(
    new Request('http://localhost/api/test/doc/rate', {
      method: 'POST',
      headers: {
        cookie: `${editorCookie}; csrf=${token}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'value=1',
    })
  );
  assert.equal(res.status, 403);

  // 同源 + 正确 token：放行（评分者写入返回 303）。
  res = await app.fetch(
    new Request('http://localhost/api/test/doc/rate', {
      method: 'POST',
      headers: {
        cookie: `${voterCookies[0]}; csrf=${token}`,
        'content-type': 'application/x-www-form-urlencoded',
        'x-csrf-token': token,
      },
      body: 'value=1',
    })
  );
  assert.equal(res.status, 303);

  // 页面上的 POST 表单与服务端 meta 自动注入 token。
  const page = await api('/test/doc', { cookie: editorCookie });
  const html = await page.text();
  assert.match(html, /<meta name="csrf-token" content="[a-f0-9]{64}">/);
  assert.match(html, /name="_csrf" value="[a-f0-9]{64}"/);
});

test('首页：开源链接、数据库标识与日常/错误双栏日志', async () => {
  const page = await api('/');
  assert.equal(page.status, 200);
  const html = await page.text();

  assert.match(html, /github\.com\/mcsc2009\/newikidot/);
  assert.match(html, /Apache-2\.0/);
  assert.match(html, /日常日志/);
  assert.match(html, /错误日志/);
  assert.match(html, /Hono \+ SQLite/);
  assert.ok(!html.includes('Hono + libSQL'));

  const res = await api('/api/public-activity');
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.ok(Array.isArray(data.events));
  assert.ok(data.events.length > 0);
  for (const event of data.events) {
    assert.ok(event.description);
    assert.ok(event.created_at);
    assert.ok(!event.title.includes('@'));
  }
});

test('搜索：中文与两字词不再静默失效', async () => {
  const zhId = await addPage(
    site.id,
    'zhsearch',
    '中文搜索样例',
    '权限 评分 部署 中文 过滤 分词器 SQLite',
    'public',
    editorId
  );
  const { syncPageFts } = await import('../app/lib/search.js');
  await syncPageFts(zhId);

  for (const query of ['权限', '评分', '部署', '中文', '过滤', '分词器']) {
    const res = await api(`/test/_search?q=${encodeURIComponent(query)}`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('中文搜索样例'), `查询「${query}」应命中中文页面`);
  }

  const mixed = await api(`/test/_search?q=${encodeURIComponent('权限 SQLite')}`);
  assert.ok((await mixed.text()).includes('中文搜索样例'), '中英文混合查询应同时满足');
});

test('限流：只有可信代理的转发头会被采信', () => {
  const previous = process.env.TRUSTED_PROXY;
  delete process.env.TRUSTED_PROXY;
  try {
    const ctx = (remote, headers = {}) => ({
      env: { incoming: { socket: { remoteAddress: remote } } },
      req: { header: (name) => headers[name] },
    });

    assert.equal(clientIp(ctx('203.0.113.7', { 'x-real-ip': '198.51.100.9' })), '203.0.113.7');
    assert.equal(clientIp(ctx('127.0.0.1', { 'x-real-ip': '198.51.100.9' })), '198.51.100.9');
    assert.equal(
      clientIp(ctx('::1', { 'x-forwarded-for': '1.1.1.1, 198.51.100.9' })),
      '198.51.100.9'
    );
  } finally {
    if (previous === undefined) delete process.env.TRUSTED_PROXY;
    else process.env.TRUSTED_PROXY = previous;
  }
});

test('本地 SQLite：WAL、busy_timeout 与外键已启用', async () => {
  const mode = await one('PRAGMA journal_mode');
  assert.equal(String(mode.journal_mode).toLowerCase(), 'wal');

  const timeout = await one('PRAGMA busy_timeout');
  assert.equal(Number(timeout.timeout), 5000);

  const foreignKeys = await one('PRAGMA foreign_keys');
  assert.equal(Number(foreignKeys.foreign_keys), 1);
});

test('数据库目标：file: 一律本地，残留令牌被忽略', () => {
  const local = resolveDbTarget({
    TURSO_DATABASE_URL: 'file:local.db',
    TURSO_AUTH_TOKEN: 'stale-token',
  });
  assert.equal(local.mode, 'local');
  assert.equal(local.authToken, '');
  assert.equal(local.ignoredToken, true);
  assert.equal(local.label, 'SQLite');

  const blank = resolveDbTarget({
    TURSO_DATABASE_URL: 'file:local.db',
    TURSO_AUTH_TOKEN: '   ',
  });
  assert.equal(blank.mode, 'local');
  assert.equal(blank.ignoredToken, false);

  const remote = resolveDbTarget({
    TURSO_DATABASE_URL: 'libsql://example.turso.io',
    TURSO_AUTH_TOKEN: 'token',
  });
  assert.equal(remote.mode, 'remote');
  assert.equal(remote.authToken, 'token');
  assert.equal(remote.label, 'Turso / libSQL');

  const d1 = resolveDbTarget({
    D1_ACCOUNT_ID: 'account',
    D1_DATABASE_ID: 'database',
    D1_API_TOKEN: 'token',
  });
  assert.equal(d1.mode, 'd1');
  assert.equal(d1.label, 'Cloudflare D1');

  assert.throws(() => resolveDbTarget({ D1_ACCOUNT_ID: 'account' }), /D1 配置不完整/);
});

test('本地 SQLite：残留 TURSO_AUTH_TOKEN 仍会启用 WAL 与 busy_timeout', () => {
  const dbFile = join(dir, 'stale-token.db');
  const script = `
    const { one } = await import('./app/lib/db.js');
    const mode = await one('PRAGMA journal_mode');
    const busy = await one('PRAGMA busy_timeout');
    console.log('RESULT', mode.journal_mode, busy.timeout);
  `;
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TURSO_DATABASE_URL: `file:${dbFile}`,
      TURSO_AUTH_TOKEN: 'stale-token',
    },
    encoding: 'utf8',
  });
  assert.match(stdout, /RESULT wal 5000/);
});

test('迁移 SQL 切分：注释、字符串分号与触发器保持完整', () => {
  const sql = `-- 行注释; 不切
CREATE TABLE a (v TEXT DEFAULT 'x;y');
CREATE TRIGGER t AFTER INSERT ON a BEGIN
  INSERT INTO a VALUES ('z;1');
END;
INSERT INTO a VALUES ('ok');
`;
  const parts = splitSqlStatements(sql);
  assert.equal(parts.length, 3);
  assert.match(parts[0], /^CREATE TABLE a/);
  assert.match(parts[1], /^CREATE TRIGGER t/);
  assert.match(parts[1], /END$/);
  assert.equal(parts[2], "INSERT INTO a VALUES ('ok')");
});

test('密码哈希：显式 scrypt 参数、版本前缀与旧格式兼容', async () => {
  const { hashPassword, verifyPassword, validatePassword, MAX_PASSWORD_LENGTH } =
    await import('../app/lib/auth.js');

  assert.equal(MAX_PASSWORD_LENGTH, 72);

  const stored = await hashPassword('correct horse battery');
  assert.match(stored, /^scrypt\$v1\$[0-9a-f]{32}:[0-9a-f]{128}$/);
  assert.equal(await verifyPassword('correct horse battery', stored), true);
  assert.equal(await verifyPassword('wrong password', stored), false);

  const salt = '00112233445566778899aabbccddeeff';
  const derived = scryptSync('legacy-pass', salt, 64, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  assert.equal(await verifyPassword('legacy-pass', `${salt}:${derived.toString('hex')}`), true);

  assert.equal(validatePassword('a'.repeat(72)), null);
  assert.equal(validatePassword('a'.repeat(73)), '密码长度需为 8-72 位');

  const res = await api('/api/auth/login', {
    method: 'POST',
    body: { username: 'owner', password: 'x'.repeat(73), code: '000000' },
  });
  assert.equal(res.status, 401, '超长密码应在 scrypt 之前被拒绝');
});
