import { Hono } from 'hono';
import { db, all, one } from '../lib/db.js';
import {
  findSite,
  getRole,
  canEditRole,
  canManageRole,
  canEditPage,
  canReadPage,
  effectiveRole,
} from '../lib/permission.js';
import { applyPageRating, ratingStateFor } from '../lib/ratings.js';
import { pageDiscussionCount } from '../lib/forum.js';
import { validatePageSlug } from '../lib/reserved.js';
import { parse } from '../lib/parser/parse.js';
import { render } from '../lib/parser/render.js';
import { diffLines } from '../lib/diff.js';
import { statusView } from '../views/layout.js';
import { pageView } from '../views/page.js';
import { editView } from '../views/edit.js';
import { historyView } from '../views/history.js';
import { revisionView } from '../views/revision.js';
import { sourceView } from '../views/source.js';
import { tagsView } from '../views/tags.js';
import { resolveContentModules } from '../lib/modules.js';

const pages = new Hono();

const MAX_CONTENT = 200_000;
const READ_ROLES = new Set(['public', 'member', 'editor']);
const TAG_RE = /^[\p{L}\p{N}_-]{1,32}$/u;

function pageSlug(c) {
  const raw = c.req.param('page') ?? '';
  let value = raw;
  try {
    value = decodeURIComponent(raw);
  } catch {
    // 保持原样
  }
  return value.trim().toLowerCase();
}

async function loadPage(site, slug) {
  return one(
    `SELECT p.*, u.username AS updated_by_name,
            (SELECT group_concat(tag, ',')
               FROM (SELECT tag FROM page_tags WHERE page_id = p.id ORDER BY tag)) AS tag_list
       FROM pages p
       LEFT JOIN users u ON u.id = p.updated_by
      WHERE p.site_id = ? AND p.slug = ? AND p.deleted_at IS NULL`,
    [site.id, slug]
  );
}

async function loadDeletedPage(site, slug) {
  return one('SELECT * FROM pages WHERE site_id = ? AND slug = ? AND deleted_at IS NOT NULL', [
    site.id,
    slug,
  ]);
}

async function isPageCreator(pageId, userId) {
  const row = await one(
    'SELECT author_id FROM revisions WHERE page_id = ? ORDER BY id ASC LIMIT 1',
    [pageId]
  );
  return Boolean(row) && Number(row.author_id) === Number(userId);
}

async function loadAnyPage(site, slug) {
  return one('SELECT * FROM pages WHERE site_id = ? AND slug = ?', [site.id, slug]);
}

function splitTags(page) {
  return page.tag_list ? String(page.tag_list).split(',').filter(Boolean) : [];
}

// 含 wikitext 链接、include 或 module 的页面需要动态渲染：
// 红蓝链依赖目标页面当前状态，include / module 依赖当前读者。
function needsDynamicRender(content) {
  return String(content).includes('[[');
}

// 先按 slug 查页面，找不到再沿 redirects 链最多追 10 跳。
async function resolvePage(site, slug) {
  const direct = await loadPage(site, slug);
  if (direct) return { page: direct, canonicalSlug: slug };

  let current = slug;
  for (let depth = 0; depth < 10; depth += 1) {
    const redirect = await one('SELECT to_slug FROM redirects WHERE site_id = ? AND from_slug = ?', [
      site.id,
      current,
    ]);
    if (!redirect || !redirect.to_slug || redirect.to_slug === current) return {};
    current = redirect.to_slug;
    const page = await loadPage(site, current);
    if (page) return { page, canonicalSlug: current };
  }
  return {};
}

function normalizeTags(input) {
  const raw = Array.isArray(input) ? input : String(input ?? '').split(',');
  const seen = new Set();
  const tags = [];
  for (const value of raw) {
    const tag = String(value ?? '').trim().toLowerCase();
    if (!tag || !TAG_RE.test(tag) || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length >= 20) break;
  }
  return tags;
}

function includeResolver(site, role) {
  return async (slug) => {
    const { page: target } = await resolvePage(site, slug);
    if (!target || !canReadPage(role, target)) return null;
    return target.content;
  };
}

function siteMissing(c) {
  const user = c.get('user');
  return c.html(
    statusView({ user, code: 404, title: '站点不存在', message: '这个站点还没有被创建。' }),
    404
  );
}

