import { escapeHtml } from '../lib/parser/render.js';
import { layout } from './layout.js';

export function accountView({ user, blocks = [], error = null }) {
  const errorHtml = error ? `<p class="form-error">${escapeHtml(error)}</p>` : '';

  const blockedHtml = blocks.length
    ? `<p class="form-error">你还是这些维基唯一的管理员：${blocks
        .map((site) => `<a href="/${escapeHtml(site.slug)}/_manage">${escapeHtml(site.display_name)}</a>`)
        .join('、')}。请先在成员里添加另一位管理员，或删除该维基。</p>`
    : '';

  const formHtml =
    blocks.length === 0
      ? `<form method="post" action="/api/account/delete" class="delete-form">
    <label>密码
      <input type="password" name="password" autocomplete="current-password" required>
    </label>
    <label>动态码或恢复码
      <input name="code" inputmode="text" autocomplete="one-time-code" placeholder="6 位动态码或恢复码" required>
    </label>
    <label>确认用户名
      <input name="confirm" placeholder="输入 ${escapeHtml(user.username)}" required>
    </label>
    <button type="submit" class="button danger">永久注销账户</button>
  </form>`
      : '';

  const body = `<h1>账户</h1>
<section class="panel">
  <p>用户名：<strong>${escapeHtml(user.username)}</strong></p>
  <p class="meta">邮箱：${escapeHtml(user.email ?? '')}</p>
</section>

<section class="danger-zone">
  <h2>注销账户</h2>
  <p class="meta">注销后账号、会话和恢复码会被删除，用户名会被释放，无法恢复。你在其他维基的普通成员身份会自动移除。</p>
  ${blockedHtml}
  ${errorHtml}
  ${formHtml}
</section>`;

  return layout({ title: '账户', body, user });
}
