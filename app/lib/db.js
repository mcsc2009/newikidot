import { createClient } from '@libsql/client';
import { resolveDbTarget } from './db-target.js';

export const DB_TARGET = resolveDbTarget();
export const DB_LABEL = DB_TARGET.label;

function normalize(statement) {
  if (typeof statement === 'string') return { sql: statement, params: [] };
  const params = (statement.args ?? statement.params ?? []).map((value) =>
    typeof value === 'boolean' ? (value ? 1 : 0) : value ?? null
  );
  return { sql: statement.sql, params };
}

function toResultSet(entry) {
  const meta = entry?.meta ?? {};
  return {
    rows: entry?.results ?? [],
    meta,
    lastInsertRowid: meta.last_row_id ?? entry?.lastInsertRowid,
  };
}

function createD1Client() {
  const { accountId, databaseId, apiToken } = DB_TARGET.d1;
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;

  async function query(payload) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });

    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.success) {
      const detail = body?.errors?.map((error) => error.message).join('; ');
      throw new Error(`D1 ${response.status}: ${detail || '查询失败'}`);
    }

    return Array.isArray(body.result) ? body.result : [body.result];
  }

  return {
    async execute(statement) {
      const { sql, params } = normalize(statement);
      const result = await query({ sql, params });
      return toResultSet(result[0]);
    },
    async batch(statements) {
      const list = statements.map(normalize);
      const result = await query({ batch: list });
      return result.map(toResultSet);
    },
  };
}

const client =
  DB_TARGET.mode === 'd1'
    ? createD1Client()
    : createClient(
        DB_TARGET.authToken
          ? { url: DB_TARGET.url, authToken: DB_TARGET.authToken }
          : { url: DB_TARGET.url }
      );

// 本地文件库：WAL 让读写不互斥，busy_timeout 避免并发写 0ms 直接报 locked。
// 只按 URL 判断，不依赖是否存在 TURSO_AUTH_TOKEN，避免残留令牌导致静默跳过。
if (DB_TARGET.mode === 'local') {
  if (DB_TARGET.ignoredToken) {
    console.warn('检测到 TURSO_AUTH_TOKEN，但当前使用本地 SQLite，已忽略该令牌。');
  }
  try {
    await client.execute('PRAGMA journal_mode = WAL');
    await client.execute('PRAGMA busy_timeout = 5000');
    await client.execute('PRAGMA foreign_keys = ON');
  } catch (error) {
    console.error(`本地 SQLite 初始化失败（${DB_TARGET.url}）：${error.message}`);
    throw error;
  }
}

export const db = client;

export async function one(sql, args = []) {
  const rs = await db.execute({ sql, args });
  return rs.rows[0] || null;
}

export async function all(sql, args = []) {
  const rs = await db.execute({ sql, args });
  return rs.rows;
}

export async function run(sql, args = []) {
  return db.execute({ sql, args });
}