function notFoundPage(c, site, slug, role) {
  const user = c.get('user');
  const extra = canEditRole(role)
    ? `<p><a href="/${site.slug}/${slug}/edit">创建这个页面</a></p>`
    : '';
  return c.html(
    statusView({
      user,
      code: 404,
      title: '页面不存在',
      message: `站点「${site.display_name}」下还没有 ${slug} 这个页面。`,
      extra,
    }),
    404
  );
}

function forbiddenPage(c, message = '你没有权限查看这个页面。') {
  const user = c.get('user');
  const extra = user ? '' : '<p><a href="/login">登录</a>后再试。</p>';
  return c.html(statusView({ user, code: 403, title: '没有权限', message, extra }), 403);
}

function autoDeletedPage(c, site, slug) {
  return c.html(
    statusView({
      user: c.get('user'),
      code: 410,
      title: '页面已被自动删除',
      message: `页面 ${slug} 的评分跌入了直接删除区间，已被系统删除。`,
    }),
    410
  );
}

function ratingValue(raw) {
  const value = Number.parseInt(raw, 10);
  return value === 1 || value === -1 || value === 0 ? value : null;
}

function ratingsDisabled(site) {
  return Number(site?.ratings_enabled ?? 1) !== 1;
}

async function recomputePageRating(pageId) {
  const row = await one(
    'SELECT COALESCE(SUM(value), 0) AS total, COUNT(*) AS count FROM page_ratings WHERE page_id = ?',
    [pageId]
  );
  return { sum: Number(row?.total ?? 0), count: Number(row?.count ?? 0) };
}

async function loadRatingContext(site, page, user, role) {
  const state = ratingStateFor(site, page.rating_sum, page.rating_count);
  const context = {
    sum: Number(page.rating_sum ?? 0),
    count: Number(page.rating_count ?? 0),
    state,
    deleteAfter: page.delete_after,
    mine: 0,
    raters: [],
    editors: [],
    authored: false,
    canManage: canManageRole(role),
  };

  const editorRows = await all(
    `SELECT DISTINCT u.id, u.username
       FROM revisions r
       JOIN users u ON u.id = r.author_id
      WHERE r.page_id = ?
      ORDER BY u.username`,
    [page.id]
  );
  const editorTotals = await all(
    `SELECT editor_id, SUM(value) AS total, COUNT(*) AS count
       FROM editor_ratings
      WHERE page_id = ?
      GROUP BY editor_id`,
    [page.id]
  );
  const totals = new Map(editorTotals.map((row) => [row.editor_id, row]));
  context.editors = editorRows.map((row) => ({
    id: row.id,
    username: row.username,
    total: Number(totals.get(row.id)?.total ?? 0),
    count: Number(totals.get(row.id)?.count ?? 0),
    mine: 0,
  }));

  if (user) {
    const mine = await one('SELECT value FROM page_ratings WHERE page_id = ? AND user_id = ?', [
      page.id,
      user.id,
    ]);
    context.mine = mine?.value ?? 0;

    const raters = await all(
      `SELECT u.username, r.value, r.updated_at
         FROM page_ratings r
         JOIN users u ON u.id = r.user_id
        WHERE r.page_id = ?
        ORDER BY r.updated_at DESC
        LIMIT 50`,
      [page.id]
    );
    context.raters = raters;

    const editorMine = await all(
      'SELECT editor_id, value FROM editor_ratings WHERE page_id = ? AND user_id = ?',
      [page.id, user.id]
    );
    const mineMap = new Map(editorMine.map((row) => [row.editor_id, row.value]));

    context.authored = Boolean(
      await one('SELECT id FROM revisions WHERE page_id = ? AND author_id = ? LIMIT 1', [
        page.id,
        user.id,
      ])
    );
    context.editors = editorRows.map((row) => ({
      id: row.id,
      username: row.username,
      total: Number(totals.get(row.id)?.total ?? 0),
      count: Number(totals.get(row.id)?.count ?? 0),
      mine: mineMap.get(row.id) ?? 0,
    }));
  }
  return context;
}

