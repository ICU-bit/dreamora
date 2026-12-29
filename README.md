<div align="center">

# Dreamora · 如我所梦

**Local-first memory for AI agents, starting with DeepSeek Harness (DSH).**

[简体中文](README.zh-CN.md) · [Roadmap](ROADMAP.md) · [Development & design](docs/en/development.md) · [简体中文设计稿](docs/zh-CN/development.md) · [Next-session handoff](HANDOFF.md)

</div>

## The idea

AI conversations end. Project decisions, working preferences, and lessons learned should not have to start over in the next session.

Dreamora is a planned native DSH plugin with a separate memory core. It aims to give agents relevant context across sessions while respecting project boundaries, keeping corrections authoritative, and giving users control over what leaves their computer.

**Design is approved and initial core implementation has started; Dreamora is not released or a complete installable product.** The repository now contains a Node 26 SQLite core and a private DSH adapter package (`packages/dsh-plugin`) that passes synthetic/integration tests (Core 34 passed / 1 skipped, adapter **63/63**, including 26 new alpha.2 tests) and real isolated DSH `0.4.0-rc.2` smoke (`pnpm run smoke:dsh`, 5 scenarios, zero egress, zero real model calls, including official `runPluginCommand` offline install/remove of a packed tarball), plus full `dsh-web-app` + headless Edge human-mouse E2E (`pnpm run smoke:web-browser`, **19/19** checks, `realHomeDiffs=0`). The adapter bundles `@dreamora/core` inline via `tsdown` (zero runtime dependencies, `workspace:*` never shipped) and ships a minimal Memory Center web UI plus 10 owner-only admin routes. **Alpha.2 — both model sources (host-compatible LLM reuse / standalone OpenAI-compatible endpoint), background natural-language auto-extraction, auto-recall injection, rate/budget limits, failure fallback, and `localOnly` workspace exclusion — is implemented and verified end-to-end offline with fake models (`pnpm run smoke:alpha2`, real `dsh-agent-loop` + in-memory fake `LlmAdapter`, zero paid model calls). Both features default to off (`autoExtract: "off"`, `autoRecall: false`), so unenabled profiles issue zero background model requests and zero context injection.** Real paid-model acceptance passed in an isolated environment using `deepseek-flash` (`scripts/smoke-dsh-alpha2-real-model.mjs`: `host` source extracted a synthetic "retain logs for 17 days" rule and a fresh Session 2 answered "17 天" via auto-recall with **0** `dreamora_search` tool calls; `openai` source against real HTTPS `/chat/completions` extracted a coffee-preference memory with exact token usage and metering, **0** diffs in real profile directories). It has not been installed into a real user profile (**coexistence with third-party bundles and real-install user acceptance remain unverified**), and marketplace publishing / release-tarball distribution and a stable public API are not complete. Design links still describe proposed behavior and acceptance goals.

## What v0.1.0 aims to deliver

| Stage | Proposed capability |
| --- | --- |
| **v0.1.0-alpha.1** | Local memory, project and workspace boundaries, rule-based capture, manual editing, import/export, recovery, and main-agent memory tools. |
| **v0.1.0-alpha.2** | Model integration, automatic extraction, and recall with explicit cost and privacy controls. |
| **v0.1.0-beta.1** | The complete UI, followed by user acceptance in real installation scenarios. |
| **v0.1.0** | Public stable release after the Windows acceptance scenarios pass. |

These are version gates, not release announcements. Windows is the first validation target; other platforms are designed for but separately verified. Details and open questions are in the [roadmap](ROADMAP.md).

## What memory could look like

Example scenarios for the proposed behavior. Messages below are illustrative; they have not been collected from a real conversation or tested in an installation.

**Keep a project decision within its project.** You decide to use pnpm for `Project A`. In another session opened for `Project A`, your agent can use the authorized decision. Open `Project B`, and the default scope does not carry that decision across.

**Let a correction win.** You ask your agent to forget a decision while a background extraction task is still queued. Once implemented, the proposed behavior is to recheck the latest state before writing and reject the stale write. No cloud service is needed for local rule handling, manual edits, or exports.

**Show where memory came from.** When a memory reaches the model, the proposed interface separates two facts: *it was included in the request* and *the model explicitly cited it*. The first does not prove the second. You can inspect the source and correct or retire a saved memory.

## Privacy is part of the product design

- **Local by default.** The approved baseline puts the SQLite memory library, indexes, queues, and backups in a user data directory outside projects and plugin installations. Ordinary exports exclude raw full chats and credentials. Exports, backups, and database files can still contain private memory; protect them like the original.
- **Unencrypted SQLite.** Encryption is not planned for the baseline. File permissions are an access boundary, not encryption. Programs or people with sufficient access to your files can read them. Project and workspace isolation is logical, not a security boundary against the host.
- **Deletion has a boundary.** Deleting a memory removes its content from the primary library and derived stores; cleanup also addresses related history and indexes, with a separate option for stronger erasure. Original conversations, independent backups and exports, and already delivered model context do not disappear automatically. Restoring an old copy or importing old material can bring deleted content back.
- **External processing requires authorization.** Local operation must remain useful without an API key. Sending selected memories to a chat model and sending dialogue to a background model are separate permissions. The design forbids using a backup model or fallback to widen them.

Read the [privacy and model design](docs/en/development.md#7-model-configuration-cost-and-privacy) for the proposed boundaries. Each nuance matters before sharing memory data.

## Contribute and report issues

Design feedback and focused implementation proposals are welcome. This repository accepts changes through reviewable pull requests and issue reports, and public reports must not carry private memories, credentials, or identifying private data. Read [CONTRIBUTING.md](CONTRIBUTING.md) before proposing a change.

- Use the [issue forms](https://github.com/ICU-bit/dreamora/issues/new/choose) for bugs, features, and provider requests. Do not include real memories, private conversations, passwords, API keys, tokens, session files, or identifying private screenshots in a public issue or pull request.
- Follow the [Code of Conduct](CODE_OF_CONDUCT.md).
- Report a vulnerability using the [security policy](SECURITY.md). It does not currently offer a private email address or private issue channel.

## Project documents

| Document | What it covers |
| --- | --- |
| [Development & design overview](docs/en/development.md) | Core boundaries, memory lifecycle, retrieval, privacy, and validation scenarios. |
| [完整中文设计稿](docs/zh-CN/development.md) | Approved design in Chinese, including proposed rules and trial parameters. |
| [Roadmap](ROADMAP.md) | Release gates and planned editions through the v1 framework. |
| [Changelog](CHANGELOG.md) | Preparation status; no release entries yet. |
| [Contributing](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Security](SECURITY.md) | Participation, conduct, and safe reporting. |
| [Apache License 2.0](LICENSE) | License for the repository and its contributions. |
