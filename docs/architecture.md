# 架构与核心设计

## 运行时、路由与目录边界

单包仓库，Worker API 与 React SPA 由 `@cloudflare/vite-plugin` v2 与 `cloudflare.config.ts` 统一构建至 `.cloudflare/output/v1/` 并通过 `cf deploy` 发布；`/api`、`/api/*` 与 `/health` 进入 Worker，其余路径走 SPA 回退。

SPA 仅保留 3 条路由：

- `/`：导航首页（访客公开浏览与搜索；管理员原地增删改、排序与公开/私有切换）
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

Drizzle schema 定义在 `src/worker/schema.ts`，完整结构由 `migrations/0000_init.sql` 至 `migrations/0003_api_tokens.sql` 维护（含 5 张精简表）：

- `categories`：`id`、`parent_id`（外键级联删除）、`name`、`slug`（全局唯一，用于 URL 与备份引用）、`name_key`（同父级唯一，允许跨目录同名）、`system_key`（仅 `'common'` 或 `NULL`，部分唯一索引）、`icon`、`view_mode`（`'comfortable'`/`'compact'`，按分类持久化跨浏览器同步的卡片/图标展示模式）、`visibility`（`public`/`private`）、`sort_order`、`created_at`、`updated_at`。
  - 分类最多两层，由服务层校验与 SQLite 触发器（`categories_depth_insert` / `categories_depth_update`）双重保护；同父级名称唯一由 `categories_root_name_key_idx` / `categories_child_name_key_idx` 约束。
  - 初始化/迁移保留一个带 `system_key = 'common'` 的顶层平铺「常用」分类，其名称、图标、视图模式、排序与可见性均与普通一级分类一致，由服务层与触发器（`categories_system_protect_delete` / `categories_system_protect_update` / `categories_common_no_children_*`）锁定不可删除、不可降级且不可包含子分类，前端采用与「未分类」一致的简洁平铺布局，作为书签「添加到常用」的稳定落点。
  - 删除分类要求目录为空（无子分类且无直属书签），非空分类由服务端条件删除与前置校验拒绝并返回 `409 conflict`。
- `bookmarks`：`id`、`category_id`（可空，删除分类时 `ON DELETE SET NULL` 归入未分类）、`title`、`url`、`url_normalized`、`description`、`icon_url`、`visibility`（`public`/`private`）、`sort_order`、`created_at`、`updated_at`。
  - 通过部分唯一索引保证同分类与未分类区内 `url_normalized` 不重复。
  - 删除即为二次确认后的硬删除，不包含归档、回收站、标签或 FTS5 虚拟表。
- `settings`：键值对存储全部跨设备与公开生效的 13 项配置：
  - 站点名片：`site_title`、`site_subtitle`
  - 站点默认外观与视图：`default_palette`、`custom_palette_color`、`background_image_enabled`、`background_image_url`、`bg_blur`、`bg_overlay_opacity`、`glass_strength`、`uncategorized_view_mode`
  - 默认策略：`default_category_visibility`、`default_bookmark_visibility`、`favicon_proxy_enabled`
- `auth_sessions`：`id`（UUID 主键）、`token_hash`（SHA-256 唯一索引）、`user_agent`、`ip`、`location`、`created_at`、`last_seen_at`、`expires_at`、`persistent`。
- `api_tokens`：`id`（UUID 主键）、`name`（非空设备名称，1–60 字符）、`token_prefix`（脱敏前缀）、`token_hash`（SHA-256 唯一索引）、`created_at`、`last_used_at`（初始 0，按 5 分钟节流更新）。

受 D1 单条 SQL 100 绑定参数限制，批量排序（单次上限 500 ID）与批量导入均按参数预算分块。

### 新增分类 / 设置字段联动清单

修改 `categories` 或 `settings` 持久化字段时，按序核对以下位置避免跨层遗漏：

1. **存储与迁移**：`migrations/000N_*.sql`（附 `test/unit/worker/migration-upgrade.test.ts` 非空旧库升级用例）与 `src/worker/schema.ts`
2. **跨端契约**：`src/shared/api/types.ts`、`src/shared/settings.ts`（含 `toPublicSettings` 投影）与 `test/unit/shared/settings.test.ts`
3. **Worker 校验与服务**：`src/worker/routes/*.ts`、`src/worker/services/*.ts`、`src/worker/settings.ts`（含 `DEFAULTS`/`KEY_MAP`/`REVERSE_MAP`）
4. **备份导入导出**：`src/worker/transfer/{types,json,plan}.ts`、`src/worker/services/transfer-export.ts` 与 `src/worker/services/transfer.ts`（同步重算 `CATEGORY_INSERT_CHUNK_SIZE` 满足 `列数 × 分块 <= 100`）
5. **测试夹具与文档**：`test/worker/_helpers.ts`、`test/worker/{migrations,settings,snapshot,transfer-*}.test.ts` 及 `docs/{architecture,api}.md`

## 存储边界与 Network-First 数据流

状态管理基于 React 原生 `useSyncExternalStore`（无外部原子状态库），严格划清三层存储边界：

| 存储位置       | 键 / 作用域                   | 职责与写入规则                                                                         |
| -------------- | ----------------------------- | -------------------------------------------------------------------------------------- |
| Cloudflare D1  | 业务五表                      | 唯一持久化真相来源：书签、分类、13 项站点设置、登录会话与扩展令牌                      |
| `localStorage` | `nav-local-prefs`（唯一写入） | 仅存本机显示覆盖 `{ theme, density, sidebarOpen }`，支持跨标签页 `storage` 事件同步    |
| `localStorage` | `nav-site-appearance`（只读） | 仅在收到服务端权威 `PublicSettings` 时刷新，供根 `index.html` 内联脚本首屏防闪烁水合   |
| `IndexedDB`    | `public` / `private` 离线快照 | 仅作离线只读回退；访客始终写入 `public`，管理员仅 `persistent === true` 写入 `private` |

