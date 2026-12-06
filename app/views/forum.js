import { escapeHtml } from '../lib/parser/render.js';
import { FORUM_READ_LABELS } from '../lib/forum.js';
import { layout } from './layout.js';

function threadMeta(site, thread) {
  const badges = [];
  if (thread.is_pinned) badges.push('<span class="badge">置顶</span>');
  if (thread.is_locked) badges.push('<span class="badge">已锁定</span>');
  if (thread.page_id) badges.push('<span class="badge">页面讨论</span>');
  return `<li class="forum-thread-row">
    <div class="forum-thread-main">
      <a class="forum-thread-title" href="/${site.slug}/_forum/thread/${thread.id}">${escapeHtml(
        thread.title
      )}</a>
      ${badges.join('')}
      <span class="meta">${escapeHtml(thread.category_name ?? '')}${
        thread.last_post_at ? ` · 最后回复 ${escapeHtml(thread.last_post_at)}` : ''
      }</span>
    </div>
    <span class="forum-thread-count">${Number(thread.post_count ?? 0)} 帖</span>
  </li>`;
}

export function threadListHtml(site, threads) {
  return threads.length
    ? `<ul class="forum-thread-list">${threads.map((thread) => threadMeta(site, thread)).join('')}</ul>`
    : '<p class="empty">还没有线程。</p>';
}

export function newThreadFormHtml({ site, categorySlug, user }) {
  if (!user) {
    return `<p class="meta"><a href="/login">登录</a>后可以发新帖。</p>`;
  }
  return `<form method="post" action="/api/${site.slug}/_forum/thread" class="forum-form">
    <input type="hidden" name="category_slug" value="${escapeHtml(categorySlug)}">
    <label>标题
      <input name="title" maxlength="200" required>
    </label>
    <label>正文
      <textarea name="content" rows="6" required placeholder="支持 wikitext"></textarea>
    </label>
    <button type="submit">发布新帖</button>
  </form>`;
}

export function forumIndexBody({ user, site, categories, threadsByCategory, canManage = false }) {
  const cards = categories.length
    ? categories
        .map((category) => {
          const threads = (threadsByCategory.get(category.id) ?? []).slice(0, 3);
          return `<section class="forum-category">
      <div class="forum-category-head">
        <h2><a href="/${site.slug}/_forum/${encodeURIComponent(category.slug)}">${escapeHtml(
            category.name
          )}</a></h2>
        <span class="meta">${threadsByCategory.get(category.id)?.length ?? 0} 帖 · ${escapeHtml(
            FORUM_READ_LABELS[category.min_read_role] ?? category.min_read_role
          )}</span>
      </div>
      ${category.description ? `<p class="meta">${escapeHtml(category.description)}</p>` : ''}
      ${threadListHtml(site, threads)}
    </section>`;
        })
        .join('')
    : '<p class="empty">还没有论坛分类。</p>';

  const adminPanel = canManage
    ? `<section class="forum-compose">
  <h2>分类管理</h2>
  <form method="post" action="/api/${site.slug}/_forum/category" class="forum-form">
    <div class="editor-meta">
      <label>slug
        <input name="slug" pattern="[a-z0-9-]{1,32}" required>
      </label>
      <label>名称
        <input name="name" maxlength="100" required>
      </label>
      <label>阅读权限
        <select name="min_read_role">
          <option value="reader">所有访客</option>
          <option value="member">站点成员</option>
          <option value="editor">编辑者</option>
        </select>
      </label>
    </div>
    <label>说明
      <input name="description" maxlength="500">
    </label>
    <button type="submit">新建分类</button>
  </form>
  <ul class="forum-category-admin">
    ${categories
      .map(
        (category) => `<li>
      <strong>${escapeHtml(category.name)}</strong>
      <span class="meta">${escapeHtml(category.slug)}</span>
      ${
        category.is_page_discussion
          ? '<span class="badge">页面讨论容器</span>'
          : `<form method="post" action="/api/${site.slug}/_forum/category/${category.id}/delete" class="inline-form">
        <button type="submit" class="link-button">删除</button>
      </form>`
      }
    </li>`
      )
      .join('')}
  </ul>
</section>`
    : '';

  return `<h1>论坛</h1>
<p class="meta">页面讨论和独立论坛共用一套线程。</p>
${cards}
${adminPanel}`;
}

export function forumIndexView({ user, site, categories, threadsByCategory, canManage }) {
  return layout({
    title: `论坛 · ${site.display_name}`,
    body: forumIndexBody({ user, site, categories, threadsByCategory, canManage }),
    user,
    site,
  });
}

export function forumCategoryBody({
  user,
  site,
  category,
  threads,
  page,
  pageCount,
  canManage,
}) {
  const list = threadListHtml(site, threads);
  const pager =
    pageCount > 1
      ? `<p class="forum-pager">${page > 1 ? `<a href="?page=${page - 1}">上一页</a>` : ''}
        <span class="meta">第 ${page} / ${pageCount} 页</span>
        ${page < pageCount ? `<a href="?page=${page + 1}">下一页</a>` : ''}</p>`
      : '';
  const composer =
    user && !category.is_page_discussion
      ? `<section class="forum-compose">
    <h2>发新帖</h2>
    ${newThreadFormHtml({ site, categorySlug: category.slug, user })}
  </section>`
      : category.is_page_discussion
        ? '<p class="meta">页面讨论从各个页面底部发起。</p>'
        : `<p class="meta"><a href="/login">登录</a>后可以发新帖。</p>`;

  return `<p class="meta"><a href="/${site.slug}/_forum">论坛首页</a></p>
<h1>${escapeHtml(category.name)}</h1>
<p class="meta">${escapeHtml(FORUM_READ_LABELS[category.min_read_role] ?? category.min_read_role)}${
    category.description ? ` · ${escapeHtml(category.description)}` : ''
  }</p>
${list}
${pager}
${composer}`;
}

