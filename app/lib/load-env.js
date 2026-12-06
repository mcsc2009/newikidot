import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 读取项目根目录的 .env，已存在的环境变量优先（便于容器/平台注入）。
// 无第三方依赖，Node 20 直接可用。
const file = resolve(process.cwd(), process.env.ENV_FILE || '.env');

if (existsSync(file)) {
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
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
    if (!(key in process.env)) process.env[key] = value;
  }
}
