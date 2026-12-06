import { all, db } from './db.js';

export function buildFtsMatch(raw) {
  const tokens = String(raw ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 10);
  if (!tokens.length) return '';
  return tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(' ');
}

export async function searchPages(siteId, rawQuery, limit = 50) {
  const match = buildFtsMatch(rawQuery);
  if (!match) return [];
  return all(
    `SELECT p.id, p.slug, p.title, p.content, p.read_role, p.updated_at,
            bm25(pages_fts) AS score
       FROM pages_fts
       JOIN pages p ON p.id = pages_fts.page_id
      WHERE pages_fts MATCH ? AND pages_fts.site_id = ? AND p.deleted_at IS NULL
      ORDER BY score
      LIMIT ?`,
    [match, siteId, Math.min(100, Math.max(1, Number(limit) || 50))]
  );
}

export async function syncPageFts(pageId) {
  await db.batch(
    [
      { sql: 'DELETE FROM pages_fts WHERE page_id = ?', args: [pageId] },
      {
        sql: `INSERT INTO pages_fts (title, content, slug, site_id, page_id)
              SELECT title, content, slug, site_id, id FROM pages
               WHERE id = ? AND deleted_at IS NULL`,
        args: [pageId],
      },
    ],
    'write'
  );
}

export async function removePageFts(pageId) {
  await db.execute({ sql: 'DELETE FROM pages_fts WHERE page_id = ?', args: [pageId] });
}
