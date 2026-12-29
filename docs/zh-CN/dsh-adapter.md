# DSH 宿主适配层（`@dreamora/dsh-plugin`）

[中文开发设计](development.md) · [English](development.md) · [English adapter doc](../en/dsh-adapter.md) · [中文主页](../../README.zh-CN.md)

**状态：适配层已通过合成宿主测试与真实 DSH `0.4.0-rc.1` 隔离 profile 组合根冒烟（含跨进程重启），并通过了官方 `dsh plugin` 底层安装器对打包 tarball 的离线安装/卸载隔离验收；未安装到用户真实 DSH profile，未达到发布的 alpha.1 版本。**

`packages/dsh-plugin` 是私有开发包 `@dreamora/dsh-plugin`（`0.0.0-development`），把独立 Core（`@dreamora/core`）接到 DSH 宿主机制上。包声明 `engines.dsh: ">=0.4.0-rc.1 <0.5.0"`，包含 `cordis.patch.yml`（插入 `id: dreamora`、`name: '@dreamora/dsh-plugin'`），导出 `name = 'dreamora'`、硬依赖 `inject = ['tools']`、`Config` 与 `apply`。`workspaceRegistry` 和 `sessionQuery` 不进硬 `inject`：官方 `dsh-base` 提供 `tools` 与 `sessionQuery`，而 `workspaceRegistry` 只在 `dsh-web-app` / `dsh-sdk-app` 中挂载；插件在运行时经 `ctx.get('workspaceRegistry')` / `ctx.get('sessionQuery')` 动态获取二者，缺失时 fail-closed（不阻塞插件激活），后续热挂载后立即可用。

**打包形态（参考社区成熟插件 `kenz1117/dsh-engram` 的 tsdown + peer-optional 模式）**：`build` 执行 `tsc -p tsconfig.json --emitDeclarationOnly && tsdown`——`tsc` 只产出 `dist/*.d.ts`，`tsdown`（`packages/dsh-plugin/tsdown.config.mjs`，固定版本 `0.23.13`）把私有的 `@dreamora/core` **内联打包**进单文件 `dist/index.js`（约 103.8 KB / 103,796 B，`.map` 约 195.7 KB / 195,660 B），所有 `@deepseek-ai/*` 与 `node:*` 保持 external（由宿主 `PluginPackages` 提供，保证宿主包单实例），并配置 `deps.onlyImport: [/^@deepseek-ai\//]` 构建期硬门禁（若产物意外 import 其他第三方包会直接构建报错）。因此 `package.json` **没有任何运行时 `dependencies`**（`@dreamora/core` 移到 `devDependencies` 的 `workspace:*`，打包进产物，安装时不再解析 `workspace:` 协议），8 个 `peerDependencies` 全部在 `peerDependenciesMeta` 标为 `optional: true`（配合官方 profile 自带 `autoInstallPeers: false`）。在 `packages/dsh-plugin` 目录执行 `pnpm pack`（注意不要在仓库根目录直接 pack，否则会打整个 monorepo）产出约 **85.0 KB**（实测 85,043 字节）的 `.tgz`（含 `dist/index.js`、`.d.ts`、`cordis.patch.yml`、`LICENSE`、`package.json`）。之后可用官方 `dsh plugin --profile <name> add <绝对路径.tgz>` 安装（要求目标宿主为 `0.4.0-rc.1` 且安装环境 pnpm 可用；本机验证走的是官方底层 `runPluginCommand` 并指定纯 JS pnpm 10，未写入用户真实 profile）。

