import { escapeHtml } from '../lib/parser/render.js';
import { layout } from './layout.js';
import { pageActions } from './actions.js';

export function historyView({ user, site, page, revisions, canEdit }) {
  const items = revisions.length
    ? revisions
        .map(
          (r) => `<li class="revision">
  <div class="revision-head">
    <strong>${escapeHtml(r.title)}</strong>
    <span class="meta">${escapeHtml(r.created_at)} · ${escapeHtml(r.author ?? '')}</span>
    <a class="small" href="/${site.slug}/${page.slug}/history/${r.id}">对比当前版本</a>
  </div>
</li>`
        )
        .join('')
    : '<p class="empty">还没有修订记录。</p>';

  const body = `<h1>修订历史：${escapeHtml(page.title)}</h1>
<p class="meta"><a href="/${site.slug}/${page.slug}">返回页面</a>${
    canEdit ? ' · 点击任意版本可对比并回滚' : ''
  }</p>
<ol class="revision-list">${items}</ol>
${pageActions({ site, page, active: 'history' })}`;

  return layout({ title: `历史 ${page.title}`, body, user, site });
}
