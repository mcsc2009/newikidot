import { Hono } from 'hono';
import { randomBytes } from 'node:crypto';
import { db, all, one, run } from '../lib/db.js';
import { findSite, getRole, canManageRole, canReadPage, effectiveRole } from '../lib/permission.js';
import { normalizeJoinMode } from '../lib/join.js';
import { validateSiteSlug } from '../lib/reserved.js';
import { parse } from '../lib/parser/parse.js';
import { render } from '../lib/parser/render.js';
import { statusView } from '../views/layout.js';
import { homeView } from '../views/home.js';
import { siteView } from '../views/site.js';
import { ensureDefaultCategories } from '../lib/forum.js';
import { sanitizeCustomCss } from '../lib/css.js';
import { recentErrors } from '../lib/error-log.js';
import { recentActivity } from '../lib/activity-log.js';

const sites = new Hono();

const TAG_RE = /^[\p{L}\p{N}_-]{1,32}$/u;

const DEFAULT_START = `欢迎来到这个 wiki。

这里是 start 页，站点的入口。点击右下角的「编辑」可以修改它，页面内容用 [[wikitext]] 语法书写。

+ 加入这个站点

[[module join]]`;

function inviteCode() {
  return randomBytes(6).toString('hex');
}

function safeNext(raw, slug) {
  const value = String(raw ?? '');
  return value.startsWith(`/${slug}/`) ? value : `/${slug}/_manage`;
}

function withNotice(url, code) {
  return `${url}${url.includes('?') ? '&' : '?'}join=${encodeURIComponent(code)}`;
}

async function createStartPage(siteId, siteSlug, userId) {
  const html = render(await parse(DEFAULT_START, { site: siteSlug }));
  await db.batch(
    [
      {
        sql: `INSERT INTO pages (site_id, slug, title, content, html, read_role, updated_at, updated_by)
              VALUES (?, 'start', 'Start', ?, ?, 'public', datetime('now'), ?)`,
        args: [siteId, DEFAULT_START, html, userId],
      },
      {
        sql: `INSERT INTO revisions (page_id, site_id, title, content, author_id)
              SELECT id, site_id, 'Start', ?, ? FROM pages WHERE site_id = ? AND slug = 'start'`,
        args: [DEFAULT_START, userId, siteId],
      },
    ],
    'write'
  );
}

async function listSites() {
  return all(
    `SELECT s.id, s.slug, s.display_name, s.created_at,
            u.username AS owner,
            (SELECT COUNT(*) FROM pages p WHERE p.site_id = s.id AND p.deleted_at IS NULL) AS page_count
       FROM sites s
       JOIN users u ON u.id = s.owner_id
      WHERE s.status = 'active'
      ORDER BY s.created_at DESC`
  );
}

async function homeData() {
  const totals = await one(
    `SELECT (SELECT COUNT(*) FROM sites WHERE status = 'active') AS site_count,
            (SELECT COUNT(*) FROM pages WHERE deleted_at IS NULL) AS page_count`
  );
  const sites = await listSites();
  const recentActive = await all(
    `SELECT s.slug, s.display_name, MAX(a.created_at) AS last_activity
       FROM sites s
       JOIN site_activity a ON a.site_id = s.id
      WHERE s.status = 'active'
      GROUP BY s.id
      ORDER BY last_activity DESC
      LIMIT 6`
  );
  const randomSite = await one(
    "SELECT slug, display_name FROM sites WHERE status = 'active' ORDER BY RANDOM() LIMIT 1"
  );
  return {
    sites,
    siteCount: Number(totals?.site_count ?? 0),
    pageCount: Number(totals?.page_count ?? 0),
    recentActive,
    recentCreated: sites.slice(0, 6),
    randomSite,
    errors: await recentErrors(10),
    activity: await recentActivity(12),
  };
}

sites.get('/', async (c) => {
  return c.html(homeView({ user: c.get('user'), ...(await homeData()) }));
});