**验证边界（重要）**：验证分三层：①合成会话/工作区替身 + 真实 Cordis / `ToolsService` 管线的自动化测试（22 项，全部直接 import 打包后的 `dist/index.js`）；②通过官方 `@deepseek-ai/dsh-app-boot`（`loadProfile` + `createRuntimeResolution` + `boot` + `PluginPackages` + `readProfilePatches`）在**临时隔离 `DSH_HOME` / `DSH_AGENTS_HOME`** 下启动真实 DSH `0.4.0-rc.1` 组合根，覆盖 `ws`、`bare`、`ws-reboot` 三个 junction 挂载子进程场景（命令 `pnpm run smoke:dsh`，脚本 `scripts/smoke-dsh-profile.mjs`）；③第 4 个 `install` 子进程场景：对 `pnpm pack` 出的 tarball 调官方 `@deepseek-ai/dsh-plugin-manager/operations` 的 `runPluginCommand`（即 `dsh plugin` 命令底层同一函数）做离线 `add`（自动激活 `dsh.profile.bundles`）→ 真实 `boot` 运行验收 → `remove` → 再 `boot` 验证卸载干净且 SQLite 数据保留。冒烟全程屏蔽外网 TCP/HTTP/fetch（含 pnpm 孙进程 `NODE_OPTIONS` preload 拦截）且实测 0 次网络尝试、禁用 `session-title-llm` 与所有 `auxiliary-model-*` 行、未调用任何模型，前后比对真实 `~/.dsh` 与 `~/.agents` 文件元数据（仅路径/大小/mtime，不读正文）为 **0 差异**。未写入用户真实 profile、未打开 `dsh-web-app` 浏览器会话。本机 `~/.dsh/dsh-runtimes/dsh-primary-runtime/runtime.json` 仍戳记 `0.3.0-rc.4`，而全局 npm CLI 是 `0.4.0-rc.1`；适配层当前只兼容 `0.4.0-rc.1` 接口。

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

## 7. 已验证与未验证清单

### 已通过（Windows，Node v26.15.1）

- 根目录 `pnpm run typecheck` 通过（Core 源码与测试 `.mjs` `checkJs`、适配器源码与测试 `.mjs` `checkJs` 全部零错误；第三方 `.d.ts` 内部检查通过插件 tsconfig 的 `skipLibCheck: true` 跳过，以规避 `dsh-llm@0.4.0-rc.1` 自带的 `MessageSourceMap` 重复导出声明）。
- Core 原有 35 项测试：**34 通过、0 失败、1 跳过**（POSIX 文件权限用例在 Windows 预期跳过）。
- 适配器测试共 22 项：**22 通过、0 失败、0 跳过**：
  - `security-locator.test.mjs`（5 项）：秘密过滤（含全角/半角分隔符与误报规避）、Core 长度/标签边界、locator 严格解析、真人消息过滤、确定性 UUID 与配置校验。
  - `scope-bindings.test.mjs`（2 项）：workspace 只认 `resolveBySession` 归属、删除重建不复用、global 显式且要求主会话归属；project UUID 绑定、越界拒绝、跨工作区隔离、Core store 层隔离、损坏绑定文件只隔离 project。
  - `source-revocation.test.mjs`（4 项）：基线可读与未关联不调 `readEvent`；来源工作区删除/global 跨工作区拒绝/会话迁移/会话删除/调用方工作区删除全部 fail-closed 且不泄露 `secret-host-path`；子智能体、fork 继承前缀、`form` 注入等全部拒绝；`readEvent` 异步等待期间撤权的 TOCTOU 复核拦截。
  - `host-integration.test.mjs`（3 项）：前两项在**真实 `new Context()` + 真实 `ToolsService` + 真实 `@deepseek-ai/dsh-tool-registry-native` 根 + 真实 `createScope` 与 `ctx.tools.execute` 管线 + 真实磁盘临时 SQLite** 上验证：5 个工具对主会话可见、对 `origin` 非空子会话通过真实 `restrict` 不可见且 `execute` 被拒、非 Dreamora 插件工具完全不受影响；规则前缀采集与幂等/忽略规则、跨会话同工作区共享、跨工作区不可见、来源原文读取与来源会话删除后 `SOURCE_REVOKED`、project 工具全链路增查改删与乐观锁冲突、秘密拒绝、调用方工作区解绑后全部 `SCOPE_UNAVAILABLE`；第三项验证在不挂载 `workspaceRegistry` / `sessionQuery` 时插件仍正常激活、scope 操作 fail-closed 返回 `SCOPE_UNAVAILABLE`、规则采集安全跳过，之后依次热挂载两服务，检索/写入和来源读取分别即时恢复且不回补缺席期间的消息。
  - `data-exchange.test.mjs`（8 项，新增）：5 个工具 `scope` 描述收紧契约；命令分词/scope 参数解析与畸形输入拒绝；JSON 导出→预览→确认到全新库保留 scope/revision/来源且不重复；本地更正与删除墓碑优先于旧导入、跨 scope 导入 0 插入；token 过期与单次性、预览后跨工作区迁移拒绝、坏 JSON 拒绝、密钥警告计数；文件导出防覆盖/扩展名/符号链接/>64 MiB 拒绝；备份与非破坏恢复副本不改动活库；在真实 Cordis `new Context()` + 官方 `CommandRuntime`（`ctx.plugin` 挂载）上验证 `dreamoraData` 服务、命令热挂载/卸载/重挂、`recordInput: false`、子代理拒绝与斜杠全流程、模型工具表零新增。

