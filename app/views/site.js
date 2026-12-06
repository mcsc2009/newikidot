import { escapeHtml } from '../lib/parser/render.js';
import { JOIN_MODES, normalizeJoinMode, ROLE_LABELS } from '../lib/join.js';
import { ratingSettings } from '../lib/ratings.js';
import { joinPanelHtml } from './join.js';
import { layout } from './layout.js';

export function siteView({
  user,
  site,
  pages,
  deletedPages = [],
  tags,
  activeTag,
  recent,
  role,
  canManage,
  members,
  inviteCode,
  pendingRequests = [],
  memberError = null,
  joinNotice = null,
  joinPending = false,
}) {
  const slug = site.slug;
  const showNames = Boolean(role);
  const joinMode = normalizeJoinMode(site.join_mode);

  const tagCloud = tags.length
    ? `<div class="tag-cloud">
    ${tags
      .map(
        (t) =>
          `<a class="tag${t.tag === activeTag ? ' active' : ''}" href="/${slug}/_manage?tag=${encodeURIComponent(
            t.tag
          )}">${escapeHtml(t.tag)} <span class="tag-count">${t.count}</span></a>`
      )
      .join('')}
    ${activeTag ? `<a class="tag clear" href="/${slug}/_manage">清除筛选</a>` : ''}
  </div>`
    : '';

  const pageList = pages.length
    ? `<ul class="page-list">${pages
        .map(
          (p) => `<li>
    <a href="/${slug}/${p.slug}">${escapeHtml(p.title)}</a>
    <span class="meta">${escapeHtml(p.updated_at)}${showNames ? ` · ${escapeHtml(p.updated_by ?? '')}` : ''}</span>
    ${
      p.tags?.length
        ? `<span class="tags">${p.tags
            .map(
              (tag) =>
                `<a class="tag small" href="/${slug}/_manage?tag=${encodeURIComponent(tag)}">${escapeHtml(
                  tag
                )}</a>`
            )
            .join('')}</span>`
        : ''
    }
    ${p.read_role !== 'public' ? `<span class="badge">${p.read_role === 'member' ? '成员可见' : '仅编辑者'}</span>` : ''}
    ${p.locked ? '<span class="badge">已锁定</span>' : ''}
  </li>`
        )
        .join('')}</ul>`
    : `<p class="empty">${activeTag ? `没有带「${escapeHtml(activeTag)}」标签的页面。` : '还没有页面。'}</p>`;

  const trashPanel =
    canManage && deletedPages.length
      ? `<section class="panel">
  <h2>回收站</h2>
  <p class="meta">删除的页面保留修订、标签和论坛讨论，恢复后线程会重新可见。</p>
  <ul class="page-list">${deletedPages
    .map(
      (page) => `<li>
    <span>${escapeHtml(page.title)}</span>
    <span class="meta">${escapeHtml(page.slug)} · ${escapeHtml(page.deleted_at)}</span>
    <form method="post" action="/api/${slug}/${page.slug}/restore" class="inline-form">
      <button type="submit" class="link-button">恢复</button>
    </form>
  </li>`
    )
    .join('')}</ul>
</section>`
      : '';

  const recentList = recent.length
    ? `<ul class="recent-list">${recent
        .map(
          (r) => `<li>
    <a href="/${slug}/${r.slug}">${escapeHtml(r.title)}</a>
    <span class="meta">${showNames ? `${escapeHtml(r.author ?? '')} · ` : ''}${escapeHtml(r.created_at)}</span>
    <a class="small" href="/${slug}/${r.slug}/history">历史</a>
  </li>`
        )
        .join('')}</ul>`
    : '<p class="empty">暂无更改。</p>';

  const memberRows = members
    .map(
      (m) => `<li>
      <strong>${escapeHtml(m.username)}</strong>
      <span class="badge">${ROLE_LABELS[m.role] ?? escapeHtml(m.role)}</span>
      <span class="member-actions">
        <form method="post" action="/api/${slug}/members/role" class="inline-form">
          <input type="hidden" name="user_id" value="${m.id}">
          <input type="hidden" name="role" value="${m.role === 'admin' ? 'editor' : 'admin'}">
          <button type="submit" class="link-button role-button">${m.role === 'admin' ? '设为编辑者' : '设为管理员'}</button>
        </form>
        <form method="post" action="/api/${slug}/members/remove" class="inline-form">
          <input type="hidden" name="user_id" value="${m.id}">
          <button type="submit" class="link-button">移除</button>
        </form>
      </span>
    </li>`
    )
    .join('');

  const membersPanel = canManage
    ? `<section class="panel">
  <h2>成员</h2>
  <p class="meta">管理员可以管理页面、成员和加入方式。站长始终是管理员；请至少再保留一位管理员。</p>
  ${memberError ? `<p class="form-error">${escapeHtml(memberError)}</p>` : ''}
  <ul class="member-list">
    <li><strong>${escapeHtml(site.owner ?? '')}</strong> <span class="badge">站长</span></li>
    ${memberRows}
  </ul>
  <form method="post" action="/api/${slug}/members/add" class="member-add">
    <input name="username" placeholder="用户名" autocomplete="off" required>
    <select name="role">
      <option value="editor">编辑者</option>
      <option value="admin">管理员</option>
    </select>
    <button type="submit">添加成员</button>
  </form>
