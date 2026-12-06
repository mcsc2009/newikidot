import { db, all, one } from './db.js';
import { canEditRole, canReadPage } from './permission.js';
import { parse } from './parser/parse.js';
import { render } from './parser/render.js';

export const FORUM_READ_ROLES = ['reader', 'member', 'editor'];
export const FORUM_READ_LABELS = {
  reader: '所有访客',
  member: '站点成员',
  editor: '编辑者',
};

export function canReadCategory(viewerRole, category) {
  if (!category) return false;
  if (category.min_read_role === 'editor') return canEditRole(viewerRole);
  if (category.min_read_role === 'member') return viewerRole !== null;
  return true;
}

export async function renderPostHtml(site, content) {
  return render(await parse(content, { site: site.slug }));
}

export async function ensureDiscussionCategory(siteId) {
  const existing = await one(
    'SELECT * FROM forum_categories WHERE site_id = ? AND is_page_discussion = 1 LIMIT 1',
    [siteId]
  );
  if (existing) return existing;

  const general = await one(
    'SELECT sort_order FROM forum_categories WHERE site_id = ? ORDER BY sort_order DESC LIMIT 1',
    [siteId]
  );
  try {
    await db.execute({
      sql: `INSERT INTO forum_categories (site_id, slug, name, is_page_discussion, sort_order)
            VALUES (?, 'page-discussion', '页面讨论', 1, ?)`,
      args: [siteId, Number(general?.sort_order ?? -1) + 1],
    });
  } catch (error) {
    if (!/UNIQUE|constraint/i.test(String(error))) throw error;
  }
  return one('SELECT * FROM forum_categories WHERE site_id = ? AND is_page_discussion = 1 LIMIT 1', [
    siteId,
  ]);
}

export async function ensureDefaultCategories(siteId) {
  const discussion = await ensureDiscussionCategory(siteId);
  const general = await one(
    "SELECT * FROM forum_categories WHERE site_id = ? AND slug = 'general' LIMIT 1",
    [siteId]
  );
  if (general) return { discussion, general };
  await db.execute({
    sql: `INSERT INTO forum_categories (site_id, slug, name, is_page_discussion, sort_order)
          VALUES (?, 'general', '综合讨论', 0, ?)`,
    args: [siteId, Number(discussion?.sort_order ?? 0) + 1],
  });
  return {
    discussion,
    general: await one("SELECT * FROM forum_categories WHERE site_id = ? AND slug = 'general'", [
      siteId,
    ]),
  };
}

export async function getPageDiscussion(siteId, pageId) {
  return one(
    `SELECT * FROM forum_threads
      WHERE site_id = ? AND page_id = ? AND deleted_at IS NULL
      ORDER BY id LIMIT 1`,
    [siteId, pageId]
  );
}

export async function pageDiscussionCount(siteId, pageId) {
  const thread = await getPageDiscussion(siteId, pageId);
  return thread ? Number(thread.post_count) : 0;
}

export async function canReadThread(site, viewerRole, thread) {
  if (!thread || thread.deleted_at) return false;
  if (thread.page_id) {
    const page = await one('SELECT * FROM pages WHERE id = ? AND site_id = ? AND deleted_at IS NULL', [
      thread.page_id,
      site.id,
    ]);
    if (!page) return false;
    return canReadPage(viewerRole, page);
  }
  const category = await one('SELECT * FROM forum_categories WHERE id = ? AND site_id = ?', [
    thread.category_id,
    site.id,
  ]);
  return canReadCategory(viewerRole, category);
}

