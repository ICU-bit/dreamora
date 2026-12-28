# DSH 宿主适配层（`@dreamora/dsh-plugin`）

[中文开发设计](development.md) · [English](development.md) · [English adapter doc](../en/dsh-adapter.md) · [中文主页](../../README.zh-CN.md)

**状态：适配契约已在合成宿主测试中验证；未安装到任何真实 DSH profile，未达到可安装的 alpha.1。**

`packages/dsh-plugin` 是私有开发包 `@dreamora/dsh-plugin`（`0.0.0-development`），把独立 Core（`@dreamora/core`）接到 DSH 宿主机制上。包声明 `engines.dsh: ">=0.4.0-rc.1 <0.5.0"`，包含 `cordis.patch.yml`（插入 `id: dreamora`、`name: '@dreamora/dsh-plugin'`），导出 `name = 'dreamora'`、硬依赖 `inject = ['tools']`、`Config` 与 `apply`。`workspaceRegistry` 和 `sessionQuery` 不进硬 `inject`：官方 `dsh-base` 提供 `tools` 与 `sessionQuery`，而 `workspaceRegistry` 只在 `dsh-web-app` / `dsh-sdk-app` 中挂载；插件在运行时经 `ctx.get('workspaceRegistry')` / `ctx.get('sessionQuery')` 动态获取二者，缺失时 fail-closed（不阻塞插件激活），后续热挂载后立即可用。

**验证边界（重要）**：本轮只在临时目录的合成会话/工作区替身与真实 Cordis / `ToolsService` 管线上运行测试。未执行 `dsh plugin add` 或 profile 安装，未加载到真实 DSH，未读写 `~/.dsh`，未读取真实会话文件，未调用任何模型，也未做插件重启/卸载真机验收。本机 `~/.dsh/dsh-runtimes/dsh-primary-runtime/runtime.json` 仍戳记 `0.3.0-rc.4`，而全局 npm CLI 是 `0.4.0-rc.1`；适配层当前只按 `0.4.0-rc.1` 接口编写，真机测试前必须先确认实际加载的宿主版本。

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
4. **`global`**：仅当调用方显式传 `scope: 'global'` 时解析为 Core `{ kind: 'global', id: 'user:$local' }`，用于跨项目的用户通用偏好。

## 3. 五个主智能体工具（`dreamora_*`）

每个工具入口先用 `requireMainSession` 拒绝非主会话调用（子智能体即使绕过 mask 直接调 `execute` 也会失败），并将 Core `MemoryError` 映射为不含路径/内部堆栈的安全文案。正文中正文上限遵循 Core 的 UTF-16 码元长度 `<= 2000`（不是字节数）。

| 工具 | 关键参数 | 行为与限制 |
| --- | --- | --- |
| `dreamora_search` | `query`（必填）、`mode: 'substring' \| 'words'`、`limit`（1..20，默认 8）、`scope`、`repoDir` | 在**所选的那一个**精确 scope 内查 Core：默认 `substring` 走 `store.search`（字面 trigram/短词子串），`words` 走 `store.searchWords`（中文查询切词全命中）。`query` 限 1..2000 字符。project 未绑定时返回 `PROJECT_NOT_BOUND`，不自动建项目。 |
| `dreamora_save` | `body`、`tags`、`memoryId`、`revision`、`scope`、`repoDir` | 不传 `memoryId` 新建（`store.create`，`memoryId`/`eventId` 用 `randomUUID()`，必须给 `body`）；传 `memoryId` 则更新（`store.update`，必须给整数 `revision`，可改 `body` 和/或 `tags`）。若当前会话已观察到真人消息（内存 `lastUserSeq` 表），自动附带最近一条真人消息的 locator 作为来源（更新时走 `addSources` 追加，不删旧来源）。 |
| `dreamora_correct` | `memoryId`（必填）、`revision`（必填）、`body`、`tags`、`scope`、`repoDir` | 走 manual 通道 `store.correct`（`body` 和/或 `tags` 至少给一个），修正后旧 revision 的后台自动写入会冲突。 |
| `dreamora_forget` | `memoryId`（必填）、`revision`（必填）、`scope`、`repoDir` | 走 `store.remove` 写墓碑，清除正文、标签和来源链接；同 ID 重放不会复活，旧 revision 写入冲突。只影响指定 scope。 |
| `dreamora_source` | `memoryId`（必填）、`sourceId`（必填）、`scope`、`repoDir` | 读取该记忆已关联的某条 `message` 来源原文，每次调用重新鉴权（见第 4 节）。 |

