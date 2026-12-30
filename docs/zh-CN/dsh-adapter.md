# DSH 宿主适配层（`@dreamora/dsh-plugin`）

[中文开发设计](development.md) · [English](development.md) · [English adapter doc](../en/dsh-adapter.md) · [中文主页](../../README.zh-CN.md)

**最新状态（2026-12-30）：** alpha.1 与 alpha.2 已通过隔离合成测试、完整 `dsh-web-app` 真实浏览器 E2E、`deepseek-flash` 真实付费模型验收，并**已装进本机真实 DSH Desktop `0.4.0-rc.2` `desktop` profile**（官方 `runPluginCommand` 安装，与 28 个原有激活 bundle 共存，CDP 端到端验收通过）。「记忆中心」已升级为 **v5 毛玻璃三标签 UI**（`运行状态` 实时仪表盘 + 可勾选精细化监控、`记忆管理`、`插件设置` 覆盖全部 28 个配置项并支持即改即生效/手动保存），管理 HTTP 路由为 **14 条 owner-only POST**，适配器测试 **89/89 全过（15 个测试文件）**。尚未打 Tag Release、npm 包或插件市场收录。*（下方历史段落保留早期 alpha.1/alpha.2 快照细节，若计数或「未装真实 profile」表述冲突，以本状态块与仓库最新 README 为准。）*

`packages/dsh-plugin` 是私有开发包 `@dreamora/dsh-plugin`（`0.0.0-development`），把独立 Core（`@dreamora/core`）接到 DSH 宿主机制上。包声明 `engines.dsh: ">=0.4.0-rc.1 <0.5.0"`，包含 `cordis.patch.yml`（插入 `id: dreamora`、`name: '@dreamora/dsh-plugin'`），导出 `name = 'dreamora'`、硬依赖 `inject = ['tools']`、`Config` 与 `apply`。`workspaceRegistry` 和 `sessionQuery` 不进硬 `inject`：官方 `dsh-base` 提供 `tools` 与 `sessionQuery`，而 `workspaceRegistry` 只在 `dsh-web-app` / `dsh-sdk-app` 中挂载；插件在运行时经 `ctx.get('workspaceRegistry')` / `ctx.get('sessionQuery')` 动态获取二者，缺失时 fail-closed（不阻塞插件激活），后续热挂载后立即可用。

**打包形态（单包双端：宿主 Node bundle + Web 客户端 bundle）**：`build` 依次执行 `tsc -p tsconfig.json --emitDeclarationOnly && tsdown && tsdown --config tsdown.client.config.mjs`（`tsdown@0.23.13`）。① 宿主侧 `tsdown.config.mjs` 把私有 `@dreamora/core` **内联**进单文件 `dist/index.js`（实测 **119,098 B** ≈ 119.1 KB，`.map` **225,533 B** ≈ 225.5 KB），所有 `@deepseek-ai/*` 与 `node:*` 保持 external，并有 `deps.onlyImport: [/^@deepseek-ai\//]` 构建期硬门禁。② 客户端侧 `tsdown.client.config.mjs`（`tsconfig.client.json` 独立严格类型检查）把 `src/client/index.ts` 打包为 `dist/client.js`（实测 **36,647 B** ≈ 36.6 KB），格式 CJS、由自定义插件包装成官方 `window.__ModuleLoader__.load({ id: "@dreamora/dsh-plugin", factory: ... })` 外壳，仅用 `deps.neverBundle: [/^react($|\/)/]` 把 `react` 与 `react/jsx-runtime` 外置（经宿主模块表 `require` 解析，实测仅这两个外部 require）。`package.json` 导出 `"./client": "./dist/client.js"` 并声明 `dsh.client`（`platform: "web"`，`inject: ["@deepseek-ai/dsh-client-ui-layout", "@deepseek-ai/dsh-client-ui-sidebar", "@deepseek-ai/dsh-client-ui-slots"]`）。运行时 `dependencies` 仍为空，`@dreamora/core` 与 `react` 等均在 `devDependencies`（宿主自带 React）。8 个宿主 `peerDependencies` 全部 `optional: true`。在 `packages/dsh-plugin` 目录执行 `pnpm pack` 产出 **104,643 B**（约 104.6 KB）的 `.tgz`（含 `dist/index.js`、`dist/client.js`、`.d.ts`、`cordis.patch.yml`、`LICENSE`、`package.json`）。安装仍用官方 `dsh plugin --profile <name> add <绝对路径.tgz>`（本机隔离验证走 `runPluginCommand` + 纯 JS pnpm 10，未写真实 profile）。

**验证边界（重要）**：验证分五层：①适配器单元/集成测试 **63 项全过**（11 个文件：10 个宿主/引擎测试文件共 58 项直接 import 打包后的 `dist/index.js`，含宿主组合根迁移失败保留旧库、模型来源/治理器/自动抽取/召回测试与宿主自动化集成测试；`client-ui.test.mjs` 5 项直接测真实 `dist/client.js` 在 Node `vm` 中的加载/槽位注册与 `react-dom/server` SSR 渲染）；②官方 `@deepseek-ai/dsh-app-boot` 在**临时隔离 `DSH_HOME` / `DSH_AGENTS_HOME`** 下启动真实 DSH `0.4.0-rc.1` 组合根，跑 **5 个子进程场景**（`ws` 43 项、`bare` 12 项、`ws-reboot` 10 项、`install` 9 项、`web` 20 项，全部 exit 0，命令 `pnpm run smoke:dsh`）；③第 4 个 `install` 场景对 `pnpm pack` tarball 调官方 `runPluginCommand` 离线 `add` → `boot` → `remove` → `boot`（`0.4.0-rc.2` 下 5 场景亦全过，tarball 155,418 B）；④第 5 个 `web` 场景在组合根里挂载**真实官方** `HostConnectionService` 与 `ClientModuleRegistry` 验证路由与 bundle 字节；⑤**完整 `dsh-web-app` 真实 `webServer` HTTP 端口 + 无头 Edge 真人鼠标点击浏览器端到端**（`pnpm run smoke:web-browser`，`scripts/smoke-dsh-web-browser.mjs`，19 项检查全过：socket 转发与 owner 鉴权、WS `/api/remote.mux` 101、跳过模型引导进入记忆中心、增改查/中文搜索/来源/导入导出 Blob 落盘/版本冲突/二次删除）。隔离冒烟全程屏蔽非回环外网连接且实测 0 次外网尝试、禁用模型标题/辅助模型行、0 模型调用，真实 `~/.dsh` 与 `~/.agents` 元数据 **0 差异**。本机桌面版与全局 npm CLI 当前均为 **`0.4.0-rc.2`**，插件 `engines.dsh >=0.4.0-rc.1 <0.5.0` 覆盖该版本，且完整浏览器 E2E 已在全局 `0.4.0-rc.2` 安装锚点上通过 19 项功能检查（另复核 `0.4.0-rc.1` 全绿）。旧文提到的 `~/.dsh` 宿主戳记 `0.3.0-rc.4` 是误读——它只是 `desktop` profile 里依赖 `@deepseek-ai/dsh-subagent-codex` 的版本号，本机宿主没有 `0.3.0-rc.4`。

## 1. 复用的官方/成熟机制

优先复用宿主公开接口，不扫描磁盘会话文件、不自行实现工具注册或权限隔离轮子，也不引入社区第三方记忆插件的冲突命名或路径哈希分库：

