# `dsh-web-app` UI 插件扩展机制调研（面向 Dreamora 记忆中心）

本文记录对官方 DSH `0.4.0-rc.1` Web 客户端扩展机制的源码级核查结果，为后续最小「记忆中心」UI 实现提供可直接落地的技术路线。所有结论均核对自本机全局安装 `@deepseek-ai/dsh@0.4.0-rc.1` 及从 npmmirror 拉取的同名版本官方 npm 包 `src/` 源码（官方包 `files` 含 `src/`），非猜测或凭经验推断。

参考包版本全部为 `0.4.0-rc.1`：`dsh-web-app`、`dsh-client-modules`、`dsh-client-ui-slots`、`dsh-client-ui-sidebar`、`dsh-client-ui-layout`、`dsh-client-ui-settings`、`dsh-client-ui-primitives`、`dsh-client-ui-react`、`dsh-client-connection`、`dsh-host-webserver`、`dsh-client-ui-schedule`、`dsh-deepseek-chat-import`。

## 1. 核心结论（给后续实现者的速览）

1. **无需新建独立 UI 包**：Dreamora 现有的 `@dreamora/dsh-plugin` 就可以同时是双端插件。`package.json` 增加 `dsh.client` 声明和 `./client` export（指向打包好的 `dist/client.js`）后，只要它已经是 profile 里的一条 Loader 条目（`cordis.patch.yml` 已经插入 `id: dreamora`），`ClientModuleRegistry` 会自动发现并托管它的浏览器 bundle。**一个包、一条 profile 行、一份 `dist/` 产物**同时承载 Node 宿主侧（工具/服务/HTTP 路由）和 Web 客户端侧（React 面板）。
2. **挂载位置首选左侧栏整页面板**：注册 `sidebar.panellist`（左侧栏导航图标 + 文字）与 `main`（根作用域 keyed slot，key 为自定义 `MainPanelId`），点击侧栏项由官方侧栏壳子自动调 `layout.selectPanel(id)` 切换 `main` 面板，无需自己接管主布局。备选/补充位置：`settings.section`（设置弹窗内的列表槽）。
3. **宿主 ↔ 浏览器通信首选 `ctx.connection.fetch.register`（HTTP Fetch 路由），而不是 Typert RPC 代码生成**：
   - Connection 源码（`dsh-client-connection/src/rpc-host.ts`）**内置 owner-only 强制检查**（`peer.principal.kind !== 'owner'` 直接返回 403），并复用 `/api` 物理通道自带的 Host/Origin 检查与凭据认证。
   - 同一份 Fetch handler 同时被 **Web 的 `/api` HTTP 桥**和 **Electron/壳载体（`connection.rpc.open` 共享分发表）**调用；客户端配合 `globalThis.__DSH_TRANSPORT__?.fetch ?? fetch` 即可跨端工作。
   - 相比 Typert 方案，省去 `zod` schema 生成器（官方单个包的 `typert.host.js` 生成产物可达数百 KB 且强依赖 `zod`），也避开 `typert-loader` 与 `./typert`/`./remote` 子路径配置。直接复用我们已写好的 `DreamoraDataAdmin` 与 `ScopeResolver`/`readAuthorizedSource` 进程内函数即可。

## 2. `package.json` 声明契约与易踩坑点

官方声明见 `dsh-client-modules` 的 `DshClientManifest`（`src/protocol.ts`）与 `src/index.ts`。