pages.get('/:site/:page/history/:revId', async (c) => {
  const user = c.get('user');
  const site = await findSite(c.req.param('site'));
  if (!site) return siteMissing(c);

  const slug = pageSlug(c);
  const { page, canonicalSlug } = await resolvePage(site, slug);
  if (!page) return notFoundPage(c, site, slug, await getRole(user, site));
  if (canonicalSlug !== slug) {
    return c.redirect(`/${site.slug}/${canonicalSlug}/history/${c.req.param('revId')}`, 302);
  }

  const role = await getRole(user, site);
  const viewRole = effectiveRole(user, site, role);
  if (!canReadPage(viewRole, page)) return forbiddenPage(c);

  const revisionId = Number.parseInt(c.req.param('revId'), 10);
  if (!Number.isInteger(revisionId)) return notFoundPage(c, site, slug, role);

  const revision = await one(
    `SELECT r.*, u.username AS author
       FROM revisions r
       LEFT JOIN users u ON u.id = r.author_id
      WHERE r.id = ? AND r.page_id = ?`,
    [revisionId, page.id]
  );
  if (!revision) return notFoundPage(c, site, slug, role);

  const diff = diffLines(revision.content, page.content);

  return c.html(
    revisionView({
      user,
      site,
      page,
      revision,
      diff,
      canEdit: canEditRole(viewRole),
    })
  );
});

pages.get('/:site/:page/history', async (c) => {
  const user = c.get('user');
  const site = await findSite(c.req.param('site'));
  if (!site) return siteMissing(c);

  const slug = pageSlug(c);
  const { page, canonicalSlug } = await resolvePage(site, slug);
  if (!page) return notFoundPage(c, site, slug, await getRole(user, site));
  if (canonicalSlug !== slug) {
    return c.redirect(`/${site.slug}/${canonicalSlug}/history`, 302);
  }

  const viewRole = effectiveRole(user, site, await getRole(user, site));
  if (!canReadPage(viewRole, page)) return forbiddenPage(c);

  const revisions = await all(
    `SELECT r.id, r.title, r.created_at, u.username AS author
       FROM revisions r
       LEFT JOIN users u ON u.id = r.author_id
      WHERE r.page_id = ?
      ORDER BY r.id DESC
      LIMIT 100`,
    [page.id]
  );

  return c.html(historyView({ user, site, page, revisions, canEdit: canEditRole(viewRole) }));
});

pages.get('/:site/:page/source', async (c) => {
  const user = c.get('user');
  const site = await findSite(c.req.param('site'));
  if (!site) return siteMissing(c);

  const slug = pageSlug(c);
  const { page, canonicalSlug } = await resolvePage(site, slug);
  if (!page) return notFoundPage(c, site, slug, await getRole(user, site));
  if (canonicalSlug !== slug) {
    return c.redirect(`/${site.slug}/${canonicalSlug}/source`, 302);
  }

  const viewRole = effectiveRole(user, site, await getRole(user, site));
  if (!canReadPage(viewRole, page)) return forbiddenPage(c);

  return c.html(sourceView({ user, site, page }));
});

pages.get('/:site/:page/tags', async (c) => {
  const user = c.get('user');
  const site = await findSite(c.req.param('site'));
  if (!site) return siteMissing(c);

  const slug = pageSlug(c);
  const { page, canonicalSlug } = await resolvePage(site, slug);
  if (!page) return notFoundPage(c, site, slug, await getRole(user, site));
  if (canonicalSlug !== slug) {
    return c.redirect(`/${site.slug}/${canonicalSlug}/tags`, 302);
  }

  const viewRole = effectiveRole(user, site, await getRole(user, site));
  if (!canReadPage(viewRole, page)) return forbiddenPage(c);

  const tags = splitTags(page);

  return c.html(
    tagsView({
      user,
      site,
      page,
      tags,
      canEdit: canEditRole(viewRole),
    })
  );
});

pages.get('/:site/:page/edit', async (c) => {
  const user = c.get('user');
  const site = await findSite(c.req.param('site'));
  if (!site) return siteMissing(c);
  if (!user) return c.redirect('/login', 303);

  const role = await getRole(user, site);
  const viewRole = effectiveRole(user, site, role);
  if (!canEditRole(viewRole)) {
    return c.html(
      statusView({
        user,
        code: 403,
        title: '没有权限',
        message: '只有站长、管理员或编辑者可以编辑这个站点。',
      }),
      403
    );
  }

  const slug = pageSlug(c);
  if (validatePageSlug(slug)) {
    return c.html(
      statusView({ user, code: 404, title: '页面不存在', message: '页面 slug 不合法。' }),
      404
    );
  }

  const { page: existing, canonicalSlug } = await resolvePage(site, slug);
  if (existing && canonicalSlug !== slug) {
    return c.redirect(`/${site.slug}/${canonicalSlug}/edit`, 302);
  }
  if (!existing) {
    const removed = await loadDeletedPage(site, slug);
    if (removed) {
      return c.html(
        statusView({
          user,
          code: 410,
          title: '页面已删除',
          message: '这个页面在回收站里，恢复后才能编辑。',
          extra: canManageRole(role)
            ? `<p><a href="/${site.slug}/_manage">到管理页恢复</a></p>`
            : '',
        }),
        410
      );
    }
  }
  if (existing && !canEditPage(viewRole, existing)) {
    return c.html(
      statusView({
        user,
        code: 403,
        title: '页面已锁定',
        message: '这个页面已被锁定，只有站长或管理员可以编辑。',
      }),
      403
    );
  }

  const page = existing ?? { slug, title: slug, content: '', read_role: 'public' };
  const tags = existing ? splitTags(existing) : [];

  return c.html(
    editView({
      user,
      site,
      page,
      tags: tags.join(', '),
      isNew: !existing,
      canDelete: Boolean(existing) && canManageRole(role),
      canManage: canManageRole(role),
      locked: Boolean(existing?.locked),
    })
  );
});