单一 Network-First Snapshot Store（`src/web/features/snapshot/store.ts`）驱动整站数据：

1. **有网优先**：页面加载、窗口聚焦/重连及任何写操作（增删改、排序、设置保存、导入导出）后始终直连 `GET /api/v1/snapshot` 获取最新数据，无 60 秒内存 TTL。
2. **安全离线回退**：仅当发生网络异常（断网/超时不可达）时回退读取本机 `IndexedDB` 对应作用域快照并展示轻量化「离线模式」提示。
3. **隐私清理门控**：管理员未勾选「信任此设备」时绝不落盘私有数据；任何主动退出登录、`401` 或 `X-Nav-Authenticated: false` 响应都会立即清空 `private` IndexedDB 快照。
4. **Service Worker**：`sw.js` 仅缓存应用壳（HTML）与带内容哈希的静态资源，绝不拦截或缓存任何 `/api/*` 请求。

## 核心业务与安全设计

- **权限继承与固化**：分类与书签均存储显式 `public`/`private`（数据库默认 `private`，新建遵循站点默认权限）。书签自身或任一祖先分类为 `private` 即视为私有，后代 `public` 不可覆盖祖先 `private`。移动私有祖先下的子分类/书签，或将书签复制添加到「常用」时均自动按有效可见性固化私有权限。纯规则与 DB 逻辑位于 `src/worker/visibility-rules.ts` 与 `src/worker/visibility.ts`。
- **单管理员 Cookie 会话与独立扩展令牌（均支持 0 秒撤销）**：
  - Web 管理端仅接受经服务端签发并落库的 `HttpOnly; Path=/; SameSite=Lax` Cookie（HTTPS 下为 `__Host-nav_session; Secure`），彻底禁止裸密码 Bearer 认证。每次请求直查 D1 验证 `id`、`token_hash` 与 `expires_at`，撤销 0 秒生效，并按 5 分钟节流更新 `last_seen_at`。
  - 浏览器扩展使用在 `/settings` 按设备签发的独立扩展令牌（`api_tokens` 表仅存 SHA-256 哈希与脱敏前缀，明文仅创建时展示一次，同样直查 D1 实现 0 秒即时撤销与 5 分钟节流 `last_used_at`）。请求携带 `Authorization: Bearer` 时强制走扩展令牌通道且绝不回退至 Cookie；扩展令牌严格限制为最小权限（仅放行 `GET /api/v1/auth/me` 与 `POST /api/v1/bookmarks`，访问其余端点一律返回 `403`）。
  - 服务端仅在这两个扩展路径上、且仅当 `Origin` 为 `chrome-extension://` 或 `moz-extension://` 时返回无凭证 CORS 响应头（绝不设置 `Access-Control-Allow-Credentials`）；Cookie-CSRF 仅对携带 `Authorization: Bearer` 的合法扩展源写请求豁免，普通第三方网页与无 Bearer 跨源写请求继续拦截返回 `403`。
- **写入原子性与导入校验**：常规增删改与排序按操作走单次 D1 `batch` 原子提交。导入先由 `src/worker/transfer/json.ts` / `html.ts`（含 13 项站点设置 Zod 校验）与 `src/worker/transfer/plan.ts` 完成零 I/O 引用/环检测、两层拍平与权限固化（非法返回 400 且零写入），再分批写入（非整文件事务，冲突默认 `skip`）；JSON 导出由 `src/worker/services/transfer-export.ts` 流式输出并包含完整 13 项站点设置与分类顺序。
- **同源签名图标代理**：经 `GET /api/v1/icons/proxy` 代理公网书签图标并校验 HMAC 签名与 SSRF（拦截内网/环回/链路本地/云元数据地址）。公开图标允许边缘缓存与 1 小时 404 负缓存；私有图标需认证且禁止共享缓存；SVG 附加 sandbox CSP。上游代理模板固定内置在服务端（`DEFAULT_FAVICON_PROXY_URL`），不再对前端暴露编辑器。

## 液态玻璃视觉与无障碍基线

- **安全头与首屏防闪烁**：构建插件在 `client` 产物中生成静态资源 `_headers`（含内联脚本精确 SHA-256 CSP 哈希）与 `sw.js`，API 安全头由 Worker 独立输出；根 `index.html` 注入的内联脚本在首屏同步恢复 `nav-local-prefs` 与 `nav-site-appearance`。
- **Modern Web 视觉基线**：统一使用 `color-scheme: light dark`、`light-dark(<color>, <color>)` 与 `color-mix(in oklab, ...)`（禁用 `in oklch` 混合中性色引起的色偏）构建 `[data-glass='clear'|'balanced'|'frosted']` 液态玻璃材质层、高光内描边与环境柔光渐变。
- **对比度与无障碍**：全部主题色预设及 `deriveCustomPaletteTokens()` 派生的任意 Hex 主色均满足 WCAG AA（正文 >= 4.5:1，界面边界 >= 3:1）；完整适配 `prefers-reduced-motion`、`prefers-contrast: more` 与 `@media (forced-colors: active)`，保留 `:focus-visible`、完整键盘路径、Light Dismiss 与浮层关闭焦点恢复。