- `exports` 必须包含 `./client`：`clientExportOf`（`dsh-client-modules/src/index.ts` 约 202–212 行）接受两种形式：字符串 `"./dist/client.js"` 或对象 `{ "types": "./dist/client.d.ts", "default": "./dist/client.js" }`（`default` 必须是字符串）。包根 `"."` 继续指向 Node 宿主入口 `dist/index.js`，浏览器**不会**加载 `"."`。
- `files` 已含 `"dist"` 与 `"cordis.patch.yml"`，因此打进 `dist/client.js` 后会自动进入 `pnpm pack` tarball，无需改 `files`。
- `dsh.client` 字段（注意各字段的命名空间不同，极易混淆）：
  - `platform`: `"web"`（必填，非 `web` 的 Loader 条目不会被 Web 组合根收编）。
  - `inject`: 字符串数组，填**浏览器侧要等待的其他客户端包的 npm 包名**（不是 Cordis 服务名！），例如 `"@deepseek-ai/dsh-client-ui-sidebar"`、`"@deepseek-ai/dsh-client-ui-layout"`、`"@deepseek-ai/dsh-client-locale"`。**不要**把 `'slots'`、`'locale'` 这种 Cordis 服务名填进 `package.json` 的 `dsh.client.inject`。
  - `immediately`: 不要设置。我们的插件是普通按需动态行，让 `ui-react`、`ui-slots`、`ui-primitives` 这些 `immediately: true` 的基座行先加载即可。
  - `external`: **仅用于声明需要先到的“动态图节点包 id”**（`client-modules/src/client/system.ts` 的 `preloadDynamicRows` 会拿数组每一项去 `graphRows.get(id)` 查图节点，找不到会直接抛错）。**绝对不要把 `'react'` 或 `'react/jsx-runtime'` 放进 `dsh.client.external`**——`react` 不是图节点包 id，而是 `ui-react` 在模块表里 `provide` 的模块 id，放这里会导致加载时报缺行。`external` 字段直接省略即可。

### 浏览器端入口 `src/client/index.ts` 的导出

浏览器加载器会执行 `window.__ModuleLoader__.load(...)` 注册的 bundle 并取得导出的 `inject`（Cordis 服务名数组）与 `apply(ctx)`：

```ts
// Cordis 服务名（与 package.json 的 dsh.client.inject 包名是两回事）：
// - 'slots' 来自 @deepseek-ai/dsh-client-ui-slots
// - 'locale' 来自 @deepseek-ai/dsh-client-locale
export const inject = ['slots', 'locale']
export function apply(ctx: Context) { /* 在 ctx 内注册槽位/路由拉取逻辑 */ }
```

## 3. 客户端 bundle 产物格式与 `tsdown` 构建方案

### 3.1 官方产物外壳（已从 `dsh-client-ui-schedule/lib/client.js`、`dsh-client-ui-slots/lib/client.js` 实测核对）

`dist/client.js` 不是普通 ESM，而是一个自执行的懒加载 CJS 工厂注册调用：

```js
window.__ModuleLoader__.load({
  id: "@dreamora/dsh-plugin", // 必须与 package.json 的 name 完全一致
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    // ……打包后的 CJS 代码（require("react") 等 external 在这里同步取）……
    return module.exports;
  }
});
```

模块表解析规则（`client-modules/src/client/system.ts` 的 `resolveModuleId`）：

- `require(specifier)` 先查 `factories`/`provided`/`loadCache`/`staticIds` 里有没有精确等于 `specifier` 的键；没有再试去掉尾部 `/client` 的裸包名。
- 因此 `require("react")`、`require("react/jsx-runtime")` 命中 `ui-react` 注册的 `provided` 模块（`ui-react` 的 README 明确它向模块表提供 React、React DOM 与 TanStack Virtual，且它是 `immediately` 行，先于所有非 immediate 行执行）。**必须 external，绝不能把第二份 React 打进我们的 bundle**（否则 hooks 会报错）。
- 同理 `@deepseek-ai/dsh-client-ui-primitives/client`（`/client` 后缀会被 `resolveModuleId` 归一化去掉，命中 `factories` 中注册的包名键）可作为 external，但最小版 UI 用内联样式 + DSH 主题 CSS 变量即可，零额外运行时 external 依赖最稳。

### 3.2 在现有仓库中如何配 `tsdown`（避开现有 host 门禁）

当前 `packages/dsh-plugin/tsdown.config.mjs` 配置了 `deps.onlyImport: [/^@deepseek-ai\//]` 和 `deps.neverBundle: [/^@deepseek-ai\//]`（这是**为 Node 宿主产物**设定的硬门禁，禁止引入 React 等第三方包）。客户端产物**不能**复用这份配置，否则 React external 或内联代码会违反门禁。

