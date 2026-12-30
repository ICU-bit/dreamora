# Dreamora 如我所梦（`@dreamora/dsh-plugin`）

[English](README.md) · [完整中文适配层文档](https://github.com/ICU-bit/dreamora/blob/main/docs/zh-CN/dsh-adapter.md) · [仓库主页](https://github.com/ICU-bit/dreamora)

面向 **DeepSeek Harness（DSH）** 的本地优先长期记忆插件。包内已通过打包工具把 `@dreamora/core`（schema v4，基于 `node:sqlite`）内联进来——**不需要另起守护进程、不跑独立 MCP 服务、运行时 `dependencies` 为空**。

![Dreamora 记忆中心运行状态面板](assets/memory-center.png)

## 核心能力

- **三种精确 scope**：`workspace`（按宿主工作区注册表解析当前会话归属）、`project`（仓库目录绑定随机 UUID 存于工作区内，绝不用路径哈希当 ID）、显式指定的 `global`。5 个 `dreamora_*` 模型工具对子智能体不可见。
- **5 个模型工具**：`dreamora_search`、`dreamora_save`、`dreamora_correct`、`dreamora_forget`、`dreamora_source`（回读原文前重新鉴权，绝不直接扫磁盘会话 JSONL）。
- **来源回读与撤权、更正优先**：手动更正/删除后，迟到的后台模型抽取结果不会覆盖（scope epoch + 旧正文哈希墓碑）；撤权后 fail-closed 不泄露正文；保存与规则采集带密码/Key 等敏感串内联过滤。
- **内置「记忆中心」面板**：三标签玻璃拟态界面（`运行状态` 仪表盘与可选精细化监控、`记忆管理` 增改查/来源核对、`插件设置` 覆盖全部 28 个配置项，支持即改即生效与手动保存）。
- **规则前缀采集 + 默认全关的可选自动化**：真人消息以 `记住：` 或 `记一下：` 开头（可配置）零模型调用落库。后台自然语言自动抽取（`autoExtract`，默认 `'off'`）与本地自动召回注入（`autoRecall`，默认 `false`）**默认全部关闭**；`localOnlyWorkspaceIds` 中的工作区内容绝不发往任何模型。
- **6 个真人专用斜杠命令**：`/dreamora-export-json`、`/dreamora-export-markdown`、`/dreamora-import-preview`、`/dreamora-import-confirm`、`/dreamora-backup`、`/dreamora-restore-copy`，覆盖 JSON/Markdown 导出、预览两步导入、校验备份与恢复为新副本（绝不覆盖在用数据库）。

## 环境要求

- **DSH**：`>=0.4.0-rc.1 <0.5.0`（`engines.dsh`，已在 Desktop 与 CLI `0.4.0-rc.2` 实测）。
- **插件运行时 Node.js**：`^24.22.3 || >=26.13.1`（与 DSH 0.4 要求一致）。Core 用到的 `node:sqlite` FTS5 `trigram` 与中文 `Intl.Segmenter` 分词已在 DSH Desktop 自带 Node `v24.22.3` 和 Node `26` 上验证。

## 安装

### 通过 DSH 插件市场安装（上架后）

在 **dshmarket** 搜索 **Dreamora** 点击安装；也可以直接在市场「添加插件」里粘贴预构建 Release tar 包 URL（无需本地构建源码）：

```text
https://github.com/ICU-bit/dreamora/releases/latest/download/dreamora-dsh-plugin.tgz
```

### 通过 DSH CLI 安装

适用于 DSH CLI / Web profile（针对 Desktop 的 `desktop` profile 操作时建议直接用 Desktop 内置的插件添加功能，或确认 CLI 指向同一 profile）：

```bash
# 使用 GitHub Release 直链（v0.1.0 Release 发布后可用）
dsh plugin --profile <profile名> add https://github.com/ICU-bit/dreamora/releases/latest/download/dreamora-dsh-plugin.tgz

# 或安装本地下载好的 .tgz
dsh plugin --profile <profile名> add /绝对路径/dreamora-dsh-plugin.tgz
```

官方安装器会对预构建 `.tgz` 执行 `pnpm add`，把 `@dreamora/dsh-plugin` 写进 `dsh.profile.bundles` 激活；若宿主提示重启，重启后即可生效。

卸载：

```bash
dsh plugin --profile <profile名> remove @dreamora/dsh-plugin
```

卸载只注销工具、HTTP 路由与命令，**不会删除磁盘上的记忆数据库**。

## 数据位置与默认隐私边界

自定义 `databasePath` 必须是绝对 `.sqlite` 路径（正斜杠或系统原生斜杠均可），且**必须位于 DSH 进程工作目录与插件安装目录之外**、父目录不含符号链接/重解析点；否则 Core 会拒绝并返回 `DATABASE_LOCATION`。插件打开前会先做一次路径规范化。

`databasePath` 留空（默认）时，数据库位于系统用户数据目录（不在仓库里，也不在 `.dsh` 里）：

- Windows：`%LOCALAPPDATA%\Dreamora\memory.sqlite`
- macOS：`~/Library/Application Support/Dreamora/memory.sqlite`
- Linux：`$XDG_DATA_HOME/Dreamora/memory.sqlite`（默认 `~/.local/share/Dreamora/memory.sqlite`）

默认配置（`autoExtract: 'off'`、`autoRecall: false`）下插件**零后台模型请求**。若手动开启 `autoExtract: 'host'` 或 `'openai'`，部分对话正文会发往对应模型服务商；开启前请在「插件设置」确认限流、预算上限和 `localOnlyWorkspaceIds` 隔离名单。

## License

Apache-2.0
