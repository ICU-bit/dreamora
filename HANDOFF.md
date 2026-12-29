# Dreamora · 开发交接｜2026-12-29（最新：最小「记忆中心」UI + 10 条 owner-only HTTP 管理接口 + 第 5 个 `web` 真机组合根冒烟场景全绿）

> **硬性协作规则（用户 2026-12-28 明确要求）：每一次本地提交都必须同步更新本 `HANDOFF.md`**（进度、提交链、环境复现命令、踩坑与规避、测试计数、安全边界、下一步），保证开发中断后换人/新开会话能凭本文件直接接手。不要只在聊天里口头说明。

**当前交接状态（2026-12-29 记忆中心批次收口）：** 独立 Core 稳定；私有适配包 `@dreamora/dsh-plugin` 在上一批（`3506c1e`：scope 描述收紧 + `dreamoraData` 服务/6 斜杠命令 + 开放 turn fork 边界 + UI 调研文档）之上，本轮新增 ① **宿主管理 HTTP 接口**（`src/http-api.ts`）：10 条 owner-only POST 路由 `/api/dreamora-admin/{overview,list,create,correct,remove,source,export-json,export-markdown,import-preview,import-confirm}`，经软 `ctx.inject(['connection'])` 挂到官方 `ctx.connection.fetch.register`，配置 `enableAdminHttpApi` 默认 `true`；浏览器路径零信任（导出返回文本由浏览器 Blob 下载、导入走前端读文本 + 单次 token 预览/确认，绝不接收服务器文件路径；全库备份/恢复副本仍只走斜杠命令），子代理 `sessionId` 拒绝、`origin` 不从请求体读、来源走 `readAuthorizedSource`、密钥过滤复用模型工具。② **最小「记忆中心」客户端**（`src/client/`：`api.ts`、`MemoryCenter.tsx`、`index.ts`）：`inject=['slots']`，注册 `main` 面板与 `sidebar.panellist` 导航（`dist/client.js` 36,647 B，官方 `window.__ModuleLoader__.load` CJS 外壳，外部仅 `react` 与 `react/jsx-runtime`），支持范围切换/中文搜索/增改删/版本冲突提示/来源折叠/导入预览确认/导出下载，**模型工具数仍恒为 5**。全套 `typecheck`（5 步 `tsc` 含 `tsconfig.client.json`）与 `pnpm test` exit 0（Core 35 项：34 过 1 POSIX 跳过；适配器 **36** 项全过），隔离 `smoke:dsh` exit 0（**5 场景全过**：`ws` 43 / `bare` 12 / `ws-reboot` 10 / `install` 9 / **`web` 20** 项检查，真实 `HostConnectionService` 非 owner 10 路由全 403、后挂载自动注册、卸载全 404，真实 `ClientModuleRegistry` 收编并 `fetchBundle` 200 分发客户端 bundle，0 网络、0 模型调用、真实 home 0 差异）。**本轮提交仍仅做本地 `git commit`（同时刷新 C 盘 git bundle），未经用户授权不 push**；未写入真实 profile，未跑付费模型调用。**仍未验证**：带真实 `webServer` 端口的完整 `dsh-web-app` 浏览器会话（含“跳过模型设置进入记忆中心”是否被 onboarding 遮挡、真实点击/下载交互）。历史代推流程见下。**

**下次从这里开始（按顺序读）：**
1. 本文档本节（最新状态 + 环境复现 + 坑表 + 真机冒烟结果与剩余边界）。
2. `docs/zh-CN/dsh-adapter.md`（英文 `docs/en/dsh-adapter.md`）：适配层完整契约、5 个工具、三种 scope、`3.1 人工数据交换`、**`3.2 记忆中心 UI 与宿主管理 HTTP 接口`**、来源撤权规则、合成/真机冒烟验证矩阵与未验证项；`docs/zh-CN/ui-extension-research.md`（英文同名在 `docs/en/`）：UI 扩展机制调研 + 文末「实测落地补记」（含 tsdown/slot/VM/Core limit/graph url 实测修正）。
3. `packages/dsh-plugin/src/index.ts`、`http-api.ts`、`client/`（`index.ts`/`api.ts`/`MemoryCenter.tsx`）、`config.ts`、`exchange.ts`、`commands.ts`、`scope.ts`、`source.ts`、`tools.ts`，以及 `tsdown.client.config.mjs`、`tsconfig.client.json`、冒烟脚本 `scripts/smoke-dsh-profile.mjs`（`web` 场景在 `runChild` 末尾）。

### 1. Git 基线与提交链（截至 2026-12-29 本轮本地提交）