推荐做法：

1. 新建独立 `packages/dsh-plugin/tsdown.client.config.mjs`（或 `tsdown` 多配置数组）：`entry: { client: 'src/client/index.ts' }`、`platform: 'browser'`、`format: ['cjs']`、`target: 'es2022'`、`fixedExtension: false`、`clean: false`、`dts: false`、`sourcemap: false`（避免 sourcemap 路径问题；宿主加载器对无 map 情况有 fallback）、`external: ['react', 'react/jsx-runtime']`，并加一个小的 Rolldown/tsdown 插件在 `renderChunk(code)` 里把 CJS chunk 包进上面的 `window.__ModuleLoader__.load({ id: '@dreamora/dsh-plugin', factory: (require) => { var module = {exports:{}}; var exports = module.exports; ... return module.exports; } })` 模板（若 tsdown CJS 产物本身使用 `exports.xxx`，末尾 `return module.exports` 前需确保 `module.exports` 与 `exports` 指向一致或合并导出）。
2. `package.json` 的 `build` 改为：`tsc -p tsconfig.json --emitDeclarationOnly && tsdown && tsdown --config tsdown.client.config.mjs`（两份配置都 `clean: false`，互不删除产物）。
3. 类型检查隔离：`src/client/*` 需要 DOM + JSX 类型，而宿主 `tsconfig.json` 是 Node 环境。应新增 `tsconfig.client.json`（`"lib": ["ES2023", "DOM"], "jsx": "react-jsx"`，仅 include `src/client/**/*`）并把 `src/client` 从主 `tsconfig.json` / `tsconfig.tests.json` 的 include 中排除，主 `typecheck` 脚本追加 `tsc --noEmit -p tsconfig.client.json`。
4. 样式：首版用 React `style={{...}}` 内联样式引用 DSH 主题变量（实测官方 `ui-schedule` 使用的变量包括 `--dsw-alias-bg-base`、`--dsw-alias-bg-layer-1`、`--dsw-alias-label-primary`、`--dsw-alias-label-secondary`、`--dsw-alias-label-tertiary`、`--dsw-alias-border-l1`、`--dsw-alias-border-l2`、`--dsw-alias-interactive-bg-hover`、`--dsw-radius-md`、`--dsw-alias-state-business-primary`），自动适配深浅色主题，完全不需要 CSS loader。若需少量全局样式，在 `apply(ctx)` 中创建 `<style>` 标签并用 `ctx.effect` 清理。

## 4. 已核实的槽位（SlotMap）与注册方式

以下槽位名与 kind/scope 均直接取自各包 `src/client/**/slots.ts` 或 `index.ts` 的 `declare module ... interface SlotMap` 声明：

| 槽位名 | kind | scope | 来源包 | 用途与契约 |
| --- | --- | --- | --- | --- |
| `sidebar.panellist` | 列表项（带 `id`） | root | `@deepseek-ai/dsh-client-ui-sidebar` | 左侧栏面板项。`register({ name: 'sidebar.panellist', id, order, label }, IconComp)`；组件收到 `{ size, active }`。点击该项由侧栏壳子自动调 `layout.selectPanel(id)`，寻址同 id 的 `main` 面板 |
| `main` | `keyed` | `root` | `@deepseek-ai/dsh-client-ui-layout` | 主内容区面板。`register({ name: 'main', key: panelId, label }, PageComp)`，`panelId` 类型为 `MainPanelId`（branded string，`'dreamora' as MainPanelId` 即可，参考官方 `ui-schedule` 用 `'schedules' as MainPanelId`） |
| `settings.section` | `list` | `root` | `@deepseek-ai/dsh-client-ui-settings` | 设置弹窗中的可选内容分区（可在设置内放「记忆与数据」分区） |
| `shell.overlay` | `list` | `root` | `@deepseek-ai/dsh-client-ui-layout` | 全局浮层/对话框/Toast 挂载点 |

注意：

