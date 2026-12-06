import { escapeHtml } from '../lib/parser/render.js';
import { otpauthUri } from '../lib/totp.js';
import { layout } from './layout.js';

export function setupView({
  user = null,
  username = '',
  secret = null,
  setupCode = null,
  recoveryCodes = null,
  fresh = false,
  retrieved = false,
  message = null,
  error = null,
  values = {},
}) {
  if (!secret) {
    const errorHtml = error ? `<p class="form-error">${escapeHtml(error)}</p>` : '';
    const body = `<section class="auth-card">
  <h1>用种子码找回密钥</h1>
  <p class="meta">种子码在注册时显示一次，24 小时内有效；首次成功登录后自动失效。</p>
  <form method="post" action="/api/auth/setup">
    <label>用户名
      <input name="username" autocomplete="username" value="${escapeHtml(
        values.username ?? ''
      )}" required>
    </label>
    <label>种子码
      <input name="code" placeholder="SETUPXXXXX" autocomplete="off" required>
    </label>
    ${errorHtml}
    <button type="submit" class="button">查看密钥</button>
  </form>
  <p class="meta"><a href="/login">返回登录</a> · <a href="/register">注册新账号</a></p>
</section>`;
    return layout({ title: '找回密钥', body, user });
  }

  const uri = otpauthUri(username, secret);
  const recoveryHtml =
    Array.isArray(recoveryCodes) && recoveryCodes.length
      ? `<div class="setup-block">
    <h2>恢复码</h2>
    <p class="meta">每串只能使用一次，用于验证器丢失时登录。只显示这一次，请离线保存。</p>
    <ul class="recovery-codes">
      ${recoveryCodes.map((code) => `<li><code>${escapeHtml(code)}</code></li>`).join('')}
    </ul>
  </div>`
      : '';

  const seedHtml = setupCode
    ? `<div class="setup-block">
    <h2>种子码</h2>
    <p class="meta">只显示这一次，24 小时内有效。忘记保存密钥时，可用它重新查看；首次登录成功后失效。</p>
    <p><code id="setup-code">${escapeHtml(setupCode)}</code></p>
  </div>`
    : '';

  const notice = message ? `<p class="notice-text">${escapeHtml(message)}</p>` : '';

  const body = `<section class="auth-card setup-card">
  <h1>${fresh ? '绑定验证器' : '你的密钥'}</h1>
  ${notice}
  <p>账号：<strong>${escapeHtml(username)}</strong></p>
  <div class="setup-block">
    <h2>密钥</h2>
    <p class="meta">在 Google Authenticator、Authy、Microsoft Authenticator 或 1Password 中选择「手动输入密钥」。</p>
    <p><code id="totp-secret" class="totp-secret">${escapeHtml(secret)}</code></p>
    <p class="meta">也可以导入这个 URI：</p>
    <p><code class="otpauth">${escapeHtml(uri)}</code></p>
  </div>
  ${recoveryHtml}
  ${seedHtml}
  <p class="setup-warning">密钥等同于第二把钥匙，不要截图外传。验证器丢失时用恢复码登录。</p>
  <p><a class="button" href="/login">我已添加，去登录</a></p>
  ${retrieved ? '<p class="meta"><a href="/setup">用其他种子码查询</a></p>' : ''}
</section>`;

  return layout({ title: fresh ? '绑定验证器' : '你的密钥', body, user });
}