sites.post('/api/sites', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const body = await c.req.parseBody();
  const slug = String(body.slug ?? '').trim().toLowerCase();
  const displayName = String(body.display_name ?? '').trim();

  const error = validateSiteSlug(slug) || (!displayName ? '请填写站点名称' : null);
  if (error) {
    return c.html(homeView({ user, ...(await homeData()), error }), 400);
  }

  if (await findSite(slug)) {
    return c.html(homeView({ user, ...(await homeData()), error: '该 slug 已被占用' }), 400);
  }

  let ok = false;
  for (let attempt = 0; attempt < 3 && !ok; attempt += 1) {
    try {
      await run('INSERT INTO sites (slug, display_name, owner_id, invite_code) VALUES (?, ?, ?, ?)', [
        slug,
        displayName.slice(0, 100),
        user.id,
        inviteCode(),
      ]);
      ok = true;
    } catch (err) {
      if (!/UNIQUE/i.test(String(err))) break;
    }
  }

  if (!ok) {
    return c.html(homeView({ user, ...(await homeData()), error: '创建失败，请稍后再试' }), 400);
  }

  const created = await findSite(slug);
  if (created) {
    await createStartPage(created.id, created.slug, user.id);
    await ensureDefaultCategories(created.id);
  }

  return c.redirect(`/${slug}/start`, 303);
});

sites.post('/api/:site/join', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.redirect('/', 303);

  const body = await c.req.parseBody();
  const next = safeNext(body.next, site.slug);
  const mode = normalizeJoinMode(site.join_mode);

  const role = await getRole(user, site);
  if (role) return c.redirect(withNotice(next, 'member'), 303);
  if (mode === 'closed') return c.redirect(withNotice(next, 'closed'), 303);
  if (mode === 'public_edit') return c.redirect(withNotice(next, 'public-edit'), 303);

  if (mode === 'passcode') {
    const code = String(body.code ?? '').trim().toLowerCase();
    if (!site.invite_code || code !== String(site.invite_code).toLowerCase()) {
      return c.redirect(withNotice(next, 'bad'), 303);
    }
  }

  if (mode === 'apply') {
    const message = String(body.message ?? '').trim().slice(0, 2000);
    if (!message) return c.redirect(withNotice(next, 'apply-empty'), 303);
    const existing = await one(
      "SELECT id FROM join_requests WHERE site_id = ? AND user_id = ? AND status = 'pending'",
      [site.id, user.id]
    );
    if (existing) return c.redirect(withNotice(next, 'pending'), 303);
    await run('INSERT INTO join_requests (site_id, user_id, message) VALUES (?, ?, ?)', [
      site.id,
      user.id,
      message,
    ]);
    return c.redirect(withNotice(next, 'sent'), 303);
  }

  await run(
    `INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'editor')
     ON CONFLICT(site_id, user_id) DO NOTHING`,
    [site.id, user.id]
  );

  return c.redirect(withNotice(next, 'joined'), 303);
});

sites.post('/api/:site/join-mode', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.redirect('/', 303);

  const role = await getRole(user, site);
  if (!canManageRole(role)) {
    return c.html(
      statusView({ user, code: 403, title: '没有权限', message: '只有站长或管理员可以修改加入方式。' }),
      403
    );
  }

  const body = await c.req.parseBody();
  const mode = normalizeJoinMode(String(body.join_mode ?? ''));
  let code = site.invite_code;
  if (mode === 'passcode' && !code) {
    code = inviteCode();
  }
  await run('UPDATE sites SET join_mode = ?, invite_code = ? WHERE id = ?', [mode, code, site.id]);

  return c.redirect(`/${site.slug}/_manage`, 303);
});

