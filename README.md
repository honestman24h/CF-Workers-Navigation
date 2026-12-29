# CF Workers Navigation

运行在 Cloudflare Workers 与 D1 上的极简液态玻璃（Liquid Glass）个人/公开两用书签导航站。访客可浏览公开分享的内容，管理员登录后可在首页原地管理书签与分类，并在单一 `/settings` 页面完成个性化外观、登录设备审计与备份迁移。

## 核心功能

- **极简液态玻璃视觉**：支持柔和渐变与自定义壁纸、可调模糊度/遮罩浓度/玻璃通透度，预设与任意自定义 Hex 主色均自动保障 WCAG AA（>= 4.5:1）对比度，完整适配暗色模式、高对比度与系统强制色彩模式。
- **两层分类、固定顶部「常用」置顶视图、区域视图同步与书签批量管理**：毫秒级站内即时搜索（匹配标题、简介与网址，二级分类结果以 `父分类 / 子分类` 区分跨父级同名分类）；管理员直接在首页完成书签与最多两层分类的增删改、拖拽/键盘排序与公开/私有切换。支持跨父级同名分类（同父级不可重名）与不同分类独立保留同网址书签（同分类与未分类内不可重复）；「常用」固定位于左侧导航顶部，按书签实体建立平铺置顶引用集合（不复制副本、编辑与删除自动同步、搜索不重复、拥有独立排序且访客可见性由所引用书签的有效可见性自动派生，视图内移除仅取消置顶引用并隐藏删除以防误删本体）；每个一级分类、「常用」与「未分类」均支持持久化并跨设备同步「卡片视图 / 图标视图」区域视图模式（访客与搜索态使用本机视图覆盖）；首页各视图均提供显式「选择」模式与底部悬浮操作栏，支持全选本页/本组、`Shift` 连选与单次上限 500 条的批量移动分类（自动私有固化）、批量切换公开/私有、批量加入/移出常用与批量硬删除；非空分类（含子分类或书签）禁止删除。
- **Network-First 与安全离线回退**：单一整站快照接口 `GET /api/v1/snapshot` 始终优先直连网络；断网时自动回退至 IndexedDB 快照并提示离线态。管理员仅在勾选「信任此设备（7 天）」时落盘私有快照，退出或被撤销后立即清空。
- **可审计的单管理员安全模型**：Web 端仅接受服务端签发、落库可撤销的 HttpOnly 会话 Cookie（彻底移除裸密码 Bearer）；每次请求直查 D1 实现 0 秒即时撤销，记录设备/浏览器、IP、Cloudflare 地区与最近活跃时间，支持单台踢出与一键撤销所有其他设备。
- **跨浏览器快速添加扩展（HonestMan Nav快速添加）**：同步支持 Chromium 系浏览器与 Firefox（Manifest V3，仅声明 `activeTab`、`storage` 与 `scripting` 最小权限，零 `host_permissions`、零常驻后台脚本）。可在 `/settings` 按设备签发独立扩展令牌（明文仅展示一次、0 秒即时撤销、仅开放连通性校验与新增书签两项最小权限），点击工具栏图标或按下 `Alt+Shift+D` 即可自动读取当前网页标题、网址、简介与图标，按需选择访问权限（站点默认 / 公开 / 私有）并一键存入「未分类」。
- **单页设置与备份迁移**：`/settings` 收敛「站点个性化与液态玻璃」「默认权限与图标」「登录设备与安全」（含扩展令牌管理）「备份与迁移」四大分区，支持一键导出新版 JSON v3（含分类、书签置顶状态与顺序及 14 项站点设置，向下兼容导入旧版 JSON v1 / v2 并自动无损迁移旧常用条目）及标准 Netscape HTML 书签（仅按真实分类树与未分类导出，不重复输出「常用」文件夹），拖入或选择文件自动识别格式导入。

## 技术栈

| 部分       | 技术                                                                                    |
| ---------- | --------------------------------------------------------------------------------------- |
| 运行存储   | Cloudflare Workers、D1（5 表精简 Schema）                                               |
| 服务端     | Hono 5、Drizzle ORM、Zod 4                                                              |
| 前端       | React 19、TanStack Router、Base UI、Tailwind CSS 4、Vite 8、`@cloudflare/vite-plugin` 2 |
| 浏览器扩展 | 原生 TypeScript + 轻量现代 CSS（Chromium / Firefox Manifest V3，零运行时框架）          |
| 跨端契约   | `src/shared`（DTO 类型、端点、客户端、主题对比度与纯规则）                              |
| 工程测试   | Cloudflare `cf` CLI、TypeScript 7、Vitest 5、`@cloudflare/vitest-plugin`、oxlint、oxfmt |

## 本地开发

环境要求：Node.js `>=24`、pnpm `>=12`（全局已安装 `cf` CLI 时会自动委托到项目锁定版本）。

```bash
pnpm install
cp .dev.vars.example .dev.vars   # 修改 ADMIN_PASSWORD 与 SESSION_SECRET
pnpm db:migrate:local
pnpm dev                         # 访问 http://localhost:8788
```

常用命令：

| 命令                     | 说明                                                                 |
| ------------------------ | -------------------------------------------------------------------- |
| `pnpm dev`               | 运行 `cf dev` 启动统一 Vite HMR + 本地 Worker 开发服务（8788）       |
| `pnpm build`             | 运行 `cf build` 将 Web 与 Worker 统一构建至 `.cloudflare/output/v1/` |
| `pnpm deploy:dry-run`    | 构建并离线校验 `.cloudflare/output/v1/` 发布包（不上传）             |
| `pnpm deploy`            | 构建并以 `--prebuilt --no-provision` 发布同一份 Build Output         |
| `pnpm build:extension`   | 同步构建 Chromium 与 Firefox 扩展目录及 `.zip` 安装包                |
| `pnpm db:migrate:local`  | 应用本地 D1 迁移（持久化在 `.cloudflare/state`）                     |
| `pnpm db:migrate:remote` | 对 `D1_DATABASE_ID` 指定的远端 D1 UUID 应用迁移                      |
| `pnpm cf:typegen`        | 从 `cloudflare.config.ts` 生成 `.cloudflare/types/index.d.ts`        |
| `pnpm test`              | 运行单元测试、Worker 集成测试与部署脚本测试                          |
| `pnpm check`             | 格式检查、lint、绑定类型生成、类型检查与全部测试                     |

## 文档

- [领域术语表](GLOSSARY.md)：书签、分类、未分类、常用、可见性与视图模式统一术语定义
- [架构与核心设计](docs/architecture.md)：运行时、目录边界、5 表模型、存储/缓存边界、安全与视觉基线
- [API 与契约](docs/api.md)：Cookie 会话与独立扩展令牌认证、`/api/v1` 路由总表、快照/设置 DTO、批量操作、导入导出与错误码
- [部署指南](docs/deployment.md)：D1 迁移与升级顺序、手动/CI 发布、浏览器扩展打包与安装（含 Firefox 自签名）、备份与回滚
- [ADR 0001：迁移至 `cf` CLI 与 Vite Plugin v2](docs/adr/0001-migrate-from-wrangler-to-cf-and-vite-plugin-v2.md)：迁移至 Cloudflare `cf` CLI 与 Vite Plugin v2 的背景与权衡
- [ADR 0002：「常用」置顶引用模型重构](docs/adr/0002-pinned-common-collection.md)：将「常用」重构为固定系统置顶视图而非系统保留分类的架构决策

## 许可证

[MIT License](LICENSE)
