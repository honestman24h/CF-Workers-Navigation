# 部署指南

环境要求：Node.js `>=24`、pnpm `>=12`、Cloudflare `cf` CLI（全局安装后会自动委托至项目锁定版本）、Cloudflare Workers/D1 账户。

> **重要升级提醒**：当前数据库采用 5 表精简结构（`migrations/0000_init.sql` 至 `migrations/0005_contract_pinned_common.sql`）。从早期旧版重建升级时请先导出 JSON 备份再重建 D1；既有新版数据库升级至「常用」置顶引用与批量管理版本时，因 `0004_bookmark_pinned.sql` 与 `0005_contract_pinned_common.sql` 包含破坏性表结构演进（移除 `categories.system_key` 与旧触发器）及存量「常用」数据无损去重迁移，线上升级前**必须先记录 D1 Time Travel 恢复点并执行远端 D1 迁移，确认迁移成功后再发布新版本 Worker 与前端静态资源**。

## 前置配置与隔离

- Worker 与绑定统一声明在 `cloudflare.config.ts` 中：默认 Worker 名称为 `nav`，D1 名称与 ID 支持通过环境变量 `D1_DATABASE_NAME`（或 `NAME`）和 `D1_DATABASE_ID` 注入（未设置时默认回退到 `nav-db` 与本地占位 UUID `00000000-0000-4000-8000-000000000000`）。
- 保留 `AUTH_RATE_LIMITER` 绑定及其 namespace（`1001`），修改前确认未与其他 Worker 共用。
- 预览或演练请使用独立 Worker 名称（可在 `cloudflare.config.ts` 按 `--mode` 分支或使用独立环境变量）、独立 D1 与 secrets，切勿绑定生产库。
- `cf` CLI 不复用旧 Wrangler 登录态，首次手动操作远端前需先执行 `cf auth login`（自动化环境则通过 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID` 鉴权）。

## 手动部署

1. **首次部署创建 D1**（升级跳过），记下返回 JSON 中的数据库 `uuid`（下文记为 `<DATABASE_ID>`；若使用非默认库名，后续构建请一并传入 `D1_DATABASE_NAME=<DATABASE_NAME>`）：

```bash
cf d1 create --name nav-db
```

2. **一次构建并 dry-run 校验**（将 Web 与 Worker 统一构建至 `.cloudflare/output/v1/`，后续直接发布该同一产物）：

```bash
pnpm install --frozen-lockfile
pnpm check
pnpm build:extension
D1_DATABASE_ID=<DATABASE_ID> pnpm build
# 若使用自定义 D1 名称，改用：D1_DATABASE_NAME=<DATABASE_NAME> D1_DATABASE_ID=<DATABASE_ID> pnpm build
CF_SEND_TELEMETRY=false cf deploy --prebuilt --dry-run
```

3. **核对目标库并记录恢复点**（先取 Time Travel bookmark，再列迁移，避免提前初始化 `d1_migrations` 跟踪表）：

```bash
cf auth whoami
cf d1 get <DATABASE_ID>
cf d1 time-travel get-bookmark <DATABASE_ID> > recovery-before.json
cf d1 migrations list <DATABASE_ID>
```

4. **应用远端迁移**（支持 `--dry-run` 预检；注意 `cf deploy` 不含数据库迁移）：

```bash
D1_DATABASE_ID=<DATABASE_ID> pnpm db:migrate:remote
# 或直接执行：cf d1 migrations apply <DATABASE_ID>
```

5. **直接发布第 2 步验证过的 Build Output（零重编，`--no-provision` 防止意外自动创建孤儿资源）**：

- **首次部署**（Worker `nav` 尚未创建，因 `cloudflare.config.ts` 声明了必选密钥 `ADMIN_PASSWORD`，无法在创建前调用 `cf workers secrets update`，须通过 `--secrets-file` 随首次发布一起注入，完成后立即删除临时文件）：

```bash
cat <<'EOF' > /tmp/cf.secrets.json
{
  "ADMIN_PASSWORD": "<YOUR_ADMIN_PASSWORD>",
  "SESSION_SECRET": "<YOUR_SESSION_SECRET>"
}
EOF
chmod 600 /tmp/cf.secrets.json
cf deploy --prebuilt --no-provision --secrets-file /tmp/cf.secrets.json
rm -f /tmp/cf.secrets.json
```

- **后续常规版本发布**（Secrets 已存在时直接发布第 2 步同一产物；如需单步构建并发布，也可执行 `D1_DATABASE_ID=<DATABASE_ID> pnpm deploy`）：

```bash
cf deploy --prebuilt --no-provision
```

- **已部署后的 Secrets 轮换**（仅适用于已存在的 Worker，交互式终端会提示选择 `secret_text` 并隐藏输入）：

```bash
cf workers secrets update ADMIN_PASSWORD --worker nav
cf workers secrets update SESSION_SECRET --worker nav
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

## 浏览器扩展构建与安装（Chromium / Firefox）

执行一条命令即可同时生成 Chromium 与 Firefox 的解压加载目录及 `.zip` 安装包（版本号自动同步 `package.json`）：

```bash
pnpm build:extension
```

构建产物位于 `dist/extension/`：

- `dist/extension/chromium/` 与 `dist/extension/honestman-nav-quick-add-chromium.zip`
- `dist/extension/firefox/` 与 `dist/extension/honestman-nav-quick-add-firefox.zip`

### 本地安装与配置步骤

