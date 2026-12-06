// 根据环境变量解析数据库目标。本地 file: / :memory: 一律视为 SQLite，
// 即使环境里残留 TURSO_AUTH_TOKEN，也不能把它误判成远端连接。
export function resolveDbTarget(env = process.env) {
  const accountId = env.D1_ACCOUNT_ID;
  const databaseId = env.D1_DATABASE_ID;
  const apiToken = env.D1_API_TOKEN;
  const hasD1 = Boolean(accountId && databaseId && apiToken);

  if (!hasD1 && (accountId || databaseId || apiToken)) {
    throw new Error('D1 配置不完整：需要同时设置 D1_ACCOUNT_ID、D1_DATABASE_ID、D1_API_TOKEN');
  }

  const url = env.TURSO_DATABASE_URL || 'file:local.db';
  const authToken = String(env.TURSO_AUTH_TOKEN ?? '').trim();
  const isLocal = url.startsWith('file:') || url === ':memory:';

  if (hasD1) {
    return {
      mode: 'd1',
      url,
      authToken: '',
      isLocal: false,
      ignoredToken: false,
      label: 'Cloudflare D1',
      d1: { accountId, databaseId, apiToken },
    };
  }

  if (isLocal) {
    return {
      mode: 'local',
      url,
      authToken: '',
      isLocal: true,
      ignoredToken: Boolean(authToken),
      label: 'SQLite',
    };
  }

  return {
    mode: 'remote',
    url,
    authToken,
    isLocal: false,
    ignoredToken: false,
    label: authToken ? 'Turso / libSQL' : 'libSQL',
  };
}