**敏感内容与格式防线**（`src/security.ts`）：正文与标签在写入/更正/规则采集前过滤私钥块（`-----BEGIN ... PRIVATE KEY-----`）、常见 API token（GitHub/OpenAI/Anthropic/Slack/AWS 等形态）、JWT、Bearer token、含半角/全角 `:`/`=` 的密码赋值（如 `password=...`、`密码：...`，避免把“密码是什么”误判为赋值）。拒绝时返回 `SENSITIVE_CONTENT`，只给类别标签、绝不回显秘密原文。标签做 `trim` + NFC + 去重，最多 32 个且每个 ≤64 字符。此过滤器是纵深防御启发式规则，**不是完备的秘密识别保证**；数据库本身未加密。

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
- 适配器新增 14 项测试：**14 通过、0 失败、0 跳过**：
  - `security-locator.test.mjs`（6 项）：秘密过滤（含全角/半角分隔符与误报规避）、Core 长度/标签边界、locator 严格解析、真人消息过滤、确定性 UUID 与配置校验。
  - `scope-bindings.test.mjs`（2 项）：workspace 只认 `resolveBySession` 归属、删除重建不复用、global 显式且要求主会话归属；project UUID 绑定、越界拒绝、跨工作区隔离、Core store 层隔离、损坏绑定文件只隔离 project。
  - `source-revocation.test.mjs`（4 项）：基线可读与未关联不调 `readEvent`；来源工作区删除/global 跨工作区拒绝/会话迁移/会话删除/调用方工作区删除全部 fail-closed 且不泄露 `secret-host-path`；子智能体、fork 继承前缀、`form` 注入等全部拒绝；`readEvent` 异步等待期间撤权的 TOCTOU 复核拦截。
  - `host-integration.test.mjs`（3 项）：前两项在**真实 `new Context()` + 真实 `ToolsService` + 真实 `@deepseek-ai/dsh-tool-registry-native` 根 + 真实 `createScope` 与 `ctx.tools.execute` 管线 + 真实磁盘临时 SQLite** 上验证：5 个工具对主会话可见、对 `origin` 非空子会话通过真实 `restrict` 不可见且 `execute` 被拒、非 Dreamora 插件工具完全不受影响；规则前缀采集与幂等/忽略规则、跨会话同工作区共享、跨工作区不可见、来源原文读取与来源会话删除后 `SOURCE_REVOKED`、project 工具全链路增查改删与乐观锁冲突、秘密拒绝、调用方工作区解绑后全部 `SCOPE_UNAVAILABLE`；第三项验证在不挂载 `workspaceRegistry` / `sessionQuery` 时插件仍正常激活、scope 操作 fail-closed 返回 `SCOPE_UNAVAILABLE`、规则采集安全跳过，之后依次热挂载两服务，检索/写入和来源读取分别即时恢复且不回补缺席期间的消息。

### 尚未验证（不得当作已交付产品能力）

- 未在真实 DSH `profile` 中安装、加载或执行 `dsh plugin add`；`cordis.patch.yml` 未经过真实 profile 安装器验证。
- 已在 `0.4.0-rc.1` 源码层核对 `agent/created`（serial 模式，载荷 `{ agent, source, signal? }`）、`agent/disposed`（载荷 `{ agent }`）、`session/event`（官方 `dsh-api-session-controller` 同样用 `{ global: true }` 订阅）与 `sessionQuery.readEvent` 返回结构（`session` 字段即 Session header，含 `id`/`origin`，另有 `inheritedEventCount`、`target`）。尚未在真实 profile 组合根进程里实测。
- 未解决运行时版本分叉：`~/.dsh` runtime 戳记 `0.3.0-rc.4` vs 全局 CLI `0.4.0-rc.1`；`0.3.0-rc.4` 的 `workspaceRegistry` 接口与 `0.4` 的 `resolveBySession` 不同，**插件在 `0.3.0-rc.4` 上会注入或调用失败**（`engines.dsh` 已声明 `<0.5.0` 且 `>=0.4.0-rc.1`）。
- 未做真实模型调用、自动抽取、自动上下文召回注入、UI（记忆中心/来源折叠面板）、JSON 导入导出工具化、跨设备同步或卸载保留数据的真机验收。
- SQLite 与绑定 JSON 均未加密；scope 与来源撤权是逻辑授权检查，不替代操作系统文件 ACL。

### 本机包管理器说明

仓库 `packageManager` 仍为 `pnpm@12.30.1`（未改）。在本机实测 pnpm 12（12.30.1 与全局自下载的 12.31.0）执行 `pnpm install` 创建依赖目录符号链接时触发 Windows `os error 2`（系统找不到指定的文件），并留下失效目录联接。因此本次依赖安装与最终验证使用纯 JS 版 `pnpm@10.34.10` 运行：

- 传 `--config.manage-package-manager-versions=false --config.package-manager-strict=false` 避免 pnpm 10 因 `packageManager` 字段自切换到 pnpm 12；
- 传 `--config.auto-install-peers=false`（lockfile 已记录 `settings.autoInstallPeers: false`），所需的精确 `0.4.0-rc.1` peer/dev 依赖已在 `packages/dsh-plugin/package.json` 显式列出，安装时无 peer 警告；
- 在 pnpm 12 原生二进制符号链接问题修复前，本机若直接执行 `pnpm install` 或启用 `verifyDepsBeforeRun` 的原版 `pnpm run ...`，仍可能重新触发 pnpm 12 自下载与 `os error 2`。这是本机工具链环境问题，不是 Core 或插件代码失败。