sites.post('/api/:site/members/add', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.redirect('/', 303);

  const role = await getRole(user, site);
  if (!canManageRole(role)) {
    return c.html(
      statusView({ user, code: 403, title: '没有权限', message: '只有站长或管理员可以添加成员。' }),
      403
    );
  }

  const body = await c.req.parseBody();
  const username = String(body.username ?? '').trim();
  const newRole = body.role === 'admin' ? 'admin' : 'editor';

  const target = username
    ? await one('SELECT id FROM users WHERE username = ? COLLATE NOCASE', [username])
    : null;
  if (!target) return c.redirect(`/${site.slug}/_manage?members=notfound`, 303);
  if (target.id === site.owner_id) return c.redirect(`/${site.slug}/_manage?members=owner`, 303);

  await run(
    `INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)
     ON CONFLICT(site_id, user_id) DO UPDATE SET role = excluded.role`,
    [site.id, target.id, newRole]
  );

  return c.redirect(`/${site.slug}/_manage`, 303);
});

sites.post('/api/:site/members/role', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.redirect('/', 303);

  const role = await getRole(user, site);
  if (!canManageRole(role)) {
    return c.html(
      statusView({ user, code: 403, title: '没有权限', message: '只有站长或管理员可以调整成员角色。' }),
      403
    );
  }

  const body = await c.req.parseBody();
  const userId = Number.parseInt(body.user_id, 10);
  const newRole = body.role === 'admin' ? 'admin' : body.role === 'editor' ? 'editor' : null;
  if (Number.isInteger(userId) && newRole && userId !== site.owner_id) {
    await run('UPDATE site_members SET role = ? WHERE site_id = ? AND user_id = ?', [
      newRole,
      site.id,
      userId,
    ]);
  }

  return c.redirect(`/${site.slug}/_manage`, 303);
});

sites.post('/api/:site/requests/:id/approve', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.redirect('/', 303);

  const role = await getRole(user, site);
  if (!canManageRole(role)) {
    return c.html(
      statusView({ user, code: 403, title: '没有权限', message: '只有站长或管理员可以审核申请。' }),
      403
    );
  }

  const requestId = Number.parseInt(c.req.param('id'), 10);
  const request = Number.isInteger(requestId)
    ? await one(
        "SELECT id, user_id FROM join_requests WHERE id = ? AND site_id = ? AND status = 'pending'",
        [requestId, site.id]
      )
    : null;
  if (!request) return c.redirect(`/${site.slug}/_manage`, 303);

  await db.batch(
    [
      {
        sql: `INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'editor')
              ON CONFLICT(site_id, user_id) DO NOTHING`,
        args: [site.id, request.user_id],
      },
      {
        sql: `UPDATE join_requests
                 SET status = 'approved', reviewed_by = ?, reviewed_at = datetime('now')
               WHERE id = ?`,
        args: [user.id, request.id],
      },
    ],
    'write'
  );

  return c.redirect(`/${site.slug}/_manage`, 303);
});

sites.post('/api/:site/requests/:id/reject', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.redirect('/', 303);

  const role = await getRole(user, site);
  if (!canManageRole(role)) {
    return c.html(
      statusView({ user, code: 403, title: '没有权限', message: '只有站长或管理员可以审核申请。' }),
      403
    );
  }

  const requestId = Number.parseInt(c.req.param('id'), 10);
  if (Number.isInteger(requestId)) {
    await run(
      `UPDATE join_requests
          SET status = 'rejected', reviewed_by = ?, reviewed_at = datetime('now')
        WHERE id = ? AND site_id = ? AND status = 'pending'`,
      [user.id, requestId, site.id]
    );
  }

  return c.redirect(`/${site.slug}/_manage`, 303);
});

