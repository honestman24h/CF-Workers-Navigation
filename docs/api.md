# API 与契约

## 协议、认证与安全

- **前缀与探针**：业务路由统一在 `/api/v1` 下，未知 API 路径返回 JSON 404；`GET /health` 返回 `{ "ok": true }`。
- **单一管理员 Cookie 认证与独立扩展令牌**：除 `GET /snapshot`、`GET /icons/proxy`（仅公开签名）、`POST /auth/login` 与 `POST /auth/logout` 外，所有端点均需认证。
  - **Web 会话 Cookie**：接受 `HttpOnly; Path=/; SameSite=Lax` 会话 Cookie（HTTPS 下为 `__Host-nav_session; Secure`，本地 HTTP 为 `nav_session`）。**已彻底禁止 `Authorization: Bearer <ADMIN_PASSWORD>` 裸密码与 JWT Bearer 通道。**
  - **独立扩展令牌（最小权限 Bearer）**：管理员可在登录后的 Cookie 会话中通过 `/api/v1/auth/tokens` 按设备签发、原地重命名、重置密钥与撤销独立扩展令牌（`hmn_` 前缀高熵随机值，明文仅创建或重置时返回一次，服务端仅存 SHA-256 哈希与脱敏前缀，重置或撤销后旧密钥 0 秒即时失效）。
    - 当请求携带 `Authorization: Bearer` 头时强制走扩展令牌通道，绝不回退至 Cookie（校验失败返回 `401 unauthorized` 且不清除会话 Cookie）。
    - 扩展令牌严格限制为最小权限，仅放行 `GET /api/v1/auth/me` 与 `POST /api/v1/bookmarks`；访问其他所有端点（含 `/snapshot`、`/settings`、`/auth/sessions`、`/auth/tokens`、分类与书签编辑/删除/同分类排序、常用置顶排序 `/bookmarks/pinned/reorder`、书签批量操作 `/bookmarks/batch`、元数据/图标抓取、导入导出）均返回 `403 forbidden`。
    - 校验通过后按 5 分钟节流异步更新 `last_used_at`。
  - `POST /auth/login` 请求体为 `{ "password": "...", "persistent"?: boolean }`：
    - `persistent: true`（勾选「信任此设备」）：签发 7 天持久化 Cookie（`Max-Age=604800`），D1 TTL 7 天，允许客户端落盘私有离线快照；
    - `persistent: false`（默认）：签发浏览器会话 Cookie（无 `Max-Age`），D1 TTL 24 小时，客户端绝不落盘私有离线快照。
  - 每次携带会话 Cookie 的请求直查 D1 验证 `id`、`token_hash` 与 `expires_at`（无 Worker isolate 内存缓存），单台踢出或批量撤销 **0 秒即时生效**；校验通过后若距上次活跃超过 5 分钟则异步更新 `last_seen_at`。
  - 登录时记录 `User-Agent`、`CF-Connecting-IP`（本地开发回退为 `local`）与 Cloudflare 地理信息（国家/省州/城市）供 `/settings` 审计。登出与踢出当前设备响应附带 `Clear-Site-Data: "cookies"`。
  - `SESSION_SECRET` 用于签名会话与图标 URL（未设时回退 `ADMIN_PASSWORD`，生产应分开配置）；未配置管理员密码时返回 500。
- **CORS、CSRF 与限流**：
  - 仅在 `/api/v1/auth/me` 与 `/api/v1/bookmarks` 路径且请求 `Origin` 为合法浏览器扩展源（`chrome-extension://` 或 `moz-extension://`）时启出无凭证 CORS：`OPTIONS` 预检返回 `204` 并回显 `Access-Control-Allow-Origin`、`Access-Control-Allow-Methods: GET, POST, OPTIONS`、`Access-Control-Allow-Headers: Authorization, Content-Type`、`Access-Control-Max-Age: 86400` 与 `Vary: Origin`（绝不返回 `Access-Control-Allow-Credentials`）；实际请求（含 `400`/`401`/`403`/`409` 错误响应）同样附加 `Access-Control-Allow-Origin` 与 `Vary: Origin`。
  - 所有非安全 HTTP 方法校验 `Origin` / `Sec-Fetch-Site` 同源策略（失败返回 `403 forbidden`）；仅对携带 `Authorization: Bearer` 头的合法浏览器扩展源请求豁免 Cookie-CSRF，任何无 Bearer 或非扩展跨源写请求均返回 `403`。
  - `POST /auth/login` 受 `AUTH_RATE_LIMITER` 保护（每 60 秒最多 10 次失败，超限返回 `429 rate_limited` 与 `Retry-After`）。
