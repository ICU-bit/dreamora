# 下次开发会话交接

**交接状态：首轮已收工；当前只完成未发布的独立记忆核心，不是 alpha.1，也没有 DSH 插件。**

## 先读这些

1. 本文：当前状态、复验方式和续接任务。
2. [`packages/core/src/index.ts`](packages/core/src/index.ts)：当前真实实现与公开 TypeScript API。
3. [`docs/zh-CN/development.md`](docs/zh-CN/development.md) 第 1 节和“当前开发核心的本地验证”：批准的设计边界、已实现内容、明确限制。
4. [`ROADMAP.md`](ROADMAP.md) 与 [`CHANGELOG.md`](CHANGELOG.md)：版本门槛及已记录的实测状态。

不要把完整设计稿中的拟定行为当作已交付功能。开始工作前，先检查 `git status -sb`、`git log -1 --oneline` 和本文件的远端/提交信息；工作区中可能包含尚未提交的首轮开发。

## 本轮已实现

- TypeScript 私有包 `@dreamora/core`，Node.js 26+，使用 `node:sqlite`，运行时无 npm 依赖或外部常驻服务。
- `MemoryStore.open(absoluteFilename)` 要求调用者显式选择本地 `.sqlite` 文件；不能把记忆数据库创建在仓库路径中。
- 每项操作都要传入明确的 `{ kind: "project" | "workspace", id: "稳定标识" }` 或唯一显式全局 `{ kind: "global", id: "user:$local" }`。没有隐式全局回退或父级可见性。
- `create/get/list/search/update/remove/close` 本地 API；搜索是大小写敏感的字面子串，不是中文分词、FTS 或语义检索。
- 更新、删除和事件记录使用 SQLite 事务；用 revision 拒绝过时写入。删除会清空正文和标签并保留墓碑/事件身份；同一记忆 ID 不可复用，旧创建事件重放不会恢复被删除内容。
- 更详细的接口参数、错误和安全限制以源码及双语开发文档为准；这仍是未经稳定承诺的内部开发 API。

## 最后已知验收

环境：Windows、Node.js `v26.15.1`、pnpm `12.30.1`。本轮实测：

```text
pnpm install --frozen-lockfile --offline    PASS
pnpm run typecheck                          PASS
pnpm run build                              PASS
pnpm test                                   PASS (8 passed, 0 failed, 1 skipped)
```

仅 POSIX 权限用例因运行于 Windows 而显式跳过。套件用临时目录中的合成 SQLite 文件验证 Node 子进程跨进程重开、A/B 项目隔离、更正及旧事件防复活、两个连接的 revision 冲突、触发器引发真实事件写失败后的事务回滚、字面搜索转义及不兼容数据库拒绝。本轮主智能体最后复跑时 9 项中 8 通过、1 跳过；运行前后相同前缀的系统临时目录计数一致，未新增残留。

重跑：

```powershell
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build
pnpm test
```

测试禁止把用户数据当 fixture；只用无敏感信息的合成内容。不要在项目、插件目录、profile 或 DSH checkout 中创建记忆数据库。

## 明确未实现 / 不可宣称

没有 DSH 插件、Cordis 注册或权限适配、主智能体记忆工具、会话采集/注入、用户界面、SQLite FTS5、来源解析、证据演化、自动抽取、模型调用、导入导出、备份/恢复或稳定安装包。真实对话验收尚未开始。本地 SQLite 不加密；scope 是应用逻辑边界，不是能抵挡任意本机进程读取的安全边界。Windows 以外的平台、跨平台 ACL 和产品级容量/性能尚未验证。

## 推荐下一步

按 [`ROADMAP.md`](ROADMAP.md) 继续 alpha.1：

1. 先确认稳定 scope ID 如何由宿主适配器提供，但暂不加载或安装插件；保留 core 不依赖会话对象。
2. 评审并补强数据库文件格式/迁移契约、并发写入与恢复行为，增加实际迁移和异常测试。
3. 设计来源引用与手动纠正所需的最小数据模型，保证删除/墓碑语义继续成立。
4. 再实现局部中文分词/FTS5；为大型项目加有依据的性能测量，不伪称为语义检索。
5. 之后独立交付导入导出/备份恢复，再开始 DSH 插件与主智能体工具；未经授权不发起模型调用或改动 DSH profile。

每项工作都要同时补合成测试、双语状态说明与真实可复现验证，并避免把后续 alpha.1 的未完成范围描述成已完成。

## GitHub 推送交接

目标仓库远端为 `origin`（`https://github.com/ICU-bit/dreamora.git`），分支 `main`。本轮初始本地与远端基线均为 `6ca0c3e08c9145f0928b2b4e71a5523bcc37cbd7`。GitHub 当前认证账号 `ICU-bit`，与旧 commit 作者一致；旧提交使用该账号 noreply 邮箱 `100021795+ICU-bit@users.noreply.github.com`。本地最初 `git commit` 因无本地提交者配置失败（无提交被创建）；推送尚未确认完成。

下一步仅为本次 Git 命令提供用户名 `ICU-bit` 与上面已验证的 noreply 邮箱，不得改全局 Git 配置。先审查 `git diff --cached`、确保 `.gitignore` 原文保留且没有任何 SQLite/本机个人数据进入提交，再创建一个描述首轮核心及交接记录的提交。推送前再次核对远端 main：若不是提交父节点，停止并报告，不做 force push。推送后用 `git rev-parse HEAD`、`git ls-remote origin refs/heads/main`、`git status -sb` 确认已同步且工作区干净。

---

本文件面向接手者，是状态交接而非对后续平台兼容、公开 API 稳定性或完整首版验收的承诺。
