import { all, db } from './db.js';

// 中日韩文字在 unicode61 下会整段成为单个 token，FTS 短语几乎不可能命中。
// 含 CJK 的词改走 LIKE 兜底，英文 / 数字仍走 FTS。
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

export function tokenizeQuery(raw) {
  return String(raw ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 10);
}

export function buildFtsMatch(raw) {
  const tokens = tokenizeQuery(raw);
  if (!tokens.length) return '';
  return tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(' ');
}

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export async function searchPages(siteId, rawQuery, limit = 50) {
  const tokens = tokenizeQuery(rawQuery);
  if (!tokens.length) return [];

  const size = Math.min(100, Math.max(1, Number(limit) || 50));
  const cjkTokens = tokens.filter((token) => CJK_RE.test(token));
  const wordTokens = tokens.filter((token) => !CJK_RE.test(token));

  const likeClauses = [];
  const likeArgs = [];
  for (const token of cjkTokens) {
    likeClauses.push("(p.title LIKE ? ESCAPE '\\' OR p.content LIKE ? ESCAPE '\\')");
    const pattern = `%${escapeLike(token)}%`;
    likeArgs.push(pattern, pattern);
  }
  const likeSql = likeClauses.length ? ` AND ${likeClauses.join(' AND ')}` : '';
  const likeParams = likeArgs;

  if (!wordTokens.length) {
    return all(
      `SELECT p.id, p.slug, p.title, p.content, p.read_role, p.updated_at,
              0 AS score
         FROM pages p
        WHERE p.site_id = ? AND p.deleted_at IS NULL${likeSql}
        ORDER BY p.updated_at DESC, p.id DESC
        LIMIT ?`,
      [siteId, ...likeParams, size]
    );
  }

  const match = buildFtsMatch(wordTokens.join(' '));
  return all(
    `SELECT p.id, p.slug, p.title, p.content, p.read_role, p.updated_at,
            bm25(pages_fts) AS score
       FROM pages_fts
       JOIN pages p ON p.id = pages_fts.page_id
      WHERE p.site_id = ? AND p.deleted_at IS NULL${likeSql}
        AND pages_fts MATCH ? AND pages_fts.site_id = ?
      ORDER BY score
      LIMIT ?`,
    [siteId, ...likeParams, match, siteId, size]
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
