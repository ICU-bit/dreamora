# Dreamora · 开发交接｜2026-12-30（记忆中心「工作区跟随当前选中会话」bug 已修复、Desktop 真机验收通过并已推送远端）

## 最新交接（2026-12-30 深夜·终态：v0.1.1 已发布、隔离冒烟全过、#17/#18 已回复修复版本）

- 发版提交：`bc451a25dcac56dac6e5402c30907bb79d485128`（`fix(plugin): normalize databasePath and per-session host fallback route`）已推 `origin/main`；tag `v0.1.1` 指向该提交且未移动。
- Release CI：GitHub Actions `Release DSH plugin` run `52785413660` 23 秒全部 success（含 tag==version 校验、frozen-lockfile、typecheck、pack、manifest 契约测试、发布 Latest Release）。Release `https://github.com/ICU-bit/dreamora/releases/tag/v0.1.1` 为 `isPrerelease=false`、`isDraft=false`、Latest；唯一附件 `dreamora-dsh-plugin.tgz` **254,965 B**，`sha256:70f47ad757da467acff4911df1f340dbd7e5999115a6d56045047d396d33d29b`。
- 在线 URL 实测：从 `https://github.com/ICU-bit/dreamora/releases/latest/download/dreamora-dsh-plugin.tgz` 下载的文件大小与 SHA-256 与 CI 附件完全一致，`package.json` version 为 `0.1.1`，解压后的 `dist/index.js` 确认包含 `databasePath must be a canonical local...` 报错与 `request.sessionId` 路由透传。
- 本机 0.1.1 隔离冒烟 `node scripts/smoke-dsh-profile.mjs`（Node v26.15.1 编译）：本地 pack 出 **254,965 B** 与 CI 附件同大小；`ws`(43)、`bare`(12)、`ws-reboot`(10)、`install`(9，官方 `runPluginCommand add` + `remove`)、`web`(20) **5 场景全 PASS**，`networkAttempts=0`，真实 `~/.dsh` 与 `~/.agents` 元数据 diff 均为 **0**，临时目录已自动清理。注意跑冒烟前把 `C:\Program Files\nodejs` 放 PATH 最前（避开豆包沙箱 Node v22.23.2）。
- GitHub 跟进：#17、#18 各追加了一条 v0.1.1 已修复说明（`issuecomment-8226481097`、`issuecomment-8226481178`，均附 Release 链接与测试证据）。**#17、#18、#19 当前全部保持 OPEN**，标签 #17/#18 `bug`、#19 `enhancement`；是否关闭 #17/#18 由用户/报告者决定。本文件本条记录由后续 `docs(handoff)` 提交推 main（不改 tag）。

## 最新交接（2026-12-30 深夜：社区 issue #17/#18/#19 分诊回复 + #17/#18 修复发版 v0.1.1，用户已选方案 B 授权）

- **GitHub 社区分诊（账号 `xiaoyangxy6` 连发 #17、#18、#19）**：
  - 三条均通过 `mcp__github_oauth__add_issue_comment` 发出英文回复（#17 `issuecomment-8226210161`、#18 `issuecomment-8226209891`、#19 `issuecomment-8226210713`），内容为先确认根因/边界、说明修复或后续讨论方向。
  - 打标签调用 `issue_write(labels=...)` 时连接器弹出交互表单，**用户已在界面点击 Submit**，随后用 `list_issues` 核实标签已生效：#17 `["bug"]`、#18 `["bug"]`、#19 `["enhancement"]`。
  - 未关闭任何 issue（#19 保持 OPEN 作 roadmap 讨论）。
- **#17 修复（Windows 正斜杠 `databasePath` 报 `DATABASE_LOCATION`）**：
  - 根因：Core `checkLocation()` 要求 `resolve(filename) === filename`，Windows `path.resolve('E:/...')` 输出反斜杠导致原样传入的 `cfg.databasePath` 比较失败；而 `apply()` 此前直接传未规范化的 `cfg.databasePath`。
  - 改动 `packages/dsh-plugin/src/index.ts`：先校验 `isAbsolute` + `.sqlite`，再 `resolve(cfg.databasePath)` 一次得到 `dbFilePath`，统一用于 `mkdirSync`、`MemoryStore.open(dbFilePath)`、`mapFile`（`dreamora-project-bindings.json`）与 `runtimeMonitor` 的 `dbFilePath`；捕获 `code === 'DATABASE_LOCATION'` 重新抛出带明确原因（须在进程 cwd 与插件安装目录外、无符号链接/重解析点）的错误消息（保留 `DATABASE_LOCATION:` 前缀与 `cause`）。顺带修正原 137–146 行缩进。
  - `config.ts` 的 `databasePath` schema 描述补充目录限制；`packages/dsh-plugin/README.md` 与 `README.zh-CN.md` 增加 `databasePath` 限制与规范化说明。**注意**：不要改在 `resolveConfig()` 里直接 `resolve(rawDb)`，否则会把相对路径转成绝对路径，绕过 `admin-config.ts:269` 的 `isAbsolute` 拦截（已有测试 `admin-config.test.mjs:326` 验证拒绝相对路径）。
- **#18 修复（host `autoExtract` 回退路由错用最早缓存会话）**：
  - 改动 `src/model-source.ts`：`ModelCompletionRequest` 新增可选 `sessionId`（仅内部路由用，不发模型）；`resolveFallbackRoute?: (sessionId?: string) => HostRoute | undefined`，空显式路由时调用 `deps.resolveFallbackRoute?.(request.sessionId)`。`ModelGovernor.complete` 原样透传 request，无需改 `model-guard.ts`。
  - 改动 `src/auto-extract.ts`：`flushOne(sessionId)` 调 `governor.complete` 时传 `sessionId`。
  - 改动 `src/index.ts`：`resolveFallbackRoute(sessionId)` 优先取 `lastRouteBySession.get(sessionId)`，取不到再遍历取 Map 最后一项（最近活跃）；`agent/pre-step` 观察者改为先 `delete(sid)` 再检查 512 上限驱逐再 `set(sid, ...)`，保证重复观察刷新插入顺序；`agent/disposed` 增加 `lastRouteBySession.delete(String(agent.session.id))`。
- **第 3 项：清理过时“未发布”提示**：
  - `.github/ISSUE_TEMPLATE/bug_report.yml`（顶部说明、dropdown 描述、observed 描述）、`feature_request.yml`（顶部说明）、`CONTRIBUTING.md`（Bug report 版本规则）、`SECURITY.md`（首段与 conduct 段去掉“无支持发布版本”表述，保留禁止公开漏洞利用/私密材料与无私人报告渠道的声明）、`CHANGELOG.md`（首段与新增 Unreleased 条目）均已改为符合 v0.1.0 已发布的表述。`packages/dsh-plugin/package.json` 版本保持 `0.1.0` 未动，`v0.1.0` tag 未动。
  - 根 `README.md` / `README.zh-CN.md` 适配器测试徽章与计数更新为 **100/100**，Node v24.22.3 行更新为 135 项（134 过/1 跳过）。
- **新增测试与验证计数**（`packages/dsh-plugin/test/automation-host.test.mjs` 新增 2 个测试，helper `createAutoHost` 新增可选 `databasePathTransform`）：
  1. 正斜杠 `databasePath` 完整挂载 + `dreamora_save` 写入 + 原生反斜杠路径 `MemoryStore.open` 复核读到数据。
  2. 双会话 `p-a/m-a` 与 `p-b/m-b` 各自抽取用各自路由（含 A 重复 pre-step 刷新顺序）+ 未观察路由会话 C 回退最近活跃的 A + `agent/disposed` 销毁 A 后新会话 D 回退到 B。
  - 验证结果：Node **v26.15.1** 下 5 步 `tsc` typecheck 全 exit 0；Core 34 过/1 POSIX 跳过；适配器 **100/100 全过**（0 外网）。DSH 运行时 Node **v24.22.3** 下适配器也是 **100/100 全过**。
- **本机环境坑（复现命令必须注意）**：
  - 当前默认 PATH 的 `node` 是豆包沙箱的 **v22.23.2**，会导致本仓库 `automation-host.test.mjs` 出现 `Promise resolution is still pending but the event loop has already resolved`（测试 5 起被 parent cancel）。必须先执行 `$env:Path = 'C:\Program Files\nodejs;' + $env:Path`（该处是 **v26.15.1**）再跑 node/tsc。
  - 全局 `pnpm` 12 自管理 symlink 损坏（`ERR_PNPM_STORE_DIR_REGISTER_PROJECT_CREATE_SYMLINK`），不要直接跑 `pnpm run typecheck`；它失败前还会往 `pnpm-lock.yaml` 头部注入 177 行 `@pnpm/exe` 污染内容（本次误触后已 `git checkout -- pnpm-lock.yaml` 还原并确认 lockfile 0 diff）。用 `node scripts/build-workspace.mjs` 编译，再直接 `node node_modules/typescript/bin/tsc ...` 跑 5 步 typecheck，用 `node --test "test/*.test.mjs"` 和 `node --test "packages/dsh-plugin/test/*.test.mjs"` 跑测试。
- **安全边界与发版授权（用户已选 B）**：全程未读写真实 `~/.dsh` profile、`~/.agents` 配置（仅只读执行 DSH 运行时 `node.exe` 与 `C:\Program Files\nodejs`）。用户已明确回复 **B**，授权：版本号升 `0.1.1`（`package.json` 已改，lockfile 无需改版本号且已确认 0 diff）→ 本地 commit（含本 HANDOFF，提交信息 `fix(plugin): normalize databasePath and per-session host fallback route`）→ push `main` → 打并 push `v0.1.1` tag（禁止移动 `v0.1.0` tag）触发 Release 工作流 → 等 Release 非 Prerelease/Latest 且附件 `dreamora-dsh-plugin.tgz` 生成 → 隔离临时 profile 在线 URL 安装验证 → 在 #17/#18 追加已修复版本说明（附 v0.1.1 Release 链接）。若本机 `git push` 被 reset/TLS 超时，按 `github-push-via-cloud-vm` 经验走 git bundle + FileBatchUpload 到云主机 `vm` 代推（保留原 commit 哈希），并用 `gh auth token` 临时凭据推送后清理临时目录。

## 最新交接（2026-12-30 终态：v0.1.0 Release 在线直链实测通过，目录 PR #28355 CI 绿，待维护者合并）

- 用户已回复“我授权全部，去做吧”，对外动作全部获授权并已执行：
  - 本地提交 `333ef5367fa6c57953e8fd01e45546804219efca` 已推送 `origin/main`；tag `v0.1.0` 已推送。
  - GitHub Actions `Release DSH plugin`（run `52772152104`）一次跑通：tag 与 `packages/dsh-plugin/package.json` 版本 `0.1.0` 匹配校验、frozen-lockfile 安装、typecheck、打包、`package-manifest.test.mjs` 7 项契约测试、发布 Release 全部 success。
  - Release `https://github.com/ICU-bit/dreamora/releases/tag/v0.1.0` 为 `prerelease=false`、`draft=false`、`latest`；唯一附件固定名 `dreamora-dsh-plugin.tgz`，253,630 B，GitHub digest `sha256:08cca51d152c3915830577ef7d6d97ba328e7f4c2326c482b81594c9622bb9b2`。
  - 在线 URL 实测：在完全隔离的临时 `DSH_HOME` / `DSH_AGENTS_HOME` / pnpm store 中，用官方 `runPluginCommand` 执行 `add https://github.com/ICU-bit/dreamora/releases/latest/download/dreamora-dsh-plugin.tgz`，安装成功、自动写入 `dsh.profile.bundles`、版本 `0.1.0`、0 运行时依赖；启动后 5 个 `dreamora_*` 工具全部激活，save/search 通过，启动与工具阶段 0 网络请求；真实 `~/.dsh` 与 `~/.agents` 元数据 diff 均为 0，临时 profile 已删除。用户真实 `desktop`/`web` profile 未改动。
- 目录上架 PR：https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/28355 （编号 `#28355`，分支 `ICU-bit:add-dreamora-dsh-plugin`，fork `ICU-bit/awesome-dsh-plugin`）。仅新增 `data/plugins/ICU-bit__dreamora--packages-dsh-plugin.yml`（+7/-0），无 `npm:` 键、无注释、未改 README。官方 `PR check` 工作流 `check` 已跑完并 `SUCCESS`，`mergeable=MERGEABLE`、`state=OPEN`。后续只需维护者人工审核合并；合并后 `awesome-dsh-plugin.com/plugins.json` 自动重建，`dshmarket` 通常约 1 天内同步（可用 `curl https://awesome-dsh-plugin.com/plugins.json` 搜 `ICU-bit__dreamora` 验证）。注意：目录条目 `name` 为 `ICU-bit/dreamora#dsh-plugin`。
- 以后发新版更新链路（已固化）：在 `packages/dsh-plugin/package.json` 升 `version` 为纯 `X.Y.Z` → 更新 HANDOFF/CHANGELOG 后 commit 推 `main` → 打并推 tag `vX.Y.Z`（必须等于 `v`+version，禁止 `-alpha`/`-rc` 后缀和勾 Pre-release）→ `.github/workflows/release.yml` 自动构建并发布/覆盖固定名 `dreamora-dsh-plugin.tgz` 到非 Prerelease 的 Latest Release。目录里的 `latest/download/dreamora-dsh-plugin.tgz` 不用改，用户端 `dshmarket` 会自动识别更新。若改提交 `main` 不要移动已发布的 `v0.1.0` tag。
- 本批新发现并修复的本地打包坑：`tsdown` 设了 `clean: false`，本机 `packages/dsh-plugin/dist` 残留旧构建的 38 个未打包分模块 `.js`/`.map` 文件，被 `files:["dist"]` 带进本机包（337,114 B vs CI 干净包 253,630 B）。已在 `scripts/pack-dsh-plugin.mjs` 构建前清空 `packages/{dsh-plugin,core}/dist`，本机重打包后为 253,630 B 与 CI 一致。tag `v0.1.0` 保持不动（CI 干净环境打出的 Release 包本来就是干净的）。

