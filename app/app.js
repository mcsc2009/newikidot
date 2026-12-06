import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getSessionUser } from './lib/auth.js';
import { findSite, getRole, effectiveRole } from './lib/permission.js';
import { buildNav } from './lib/nav.js';
import { siteSlugSet } from './lib/modules.js';
import { markWikilinks } from './lib/wikilink.js';
import { rateLimit } from './lib/ratelimit.js';
import { sanitizeCustomCss } from './lib/css.js';
import { ensureCsrfToken, isUnsafeMethod, verifyCsrf } from './lib/csrf.js';
import { PUBLIC_ERROR_WINDOW_HOURS, recentErrors, recordError } from './lib/error-log.js';
import { PUBLIC_ACTIVITY_WINDOW_HOURS, recentActivity } from './lib/activity-log.js';
import { layout, statusView } from './views/layout.js';
import authRoutes from './routes/auth.js';
import siteRoutes from './routes/sites.js';
import systemRoutes from './routes/system.js';
import forumRoutes from './routes/forum.js';
import pageRoutes from './routes/pages.js';
import previewRoutes from './routes/preview.js';

export function createApp({ serveStatic } = {}) {
  const app = new Hono();

  // 静态资源由平台注入（Node 用 @hono/node-server，Netlify 走 CDN）
  if (serveStatic) app.use('/public/*', serveStatic);

  app.get('/favicon.ico', (c) => c.body(null, 204));

  app.use('*', async (c, next) => {
    await next();

    const headers = c.res.headers;
    headers.set(
      'Content-Security-Policy',
      "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'"
    );
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('X-Frame-Options', 'DENY');
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    for (const name of ['server', 'x-powered-by', 'via', 'x-request-id']) {
      headers.delete(name);
    }
  });

  app.use('*', async (c, next) => {
    c.set('user', await getSessionUser(c));
    await next();
  });

  // CSRF 防护：写请求校验 Origin/Referer，并要求 Cookie 与表单/请求头 token 一致。
  app.use('*', async (c, next) => {
    ensureCsrfToken(c);
    if (isUnsafeMethod(c.req.method) && !(await verifyCsrf(c))) {
      if (c.req.path.startsWith('/api/')) {
        return c.json({ ok: false, error: '请求校验失败，请刷新页面后重试' }, 403);
      }
      return c.html(
        statusView({
          user: c.get('user'),
          code: 403,
          title: '请求被拒绝',
          message: '表单校验失败，请刷新页面后重试。',
        }),
        403
      );
    }
    await next();
  });

  // 读取时注入自定义导航，并判定红蓝链；这两件事都不能写进页面缓存。
  const NON_SITE_SEGMENTS = new Set(['login', 'register', 'setup', 'account', 'api', 'public']);
  app.use('*', async (c, next) => {
    await next();
    if (!(c.res.headers.get('content-type') || '').includes('text/html')) return;

    let html = await c.res.text();
    const segment = c.req.path.split('/')[1] || '';
    const site = segment && !NON_SITE_SEGMENTS.has(segment) ? await findSite(segment) : null;

    if (site) {
      const user = c.get('user');
      const role = await getRole(user, site);
      const viewerRole = effectiveRole(user, site, role);
      const navTop = site.nav_top
        ? await buildNav(site.nav_top, { site, user, role, viewerRole })
        : '';
      const navSide = site.nav_side
        ? await buildNav(site.nav_side, { site, user, role, viewerRole })
        : '';
      html = html.replace('<!--nav:top-->', navTop).replace('<!--nav:side-->', navSide);
      const customCss = sanitizeCustomCss(site.custom_css);
      if (customCss) {
        html = html.replace(
          '</head>',
          `<style data-site="${site.slug}">\n${customCss}\n</style>\n</head>`
        );
      }
      if (html.includes('data-page="')) {
        html = markWikilinks(html, await siteSlugSet(site), site.slug);
      }
    } else {
      html = html.replace('<!--nav:top-->', '').replace('<!--nav:side-->', '');
    }

    const csrf = c.get('csrfToken');
    if (csrf) {
      html = html.replace('</head>', `<meta name="csrf-token" content="${csrf}">\n</head>`);
      html = html.replace(
        /<form\b[^>]*\bmethod=(["'])post\1[^>]*>/gi,
        (tag) => `${tag}<input type="hidden" name="_csrf" value="${csrf}">`
      );
    }

    const headers = new Headers(c.res.headers);
    headers.delete('content-length');
    c.res = new Response(html, {
      status: c.res.status,
      statusText: c.res.statusText,
      headers,
    });
  });

  app.use('/api/*', rateLimit({ name: 'api', limit: 300, windowMs: 60_000 }));
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: 512 * 1024,
      onError: (c) => c.json({ ok: false, error: '请求体过大' }, 413),
    })
  );
  app.use('/api/auth/register', rateLimit({ name: 'register', limit: 10, windowMs: 600_000 }));
  app.use('/api/auth/login', rateLimit({ name: 'login', limit: 20, windowMs: 600_000 }));
  app.use('/api/auth/setup', rateLimit({ name: 'setup', limit: 20, windowMs: 600_000 }));
  app.use('/api/preview', rateLimit({ name: 'preview', limit: 120, windowMs: 60_000 }));
  app.use('/api/sites', rateLimit({ name: 'sites', limit: 10, windowMs: 600_000 }));
  app.use('/api/:site/join', rateLimit({ name: 'join', limit: 20, windowMs: 600_000 }));
  app.use('/:site/_export', rateLimit({ name: 'export', limit: 20, windowMs: 60_000 }));
  app.use('/api/account/delete', rateLimit({ name: 'account', limit: 10, windowMs: 600_000 }));
  app.use('/api/error-logs', rateLimit({ name: 'error-logs', limit: 60, windowMs: 60_000 }));
  app.get('/api/error-logs', async (c) => {
    try {
      return c.json({
        ok: true,
        window_hours: PUBLIC_ERROR_WINDOW_HOURS,
        errors: await recentErrors(20),
      });
    } catch (error) {
      return c.json({ ok: false, errors: [], error: '日志暂时不可用' }, 503);
    }
  });

  app.use('/api/public-activity', rateLimit({ name: 'public-activity', limit: 60, windowMs: 60_000 }));
  app.get('/api/public-activity', async (c) => {
    try {
      return c.json({
        ok: true,
        window_hours: PUBLIC_ACTIVITY_WINDOW_HOURS,
        events: await recentActivity(12),
      });
    } catch (error) {
      return c.json({ ok: false, events: [], error: '日志暂时不可用' }, 503);
    }
  });

  // 保留字路由先注册，避免 /login 被当成站点
  app.route('/', authRoutes);
  app.route('/', previewRoutes);
  app.route('/', siteRoutes);
  app.route('/', systemRoutes);
  app.route('/', forumRoutes);
  app.route('/', pageRoutes);

  app.notFound((c) => {
    if (c.req.path.startsWith('/api/')) {
      return c.json({ ok: false, error: '未找到' }, 404);
    }
    return c.html(
      layout({
        title: '404',
        user: c.get('user'),
        body: `<section class="notice"><h1>404</h1><p>页面不存在。</p><p><a href="/">返回首页</a></p></section>`,
      }),
      404
    );
  });

  app.onError(async (err, c) => {
    console.error(err);
    const segment = c.req.path.split('/')[1] || '';
    const siteSlug =
      segment && !NON_SITE_SEGMENTS.has(segment) && /^[a-z0-9-]{3,32}$/.test(segment)
        ? segment
        : null;
    await recordError(c, err, siteSlug);
    if (c.req.path.startsWith('/api/')) {
      return c.json({ ok: false, error: '服务器错误' }, 500);
    }
    return c.html(
      statusView({
        user: c.get('user'),
        code: 500,
        title: '服务器错误',
        message: '出了点问题，请稍后再试。',
      }),
      500
    );
  });

  return app;
}

export const app = createApp();