pages.get('/:site/:page', async (c) => {
  const user = c.get('user');
  const site = await findSite(c.req.param('site'));
  if (!site) return siteMissing(c);

  const slug = pageSlug(c);
  const { page, canonicalSlug } = await resolvePage(site, slug);
  if (!page) return notFoundPage(c, site, slug, await getRole(user, site));
  if (canonicalSlug !== slug) {
    return c.redirect(`/${site.slug}/${canonicalSlug}`, 302);
  }

  const role = await getRole(user, site);
  const viewRole = effectiveRole(user, site, role);
  if (!canReadPage(viewRole, page)) return forbiddenPage(c);

  // 评分规则的惰性执行：到期、警告区间变化都在读取时落实。
  const livePage = await applyPageRating(site, page);
  if (!livePage) return autoDeletedPage(c, site, page.slug);

  const tags = splitTags(livePage);

  // 含 include / module 的页面按当前读者动态渲染，避免把受限内容或加入入口写进缓存 HTML。
  let html = livePage.html;
  if (needsDynamicRender(livePage.content)) {
    let joinPending = false;
    if (user && !role) {
      joinPending = Boolean(
        await one(
          "SELECT id FROM join_requests WHERE site_id = ? AND user_id = ? AND status = 'pending'",
          [site.id, user.id]
        )
      );
    }
    const ast = await parse(livePage.content, {
      site: site.slug,
      visited: new Set([livePage.slug]),
      getPageContent: includeResolver(site, viewRole),
    });
    await resolveContentModules(ast, {
      site,
      user,
      role,
      viewerRole: viewRole,
      joinPending,
      notice: c.req.query('join') ?? null,
      next: `/${site.slug}/${livePage.slug}`,
    });
    html = render(ast);
  }

  const ratingsEnabled = Number(site.ratings_enabled ?? 1) === 1;
  const rating = ratingsEnabled ? await loadRatingContext(site, livePage, user, role) : null;
  const discussionCount = await pageDiscussionCount(site.id, livePage.id);
  const canManage = canManageRole(role);
  const canDelete =
    Boolean(user) &&
    livePage.slug !== 'start' &&
    (canManage || (await isPageCreator(livePage.id, user.id)));

  return c.html(
    pageView({
      user,
      site,
      page: { ...livePage, html },
      tags,
      rating,
      ratingsEnabled,
      discussionCount,
      canEdit: canEditPage(viewRole, livePage),
      canManage,
      canDelete,
    })
  );
});

pages.post('/api/:site/:page/rollback', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ ok: false, error: '请先登录' }, 401);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.json({ ok: false, error: '站点不存在' }, 404);
  const role = await getRole(user, site);
  const viewRole = effectiveRole(user, site, role);
  if (!canEditRole(viewRole)) return c.json({ ok: false, error: '没有编辑权限' }, 403);

  const slug = pageSlug(c);
  const page = await loadPage(site, slug);
  if (!page) return c.json({ ok: false, error: '页面不存在' }, 404);
  if (!canEditPage(viewRole, page)) {
    return c.json({ ok: false, error: '页面已锁定，只有站长或管理员可以编辑' }, 403);
  }

  const isJson = (c.req.header('content-type') || '').includes('application/json');
  const body = isJson ? await c.req.json().catch(() => ({})) : await c.req.parseBody();
  const revisionId = Number.parseInt(body.revision_id, 10);
  if (!Number.isInteger(revisionId)) {
    return c.json({ ok: false, error: '修订版本不合法' }, 400);
  }

  const revision = await one('SELECT title, content FROM revisions WHERE id = ? AND page_id = ?', [
    revisionId,
    page.id,
  ]);
  if (!revision) return c.json({ ok: false, error: '修订版本不存在' }, 404);

  const html = render(
    await parse(revision.content, {
      site: site.slug,
      visited: new Set([page.slug]),
      getPageContent: includeResolver(site, viewRole),
    })
  );

  await db.batch(
    [
      {
        sql: `UPDATE pages SET title = ?, content = ?, html = ?, updated_at = datetime('now'), updated_by = ?
               WHERE id = ?`,
        args: [revision.title, revision.content, html, user.id, page.id],
      },
      {
        sql: `INSERT INTO revisions (page_id, site_id, title, content, author_id)
              VALUES (?, ?, ?, ?, ?)`,
        args: [page.id, site.id, revision.title, revision.content, user.id],
      },
      { sql: 'DELETE FROM pages_fts WHERE page_id = ?', args: [page.id] },
      {
        sql: `INSERT INTO pages_fts (title, content, slug, site_id, page_id)
              SELECT title, content, slug, site_id, id FROM pages
               WHERE id = ? AND deleted_at IS NULL`,
        args: [page.id],
      },
    ],
    'write'
  );

  const url = `/${site.slug}/${page.slug}`;
  if (isJson) return c.json({ ok: true, url });
  return c.redirect(url, 303);
});

