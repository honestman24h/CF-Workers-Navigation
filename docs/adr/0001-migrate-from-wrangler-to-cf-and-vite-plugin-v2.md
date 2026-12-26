# 迁移至 Cloudflare `cf` CLI 与 `@cloudflare/vite-plugin` v2

我们将项目从 `wrangler` + `wrangler.jsonc` + 独立前端构建（`vite.web.config.ts`）彻底迁移至 Cloudflare 官方统一 `cf` CLI、`cloudflare.config.ts` 与 `@cloudflare/vite-plugin` v2：**彻底移除 `wrangler` 依赖**，**显式将 `cf` 写入 `devDependencies`（同时兼容本机全局 `cf` 命令）**，并删除静态绑定声明文件与 CI 临时配置生成脚本。

## Considered Options

- **保留 Wrangler Bundler（引入 `wrangler.config.ts` 并保留 `devDependencies.wrangler`）——彻底否决**：
  - **两套构建链割裂且依赖实验性接口**：继续把前端交给 Vite、Worker 交给 Wrangler 各自打包，不仅无法移除 `wrangler` 依赖，还会引入官方明确标注“可能变更”的实验性 `wrangler/experimental-config`（`wrangler.config.ts`）。
  - **本地开发体验差且存在重建竞态**：继续依赖 `concurrently` 并行跑 `vite build --watch` 与 `wrangler dev`，每次修改前端都必须整包重新落盘到 `dist/web/` 并手动刷新页面（丢失表单、弹窗与筛选状态），还不得不保留 `emptyOutDir: false` 之类的规避代码防止重建瞬间静态资源 404。
  - **构建与发布割裂**：`pnpm build` 只产出前端静态文件，Worker 代码要到 `wrangler deploy` 时才临时打包，无法做到“一次构建、校验同一产物、零重编发布”。
  - **选择 `@cloudflare/vite-plugin` v2 的原因**：原生支持现有 Vite 8，零依赖 Wrangler，用同一份 `vite.config.ts` 与 `cloudflare.config.ts` 统一负责前端 SPA、Worker 打包、本地开发与生产构建。

- **仅依赖全局 `cf` 而不写入 `devDependencies`——彻底否决，改为显式写入 `devDependencies`**：
  - **类型与配置解析在隔离包管理器下不可用**：`cloudflare.config.ts` 需要导入 `cf/config`，`cf workers types` 生成的 `.cloudflare/types/index.d.ts` 也会引用 `import("cf/config")`。在 pnpm 严格依赖隔离下，`tsc`、Vite 与 `@cloudflare/vitest-plugin` 都无法从全局安装目录解析 `cf/config`。
  - **CI 与多人协作失去版本锁定**：GitHub Actions 运行器默认未预装全局 `cf`；若在 CI 中动态安装全局最新版，会绕过 `pnpm-lock.yaml`，导致本地与 CI 行为漂移。
  - **写入 `devDependencies` 与全局 `cf` 并不冲突**：`cf` 二进制内置了本地委托机制（`maybeDelegateFromProcess`）。当 `cf` 写入 `devDependencies` 后，开发者在终端直接敲全局 `cf dev` / `cf deploy` / `cf d1 ...` 会自动交由项目内锁定版本执行，兼顾了“直接跑全局 `cf` 命令”的顺手体验与项目级可复现性。

- **继续提交静态 `src/worker/bindings.d.ts` 与 `gen-wrangler-ci.mjs`——否决**：
  - `cf workers types` 生成的 `.cloudflare/types/index.d.ts` 通过 `import("cf/config").InferEnv<...>` 实时从 `cloudflare.config.ts` 推断 `Env` 与 `exports.default`，天然不会与配置漂移；同时 TypeScript 配置文件可直接读取 `D1_DATABASE_ID` / `D1_DATABASE_NAME` 环境变量，无需再生成临时 `wrangler.ci.jsonc`。

## Consequences

- **真正的 Vite HMR 开发体验**：根目录 `vite.config.ts` 与根 `index.html` 由 `cf dev`（固定端口 `8788`）单进程驱动，前端修改走模块级热替换（无需整页刷新、保留当前页面与表单状态），后端 Hono Worker 在同一进程内的本地 `workerd` 中热重载，不再需要 `concurrently` 与 `vite build --watch`。
- **统一的 Build Output（`.cloudflare/output/v1/`）**：`cf build` 一次性产出 Worker bundle（含 source map）、前端静态资源（含首屏防闪烁内联脚本、`sw.js` 与 SHA-256 CSP `_headers`）及解析后的 `worker.config.json`。CI 与手动发布均遵循“先 `cf build`，再 `cf deploy --prebuilt --dry-run` 校验，最后 `cf deploy --prebuilt --no-provision` 发布”，保证验证与上线是字节级完全一致的同一份产物，且无需重复打包或手动同步 `assets.directory`。
- **D1 命令改为显式 UUID 并集中维护常量与校验**：`cf d1 migrations list/apply` 不接受绑定名 `DB`，且要求合法 UUID v4 或 32 位 Hex ID。默认库名、本地占位 UUID（`00000000-0000-4000-8000-000000000000`）与远端 ID 校验统一收敛在 `scripts/d1-config.mjs` 供配置、远端迁移脚本与 CI 脚本复用；远端迁移拒绝缺失、占位（含无连字符形式）与未知标志，仅受控透传 `--dry-run`；CI 与手动发布均使用 `--no-provision` 防止静默创建孤儿数据库。
- **可选密钥与 SQL 导出边界**：`cloudflare.config.ts` 始终声明必选密钥 `ADMIN_PASSWORD: bindings.secret()`（首次发布须通过 `--secrets-file` 注入），仅在 `development` 模式下声明可选 `SESSION_SECRET: bindings.secret()` 以便 `cf dev` 从 `.dev.vars` 加载，而在生产构建中省略以保留未配置时回退 `ADMIN_PASSWORD` 的既有契约。因 `cf v1.4.0` 暂未提供 `cf d1 export`，离线备份仍以站内 JSON v2 / Netscape HTML 为主，底层 SQL 导出走 Cloudflare D1 REST API `/export` 或按需临时调用 Wrangler。
