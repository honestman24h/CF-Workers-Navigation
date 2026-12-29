# 架构与核心设计

## 运行时、路由与目录边界

单包仓库，Worker API 与 React SPA 由 `@cloudflare/vite-plugin` v2 与 `cloudflare.config.ts` 统一构建至 `.cloudflare/output/v1/` 并通过 `cf deploy` 发布；`/api`、`/api/*` 与 `/health` 进入 Worker，其余路径走 SPA 回退。

SPA 仅保留 3 条路由：

- `/`：导航首页（访客公开浏览与搜索；管理员原地增删改、排序、公开/私有切换与显式「选择」模式书签批量管理）
- `/login`：单管理员密码登录页（含「信任此设备（保持登录 7 天）」开关）
- `/settings`：极简单页设置页（「站点个性化与液态玻璃」「默认权限与图标」「登录设备与安全」「备份与迁移」）

| 目录             | 职责                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------ |
| `src/shared/`    | 跨端 API 契约、客户端、存储键、主题 WCAG 对比度派生与纯规则                                                        |
| `src/worker/`    | Hono 路由、业务服务、Drizzle schema、导入导出规划与 D1 访问                                                        |
| `src/web/`       | React 页面、基础组件、`useSyncExternalStore` 状态与功能模块                                                        |
| `src/extension/` | Chromium / Firefox MV3 快速添加扩展源码（原生 TS + 轻量现代 CSS）                                                  |
| `scripts/`       | 扩展双端构建脚本（`build-extension.mjs`）、D1 公共配置（`d1-config.mjs`）与远端迁移入口（`d1-migrate-remote.mjs`） |
| `migrations/`    | 5 表 D1 迁移脚本、部分唯一索引与两层深度触发器                                                                     |
| `test/unit/`     | shared、Web 页面/交互、扩展 Popup 与零 I/O Worker 纯逻辑单元测试                                                   |
| `test/worker/`   | Cloudflare Workers 运行时与真实本地 D1 集成测试                                                                    |

依赖方向由独立 `tsconfig.*.json` 与 `.oxlintrc.json` 强制约束：`shared` 不依赖 `web`/`worker`/`extension`；`worker` 不依赖 `web`/`extension`；`web` 仅经 `shared` 访问 Worker 且不依赖 `extension`；`extension` 仅依赖 `shared`；前台导航模块不依赖后台页面模块；共享书签 Hook 不依赖 UI 组件或后台模块。

## 数据模型与 D1 约定

Drizzle schema 定义在 `src/worker/schema.ts`，完整结构由 `migrations/0000_init.sql` 至 `migrations/0005_contract_pinned_common.sql` 维护（含 5 张精简表）：

- `categories`：`id`、`parent_id`（外键级联删除）、`name`、`slug`（全局唯一，用于 URL 与备份引用）、`name_key`（同父级唯一，允许跨父级同名）、`icon`、`view_mode`（`'comfortable'`/`'compact'`，按分类持久化跨设备同步的卡片视图/图标视图**区域视图模式**）、`visibility`（`public`/`private`）、`sort_order`、`created_at`、`updated_at`。
  - 分类最多两层，由服务层校验与 SQLite 触发器（`categories_depth_insert` / `categories_depth_update`）双重保护；同父级名称唯一由 `categories_root_name_key_idx` / `categories_child_name_key_idx` 约束。
  - 系统保留 `common` 与 `uncategorized` 两个路由标识（普通分类不得分配或占用）。早期 `0001`/`0002` 引入的 `system_key` 字段与旧「常用分类」保护触发器已由 `0005_contract_pinned_common.sql` 无损迁移并清理。
  - 删除分类要求分类为空（无子分类且无直属书签），非空分类由服务端条件删除与前置校验拒绝并返回 `409 conflict`。
- `bookmarks`：`id`、`category_id`（可空，删除分类时 `ON DELETE SET NULL` 归入未分类）、`title`、`url`、`url_normalized`、`description`、`icon_url`、`visibility`（`public`/`private`）、`sort_order`、`pinned`（布尔整型，默认 `0`，标识是否置顶引用到顶部「常用」视图）、`pinned_order`（可空非负整型，未置顶为 `NULL`，置顶时记录「常用」视图内的独立排序序号）、`created_at`、`updated_at`。
  - 通过部分唯一索引保证同分类与未分类区内 `url_normalized` 不重复；通过部分索引 `bookmarks_pinned_order_idx`（`WHERE pinned = 1` 上的 `(pinned_order, id)`）支撑「常用」置顶引用列表的高效查询与重排。
  - 「常用」固定展示于左侧导航顶部，按书签实体建立平铺置顶引用集合（不持有副本）：原书签编辑或删除自动同步、站内搜索无重复、不同分类的同网址书签各自独立控制置顶状态；访客可见性完全由所引用书签的**有效可见性**自动派生（无公开项时自动隐藏入口）；在「常用」视图内移除书签仅执行「移出常用」并隐藏「删除」以防误删原书签本体。详见 [ADR 0002](adr/0002-pinned-common-collection.md)。
  - 删除即为二次确认后的硬删除，不包含归档、回收站、标签或 FTS5 虚拟表。
