import { escapeHtml } from '../lib/parser/render.js';
import { layout } from './layout.js';
import { pageActions } from './actions.js';

export function tagsView({ user, site, page, tags, canEdit }) {
  const base = `/${site.slug}/${page.slug}`;
  const list = tags.length
    ? `<div class="tags">${tags
        .map(
          (tag) =>
            `<a class="tag" href="/${site.slug}/_manage?tag=${encodeURIComponent(
              tag
            )}">${escapeHtml(tag)}</a>`
        )
        .join('')}</div>`
    : '<p class="empty">这个页面还没有标签。</p>';

  const editLink = canEdit
    ? `<p class="meta"><a href="${base}/edit">编辑页面并修改标签</a></p>`
    : '';

  const body = `<h1>标签：${escapeHtml(page.title)}</h1>
<p class="meta"><a href="${base}">返回页面</a></p>
${list}
${editLink}
${pageActions({ site, page, active: 'tags' })}`;

  return layout({ title: `标签 ${page.title}`, body, user, site });
}
