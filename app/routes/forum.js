import { Hono } from 'hono';
import { all, db, one } from '../lib/db.js';
import {
  findSite,
  getRole,
  canManageRole,
  canReadPage,
  effectiveRole,
} from '../lib/permission.js';
import {
  addReply,
  canReadCategory,
  canReadThread,
  createThreadWithFirstPost,
  ensureDiscussionCategory,
  filterReadableThreads,
  FORUM_READ_ROLES,
  getPageDiscussion,
  listCategories,
  recountThread,
} from '../lib/forum.js';
import { statusView } from '../views/layout.js';
import { atomFeed } from '../lib/feed.js';
import {
  discussionView,
  forumCategoryView,
  forumIndexView,
  forumThreadView,
} from '../views/forum.js';

const forum = new Hono();

const MAX_POST = 20_000;
const PAGE_SIZE = 20;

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
  return one('SELECT * FROM pages WHERE site_id = ? AND slug = ? AND deleted_at IS NULL', [
    site.id,
    slug,
  ]);
}

async function resolvePage(site, slug) {
  const direct = await loadPage(site, slug);
  if (direct) return { page: direct, canonicalSlug: slug };
  let current = slug;
  for (let depth = 0; depth < 10; depth += 1) {
    const redirect = await one('SELECT to_slug FROM redirects WHERE site_id = ? AND from_slug = ?', [
      site.id,
      current,
    ]);
    if (!redirect?.to_slug || redirect.to_slug === current) return {};
    current = redirect.to_slug;
    const page = await loadPage(site, current);
    if (page) return { page, canonicalSlug: current };
  }
  return {};
}

