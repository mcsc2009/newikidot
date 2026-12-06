import { all, db } from './db.js';

export const PUBLIC_ERROR_WINDOW_HOURS = 24;

export const ERROR_KIND_LABELS = {
  database: '数据库暂时不可用',
  render: '页面渲染出错',
  timeout: '请求处理超时',
  upstream: '上游服务连接失败',
  server: '服务暂时出错',
  unknown: '服务暂时出错',
};

const EMAIL_RE = /[\w.+-]+@[\w.-]+\.\w+/g;
const CF_TOKEN_RE = /cfat_[A-Za-z0-9]+/g;
const BEARER_RE = /Bearer\s+\S+/gi;
const SECRET_RE = /\b(token|password|passcode|secret|code)=([^&\s]+)/gi;
const HASH_RE = /\b[a-f0-9]{32,}\b/gi;
const LONG_RANDOM_RE = /\b[A-Za-z0-9_-]{48,}\b/g;

export function sanitizeLogText(value, limit = 300) {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(EMAIL_RE, '[email]')
    .replace(CF_TOKEN_RE, '[redacted]')
    .replace(BEARER_RE, 'Bearer [redacted]')
    .replace(SECRET_RE, '$1=[redacted]')
    .replace(HASH_RE, '[hash]')
    .replace(LONG_RANDOM_RE, '[redacted]')
    .trim()
    .slice(0, limit);
}

export function sanitizeLogPath(value) {
  return sanitizeLogText(String(value ?? '').split('?')[0], 200);
}

export function classifyError(error) {
  const text = `${error?.name ?? ''} ${error?.message ?? ''}`.toLowerCase();
  if (/d1_|sqlite|database|no such table|constraint failed|sql error/.test(text)) {
    return 'database';
  }
  if (/typeerror|referenceerror|syntaxerror|render|is not a function|undefined is not/.test(text)) {
    return 'render';
  }
  if (/timeout|timed out|abort/.test(text)) return 'timeout';
  if (/fetch|network|econn|upstream|socket/.test(text)) return 'upstream';
  return 'server';
}

export async function recordError(c, error, siteSlug = null) {
  const kind = classifyError(error);
  const message = String(error?.message ?? error?.name ?? 'unknown error')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 1000);
  try {
    await db.execute({
      sql: `INSERT INTO error_logs (site_slug, method, path, status, kind, message)
            VALUES (?, ?, ?, 500, ?, ?)`,
      args: [siteSlug, c.req.method, sanitizeLogPath(c.req.path), kind, message],
    });
  } catch (insertError) {
    // 日志表本身不可用时不能影响错误响应。
    console.error('error log write failed', insertError?.message);
  }
}

// 公开视图：按错误类别 + 路径聚合，只给“发生了什么”，不给内部信息。
export async function recentErrors(limit = 20) {
  const size = Math.min(50, Math.max(1, Number(limit) || 20));
  const rows = await all(
    `SELECT site_slug, method, path, status, kind,
            COUNT(*) AS count, MAX(created_at) AS last_at
       FROM error_logs
      WHERE created_at >= datetime('now', ?)
      GROUP BY site_slug, method, path, status, kind
      ORDER BY last_at DESC
      LIMIT ?`,
    [`-${PUBLIC_ERROR_WINDOW_HOURS} hours`, size]
  );
  return rows.map((row) => {
    const kind = ERROR_KIND_LABELS[row.kind] ? row.kind : 'unknown';
    return {
      site_slug: row.site_slug ? sanitizeLogText(row.site_slug, 32) : null,
      method: sanitizeLogText(row.method, 10),
      path: sanitizeLogPath(row.path),
      status: Number(row.status),
      kind,
      description: ERROR_KIND_LABELS[kind],
      count: Number(row.count),
      last_at: row.last_at,
    };
  });
}

// 平台管理员视图：保留原始错误信息，便于排查。
export async function rawErrors(limit = 200) {
  const size = Math.min(500, Math.max(1, Number(limit) || 200));
  return all(
    `SELECT id, site_slug, method, path, status, kind, message, created_at
       FROM error_logs
      ORDER BY id DESC
      LIMIT ?`,
    [size]
  );
}
