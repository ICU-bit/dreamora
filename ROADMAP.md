# Dreamora roadmap

[English](README.md) · [简体中文](README.zh-CN.md) · [Design](docs/en/development.md#9-release-roadmap-and-platform-scope)

**Current state (2026-12-30):** alpha.1 and alpha.2 capabilities on `main` are implemented and verified (offline tests, full `dsh-web-app` browser E2E, opt-in real `deepseek-flash` model acceptance, and installation into a real DSH Desktop `0.4.0-rc.2` profile alongside community bundles with end-to-end CDP verification). The Memory Center now implements the v5 three-tab glass UI (`运行状态` dashboard with opt-in fine-grained monitoring, `记忆管理`, and `插件设置` covering all 28 options with instant/manual save modes). `beta.1` is **partially verified** — real-profile install coexistence and full settings/monitoring UI are in place, while full clean install/restart/uninstall data-retention regression, broader real-conversation user acceptance, and public tagged releases/marketplace listing remain unshipped. This document states milestone gates and future plans; tables below describe target scope and exit criteria, not release dates. For measured results see the [English README](README.md#verification-summary-windows-node-v26151) or [中文验证矩阵](README.zh-CN.md#实测验证矩阵windowsnode-v26151).

## v0.1.0 — reliable memory on Windows with DSH

The first goal is to remember a project decision in a new session, keep unrelated projects apart, and make corrections and deletion effective. Installation and acceptance use synthetic conversations; private history is not required. The code is designed to run across platforms; Windows is validated first, and the other platforms are verified separately.

| Stage | Scope and exit criteria |
| --- | --- |
| **v0.1.0-alpha.1 — local foundation and rules** | A basic local library and memory CRUD; project/workspace scoping; capture from new main-session input with rule-based writes; manual retrieval, editing, and sources; import/export and recovery; and main-agent memory tools. Subagents do not call the memory library directly. The package is not released until installation, restart, scope, migration, and uninstall behavior are validated. |
| **v0.1.0-alpha.2 — model integration** | Verify both reuse of a compatible DSH model and separately configured services. Test automatic extraction and recall without changing the main chat settings. Authorization, per-memory local-only rules, quotas, truthful usage accounting, failure fallback, and the absence of bill guarantees are part of this gate. |
| **v0.1.0-beta.1 — complete UI and acceptance** | Finish the interface for understanding recall, finding sources, correcting a mistake, and verifying the result in a real conversation. The developer handles interaction and visual design, implementation, and self-testing. User acceptance uses an installable version in real conversations. No separate prototype review is required. |
| **v0.1.0 — public stable release** | Windows v0.1 scenarios pass, including the complete install/restart/uninstall data-retention checks, scoped recall, stale-write protection, and authorized model paths. No inference auto-promotion, semantic backend, sync, or multi-library feature is required for this gate. |

Trial thresholds, ranking weights, budgets, and latency targets in the design are starting points for measurement. Passing the alpha.1 foundation gate stabilizes the core first; automatic extraction belongs to alpha.2. The repository does not currently promise a package, compatibility matrix, or schedule.

## Beyond v0.1.0 — committed directions, not release dates

The design commits to the following sequence. Each version is additional work beyond the stable baseline, not a claim that any of it exists today.

| Edition | Planned work |
| --- | --- |
| **v0.2 — inference and portrait** | Validate inferences with evidence and user confirmation, allow automatic promotion only under approved rules, and deliver a complete timeline and an evolving, traceable portrait. |
| **v0.3 — semantic retrieval** | Add advanced semantic retrieval, reranking, and cross-context associations when capability adapters permit them. |
| **v0.4 — governance** | Establish a dedicated governance edition for review, conflict handling, revision history, and evaluation. Its concrete scope will be refined before implementation. |
| **v0.5 — Dream Cycle, required** | Periodically organize while the conversation is idle: deduplicate, merge, check conflicts, evaluate promotion and demotion, clear expired material, and update portraits. Generation cannot count its own summaries as new evidence. Results, usage, and reversible actions must be inspectable. |
| **v0.6 — MCP** | Add a Model Context Protocol client path through the independent core, alongside DSH. |
| **v1 — general framework** | Provide an agent- and client-agnostic foundation over the core capabilities, with explicit adapter contracts. |

## Not a v0.1 prerequisite

- **Sync** is deferred. v0.1 provides local import/export; backups are not synchronization. Reserved identifiers and format compatibility are groundwork, not a promise of sync in the first release.
- **Additional platforms** are validated separately. No first-release compatibility guarantee is implied.
- **Prospective Memory** (remembering a future intention and asking when a condition may be met) is long-term research, after the core is mature. It is not a prerequisite for Dream Cycle. Reminders and autonomous actions are not authorized by this design.

These boundaries and open decisions are explained in the [full design](docs/en/development.md).
