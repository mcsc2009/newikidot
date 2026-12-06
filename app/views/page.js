import { escapeHtml } from '../lib/parser/render.js';
import { layout } from './layout.js';
import { pageActions } from './actions.js';

function ratingButtons({ site, page, user, options }) {
  return options
    .map(
      (option) => `<form method="post" action="/api/${site.slug}/${page.slug}/${
        option.endpoint ?? 'rate'
      }" class="rating-form">
      ${option.editorId ? `<input type="hidden" name="editor_id" value="${option.editorId}">` : ''}
      <input type="hidden" name="value" value="${option.value}">
      <button type="submit" class="button small-button${
        option.active ? ' active' : ''
      }" title="${escapeHtml(option.title ?? '')}">${escapeHtml(option.label)}</button>
    </form>`
    )
    .join('');
}

function pageRatingPanel({ site, page, user, rating }) {
  const mine = Number(rating.mine ?? 0);
  const canVote = Boolean(user) && !rating.authored;
  const buttons = canVote
    ? ratingButtons({
        site,
        page,
        user,
        options: [
          { value: 1, label: '+1', title: '支持这个页面', active: mine === 1 },
          { value: -1, label: '-1', title: '反对这个页面', active: mine === -1 },
          ...(mine !== 0
            ? [{ value: 0, label: '取消评分', title: '撤消我的评分', active: false }]
            : []),
        ],
      })
    : '';

  let hint = '';
  if (!user) hint = '<p class="meta"><a href="/login">登录</a>后可以评分。</p>';
  else if (rating.authored) hint = '<p class="meta">你参与过这个页面的编辑，不能给页面评分。</p>';

  let banner = '';
  if (rating.state === 'warn') {
    banner = `<p class="rating-banner warn">评分进入警告区间。继续下跌会进入待删除区间。</p>`;
  } else if (rating.state === 'pending') {
    banner = `<p class="rating-banner danger">评分进入待删除区间。若未回到警告区间以上，页面将在 ${
      rating.deleteAfter ? escapeHtml(rating.deleteAfter) : '倒计时结束后'
    } 被自动删除。</p>`;
  }

  const raterList = rating.raters.length
    ? `<details class="raters">
    <summary>查看评分者（${rating.raters.length}）</summary>
    <ul class="rater-list">${rating.raters
      .map(
        (row) => `<li>
      <span>${escapeHtml(row.username)}</span>
      <span class="rating-value ${Number(row.value) > 0 ? 'up' : 'down'}">${
          Number(row.value) > 0 ? '+1' : '-1'
        }</span>
    </li>`
      )
      .join('')}</ul>
  </details>`
    : '';

  return `<section class="rating-panel" id="ratings">
  <div class="rating-head">
    <h2>页面评分</h2>
    <span class="rating-score">${Number(rating.sum)} 分 · ${Number(rating.count)} 票</span>
  </div>
  ${banner}
  <div class="rating-actions">${buttons}</div>
  ${hint}
  ${user ? raterList : '<p class="meta">登录后可以查看评分者。</p>'}
</section>`;
}

function editorRatingPanel({ site, page, user, rating }) {
  const rows = rating.editors.length
    ? rating.editors
        .map((editor) => {
          const self = user && editor.id === user.id;
          const buttons =
            user && !self
              ? ratingButtons({
                  site,
                  page,
                  user,
                  options: [
                    {
                      value: 1,
                      label: '+1',
                      title: `支持 ${editor.username}`,
                      active: editor.mine === 1,
                      endpoint: 'rate-editor',
                      editorId: editor.id,
                    },
                    {
                      value: -1,
                      label: '-1',
                      title: `反对 ${editor.username}`,
                      active: editor.mine === -1,
                      endpoint: 'rate-editor',
                      editorId: editor.id,
                    },
                    ...(editor.mine !== 0
                      ? [
                          {
                            value: 0,
                            label: '取消',
                            title: '撤消评分',
                            active: false,
                            endpoint: 'rate-editor',
                            editorId: editor.id,
                          },
                        ]
                      : []),
                  ],
                })
              : '';
          return `<li class="editor-rating">
      <span class="editor-name">${escapeHtml(editor.username)}${
            self ? ' <span class="badge">你</span>' : ''
          }</span>
      <span class="rating-score">${editor.total} 分 · ${editor.count} 票</span>
      <span class="rating-actions">${buttons}</span>
    </li>`;
        })
        .join('')
    : '<li class="empty">还没有编辑记录。</li>';

  return `<section class="rating-panel" id="editor-ratings">
  <h2>编辑者评分</h2>
  <p class="meta">每位编辑者单独计分，不能给自己评分。</p>
  <ul class="editor-rating-list">${rows}</ul>
</section>`;
}

export function pageView({
  user,
  site,
  page,
  tags = [],
  rating = null,
  ratingsEnabled = true,
  discussionCount = 0,
  canEdit = false,
  canManage = false,
  canDelete = false,
}) {
  const tagList = tags.length
    ? `<div class="tags">${tags
        .map(
          (tag) =>
            `<a class="tag" href="/${site.slug}/_manage?tag=${encodeURIComponent(
              tag
            )}">${escapeHtml(tag)}</a>`
        )
        .join('')}</div>`
    : '';

  const readBadge =
    page.read_role !== 'public'
      ? `<span class="badge">${
          page.read_role === 'member' ? '仅站点成员可见' : '仅编辑者可见'
        }</span>`
      : '';
  const lockBadge = page.locked ? '<span class="badge">已锁定</span>' : '';

  const body = `<article class="wiki-body">
  <header class="page-head">
    <h1>${escapeHtml(page.title)}</h1>
  </header>
  <p class="meta">最后编辑于 ${escapeHtml(page.updated_at)} · ${escapeHtml(
    page.updated_by_name ?? ''
  )} ${readBadge}${lockBadge}</p>
  ${tagList}
  <div class="content">${page.html}</div>
</article>
${rating ? pageRatingPanel({ site, page, user, rating }) : ''}
${rating ? editorRatingPanel({ site, page, user, rating }) : ''}
${
  !ratingsEnabled && canManage
    ? '<p class="meta">本站未启用页面评分，可在管理页重新开启。</p>'
    : ''
}
${pageActions({
  site,
  page,
  canManage,
  canDelete,
  locked: Boolean(page.locked),
  canEdit,
  discussionCount,
})}`;

  return layout({ title: page.title, body, user, site });
}