sites.post('/api/:site/members/remove', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.redirect('/', 303);

  const role = await getRole(user, site);
  if (!canManageRole(role)) {
    return c.html(
      statusView({ user, code: 403, title: '没有权限', message: '只有站长或管理员可以移除成员。' }),
      403
    );
  }

  const body = await c.req.parseBody();
  const userId = Number.parseInt(body.user_id, 10);
  if (Number.isInteger(userId)) {
    await run('DELETE FROM site_members WHERE site_id = ? AND user_id = ?', [site.id, userId]);
  }

  return c.redirect(`/${site.slug}`, 303);
});

sites.post('/api/:site/rating-settings', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.redirect('/', 303);

  const role = await getRole(user, site);
  if (!canManageRole(role)) {
    return c.html(
      statusView({ user, code: 403, title: '没有权限', message: '只有站长或管理员可以修改评分规则。' }),
      403
    );
  }

  const body = await c.req.parseBody();
  const ratingsEnabled = body.ratings_enabled ? 1 : 0;
  const enabled = body.enabled ? 1 : 0;
  const warn = Number.parseInt(body.rating_warn_threshold, 10);
  const pending = Number.parseInt(body.rating_pending_threshold, 10);
  const direct = Number.parseInt(body.rating_direct_threshold, 10);
  const grace = Number.parseInt(body.rating_grace_hours, 10);
  const minCount = Number.parseInt(body.rating_min_count, 10);

  if (
    !Number.isInteger(warn) ||
    !Number.isInteger(pending) ||
    !Number.isInteger(direct) ||
    !(direct < pending && pending < warn && warn <= 0 && direct <= -1)
  ) {
    return c.html(
      statusView({
        user,
        code: 400,
        title: '评分区间不合法',
        message: '需要满足：直接删除 < 待删除 < 警告 ≤ 0，且直接删除至少为 -1。',
      }),
      400
    );
  }
  if (!Number.isInteger(grace) || grace < 1 || grace > 8760) {
    return c.html(
      statusView({ user, code: 400, title: '倒计时不合法', message: '倒计时需为 1-8760 小时。' }),
      400
    );
  }
  if (!Number.isInteger(minCount) || minCount < 0 || minCount > 1000) {
    return c.html(
      statusView({ user, code: 400, title: '票数门槛不合法', message: '最低票数需为 0-1000。' }),
      400
    );
  }

  await run(
    `UPDATE sites
        SET ratings_enabled = ?, rating_rules_enabled = ?, rating_warn_threshold = ?,
            rating_pending_threshold = ?, rating_direct_threshold = ?,
            rating_grace_hours = ?, rating_min_count = ?
      WHERE id = ?`,
    [ratingsEnabled, enabled, warn, pending, direct, grace, minCount, site.id]
  );

  return c.redirect(`/${site.slug}/_manage`, 303);
});

sites.post('/api/:site/nav', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.redirect('/', 303);

  const role = await getRole(user, site);
  if (!canManageRole(role)) {
    return c.html(
      statusView({ user, code: 403, title: '没有权限', message: '只有站长或管理员可以修改导航。' }),
      403
    );
  }

  const body = await c.req.parseBody();
  const navTop = String(body.nav_top ?? '').slice(0, 20000);
  const navSide = String(body.nav_side ?? '').slice(0, 20000);
  const customCss = sanitizeCustomCss(body.custom_css);
  await run('UPDATE sites SET nav_top = ?, nav_side = ?, custom_css = ? WHERE id = ?', [
    navTop,
    navSide,
    customCss,
    site.id,
  ]);

  return c.redirect(`/${site.slug}/_manage`, 303);
});

