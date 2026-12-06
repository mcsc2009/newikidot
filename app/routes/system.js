import { Hono } from 'hono';
import { all, one } from '../lib/db.js';
import { findSite, getRole, canReadPage, effectiveRole } from '../lib/permission.js';
import { canReadCategory } from '../lib/forum.js';
import { statusView, layout } from '../views/layout.js';
import { allPagesView, recentChangesView, searchView, tagsIndexView } from '../views/system.js';
import { userProfileView } from '../views/user.js';
import { jsonExportStream, markdownExportZip } from '../lib/export.js';
import { searchPages } from '../lib/search.js';
import { atomFeed } from '../lib/feed.js';
import { rawErrors } from '../lib/error-log.js';
import { escapeHtml } from '../lib/parser/render.js';

const system = new Hono();

async function loadSite(c) {
  const site = await findSite(c.req.param('site'));
  if (!site) return null;
  const user = c.get('user');
  const role = await getRole(user, site);
  return { site, user, role, viewerRole: effectiveRole(user, site, role) };
}

function siteMissing(c) {
  return c.html(
    statusView({
      user: c.get('user'),
      code: 404,
      title: '站点不存在',
      message: '这个站点还没有被创建。',
    }),
    404
  );
}

system.get('/:site/_all', async (c) => {
  const ctx = await loadSite(c);
  if (!ctx) return siteMissing(c);
  const { site, user, viewerRole } = ctx;

  const rows = await all(
    `SELECT p.id, p.slug, p.title, p.read_role, p.updated_at, u.username AS updated_by
       FROM pages p
       LEFT JOIN users u ON u.id = p.updated_by
      WHERE p.site_id = ? AND p.deleted_at IS NULL
      ORDER BY p.title COLLATE NOCASE`,
    [site.id]
  );
  let pages = rows.filter((page) => canReadPage(viewerRole, page));

  const tagRows = await all(
    'SELECT page_id, tag FROM page_tags WHERE site_id = ? ORDER BY tag',
    [site.id]
  );
  const tagMap = new Map();
  for (const row of tagRows) {
    if (!tagMap.has(row.page_id)) tagMap.set(row.page_id, []);
    tagMap.get(row.page_id).push(row.tag);
  }

  const requested = String(c.req.query('tag') ?? '').trim().toLowerCase();
  const activeTag = /^[\p{L}\p{N}_-]{1,32}$/u.test(requested) ? requested : '';
  if (activeTag) pages = pages.filter((page) => tagMap.get(page.id)?.includes(activeTag));

  for (const page of pages) page.tags = tagMap.get(page.id) ?? [];

  return c.html(allPagesView({ user, site, pages, activeTag, total: rows.length }));
});

system.get('/:site/_search', async (c) => {
  const ctx = await loadSite(c);
  if (!ctx) return siteMissing(c);
  const { site, user, viewerRole } = ctx;

  const query = String(c.req.query('q') ?? '').trim().slice(0, 100);
  let results = [];
  if (query) {
    const rows = await searchPages(site.id, query, 50);
    results = rows.filter((page) => canReadPage(viewerRole, page));
  }

  return c.html(searchView({ user, site, query, results }));
});