async function loadContext(c) {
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

function notFound(c, message = '线程或帖子不存在。') {
  return c.html(
    statusView({ user: c.get('user'), code: 404, title: '没有找到', message }),
    404
  );
}

function forbidden(c, message) {
  return c.html(statusView({ user: c.get('user'), code: 403, title: '没有权限', message }), 403);
}

async function bodyOf(c) {
  const isJson = (c.req.header('content-type') || '').includes('application/json');
  return isJson ? c.req.json().catch(() => ({})) : c.req.parseBody();
}

function cleanContent(value) {
  return typeof value === 'string' ? value.trim() : '';
}

async function threadDetail(site, id) {
  return one(
    `SELECT t.*, c.slug AS category_slug, c.name AS category_name,
            c.min_read_role AS category_min_read_role,
            p.slug AS page_slug, p.title AS page_title, p.read_role AS page_read_role
       FROM forum_threads t
       JOIN forum_categories c ON c.id = t.category_id
       LEFT JOIN pages p ON p.id = t.page_id
      WHERE t.id = ? AND t.site_id = ? AND t.deleted_at IS NULL`,
    [id, site.id]
  );
}

forum.get('/:site/_forum/thread/:id', async (c) => {
  const ctx = await loadContext(c);
  if (!ctx) return siteMissing(c);
  const { site, user, role, viewerRole } = ctx;

  const threadId = Number.parseInt(c.req.param('id'), 10);
  const thread = Number.isInteger(threadId) ? await threadDetail(site, threadId) : null;
  if (!thread) return notFound(c);
  if (!(await canReadThread(site, viewerRole, thread))) {
    return forbidden(c, '你没有权限查看这个讨论。');
  }

  const posts = await all(
    `SELECT p.*, u.username, ru.username AS reply_username, rp.user_id AS reply_user_id
       FROM forum_posts p
       LEFT JOIN users u ON u.id = p.user_id
       LEFT JOIN forum_posts rp ON rp.id = p.reply_to_id
       LEFT JOIN users ru ON ru.id = rp.user_id
      WHERE p.thread_id = ? AND p.deleted_at IS NULL
      ORDER BY p.id`,
    [threadId]
  );

  let replyTo = null;
  const replyToId = Number.parseInt(c.req.query('reply_to'), 10);
  if (Number.isInteger(replyToId)) {
    replyTo = await one(
      `SELECT p.id, u.username FROM forum_posts p
        LEFT JOIN users u ON u.id = p.user_id
       WHERE p.id = ? AND p.thread_id = ? AND p.deleted_at IS NULL`,
      [replyToId, threadId]
    );
  }

  return c.html(
    forumThreadView({
      user,
      site,
      category: { slug: thread.category_slug, name: thread.category_name },
      thread,
      posts,
      canManage: canManageRole(role),
      replyTo,
    })
  );
});

forum.get('/:site/_forum/feed.xml', async (c) => {
  const ctx = await loadContext(c);
  if (!ctx) return c.text('Not found', 404);
  const { site, viewerRole } = ctx;

  const rows = await all(
    `SELECT t.*, c.name AS category_name, c.min_read_role AS category_min_read_role,
            u.username AS author
       FROM forum_threads t
       JOIN forum_categories c ON c.id = t.category_id
       LEFT JOIN users u ON u.id = t.created_by
      WHERE t.site_id = ? AND t.deleted_at IS NULL
      ORDER BY t.updated_at DESC
      LIMIT 100`,
    [site.id]
  );
  const threads = (await filterReadableThreads(site, viewerRole, rows)).slice(0, 50);
  const origin = new URL(c.req.url).origin;

  const xml = atomFeed({
    title: `${site.display_name} · 论坛`,
    id: `${origin}/${site.slug}/_forum/feed.xml`,
    selfUrl: `${origin}/${site.slug}/_forum/feed.xml`,
    siteUrl: `${origin}/${site.slug}/_forum`,
    updated: threads[0]?.updated_at,
    entries: threads.map((thread) => ({
      title: thread.title,
      link: `${origin}/${site.slug}/_forum/thread/${thread.id}`,
      id: `tag:newikidot:${site.slug}:forum:${thread.id}`,
      updated: thread.updated_at,
      author: thread.author,
      summary: `${Number(thread.post_count)} 帖 · ${thread.category_name}`,
    })),
  });

  c.header('content-type', 'application/atom+xml; charset=utf-8');
  return c.body(xml);
});

forum.get('/:site/_forum/:categorySlug', async (c) => {
  const ctx = await loadContext(c);
  if (!ctx) return siteMissing(c);
  const { site, user, role, viewerRole } = ctx;

  const category = await one('SELECT * FROM forum_categories WHERE site_id = ? AND slug = ?', [
    site.id,
    String(c.req.param('categorySlug')).toLowerCase(),
  ]);
  if (!category) return notFound(c, '分类不存在。');
  if (category.is_page_discussion) {
    return c.redirect(`/${site.slug}/_forum`, 302);
  }
  if (!canReadCategory(viewerRole, category)) {
    return forbidden(c, '你没有权限查看这个分类。');
  }

  const rows = await all(
    `SELECT t.*, c.name AS category_name, c.min_read_role AS category_min_read_role
       FROM forum_threads t
       JOIN forum_categories c ON c.id = t.category_id
      WHERE t.site_id = ? AND t.category_id = ? AND t.deleted_at IS NULL
      ORDER BY t.is_pinned DESC, t.updated_at DESC
      LIMIT 500`,
    [site.id, category.id]
  );
  const readable = await filterReadableThreads(site, viewerRole, rows);

  const pageNo = Math.max(1, Number.parseInt(c.req.query('page'), 10) || 1);
  const pageCount = Math.max(1, Math.ceil(readable.length / PAGE_SIZE));
  const page = Math.min(pageNo, pageCount);
  const threads = readable.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return c.html(
    forumCategoryView({
      user,
      site,
      category,
      threads,
      page,
      pageCount,
      canManage: canManageRole(role),
    })
  );
});

forum.get('/:site/_forum', async (c) => {
  const ctx = await loadContext(c);
  if (!ctx) return siteMissing(c);
  const { site, user, role, viewerRole } = ctx;

  const categories = (await listCategories(site.id)).filter(
    (category) => !category.is_page_discussion && canReadCategory(viewerRole, category)
  );
  const rows = await all(
    `SELECT t.*, c.name AS category_name, c.min_read_role AS category_min_read_role
       FROM forum_threads t
       JOIN forum_categories c ON c.id = t.category_id
      WHERE t.site_id = ? AND t.deleted_at IS NULL AND c.is_page_discussion = 0
      ORDER BY t.is_pinned DESC, t.updated_at DESC
      LIMIT 500`,
    [site.id]
  );
  const readable = await filterReadableThreads(site, viewerRole, rows);
  const threadsByCategory = new Map(categories.map((category) => [category.id, []]));
  for (const thread of readable) {
    threadsByCategory.get(thread.category_id)?.push(thread);
  }

  return c.html(
    forumIndexView({
      user,
      site,
      categories,
      threadsByCategory,
      canManage: canManageRole(role),
    })
  );
});

forum.get('/:site/:page/_discuss', async (c) => {
  const ctx = await loadContext(c);
  if (!ctx) return siteMissing(c);
  const { site, user, role, viewerRole } = ctx;

  const slug = pageSlug(c);
  const { page, canonicalSlug } = await resolvePage(site, slug);
  if (!page) return notFound(c, '页面不存在。');
  if (canonicalSlug !== slug) {
    return c.redirect(`/${site.slug}/${canonicalSlug}/_discuss`, 302);
  }
  if (!canReadPage(viewerRole, page)) return forbidden(c, '你没有权限查看这个页面的讨论。');

  const thread = await getPageDiscussion(site.id, page.id);
  if (thread) return c.redirect(`/${site.slug}/_forum/thread/${thread.id}`, 302);
  if (!user) return c.redirect('/login', 303);

  await ensureDiscussionCategory(site.id);
  return c.html(discussionView({ user, site, page }));
});

forum.post('/api/:site/:page/_discuss/reply', async (c) => {
  const ctx = await loadContext(c);
  if (!ctx) return c.json({ ok: false, error: '站点不存在' }, 404);
  const { site, user, role, viewerRole } = ctx;
  if (!user) return c.redirect('/login', 303);

  const slug = pageSlug(c);
  const { page } = await resolvePage(site, slug);
  if (!page) return notFound(c, '页面不存在。');
  if (!canReadPage(viewerRole, page)) return forbidden(c, '你没有权限参与这个页面的讨论。');

  const body = await bodyOf(c);
  const content = cleanContent(body.content);
  if (!content) return c.html(statusView({ user, code: 400, title: '内容为空', message: '请填写讨论内容。' }), 400);
  if (content.length > MAX_POST) {
    return c.html(statusView({ user, code: 413, title: '内容过长', message: '讨论内容过长。' }), 413);
  }

  let thread = await getPageDiscussion(site.id, page.id);
  const replyToId = Number.parseInt(body.reply_to_id, 10);
  let postId = null;

  if (thread) {
    if (thread.is_locked) {
      return forbidden(c, '这个讨论已锁定，不能再回帖。');
    }
    postId = await addReply({
      site,
      thread,
      user,
      content,
      replyToId: Number.isInteger(replyToId) ? replyToId : null,
    });
  } else {
    const category = await ensureDiscussionCategory(site.id);
    if (!category) {
      return c.html(statusView({ user, code: 500, title: '无法创建讨论', message: '缺少页面讨论分类。' }), 500);
    }
    let threadId = null;
    try {
      threadId = await createThreadWithFirstPost({
        site,
        user,
        categoryId: category.id,
        pageId: page.id,
        title: page.title.slice(0, 200) || page.slug,
        content,
      });
    } catch (error) {
      // 并发下唯一索引会拦下第二个线程，直接回到已存在的讨论继续发帖。
      if (!/UNIQUE|constraint/i.test(String(error))) throw error;
    }
    if (!threadId) {
      thread = await getPageDiscussion(site.id, page.id);
      if (!thread) {
        return c.html(statusView({ user, code: 500, title: '创建失败', message: '请稍后再试。' }), 500);
      }
      if (thread.is_locked) return forbidden(c, '这个讨论已锁定，不能再回帖。');
      postId = await addReply({ site, thread, user, content });
    } else {
      thread = await one('SELECT * FROM forum_threads WHERE id = ?', [threadId]);
      postId = (
        await one('SELECT id FROM forum_posts WHERE thread_id = ? ORDER BY id LIMIT 1', [threadId])
      )?.id;
    }
  }

  const target = thread ? thread.id : '0';
  return c.redirect(
    `/${site.slug}/_forum/thread/${target}${postId ? `#p${postId}` : ''}`,
    303
  );
});

forum.post('/api/:site/_forum/thread', async (c) => {
  const ctx = await loadContext(c);
  if (!ctx) return c.json({ ok: false, error: '站点不存在' }, 404);
  const { site, user, role, viewerRole } = ctx;
  if (!user) return c.redirect('/login', 303);

  const body = await bodyOf(c);
  const categorySlug = String(body.category_slug ?? body.categorySlug ?? '')
    .trim()
    .toLowerCase();
  const category = await one('SELECT * FROM forum_categories WHERE site_id = ? AND slug = ?', [
    site.id,
    categorySlug,
  ]);
  if (!category) return notFound(c, '分类不存在。');
  if (category.is_page_discussion) {
    return forbidden(c, '页面讨论请从页面底部发起。');
  }
  if (!canReadCategory(viewerRole, category)) {
    return forbidden(c, '你没有权限在这个分类发帖。');
  }

  const title = String(body.title ?? '').trim().slice(0, 200);
  const content = cleanContent(body.content);
  if (!title) return c.html(statusView({ user, code: 400, title: '缺少标题', message: '请填写标题。' }), 400);
  if (!content) return c.html(statusView({ user, code: 400, title: '内容为空', message: '请填写正文。' }), 400);
  if (content.length > MAX_POST) {
    return c.html(statusView({ user, code: 413, title: '内容过长', message: '正文过长。' }), 413);
  }

  const threadId = await createThreadWithFirstPost({
    site,
    user,
    categoryId: category.id,
    pageId: null,
    title,
    content,
  });
  if (!threadId) {
    return c.html(statusView({ user, code: 500, title: '发帖失败', message: '请稍后再试。' }), 500);
  }
  return c.redirect(`/${site.slug}/_forum/thread/${threadId}`, 303);
});

forum.post('/api/:site/_forum/thread/:id/reply', async (c) => {
  const ctx = await loadContext(c);
  if (!ctx) return c.json({ ok: false, error: '站点不存在' }, 404);
  const { site, user, role, viewerRole } = ctx;
  if (!user) return c.redirect('/login', 303);

  const threadId = Number.parseInt(c.req.param('id'), 10);
  const thread = Number.isInteger(threadId) ? await threadDetail(site, threadId) : null;
  if (!thread) return notFound(c);
  if (!(await canReadThread(site, viewerRole, thread))) {
    return forbidden(c, '你没有权限参与这个讨论。');
  }
  if (thread.is_locked) return forbidden(c, '这个线程已锁定，不能再回帖。');

  const body = await bodyOf(c);
  const content = cleanContent(body.content);
  if (!content) return c.html(statusView({ user, code: 400, title: '内容为空', message: '请填写回复内容。' }), 400);
  if (content.length > MAX_POST) {
    return c.html(statusView({ user, code: 413, title: '内容过长', message: '回复内容过长。' }), 413);
  }

  const replyToId = Number.parseInt(body.reply_to_id, 10);
  const postId = await addReply({
    site,
    thread,
    user,
    content,
    replyToId: Number.isInteger(replyToId) ? replyToId : null,
  });

  return c.redirect(
    `/${site.slug}/_forum/thread/${thread.id}${postId ? `#p${postId}` : ''}`,
    303
  );
});

forum.post('/api/:site/_forum/category', async (c) => {
  const ctx = await loadContext(c);
  if (!ctx) return c.json({ ok: false, error: '站点不存在' }, 404);
  const { site, role } = ctx;
  if (!ctx.user) return c.redirect('/login', 303);
  if (!canManageRole(role)) return forbidden(c, '只有站长或管理员可以创建分类。');

  const body = await bodyOf(c);
  const slug = String(body.slug ?? '').trim().toLowerCase();
  const name = String(body.name ?? '').trim().slice(0, 100);
  const description = String(body.description ?? '').trim().slice(0, 500);
  const minReadRole = FORUM_READ_ROLES.includes(String(body.min_read_role))
    ? String(body.min_read_role)
    : 'reader';

  if (!/^[a-z0-9-]{1,32}$/.test(slug) || !name) {
    return c.html(statusView({ user: ctx.user, code: 400, title: '分类不合法', message: 'slug 或名称不合法。' }), 400);
  }
  if (slug === 'page-discussion') {
    return c.html(statusView({ user: ctx.user, code: 400, title: '保留分类', message: 'page-discussion 是系统分类。' }), 400);
  }

  try {
    await db.execute({
      sql: `INSERT INTO forum_categories (site_id, slug, name, description, sort_order, min_read_role)
            VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM forum_categories WHERE site_id = ?), ?)`,
      args: [site.id, slug, name, description, site.id, minReadRole],
    });
  } catch (error) {
    if (!/UNIQUE|constraint/i.test(String(error))) throw error;
    return c.html(statusView({ user: ctx.user, code: 409, title: '分类已存在', message: '换一个 slug 再试。' }), 409);
  }

  return c.redirect(`/${site.slug}/_forum`, 303);
});

forum.post('/api/:site/_forum/category/:id/delete', async (c) => {
  const ctx = await loadContext(c);
  if (!ctx) return c.json({ ok: false, error: '站点不存在' }, 404);
  const { site, role } = ctx;
  if (!ctx.user) return c.redirect('/login', 303);
  if (!canManageRole(role)) return forbidden(c, '只有站长或管理员可以删除分类。');

  const categoryId = Number.parseInt(c.req.param('id'), 10);
  const category = Number.isInteger(categoryId)
    ? await one('SELECT * FROM forum_categories WHERE id = ? AND site_id = ?', [categoryId, site.id])
    : null;
  if (!category) return notFound(c, '分类不存在。');
  if (category.is_page_discussion) {
    return c.html(
      statusView({ user: ctx.user, code: 400, title: '不能删除', message: '页面讨论容器不能删除。' }),
      400
    );
  }
  const used = await one('SELECT COUNT(*) AS count FROM forum_threads WHERE category_id = ?', [
    category.id,
  ]);
  if (Number(used?.count ?? 0) > 0) {
    return c.html(
      statusView({ user: ctx.user, code: 400, title: '分类非空', message: '请先删除该分类下的线程。' }),
      400
    );
  }

  await db.execute({ sql: 'DELETE FROM forum_categories WHERE id = ?', args: [category.id] });
  return c.redirect(`/${site.slug}/_forum`, 303);
});

forum.post('/api/:site/_forum/thread/:id/lock', async (c) => {
  const ctx = await loadContext(c);
  if (!ctx) return c.json({ ok: false, error: '站点不存在' }, 404);
  const { site, role } = ctx;
  if (!ctx.user) return c.redirect('/login', 303);
  if (!canManageRole(role)) return forbidden(c, '只有站长或管理员可以锁定线程。');

  const threadId = Number.parseInt(c.req.param('id'), 10);
  const thread = Number.isInteger(threadId) ? await threadDetail(site, threadId) : null;
  if (!thread) return notFound(c);

  await db.execute({
    sql: 'UPDATE forum_threads SET is_locked = ? WHERE id = ?',
    args: [thread.is_locked ? 0 : 1, thread.id],
  });

  return c.redirect(`/${site.slug}/_forum/thread/${thread.id}`, 303);
});

forum.post('/api/:site/_forum/post/:id/delete', async (c) => {
  const ctx = await loadContext(c);
  if (!ctx) return c.json({ ok: false, error: '站点不存在' }, 404);
  const { site, user, role } = ctx;
  if (!user) return c.redirect('/login', 303);

  const postId = Number.parseInt(c.req.param('id'), 10);
  const post = Number.isInteger(postId)
    ? await one(
        `SELECT p.*, t.site_id AS thread_site_id
           FROM forum_posts p
           JOIN forum_threads t ON t.id = p.thread_id
          WHERE p.id = ? AND p.deleted_at IS NULL AND t.site_id = ? AND t.deleted_at IS NULL`,
        [postId, site.id]
      )
    : null;
  if (!post) return notFound(c, '帖子不存在。');
  if (Number(post.user_id) !== Number(user.id) && !canManageRole(role)) {
    return forbidden(c, '只能删除自己的帖子。');
  }

  await db.execute({
    sql: "UPDATE forum_posts SET deleted_at = datetime('now') WHERE id = ?",
    args: [post.id],
  });
  await recountThread(post.thread_id);

  return c.redirect(`/${site.slug}/_forum/thread/${post.thread_id}`, 303);
});

forum.post('/api/:site/_forum/thread/:id/delete', async (c) => {
  const ctx = await loadContext(c);
  if (!ctx) return c.json({ ok: false, error: '站点不存在' }, 404);
  const { site, role } = ctx;
  if (!ctx.user) return c.redirect('/login', 303);
  if (!canManageRole(role)) return forbidden(c, '只有站长或管理员可以删除线程。');

  const threadId = Number.parseInt(c.req.param('id'), 10);
  const thread = Number.isInteger(threadId) ? await threadDetail(site, threadId) : null;
  if (!thread) return notFound(c);

  await db.execute({
    sql: "UPDATE forum_threads SET deleted_at = datetime('now') WHERE id = ?",
    args: [thread.id],
  });

  return c.redirect(`/${site.slug}/_forum/${thread.category_slug}`, 303);
});

export default forum;