- 远端：`https://github.com/ICU-bit/dreamora`。截至 2026-12-28 末次推送前，远端 `origin/main` = `c0fc56d`；本次新增脚本与交接提交后也已由用户授权通过**云主机代推**推上 `origin/main`（用 `git ls-remote` 或远端比对确认最终哈希，本机直连 GitHub push 会 connection reset）。
- **本机 GitHub 网络事实与已验证代推流程（后续 push 直接照做，别再本机试 IP/hosts）**：本机 DNS 解析 `github.com` 的默认 IP 443 不通，换其他 GitHub IP（如 `140.82.114.4`）TCP 443 虽通但 TLS/HTTPS 阶段超时或被 reset，属 SNI 级阻断；本机无代理端口、无 `~/.ssh`。已验证可行流程：① 本机 `git bundle create <file> origin/main..main`（或 `<旧远端sha>..main`）打增量包，`FileBatchUpload` 上传拿到临时短链 URL；② `manage_environment(action="switch", env_id="vm")` 切到豆包云主机（Linux，可访问 GitHub），匿名 `git clone https://github.com/ICU-bit/dreamora.git` 后 `git fetch <bundle_url>` / `git pull` 快进对齐本地提交；③ 在本机用已登录 `ICU-bit` 的 `gh.exe auth token`（路径 `C:\Program Files\GitHub CLI\gh.exe`）临时取出 token（base64 传参、不落 git config、不打印明文），在云主机 `git push https://github.com/ICU-bit/dreamora.git HEAD:main` 时用 **Basic credential helper**（`username=x-access-token` + token；`Authorization: Bearer <gho token>` extraheader 会 401，勿用）；④ 推完在云主机删临时 clone/bundle，回本机 `manage_environment` 切回 `client:582478:1219772517211514`，执行 `git update-ref refs/remotes/origin/main <远端sha>` 并用 `git ls-remote` 或再次核对确认同步。云主机 `/tmp` 下执行 shell 命令结束后 cwd 会自动重置回会话工作目录，不影响 `/tmp` 内脚本执行。
- 本地 `main` 提交链（`origin/main` 当前指向 **`e2ce396`**，`c0fc56d` 及更早已全部推至远端；`e238969` 也已推至 `origin/main`）：
  1. **`b47d903`** `docs: sync local test counts and record scope isolation checks`（修正 3 处旧测试计数文档）。
  2. **`9dc4739`** `feat: add synthetic-verified DSH host adapter package`（新增 `packages/dsh-plugin` 源码 9 个 `.ts` + 4 个 `.mjs` 测试 + 配置与 `cordis.patch.yml` 等）。
  3. **`4d13ace`** `docs: record adapter handoff, environment guide, and per-commit HANDOFF rule`（写入“每次本地提交必须同步更新 HANDOFF.md”规则）。
  4. **`7c3e412`** `fix: make workspace and session query services optional in adapter`（硬 `inject` 改为 `['tools']`，`workspaceRegistry`/`sessionQuery` 经 `ctx.get` 动态解析；新增第 3 个集成测试覆盖缺服务激活/fail-closed/热挂载恢复；适配器 14 项测试）。
  5. **`597a0a2`** `test: add real isolated DSH profile smoke and tighten credential filter`：新增 `scripts/smoke-dsh-profile.mjs` 与根脚本 `smoke:dsh`；修复 `security.ts` 漏拦通用密钥赋值的问题（新增 `credential-assignment` 正则与正负例单测、规则采集拒写验证）；同步双语 README、`development.md`、`dsh-adapter.md` 与 `CHANGELOG.md`。
  6. **`398ea8b`** `build: bundle core inline with tsdown and verify official dsh plugin install/remove`：
     - 参考 GitHub 成熟社区插件 `kenz1117/dsh-engram`（91 星，用 `tsdown` 打包 + 内联私有引擎 + `@deepseek-ai/*` peer 标 `optional` + `packageManager: pnpm@10.15.0`）和 `STARDUSTLC666/dsh-dream`（依赖已发布到 npm 的外部包，不适合我们未发布的私有 Core），选用 **`tsdown@0.23.13`** 内联打包方案（未造轮子）。
     - 新增 `packages/dsh-plugin/tsdown.config.mjs`；`packages/dsh-plugin/package.json`：`build` 改为 `tsc -p tsconfig.json --emitDeclarationOnly && tsdown`；`@dreamora/core` 从 `dependencies`（`workspace:*`）移到 `devDependencies`，**删除运行时 `dependencies` 字段**；新增 `peerDependenciesMeta` 把 8 个 peer 全标 `optional: true`；修正过时的 `description`；`devDependencies` 精确添加 `"tsdown": "0.23.13"`（`pnpm-lock.yaml` 已同步）。
     - `scripts/smoke-dsh-profile.mjs`：父进程新增先在 `packages/dsh-plugin` 目录 `pnpm pack` 出自包含 tarball；子进程循环新增第 4 模式 **`install`**（独立 `dsh-home-install`），调官方 `runPluginCommand` 离线完成 tarball 安装/自动激活 bundle/加载验收/卸载/卸载后启动与 DB 保留验收，并对 pnpm 孙进程用 `NODE_OPTIONS` preload 拦截 TCP。
     - 适配器 4 个测试文件原本就只 import `../dist/index.js`，现在该文件是 tsdown 单文件 bundle，因此 14 项适配器单测直接验证打包产物。
     - 同步 `docs/zh-CN/dsh-adapter.md`、`docs/en/dsh-adapter.md`、`docs/zh-CN/development.md`、`docs/en/development.md`、`README.md`、`README.zh-CN.md`、`CHANGELOG.md`。
  7. **本交接文档所在最新提交** `test(smoke): verify fork inherited prefix boundaries on real session store`（用 `git log -1 --oneline -- HANDOFF.md` 查实际短 hash）：
     - 只改 `scripts/smoke-dsh-profile.mjs`（`ws` 分支在 `h1` 断开后重挂断言之后、非 `user` `source.kind` 断言之前插入真 fork 块，自包含 `try/finally` 清理 `forkHandle` 与 `ws1.detachSession`），**不改任何适配器运行时代码**（核对 `source.ts`/`capture.ts`/`index.ts` 后确认现有防线逻辑正确）。
     - 新增 5 项真实 fork 断言（`ws` checks 25 → 30）：官方 `observeSession` → `obs.data.fork` → `createFromData` → `attachSession` 链路（`origin===undefined`、`isSeeded===true`、`inheritedEventCount===cutSeq+1`、主会话 5 工具在 fork 中可见）；seed 重放不重复采集切点前 `记住：` 消息且不污染 `lastUserSeq`；`dreamora_source` 显式传前缀 locator 被拒 + 直接调 `readAuthorizedSource`（仅桩 `store.get` 关联行、用真实 `sessionQuery.readEvent` 与真实 `wsRegistry`）命中 `seq < window.inheritedEventCount` 精确返回 `SOURCE_REVOKED` 且零文本泄漏；切点后真人 `记住：` 消息在 fork 中正常采集并关联来源、从其他主会话经真实 `sessionQuery.readEvent` 逐字读回；dispose fork Agent 后持久化来源仍可读回逐字原文。
     - 同步 `docs/zh-CN/dsh-adapter.md`、`docs/en/dsh-adapter.md`、`CHANGELOG.md` 与本 `HANDOFF.md`（即 `c0fc56d`）。
  8. **`e238969`** `test(smoke): verify real DeepSeek model tool loop in isolated DSH`（已在 `origin/main`）：
     - 新增 `scripts/smoke-dsh-llm.mjs`（真实模型对话 loop 冒烟脚本，支持默认 API Key 模式、`--dry-run` 纯离线自检、`--account` 账户浏览器授权登录模式）与更新本 `HANDOFF.md`，**不改适配器运行时代码与根 `package.json`**。
     - 已在隔离 `DSH_HOME`/`DSH_AGENTS_HOME` 下用 `DEEPSEEK_API_KEY`（`deepseek-official` / `deepseek-flash`）实测 4 组真实模型回合全过；`--dry-run`、`typecheck`、离线 `smoke:dsh` 均 exit 0；真实 home 元数据差异 0，临时目录物理清理。
     - 详细结果、模型行为发现与复现命令见第 3 节第 7 组坑与第 6 节。

  8b. **`e2ce396`** `test(smoke): verify real dreamora-test profile install and cleanup`（当前 `origin/main` 指向此提交）：新增隔离脚本在真实 `~/.dsh` 下建独立 `dreamora-test` profile 做离线安装/真模型工具 loop 验收并彻底卸载清理（日常 profile 0 改动，模型限定 `deepseek-official/deepseek-flash`）。后续用户回来再需要跑模型验收时才执行。

  9. **`3506c1e`** `feat: add human-only data exchange commands and open-turn fork boundary checks`（本地提交，未 push）：
     - 代码：`src/tools.ts` 收紧 `scope` 描述；新增 `src/exchange.ts`（`createDreamoraDataAdmin`）、`src/commands.ts`（6 斜杠命令 + 动态 `commands` 生命周期），修改 `src/index.ts`（`ctx.provide('dreamoraData', dataAdmin)`、`registerDataCommandsLifecycle`、卸载先 `clearPending()` 再关库、re-export 管理与命令接口）。运行时仍 0 外部 `dependencies`（`@dreamora/core` 继续内联进 `dist/index.js`），模型工具数保持 5。
     - 测试：新增 `packages/dsh-plugin/test/data-exchange.test.mjs`（8 项全过，适配器总测试数 14 → 22）；扩展 `scripts/smoke-dsh-profile.mjs`（`ws` 增 8 项数据交换检查 + 5 项开放 turn 内 fork 切点检查共 30 → 43；`bare` 增 1 项无工作区时数据交换 fail-closed 检查 11 → 12）。
     - 文档：同步 `docs/zh-CN/dsh-adapter.md`、`docs/en/dsh-adapter.md`（顺带修正旧文 `security-locator` 6→5 项笔误与 bundle/tarball 体积）、`docs/zh-CN/development.md`、`docs/en/development.md`、`CHANGELOG.md`，新增 `docs/zh-CN/ui-extension-research.md` 与 `docs/en/ui-extension-research.md`，并更新本 `HANDOFF.md`。
     - **本次提交未 push**（等用户回来授权后再走云主机代推；C 盘备份目录已存有对应 `repo-backup-<shortHash>.bundle` 兜底）。
  10. **本交接文档所在最新提交** `feat: add Memory Center UI and owner-only host admin HTTP API`（用 `git log -1 --oneline` 查实际短 hash；本地提交，未 push）：
      - 新增宿主 HTTP 管理接口 `packages/dsh-plugin/src/http-api.ts`（10 条 POST `/api/dreamora-admin/*` 路由，软 `ctx.inject(['connection'])` 动态挂载与卸载注销，配置 `enableAdminHttpApi` 默认 `true`）；`src/index.ts` 接线并在条件开启时调用 `registerAdminHttpLifecycle`；`src/config.ts` 新增 `enableAdminHttpApi`；`src/tools.ts` 导出 `memoryErrorMessage`/`prepareTags` 供复用。
      - 新增客户端 `src/client/{api.ts,MemoryCenter.tsx,index.ts}`、`tsconfig.client.json`、`tsdown.client.config.mjs`；`package.json` 增加 `./client` 导出、`dsh.client`（`platform: 'web'` + 3 个 inject 包）、构建与类型检查脚本以及 React/UI 类型 devDependencies（运行时 `dependencies` 仍为空）；根 `package.json` `typecheck` 串入客户端 tsc，`pnpm-lock.yaml` 同步。
      - 新增测试 `test/http-api.test.mjs`（9 项）与 `test/client-ui.test.mjs`（5 项）：适配器测试总数 **22 → 36 全过**。扩展 `scripts/smoke-dsh-profile.mjs` 新增第 5 场景 **`web`（20 项检查全过）**：独立 `dsh-home-web`/`db-web`/`dreamora-smoke-web`，把 bare 分支 `else` 收紧为 `else if (isBare)`。
      - 同步双语 `dsh-adapter.md`、`development.md`、`CHANGELOG.md`、双语 `ui-extension-research.md`（追加实测落地补记）与本 `HANDOFF.md`。提交后已刷新 C 盘备份目录的 `repo-backup-latest.bundle` 与 `repo-backup-<shortHash>.bundle`。