sites.post('/api/:site/transfer', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.redirect('/', 303);

  const role = await getRole(user, site);
  if (role !== 'owner') {
    return c.html(
      statusView({ user, code: 403, title: '没有权限', message: '只有站长可以转让站长。' }),
      403
    );
  }

  const body = await c.req.parseBody();
  if (String(body.confirm ?? '').trim() !== site.slug) {
    return c.html(
      statusView({
        user,
        code: 400,
        title: '确认不匹配',
        message: `请在确认框里输入站点 slug：${site.slug}`,
      }),
      400
    );
  }

  const userId = Number.parseInt(body.user_id, 10);
  const target = Number.isInteger(userId)
    ? await one('SELECT user_id FROM site_members WHERE site_id = ? AND user_id = ?', [
        site.id,
        userId,
      ])
    : null;
  if (!target || target.user_id === site.owner_id) {
    return c.html(
      statusView({
        user,
        code: 400,
        title: '不能转让',
        message: '新站长必须是这个站点的现有成员。',
      }),
      400
    );
  }

  await db.batch(
    [
      { sql: 'UPDATE sites SET owner_id = ? WHERE id = ?', args: [target.user_id, site.id] },
      {
        sql: 'DELETE FROM site_members WHERE site_id = ? AND user_id = ?',
        args: [site.id, target.user_id],
      },
      {
        sql: 'DELETE FROM site_members WHERE site_id = ? AND user_id = ?',
        args: [site.id, user.id],
      },
    ],
    'write'
  );

  return c.redirect(`/${site.slug}/_manage`, 303);
});

sites.post('/api/:site/delete', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.redirect('/', 303);

  const role = await getRole(user, site);
  if (role !== 'owner') {
    return c.html(
      statusView({ user, code: 403, title: '没有权限', message: '只有站长可以删除这个维基。' }),
      403
    );
  }

  const body = await c.req.parseBody();
  if (String(body.confirm ?? '').trim() !== site.slug) {
    return c.html(
      statusView({
        user,
        code: 400,
        title: '确认不匹配',
        message: `请在确认框里输入站点 slug：${site.slug}`,
      }),
      400
    );
  }

  await db.batch(
    [
      {
        sql: 'DELETE FROM forum_posts WHERE thread_id IN (SELECT id FROM forum_threads WHERE site_id = ?)',
        args: [site.id],
      },
      { sql: 'DELETE FROM forum_threads WHERE site_id = ?', args: [site.id] },
      { sql: 'DELETE FROM forum_categories WHERE site_id = ?', args: [site.id] },
      {
        sql: 'DELETE FROM pages_fts WHERE page_id IN (SELECT id FROM pages WHERE site_id = ?)',
        args: [site.id],
      },
      { sql: 'DELETE FROM page_tags WHERE site_id = ?', args: [site.id] },
      { sql: 'DELETE FROM revisions WHERE site_id = ?', args: [site.id] },
      { sql: 'DELETE FROM redirects WHERE site_id = ?', args: [site.id] },
      { sql: 'DELETE FROM pages WHERE site_id = ?', args: [site.id] },
      { sql: 'DELETE FROM join_requests WHERE site_id = ?', args: [site.id] },
      { sql: 'DELETE FROM site_activity WHERE site_id = ?', args: [site.id] },
      { sql: 'DELETE FROM site_members WHERE site_id = ?', args: [site.id] },
      { sql: 'DELETE FROM sites WHERE id = ?', args: [site.id] },
    ],
    'write'
  );

  return c.redirect('/', 303);
});