## 历史交接（2026-12-30：0.1.0 上架包本地修复完成，当时未 commit）

> **边界说明：** 用户先授权本地修复，随后明确回复“我授权全部，去做吧”，**现已授权本地 commit、push `main`、推送 `v0.1.0` tag 触发 Release 工作流、隔离临时 profile 在线 URL 安装复测及 Fork `awesome-dsh-plugin` 提交上架 PR**。本地修复已提交为 `333ef5367fa6c57953e8fd01e45546804219efca` 并推送 `origin/main`（`pnpm-lock.yaml` 干净无 diff），后续结果见上方“续”交接块。`artifacts/` 已加入 `.gitignore`，产物在 `F:\如我所梦\artifacts\`。

### 本批已完成的修复
1. **包清单 `packages/dsh-plugin/package.json`**：版本 `0.1.0`（纯 X.Y.Z，满足 `dshmarket` 的 `/releases/latest` 更新正则 `^v?\d+\.\d+\.\d+$`）；删 `private: true`；更新描述；补 `repository`（含 `directory: packages/dsh-plugin`）、`homepage`、`bugs`、`keywords`；`engines.node` 改为 `"^24.22.3 || >=26.13.1"`、`engines.dsh` 保持 `">=0.4.0-rc.1 <0.5.0"`；6 个 `@deepseek-ai/dsh-*` peer 放宽到 `>=0.4.0-rc.1 <0.5.0`（8 个 peer 仍全 optional）。`pnpm-lock.yaml` 零 diff、`--frozen-lockfile` 通过。
2. **锁文件污染根因与构建链**：`pnpm-workspace.yaml` 加 `managePackageManagerVersions: false`、`packageManagerStrict: false`（修掉 pnpm 12 往 `pnpm-lock.yaml` 开头注入 177 行 `@pnpm/exe` + `packageManagerDependencies` 双 YAML 文档的 bug）。新增 `scripts/build-workspace.mjs`，根 `build`/`test`/`smoke:*`/`bench:search` 不再在脚本内调内层全局 `pnpm` shim（本机 PATH 上的 pnpm 12 package-manager-store 符号链接已损坏，会报 `ERR_PNPM_STORE_DIR_REGISTER_PROJECT_CREATE_SYMLINK`）。
3. **打包与 Release 自动化**：新增根命令 `pnpm run pack:plugin`（`scripts/pack-dsh-plugin.mjs`），拒绝带 prerelease 后缀的版本，先 build 再 pack，断言 lockfile 哈希不变，输出 `artifacts/dreamora-dsh-plugin-0.1.0.tgz` 和固定名 **`artifacts/dreamora-dsh-plugin.tgz`**（337,114 B，SHA-256 `2b8a61a690ce7c2337947d555a82fed96f06762b6577fcecb5e9d70f002ae6a9`，含 `dist/`、`README.md`、`README.zh-CN.md`、`LICENSE`、`cordis.patch.yml`、`package.json`，不含截图）。新增 `.github/workflows/release.yml`（仅 `v*` tag 或手动输入 tag 触发；强校验 tag 为 `vX.Y.Z` 且等于 `v${package.json.version}`；装纯 JS pnpm 10 + frozen lockfile → typecheck → pack → manifest 契约测试 → 用官方 `gh` CLI 上传 `dreamora-dsh-plugin.tgz` 到 **非 Prerelease 且 Latest** 的 Release）。
4. **市场展示材料**：包目录新增面向用户的 `README.md` / `README.zh-CN.md`（含固定 URL `https://github.com/ICU-bit/dreamora/releases/latest/download/dreamora-dsh-plugin.tgz`）、`screenshots.json`（3 项）及 `assets/*.png`（从 `docs/assets` 复制已脱敏图，不进 tar 包）。`cordis.patch.yml` 清掉 “local checkout only / not applied automatically” 误导注释；`tsdown.config.mjs` 宿主 target 改 `node24`。
5. **文档去重与同步**：修复 `docs/zh-CN/dsh-adapter.md`（原 147 行表格拼接损坏）与 `docs/en/dsh-adapter.md`（原 139 行同样损坏）重复拼接问题，现在各自只有一份标题 + 完整第 1–7 节正文；同步更新中英文 README、development.md、CHANGELOG 版本/Node 要求/测试数字。新增 `test/package-manifest.test.mjs`（7 项）防回归。

### 验证结果（全部在隔离环境，真实 profile 未改）
- Node v26.15.1：5 步 `typecheck` exit 0；`build-workspace.mjs` exit 0；Core 34 过/1 POSIX 跳过 + 适配器 **98/98**（共 132 过/1 跳过/0 失败）。
- **DSH Desktop 自带 Node v24.22.3**：Core+适配器 133 项 **132 通过、0 失败、1 POSIX 跳过**；FTS5 trigram 与中文 `Intl.Segmenter` 单独实测通过。因此 `engines.node` 放宽到 `^24.22.3 || >=26.13.1` 有测试依据。
- **隔离冒烟 `node scripts/smoke-dsh-profile.mjs`**（DSH `0.4.0-rc.2`）：`ws` 43、`bare` 12、`ws-reboot` 10、`install` 9（官方 `runPluginCommand` 离线 add → boot → remove → boot 本批 337,114 B 的 0.1.0 包）、`web` 20 **全部通过**；`networkAttempts=0`、真实 `~/.dsh` 与 `~/.agents` 元数据 diff = **0**；lockfile diff = 0。
- 目录条目用 `awesome-dsh-plugin` 官方 `scripts/lib/entries.mjs` 的 `validateEntries` 跑过：**`problems: []`**，slug 为 `ICU-bit__dreamora--packages-dsh-plugin`；用本机 `dshmarket@1.88.11` 的 `satisfiesRange` 验 `0.4.0-rc.1` 与 `0.4.0-rc.2` 均 true。

### 对外执行顺序（已获用户全部授权）
1. 本地 commit（包含 HANDOFF 本次更新），推 `main` 到 `ICU-bit/dreamora`（若本机直连 GitHub 被 reset/TLS 超时，按 `github-push-via-cloud-vm` 经验走云主机代推，云主机上不要改写提交哈希）。确保 GitHub 上 `packages/dsh-plugin/package.json` 的 `version` 为 `0.1.0`。
2. 在远端 main 的对应提交打 tag `v0.1.0` 并 push tag（或先建 tag 再触发 workflow_dispatch）→ GitHub Actions `Release DSH plugin` 自动构建并创建非 Prerelease、Latest 的 Release，附件固定为 `dreamora-dsh-plugin.tgz`。合并目录 PR 前，先用隔离临时 profile 实测一次从 URL `https://github.com/ICU-bit/dreamora/releases/latest/download/dreamora-dsh-plugin.tgz` 在线安装（注意验证后清理临时 profile，不碰真实 profile）。若改为本机手动建 Release，则必须不勾 Pre-release、tag `v0.1.0`、只传固定文件名 `dreamora-dsh-plugin.tgz`。
3. Fork `awesome-dsh-plugin/awesome-dsh-plugin`，**只新增** `data/plugins/ICU-bit__dreamora--packages-dsh-plugin.yml`（不加注释、不改 README、不写 `npm:` 键），提 PR。内容：
```yaml
url: https://github.com/ICU-bit/dreamora/tree/main/packages/dsh-plugin
name: ICU-bit/dreamora#dsh-plugin
category: memory
description:
  en: Local-first SQLite memory with workspace, project and global scopes, source readback and revocation, and a built-in Memory Center panel.
  zh: 本地优先的 SQLite 记忆插件，支持工作区、项目与全局作用域、来源回读与撤权，以及内置记忆中心面板。
tarball: https://github.com/ICU-bit/dreamora/releases/latest/download/dreamora-dsh-plugin.tgz
```
4. 后续发新版更新机制：把 `packages/dsh-plugin/package.json` 的 `version` 升到新 `X.Y.Z`（不能带 `-beta/-alpha` 后缀，否则 `dshmarket` 的 `publishedReleaseUpdate` 拒绝自动更新），push main 后打同名 `vX.Y.Z` tag 触发工作流；`dshmarket` 会自动指向新 `latest/download/dreamora-dsh-plugin.tgz`（无需再改目录 PR）。

---


> **硬性协作规则（用户 2026-12-28 明确要求）：每一次本地提交都必须同步更新本 `HANDOFF.md`**（进度、提交链、环境复现命令、踩坑与规避、测试计数、安全边界、下一步），保证开发中断后换人/新开会话能凭本文件直接接手。不要只在聊天里口头说明。

## -4. 最新批次（2026-12-30 晚·记忆管理工作区不随切换更新修复，Desktop 真机验收通过；用户已授权推送）

- **现象与根因（双根因）**：用户截图反馈「记忆管理」页停在 `C:\Users\nomore\Documents\deepseek-harness\default-workspace`（0 条），「刷新列表」无效、不随侧栏切换工作区自动更新。
  - **前端**：`dsh-client-ui-layout` 的 `main` 槽位为 `scope: 'root'`（官方注释明确 `The reserved conversation key hosts the Conversation; other keys receive no Session binding.`），我们的 `Panel` 原本忽略 slot props 且不接收 sessionId；`MemoryCenter` 只在挂载时 `api.overview()` 一次并缓存 `sessionId`，点「刷新列表」也只调 `refreshList(sessionId, activeSelector)`。实测打开记忆中心时 URL 不变且侧栏会话行 `aria-selected` 会被清掉；点击侧栏会话行会卸载 `.dm-root`（切回记忆中心重新挂载）。
  - **后端**：`src/index.ts` 的 `isMainSession` 只查 `ctx.get('sessions').get()`（live 内存 session）与 `ctx.get('agents').list()`（live agent），持久化存在但尚未实例化为 live 的历史会话（实测「徐一鸣」的 `session-9bc5a180-...`）传入 `overview`/`list` 会被拒绝并**静默回退**到 `listMainSessionIds()[0]` 的其他会话。
- **修复实现（保持既有安全契约与 14 条路由不变）**：
  - `src/client/index.ts`：新增导出 `readHostSelectedSessionId(ctx)` 与 `createPanelComponent(ctx, api)`。`Panel`（`DreamoraPanel`）订阅宿主官方 `ctx.get('uiWorkspace').selection`（`getSnapshot().sessionId`；实测 `subscribe(listener)` 回调 0 参数、需自行 `getSnapshot()`，返回 `unsubscribe` 函数），外加 2 秒低频兜底对齐（服务晚挂载/漏帧兜底，字符串 state 未变不重渲染）并在卸载时清理；把 `selectedSessionId` 作为**可选 prop**传给 `MemoryCenter`（默认 `''`，兼容全部 SSR 单测）。零新增运行时 import（client bundle external 仍仅 `react` 与 `react/jsx-runtime`）。
  - `src/client/MemoryCenter.tsx`：`refreshList` 拆出带 `listSeqRef` 序号保护的 `fetchList`；新增 `syncOverview(preferredSessionId)`（`overviewSeqRef` 防竞态），在挂载及 `selectedSessionId` 变化时重新调 `api.overview(sessionId)`、更新 `sessionId/scopes/workspaceDir`，并智能保持 scope：用户停在 `global` 保持全局；`project` 且新工作区仍有同 `repoDir` 的 project scope 则保留，跨工作区切回 `{kind:'workspace'}`（无 workspace scope 时退 `global`），避免 `REPO_OUTSIDE_WORKSPACE`。「刷新列表」按钮改为调用 `syncOverview(selectedSessionId)` 重新解析工作区再拉列表。
  - `src/client/OverviewPanel.tsx`：`loadAll` 里 `api.overview(sessionId !== '' ? sessionId : undefined)`（其 `loadAll`/`useEffect` 原本已依赖 `sessionId`，现在 `sessionId` 更新会自动重拉运行状态页 overview）。
  - `src/index.ts` `isMainSession`：在原有 live `sessions.get` / `agents.list()` 检查之后，增加同步兜底 `sessionId !== '' && sessionId.length <= 128 && workspaces.resolveBySession(sessionId) !== undefined`（`workspaceRegistry.resolveBySession` 无持久化读取的内存查询，只把正式主会话计入 `workspace.sessionIds`，子代理不在其中）。**`http-api.ts` 的 `resolveHttpCallerSession` 回退语义未改**（`http-api.test.mjs` 要求 `sub-1` 非主会话回退到真实主会话 `caller-1`）。
