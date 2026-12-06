import { escapeHtml } from '../lib/parser/render.js';
import { layout } from './layout.js';

const READ_OPTIONS = [
  ['public', '所有人'],
  ['member', '站点成员'],
  ['editor', '仅编辑者'],
];

export function editView({
  user,
  site,
  page,
  tags = '',
  isNew,
  canDelete = false,
  canManage = false,
  locked = false,
}) {
  const base = `/${site.slug}/${page.slug}`;
  const readRole = page.read_role || 'public';
  const options = READ_OPTIONS.map(
    ([value, label]) =>
      `<option value="${value}"${value === readRole ? ' selected' : ''}>${label}</option>`
  ).join('');

  const body = `<h1>${isNew ? '新建页面' : '编辑页面'}</h1>
${locked ? '<p class="badge">页面已锁定，仅站长和管理员可以编辑。</p>' : ''}
<form id="editor" class="editor" data-site="${site.slug}" data-page="${page.slug}" data-base="${base}">
  <label class="title-field">标题
    <input name="title" value="${escapeHtml(page.title)}" maxlength="200" required>
  </label>
  <div class="editor-meta">
    <label>Slug
      <input name="new_slug" value="${escapeHtml(page.slug)}" pattern="[a-z0-9_-]{1,64}"
             title="小写字母、数字、下划线或连字符">
    </label>
    <label>标签
      <input name="tags" value="${escapeHtml(tags)}" placeholder="tag1, tag2">
    </label>
    <label>阅读权限
      <select name="read_role">${options}</select>
    </label>
  </div>
  <div class="editor-grid">
    <textarea id="wikitext" name="content" spellcheck="false" placeholder="在这里写 wikitext…">${escapeHtml(
      page.content
    )}</textarea>
    <div id="preview" class="preview wiki-body"><p class="empty">预览会显示在这里</p></div>
  </div>
  <div class="editor-actions">
    <button type="submit" class="button">保存</button>
    <a class="button ghost" href="${base}">取消</a>
    <a class="small" href="${base}/history">历史</a>
    <span id="status" class="status"></span>
  </div>
  <p class="meta">改 Slug 会保留旧地址跳转；阅读权限设为成员或编辑者后，无权限者看不到内容。</p>
</form>
<script src="/public/editor.js" defer></script>
${
  canManage && !isNew
    ? `<section class="panel lock-zone">
  <h2>页面锁定</h2>
  <p class="meta">锁定后只有站长和管理员可以编辑这个页面，评分和阅读不受影响。</p>
  <form method="post" action="/api${base}/lock" class="inline-form">
    <button type="submit" class="button ${locked ? '' : 'ghost'}">${
        locked ? '解除锁定' : '锁定页面'
      }</button>
  </form>
</section>`
    : ''
}
${
  canDelete
    ? `<section class="danger-zone">
  <h2>删除页面</h2>
  <p class="meta">页面会进入回收站，修订、标签和讨论都会保留，可在管理页恢复。</p>
  <form method="post" action="/api${base}/delete" class="delete-form">
    <input name="confirm" placeholder="输入 ${escapeHtml(page.slug)} 确认" required>
    <button type="submit" class="button danger">删除页面</button>
  </form>
</section>`
    : ''
}`;

  return layout({ title: `编辑 ${page.title}`, body, user, site });
}