- `settings.launcher`、`settings.trigger`、`settings.header`、`settings.close`、`shell.bottom`、`shell.leading` 均为 `kind: 'single'` 且已被壳子占用，**不要注册覆盖**。
- 布局服务由 `ui-layout` 以 Cordis 服务名 `'layout'` 提供（`ui-layout/src/client/index.ts` 的 `ctx.reflect.provide('layout', layout)`，含 `selectPanel(panelId)` 方法）。若插件代码里需要程序化跳转到记忆中心，用 `ctx.inject(['layout'], ...)` 或 `ctx.get('layout')`，不要硬写进顶层 `inject` 以免在精简 profile 里卡住。
- 推荐用 `ctx.slots.inject('main', () => ctx.slots.register({...}, Component))` 与 `ctx.slots.inject('sidebar.panellist', ...)` 注册（`slots.inject` 在槽位声明方可用时才执行，并随调用方 fiber 卸载自动注销），与 `ui-schedule` 官方写法一致。
- 官方参考实现：
  - `@deepseek-ai/dsh-client-ui-schedule/src/client/index.ts`：`sidebar.panellist` + `main` 整页面板、locale 文案注册、`ctx.remote` 调用范式（其 `package.json` 的 `dsh.client.inject` 为包名，`src/client/index.ts` 的 `export const inject` 为服务名）。
  - `@deepseek-ai/dsh-deepseek-chat-import/src/client/mount.ts`：在设置/会话界面挂载 UI 与非 Typert Fetch 请求范式。

## 5. 宿主 HTTP 路由（`ctx.connection.fetch.register`）完整契约

### 5.1 类型与注册规则（`dsh-client-connection/src/rpc.ts:143` 与 `rpc-host.ts`）

`ConnectionFetchRoute` 字段：

- `path: string`：**必须是以 `/api/` 开头的完整路径**（`endpointFromPath('/api', route.path)` 要求以 `/api/` 前缀开始，且后续每个 `/` 分段非空、不是 `.`/`..`、符合 `ENDPOINT_SEGMENT_PATTERN`）。例如 `/api/dreamora/memories`。
- `methods`: 非空且不重复的方法数组，如 `['POST']` 或 `['GET']`。
- `requestBody`: `'buffered' | 'streaming'`。`buffered` 遵循 Connection 配置的 JSON 请求体上限；GET/HEAD 在两种模式下都不携带请求体。传 JSON 小请求用 `'buffered'` 即可。
- `fetch(request: Request): Promise<Response>`：标准 Fetch `Request`/`Response`。处理函数内通过 `await request.json()` 或 `request.headers.get(...)` 读参数，`Response.json(data, { status })` 返回。

### 5.2 安全边界（已逐行核对 `rpc-host.ts` 分发表）

1. **owner-only**：精确路由绕过了通用 Gateway ACL，因此 Connection 自己在分发表里写死：`if (peer.principal.kind !== 'owner') return new Response('forbidden', { status: 403 })`。非 owner 的 Peer（如共享会话查看端）根本进不了我们的 `fetch`。
2. **物理载体信任与认证**：`path` 挂在共享 Fetch 分发表（`handleFetch`）上。Web 载体下它经 `/api` 入口走 `dsh-client-connection` 的 Host/Origin 校验与 `webserver/authorize` 凭据验证（Cookie/会话）；Electron/壳载体下由 shell 的 `connection.rpc.open` 直接分派同一 handler。
3. **插件激活顺序与热插拔**：`connection` 服务可能比我们的插件后挂载，因此不要硬 `inject: ['connection']`（否则缺 Connection 的精简宿主会卡住插件激活，重蹈早期 `workspaceRegistry` 覆辙）。使用：

   ```ts
   ctx.inject(['connection'], (cctx) => {
     // register 内部会调用 owner.effect 注册清理器，随该子 fiber 卸载自动注销路由
     cctx.connection.fetch.register({ path: '/api/dreamora/list', methods: ['POST'], requestBody: 'buffered', fetch: handleList })
     // 其余几条路由同理……
   })
   ```

### 5.3 浏览器端 `fetch` 兼容写法（照抄官方 `dsh-deepseek-chat-import/src/client/upload.ts`）