- 接手先跑 `git status -sb` 与 `git log --oneline -10`。后续新提交仍需用户授权才 push（push 走上述云主机代推流程）。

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
  最后一次实测（2026-12-29 记忆中心批次提交前）：`typecheck` exit 0（5 步 tsc，含客户端 `tsconfig.client.json`）；`build` exit 0（宿主 `dist/index.js` **119,098 B**，`.map` **225,533 B**；客户端 `dist/client.js` **36,647 B**）；`pnpm test` exit 0：Core **35 项（34 过、0 失败、1 个 POSIX 跳过）**，适配器 **36 项全过（0 失败 0 跳过，7 个测试文件：6 个文件 31 项跑 `dist/index.js`，`client-ui` 5 项跑 `dist/client.js`）**；`node scripts/smoke-dsh-profile.mjs` exit 0（`pnpm pack` tarball **104,643 字节**；**5 个子进程场景全过**：`ws` **43** 项/24 工具、`bare` **12** 项/29 工具、`ws-reboot` **10** 项/跨进程持久化与来源逐字回读、`install` **9** 项/官方 `runPluginCommand` 离线安装卸载全链路、`web` **20** 项/真实 `HostConnectionService` 与 `ClientModuleRegistry` HTTP 与 bundle 分发卸载验收；各子进程 boot 约 2.9–3.2 秒，网络尝试均为 0，pnpm 孙进程 preload TCP 拦截 0 命中，真实 `~/.dsh` 与 `~/.agents` 元数据 0 差异，临时目录自动清理）。**注意**：跑 `node scripts/smoke-dsh-profile.mjs` 前也要保证 `$shimDir`（pnpm 10 shim）在 `PATH` 且 `SMOKE_PNPM_CJS` 指向纯 JS `pnpm.cjs`（脚本内部 spawn `pnpm pack` 与官方 `runPluginCommand`）。
- 包依赖与打包注意：`autoInstallPeers` 已统一关闭（`pnpm-lock.yaml` 里 `settings.autoInstallPeers: false`）。`packages/dsh-plugin` 所有编译期 peer 依赖以精确 `0.4.0-rc.1` 显式写在 `devDependencies`（另含 `@dreamora/core: workspace:*` 与 `tsdown: 0.23.13`），构建时全部内联或外置，**安装产物没有任何运行时 `dependencies`**。改依赖安装时**务必带 `--config.auto-install-peers=false`**。`package.json` 的 `engines.dsh` 声明为 `>=0.4.0-rc.1 <0.5.0`。
- 手动打包命令（如需单独打出 `.tgz` 安装测试）：在 `packages/dsh-plugin` 目录执行（**不要在仓库根目录 pack**，根包名是 `dreamora` 会把整个 monorepo 打进去）：
  ```powershell
  Set-Location -LiteralPath 'F:\如我所梦\packages\dsh-plugin'
  & 'C:\Program Files\nodejs\node.exe' $pnpmCjs --config.manage-package-manager-versions=false --config.package-manager-strict=false pack --pack-destination $env:TEMP
  ```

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
   - DB 文件名必须绝对路径、`.sqlite` 结尾、`resolve(filename) === filename`（**不能混用 `/` 和 ``**，否则直接抛 `MemoryError: DATABASE_LOCATION`！）、不在仓库根内也不在 `process.cwd()` 内、父目录已存在且 `realpathSync.native(dirname) === dirname`。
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
5. **打包（tsdown）与官方 `dsh plugin` 安装器踩坑（本次新踩，均已解决）**：
   - **私有 `workspace:*` 依赖阻塞外部安装**：原 `dependencies: { "@dreamora/core": "workspace:*" }` 只在 monorepo 内有效；`@dreamora/core` 私有且未发布 npm，外部 profile `pnpm add` 无法解析。解法是把 Core **内联打包**进 `dist/index.js`（Core 本身零外部依赖，纯 Node 内置模块），`@dreamora/core` 放 `devDependencies` 仅供构建解析，运行时 `dependencies` 清空。
   - **tsdown v0.23 三个默认/弃用差异**：①`platform: 'node'` 下 `fixedExtension` 默认 `true` 会输出 `dist/index.mjs`（覆盖不到 `package.json` `main` 指向的 `dist/index.js`），必须设 `fixedExtension: false`（`package.json` `type: module` 时输出 `.js`）。②`external` / `noExternal` 已弃用，改用 `deps.neverBundle` / `deps.alwaysBundle`（tsdown 默认打包 `devDependencies`、外置 `dependencies`/`peerDependencies`；我们还加了 `deps.onlyImport: [/^@deepseek-ai\//]` 让构建在产物引用非宿主包时直接报错，这是最有效的硬护栏）。③`deps.onlyBundle` 对经 workspace 链接到 `packages/core`（真实路径不在 `node_modules` 下）的包会提示“not used in the bundle”，不必加 `onlyBundle`。另外 `build` 让 `tsc` 用 `--emitDeclarationOnly` 只产 `.d.ts`、tsdown `clean: false, dts: false` 只产 `dist/index.js` + `.map`，这样 `dist/` 里不会残留旧的 `config.js` 等零散 JS 文件，也不会残留 `.mjs`。
   - **`.d.ts` 纯类型引用说明**：`dist/*.d.ts` 中仍有 `import ... from '@dreamora/core'`（`MemoryStore`/`Scope` 等纯类型），DSH loader 只读 `.js` 不读 `.d.ts`，运行时与安装完全无影响（已在隔离 tarball 安装验收证实）；若未来公开发布给外部 TS 项目用，可再改 `tsdown` `dts` 内联声明。
   - **`pnpm pack` 工作目录**：根 `package.json` 的 `name` 是 `dreamora`，在仓库根跑 `pnpm pack` 会打出含整个 monorepo 的包；必须在 `packages/dsh-plugin` 下（或 `--filter @dreamora/dsh-plugin`）执行 `pack --pack-destination <dir>`。
   - **官方 `dsh plugin` 架构**：`dsh/src/plugin.ts` 的 `runPlugin` 处理 `allow-version`/`revoke-version`/`version-exemptions` 后，把其余参数原样交给 `@deepseek-ai/dsh-plugin-manager/operations` 的 `runPluginCommand(context, args, options)`（`context` 含 `{ profile, dir, installAnchor, cwd }`）。`runPluginCommand` 内部 `initProfile`（若缺 `package.json`）并加文件锁后调 `runProfilePnpm`：
     - 官方 profile `initProfile` 写出的 `pnpm-workspace.yaml` 自带 **`nodeLinker: hoisted` 和 `autoInstallPeers: false`**。
     - 调 pnpm 用 `execa(options.command ?? 'pnpm', [...options.args, ...args.map(a => anchorPathSpec(a, context.cwd))], { cwd: dir, env, ... })`——因此本机可以设 `options.command = process.execPath`、`options.args = [pnpmCjs, '--config.manage-package-manager-versions=false', '--config.package-manager-strict=false', '--config.auto-install-peers=false']` **直接指定纯 JS pnpm 10，完全绕开 PATH 上的坏 pnpm 12**（无需绕过官方安装器！）。
     - `options.execution: 'service'` 会捕获 stdout/stderr 到 `result.output`、支持 `idleTimeoutMs` 静默超时杀进程树、`killDescendants` 终止子进程组；`options.env` 合并在 `scrubbedParentEnv()` 之后（`{...scrubbedParentEnv(), ...options.env}`），显式传的 env 必定生效。
     - 安装前 preflight 与安装后兼容性检查（含 `engines.dsh` 与 `bundleComponentManifests`、`dsh.bundle.patch` 可加载性）不过会**自动恢复 `package.json`/`pnpm-lock.yaml` 并重新 install 回滚**；通过后若 `activateNewBundles !== false`（默认 `true`）会调 `reconcile` **自动把新装的含 `dsh.bundle` 包写进 `dsh.profile.bundles`**，`remove` 后也会自动从 `bundles` 移除。`options.expected = { name, version }` 可额外指定精确包版本校验（`dsh plugin` CLI 本身不传 `expected`，靠默认 reconcile）。
   - **pnpm 10 子命令 flag 差异**：`pnpm add <pkg> --offline --ignore-scripts` 合法，但 **`pnpm remove` 不接受 `--offline`、`--ignore-scripts`、`--reporter` CLI flag**（报 `ERROR Unknown options`）。跨子命令通用配置一律放进 `options.env` 的 `npm_config_offline: 'true'`、`npm_config_ignore_scripts: 'true'`、`npm_config_reporter: 'append-only'`。
   - **Windows `NODE_OPTIONS` 吃反斜杠**：`NODE_OPTIONS=--require "C:\Users\..."` 会被 Node 的 options 解析器把 `` 当转义符去掉（报 `Cannot find module 'C:Usersnomore...'`）。必须先 `preloadPath.replaceAll('\\', '/')` 转成 `C:/Users/...` 再拼进 `NODE_OPTIONS`。
   - **孙进程彻底断网与零真实 home 污染**：除了当前子进程 patch `net`/`http`/`https`/`fetch`，给 `pnpm` 孙进程环境设 `NODE_OPTIONS = --require <纯 CJS preload>`（preload 内 `require('node:net')` patch `net.Socket.prototype.connect` 与 `tls.connect`，非命名管道立即写 `SMOKE_NET_ATTEMPT_LOG` 文件并抛错，最终断言日志文件为 0 行）。同时孙进程 env 里把 `HOME`/`USERPROFILE`/`APPDATA`/`LOCALAPPDATA`/`XDG_CONFIG_HOME`/`XDG_CACHE_HOME`/`XDG_DATA_HOME`/`TEMP`/`TMP`/`npm_config_userconfig`/`npm_config_globalconfig`/`npm_config_store_dir`/`npm_config_cache` **全部指向 `smokeRoot` 内路径**，确保 pnpm 不读真实 `~/.npmrc`、不写真实 pnpm store/cache。
