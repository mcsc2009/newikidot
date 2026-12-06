#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { parseArgs } from 'node:util';

const USAGE = `newikidot 一键构建 / 自托管配置

用法：
  npm run setup                          交互式选择数据库、初始化并启动
  npm run build                          只安装依赖并初始化数据库，不启动
  npm run setup -- --force               重新配置并覆盖已有 .env

参数：
  --db local|turso|d1     数据库类型（默认交互选择；非交互时默认 local）
  --url <libsql-url>      Turso / 远程 libSQL 地址
  --token <token>         Turso / 远程 libSQL 访问令牌
  --d1-account <id>       Cloudflare Account ID
  --d1-database <id>      Cloudflare D1 Database ID
  --d1-token <token>      Cloudflare API Token
  --port <number>         监听端口（默认 3000）
  --cookie-secure         站点通过 HTTPS 访问时开启安全 Cookie
  --force                 覆盖已有 .env
  --no-start              构建完成后不启动服务
  -h, --help              显示帮助

说明：本脚本不配置域名、HTTPS 证书或反向代理，这些需要自行准备。
数据库结构会在每次构建时幂等初始化，可安全重复执行。`;

const { values: opts } = parseArgs({
  options: {
    db: { type: 'string' },
    url: { type: 'string' },
    token: { type: 'string' },
    'd1-account': { type: 'string' },
    'd1-database': { type: 'string' },
    'd1-token': { type: 'string' },
    port: { type: 'string' },
    'cookie-secure': { type: 'boolean' },
    'no-start': { type: 'boolean' },
    force: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (opts.help) {
  console.log(USAGE);
  process.exit(0);
}

const envPath = '.env';
const tty = Boolean(stdin.isTTY && stdout.isTTY);
let rl = null;

function questioner() {
  rl ??= createInterface({ input: stdin, output: stdout });
  return rl;
}

async function ask(text, fallback = '') {
  if (!tty) return fallback;
  const suffix = fallback ? ` [${fallback}]` : '';
  const answer = (await questioner().question(`${text}${suffix}: `)).trim();
  return answer || fallback;
}

// 输入密钥时不回显；非 TTY 环境必须通过参数传入。
async function askSecret(text) {
  if (!tty) return '';
  const readline = questioner();
  const original = readline._writeToOutput;
  stdout.write(text);
  readline._writeToOutput = () => {};
  try {
    return (await readline.question('')).trim();
  } finally {
    readline._writeToOutput = original;
    stdout.write('\n');
  }
}

function parseEnv(text) {
  const result = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function renderEnv(config) {
  const lines = [
    '# 由 npm run setup 生成，包含凭据，请勿提交到版本库。',
    `PORT=${config.PORT}`,
    `COOKIE_SECURE=${config.COOKIE_SECURE}`,
  ];

  if (config.TURSO_DATABASE_URL) {
    lines.push(`TURSO_DATABASE_URL=${config.TURSO_DATABASE_URL}`);
    lines.push(`TURSO_AUTH_TOKEN=${config.TURSO_AUTH_TOKEN}`);
  }
  if (config.D1_ACCOUNT_ID) {
    lines.push(`D1_ACCOUNT_ID=${config.D1_ACCOUNT_ID}`);
    lines.push(`D1_DATABASE_ID=${config.D1_DATABASE_ID}`);
    lines.push(`D1_API_TOKEN=${config.D1_API_TOKEN}`);
  }

  return `${lines.join('\n')}\n`;
}

function mask(value) {
  const text = String(value || '');
  if (!text) return '(未设置)';
  return text.length <= 8 ? '****' : `${text.slice(0, 4)}…${text.slice(-4)}`;
}

function describeDatabase(config) {
  if (config.D1_ACCOUNT_ID) {
    return `Cloudflare D1（database ${mask(config.D1_DATABASE_ID)}）`;
  }
  if (config.TURSO_DATABASE_URL) {
    return `远程 libSQL（${config.TURSO_DATABASE_URL}）`;
  }
  return '本地 SQLite 文件（local.db）';
}

function fail(message) {
  throw new Error(message);
}

function ensureNodeVersion() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) {
    fail(`需要 Node.js 20 或更高版本，当前为 ${process.versions.node}`);
  }
}

function ensureDependencies() {
  if (existsSync('node_modules/hono') && existsSync('node_modules/@libsql/client')) return;

  console.log('正在安装依赖…');
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const args = existsSync('package-lock.json') ? ['ci'] : ['install'];
  const result = spawnSync(npm, args, { stdio: 'inherit' });

  if (result.status !== 0) {
    fail('依赖安装失败，请检查网络或 npm 配置后重试。');
  }
}

async function collectPort(existing) {
  const raw =
    opts.port || existing?.PORT || (tty ? await ask('监听端口', '3000') : '3000');
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    fail(`端口不合法：${raw}`);
  }
  return String(port);
}

async function collectCookieSecure(existing) {
  if (opts['cookie-secure'] === true) {
    return 'true';
  }
  if (existing?.COOKIE_SECURE === 'true') return 'true';
  if (!tty) return 'false';

  const answer = await ask('站点是否会通过 HTTPS 访问（如反向代理）？(y/N)', 'n');
  return /^y/i.test(answer) ? 'true' : 'false';
}

async function chooseMode() {
  if (opts.db) {
    if (!['local', 'turso', 'd1'].includes(opts.db)) {
      fail(`未知数据库类型：${opts.db}（可选 local / turso / d1）`);
    }
    return opts.db;
  }
  if (!tty) return 'local';

  console.log('\n选择数据库：');
  console.log('  1) 本地 SQLite 文件（默认，零配置）');
  console.log('  2) Turso / 远程 libSQL（数据库地址 + 访问令牌）');
  console.log('  3) Cloudflare D1（Account ID + Database ID + API Token）');

  const choice = await ask('请输入 1 / 2 / 3', '1');
  return { '1': 'local', '2': 'turso', '3': 'd1' }[choice] || 'local';
}

function requireValue(value, message) {
  const text = String(value || '').trim();
  if (!text) fail(message);
  return text;
}

async function collectConfig(existing) {
  const mode = await chooseMode();
  const config = {
    PORT: await collectPort(existing),
    COOKIE_SECURE: await collectCookieSecure(existing),
  };

  if (mode === 'turso') {
    const url = requireValue(
      opts.url || (tty ? await ask('Turso 数据库地址（libsql://...）') : ''),
      '缺少 Turso 数据库地址，请用 --url 传入。'
    );
    if (!/^(libsql|https?):\/\//.test(url)) {
      fail('Turso 地址应以 libsql:// 或 https:// 开头。');
    }
    const token = requireValue(
      opts.token || (tty ? await askSecret('Turso 访问令牌（输入不回显）: ') : ''),
      '缺少 Turso 访问令牌，请用 --token 传入。'
    );
    config.TURSO_DATABASE_URL = url;
    config.TURSO_AUTH_TOKEN = token;
  }

  if (mode === 'd1') {
    config.D1_ACCOUNT_ID = requireValue(
      opts['d1-account'] || (tty ? await ask('Cloudflare Account ID') : ''),
      '缺少 Cloudflare Account ID，请用 --d1-account 传入。'
    );
    config.D1_DATABASE_ID = requireValue(
      opts['d1-database'] || (tty ? await ask('D1 Database ID') : ''),
      '缺少 D1 Database ID，请用 --d1-database 传入。'
    );
    config.D1_API_TOKEN = requireValue(
      opts['d1-token'] || (tty ? await askSecret('Cloudflare API Token（输入不回显）: ') : ''),
      '缺少 Cloudflare API Token，请用 --d1-token 传入。'
    );
  }

  return config;
}

function writeEnv(config) {
  writeFileSync(envPath, renderEnv(config), { mode: 0o600 });
  try {
    chmodSync(envPath, 0o600);
  } catch {
    // Windows 等平台不支持时忽略，不影响使用。
  }
}

async function testConnection() {
  console.log('\n正在连接数据库…');
  const { one } = await import('../app/lib/db.js');
  await one('SELECT 1 AS ok');
  console.log('✓ 数据库连接成功');
}

function migrate() {
  console.log('正在初始化数据库结构…');
  const result = spawnSync(process.execPath, ['scripts/migrate.js'], {
    stdio: 'inherit',
    env: process.env,
  });
  if (result.status !== 0) {
    fail('数据库初始化失败，请查看上方错误信息。');
  }
  console.log('✓ 数据库结构已就绪');
}

function start() {
  console.log(`\n启动服务：http://localhost:${process.env.PORT ?? 3000}（Ctrl+C 停止）`);
  const result = spawnSync(process.execPath, ['adapters/node.js'], {
    stdio: 'inherit',
    env: process.env,
  });
  if (result.status && result.status !== 0) {
    fail(`服务异常退出（退出码 ${result.status}）。`);
  }
}

async function main() {
  ensureNodeVersion();
  console.log('newikidot 构建助手');
  console.log(`Node.js ${process.versions.node}\n`);

  let existing = null;
  if (existsSync(envPath)) {
    existing = parseEnv(readFileSync(envPath, 'utf8'));
  }

  let reuse = false;
  if (existing && !opts.force) {
    console.log(`检测到已有 .env：${describeDatabase(existing)}`);
    if (tty) {
      const answer = await ask('重新配置并覆盖？(y/N)', 'n');
      reuse = !/^y/i.test(answer);
    } else {
      console.log('非交互模式，复用现有配置（如需覆盖请加 --force）。');
      reuse = true;
    }
  }

  ensureDependencies();

  const config = reuse ? existing : await collectConfig(existing);
  if (!reuse) writeEnv(config);

  for (const [key, value] of Object.entries(config)) {
    if (!(key in process.env)) process.env[key] = value;
  }

  await testConnection();
  migrate();

  if (opts['no-start']) {
    console.log('\n构建完成。');
    console.log('启动命令：npm start');
    console.log(`打开 http://localhost:${process.env.PORT ?? 3000} 注册第一个账号。`);
    return;
  }

  start();
}

main()
  .catch((error) => {
    console.error(`\n✗ ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => {
    rl?.close();
  });
