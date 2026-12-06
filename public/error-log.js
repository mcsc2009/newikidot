(function () {
  const box = document.getElementById('public-error-log');
  if (!box) return;

  function cell(className, text) {
    const span = document.createElement('span');
    span.className = className;
    span.textContent = text;
    return span;
  }

  async function refresh() {
    try {
      const response = await fetch('/api/error-logs', {
        headers: { accept: 'application/json' },
        cache: 'no-store',
      });
      if (!response.ok) return;
      const data = await response.json();
      if (!data.ok || !Array.isArray(data.errors)) return;

      box.textContent = '';
      if (!data.errors.length) {
        const empty = document.createElement('li');
        empty.className = 'empty';
        empty.textContent = '最近 24 小时没有记录到错误，服务正在监控中。';
        box.appendChild(empty);
        return;
      }

      for (const entry of data.errors) {
        const item = document.createElement('li');
        item.appendChild(cell('log-time', entry.last_at));
        item.appendChild(cell('log-scope', entry.site_slug ? `/${entry.site_slug}` : '全站'));
        item.appendChild(cell('log-method', entry.method));
        item.appendChild(cell('log-path', entry.path));
        item.appendChild(cell('log-kind', entry.description));
        if (Number(entry.count) > 1) {
          item.appendChild(cell('log-count', `${Number(entry.count)} 次`));
        }
        box.appendChild(item);
      }
    } catch {
      // 日志刷新失败不打扰读者。
    }
  }

  setInterval(refresh, 10000);
})();