6. **真 Session store 上 fork 继承前缀验收踩坑（本次新踩，已解决）**：
   - **活会话 fork 前严禁调 `session.data.flush()`**：首次测试在 `await h1.agent.session.data.flush()` 处直接炸 `Error: append seq mismatch for "<id>": expected 6 at index 0, got 0`（`dsh-session-persistence` `assertContiguous` ← `JsonlSessionHandle.persistContiguous`）。原因写在 `dsh-session-data-persisted/lib/index.js` 43–50 行注释里：会话进入 store 后，新提交的事件由持久化后端的 `session/event` 监听器经同一写句柄写入，`flush()` 会把 `storedCount` 之后的事件**再 append 一次**（它只用于 entry 前 buffer 的初始 seed/恢复 closers 落盘）。**不要手动 flush**。
   - **官方 `forkSession` 标准调用顺序**（`dsh-api-session-controller/lib/index.js` 856–918 行）：`const obs = await ctx.get('sessionQuery').observeSession(sourceSessionId)` → `childData = await obs.data.fork(childId, { at: cutSeq, meta: {} })`（`childId` 官方格式 `` `session-${randomUUID()}` ``）→ `obs[Symbol.dispose]?.()` 释放 observation → `forkHandle = await ctx.get('agents').createFromData(childData)` → `await ws.attachSession(childId)`（先 `createFromData` 再 `attachSession`）。`childData` 的所有权移交 `createFromData`（内部 `startAgent` 会在 session 进 store 前对 childData 调一次 `data.flush()`，由 `forkHandle.dispose()` 负责关闭），**不要在外部重复 close `childData`**。整条链路不驱动模型循环、0 网络调用。
   - **普通 fork 的身份字段**：用户普通 fork（`meta: {}`）的 `header.origin === undefined`（是普通主会话，**不会被**子代理 `restrict` mask，5 个 `dreamora_*` 工具可见）且 `header.isSeeded === true`，与未分叉主会话的真正区分字段是 **`inheritedEventCount`**（= `cutSeq + 1`），`session/end-seed` marker 位于 `seq === inheritedEventCount`。
   - **为什么不能只靠公开工具测到 `source.ts` 第 106 行**：`lastUserSeq` 只在 `extractLiveRealUserMessage`（要求 `origin === undefined` 且 `seq >= inheritedEventCount`）通过后更新，因此公开工具永远不会把 `seq < inheritedEventCount` 的前缀 locator 自动挂进 `memory.sources`。纯工具路径下给 `dreamora_source` 传前缀 locator 命中的是第 71 行 `SOURCE_NOT_LINKED`（链接检查）。要真实覆盖第 106 行 `seq < window.inheritedEventCount -> SOURCE_REVOKED`，本次做法是**只桩掉 `store.get` 返回一条含目标 `sourceId` 的关联来源行**（越过链接检查），而 `workspaces` 传真实 `wsRegistry`、`sessionQuery` 传真实 `ctx.get('sessionQuery')`、直接调打包产物导出的 `readAuthorizedSource`；并先断言真实 `readEvent` 返回的 `window.target` 确实为可读 `user/message` 且 `window.inheritedEventCount === cutSeq + 1`，从而证明拒绝来自 fork 前缀边界守卫本身而非 `NOT_FOUND`。
7. **真实模型 agent loop 与 DeepSeek 认证踩坑（本次新踩，均已核实源码）**：
   - **模型句柄必须显式 `select` 模型**：自定义组合根里 `await ctx.get('agents').create(...)` 出来的 agent **不会自动套用 `agentDefaultModel`**，直接 `agent.followup` 会报错 `Agent ... has no provider/model: set AgentOptions.provider and AgentOptions.model or record a model selection`。每个用于对话的 agent 句柄创建并 `attachSession` 后都要显式 `await agent.model.select({ provider: 'deepseek-official', model: 'deepseek-flash' })`（`model.select` 用 `await` 兼容同步/异步）。
   - **API Key 模式凭据读取已验证**：`dsh-llm-deepseek-api-key`（provider 常量 `deepseek-official`，默认 baseURL `https://api.deepseek.com/anthropic`，请求走 `x-api-key`/Bearer 由 `deepseekAuth` 封装）经 `resolveCredentialRef` → `credentials.resolve('DEEPSEEK_API_KEY')`；即使挂载了 `credentials` 服务（`dsh-credentials-local`），其内部也会在受管 store 为空后回退读进程环境变量（`dsh-credentials-local/lib/index.js` 第 521 行 `getFrom(ref, ['process'])`）。`https://api.deepseek.com/models` 实测返回模型 id：`deepseek-flash`、`deepseek-v4-pro`（默认选 `deepseek-flash` 即可用）。
   - **官方账户登录（`--account` 模式，`deepseek-account` 路由）源码事实**：
     - 账户 token 存 `<DSH_HOME>/.credentials.yaml` 的 `records['deepseek-account-platform/default']`（`kind: 'grant'`），请求头为 `x-dsh-auth-token`（由 `llm-deepseek-account` provider `'deepseek-account'` 使用，计费方式与开放平台 API Key 钱包完全分开）。官方 `headless` profile 默认 `disabled: true` 关掉了 `credentials`/`authorization`/`deepseek-account` 且无 `workspaceRegistry`，所以不能直接用 `dsh headless` 做记忆测试，须自建 `dsh-base` + overlay `workspace` 组合根。
     - **`startSignIn` 强依赖宿主已挂载 `webServer` 服务**（`dsh-deepseek-account/lib/index.js` 第 1687 行 `if (this.ctx.get('webServer') === void 0) throw new PlatformAuthError('protocol')`）。`webServer` 不在 `dsh-base` 里；可在登录 overlay `insert: [{ id: 'webserver', name: '@deepseek-ai/dsh-host-webserver', config: { host: '127.0.0.1', port: 0 } }]` 挂载（不需要 `webStartup` 服务，`port: 0` 系统自动分配端口）。OAuth 回调匹配规则：`callbackOrigin` 必须精确等于 `http://127.0.0.1:${webServer.port}/`（浏览器请求的 `Host` 头 `new URL('http://' + host).href` 必须等于 `callbackOrigin.href`），路径固定 `/oauth/callback`。
     - **`getState()` 是 async 方法，必须 `await`**：漏写 `await` 时拿到的是 Promise，`st.attempt` 为 `undefined` 且 `JSON.stringify(Promise)` 输出 `{}`，会让人误判为“服务没状态/卡在 initializing”。同理 `startSignIn(client, callbackOrigin, loginSource)` 也是 async，`loginSource` 只能传 `'web'` 或 `'desktop'`（不要传自定义字符串）。授权 URL 在 `getState()` 返回的 `state.attempt.authorizeUrl`（`phase === 'waiting-browser'` 时有效，后续 `update` 会抹掉该字段），成功标志是 `state.status === 'credential-stored'`。账户 grant 若只落在临时 `DSH_HOME`，测完务必连同临时目录物理删除。
     - **`explorer.exe` 不在 `System32` 下**：在精简 PATH（只含 `C:\Windows\System32`）下 `spawn('explorer.exe', ...)` 会报 `ENOENT`；若子进程未挂 `.on('error')` 监听器，Node 会抛 **Unhandled 'error' event** 直接杀掉父进程（后台任务失败还会连带回收子进程树，导致用户去浏览器授权时本地回调端口已无人监听）。规避：用绝对路径 `C:\Windows\explorer.exe` + `opener.on('error', () => {})` + `opener.unref()`，或直接读 `authorize-url.txt` / `login-child.log` 把链接交给用户打开。
   - **真实模型 scope 选择行为（设计契约内的重要发现，非 bug）**：`dreamora_save`/`dreamora_search` 等工具 `scope` 默认均为 `'workspace'`，且描述写的是 `workspace (default), project ..., or global (explicit cross-project user preferences only)`。首轮用“我常用的测试代号是「蓝鲸417」，请记住它”让模型自由选 scope 时，`deepseek-flash` **主动传了 `scope: 'global'`**（因“用户常用偏好”语义命中描述里的 user preferences）；而搜索严格只搜单一 scope、不跨 scope 展开，所以 `workspace` 搜索查不到 `global` 记忆（`dreamora_search` 返回空数组但 `dreamora_save` 本身成功且正文正确）。因此测试脚本在提示词中明确指定 `scope="workspace"`（仍不加 `记住：`/`记一下：` 前缀，验证纯模型工具判断与跨会话工作区隔离）。若希望普通偏好默认落 workspace、只有用户明确要求跨项目通用才落 global，后续可考虑把 `tools.ts` 中 `scope` 参数描述收紧（如 `ONLY when the user explicitly asks to remember across all projects`）——属于可选产品取舍，未在本次提交修改运行时代码。
   - **`dreamora_forget` 必填参数**：`memoryId` 与 `revision`（正整数，模型需先 `dreamora_search` 拿到当前 revision 再删）必填，`scope` 默认 workspace；删除写墓碑（revision +1、清正文/tags/sources），`isError` 只在工具层抛错时为 true，业务失败返回 `{ ok: false, code, ... }`（因此测试同时用宿主直连 `dreamora_search` 断言原 `memoryId` 已查不到作为强终态断言）。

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