| 能力 | 采用的宿主官方机制 | 明确不做的事 |
| --- | --- | --- |
| 工具定义与注册 | `@deepseek-ai/dsh-tools` 的 `defineTool`（含参数/输出 JSON Schema 校验与 `render`）+ `ctx.tools.register` | 不直接改写 `ctx.tools` 内部表，不用社区常见的 `memory_*` 前缀（统一用 `dreamora_` 避开撞名） |
| 子智能体工具不可见 | 监听 `{ global: true }` 的 `agent/created` / `agent/disposed`（参考官方 `dsh-exec-host-policy` mask 模式），对 `origin !== undefined` 的 agent 调 `agent.ctx.get('tools').restrict({ deny: TOOL_NAMES })`，并用 `ctx.effect` 在卸载时释放 | 不改全局工具注册；`execute` 内部仍检查 `exec.agent.session.header.origin === undefined` 做第二道兜底 |
| 当前工作区解析 | `ctx.workspaceRegistry.resolveBySession(SessionId)` 取当前认领会话的 `Workspace.id`；主目录用公开同步方法 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)` 并做 `realpathSync` | 不从 `session.header.cwd` 或路径推导 workspace/project ID，不按路径哈希分库 |
| 真人消息判定 | `event.type === 'user/message'`、`data.source.kind === 'user'`、`data.source.form === undefined`、`origin === undefined`、`seq >= session.inheritedEventCount` | 不采信子智能体、fork/rewind 继承前缀、表单注入、工具输出或系统注入 |
| 来源原文读取 | `await ctx.sessionQuery.readEvent({ sessionId, seq, before: 0, after: 0 })` | 不扫描 `~/.dsh/sessions` 或 JSONL 文件，不使用 `sessionReferenceResolver` 绕过校验，来源回退失败时不降级扫盘 |

## 2. 三种精确 Scope 与失败关闭规则

所有工具只接受**单个精确 scope**，不做跨 scope 合并，也绝不从 `project`/`workspace` 解析失败回退到 `global`。Scope 选择参数为 `scope: 'workspace' | 'project' | 'global'`（省略默认 `'workspace'`）与 `repoDir`（仅 `project` 使用）。

1. **共同前置（fail-closed）**：调用者必须来自主会话（`exec.agent` 存在且 `origin === undefined`，`origin` 非空统一返回 `NOT_MAIN_SESSION` / `NO_AGENT`），且 `resolveBySession(sessionId)` 当前能找到认领该会话的工作区，其 `mainDirectory(envId)` 存在且为目录。任一不满足返回 `SCOPE_UNAVAILABLE`。**即使请求 `scope: 'global'` 也要求先解析出当前调用方工作区**，未归属会话不能碰任何记忆。
2. **`workspace`**：ID 为当前 `Workspace.id`。工作区被删除、会话不再被该工作区认领（例如迁移到别的工作区）或工作区主目录环境失效时，读写立即拒绝，不按同名路径继承旧数据。工作区删除后同名目录重建会得到新 `WorkspaceId`，自然与旧 scope 隔离。
3. **`project`**：必须显式传绝对 `repoDir`（开启 `enableProjectScope` 时）：
   - `realpathSync(repoDir)` 必须是存在的目录（否则 `INVALID_REPO_DIR`）；
   - 规范化后的目录必须落在当前工作区 `mainDirectory` 的 `realpath` 之内或等于它（Windows 大小写归一后按 `path.relative` 判定，越界返回 `REPO_OUTSIDE_WORKSPACE`）；
   - 用 `ProjectBindings` 把 `(workspaceId, canonicalRepoDir)` 映射为随机 `randomUUID()` 作为 Core `project` scope ID。映射持久化在 SQLite 文件同目录的 `dreamora-project-bindings.json`（JSON `{ version: 1, bindings: [{ workspaceId, repoDir, projectId }] }`）：按 `workspaceId` 分层存放，写入用同目录临时文件（`mode: 0o600`）+ `renameSync` 原子替换，磁盘写成功后才更新内存；读取/搜索时若未绑定返回 `PROJECT_NOT_BOUND`（只读不创建绑定），仅 `dreamora_save` 允许新建绑定。绑定文件损坏、重复 `projectId` 或写入失败返回 `PROJECT_BINDINGS_UNAVAILABLE`；绑定损坏只影响 `project` scope，不影响 `workspace` 和 `global`。
4. **`global`**：仅当调用方显式传 `scope: 'global'` 时解析为 Core `{ kind: 'global', id: 'user:$local' }`，用于跨项目的用户通用偏好。5 个工具的 `scope` 参数描述已收紧为明确要求：普通偏好默认写 `workspace` 或 `project`，**只有用户明确要求跨所有项目/工作区记住时才传 `global`**（单测与真机冒烟均对该文案契约做断言）。

## 3. 五个主智能体工具（`dreamora_*`）

每个工具入口先用 `requireMainSession` 拒绝非主会话调用（子智能体即使绕过 mask 直接调 `execute` 也会失败），并将 Core `MemoryError` 映射为不含路径/内部堆栈的安全文案。正文中正文上限遵循 Core 的 UTF-16 码元长度 `<= 2000`（不是字节数）。

| 工具 | 关键参数 | 行为与限制 |
| --- | --- | --- |
| `dreamora_search` | `query`（必填）、`mode: 'substring' \| 'words'`、`limit`（1..20，默认 8）、`scope`、`repoDir` | 在**所选的那一个**精确 scope 内查 Core：默认 `substring` 走 `store.search`（字面 trigram/短词子串），`words` 走 `store.searchWords`（中文查询切词全命中）。`query` 限 1..2000 字符。project 未绑定时返回 `PROJECT_NOT_BOUND`，不自动建项目。 |
| `dreamora_save` | `body`、`tags`、`memoryId`、`revision`、`scope`、`repoDir` | 不传 `memoryId` 新建（`store.create`，`memoryId`/`eventId` 用 `randomUUID()`，必须给 `body`）；传 `memoryId` 则更新（`store.update`，必须给整数 `revision`，可改 `body` 和/或 `tags`）。若当前会话已观察到真人消息（内存 `lastUserSeq` 表），自动附带最近一条真人消息的 locator 作为来源（更新时走 `addSources` 追加，不删旧来源）。 |
| `dreamora_correct` | `memoryId`（必填）、`revision`（必填）、`body`、`tags`、`scope`、`repoDir` | 走 manual 通道 `store.correct`（`body` 和/或 `tags` 至少给一个），修正后旧 revision 的后台自动写入会冲突。 |
| `dreamora_forget` | `memoryId`（必填）、`revision`（必填）、`scope`、`repoDir` | 走 `store.remove` 写墓碑，清除正文、标签和来源链接；同 ID 重放不会复活，旧 revision 写入冲突。只影响指定 scope。 |
| `dreamora_source` | `memoryId`（必填）、`sourceId`（必填）、`scope`、`repoDir` | 读取该记忆已关联的某条 `message` 来源原文，每次调用重新鉴权（见第 4 节）。 |

**敏感内容与格式防线**（`src/security.ts`）：正文与标签在写入/更正/规则采集前过滤：私钥块（`-----BEGIN ... PRIVATE KEY-----`）；GitHub token（`ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_` + ≥20 字符，`github_pat_` + ≥20 字符）；OpenAI 风格 `sk-` + ≥20 字符；AWS `AKIA` + 16 位；Slack `xox[baprs]-` + ≥10 字符；Google `AIza` + 35 字符；`password`/`passwd`/`密码`/`口令` 赋值（半角/全角 `:` 或 `=`，英文值 ≥4 字符、中文值 ≥3 字符）；以及通用密钥赋值 `api_key`/`apikey`/`secret-key`/`access_token`/`auth_token`/`refresh_token`/`client_secret`/`api_secret`（支持 `-`/`_` 分隔与半角/全角 `:`/`=`，非空值 ≥8 字符，避免误伤短数字如 `access_token = 1234`）。**注意**：不成赋值形式的自由文本 JWT、口头 Bearer 描述不在专用正则内，避免把“密码是什么”误判为赋值。拒绝时返回 `SENSITIVE_CONTENT`，只给类别标签、绝不回显秘密原文。标签做 `trim` + NFC + 去重，最多 32 个且每个 ≤64 字符。此过滤器是纵深防御启发式规则，**不是完备的秘密识别保证**；数据库本身未加密。

### 3.1 人工数据交换与备份恢复（宿主服务 + 斜杠命令，不进模型工具表）

按“全库快照/恢复不作为普通工具暴露、导入需预览确认”的安全红线，JSON/Markdown 导出、JSON 导入、全库备份与非破坏恢复副本**只**通过宿主侧 `dreamoraData` 服务（`ctx.get('dreamoraData')`）和人工斜杠命令提供，**不注册任何新的 `dreamora_*` 模型工具**（主会话模型工具数仍为 5）。实现位于 `src/exchange.ts`（纯管理逻辑 `createDreamoraDataAdmin`）与 `src/commands.ts`（命令定义与生命周期），`src/index.ts` 在 `apply` 内 `ctx.provide('dreamoraData', dataAdmin)` 并在卸载 effect 中先 `clearPending()` 再关库。

- **宿主服务 `DreamoraDataAdmin` 接口**（除 `readImportFile`/`clearPending`/`pendingCount` 外均返回 `{ ok: true, ... } | Failure`，不抛未处理异常）：
  - `exportJson` / `exportMarkdown`：按精确 scope（`workspace` 默认 / `global` / `project`+`repoDir`）返回内容字符串；`exportJsonToFile` / `exportMarkdownToFile` 要求目标绝对路径、扩展名严格为 `.json` / `.md`、父目录已存在，且通过同目录临时文件（`mode: 0o600`）+ `linkSync` 硬链接原子发布——**目标已存在一律返回 `FILE_EXISTS` 绝不覆盖**。
  - `readImportFile`：仅接受绝对路径的 `.json` 普通文件（拒绝符号链接、目录、NUL、>64 MiB 文件），自动去 UTF-8 BOM；`previewImport` 调 Core `previewImport` 并返回 `breakdown`（`scopeMismatch` / `differentRecord` / `eventIdConflict` 三类冲突拆分）以及 `sensitiveRecords`（疑似含凭据格式的记录数，仅作警告不阻断用户主动导入本地文件）与单次预览 `token`。
  - 预览确认安全边界：token 10 分钟有效（`IMPORT_PREVIEW_TTL_MS`）、**单次使用**（确认前先删缓存条目），缓存上限 `MAX_PENDING_IMPORTS = 8` 条且总文本 ≤20,000,000 UTF-16 码元；`confirmImport` 重新解析调用方当前 scope，若工作区/项目绑定自预览后变化则返回 `IMPORT_SCOPE_CHANGED` 拒绝，并校验缓存文本 SHA-256 后才调 Core `importJson`（Core 写事务内仍重新检查冲突：只增不覆盖、本地修改与删除墓碑永远优先、同记录回导幂等不加 revision）。
  - `backupDatabase`：要求解析出调用方工作区后调 Core `store.backupTo` 做全库跨 scope 一致性快照（目标 `.sqlite` 必须尚不存在，活库不中断）；`restoreBackupCopy` 调 `MemoryStore.restoreBackup(..., { acknowledgeRollback: true })` **物化一份独立新 `.sqlite` 文件**，绝不替换或改动正在使用的活库，并在返回文案中明确警告“恢复旧快照可能重现快照后删除的记忆”。
- **6 个斜杠命令**（语法中路径用双引号包住，可选尾部 scope 参数为 `workspace`（默认）/`global`/`project "<repoDir>"`）：

  | 斜杠命令 | 输入参数 | 行为要点 |
  | --- | --- | --- |
  | `/dreamora-export-json` | `"<目标.json>" [scope...]` | 写新 JSON 文件，不覆盖已有文件 |
  | `/dreamora-export-markdown` | `"<目标.md>" [scope...]` | 写只读 Markdown 副本，不回写记忆库 |
  | `/dreamora-import-preview` | `"<源文件.json>" [scope...]` | 只读预览，输出冲突拆分、密钥警告计数与 `/dreamora-import-confirm <token>` |
  | `/dreamora-import-confirm` | `<token>` | 单次确认执行；文案同时给出“实际新增 X 条（预览预计 Y 条）” |
  | `/dreamora-backup` | `"<新备份.sqlite>"` | 全库一致性快照到新文件 |
  | `/dreamora-restore-copy` | `"<源备份.sqlite>" "<新副本.sqlite>"` | 生成独立恢复副本，不碰活库 |

- **命令层安全与生命周期**：全部 `recordInput: false`（`command/run` 事件不写入 `args`，本地路径与预览 token 不持久化进会话日志；`command/run`/`command/done` 本身是 log-only 事件，不进模型上下文）。所有 handler 经 `safeHandler` 包裹内部捕获全部异常返回 `{ kind: 'error', text }`（宿主 `CommandRuntime.execute` 遇未捕获异常会 rethrow 给 UI 调用方，故绝不向外抛）；子代理（`origin !== undefined`）调用返回 `NOT_MAIN_SESSION` 错误结果；未绑定工作区的会话返回 `SCOPE_UNAVAILABLE`。命令注册使用 `ctx.get('commands')` + `ctx.on('internal/service', ..., { global: true })` 动态跟随宿主 `commands` 服务热挂载/卸载/重挂，不硬 `inject: ['commands']`（无 `commands` 的 profile 仍可正常激活插件并使用 `dreamoraData` 服务）。运行时源码只 import `node:*`、`@dreamora/core`（构建内联）和类型级 `@deepseek-ai/*`，保持 `deps.onlyImport` 门禁与零运行时 `dependencies`。
- 错误码映射说明：`exchange.ts` 将 Core `MemoryError` 映射为无路径/堆栈的安全文案；对 `error.code` 额外做了已知 Core 错误码白名单匹配（避免测试或外部宿主传入另一份 `@dreamora/core` 实例时 `instanceof MemoryError` 失败误报为 `INTERNAL_ERROR`），文件系统/SQLite 原生错误码绝不外泄。


### 3.2 记忆中心 UI 与宿主管理 HTTP 接口（owner-only，不进模型工具表）

最小「记忆中心」为**单包双端**落地：宿主侧新增 `src/http-api.ts`，客户端侧新增 `src/client/`（`api.ts`、`MemoryCenter.tsx`、`index.ts`）。整个管理面只服务人类在浏览器里的本地操作，**不注册任何模型工具**（`dreamora_*` 工具数恒为 5），**不依赖任何模型或额外服务**。

- **宿主路由注册与生命周期**：`createDreamoraAdminRoutes(deps)` 产出 14 条 `{ path, methods: ['POST'], requestBody: 'buffered', fetch }` 路由（前缀 `ADMIN_HTTP_PATH_PREFIX = '/api/dreamora-admin'`）。`registerAdminHttpLifecycle` 用 `ctx.inject(['connection'], ...)` 软依赖官方 `ctx.connection.fetch.register`：宿主没有 `connection` 服务（如纯 `dsh-base` profile）时插件照常激活、不注册 HTTP；后续热挂载 `connection` 时自动挂上，插件卸载或配置重挂时 Cordis effect 自动把 14 条路由全部从 Connection 路由表注销（再请求返回官方 404）。可用配置项 `enableAdminHttpApi: false` 关闭整个 HTTP 面。
- **权限与调用者身份防线**：
  1. **非 owner 一律 403**：由官方 `HostConnectionService` 的共享 `/api` 分发器在调用 handler 之前判定 `peer.principal.kind !== 'owner'` → 直接返回 403 `forbidden`，handler 0 次执行（已在真实 `HostConnectionService` 上实测 10/10 路由）。
  2. **origin 绝不来自请求体**：路由忽略请求体里的 `origin` 字段，内部一律以 `origin: undefined` 调 `ScopeResolver`/`DreamoraDataAdmin`/`readAuthorizedSource`。
  3. **会话归属硬门禁**：`resolveHttpCallerSession` 在指定 `sessionId` 或回退候选会话时，只接受宿主实时会话表/代理列表中 `header.origin === undefined` 的**主会话**；传入子代理 `sessionId` 会被拒绝/回退到真实主会话，绝不以子代理身份读写。
  4. **scope 与来源检查原样复用**：`workspace` 默认仍需调用方会话被工作区认领；`source` 直接走 `readAuthorizedSource`（保留记忆存在性、`sources` 关联、工作区归属、撤权/墓碑/fork 前缀与 TOCTOU 复核）；`correct` 走 manual writer（`store.correct`），`remove` 写墓碑（`store.remove`），正文与标签复用模型工具同款 `bodyValidationError`/`prepareTags` 密钥过滤。
  5. **绝不接收浏览器传来的服务器文件路径**：JSON/Markdown 导出返回 `{ ok: true, scope, count, content, filename }` 文本，由浏览器 `Blob` + `<a download>` 本地保存；导入由前端 `<input type="file">` 读取 `file.text()` 后把文本传给 `import-preview`，确认调 `import-confirm`（复用 `DreamoraDataAdmin` 单次 10 分钟 token、`IMPORT_SCOPE_CHANGED` 复核与 Core 只增/墓碑优先事务）。全库备份 `/dreamora-backup` 与恢复副本 `/dreamora-restore-copy` **只保留在斜杠命令**，UI 仅提示文案、不开 HTTP 写盘接口。
- **请求/响应约定**：非 JSON 或非纯对象请求体返回 HTTP **400** `{ ok:false, code:'INVALID_INPUT' }`；其余到达 handler 的请求统一返回 HTTP **200** 包 JSON（业务失败为 `{ ok:false, code, message }`，意外异常收敛为 `INTERNAL_ERROR` 且无路径/堆栈）。`list` 的 `limit` 允许 **1..100（默认 50）**、`query` ≤1000 字符（与 Core `searchInput` 的 `limit ≤ 100` 上限对齐；超限返回 `INVALID_INPUT`）。`memoryView` 返回 `{ memoryId, revision, body, tags, sources: [{ kind, id }] }`（不外泄内部 `eventId` 字段）。

  | 端点（均在 `/api/dreamora-admin/` 下，仅 POST） | 请求体要点 | 成功返回要点 |
  | --- | --- | --- |
  | `overview` | `{ sessionId? }` | `{ ok:true, sessionId, workspaceDir, scopes }`（含 `当前工作区`、已绑定时 `项目范围 (<id>)`、恒含 `全局 (跨项目)`） |
  | `list` | `{ sessionId?, selector?, query?, mode?: 'substring'|'words', limit? }` | `{ ok:true, sessionId, scope, count, memories }` |
  | `create` | `{ sessionId?, selector?, body, tags? }` | `{ ok:true, memoryId, revision, ... }` |
  | `correct` | `{ sessionId?, selector?, memoryId, revision, body, tags? }` | `{ ok:true, revision }`（版本不符返回 `REVISION_CONFLICT`） |
  | `remove` | `{ sessionId?, selector?, memoryId, revision }` | `{ ok:true }`（删除写墓碑） |
  | `source` | `{ sessionId?, selector?, memoryId, sourceId }` | `readAuthorizedSource` 成功结果 `{ ok:true, text, sessionId, seq }` |
  | `export-json` / `export-markdown` | `{ sessionId?, selector? }` | `{ ok:true, scope, count, content, filename }`（`.json` / `.md`） |
  | `import-preview` | `{ sessionId?, selector?, text }` | 预览冲突拆分、`sensitiveRecords` 警告计数与单次 `token` |
  | `import-confirm` | `{ sessionId?, token }` | `{ ok:true, ... }`（token 单次使用） |
| `config-get` | `{ sessionId? }` | `{ ok:true, values（不含 openaiApiKey）, defaults, revision, writable, configFilePath, openaiApiKeyConfigured, openaiApiKeyEnvSet, liveKeys, reloadKeys, automation }` |
| `config-update` | `{ sessionId?, patch, expectedRevision? }` | `{ ok:true, applied:'live'|'reload', message, backupPath? }`（乐观锁冲突 `CONFIG_CONFLICT`） |
| `model-options` | `{ sessionId?, mode:'host'|'openai', provider?, baseUrl?, apiKey? }` | `{ ok:true, providers?, models, message }`（只拉模型目录，不发模型生成请求；草稿 `apiKey` 仅内存临时用且不落盘、不回显） |
| `model-test` | `{ sessionId?, mode:'host'|'openai', provider?, model?, baseUrl?, apiKey?, reasoningEffort? }` | **仅用户手动点击触发一次极小补全（`maxTokens:32`）**；返回 `{ ok:true, provider, model, sample, usage, message }`，失败错误脱敏 |

- **记忆中心「插件设置」页（`src/client/SettingsPanel.tsx` + `src/admin-config.ts`）**：记忆中心顶栏分为「记忆管理 / 插件设置」两个标签。设置页覆盖全部 28 个配置项：23 个 `.volatile()` 实时热更新（改参数立即生效、不重挂插件 fiber），5 个结构项（`databasePath`、`enableProjectScope`、`enableAdminHttpApi`、`autoExtract`、`autoRecall`）变化时写入 profile `cordis.patch.yml` 并由 Cordis Loader 自动重挂本插件 fiber（HTTP 路由随 effect 自动注销重挂）。保存通过 `ctx.get('configEditor').edit(entry, change)` 走 YAML AST 原地修改（保留其他插件注释与 `!!js` 表达式，写前 `resolveConfig` 预检、SHA-256 配置哈希乐观锁 `expectedRevision`、写前自动备份到 `%LOCALAPPDATA%\Dreamora\config-backups`）。新增 3 个配置：`openaiApiKey`（`role:'secret'` 直填密钥，优先于环境变量，任何接口不回传明文；清除传 `""` 或 `null`）、`reasoningEffort`（思考深度：预设 `none/minimal/low/medium/high/xhigh/max` 或自填 ≤32 位字母数字 `._-`，空串不发送；宿主源传入 `reasoningEffort`，OpenAI 兼容源写入请求体 `reasoning_effort`）、`openaiExtraHeaders`（多行 `Header: Value` 文本，≤16 条，禁 `Authorization`/`Content-Type`/`Host`/`Content-Length`）。设置页还提供：宿主 provider/model 列表拉取、OpenAI `/models` 目录拉取（支持保存前草稿 Key 临时拉取）、宿主/接口分开的「测试连接（调用 1 次模型）」按钮。
- **客户端（`src/client/`）**：`export const inject = ['slots']`。在 `ctx.effect` 内经 `ctx.slots.inject('main', ...)` 注册 `{ name: 'main', key: 'dreamora', inject: () => ({}) }` 面板，经 `ctx.slots.inject('sidebar.panellist', ...)` 注册 `{ name: 'sidebar.panellist', id: 'dreamora', order: 15, label: '记忆中心' }` 导航项（内联 SVG 图标 `DreamoraIcon`），effect 清理按先导航后面板顺序调用官方 `dispose` 函数。UI 功能：范围切换按钮（工作区/项目/全局）、中文检索（substring/words）、新建、编辑（带 `revision` 乐观锁，遇 `REVISION_CONFLICT` 提示中文冲突文案并刷新列表）、删除二次确认、来源折叠查看（原话或撤权提示）、导入文件选择 → 预览冲突/敏感警告 → 确认导入、JSON/Markdown 导出 Blob 下载。样式只用 React 内联 `style` 引用 DSH 主题 CSS 变量（带 fallback 色值），不依赖 CSS loader 或外部图标库。网络请求优先走宿主 `globalThis.__DSH_TRANSPORT__?.fetch`（不存在则回退全局 `fetch`），相对 `document.baseURI` 拼 `/api/dreamora-admin/<ep>`。

## 4. 来源查阅与撤权（`readAuthorizedSource`）

来源 locator 格式为 `dsh-session://<encodeURIComponent(sessionId)>/<seq>`。解析器严格拒绝非规范编码（如 `%2F`、`%2E`、多余斜杠、query/fragment）、前导零序号和超出 safe integer 的值，非法格式返回 `INVALID_LOCATOR`。

每次 `dreamora_source` 按顺序执行以下检查，任一步失败立即返回且不携带 `text`：

1. 主会话校验（`NOT_MAIN_SESSION`）与 `sourceId` locator 解析（`INVALID_LOCATOR`）。
2. 解析当前调用方 scope（`scope` 失败原码返回）；在**该精确 scope** 内 `store.get(scope, memoryId)`：记忆不存在或不在此 scope 返回 `NOT_FOUND`（不会为越权 memoryId 发起 `readEvent`）。
3. 检查 `memory.sources` 中存在 `kind === 'message'` 且 `id === sourceId` 的关联项：未关联返回 `SOURCE_NOT_LINKED`（同样不发起 `readEvent`）。
4. 解析 locator 中的 `sessionId` 与 `seq`，取消信号已触发则返回 `ABORTED`；调用 `sessionQuery.readEvent`（宿主抛错、会话已删除或拒绝访问一律归为 `SOURCE_REVOKED`）。返回窗口必须满足：`window.session.origin === undefined`、`seq >= window.inheritedEventCount`、`target` 事件为 `user/message` 且 `source.kind === 'user'`、无 `form`，且来源会话当前仍被 `workspaceRegistry.resolveBySession` 认领并归属于与**调用方相同的工作区 ID**。工作区已删除、会话已迁移到别的工作区、来源属于子会话/fork 前缀/非真人注入，统一返回 `SOURCE_REVOKED`。
5. **异步后二次复核（防 TOCTOU）**：`await readEvent` 返回后再次检查取消信号、当前调用方工作区归属和来源会话工作区归属、来源窗口 `origin`/`inheritedEventCount`，防止读取等待期间发生的撤权穿透。测试覆盖了在 `readEvent` 内部 `await` 后迁移来源会话归属的竞态（只调用一次 `readEvent` 且正文零泄露）。

行为区分：来源撤权后，`dreamora_source` 返回拒绝（如 `SOURCE_REVOKED`），**已保存的记忆正文本身仍保留**，除非用户或主智能体显式 `dreamora_forget`（本轮契约取舍，避免自动级联清空用户明确写入的记忆；后续产品化可再评估策略）。错误文案不暴露宿主磁盘路径或底层异常细节。

## 5. 规则前缀采集

插件在 `session/event`（`{ global: true }`）上做轻量同步监听：

- 仅处理主会话（`origin === undefined`）且 `seq >= inheritedEventCount` 的非继承 `user/message`，且 `source.kind === 'user'`、无 `form`；拼接 text 块得到文本。
- 文本去除首尾空白后匹配 `config.capturePrefixes` 中任一前缀；默认 `['记住：', '记一下：']`，最多 32 个前缀、每个 trim 后 1..32 字符（去重保序）。剥掉前缀后正文必须非空且不超过 `maxBodyChars`（默认 `1000`，允许 `1..2000` 整数），并通过第 3 节的敏感词/格式校验。
- 命中后写入**当前会话所属工作区的 `workspace` scope**（不自动写 `project` 或 `global`；当前会话解析不到工作区则跳过本次采集，不报错给会话循环）。
- 幂等：`memoryId` 与 `eventId` 由 `sha256` 摘要按固定盐值从 `(sessionId, seq, workspaceScopeId)` 生成确定性 UUID（v5/variant 位）。同一条会话事件重放时 Core 只返回重放确认、不重复建卡；`EVENT_CONFLICT`、墓碑或 `DATABASE_BUSY` 等异常被捕获忽略（best-effort），不中断宿主会话事件派发。
- 不保存候选拒绝原因或拒绝样本正文，不做历史回扫；`lastUserSeq` 内存表仅记录最近真人消息序号（最多保留 2000 个会话 ID，超出淘汰最旧键），供 `dreamora_save` 挂来源，插件卸载时清空并 `store.close()`。

## 6. 配置项（Schemastery `Config`）

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `databasePath` | `''` | 空字符串走 `MemoryStore.openDefault()`（系统用户数据目录 `Dreamora/memory.sqlite`）；非空必须是绝对 `.sqlite` 路径（无首尾空白或 NUL），父目录自动 `mkdirSync(recursive: true)`。绑定文件放在同一目录。 |
| `capturePrefixes` | `['记住：', '记一下：']` | 规则采集前缀数组，≤32 项，每项 trim 后 1..32 字符。 |
| `maxBodyChars` | `1000` | 规则采集正文最大 UTF-16 码元数，整数 `1..2000`（工具写入始终遵循 Core 的 `2000` 上限）。 |
| `enableProjectScope` | `true` | 设为 `false` 时所有 `project` scope 请求返回 `PROJECT_SCOPE_DISABLED`，不会读取或修改绑定文件。 |
| `enableAdminHttpApi` | `true` | 设为 `true` 时在宿主提供 `connection` 服务（含热挂载）时注册 14 条 owner-only `/api/dreamora-admin/*` 路由；设为 `false` 时不挂载管理 HTTP 接口（模型工具、`dreamoraData` 服务与斜杠命令不受影响）。 |
| `autoExtract` | `'off'` | 后台模型自动抽取来源：`'off'`（默认，绝不发后台模型请求）、`'host'`（复用宿主 `ctx.llm` 兼容模型）、`'openai'`（独立 OpenAI 兼容接口）。 |
| `autoRecall` | `false` | 设为 `true` 时在 `agent/pre-step` 注入本地召回结果（纯本地检索，0 模型调用）；默认 false 不注入。 |
| `hostProvider` / `hostModel` | `''` / `''` | host 来源可选显式路由（`hostProvider` 限 `[A-Za-z0-9._-]` ≤64 字符，`hostModel` ≤128；非 volatile 外的实时路由已由 `getRoute` 读取，仅 provider/model 仍要求同时留空或同时非空）；留空时回退到 `agent/pre-step` 观察到的会话当前模型路由。 |
| `openaiApiKey` | `''` | `.volatile()` 且 `role:'secret'`。OpenAI 兼容接口直填 API Key（优先于 `openaiApiKeyEnv` 环境变量）；留空则读环境变量。非回环远端必须配置其一。接口读取配置只回传 `openaiApiKeyConfigured` 布尔值，绝不回传明文。 |
| `reasoningEffort` | `''` | `.volatile()`。思考深度，空串不发送；非空须匹配 `/^[A-Za-z0-9._-]{1,32}$/`。 |
| `openaiExtraHeaders` | `''` | `.volatile()`。附加请求头多行文本（每行 `Header: Value`，≤16 条非空行，禁覆盖 `Authorization`/`Content-Type`/`Host`/`Content-Length`），请求时经 `openaiExtraHeadersRecord` 解析合并。 |
| `openaiBaseUrl` / `openaiModel` | `''` / `''` | `autoExtract: 'openai'` 时两者必填非空（启动校验即失败关闭）；URL 非回环必须 `https:`、禁止内嵌账密，路径自动规范化到 `/chat/completions`；不存在任何隐式默认供应商 URL。 |
| `openaiApiKeyEnv` | `'OPENAI_API_KEY'` | 存放 OpenAI 兼容接口 Key 的环境变量名（格式 `^[A-Za-z_][A-Za-z0-9_]*# DSH 宿主适配层（`@dreamora/dsh-plugin`）

[中文开发设计](development.md) · [English](development.md) · [English adapter doc](../en/dsh-adapter.md) · [中文主页](../../README.zh-CN.md)

**最新状态（2026-12-30）：** alpha.1 与 alpha.2 已通过隔离合成测试、完整 `dsh-web-app` 真实浏览器 E2E、`deepseek-flash` 真实付费模型验收，并**已装进本机真实 DSH Desktop `0.4.0-rc.2` `desktop` profile**（官方 `runPluginCommand` 安装，与 28 个原有激活 bundle 共存，CDP 端到端验收通过）。「记忆中心」已升级为 **v5 毛玻璃三标签 UI**（`运行状态` 实时仪表盘 + 可勾选精细化监控、`记忆管理`、`插件设置` 覆盖全部 28 个配置项并支持即改即生效/手动保存），管理 HTTP 路由为 **14 条 owner-only POST**，适配器测试 **89/89 全过（15 个测试文件）**。尚未打 Tag Release、npm 包或插件市场收录。*（下方历史段落保留早期 alpha.1/alpha.2 快照细节，若计数或「未装真实 profile」表述冲突，以本状态块与仓库最新 README 为准。）*

`packages/dsh-plugin` 是私有开发包 `@dreamora/dsh-plugin`（`0.0.0-development`），把独立 Core（`@dreamora/core`）接到 DSH 宿主机制上。包声明 `engines.dsh: ">=0.4.0-rc.1 <0.5.0"`，包含 `cordis.patch.yml`（插入 `id: dreamora`、`name: '@dreamora/dsh-plugin'`），导出 `name = 'dreamora'`、硬依赖 `inject = ['tools']`、`Config` 与 `apply`。`workspaceRegistry` 和 `sessionQuery` 不进硬 `inject`：官方 `dsh-base` 提供 `tools` 与 `sessionQuery`，而 `workspaceRegistry` 只在 `dsh-web-app` / `dsh-sdk-app` 中挂载；插件在运行时经 `ctx.get('workspaceRegistry')` / `ctx.get('sessionQuery')` 动态获取二者，缺失时 fail-closed（不阻塞插件激活），后续热挂载后立即可用。

**打包形态（单包双端：宿主 Node bundle + Web 客户端 bundle）**：`build` 依次执行 `tsc -p tsconfig.json --emitDeclarationOnly && tsdown && tsdown --config tsdown.client.config.mjs`（`tsdown@0.23.13`）。① 宿主侧 `tsdown.config.mjs` 把私有 `@dreamora/core` **内联**进单文件 `dist/index.js`（实测 **119,098 B** ≈ 119.1 KB，`.map` **225,533 B** ≈ 225.5 KB），所有 `@deepseek-ai/*` 与 `node:*` 保持 external，并有 `deps.onlyImport: [/^@deepseek-ai\//]` 构建期硬门禁。② 客户端侧 `tsdown.client.config.mjs`（`tsconfig.client.json` 独立严格类型检查）把 `src/client/index.ts` 打包为 `dist/client.js`（实测 **36,647 B** ≈ 36.6 KB），格式 CJS、由自定义插件包装成官方 `window.__ModuleLoader__.load({ id: "@dreamora/dsh-plugin", factory: ... })` 外壳，仅用 `deps.neverBundle: [/^react($|\/)/]` 把 `react` 与 `react/jsx-runtime` 外置（经宿主模块表 `require` 解析，实测仅这两个外部 require）。`package.json` 导出 `"./client": "./dist/client.js"` 并声明 `dsh.client`（`platform: "web"`，`inject: ["@deepseek-ai/dsh-client-ui-layout", "@deepseek-ai/dsh-client-ui-sidebar", "@deepseek-ai/dsh-client-ui-slots"]`）。运行时 `dependencies` 仍为空，`@dreamora/core` 与 `react` 等均在 `devDependencies`（宿主自带 React）。8 个宿主 `peerDependencies` 全部 `optional: true`。在 `packages/dsh-plugin` 目录执行 `pnpm pack` 产出 **104,643 B**（约 104.6 KB）的 `.tgz`（含 `dist/index.js`、`dist/client.js`、`.d.ts`、`cordis.patch.yml`、`LICENSE`、`package.json`）。安装仍用官方 `dsh plugin --profile <name> add <绝对路径.tgz>`（本机隔离验证走 `runPluginCommand` + 纯 JS pnpm 10，未写真实 profile）。

**验证边界（重要）**：验证分五层：①适配器单元/集成测试 **63 项全过**（11 个文件：10 个宿主/引擎测试文件共 58 项直接 import 打包后的 `dist/index.js`，含宿主组合根迁移失败保留旧库、模型来源/治理器/自动抽取/召回测试与宿主自动化集成测试；`client-ui.test.mjs` 5 项直接测真实 `dist/client.js` 在 Node `vm` 中的加载/槽位注册与 `react-dom/server` SSR 渲染）；②官方 `@deepseek-ai/dsh-app-boot` 在**临时隔离 `DSH_HOME` / `DSH_AGENTS_HOME`** 下启动真实 DSH `0.4.0-rc.1` 组合根，跑 **5 个子进程场景**（`ws` 43 项、`bare` 12 项、`ws-reboot` 10 项、`install` 9 项、`web` 20 项，全部 exit 0，命令 `pnpm run smoke:dsh`）；③第 4 个 `install` 场景对 `pnpm pack` tarball 调官方 `runPluginCommand` 离线 `add` → `boot` → `remove` → `boot`（`0.4.0-rc.2` 下 5 场景亦全过，tarball 155,418 B）；④第 5 个 `web` 场景在组合根里挂载**真实官方** `HostConnectionService` 与 `ClientModuleRegistry` 验证路由与 bundle 字节；⑤**完整 `dsh-web-app` 真实 `webServer` HTTP 端口 + 无头 Edge 真人鼠标点击浏览器端到端**（`pnpm run smoke:web-browser`，`scripts/smoke-dsh-web-browser.mjs`，19 项检查全过：socket 转发与 owner 鉴权、WS `/api/remote.mux` 101、跳过模型引导进入记忆中心、增改查/中文搜索/来源/导入导出 Blob 落盘/版本冲突/二次删除）。隔离冒烟全程屏蔽非回环外网连接且实测 0 次外网尝试、禁用模型标题/辅助模型行、0 模型调用，真实 `~/.dsh` 与 `~/.agents` 元数据 **0 差异**。本机桌面版与全局 npm CLI 当前均为 **`0.4.0-rc.2`**，插件 `engines.dsh >=0.4.0-rc.1 <0.5.0` 覆盖该版本，且完整浏览器 E2E 已在全局 `0.4.0-rc.2` 安装锚点上通过 19 项功能检查（另复核 `0.4.0-rc.1` 全绿）。旧文提到的 `~/.dsh` 宿主戳记 `0.3.0-rc.4` 是误读——它只是 `desktop` profile 里依赖 `@deepseek-ai/dsh-subagent-codex` 的版本号，本机宿主没有 `0.3.0-rc.4`。

## 1. 复用的官方/成熟机制

优先复用宿主公开接口，不扫描磁盘会话文件、不自行实现工具注册或权限隔离轮子，也不引入社区第三方记忆插件的冲突命名或路径哈希分库：

| 能力 | 采用的宿主官方机制 | 明确不做的事 |
| --- | --- | --- |
| 工具定义与注册 | `@deepseek-ai/dsh-tools` 的 `defineTool`（含参数/输出 JSON Schema 校验与 `render`）+ `ctx.tools.register` | 不直接改写 `ctx.tools` 内部表，不用社区常见的 `memory_*` 前缀（统一用 `dreamora_` 避开撞名） |
| 子智能体工具不可见 | 监听 `{ global: true }` 的 `agent/created` / `agent/disposed`（参考官方 `dsh-exec-host-policy` mask 模式），对 `origin !== undefined` 的 agent 调 `agent.ctx.get('tools').restrict({ deny: TOOL_NAMES })`，并用 `ctx.effect` 在卸载时释放 | 不改全局工具注册；`execute` 内部仍检查 `exec.agent.session.header.origin === undefined` 做第二道兜底 |
| 当前工作区解析 | `ctx.workspaceRegistry.resolveBySession(SessionId)` 取当前认领会话的 `Workspace.id`；主目录用公开同步方法 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)` 并做 `realpathSync` | 不从 `session.header.cwd` 或路径推导 workspace/project ID，不按路径哈希分库 |
| 真人消息判定 | `event.type === 'user/message'`、`data.source.kind === 'user'`、`data.source.form === undefined`、`origin === undefined`、`seq >= session.inheritedEventCount` | 不采信子智能体、fork/rewind 继承前缀、表单注入、工具输出或系统注入 |
| 来源原文读取 | `await ctx.sessionQuery.readEvent({ sessionId, seq, before: 0, after: 0 })` | 不扫描 `~/.dsh/sessions` 或 JSONL 文件，不使用 `sessionReferenceResolver` 绕过校验，来源回退失败时不降级扫盘 |

## 2. 三种精确 Scope 与失败关闭规则

所有工具只接受**单个精确 scope**，不做跨 scope 合并，也绝不从 `project`/`workspace` 解析失败回退到 `global`。Scope 选择参数为 `scope: 'workspace' | 'project' | 'global'`（省略默认 `'workspace'`）与 `repoDir`（仅 `project` 使用）。

1. **共同前置（fail-closed）**：调用者必须来自主会话（`exec.agent` 存在且 `origin === undefined`，`origin` 非空统一返回 `NOT_MAIN_SESSION` / `NO_AGENT`），且 `resolveBySession(sessionId)` 当前能找到认领该会话的工作区，其 `mainDirectory(envId)` 存在且为目录。任一不满足返回 `SCOPE_UNAVAILABLE`。**即使请求 `scope: 'global'` 也要求先解析出当前调用方工作区**，未归属会话不能碰任何记忆。
2. **`workspace`**：ID 为当前 `Workspace.id`。工作区被删除、会话不再被该工作区认领（例如迁移到别的工作区）或工作区主目录环境失效时，读写立即拒绝，不按同名路径继承旧数据。工作区删除后同名目录重建会得到新 `WorkspaceId`，自然与旧 scope 隔离。
3. **`project`**：必须显式传绝对 `repoDir`（开启 `enableProjectScope` 时）：
   - `realpathSync(repoDir)` 必须是存在的目录（否则 `INVALID_REPO_DIR`）；
   - 规范化后的目录必须落在当前工作区 `mainDirectory` 的 `realpath` 之内或等于它（Windows 大小写归一后按 `path.relative` 判定，越界返回 `REPO_OUTSIDE_WORKSPACE`）；
   - 用 `ProjectBindings` 把 `(workspaceId, canonicalRepoDir)` 映射为随机 `randomUUID()` 作为 Core `project` scope ID。映射持久化在 SQLite 文件同目录的 `dreamora-project-bindings.json`（JSON `{ version: 1, bindings: [{ workspaceId, repoDir, projectId }] }`）：按 `workspaceId` 分层存放，写入用同目录临时文件（`mode: 0o600`）+ `renameSync` 原子替换，磁盘写成功后才更新内存；读取/搜索时若未绑定返回 `PROJECT_NOT_BOUND`（只读不创建绑定），仅 `dreamora_save` 允许新建绑定。绑定文件损坏、重复 `projectId` 或写入失败返回 `PROJECT_BINDINGS_UNAVAILABLE`；绑定损坏只影响 `project` scope，不影响 `workspace` 和 `global`。
4. **`global`**：仅当调用方显式传 `scope: 'global'` 时解析为 Core `{ kind: 'global', id: 'user:$local' }`，用于跨项目的用户通用偏好。5 个工具的 `scope` 参数描述已收紧为明确要求：普通偏好默认写 `workspace` 或 `project`，**只有用户明确要求跨所有项目/工作区记住时才传 `global`**（单测与真机冒烟均对该文案契约做断言）。

## 3. 五个主智能体工具（`dreamora_*`）

每个工具入口先用 `requireMainSession` 拒绝非主会话调用（子智能体即使绕过 mask 直接调 `execute` 也会失败），并将 Core `MemoryError` 映射为不含路径/内部堆栈的安全文案。正文中正文上限遵循 Core 的 UTF-16 码元长度 `<= 2000`（不是字节数）。

| 工具 | 关键参数 | 行为与限制 |
| --- | --- | --- |
| `dreamora_search` | `query`（必填）、`mode: 'substring' \| 'words'`、`limit`（1..20，默认 8）、`scope`、`repoDir` | 在**所选的那一个**精确 scope 内查 Core：默认 `substring` 走 `store.search`（字面 trigram/短词子串），`words` 走 `store.searchWords`（中文查询切词全命中）。`query` 限 1..2000 字符。project 未绑定时返回 `PROJECT_NOT_BOUND`，不自动建项目。 |
| `dreamora_save` | `body`、`tags`、`memoryId`、`revision`、`scope`、`repoDir` | 不传 `memoryId` 新建（`store.create`，`memoryId`/`eventId` 用 `randomUUID()`，必须给 `body`）；传 `memoryId` 则更新（`store.update`，必须给整数 `revision`，可改 `body` 和/或 `tags`）。若当前会话已观察到真人消息（内存 `lastUserSeq` 表），自动附带最近一条真人消息的 locator 作为来源（更新时走 `addSources` 追加，不删旧来源）。 |
| `dreamora_correct` | `memoryId`（必填）、`revision`（必填）、`body`、`tags`、`scope`、`repoDir` | 走 manual 通道 `store.correct`（`body` 和/或 `tags` 至少给一个），修正后旧 revision 的后台自动写入会冲突。 |
| `dreamora_forget` | `memoryId`（必填）、`revision`（必填）、`scope`、`repoDir` | 走 `store.remove` 写墓碑，清除正文、标签和来源链接；同 ID 重放不会复活，旧 revision 写入冲突。只影响指定 scope。 |
| `dreamora_source` | `memoryId`（必填）、`sourceId`（必填）、`scope`、`repoDir` | 读取该记忆已关联的某条 `message` 来源原文，每次调用重新鉴权（见第 4 节）。 |

**敏感内容与格式防线**（`src/security.ts`）：正文与标签在写入/更正/规则采集前过滤：私钥块（`-----BEGIN ... PRIVATE KEY-----`）；GitHub token（`ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_` + ≥20 字符，`github_pat_` + ≥20 字符）；OpenAI 风格 `sk-` + ≥20 字符；AWS `AKIA` + 16 位；Slack `xox[baprs]-` + ≥10 字符；Google `AIza` + 35 字符；`password`/`passwd`/`密码`/`口令` 赋值（半角/全角 `:` 或 `=`，英文值 ≥4 字符、中文值 ≥3 字符）；以及通用密钥赋值 `api_key`/`apikey`/`secret-key`/`access_token`/`auth_token`/`refresh_token`/`client_secret`/`api_secret`（支持 `-`/`_` 分隔与半角/全角 `:`/`=`，非空值 ≥8 字符，避免误伤短数字如 `access_token = 1234`）。**注意**：不成赋值形式的自由文本 JWT、口头 Bearer 描述不在专用正则内，避免把“密码是什么”误判为赋值。拒绝时返回 `SENSITIVE_CONTENT`，只给类别标签、绝不回显秘密原文。标签做 `trim` + NFC + 去重，最多 32 个且每个 ≤64 字符。此过滤器是纵深防御启发式规则，**不是完备的秘密识别保证**；数据库本身未加密。

### 3.1 人工数据交换与备份恢复（宿主服务 + 斜杠命令，不进模型工具表）

按“全库快照/恢复不作为普通工具暴露、导入需预览确认”的安全红线，JSON/Markdown 导出、JSON 导入、全库备份与非破坏恢复副本**只**通过宿主侧 `dreamoraData` 服务（`ctx.get('dreamoraData')`）和人工斜杠命令提供，**不注册任何新的 `dreamora_*` 模型工具**（主会话模型工具数仍为 5）。实现位于 `src/exchange.ts`（纯管理逻辑 `createDreamoraDataAdmin`）与 `src/commands.ts`（命令定义与生命周期），`src/index.ts` 在 `apply` 内 `ctx.provide('dreamoraData', dataAdmin)` 并在卸载 effect 中先 `clearPending()` 再关库。

- **宿主服务 `DreamoraDataAdmin` 接口**（除 `readImportFile`/`clearPending`/`pendingCount` 外均返回 `{ ok: true, ... } | Failure`，不抛未处理异常）：
  - `exportJson` / `exportMarkdown`：按精确 scope（`workspace` 默认 / `global` / `project`+`repoDir`）返回内容字符串；`exportJsonToFile` / `exportMarkdownToFile` 要求目标绝对路径、扩展名严格为 `.json` / `.md`、父目录已存在，且通过同目录临时文件（`mode: 0o600`）+ `linkSync` 硬链接原子发布——**目标已存在一律返回 `FILE_EXISTS` 绝不覆盖**。
  - `readImportFile`：仅接受绝对路径的 `.json` 普通文件（拒绝符号链接、目录、NUL、>64 MiB 文件），自动去 UTF-8 BOM；`previewImport` 调 Core `previewImport` 并返回 `breakdown`（`scopeMismatch` / `differentRecord` / `eventIdConflict` 三类冲突拆分）以及 `sensitiveRecords`（疑似含凭据格式的记录数，仅作警告不阻断用户主动导入本地文件）与单次预览 `token`。
  - 预览确认安全边界：token 10 分钟有效（`IMPORT_PREVIEW_TTL_MS`）、**单次使用**（确认前先删缓存条目），缓存上限 `MAX_PENDING_IMPORTS = 8` 条且总文本 ≤20,000,000 UTF-16 码元；`confirmImport` 重新解析调用方当前 scope，若工作区/项目绑定自预览后变化则返回 `IMPORT_SCOPE_CHANGED` 拒绝，并校验缓存文本 SHA-256 后才调 Core `importJson`（Core 写事务内仍重新检查冲突：只增不覆盖、本地修改与删除墓碑永远优先、同记录回导幂等不加 revision）。
  - `backupDatabase`：要求解析出调用方工作区后调 Core `store.backupTo` 做全库跨 scope 一致性快照（目标 `.sqlite` 必须尚不存在，活库不中断）；`restoreBackupCopy` 调 `MemoryStore.restoreBackup(..., { acknowledgeRollback: true })` **物化一份独立新 `.sqlite` 文件**，绝不替换或改动正在使用的活库，并在返回文案中明确警告“恢复旧快照可能重现快照后删除的记忆”。
- **6 个斜杠命令**（语法中路径用双引号包住，可选尾部 scope 参数为 `workspace`（默认）/`global`/`project "<repoDir>"`）：

  | 斜杠命令 | 输入参数 | 行为要点 |
  | --- | --- | --- |
  | `/dreamora-export-json` | `"<目标.json>" [scope...]` | 写新 JSON 文件，不覆盖已有文件 |
  | `/dreamora-export-markdown` | `"<目标.md>" [scope...]` | 写只读 Markdown 副本，不回写记忆库 |
  | `/dreamora-import-preview` | `"<源文件.json>" [scope...]` | 只读预览，输出冲突拆分、密钥警告计数与 `/dreamora-import-confirm <token>` |
  | `/dreamora-import-confirm` | `<token>` | 单次确认执行；文案同时给出“实际新增 X 条（预览预计 Y 条）” |
  | `/dreamora-backup` | `"<新备份.sqlite>"` | 全库一致性快照到新文件 |
  | `/dreamora-restore-copy` | `"<源备份.sqlite>" "<新副本.sqlite>"` | 生成独立恢复副本，不碰活库 |

- **命令层安全与生命周期**：全部 `recordInput: false`（`command/run` 事件不写入 `args`，本地路径与预览 token 不持久化进会话日志；`command/run`/`command/done` 本身是 log-only 事件，不进模型上下文）。所有 handler 经 `safeHandler` 包裹内部捕获全部异常返回 `{ kind: 'error', text }`（宿主 `CommandRuntime.execute` 遇未捕获异常会 rethrow 给 UI 调用方，故绝不向外抛）；子代理（`origin !== undefined`）调用返回 `NOT_MAIN_SESSION` 错误结果；未绑定工作区的会话返回 `SCOPE_UNAVAILABLE`。命令注册使用 `ctx.get('commands')` + `ctx.on('internal/service', ..., { global: true })` 动态跟随宿主 `commands` 服务热挂载/卸载/重挂，不硬 `inject: ['commands']`（无 `commands` 的 profile 仍可正常激活插件并使用 `dreamoraData` 服务）。运行时源码只 import `node:*`、`@dreamora/core`（构建内联）和类型级 `@deepseek-ai/*`，保持 `deps.onlyImport` 门禁与零运行时 `dependencies`。
- 错误码映射说明：`exchange.ts` 将 Core `MemoryError` 映射为无路径/堆栈的安全文案；对 `error.code` 额外做了已知 Core 错误码白名单匹配（避免测试或外部宿主传入另一份 `@dreamora/core` 实例时 `instanceof MemoryError` 失败误报为 `INTERNAL_ERROR`），文件系统/SQLite 原生错误码绝不外泄。


### 3.2 记忆中心 UI 与宿主管理 HTTP 接口（owner-only，不进模型工具表）

最小「记忆中心」为**单包双端**落地：宿主侧新增 `src/http-api.ts`，客户端侧新增 `src/client/`（`api.ts`、`MemoryCenter.tsx`、`index.ts`）。整个管理面只服务人类在浏览器里的本地操作，**不注册任何模型工具**（`dreamora_*` 工具数恒为 5），**不依赖任何模型或额外服务**。

- **宿主路由注册与生命周期**：`createDreamoraAdminRoutes(deps)` 产出 14 条 `{ path, methods: ['POST'], requestBody: 'buffered', fetch }` 路由（前缀 `ADMIN_HTTP_PATH_PREFIX = '/api/dreamora-admin'`）。`registerAdminHttpLifecycle` 用 `ctx.inject(['connection'], ...)` 软依赖官方 `ctx.connection.fetch.register`：宿主没有 `connection` 服务（如纯 `dsh-base` profile）时插件照常激活、不注册 HTTP；后续热挂载 `connection` 时自动挂上，插件卸载或配置重挂时 Cordis effect 自动把 14 条路由全部从 Connection 路由表注销（再请求返回官方 404）。可用配置项 `enableAdminHttpApi: false` 关闭整个 HTTP 面。
- **权限与调用者身份防线**：
  1. **非 owner 一律 403**：由官方 `HostConnectionService` 的共享 `/api` 分发器在调用 handler 之前判定 `peer.principal.kind !== 'owner'` → 直接返回 403 `forbidden`，handler 0 次执行（已在真实 `HostConnectionService` 上实测 10/10 路由）。
  2. **origin 绝不来自请求体**：路由忽略请求体里的 `origin` 字段，内部一律以 `origin: undefined` 调 `ScopeResolver`/`DreamoraDataAdmin`/`readAuthorizedSource`。
  3. **会话归属硬门禁**：`resolveHttpCallerSession` 在指定 `sessionId` 或回退候选会话时，只接受宿主实时会话表/代理列表中 `header.origin === undefined` 的**主会话**；传入子代理 `sessionId` 会被拒绝/回退到真实主会话，绝不以子代理身份读写。
  4. **scope 与来源检查原样复用**：`workspace` 默认仍需调用方会话被工作区认领；`source` 直接走 `readAuthorizedSource`（保留记忆存在性、`sources` 关联、工作区归属、撤权/墓碑/fork 前缀与 TOCTOU 复核）；`correct` 走 manual writer（`store.correct`），`remove` 写墓碑（`store.remove`），正文与标签复用模型工具同款 `bodyValidationError`/`prepareTags` 密钥过滤。
  5. **绝不接收浏览器传来的服务器文件路径**：JSON/Markdown 导出返回 `{ ok: true, scope, count, content, filename }` 文本，由浏览器 `Blob` + `<a download>` 本地保存；导入由前端 `<input type="file">` 读取 `file.text()` 后把文本传给 `import-preview`，确认调 `import-confirm`（复用 `DreamoraDataAdmin` 单次 10 分钟 token、`IMPORT_SCOPE_CHANGED` 复核与 Core 只增/墓碑优先事务）。全库备份 `/dreamora-backup` 与恢复副本 `/dreamora-restore-copy` **只保留在斜杠命令**，UI 仅提示文案、不开 HTTP 写盘接口。
- **请求/响应约定**：非 JSON 或非纯对象请求体返回 HTTP **400** `{ ok:false, code:'INVALID_INPUT' }`；其余到达 handler 的请求统一返回 HTTP **200** 包 JSON（业务失败为 `{ ok:false, code, message }`，意外异常收敛为 `INTERNAL_ERROR` 且无路径/堆栈）。`list` 的 `limit` 允许 **1..100（默认 50）**、`query` ≤1000 字符（与 Core `searchInput` 的 `limit ≤ 100` 上限对齐；超限返回 `INVALID_INPUT`）。`memoryView` 返回 `{ memoryId, revision, body, tags, sources: [{ kind, id }] }`（不外泄内部 `eventId` 字段）。

  | 端点（均在 `/api/dreamora-admin/` 下，仅 POST） | 请求体要点 | 成功返回要点 |
  | --- | --- | --- |
  | `overview` | `{ sessionId? }` | `{ ok:true, sessionId, workspaceDir, scopes }`（含 `当前工作区`、已绑定时 `项目范围 (<id>)`、恒含 `全局 (跨项目)`） |
  | `list` | `{ sessionId?, selector?, query?, mode?: 'substring'|'words', limit? }` | `{ ok:true, sessionId, scope, count, memories }` |
  | `create` | `{ sessionId?, selector?, body, tags? }` | `{ ok:true, memoryId, revision, ... }` |
  | `correct` | `{ sessionId?, selector?, memoryId, revision, body, tags? }` | `{ ok:true, revision }`（版本不符返回 `REVISION_CONFLICT`） |
  | `remove` | `{ sessionId?, selector?, memoryId, revision }` | `{ ok:true }`（删除写墓碑） |
  | `source` | `{ sessionId?, selector?, memoryId, sourceId }` | `readAuthorizedSource` 成功结果 `{ ok:true, text, sessionId, seq }` |
  | `export-json` / `export-markdown` | `{ sessionId?, selector? }` | `{ ok:true, scope, count, content, filename }`（`.json` / `.md`） |
  | `import-preview` | `{ sessionId?, selector?, text }` | 预览冲突拆分、`sensitiveRecords` 警告计数与单次 `token` |
  | `import-confirm` | `{ sessionId?, token }` | `{ ok:true, ... }`（token 单次使用） |
| `config-get` | `{ sessionId? }` | `{ ok:true, values（不含 openaiApiKey）, defaults, revision, writable, configFilePath, openaiApiKeyConfigured, openaiApiKeyEnvSet, liveKeys, reloadKeys, automation }` |
| `config-update` | `{ sessionId?, patch, expectedRevision? }` | `{ ok:true, applied:'live'|'reload', message, backupPath? }`（乐观锁冲突 `CONFIG_CONFLICT`） |
| `model-options` | `{ sessionId?, mode:'host'|'openai', provider?, baseUrl?, apiKey? }` | `{ ok:true, providers?, models, message }`（只拉模型目录，不发模型生成请求；草稿 `apiKey` 仅内存临时用且不落盘、不回显） |
| `model-test` | `{ sessionId?, mode:'host'|'openai', provider?, model?, baseUrl?, apiKey?, reasoningEffort? }` | **仅用户手动点击触发一次极小补全（`maxTokens:32`）**；返回 `{ ok:true, provider, model, sample, usage, message }`，失败错误脱敏 |

- **记忆中心「插件设置」页（`src/client/SettingsPanel.tsx` + `src/admin-config.ts`）**：记忆中心顶栏分为「记忆管理 / 插件设置」两个标签。设置页覆盖全部 28 个配置项：23 个 `.volatile()` 实时热更新（改参数立即生效、不重挂插件 fiber），5 个结构项（`databasePath`、`enableProjectScope`、`enableAdminHttpApi`、`autoExtract`、`autoRecall`）变化时写入 profile `cordis.patch.yml` 并由 Cordis Loader 自动重挂本插件 fiber（HTTP 路由随 effect 自动注销重挂）。保存通过 `ctx.get('configEditor').edit(entry, change)` 走 YAML AST 原地修改（保留其他插件注释与 `!!js` 表达式，写前 `resolveConfig` 预检、SHA-256 配置哈希乐观锁 `expectedRevision`、写前自动备份到 `%LOCALAPPDATA%\Dreamora\config-backups`）。新增 3 个配置：`openaiApiKey`（`role:'secret'` 直填密钥，优先于环境变量，任何接口不回传明文；清除传 `""` 或 `null`）、`reasoningEffort`（思考深度：预设 `none/minimal/low/medium/high/xhigh/max` 或自填 ≤32 位字母数字 `._-`，空串不发送；宿主源传入 `reasoningEffort`，OpenAI 兼容源写入请求体 `reasoning_effort`）、`openaiExtraHeaders`（多行 `Header: Value` 文本，≤16 条，禁 `Authorization`/`Content-Type`/`Host`/`Content-Length`）。设置页还提供：宿主 provider/model 列表拉取、OpenAI `/models` 目录拉取（支持保存前草稿 Key 临时拉取）、宿主/接口分开的「测试连接（调用 1 次模型）」按钮。
- **客户端（`src/client/`）**：`export const inject = ['slots']`。在 `ctx.effect` 内经 `ctx.slots.inject('main', ...)` 注册 `{ name: 'main', key: 'dreamora', inject: () => ({}) }` 面板，经 `ctx.slots.inject('sidebar.panellist', ...)` 注册 `{ name: 'sidebar.panellist', id: 'dreamora', order: 15, label: '记忆中心' }` 导航项（内联 SVG 图标 `DreamoraIcon`），effect 清理按先导航后面板顺序调用官方 `dispose` 函数。UI 功能：范围切换按钮（工作区/项目/全局）、中文检索（substring/words）、新建、编辑（带 `revision` 乐观锁，遇 `REVISION_CONFLICT` 提示中文冲突文案并刷新列表）、删除二次确认、来源折叠查看（原话或撤权提示）、导入文件选择 → 预览冲突/敏感警告 → 确认导入、JSON/Markdown 导出 Blob 下载。样式只用 React 内联 `style` 引用 DSH 主题 CSS 变量（带 fallback 色值），不依赖 CSS loader 或外部图标库。网络请求优先走宿主 `globalThis.__DSH_TRANSPORT__?.fetch`（不存在则回退全局 `fetch`），相对 `document.baseURI` 拼 `/api/dreamora-admin/<ep>`。

## 4. 来源查阅与撤权（`readAuthorizedSource`）

来源 locator 格式为 `dsh-session://<encodeURIComponent(sessionId)>/<seq>`。解析器严格拒绝非规范编码（如 `%2F`、`%2E`、多余斜杠、query/fragment）、前导零序号和超出 safe integer 的值，非法格式返回 `INVALID_LOCATOR`。

每次 `dreamora_source` 按顺序执行以下检查，任一步失败立即返回且不携带 `text`：

1. 主会话校验（`NOT_MAIN_SESSION`）与 `sourceId` locator 解析（`INVALID_LOCATOR`）。
2. 解析当前调用方 scope（`scope` 失败原码返回）；在**该精确 scope** 内 `store.get(scope, memoryId)`：记忆不存在或不在此 scope 返回 `NOT_FOUND`（不会为越权 memoryId 发起 `readEvent`）。
3. 检查 `memory.sources` 中存在 `kind === 'message'` 且 `id === sourceId` 的关联项：未关联返回 `SOURCE_NOT_LINKED`（同样不发起 `readEvent`）。
4. 解析 locator 中的 `sessionId` 与 `seq`，取消信号已触发则返回 `ABORTED`；调用 `sessionQuery.readEvent`（宿主抛错、会话已删除或拒绝访问一律归为 `SOURCE_REVOKED`）。返回窗口必须满足：`window.session.origin === undefined`、`seq >= window.inheritedEventCount`、`target` 事件为 `user/message` 且 `source.kind === 'user'`、无 `form`，且来源会话当前仍被 `workspaceRegistry.resolveBySession` 认领并归属于与**调用方相同的工作区 ID**。工作区已删除、会话已迁移到别的工作区、来源属于子会话/fork 前缀/非真人注入，统一返回 `SOURCE_REVOKED`。
5. **异步后二次复核（防 TOCTOU）**：`await readEvent` 返回后再次检查取消信号、当前调用方工作区归属和来源会话工作区归属、来源窗口 `origin`/`inheritedEventCount`，防止读取等待期间发生的撤权穿透。测试覆盖了在 `readEvent` 内部 `await` 后迁移来源会话归属的竞态（只调用一次 `readEvent` 且正文零泄露）。

行为区分：来源撤权后，`dreamora_source` 返回拒绝（如 `SOURCE_REVOKED`），**已保存的记忆正文本身仍保留**，除非用户或主智能体显式 `dreamora_forget`（本轮契约取舍，避免自动级联清空用户明确写入的记忆；后续产品化可再评估策略）。错误文案不暴露宿主磁盘路径或底层异常细节。

## 5. 规则前缀采集

插件在 `session/event`（`{ global: true }`）上做轻量同步监听：

- 仅处理主会话（`origin === undefined`）且 `seq >= inheritedEventCount` 的非继承 `user/message`，且 `source.kind === 'user'`、无 `form`；拼接 text 块得到文本。
- 文本去除首尾空白后匹配 `config.capturePrefixes` 中任一前缀；默认 `['记住：', '记一下：']`，最多 32 个前缀、每个 trim 后 1..32 字符（去重保序）。剥掉前缀后正文必须非空且不超过 `maxBodyChars`（默认 `1000`，允许 `1..2000` 整数），并通过第 3 节的敏感词/格式校验。
- 命中后写入**当前会话所属工作区的 `workspace` scope**（不自动写 `project` 或 `global`；当前会话解析不到工作区则跳过本次采集，不报错给会话循环）。
- 幂等：`memoryId` 与 `eventId` 由 `sha256` 摘要按固定盐值从 `(sessionId, seq, workspaceScopeId)` 生成确定性 UUID（v5/variant 位）。同一条会话事件重放时 Core 只返回重放确认、不重复建卡；`EVENT_CONFLICT`、墓碑或 `DATABASE_BUSY` 等异常被捕获忽略（best-effort），不中断宿主会话事件派发。
- 不保存候选拒绝原因或拒绝样本正文，不做历史回扫；`lastUserSeq` 内存表仅记录最近真人消息序号（最多保留 2000 个会话 ID，超出淘汰最旧键），供 `dreamora_save` 挂来源，插件卸载时清空并 `store.close()`。

## 6. 配置项（Schemastery `Config`）

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `databasePath` | `''` | 空字符串走 `MemoryStore.openDefault()`（系统用户数据目录 `Dreamora/memory.sqlite`）；非空必须是绝对 `.sqlite` 路径（无首尾空白或 NUL），父目录自动 `mkdirSync(recursive: true)`。绑定文件放在同一目录。 |
| `capturePrefixes` | `['记住：', '记一下：']` | 规则采集前缀数组，≤32 项，每项 trim 后 1..32 字符。 |
| `maxBodyChars` | `1000` | 规则采集正文最大 UTF-16 码元数，整数 `1..2000`（工具写入始终遵循 Core 的 `2000` 上限）。 |
| `enableProjectScope` | `true` | 设为 `false` 时所有 `project` scope 请求返回 `PROJECT_SCOPE_DISABLED`，不会读取或修改绑定文件。 |
）；调用时读取，Key 不入库、不写日志。非回环请求缺 Key 抛 `MODEL_CREDENTIAL_MISSING` 不发包（回环且 `allowLoopbackNoAuth` 才允许无 Key）。 |
| `localOnlyWorkspaceIds` | `[]` | 本地限定工作区 ID 白名单（≤64 项，每项 trim 后 1..128 字符）：这些工作区的新用户消息**在入队前拒绝**，绝不进入 host 或 openai 后台模型请求。 |
| `rateLimitPerMinute` | `6` | 60 秒滑动窗口后台模型调用上限（整数 1..120）；单并发执行，超限立即拒绝并返回 `retryAfterMs`（不睡眠占坑，也不发给模型）。 |
| `budgetUsd` | `0` | 后台模型调用可选美元预算上限（有限数 0..1,000,000；`0` 表示不设预算门）。开启后 80% 报警标记 `budgetWarning80`，达到 100% 暂停计费后台任务；若无法可靠估价（用量未知或单价 ≤0）自动以 `cost-unknown` 暂停且估算费用报 `null` 不报 `$0`。 |
| `inputPricePerMillion` / `outputPricePerMillion` | `0` / `0` | 每百万 input/output token 价格（有限数 0..100,000）；任一 ≤0 视为「单价未知」而非免费（预算模式下触发未知费用保护）。 |
| `extractionMinChars` | `12` | 触发后台抽取的正文最小字符数（整数 1..500）；低于此或纯推进词（如「继续」）本地跳过。 |
| `extractionDebounceMs` | `2000` | 后台抽取入队防抖毫秒数（整数 0..60000），合并同一会话短促连续消息为一批。 |
| `extractionTimeoutMs` | `30000` | 单次后台抽取模型请求超时毫秒数（整数 1000..300000）。 |
| `extractionMaxOutputTokens` | `1500` | 后台抽取单次最大输出 token 数（整数 64..8000），经 `prepareCall` / `max_tokens` 下发。 |
| `autoRecallMaxItems` | `5` | 单次自动召回最多注入的记忆条数（整数 1..20），绝不超量注入。 |
| `autoRecallMaxChars` | `1600` | 单次自动召回正文+标签估算字符预算（整数 100..8000）；超出预算的候选整条跳过，绝不截断条件或否定。 |
| `autoRecallTimeoutMs` | `150` | 自动召回本地等待时间预算毫秒数（整数 20..5000）；超时本轮正常回答、不带入迟到结果。 |
| `autoRecallGlobal` | `false` | 默认 false 仅召回当前工作区（跨工作区召回关闭）；显式设 true 才额外搜索全局 scope。 |

## 7. 已验证与未验证清单

### 已通过（Windows，Node v26.15.1）

- 根目录 `pnpm run typecheck` 通过（共 5 步 `tsc`：Core 源码声明、Core 测试 `checkJs`、适配器宿主源码声明、适配器测试 `checkJs`、客户端 `tsconfig.client.json` 严格检查 `src/client/**/*.ts(x)`，含 `checkJs` 零错误；第三方 `.d.ts` 内部检查通过 `skipLibCheck: true` 跳过）。
- Core 原有 35 项测试：**34 通过、0 失败、1 跳过**（POSIX 文件权限用例在 Windows 预期跳过）。
- **最新适配器测试总数（2026-12-30，以此为准）：15 个测试文件共 89 项，89 通过、0 失败、0 跳过**（在早期套件基础上新增 `admin-config.test.mjs`、`settings-ui.test.mjs`、`save-capture-regression.test.mjs`、`ui-v5-monitor.test.mjs` 及扩充后的 `http-api.test.mjs` 14 路由与 `memorySummary` 测试；宿主/测试/客户端三套 `tsc` 全 0 错误；真实 Desktop profile CDP 验收通过且 0 付费模型调用）。下方逐文件条目为早期 alpha.1/alpha.2 历史测试明细，保留作追溯参考：
- 历史基线（alpha.2 收口时 11 个测试文件共 63 项，已被上方 89 项全过取代）：
  - `security-locator.test.mjs`（5 项）：秘密过滤（含全角/半角分隔符与误报规避）、Core 长度/标签边界、locator 严格解析、真人消息过滤、确定性 UUID 与配置校验。
  - `scope-bindings.test.mjs`（2 项）：workspace 只认 `resolveBySession` 归属、删除重建不复用、global 显式且要求主会话归属；project UUID 绑定、越界拒绝、跨工作区隔离、Core store 层隔离、损坏绑定文件只隔离 project。
  - `source-revocation.test.mjs`（4 项）：基线可读与未关联不调 `readEvent`；来源工作区删除/global 跨工作区拒绝/会话迁移/会话删除/调用方工作区删除全部 fail-closed 且不泄露 `secret-host-path`；子智能体、fork 继承前缀、`form` 注入等全部拒绝；`readEvent` 异步等待期间撤权的 TOCTOU 复核拦截。
  - `host-integration.test.mjs`（3 项）：前两项在**真实 `new Context()` + 真实 `ToolsService` + 真实 `@deepseek-ai/dsh-tool-registry-native` 根 + 真实 `createScope` 与 `ctx.tools.execute` 管线 + 真实磁盘临时 SQLite** 上验证：5 个工具对主会话可见、对 `origin` 非空子会话通过真实 `restrict` 不可见且 `execute` 被拒、非 Dreamora 插件工具完全不受影响；规则前缀采集与幂等/忽略规则、跨会话同工作区共享、跨工作区不可见、来源原文读取与来源会话删除后 `SOURCE_REVOKED`、project 工具全链路增查改删与乐观锁冲突、秘密拒绝、调用方工作区解绑后全部 `SCOPE_UNAVAILABLE`；第三项验证在不挂载 `workspaceRegistry` / `sessionQuery` 时插件仍正常激活、scope 操作 fail-closed 返回 `SCOPE_UNAVAILABLE`、规则采集安全跳过，之后依次热挂载两服务，检索/写入和来源读取分别即时恢复且不回补缺席期间的消息。
  - `data-exchange.test.mjs`（8 项，新增）：5 个工具 `scope` 描述收紧契约；命令分词/scope 参数解析与畸形输入拒绝；JSON 导出→预览→确认到全新库保留 scope/revision/来源且不重复；本地更正与删除墓碑优先于旧导入、跨 scope 导入 0 插入；token 过期与单次性、预览后跨工作区迁移拒绝、坏 JSON 拒绝、密钥警告计数；文件导出防覆盖/扩展名/符号链接/>64 MiB 拒绝；备份与非破坏恢复副本不改动活库；在真实 Cordis `new Context()` + 官方 `CommandRuntime`（`ctx.plugin` 挂载）上验证 `dreamoraData` 服务、命令热挂载/卸载/重挂、`recordInput: false`、子代理拒绝与斜杠全流程、模型工具表零新增。


  - `http-api.test.mjs`（9 项）：10 条路由表与非法 JSON 体 HTTP 400；overview 三种 scope 与无会话失败；子代理 `sessionId` 拒绝/回退主会话与 `origin` 伪造忽略；CRUD + 中文 substring/words 搜索（`words` 只匹配正文词不含标签）+ manual correct 阻断旧 automatic `store.update`（`REVISION_CONFLICT`）+ remove 墓碑防复活；正文 PEM 密钥与单行 token 标签 `SENSITIVE_CONTENT`、超长正文与 `limit: 9999` 返回 `INVALID_INPUT`；跨工作区 memoryId 更正返回 `NOT_FOUND`；`source` 逐字回读 + 未关联 locator 拒绝 + 工作区迁移后 `SOURCE_REVOKED`；HTTP JSON 导出与 global 导入预览/确认单次 token（确认后二次确认失败、确认前 `pendingCount() === 1`）；`registerAdminHttpLifecycle` 挂载/无 connection 容错/关闭接口。
  - `client-ui.test.mjs`（5 项）：`package.json` `./client`/`dsh.client`/零运行时 dependencies 契约；在 Node `vm`（补传 `URL`/`Response`/`Blob` 等浏览器全局）中加载真实 `dist/client.js`，断言模块 id 为包名、外部 require 仅 `react` 与 `react/jsx-runtime`、`apply` 注册 `main` 与 `sidebar.panellist` 两槽且清理按逆序调用；`parseTagText`/`formatTagText`（中英文逗号分割去重）；`createApiClient` 端点映射（含 `export-markdown` 选 `export-markdown` 端点）与网络异常映射 `HTTP_ERROR`；`react-dom/server` SSR 渲染 `MemoryCenterView`（`<script>` 正文被 HTML 转义防 XSS、来源原话/错误、编辑、删除确认、导入预览精确显示 Core 字段 `wouldInsert`/`unchanged`/`conflicts.length` 与敏感警告齐全）、空态文案与 SVG 图标。
  - `host-migration.test.mjs`（1 项，新增）：**宿主组合根迁移失败保留旧库**。在真实 `new Context()` + 真实 `ToolsService` + 真实 `@deepseek-ai/dsh-tool-registry-native` 根上挂载打包产物 `../dist/index.js`，先用 Core `MemoryStore` 造真实 v4 库再重建为 v3 格式（`user_version=3`、删 `memory_search`，播种 2 create + 1 correct + 1 tombstone 共 4 条 `memory_events`，活跃记忆 `revision=2` 带 manual source）。Phase 1 注入故障：临时 hook `DatabaseSync.prototype.exec`，在 `PRAGMA user_version = 4`（事务内）抛错（测试 `finally` 立即恢复原方法），通过真实 `ctx.plugin` 挂载插件并 `await Promise.resolve(fiber).catch(() => {})`：断言故障确实在迁移事务内触发、插件 fiber **非 ACTIVE**（状态为 `FAILED=3` 或自动清理中的 `4/5`），`tools` 中 0 个 `dreamora_*` 工具泄漏、`dreamoraData` 服务未注册；dispose 根上下文后只读查 SQLite 确认无残留 `-journal` 热回滚日志文件、`user_version` 仍为 **3**、`memory_search` 表不存在（DDL 已事务回滚）、正文与 `revision=2` 未变、`memory_events` 仍为 **4** 行，且目录中**恰好生成 1 个** `.pre-v3-<id>.sqlite` 快照（快照内 `user_version=3` 且 4 条事件完整）。Phase 2 撤销故障注入，在同一数据库文件上用全新 Cordis `Context` 重新挂载宿主管线与插件：新 fiber 进入 **ACTIVE（state=2）**、5 个 `dreamora_*` 工具与 `dreamoraData` 正常挂载，随后 `MemoryStore.open` 正常打开（证明已迁移至当前 v4 格式）；校验记忆正文、revision 2、manual source、中文搜索 `酒肆与灯笼` 命中正常、已删墓碑未复活，且目录中 `.pre-v3-` 快照变为 **2 个**（每次尝试迁移前均留独立快照）。
  - `model-source-guard.test.mjs`（8 项，alpha.2 新增）：OpenAI URL 安全门禁（非回环禁 http、拒内嵌账密、路径规范化）；SSE/JSON 解析（缺失 usage 返回 null 不报 0、中文增量拼接、坏 JSON 拒收）；**在真实本机 `127.0.0.1` 临时 HTTP 服务上实测** OpenAI 兼容源（环境变量读取 Bearer 头、流式 SSE 拼装、401→`MODEL_AUTH_FAILED`、429+`retry-after`→`MODEL_RATE_LIMITED`、500→`MODEL_PROVIDER_ERROR`、超时→`MODEL_TIMEOUT`、缺 Key 不发任何 HTTP 包）；host 源经 `prepareCall` 单次调用不带工具、缺 usage 返 null、空显式路由回退会话模型、auth finish error 映射；`resolveConfig` alpha.2 默认全关与非法组合拒收；`ModelGovernor` 并发 5 请求严格串行（maxActive=1）与 60s 滑窗限流；用量未知时 `estimatedCostUsd === null` 且在预算门内暂停后续模型调用；80% 预算报警、100% 硬上限与出队前实时撤权拦截。
  - `auto-extract-recall.test.mjs`（13 项，alpha.2 新增，基于真实 Core `MemoryStore` + 真实 `ScopeResolver`）：无前缀自然语言后台抽取落库且 locator 绑定真实消息 seq（不信模型自造 locator）；零结果不报错、纯「继续」/短词/密钥/子智能体消息在本地拦截且 **0 次模型调用**；非 JSON 输出/候选含密钥/超长候选被拒而安全候选保留；活正文去重与 Core tombstone 不可复活（含 `computeAutoMemoryId` 命中 tombstone 抛 `EVENT_CONFLICT` 验证）；**规格 §10 删除在飞写回测试**：模型请求挂起期间用户删除，模型返回后候选 0 落库（epoch + 哈希阻断）；模型期间来源会话撤权（`readEvent` 失败）阻断落库；`localOnly` scope 0 模型调用；`dispose` 同步 abort 在飞请求 signal。召回部分验证工作区注入与子代理/跨工作区/global 隔离、**纯中文无英文词自然提问也能通过关键词重叠召回**、surface digest 去重与压缩挤出 surface 后恢复、revision 更新注入新正文、超长条目整条跳过不截否定、`</system-reminder>` 转义（防闭合标签注入——测试过程中真抓到并修复了漏调用转义函数的 bug）、超时原样放行聊天 prompt 并计 `timeouts`。
  - `automation-host.test.mjs`（5 项，alpha.2 新增，真实 Cordis 插件挂载 + 真实 waterfall）：默认配置下 `dreamoraAutomation` 服务存在且 `autoExtractMode === 'off'`、非前缀消息 0 落库（保持 alpha.1 行为）；`autoExtract: 'host'` 挂载假宿主 `llm` 服务后经真实 `session/event` 完成自然语言抽取落库、来源 locator 正确、`localOnlyWorkspaceIds` 工作区消息 0 外发；假宿主模型流返回 auth error 时自动暂停后续后台尝试（模型调用次数停在 1）而本地 `dreamora_search` 工具照常可用；`autoRecall: true` 经**真实 Cordis scoped `agent/pre-step` waterfall** 注入预置记忆且 **0 次模型调用**、子智能体 scope waterfall 不注入。

### 真实 DSH 隔离 profile 冒烟（`0.4.0-rc.1` 与 `0.4.0-rc.2` 均已验证）

运行方式（需已安装全局 `@deepseek-ai/dsh@0.4.0-rc.1` 或 `0.4.0-rc.2`，脚本断言 `0.4.x` 运行时；默认从 `%APPDATA%\\npm\\node_modules\\@deepseek-ai\\dsh\\package.json` 定位，或用环境变量 `DSH_INSTALL_ANCHOR=<.../package.json>` 指定）：

```powershell
pnpm run smoke:dsh          # 等价于 pnpm run build && node scripts/smoke-dsh-profile.mjs（5 场景组合根冒烟）
pnpm run smoke:web-browser  # 等价于 pnpm run build && node scripts/smoke-dsh-web-browser.mjs（完整 dsh-web-app + 无头 Edge 浏览器 E2E）
pnpm run smoke:alpha2       # 等价于 pnpm run build && node scripts/smoke-dsh-auto-alpha2.mjs（alpha.2 自动抽取+召回真实 agent 循环离线冒烟，假模型零付费）
```

- **官方装载链路**：用官方 `initProfile` 在临时 `$DSH_HOME/profiles/<name>` 创建 profile（`dsh.profile.bundles = ['@deepseek-ai/dsh-base', '@dreamora/dsh-plugin']`），以 Windows 目录联接（junction）把 `node_modules/@dreamora/dsh-plugin` 指向本包（等同官方 `linkedRoots` 本地 link 机制，无需管理员权限、不触发 pnpm 安装）；验证官方 `loadProfile` 读取包内 `dsh.bundle.patch`（`cordis.patch.yml`）且 `skippedBundles = []`（`engines.dsh` 对 `0.4.0-rc.1` 兼容门槛通过）。profile 用户层 `cordis.patch.yml` 按 `id: dreamora` 覆盖 `config.databasePath` 到临时目录，验证补丁层覆盖顺序。命令行 `--patch` 层用 `overlayPaths` 注入（禁 `session-title-llm`、`auxiliary-model-*`、`session-telemetry-otel`、`hmr`、联网/子智能体生成工具等）。
- **真进程组合根结果**：`ws` / `bare` / `ws-reboot` 3 次子进程启动（均通过官方 `boot` + `loader.await()` + `auditStartupEntries`）：① `ws`（`dsh-base` + 官方 `workspace` 行 `@deepseek-ai/dsh-workspace`）**43 项检查通过**，`dreamora` loader 条目 fiber state = ACTIVE（与全部活跃 fiber 众数一致，state=2），主会话可见 24 个工具（5 个 `dreamora_*` + 19 个官方工具）；② `bare`（纯 `dsh-base`，无 `workspaceRegistry`）**12 项检查通过**，插件正常激活，5 工具全部注册，scope 调用 fail-closed 返回 `SCOPE_UNAVAILABLE`，规则采集安全空跑，子智能体仍被 mask；③ `ws-reboot`（关掉第①个进程后用同一临时 `DSH_HOME` 与 SQLite 文件重启）**跨进程持久化检查通过**。各次启动均约 4 秒，**网络尝试均为 0**，根上下文均可正常 dispose 不挂死。
- **真对象与真事件链路确认**：真实 `WorkspaceRegistry.create/attachSession/detachSession/resolveBySession/get` 与 `environments.mainDirectory` 签名完全匹配；真实 `ctx.agents.create`（`agent-loop` 工厂）创建的 `Agent` 满足 `scopeOf(agent.ctx) === agent`（官方 `ReactLoopAgent` 即 `createScope(loopCtx, this)`），真实 `agent/created`（serial、scoped 派发）配合 `{ global: true }` 监听能把子智能体的 5 个 `dreamora_*` 全部屏蔽，同时保留官方工具（如 `job_output`）可见。在 `origin: 'subagent'` 会话上即使把会话 `attachSession` 到同一工作区，其 `记住：` 消息也不会被采集。
- **真实事件与来源撤权确认**：直接 `session.append('user/message', createUserMessage(...), { surfaceOp: 'append' })`（不驱动模型循环）触发官方 `session/event`（参数为 `(session, event)`）完成规则采集与 `lastUserSeq` 更新；`dreamora_source` 通过真实 `sessionQuery.readEvent`（官方默认 `openAt: 'never'`）读到逐字原文；跨工作区查不到记忆且读来源返回 `NOT_FOUND`；真实 `ws.detachSession(源会话)` 后来源读取立即变为 `SOURCE_REVOKED`（不泄露正文），重新 `attachSession` 后立即恢复；销毁源 live Agent 句柄后仍可读持久化来源；**跨进程重启后，上一进程的会话已不在内存中，仍能从持久化会话数据读回逐字原话**；非 `user` `source.kind`（`form` 注入）不被采集；含 `api_key`/`access_token` 赋值的正文与 `记住：` 前缀消息均被 `SENSITIVE_CONTENT` 规则拒绝。
- **真实 fork 继承前缀端到端验收（真 Session store，0 模型调用，5 项新增检查全过）**：完全按官方 `SessionController.forkSession` 顺序执行 `ctx.sessionQuery.observeSession(sourceSessionId)` → `obs.data.fork(childId, { at: cutSeq, meta: {} })` → `ctx.agents.createFromData(childData)` → `ws.attachSession(childId)`（不驱动 agent loop，只切在一个干净真人 `user/message` 事件上）：
  1. 切点前 `记住：fork切点前基线记忆...` 在源会话只入库 1 次；fork 子会话 `header.origin === undefined`（普通主会话）、`header.isSeeded === true`、`inheritedEventCount === cutSeq + 1`（实测 `cutSeq=7`、`inheritedEventCount=8`），且 5 个 `dreamora_*` 主会话工具在 fork 中保持可见（不被子代理 mask）。
  2. fork seed 重放**不会**让规则采集重复入库切点前的 `记住：` 消息（工作区检索该正文仍只有 1 条）；也**不会污染 `lastUserSeq`**——fork 建立后未发任何新用户消息就调 `dreamora_save`，所挂来源中没有任何指向 fork 继承前缀的消息 locator。
  3. 显式向 `dreamora_source` 传 fork 继承前缀 locator（`seq = cutSeq`）被拒且不泄露前缀正文；进一步直接调用导出的 `readAuthorizedSource`（只桩掉 `store.get` 的已关联来源行以越过第 70 行链接检查，`workspaces` 与 `sessionQuery` 均为真实宿主服务）：先用真实 `sessionQuery.readEvent({ sessionId: forkId, seq: cutSeq })` 证明该位置**确实是可读的真人 `user/message`** 且 `window.inheritedEventCount === cutSeq + 1`，随后 `readAuthorizedSource` 精确命中 `seq < window.inheritedEventCount` 守卫返回 `SOURCE_REVOKED` 且零文本泄漏。
  4. 切点后（`seq >= inheritedEventCount`）在 fork 中 append 的真人 `记住：` 消息**正常被采集**进同一工作区 scope（`inheritedEventCount` 过滤不会误伤 fork 自身的新消息）；在 fork 里 `dreamora_save` 自动关联切点后 `seq` 的 fork 来源 locator，并由另一主会话用 `dreamora_source` 经真实 `sessionQuery.readEvent` 读回逐字原文。
  5. dispose 掉 fork 的 live Agent 句柄后，该切点后来源仍能从持久化 seeded fork 会话数据经 `sessionQuery` 读回逐字原文。
- **切在未结束/被中断 turn 中间的 fork 边界（2026-12-29 补测，5 项检查全过，0 模型调用、绝不手动 `flush()`）**：在源会话真实 Session store 手工追加 `turn/start` → `step/start` → 真人 `记住：...` 消息 → 带未应答 `tool-call` 的 `assistant/message`（按官方中断形状带 `interrupted: true, stream: []`；若漏传 `stream`，官方 `session-stats` 投影的 `assistantStreamFirstTokenTime` 会因 `stream` 为 undefined 抛错，导致 `sessionQuery.observeSession` 投影失败），使 turn 保持开放（无 `step/end`/`turn/end`）。通过官方 `observeSession` → `obs.data.fork(childId, { at, meta: {} })`（对 `INVALID_BOUNDARY` 短轮询等待官方持久化落盘满足 `at < persistedEventCount`）→ `createFromData` → `ws.attachSession` 验证：
  1. **切 A 在开放 turn 末尾（未应答工具调用之后）**：`inheritedEventCount === openTailCutSeq + 1`，`session/end-seed` 位于 `seq === inheritedEventCount`，其后紧接官方 `openTurnClosers` 合成的 `tool/result`（`role: 'tool'`、`isError: true`、`toolCallId` 匹配）+ `step/end` + `turn/end`（`data.reason.kind === 'forked'`），这些合成收尾事件均位于 `seq > inheritedEventCount`，且 `seq >= inheritedEventCount` 区间**没有任何合成 `user/message`**。
  2. 切点前那条位于开放 turn 内的 `记住：` 消息在源会话已采集过一次，fork A seed 重放**不重复采集**（workspace 搜索正文仍恰好 1 条），也不污染 fork A 的 `lastUserSeq`（无新真人消息前调用 `dreamora_save` 不挂任何指向 fork 前缀的 locator）。显式传入继承前缀 locator 调 `dreamora_source` 返回 `ok: false` 且零前缀原文泄漏。
  3. fork A 内切点后（`seq >= inheritedEventCount`）新发真人 `记住：` 消息正常规则采集并自动关联其切点后 locator，通过 `dreamora_source` 逐字回读原文；关闭 fork A 活句柄后正常释放。
  4. **切 B 在同一开放 turn 更早位置（`step/start` 之后、该 `user/message` 之前）**：切点落在 `openStepStartSeq`，`inheritedEventCount === openStepStartSeq + 1`；切点后的那条 `user/message` **完全不出现在 fork B 的 seed 事件中**（事件列表与序列化文本均不含该消息正文），因此也不会被 fork B 规则采集；无工具调用的开放 step 只由合成 `step/end` + `turn/end(forked)` 收尾。测试结束在源会话 `finally` 中补 `step/end` + `turn/end`（`reason: { kind: 'interrupted' }`）闭合源开放 turn，后续 `ws-reboot` 重启正常通过。
- **冒烟发现并修复的真实缺陷**：①原先硬 `inject = ['tools', 'workspaceRegistry', 'sessionQuery']` 会在无 `workspaceRegistry` 的 profile 卡死，已改为 `inject = ['tools']` + 动态 `ctx.get`；②原 `security.ts` 漏掉 `api_key = ...`/`access_token = ...` 通用密钥赋值（曾让 16 位 `sk-` 值落库），已补 `credential-assignment` 正则并加正负例单测与自动采集拒写验证。
- **真机人工数据交换冒烟（新增 `ws` 8 项 + `bare` 1 项检查全过，0 模型调用）**：`ws` 中验证 `dreamoraData` Cordis 服务挂载与官方 `commands` 服务上恰好 6 个 `dreamora-*` 命令、模型 `dreamora_*` 工具数仍为 5；真 Session store 上执行 `/dreamora-export-json` 写出新文件并产生 `command/run`+`command/done`（`data.args === undefined`，即 `recordInput: false` 生效）且该事件不进入模型上下文；重复导出返回 `FILE_EXISTS`；完整 `/dreamora-import-preview` → `/dreamora-import-confirm` 回导幂等与本地删除墓碑保护、跨 scope 冲突 0 插入、过期 token 拒绝；子代理执行导出命令得到 `NOT_MAIN_SESSION` 错误结果且不抛异常、不落盘；Markdown 导出不回写；`/dreamora-backup` + `/dreamora-restore-copy` 产出非空校验快照且活库不变、坏目标目录干净失败。`bare` 中验证 `dreamoraData.exportJson` 与斜杠导出均 fail-closed 返回 `SCOPE_UNAVAILABLE` 且不生成文件。
- 打包产物直测说明：10 个宿主/引擎测试文件（58 项测试）只 import 打包后的 `../dist/index.js`（含 `host-migration` 在内直接验证打包产物内的迁移快照/DDL 回滚代码）；`client-ui.test.mjs` 的 5 项直接加载打包后的 `dist/client.js` 并 SSR 渲染导出的组件。因此每次 `pnpm test` 同时验证宿主与客户端两份 tsdown 产物与源码契约一致。


- **第 5 个真机组合根场景 `web`（20 项检查全过，0 模型调用，0 网络尝试）**：使用独立临时 `dsh-home-web`、独立 `db-web` 与独立 profile `dreamora-smoke-web`，在真实组合根 `boot` 完成后先断言插件已 ACTIVE，再后挂载**真实官方** `HostConnectionService`（`ctx.plugin(connMod, {})`）验证我们的 `ctx.inject(['connection'])` 动态注册生效：
  1. 10 条路由在 `connection` 后挂载时全部自动注册（首次 `overview` 即 HTTP 200）。
  2. **真实 `HostConnectionService` 权限门禁**：用官方 `createSharedFetchHandler('/api')` 分别以 `createPeer({ principal: { kind: 'viewer' } })` 请求全部 10 条路由均返回 **403 `forbidden`**（非 owner 在 handler 前被拦）；对仅支持 POST 的 `list` 发 `GET` 返回官方 **404**（方法门禁）。
  3. 传入子代理 `sessionId` 与伪造 `origin: 'subagent'` 时 `overview` 解析出的调用方 sessionId **不等于子代理会话**（回退到主会话），scope 列表含 `workspace` 与 `global`。
  4. 经真实 Connection handler 完成本地 create → 中文 query 检索命中 → correct 升 revision 1→2 → 旧 revision 1 更正返回 `REVISION_CONFLICT` → 密钥正文 `SENSITIVE_CONTENT`；另一工作区 `list` 查不到该条且跨工作区更正返回 `ok:false`；模型 `dreamora_*` 工具数仍恒为 5。
  5. 规则前缀采集的真实用户消息产生带 `locator` 的记忆，经 HTTP `source` 返回**逐字原文**；HTTP `export-json` → `import-preview`（global scope）→ `import-confirm` 导入成功，同 token 二次 confirm 失败（单次性由真实路由保证）。
  6. **真实官方 `ClientModuleRegistry`**（`ctx.plugin(ClientModuleRegistry)`）：自动扫描 loader 条目并识别本包 `dsh.client` 声明，`clientPath('@dreamora/dsh-plugin')` 精确解析到 `dist/client.js`；`graph()` 的 `@dreamora/dsh-plugin` 行带 `url: 'plugins/??@dreamora/dsh-plugin/client.js&rev=<hash>'`（文档相对 URL）与全部 3 个 `dsh.client.inject` 包名；用 `fetchBundle` 请求该 bundle 返回 HTTP **200**、`content-type: text/javascript; charset=utf-8`、组合脚本正文 **36,724 B**（含 `window.__ModuleLoader__.load`、模块 id 与外部 `require("react")`），`POST` 请求返回 **405**。
  7. **卸载即注销**：dispose 掉 `dreamora` loader 条目 fiber 后，10 条 `/api/dreamora-admin/*` 路由经真实 Connection 分发器全部返回 **404**，`dreamoraData` 服务同时移除；`sessionPersistence-jsonl` 在临时 `DSH_HOME` 下正常写盘，根上下文 dispose 不挂死。

### 官方 `dsh plugin` 安装器（`runPluginCommand`）打包/安装/卸载隔离验收（已验证）

`smoke:dsh` 的第 4 个子进程场景 `install`（使用**独立**临时 `dsh-home-install`，无需任何手工 junction）共 **9 项检查全部通过**：

1. 父进程先在 `packages/dsh-plugin` 执行 `pnpm pack` 得到自包含 tarball（104,643 字节，含宿主与客户端两份 bundle），传给子进程。
2. 子进程调官方 `runPluginCommand`（`@deepseek-ai/dsh-plugin-manager/operations`，`dsh/src/plugin.ts` 的 `runPlugin` 即调它）执行 `add <tarball>`：通过 `options.command = process.execPath`、`options.args = [pnpmCjs, ...]` 指定系统 Node 26 + 纯 JS pnpm 10（绕开本机损坏的 pnpm 12，不走 PATH），配合 `npm_config_offline=true`、`--config.auto-install-peers=false` 与临时 store/cache/home/`.npmrc` **离线安装成功**。
3. 官方 `runProfilePnpm` 默认 `activateNewBundles` 生效：安装后自动调用 `reconcile` 把 `@dreamora/dsh-plugin` 写入 profile `package.json` 的 `dsh.profile.bundles`（结果为 `['@deepseek-ai/dsh-base', '@dreamora/dsh-plugin']`），无需手工改 manifest。
4. 落盘检查：profile `node_modules/@dreamora/dsh-plugin` 的 `realpath` 物理位于临时 `smokeRoot` 内（不是指向仓库的 junction），其 `dependencies` 为空、目录下**没有**单独安装 `@dreamora/core`（Core 已内联）。
5. 对**安装出来的包**调官方 `loadProfile`（`skippedBundles = []`、layers 为 `dsh-base` + 插件两层）并 `boot` + `loader.await()` + `auditStartupEntries`：全部 5 个 `dreamora_*` 工具注册且工作区可用（SQLite DB 在指定临时路径生成且非空；`dreamora_save`/`dreamora_search` 写入检索通过；`api_key = sk-abcdef1234567890` 被内联包内过滤器以 `SENSITIVE_CONTENT` 拒绝；子智能体 5 工具全被 mask）。
6. 再调官方 `runPluginCommand` 执行 `remove @dreamora/dsh-plugin`：退出码 0，`package.json` 的 `dependencies` 与 `dsh.profile.bundles` 均移除该包（`bundles` 恢复为 `['@deepseek-ai/dsh-base']`）。
7. 卸载后再次 `loadProfile` + `boot`：`layers` 只剩 `@deepseek-ai/dsh-base`，注册表中**没有任何** `dreamora*` 工具，profile 正常启动与 dispose；**原 SQLite 数据库文件仍完整保留在磁盘上**（卸载不删用户记忆数据）。
8. 断网双层验证：除当前子进程 0 网络尝试外，通过 `NODE_OPTIONS=--require <preload.cjs>` 给所有 pnpm 孙进程也装上 TCP 拦截（命中会写日志文件并抛错），安装+卸载+两次启动后孙进程拦截日志为 **0 行**；真实 `~/.dsh` 与 `~/.agents` 元数据差异仍为 **0**。

### 完整 `dsh-web-app` 真实监听端口 + 无头 Edge 真人鼠标端到端（已验证，19/19 检查全过）

脚本 `scripts/smoke-dsh-web-browser.mjs`（根脚本 `pnpm run smoke:web-browser`，也可直接 `node scripts/smoke-dsh-web-browser.mjs`，无需 pnpm）在本机连续多次完整复跑通过。Windows 下默认使用 Edge（路径可用 `EDGE_BIN` 覆盖，官方安装锚点用 `DSH_INSTALL_ANCHOR` 覆盖）；Edge 始终以 `--headless=new --user-data-dir=<临时目录>` 运行，**绝不弹出可见窗口**。截图（`memory-center-e2e.png`，1440×960 无弹窗遮挡干净图）与完整 JSON 报告（`memory-center-browser-e2e-report.json`）写在仓库外 `dreamora-autonomous-backup` 目录。

- **安全隔离**：父进程快照真实 `~/.dsh`/`~/.agents` 元数据（类型/大小/mtime/链接目标），创建系统临时目录 `dreamora-web-e2e-*` 作为 `DSH_HOME`/`DSH_AGENTS_HOME`/工作区/DB 根；子进程剥离模型 API Key 环境变量，拦截非 loopback 的 `net.Socket.prototype.connect`、`fetch` 与 `http/https.request`（含命名管道放行），结束后杀掉整棵 Edge 进程树、删除临时根并断言真实 home 元数据差异 = **0**。
- **官方完整组合根启动**：`initProfile(profileDir, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@dreamora/dsh-plugin'])`，junction 链接本包；官方 `loadProfile` 实测三层 bundle `skippedBundles: []`。命令行经 `provideCmdline({ args: ['--host', '127.0.0.1', '--port', '0', '--no-open'] })` 注入（外层 `--profile` 参数不能传进这里）。`appReady` 服务用真实 `onReady` 机制：在 `await loader.await()` + `auditStartupEntries` 通过后才触发监听器——这样 `dsh-api-gateway` 才会开放 `/api/remote.mux` 的 WebSocket upgrade（若给永不清除的空 `onReady` 桩，WS 握手会被服务端关闭，页面停在「重新连接中」）。实测浏览器对 `/api/remote.mux` 的 WS 握手返回 **HTTP 101 Switching Protocols**，右上角无「重新连接中」按钮。
- **真实 socket HTTP 转发与 owner 鉴权**：`/?token=<launchToken>` 经 `authorizeIndex` 换取 owner `Set-Cookie` 并 303 跳回 `./`（URL 不含 token）。在真实监听端口上验证：无 cookie 请求 `/api/dreamora-admin/overview` 返回 **401**；带 owner cookie 但携恶意外站 `Origin` 返回 **403**；对 POST-only 路由发 GET 返回 **404**（方法门禁）；带 owner cookie 的 POST 返回 **200**。`GET /plugins/??@dreamora/dsh-plugin/client.js&rev=...` 返回 **200**（官方组合脚本 36,853 B，含 `window.__ModuleLoader__.load` 与外部 `require("react")`），请求对应 `.js.map` URL 同样返回 **200**（官方返回合法 sectioned/identity sourcemap JSON，模块在浏览器加载执行 0 异常）。
- **真实浏览器「跳过模型设置进入记忆中心」**：全新 profile 未配模型时首屏确实出现遮挡弹窗（第一步 `预览版说明`，`#root.inert === true`；后台侧栏已渲染「记忆中心」入口）。**实测发现关键细节（截图抓出，纯 `#root.inert` 断言抓不到）**：点掉第一步「继续」后 `#root.inert` 变为 `false`，但第二步「开始使用」由 `DeepSeekOnboardingDialog` 渲染 `settings.models.sign-in` 槽（`AccountOnboarding` 的 `SignInDialog`），直接使用 `Modal` 原语而**不经过 `OnboardingModal`**，因此它设了 `role="dialog" aria-modal="true"` 遮罩却**不置 `#root.inert`**——此时用 `.click()` 脚本点击侧栏能绕过遮罩造成“已进入”的假象，真人鼠标点击会被 mask 拦截。脚本改为严格检测 `document.getElementById('root')?.inert || document.querySelector('div[role="dialog"][aria-modal="true"]')` 是否存在，并只点击弹窗内官方「继续/稍后配置」或标题栏关闭图标按钮（绝不点「登录」「添加 API Key」），实测真实跳过序列 **`["继续", "aria:关闭"]`**。结束后：0 个 `aria-modal="true"` 弹窗、`#root.inert === false`、URL 无 `token`、未写入任何模型 provider/API key 配置、无任何登录/模型网络请求。
- **真人鼠标点击交互（CDP `Input.dispatchMouseEvent`，每次先 `elementFromPoint` 验证命中元素本身未被 overlay 拦截）**：
  1. 鼠标点击侧栏「记忆中心」→ keyed `main` 槽切换激活，`[data-testid="dreamora-memory-center"]` 挂载并加载默认工作区列表；范围按钮「当前工作区 / 全局 (跨项目)」切换且跨 scope 记忆互相隔离。
  2. 手动新增（原生 value setter + `input` 事件填 React 受控表单）→ rev 1 卡片与标签出现在列表；中文子串搜索命中 1 条、无命中显示中文空态、「显示全部」恢复列表。
  3. 更正保存后版本 `v1 → v2`、正文与标签更新；随后用外部 HTTP 并发写入 `v3`，再用页面里过期的 `v2` 表单点保存 → 乐观锁拒绝并显示 `[data-banner-kind="error"]` 中文「版本冲突」横幅，列表自动刷新到 `v3`。
  4. 展开「来源」面板并点「读取授权原话」→ 显示规则采集的完整原始用户消息（`记住：浏览器验收工作区一默认数据库使用 SQLite WAL`）。
  5. 点击「导出 JSON」「导出 Markdown」→ 触发浏览器真实 Blob 下载，CDP `Browser.setDownloadBehavior` 落盘为 `dreamora-export-workspace.json`（797 B）与 `.md`（217 B）两个真实文件，内容含中文正文与合法 `dreamora-memory` v1 结构。
  6. 通过 CDP `DOM.setFileInputFiles` 给真实 `<input type="file">` 喂入导入 JSON（改写为新 memoryId/eventId 保留键集合）→ 预览区真实显示「可插入 1 条」且预览阶段服务端数据 0 写入 → 点击「确认导入」写入成功（保留源记录 revision）。
  7. **删除二次确认**：点「删除」第一次出现确认按钮且卡片仍在；点确认后卡片从界面移除，且服务端搜索确认该记录已成为不可检索墓碑。
- **端到端卫生指标**：19 项 checks 全过，全程 22 次浏览器 admin HTTP 响应全部 200，页面未捕获异常 0，非 200 admin 响应 0，外部网络请求 0，真实 `~/.dsh`/`~/.agents` 元数据差异 0。预置数据通过真实 `workspaceRegistry` 建工作区、建/挂载主会话并 `session.append('user/message', ...)` 触发规则采集（**0 模型调用**）。


### alpha.2 自动抽取与自动召回离线端到端冒烟（已验证，真实 agent 循环 + 假模型，0 付费调用）

新增 `scripts/smoke-dsh-auto-alpha2.mjs`（根脚本 `pnpm run smoke:alpha2`，也可直接 `node scripts/smoke-dsh-auto-alpha2.mjs` 无需 pnpm）在 DSH `0.4.0-rc.2` 实测 **exit 0**：
- **隔离与安全**：脚本在加载任何模型/宿主模块前补丁 `net.Socket.prototype.connect`，仅放行命名管道与回环地址，其他所有外部 TCP 连接尝试直接抛错并计数（实测 `blockedExternalTcp.length === 0`）。使用全新临时 `DSH_HOME`/`DSH_AGENTS_HOME`/工作区/SQLite；结束时核对真实 `~/.dsh/profiles`、`~/.dsh/dsh-runtimes` 与 `~/.agents` 元数据差异为 **0**（排除正在运行的桌面版自身可能写的 `~/.dsh/cache` 缓存目录）。
- **真实组合根 + 假 `LlmAdapter`**：官方 `initProfile` + `loadProfile` + `boot` 启动 `dsh-base` + `@dreamora/dsh-plugin`（`skippedBundles=[]`），插件配置 `autoExtract: 'host'`（`hostProvider: 'dreamora-fake-provider'`、`hostModel: 'dreamora-fake-extract-model'`）与 `autoRecall: true`；向宿主 `ctx.llm.registerAdapter` 注册继承官方 `LlmAdapter` 的内存假适配器，按 `options.system === EXTRACTION_SYSTEM_PROMPT` 区分后台抽取请求与主聊天循环请求。
- **真实循环验证点**：创建真实 workspace 与 Agent，聊天模型选到 `dreamora-fake-chat-model`；用真实 `dreamora_save` 预置发布流水线记忆后，通过官方 `agent.followup(createUserMessage(...))` + `agent.whenIdle()` 驱动一句**不含「记住：」前缀的自然语言混合问题**（既提到小组新代号又询问灰度发布时间）：
  1. **自动召回**：假适配器在模型侧收到的真实 `options.messages` 里包含 `<system-reminder>` 召回块与预置正文（含「凌晨两点」），证明 `agent/pre-step` 注入确实进入 `dsh-agent-loop` 发给模型的请求，且聊天请求模型仍为 `dreamora-fake-chat-model`。
  2. **后台自动抽取**：后台抽取走独立 `dreamora-fake-extract-model` 路由且 `tools` 为空，返回的候选「研发测试小组的代号定为青隼小组」成功持久化到该工作区，其唯一来源 locator 指向真实会话的真实消息 seq（`dsh-session://<sessionId>/<seq>`）；`governor.unknownUsageCalls === 0`、`knownInputTokens` 正常累计，主聊天模型路由未被改动。

### 尚未验证（不得当作已交付产品能力）

- 官方 `dsh plugin` 底层函数（`runPluginCommand`）已在隔离临时 `DSH_HOME`、纯 JS pnpm 10 下离线验证 `add`/`remove` 全链路；完整 `dsh-web-app` 浏览器会话也已在**隔离临时 `DSH_HOME`** 下验证通过。但**尚未写入用户真实 `~/.dsh` profile**，也未从桌面 `dsh` CLI 外壳进程直接执行 `dsh plugin --profile <name> add ...` 后启动用户自己的 `web`/`desktop` profile（`src/plugin.ts` 外层仅加版本豁免命令处理、文件锁、兼容性提示与退出码转发）。`smoke:dsh` 前 4 个场景中的 `workspaceRegistry` 是通过 overlay 的 `- insert: [{ id: workspace, name: '@deepseek-ai/dsh-workspace' }]` 挂载，完整官方 `dsh-web-app` 层仅在新增的浏览器 E2E 中组合验证。
- 类型声明小注：运行时产物 `dist/index.js` 与 tarball 完全不含 `@dreamora/core` 依赖，但 `tsc --emitDeclarationOnly` 生成的 `dist/*.d.ts` 里仍有指向私有包 `@dreamora/core` 的**纯类型** `import`（如 `MemoryStore`/`Scope`，DSH loader 从不读取 `.d.ts`；外部 TS 项目若关掉 `skipLibCheck` 且对插件导出类型做严格检查可能提示找不到私有类型包，后续正式公开发布时可改用 `tsdown` 的 `dts` 内联声明解决）。
- 宿主版本兼容性已核实（2026-12-29 晚重读）：本机桌面版 `DeepSeek Harness` 安装于 `E:\PACKAGE\DeepSeek.DeepSeekHarnessDesktop`，exe FileVersion、`@deepseek-ai/dsh-desktop` 与内置运行时 `@deepseek-ai/dsh-desktop-runtime` 及其依赖的 `@deepseek-ai/dsh` 均为 **`0.4.0-rc.2`**；全局 npm CLI `@deepseek-ai/dsh` 也是 **`0.4.0-rc.2`**。二者均满足插件 `engines.dsh` `>=0.4.0-rc.1 <0.5.0`（在 `0.4.0-rc.2` 上实测 `skippedBundles: []`、19/19 浏览器 E2E 检查通过）。**更正旧文**：所谓「`~/.dsh` runtime 戳记 `0.3.0-rc.4`」并不存在——`0.3.0-rc.4` 只是 `~/.dsh/profiles/desktop/package.json` 中扩展依赖 `@deepseek-ai/dsh-subagent-codex` 的版本号，与宿主版本无关。因此要在真实 `web`/`desktop` profile 使用，不需要升级宿主版本，只需用户授权安装并在其现有第三方社区 bundle 环境中做一次实际加载验证。
- **alpha.2 真实付费模型验收（已实测通过，2026-12-30 凌晨）**：`scripts/smoke-dsh-alpha2-real-model.mjs`（opt-in：必须同时设置 `DEEPSEEK_API_KEY` 环境变量与显式 `--confirm-paid` 参数；绝不打印/写入 Key；网络层只放行 `api.deepseek.com:443` 与回环，隔离临时 `DSH_HOME`）在真实付费模型 **`deepseek-flash`** 上 **exit 0 全过**：① `host` 来源抽取 Session 1 自然语言「日志文件保留 17 天」规则落库（正文「写 Python 脚本时，日志文件统一保留 17 天，不多不少（长期固定个人偏好）」），同工作区**全新 Session 2** 经自动召回注入后真实回答 **`17 天。`** 且 **`dreamora_search` 调用次数为 0**；② `openai` 来源直连真实远端 **`https://api.deepseek.com/v1/chat/completions`**（HTTPS + Bearer env Key + SSE `include_usage`），仅 append 一句咖啡偏好自然语言即抽取落库「用户长期只喝手冲深烘黑咖啡，绝对不加糖，也不加任何奶制品。」，`inputTokens=373`、`outputTokens=62`、`unknownUsageCalls=0`，高估估算成本 $0.001242；③ 真实 `~/.dsh/profiles`、`dsh-runtimes`、`~/.agents` 元数据 **0 差异**，外部非白名单网络尝试 **0**，报告不含 Key，临时目录已清理（报告 JSON 存于仓库外备份目录 `alpha2-real-model-report.json`）。仍保留的未测项：其他模型与大规模噪声对话下的抽取/召回质量基准、真实 profile 内第三方插件共存。③ 自动召回相关性排序是本地精确子串 + 去停用词中文 2-gram/英文词重叠打分（非向量语义检索），冲突合并/矛盾裁决仍依赖主智能体工具与手动更正，未做后台 LLM 冲突自动重写；④ 召回等待计时基于本地 Promise.race（本地 SQLite 为同步调用，事件循环卡顿本身无法被 timer 抢先中断，超时主要兜底异步路径）。注：手动 `dreamora_forget` 与 `dreamora_correct`（含 HTTP `correct`）均已通过 `onMemoryRemoved` / `onMemoryCorrected` 回调通知抽取器：更正会递增 scope epoch 作废在飞旧抽取（不清除更正后新入队的无关消息），并把被替换旧正文哈希加入 10 分钟黑名单防止模型从历史聊天重提旧结论另建新 memoryId（已补 3 项测试覆盖）。
- 其余刻意保留的边界：全库备份与恢复副本刻意不开放 HTTP/UI（仅斜杠命令，防浏览器误触发不可逆覆盖风险）；面向模型的 JSON 导入导出工具刻意不做（安全红线）；跨设备同步未做；记忆中心在“整浏览器+宿主进程重启后自动恢复同一 UI 视图”未单独重测（服务端跨进程数据持久化已由 `ws-reboot` 覆盖，UI 每次打开均实时 `list`）。另外 `scripts/verify-real-profile.mjs` 需付费模型 API Key，本轮未重跑（模型工具数仍 5，未变）。
- SQLite 与绑定 JSON 均未加密；scope 与来源撤权是逻辑授权检查，不替代操作系统文件 ACL。

### 本机包管理器说明

仓库 `packageManager` 仍为 `pnpm@12.30.1`（未改）。在本机实测 pnpm 12（12.30.1 与全局自下载的 12.31.0）执行 `pnpm install` 创建依赖目录符号链接时触发 Windows `os error 2`（系统找不到指定的文件），并留下失效目录联接。因此本次依赖安装与最终验证使用纯 JS 版 `pnpm@10.34.10` 运行：

- 传 `--config.manage-package-manager-versions=false --config.package-manager-strict=false` 避免 pnpm 10 因 `packageManager` 字段自切换到 pnpm 12；
- 传 `--config.auto-install-peers=false`（lockfile 已记录 `settings.autoInstallPeers: false`），所需的精确 `0.4.0-rc.1` peer/dev 依赖已在 `packages/dsh-plugin/package.json` 显式列出，安装时无 peer 警告；
- 在 pnpm 12 原生二进制符号链接问题修复前，本机若直接执行 `pnpm install` 或启用 `verifyDepsBeforeRun` 的原版 `pnpm run ...`，仍可能重新触发 pnpm 12 自下载与 `os error 2`。这是本机工具链环境问题，不是 Core 或插件代码失败。
