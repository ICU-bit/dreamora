# Dreamora · 开发交接｜2026-12-28（Core + DSH 适配层：合成测试 + 真实 0.4.0-rc.1 隔离 profile 冒烟全过）

> **硬性协作规则（用户 2026-12-28 明确要求）：每一次本地提交都必须同步更新本 `HANDOFF.md`**（进度、提交链、环境复现命令、踩坑与规避、测试计数、安全边界、下一步），保证开发中断后换人/新开会话能凭本文件直接接手。不要只在聊天里口头说明。

**当前交接状态：独立 Core 稳定；私有适配包 `@dreamora/dsh-plugin`（`packages/dsh-plugin`）已通过全部合成测试与类型检查，并在临时隔离 `DSH_HOME` 下通过了真实 DSH `0.4.0-rc.1` 组合根（含真实 `WorkspaceRegistry`、真实 `sessionQuery`、跨进程重启）的零模型、零网络外发冒烟。未 push；未写入用户真实 `~/.dsh` / `~/.agents`。**

**下次从这里开始（按顺序读）：**
1. 本文档本节（最新状态 + 环境复现 + 坑表 + 真机冒烟结果与剩余边界）。
2. `docs/zh-CN/dsh-adapter.md`（英文 `docs/en/dsh-adapter.md`）：适配层完整契约、5 个工具、三种 scope、来源撤权规则、合成/真机冒烟验证矩阵与未验证项。
3. `packages/dsh-plugin/src/index.ts`（入口 `apply` / 硬 `inject = ['tools']` + 动态 `ctx.get` / 生命周期）、`scope.ts`、`source.ts`、`tools.ts`、`security.ts`，以及真机冒烟脚本 `scripts/smoke-dsh-profile.mjs`。

### 1. Git 基线与提交链（截至 2026-12-28 本次交接提交前）

- 远端：`https://github.com/ICU-bit/dreamora` 的 `origin/main` = **`3bd9a99`**（本地只 fetch/提交，**未 push**）。
- 本地 `main` 依次新增（领先 `origin/main` 多笔；用 `git log -1 --oneline -- HANDOFF.md` 可定位最新交接提交号）：
  1. **`b47d903`** `docs: sync local test counts and record scope isolation checks`（修正 3 处旧测试计数文档）。
  2. **`9dc4739`** `feat: add synthetic-verified DSH host adapter package`（新增 `packages/dsh-plugin` 源码 9 个 `.ts` + 4 个 `.mjs` 测试 + 配置与 `cordis.patch.yml` 等）。
  3. **`4d13ace`** `docs: record adapter handoff, environment guide, and per-commit HANDOFF rule`（写入“每次本地提交必须同步更新 HANDOFF.md”规则）。
  4. **`7c3e412`** `fix: make workspace and session query services optional in adapter`（硬 `inject` 改为 `['tools']`，`workspaceRegistry`/`sessionQuery` 经 `ctx.get` 动态解析；新增第 3 个集成测试覆盖缺服务激活/fail-closed/热挂载恢复；适配器 14 项测试）。
  5. **本交接文档所在最新提交** `test: add real isolated DSH profile smoke and tighten credential filter`：新增 `scripts/smoke-dsh-profile.mjs` 与根脚本 `smoke:dsh`；在真机冒烟中发现并修复 `security.ts` 漏拦 `api_key = ...`/`access_token = ...` 通用密钥赋值的问题（新增 `credential-assignment` 正则与正负例单测、规则采集拒写验证）；同步双语 README、`development.md`、`dsh-adapter.md` 与 `CHANGELOG.md`。
- 接手先跑 `git status -sb` 与 `git log --oneline -6`。所有提交只本地、不 push；推送必须用户明确授权。

### 2. 本机环境与可复现构建命令（重要，别用默认 PATH 里的 pnpm 12）