system.get('/:site/_tags', async (c) => {
  const ctx = await loadSite(c);
  if (!ctx) return siteMissing(c);
  const { site, user, viewerRole } = ctx;

  const rows = await all(
    `SELECT t.tag, p.read_role
       FROM page_tags t
       JOIN pages p ON p.id = t.page_id
      WHERE t.site_id = ? AND p.deleted_at IS NULL`,
    [site.id]
  );

  const counts = new Map();
  for (const row of rows) {
    if (!canReadPage(viewerRole, row)) continue;
    counts.set(row.tag, (counts.get(row.tag) ?? 0) + 1);
  }
  const tags = [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

  return c.html(tagsIndexView({ user, site, tags }));
});

system.get('/:site/_export', async (c) => {
  const ctx = await loadSite(c);
  if (!ctx) return siteMissing(c);
  const { site, user, viewerRole } = ctx;
  if (!user) return c.redirect('/login', 303);

  const format = String(c.req.query('format') ?? 'json').toLowerCase();
  if (format === 'md' || format === 'markdown' || format === 'zip') {
    const zip = await markdownExportZip(site, viewerRole);
    return c.body(zip, 200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${site.slug}-export.zip"`,
      'Cache-Control': 'no-store',
    });
  }

  return c.body(jsonExportStream(site, viewerRole), 200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="${site.slug}-export.json"`,
    'Cache-Control': 'no-store',
  });
});

system.get('/:site/_recent', async (c) => {  const ctx = await loadSite(c);
  if (!ctx) return siteMissing(c);
  const { site, user, viewerRole } = ctx;

  const rows = await all(
    `SELECT * FROM (
       SELECT 'edit' AS kind, r.id AS event_id, r.title AS title, p.slug AS slug,
              p.read_role AS read_role, r.created_at AS created_at,
              u.username AS author, NULL AS detail
         FROM revisions r
         JOIN pages p ON p.id = r.page_id
         LEFT JOIN users u ON u.id = r.author_id
        WHERE r.site_id = ? AND p.deleted_at IS NULL
       UNION ALL
       SELECT a.kind AS kind, a.id AS event_id, a.title AS title, a.page_slug AS slug,
              a.read_role AS read_role, a.created_at AS created_at,
              u.username AS author, a.detail AS detail
         FROM site_activity a
         LEFT JOIN users u ON u.id = a.user_id
        WHERE a.site_id = ?
     )
     ORDER BY created_at DESC, event_id DESC
     LIMIT 100`,
    [site.id, site.id]
  );

  const recent = rows.filter((row) => canReadPage(viewerRole, row)).slice(0, 50);

  return c.html(recentChangesView({ user, site, recent }));
});

system.get('/:site/_user/:name', async (c) => {
  const ctx = await loadSite(c);
  if (!ctx) return siteMissing(c);
  const { site, user, viewerRole } = ctx;

  const name = String(c.req.param('name') ?? '').trim().slice(0, 64);
  const profile = await one('SELECT id, username, created_at FROM users WHERE username = ?', [name]);
  if (!profile) {
    return c.html(
      statusView({ user, code: 404, title: '用户不存在', message: '这个用户不存在。' }),
      404
    );
  }

  const revisionRows = await all(
    `SELECT r.id, r.title, r.created_at, p.slug, p.read_role
       FROM revisions r
       JOIN pages p ON p.id = r.page_id
      WHERE r.site_id = ? AND r.author_id = ? AND p.deleted_at IS NULL
      ORDER BY r.id DESC
      LIMIT 100`,
    [site.id, profile.id]
  );
  const revisions = revisionRows
    .filter((row) => canReadPage(viewerRole, row))
    .slice(0, 30);

  const postRows = await all(
    `SELECT fp.id, fp.content, fp.created_at, ft.id AS thread_id,
            ft.title AS thread_title, ft.page_id,
            c.min_read_role,
            p.slug AS page_slug, p.read_role AS page_read_role, p.deleted_at AS page_deleted
       FROM forum_posts fp
       JOIN forum_threads ft ON ft.id = fp.thread_id
       JOIN forum_categories c ON c.id = ft.category_id
       LEFT JOIN pages p ON p.id = ft.page_id
      WHERE fp.user_id = ? AND fp.deleted_at IS NULL
        AND ft.deleted_at IS NULL AND ft.site_id = ?
      ORDER BY fp.id DESC
      LIMIT 100`,
    [profile.id, site.id]
  );
  const posts = postRows
    .filter((row) => {
      if (row.page_id) {
        return Boolean(
          row.page_slug &&
            !row.page_deleted &&
            canReadPage(viewerRole, { read_role: row.page_read_role })
        );
      }
      return canReadCategory(viewerRole, { min_read_role: row.min_read_role });
    })
    .slice(0, 30);

  const ratingRows = await all(
    `SELECT pr.value, pr.updated_at, p.slug, p.title, p.read_role
       FROM page_ratings pr
       JOIN pages p ON p.id = pr.page_id
      WHERE pr.user_id = ? AND p.site_id = ? AND p.deleted_at IS NULL
      ORDER BY pr.updated_at DESC
      LIMIT 100`,
    [profile.id, site.id]
  );
  const ratings = ratingRows
    .filter((row) => canReadPage(viewerRole, row))
    .slice(0, 30);

  return c.html(
    userProfileView({ user, site, profile, revisions, posts, ratings })
  );
});

system.get('/:site/_recent.xml', async (c) => {
  const ctx = await loadSite(c);
  if (!ctx) return c.text('Not found', 404);
  const { site, viewerRole } = ctx;

  const rows = await all(
    `SELECT * FROM (
       SELECT 'edit' AS kind, r.id AS event_id, r.title AS title, p.slug AS slug,
              p.read_role AS read_role, r.created_at AS created_at,
              u.username AS author, NULL AS detail
         FROM revisions r
         JOIN pages p ON p.id = r.page_id
         LEFT JOIN users u ON u.id = r.author_id
        WHERE r.site_id = ? AND p.deleted_at IS NULL
       UNION ALL
       SELECT a.kind AS kind, a.id AS event_id, a.title AS title, a.page_slug AS slug,
              a.read_role AS read_role, a.created_at AS created_at,
              u.username AS author, a.detail AS detail
         FROM site_activity a
         LEFT JOIN users u ON u.id = a.user_id
        WHERE a.site_id = ?
     )
     ORDER BY created_at DESC, event_id DESC
     LIMIT 100`,
    [site.id, site.id]
  );
  const recent = rows.filter((row) => canReadPage(viewerRole, row)).slice(0, 50);
  const origin = new URL(c.req.url).origin;
  const labels = {
    edit: '编辑页面',
    rename: '重命名页面',
    delete: '删除页面',
    restore: '恢复页面',
    auto_delete: '低分自动删除',
  };

  const xml = atomFeed({
    title: `${site.display_name} · 最近更改`,
    id: `${origin}/${site.slug}/_recent.xml`,
    selfUrl: `${origin}/${site.slug}/_recent.xml`,
    siteUrl: `${origin}/${site.slug}`,
    updated: recent[0]?.created_at,
    entries: recent.map((row) => ({
      title: row.title,
      link: `${origin}/${site.slug}/${row.slug}`,
      id: `tag:newikidot:${site.slug}:${row.kind}:${row.event_id}`,
      updated: row.created_at,
      author: row.author,
      summary: row.detail || labels[row.kind] || row.kind,
    })),
  });

  c.header('content-type', 'application/atom+xml; charset=utf-8');
  return c.body(xml);
});

system.get('/_platform/logs', async (c) => {  const user = c.get('user');
  if (!user || Number(user.is_platform_admin) !== 1) return c.notFound();

  const rows = await rawErrors(200);
  const list = rows.length
    ? rows
        .map(
          (row) => `<tr>
      <td class="meta">${escapeHtml(row.created_at)}</td>
      <td>${escapeHtml(row.site_slug ? `/${row.site_slug}` : '全站')}</td>
      <td>${escapeHtml(row.method)} ${escapeHtml(row.path)}</td>
      <td>${escapeHtml(row.kind)}</td>
      <td><code>${escapeHtml(row.message)}</code></td>
    </tr>`
        )
        .join('')
    : '<tr><td colspan="5" class="empty">还没有错误记录。</td></tr>';

  const body = `<h1>平台错误日志</h1>
<p class="meta">仅平台管理员可见，展示原始错误信息。公开首页只显示聚合后的错误类别。</p>
<table class="data-table">
  <thead><tr><th>时间</th><th>站点</th><th>请求</th><th>类型</th><th>原文</th></tr></thead>
  <tbody>${list}</tbody>
</table>`;

  return c.html(layout({ title: '平台错误日志', body, user }));
});

export default system;
