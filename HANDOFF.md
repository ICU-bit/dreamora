# Dreamora · 开发交接｜2026-12-25 补充（会话/工作区/项目隔离验证）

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