- 本机 DSH 现状：全局 npm CLI 为 **`@deepseek-ai/dsh@0.4.0-rc.1`**（路径 `C:\Users\nomore\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh`，包内带 `src/*.ts` 源码和全部 `@deepseek-ai/dsh-*` 子包 `src`+`lib`）。**更正此前误读**：`~/.dsh/dsh-runtimes/dsh-primary-runtime/runtime.json` 里 `desktopVersion: "0.4.0-alpha.1"`，并无 `0.3.0-rc.4`（`0.3.0-rc.4` 只是 `desktop` profile 里 `@deepseek-ai/dsh-subagent-codex` 的依赖版本）；runtime 目录只是桌面自带 Node/pnpm/Python 工具链，官方 `getDshRuntimeVersion()` 取 `dsh-app-boot` 包版本（`0.4.0-rc.1`），`engines.dsh` 预检不会被拦截。插件当前跑在 `0.4.0-rc.1` 宿主上。
- **官方隔离环境变量**（`@deepseek-ai/dsh-home-paths`）：`DSH_HOME`（覆盖 `~/.dsh`）和 `DSH_AGENTS_HOME`（覆盖 `~/.agents`）。任何隔离冒烟必须**同时**把这两个环境变量指向全新的临时目录，并设 `DSH_TELEMETRY_DISABLED=1`（非空即关闭 OTel 上报；也建议在 overlay 里把 `session-telemetry-otel` 行设为 `disabled: true`）。测试前后对比真实 `~/.dsh` 与 `~/.agents` 的文件元数据（路径+大小+mtime，**不读会话正文**）确认零改动。
- **官方 profile 机制**（读自全局 DSH `src/args.ts`、`src/plugin.ts`、`src/profile-boot.ts`）：
  - 配置组合顺序：profile `package.json` 的 `dsh.profile.bundles` 各包的 `dsh.bundle.patch` → profile 目录 `cordis.patch.yml` → `$DSH_HOME/cordis.patch.yml` → `--patch` overlays → telemetry 开关。`prepareProfile` 会往 profile 目录写空根 `cordis.yml`（所以 `--dump-config` 虽“不挂载插件”，也必须在隔离 `DSH_HOME` 下跑！）。
  - `dsh plugin --profile <name> add <pkg>` 底层是 `runPluginCommand` → `runProfilePnpm`（向 profile 目录跑 `pnpm`，参数经 `options.command`/`options.args` 可指定成 `node pnpm.cjs ...` 绕开本机坏 pnpm 12）。**隔离环境 `runPluginCommand` 已在本次第 6 笔提交验证通过**（见第 3 节坑表第 5 组与第 6 节），不必再绕过官方安装器；剩下未做的是把包装进用户真实 `~/.dsh`（需用户拍板）。
- **重要发现（已在最新提交修正）：`workspaceRegistry` 不在 `dsh-base` 里，且硬 inject 会卡死无 workspace 的 profile！**
  - `dsh-base` 的 patch 里有 `tools`（`dsh-tools`）、`tool-registry-native`、`system-prompt`、`agent`（`dsh-agent`）、`agent-loop`、`session-query-sqlite`（提供 `sessionQuery`，默认 `path: ':memory:'`、`openAt: never`），**但没有 `workspaceRegistry`**。
  - `workspaceRegistry`（默认导出 `WorkspaceRegistry` Service 类）由 **`dsh-web-app`（以及 `dsh-sdk-app` 相关层）** 的 `- id: workspace / name: '@deepseek-ai/dsh-workspace'` 挂载。
  - 因此若插件写死 `inject = ['tools', 'workspaceRegistry', 'sessionQuery']`，在不带 workspace 的 profile（如 `headless`、裸 `base`）里会**永远卡在 fiber 等待注入、静默不启动**。修正方向：硬 `inject` 只保留 `['tools']`，在 `apply`/回调中通过 `ctx.get('workspaceRegistry')` 和 `ctx.get('sessionQuery')` 动态取服务并做 fail-closed 包装（缺 `workspaceRegistry` 时 scope 操作返回 `SCOPE_UNAVAILABLE`；缺 `sessionQuery` 时 `dreamora_source` 返回拒绝但基础增删查仍可用）。
- 社区参考（已实际用于本轮方案选型）：`kenz1117/dsh-engram`（91 星，`tsdown` 打包 + `copy-engine.mjs` 内联引擎 + peer `optional: true` + pnpm 10）是本插件内联 Core 方案的直接参考；`STARDUSTLC666/dsh-dream`（15 星，外部 `dependencies` 放已发布 npm 的 `@stardustlc/dsh-updates`）与 `Phant0Meow/dsh-meow-memory`（436 星）仅作机制参考，未引入它们的代码或依赖。

### 6. 隔离真机冒烟执行结果（已完成）与后续可选方向

`scripts/smoke-dsh-profile.mjs`（根命令 `pnpm run smoke:dsh`）已落地并全绿通过，结构如下（后续回归直接跑即可，不必重写）：