sites.get('/:site/_manage', async (c) => {
  const user = c.get('user');
  const site = await findSite(c.req.param('site'));
  if (!site) {
    return c.html(
      statusView({
        user,
        code: 404,
        title: '站点不存在',
        message: '这个站点还没有被创建。',
      }),
      404
    );
  }

  const role = await getRole(user, site);
  const viewRole = effectiveRole(user, site, role);
  const canManage = canManageRole(role);
  const joinMode = normalizeJoinMode(site.join_mode);

  let invite = site.invite_code;
  if (canManage && joinMode === 'passcode' && !invite) {
    invite = inviteCode();
    await run('UPDATE sites SET invite_code = ? WHERE id = ?', [invite, site.id]);
    site.invite_code = invite;
  }

  const pageRows = await all(
    `SELECT p.id, p.slug, p.title, p.read_role, p.updated_at, p.locked, u.username AS updated_by
       FROM pages p
       LEFT JOIN users u ON u.id = p.updated_by
      WHERE p.site_id = ? AND p.deleted_at IS NULL
      ORDER BY p.title COLLATE NOCASE`,
    [site.id]
  );

  const deletedRows = canManage
    ? await all(
        `SELECT p.id, p.slug, p.title, p.deleted_at
           FROM pages p
          WHERE p.site_id = ? AND p.deleted_at IS NOT NULL
          ORDER BY p.deleted_at DESC`,
        [site.id]
      )
    : [];

  const tagRows = await all('SELECT page_id, tag FROM page_tags WHERE site_id = ? ORDER BY tag', [
    site.id,
  ]);
  const tagMap = new Map();
  for (const row of tagRows) {
    if (!tagMap.has(row.page_id)) tagMap.set(row.page_id, []);
    tagMap.get(row.page_id).push(row.tag);
  }

  let pages = pageRows.filter((page) => canReadPage(viewRole, page));
  for (const page of pages) page.tags = tagMap.get(page.id) ?? [];

  const counts = new Map();
  for (const page of pages) {
    for (const tag of page.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const tagCloud = [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

  const requestedTag = String(c.req.query('tag') ?? '').trim().toLowerCase();
  const activeTag = TAG_RE.test(requestedTag) ? requestedTag : '';
  if (activeTag) pages = pages.filter((page) => page.tags.includes(activeTag));

  const recentRows = await all(
    `SELECT r.title, r.created_at, p.slug, p.read_role, u.username AS author
       FROM revisions r
       JOIN pages p ON p.id = r.page_id
       LEFT JOIN users u ON u.id = r.author_id
      WHERE r.site_id = ? AND p.deleted_at IS NULL
      ORDER BY r.id DESC
      LIMIT 10`,
    [site.id]
  );
  const recent = recentRows.filter((row) => canReadPage(viewRole, row));

  const owner = await one('SELECT username FROM users WHERE id = ?', [site.owner_id]);
  const members = await all(
    `SELECT u.id, u.username, m.role, m.created_at
       FROM site_members m
       JOIN users u ON u.id = m.user_id
      WHERE m.site_id = ?
      ORDER BY m.created_at`,
    [site.id]
  );

  const pendingRequests = canManage
    ? await all(
        `SELECT r.id, r.message, r.created_at, u.username
           FROM join_requests r
           JOIN users u ON u.id = r.user_id
          WHERE r.site_id = ? AND r.status = 'pending'
          ORDER BY r.id`,
        [site.id]
      )
    : [];

  const joinPending =
    user && !role && joinMode === 'apply'
      ? Boolean(
          await one(
            "SELECT id FROM join_requests WHERE site_id = ? AND user_id = ? AND status = 'pending'",
            [site.id, user.id]
          )
        )
      : false;

  const memberError =
    c.req.query('members') === 'notfound'
      ? '找不到这个用户。'
      : c.req.query('members') === 'owner'
        ? '站长已经在管理团队里。'
        : null;

  return c.html(
    siteView({
      user,
      site: { ...site, owner: owner?.username ?? '', join_mode: joinMode },
      pages,
      deletedPages: deletedRows,
      tags: tagCloud,
      activeTag,
      recent,
      role,
      canManage,
      members,
      inviteCode: canManage && joinMode === 'passcode' ? invite : null,
      pendingRequests,
      memberError,
      joinNotice: c.req.query('join') ?? null,
      joinPending,
    })
  );
});

sites.get('/:site', async (c) => {
  const user = c.get('user');
  const site = await findSite(c.req.param('site'));
  if (!site) {
    return c.html(
      statusView({
        user,
        code: 404,
        title: '站点不存在',
        message: '这个站点还没有被创建。',
      }),
      404
    );
  }
  return c.redirect(`/${site.slug}/start`, 302);
});

export default sites;