pages.post('/api/:site/:page', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ ok: false, error: '请先登录' }, 401);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.json({ ok: false, error: '站点不存在' }, 404);

  const role = await getRole(user, site);
  const viewRole = effectiveRole(user, site, role);
  if (!canEditRole(viewRole)) return c.json({ ok: false, error: '没有编辑权限' }, 403);

  const slug = pageSlug(c);
  const slugError = validatePageSlug(slug);
  if (slugError) return c.json({ ok: false, error: slugError }, 400);

  const isJson = (c.req.header('content-type') || '').includes('application/json');
  let body;
  if (isJson) {
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: '请求体不是合法 JSON' }, 400);
    }
  } else {
    body = await c.req.parseBody();
  }

  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const content = typeof body.content === 'string' ? body.content : '';
  const readRole = READ_ROLES.has(String(body.read_role)) ? String(body.read_role) : 'public';
  const tags = normalizeTags(body.tags);

  if (content.length > MAX_CONTENT) {
    return c.json({ ok: false, error: '内容过长' }, 413);
  }

  const existing = await loadPage(site, slug);
  if (!existing) {
    const removed = await loadDeletedPage(site, slug);
    if (removed) {
      return c.json({ ok: false, error: '页面已删除，请先在管理页恢复' }, 409);
    }
  }
  if (existing && !canEditPage(viewRole, existing)) {
    return c.json({ ok: false, error: '页面已锁定，只有站长或管理员可以编辑' }, 403);
  }
  let targetSlug = slug;
  const requestedSlug = typeof body.new_slug === 'string' ? body.new_slug.trim().toLowerCase() : '';
  if (requestedSlug && requestedSlug !== slug) {
    const targetError = validatePageSlug(requestedSlug);
    if (targetError) return c.json({ ok: false, error: targetError }, 400);
    const conflict = await loadAnyPage(site, requestedSlug);
    if (conflict) {
      return c.json(
        {
          ok: false,
          error: conflict.deleted_at ? '目标 slug 属于已删除页面' : '目标 slug 已被占用',
        },
        409
      );
    }
    targetSlug = requestedSlug;
  }

  const finalTitle = (title || targetSlug).slice(0, 200);
  const html = render(
    await parse(content, {
      site: site.slug,
      visited: new Set([targetSlug]),
      getPageContent: includeResolver(site, viewRole),
    })
  );

  const renamed = Boolean(existing && targetSlug !== slug);
  const statements = [];

  if (renamed) {
    statements.push({
      sql: `UPDATE pages SET slug = ?, title = ?, content = ?, html = ?, read_role = ?,
                   updated_at = datetime('now'), updated_by = ?
             WHERE id = ?`,
      args: [targetSlug, finalTitle, content, html, readRole, user.id, existing.id],
    });
    statements.push({
      sql: `INSERT INTO redirects (site_id, from_slug, to_slug) VALUES (?, ?, ?)
            ON CONFLICT(site_id, from_slug) DO UPDATE SET to_slug = excluded.to_slug`,
      args: [site.id, slug, targetSlug],
    });
    statements.push({
      sql: 'UPDATE redirects SET to_slug = ? WHERE site_id = ? AND to_slug = ?',
      args: [targetSlug, site.id, slug],
    });
    statements.push({
      sql: `INSERT INTO site_activity (site_id, kind, page_slug, title, read_role, user_id, detail)
            VALUES (?, 'rename', ?, ?, ?, ?, ?)`,
      args: [site.id, targetSlug, finalTitle, readRole, user.id, `${slug} → ${targetSlug}`],
    });
  } else {
    statements.push({
      sql: `INSERT INTO pages (site_id, slug, title, content, html, read_role, updated_at, updated_by)
            VALUES (?, ?, ?, ?, ?, ?, datetime('now'), ?)
            ON CONFLICT(site_id, slug) DO UPDATE SET
              title = excluded.title,
              content = excluded.content,
              html = excluded.html,
              read_role = excluded.read_role,
              updated_at = datetime('now'),
              updated_by = excluded.updated_by`,
      args: [site.id, targetSlug, finalTitle, content, html, readRole, user.id],
    });
  }

  if (existing) {
    statements.push({
      sql: `INSERT INTO revisions (page_id, site_id, title, content, author_id)
            VALUES (?, ?, ?, ?, ?)`,
      args: [existing.id, site.id, finalTitle, content, user.id],
    });
    statements.push({
      sql: 'DELETE FROM page_tags WHERE page_id = ?',
      args: [existing.id],
    });
    for (const tag of tags) {
      statements.push({
        sql: 'INSERT INTO page_tags (site_id, page_id, tag) VALUES (?, ?, ?)',
        args: [site.id, existing.id, tag],
      });
    }
  } else {
    statements.push({
      sql: `INSERT INTO revisions (page_id, site_id, title, content, author_id)
            SELECT id, site_id, ?, ?, ? FROM pages WHERE site_id = ? AND slug = ?`,
      args: [finalTitle, content, user.id, site.id, targetSlug],
    });
    statements.push({
      sql: 'DELETE FROM page_tags WHERE page_id = (SELECT id FROM pages WHERE site_id = ? AND slug = ?)',
      args: [site.id, targetSlug],
    });
    for (const tag of tags) {
      statements.push({
        sql: `INSERT INTO page_tags (site_id, page_id, tag)
              SELECT ?, id, ? FROM pages WHERE site_id = ? AND slug = ?`,
        args: [site.id, tag, site.id, targetSlug],
      });
    }
  }

  if (existing) {
    statements.push({ sql: 'DELETE FROM pages_fts WHERE page_id = ?', args: [existing.id] });
  }
  statements.push({
    sql: `INSERT INTO pages_fts (title, content, slug, site_id, page_id)
          SELECT title, content, slug, site_id, id FROM pages
           WHERE site_id = ? AND slug = ? AND deleted_at IS NULL`,
    args: [site.id, targetSlug],
  });

  await db.batch(statements, 'write');

  const url = `/${site.slug}/${targetSlug}`;
  if (isJson) return c.json({ ok: true, url });
  return c.redirect(url, 303);
});

