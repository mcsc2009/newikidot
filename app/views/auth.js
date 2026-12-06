import { escapeHtml } from '../lib/parser/render.js';
import { layout } from './layout.js';

const CONFIG = {
  login: {
    title: '登录',
    action: '/api/auth/login',
    submit: '登录',
  },
  register: {
    title: '注册',
    action: '/api/auth/register',
    submit: '创建账号',
  },
};

export function authView({ user, mode, error = null, values = {} }) {
  const config = CONFIG[mode] ?? CONFIG.login;
  const errorHtml = error ? `<p class="form-error">${escapeHtml(error)}</p>` : '';

  let fields = '';
  let footer = '';

  if (mode === 'login') {
    fields = `<label>用户名
      <input name="username" autocomplete="username" value="${escapeHtml(
        values.username ?? ''
      )}" required>
    </label>
    <label>密码
      <input type="password" name="password" autocomplete="current-password" required>
    </label>
    <label>动态码或恢复码
      <input name="code" autocomplete="one-time-code" placeholder="6 位动态码，或 XXXXX-XXXXX 恢复码" required>
    </label>
    <p class="meta">动态码由验证器 App 离线生成，每 30 秒变化。</p>`;
    footer = `<p class="meta">还没有账号？<a href="/register">注册</a> ·
      <a href="/setup">丢失验证器？用种子码找回密钥</a></p>`;
  } else {
    fields = `<label>用户名
      <input name="username" autocomplete="username" value="${escapeHtml(
        values.username ?? ''
      )}" required>
    </label>
    <label>密码
      <input type="password" name="password" autocomplete="new-password" minlength="8" required>
    </label>`;
    footer = `<p class="meta">已有账号？<a href="/login">登录</a> ·
      <a href="/setup">用种子码找回密钥</a></p>`;
  }

  const body = `<section class="auth-card">
  <h1>${config.title}</h1>
  <form method="post" action="${config.action}">
    ${fields}
    ${errorHtml}
    <button type="submit" class="button">${config.submit}</button>
  </form>
  ${footer}
  ${
    mode === 'register'
      ? '<p class="meta">注册后会显示一次性密钥和种子码。密钥只展示一次，请立即添加到验证器 App 并妥善保存恢复码。</p>'
      : ''
  }
</section>`;

  return layout({ title: config.title, body, user });
}