// 页面讨论和独立线程共用：pageId 为 null 即独立线程。
export async function createThreadWithFirstPost({
  site,
  user,
  categoryId,
  pageId = null,
  title,
  content,
  replyToId = null,
}) {
  const html = await renderPostHtml(site, content);
  const created = await db.execute({
    sql: `INSERT INTO forum_threads
            (site_id, category_id, page_id, title, created_by, updated_at)
          VALUES (?, ?, ?, ?, ?, datetime('now'))`,
    args: [site.id, categoryId, pageId, title, user.id],
  });
  let threadId = Number(created.lastInsertRowid);
  if (!threadId) {
    const fallback = await one(
      `SELECT id FROM forum_threads
        WHERE site_id = ? AND category_id = ? AND created_by = ?
          AND (page_id IS ? OR page_id = ?)
        ORDER BY id DESC LIMIT 1`,
      [site.id, categoryId, user.id, pageId, pageId]
    );
    threadId = fallback ? Number(fallback.id) : 0;
  }
  if (!threadId) throw new Error('无法创建论坛线程');

  try {
    await db.batch(
      [
        {
          sql: `INSERT INTO forum_posts (thread_id, user_id, content, content_html, reply_to_id)
                VALUES (?, ?, ?, ?, ?)`,
          args: [threadId, user.id, content, html, replyToId],
        },
        {
          sql: `UPDATE forum_threads
                   SET post_count = 1, last_post_at = datetime('now'),
                       last_post_by = ?, updated_at = datetime('now')
                 WHERE id = ?`,
          args: [user.id, threadId],
        },
      ],
      'write'
    );
  } catch (error) {
    await db.execute({ sql: 'DELETE FROM forum_threads WHERE id = ?', args: [threadId] });
    throw error;
  }
  return threadId;
}

export async function addReply({ site, thread, user, content, replyToId = null }) {
  let parent = null;
  if (replyToId) {
    parent = await one(
      'SELECT id FROM forum_posts WHERE id = ? AND thread_id = ? AND deleted_at IS NULL',
      [replyToId, thread.id]
    );
    if (!parent) replyToId = null;
  }
  const html = await renderPostHtml(site, content);
  const results = await db.batch(
    [
      {
        sql: `INSERT INTO forum_posts (thread_id, user_id, content, content_html, reply_to_id)
              VALUES (?, ?, ?, ?, ?)`,
        args: [thread.id, user.id, content, html, replyToId],
      },
      {
        sql: `UPDATE forum_threads
                 SET post_count = post_count + 1,
                     last_post_at = datetime('now'),
                     last_post_by = ?,
                     updated_at = datetime('now')
               WHERE id = ?`,
        args: [user.id, thread.id],
      },
    ],
    'write'
  );
  return Number(results[0]?.lastInsertRowid) || null;
}

export async function recountThread(threadId) {
  await db.execute({
    sql: `UPDATE forum_threads
             SET post_count = (SELECT COUNT(*) FROM forum_posts WHERE thread_id = ? AND deleted_at IS NULL),
                 last_post_at = (SELECT created_at FROM forum_posts
                                  WHERE thread_id = ? AND deleted_at IS NULL
                                  ORDER BY id DESC LIMIT 1),
                 last_post_by = (SELECT user_id FROM forum_posts
                                  WHERE thread_id = ? AND deleted_at IS NULL
                                  ORDER BY id DESC LIMIT 1)
           WHERE id = ?`,
    args: [threadId, threadId, threadId, threadId],
  });
}

export async function listCategories(siteId) {
  return all(
    'SELECT * FROM forum_categories WHERE site_id = ? ORDER BY sort_order, id',
    [siteId]
  );
}

// 批量过滤线程：页面讨论看页面权限，独立线程看分类权限。
export async function filterReadableThreads(site, viewerRole, threads) {
  const pageIds = [...new Set(threads.filter((item) => item.page_id).map((item) => item.page_id))];
  const pages = new Map();
  if (pageIds.length) {
    const placeholders = pageIds.map(() => '?').join(',');
    const rows = await all(
      `SELECT * FROM pages WHERE site_id = ? AND id IN (${placeholders}) AND deleted_at IS NULL`,
      [site.id, ...pageIds]
    );
    for (const page of rows) pages.set(page.id, page);
  }
  return threads.filter((thread) => {
    if (thread.page_id) {
      const page = pages.get(thread.page_id);
      return Boolean(page && canReadPage(viewerRole, page));
    }
    return canReadCategory(viewerRole, { min_read_role: thread.category_min_read_role });
  });
}
