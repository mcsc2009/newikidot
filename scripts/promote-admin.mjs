#!/usr/bin/env node
import '../app/lib/load-env.js';
import { parseArgs } from 'node:util';
import { one, run } from '../app/lib/db.js';

const { positionals } = parseArgs({ allowPositionals: true });
const username = positionals[0]?.trim();

if (!username) {
  console.error('用法：npm run promote-admin -- <用户名>');
  process.exit(1);
}

const user = await one(
  'SELECT id, username, is_platform_admin FROM users WHERE username = ?',
  [username]
);

if (!user) {
  console.error(`未找到用户：${username}。请先在网页上注册账号，再执行本命令。`);
  process.exit(1);
}

if (Number(user.is_platform_admin) === 1) {
  console.log(`${user.username} 已经是平台管理员。`);
} else {
  await run('UPDATE users SET is_platform_admin = 1 WHERE id = ?', [user.id]);
  console.log(`已将 ${user.username} 设为平台管理员。`);
}