- **通用约束**：状态变更需 `Content-Type: application/json`（导入与空请求体除外）；除图标代理外响应头为 `Cache-Control: private, no-store` 并附带 `X-Nav-Authenticated`；仅接受无控制字符的 HTTP/HTTPS URL（≤2048 字符），标题 ≤200 字符，描述 ≤2000 字符。

## 路由总表

以下路径均带 `/api/v1` 前缀：

| 资源 | 路由                                                                                                                       | 权限   | 用途                                                                                                                      |
| ---- | -------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------- |
| 快照 | `GET /snapshot`                                                                                                            | 公开   | 返回当前身份可见的完整分类、书签（含 `pinned`/`pinnedOrder`）与公开设置                                                   |
| 书签 | `POST /bookmarks`、`PUT /bookmarks/:id`、`DELETE /bookmarks/:id`                                                           | 认证   | 新增（支持扩展令牌，默认归入未分类且不置顶）、编辑（支持置顶切换）与硬删除                                                |
| 书签 | `POST /bookmarks/reorder`、`GET /bookmarks/metadata`、`GET /bookmarks/favicon`                                             | Cookie | 同分类排序、网页元数据抓取与图标解析                                                                                      |
| 书签 | `POST /bookmarks/pinned/reorder`、`POST /bookmarks/batch`                                                                  | Cookie | 「常用」置顶顺序独立重排与书签批量管理（移动/可见性/加入常用/移出常用/删除）                                              |
| 分类 | `POST /categories`、`PUT /categories/:id`、`DELETE /categories/:id`                                                        | Cookie | 新增、编辑与删除空分类（最多两层，同父级唯一，保留 `common`/`uncategorized`）                                             |
| 分类 | `POST /categories/reorder`                                                                                                 | Cookie | 同层分类排序                                                                                                              |
| 图标 | `GET /icons/proxy`                                                                                                         | 签名   | 同源签名图标代理（私有图标另需管理员认证）                                                                                |
| 设置 | `GET /settings`、`PUT /settings`                                                                                           | Cookie | 读写全部 14 项站点设置与默认策略                                                                                          |
| 认证 | `POST /auth/login`、`POST /auth/logout`、`GET /auth/me`                                                                    | —      | 登录、登出与连通性/会话检查（`/auth/me` 支持 Cookie 或扩展令牌）                                                          |
| 会话 | `GET /auth/sessions`、`DELETE /auth/sessions/:id`、`DELETE /auth/sessions`                                                 | Cookie | 查看设备审计清单、单台踢出与一键撤销其他设备                                                                              |
| 令牌 | `GET /auth/tokens`、`POST /auth/tokens`、`PUT /auth/tokens/:id`、`POST /auth/tokens/:id/rotate`、`DELETE /auth/tokens/:id` | Cookie | 扩展令牌查询、签发（一次性明文）、重命名、原地重置密钥（旧密钥 0 秒失效并清空 `lastUsedAt`）与 0 秒撤销（不存在返回 404） |
| 传输 | `GET /transfer/export/prepare`、`GET /transfer/export`、`POST /transfer/import`                                            | Cookie | 导出预检、流式导出与自动识别格式导入                                                                                      |

## 整站快照与设置契约

### `GET /api/v1/snapshot`

```json
{
  "authed": true,
  "persistent": true,
  "settings": {
    "siteTitle": "书签柜",
    "siteSubtitle": "精选个人与公开分享网站导航",
    "defaultPalette": "indigo",
    "customPaletteColor": "#0369a1",
    "backgroundImageUrl": "",
    "backgroundImageEnabled": false,
    "bgBlur": 12,
    "bgOverlayOpacity": 0.72,
    "glassStrength": "balanced",
    "commonViewMode": "comfortable",
    "uncategorizedViewMode": "comfortable"
  },
  "categories": [],
  "bookmarks": [],
  "visibilityDefaults": {
    "defaultCategoryVisibility": "private",
    "defaultBookmarkVisibility": "private"
  }
}
```

