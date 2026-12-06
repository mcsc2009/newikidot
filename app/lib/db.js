import { createClient } from '@libsql/client';

const accountId = process.env.D1_ACCOUNT_ID;
const databaseId = process.env.D1_DATABASE_ID;
const apiToken = process.env.D1_API_TOKEN;
const hasD1 = Boolean(accountId && databaseId && apiToken);

if (!hasD1 && (accountId || databaseId || apiToken)) {
  throw new Error('D1 配置不完整：需要同时设置 D1_ACCOUNT_ID、D1_DATABASE_ID、D1_API_TOKEN');
}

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

const url = process.env.TURSO_DATABASE_URL || 'file:local.db';
const authToken = process.env.TURSO_AUTH_TOKEN;

// D1 走 HTTP，本地 / VPS 仍用 libSQL 文件
const client = hasD1
  ? createD1Client()
  : createClient(authToken ? { url, authToken } : { url });

// 本地文件库：WAL 让读写不互斥，busy_timeout 避免并发写 0ms 直接报 locked。
if (!hasD1 && !authToken && url.startsWith('file:')) {
  try {
    await client.execute('PRAGMA journal_mode = WAL');
    await client.execute('PRAGMA busy_timeout = 5000');
    await client.execute('PRAGMA foreign_keys = ON');
  } catch (error) {
    console.error('sqlite pragma setup failed', error);
  }
}

export const db = client;

// 页脚展示实际使用的数据库，避免把 D1 / Turso 误写成 SQLite。
export const DB_LABEL = hasD1 ? 'Cloudflare D1' : authToken ? 'Turso / libSQL' : 'SQLite';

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