1. **签发扩展令牌**：登录自部署导航站后进入 `/settings` →「登录设备与安全」→「扩展令牌」，按浏览器设备命名（如“家用 Firefox”“公司 Chrome”）创建令牌，点击 **「复制扩展配置」**（含当前站点地址与一次性明文令牌，亦可单独复制令牌）。后续若需更改设备名或插件丢失本地状态，可直接原地「重命名」或「重置密钥」（旧密钥 0 秒失效并重新生成一次性扩展配置），无需新建后删除旧记录。
2. **Chromium 系浏览器（Chrome / Edge / Brave 等）**：打开 `chrome://extensions`（或 `edge://extensions`），开启「开发者模式」，点击「加载已解压的扩展程序」并选择 `dist/extension/chromium`。
3. **Firefox 桌面版**：
   - **临时调试**：打开 `about:debugging#/runtime/this-firefox`，点击「临时载入附加组件…」，选择 `dist/extension/firefox/manifest.json`（注意：正式版 Firefox 重启后会移除未签名的临时扩展）。
   - **长期持久化使用（AMO Unlisted 自签名）**：在 [Mozilla Add-ons Developer Hub](https://addons.mozilla.org/developers/) 免费上传 `dist/extension/honestman-nav-quick-add-firefox.zip`，分发渠道选择「自行分发（On your own / Unlisted）」即可由 Mozilla 自动签名并下载持久化 `.xpi` 文件安装。清单默认 `gecko.id` 为 `cf-workers-nav@honestman.net`、`gecko.strict_min_version: "140.0"`、`gecko_android.strict_min_version: "142.0"`、`data_collection_permissions.required: ["none"]`；若 AMO 提示附加组件 ID 重复，构建时可通过环境变量指定你自己的唯一 ID（如 `FIREFOX_GECKO_ID="{你的UUID}" pnpm build:extension` 或 `FIREFOX_GECKO_ID="nav@你的域名" pnpm build:extension`），提交签名后后续升级请保持该 ID 不变并递增 `package.json` 版本号。
4. **首次配对**：点击工具栏「HM Nav」图标（或按默认快捷键 `Alt+Shift+D`），直接将复制的扩展配置粘贴到任意输入框即可自动填入导航站地址与扩展令牌（若分开填写，未保存的输入会暂存在当前浏览器会话内存 `storage.session` 中，离开弹窗重开不会清空，验证通过或超时后自动清理）。验证通过后正式配置仅保存在当前浏览器本机 `storage.local`，不会同步至浏览器云端。

## GitHub Actions 自动部署

- `.github/workflows/ci.yml` 在 push / PR 运行 `pnpm check`（含格式、lint、`cf:typegen`、类型检查与全部测试）、统一构建（`pnpm build`，即 `cf build`）、扩展双端构建（`pnpm build:extension`）与 `pnpm exec cf deploy --prebuilt --dry-run`。
- `.github/workflows/deploy.yml` 仅发布 `main` 分支通过 CI 的提交；采用固定并发组防并发覆盖。若未显式设置 `D1_DATABASE_ID` 且账户下不存在名为 `NAME`（默认 `nav-db`）的 D1 数据库，流水线会自动执行 `cf d1 create --name "$NAME"` 并执行初始化迁移；已有数据库则直接复用并记录 Time Travel 恢复点。

必需 Actions **Secrets**：

- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN`
- `ADMIN_PASSWORD`
- `SESSION_SECRET`

可选 Actions **Variables**：

- `NAME`：D1 数据库名（默认 `nav-db`）
- `D1_DATABASE_ID`：已有 D1 数据库 ID（显式配置后仅匹配该固定 ID，不再自动创建新库）
- `SITE_URL`：公开站点地址（如 `https://nav.example`），配置后自动执行线上冒烟（`/health` 与 `/api/v1/snapshot`）

流水线按序执行：固定提交校验 → 全量检查与默认包构建 dry-run → 确认唯一目标 D1 → 注入目标 `D1_DATABASE_NAME` / `D1_DATABASE_ID` 构建并 dry-run → 记录 Time Travel 恢复点与待执行迁移清单 → 执行远端迁移 → 使用 `cf deploy --prebuilt --no-provision --secrets-file` 发布 Worker → 冒烟测试。

## 备份、恢复与回滚

- **离线备份**：优先在 `/settings`「备份与迁移」一键导出新版 JSON v3（包含全部分类、书签含置顶状态与顺序、以及 14 项站点设置，导入时向下兼容旧版 JSON v1 / v2；包含私有书签请妥善保管，不含管理员密码、Secrets 与登录会话）或标准 Netscape HTML 书签文件（仅按真实分类树与未分类导出，不重复输出「常用」文件夹）。当前 `cf v1.4.0` 暂未提供 `cf d1 export` 命令，如需导出原始 SQL 文件，可调用 Cloudflare D1 `/export` REST API，或按需临时执行 `npx wrangler d1 export <DATABASE_NAME> --remote --output=backup.sql`。
- **代码回滚**（仅回退 Worker 版本，不回退 D1；先确认旧代码兼容当前 schema）：

```bash
cf workers versions list --worker nav
cf workers deployments create --worker nav --strategy percentage \
  --versions '[{"version_id":"<WORKER_VERSION_ID>","percentage":100}]'
```

- **数据库恢复**（D1 Time Travel 会回退 bookmark 之后的全部写入、schema 与迁移记录；先暂停写入并记录当前 bookmark 与恢复返回的 `previous_bookmark`）：

```bash
cf d1 time-travel get-bookmark <DATABASE_ID> > recovery-current.json
cf d1 time-travel restore <DATABASE_ID> --bookmark <BEFORE_MIGRATION_BOOKMARK>
```

恢复后核对迁移状态、书签与分类数量、站点设置与私有权限，再运行冒烟验证。
