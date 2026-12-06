import { escapeHtml } from '../lib/parser/render.js';
import { layout } from './layout.js';

function excerpt(value) {
  return escapeHtml(
    String(value ?? '')
      .replace(/\[\[[^\]]*\]\]/g, ' ')
      .replace(/\s+/g, ' ')
      .slice(0, 160)
  );
}

export function userProfileView({ user, site, profile, revisions, posts, ratings }) {
  const revisionItems = revisions.length
    ? revisions
        .map(
          (row) => `<li>
      <a href="/${site.slug}/${row.slug}">${escapeHtml(row.title)}</a>
      <span class="meta">${escapeHtml(row.created_at)}</span>
    </li>`
        )
        .join('')
    : '<li class="empty">还没有页面编辑。</li>';

  const postItems = posts.length
    ? posts
        .map(
          (row) => `<li>
      <a href="/${site.slug}/_forum/thread/${row.thread_id}">${escapeHtml(row.thread_title)}</a>
      <span class="meta">${escapeHtml(row.created_at)}</span>
      <p class="search-excerpt">${excerpt(row.content)}</p>
    </li>`
        )
        .join('')
    : '<li class="empty">还没有论坛帖子。</li>';

  const ratingItems = ratings.length
    ? ratings
        .map(
          (row) => `<li>
      <a href="/${site.slug}/${row.slug}">${escapeHtml(row.title)}</a>
      <span class="meta">${Number(row.value) > 0 ? '+1' : '-1'} · ${escapeHtml(
        row.updated_at
      )}</span>
    </li>`
        )
        .join('')
    : '<li class="empty">还没有页面评分。</li>';

  const body = `<p class="meta"><a href="/${site.slug}">${escapeHtml(
    site.display_name
  )}</a> / 用户</p>
<h1>${escapeHtml(profile.username)}</h1>
<p class="meta">加入于 ${escapeHtml(profile.created_at)} · 最近编辑 ${revisions.length} 次 · 帖子 ${posts.length} 条 · 评分 ${ratings.length} 次</p>

<section class="profile-section">
  <h2>最近编辑</h2>
  <ul class="page-list">${revisionItems}</ul>
</section>
<section class="profile-section">
  <h2>论坛帖子</h2>
  <ul class="page-list">${postItems}</ul>
</section>
<section class="profile-section">
  <h2>页面评分</h2>
  <ul class="page-list">${ratingItems}</ul>
</section>`;

  return layout({
    title: `${profile.username} · ${site.display_name}`,
    body,
    user,
    site,
  });
}