- `settings`：键值对存储全部跨设备与公开生效的 14 项配置：
  - 站点名片：`site_title`、`site_subtitle`
  - 站点默认外观与区域视图模式：`default_palette`、`custom_palette_color`、`background_image_enabled`、`background_image_url`、`bg_blur`、`bg_overlay_opacity`、`glass_strength`、`common_view_mode`、`uncategorized_view_mode`
  - 默认策略：`default_category_visibility`、`default_bookmark_visibility`、`favicon_proxy_enabled`
- `auth_sessions`：`id`（UUID 主键）、`token_hash`（SHA-256 唯一索引）、`user_agent`、`ip`、`location`、`created_at`、`last_seen_at`、`expires_at`、`persistent`。
- `api_tokens`：`id`（UUID 主键）、`name`（非空设备名称，1–60 字符）、`token_prefix`（脱敏前缀）、`token_hash`（SHA-256 唯一索引）、`created_at`、`last_used_at`（初始 0，按 5 分钟节流更新）。

受 D1 单条 SQL 100 绑定参数限制，批量排序（同分类重排与「常用」置顶重排，单次上限 500 ID）、书签批量操作（单次上限 500 ID）与备份导入（书签 11 列按 `INSERT_CHUNK_SIZE = 8` 分块，分类 8 列按 `CATEGORY_INSERT_CHUNK_SIZE = 12` 分块）均按参数预算分块。

### 新增分类 / 书签 / 设置字段联动清单

修改 `categories`、`bookmarks` 或 `settings` 持久化字段时，按序核对以下位置避免跨层遗漏：

1. **存储与迁移**：`migrations/000N_*.sql`（附 `test/unit/worker/migration-upgrade.test.ts` 非空旧库升级用例）与 `src/worker/schema.ts`
2. **跨端契约**：`src/shared/api/types.ts`、`src/shared/settings.ts`（含 `toPublicSettings` 投影）与 `test/unit/shared/settings.test.ts`
3. **Worker 校验与服务**：`src/worker/routes/*.ts`、`src/worker/services/*.ts`、`src/worker/settings.ts`（含 `DEFAULTS`/`KEY_MAP`/`REVERSE_MAP`）
4. **备份导入导出**：`src/worker/transfer/{types,json,plan}.ts`、`src/worker/services/transfer-export.ts` 与 `src/worker/services/transfer.ts`（同步重算 `INSERT_CHUNK_SIZE` / `CATEGORY_INSERT_CHUNK_SIZE` 满足 `列数 × 分块 <= 100`）
5. **测试夹具与文档**：`test/worker/_helpers.ts`、`test/worker/{migrations,settings,snapshot,transfer-*}.test.ts` 及 `docs/{architecture,api}.md`

## 存储边界与 Network-First 数据流

状态管理基于 React 原生 `useSyncExternalStore`（无外部原子状态库），严格划清三层存储边界：

| 存储位置       | 键 / 作用域                   | 职责与写入规则                                                                                               |
| -------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Cloudflare D1  | 业务五表                      | 唯一持久化真相来源：书签、分类、14 项站点设置（含「常用」与「未分类」区域视图模式）、登录会话与扩展令牌      |
| `localStorage` | `nav-local-prefs`（唯一写入） | 仅存本机外观与**本机视图覆盖** `{ theme, density, sidebarOpen }`（保留字段名以兼容老用户），支持跨标签页同步 |
| `localStorage` | `nav-site-appearance`（只读） | 仅在收到服务端权威 `PublicSettings` 时刷新，供根 `index.html` 内联脚本首屏防闪烁水合                         |
| `IndexedDB`    | `public` / `private` 离线快照 | 仅作离线只读回退；访客始终写入 `public`，管理员仅 `persistent === true` 写入 `private`                       |

单一 Network-First Snapshot Store（`src/web/features/snapshot/store.ts`）驱动整站数据：

1. **有网优先**：页面加载、窗口聚焦/重连及任何写操作（增删改、排序、批量操作、设置保存、导入导出）后始终直连 `GET /api/v1/snapshot` 获取最新数据，无 60 秒内存 TTL。
2. **安全离线回退**：仅当发生网络异常（断网/超时不可达）时回退读取本机 `IndexedDB` 对应作用域快照并展示轻量化「离线模式」提示。
3. **隐私清理门控**：管理员未勾选「信任此设备」时绝不落盘私有数据；任何主动退出登录、`401` 或 `X-Nav-Authenticated: false` 响应都会立即清空 `private` IndexedDB 快照。
4. **Service Worker**：`sw.js` 仅缓存应用壳（HTML）与带内容哈希的静态资源，绝不拦截或缓存任何 `/api/*` 请求。