</section>`
    : '';

  const joinModeOptions = JOIN_MODES.map(
    (mode) =>
      `<option value="${mode.value}"${mode.value === joinMode ? ' selected' : ''}>${escapeHtml(
        mode.label
      )}</option>`
  ).join('');

  const joinSettings = canManage
    ? `<section class="panel join-settings">
  <h2>加入方式</h2>
  <form method="post" action="/api/${slug}/join-mode" class="join-mode-form">
    <select name="join_mode">${joinModeOptions}</select>
    <button type="submit">保存</button>
  </form>
  ${
    inviteCode
      ? `<p class="meta">当前暗号：<code class="invite-code">${escapeHtml(inviteCode)}</code></p>`
      : ''
  }
  <p class="meta">把 <code>[[module join]]</code> 写进页面，就会在页面上显示加入入口。</p>
</section>`
    : '';

  const requestRows = pendingRequests
    .map(
      (r) => `<li class="request-row">
      <div class="request-body">
        <strong>${escapeHtml(r.username)}</strong>
        <span class="meta">${escapeHtml(r.created_at)}</span>
        <p>${escapeHtml(r.message)}</p>
      </div>
      <span class="member-actions">
        <form method="post" action="/api/${slug}/requests/${r.id}/approve" class="inline-form">
          <button type="submit" class="button small-button">通过</button>
        </form>
        <form method="post" action="/api/${slug}/requests/${r.id}/reject" class="inline-form">
          <button type="submit" class="link-button">拒绝</button>
        </form>
      </span>
    </li>`
    )
    .join('');

  const requestsPanel =
    canManage && joinMode === 'apply'
      ? `<section class="panel">
  <h2>加入申请</h2>
  ${
    pendingRequests.length
      ? `<ul class="request-list">${requestRows}</ul>`
      : '<p class="empty">还没有待审核的申请。</p>'
  }
</section>`
      : '';

  const navPanel = canManage
    ? `<section class="panel">
  <h2>自定义导航与样式</h2>
  <p class="meta">nav:top / nav:side 支持 wikitext、[[[页面]]] 链接和 [[module ListPages ...]]。css:custom 只作用于本站，危险标签与 @import 会被移除。</p>
  <form method="post" action="/api/${slug}/nav" class="nav-form">
    <label>nav:top
      <textarea name="nav_top" rows="3" placeholder="例如：[[[start]]] · [[[about]]]">${escapeHtml(
        site.nav_top ?? ''
      )}</textarea>
    </label>
    <label>nav:side
      <textarea name="nav_side" rows="6" placeholder="例如：+ 导航&#10;[[[start]]]">${escapeHtml(
        site.nav_side ?? ''
      )}</textarea>
    </label>
    <label>css:custom
      <textarea name="custom_css" rows="8" placeholder="例如：&#10;.site-title { letter-spacing: 0.04em; }">${escapeHtml(
        site.custom_css ?? ''
      )}</textarea>
    </label>
    <button type="submit">保存导航与样式</button>
  </form>
