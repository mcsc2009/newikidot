import { escapeHtml } from '../lib/parser/render.js';
import { layout } from './layout.js';
import { pageActions } from './actions.js';

export function sourceView({ user, site, page }) {
  const base = `/${site.slug}/${page.slug}`;
  const source = page.content
    ? `<pre class="page-source"><code>${escapeHtml(page.content)}</code></pre>`
    : '<p class="empty">这个页面还没有内容。</p>';

  const body = `<h1>源代码：${escapeHtml(page.title)}</h1>
<p class="meta"><a href="${base}">返回页面</a> · 只读视图</p>
${source}
${pageActions({ site, page, active: 'source' })}`;

  return layout({ title: `源代码 ${page.title}`, body, user, site });
}
