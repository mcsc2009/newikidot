import { all, one } from './db.js';
import { canReadPage } from './permission.js';
import { escapeHtml } from './parser/render.js';
import { joinPanelHtml } from '../views/join.js';
import {
  canReadCategory,
  filterReadableThreads,
  listCategories,
} from './forum.js';
import {
  forumIndexBody,
  newThreadFormHtml,
  threadListHtml,
} from '../views/forum.js';

export function parseModuleArgs(raw) {
  const args = {};
  const re = /([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/g;
  let match;
  while ((match = re.exec(String(raw ?? '')))) {
    args[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return args;
}

// 遍历 AST，把每个 module 节点异步解析成 html。
export async function resolveModules(ast, resolver) {
  async function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'module' && !node.html) node.html = await resolver(node);
    for (const [key, value] of Object.entries(node)) {
      if (key === 'html') continue;
      if (Array.isArray(value)) {
        for (const item of value) await walk(item);
      } else if (value && typeof value === 'object') {
        await walk(value);
      }
    }
  }
  await walk(ast);
  return ast;
}

export async function siteSlugSet(site) {
  const rows = await all(
    'SELECT slug FROM pages WHERE site_id = ? AND deleted_at IS NULL UNION SELECT from_slug AS slug FROM redirects WHERE site_id = ?',
    [site.id, site.id]
  );
  return new Set(rows.map((row) => row.slug));
}

const ORDER_SQL = {
  updated_desc: 'p.updated_at DESC, p.id DESC',
  updated_asc: 'p.updated_at ASC, p.id ASC',
  created_desc: 'p.id DESC',
  created_asc: 'p.id ASC',
  title: 'p.title COLLATE NOCASE ASC',
  title_desc: 'p.title COLLATE NOCASE DESC',
  rating_desc: 'p.rating_sum DESC, p.rating_count DESC, p.id DESC',
  rating_asc: 'p.rating_sum ASC, p.rating_count ASC, p.id ASC',
};

async function listPagesHtml({ site, role, args }) {
  const wantedTags = [
    ...new Set(
      String(args.tags ?? args.tag ?? '')
        .split(/[,\s]+/)
        .map((tag) => tag.trim().toLowerCase())
        .filter(Boolean)
    ),
  ];
  const prefix = String(args.prefix ?? '')
    .trim()
    .toLowerCase();
  const limit = Math.min(100, Math.max(1, Number.parseInt(args.limit, 10) || 20));
  const orderKey = String(args.order ?? '').toLowerCase();
  const order = ORDER_SQL[orderKey] ?? ORDER_SQL.updated_desc;

  let minRatings = Number.parseInt(args.min_ratings, 10);
  if (!Number.isFinite(minRatings)) minRatings = orderKey.startsWith('rating_') ? 1 : 0;
  minRatings = Math.max(0, Math.min(10000, minRatings));

  let sql = `SELECT p.id, p.slug, p.title, p.read_role, p.updated_at, p.rating_sum, p.rating_count,
                    u.username AS updated_by
               FROM pages p
               LEFT JOIN users u ON u.id = p.updated_by
              WHERE p.site_id = ? AND p.deleted_at IS NULL`;
  const params = [site.id];
  if (minRatings > 0) {
    sql += ' AND p.rating_count >= ?';
    params.push(minRatings);
  }
  if (prefix) {
    sql += ' AND substr(p.slug, 1, ?) = ?';
    params.push(prefix.length, prefix);
  }
  sql += ` ORDER BY ${order}`;

  const rows = await all(sql, params);
  let pages = rows.filter((page) => canReadPage(role, page));

  if (wantedTags.length) {
    const tagRows = await all('SELECT page_id, tag FROM page_tags WHERE site_id = ?', [site.id]);
    const map = new Map();
    for (const row of tagRows) {
      if (!map.has(row.page_id)) map.set(row.page_id, new Set());
      map.get(row.page_id).add(row.tag);
    }
    pages = pages.filter((page) => wantedTags.every((tag) => map.get(page.id)?.has(tag)));
  }

  const total = pages.length;
  pages = pages.slice(0, limit);

  if (!pages.length) return '<div class="list-pages"><p class="empty">没有匹配的页面。</p></div>';

  const items = pages
    .map(
      (page) => `<li>
    <a href="/${site.slug}/${page.slug}">${escapeHtml(page.title)}</a>
    <span class="meta">${escapeHtml(page.updated_at)}${
        page.updated_by ? ` · ${escapeHtml(page.updated_by)}` : ''
      }</span>
  </li>`
    )
    .join('');

  return `<div class="list-pages">
  <p class="meta">共 ${total} 个结果${total > pages.length ? `，显示前 ${pages.length} 个` : ''}</p>
  <ul>${items}</ul>
</div>`;
}

// 页面、预览、导航共用：解析 join / ListPages，并带上读者上下文。
export async function resolveContentModules(
  ast,
  {
    site,
    user = null,
    role = null,
    viewerRole = null,
    next = null,
    joinPending = false,
    notice = null,
    preview = false,
  }
) {
  return resolveModules(ast, async (node) => {
    if (node.name === 'join') {
      if (preview) {
        return '<section class="join-module"><h2>加入这个站点</h2><p class="meta">加入表单会在页面发布后显示。</p></section>';
      }
      return joinPanelHtml({ user, site, role, pending: joinPending, notice, next });
    }
    if (node.name === 'listpages') {
      return listPagesHtml({
        site,
        role: viewerRole ?? role,
        args: parseModuleArgs(node.args),
      });
    }
    if (node.name === 'forumstart') {
      const readRole = viewerRole ?? role;
      const categories = (await listCategories(site.id)).filter(
        (category) => !category.is_page_discussion && canReadCategory(readRole, category)
      );
      const rows = await all(
        `SELECT t.*, c.name AS category_name, c.min_read_role AS category_min_read_role
           FROM forum_threads t
           JOIN forum_categories c ON c.id = t.category_id
          WHERE t.site_id = ? AND t.deleted_at IS NULL AND c.is_page_discussion = 0
          ORDER BY t.is_pinned DESC, t.updated_at DESC
          LIMIT 200`,
        [site.id]
      );
      const readable = await filterReadableThreads(site, readRole, rows);
      const threadsByCategory = new Map(categories.map((category) => [category.id, []]));
      for (const thread of readable) {
        threadsByCategory.get(thread.category_id)?.push(thread);
      }
      return `<div class="forum-module">${forumIndexBody({
        user,
        site,
        categories,
        threadsByCategory,
      })}</div>`;
    }
    if (node.name === 'forumcategory') {
      const readRole = viewerRole ?? role;
      const args = parseModuleArgs(node.args);
      const slug = String(args.category ?? '').trim().toLowerCase();
      const category = slug
        ? await one('SELECT * FROM forum_categories WHERE site_id = ? AND slug = ?', [site.id, slug])
        : null;
      if (!category || category.is_page_discussion || !canReadCategory(readRole, category)) {
        return '<div class="forum-module"><p class="empty">没有可显示的分类。</p></div>';
      }
      const rows = await all(
        `SELECT t.*, c.name AS category_name, c.min_read_role AS category_min_read_role
           FROM forum_threads t
           JOIN forum_categories c ON c.id = t.category_id
          WHERE t.site_id = ? AND t.category_id = ? AND t.deleted_at IS NULL
          ORDER BY t.is_pinned DESC, t.updated_at DESC
          LIMIT 200`,
        [site.id, category.id]
      );
      const threads = await filterReadableThreads(site, readRole, rows);
      return `<div class="forum-module">
  <h3><a href="/${site.slug}/_forum/${encodeURIComponent(category.slug)}">${escapeHtml(
        category.name
      )}</a></h3>
  ${threadListHtml(site, threads.slice(0, 20))}
</div>`;
    }
    if (node.name === 'newthread') {
      const args = parseModuleArgs(node.args);
      const slug = String(args.category ?? 'general').trim().toLowerCase();
      const category = await one('SELECT * FROM forum_categories WHERE site_id = ? AND slug = ?', [
        site.id,
        slug,
      ]);
      if (!category || category.is_page_discussion || !canReadCategory(viewerRole ?? role, category)) {
        return '<div class="forum-module"><p class="empty">没有可用的发帖分类。</p></div>';
      }
      if (preview) {
        return '<div class="forum-module"><p class="meta">发帖表单会在页面发布后显示。</p><button type="button" disabled>发布新帖</button></div>';
      }
      return `<div class="forum-module">${newThreadFormHtml({
        site,
        categorySlug: category.slug,
        user,
      })}</div>`;
    }
    return '';
  });
}
