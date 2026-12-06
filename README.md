# newikidot

自托管的 wikitext wiki 农场。一个进程可以托管多个站点，每个站点有独立页面、成员、自定义样式、导航和权限。

- 语法与模块参考 Wikidot 风格：页面链接、列表、表格、引用、代码块、`[[module]]`
- 站点级自定义 CSS、顶部/侧边导航
- 页面历史、差异对比、软删除与回收站恢复
- 页面权限与阅读角色、成员管理、邀请码 / 口令加入
- 页面评分、评分阈值与待删除倒计时
- 站内论坛、页面讨论、Atom 订阅
- 全站搜索
- 双因素登录（TOTP + 恢复码）、CSRF 防护、登录限流、错误日志

无前端构建步骤，Node.js 直接运行。

## 技术栈

- Node.js 20+
- [Hono](https://hono.dev/) 4
- [libSQL](https://github.com/tursodatabase/libsql-client-ts)（本地 SQLite / Turso）
- Cloudflare D1（HTTP API，可选）
- 原生 HTML / CSS / JavaScript

## 快速开始

```bash
git clone https://github.com/mcsc2009/newikidot.git
cd newikidot
npm run setup
```

`npm run setup` 会依次完成：安装依赖 → 选择数据库 → 写入 `.env` → 测试连接 → 初始化表结构 → 启动服务。

启动后打开 `http://localhost:3000` 注册第一个账号。

### 数据库选择

| 模式 | 说明 | 需要填写 |
| --- | --- | --- |
| 本地 SQLite | 默认，零配置，数据在 `local.db` | 无 |
| Turso / 远程 libSQL | 数据放在远程 libSQL | `TURSO_DATABASE_URL`、`TURSO_AUTH_TOKEN` |
| Cloudflare D1 | 通过 Cloudflare API 访问 D1 | `D1_ACCOUNT_ID`、`D1_DATABASE_ID`、`D1_API_TOKEN` |

非交互式配置示例：

```bash
# Turso
npm run setup -- --db turso --url libsql://your-db.turso.io --token <TOKEN> --no-start

# Cloudflare D1
npm run setup -- --db d1 --d1-account <ACCOUNT_ID> --d1-database <DATABASE_ID> --d1-token <TOKEN> --no-start
```

只想安装依赖并初始化数据库、不启动服务：

```bash
npm run build
```

## 环境变量

配置写在项目根目录的 `.env`，平台注入的同名环境变量优先级更高。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 监听端口 |
| `COOKIE_SECURE` | `false` | 通过 HTTPS 访问时设为 `true` |
| `TURSO_DATABASE_URL` | `file:local.db` | libSQL / Turso 地址 |
| `TURSO_AUTH_TOKEN` | 空 | Turso 访问令牌 |
| `D1_ACCOUNT_ID` | 空 | Cloudflare Account ID |
| `D1_DATABASE_ID` | 空 | D1 Database ID |
| `D1_API_TOKEN` | 空 | Cloudflare API Token |
| `SETUP_TTL_MINUTES` | `1440` | 注册后 TOTP 种子码的有效期（分钟） |

同时设置三个 `D1_*` 时优先使用 D1；否则使用 libSQL。

## 常用命令

```bash
npm run dev            # 启动（等同 npm start）
npm start              # 启动
npm run build          # 安装依赖 + 初始化数据库，不启动
npm run migrate        # 仅执行数据库迁移（幂等）
npm run promote-admin -- <用户名>   # 将已注册账号设为平台管理员
npm test               # 运行测试
```

首次注册的账号是普通用户。平台管理员只影响错误日志等平台级页面，可在注册后执行：

```bash
npm run promote-admin -- your-name
```

## 部署

### Docker

```bash
docker build -t newikidot .
docker run -d --name newikidot -p 3000:3000 --env-file .env newikidot
```

### Netlify

仓库自带 `netlify.toml` 与 `adapters/netlify.js`，在 Netlify 配置环境变量后直接部署即可。

### 反向代理

生产环境建议放在 Nginx / Caddy 之后，并设置 `COOKIE_SECURE=true`。域名、HTTPS 证书和反向代理配置不在本项目范围内。

## 安全说明

- `.env` 含数据库凭据，已在 `.gitignore` 中排除，请勿提交或截图外传。
- 登录使用「用户名 + 密码 + 动态码」，注册后需用验证器 App 扫描或录入密钥；恢复码请离线保存。
- 所有写请求校验 CSRF token 与来源。
- 若怀疑凭据泄漏，请立即在数据库提供商处轮换 `TURSO_AUTH_TOKEN` 或 `D1_API_TOKEN`。

## 目录结构

```text
adapters/        Node.js / Netlify 入口
app/             路由、视图、业务逻辑、数据库
app/lib/         解析器、权限、搜索、评分、TOTP、CSRF 等
public/          前端静态资源
scripts/         构建、迁移、管理员命令
test/            端到端功能测试
```

## 贡献

欢迎提交 Issue 和 Pull Request。提交前请先运行：

```bash
npm test
```

## 许可证

[Apache-2.0](./LICENSE)