- **测试与真机验收**：
  - 新增 2 个离线测试：`test/host-integration.test.mjs`（`createHost` 新增 `hostOpts.beforePluginLoad` 钩子，测试里提供假 `connection.fetch.register` 捕获插件真实注册的 14 条 admin 路由和假 `agents` 列表；验证未实例化为 live agent 但写入 `wsBySession` 的 `persisted-ws2` 能 `overview/create/list` 在自己的 `ws2Dir` 工作区且不回退到 `live-main-ws1`，未知非成员 ID 仍回退到 live 主会话）与 `test/client-ui.test.mjs`（`readHostSelectedSessionId` 三种场景 + `createPanelComponent` SSR 渲染）。注意 `client-ui.test.mjs` 的 VM sandbox 只注入 `setTimeout/clearTimeout`（无 `setInterval`），但 `useEffect` 在 `renderToStaticMarkup` 下不执行，所以安全。
  - 三套 `tsc` 0 错误，`tsdown` + `tsdown.client.config.mjs` 构建通过（`dist/index.js` 218.81 kB、`dist/client.js` 284.97 kB），`node --test` **91/91 全过（15 个测试文件，0 外网）**。
  - 打包 `settings-v5d`（`pnpm pack` 后已 `git checkout -- pnpm-lock.yaml` 还原），官方 `runPluginCommand` 安装脚本 `settings-v5d\upgrade-v5d.mjs` exit 0，Desktop profile `package.json` 依赖已指向 `settings-v5d` tgz，`cordis.patch.yml` `- id:` 恒为 31。
  - CDP 真机验收脚本 `settings-v5d\verify-v5d-full.mjs` 全 PASS（`ALL PASS: true`）：切「临时」会话 → 记忆管理 `F:\临时`；切「徐一鸣」历史会话 → `C:\Users\nomore\Downloads\临时\徐一鸣`、项目范围 **6 条酒店项目记忆**正常显示、无 `SCOPE_UNAVAILABLE`；从徐一鸣项目范围切到 Downloads 会话 → 自动回退 workspace scope 到 `C:\Users\nomore\Downloads` 无报错；手动点「刷新列表」正常刷新。截图在 `settings-v5d\shots\v5d-verify-*.png`，验收后已通过 CDP `Browser.close` 并正常无调试端口模式重启 Desktop。
- **重要事实澄清（避免后人误判）**：之前口头认为 `memory.sqlite` 里 4 条测试暗号记忆（蓝鲸 7391、玄武 5567、朱雀 8842、白泽 9999）仍在「临时」工作区存活；本次只读打开 SQLite 核实，它们 **`is_deleted` 已为 1**（用户自己在测试删除功能时删掉了），所以「临时」workspace scope 显示 0 条是真实正确的。库里当前 **6 条 `is_deleted=0` 的存活记忆全部是 `project` scope（`scope_id=04d508ae-8b16-4b6d-b8ef-a1606737b009`，归属「徐一鸣」工作区）**。
- **文档与推送**：`README.md`、`README.zh-CN.md` 测试计数与客户端体积更新为 **91/91**、约 **285 KB**；`docs/en/dsh-adapter.md`、`docs/zh-CN/dsh-adapter.md` 顶部最新状态块同步 **91/91**（两处/文件 `replace_all`）；`CHANGELOG.md` Unreleased 顶部新增本批条目；用户已明确回复「推送」授权本批 commit + push（提交哈希以 `git log -1` 与 GitHub `refs/heads/main` 核对为准）。

## -3. 最新批次（2026-12-30 晚·GitHub 仓库主页与 About 同步焕新，用户要求「同步更新GitHub主页面所有内容」）

- **更新范围**：重写 `README.md` 与 `README.zh-CN.md` 的首屏状态块、里程碑表（beta.1 改为「进行中/部分已验证」，如实写明已装进真实 DSH Desktop profile 并与 28 个原有激活 bundle 共存）、scope 说明（管理 HTTP 无会话时 global 兜底）、v5 三标签玻璃 UI 完整功能说明、双模式设置/备份/搜索/无会话配置说明、`openai` 直填 Key/`reasoningEffort`/`openaiExtraHeaders` 说明、打包体积（`.tgz` 约 330 KB，宿主 bundle ~219 KB / client ~282 KB）与测试计数（适配器 **89/89，15 个文件**）、新增「真实 Desktop profile CDP 验收」矩阵行；英文 README 补齐原先缺失的 Memory Center 图形化设置章节。`ROADMAP.md` 顶部 Current state 同步为真实 Desktop 安装与 v5 UI 已落地、beta.1 部分验收中。
- **主页配图（全新 2x 高清纯面板截图，已人工复核无左侧私人会话标题、无黑边）**：`docs/assets/memory-center.png`（默认「运行状态」仪表盘）、`docs/assets/monitor-fine.png`（精细化监控实时链路三卡 + 实时指标事件流，裁剪限制在可视滚动区交集内避免黑底）、`docs/assets/settings-center.png`（插件设置页即改即生效与玻璃开关）。旧 `memory-center.png`（早期 alpha.1 无头 Edge 最小 UI）已被真实 Desktop v5 仪表盘替换。
- **链接落地页一致性**：`docs/zh-CN/dsh-adapter.md` 与 `docs/en/dsh-adapter.md` 顶部状态横幅与第 7 节开头同步为 2026-12-30 最新结论（89/89、14 路由、已装真实 Desktop profile），下方逐文件测试明细明确标注为历史 alpha.1/alpha.2 快照保留。
- **GitHub About / Topics**：通过已登录 `gh`（`ICU-bit`，`repo` scope）`gh api` 更新仓库 `description`（点明已支持真实 Desktop profile、v5 玻璃三标签记忆中心、运行状态仪表盘与全量图形化设置）、`homepage` 保持仓库 README、`topics` 保留原有 10 个并核对（`dsh-plugin`, `deepseek-harness`, `long-term-memory`, `local-first` 等）。

## -2. 最新批次（2026-12-30 晚·记忆中心 v5 玻璃拟态仪表盘落地，Desktop 真机验收通过；用户已授权 commit + push，提交哈希以 `git log -1` 与 `origin/main` 核对）

- **本批范围**：按用户确认的 HTML 预览稿 v5 落地到 `packages/dsh-plugin`：毛玻璃 `backdrop-filter: blur(22px) saturate(1.65)`、开关/分段器滑块/手风琴真 CSS transition（非 innerHTML 重建）、行内防御性说明收进 `?` 气泡、默认「运行状态」仪表盘 + 可勾选「精细化监控」（7 个真实监控模块 + 分组筛选 + 快照 diff 实时指标事件流）、「记忆管理」保留原功能、「插件设置」支持 `即改即生效`（默认）/ `手动保存` 双模式、深/浅色玻璃主题切换、标签热榜点击跳「记忆管理」过滤。
- **新增/修改文件**：
  - 新增 `src/runtime-monitor.ts`（`createRuntimeMonitor`/`wrapToolForMonitor`：纯内存采集路由/工具统计/前缀计数/dbSize/dbFilePath，绝不记录 body/query 正文；`recentRoutes` 用单调自增 `seq` 排序修复同毫秒并列拿到旧会话路由的真实 bug）。
  - 新增前端 `src/client/dm-theme.ts`、`dm-controls.tsx`、`OverviewPanel.tsx`；重写 `SettingsPanel.tsx`（保留 27+`openaiApiKey` 的 `data-settings-field` 与既有测试锚点）；改 `MemoryCenter.tsx`（三标签常驻 `display:none` 切换不丢草稿、滑块测量、`/`/`Ctrl+K` 搜索聚焦、SVG 主题按钮）、`src/client/index.ts`（导出 `OverviewPanel`/`DREAMORA_CSS`，`inject=['slots']` 与 2 个 slot 注册不变）、`auto-extract.ts`/`auto-recall.ts`/`index.ts`/`admin-config.ts`（`backups` 最近 5 份只读列表）/`api.ts`/`http-api.ts`（`overview.memorySummary` Top 8 标签，HTTP 路由仍严格 14 条）。
  - **本轮新修的无会话可用性缺陷**：此前 `config-get`/`config-update`/`model-options`/`model-test` 和 `overview` 强制要求存在存活主会话（`resolveHttpCallerSession`），导致宿主刚启动未开聊天时面板报红 `SCOPE_UNAVAILABLE`、配置无法保存。现改为：4 个插件级全局配置端点不再依赖存活会话（仍由 `ctx.connection.fetch` owner-only 鉴权保护）；`overview` 无会话时降级为只统计 `global` scope（固定 `user:$local`）；`resolveScoped` 在无存活会话且 `selector.kind==='global'` 时允许访问全局记忆，`workspace` selector 仍严格返回 `SCOPE_UNAVAILABLE` 不泄露工作区记忆。
  - 新增测试 `test/ui-v5-monitor.test.mjs`，扩展 `admin-config.test.mjs`、`http-api.test.mjs`；三套 tsc 全 0 错误，`node --test test/*.test.mjs` **89/89 全过**（全部离线、0 模型生成调用）。
- **打包安装与真机验收（v5c，全过）**：
  - 已用官方 `runPluginCommand` 安装 `C:\Users\nomore\AppData\Local\Dreamora\install\settings-v5c\dreamora-dsh-plugin-0.0.0-development.tgz` 进本机 `desktop` profile（Desktop profile `package.json` 指向该 tgz）。`pnpm pack` 后已 `git checkout -- pnpm-lock.yaml` 还原。
  - CDP 全流程脚本 `settings-v5c\final-verify-v5c.mjs` 与结果 `cdp-final.json`：默认激活 `overview`、无 `SCOPE_UNAVAILABLE` 横幅、精细化开关伪元素 transform 45ms/结束帧数值不同且 DOM 节点引用不变、`.pipe-step` 不折行、搜索 `限流` 隐藏 12 行仅剩 `rateLimitPerMinute`、`budgetUsd` 改值自动落盘再改回原值（自动写前备份 13→15）、验收前后 `config-get.values` 完全一致（`budgetUsd:0`、`reasoningEffort:'low'`、`autoExtract:'host'` 等用户配置 0 漂移）、`cordis.patch.yml` `- id:` 条目数恒为 31。5 张最终截图在 `settings-v5c\shots\v5c-01..05*.png`。
  - 验收后已通过 CDP `Browser.close` 优雅退出并**正常用户模式重启 Desktop（无 `--remote-debugging-port`）**。
- **重要踩坑（第三方 `ds-harness-remote` 锁卡死，与 Dreamora 无关，务必知悉）**：
  - 中途 Desktop 多次启动卡在 `HARNESS / Loading plugins…`（`ipcMain.handle('dsh-desktop:boot')` 的 `startup` Promise 不兑现）。根因是第三方插件 `ds-harness-remote` 的 `withQueueLock`（目录 `C:\Users\nomore\.dsh\.ds-harness-remote-migration`）在多次 `Stop-Process -Force` 强杀宿主后残留了死亡 PID 的 `.holder-*....tmp` 文件，后续宿主在锁排队/libuv 线程池里挂起（宿主进程 CPU 增量为 0、HTTP 端口已 LISTEN 但 cordis 插件 `await application` 未完成）。
  - 处置与复现命令：① 关闭 Desktop 优先用 CDP `Browser.close`（优雅停机让宿主清理锁文件，实测退出后 0 残留进程），不要强杀；② 若已卡死，强杀全部 `DeepSeek Harness.exe` 后，仅删除 `credential-refresh-gate.holder-*` 中 PID 已不存在的文件（**绝不碰 `credential-refresh-gate` 主文件和 `authorization` 目录**），再重启即恢复正常；③ 必要时也可带环境变量 `UV_THREADPOOL_SIZE=64` 启动扩大 libuv 线程池规避。脚本参考 `settings-v5c\prep-and-clean.mjs`。
- **用户数据与 Git 边界**：本机真实记忆库 `C:\Users\nomore\AppData\Local\Dreamora\memory.sqlite` 4 条测试记忆（蓝鲸 7391、玄武 5567、朱雀 8842、白泽 9999）完整未删。本批改动已同步更新 `CHANGELOG.md` 与本文档，用户已于 2026-12-30 21:20 左右明确授权 commit 并推送远端（提交哈希以 `git log -1` 与远端 `refs/heads/main` 核对为准）。

## -1. 最新批次（2026-12-30 晚·记忆中心「插件设置」页，已真机验收并获用户授权 commit + push，提交哈希以 git log -1 为准）