- **父进程安全护栏与打包**：快照真实 `~/.dsh` 与 `~/.agents` 的文件元数据（仅路径/类型/size/mtimeMs，**从不读文件内容**，不跟随 junction），断言冒烟前后元数据完全一致（0 差异才判 PASS，放在 `finally` 中即使子进程失败也强制比对）。先用 `pnpm pack`（`cwd: packages/dsh-plugin`）打出 tarball 到 `smokeRoot/pack`，再给 5 个子进程注入全新临时 `DSH_HOME`（`install` 用独立的 `dsh-home-install`，`web` 用独立的 `dsh-home-web`）、`DSH_AGENTS_HOME`、`DSH_TELEMETRY_DISABLED=1`、删除凭据 env、`cwd` 设为临时目录，并传 `SMOKE_PLUGIN_TARBALL` 与 `SMOKE_PNPM_CJS`。
- **子进程断网与硬隔离**：启动前校验 `DSH_HOME`/`DSH_AGENTS_HOME` 位于临时 `SMOKE_ROOT` 下；patch `fetch`/`http.request`/`https.request`/`net.Socket.prototype.connect`/`net.connect`/`tls.connect` 拒绝所有 TCP 出站并记录次数（放行本地命名管道 IPC），断言 `networkAttempts.length === 0`。
- **5 个子进程场景（全部真实 DSH `0.4.0-rc.1` `loadProfile` + `createRuntimeResolution` + `boot` + `PluginPackages` + `auditStartupEntries`）**：
  1. `ws`（junction 链接 + `dsh-base` + overlay 插入 `workspace` 行）：**43 项检查全过**（原 25 项 + 5 项干净切点 fork + 5 项开放 turn 内切点 fork + 8 项人工数据交换冒烟检查），主会话 24 工具（5 个 Dreamora + 19 个官方）。
  2. `bare`（纯 `dsh-base`，无 `workspaceRegistry`）：**12 项检查全过**，插件 ACTIVE、5 工具注册、`SCOPE_UNAVAILABLE` fail-closed（含 `dreamoraData` 与斜杠导出 fail-closed 不写文件）、规则采集空跑、子代理仍 mask。
  3. `ws-reboot`（新子进程重启同一 `dshHome` 与同一 DB）：**10 项检查全过**，跨进程 `wsRegistry.get` 找回工作区、`workspace`/`project` 记忆与 UUID 绑定 JSON 保留、`dreamora_source` 对上一进程历史会话读回逐字原文（`matchesOriginalText: true`），boot 约 3.5 秒。
  4. `install`（无手工 junction，全新临时 `dsh-home-install`）：**9 项检查全过**——① `pnpm pack` tarball（104,643 B）就绪；② 官方 `runPluginCommand` `add` 离线 exit 0；③ `dsh.profile.bundles` 自动变为 `['@deepseek-ai/dsh-base', '@dreamora/dsh-plugin']`；④ 安装包 `realpath` 在临时 profile 内（非仓库链接）、`dependencies` 为空、无单独 `@dreamora/core`；⑤ 对安装出的包 `loadProfile`（`skippedBundles=[]`）+ `boot` 验收通过（5 工具 ACTIVE、临时 DB 生成非空、`dreamora_save`/`search` 正常、`api_key = sk-...` 被内联过滤器以 `SENSITIVE_CONTENT` 拒绝、子代理 mask 生效）；⑥ 官方 `runPluginCommand` `remove` 离线 exit 0，`package.json` 依赖与 `bundles` 同步移除；⑦ 卸载后再 `boot` 正常，工具表 0 个 `dreamora*`；⑧ 原 SQLite DB 完整保留在磁盘上；⑨ pnpm 孙进程 `NODE_OPTIONS` preload TCP 拦截日志 0 行（同时进程内 `networkAttempts` 也为 0）。
  5. `web`（独立 `dsh-home-web` 与 `db-web`，profile `dreamora-smoke-web`）：**20 项检查全过**，详见 `docs/zh-CN/dsh-adapter.md` `7 `web` 场景清单（后挂载真实官方 `HostConnectionService` 自动挂 10 路由、viewer 全 403、GET 404、子代理 sessionId 回退、HTTP CRUD/中文搜索/版本冲突/密钥拒绝/跨工作区隔离、来源逐字读、导出/预览/确认单次 token、真实 `ClientModuleRegistry` 收编与 `fetchBundle` 200/405、dispose 后 10 路由全 404）。
  - 调试临时目录默认全部自动清理；排查失败可加 `SMOKE_KEEP_TEMP=1` 保留现场，或用 `DSH_INSTALL_ANCHOR=<.../@deepseek-ai/dsh/package.json>` 指向其他机器上的 `0.4.0-rc.1` 安装，用 `SMOKE_PNPM_CJS=<.../pnpm.cjs>` 指定 pnpm 10 入口。

**真实 DeepSeek 模型对话 loop 冒烟（`scripts/smoke-dsh-llm.mjs`，2026-12-28 已实测全过）：**
- 复现命令（先确保已构建 `dist/index.js`）：
  ```powershell
  $env:Path = "C:\Program Files\nodejs;C:\Windows\System32;C:\Windows;E:\PACKAGE\Git.Git\cmd"
  Set-Location -LiteralPath 'F:\如我所梦'
  & 'C:\Program Files\nodejs\node.exe' scripts/smoke-dsh-llm.mjs --dry-run   # 纯离线自检（假 key，验证断网护栏非 DeepSeek 必拦）
  $env:DEEPSEEK_API_KEY = 'sk-...'                                         # 只在当前进程环境变量设置，勿写入文件
  & 'C:\Program Files\nodejs\node.exe' scripts/smoke-dsh-llm.mjs            # 真实模型 loop（exit 0 = 全过）
  ```
- 组合根：`dsh-base` + `@dreamora/dsh-plugin`（junction 链接）+ overlay 插入 `workspace`（`@deepseek-ai/dsh-workspace`），用户层配置写 `dreamora` `databasePath` 与 `enableProjectScope: true`。子进程 patch `net.Socket.prototype.connect`，只放行 `api.deepseek.com:443`（及预解析 A/AAAA IP）和本地命名管道，其它 TCP 全部拦截并计数；禁用 `session-title-llm`、全部 `auxiliary-model-*`、`session-telemetry-otel`、HMR 与 web/subagent 工具。驱动方式与官方 `dsh-headless` 相同：`agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))` → 循环 `await agent.whenIdle()` 至 `status === 'idle'` 且 `session.seq` 稳定；**绝不手动 `session.data.flush()`**。
- 2026-12-28 实测结果（`DEEPSEEK_API_KEY` 模式，`provider=deepseek-official, model=deepseek-flash`，exit 0，`ok: true`）：
  - Turn1（无 `记住：` 前缀，明确存 workspace）：模型先调 `dreamora_search` 查重再调 `dreamora_save` 成功，宿主直连 search 找到正文「蓝鲸417」且 `sources.length >= 1`（自动附当前会话最近真人消息 locator）。
  - Turn2（同工作区全新会话）：模型主动 `dreamora_search` 找到记忆，并**自己调用 `dreamora_source`**（参数 `memoryId` + `sourceId: dsh-session://<sessionId>/<seq>`）回读原话且逐字引用正确；脚本直连 `dreamora_source` 校验 `ok: true`。
  - Turn3（第二个全新子进程，同 DB/同工作区）：DB 跨进程持久化直连 search 命中；**Turn3a 完全不提示工具**（只发“我常用的测试代号是什么？”）指标 `unpromptedRecall = { searchCalled: true, answerCorrect: true }`（若未过脚本会自动补 Turn3b 提示调工具并做硬断言）。
  - Turn4（模型遗忘）：模型自行搜索拿到 `memoryId` + `revision: 1`，调 `dreamora_forget`（墓碑 revision 变 2）并自行复搜确认空；宿主直连 search 断言原 `memoryId` 不存在。
  - token 统计：phase1 未命中输入 2,294 / 输出 762 / 缓存读 35,456（总 38,512）；phase2 未命中输入 1,917 / 输出 802 / 缓存读 44,800（总 47,519）。放行到 DeepSeek 的 TCP 连接仅 2 个。
  - 安全终态：`realHomeDiffs: []`（真实 `~/.dsh` 与 `~/.agents` 元数据 0 差异）、`isolatedAuthDirDeleted: true`、无 `dreamora-dsh-llm-*` 残留目录。`SMOKE_KEEP_TEMP=1` 可保留现场排查；`SMOKE_LLM_REPORT=<路径>` 可指定最终 JSON 报告路径（注意成功报告含模型回复摘要，不含 API Key）。

