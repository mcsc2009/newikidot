import { escapeHtml } from '../lib/parser/render.js';
import { DB_LABEL } from '../lib/db.js';

export function layout({ title, body, user = null, site = null }) {
  const crumb = site
    ? `<span class="crumb">/</span><a class="site-name" href="/${site.slug}">${escapeHtml(
        site.display_name
      )}</a>`
    : '';
  const siteNav = site
    ? `<nav class="site-nav" aria-label="站点导航">
    <a href="/${site.slug}/start">首页</a>
    <a href="/${site.slug}/_all">所有页面</a>
    <a href="/${site.slug}/_search">搜索</a>
    <a href="/${site.slug}/_recent">最近更改</a>
    <a href="/${site.slug}/_tags">标签</a>
    <a href="/${site.slug}/_forum">论坛</a>
    <a href="/${site.slug}/_manage">管理</a>
  </nav>`
    : '';
  const docTitle = title && title !== 'newikidot' ? `${title} · newikidot` : 'newikidot';

  const userNav = user
    ? `<span class="who">${escapeHtml(user.username)}</span>
       <a href="/account">账户</a>
       <form method="post" action="/api/auth/logout" class="inline-form">
         <button type="submit" class="linkish">登出</button>
       </form>`
    : `<a href="/login">登录</a><a href="/register">注册</a>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(docTitle)}</title>
<link rel="stylesheet" href="/public/style.css">
</head>
<body>
<header class="topbar">
  <a class="brand" href="/">newikidot</a>
  ${crumb}
  <nav class="user-nav">${userNav}</nav>
</header>
${siteNav}
<div class="nav-top-slot"><!--nav:top--></div>
<div class="shell">
  <aside class="nav-side-slot"><!--nav:side--></aside>
  <main class="container">
${body}
  </main>
</div>
<footer class="footer">newikidot · Hono + ${DB_LABEL}</footer>
</body>
</html>`;
}

export function statusView({ user, code, title, message, extra = '' }) {
  const body = `<section class="notice">
  <h1>${code} ${escapeHtml(title)}</h1>
  <p>${escapeHtml(message)}</p>
  ${extra}
  <p><a href="/">返回首页</a></p>
</section>`;
  return layout({ title, body, user });
}