Electron 桌面壳不是从 HTTP origin 加载页面（`file://`），官方壳通过 `globalThis.__DSH_TRANSPORT__.fetch` 提供桥接 fetch：

```ts
function callHost(path: string, body: unknown): Promise<Response> {
  const carrier = (globalThis as { __DSH_TRANSPORT__?: { fetch?: typeof fetch } }).__DSH_TRANSPORT__?.fetch
    ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init))
  return carrier(new URL(path, document.baseURI), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}
```

### 5.4 scope 与来源授权在 HTTP 层的落实（重要安全设计）

- HTTP handler 里拿到的 `origin` 必须**由宿主侧核实**，绝不能信任请求体里前端传的 `origin`。推荐：请求体传 `sessionId`（浏览器从 `ctx.sessions` 当前会话列表取真实主会话 id）+ `selector`（`{ kind: 'workspace' } | { kind: 'global' } | { kind: 'project', repoDir }`），宿主侧先通过 `ctx.sessions` 或 `sessionQuery` 确认该 `sessionId` 存在且 `session.header.origin === undefined`（若 `ctx.sessions` 未直接给 header，可经 `resolver.resolveScope(sessionId, undefined, selector)` 并结合宿主会话查询核对非子代理），然后**统一把 `origin` 固定为 `undefined`** 调用 `DreamoraDataAdmin` / `ScopeResolver` / `readAuthorizedSource`。
- 这样 `workspace` 仍受「会话当前归属工作区」约束、`project` 仍受「必须在工作区主目录内 + 已建立绑定（读操作不新建绑定）」约束；来源回读直接复用现有 `readAuthorizedSource`（保留删除墓碑、工作区删除、跨会话迁移等全部撤权语义），**绝不另写一条绕过撤权检查直接读 `sessionQuery.readEvent` 的后门**。
- 导入恢复严格复用已有的 `DreamoraDataAdmin.previewImport` → `confirmImport` 两步令牌流（10 分钟单次 token），UI 只负责展示预览冲突拆分和确认按钮，不在前端另写合并逻辑。

## 6. Typert RPC 备选方案为何暂不作为首选（调研记录）

官方 `dsh-api-remotes` README 明确：浏览器端 `ctx.remote` 的能力集合**不是运行时自动发现宿主服务**，而是由构建时显式生成的 `./remote` 模块通过 `ctx.remote.$mount(...)` 挂载；Host 侧对应 `./typert` 导出（官方包 `typert.host.js` 含大量 `zod` schema 描述，例如 `dsh-schedule/lib/typert.host.js` 约 389 KB），并配套 `dsh-web-app/cordis.patch.yml` 中的 `typert-loader` 行和 `remoteAccess` 权限声明（`ctx.remoteAccess.whenAccess(...)`）。

对于 alpha.1 本地单人、操作粒度简单的记忆中心管理界面，`ctx.connection.fetch.register` 已经提供 owner-only 鉴权、跨 Web/Electron 载体和类型清晰的 `Request`/`Response`，复杂度低一个数量级。若未来需要流式订阅记忆变更推送或公开给第三方远程客户端，再评估 Typert 也不迟（届时可用 `ctx.on('dreamora/memory-changed')` 广播失效通知，或在 UI 操作后/定时轻量刷新列表代替长连接）。

## 7. 对照 alpha.1 验收表的最小 UI 边界与待真机验证项

对照 `docs/zh-CN/development.md` alpha.1 验收表 UI 行（“跳过模型设置可进入记忆中心；本地检索编辑与来源展示”）：