## 核心业务与安全设计

- **权限继承与私有固化**：分类与书签均存储**显式可见性**（`public`/`private`，数据库默认 `private`，新建遵循站点默认权限）。书签自身或任一祖先分类为 `private` 即视为**有效可见性**为私有，后代 `public` 不可覆盖祖先 `private`。单条或批量移动私有祖先下的子分类/书签、删除私有分类，以及导入拍平或迁移旧「常用」独立条目入未分类时，均自动基于完整祖先链执行**私有固化**。访客态快照仅包含有效可见性为公开的数据，访客端「常用」列表纯由公开快照中 `pinned === true` 的书签派生，零私有信息泄露。纯规则与 DB 逻辑位于 `src/worker/visibility-rules.ts` 与 `src/worker/visibility.ts`。
- **单管理员 Cookie 会话与独立扩展令牌（均支持 0 秒撤销）**：
  - Web 管理端仅接受经服务端签发并落库的 `HttpOnly; Path=/; SameSite=Lax` Cookie（HTTPS 下为 `__Host-nav_session; Secure`），彻底禁止裸密码 Bearer 认证。每次请求直查 D1 验证 `id`、`token_hash` 与 `expires_at`，撤销 0 秒生效，并按 5 分钟节流更新 `last_seen_at`。
  - 浏览器扩展使用在 `/settings` 按设备签发的独立扩展令牌（`api_tokens` 表仅存 SHA-256 哈希与脱敏前缀，明文仅创建或原地重置密钥时展示一次，同样直查 D1 实现重置/撤销 0 秒即时失效与 5 分钟节流 `last_used_at`）。请求携带 `Authorization: Bearer` 时强制走扩展令牌通道且绝不回退至 Cookie；扩展令牌严格限制为最小权限（仅放行 `GET /api/v1/auth/me` 与 `POST /api/v1/bookmarks`，访问其余端点含常用排序与书签批量操作一律返回 `403`）。
  - 服务端仅在这两个扩展路径上、且仅当 `Origin` 为 `chrome-extension://` 或 `moz-extension://` 时返回无凭证 CORS 响应头（绝不设置 `Access-Control-Allow-Credentials`）；Cookie-CSRF 仅对携带 `Authorization: Bearer` 的合法扩展源写请求豁免，普通第三方网页与无 Bearer 跨源写请求继续拦截返回 `403`。
- **写入原子性与导入校验**：常规增删改、同分类排序、「常用」置顶重排与书签批量操作（`move`/`visibility`/`pin`/`unpin`/`delete`）均按操作走单次 D1 `batch` 原子提交。导入先由 `src/worker/transfer/json.ts` / `html.ts`（含 14 项站点设置 Zod 校验，兼容 JSON v1 / v2 / v3）与 `src/worker/transfer/plan.ts` 完成零 I/O 引用/环检测、两层拍平、旧版「常用」无损迁移与**私有固化**（非法返回 400 且零写入），再分批写入（非整文件事务，冲突默认 `skip`）；JSON v3 导出由 `src/worker/services/transfer-export.ts` 流式输出完整 14 项站点设置、真实分类树与书签置顶属性，Netscape HTML 导出仅输出真实分类树与未分类而不重复生成「常用」文件夹。
- **同源签名图标代理**：经 `GET /api/v1/icons/proxy` 代理公网书签图标并校验 HMAC 签名与 SSRF（拦截内网/环回/链路本地/云元数据地址）。公开图标允许边缘缓存与 1 小时 404 负缓存；私有图标需认证且禁止共享缓存；SVG 附加 sandbox CSP。上游代理模板固定内置在服务端（`DEFAULT_FAVICON_PROXY_URL`），不再对前端暴露编辑器。

## 液态玻璃视觉与无障碍基线

- **安全头与首屏防闪烁**：构建插件在 `client` 产物中生成静态资源 `_headers`（含内联脚本精确 SHA-256 CSP 哈希）与 `sw.js`，API 安全头由 Worker 独立输出；根 `index.html` 注入的内联脚本在首屏同步恢复 `nav-local-prefs` 与 `nav-site-appearance`。
- **Modern Web 视觉基线**：统一使用 `color-scheme: light dark`、`light-dark(<color>, <color>)` 与 `color-mix(in oklab, ...)`（禁用 `in oklch` 混合中性色引起的色偏）构建 `[data-glass='clear'|'balanced'|'frosted']` 液态玻璃材质层、高光内描边与环境柔光渐变。
- **对比度与无障碍**：全部主题色预设及 `deriveCustomPaletteTokens()` 派生的任意 Hex 主色均满足 WCAG AA（正文 >= 4.5:1，界面边界 >= 3:1）；完整适配 `prefers-reduced-motion`、`prefers-contrast: more` 与 `@media (forced-colors: active)`，保留 `:focus-visible`、完整键盘路径、Light Dismiss 与浮层关闭焦点恢复。
