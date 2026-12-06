import { Hono } from 'hono';
import { one } from '../lib/db.js';
import { findSite, getRole, canReadPage, effectiveRole } from '../lib/permission.js';
import { parse } from '../lib/parser/parse.js';
import { render } from '../lib/parser/render.js';
import { resolveContentModules, siteSlugSet } from '../lib/modules.js';
import { markWikilinks } from '../lib/wikilink.js';

const preview = new Hono();

const MAX_CONTENT = 200_000;

preview.post('/api/preview', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ ok: false, error: '请先登录' }, 401);

  let body;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: '请求体不是合法 JSON' }, 400);
  }

  const wikitext = typeof body.wikitext === 'string' ? body.wikitext : '';
  if (wikitext.length > MAX_CONTENT) {
    return c.json({ ok: false, error: '内容过长' }, 413);
  }

  const siteSlug =
    typeof body.site === 'string' && /^[a-z0-9-]{3,32}$/.test(body.site) ? body.site : '';
  const pageSlug =
    typeof body.page === 'string' && /^[a-z0-9_-]{1,64}$/.test(body.page)
      ? body.page.toLowerCase()
      : '';

  let site = null;
  let role = null;
  let viewRole = null;
  if (siteSlug) {
    site = await findSite(siteSlug);
    if (site) {
      role = await getRole(user, site);
      viewRole = effectiveRole(user, site, role);
    }
  }

  const ast = await parse(wikitext, {
    site: site?.slug ?? '',
    visited: new Set(pageSlug ? [pageSlug] : []),
    getPageContent: async (slug) => {
      if (!site) return null;
      const page = await one(
        'SELECT read_role, content FROM pages WHERE site_id = ? AND slug = ? AND deleted_at IS NULL',
        [site.id, slug]
      );
      if (!page || !canReadPage(viewRole, page)) return null;
      return page.content;
    },
  });

  if (site) {
    await resolveContentModules(ast, {
      site,
      user,
      role,
      viewerRole: viewRole,
      next: pageSlug ? `/${site.slug}/${pageSlug}` : null,
      preview: true,
    });
  }

  let html = render(ast);
  if (site) {
    html = markWikilinks(html, await siteSlugSet(site), site.slug);
  }

  return c.json({ ok: true, html });
});

export default preview;
