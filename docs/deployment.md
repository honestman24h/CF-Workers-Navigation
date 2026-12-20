# 部署指南

环境要求：Node.js `>=24`、pnpm `>=12`、Cloudflare Workers/D1 账户。

> **重要升级提醒**：本次架构重构重建为全新的 4 表初始化迁移（`migrations/0000_init.sql`），**不兼容旧版本 D1 表结构**。生产环境从旧版本首次升级时，请务必先在旧后台导出 JSON 备份，再清空/重建目标 D1 数据库并执行 `0000_init.sql`，发布新版本后在 `/settings`「备份与迁移」中一键回导。

## 前置配置与隔离

- 在 `wrangler.jsonc` 中确认 Worker `name`，并将占位 `database_id` 替换为目标 D1 数据库 ID。
- 保留 `AUTH_RATE_LIMITER` 绑定及其 namespace，修改前确认未与其他 Worker 共用。
- 预览或演练请使用独立配置、独立 D1 与 secrets，并通过 `--config` 指定，切勿绑定生产库。

## 手动部署

1. **首次部署创建 D1**（升级跳过），并将返回的 `database_id` 填入 `wrangler.jsonc`：

```bash
pnpm exec wrangler d1 create nav-db
```

2. **检查与打包验证**：

```bash
pnpm install --frozen-lockfile
pnpm cf:types:check
pnpm check
pnpm build
WRANGLER_SEND_METRICS=false pnpm exec wrangler deploy --dry-run --config wrangler.jsonc
```

3. **首次部署或轮换时设置 Secrets**：

```bash
pnpm exec wrangler secret put ADMIN_PASSWORD --config wrangler.jsonc
pnpm exec wrangler secret put SESSION_SECRET --config wrangler.jsonc
```

4. **核对目标库并记录恢复点**（先取 Time Travel bookmark，再列迁移，避免提前初始化跟踪表）：

```bash
pnpm exec wrangler whoami
pnpm exec wrangler d1 info DB --config wrangler.jsonc
pnpm exec wrangler d1 time-travel info DB --config wrangler.jsonc --json > recovery-before.json
pnpm exec wrangler d1 migrations list DB --remote --config wrangler.jsonc
```

5. **应用远端迁移并发布**（注意 `pnpm run deploy` 不含迁移）：

```bash
pnpm exec wrangler d1 migrations apply DB --remote --config wrangler.jsonc
pnpm exec wrangler deploy --config wrangler.jsonc
```

6. **线上冒烟验证**（检查 `/health` 与未认证 `/api/v1/snapshot`）：

```bash
# PowerShell: $env:SITE_URL = 'https://nav.example'
export SITE_URL=https://nav.example
node .github/scripts/deployment.mjs smoke
```

## 会话与离线缓存行为

- **登录会话**：登录页支持勾选「信任此设备（保持登录 7 天）」。勾选后签发 7 天持久化 Cookie，并允许本机将含私有书签的整站快照写入 IndexedDB 供断网浏览；未勾选时签发浏览器会话 Cookie（D1 TTL 24 小时），绝不落盘私有数据。
- **0 秒撤销**：所有鉴权均直查 D1（无 Worker 内存校验缓存），在 `/settings`「登录设备与安全」踢出单台或撤销所有其他设备后立即生效，对应设备感知登出/`401` 时立刻清空私有 IndexedDB 快照。
- **离线回退**：数据流为严格 Network-First，有网访问始终拉取最新整站快照；离线可用需至少完成一次在线访问与 Service Worker 安装。Service Worker 仅缓存应用壳与带内容哈希的静态资源，绝不缓存任何 `/api/*` 请求。

## GitHub Actions 自动部署

- `.github/workflows/ci.yml` 在 push / PR 运行 `cf:types:check`、`pnpm check`（含单元测试、Worker 集成测试与部署脚本守卫测试）、Web 构建与 `wrangler deploy --dry-run`。
- `.github/workflows/deploy.yml` 仅发布 `main` 分支通过 CI 的提交；采用固定并发组防并发覆盖。若未显式设置 `D1_DATABASE_ID` 且账户下不存在名为 `NAME`（默认 `nav-db`）的 D1 数据库，流水线会自动创建该数据库并执行初始化迁移；已有数据库则直接复用并记录 Time Travel 恢复点。

必需 Actions **Secrets**：

- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN`
- `ADMIN_PASSWORD`
- `SESSION_SECRET`

可选 Actions **Variables**：

- `NAME`：D1 数据库名（默认 `nav-db`）
- `D1_DATABASE_ID`：已有 D1 数据库 ID（显式配置后仅匹配该固定 ID，不再自动创建新库）
- `SITE_URL`：公开站点地址（如 `https://nav.example`），配置后自动执行线上冒烟（`/health` 与 `/api/v1/snapshot`）

流水线按序执行：固定提交校验 → 全量检查与构建 dry-run → 确认唯一目标 D1 → 记录 Time Travel 恢复点与迁移清单 → 执行迁移 → 发布 Worker → 冒烟测试。

## 备份、恢复与回滚

- **离线备份**：在 `/settings`「备份与迁移」一键导出新版 JSON v2（包含全部分类、书签与 12 项站点设置；包含私有书签请妥善保管，不含管理员密码、Secrets 与登录会话）或标准 Netscape HTML 书签文件。重构移除 FTS5 虚拟表后，也可按需辅以 `wrangler d1 export DB --remote --output=backup.sql`。
- **代码回滚**（仅回退 Worker 版本，不回退 D1；先确认旧代码兼容当前 schema）：

```bash
pnpm exec wrangler versions list --config wrangler.jsonc
pnpm exec wrangler rollback <WORKER_VERSION_ID> --config wrangler.jsonc
```

- **数据库恢复**（D1 Time Travel 会回退 bookmark 之后的全部写入、schema 与迁移记录；先暂停写入并记录当前 bookmark 与恢复返回的 `previous_bookmark`）：

```bash
pnpm exec wrangler d1 time-travel info DB --config wrangler.jsonc --json > recovery-current.json
pnpm exec wrangler d1 time-travel restore DB --bookmark=<BEFORE_MIGRATION_BOOKMARK> --config wrangler.jsonc
```

恢复后核对迁移状态、书签与分类数量、站点设置与私有权限，再运行冒烟验证。
