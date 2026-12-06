import { escapeHtml } from '../lib/parser/render.js';
import { normalizeJoinMode, ROLE_LABELS, JOIN_NOTICES } from '../lib/join.js';

// 生成 [[module join]] 的内容。随查看者和站点加入设置变化，因此每次请求动态渲染。
export function joinPanelHtml({ user, site, role = null, pending = false, notice = null, next = null }) {
  const slug = site.slug;
  const mode = normalizeJoinMode(site.join_mode);
  const action = `/api/${slug}/join`;
  const fallbackNext = `/${slug}/_manage`;
  const target = typeof next === 'string' && next.startsWith(`/${slug}/`) ? next : fallbackNext;
  const nextField = `<input type="hidden" name="next" value="${escapeHtml(target)}">`;
  const noticeInfo = JOIN_NOTICES[notice] ?? null;
  const noticeHtml = noticeInfo
    ? `<p class="${noticeInfo.error ? 'form-error' : 'notice-text'}">${escapeHtml(noticeInfo.text)}</p>`
    : '';

  let inner = '';

  if (!user) {
    inner = `<p>想加入「${escapeHtml(site.display_name)}」？<a href="/login">登录</a>后回到这里操作。</p>`;
  } else if (role) {
    inner = `<p>你已经是本站成员（${ROLE_LABELS[role] ?? escapeHtml(role)}），可以直接参与编辑。</p>`;
  } else if (pending) {
    inner = `<p class="notice-text">你的申请已提交，正在等待管理团队审核。</p>`;
  } else if (mode === 'apply') {
    inner = `<p class="meta">写一段申请理由，管理团队审核通过后即可加入。</p>
  <form method="post" action="${action}" class="join-form">
    <textarea name="message" maxlength="2000" rows="4" placeholder="介绍一下你自己，以及想为这个站点做什么" required></textarea>
    ${nextField}
    <button type="submit">提交申请</button>
  </form>`;
  } else if (mode === 'passcode') {
    inner = `<p class="meta">输入管理员提供的暗号即可加入，角色为编辑者。暗号错误次数有限。</p>
  <form method="post" action="${action}" class="join-form">
    <input name="code" placeholder="输入暗号" autocomplete="off" required>
    ${nextField}
    <button type="submit">加入</button>
  </form>`;
  } else if (mode === 'open') {
    inner = `<p class="meta">点击按钮即可加入，角色为编辑者。</p>
  <form method="post" action="${action}" class="join-form">
    ${nextField}
    <button type="submit">加入这个站点</button>
  </form>`;
  } else if (mode === 'closed') {
    inner = `<p class="meta">这是一个私人站点，暂不开放加入。你可以阅读公开页面。</p>`;
  } else {
    inner = `<p class="meta">这是一个公开站点，登录后即可直接编辑页面，无需加入。</p>`;
  }

  return `<section class="join-module">
  <h2>加入这个站点</h2>
  ${noticeHtml}
  ${inner}
</section>`;
}