pages.post('/api/:site/:page/rate', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ ok: false, error: '请先登录' }, 401);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.json({ ok: false, error: '站点不存在' }, 404);
  if (ratingsDisabled(site)) {
    return c.json({ ok: false, error: '本站未启用页面评分' }, 403);
  }
  const role = await getRole(user, site);
  const viewRole = effectiveRole(user, site, role);

  const { page } = await resolvePage(site, pageSlug(c));
  if (!page) return c.json({ ok: false, error: '页面不存在' }, 404);
  if (!canReadPage(viewRole, page)) return c.json({ ok: false, error: '没有阅读权限' }, 403);

  const isJson = (c.req.header('content-type') || '').includes('application/json');
  const body = isJson ? await c.req.json().catch(() => ({})) : await c.req.parseBody();
  const value = ratingValue(body.value);
  if (value === null) return c.json({ ok: false, error: '评分值不合法' }, 400);

  const authored = await one('SELECT id FROM revisions WHERE page_id = ? AND author_id = ? LIMIT 1', [
    page.id,
    user.id,
  ]);
  if (authored) {
    return c.json({ ok: false, error: '参与过编辑的页面不能评分' }, 403);
  }

  if (value === 0) {
    await db.execute({
      sql: 'DELETE FROM page_ratings WHERE page_id = ? AND user_id = ?',
      args: [page.id, user.id],
    });
  } else {
    await db.execute({
      sql: `INSERT INTO page_ratings (page_id, user_id, value, created_at, updated_at)
            VALUES (?, ?, ?, datetime('now'), datetime('now'))
            ON CONFLICT(page_id, user_id) DO UPDATE SET
              value = excluded.value,
              updated_at = datetime('now')`,
      args: [page.id, user.id, value],
    });
  }

  const totals = await recomputePageRating(page.id);
  await db.execute({
    sql: 'UPDATE pages SET rating_sum = ?, rating_count = ? WHERE id = ?',
    args: [totals.sum, totals.count, page.id],
  });

  const updated = await one('SELECT * FROM pages WHERE id = ?', [page.id]);
  const live = updated ? await applyPageRating(site, updated) : null;
  const state = ratingStateFor(site, totals.sum, totals.count);

  if (isJson) {
    return c.json({
      ok: true,
      rating_sum: totals.sum,
      rating_count: totals.count,
      state,
      deleted: !live,
    });
  }
  if (!live) return c.redirect(`/${site.slug}/${page.slug}`, 303);
  return c.redirect(`/${site.slug}/${page.slug}#ratings`, 303);
});