- `categories` 仅包含真实分类（不再含 `systemKey` 或假的系统「常用」分类）；每条 `Bookmark` 包含 `pinned: boolean` 与 `pinnedOrder: number | null`；
- 访客态仅返回**有效可见性**为 `public` 的分类与书签，且不包含 `visibilityDefaults`；访客端「常用」列表直接由快照中 `pinned === true` 的公开书签按 `pinnedOrder ASC, id ASC` 纯派生，零私有泄露；
- 管理员态返回全部数据与 `persistent` 标记，供前端执行离线落盘门控。

### `GET / PUT /api/v1/settings`

完整 `Settings` 对象包含上述 11 项公开字段与 3 项管理策略字段（共 14 项）：

- `defaultCategoryVisibility` / `defaultBookmarkVisibility`：`'public' | 'private'`
- `faviconProxyEnabled`：`boolean`（服务端内置代理模板，不再通过 API 暴露或接受编辑）

约束：`siteTitle` 1–60 字符，`siteSubtitle` 0–140 字符，`defaultPalette` 为 `'indigo' | 'emerald' | 'amber' | 'rose' | 'custom'`，`customPaletteColor` 为有效 Hex（归一化为 6 位小写），`backgroundImageUrl` 为空串或合法 HTTP(S) URL，`bgBlur` 为 0–32 整数，`bgOverlayOpacity` 为 0.25–0.95，`glassStrength` 为 `'clear' | 'balanced' | 'frosted'`，`commonViewMode` 与 `uncategorizedViewMode` 为 `'comfortable' | 'compact'`（卡片视图 / 图标视图）。

## 关键资源约束

- **分类与书签**：分类最多 2 层，支持跨父级同名（同父级名称唯一返回 `409 conflict`，`slug` 自动保证全局唯一并保留 `common` 与 `uncategorized` 路由标识），并支持按分类持久化 `viewMode`（`'comfortable' | 'compact'`）作为跨设备同步的**区域视图模式**；非空分类（含任意子分类或直属书签）禁止删除（`409 conflict`）。同分类或未分类区内 `url_normalized` 冲突返回 `409 conflict`，不同分类允许各自保留相同网址的独立书签。`POST /bookmarks` 与 `PUT /bookmarks/:id` 支持可选 `pinned?: boolean` 按实体精确置顶（置顶时追加至 `MAX(pinned_order) + 1`，取消置顶清空 `pinnedOrder`）。
- **排序接口**：`POST /bookmarks/reorder` 与 `POST /categories/reorder` 单次最多 500 个同父/同分类唯一 ID；`POST /bookmarks/pinned/reorder`（仅 Cookie）接收 `{ "ids": number[] }`（1–500 个唯一正整数 ID），校验全部存在（否则 `404`）且均已置顶（否则 `400`），通过单次 `db.batch` 原子更新 `pinned_order` 并附带 `pinned = 1` 并发守卫。
- **书签批量操作（`POST /bookmarks/batch`，仅 Cookie，扩展令牌返回 `403`）**：请求体 `ids` 为 1–500 个正整数（自动去重保序），全部写入按 100 参数预算分块在单次 `db.batch` 原子提交，并发缺失 ID 静默跳过并计入 `skippedMissing`：
  - `move`：`{ "action": "move", "ids": [...], "categoryId": number | null }` → 校验非空目标分类存在（否则 `404`），幂等跳过已在目标位置的项，跳过与目标位置或批内先移入项 `url_normalized` 冲突的项（`skippedConflicts`），对需移动项逐条执行**私有固化**并分配末尾连续 `sortOrder`，返回 `{ affected, skippedConflicts, skippedMissing }`；
  - `visibility`：`{ "action": "visibility", "ids": [...], "visibility": "public" | "private" }` → 原子更新命中书签的**显式可见性**；目标为 `'public'` 时统计所属分类为有效私有的继承私有条目数，返回 `{ affected, inheritedPrivateCount, skippedMissing }`；
  - `pin`：`{ "action": "pin", "ids": [...] }` → 幂等跳过已置顶项（`skippedAlreadyPinned`），对其余项按输入顺序分配 `MAX(pinned_order) + 1` 起的连续 `pinned_order` 并置顶，返回 `{ affected, skippedAlreadyPinned, skippedMissing }`；
  - `unpin`：`{ "action": "unpin", "ids": [...] }` → 幂等跳过未置顶项（`skippedNotPinned`），对其余项清空 `pinned = 0, pinned_order = NULL`（保留原书签本体），返回 `{ affected, skippedNotPinned, skippedMissing }`；
  - `delete`：`{ "action": "delete", "ids": [...] }` → 硬删除命中书签，返回 `{ affected, skippedMissing }`。