</section>`
    : '';

  const settings = ratingSettings(site);
  const ratingPanel = canManage
    ? `<section class="panel">
  <h2>评分与删除规则</h2>
  <p class="meta">可以完全关闭页面评分。按评分总和判定，票数达到最低票数后才生效：警告 &gt; 待删除 &gt; 直接删除。</p>
  <form method="post" action="/api/${slug}/rating-settings" class="rating-settings-form">
    <label class="checkbox-line">
      <input type="checkbox" name="ratings_enabled" value="1"${
        settings.ratingsEnabled ? ' checked' : ''
      }> 启用页面评分
    </label>
    <label class="checkbox-line">
      <input type="checkbox" name="enabled" value="1"${
        settings.rulesEnabled ? ' checked' : ''
      }> 启用自动删除规则
    </label>
    <div class="editor-meta">
      <label>警告阈值
        <input type="number" name="rating_warn_threshold" value="${settings.warn}" max="0" required>
      </label>
      <label>待删除阈值
        <input type="number" name="rating_pending_threshold" value="${settings.pending}" max="0" required>
      </label>
      <label>直接删除阈值
        <input type="number" name="rating_direct_threshold" value="${settings.direct}" max="-1" required>
      </label>
      <label>待删除倒计时（小时）
        <input type="number" name="rating_grace_hours" value="${settings.graceHours}" min="1" max="8760" required>
      </label>
      <label>最低票数
        <input type="number" name="rating_min_count" value="${settings.minCount}" min="0" max="1000" required>
      </label>
    </div>
    <button type="submit">保存评分规则</button>
  </form>
</section>`
    : '';

  const exportPanel = user
    ? `<section class="panel">
  <h2>导出</h2>
  <p class="meta">导出你能阅读的页面、修订、标签、跳转和导航。受限页面只保留 slug 占位。</p>
  <p>
    <a class="button ghost" href="/${slug}/_export?format=json">导出 JSON</a>
    <a class="button ghost" href="/${slug}/_export?format=md">导出 Markdown ZIP</a>
  </p>
</section>`
    : '';

  const transferPanel =
    role === 'owner' && members.length
      ? `<section class="panel">
  <h2>转让站长</h2>
  <p class="meta">转让后你会退出这个站点，新站长获得全部管理权限。请确认对方是值得信任的成员。</p>
  <form method="post" action="/api/${slug}/transfer" class="transfer-form">
    <select name="user_id">
      ${members
        .map(
          (m) =>
            `<option value="${m.id}">${escapeHtml(m.username)}（${
              ROLE_LABELS[m.role] ?? escapeHtml(m.role)
            }）</option>`
        )
        .join('')}
    </select>
    <input name="confirm" placeholder="输入 ${escapeHtml(slug)} 确认" required>
    <button type="submit" class="button danger">转让站长</button>
  </form>
</section>`
      : '';

  const dangerPanel =
    role === 'owner'
      ? `<section class="danger-zone">
  <h2>删除这个维基</h2>
  <p class="meta">会删除全部页面、修订、标签和成员关系，且无法恢复。</p>
  <form method="post" action="/api/${slug}/delete" class="delete-form">
    <input name="confirm" placeholder="输入 ${escapeHtml(slug)} 确认" required>
    <button type="submit" class="button danger">删除维基</button>
  </form>
</section>`
      : '';

  const joinPanel =
    user && role === null
      ? joinPanelHtml({
          user,
          site,
          role,
          pending: joinPending,
          notice: joinNotice,
          next: `/${slug}/_manage`,
        })
      : '';

  const roleNote =
    role && role !== 'owner'
      ? `<p class="meta">你在这个站点的角色：${ROLE_LABELS[role] ?? escapeHtml(role)}</p>`
      : '';

  const headerMeta = showNames
    ? `站长 ${escapeHtml(site.owner ?? '')} · ${members.length + 1} 位成员 · 创建于 ${escapeHtml(site.created_at)}`
    : `创建于 ${escapeHtml(site.created_at)}`;

  const body = `<section class="site-head">
  <h1>${escapeHtml(site.display_name)}</h1>
  <p class="meta">${headerMeta}</p>
  <p class="meta"><a href="/${slug}/start">返回 start 页</a></p>
  ${roleNote}
</section>

<section>
  <div class="section-head">
    <h2>页面</h2>
    <span class="meta">${pages.length} 个${activeTag ? ` · 标签 ${escapeHtml(activeTag)}` : ''}</span>
  </div>
  ${tagCloud}
  ${pageList}
</section>

${trashPanel}

${membersPanel}
${joinSettings}
${requestsPanel}
${navPanel}
${ratingPanel}
${exportPanel}
${transferPanel}
${joinPanel}
${dangerPanel}

<section>
  <h2>最近更改</h2>
  ${recentList}
</section>`;

  return layout({ title: site.display_name, body, user, site });
}