**后续候选方向（按风险/依赖排序；标注“需用户拍板”的涉及用户真实环境或外部成本，用户离开期间不要动）：**
1. **（已完成，2026-12-29）新建独立真实 profile `dreamora-test` 装进真实 `~/.dsh` 验收并彻底清理**：脚本 [`scripts/verify-real-profile.mjs`](scripts/verify-real-profile.mjs)，模型硬限定 `provider: 'deepseek-official', model: 'deepseek-flash'`（官方模型名 **`DeepSeek-V4.1-Flash`**；用户明确禁止用其他模型/日常 `api.daaiapi.com` 中转）。做法与实测结果：
   - 断言 `~/.dsh/profiles/dreamora-test` 事先不存在 → 官方 `initProfile(dir, ['@deepseek-ai/dsh-base'])` → 官方 `runPluginCommand` `add` 自包含 tarball（通过 `options.command = process.execPath`、`options.args = [pnpmCjs, --config.manage-package-manager-versions=false, ...]` 指定纯 JS pnpm 10；pnpm 的 store/cache/TEMP/HOME 全指临时目录且 `npm_config_offline=true`，孙进程 TCP 全断；`DSH_HOME` 指真实 `~/.dsh` 以与 `pmContext.dir` 对齐）。实测 `add` exit 0，插件物理落在真实 profile `node_modules`，reconcile 自动把 `@dreamora/dsh-plugin` 写进 `dsh.profile.bundles`。
   - 在 profile 自己的 `cordis.patch.yml` 里写 `insert: [{ id: 'workspace', name: '@deepseek-ai/dsh-workspace' }]` 和 `dreamora` 的 `databasePath`（`<profile>/data/dreamora.sqlite`）/`enableProjectScope: true`（不用 overlay 手动 insert workspace）。boot 时用 `loadProfile('dsh', 'dreamora-test', installAnchor, realDshHome, { userLayer: true })` 加载真实 profile，而子进程运行时 `DSH_HOME`/`DSH_AGENTS_HOME` 指临时目录（会话库、工作区注册表、`.credentials.yaml` 全落临时目录）；`--patch` overlay 只放卫生禁用项（含校验 collector 收到 `assistant/message.model` 等于 `deepseek-flash`）。
   - 子进程网络护栏只放行 `api.deepseek.com:443` 与本地回环/命名管道，其它 TCP 一律抛错并计入 `blockedAttempts`（实测 0 拦截）。分两个独立 node 子进程跑 Phase 1（Turn1 保存 + Turn2 模型**自己调用 `dreamora_source`**，脚本 `modelCalledDreamoraSource: true`）与 Phase 2（跨进程 Turn3a 零提示 recall `searchCalled: true, answerCorrect: true` + Turn4 `dreamora_forget` 删除并复搜确认空）。
   - 收尾：官方 `runPluginCommand` `remove` exit 0（`package.json` dependency 与 `bundles` 同步移除）→ 物理删除整个 `dreamora-test` 目录与全部临时目录 → 断言 `~/.dsh` 与 `~/.agents` 所有既有文件/链接大小与 mtime 0 差异、无新增/残留路径、`.credentials.yaml` 及 `desktop`/`web`/`headless` 的 `package.json`/`pnpm-lock.yaml`/`cordis.patch.yml` SHA-256 0 变化（仅 `profiles` 父目录 mtime 因增删子目录变化，单独记录于 `dirMtimeTouched`）。
   - 复现（PowerShell，需先把纯 JS pnpm 10 放在 `%TEMP%\dreamora-pnpm10-js`）：
     ```powershell
     $env:DEEPSEEK_API_KEY = '<你的 DeepSeek Key>'
     $env:Path = 'C:\Program Files\nodejs;C:\Windows\System32;C:\Windows;' + $env:Path
     node scripts/verify-real-profile.mjs   # exit 0 且输出 ok: true、cleanAfterwards: true 即全过
     ```
   - 注意：日常 `desktop` / `web` profile 本次**完全未改动**；若之后要把插件常驻进用户日常 profile，仍需单独确认目标 profile、第三方中转模型（`api.daaiapi.com`）兼容性（第三方网关可能不支持或改写工具调用）与 pnpm 11/12 store 行为。
2. **（已完成，2026-12-29）`tools.ts` 中 `scope` 参数描述收紧**：5 个工具 `scope` 描述已统一改为要求普通偏好默认 `workspace`/`project`，只有用户明确要求跨所有项目记住时才传 `global`（契约写入单测并在隔离冒烟断言模型工具数仍 5）。
3. **（最小 UI/HTTP 部分已完成，2026-12-29）记忆中心与真实 `dsh-web-app` 浏览器组合根验收（alpha.1 下一步主线）**：最小「记忆中心」UI（`sidebar.panellist` + `main` 槽、`dist/client.js` ModuleLoader 产物）与 10 条 owner-only HTTP 路由**已实现并通过 `web` 组合根冒烟**（在真实 `HostConnectionService`/`ClientModuleRegistry` 内存接口上验证）。**下一步要做**：① 用 `0.4.0-rc.1` 官方 `dsh-web-app` 在临时隔离 `DSH_HOME`/`DSH_AGENTS_HOME` 启动带真实 `webServer` 端口（`127.0.0.1` 随机端口，非桌面可见窗口）的服务，挂载插件，验证真实 HTTP socket 上非 owner 403 / owner 200 与 `/plugins` bundle 拉取；② 用无头 Edge/Chrome（先 `Test-Path` 检查路径，禁止弹可见窗口打扰用户）+ Node 26 内置 `WebSocket` 走 CDP 加载页面，验证**“跳过模型设置可进入记忆中心”**（若被 onboarding 弹窗或 `settings.onboarding` 遮挡，按调研方案找官方跳过入口或补挂 `settings.section` 双保险）、侧栏点击进入记忆中心面板、真实点击增改查/来源展开/删除确认/导入预览，并截图或直接断言 DOM 文本；③ 补测宿主组合根下 SQLite 迁移失败保留旧库路径。全程严禁调模型、严禁碰真实 `~/.dsh`（runtime 戳记 `0.3.0-rc.4`）。
4. **（需用户拍板，不在无人值守期间做）** 是否把插件常驻安装进用户日常 `web`/`desktop` profile（目标 profile 名、第三方中转网关 `api.daaiapi.com` 工具调用兼容性、pnpm 11/12 store 行为），以及是否授权把本轮本地提交 push 到 GitHub（须走云主机代推）。若未来公开发布 npm 包，再把 `.d.ts` 切到 `tsdown` `dts` 内联。

### 6.1 2026-12-29 本轮新坑与硬件事件记录（接手前必看）

- **本轮新踩坑与规避（都已实测验证）**：
  1. **`node:test` 的 `t.after` 是 FIFO（先注册先执行）而非 LIFO**：`data-exchange.test.mjs` 最初在 helper 里先注册 `rmSync` 删临时目录、后面才注册 `store.close()`/`fiber.dispose()`，导致 6 个测试先删仍被占用的 SQLite 目录报 `EPERM` 并各卡约 2.15s 重试。修法：`tempDir` 只注册一个 `t.after`，先逆序执行收集到的关闭函数（`close()`、`dispose()`），最后再 `rmSync`。
  2. **内联打包 Core 与外部 `@dreamora/core` 的 `instanceof` 双实例陷阱**：插件 `dist/index.js` 内联了一份 `@dreamora/core` 的 `MemoryError` 类，而单测从仓库包路径 import 外部 `@dreamora/core` 建 `MemoryStore`，两边类身份不同，`instanceof MemoryError` 为 `false`，会把 `INVALID_INPUT` 等误判成 `INTERNAL_ERROR`。已在 `exchange.ts` 的 `fromThrown` 加 `CORE_ERROR_CODES` 白名单匹配 `error.code`（白名单外的 fs/SQLite 错误码一律不外泄）。
  3. **官方 `CommandRuntime.execute` 会把 handler 抛出的异常 rethrow 给 UI 调用方**，并在会话日志写 error `command/done`。因此 6 个斜杠 handler 全部经 `safeHandler` 内部捕获一切异常返回 `{ kind: 'error', text }`；同时 `recordInput: false` 确保本地路径与预览 token 不写入 `command/run` 的 `args`（`command/run`/`command/done` 本身也是 log-only 不进模型上下文）。卸载清理用 `ctx.plugin()` 返回值的 `dispose()`（它是 `Fiber & PromiseLike<Fiber>`，没有 `.fiber.dispose()` 这种两层结构）。
  4. **`smoke:dsh` 真实 home 元数据护栏偶发被外部后台进程干扰**：首次跑数据交换冒烟时，插件本身全过，但最后真实 home 元数据比对失败——外部 DSH IM 网关进程在测试约 30s 窗口内往真实 `~/.dsh/dsh-im-connect/gateway.log` 追加了一条日志（405179 → 405348 B）。**不要放宽护栏、不要删改用户日志**；直接重跑 `node scripts/smoke-dsh-profile.mjs` 避开外部写入窗口即可（本轮后续重跑均为 0 差异通过）。
  5. **手工 append `assistant/message` 必须带 `stream` 数组**（中断场景写 `interrupted: true, stream: []`）：漏传 `stream` 时 `session.append` 本身不报错，但后续 `sessionQuery.observeSession` 计算官方 `sessionProjections` 时，`dsh-session-stats` 的 `assistantStreamFirstTokenTime(undefined)` 执行 `for (const record of stream)` 抛 TypeError，报 `SessionQueryError: failed to project session ... reading 'length'`（外层错误消息里的 `'length'` 来自错误格式化包装，排查时先看 `cause`）。同理 `session.append('turn/start'|'step/start'|...)` 的 `data` 结构按官方 loop 形状传 `{ turn, step }`。
  6. **fork 切点必须已被官方持久化落盘**：`dsh-session-data` 的 `buildForkCreation` 要求 `at < source.persistedEventCount`（未落盘抛 `SessionForkError` `INVALID_BOUNDARY`）。测试里用短轮询（100ms × 50）重试 `obs.data.fork` 解决，**绝不手动调活会话 `session.data.flush()`**。切在开放 turn 内时，`session/end-seed` 位于 `seq === inheritedEventCount`（即 `boundary + 1`），合成 `tool/result`/`step/end`/`turn/end(forked)` 从 `seq = inheritedEventCount + 1`（`boundary + 2`）开始排，它们都在 `seq >= inheritedEventCount` 的非继承区但类型不是 `user/message`，所以既不触发规则采集也不污染 `lastUserSeq`。
  7. **本机 PowerShell 工具的 PATH 状态**：PowerShell 会话是持久的，若前序命令重设过 `$env:Path` 可能把 `System32` 弄丢导致 `fsutil`/`tar` 找不到，显式带上 `C:\Windows\System32` 或用绝对路径（`C:\Windows\System32\tar.exe`、`E:\PACKAGE\Git.Git\cmd\git.exe`）。