### 真实 DSH 0.4.0-rc.1 隔离 profile 冒烟（已验证）

运行方式（需已安装全局 `@deepseek-ai/dsh@0.4.0-rc.1`；默认从 `%APPDATA%\\npm\\node_modules\\@deepseek-ai\\dsh\\package.json` 定位，或用环境变量 `DSH_INSTALL_ANCHOR=<.../package.json>` 指定）：

```powershell
pnpm run smoke:dsh   # 等价于 pnpm run build && node scripts/smoke-dsh-profile.mjs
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
- 适配器 22 项单测的 5 个测试文件全部只 import 打包后的 `../dist/index.js`（单文件 tsdown bundle），因此每次 `pnpm test` 同时验证了打包产物与源码契约一致。

### 官方 `dsh plugin` 安装器（`runPluginCommand`）打包/安装/卸载隔离验收（已验证）

`smoke:dsh` 的第 4 个子进程场景 `install`（使用**独立**临时 `dsh-home-install`，无需任何手工 junction）共 **9 项检查全部通过**：

1. 父进程先在 `packages/dsh-plugin` 执行 `pnpm pack` 得到自包含 tarball（85,043 字节），传给子进程。
2. 子进程调官方 `runPluginCommand`（`@deepseek-ai/dsh-plugin-manager/operations`，`dsh/src/plugin.ts` 的 `runPlugin` 即调它）执行 `add <tarball>`：通过 `options.command = process.execPath`、`options.args = [pnpmCjs, ...]` 指定系统 Node 26 + 纯 JS pnpm 10（绕开本机损坏的 pnpm 12，不走 PATH），配合 `npm_config_offline=true`、`--config.auto-install-peers=false` 与临时 store/cache/home/`.npmrc` **离线安装成功**。
3. 官方 `runProfilePnpm` 默认 `activateNewBundles` 生效：安装后自动调用 `reconcile` 把 `@dreamora/dsh-plugin` 写入 profile `package.json` 的 `dsh.profile.bundles`（结果为 `['@deepseek-ai/dsh-base', '@dreamora/dsh-plugin']`），无需手工改 manifest。
4. 落盘检查：profile `node_modules/@dreamora/dsh-plugin` 的 `realpath` 物理位于临时 `smokeRoot` 内（不是指向仓库的 junction），其 `dependencies` 为空、目录下**没有**单独安装 `@dreamora/core`（Core 已内联）。
5. 对**安装出来的包**调官方 `loadProfile`（`skippedBundles = []`、layers 为 `dsh-base` + 插件两层）并 `boot` + `loader.await()` + `auditStartupEntries`：全部 5 个 `dreamora_*` 工具注册且工作区可用（SQLite DB 在指定临时路径生成且非空；`dreamora_save`/`dreamora_search` 写入检索通过；`api_key = sk-abcdef1234567890` 被内联包内过滤器以 `SENSITIVE_CONTENT` 拒绝；子智能体 5 工具全被 mask）。
6. 再调官方 `runPluginCommand` 执行 `remove @dreamora/dsh-plugin`：退出码 0，`package.json` 的 `dependencies` 与 `dsh.profile.bundles` 均移除该包（`bundles` 恢复为 `['@deepseek-ai/dsh-base']`）。
7. 卸载后再次 `loadProfile` + `boot`：`layers` 只剩 `@deepseek-ai/dsh-base`，注册表中**没有任何** `dreamora*` 工具，profile 正常启动与 dispose；**原 SQLite 数据库文件仍完整保留在磁盘上**（卸载不删用户记忆数据）。
8. 断网双层验证：除当前子进程 0 网络尝试外，通过 `NODE_OPTIONS=--require <preload.cjs>` 给所有 pnpm 孙进程也装上 TCP 拦截（命中会写日志文件并抛错），安装+卸载+两次启动后孙进程拦截日志为 **0 行**；真实 `~/.dsh` 与 `~/.agents` 元数据差异仍为 **0**。

### 尚未验证（不得当作已交付产品能力）

- 官方 `dsh plugin` 底层函数（`runPluginCommand`）已在隔离临时 `DSH_HOME`、纯 JS pnpm 10 下离线验证 `add`/`remove` 全链路；但**尚未写入用户真实 `~/.dsh` profile**，也未从桌面 `dsh` CLI 外壳进程直接执行 `dsh plugin --profile <name> add ...`（`src/plugin.ts` 外层仅加版本豁免命令处理、文件锁、兼容性提示与退出码转发）。冒烟中 `workspaceRegistry` 是通过 overlay 的 `- insert: [{ id: workspace, name: '@deepseek-ai/dsh-workspace' }]` 挂载（与 `dsh-web-app` 中该行规格一致），未启动完整 `dsh-web-app` 服务器与浏览器会话。
- 类型声明小注：运行时产物 `dist/index.js` 与 tarball 完全不含 `@dreamora/core` 依赖，但 `tsc --emitDeclarationOnly` 生成的 `dist/*.d.ts` 里仍有指向私有包 `@dreamora/core` 的**纯类型** `import`（如 `MemoryStore`/`Scope`，DSH loader 从不读取 `.d.ts`；外部 TS 项目若关掉 `skipLibCheck` 且对插件导出类型做严格检查可能提示找不到私有类型包，后续正式公开发布时可改用 `tsdown` 的 `dts` 内联声明解决）。
- 未解决运行时版本分叉：`~/.dsh` runtime 戳记 `0.3.0-rc.4` vs 全局 CLI `0.4.0-rc.1`；`0.3.0-rc.4` 的 `workspaceRegistry` 接口与 `0.4` 的 `resolveBySession` 不同，**插件在 `0.3.0-rc.4` 上会注入或调用失败**（`engines.dsh` 已声明 `<0.5.0` 且 `>=0.4.0-rc.1`）。
- 未做完整 `dsh-web-app` 浏览器端会话验收、UI（记忆中心/来源折叠面板）、面向模型的 JSON 导入导出工具（刻意不做，属安全红线）与浏览器 UI 导入导出/备份恢复、跨设备同步或卸载保留数据的真机验收；数据导入导出/备份恢复当前已完成的是**宿主 `dreamoraData` 服务 + 6 个斜杠命令**层并在隔离组合根实测通过（产品级“数据导入导出”闭环仍需记忆中心 UI 入口）。fork 继承前缀边界（干净 `user/message` 切点 + **开放/中断 turn 内两个不同切点**，含官方 `openTurnClosers` 合成收尾事件）均已在真实 store 上端到端验证通过；但**切点本身若位于继承前缀内，被切到的开放 turn 里尚未闭合的合成收尾事件只在 `inheritedEventCount` 之后（非继承区）**，这一点属于官方设计而非缺陷。UI 扩展机制源码调研已完成，见 [`ui-extension-research.md`](ui-extension-research.md)（含 `package.json` `dsh.client` 与客户端 `inject` 区分、`tsdown` CJS ModuleLoader 外壳、`main`+`sidebar.panellist` 槽位契约、`ctx.connection.fetch.register` owner-only 路由方案）。另外 `scripts/verify-real-profile.mjs` 需付费模型 API Key，未在本次改动中重跑（其只断言 5 个模型工具，本次未增删模型工具）。
- SQLite 与绑定 JSON 均未加密；scope 与来源撤权是逻辑授权检查，不替代操作系统文件 ACL。

### 本机包管理器说明

仓库 `packageManager` 仍为 `pnpm@12.30.1`（未改）。在本机实测 pnpm 12（12.30.1 与全局自下载的 12.31.0）执行 `pnpm install` 创建依赖目录符号链接时触发 Windows `os error 2`（系统找不到指定的文件），并留下失效目录联接。因此本次依赖安装与最终验证使用纯 JS 版 `pnpm@10.34.10` 运行：

- 传 `--config.manage-package-manager-versions=false --config.package-manager-strict=false` 避免 pnpm 10 因 `packageManager` 字段自切换到 pnpm 12；
- 传 `--config.auto-install-peers=false`（lockfile 已记录 `settings.autoInstallPeers: false`），所需的精确 `0.4.0-rc.1` peer/dev 依赖已在 `packages/dsh-plugin/package.json` 显式列出，安装时无 peer 警告；
- 在 pnpm 12 原生二进制符号链接问题修复前，本机若直接执行 `pnpm install` 或启用 `verifyDepsBeforeRun` 的原版 `pnpm run ...`，仍可能重新触发 pnpm 12 自下载与 `os error 2`。这是本机工具链环境问题，不是 Core 或插件代码失败。