- 系统 Node 26：`C:\Program Files\nodejs\node.exe`（v26.15.1，自带 npm）。默认 PowerShell PATH 最前可能是豆包内置 Node v22，**跑本项目必须先把 `C:\Program Files\nodejs` 放 PATH 最前**。
- **pnpm 12 在本机损坏（未修全局配置）**：仓库 `packageManager` 字段仍是 `pnpm@12.30.1`（没改）。pnpm 12（12.30.1 与全局自下载的 12.31.0）Rust 二进制在 Windows 执行 `install` 建目录符号链接时报 `os error 2`（并行落盘竞争），并留下坏 junction；PowerShell `Remove-Item -Recurse` 删坏 junction 会报“目录不是空的”，要用 Node `fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 })` 清理。
- **当前可用方案：纯 JS 的 `pnpm@10.34.10`**（装在本机临时目录 `%TEMP%\dreamora-pnpm10-js`，不进仓库，不改全局配置）：
  - `pnpm.cjs` 路径：`$env:TEMP\dreamora-pnpm10-js\node_modules\pnpm\bin\pnpm.cjs`
  - shim 包装器：`$env:TEMP\dreamora-pnpm10-js\shim\pnpm.cmd`（必须把它所在目录放进 PATH，因为根 `test` 脚本内部会调 `pnpm run build`）。
  - 如果 `%TEMP%` 被清理，重建命令（纯 JS 包，无原生编译）：
    ```powershell
    $env:Path = "C:\Program Files\nodejs;C:\Windows\System32"
    $base = Join-Path $env:TEMP 'dreamora-pnpm10-js'
    & 'C:\Program Files\nodejs\npm.cmd' install pnpm@10.34.10 --prefix $base --registry=https://registry.npmmirror.com
    New-Item -ItemType Directory -Force -Path "$base\shim" | Out-Null
    @"
    @echo off
    "C:\Program Files\nodejs\node.exe" "$base\node_modules\pnpm\bin\pnpm.cjs" --config.manage-package-manager-versions=false --config.package-manager-strict=false %*
    "@ | Set-Content -LiteralPath "$base\shim\pnpm.cmd" -Encoding ASCII
    ```
- 标准复验脚本（PowerShell，在仓库根执行）：
  ```powershell
  $pnpmCjs = Join-Path $env:TEMP 'dreamora-pnpm10-js\node_modules\pnpm\bin\pnpm.cjs'
  $shimDir = Join-Path $env:TEMP 'dreamora-pnpm10-js\shim'
  $env:Path = "C:\Program Files\nodejs;$shimDir;C:\Windows\System32;E:\PACKAGE\Git.Git\cmd"
  $env:npm_config_registry = 'https://registry.npmmirror.com'
  # 如需全新安装依赖（lockfile 已记录 settings.autoInstallPeers: false）：
  & 'C:\Program Files\nodejs\node.exe' $pnpmCjs --config.manage-package-manager-versions=false --config.package-manager-strict=false install --registry=https://registry.npmmirror.com --config.auto-install-peers=false --fetch-timeout=60000
  & 'C:\Program Files\nodejs\node.exe' $pnpmCjs --config.manage-package-manager-versions=false run typecheck
  & 'C:\Program Files\nodejs\node.exe' $pnpmCjs --config.manage-package-manager-versions=false test
  & 'C:\Program Files\nodejs\node.exe' $pnpmCjs --config.manage-package-manager-versions=false run smoke:dsh
  ```
  最后一次实测（本次交接提交前）：`typecheck` exit 0；Core **35 项（34 过、0 失败、1 个 POSIX 跳过）**；适配器 **14 项全过（0 失败 0 跳过）**；`smoke:dsh` exit 0（`ws` 25 项检查、`bare` 11 项检查、`ws-reboot` 跨进程重启持久化全过，3 次启动均约 4 秒，网络尝试均为 0，真实 `~/.dsh` 与 `~/.agents` 元数据 0 差异）。
- 包依赖注意：`autoInstallPeers` 已统一关闭（`pnpm-lock.yaml` 里 `settings.autoInstallPeers: false`）。`packages/dsh-plugin` 所有需要的 peer 依赖都以精确 `0.4.0-rc.1` 显式写在 `devDependencies`（最后一级补链为 `dsh-compaction` → `dsh-commands` → `dsh-attachment`）。改依赖安装时**务必带 `--config.auto-install-peers=false`**，否则会拉入多版本内部包混装。`package.json` 的 `engines.dsh` 声明为 `>=0.4.0-rc.1 <0.5.0`。

### 3. 已踩过的坑与规避（接手勿再踩）

1. **TS 编译与第三方 `.d.ts`**：
   - `dsh-llm@0.4.0-rc.1` 自带 `lib/types/index.d.ts` 同时 `export type *` 自 `types.ts` 和 `message.ts`，触发 `TS2308: MessageSourceMap` 重复导出；内部还引用未自动安装的 `dsh-brand`、`dsh-package-manifest`。规避：插件两个 tsconfig 开 `skipLibCheck: true`（只跳过第三方 `.d.ts` 内部，自己的 `.ts` 和 `.mjs` `checkJs` 仍全严格检查），并在 `devDependencies` 补齐这些 `0.4.0-rc.1` 包。
   - `defineTool` 的 `output.schema` 对象属性不写 `required: true` 会推导成可选键（`value.memories?: ...`），`render` 里必须写 `value.memories ?? []`。
   - 根 `pnpm run typecheck` 已串上 `tsc -p packages/dsh-plugin/tsconfig.json --emitDeclarationOnly` 和 `tsc --noEmit -p packages/dsh-plugin/tsconfig.tests.json`（`checkJs` 检查测试 `.mjs`）。
