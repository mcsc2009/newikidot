import { db, all, one } from './db.js';

// 评分规则：按 rating_sum（加减票总和）判定，票数达到 minCount 后才生效。
export function ratingSettings(site) {
  const ratingsEnabled = Number(site?.ratings_enabled ?? 1) === 1;
  return {
    ratingsEnabled,
    rulesEnabled: Number(site?.rating_rules_enabled ?? 1) === 1,
    // 关闭评分功能后，自动删除规则自然也不生效。
    enabled: ratingsEnabled && Number(site?.rating_rules_enabled ?? 1) === 1,
    warn: Number(site?.rating_warn_threshold ?? -1),
    pending: Number(site?.rating_pending_threshold ?? -3),
    direct: Number(site?.rating_direct_threshold ?? -5),
    graceHours: Math.max(1, Number(site?.rating_grace_hours ?? 72)),
    minCount: Math.max(0, Number(site?.rating_min_count ?? 3)),
  };
}

export function ratingStateFor(site, sum, count) {
  const settings = ratingSettings(site);
  if (!settings.enabled) return 'normal';
  if (Number(count) < settings.minCount) return 'normal';
  const total = Number(sum);
  if (total <= settings.direct) return 'direct';
  if (total <= settings.pending) return 'pending';
  if (total <= settings.warn) return 'warn';
  return 'normal';
}

export const RATING_STATE_LABELS = {
  normal: '正常',
  warn: '警告',
  pending: '待删除',
  direct: '直接删除',
};

function isDue(value) {
  if (!value) return false;
  const text = String(value);
  const iso = text.includes('T') ? text : `${text.replace(' ', 'T')}Z`;
  const time = Date.parse(iso);
  return Number.isFinite(time) && time <= Date.now();
}

async function setDeleteAfter(pageId, graceHours) {
  await db.execute({
    sql: "UPDATE pages SET delete_after = datetime('now', ?) WHERE id = ?",
    args: [`+${graceHours} hours`, pageId],
  });
  const row = await one('SELECT delete_after FROM pages WHERE id = ?', [pageId]);
  return row?.delete_after ?? null;
}

async function clearDeleteAfter(pageId) {
  await db.execute({ sql: 'UPDATE pages SET delete_after = NULL WHERE id = ?', args: [pageId] });
}

export async function deletePageForRating(site, page) {
  await db.batch(
    [
      {
        sql: `INSERT INTO site_activity (site_id, kind, page_slug, title, read_role, user_id, detail)
              VALUES (?, 'auto_delete', ?, ?, ?, NULL, ?)`,
        args: [
          site.id,
          page.slug,
          page.title,
          page.read_role,
          `评分 ${Number(page.rating_sum)}（${Number(page.rating_count)} 票）`,
        ],
      },
      {
        sql: `UPDATE pages
                 SET deleted_at = datetime('now'), delete_after = NULL
               WHERE id = ?`,
        args: [page.id],
      },
      { sql: 'DELETE FROM pages_fts WHERE page_id = ?', args: [page.id] },
    ],
    'write'
  );
}

// 读取路径上的惰性执行：规则关闭时清理计时；进入待删除区间时开始计时；
// 计时到期或直接跌入直接删除区间时删除页面。返回 null 表示页面已被删除。
export async function applyPageRating(site, page) {
  if (!page) return null;
  const settings = ratingSettings(site);

  if (!settings.enabled) {
    if (page.delete_after) {
      await clearDeleteAfter(page.id);
      return { ...page, delete_after: null };
    }
    return page;
  }

  // start 是站点入口，不参与自动删除。
  if (page.slug === 'start') {
    if (page.delete_after) {
      await clearDeleteAfter(page.id);
      return { ...page, delete_after: null };
    }
    return page;
  }

  const state = ratingStateFor(site, page.rating_sum, page.rating_count);

  if (state === 'direct') {
    await deletePageForRating(site, page);
    return null;
  }

  if (state === 'pending') {
    if (page.delete_after) {
      if (isDue(page.delete_after)) {
        await deletePageForRating(site, page);
        return null;
      }
      return page;
    }
    const deleteAfter = await setDeleteAfter(page.id, settings.graceHours);
    return { ...page, delete_after: deleteAfter };
  }

  if (page.delete_after) {
    await clearDeleteAfter(page.id);
    return { ...page, delete_after: null };
  }
  return page;
}

// 定时清道夫：只处理已到期的页面，逐页重新判定，避免评分回升后被误删。
export async function sweepRatings() {
  const rows = await all(
    "SELECT id FROM pages WHERE delete_after IS NOT NULL AND delete_after <= datetime('now') AND deleted_at IS NULL"
  );
  let deleted = 0;
  for (const row of rows) {
    const page = await one('SELECT * FROM pages WHERE id = ? AND deleted_at IS NULL', [row.id]);
    if (!page) continue;
    const site = await one('SELECT * FROM sites WHERE id = ?', [page.site_id]);
    if (!site) continue;
    const result = await applyPageRating(site, page);
    if (!result) deleted += 1;
  }
  return deleted;
}
