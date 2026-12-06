import { escapeHtml } from '../lib/parser/render.js';

export function pageActions({
  site,
  page,
  active = '',
  canManage = false,
  canDelete = false,
  locked = false,
  canEdit = true,
  discussionCount = 0,
}) {
  const base = `/${site.slug}/${page.slug}`;
  const item = (key, href, label) =>
    `<a class="page-action${active === key ? ' active' : ''}"${
      active === key ? ' aria-current="page"' : ''
    } href="${href}">${label}</a>`;

  const deleteForm = canDelete
    ? `<form method="post" action="/api${base}/delete" class="inline-form page-action-form"
      onsubmit="return confirm('确定删除这个页面吗？删除后可在管理页恢复。')">
      <input type="hidden" name="confirm" value="${escapeHtml(page.slug)}">
      <button type="submit" class="page-action page-action-danger">删除</button>
    </form>`
    : '';

  return `<nav class="page-actions" aria-label="页面操作">
    ${canEdit ? item('edit', `${base}/edit`, '编辑') : ''}
    ${item('source', `${base}/source`, '查看页面源代码')}
    ${item('tags', `${base}/tags`, '标签')}
    ${item('history', `${base}/history`, '查看页面历史')}
    ${deleteForm}
    ${item('discuss', `${base}/_discuss`, `讨论 (${Number(discussionCount)})`)}
    ${
      canManage
        ? `<form method="post" action="/api${base}/lock" class="inline-form page-action-form">
      <button type="submit" class="page-action">${locked ? '解除锁定' : '锁定页面'}</button>
    </form>`
        : ''
    }
  </nav>`;
}
