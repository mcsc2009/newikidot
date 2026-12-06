(function () {
  const form = document.getElementById('editor');
  if (!form) return;

  const textarea = document.getElementById('wikitext');
  const preview = document.getElementById('preview');
  const status = document.getElementById('status');
  const site = form.dataset.site;
  const page = form.dataset.page;
  const base = form.dataset.base;
  const csrf = document.querySelector('meta[name="csrf-token"]')?.content || '';
  const jsonHeaders = csrf
    ? { 'content-type': 'application/json', 'x-csrf-token': csrf }
    : { 'content-type': 'application/json' };

  let timer = null;
  let requestId = 0;

  async function refreshPreview() {
    const id = ++requestId;
    try {
      const res = await fetch('/api/preview', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ site, page, wikitext: textarea.value }),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (id !== requestId) return;
      preview.innerHTML = data.html || '<p class="empty">预览会显示在这里</p>';
    } catch {
      /* 预览失败不打扰编辑 */
    }
  }

  textarea.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(refreshPreview, 250);
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    status.className = 'status';
    status.textContent = '保存中…';

    try {
      const res = await fetch(`/api/${encodeURIComponent(site)}/${encodeURIComponent(page)}`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          title: form.elements.title.value,
          content: textarea.value,
          new_slug: form.elements.new_slug.value,
          tags: form.elements.tags.value,
          read_role: form.elements.read_role.value,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `保存失败（${res.status}）`);
      }
      status.className = 'status ok';
      status.textContent = '已保存，正在跳转…';
      location.href = data.url || base;
    } catch (err) {
      status.className = 'status error';
      status.textContent = err.message || '保存失败';
    }
  });

  refreshPreview();
})();
