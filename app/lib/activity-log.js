import { all } from './db.js';
import { sanitizeLogText } from './error-log.js';

export const PUBLIC_ACTIVITY_WINDOW_HOURS = 24;

const ACTIVITY_LABELS = {
  edit: '编辑页面',
  rename: '重命名页面',
  delete: '删除页面',
  restore: '恢复页面',
  auto_delete: '低分自动删除',
  site_create: '新建站点',
};

// 公开视图：只展示公开站点 / 公开页面上发生了什么，不含用户、IP、参数或私有内容。
export async function recentActivity(limit = 12) {
  const size = Math.min(50, Math.max(1, Number(limit) || 12));
  const window = `-${PUBLIC_ACTIVITY_WINDOW_HOURS} hours`;

  const rows = await all(
    `SELECT * FROM (
       SELECT s.id AS event_id, 'site_create' AS kind, s.slug AS site_slug,
              s.display_name AS title, s.created_at AS created_at
         FROM sites s
        WHERE s.status = 'active' AND s.created_at >= datetime('now', ?)
       UNION ALL
       SELECT r.id, 'edit', s.slug, r.title, r.created_at
         FROM revisions r
         JOIN pages p ON p.id = r.page_id
         JOIN sites s ON s.id = r.site_id
        WHERE s.status = 'active' AND p.deleted_at IS NULL AND p.read_role = 'public'
          AND r.created_at >= datetime('now', ?)
       UNION ALL
       SELECT a.id, a.kind, s.slug, a.title, a.created_at
         FROM site_activity a
         JOIN sites s ON s.id = a.site_id
        WHERE s.status = 'active' AND a.read_role = 'public'
          AND a.created_at >= datetime('now', ?)
     )
     ORDER BY created_at DESC, event_id DESC
     LIMIT ?`,
    [window, window, window, size]
  );

  return rows.map((row) => {
    const kind = ACTIVITY_LABELS[row.kind] ? row.kind : 'edit';
    return {
      site_slug: row.site_slug ? sanitizeLogText(row.site_slug, 32) : null,
      kind,
      description: ACTIVITY_LABELS[kind],
      title: sanitizeLogText(row.title, 80),
      created_at: row.created_at,
    };
  });
}