export function forumCategoryView(props) {
  const { user, site, category } = props;
  return layout({
    title: `${category.name} · ${site.display_name}`,
    body: forumCategoryBody(props),
    user,
    site,
  });
}

export function forumThreadBody({
  user,
  site,
  category,
  thread,
  posts,
  page,
  canManage,
  replyTo = null,
}) {
  const postItems = posts
    .map((post) => {
      const canDelete = canManage || (user && Number(user.id) === Number(post.user_id));
      const replyLink = user
        ? `<a class="small" href="?reply_to=${post.id}#reply">回复</a>`
        : '';
      const deleteForm = canDelete
        ? `<form method="post" action="/api/${site.slug}/_forum/post/${post.id}/delete" class="inline-form">
        <button type="submit" class="link-button">删除</button>
      </form>`
        : '';
      const replyLabel = post.reply_to_id
        ? `<span class="meta">回复 @${escapeHtml(post.reply_username ?? '[已注销]')}</span>`
        : '';
      return `<li class="forum-post" id="p${post.id}">
      <div class="forum-post-head">
        <strong>${
          post.username
            ? `<a href="/${site.slug}/_user/${encodeURIComponent(post.username)}">${escapeHtml(
                post.username
              )}</a>`
            : '[已注销]'
        }</strong>
        <span class="meta">${escapeHtml(post.created_at)}</span>
        ${replyLabel}
        <span class="forum-post-actions">${replyLink}${deleteForm}</span>
      </div>
      <div class="content wiki-body">${post.content_html}</div>
    </li>`;
    })
    .join('');

  const replyTarget = replyTo
    ? `<p class="meta">正在回复 #${replyTo.id} @${escapeHtml(
        replyTo.username ?? '[已注销]'
      )} · <a href="?">取消</a></p>`
    : '';

  const replyBox = !user
    ? `<p class="meta"><a href="/login">登录</a>后可以回帖。</p>`
    : thread.is_locked
      ? '<p class="meta">这个线程已锁定，不能再回帖。</p>'
      : `<form method="post" action="/api/${site.slug}/_forum/thread/${thread.id}/reply"
             class="forum-form" id="reply">
    ${replyTo ? `<input type="hidden" name="reply_to_id" value="${replyTo.id}">` : ''}
    ${replyTarget}
    <label>回帖
      <textarea name="content" rows="5" required placeholder="支持 wikitext"></textarea>
    </label>
    <button type="submit">发表回复</button>
  </form>`;

  const adminActions = canManage
    ? `<div class="forum-admin">
    <form method="post" action="/api/${site.slug}/_forum/thread/${thread.id}/lock" class="inline-form">
      <button type="submit" class="button ghost small-button">${
        thread.is_locked ? '解除锁定' : '锁定线程'
      }</button>
    </form>
    <form method="post" action="/api/${site.slug}/_forum/thread/${thread.id}/delete" class="inline-form">
      <button type="submit" class="link-button">删除线程</button>
    </form>
  </div>`
    : '';

  const pageLink = thread.page_id
    ? `<p class="meta">关联页面：<a href="/${site.slug}/${escapeHtml(
        thread.page_slug ?? ''
      )}">${escapeHtml(thread.page_title ?? thread.page_slug ?? '')}</a></p>`
    : '';

  return `<p class="meta"><a href="/${site.slug}/_forum">论坛首页</a> / <a href="/${site.slug}/_forum/${encodeURIComponent(
    category.slug
  )}">${escapeHtml(category.name)}</a></p>
<h1>${escapeHtml(thread.title)}</h1>
<p class="meta">${Number(thread.post_count)} 帖${
    thread.is_locked ? ' · 已锁定' : ''
  }${thread.is_pinned ? ' · 置顶' : ''}</p>
${pageLink}
${adminActions}
<ul class="forum-post-list">${postItems || '<li class="empty">还没有帖子。</li>'}</ul>
${replyBox}`;
}

export function forumThreadView(props) {
  const { user, site, thread } = props;
  return layout({
    title: `${thread.title} · ${site.display_name}`,
    body: forumThreadBody(props),
    user,
    site,
  });
}

export function discussionView({ user, site, page }) {
  const body = `<p class="meta"><a href="/${site.slug}/${page.slug}">返回 ${escapeHtml(
    page.title
  )}</a></p>
<h1>发起讨论：${escapeHtml(page.title)}</h1>
<p class="meta">还没有人讨论这个页面。第一条帖子会同时创建讨论线程。</p>
<form method="post" action="/api/${site.slug}/${page.slug}/_discuss/reply" class="forum-form">
  <label>内容
    <textarea name="content" rows="7" required placeholder="支持 wikitext"></textarea>
  </label>
  <button type="submit">发起讨论</button>
</form>`;
  return layout({ title: `讨论 ${page.title}`, body, user, site });
}