2. **Cordis 4.3 运行时行为**：
   - `ctx.plugin()` 返回子 `Context`（其 `.fiber` 为 `undefined`），插件 fiber **异步启动**：同一 tick 立刻 `rootCtx.tools` 是 `undefined`，必须轮询/`waitFor` 等待。
   - 裸 `new Context()` 没有 logger，插件 `apply` 抛错会被 fiber 静默吞掉（也不触发外部 `console`）。集成测试探查错误时直接同步调用 `apply(root, config)` 或看 `fiber._error`。
   - **严格 `inject` 属性访问**：`agent.ctx.tools` 要求 `agent.ctx` 所在 fiber 声明了 `inject.tools`，否则抛 `Error: cannot get property "tools" without inject`。适配器使用 `agent.ctx.get('tools')?.restrict(...)`（`ctx.get` 不受 fiber inject 表限制，且 `restrict` 仍绑定到该 scope）。
   - **Scope key 身份严格相等**：`scopeOf(agent.ctx)` 就是传给 `createScope(root, key)` 的 `key` 对象引用。真实 DSH 中 `key === agent` 本身（`input.agent` 直接当 `ScopeKey` 传给 `getAll`/`execute`）。测试里如果把 key 和 agent 造成两个对象，mask 会挂错层导致过滤失效。
   - `ToolsService` 构造注入 `systemPrompt`（窄桩 `provide('systemPrompt', { tools: () => () => {} })` 即可）；0.4 的 `ToolsService` 不是根注册表，需额外挂 `@deepseek-ai/dsh-tool-registry-native`（只有命名导出 `{ name, inject, apply, Config }`），否则 `setRoot` 缺失。
   - 在 JS 测试里发未在 `ctx.emit` 重载字面量里的事件名用 `Reflect.apply(ctx.emit, ctx, [name, ...args])` 绕过 TS 重载检查。