- **F: 外置 USB 硬盘掉线事件（2026-12-29 19:33:04）与恢复核查结论**：
  - 项目所在盘 `F:`（以及同盘 `G:`）位于金士顿 **SA400S37480G（A400 480G SATA SSD）+ USB-UAS 硬盘盒桥（历史枚举 `USB\VID_174C&PID_1153` ASM1153）**上。事件日志记录：19:30:20 起 `disk #153` 多 LBA 重试，19:32:17 `UASPStor #129` 总线重置，19:33:04 `disk #51` 传呼错误、`Ntfs #140`（无法刷新事务日志，`\Device\HarddiskVolume7` 设备不存在）与大量 `Ntfs #50` Delayed Write Failed。随后 USB 上残留 `未知 USB 设备(设定地址失败)`（`USB\VID_0000&PID_0004...`）——ASM1153 桥芯片挂死卡在 USB Set Address，非管理员 shell（`IsInRole(Administrator)=False`）跑 `pnputil /scan-devices` 报拒绝访问（exit 5）。**切勿在用户离开电脑时禁用/重启 USB Root Hub**（键鼠也在 USB 上）。
  - 掉线期间 agent 把新写的 `exchange.ts`、`commands.ts` 原样备份到 C 盘目录 `%LOCALAPPDATA%\Doubao\User Data\Default\.doubao\agent_mode\workspace\dreamora-autonomous-backup`（`src/`、`test/`、`scripts/`、`working-tree.patch`），桌面留有 `C:\Users\nomore\Desktop\外置F盘掉线说明-请先读我.txt`（F: 已恢复且全部处理完后，用户确认可删该说明文件）。
  - 约 19:47 本地豆包客户端短暂离线约 3 分钟后自行回线，`F:`/`G:` 同时恢复挂载（金士顿 A400 状态 OK）。恢复后第一时间核查：`fsutil dirty query F:` = **NOT Dirty**；F: 上 `exchange.ts`/`commands.ts` 与 C 盘备份 **SHA256 完全一致**；`git status`/`git diff` 确认全部 6 个改动/新增文件完好无损；随后全套 `typecheck`/`test`/`smoke:dsh` 重跑通过。**掉线时未提交代码零丢失。**
  - **后续提醒（需用户知悉）**：USB 硬盘盒曾在该盘出现 LBA 重试和 UASP 总线重置，存在再次掉线或物理损坏风险。建议用户回来后尽快 ① 把 `F:\如我所梦` 的重要未提交工作拷到内置盘，或持续使用 C 盘备份目录里的 git bundle；② 若盘再次掉线，**物理拔插 USB 线（拔下断电 10 秒、直插机身原生 USB 口、避免扩展坞）**，若提示格式化**绝对不要格式化**；③ 若再次出现 NTFS dirty，可在管理员终端确认无重要占用后跑 `chkdsk F: /f`（agent 本轮未擅自跑 chkdsk）。每次本地 commit 后顺手在 C 盘更新一次 `git bundle create <C盘备份目录>\repo-backup-latest.bundle main`（本文件所在提交已生成对应 bundle）。

---


### 6.2 2026-12-29 记忆中心与 HTTP 批次新踩坑（已解决，接手勿再踩）

1. **冒烟脚本 bare `else` 分支吞掉新 mode**：`scripts/smoke-dsh-profile.mjs` 里 `if (mode === 'ws' || mode === 'ws-reboot') { ... } else { /* bare 场景 */ }` 原本把所有非 `ws` 模式都当 bare——新增 `web` 时误进 bare 分支，执行 `assert.equal(ctx.get('workspaceRegistry'), undefined)`，对 **Cordis Proxy 对象**做 `== undefined` 触发 Proxy `toPrimitive` 递归求值，抛原生 `RangeError: Array buffer allocation failed`（且 `error.stack` 为空字符串，只在 `result-web.json` 留下裸 message 字符串、`checks` 停在前 7 条）。**修法：bare 分支改成 `else if (isBare)`**；给新 mode 排查冒烟失败时，直接单跑子进程 `node --disable-warning=ExperimentalWarning scripts/smoke-dsh-profile.mjs --child web` 并传齐 `DSH_HOME`/`DSH_AGENTS_HOME`（须在 `SMOKE_ROOT` 下）/`SMOKE_ROOT`/`SMOKE_PLUGIN_DIR`/`SMOKE_INSTALL_ANCHOR`/`SMOKE_PLUGIN_TARBALL`/`SMOKE_PNPM_CJS`/`SMOKE_RESULT_FILE`（缺 key 需删 env `DEEPSEEK_API_KEY`），几秒即可读 `result-web.json` 定位，无需每次等全套 5 场景。
2. **DSH 子进程内 `console.error`/`console.log` 可能被宿主 boot 静默**：打调试断点日志到 stdout/stderr 经常一个字都看不到。排查时直接把标记 `record('DBG ...')` 推入 `result.checks`（最终序列化进 `resultFile`），事后删干净。注意 `record(name, detail)` 在有 `detail` 时 push 对象、无 `detail` 时 push 字符串（读 JSON 时别统一按 `.name` 或字符串假设）。
3. **`connMod.Config({})` 不要传给 `ctx.plugin`**：官方 `client-connection` 的 `Config` 会把 volatile 配置包成 getter 函数，二次过 schema 报 `ValidationError: $.recovery volatile config cannot contain functions`。挂载直接 `ctx.plugin(connMod, {})`。
4. **官方 `graph()` 里的 bundle `url` 不是以 `/` 开头的路径**：它是文档相对引用 `'plugins/??@dreamora/dsh-plugin/client.js&rev=<hash>'`（前导 `/` 被官方剥掉，组合查询串带双问号 `??`）。不要拿 `/plugins/...` 正则去 `JSON.stringify(graph())` 里匹配（会返回空数组）；正确做法是遍历 `graph()` 找 `id === '@dreamora/dsh-plugin'` 的 entry 对象取其 `url`，前面补 `/` 再请求 `fetchBundle`。bundle body 由官方组合脚本包装，所以字节数（本次 36,724 B）略大于原始 `dist/client.js`（36,647 B）属正常。
5. **Core `searchInput.limit` 上限 100**：`http-api` `list` 初版允许 `limit` 到 500/默认 200，导致 `store.search` 抛 `INVALID_INPUT` 被外层兜底成 `INTERNAL_ERROR`。已收紧为 `limit` 1..100 默认 50，并给 `list` 单独 `try/catch` 走 Core 错误码映射。测试 PEM 多行密钥测标签时：`prepareTags` 先拒绝控制字符（含换行 `\n`）返回 `INVALID_INPUT`，单行 token（`sk-...`/`ghp_...` 无换行）才能稳定测到 `SENSITIVE_CONTENT`。
6. **客户端构建与 VM 测试**：tsdown 0.23 不能混用顶层 `external` 与 `neverBundle`；`type: module` 包出 CJS `.js` 要配 `platform: 'neutral'` + `inputOptions: { platform: 'browser' }` + `outExtensions`。Node `vm.runInNewContext` 沙箱必须传 `URL`/`Response`/`Blob` 全局。槽位 `Context.slots` 类型来自 `@deepseek-ai/dsh-client-ui-renderer/client`（需装该 devDep）。`main` 槽 `register` 参数用 `{ name: 'main', key: 'dreamora', inject: () => ({}) }`（不能传 `label`）。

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
