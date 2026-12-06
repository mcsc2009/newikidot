import { escapeHtml } from '../lib/parser/render.js';
import { layout } from './layout.js';

export function homeView({
  user,
  sites,
  siteCount = 0,
  pageCount = 0,
  recentActive = [],
  recentCreated = [],
  randomSite = null,
  error = null,
  errors = [],
  activity = [],
}) {
  const errorHtml = error ? `<p class="form-error">${escapeHtml(error)}</p>` : '';

  const cta = user
    ? `<a class="button" href="#create">创建新站点</a>
       <span class="meta">已登录为 ${escapeHtml(user.username)}</span>`
    : `<a class="button" href="/register">免费注册</a>
       <a class="button ghost" href="/login">登录</a>`;

  const createBox = user
    ? `<form class="create-site" id="create" method="post" action="/api/sites">
  <h2>创建站点</h2>
  <div class="field-row">
    <input name="slug" placeholder="slug（3-32 位小写字母/数字/连字符）" required>
    <input name="display_name" placeholder="站点名称" required>
    <button type="submit">创建</button>
  </div>
  ${errorHtml}
</form>`
    : '';

  const list = sites.length
    ? `<ul class="site-list">${sites
        .map(
          (s, i) => `<li class="site-card" style="--i: ${i}">
    <a class="site-name" href="/${s.slug}">${escapeHtml(s.display_name)}</a>
    <div class="meta"><code>/${s.slug}</code> · ${s.page_count} 个页面${user ? ` · 站长 ${escapeHtml(s.owner ?? '')}` : ''}</div>
  </li>`
        )
        .join('')}</ul>`
    : `<p class="empty">还没有站点。${
        user ? '<a href="#create">创建第一个</a>' : '<a href="/register">注册后创建第一个</a>'
      }。</p>`;

  const logItems = errors.length
    ? errors
        .map(
          (entry) => `<li>
    <span class="log-time">${escapeHtml(entry.last_at)}</span>
    <span class="log-scope">${escapeHtml(entry.site_slug ? `/${entry.site_slug}` : '全站')}</span>
    <span class="log-method">${escapeHtml(entry.method)}</span>
    <span class="log-path">${escapeHtml(entry.path)}</span>
    <span class="log-kind">${escapeHtml(entry.description)}</span>
    ${entry.count > 1 ? `<span class="log-count">${Number(entry.count)} 次</span>` : ''}
  </li>`
        )
        .join('')
    : '<li class="empty">最近 24 小时没有记录到错误，服务正在监控中。</li>';

  const activityItems = activity.length
    ? activity
        .map(
          (entry) => `<li>
    <span class="log-time">${escapeHtml(entry.created_at)}</span>
    <span class="log-scope">${escapeHtml(entry.site_slug ? `/${entry.site_slug}` : '全站')}</span>
    <span class="log-kind log-activity">${escapeHtml(entry.description)}</span>
    <span class="log-path">${escapeHtml(entry.title)}</span>
  </li>`
        )
        .join('')
    : '<li class="empty">最近 24 小时还没有公开活动。</li>';

  const discovery = sites.length
    ? `<section class="discovery">
  <div class="section-head">
    <h2>去逛逛</h2>
    <span class="meta">发现其他 wiki</span>
  </div>
  <div class="discovery-grid">
    <div class="discovery-card">
      <h3>最近活跃</h3>
      ${
        recentActive.length
          ? `<ul>${recentActive
              .map(
                (site) => `<li><a href="/${site.slug}">${escapeHtml(
                  site.display_name
                )}</a><span class="meta">${escapeHtml(site.last_activity)}</span></li>`
              )
              .join('')}</ul>`
          : '<p class="meta">还没有站点活动。</p>'
      }
    </div>
    <div class="discovery-card">
      <h3>最近创建</h3>
      <ul>${recentCreated
        .map(
          (site) =>
            `<li><a href="/${site.slug}">${escapeHtml(site.display_name)}</a><span class="meta">${escapeHtml(
              site.created_at
            )}</span></li>`
        )
        .join('')}</ul>
    </div>
    <div class="discovery-card random-card">
      <h3>随便看看</h3>
      ${
        randomSite
          ? `<p><a class="button ghost" href="/${randomSite.slug}">随机去一个站</a></p>
             <p class="meta">这次是 ${escapeHtml(randomSite.display_name)}</p>`
          : '<p class="meta">还没有可去的站点。</p>'
      }
    </div>
  </div>
</section>`
    : '';

  const body = `<section class="hero">
  <p class="kicker">wiki farm</p>
  <h1>newikidot</h1>
  <p class="lede">开一个站点，用 wikitext 写页面。没有构建流程，打开就能写。</p>
  <div class="cta-row">${cta}</div>
  <div class="stats">
    <span><strong>${siteCount}</strong> 个站点</span>
    <span><strong>${pageCount}</strong> 个页面</span>
  </div>
  <p class="oss">开源可验证 · <a href="https://github.com/mcsc2009/newikidot" target="_blank" rel="noopener">github.com/mcsc2009/newikidot</a> · <a href="https://github.com/mcsc2009/newikidot/blob/main/LICENSE" target="_blank" rel="noopener">Apache-2.0</a></p>
</section>

<section class="features">
  <div class="feature" style="--i: 0">
    <h3>即刻开站</h3>
    <p>填一个名字和 slug，站点马上可用，没有构建流程。</p>
  </div>
  <div class="feature" style="--i: 1">
    <h3>版本历史</h3>
    <p>每次保存都会留下一条修订，随时回看旧稿。</p>
  </div>
  <div class="feature" style="--i: 2">
    <h3>实时预览</h3>
    <p>左边写 wikitext，右边即时看到渲染结果。</p>
  </div>
</section>

${createBox}

${discovery}

<section class="sites-section">
  <div class="section-head">
    <h2>全部站点</h2>
    <span class="meta">共 ${siteCount} 个</span>
  </div>
  ${list}
</section>

<section class="public-log" aria-live="polite">
  <div class="log-columns">
    <div class="log-panel">
      <div class="section-head">
        <h2>日常日志</h2>
        <span class="meta">最近 24 小时 · 已脱敏 · 每 10 秒刷新</span>
      </div>
      <p class="meta">公开服务器正在处理的事：新建站点、编辑页面、重命名、删除与恢复。不含账号、IP、令牌、请求参数或私有页面内容。</p>
      <ul id="public-activity-log" class="public-log-list">${activityItems}</ul>
    </div>
    <div class="log-panel">
      <div class="section-head">
        <h2>错误日志</h2>
        <span class="meta">最近 24 小时聚合 · 已脱敏 · 每 10 秒刷新</span>
      </div>
      <p class="meta">公开的是错误类别和发生位置，不包含内部报错原文、账号、邮箱、令牌、密码或请求参数。</p>
      <ul id="public-error-log" class="public-log-list">${logItems}</ul>
    </div>
  </div>
</section>
<script src="/public/error-log.js" defer></script>`;

  return layout({ title: 'newikidot', body, user });
}
