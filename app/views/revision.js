import { escapeHtml } from '../lib/parser/render.js';
import { layout } from './layout.js';
import { pageActions } from './actions.js';

export function revisionView({ user, site, page, revision, diff, canEdit }) {
  const base = `/${site.slug}/${page.slug}`;

  const rows = diff.tooLarge
    ? ''
    : diff.rows
        .map((row) => {
          const cls =
            row.type === 'add' ? ' class="diff-add"' : row.type === 'del' ? ' class="diff-del"' : '';
          const mark = row.type === 'add' ? '+' : row.type === 'del' ? '-' : ' ';
          return `<tr${cls}><td class="ln">${row.oldNo ?? ''}</td><td class="ln">${
            row.newNo ?? ''
          }</td><td class="code"><span class="diff-mark">${mark}</span> ${
            escapeHtml(row.text) || '&nbsp;'
          }</td></tr>`;
        })
        .join('');

  const diffBlock = diff.tooLarge
    ? '<p class="empty">内容超过 2000 行，无法生成行级 diff，可以直接回滚。</p>'
    : `<div class="diff-wrap"><table class="diff-table"><tbody>${rows}</tbody></table></div>`;

  const titleNote =
    revision.title !== page.title
      ? `<p class="meta">标题变化：${escapeHtml(revision.title)} → ${escapeHtml(page.title)}</p>`
      : '';

  const rollback = canEdit
    ? `<form method="post" action="/api/${site.slug}/${page.slug}/rollback" class="rollback-form">
    <input type="hidden" name="revision_id" value="${revision.id}">
    <button type="submit" class="button">回滚到这个版本</button>
    <span class="meta">回滚会生成一条新修订，不会删除历史。</span>
  </form>`
    : '<p class="meta">只有编辑者可以回滚。</p>';

  const body = `<h1>版本对比</h1>
<p class="meta">
  <a href="${base}/history">返回修订列表</a> ·
  第 ${revision.id} 版（${escapeHtml(revision.created_at)}，${escapeHtml(revision.author ?? '')}）
  对比当前版本
</p>
${titleNote}
${diffBlock}
${rollback}
${pageActions({ site, page, active: 'history' })}`;

  return layout({ title: `对比 ${page.title}`, body, user, site });
}