- **背景与需求**：用户问「插件目前的图形化设置在哪里」，得知此前只能手改 `cordis.patch.yml` 后要求「在记忆中心里面配置所有可选配置 + 接口/模型/思考深度」。本批代码已全部写入 `F:\如我所梦` 工作区，HEAD 仍为 `0be54c15`。
- **配置拆分**：`Config` 共 28 键——23 个 `LIVE_CONFIG_KEYS`（`.volatile()`，传给 `apply` 的是带 `.get()` 的 Volatile 引用对象，由 `createLiveConfig` 包装成实时 getter 属性对象供模型源/抽取/召回/采集/守卫动态读取，并监听 `loader/volatile-update` 刷新 `ModelGovernor` 限流与价格参数）；5 个 `RELOAD_CONFIG_KEYS`（`databasePath`、`enableProjectScope`、`enableAdminHttpApi`、`autoExtract`、`autoRecall`）非 volatile，改值时由 Cordis Loader 自动重挂本插件 fiber。
- **新增 3 键**：`openaiApiKey`（`role:'secret'` 直填 Key，优先于 `openaiApiKeyEnv`，服务端 `config-get` 只回布尔标志，绝不回传明文）、`reasoningEffort`（空串不发送；正则 `^[A-Za-z0-9._-]{1,32}$`；OpenAI 请求体发 `reasoning_effort`）、`openaiExtraHeaders`（多行 `Name: Value` 文本，`parseExtraHeadersText` 解析，禁覆盖鉴权/Host/Content-Type 头；用字符串而非 `z.dict` 是因为 `z.dict` 会触发 TS2883 不可移植声明错误）。
- **持久化与热重挂链路**：新文件 `src/admin-config.ts`（`createDreamoraConfigAdmin`）+ `http-api.ts` 新增 4 条 POST 路由（`config-get`、`config-update`、`model-options`、`model-test`，总 14 条）。保存走 `ctx.get('configEditor').edit(entry, change)`（`entry.id === 'dreamora'` 来自 `DREAMORA_ENTRY_ID`），在 `change(current, inherited)` 临界区内做配置哈希 `expectedRevision` 乐观锁和 `resolveConfig` 预检，写前备份 profile 补丁文件到 `%LOCALAPPDATA%\Dreamora\config-backups\`。**注意**：`config-update` 在 `await editor.edit(...)` 返回后绝不访问旧 `store`/旧闭包（插件 fiber 可能已重挂），只根据 `applied: 'live'|'reload'` 返回文本。
- **模型目录与测试连接边界**：`listModels` 对 `host` 只合并 `listProviders`/`listConfigurableProviders`（传了 `provider` 才调 `llm.listModels(provider)`），**绝不发模型生成请求**；对 `openai` GET `/models`（URL 由 `resolveOpenAiModelsUrl` 从 `/chat/completions` 推导），支持草稿 `apiKey` 仅内存临时用。`testModel` 只在用户点界面「测试连接」按钮时发 1 次 `maxTokens: 32` 补全；自动化测试全部用假 `fetchImpl`/假 `llm`，零外网模型调用。
- **前端**：`MemoryCenter.tsx` 顶部新增 `role="tablist"`（`data-memory-tab="memories"` / `data-memory-tab="settings"`）；`SettingsPanel.tsx` 导出纯展示 `SettingsFormView`（27 个 `data-settings-field` 普通字段 + 密码框 `openaiApiKey`）、纯函数 `draftFromValues`/`buildConfigPatch`/`countDirtyFields`/`parseLines` 与容器 `SettingsPanel`（同步单飞门闩、防旧异步覆盖、保存后清空 Key 输入并按 `applied` 重拉 `config-get` 刷新 baseline）。`src/client/api.ts` 4 个新方法声明为**可选**以兼容已有测试 mock。
- **验证计数**：`tsc` host / `tsconfig.tests.json` / client 三套全 0 错误；`node --test test/*.test.mjs` **83/83 全过**（基线 66 + 新增 17；`http-api.test.mjs` 路由计数 10→14）。测试文件 `test/admin-config.test.mjs`、`test/settings-ui.test.mjs`。
- **真机部署与 CDP 验收结果（已完成，2026-12-30）**：已用官方 `runPluginCommand` 安装进本机 `desktop` profile，当前 `package.json` 依赖指向 `file:C:/Users/nomore/AppData/Local/Dreamora/install/settings-v2/dreamora-dsh-plugin-0.0.0-development.tgz`。验收后已**正常模式重启 Desktop（无 `--remote-debugging-port`）**。安装脚本与结果 JSON 在 `%LOCALAPPDATA%\Dreamora\install\settings-v2\`，界面截图 `%LOCALAPPDATA%\Dreamora\install\dreamora-settings-panel.png`。
- **真机抓出并已修的 UI 缺陷**：`handleSave` 原先在请求开始时不清旧 `banner`，导致新保存进行中界面上一直挂着上一轮「已保存」的 success 横幅（测试脚本读到了旧横幅误以为已返回）。已在 `SettingsPanel.tsx` `handleSave` 加锁后立即 `setBanner({ kind: 'info', text: '正在保存配置，请稍候…' })`，重新 build、83/83 测试通过并重新打包装入 settings-v2。
- **真机 CDP 严格验收全过（0 付费模型调用，未点测试连接按钮）**：① 侧栏记忆中心顶部出现「记忆管理 / 插件设置」两个 tab，设置页 28 个 `data-settings-field` 控件齐（含 `type=password` 的 `openaiApiKey`）；② `config-get` `writable:true` 且 `values` 不含 `openaiApiKey` 字段；③ 点「加载宿主 Provider」拉到 46 个宿主 Provider（0 次生成调用）；④ 界面连续 5 次真实保存全部按预期分类通过：`reasoningEffort` 改 `low`（live 即时生效、banner「无需重挂」）→ `autoRecall` 改 `true`（reload、banner「宿主已自动重载」、fiber 重挂后 14 条 HTTP 路由仍正常 200 `overview.ok`）→ `autoRecall` 恢复 `false`（reload）→ `reasoningEffort` 恢复 `""`（live）；⑤ 最终磁盘 `cordis.patch.yml` 只给 `- id: dreamora` 写入 `config: { reasoningEffort: "", autoRecall: false }`，其余 31 个 `- id:` 条目（含原有 `agent-default-model` 的 `reasoningEffort: low`）一字未动；⑥ 每次保存自动写入 `%LOCALAPPDATA%\Dreamora\config-backups\` 备份（实测生成 8 个备份文件）。
- **待用户拍板**：用户已于 2026-12-30 20:00 左右授权 commit + push 本批全部改动（源码、测试、文档与 HANDOFF/CHANGELOG 一起提交）。

## 0. 下班终态快照（2026-12-30 收工写入，下次开会话先看这一节即可）

- **Git 与远端状态**：本次下班交接提交前最后一个代码/文档提交是 `fc9478b`（GitHub 首页焕新）。本下班快照作为一笔纯文档提交补在本地后**同样会代推上 `origin/main`**，下次接手先跑 `git status -sb` 确认 `## main...origin/main` 无 ahead/behind、工作区干净，并用 `git log -1 --oneline` 核对提交。若需独立外部核对，本机 PowerShell 可直连 GitHub REST API（本地直连 github.com git HTTPS 被 SNI 阻断，但 `api.github.com` 可达）：`Invoke-RestMethod https://api.github.com/repos/ICU-bit/dreamora/commits/main` 比对 `.sha`。
- **今天完成并已在远端闭环的事**：
  1. **alpha.2 开发完成**（提交 `b29ebba`、`d7c9b07`）：两种模型来源（`host` 复用宿主模型 / `openai` 独立 OpenAI 兼容接口）、后台自然语言自动抽取、自动召回注入、单并发+限流+可选预算（未知用量/单价估算报 `null` 不报 `0`）、`localOnlyWorkspaceIds` 零外发、删除/更正/撤权后阻断迟到写回、墓碑不复活。Core 仍 schema v4，零新增 npm 依赖，模型工具恒 5、斜杠命令恒 6，默认 `autoExtract: "off"`、`autoRecall: false`。
  2. **真实付费模型验收通过**（用户授权 B，提交 `a25bc12`）：用 `deepseek-flash` 在隔离临时 `DSH_HOME` 实测——`host` 源从 Session 1 抽出「日志保留 17 天」规则，全新 Session 2 靠自动召回答出「17 天。」且 `dreamora_search` 调用为 **0**；`openai` 源直连 `https://api.deepseek.com/v1/chat/completions` 抽出咖啡口味偏好，usage 齐全。真实 `~/.dsh` 配置目录 0 差异，Key 未进代码或报告。报告在 C 盘 `dreamora-autonomous-backup` 的 `alpha2-real-model-report.json`。
  3. **GitHub 仓库首页和 About 焕新**（提交 `fc9478b`）：完整重写 `README.md`/`README.zh-CN.md` 去掉早期「planned / Once implemented」口吻，加入徽章、真实 E2E 截图 `docs/assets/memory-center.png`、打包与安装指南、alpha.2 配置示例、验证矩阵；`ROADMAP.md` 顶部与 `CHANGELOG.md` 顶部同步；GitHub About 简介与 10 个 topics（含 `dsh-plugin`）已通过 `gh.exe api` 更新生效。远端 README blob SHA 与本地一致已核验。
  4. **遗留垃圾已清理**：测试残留临时目录已全部清掉，无测试后台 node/Edge 残留进程，本机进程环境变量不含 `DEEPSEEK_API_KEY`。C 盘 `dreamora-autonomous-backup` 中 `repo-backup-latest.bundle` 已刷新至本下班提交并通过 `git bundle verify`。

- **Desktop 真机安装与修复闭环（2026-12-30 晚间，用户授权安装进 `desktop`、修 bug、commit 和 push；最新提交哈希以 `git log -1 --oneline` 与 GitHub API 核对）**：
  - **安装结果**：`@dreamora/dsh-plugin@0.0.0-development` 已装进本机正在使用的真实 **Desktop profile**（`C:\Users\nomore\.dsh\profiles\desktop`，可执行文件 `E:\PACKAGE\DeepSeek.DeepSeekHarnessDesktop\DeepSeek Harness.exe`，DSH `0.4.0-rc.2`），与 profile 原有 28 个第三方 bundle 共存；`package.json` 依赖指向 `file:C:/Users/nomore/AppData/Local/Dreamora/install/fix2/dreamora-dsh-plugin-0.0.0-development.tgz`，`dsh.profile.bundles` 已激活，预检 `skippedBundles: []`。`autoExtract` 保持默认 `'off'`、`autoRecall` 保持默认 `false`，内部模型守卫未改动；主会话模型工具调用由用户主会话模型（`chaosu/gpt-6.3-astra`）发起。安装前配置备份在 `%LOCALAPPDATA%\Dreamora\install\backup-20261230-184523\`。
  - **真机抓到的 bug 与修复**（代码文件：`src/tools.ts`、`src/index.ts`，新增 `src/capture-notice.ts`；测试 `test/save-capture-regression.test.mjs`）：
    1. **空 `memoryId` 死循环**：模型调 `dreamora_save` 常给可选字段补 `memoryId:""`、`revision:0`、`repoDir:""`。旧代码只判 `memoryId === undefined`，把 `""` 送进 `store.update`，Core 抛 `INVALID_INPUT` 又被统一翻译成「body 1-2000 字、tags ≤32」误导文案（且业务 `{ok:false}` 的 `isError` 为 false），模型连续重试 12 次直到用户中止。修复：`memoryId` trim 后为空一律视为新建（忽略 `revision`）；非空 `memoryId` 更新要求 `Number.isSafeInteger(revision) && revision >= 1` 否则返回 `code:'INVALID_REVISION'` 及专属文案；`toSelector` 仅在 `scope==='project'` 时带 `repoDir`；`INVALID_INPUT` 兜底文案同时覆盖 `memoryId`/`revision`；保持结构化 `execute()` 返回契约不破坏既有 `expectValueOk` 测试。
    2. **同范围幂等去重**：新建前用 `store.list(scope)`（仅活记忆）按规范化正文（NFC、去 `「」『』`、折叠空白、去末尾 `。`）查等价项，命中返回 `{ ok:true, code:'ALREADY_EXISTS', outcome:'replayed', memoryId, revision }` 不双写，render 明确提示 `duplicate write skipped / No further save is needed`；`dreamora_search` 空结果文案明示 `(searches never auto-expand to other scopes...)`。这样即使模型没理回执重复 save，也只会拿回 `ALREADY_EXISTS` 而不再死循环或建重条。
    3. **规则前缀采集回执（`agent/pre-step`）**：`记住：`/`记一下：` 规则采集原本只写库不给模型回执，模型不知道已存而换 scope 再写/搜不到。现通过 `registerCaptureNotice`（官方 `agent/pre-step` waterfall `{ global: true }`）在 `payload.step === 1`、主会话（`header.origin === undefined`）、本步新输入（`payload.messages`）里最后一条真实用户消息（`extractUserMessageTextData` 非空）命中 `capturePrefixes` 且 workspace scope 可解析时，往 `decision.messages` 末尾追加 1 条 `createUserMessage`（`source:{ kind:'dreamora-capture', memoryId, scopeKind:'workspace' }`，已在 `@deepseek-ai/dsh-llm/types` 的 `MessageSourceMap` 做声明合并），文案含 `ALREADY SAVED ... to workspace scope`、`Do NOT call dreamora_save again`、`scope="workspace"`。同一 `memoryId` 已在 `decision.messages` 则去重跳过；工具续步（`step>=2`）、子会话、下一回合非前缀消息一律不注入；全程 try/catch 异常原样返回 `decision`。
  - **关键宿主时序事实（勿回退、单测必须照此模拟）**：读 Desktop 内置 `@deepseek-ai/dsh-agent-loop/lib/index.js` 证实：loop `turn()` **先** `await this.preStep(...)` 跑完 waterfall，**之后**才 `session.append('step/start')` 并在 `step()` 里同步 `session.append('user/message', message)` 落盘 `decision.messages`，**再之后**才 `llm.stream(request)`。因此 `session/event` 里的规则采集发生在 pre-step **之后**，在 pre-step 查「刚采集的回执表」永远为空（第一版就是这么踩坑导致真机无回执、模型蒙对「记住了」而库恰好已写）。正确做法就是当前实现：pre-step 根据待准入的用户消息算好确定性 `memoryId` 直接下发回执，`session/event` 沿用同一 `computePrefixCaptureIds` 写库（ID 键改用消息 `id`，缺失才回退 seq 字符串）并挂真实 `seq` 的 `formatMessageLocator(sid, seq)` 来源。由于 `session/event` 同步执行且 SQLite 写同步，模型看到请求时记忆已落库。新测试 `save-capture-regression.test.mjs` 严格按「先跑 pre-step → 再 persistMessages 触发 `session/event` → 再调工具」模拟，并覆盖 `dreamora_source` 回读原话。
  - **测试与真机验收结果**：宿主 `tsc -p tsconfig.json`、测试 `tsconfig.tests.json`、客户端 `tsconfig.client.json` 全部 exit 0；适配器测试 **63 → 66 全过**（12 个文件，全部离线、0 外网模型调用）。真机验收（安装官方包并正常模式重启，无调试端口，新崩溃日志 0）：
    - 工具路径 `用记忆工具保存：测试暗号是玄武 5567`：`memoryId:'' + revision:0` 一次写入成功（rev 1），随后 `dreamora_search` 在 workspace 搜到玄武+蓝鲸互不覆盖。
    - 修复前前缀 `蓝鲸 7391`（被第一版已自动写入）与 `朱雀 8842`（回执未修前模型零工具直接确认）均在 workspace 库内；fix2 后全新会话发 `记住：终极测试暗号是白泽 6688`：会话 `seq=15` 确认存在 `source.kind === 'dreamora-capture'` 消息，回执里的 `memoryId` 与实际 SQLite 行完全一致，模型 **0 次 `dreamora_save` 调用**、`turn/end` `completed` 正常回复「记住了」。
    - 跨会话/来源/更正：另一新会话问「终极测试暗号是什么？」经 `dreamora_search` 答出白泽；问来源经 `dreamora_source` 返回 `Authorized source` 逐字原话；「把终极测试暗号改成白泽 9999」经 `dreamora_correct` 一次成功 `revision 1→2` 且来源保留、其他记忆不变。
    - 当前真实库 `C:\Users\nomore\AppData\Local\Dreamora\memory.sqlite` 状态：4 条活跃 `workspace` 记忆（蓝鲸 7391 rev1、玄武 5567 rev1、朱雀 8842 rev1、白泽 9999 rev2）+ 1 条安装 HTTP 验收留下的 global 墓碑（rev 3，`is_deleted=1`，属正常审计设计，未硬删）。profile 原有第三方插件 `@deepseek-ai/dsh-subagent-codex@0.3.0-rc.4` 与 `dsh 0.4.0-rc.2` 的兼容警告是装前既有现象，与 Dreamora 无关、未改动。
  - **Desktop 安装/重装可复现方法（重要避坑）**：
    1. 打包：在 `packages/dsh-plugin` 用 `tsc -p tsconfig.json --emitDeclarationOnly && tsdown && tsdown --config tsdown.client.config.mjs` 构建后跑 `pnpm pack --pack-destination <独立新目录>`。**pnpm 10 或 11 的 `pack`（即使设 `npm_config_manage_package_manager_versions=false`）都会往仓库根 `pnpm-lock.yaml` 顶部插入 177 行 `@pnpm/exe` 自管理纯增量块**——pack 后核对 `git diff --numstat -- pnpm-lock.yaml` 为纯新增且非用户改动后执行 `git checkout -- pnpm-lock.yaml` 恢复。每次升级务必输出到**新目录**（如 `install/fix2/...tgz`）让 `package.json` 的 `file:` 路径字符串变化，避免 pnpm 复用同名 tarball 缓存，装完用 `Select-String` 查 profile `node_modules\@dreamora\dsh-plugin\dist\index.js` 确认含新代码标志。
    2. 官方安装：父进程**必须用系统纯 Node 26**（`C:\Program Files\nodejs\node.exe`），**不能用 `ELECTRON_RUN_AS_NODE=1` 的 Electron exe 作父进程跑 pnpm**（实测父进程在拉起 pnpm 后报 Crashpad `TransactNamedPipe 0xEA` 退出留下死 PID 锁文件；官方 `withFileLock` 对死 PID 可自动接管，重跑即可）。脚本参考 `%LOCALAPPDATA%\Dreamora\install\fix2\upgrade-desktop.mjs`：import 全局纯文件副本 `C:\Users\nomore\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-plugin-manager\lib\types\operations.js` 的 `runPluginCommand`（全局 CLI 同为 `0.4.0-rc.2`），`installAnchor` 用全局 dsh `package.json`（**不能用 asar 路径**给纯 Node 解析），`command` = Desktop 自带 `resources\runtime\primary-runtime\dependencies\node\bin\node.exe`，`args` = `['...\\dependencies\\pnpm\\bin\\pnpm.cjs']`，参数 `['add', <新tgz绝对路径>]`，`options` 带 `execution:'service'`、`activateNewBundles:true`、`expected:{ name:'@dreamora/dsh-plugin', version:'0.0.0-development' }`（`expected` 允许被指定包自身更新/换 spec，其余依赖不许动）。装后可用 Desktop 自己的 `dsh-app-boot` `loadProfileDirectory` 校验 `skippedBundles: []`。
    3. 重启：Desktop 托盘驻留 `CloseMainWindow()` 关不掉主进程；直接 `Stop-Process -Force` 杀掉 root 主进程后，宿主 `dsh-desktop-host` 会因 IPC pipe 断开自动优雅退出，等所有 `DeepSeek Harness` 进程消失后再 `Start-Process` 不带参数正常拉起即可。若需 CDP 界面验收，重启加 `--remote-debugging-port=9223`（仅回环），页面内调插件 HTTP 接口须用 `fetch(new URL('/api/dreamora-admin/...', location.href).href, ...)` 经 Electron 自定义协议带会话 cookie 转发（外部 Node 直连宿主 HTTP 会 401/403）；侧栏「记忆中心」折叠在「更多 (N)」手风琴下需先点开再真实鼠标点击。

- **下次接手最先要用户拍板的待办（不要自作主张代做）**：
  - **C 余项：真实 `web` profile 安装试用**（`desktop` 已完成安装与全链路验收；`web` profile 尚未授权安装）：装前需明确问用户、确认是否开启 `autoRecall`/`autoExtract`（默认全关），卸载不删记忆 SQLite 库。当前 `desktop` 真机中的 4 条测试暗号记忆（蓝鲸 7391 / 玄武 5567 / 朱雀 8842 / 白泽 9999）由用户自行决定去留，不要擅自清空。
  - **D：插件市场上架**：调研已完成（见下文第 16 项前段与 `docs/zh-CN/dsh-adapter.md`）。正式路径：① 在公开仓库 `ICU-bit/dreamora` 发一个预构建 Release（传 `packages/dsh-plugin` 下 `pnpm pack` 产出的 `.tgz`；若要自动跟随更新资格，文件名用不带版本号的固定名放 `releases/latest/download/<固定名>.tgz`，或用带版本名的固定 URL）；② 提 PR 到 `awesome-dsh-plugin/awesome-dsh-plugin`，新增 `data/plugins/ICU-bit__dreamora--packages-dsh-plugin.yml`（**严禁手写 `npm:` 键、不要改 README**），填 `tarball` 字段指向本仓库 Release 的 `.tgz` 下载链接（`url` 用 `https://github.com/ICU-bit/dreamora/tree/main/packages/dsh-plugin`、`category: memory`），合并后约一天内自动进 `dshmarket` 目录、官网和 format-1 catalog。发 PR/Release 属对外动作，必须用户明确点头才执行。
  - 可选：其他模型与更复杂多轮噪声对话的抽取/召回质量基准；语义向量检索属于 v0.3 规划，未实现。

- **安全提醒（明天有空看一眼）**：
  - **用户测试用 DeepSeek API Key 在聊天里明文出现过**：本次会话已多次提醒用户去 DeepSeek 开放平台后台吊销/轮换；若用户还没换，明天见面再简短提醒一次（不要把 key 写进任何文件或 git）。
  - **外置 F 盘（金士顿 A400 + ASM1153 USB 盒）曾在 2026-12-29 晚 UASP 掉盘一次**：桌面留有 `C:\Users\nomore\Desktop\外置F盘掉线说明-请先读我.txt`。建议用户方便时拔下断电 10 秒、直插机身主板原生 USB 口；不跑 chkdsk、不重启 USB hub、绝不格式化。代码已有 C 盘全量 bundle 与 zip 备份兜底。


**alpha.2 开发批次详录（历史段落，最终推送与下班状态以第 0 节快照为准）：** 独立 Core 未动（schema 仍 v4，零新增 npm 依赖）；私有适配包 `@dreamora/dsh-plugin` 在 `dc6c1c9`（远端 `origin/main` 在本批 A 授权后已推进至 `d7c9b078b9c51a8dfe666f78fd140af3e330d005`）之上完成 alpha.2 开发（用户指令「先继续开发吧」，**未授权 push、未授权安装到真实 profile、未授权真实付费模型调用**——本次只做本地 `git commit`，绝不 push）：
- **两种模型来源**（新文件 `src/model-source.ts`）：① `host` 复用宿主 `ctx.llm.prepareCall` 做一次性无工具文本补全（官方 `BlockAssembler` 组块，不改主会话 `modelSelection`）；`hostProvider`/`hostModel` 显式指定或留空回退到轻量 `agent/pre-step` 监听记录到的会话当前模型路由（`lastRouteBySession`）。② `openai` 独立 OpenAI 兼容服务（`openaiBaseUrl`+`openaiModel` 必填）：API Key 仅从环境变量 `openaiApiKeyEnv`（默认 `OPENAI_API_KEY`）读取，URL 非环回强制 `https:`、禁内嵌账密、自动规范到 `/chat/completions`，无任何隐式默认供应商 URL（更不可能指向任何非授权地址）。SSE 与 JSON 响应均支持；usage 缺失一律为 `null` 绝不报 0。
- **限额/预算/降级治理器**（新文件 `src/model-guard.ts`）：`ModelGovernor` 严格单并发（Promise 链）、60s 滑窗 `rateLimitPerMinute`（默认 6，超限 fail-fast 带 `retryAfterMs` 不睡眠）、可选 `budgetUsd`（80% `budgetWarning80` 标记、100% 暂停；预算开启时用量未知或单价 ≤0 视为未知价，`estimatedCostUsd` 为 `null` 并报 `cost-unknown` 自动暂停）。鉴权失败在 `DreamoraAutoExtractor` 置 `authFailurePaused` 永不自动重试；限流最多重排 1 次；其余模型/超时/解析错误丢弃当批，**本地工具与检索完全不受影响**。
- **后台自然语言自动抽取**（新文件 `src/auto-extract.ts`）：`session/event` 监听里在「非前缀早退 return」**之前**入队（这是关键，否则自然表达进不来），主会话非继承 `source.kind==='user'` 且 `form===undefined`；纯「继续」/短应答本地跳过、「继续，但…」保留、疑似密钥正文入队前即拒；`localOnlyWorkspaceIds` 工作区**入队前拒绝、绝不外发给任何模型**。模型 prompt 区分 `[#seq]` 真实消息与 `[Ei]` 旧记忆参考（非证据）；候选经 JSON/密钥/长度过滤与规范化去重，`memoryId`/`eventId` 由 scope+正文哈希确定性派生（Core `EVENT_CONFLICT` 与墓碑铁律保证**绝不复活**），locator 只绑真实提供的消息 locator。删除/撤权时经 `notifyMemoryRemoved` 递增 scope epoch 并记录 10 分钟正文哈希黑名单，`dreamora_forget` 与 HTTP 删除经 `onMemoryRemoved` 回调接入；模型返回后**复核 epoch、当前 scope、`sessionQuery.readEvent` 来源窗口仍可读**，删除中的在飞任务绝不写回。卸载时先 `dispose()`（同步 abort 在飞模型 signal、清全部 timer）再关 SQLite。
- **自动召回注入**（新文件 `src/auto-recall.ts`）：官方 `agent/pre-step` waterfall（`{ global: true }`，照 `dsh-tool-skill` 模式）托管 `source.kind: 'dreamora-recall'` 的 `user/message`。只处理本批最新真人消息，子代理和纯工具推进不动。检索 100% 本地零模型调用：Core 精确字面命中加分 + 去停用词关键词重叠打分（拉丁词 + 中文 2-gram，在当前 workspace scope 活记忆上打分，`autoRecallGlobal` 默认 false 不搜 global）。默认 ≤5 条、`autoRecallMaxChars` 1600 字符预算内整条取舍（**绝不截断条件或否定**），`<system-reminder>` 包裹声明参考非命令且转义内部 `</system-reminder>`，超时 `autoRecallTimeoutMs`（默认 150ms）或异常原样放行原 prompt。去重扫 `session.surface.nodes` 与 `eventAt(SessionSeq(i))` 比对可见 `dreamora-recall` digest：重复/工具循环不追加、压缩挤出 surface 后自动恢复、revision 变更后更新。
- **默认安全姿态**：`config.ts` 新增约 20 个配置项但默认 `autoExtract: 'off'`、`autoRecall: false`——未开启时行为与 alpha.1 完全一致（零后台模型调用、零上下文注入，已有宿主测试实证）。模型工具恒为 5，人类斜杠命令恒为 6。新增只读服务 `ctx.dreamoraAutomation`（`status()` 返回 autoExtract 快照、governor 快照、recall 快照）并在管理 HTTP `overview` 附带 `automation` 字段。

复验全绿（全部在 DSH `0.4.0-rc.2` 上实测 exit 0）：根 `typecheck`（5 步 tsc）exit 0；`pnpm test` Core 34 过 1 POSIX 跳过 / 适配器 **63 项全过（11 个文件：新增 23 项分布在 `model-source-guard.test.mjs` 8 项、`auto-extract-recall.test.mjs` 11 项、`automation-host.test.mjs` 4 项，原 37 项无回归）**；`scripts/smoke-dsh-profile.mjs` 5 场景（`ws` 43 / `bare` 12 / `ws-reboot` 10 / `install` 9 / `web` 20）全过（官方 `dsh plugin add/remove` 打包 tarball **155,418 B**，网络尝试 0，真实 home 0 差异）；`dist/index.js` **176,118 B**、`dist/client.js` **36,776 B**；`smoke-dsh-web-browser.mjs` **19 项全过且 `realHomeDiffs=0`**（干净截图和 JSON 报告已覆盖写入 C 盘备份目录，之前桌面版缓存干扰的报告已被干净报告替换）；新增 `scripts/smoke-dsh-auto-alpha2.mjs`（根脚本 `pnpm run smoke:alpha2`，可直接 `node` 跑）在真实 `dsh-base` + `dsh-agent-loop` 挂内存假 `LlmAdapter` 跑通真实 `agent.followup` 轮次，验证召回进入模型实际 `options.messages`、后台抽取走独立假路由落库且带来源 locator、主聊天模型路由不变、外部 TCP 0、真实配置目录 0 差异。

**alpha.2 开发中抓到并修复的 4 个真实问题（均有测试锁定，勿回退）**：
1. 最初把 `extractor.enqueueMessage` 放在规则采集 `if (body === undefined) return` 之后，自然语言消息会被前缀早退挡住——已移到早退前。
2. 最初召回直接把整句问题传给 Core `search`（大小写敏感字面子串）/`searchWords`（所有词必须命中），自然问句几乎必召回 0——改为关键词重叠混合检索。
3. 混合检索初版 `strongHits` 只算长度 ≥3 或含拉丁字母的词项，纯中文 2-gram 命中再多也计 0（`zeroHit=1`）——已改为「≥1 个长/拉丁词 或 ≥2 个非停用词二元组」门槛，并补纯中文回归测试。
4. 单测抓到 `renderRecallMessageText` 定义了 `escapeSystemReminder` 却漏调用，正文内嵌 `</system-reminder>` 可闭合提示词包裹标签——已补上转义并用测试断言全局仅剩 1 个闭合标签。

**尚未做 / 待用户拍板的事项（接手时不要越权代做）**：
- **真实付费模型的抽取质量与召回效果验收**（需用户明确指定模型来源和预算额度，严禁 `api.daaiapi.com` 或任何未授权付费接口）；`openai` 源真实远端 HTTPS 服务未连过（只测了本机回环 HTTP）。
- ~~alpha.2 新提交是否 `git push`~~（已于 2026-12-29/30 获用户授权推上远端；最新远端同步哈希以第 0 节快照为准）。
- **是否安装到真实 `~/.dsh` profile**（`web`/`desktop`）与第三方社区 bundle 共存实测（桌面版 `DeepSeek Harness` 当前正在运行，约 6 个进程，未获授权绝不装）。
- **插件市场上架**（调研已完成：市场条目来自 `awesome-dsh-plugin` 目录 PR 的 `data/plugins/*.yml`；裸 git 仓库因 `dist/` 不入库且无 `prepare` 不能直接源码安装，推荐 Release 固定名 `.tgz` 配 `tarball` 字段，文件名 `ICU-bit__dreamora--packages-dsh-plugin.yml`，加 `dsh-plugin` topic；均需用户明确授权才对外发 PR/Release）。

**下次从这里开始（按顺序读）：**
1. 本文档本节（最新状态 + 环境复现 + 真机冒烟结果与剩余边界）与第 1 节提交链第 13 项。
2. `docs/zh-CN/development.md`（英文 `docs/en/development.md`）§9 末尾新增的 **alpha.2 实施进度快照**（含未验证边界）；`docs/zh-CN/dsh-adapter.md` §6 配置表（含全部 alpha.2 新配置项）与 §7 验证/未验证清单。
3. 新增源码 `packages/dsh-plugin/src/{model-source.ts,model-guard.ts,auto-extract.ts,auto-recall.ts}` 与接线 `src/index.ts`（搜索 `cfg.autoExtract`、`extractor.enqueueMessage`、`automationService`）、`config.ts`；新增测试 3 个文件与离线循环冒烟 `scripts/smoke-dsh-auto-alpha2.mjs`。

### 1. Git 基线与提交链（截至 2026-12-29 本轮本地提交）

- 远端：`https://github.com/ICU-bit/dreamora`。截至 2026-12-28 末次推送前，远端 `origin/main` = `c0fc56d`；本次新增脚本与交接提交后也已由用户授权通过**云主机代推**推上 `origin/main`（用 `git ls-remote` 或远端比对确认最终哈希，本机直连 GitHub push 会 connection reset）。
- **本机 GitHub 网络事实与已验证代推流程（后续 push 直接照做，别再本机试 IP/hosts）**：本机 DNS 解析 `github.com` 的默认 IP 443 不通，换其他 GitHub IP（如 `140.82.114.4`）TCP 443 虽通但 TLS/HTTPS 阶段超时或被 reset，属 SNI 级阻断；本机无代理端口、无 `~/.ssh`。已验证可行流程：① 本机 `git bundle create <file> origin/main..main`（或 `<旧远端sha>..main`）打增量包，`FileBatchUpload` 上传拿到临时短链 URL；② `manage_environment(action="switch", env_id="vm")` 切到豆包云主机（Linux，可访问 GitHub），匿名 `git clone https://github.com/ICU-bit/dreamora.git` 后 `git fetch <bundle_url>` / `git pull` 快进对齐本地提交；③ 在本机用已登录 `ICU-bit` 的 `gh.exe auth token`（路径 `C:\Program Files\GitHub CLI\gh.exe`）临时取出 token（base64 传参、不落 git config、不打印明文），在云主机 `git push https://github.com/ICU-bit/dreamora.git HEAD:main` 时用 **Basic credential helper**（`username=x-access-token` + token；`Authorization: Bearer <gho token>` extraheader 会 401，勿用）；④ 推完在云主机删临时 clone/bundle，回本机 `manage_environment` 切回 `client:582478:1219772517211514`，执行 `git update-ref refs/remotes/origin/main <远端sha>` 并用 `git ls-remote` 或再次核对确认同步。云主机 `/tmp` 下执行 shell 命令结束后 cwd 会自动重置回会话工作目录，不影响 `/tmp` 内脚本执行。
- 本地 `main` 历史提交链（以下为历史记录，`origin/main` 最新位置以第 0 节下班终态快照为准，已包含 alpha.2 全部提交并推至远端）：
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
  10. **`0647ea1`** `feat: add Memory Center UI and owner-only host admin HTTP API`（本地提交，未 push）：
      - 新增宿主 HTTP 管理接口 `packages/dsh-plugin/src/http-api.ts`（10 条 POST `/api/dreamora-admin/*` 路由，软 `ctx.inject(['connection'])` 动态挂载与卸载注销，配置 `enableAdminHttpApi` 默认 `true`）；`src/index.ts` 接线并在条件开启时调用 `registerAdminHttpLifecycle`；`src/config.ts` 新增 `enableAdminHttpApi`；`src/tools.ts` 导出 `memoryErrorMessage`/`prepareTags` 供复用。
      - 新增客户端 `src/client/{api.ts,MemoryCenter.tsx,index.ts}`、`tsconfig.client.json`、`tsdown.client.config.mjs`；`package.json` 增加 `./client` 导出、`dsh.client`（`platform: 'web'` + 3 个 inject 包）、构建与类型检查脚本以及 React/UI 类型 devDependencies（运行时 `dependencies` 仍为空）；根 `package.json` `typecheck` 串入客户端 tsc，`pnpm-lock.yaml` 同步。
      - 新增测试 `test/http-api.test.mjs`（9 项）与 `test/client-ui.test.mjs`（5 项）：适配器测试总数 **22 → 36 全过**。扩展 `scripts/smoke-dsh-profile.mjs` 新增第 5 场景 **`web`（20 项检查全过）**：独立 `dsh-home-web`/`db-web`/`dreamora-smoke-web`，把 bare 分支 `else` 收紧为 `else if (isBare)`。
      - 同步双语 `dsh-adapter.md`、`development.md`、`CHANGELOG.md`、双语 `ui-extension-research.md`（追加实测落地补记）与本 `HANDOFF.md`。提交后已刷新 C 盘备份目录的 `repo-backup-latest.bundle` 与 `repo-backup-<shortHash>.bundle`。
  11. **本交接文档所在最新提交** `test(e2e): close alpha.1 browser and host-migration acceptance`（本地提交，未 push；用 `git log -1 --oneline` 查实际短 hash）：
      - 新增 `scripts/smoke-dsh-web-browser.mjs`（父子进程隔离、真实 `dsh-web-app` + 真实 `appReady` + 无头 Edge + CDP 真人鼠标点击 + `elementFromPoint` 防遮罩误判，19 项 checks 全过，根 `package.json` 新增 `"smoke:web-browser"` 脚本）。
      - 新增 `packages/dsh-plugin/test/host-migration.test.mjs`（真实宿主组合根注入 `PRAGMA user_version = 4` 异常，验证 DDL 回滚、旧 v3 库与快照保留、零工具/服务泄漏与下次启动重试成功）：适配器测试总数 **36 → 37 全过（8 个文件）**。
      - 修复导入预览/确认文案字段 bug：`src/client/api.ts`、`src/client/MemoryCenter.tsx` 改用 `wouldInsert`/`unchanged`/`inserted`/`conflicts.length`，`test/client-ui.test.mjs` 修正 mock 与精确文案断言。
      - 顺手清理：`scripts/smoke-dsh-profile.mjs` 末尾空行与 `[SMOKE PASS]` 文案补提 `web` 场景。
      - 同步双语 `development.md`、`dsh-adapter.md`、`ui-extension-research.md`、双语 `README`、`CHANGELOG.md` 与本 `HANDOFF.md`；提交后刷新 C 盘 `repo-backup-latest.bundle`、增量 bundle 并 verify。
  12. **本交接文档所在最新提交** `docs: record DSH 0.4.0-rc.2 host compatibility and version-stamp correction`（用户授权 push 后一并代推到 `origin/main`；用 `git log -1 --oneline` 查实际短 hash）：
      - 重读本机桌面版与全局 CLI 均为 `0.4.0-rc.2`（纠正旧文 `0.3.0-rc.4` 宿主戳记误读），在全局 `0.4.0-rc.2` 安装锚点上实测完整浏览器 E2E 19 项功能检查全过（父进程仅因用户运行中的桌面版自写 `cache/session-search` 报 `realHomeDiffs=2`，与插件无关）。
      - 同步更正双语 `development.md`、`dsh-adapter.md`、`ui-extension-research.md`、`CHANGELOG.md` 与本 `HANDOFF.md` 中的版本分叉旧说法。
  13. **本交接文档所在最新提交** `feat(dsh-plugin): add alpha.2 model sources, auto-extract, and auto-recall`（**仅本地提交，未 push**；远端 `origin/main` 仍为 `dc6c1c9`）：
      - 新增源码 `src/model-source.ts`、`src/model-guard.ts`、`src/auto-extract.ts`、`src/auto-recall.ts`；修改 `src/config.ts`（新增 alpha.2 配置项与严格校验，默认全关）、`src/index.ts`（装配来源/治理器/抽取器/召回、路由观察、非前缀早退前入队、`onMemoryRemoved`、`dreamoraAutomation` 服务与导出）、`src/tools.ts` 和 `src/http-api.ts`（删除前读取旧正文并回调 `onMemoryRemoved`、overview 带 `automation` 状态）。
      - 新增 3 个测试文件（23 项）：`test/model-source-guard.test.mjs`（8 项，含真实 `127.0.0.1` HTTP 服务 SSE/401/429/500/超时/缺 Key）、`test/auto-extract-recall.test.mjs`（11 项，含删除在飞写回阻断、撤权阻断、墓碑不复活、纯中文二元组召回、surface 去重/压缩恢复/`</system-reminder>` 转义）、`test/automation-host.test.mjs`（4 项，真实 Cordis 挂载与真实 `agent/pre-step` waterfall）。适配器测试总数 **37 → 60 全过（11 个文件）**。
      - 新增离线真实循环冒烟 `scripts/smoke-dsh-auto-alpha2.mjs` 与根 `package.json` 脚本 `"smoke:alpha2"`；把 `smoke-dsh-profile.mjs`、`smoke-dsh-web-browser.mjs`、`smoke-dsh-llm.mjs` 写死的 `0.4.0-rc.1` 运行时断言改为动态 `0.4.x` 兼容断言（适配本机升级后的 `0.4.0-rc.2`）；根 `package.json` `description` 去掉过时的 `not a DSH plugin`。
      - 同步双语 `development.md`（§9 alpha.2 实施进度快照）、双语 `dsh-adapter.md`（配置表 + 60 项测试与 alpha.2 E2E 冒烟/未验证清单）、双语 `README`、`CHANGELOG.md` 与本 `HANDOFF.md`；提交后刷新 C 盘 `repo-backup-latest.bundle` 与 `repo-backup-<shortHash>.bundle` 并 `git bundle verify`，再打包源码 zip 备份。

  14. **本交接文档所在最新提交** `fix(dsh-plugin): invalidate in-flight extraction on manual correction`（**仅本地提交，未 push**；第一笔 alpha.2 提交为 `b29ebba`，已刷新 C 盘备份）：
      - 补齐规格 §2「落库前重新检查用户的更正、否认与删除」中的手动更正环节：新增 `DreamoraAutoExtractor.notifyMemoryCorrected(scope, previousBody)`，以及 `ToolDeps.onMemoryCorrected`（`dreamora_correct` 非 replay 后触发）与 `DreamoraAdminHttpDeps.onMemoryCorrected`（HTTP `correct` 触发），在 `src/index.ts` 统一接线。
      - 语义：更正递增 scope epoch 作废在飞旧批次（即使候选正文与旧正文不同也不写回），**不清空更正后新入队的无关消息**（区别于删除的从严清空）；同时把被替换旧正文哈希加入 10 分钟黑名单，防止模型从原聊天重提已更正的旧结论、绕过活正文去重以新 memoryId 落库。
      - 新增 3 项测试（`auto-extract-recall.test.mjs` +2 引擎测试、`automation-host.test.mjs` +1 真实 `dreamora_correct` 在飞阻断集成测试）：适配器测试 **60 → 63 全过（11 文件）**；typecheck、5 场景 profile 冒烟、19 项浏览器 E2E（realHomeDiffs=0）、alpha.2 循环冒烟在最终代码上全部 exit 0；新 `dist/index.js` 176,118 B、tarball 155,418 B。中英文档未验证项中原「更正不阻断在飞」一条已删除并改为已验证说明。

  15. **用户回来授权 A（Push）+ B（真实付费模型验收）批次（2026-12-30 凌晨）**：
      - **A 已完成（远端已核实）**：按云主机代推流程把 `dc6c1c9` 之后的两个 alpha.2 提交 `b29ebba`、`d7c9b07` 推上 `origin/main`。第一次增量推送因云主机空仓库缺前置父对象中止（远端未变）；第二次先匿名 `git fetch` 远端 `main` 补齐父对象再合入增量 bundle 推送成功。远端 `git ls-remote` 与本机 GitHub REST API `/commits/main` 均核实为 `d7c9b078b9c51a8dfe666f78fd140af3e330d005`，本机 `origin/main` 已同步。**后续此批第 15 项测试脚本/文档提交也将走同一云主机代推保持同步**（在 A 授权覆盖内）。坑点记录：增量 bundle 不能在空 `git init` 仓库里直接 verify/fetch，必须先 fetch 远端基础提交。
      - **B 已完成（真实付费模型验收 exit 0）**：用户提供测试 Key（**注意：Key 曾在聊天里明文发过，已提醒用户测完去后台轮换；仓库代码、JSON 报告、提交历史均不含 Key**，测试仅在单个 PowerShell 进程环境变量存活、finally 即清除）。新增 `scripts/smoke-dsh-alpha2-real-model.mjs`（无 `DEEPSEEK_API_KEY` 或无显式 `--confirm-paid` 一律退出码 2 拒绝运行；网络层 net.connect/fetch/https.request 三重拦截只放行 `api.deepseek.com:443` 与回环；隔离临时 `DSH_HOME`/`DSH_AGENTS_HOME`；禁用标题与辅助模型行；预算门 $0.5 配高估单价 $2/$8 每百万 token + 每分钟 20 次限流 + ≤25 次总调用上限）。真实模型选用官方目录 `deepseek-flash`：
        - `host` 源：Session 1 无前缀自然语言「Python 日志文件保留 17 天」→ 后台抽取落库「写 Python 脚本时，日志文件统一保留 17 天，不多不少（长期固定个人偏好）。」（标签 4 个，locator 指向 Session 1）；**全新 Session 2**（同工作区、无历史）真实 `agent.followup` 提问，自动召回注入 1 条 `dreamora-recall` 消息，模型答 **「17 天。」**，Session 2 的 `dreamora_search` 工具调用为 **0**！`governor` 当时快照 totalCallsStarted=2（第 2 个是会话 2 提问本身也被异步入队、快照时尚在飞），succeeded=1、failed=0、unknownUsageCalls=0。
        - `openai` 源：直接对真实 `https://api.deepseek.com/v1/chat/completions`（HTTPS、SSE、include_usage）抽取一句无前缀咖啡偏好（只 append 用户消息、不跑主聊天循环）→ 落库「用户长期只喝手冲深烘黑咖啡，绝对不加糖，也不加任何奶制品。」，input 373 / output 62 tokens，unknownUsageCalls=0，高估估算成本 $0.001242（Phase 1 已完成的抽取成本 $0.001396；整个真实验收实际人民币花费约几分钱以内）。
        - 隔离与卫生：全程 8 次 HTTP 均去 `api.deepseek.com`，非白名单外联 0 次，真实 `~/.dsh/profiles`、`~/.dsh/dsh-runtimes`、`~/.agents` 元数据 **0 差异**，报告 `alpha2-real-model-report.json` 存 C 盘 `dreamora-autonomous-backup\` 且经脚本核验不含 Key 片段，临时目录已清。中英文档 README/development/dsh-adapter/CHANGELOG 已同步把「真实付费模型未验收」更新为已实测通过并保留未测边界（大规模多模型噪声基准、真实 profile 第三方共存未做）。

  16. **更新 GitHub 仓库整个首页与 About 元数据（用户 2026-12-30 指出「页面落后于现在的开发」）**：
      - 根因：`README.md`/`README.zh-CN.md` 正文大量段落还停在早期「planned / Once implemented / proposed behavior」设计提案口吻，第 17 行是一大段 500 字堆砌测试数字的长段落，无截图、无安装/配置步骤、无验证矩阵；GitHub About 的 `topics` 为空数组。
      - 本次改动：**完整重写** `README.md` 与 `README.zh-CN.md` 为正式项目主页（徽章、真实 E2E 干净截图 `docs/assets/memory-center.png`（93,511 B，复制自 C 盘备份 `memory-center-e2e.png`）、里程碑现状表、现有能力清单、`pnpm pack` + 官方 `dsh plugin --profile ... add` 安装步骤并说明为何裸 git 地址暂不可装、alpha.2 配置示例、隐私边界、6 层验证矩阵含真实 deepseek-flash 结果、目录与文档导航）；同步更新 `ROADMAP.md` 顶部状态行、`CHANGELOG.md` 顶部说明与本文；脚本校验两份 README 全部相对链接与 GitHub slug 锚点存在。
      - 通过本机已登录 `gh.exe api`（直连 `api.github.com` 可达）更新 GitHub 仓库 About `description` 与 `topics`（含 `dsh-plugin`、`deepseek-harness`、`local-first` 等 10 个）；README 提交走云主机代推到 `origin/main` 使 GitHub 网页立即生效。

  17. **本交接文档所在最新提交** `fix(dsh-plugin): fix empty-memoryId save loop and deliver prefix-capture receipt via pre-step`（用户授权 commit + push，走云主机代推上 `origin/main`；用 `git log -1 --oneline` 查实际短 hash）：
      - 修改 `packages/dsh-plugin/src/tools.ts`（`memoryId:''` 归一化新建、revision≥1 校验与 `INVALID_REVISION` 精确文案、非 project 忽略 `repoDir`、同范围等价正文幂等 `ALREADY_EXISTS` 去重、`INVALID_INPUT`/空搜索文案修正）；修改 `src/index.ts`（接入 `registerCaptureNotice`、前缀采集改用共用 `computePrefixCaptureIds` 以消息 UUID 生成确定性 ID）；新增 `src/capture-notice.ts` 与 `test/save-capture-regression.test.mjs`（3 项测试，适配器 63→66 全过）。
      - 已在真实 Desktop `desktop` profile 用官方 `runPluginCommand` 原地升级至 fix2 tarball 并正常模式重启，真机跑通工具保存/搜索/前缀零工具采集回执/跨会话召回/来源回读/更正闭环；同步 `CHANGELOG.md` 与本 `HANDOFF.md`。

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
  $env:SMOKE_PNPM_CJS = $pnpmCjs
  & 'C:\Program Files\nodejs\node.exe' scripts/smoke-dsh-profile.mjs
  # 完整 dsh-web-app + 无头 Edge 浏览器 E2E（无需 pnpm，内部按 installAnchor 解析官方包）：
  & 'C:\Program Files\nodejs\node.exe' scripts/smoke-dsh-web-browser.mjs
  # alpha.2 自动抽取+召回真实 agent 循环离线冒烟（假 LlmAdapter，零付费，直接 node 跑）：
  & 'C:\Program Files\nodejs\node.exe' scripts/smoke-dsh-auto-alpha2.mjs
  ```
  最后一次实测（2026-12-29 alpha.2 批次提交前）：`typecheck` exit 0（5 步 tsc，含全部新 `.mjs` 测试 `checkJs`）；`build` exit 0（宿主 `dist/index.js` **176,118 B**，客户端 `dist/client.js` **36,776 B**）；`pnpm test` exit 0：Core **35 项（34 过、0 失败、1 个 POSIX 跳过）**，适配器 **63 项全过（0 失败 0 跳过，11 个测试文件：10 个宿主/引擎文件共 58 项跑 `dist/index.js`，`client-ui` 5 项跑 `dist/client.js`）**；`node scripts/smoke-dsh-profile.mjs` exit 0（tarball **155,418 字节**；5 场景 `ws` 43 / `bare` 12 / `ws-reboot` 10 / `install` 9 / `web` 20 全过，网络尝试 0，真实 `~/.dsh`/`~/.agents` 0 差异，运行锚点 `0.4.0-rc.2`）；`node scripts/smoke-dsh-web-browser.mjs` exit 0（19 项 checks 全过、`onboardingClicks=["继续","aria:关闭"]`、WS 101、0 外网、**`realHomeDiffs=0`**，干净 JSON 报告与截图已覆盖到备份目录）；`node scripts/smoke-dsh-auto-alpha2.mjs` exit 0（真实 agent 循环 `options.messages` 含召回、后台抽取落库 locator 指向真实消息、主聊天模型路由未变、外部 TCP 0、真实配置目录 0 差异）。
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
   - **模块互操作与 Fiber 返回形态**：`createRequire` 解析 `@deepseek-ai/cordis` 拿到 `lib/index.js`，其中只导出 `Fiber` 类（`FiberState` 是 `src/fiber.ts` 里的 `const enum`，**不作为运行时常量导出**：`PENDING=0, LOADING=1, ACTIVE=2, FAILED=3, DISPOSED=4, UNLOADING=5`）。给 `ctx.plugin` 传对象字面量 `{ name, inject, Config, apply }` 时返回值是 thenable `Fiber`（有 `.state`）；插件异步 `apply` 抛错时 `await Promise.resolve(fiber)` **不会 reject**，而是 resolve 成该 Fiber，状态先为 `3`（FAILED），随后可能被宿主自动清理流转到 `4`/`5`（DISPOSED/UNLOADING），判断健康 ACTIVE 最稳用 `fiber.state === 2` 或比较全体活跃 fiber 状态众数（2），判断迁移失败用“非 ACTIVE 的 `[3,4,5]`”并配合工具/服务 0 残留断言。子进程 import 官方包统一用 `pathToFileURL(rootRequire.resolve(pkg)).href` 从 DSH 安装锚点解析，保证加载的是宿主同一份包。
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

- 本机 DSH 现状（2026-12-29 22:40 按用户提示重读，已推上 GitHub）：**桌面版与全局 npm CLI 均已升级到 `0.4.0-rc.2`**：
  - 桌面版安装目录 `E:\PACKAGE\DeepSeek.DeepSeekHarnessDesktop`（开始菜单快捷方式 `DeepSeek Harness.lnk` 指向这里，注册表卸载项 `DisplayVersion=0.4.0-rc.2`）；exe FileVersion `0.4.0-rc.2`；`resources\app.asar` 内根包 `package.json` 为 `@deepseek-ai/dsh-desktop@0.4.0-rc.2`（buildCommit `327753d5…`），`dsh/package.json` 为 `@deepseek-ai/dsh-desktop-runtime@0.4.0-rc.2` 且其依赖的 `@deepseek-ai/dsh` 也是 `0.4.0-rc.2`。
  - 全局 npm CLI `C:\Users\nomore\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\package.json` 现为 **`0.4.0-rc.2`**（包内同样带 `src`+`lib` 子包），所以我们的脚本用默认全局 `installAnchor` 启动的就是 **`0.4.0-rc.2` 官方组合根**。
  - **`0.3.0-rc.4` 真相坐实**：它只是 `~/.dsh/profiles/desktop/package.json` 里第三方扩展依赖 `@deepseek-ai/dsh-subagent-codex` 的版本号，不是宿主运行时版本（`~/.dsh/dsh-runtimes/dsh-primary-runtime/runtime.json` 里的 `desktopVersion: 0.4.0-alpha.1` 也是旧工具链清单字段，官方 `getDshRuntimeVersion()` 取 `dsh-app-boot` 包版本）。此前文档里写「本机宿主 runtime 戳记 0.3.0-rc.4」的段落现已全部更正。
  - **`0.4.0-rc.2` 兼容性已实测**：在全局 `0.4.0-rc.2` 安装锚点上跑 `scripts/smoke-dsh-web-browser.mjs`，`loadProfile` `skippedBundles=[]`（`engines.dsh >=0.4.0-rc.1 <0.5.0` 通过），**19 项功能检查全部通过**（跳过模型设置进记忆中心、CRUD/中文搜索/来源/导入导出/版本冲突/删除、WS 101 全过）。唯一让父进程返回非零的是 `realHomeDiffs=2`：当时桌面版正好在 22:37:56 被用户启动并在运行，自己改写了真实 `~/.dsh/cache/session-search/*.sqlite` 及其 `-wal`——这是我们自己的临时隔离没碰真实库、快照比对忠实捕捉到了用户正在运行的桌面程序写入，属预期行为。**以后在用户桌面版开着的时候跑 E2E，若 `realHomeDiffs` 只含 `~/.dsh/cache/**` 或活动日志类文件变动，先核对是不是运行中的宿主自己写的，不要误判为插件越界。**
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
3. **（最小 UI/HTTP 部分已完成，2026-12-29）记忆中心与真实 `dsh-web-app` 浏览器组合根验收（alpha.1 下一步主线）**：最小「记忆中心」UI（`sidebar.panellist` + `main` 槽、`dist/client.js` ModuleLoader 产物）与 10 条 owner-only HTTP 路由**已实现并通过 `web` 组合根冒烟**（在真实 `HostConnectionService`/`ClientModuleRegistry` 内存接口上验证）。**下一步要做**：① 用 `0.4.0-rc.1` 官方 `dsh-web-app` 在临时隔离 `DSH_HOME`/`DSH_AGENTS_HOME` 启动带真实 `webServer` 端口（`127.0.0.1` 随机端口，非桌面可见窗口）的服务，挂载插件，验证真实 HTTP socket 上非 owner 403 / owner 200 与 `/plugins` bundle 拉取；② 用无头 Edge/Chrome（先 `Test-Path` 检查路径，禁止弹可见窗口打扰用户）+ Node 26 内置 `WebSocket` 走 CDP 加载页面，验证**“跳过模型设置可进入记忆中心”**（若被 onboarding 弹窗或 `settings.onboarding` 遮挡，按调研方案找官方跳过入口或补挂 `settings.section` 双保险）、侧栏点击进入记忆中心面板、真实点击增改查/来源展开/删除确认/导入预览，并截图或直接断言 DOM 文本；③ 补测宿主组合根下 SQLite 迁移失败保留旧库路径。全程严禁调模型、严禁碰真实 `~/.dsh`（宿主版本实为 `0.4.0-rc.2`）。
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

### 6.3 2026-12-29 浏览器 E2E 与宿主迁移批次新踩坑（已解决，接手勿再踩）

1. **`web-startup` 不认识 `--profile`**：外层 `dsh` CLI 的 `--profile` 不能塞进 `provideCmdline` 的 args（`web-startup` 的 commander 会报 `error: unknown option '--profile'`）。`provideCmdline` 只传 `args: ['--host', '127.0.0.1', '--port', '0', '--no-open']`；profile 由 `initProfile(profileDir, bundles)` 落在隔离 `DSH_HOME` 下。
2. **`appReady` 空桩导致 `/api/remote.mux` WebSocket 握手被服务端直接关闭**：`dsh-api-gateway` 在 `ctx.get('appReady')` 存在时把 `webServer.registerUpgrade('/api/remote.mux')` 推迟到 `appReady.onReady(cb)` 回调触发后（`dsh-api-gateway/src/index.ts` 298–307 行，等启动审计通过才放行流）。若传 `onReady: () => () => {}`（永不回调），TCP 能连上但 WS 握手被直接断开，页面右上角挂「重新连接中...」，unary HTTP `/api/*` 虽 200 但流 RPC 不通、引导也不弹。解法：自己提供真实 `appReady` 服务——收集 `onReady` 监听器，在 `await loader.await()` 和 `await auditStartupEntries(ctx, 'dsh')` 通过后将 `appCommitted` 置 true 并调用所有已注册监听器（此后新注册的若 `appCommitted` 已 true 则 `queueMicrotask` 立即回调并返回注销函数），再 `await loader.await()`。这样浏览器 WS 握手返回 **101 Switching Protocols**。
3. **「两步引导只关掉第一步」会制造能进入的假象（截图才抓到）**：未配模型首屏有两个连续弹窗：①「预览版说明」走 `OnboardingModal`（置 `#root.inert = true`）；②「开始使用」走 `DeepSeekOnboardingDialog` 默认非 `apiKey` 分支 → `settings.models.sign-in` 槽（`dsh-client-ui-settings-account` 的 `AccountOnboarding`）→ `SignInDialog` 直接用 `Modal` 原语，**不置 `#root.inert` 但照样画 `div[role="dialog"][aria-modal="true"]` 遮罩**。点掉①后 `#root.inert` 已是 false，用 `.click()` 点侧栏能穿透遮罩“成功”，真人鼠标却被 mask 拦住。**教训**：验收可交互性必须同时看 ① DOM 模态选择器 `[role="dialog"][aria-modal="true"]`（官方 `useModalLayer.ts` 同款）与 `#root.inert`；② 用真实 CDP `Input.dispatchMouseEvent` 并在点前查 `document.elementFromPoint(cx, cy)` 命中目标本身或其子元素；③ **跑完看截图**，不能只看布尔断言。官方跳过序列就是点①的「继续」和②标题栏关闭图标按钮（`aria-label="关闭"`，对应 `closeDialog → complete()`，纯本地状态关闭，不发请求不写凭据）；不要点「登录」或「添加 API Key」。关闭图标按钮特征：`aria-label` 非空且 `textContent` 为空。
4. **React 受控输入与真实文件/下载在无头 CDP 下的正确姿势**：给 textarea/input 赋值不能用 `el.value = x`（React 的 value tracker 会忽略直接赋值的合成事件），要用 `Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, x)`（input 同理用 `HTMLInputElement.prototype`）后 `el.dispatchEvent(new Event('input', { bubbles: true }))`。喂文件用 CDP `DOM.setFileInputFiles`（先 `DOM.getDocument` + `DOM.querySelector` 拿 nodeId），不用合成 DataTransfer hack。下载用 `Browser.setDownloadBehavior({ behavior: 'allow', downloadPath, eventsEnabled: true }, sessionId)`，Edge 会把 Blob 下载直接落到 `downloadPath`（文件名即服务端返回的 `dreamora-export-workspace.json` / `.md`）。视口窄时侧栏收起，先用 `Emulation.setDeviceMetricsOverride` 设 `1440×960`。
5. **CDP 无头 Edge 连法与清理**：Edge 路径 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`（可用 `EDGE_BIN` 覆盖）；从 stderr 抓 `DevTools listening on ws://...` 连浏览器级 WS，`Target.attachToTarget({ targetId, flatten: true })` 拿 `sessionId` 后所有命令带 `sessionId` 发送。结束时必须 `taskkill /PID <pid> /T /F` 杀整棵进程树（Edge 子进程不随 root WS 关闭全退），杀完检查无残留测试 `msedge.exe`。
6. **页面内建连循环参数与响应类型坑**：`evalPage` 封装第 2 参传对象时，函数里若写 `...args` 展开会报 `Spread syntax requires ...iterable`——统一 `const argList = Array.isArray(args) ? args : [args]` 兼容单对象入参。浏览器 `fetch` 的 `Response` 若直接作为序列化结果回传会被吃掉方法（`r.json is not a function`），要在页面内直接 `await r.json()` 后只返回普通 JSON 对象。
7. **Core 导入保留源 `revision`，且导入预览/确认类型字段以 `exchange.ts` 为准**：`ImportPreview` 是 `{ total, wouldInsert, unchanged, conflicts: ImportConflict[] }`，`ImportResult` 是 `{ inserted, unchanged, conflicts: ImportConflict[] }`（没有 `insert`/`skip`/`skipped`）；Core `importJson` 保留源记录原 `revision`（源已改到 v3 导入后就是 3，不是重置为 1），这不是 bug，UI/测试断言要按此契约写。单测 mock 写错会掩盖 UI 字段名 bug，所以关键数据流一定要有一次真实端到端验证。
8. **Core 库表与迁移错误契约**：`memories` 表主键列名 `memory_id`、正文列 `body`、版本列 `revision`；事件表 `memory_events`；FTS 表 `memory_search`；格式版本在 `PRAGMA user_version`（当前 v4）；热回滚日志文件名后缀 `-journal`（事务回滚完成后应不存在）。迁移前的快照命名是 `<db名>.pre-v3-<uuid>.sqlite`（直接在库文件同目录下）。

### 6.4 用户回来后待拍板的事项（更新：push 已完成）

1. ~~是否授权 `git push` 到 GitHub~~ **已完成（用户明确授权，云主机代推成功）**：`3506c1e`、`0647ea1`、`e9f7ffb` 已通过云主机代推上 GitHub `origin/main`（远端从 `e2ce396` 快进至 `e9f7ffb85733145c38533c48cc17eb68228aa14d`，匿名 `git ls-remote` 核对一致，云主机临时目录与内存 token 已清理，本地 `refs/remotes/origin/main` 已对齐）。紧接着本条文档修正小提交（记录 `0.4.0-rc.2` 兼容性与版本勘误）也已同批推上 `origin/main`（最新哈希以 `git log -1 --oneline` 为准）。
2. **是否安装到用户真实 profile（版本障碍已排除，只差用户选定目标 profile 并授权）**：桌面版与全局 CLI 均为 **`0.4.0-rc.2`**，满足 `engines.dsh >=0.4.0-rc.1 <0.5.0`，且完整浏览器 E2E 已在 `0.4.0-rc.2` 全局锚点 19/19 通过。剩下唯一要注意的是：真实 `web` profile 挂了 `dsh-remote-plugin`、`dshmarket` 等第三方包；真实 `desktop` profile 挂了约 30 个 bundle（含 Argus/GitHub MCP、`@michengai/*` 系列、agency 多智能体等）且当前正在运行。安装前应让用户选装到 `web` 还是 `desktop`（或新建专用隔离 profile），并经用户明确授权后操作（全库备份/恢复仍只开放斜杠命令）。
3. **F: 外置盘物理掉盘风险（硬件提醒，非软件项）**：F:/G: 所在金士顿 A400 + ASM1153 USB 硬盘盒在 2026-12-29 19:33 发生过 UASP/LBA 掉盘（19:47 恢复）。建议用户回来方便时把硬盘盒拔下断电 10 秒、直插电脑机身原生 USB 口（勿经扩展坞/前置延长），Windows 若弹「格式化磁盘」提示**绝对不要点格式化**。桌面已留 `外置F盘掉线说明-请先读我.txt`。
4. 付费模型对话 loop（`scripts/smoke-dsh-llm.mjs` / `verify-real-profile.mjs`）本轮未重跑（模型工具恒为 5 未变），不需要也不应主动发起付费调用。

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
