import { escapeHtml } from '../lib/parser/render.js';
import { layout } from './layout.js';

export function allPagesView({ user, site, pages, activeTag, total }) {  const list = pages.length
    ? `<ul class="page-list">${pages
        .map(
          (page) => `<li>
    <a href="/${site.slug}/${page.slug}">${escapeHtml(page.title)}</a>
    <span class="meta">${escapeHtml(page.updated_at)}${
            page.updated_by ? ` · ${escapeHtml(page.updated_by)}` : ''
          }</span>
    <span class="tags">${(page.tags ?? [])
      .map(
        (tag) =>
          `<a class="tag small" href="/${site.slug}/_all?tag=${encodeURIComponent(tag)}">${escapeHtml(
            tag
          )}</a>`
      )
      .join('')}</span>
  </li>`
        )
        .join('')}</ul>`
    : `<p class="empty">${
        activeTag ? `没有带「${escapeHtml(activeTag)}」标签的页面。` : '还没有可浏览的页面。'
      }</p>`;

  const body = `<h1>所有页面</h1>
<p class="meta">共 ${total} 个页面${activeTag ? `，当前筛选标签「${escapeHtml(activeTag)}」` : ''}${
    activeTag ? ` · <a href="/${site.slug}/_all">清除筛选</a>` : ''
  }</p>
${list}`;

  return layout({ title: `所有页面 · ${site.display_name}`, body, user, site });
}

export function tagsIndexView({ user, site, tags }) {
  const cloud = tags.length
    ? `<div class="tag-cloud">${tags
        .map(
          (item) =>
            `<a class="tag" href="/${site.slug}/_all?tag=${encodeURIComponent(item.tag)}">${escapeHtml(
              item.tag
            )} <span class="tag-count">${item.count}</span></a>`
        )
        .join('')}</div>`
    : '<p class="empty">这个站点还没有标签。</p>';

  const body = `<h1>标签</h1>
<p class="meta">共 ${tags.length} 个标签，点击可筛选页面。</p>
${cloud}`;

  return layout({ title: `标签 · ${site.display_name}`, body, user, site });
}

export function recentChangesView({ user, site, recent }) {
  const items = recent.length
    ? recent
        .map((row) => {
          if (row.kind === 'delete' || row.kind === 'auto_delete') {
            const auto = row.kind === 'auto_delete';
            return `<li class="activity-item">
    <span class="badge">${auto ? '评分删除' : '删除'}</span>
    <span class="activity-title">${escapeHtml(row.title)}</span>
    <span class="meta">${auto && row.detail ? `${escapeHtml(row.detail)} · ` : ''}${escapeHtml(
              row.created_at
            )}${row.author ? ` · ${escapeHtml(row.author)}` : ''}</span>
  </li>`;
          }
          if (row.kind === 'restore') {
            return `<li class="activity-item">
    <span class="badge">恢复</span>
    <a class="activity-title" href="/${site.slug}/${row.slug}">${escapeHtml(row.title)}</a>
    <span class="meta">${escapeHtml(row.created_at)}${
              row.author ? ` · ${escapeHtml(row.author)}` : ''
            }</span>
  </li>`;
          }
          if (row.kind === 'rename') {
            return `<li class="activity-item">
    <span class="badge">重命名</span>
    <a class="activity-title" href="/${site.slug}/${row.slug}">${escapeHtml(row.title)}</a>
    <span class="meta">${escapeHtml(row.detail ?? '')} · ${escapeHtml(row.created_at)}${
              row.author ? ` · ${escapeHtml(row.author)}` : ''
            }</span>
  </li>`;
          }
          return `<li class="activity-item">
    <span class="badge">编辑</span>
    <a class="activity-title" href="/${site.slug}/${row.slug}">${escapeHtml(row.title)}</a>
    <span class="meta">${escapeHtml(row.created_at)}${
            row.author ? ` · ${escapeHtml(row.author)}` : ''
          }</span>
  </li>`;
        })
        .join('')
    : '<p class="empty">还没有活动记录。</p>';

  const body = `<h1>最近更改</h1>
<p class="meta">最近 ${recent.length} 条页面编辑、重命名和删除记录。</p>
<ol class="activity-list">${items}</ol>`;

  return layout({ title: `最近更改 · ${site.display_name}`, body, user, site });
}

export function searchView({ user, site, query, results }) {
  const rows = results.length
    ? results
        .map(
          (page) => `<li>
    <a href="/${site.slug}/${page.slug}">${escapeHtml(page.title)}</a>
    <span class="meta">${escapeHtml(page.updated_at)}${
            page.read_role !== 'public' ? ' · 受限页面' : ''
          }</span>
    <p class="search-excerpt">${escapeHtml(
      String(page.content ?? '')
        .replace(/\[\[[^\]]*\]\]/g, ' ')
        .replace(/\s+/g, ' ')
        .slice(0, 180)
    )}</p>
  </li>`
        )
        .join('')
    : query
      ? '<p class="empty">没有找到匹配的页面。</p>'
      : '<p class="empty">输入关键词搜索这个站点的页面。</p>';

  const body = `<h1>搜索</h1>
<form method="get" action="/${site.slug}/_search" class="search-form">
  <input name="q" value="${escapeHtml(query)}" maxlength="100" placeholder="搜索标题或正文" autofocus>
  <button type="submit">搜索</button>
</form>
${query ? `<p class="meta">「${escapeHtml(query)}」的搜索结果：${results.length} 个页面。</p>` : ''}
<ul class="page-list search-results">${rows}</ul>`;

  return layout({ title: `搜索 · ${site.display_name}`, body, user, site });
}