- 最小交付面：侧栏 `sidebar.panellist` 项 + `main` 面板（标题“记忆中心 / Dreamora Memory”）；范围切换（当前 workspace / global / project+repoDir）；列表与关键词搜索（调 Core `list`/`search`/`searchWords`）；查看详情与来源原文（复用 `readAuthorizedSource`）；编辑正文/标签（带 `revision` 乐观锁，`REVISION_CONFLICT` 提示刷新）与删除确认（墓碑）；数据管理入口（JSON 导出、导入预览+确认、备份）。**仍然不把这些做成模型工具**。
- **原浏览器实测待确认项（已于 2026-12-29 在完整 `dsh-web-app` + 无头 Edge 端到端中全部实测闭环，见下方第 7–8 条）**：
  1. 未配置模型 provider 时 onboarding 确实会弹模态遮挡侧栏：第一步「预览版说明」用 `OnboardingModal` 设 `#root.inert=true`；第二步「开始使用」（`settings.models.sign-in` 槽的 `SignInDialog`）直接用 `Modal` 原语而**不设 `#root.inert`**，却仍渲染 `role="dialog" aria-modal="true"` 遮罩挡住真人鼠标。官方跳过链路已实测有效：点第一步「继续」+ 点第二步标题栏关闭按钮（`aria-label="关闭"`），不填 API Key、不发登录请求、不写模型配置，弹窗卸载后真人鼠标点侧栏「记忆中心」正常进入 `main`。无需额外挂 `settings.section`。
  2. sourcemap 已实测：直接请求 `.js.map` URL 返回 **HTTP 200**（官方 `client-modules` 返回合法 sectioned/identity sourcemap JSON），bundle 正常加载执行 0 异常。
  3. 本机桌面版与全局 CLI 现均为 `0.4.0-rc.2`（早期误把 `desktop` profile 里 `@deepseek-ai/dsh-subagent-codex` 依赖版本 `0.3.0-rc.4` 当成宿主戳记）：本次真机浏览器验收严格在**临时隔离 `DSH_HOME`** 下进行，未改用户真实 `web`/`desktop` profile（后又在全局 `0.4.0-rc.2` 安装锚点上复测，19 项功能检查全过）。

## 实测落地补记（2026-12-29，代码已实现并通过组合根 `web` 冒烟）

调研方案中的最小「记忆中心」已落地为代码（`src/http-api.ts` + `src/client/` + `tsdown.client.config.mjs`），以下结论来自真实编译、单元/VM 测试和隔离 DSH `0.4.0-rc.1` 组合根第 5 场景 `web` 实测（20 项检查全过），并对早期调研中的个别预期作了修正：

1. **tsdown 0.23.13 客户端打包三坑（均已实测规避）**：
   - 顶层 `external` 已弃用，且与 `deps.neverBundle` 同时配置会直接抛 `TypeError: 'external' is deprecated. Cannot be used with deps.neverBundle.`——客户端只配 `deps: { neverBundle: [/^react($|\/)/] }`。
   - 在 `"type": "module"` 包里写 `format: ['cjs']` + `fixedExtension: false` 仍会输出 `dist/client.cjs`（官方 `clientExportOf` 要求扩展名为 `.js` 的 `./client` 时需注意）。有效组合是 `platform: 'neutral'` + `inputOptions: { platform: 'browser' }` + `outExtensions: () => ({ js: '.js' })`，输出 `dist/client.js`。
   - 自定义 Rollup 插件的 `renderChunk(code, chunk)` 在 `chunk.isEntry && chunk.name === 'client'` 时返回 `window.__ModuleLoader__.load({ id: "@dreamora/dsh-plugin", factory: (require) => { var module = { exports: {} }; var exports = module.exports; ... return module.exports; } })` 包裹代码，即可被官方 `ClientModuleRegistry` 收编并执行（实测外部 `require` 仅 `react` 与 `react/jsx-runtime`）。