3. **Core 路径与校验规则（`packages/core/src/index.ts` `checkLocation`）**：
   - DB 文件名必须绝对路径、`.sqlite` 结尾、`resolve(filename) === filename`（**不能混用 `/` 和 `\`**，否则直接抛 `MemoryError: DATABASE_LOCATION`！）、不在仓库根内也不在 `process.cwd()` 内、父目录已存在且 `realpathSync.native(dirname) === dirname`。
   - 测试里用 `join(mkdtempSync(join(tmpdir(), 'prefix-')), 'nested', 'dreamora.sqlite')` 这种纯 `path.join` 构造最安全；插件 `apply` 会先 `mkdirSync(dirname, { recursive: true })`。
   - Core `body` 上限是 **`value.length <= 2000`（UTF-16 码元数，不是字节）**；tags 最多 32 个、每个 `validId` 且长度 ≤64；source id 过 `validId`（≤512 字符）。
   - 密码与密钥赋值类敏感词正则已支持半角/全角冒号等号（`[:=：＝]`），不会误伤“密码是什么”；已覆盖 `password`/`密码` 及 `api_key`/`access_token`/`client_secret` 等赋值（非空值 ≥8 字符）。自由文本 JWT/口头 Bearer 不在专用正则内。
4. **真机 DSH `0.4.0-rc.1` 冒烟与组合根踩坑（已解决）**：
   - **`dsh-base` 含 `session-title-llm` 与 `auxiliary-model-*` 行**：只要往真会话 append 首条用户消息，官方 `session-title-llm` 就会触发模型起标题！任何“不调模型”的真机测试必须在 overlay 把这些行设 `disabled: true`（`smoke-dsh-profile.mjs` 已全部禁掉，并关 `session-telemetry-otel`、`hmr`、`tool-web`、`tool-subagent*`）。
   - **补丁按 `id` 覆盖时替换整个 `config` 对象而非深合并**（`dsh-base/cordis.patch.yml` 注释明确说明）；profile `cordis.patch.yml` 写在文件里时，**JSON 本身就是合法 YAML 1.2**，用 `JSON.stringify` 生成 `.yml` 补丁文件零转义歧义。
   - **官方本地 link 免 pnpm**：`linkedProfileRoots`（`dsh-app-boot`）会扫描 profile `node_modules` 下指向 profile/profilesDir 之外的符号链接（包括 `@scope/*` 子目录）。用 `fs.symlinkSync(pluginDir, linkPath, 'junction')` 建 Windows 目录联接（无需管理员权限，且 `Dirent.isSymbolicLink()` 为 true），即可被 `createRuntimeResolution` 的 `linkedRoots` 原生识别，完全绕开本机损坏的 pnpm 12。
   - **模块互操作**：`createRequire` 解析 `@deepseek-ai/cordis` 拿到 `lib/index.js`，其中只导出 `Fiber` 类（没有顶层 `FiberState` 导出）；判断插件条目 ACTIVE 最稳的办法是比较 `entry.fiber.state` 与全体活跃插件 fiber state 众数（实测 ACTIVE = `2`）。子进程 import 官方包统一用 `pathToFileURL(rootRequire.resolve(pkg)).href` 从 DSH 安装锚点解析，保证加载的是宿主同一份包。
   - **真实 `session/event` 与 Agent 契约已核实**：`session/event` 回调参数为 `(session, event)` 且按 `carrier = scopeTarget(session, ...)` 作用域派发（必须用 `{ global: true }` 才能跨会话收到，官方 `dsh-api-session-controller` 同做法）；`session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), { surfaceOp: 'append' })` 返回单个 event 对象（`.seq`）；`Session.inheritedEventCount` 属性真实存在；`ReactLoopAgent` 就是 `createScope(loopCtx, this)` 故 `scopeOf(agent.ctx) === agent`。
   - **来源撤权与持久化真机行为（非缺陷，符合设计）**：跨工作区读来源返回 `NOT_FOUND`（不泄露记忆是否存在）；真实 `detachSession(源会话)` 立即 `SOURCE_REVOKED`、重新 `attachSession` 立即恢复；销毁 live Agent 句柄后及跨进程重启后，`sessionQuery.readEvent` 在默认 `openAt: 'never'` 下仍能从持久化会话数据读回逐字原文（已实测 `matchesOriginalText: true`）。

### 4. 适配层当前契约速览（与 `docs/zh-CN/dsh-adapter.md` 一致）

- `name = 'dreamora'`，硬 `inject = ['tools']`（`workspaceRegistry`/`sessionQuery` 经 `ctx.get` 动态获取），插件注册 5 个 `defineTool` 工具到 `ctx.tools.register`：`dreamora_search`（单精确 scope，支持 `substring`/`words`）、`dreamora_save`（创建或按 `revision` 更新，自动附当前会话最近真人消息 locator）、`dreamora_correct`（`store.correct`）、`dreamora_forget`（`store.remove` 墓碑）、`dreamora_source`（按 `memoryId`+`sourceId` 查来源原文）。
- **scope**：单次只查一个精确 scope，不合并、不回退 `global`：
  - 共同前置：主会话（`exec.agent.session.header.origin === undefined`）+ `workspaceRegistry.resolveBySession` 当前认领该会话且 `environments.mainDirectory` 为真实目录，否则全部 `SCOPE_UNAVAILABLE`（含 `global`）。
  - `workspace`：Core scope id = 当前 `Workspace.id`。
  - `project`：显式传绝对 `repoDir`，`realpathSync` 后必须落在当前工作区主目录 `realpath` 内；`(workspaceId, canonicalRepoDir)` 映射随机 UUID 存在 DB 旁的 `dreamora-project-bindings.json`（原子写 `renameSync`，按 workspace 分层；损坏只隔离 `project` scope，报 `PROJECT_BINDINGS_UNAVAILABLE`）。只读类工具未绑定返回 `PROJECT_NOT_BOUND`，不建映射。
  - `global`：仅显式传 `scope: 'global'` 时用 `user:$local`。
- **子智能体屏蔽**：`{ global: true }` 监听 `agent/created` / `agent/disposed`（兼容扫 `ctx.get('agents')?.list()`），对 `origin !== undefined` 的 agent 调 `agent.ctx.get('tools').restrict({ deny: TOOL_NAMES })` 并用 `ctx.effect` 释放；`execute` 内再用 `exec.agent.session.header.origin` 兜底。来源 locator：`dsh-session://<encodeURIComponent(sessionId)>/<seq>`。
- **规则前缀采集**：监听 `session/event`，仅 `origin === undefined`、`seq >= inheritedEventCount`、`type === 'user/message'`、`source.kind === 'user'` 且无 `form`；匹配 `capturePrefixes`（默认 `['记住：', '记一下：']`）后写当前 `workspace` scope；`memoryId`/`eventId` 用 `(sid, seq, workspaceScopeId)` 生成确定性 UUID（重放幂等），异常捕获不中断宿主循环。
- **来源撤权**：只查挂在该 scope 该记忆上的 `message` 来源；`readEvent` 前后双重校验调用方工作区、来源会话归属同一工作区 ID、`origin === undefined`、`seq >= inheritedEventCount`、真人 `user/message` 无 `form`。工作区删除/会话迁移/会话删除/子会话/fork 前缀/表单注入一律拒绝（`SOURCE_REVOKED` 等，不泄露路径与底层错误）。来源被撤权后记忆正文本身仍保留，除非显式 `dreamora_forget`。

### 5. 真机隔离冒烟只读摸底结论（进行中，安全红线勿越）

- 本机 DSH 现状：全局 npm CLI 为 **`@deepseek-ai/dsh@0.4.0-rc.1`**（路径 `C:\Users\nomore\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh`，包内带 `src/*.ts` 源码和全部 `@deepseek-ai/dsh-*` 子包 `src`+`lib`），但 `~/.dsh/dsh-runtimes/dsh-primary-runtime/runtime.json` 戳记仍为 `0.3.0-rc.4`。0.3 的 `workspaceRegistry` 接口与 0.4 的 `resolveBySession` 不同，**当前插件只能跑在 `0.4.0-rc.1` 宿主上**。
- **官方隔离环境变量**（`@deepseek-ai/dsh-home-paths`）：`DSH_HOME`（覆盖 `~/.dsh`）和 `DSH_AGENTS_HOME`（覆盖 `~/.agents`）。任何隔离冒烟必须**同时**把这两个环境变量指向全新的临时目录，并设 `DSH_TELEMETRY_DISABLED=1`（非空即关闭 OTel 上报；也建议在 overlay 里把 `session-telemetry-otel` 行设为 `disabled: true`）。测试前后对比真实 `~/.dsh` 与 `~/.agents` 的文件元数据（路径+大小+mtime，**不读会话正文**）确认零改动。
- **官方 profile 机制**（读自全局 DSH `src/args.ts`、`src/plugin.ts`、`src/profile-boot.ts`）：
  - 配置组合顺序：profile `package.json` 的 `dsh.profile.bundles` 各包的 `dsh.bundle.patch` → profile 目录 `cordis.patch.yml` → `$DSH_HOME/cordis.patch.yml` → `--patch` overlays → telemetry 开关。`prepareProfile` 会往 profile 目录写空根 `cordis.yml`（所以 `--dump-config` 虽“不挂载插件”，也必须在隔离 `DSH_HOME` 下跑！）。
  - `dsh plugin --profile <name> add <pkg>` 只是向 `$DSH_HOME/profiles/<name>` 里的 `pnpm` 转发参数（会触发本机有问题的 pnpm 12，或需把纯 JS pnpm 10 放进 PATH）。隔离冒烟可以**绕过 `dsh plugin` 子命令**，直接用 `DSH_HOME` 隔离 + 官方 `@deepseek-ai/dsh-app-boot` 的 `boot` / patch 机制挂载。
- **重要发现（已在最新提交修正）：`workspaceRegistry` 不在 `dsh-base` 里，且硬 inject 会卡死无 workspace 的 profile！**
  - `dsh-base` 的 patch 里有 `tools`（`dsh-tools`）、`tool-registry-native`、`system-prompt`、`agent`（`dsh-agent`）、`agent-loop`、`session-query-sqlite`（提供 `sessionQuery`，默认 `path: ':memory:'`、`openAt: never`），**但没有 `workspaceRegistry`**。
  - `workspaceRegistry`（默认导出 `WorkspaceRegistry` Service 类）由 **`dsh-web-app`（以及 `dsh-sdk-app` 相关层）** 的 `- id: workspace / name: '@deepseek-ai/dsh-workspace'` 挂载。
  - 因此若插件写死 `inject = ['tools', 'workspaceRegistry', 'sessionQuery']`，在不带 workspace 的 profile（如 `headless`、裸 `base`）里会**永远卡在 fiber 等待注入、静默不启动**。修正方向：硬 `inject` 只保留 `['tools']`，在 `apply`/回调中通过 `ctx.get('workspaceRegistry')` 和 `ctx.get('sessionQuery')` 动态取服务并做 fail-closed 包装（缺 `workspaceRegistry` 时 scope 操作返回 `SCOPE_UNAVAILABLE`；缺 `sessionQuery` 时 `dreamora_source` 返回拒绝但基础增删查仍可用）。
- 其他后续可考虑参考的社区实现（仅参考机制，勿直接引入依赖）：`Phant0Meow/dsh-meow-memory`（436 星）、`kenz1117/dsh-engram`（91 星，用 `new Context()` + 真实 `ToolsService` + `cordis-plugin-loader` 做组合测试）、`STARDUSTLC666/dsh-dream`（真人 `source.kind === 'user'` 过滤思路）。

### 6. 隔离真机冒烟执行结果（已完成）与后续可选方向

`scripts/smoke-dsh-profile.mjs`（根命令 `pnpm run smoke:dsh`）已落地并全绿通过，结构如下（后续回归直接跑即可，不必重写）：

- **父进程安全护栏**：快照真实 `~/.dsh` 与 `~/.agents` 的文件元数据（仅路径/类型/size/mtimeMs，**从不读文件内容**，不跟随 junction），断言冒烟前后元数据完全一致（0 差异才判 PASS，结果放在 `finally` 中即使子进程失败也强制比对并打印差异）。为每个子进程注入全新临时 `DSH_HOME`、`DSH_AGENTS_HOME`、`DSH_TELEMETRY_DISABLED=1`、`DSH_TELEMETRY_MODE=DISABLED`，删除 `DEEPSEEK_API_KEY`/`OPENAI_API_KEY` 等凭据环境变量，`cwd` 设为临时目录。
- **子进程断网与硬隔离**：启动前校验 `DSH_HOME`/`DSH_AGENTS_HOME` 位于临时 `SMOKE_ROOT` 下；patch `fetch`/`http.request`/`https.request`/`net.Socket.prototype.connect`/`net.connect`/`tls.connect` 拒绝所有 TCP 出站并记录次数（放行本地命名管道 IPC），最终断言 `networkAttempts.length === 0`。
- **三次真实启动**（每次都走官方 `initProfile`（首次）→ profile `node_modules/@dreamora/dsh-plugin` junction → `loadProfile`（断言 `skippedBundles=[]`、两层 bundle 均在）→ `createRuntimeResolution`（断言 `linkedRoots` 含本插件）→ profile 用户层 `cordis.patch.yml` 覆盖 `dreamora` 行 `databasePath` + `overlayPaths` 补丁层 → `boot`（`prepare` 中按官方 `runProfile` 方式 provide `profileContext`、`DSH_LAUNCH_ENVIRONMENT_KEY`、挂 `PluginPackages` 与 `provideCmdline`）→ `loader.await()` → `auditStartupEntries`）：
  1. `ws`（`dsh-base` + overlay 插入 `workspace` 行）：25 项检查全过（fiber ACTIVE、24 工具含 5 个 Dreamora、真 `WorkspaceRegistry` 归属与 `mainDirectory`、真子智能体工具屏蔽且不影响官方工具、真 `session.append` 触发规则采集、`dreamora_source` 精确回读、跨工作区隔离 `NOT_FOUND`、非前缀消息自动关联来源、project scope 与 `REPO_OUTSIDE_WORKSPACE`、子会话同工作区也不采集、秘密拒写（工具+自动采集双路）、`detachSession` 撤权与重挂恢复、非用户来源不采集、dispose 后来源可读、JSONL 持久化落盘、根上下文干净 dispose）。
  2. `bare`（纯 `dsh-base`，无 `workspaceRegistry`）：11 项检查全过（插件 ACTIVE、5 工具注册、`SCOPE_UNAVAILABLE` fail-closed、规则采集空跑、无 workspace 下子智能体仍被 mask）。
  3. `ws-reboot`（新子进程重启同一 `dshHome` 与同一 DB）：跨进程持久化全过（`wsRegistry.get` 取回持久化工作区、`workspace` 与 `project` 记忆及 UUID 绑定 JSON 完整保留、上一进程历史会话的来源原文逐字读回）。
  - 调试临时目录默认全部自动清理；排查失败可加环境变量 `SMOKE_KEEP_TEMP=1` 保留现场，或用 `DSH_INSTALL_ANCHOR=<.../@deepseek-ai/dsh/package.json>` 指向其他机器上的 `0.4.0-rc.1` 安装。

**后续候选方向（按风险/依赖排序，涉及用户真实环境或外部副作用的必须先问用户）：**
1. **正式 `dsh plugin add` 安装路径验收**（涉及用户真实 profile 与本机 pnpm 12 symlink 问题，**需用户授权并等用户回来拍板**）：先解决/绕开 pnpm 12（例如把纯 JS pnpm 10 放进隔离 PATH，或仅在临时 `DSH_HOME` 里验证 `dsh plugin --profile <name>` 的 pnpm 调用是否接受 PATH 前置的 pnpm 10 shim）。
2. **真实 `0.3.0-rc.4` 运行时戳记 vs 全局 `0.4.0-rc.1` CLI 分叉的处置方案**：本机正式 DSH runtime 目录戳记仍是 `0.3.0-rc.4`，而插件要求 `>=0.4.0-rc.1 <0.5.0`；升级正式运行时或切换官方启动方式会改用户环境，**必须用户在场确认**。
3. **模型相关能力**（需用户明确授权且确认 API/订阅成本与隐私边界，当前用户未授权调模型）：模型自动抽取、自动上下文召回注入、真实对话验收。
4. **完整 `dsh-web-app` 浏览器组合根 + UI（记忆中心/来源折叠面板）与 fork 继承前缀在真实 store 的端到端 append 验收**。

---

## 2026-12-25 交接原文（以下保留作历史记录）

**交接状态：已完成本轮独立 Core 的可靠性、检索和本地数据交换工作，并补充完成合成会话隔离验证（见下方新增小节）。尚未发布，不是完整 alpha.1，也没有 DSH 插件。**

**下次从这里开始：** 隔离验证已覆盖"同项目换会话""同工作区另一项目""跨工作区""工作区删除重建""scope 缺失/非法拒绝"五类场景，全部通过。**来源查阅撤权尚未验证**——这依赖宿主授权解析，Core 侧尚未实现（见 [`docs/zh-CN/development.md`](docs/zh-CN/development.md) 第 44 行），在确认进入 DSH 宿主适配阶段并实现授权解析之前无法测试这一项。本轮没有修改 DSH profile，没有安装或加载插件。

## 2026-12-25 新增：会话/工作区/项目隔离验证

在独立 Git worktree 分支（与 `main` 工作区隔离，验证完成后已快进合并、worktree 已清理）中新增 [`test/scope-isolation.test.mjs`](test/scope-isolation.test.mjs)，5 个用例均使用 `temporaryDatabase()`（系统临时目录，测试后自动删除），不涉及真实数据、模型调用或插件：

- 同项目换会话（重新 `open()` 模拟新会话）仍能查到原决定。
- 同一工作区下的另一个项目查不到彼此的记忆；工作区层级与项目层级的记忆互不包含。
- 完全不同的工作区之间互相隔离，不向 global 冒泡。
- 工作区删除重建（用不同的不透明 id 模拟）：旧 id 的数据不会出现在新 id 下；Core 不做路径继承或哈希推断，这是预期行为。
- scope 缺失、为空或携带多余字段时一律在各操作入口被拒绝（`INVALID_SCOPE`），不会回退到 global 或被静默忽略。

验收：`pnpm run typecheck`、`pnpm run build`、`pnpm test`（35 项，34 通过，1 跳过——POSIX 权限用例在 Windows 预期跳过）全部通过，环境同上一轮（Windows、Node.js v26.15.1、pnpm 12.30.1）。未新增对 `main` 工作区的改动——全部在隔离分支完成后合并。

**仍未验证：** 来源查阅撤权。Core 目前不解析来源 locator 的宿主授权（[`validation.ts`](packages/core/src/validation.ts) 和 `index.ts` 均未实现这部分），要测这个得先有宿主适配器提供的授权解析逻辑，这超出了当前"独立 Core 优先"的范围。

---

## 2026-12-23 收工交接（原文保留）

## 先读这些

1. 本文：当前状态、复验方式和续接任务。
2. [`index.ts`](packages/core/src/index.ts)：存储、迁移、检索与 TypeScript API；[`exchange.ts`](packages/core/src/exchange.ts)：导入导出与冲突判断；[`validation.ts`](packages/core/src/validation.ts)：输入约束与错误码。
3. [`docs/zh-CN/development.md`](docs/zh-CN/development.md) 第 1 节和“当前开发核心的本地验证”：批准的设计边界、已实现内容、明确限制。
4. [`ROADMAP.md`](ROADMAP.md) 与 [`CHANGELOG.md`](CHANGELOG.md)：版本门槛及已记录的实测状态。

不要把完整设计稿中的拟定行为当作已交付功能。开始工作前先检查 `git status -sb`、`git log -1 --oneline`，保留工作区中已有的改动。

## 本轮已实现

- TypeScript 私有包 `@dreamora/core`，Node.js 26+，使用 `node:sqlite`，运行时无 npm 依赖或外部常驻服务。
- `MemoryStore.open(absoluteFilename)` 要求调用者显式选择本地 `.sqlite` 文件；`MemoryStore.openDefault()` 则使用系统用户数据目录下的 `Dreamora/memory.sqlite`，并允许测试/宿主显式覆盖数据根；不能把记忆数据库创建在仓库路径中。
- 每项记忆读写和普通导入导出都要传入明确的 `{ kind: "project" | "workspace", id: "稳定标识" }` 或唯一显式全局 `{ kind: "global", id: "user:$local" }`。没有隐式全局回退或父级可见性。全库快照是单独的管理操作。
- `createScope` 只负责复用 Core 的 scope 校验；宿主适配器必须提供不透明、稳定的 Workspace/Project ID，Core 不从 cwd、路径或会话对象推导身份。当前 DSH 调查显示 `workspaceRegistry` 的 WorkspaceId 是最接近的宿主边界，但删除重建生命周期和通用 userId 尚未确认。
- 数据库格式为 v4，支持 v1/v2/v3 升级。先在写锁下生成并校验同目录旧版快照，失败不升级。迁移异常回滚，强制中断后能通过 SQLite 热日志恢复并重试。v1/v2 事件标为 legacy，v1 时间未知记为 0。
- 支持当前来源引用 locator（opaque kind/id），不保存消息正文；add/remove 与更新共享 revision/事务。手动 `correct()` 写入 manual 事件；删除清除来源链接并保留墓碑。宿主对 locator 的授权解析尚未实现。
- `search` 以大小写敏感的 FTS5 trigram 做字面搜索，少于 3 个 Unicode 码点回退至限定范围的 `instr`。`searchWords` 对查询做中文分词，要求全部词命中，完整短语优先。不是语义检索。
- `exportJson`、`previewImport`、`importJson` 处理单范围 `dreamora-memory` v1 快照，保留当前事件及墓碑，不含完整历史。仅插入新标识，不覆盖本地冲突。`exportMarkdown` 仅生成阅读副本。
- `backupTo` 备份全部范围。`MemoryStore.restoreBackup(source, destination, { acknowledgeRollback: true })` 只写新文件，不替换现用库。旧快照可能重现已删除内容，宿主应事先警示并获确认；备份目标需支持硬链接。无自动轮换。
- 更详细的接口参数、错误和安全限制以源码及双语开发文档为准；这仍是未经稳定承诺的内部开发 API。

## 最后已知验收

环境：Windows、Node.js `v26.15.1`、pnpm `12.30.1`。本轮实测：

```text
pnpm run typecheck                          PASS
pnpm run build                              PASS
pnpm test                                   PASS (29 passed, 0 failed, 1 skipped)
pnpm run bench:search                       PASS (10,000 synthetic memories)
```

仅 POSIX 权限用例在 Windows 跳过。收工复验未新增临时测试目录。故障排查入口：

- [存储与来源](test/sqlite.test.mjs)：作用域、锁竞争、过时写入、删除后重放、事件与来源回滚。
- [迁移与备份](test/backup.test.mjs)：v3 升级前快照、DDL 异常回滚、进程中断后热日志恢复、恢复到独立文件。不要手动删除 SQLite 日志。
- [数据交换](test/exchange.test.mjs)：预览后发生并发修改时必须重新判断冲突，旧导出不能覆盖已存在的墓碑。
- [检索边界](test/search.test.mjs)与[基准](test/search.bench.mjs)：收工复跑两个项目合计 10,000 条合成记忆，每组预热 5 次、测量 100 次。字面「数据迁移」、短词「快照」、分词「快照 SQLite」P95 分别为 0.82、2.61、0.87 ms。这是本机热查询的另一次采样，不是产品承诺。

重跑：

```powershell
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build
pnpm test
pnpm run bench:search
```

测试禁止把用户数据当 fixture；只用无敏感信息的合成内容。不要在项目、插件目录、profile 或 DSH checkout 中创建记忆数据库。

## 明确未实现 / 不可宣称

没有 DSH 插件、Cordis 权限适配、主智能体记忆工具、会话采集/注入、界面、宿主来源回查、自动抽取、模型调用、周期备份或安装包。真实对话验收尚未开始。SQLite 和备份不加密，逻辑范围不能替代文件权限。调用方负责筛选敏感内容，不能把 Core 当作凭据过滤器。Windows 以外的平台及真实负载尚未验证。

## 推荐下一步

按 [`ROADMAP.md`](ROADMAP.md) 继续 alpha.1：

1. 用户已选择 Core 优先；另行确认是否进入 DSH 接入。在此之前不安装、加载插件或修改 profile，不调用模型。
2. 用两个同项目会话、同工作区的另一个项目、另一个工作区验证隔离：同项目换会话仍能查到原决定，其他项目查不到。再验证工作区删除重建、项目映射失效和来源查阅撤权。身份缺失或有歧义时拒绝对应范围，不能按路径继承或回退全局。
3. 后续实现新主会话的规则采集、主智能体工具、敏感内容筛选及安装/重启/卸载验收。全库快照接口不得作为普通记忆工具暴露。

每项工作都要同时补合成测试、双语状态说明与真实可复现验证，并避免把后续 alpha.1 的未完成范围描述成已完成。

## Git 基线与复核

目标为 [ICU-bit/dreamora](https://github.com/ICU-bit/dreamora) 的 `origin/main`。本轮开发起点为 `942c875`，已在收工提交前核对 GitHub `main` 与该基线一致。该编号是父提交，不是本轮成果的提交号。

用 `git log -1 --oneline -- HANDOFF.md` 定位包含这份交接的提交。用 `git rev-parse HEAD` 和 `git ls-remote origin refs/heads/main` 比对当前两端，不能只看本地远端跟踪分支。后续推送须获得授权，遇到分叉先停下核对，不强推、不改全局 Git 配置。

---

本文件面向接手者，是状态交接而非对后续平台兼容、公开 API 稳定性或完整首版验收的承诺。