- **网页元数据抓取**：单次最多 8 秒、5 跳重定向、512 KiB 实际读取（声明 >5 MiB 拒收），每跳拦截私网/环回/链路本地/云元数据地址；失败降级返回 `partial: true`。
- **图标代理**：公开图标享边缘缓存（7 天 + SWR），上游失败负缓存 1 小时；私有图标需认证且 `Cache-Control: private`；SVG 响应附加 sandbox CSP。

## 导入导出契约

| 格式                   | 保留字段                                                                                                      | 适用场景     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------- | ------------ |
| JSON v3                | 14 项站点设置（含 `commonViewMode`）、真实分类层级/权限/`sortOrder`/`viewMode`、书签含 `pinned`/`pinnedOrder` | 完整备份迁移 |
| Netscape Bookmark HTML | 真实分类层级与未分类、顺序、标题、URL 及可用图标/添加时间/描述（不再重复输出「常用」文件夹）                  | 浏览器互通   |

- **导出**：`GET /transfer/export?format=json|html`（不支持 `auto`），响应头返回 `Content-Security-Policy: sandbox` 与 `Content-Disposition: attachment; filename="nav-export-YYYYMMDD.<ext>"`。JSON 导出升级为 v3（不再包含假的系统「常用」分类或 `systemKey`），HTML 导出仅按真实分类树与未分类流式输出。
- **导入**：`POST /transfer/import?format=auto|json|html&strategy=skip|update|create`
  - `format` 默认 `auto`，自动识别 JSON 或 Netscape HTML；`strategy` 默认 `skip`；
  - 实际读取上限 10 MiB（超限返回 `413 too_large`）；
  - 写入前完成全量校验：JSON 结构与版本（兼容 v1 / v2 / v3，拒绝旧嵌套树）、14 项 `settings` 字段校验（自动忽略未知旧字段如 `faviconProxyUrl`）、分类引用完整性与环检测；任一校验失败返回 `400 validation_error` 且**零写入**；
  - 超深层（3+ 层）浏览器书签夹自动平滑提升至两层并执行**私有固化**（`categoriesFlattened` 计数）；HTML 及未声明权限的旧备份默认导入为私有；
  - 分类导入按「父级 + 规范化名称」匹配复用，支持跨父级同名分类无损导入导出；
  - **旧版 JSON v1 / v2 兼容迁移**：自动识别旧备份中的 `systemKey: 'common'` 或顶层 `slug: 'common'` 分类（不再创建假分类，残留子分类拍平提升并固化权限，若设置未显式给出 `commonViewMode` 则回填旧常用分类的 `viewMode`）；旧常用下的书签优先匹配备份内或既有库中最早的同 `url_normalized` 书签并置顶保序，仅存在于旧常用的书签按**私有固化**归入未分类并置顶；导入 HTML 文件时若包含名为「常用」的普通浏览器文件夹，按普通一级分类导入；
  - 同分类或未分类区内重复 `url_normalized` 默认自动跳过；成功返回 `{ categoriesFlattened, bookmarksCreated, bookmarksSkipped, bookmarksUpdated, settingsUpdated, errors }`；
  - 写入按批次执行（非整文件事务），中断后可用默认 `skip` 策略重试补齐。

## 错误响应

统一返回 `{ "error": { "code": "...", "message": "..." } }`：

| HTTP | `error.code`       | 含义                                 |
| ---- | ------------------ | ------------------------------------ |
| 400  | `validation_error` | 参数、设置、签名、引用或导入数据非法 |
| 401  | `unauthorized`     | 未登录或会话已失效/被撤销            |
| 403  | `forbidden`        | CSRF 校验失败或无权限                |
| 404  | `not_found`        | 资源不存在或不可见                   |
| 409  | `conflict`         | URL 或分类唯一约束冲突               |
| 413  | `too_large`        | 导入正文超过 10 MiB                  |
| 415  | `validation_error` | 缺少 JSON `Content-Type`             |
| 429  | `rate_limited`     | 触发登录限流（看 `Retry-After`）     |
| 500  | `internal_error`   | 服务端异常或管理员密码未配置         |