pages.post('/api/:site/:page/rate-editor', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ ok: false, error: '请先登录' }, 401);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.json({ ok: false, error: '站点不存在' }, 404);
  if (ratingsDisabled(site)) {
    return c.json({ ok: false, error: '本站未启用页面评分' }, 403);
  }
  const role = await getRole(user, site);
  const viewRole = effectiveRole(user, site, role);

  const { page } = await resolvePage(site, pageSlug(c));
  if (!page) return c.json({ ok: false, error: '页面不存在' }, 404);
  if (!canReadPage(viewRole, page)) return c.json({ ok: false, error: '没有阅读权限' }, 403);

  const isJson = (c.req.header('content-type') || '').includes('application/json');
  const body = isJson ? await c.req.json().catch(() => ({})) : await c.req.parseBody();
  const value = ratingValue(body.value);
  const editorId = Number.parseInt(body.editor_id, 10);
  if (value === null || !Number.isInteger(editorId)) {
    return c.json({ ok: false, error: '参数不合法' }, 400);
  }
  if (editorId === user.id) {
    return c.json({ ok: false, error: '不能给自己评分' }, 403);
  }

  const editor = await one(
    `SELECT u.id, u.username
       FROM revisions r
       JOIN users u ON u.id = r.author_id
      WHERE r.page_id = ? AND r.author_id = ?
      LIMIT 1`,
    [page.id, editorId]
  );
  if (!editor) return c.json({ ok: false, error: '这个用户不是本页编辑者' }, 404);

  if (value === 0) {
    await db.execute({
      sql: 'DELETE FROM editor_ratings WHERE page_id = ? AND editor_id = ? AND user_id = ?',
      args: [page.id, editorId, user.id],
    });
  } else {
    await db.execute({
      sql: `INSERT INTO editor_ratings (page_id, editor_id, user_id, value, created_at, updated_at)
            VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))
            ON CONFLICT(page_id, editor_id, user_id) DO UPDATE SET
              value = excluded.value,
              updated_at = datetime('now')`,
      args: [page.id, editorId, user.id, value],
    });
  }

  const totals = await one(
    `SELECT COALESCE(SUM(value), 0) AS total, COUNT(*) AS count
       FROM editor_ratings
      WHERE page_id = ? AND editor_id = ?`,
    [page.id, editorId]
  );

  if (isJson) {
    return c.json({
      ok: true,
      editor_id: editorId,
      total: Number(totals?.total ?? 0),
      count: Number(totals?.count ?? 0),
    });
  }
  return c.redirect(`/${site.slug}/${page.slug}#editor-ratings`, 303);
});

pages.get('/api/:site/:page/ratings', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ ok: false, error: '请先登录' }, 401);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.json({ ok: false, error: '站点不存在' }, 404);
  if (ratingsDisabled(site)) {
    return c.json({ ok: false, error: '本站未启用页面评分' }, 403);
  }
  const role = await getRole(user, site);
  const viewRole = effectiveRole(user, site, role);

  const { page } = await resolvePage(site, pageSlug(c));
  if (!page) return c.json({ ok: false, error: '页面不存在' }, 404);
  if (!canReadPage(viewRole, page)) return c.json({ ok: false, error: '没有阅读权限' }, 403);

  const rows = await all(
    `SELECT u.username, r.value, r.updated_at
       FROM page_ratings r
       JOIN users u ON u.id = r.user_id
      WHERE r.page_id = ?
      ORDER BY r.updated_at DESC
      LIMIT 50`,
    [page.id]
  );

  return c.json({
    ok: true,
    rating_sum: Number(page.rating_sum ?? 0),
    rating_count: Number(page.rating_count ?? 0),
    up: rows.filter((row) => Number(row.value) > 0),
    down: rows.filter((row) => Number(row.value) < 0),
  });
});

