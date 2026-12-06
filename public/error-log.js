(function () {
  const errorBox = document.getElementById('public-error-log');
  const activityBox = document.getElementById('public-activity-log');
  if (!errorBox && !activityBox) return;

  function cell(className, text) {
    const span = document.createElement('span');
    span.className = className;
    span.textContent = text;
    return span;
  }

  function showEmpty(box, text) {
    box.textContent = '';
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = text;
    box.appendChild(empty);
  }

  function renderErrors(entries) {
    errorBox.textContent = '';
    if (!entries.length) {
      showEmpty(errorBox, '最近 24 小时没有记录到错误，服务正在监控中。');
      return;
    }

    for (const entry of entries) {
      const item = document.createElement('li');
      item.appendChild(cell('log-time', entry.last_at));
      item.appendChild(cell('log-scope', entry.site_slug ? `/${entry.site_slug}` : '全站'));
      item.appendChild(cell('log-method', entry.method));
      item.appendChild(cell('log-path', entry.path));
      item.appendChild(cell('log-kind', entry.description));
      if (Number(entry.count) > 1) {
        item.appendChild(cell('log-count', `${Number(entry.count)} 次`));
      }
      errorBox.appendChild(item);
    }
  }

  function renderActivity(events) {
    activityBox.textContent = '';
    if (!events.length) {
      showEmpty(activityBox, '最近 24 小时还没有公开活动。');
      return;
    }

    for (const entry of events) {
      const item = document.createElement('li');
      item.appendChild(cell('log-time', entry.created_at));
      item.appendChild(cell('log-scope', entry.site_slug ? `/${entry.site_slug}` : '全站'));
      item.appendChild(cell('log-kind log-activity', entry.description));
      item.appendChild(cell('log-path', entry.title));
      activityBox.appendChild(item);
    }
  }

  async function getJson(url) {
    const response = await fetch(url, {
      headers: { accept: 'application/json' },
      cache: 'no-store',
    });
    if (!response.ok) return null;
    return response.json().catch(() => null);
  }

  async function refresh() {
    try {
      if (errorBox) {
        const data = await getJson('/api/error-logs');
        if (data?.ok && Array.isArray(data.errors)) renderErrors(data.errors);
      }
      if (activityBox) {
        const data = await getJson('/api/public-activity');
        if (data?.ok && Array.isArray(data.events)) renderActivity(data.events);
      }
    } catch {
      // 日志刷新失败不打扰读者。
    }
  }

  setInterval(refresh, 10000);
})();
