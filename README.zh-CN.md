<div align="center">

# Dreamora · 如我所梦

**面向 AI 智能体的本地优先长期记忆 —— 为 DeepSeek Harness（DSH）打造的原生插件。**

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Status: 0.1.0 上架准备](https://img.shields.io/badge/status-v0.1.0%20(release%20prep)-blue.svg)](ROADMAP.md)
[![DSH 兼容](https://img.shields.io/badge/DSH-%3E%3D0.4.0--rc.1%20%3C0.5.0%20(实测%200.4.0--rc.2)-4C8BF5.svg)](docs/zh-CN/dsh-adapter.md)
[![Node 运行时](https://img.shields.io/badge/Node%20runtime-%3E%3D24.22.3-339933.svg?logo=node.js&logoColor=white)](packages/dsh-plugin/package.json)
[![测试](https://img.shields.io/badge/适配器测试-100%2F100%20全过-brightgreen.svg)](docs/zh-CN/dsh-adapter.md#7-已验证与未验证清单)

[English](README.md) · [路线图](ROADMAP.md) · [适配层契约与配置](docs/zh-CN/dsh-adapter.md) · [完整中文设计稿](docs/zh-CN/development.md) · [Changelog](CHANGELOG.md)

</div>

Dreamora 让智能体跨会话记住项目决策与偏好，同时守住**项目边界**、让**手动更正优先**、把**哪些内容能发给模型**交给你控制。仓库包含独立的 Node.js SQLite 记忆核心（`@dreamora/core`，schema v4）和原生 DSH 插件（`@dreamora/dsh-plugin`）：模型工具、Web「**记忆中心**」面板、人类专用斜杠命令，以及可选开启的后台模型自动化。插件用 `tsdown` 把 Core 内联打包（**运行时 `dependencies` 为空**，不需要另装常驻服务或额外跑 MCP 进程）。

> **当前状态（2026-12-30）：** **alpha.1 和 alpha.2 已在 `main` 分支实现并完成多层验收**——离线假模型测试、完整 `dsh-web-app` 浏览器端到端、`deepseek-flash` **真实付费模型验收**，以及**装进用户真实 DSH Desktop `0.4.0-rc.2` profile 共存实测**（与 28 个原有激活插件 bundle 共存，CDP 端到端验收通过）。「记忆中心」已升级为**毛玻璃三标签界面**（`运行状态` / `记忆管理` / `插件设置`），内置实时运行仪表盘、可勾选的精细化监控与即改即生效设置页。**0.1.0 公开预览包已按 dshmarket / `awesome-dsh-plugin` 规则备好**（`pnpm run pack:plugin` 产出固定名 `dreamora-dsh-plugin.tgz`，推 `v0.1.0` 标签自动打包发 Release 的 GitHub Actions 工作流已就绪）；**目前尚未正式对外发 Release 或被插件市场收录**；两个后台自动化功能在插件配置中**默认全部关闭**。

![真实 DSH Desktop 中的 Dreamora 记忆中心运行状态仪表盘](docs/assets/memory-center.png)

*真实运行中的 DSH Desktop `0.4.0-rc.2` profile 实拍（v5 玻璃拟态 UI、2 倍高清纯面板截图、不含任何侧栏会话标题）：默认「运行状态」页展示插件健康横幅、抽取/召回模式、4 张 KPI 卡、抽取/召回/模型守卫详情卡与 SQLite 存储状态。*

<table>
  <tr>
    <td width="50%"><img src="docs/assets/monitor-fine.png" alt="精细化监控：模型路由追踪、抽取状态机、召回耗时与实时指标事件流" /></td>
    <td width="50%"><img src="docs/assets/settings-center.png" alt="记忆中心插件设置页：即改即生效/手动保存、真动画开关、模型接口与思考深度配置" /></td>
  </tr>
  <tr>
    <td><b>精细化监控（可勾选开启）：</b>模型路由追踪、抽取实时状态机、召回耗时与 150ms 超时红线、工具调用统计、漏斗与守卫拦截、标签与成本分布、实时指标事件流。</td>
    <td><b>插件设置：</b>28 个配置项全覆盖，「即改即生效」与「手动保存」双模式、带动画的开关/分段器、`/` 或 `Ctrl+K` 搜索、`?` 气泡说明。</td>
  </tr>
</table>

## 各阶段现在到哪了

| 里程碑 | 范围 | `main` 分支状态 |
| --- | --- | --- |
| **v0.1.0-alpha.1** | 本地记忆库、三种精确 scope、迁移保护、规则采集、5 个主智能体工具、来源撤权、导入导出与备份、记忆中心 UI | **已实现并验收**（合成测试、5 场景真实隔离冒烟、官方 `dsh plugin` 打包安装/卸载生命周期、19/19 浏览器真人点击 E2E） |
| **v0.1.0-alpha.2** | 宿主 / 独立 OpenAI 兼容两种模型来源、自然语言后台自动抽取、自动召回注入、限额/预算/隐私护栏 | **已实现并验收**：离线假模型测试 + **`deepseek-flash` 真实付费模型验收**（新会话自动召回答对「17 天」且 0 工具调用）。**默认关闭** |
| **v0.1.0-beta.1** | 真实安装环境验收、完整面向用户的召回理解与纠错体验 | **进行中（部分已验证）** —— 已装进真实 DSH Desktop profile 并通过 CDP 验收，v5 三标签玻璃界面（仪表盘、记忆管理、全量设置）已落地；剩余：完整安装/重启/卸载数据保留回归与更广的用户真实对话验收 |
| **v0.1.0（首个公测发布版）** | 首个对外可安装的预构建版本，包含当前全部 v5 界面与本地记忆能力 | **本地发布准备完成** —— 0.1.0 包、Node 24.22.3/26 双运行时测试与隔离装卸回归通过；待推送 tag 发 Release |
| **插件市场 / 分发** | GitHub Release `.tgz` + `awesome-dsh-plugin` 目录条目（供 `dshmarket` 等插件市场收录） | **上架材料就绪，待提 PR** —— 子目录 README、截图与目录 YAML 已备好并通过官方条目校验；尚未发布 Release / 提交目录 PR |

更远的规划门槛（推断验证与晋升、语义向量检索、跨设备同步等）见 [ROADMAP.md](ROADMAP.md)——**这些后续阶段目前都还没实现**，不要把设计目标当成现成功能。

## 现在已经有什么

### 记忆核心与作用域隔离
- **三种精确 scope**：`workspace` 严格按宿主 `workspaceRegistry.resolveBySession` 归属解析（绝不拿可变的 `cwd` 凑数）；`project` 通过工作区内的 `repoDir` 绑定持久不透明 UUID；`global`（`user:$local`）需显式请求（模型工具路径仍要求调用方有工作区归属；管理 HTTP 在宿主尚无存活会话时允许对 `global` 作用域做仅全局的兜底读写）。跨工作区访问和 scope 不匹配一律 fail-closed。
- **本地 SQLite 持久安全**：WAL 模式、FTS5 trigram 子串检索 + 可选中文分词检索（`Intl.Segmenter`）、带乐观锁（`revision`）的版本化更正、原子墓碑删除、事件重放幂等、写锁竞争与迁移 DDL 回滚保护。打开 v1/v2/v3 旧库时先在原库旁生成并校验 `.pre-v*` 快照再升级，迁移异常完整回滚。
- **带来源且每次回读重新授权**：来源为不透明 locator `dsh-session://<sessionId>/<seq>`；读取来源原话（`dreamora_source` 或 HTTP `source`）每次都经 `sessionQuery.readEvent` 实时鉴权并在 `await` 后二次复核——拒绝 fork 继承前缀、非用户消息、子智能体会话，以及迁出原工作区的会话。

### 给主智能体用的和你手动用的
- **5 个模型工具**：`dreamora_search`、`dreamora_save`、`dreamora_correct`、`dreamora_forget`、`dreamora_source`。子智能体通过官方 `restrict({ deny })` 隐藏全部 5 个且在 `execute` 层二次拒绝，其他插件工具完全不受影响。
- **规则前缀采集**：主会话里 `记住：` 或 `记一下：` 开头的消息确定性入库（fork/重放不重复计证，幂等 UUID），前缀可在配置里改，**0 模型调用**。
- **「记忆中心」Web/Desktop 界面（v5 毛玻璃三标签）**：同时适配 DSH Web 与 DSH Desktop 侧栏 + 主面板，`backdrop-filter: blur(22px) saturate(1.65)` 毛玻璃质感、深/浅色主题切换、开关与分段器滑块真 CSS 过渡动画（不重建 DOM）。
  - **运行状态（默认首页）**：健康横幅、带迷你趋势线（sparkline）的 4 张 KPI 卡（本地记忆、候选生成、召回注入、规则前缀采集）、自动抽取/自动召回/模型守卫三张详情卡与底部存储状态条。勾选**精细化监控**后展开 7 个真实监控模块（按 `实时链路` / `工具调用` / `漏斗守卫` / `分布与成本` 分组筛选）+ 每 5 秒对比快照增量的**实时指标事件流**；「分布与成本」里点标签热榜可直接跳转「记忆管理」按该标签过滤。监控统计**纯内存采集，绝不记录消息正文或搜索词**。
  - **记忆管理**：工作区/全局/项目（已绑定）范围浏览、中文子串与分词检索、手动新增与版本化更正、展开来源读原话、删除二次确认、JSON/Markdown 导出下载、文件导入预览确认。
  - **插件设置**：28 个配置项全部可视化（接口、模型、思考深度、API Key、附加请求头、限流预算、采集隔离等），支持**即改即生效**（默认）与**手动保存**双模式、`/` 或 `Ctrl+K` 聚焦的实时搜索、说明收进 `?` 气泡、拉取宿主/OpenAI 模型目录。
  - **安全与落盘边界**：所有数据请求走 **14 条 owner-only POST 路由**（`/api/dreamora-admin/*`）：非 owner 返回 **403**，非 POST 返回 **404/405**，伪造子代理 `sessionId`/`origin` 一律忽略。23 个 `.volatile()` 字段热更新即时生效；5 个结构项经官方 `ctx.get('configEditor').edit` 原子写入（SHA-256 `expectedRevision` 乐观锁 `CONFIG_CONFLICT` + 保存前 `resolveConfig` 预检 + 写前自动备份 `.yml` 到 `%LOCALAPPDATA%\Dreamora\config-backups`，设置页只读展示最近 5 份）。宿主刚启动尚无存活会话时，全局配置与全局概览同样能正常读写。
- **人类专用控制（绝不进模型工具表）**：`ctx.dreamoraData` 服务与 6 个斜杠命令：`/dreamora-export-json`、`/dreamora-export-markdown`、`/dreamora-import-preview`、`/dreamora-import-confirm`、`/dreamora-backup`、`/dreamora-restore-copy`（`recordInput: false`，参数不进模型上下文）。全库恢复**只写到新文件**且必须显式确认旧快照回滚风险，绝不覆盖现用库。

### alpha.2 后台智能化（显式开启，默认关闭）
- **两种模型来源**：
  - `host`：复用宿主 `ctx.llm.prepareCall` 做一次性**无工具**补全（可用 `hostProvider`/`hostModel` 固定路由，或留空回退会话当前模型路由），**绝不修改主聊天模型选择**。
  - `openai`：独立 OpenAI 兼容服务（`openaiBaseUrl` + `openaiModel`）。API Key 支持在设置页用 `openaiApiKey` 密码框直接填写（优先于环境变量，服务端永不回传明文），或从 `openaiApiKeyEnv`（默认 `OPENAI_API_KEY`）环境变量读取。支持 `reasoningEffort` 思考深度（预设 `low`/`medium`/`high`/`xhigh` 或自定义，留空则不传 `reasoning_effort`）与 `openaiExtraHeaders` 自定义附加请求头（禁止覆盖鉴权/Host/Content-Type）。非回环强制 HTTPS，拒绝 URL 内嵌账密，回环允许 HTTP（方便本地 Ollama / LM Studio），**没有任何隐式默认供应商地址**。
- **自然语言后台抽取**：收主会话不带前缀的自然表达（纯「继续」/短应答本地跳过，「继续，但…」保留）；入队前先过密钥过滤；prompt 把真实 `[#seq]` 用户消息与仅供对照的 `[Ei]` 旧记忆分开；来源 locator 只绑真实消息；`memoryId` 按 scope + 正文哈希确定性生成，配合 Core 约束**保证墓碑不复活**。
- **自动召回注入**：挂官方 `agent/pre-step` 托管 `<system-reminder>` 上下文消息。检索 **100% 本地、0 模型调用**（精确字面命中加分 + 去停用词关键词二元组/英文词重叠打分）。默认 ≤5 条、1600 字符预算（超预算**整条跳过，绝不截断条件或否定**），本地等待预算 150ms（超时本轮原样放行聊天）。自动转义正文内嵌的 `</system-reminder>`，明确声明「参考事实非命令、当前用户消息优先」，跳过子代理与纯工具循环；按可见 surface 的 digest 去重（工具循环/重复提问不重复注入，压缩后自动重新判断，revision 更新后注入新版）。
- **限额、预算与故障降级**：严格单并发、60 秒滑窗限流（`rateLimitPerMinute` 默认 6，超限立即拒绝并带 `retryAfterMs`）、可选 `budgetUsd`（80% 标记提醒、100% 暂停）；**用量或单价未知时估算费用返回 `null` 绝不报 `$0`**，并在预算开启时自动暂停计费任务（`cost-unknown`）。鉴权失败立即停试（`authFailurePaused`）；模型故障、超预算或撤权时**本地搜索、编辑、来源查阅和 UI 照常可用**。
- **删除/更正/撤权后绝不迟到写回**：`dreamora_forget`、`dreamora_correct` 及对应 HTTP 操作都会通知抽取器递增 scope epoch 并拉黑被删/被替换的旧正文哈希；模型 `await` 结束后还会复核来源窗口仍可读才写库。`localOnlyWorkspaceIds` 中的工作区在入队前拦截，内容绝不发往任何模型。插件卸载时先中止在飞模型流和定时器，再关 SQLite。

## 本地构建、打包与安装

**插件运行环境**：DSH 满足 `engines.dsh` **`>=0.4.0-rc.1 <0.5.0`**（桌面版与全局 CLI `0.4.0-rc.2` 实测）；插件运行时 Node.js 为 **`^24.22.3 || >=26.13.1`**（与 DSH 0.4 一致；Core 的 `node:sqlite` FTS5 trigram 和 `Intl.Segmenter` 已在 Desktop 自带 Node `v24.22.3` 与 Node `26` 实测通过）。

**仓库开发与打包环境**：从源码构建 Core/插件用 Node.js **>= 26**（已在 Node v26.15.1 验证）。Windows 下 `pnpm install` 若遇原生 pnpm 12 符号链接 `os error 2`，用纯 JS pnpm 10；构建/打包脚本已统一通过 `scripts/build-workspace.mjs` 直接调 `node <pnpm.cjs>`，不再调内层全局 `pnpm` shim。

> **为什么不能直接复制 GitHub 仓库地址当源码装？** 构建产物 `dist/` 不入库，而插件市场默认不跑构建脚本。请安装 **GitHub Release 预构建 `.tgz`**（或本地 `pnpm run pack:plugin` 打出的包），不要用仓库 `github:` 源码地址直接安装。

```bash
# 在仓库根目录执行：构建 Core + 插件，打包并自动复制固定名产物，全程不改 pnpm-lock.yaml
pnpm run pack:plugin
# 产出：
#   artifacts/dreamora-dsh-plugin-0.1.0.tgz
#   artifacts/dreamora-dsh-plugin.tgz （337,114 字节，上架 dshmarket 必须用的固定文件名）
```

安装方式（Release 发布或本地产出后任选其一）：

```bash
# 方式 A：本地打包产物，用官方插件命令装进指定 profile
dsh plugin --profile <profile名> add <仓库绝对路径>/artifacts/dreamora-dsh-plugin.tgz

# 方式 B：v0.1.0 GitHub Release 发布后，直接装 Release URL
dsh plugin --profile <profile名> add https://github.com/ICU-bit/dreamora/releases/latest/download/dreamora-dsh-plugin.tgz
```

- 装上 `dshmarket` 收录的条目后，也可在插件市场直接搜 **Dreamora** 一键安装；未收录前，可在市场「添加插件」里粘贴上面的 Release `.tgz` 直链。Desktop 用户建议用应用内插件安装入口，确保装进当前使用的 `desktop` profile。
- 官方 `runPluginCommand` 会执行 `pnpm add`，自动把 `@dreamora/dsh-plugin` 写进 `dsh.profile.bundles` 激活，并校验 `engines.dsh`。
- 打开 DSH Web 或 **DSH Desktop** 左侧栏点「**记忆中心**」，默认进入「运行状态」仪表盘（不配 API Key、不开后台模型也能正常使用全部本地功能）。
- 卸载 `dsh plugin --profile <profile名> remove @dreamora/dsh-plugin` 会注销工具、路由和命令，但**保留磁盘上的记忆数据库不删**。

## 在「记忆中心」图形化修改全部设置

打开 DSH 侧栏「**记忆中心**」→ 顶部切换到「**插件设置**」，即可可视化配置全部 28 个选项：功能开关、思考深度（`reasoningEffort` / `reasoning_effort`）、宿主模型 provider/model、OpenAI 兼容接口地址/模型/直填 API Key（`openaiApiKey` 优先于环境变量，界面永不回显明文）/附加请求头（`openaiExtraHeaders`）、规则采集前缀与隔离名单、限流/预算/单价、自动抽取与召回细项。

- **双保存模式**：默认「**即改即生效**」——改动后防抖自动保存，右下角弹出带动画的「正在保存… → ✓ 已生效」状态胶囊；也可切到「**手动保存**」攒一批改动统一提交/放弃。切到其他标签再切回来，未保存草稿不丢。
- **热更新 vs 自动重挂**：23 个 `.volatile()` 字段无需重挂立即生效；5 个结构项（`databasePath`、`enableProjectScope`、`enableAdminHttpApi`、`autoExtract`、`autoRecall`）由官方 `configEditor` 原子写入 profile `cordis.patch.yml` 并触发 Cordis Loader 自动重挂本插件。关闭「管理 HTTP 接口」前会先弹毛玻璃确认框防止误断连。
- **易用性与备份**：顶部搜索框支持 `/` 或 `Ctrl+K` 快速聚焦（`Esc` 清空），按名称/键名/关键词过滤行；行内不再堆叠大段防御性文字，统一收进 `?` 悬停/点击气泡。保存前自动写前备份 `.yml`（`config-get` 只读返回最近 5 份按时间倒序的备份列表）。若遇到外部同时改配置的乐观锁冲突（`CONFIG_CONFLICT`），自动静默刷新 revision 重试一次。宿主还没开任何聊天会话时也能改配置、看全局概览。
- **测试连接边界**：可一键拉取宿主 Provider/模型目录（只读列表，**0 次生成调用**）或请求 OpenAI 兼容接口 `GET /models`（草稿 Key 只在内存临时使用、不落盘）；只有手动点击「**测试连接**」按钮才会发 **1 次** `maxTokens: 32` 的最小连通测试。

## alpha.2 自动化配置示例

也可以直接改 profile 的 `cordis.patch.yml`（推荐优先用「记忆中心 → 插件设置」图形化修改，落盘到同一个补丁文件）。**默认两个开关全关**——不配这一段时行为与 alpha.1 一致：零后台模型请求、零上下文注入。

```yaml
# 最简宿主模型模式（复用你已在 DSH 配好的模型路由）：
- id: dreamora
  config:
    databasePath: ""                 # "" = 系统用户数据目录下的默认库
    autoExtract: "host"              # "off"（默认）| "host" | "openai"
    hostProvider: "deepseek-official" # 与 hostModel 成对填；都留空则用会话当前模型路由
    hostModel: "deepseek-flash"
    autoRecall: true                 # 默认 false；纯本地检索，召回本身 0 模型调用
    localOnlyWorkspaceIds: []        # 填进去的工作区 ID，其消息绝不发给任何后台模型
    rateLimitPerMinute: 6
    budgetUsd: 0                     # 0 = 不设金额预算；例如设 0.5 启用预算与未知费用保护
    inputPricePerMillion: 0          # 两个单价都设 >0 才能精确按预算计价
    outputPricePerMillion: 0
```

独立 `openai` 来源（`autoExtract: "openai"`）填 `openaiBaseUrl`（如远端 `https://.../v1`，或本地推理 `http://127.0.0.1:11434/v1`）和 `openaiModel`，并在系统环境变量 `openaiApiKeyEnv`（默认 `OPENAI_API_KEY`）里放好 Key。全部配置字段和取值范围见[中文配置表](docs/zh-CN/dsh-adapter.md#6-配置项schemastery-config) / [English config table](docs/en/dsh-adapter.md#6-configuration-config-schema)。

## 隐私边界（开启后台抽取前请读完）

- **本地文件未加密**：SQLite 和绑定 JSON 都没加密，scope 隔离是**应用层逻辑隔离**而不是操作系统权限——文件目录 ACL 仍需自己守好。导出文件、Markdown 副本和 `.sqlite` 快照里同样含记忆正文，要当敏感数据保管。
- **墓碑 vs. 旧备份**：删除会抹掉活库里的正文、标签与来源链接并保留墓碑，旧导入和重放不会让它复活。但**删除前导出的旧副本**不受影响；把旧快照恢复成新库时，已删除内容按快照原样回来（恢复前会要求确认回滚风险）。
- **密钥不进库**：规则采集、模型工具、HTTP 接口、后台抽取候选全都过同一套密钥特征过滤，命中直接拒写且日志不回显密钥内容。
- **模型外发由你显式授权**：开启 `autoExtract: "host"` 或 `"openai"` 后，筛选出来用于抽取的消息片段会发给该配置的模型供应商（`localOnlyWorkspaceIds` 工作区除外）。仅开启 `autoRecall` 召回本身**绝不调用模型**。

## 实测验证矩阵（Windows，Node v26.15.1）

下表所有命令都在**隔离临时目录**里跑，结束时断言真实 `~/.dsh/profiles`、`~/.dsh/dsh-runtimes`、`~/.agents` 元数据无变化（`smoke:dsh` 和浏览器 E2E 更是断言整个 `~/.dsh`/`~/.agents` 元数据零差异）：

| 验证层 | 命令 | DSH `0.4.0-rc.2` 实测结果 |
| --- | --- | --- |
| 类型检查与构建 | `pnpm run typecheck` / `pnpm run build` | 5 步 `tsc`（含严格模式、`checkJs`、客户端）全过；打包后宿主 `dist/index.js` 约 219 KB、客户端 `dist/client.js` 约 285 KB |
| 单元与宿主集成测试 | `pnpm test` | Core **34 过 / 1 POSIX 跳过 / 0 失败**；适配器 **100/100 全过**（16 个测试文件，直接测打包后的 `dist/index.js` 与 `dist/client.js`，全部离线 0 外网调用） |
| Desktop 内置 Node v24.22.3 复跑 | Desktop 内置 `node.exe --test` 跑 Core+适配器 | 共 135 项：**134 通过、0 失败、1 POSIX 跳过**（适配器 100/100 已在 Node v24.22.3 实测全过） |
| 固定名 Release 包打包 | `pnpm run pack:plugin` | 产出 `artifacts/dreamora-dsh-plugin.tgz`（337,114 B），包含双语 README/LICENSE/`cordis.patch.yml`，不含截图，`pnpm-lock.yaml` diff 为 0 |
| 真实 DSH 组合根冒烟 | `pnpm run smoke:dsh` | **5/5 场景**（`ws` 43 项、`bare` 12、`ws-reboot` 10、`install` 9、`web` 20）全过；官方 `runPluginCommand` 离线装卸；外网尝试 0 |
| 完整浏览器真人鼠标 E2E | `pnpm run smoke:web-browser` | 完整 `dsh-web-app` + 无头 Edge **19/19 项**全过（跳过模型引导、增改查/搜索/来源/导入导出/版本冲突/二次删除、WS 101），`realHomeDiffs=0` |
| alpha.2 离线真实循环冒烟 | `pnpm run smoke:alpha2` | 真实 `dsh-agent-loop` + 内存假模型：召回进入模型实际 `options.messages`、后台抽取带来源 locator 落库、外网 TCP 连接 0 |
| alpha.2 真实付费模型冒烟（需显式开启） | `DEEPSEEK_API_KEY=... node scripts/smoke-dsh-alpha2-real-model.mjs --confirm-paid` | `deepseek-flash`：`host` 源跨会话召回答对「17 天」且 **`dreamora_search` 调用 0 次**；`openai` 源直连 `https://api.deepseek.com/v1/chat/completions` 抽出咖啡偏好且 token 用量齐全；真实 profile 0 差异 |
| 真实 Desktop profile CDP 端到端验收 | 官方 `runPluginCommand` 装进真实 DSH Desktop `0.4.0-rc.2` 的 `desktop` profile 后用 CDP 驱动界面 | 与 28 个原有激活 bundle 共存（`cordis.patch.yml` 原有 31 个 `- id:` 条目全部保留）；默认激活「运行状态」、毛玻璃 `blur(22px) saturate(1.65)` 生效；精细化开关 CSS 过渡在同一 DOM 节点上插值；设置搜索 `限流` 正确过滤；`budgetUsd` 即改即生效落盘并还原后全部配置 **0 漂移**；全程 0 付费模型调用 |

*本机包管理器坑点说明*：仓库声明 `packageManager: pnpm@12.30.1`，但 pnpm 12 原生二进制在我们这台 Windows 机器上 `install` 建目录符号链接报 `os error 2`，所以本机验证统一用纯 JS `pnpm@10.34.10`（加 `--config.manage-package-manager-versions=false --config.package-manager-strict=false`）。详见[适配层文档](docs/zh-CN/dsh-adapter.md#本机包管理器说明)。

## 仓库结构

```
packages/
  core/          独立 SQLite 记忆核心（schema v4、FTS5、版本、墓碑、快照、数据交换）
  dsh-plugin/    DSH 原生插件：工具、scope、来源撤权、HTTP 接口、React 记忆中心、
                 模型来源、预算治理器、自动抽取、自动召回
scripts/         可复现的隔离冒烟与端到端脚本（离线 + 显式开启的付费模型验收）
docs/
  zh-CN/         简体中文设计稿、适配层契约、UI 扩展调研
  en/            对应的英文设计与适配契约文档
  assets/        文档使用的实测截图
```

## 文档导航

| 文档 | 内容 |
| --- | --- |
| [中文适配层契约](docs/zh-CN/dsh-adapter.md) · [English adapter doc](docs/en/dsh-adapter.md) | 精确 scope、5 工具、6 斜杠命令、14 路由、全部配置项、已验证/未验证矩阵 |
| [完整中文设计稿](docs/zh-CN/development.md) · [English design](docs/en/development.md) | 架构边界、记忆生命周期、模型与隐私设计、版本门槛及 alpha.1/alpha.2 进度快照 |
| [UI 扩展机制调研（中文）](docs/zh-CN/ui-extension-research.md) · [English](docs/en/ui-extension-research.md) | DSH Web 槽位、ModuleLoader、client bundle 机制与实测落地记录 |
| [Roadmap 路线图](ROADMAP.md) · [Changelog](CHANGELOG.md) | 各阶段验收门槛与详细的未发布实现记录 |
| [开发交接 HANDOFF](HANDOFF.md) | 工程交接日志、本机环境坑点、提交链与复现命令（中文） |
| [贡献指南](CONTRIBUTING.md) · [行为准则](CODE_OF_CONDUCT.md) · [安全策略](SECURITY.md) | 参与审查、社区规范与漏洞报告边界 |

## 参与与问题反馈

欢迎提交 Issue 和聚焦的 PR。开始前请阅读[贡献指南](CONTRIBUTING.md)，使用[议题表单](https://github.com/ICU-bit/dreamora/issues/new/choose)提交问题或建议。

**切勿在公开 Issue 或 PR 里贴真实记忆、私人聊天全文、API Key、令牌或可识别身份的截图。** 安全问题按[安全策略](SECURITY.md)处理。本项目采用 [Apache License 2.0](LICENSE) 开源协议。