pages.post('/api/:site/:page/lock', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.json({ ok: false, error: '站点不存在' }, 404);
  const role = await getRole(user, site);
  if (!canManageRole(role)) {
    return c.html(
      statusView({ user, code: 403, title: '没有权限', message: '只有站长或管理员可以锁定页面。' }),
      403
    );
  }

  const { page } = await resolvePage(site, pageSlug(c));
  if (!page) return c.json({ ok: false, error: '页面不存在' }, 404);

  if (page.locked) {
    await db.execute({
      sql: 'UPDATE pages SET locked = 0, locked_by = NULL, locked_at = NULL WHERE id = ?',
      args: [page.id],
    });
  } else {
    await db.execute({
      sql: `UPDATE pages SET locked = 1, locked_by = ?, locked_at = datetime('now') WHERE id = ?`,
      args: [user.id, page.id],
    });
  }

  return c.redirect(`/${site.slug}/${page.slug}`, 303);
});

pages.post('/api/:site/:page/delete', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.json({ ok: false, error: '站点不存在' }, 404);

  const role = await getRole(user, site);

  const slug = pageSlug(c);
  const slugError = validatePageSlug(slug);
  if (slugError) return c.json({ ok: false, error: slugError }, 400);

  const { page } = await resolvePage(site, slug);
  if (!page) return c.json({ ok: false, error: '页面不存在' }, 404);

  const allowed = canManageRole(role) || (await isPageCreator(page.id, user.id));
  if (!allowed) {
    return c.html(
      statusView({
        user,
        code: 403,
        title: '没有权限',
        message: '只有页面创建者、站长或管理员可以删除这个页面。',
      }),
      403
    );
  }

  if (page.slug === 'start') {
    return c.html(
      statusView({
        user,
        code: 400,
        title: '不能删除 start 页',
        message: 'start 是站点入口。要移除它，请先把内容清空或改到别的页面。',
      }),
      400
    );
  }

  const body = await c.req.parseBody();
  if (String(body.confirm ?? '').trim() !== page.slug) {
    return c.html(
      statusView({
        user,
        code: 400,
        title: '确认不匹配',
        message: `请在确认框里输入页面 slug：${page.slug}`,
      }),
      400
    );
  }

  await db.batch(
    [
      {
        sql: `INSERT INTO site_activity (site_id, kind, page_slug, title, read_role, user_id)
              VALUES (?, 'delete', ?, ?, ?, ?)`,
        args: [site.id, page.slug, page.title, page.read_role, user.id],
      },
      {
        sql: `UPDATE pages
                 SET deleted_at = datetime('now'), delete_after = NULL
               WHERE id = ?`,
        args: [page.id],
      },
      { sql: 'DELETE FROM pages_fts WHERE page_id = ?', args: [page.id] },
    ],
    'write'
  );

  return c.redirect(`/${site.slug}/_manage`, 303);
});

pages.post('/api/:site/:page/restore', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const site = await findSite(c.req.param('site'));
  if (!site) return c.json({ ok: false, error: '站点不存在' }, 404);
  const role = await getRole(user, site);
  if (!canManageRole(role)) {
    return c.html(
      statusView({ user, code: 403, title: '没有权限', message: '只有站长或管理员可以恢复页面。' }),
      403
    );
  }

  const page = await loadDeletedPage(site, pageSlug(c));
  if (!page) return c.json({ ok: false, error: '回收站里没有这个页面' }, 404);

  await db.batch(
    [
      {
        sql: `INSERT INTO site_activity (site_id, kind, page_slug, title, read_role, user_id)
              VALUES (?, 'restore', ?, ?, ?, ?)`,
        args: [site.id, page.slug, page.title, page.read_role, user.id],
      },
      {
        sql: `UPDATE pages SET deleted_at = NULL, delete_after = NULL WHERE id = ?`,
        args: [page.id],
      },
      { sql: 'DELETE FROM pages_fts WHERE page_id = ?', args: [page.id] },
      {
        sql: `INSERT INTO pages_fts (title, content, slug, site_id, page_id)
              SELECT title, content, slug, site_id, id FROM pages
               WHERE id = ? AND deleted_at IS NULL`,
        args: [page.id],
      },
    ],
    'write'
  );

  return c.redirect(`/${site.slug}/${page.slug}`, 303);
});

export default pages;