2. **`main` 槽注册参数**：`ctx.slots.register({ name: 'main', key: 'dreamora', inject: () => ({}) }, Component)` —— `main` 的 `register` 参数**不收 `label`**，但必须给 `inject` 键。侧栏 `sidebar.panellist` 注册为 `{ name: 'sidebar.panellist', id: 'dreamora', order: 15, label: '记忆中心' }`（label 收字符串）配内联 SVG 图标组件。
3. **客户端类型包归属**：`Context.slots`（`SlotRegistry`，含 `slots.inject(key, () => effect)` 返回 dispose 函数）类型声明在 `@deepseek-ai/dsh-client-ui-renderer/client`（不在 `ui-slots` 包里），因此 devDependencies 需包含 `dsh-client-ui-renderer`；`main`/`MainPanelId` 在 `dsh-client-ui-layout/client`，`sidebar.panellist` 在 `dsh-client-ui-sidebar/client`。用 `tsconfig.client.json`（`jsx: react-jsx`、`moduleResolution: Bundler`、`noEmit: true`）单独类型检查客户端，宿主 `tsconfig.json` 排除 `src/client`。
4. **Node `vm` 沙箱测客户端产物**：`vm.runInNewContext(code, sandbox)` 的 `sandbox` 必须显式传 `{ window, URL, Response, Blob, setTimeout, clearTimeout }`——浏览器原生有 `URL`，Node VM 新 context 默认没有，漏传会让 `new URL(...)` 抛错并被客户端 `createApiClient` 捕获为 `HTTP_ERROR`。组件树本身可直接用 `react-dom/server` 的 `renderToStaticMarkup` 做零 DOM SSR 断言（含 XSS 转义验证）。
5. **Core `searchInput` 上限约束 HTTP `list`**：Core 的 `limit` 上限是 **100**（默认 20）、`query` 上限 1000 字符。HTTP `list` 曾设默认 200 导致 Core 抛 `INVALID_INPUT`，已对齐为 `limit` 1..100 默认 50、`query` ≤1000，并把 `store.search` 抛出的 Core `MemoryError` 映射为真实错误码返回。
6. **官方 `HostConnectionService` 与 `ClientModuleRegistry` 无 WebServer 也能直接测（已真机组合根实测）**：
   - 后挂载连接服务：插件先 ACTIVE 后执行 `ctx.plugin(connMod, {})`（注意 `connMod.Config({})` 会预包装 volatile config 导致二次 schema 校验报 `cannot contain functions`，**必须传原始 `{}`**），`ctx.get('connection')` 拿到真实 `HostConnectionService` 后，我们插件的 `ctx.inject(['connection'])` 自动把 10 条路由挂上。官方 `createSharedFetchHandler('/api')` + `browserPeer`（owner）/`createPeer({ principal: { kind: 'viewer' } })` 可直接在内存里验证 200/403/404。dispose 插件 loader 条目 fiber 后 10 条路由全部变回官方 404。
   - `ClientModuleRegistry`（`export default` 的类，`ctx.plugin(ClientModuleRegistry)`）在 loader 条目存在时自动解析 `dsh.client` 与 `exports['./client']`（我们的 `clientPath` 精确指向 `dist/client.js`）。`graph()` 里的 entry `url` 是**文档相对路径** `'plugins/??<pkg>/client.js&rev=<hash>'`（无前导 `/`，且是双问号 `??` combo 查询串），拼成 `http://<host>/${url}` 请求 `fetchBundle` 返回 **200** 与 `text/javascript` 组合脚本正文；随后完整 `dsh-web-app` 真实 socket 测试中直接 HTTP GET 对应 `.js.map` URL 也返回 **200**（合法 sectioned sourcemap JSON）；`POST` 返回 **405**。
7. **真实浏览器验证已闭环（`scripts/smoke-dsh-web-browser.mjs` / `pnpm run smoke:web-browser`，19 项全过）**：完整 `dsh-web-app` 监听端口到 `/api` 与 `/plugins`（含 `.map`）的真实 socket 转发与 owner 鉴权、WebSocket `/api/remote.mux` 101 握手、未配模型时两步跳过引导进入记忆中心（真实鼠标序列 `["继续", "aria:关闭"]`）、React 点击增改查/中文搜索/来源原话/版本冲突横幅/JSON 与 Markdown Blob 真实落盘/文件输入导入预览确认/删除二次确认全部在隔离无头 Edge 中通过。测试期间还修掉了一个真实 UI 字段 bug：导入预览和确认横幅原先误读 `preview.insert`/`preview.skip` 与 `res.result.skipped`/`conflicts`（数组直接插值显示 `[object Object]`），已改为 Core 真实字段 `wouldInsert`/`unchanged` 与 `inserted`/`unchanged`/`conflicts.length` 并同步修正单测 mock。详见 [`dsh-adapter.md`](dsh-adapter.md) §7。
