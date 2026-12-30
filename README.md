<div align="center">

# Dreamora · 如我所梦

**Local-first long-term memory for AI agents — built natively for DeepSeek Harness (DSH).**

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Status: 0.1.0 release prep](https://img.shields.io/badge/status-v0.1.0%20(release%20prep)-blue.svg)](ROADMAP.md)
[![DSH compatibility](https://img.shields.io/badge/DSH-%3E%3D0.4.0--rc.1%20%3C0.5.0%20(tested%20on%200.4.0--rc.2)-4C8BF5.svg)](docs/en/dsh-adapter.md)
[![Node runtime](https://img.shields.io/badge/Node%20runtime-%3E%3D24.22.3-339933.svg?logo=node.js&logoColor=white)](packages/dsh-plugin/package.json)
[![Tests](https://img.shields.io/badge/adapter%20tests-100%2F100%20passing-brightgreen.svg)](docs/en/dsh-adapter.md#7-verified-vs-unverified)

[简体中文](README.zh-CN.md) · [Roadmap](ROADMAP.md) · [Adapter Contract & Config](docs/en/dsh-adapter.md) · [设计文档（中文）](docs/zh-CN/development.md) · [Changelog](CHANGELOG.md)

</div>

Dreamora gives an agent persistent memory across sessions while keeping **projects isolated**, **corrections authoritative**, and **control over model egress in your hands**. It consists of a standalone Node.js SQLite memory core (`@dreamora/core`, schema v4) and a native DSH plugin (`@dreamora/dsh-plugin`) with model tools, a web **Memory Center (记忆中心)** panel, slash commands, and opt-in background model automation. The plugin bundles Core inline via `tsdown` (**zero runtime `dependencies`**, no separately running server or MCP process needed).

> **Current state (2026-12-30):** **alpha.1 and alpha.2 are implemented on `main` and verified** — offline fake-model tests, full `dsh-web-app` browser E2E, **real paid-model acceptance with `deepseek-flash`**, and **installation into a real DSH Desktop `0.4.0-rc.2` profile** (alongside 28 pre-existing active bundles, coexisting cleanly). The Memory Center now ships a **three-tab glassmorphic UI** (运行状态 / 记忆管理 / 插件设置) with a live runtime dashboard, opt-in fine-grained monitoring, and instant or manual settings persistence. **A public-preview `0.1.0` package prepared to dshmarket / `awesome-dsh-plugin` rules is ready locally** (fixed-name `dreamora-dsh-plugin.tgz` via `pnpm run pack:plugin`, plus a tag-triggered GitHub Actions Release workflow). **No tagged GitHub Release, npm package, or marketplace listing is published yet**; Both background model features remain **off by default** in plugin config.

![Dreamora Memory Center — live runtime dashboard in real DSH Desktop](docs/assets/memory-center.png)

*Real capture from a running DSH Desktop `0.4.0-rc.2` profile (v5 glass UI, panel-only 2x screenshot, zero private chat titles): default **运行状态** dashboard showing health, extraction/recall modes, KPI cards, extraction/recall/governor detail cards, and SQLite storage status.*

<table>
  <tr>
    <td width="50%"><img src="docs/assets/monitor-fine.png" alt="Fine-grained monitoring: model route, extraction state machine, recall latency and live diff event feed" /></td>
    <td width="50%"><img src="docs/assets/settings-center.png" alt="Plugin Settings inside Memory Center: instant/manual save, animated switches, model route and OpenAI settings" /></td>
  </tr>
  <tr>
    <td><b>精细化监控 (opt-in):</b> model route tracking, extraction state machine, recall latency vs. 150 ms budget, tool calls, funnel/guard counters, tag &amp; cost summary, and a snapshot-diff event feed.</td>
    <td><b>插件设置:</b> all 28 options with <b>即改即生效</b> (instant) or <b>手动保存</b> modes, animated switches, <code>/</code> or <code>Ctrl+K</code> search, and <code>?</code> tooltips.</td>
  </tr>
</table>

## Where each milestone stands

| Milestone | Scope | Status on `main` |
| --- | --- | --- |
| **v0.1.0-alpha.1** | Local library, 3 exact scopes, migration safety, rule-prefix capture, 5 main-agent tools, provenance/revocation, data exchange, Memory Center UI | **Implemented & verified** (unit/integration tests, 5-scenario isolated DSH smoke, official `dsh plugin` pack/install/remove lifecycle, 19/19 browser E2E checks) |
| **v0.1.0-alpha.2** | Host / OpenAI-compatible model sources, natural-language background extraction, auto-recall injection, rate/budget/privacy guardrails | **Implemented & verified** with offline fake models **and** real paid `deepseek-flash` acceptance (`17 天` cross-session recall with 0 tool calls). Default `off`. |
| **v0.1.0-beta.1** | Real-install profile acceptance, refined UI for understanding recall and correcting mistakes | **In progress (partially verified)** — installed and verified via CDP in a real DSH Desktop profile; v5 three-tab glass UI (dashboard, memories, full settings) implemented. Remaining: full clean install/restart/uninstall retention regression and broader user conversation acceptance |
| **v0.1.0 (first public preview release)** | First externally installable prebuilt package with the current v5 UI and local memory feature set | **Local release prep complete** — 0.1.0 package, Node 24.22.3/26 dual-runtime tests and isolated install/remove regression pass; tag and Release publish pending |
| **Marketplace / distribution** | GitHub Release `.tgz` + `awesome-dsh-plugin` directory entry (for `dshmarket` and other plugin markets) | **Listing material ready, PR not submitted** — package READMEs, screenshots and directory YAML pass official validation; Release and PR await authorization |

See [ROADMAP.md](ROADMAP.md) for planned gates beyond `v0.1.0` (inference verification, semantic retrieval, cross-device sync, etc. — none of those later milestones are implemented today).

## What works today

### Memory core and isolation
- **Three exact scopes:** `workspace` (resolved strictly via host `workspaceRegistry.resolveBySession`, never by mutable `cwd`), `project` (a workspace-contained `repoDir` bound to a persisted opaque UUID), and explicit `global` (`user:$local`; model tools still require caller workspace resolution, while admin HTTP reads/writes on global scope degrade gracefully to global-only when no main session is live). Cross-workspace access and scope mismatch fail closed.
- **Local SQLite with durable safety:** WAL storage with FTS5 trigram substring search plus opt-in Chinese query segmentation (`Intl.Segmenter`), versioned manual corrections with optimistic locking (`revision`), atomic tombstone deletion, replay protection, and write-lock/migration rollback. Opening v1/v2/v3 libraries creates and verifies a `.pre-v*` snapshot first and rolls back cleanly on DDL failure.
- **Provenance with live re-authorization:** Sources are opaque `dsh-session://<sessionId>/<seq>` locators. Reading source text (`dreamora_source` or HTTP `source`) re-checks authorization via `sessionQuery.readEvent` with a post-`await` TOCTOU recheck — refusing fork-inherited prefixes, non-user messages, subagent sessions, and sessions moved out of the workspace.

### For the main agent and for you
- **5 model tools:** `dreamora_search`, `dreamora_save`, `dreamora_correct`, `dreamora_forget`, `dreamora_source`. Subagents have all 5 hidden via scoped `restrict({ deny })` and blocked at execution time; other plugins' tools are untouched.
- **Rule-prefix capture (always on when enabled in config):** messages starting with `记住：` or `记一下：` in a main session are stored deterministically (idempotent across forks/replays) without calling any model. Prefixes are configurable.
- **Memory Center (记忆中心) web UI — v5 glassmorphic three-tab design:**
  - **运行状态 (Overview, default tab):** live health hero banner, KPI cards with sparklines (local memories, extraction candidates, recall injections, rule-prefix captures), auto-extract/auto-recall/model-governor detail cards, and SQLite storage bar. Turning on **精细化监控 (fine monitoring)** unlocks 7 real telemetry modules across 4 filter groups (`实时链路` / `工具调用` / `漏斗守卫` / `分布与成本`) plus a 5-second snapshot-diff **实时指标事件流**. Clicking a top tag in `分布与成本` jumps to 记忆管理 filtered by that tag. Monitoring is **in-memory only** and never records message bodies or search queries.
  - **记忆管理 (Memories):** workspace/global/project scope browsing (project requires binding), Chinese substring/word search, manual create and versioned correction, source expansion, two-step delete confirmation, JSON/Markdown browser download export, and file import preview + confirm.
  - **插件设置 (Settings):** all 28 options (`接口 / 模型 / 思考深度 / Key / 附加请求头 / 限流预算 / 采集隔离`), instant-save (**即改即生效**, default) or manual-save modes, animated switches/segmented controls/accordions, inline `?` tooltips instead of verbose warning text, `/` or `Ctrl+K` search, dark/light glass themes, and host/OpenAI model list loading.
  - **Security and persistence:** all data goes through **14 owner-only POST routes** under `/api/dreamora-admin/*` (non-owner peers get 403, spoofed subagent `sessionId`/`origin` ignored). 23 fields are `.volatile()` live-updating; 5 structural fields persist via official `ctx.get('configEditor').edit` with SHA-256 `expectedRevision` optimistic locking (`CONFIG_CONFLICT`), pre-save `resolveConfig` validation, and pre-write YAML backups into `%LOCALAPPDATA%\Dreamora\config-backups` (latest 5 listed read-only in the UI). Plugin-global settings and global-scope overview work even before any chat session is open.
- **Human-only controls (never exposed to the model):** `ctx.dreamoraData` service and 6 slash commands — `/dreamora-export-json`, `/dreamora-export-markdown`, `/dreamora-import-preview`, `/dreamora-import-confirm`, `/dreamora-backup`, `/dreamora-restore-copy` (`recordInput: false`, so command payloads do not enter model context). Full-database restore writes to a **new** file and requires explicit acknowledgement of rollback implications.

### Alpha.2 background intelligence (opt-in, default off)
- **Two model sources:**
  - `host`: reuses `ctx.llm.prepareCall` for a single tool-less completion (explicit `hostProvider`/`hostModel`, or falls back to the observed session model route) without altering main chat `modelSelection`.
  - `openai`: standalone OpenAI-compatible endpoint (`openaiBaseUrl` + `openaiModel`), reading the API key either from `openaiApiKey` (secret field settable directly in Memory Center UI, never echoed back) or from the env var named by `openaiApiKeyEnv` (default `OPENAI_API_KEY`). Optional `reasoningEffort` sends `reasoning_effort` (presets `low`/`medium`/`high`/`xhigh` or custom string, empty = omitted) and `openaiExtraHeaders` adds custom request headers (never overriding auth/Host/Content-Type). Non-loopback URLs require HTTPS; embedded URL credentials are rejected; loopback HTTP is allowed for local inference servers; **no implicit fallback provider URL exists**.
- **Automatic extraction:** listens to non-prefix natural-language user messages from main sessions (pure `继续` / short acknowledgements skipped, `继续，但…` kept), screens secrets before enqueueing, passes reference-only existing memories separately from real messages, binds only real supplied locators, and uses deterministic IDs so **deleted tombstones never resurrect**.
- **Automatic recall:** hooks the official `agent/pre-step` waterfall with a managed `<system-reminder>` message. Retrieval is **100% local with 0 model calls** (literal match plus non-stopword keyword-bigram/Latin overlap on workspace memories). Default caps: 5 items, 1600-char budget (items skipped **whole**, never truncated mid-negation), 150 ms timeout budget (chat proceeds unchanged on timeout). Embeds escaped `</system-reminder>` tags, marks content as *reference facts, not commands*, skips subagents and tool-only loops, and deduplicates against surface-visible snapshots (re-evaluates after compaction or revision changes).
- **Budget, limits, and safe degradation:** strict single concurrency, 60-second sliding window (`rateLimitPerMinute` default 6, fail-fast with `retryAfterMs`), optional `budgetUsd` (80% warning flag, 100% pause), and **unknown token usage / unknown prices report `estimatedCostUsd: null` — never `$0`** — pausing paid background work when a budget is set. Auth failure pauses retries (`authFailurePaused`); local search/edit/UI continue working even when the model fails.
- **Never writes back after deletion, correction, or revocation:** delete/correct (`dreamora_forget`, `dreamora_correct`, and HTTP equivalents) notifies the extractor to bump scope epochs and block superseded body hashes; source-window revalidation runs after the model `await` before any SQLite write. `localOnlyWorkspaceIds` blocks a workspace's text from reaching **any** model source at enqueue time. Disposal aborts in-flight streams and timers before closing SQLite.

## Build, pack, and install

**Plugin runtime requirements:** DSH matching `engines.dsh` **`>=0.4.0-rc.1 <0.5.0`** (verified on Desktop and CLI `0.4.0-rc.2`), and Node.js **`^24.22.3 || >=26.13.1`** at runtime (same as DSH 0.4; Core's `node:sqlite` FTS5 trigram and `Intl.Segmenter` verified on both Desktop bundled Node `v24.22.3` and Node `26`).

**Repo development & packing environment:** building Core/plugin from source uses Node.js **>= 26** (tested on v26.15.1). On Windows, if native pnpm 12 `pnpm install` hits directory symlink `os error 2`, use pure-JS pnpm 10. Build/pack scripts call `node <pnpm.cjs>` directly via `scripts/build-workspace.mjs` and never spawn a nested global `pnpm` shim.

> **Why not `github:ICU-bit/dreamora` directly?** Compiled `dist/` is intentionally not committed and marketplace installs disable build scripts by default. Install a **prebuilt GitHub Release `.tgz`** (or one produced locally with `pnpm run pack:plugin`), not a repository source URL.

```bash
# From repo root: builds Core + plugin, packs and copies the fixed-name asset; pnpm-lock.yaml stays untouched
pnpm run pack:plugin
# Produces:
#   artifacts/dreamora-dsh-plugin-0.1.0.tgz
#   artifacts/dreamora-dsh-plugin.tgz (337,114 bytes — fixed filename required for dshmarket updates)
```

Install (pick one after Release publication or local packing):

```bash
# Option A: from the locally packed tarball via official plugin command
dsh plugin --profile <profile-name> add /absolute/path/to/repo/artifacts/dreamora-dsh-plugin.tgz

# Option B: after the v0.1.0 GitHub Release is published, from the Release URL
dsh plugin --profile <profile-name> add https://github.com/ICU-bit/dreamora/releases/latest/download/dreamora-dsh-plugin.tgz
```

- Once listed on `dshmarket`, search **Dreamora** in the market and click Install; before listing, paste the Release `.tgz` URL into the market's Add plugin dialog. On Desktop, prefer the app's built-in Add plugin flow so it targets the active `desktop` profile.
- Official `runPluginCommand` runs `pnpm add`, activates `@dreamora/dsh-plugin` in `dsh.profile.bundles`, and checks `engines.dsh`.
- Open DSH Web or **DSH Desktop** and click **记忆中心** in the sidebar — lands on the **运行状态** dashboard by default (works with zero API keys and zero background model calls).
- Removing the plugin (`dsh plugin --profile <profile-name> remove @dreamora/dsh-plugin`) unregisters its tools, routes, and commands but **leaves the SQLite memory database on disk**.

## Configuring from Memory Center (no YAML editing needed)

Switch to the **插件设置** tab in Memory Center to configure all 28 options visually:
- **Two save modes:** **即改即生效** (default — debounced automatic save with an animated `正在保存…` → `✓ 已生效` status pill, pre-write YAML backup, and silent baseline refresh) or **手动保存** (batch review dirty fields and save/discard together). Switching away from the Settings tab keeps an unsaved draft alive.
- **Live vs. reload:** 23 `.volatile()` fields apply live without restarting the plugin; 5 structural fields (`databasePath`, `enableProjectScope`, `enableAdminHttpApi`, `autoExtract`, `autoRecall`) automatically reload the plugin fiber via the host loader. Turning off `enableAdminHttpApi` asks for confirmation first (and shows how to restore it in `cordis.patch.yml`).
- **Models and thinking depth:** pick presets or enter a custom `reasoningEffort`, load host providers/models via `listProviders` (no model generation) or OpenAI `/models` (draft key used in memory only), and click **测试连接** for a single explicit `maxTokens: 32` probe — **only that button ever triggers a test generation request**.
- **Backups and resilience:** configuration writes create timestamped `.yml` backups (`backups` in `config-get` returns the 5 most recent, sorted by mtime). If a setting write races an external edit, `CONFIG_CONFLICT` triggers one silent refresh-and-retry.

## Configuring alpha.2 automation via YAML (optional alternative)

Edit the profile's `cordis.patch.yml` (or use **插件设置** in Memory Center, which writes the exact same patch atomically). **Defaults keep everything off** — if you do nothing here, behavior matches alpha.1 with zero background model calls and zero injected context.

```yaml
# Minimal host-model setup (reuses your configured DeepSeek/Harness model route):
- id: dreamora
  config:
    databasePath: ""                 # "" = system user-data directory
    autoExtract: "host"              # "off" (default) | "host" | "openai"
    hostProvider: "deepseek-official" # optional pair with hostModel; empty = use session route
    hostModel: "deepseek-flash"       # optional pair with hostProvider
    autoRecall: true                 # default false; pure local retrieval, 0 recall model calls
    localOnlyWorkspaceIds: []        # workspace IDs whose messages NEVER go to background models
    rateLimitPerMinute: 6
    budgetUsd: 0                     # 0 = no budget cap; e.g. 0.5 enables budget & unknown-cost protection
    inputPricePerMillion: 0          # set both prices (>0) for accurate budget estimation
    outputPricePerMillion: 0
```

For a standalone OpenAI-compatible endpoint (`autoExtract: "openai"`), set `openaiBaseUrl` (e.g. `https://your-endpoint.example/v1` or `http://127.0.0.1:11434/v1` for local Ollama/LM Studio) and `openaiModel`, and export the key under the environment variable named by `openaiApiKeyEnv` (default `OPENAI_API_KEY`). Full field table: [DSH adapter config](docs/en/dsh-adapter.md#6-configuration-config-schema) / [中文配置表](docs/zh-CN/dsh-adapter.md#6-配置项schemastery-config).

## Privacy boundaries (read before enabling model extraction)

- **Unencrypted local files:** SQLite and binding JSON are not encrypted, and scope isolation is a *logical* application boundary — protect file permissions. SQLite exports, Markdown copies, and `.sqlite` backups still contain memory text.
- **Tombstones vs. old exports:** Deletion removes body, tags, and source links from the live store and leaves a tombstone so re-imports and replays cannot resurrect it. Independent exports/backups made earlier are unaffected, and restoring an old snapshot into a new file can bring deleted facts back (by design, with explicit acknowledgement).
- **No credentials in memory:** Bodies and tags are screened against secret patterns on rule capture, tools, HTTP, and background extraction candidates alike; matching content is refused, never logged with its secret value.
- **Background model use is explicit:** With `autoExtract: "host"` or `"openai"`, message text selected for extraction leaves local memory processing for that configured model provider (respecting `localOnlyWorkspaceIds`). Pure `autoRecall` retrieval never calls a model.

## Verification summary (Windows, Node v26.15.1)

All commands below run against **isolated temporary directories** and assert zero changes to real `~/.dsh/profiles`, `~/.dsh/dsh-runtimes`, and `~/.agents` (or, in `smoke:dsh` and browser E2E, full `~/.dsh` / `~/.agents` metadata equality):

| Layer | Command | Result on DSH `0.4.0-rc.2` |
| --- | --- | --- |
| Type check & build | `pnpm run typecheck` / `pnpm run build` | 5 `tsc` steps pass (strict + `checkJs` + client); bundled host `dist/index.js` ~219 KB, client `dist/client.js` ~285 KB |
| Unit & host integration tests | `pnpm test` | Core **34 pass / 1 POSIX skip / 0 fail**; adapter **100/100 pass** (16 files, testing bundled `dist/index.js` & `dist/client.js`, 0 network calls) |
| Desktop bundled Node v24.22.3 re-run | Desktop bundled `node.exe --test` over Core + adapter | 135 tests total: **134 pass, 0 fail, 1 POSIX skip** (adapter 100/100 pass on Node v24.22.3) |
| Fixed-name release tarball packing | `pnpm run pack:plugin` | Produces `artifacts/dreamora-dsh-plugin.tgz` (337,114 B) with bilingual READMEs/LICENSE/`cordis.patch.yml`, no screenshots, zero `pnpm-lock.yaml` diff |
| Real DSH composition root smoke | `pnpm run smoke:dsh` | **5/5 scenarios** (`ws` 43 checks, `bare` 12, `ws-reboot` 10, `install` 9, `web` 20); official `runPluginCommand` offline install/remove; 0 egress |
| Full browser E2E (real mouse clicks) | `pnpm run smoke:web-browser` | Full `dsh-web-app` + headless Edge **19/19 checks**, onboarding skip, CRUD/search/source/import/export/conflict/delete, WS 101, `realHomeDiffs=0` |
| Alpha.2 offline real-loop smoke | `pnpm run smoke:alpha2` | Real `dsh-agent-loop` + fake `LlmAdapter`: recall present in model `options.messages`, background extract persisted with locator, 0 external TCP |
| Alpha.2 real paid-model smoke *(opt-in)* | `DEEPSEEK_API_KEY=... node scripts/smoke-dsh-alpha2-real-model.mjs --confirm-paid` | `deepseek-flash`: `host` source cross-session recall answered **`17 天`** with **0** `dreamora_search` calls; `openai` source against `https://api.deepseek.com/v1/chat/completions` persisted coffee preference with exact usage; 0 real-profile diffs |
| Real Desktop profile CDP acceptance | Installed into a real DSH Desktop `0.4.0-rc.2` `desktop` profile via official `runPluginCommand`, then driven over CDP | Coexists with 28 pre-existing active bundles (31 `- id:` entries in `cordis.patch.yml` preserved); default tab `运行状态` + glass `blur(22px) saturate(1.65)` verified; fine switch CSS transition interpolates on the same DOM node; settings search filters `限流` rows; `budgetUsd` instant-save writes to YAML and restores back with **0 config drift**; 0 paid model calls |

*Local package-manager note on our dev machine:* the repo declares `packageManager: pnpm@12.30.1`, but pnpm 12's native binary hit directory symlink `os error 2` during `install` on our Windows test host, so verification used pure-JS `pnpm@10.34.10` (`--config.manage-package-manager-versions=false --config.package-manager-strict=false`). Details in the [adapter doc](docs/en/dsh-adapter.md#local-package-manager-note).

## Repository layout

```
packages/
  core/          Standalone SQLite memory core (schema v4, FTS5, versions, tombstones, snapshots, exchange)
  dsh-plugin/    DSH native plugin: tools, scopes, provenance, HTTP API, React Memory Center UI,
                 model sources, budget governor, auto-extraction, auto-recall
scripts/         Reproducible isolated smoke & E2E scripts (offline + opt-in paid model)
docs/
  en/            English design overview, adapter contract, UI extension research
  zh-CN/         简体中文设计稿、适配层契约、UI 扩展调研
  assets/        Verified screenshots used in docs
```

## Documentation

| Document | Contents |
| --- | --- |
| [Adapter contract & config (English)](docs/en/dsh-adapter.md) · [中文适配层契约](docs/zh-CN/dsh-adapter.md) | Exact scopes, 5 tools, 6 slash commands, HTTP routes, full config table, verified vs. unverified matrix |
| [Development & design (English)](docs/en/development.md) · [中文设计稿](docs/zh-CN/development.md) | Architecture, memory lifecycle, privacy/model design, roadmap gates, implementation snapshots (alpha.1 / alpha.2) |
| [UI extension research (English)](docs/en/ui-extension-research.md) · [中文调研](docs/zh-CN/ui-extension-research.md) | Official DSH Web slot/ModuleLoader/client bundle mechanisms and measured findings |
| [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) | Milestone exit criteria and detailed unreleased implementation log |
| [Development handoff](HANDOFF.md) | Deep engineering log, environment pitfalls, commit chain, reproducible build notes (Chinese) |
| [Contributing](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Security](SECURITY.md) | Contribution review, conduct, and vulnerability reporting policy |

## Contributing and reporting issues

Issues and focused pull requests are welcome. Before submitting, read [CONTRIBUTING.md](CONTRIBUTING.md) and open an [issue form](https://github.com/ICU-bit/dreamora/issues/new/choose).

**Never post real memories, private chat logs, API keys, tokens, or identifiable screenshots in public issues or PRs.** Security vulnerabilities are covered by [SECURITY.md](SECURITY.md). All rights reserved under the [Apache License 2.0](LICENSE).
