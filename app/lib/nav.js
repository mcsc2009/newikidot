import { one } from './db.js';
import { canReadPage } from './permission.js';
import { parse } from './parser/parse.js';
import { render } from './parser/render.js';
import { resolveContentModules } from './modules.js';

// 把 nav:top / nav:side 的 wikitext 渲染成 HTML。只在请求时执行，不写入缓存。
export async function buildNav(source, { site, user, role, viewerRole }) {
  const ast = await parse(String(source ?? ''), {
    site: site.slug,
    visited: new Set(),
    getPageContent: async (slug) => {
      const page = await one(
        'SELECT read_role, content FROM pages WHERE site_id = ? AND slug = ? AND deleted_at IS NULL',
        [site.id, slug]
      );
      if (!page || !canReadPage(viewerRole, page)) return null;
      return page.content;
    },
  });

  await resolveContentModules(ast, {
    site,
    user,
    role,
    viewerRole,
    next: `/${site.slug}/start`,
  });

  return render(ast);
}
