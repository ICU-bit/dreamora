# Development and design overview

[English](development.md) · [简体中文原稿](../zh-CN/development.md) · [项目主页](../../README.md)

**Status: independent Core and DSH adapter contracts in development, not released.** Core implements local retrieval, source links, versioned correction, scoped exchange and library snapshots. `@dreamora/dsh-plugin` implements three exact scopes, five main-agent tools, rule-prefix capture and source-revocation lookup, and passes **synthetic host tests, real DSH `0.4.0-rc.1` isolated profile smoke tests (including cross-process restart), and isolated offline install/uninstall of its packed tarball via the official `dsh plugin` backend (`runPluginCommand`)**. It has not been installed into the user's real DSH profile, has no UI and calls no model; alpha.1 is not complete. Section 1 records what works today; later sections are design and acceptance goals.

## 1. Architecture and execution boundaries

A native DSH plugin owns session integration, tool permissions, context delivery, and the interface. A separate Dreamora Core owns extraction, storage, retrieval, evidence, and memory evolution. The core does not depend on DSH session objects, leaving room for clients such as MCP. The baseline requires no separately installed long-running service.

The planned stack uses TypeScript, Cordis, React, and Node's built-in SQLite. The independent Core uses only Node built-ins at runtime and has a synchronous API. Both Core and the adapter pass synthetic scenarios on Windows, and the adapter additionally passes local load/tool/event/revocation smoke on a real isolated DSH `0.4.0-rc.1` composition root (without model calls); other platforms, real workloads, installation into the real user profile and models remain unverified.

### Current core verification (not a product installation guide)

The repository root pins `packageManager: pnpm@12.30.1` and requires Node.js 26+ with SQLite FTS5 trigram and Chinese ICU segmentation. Root `pnpm run typecheck`, `pnpm run build`, and `pnpm test` cover both `packages/core` and `packages/dsh-plugin`. Synthetic data lives only under the OS temporary directory and is cleaned by tests. On Windows with Node v26.15.1: typecheck and build passed; Core passed 34 of 35 tests with 0 failures and the POSIX-only permissions test skipped; all 36 adapter tests passed (6 test files / 31 tests importing the bundled `dist/index.js` directly — including real Cordis `Context` + `ToolsService` pipelines and temporary SQLite — plus 5 `client-ui.test.mjs` tests loading the bundled `dist/client.js` in a Node `vm` and SSR-rendering it).

Adapter build and installability: `packages/dsh-plugin`'s `build` runs `tsc -p tsconfig.json --emitDeclarationOnly && tsdown && tsdown --config tsdown.client.config.mjs` (`tsdown@0.23.13`), producing host `dist/index.js` (119,098 B measured, private `@dreamora/core` inlined, `@deepseek-ai/*` external, all 8 host peers `optional: true`, runtime `dependencies` empty) and client `dist/client.js` (36,647 B, official `window.__ModuleLoader__.load` CJS wrapper with only `react` and `react/jsx-runtime` external, wired via `./client` and `dsh.client` in `package.json`). Running `pnpm pack` inside `packages/dsh-plugin` yields a self-contained `.tgz` (104,643 bytes measured, containing both bundles). `pnpm run smoke:dsh` runs 5 zero-model, zero-egress scenarios in temporary isolated `DSH_HOME`: `ws`/`bare`/`ws-reboot` (junction-linked, with cross-process restart), `install` (official `runPluginCommand` offline `add` -> auto-registration in `dsh.profile.bundles` -> `boot` -> `remove` -> reboot with zero leftover tools and retained DB), and `web` (isolated temp home/db, hot-mounted real official `HostConnectionService` and `ClientModuleRegistry` verifying non-owner 403, owner CRUD/source/import-export, route cleanup on unload, and official bundle serving). **Local package-manager caveat:** pnpm 12's native binary failed `install` on this machine with directory symlink `os error 2`; installation and final verification therefore used pure-JS `pnpm@10.34.10` with `--config.manage-package-manager-versions=false --config.package-manager-strict=false --config.auto-install-peers=false` (see [DSH adapter doc](../en/dsh-adapter.md#local-package-manager-note)). Both `@dreamora/core` and `@dreamora/dsh-plugin` are private development packages.

`MemoryStore.open(absoluteFilename)` accepts a local `.sqlite` file in an existing parent directory: a missing filename is created exclusively, never by overwriting an existing path; an existing empty, foreign, or incompatible-version library is rejected read-only. `MemoryStore.openDefault()` uses `Dreamora/memory.sqlite` under the platform user-data directory and accepts an explicit `dataDirectory` override for host policy and tests. Every API operation requires an explicit complete scope, e.g. `{ kind: "project", id: "stable-project-id" }`, `{ kind: "workspace", id: "stable-workspace-id" }`, or `{ kind: "global", id: "user:$local" }`; the host adapter supplies opaque stable project/workspace IDs, while Core never derives them from session objects or paths. Use `createScope(kind, id)` to reuse the same validation. Basic methods are `store.create(scope, { memoryId, eventId, body, tags?, sources? })`, `store.get(scope, memoryId)`, `store.list(scope)`, `store.search(scope, { query, limit? })`, `store.update(scope, memoryId, { eventId, revision, body?, tags?, addSources?, removeSources? })`, `store.correct(...)`, and `store.remove(scope, memoryId, { eventId, revision })`. A source is an opaque `{ kind: "message" | "import" | "manual", id }` locator; Core stores no message body, and source-link changes share the memory revision and transaction. `correct` marks the event as manual so stale background writes conflict. Deletion clears body, tags, and source links while retaining a tombstone; event replay acknowledges only and never reapplies link changes. Call `store.close()` when done.

Each memory supports up to 128 distinct source references. `create` and `update` mark the write channel `automatic`, `correct` and `remove` mark it `manual`; this is not authentication. Queued work must retain the observed revision rather than substitute the latest revision after a conflict. Replay acknowledges an operation identity without comparing or applying its payload; use a new event ID for a change. A transaction that times out waiting for a lock (about five seconds) returns `DATABASE_BUSY`; retry the original command.

### Retrieval and local measurements

- `search(scope, { query, limit? })` matches case-sensitive literal substrings. At three or more Unicode code points it uses FTS5 trigram candidates and verifies the body. Shorter queries use scoped `instr`.
- `searchWords(scope, { query, limit? })` uses `Intl.Segmenter('zh-CN')` on the query only. Up to 16 distinct words must all occur literally in the same live body, not necessarily adjacent. Exact phrases rank first, followed by shorter bodies, then ID. Both methods default to 20 results (1–100). This is not semantic retrieval.
- `pnpm run bench:search` uses 5,000 short synthetic records per project in two projects. Each query returns ten in-scope matches; five warm-ups precede 100 measurements. In one local run p95 was 0.78 ms for literal `数据迁移`, 2.62 ms for short `快照` and 0.81 ms for segmented `快照 SQLite`. File size was 6,721,536 bytes including 2,564,096 bytes in FTS5 tables (`dbstat`). Not a cold-start, concurrency or real-workload guarantee.

### Scoped exchange and full-library snapshots

| Operation | Contract |
| --- | --- |
| `store.exportJson(scope)` | Returns a `dreamora-memory` v1 string with current records, current event metadata, references and payload-free tombstones, not the full event log. Exceeding 10,000 records or 20,000,000 UTF-16 code units fails without truncation. |
| `store.previewImport(scope, text)` | Read-only summary of source/target scopes, total, proposed inserts, identical records and conflicts. Exact scope only; no remapping. |
| `store.importJson(scope, text)` | Call after review. Rechecks in the write transaction, inserts only unused identities, skips duplicates and conflicts, never overwrites local edits, live records or tombstones. An actual write failure rolls back the batch. No semantic deduplication. |
| `store.exportMarkdown(scope)` | One-way reading copy of live bodies, tags and revisions. No watcher or read-back. |
| `store.backupTo(destination)` | Administrative operation across **all scopes**. Uses SQLite `VACUUM INTO` and validates a staged snapshot. Requires a new absolute `.sqlite` path in a trusted local directory with hard-link support. |
| `MemoryStore.restoreBackup(source, destination, { acknowledgeRollback: true })` | An older snapshot can reintroduce deleted material. The host must warn and confirm first. Writes only a new file without overwriting or switching the live library. Open the copy separately to verify it. |

The database format is v4. Opening v1/v2/v3 first creates and verifies a sibling `.pre-v<old-version>-<random-id>.sqlite` snapshot under the writer lock. Failure prevents the upgrade. All migration steps and final validation run in one transaction. Timestamps (unknown `0` for v1) and tombstones survive, with v1/v2 events marked `legacy`. Tests cover DDL rollback after an exception and retry after interrupting the migrating process. Only an explicit SQLite rollback requirement and recognized header and journal allow SQLite to recover a hot journal. Upgrade snapshots are sensitive and are not rotated automatically.

### DSH host scope investigation

In the installed DSH `0.3.0-rc.4` runtime, Host `workspaceRegistry` exposes durable Workspaces with an `id`, canonical `path`, listing, lookup by ID, and path resolution; it is currently the closest host-provided boundary for the first release. `workingDirectory` is mutable per session and is not a stable project ID. No generic project service or stable local user ID was found. Core therefore accepts only opaque IDs from a host adapter: prefer `WorkspaceId`, and if projects inside one Workspace need separation, have the host maintain a durable project-ID mapping rather than hashing paths. Whether a deleted Workspace ID is reused, whether a Client plugin can directly consume the Host follow stream, and the account service's actual availability remain unverified; those lifecycle and empty-value rules must be part of the adapter contract before plugin work.

The future adapter must resolve authorized session membership to a WorkspaceId. Missing, ambiguous or removed mappings disable that scope, without inheriting by path or falling back to global. Locators must distinguish equal message IDs across sessions; reauthorize before resolving.

**Adapter contract progress (Dec 2026, targeting DSH `0.4.0-rc.1`):** these rules are implemented and synthetic-tested in `@dreamora/dsh-plugin`. They use `0.4.0-rc.1`'s `workspaceRegistry.resolveBySession` and `environments.mainDirectory` (no reliance on legacy `workingDirectory` or an assumed `Workspace.path`); `project` scopes map a `repoDir` inside the workspace main directory to a durable opaque UUID; source locators are `dsh-session://<sessionId>/<seq>` re-authorized on every lookup via `ctx.sessionQuery.readEvent` with a post-`await` recheck. **Caveat:** besides synthetic tests, verified on a real DSH `0.4.0-rc.1` composition root in an isolated temporary `DSH_HOME` (with real `WorkspaceRegistry`, real `sessionQuery`, cross-process restart, and official `runPluginCommand` offline install/uninstall of the packed tarball via `pnpm run smoke:dsh`) — never installed into the real user profile, and the local runtime-stamp `0.3.0-rc.4` vs. global CLI `0.4.0-rc.1` split is unresolved (`0.3.0-rc.4` lacks these `0.4` interfaces). Full contract and verification matrix: [DSH adapter doc](../en/dsh-adapter.md).

SQLite, exports and backups are unencrypted. Scopes are logical isolation only. POSIX refuses group/world-accessible parent directories and files; Windows relies on host ACLs. There are no separate raw chat or credential fields, but callers must screen bodies, tags and identifiers for sensitive data. Historical bodies, portraits, queues, scheduled backups, automatic extraction and automatic recall remain unimplemented.

| Decision | Default | Configurable or later |
| --- | --- | --- |
| Model setup | **Simple mode:** one configuration shared by compatible tasks. | Advanced mode can assign primary and fallback models by task, such as extraction, conflict assessment, and organization. Embedding and reranking use compatible interfaces only. |
| Foreground work | Wait only for retrieval needed by the current answer and explicit actions needing immediate results. | Writes, corrections, and forgetting must accurately report success, failure, or pending; queued work is not success. |
| Background work | Run other work asynchronously; batch organization runs while DSH is idle. | Background scheduling can be configured. Idle detection, concurrency limits, pause and resume need validation. |
| Portability | Store locally; allow user-initiated export and import. | Reserve a synchronization interface. Do not upload by default or implement automatic or cloud sync in v0.1. |
| Community extensions | Specify inputs, outputs, capabilities, and errors for model, storage, and retrieval adapters. | Accept adapters, including local models, through pull requests. v0.1 does not build a local model server or a plugin marketplace. |

**Configuration complexity, capability, and privacy authorization are independent.** Simple mode does not mean lower capability. A selector first removes unauthorized or incompatible choices, then prefers the most capable available option, trying peers before downgrading. Each task degrades independently and returns to full capability when possible. Failures never widen the allowed data flows. The design calls for rate limits and usage statistics, with estimated cost distinct from the provider's actual bill.

## 2. From conversation to memory

1. **Capture** new events from the main session. Do not backfill history enabled before collection began. Users can request a range by session, workspace, and time. Importing chat history to create memories is separate from importing an exported memory library.
2. **Screen** using the user's expression as the basis for what counts as memory, reading necessary authorized prior context as needed. AI replies explain user references or confirm content; they are not the primary evidence. Exclude system injections, tool output, subagent messages, duplicate events, inherited prefixes, and summaries from compaction. “Continue” alone is skipped regardless of source; “continue, but use Rust” retains the new requirement.
3. **Organize** plain text in v0.1, distinguishing user expression from pasted quotations and code. Do not treat source material as a user opinion; retain requirements and decisions the user explicitly derives from it. After interruption, preserve committed valid user input, not incomplete AI answers.
4. **Write** automatic extraction, main-agent writes, and user-specified writes under shared deduplication and correction rules. Retain memories and necessary sources, not separate copies of whole chats. Temporary source text is removed after processing.
5. **Recall** through automatic retrieval, main-agent queries, and manual search. Authorize scope before searching. Subagents do not directly read or write the library; the main agent passes only information needed for the current task.

Background tasks recheck corrections, denials, and deletion before writing. Recovery processes only still-authorized gaps in authorized scope. Workspace collection blocklists and multimodal processing are later work; a standalone memory-off conversation mode is not planned.

## 3. Memory evolution and portraits

**Layers describe stability.** L0 working memory reuses the current context; L1 short-term memory can expire; L2 long-term memory decays over time; L3 core memory does not naturally expire and may be user-designated or promoted on sustained independent evidence. The main agent may correct, merge, demote, or forget memories at any layer, but cannot authorize data use on behalf of the user or override an explicit denial.

**Inference is a kind of knowledge, not a fifth layer.** Each inference shows its sources, confidence, scope, and contrary evidence, and allows confirmation, correction, denial, or deletion. Until confirmed it is not used as an established preference. Only high-value, materially uncertain inferences that affect the task may trigger a question, which users can turn off. Silence, skipping, and accepting only the current task are not long-term confirmation.

| Promotion | Trial thresholds; calibrate on real examples |
| --- | --- |
| Inference → ordinary memory | Three independent pieces of evidence in 30 days across at least two sessions and two days, confidence at least 80%, and no unresolved material conflict or denial. Explicit confirmation can promote earlier. |
| Short-term → long-term | Stable for at least seven days, at least two new independent supporting items, and continuing value. Explicit long-term instructions may go directly to the long-term layer. |
| Long-term → core | Stable for at least 30 days, at least eight independent supporting items across at least five sessions, new evidence after promotion, high importance, confidence at least 95%, and no recent material conflict. |

Confidence calculation is undecided. Repeated recall, AI paraphrase, duplicate import, user silence, and background reorganization do not add evidence. An inference becomes ordinary memory first and then follows the normal path; it cannot jump through promotions on the same evidence. Promotion does not expand scope.

- **Denial and deletion:** denial takes effect immediately; old evidence cannot rebuild a denied inference. Deleting the sole source session defaults to invalidating automatically derived memories, while user-designated memories remain independently. This policy is configurable. Thorough erasure clears related history, indexes, and portraits.
- **Revision history:** retain by default for 90 days, adjustable, then delete. Expiring history should not destroy sources still needed by current memories.
- **Dream Portrait:** generate from valid memories within scope; profiles are rebuildable and traceable. Unconfirmed inferences are shown separately and are not injected as an official portrait. Corrections and deletion require the portrait to update.

## 4. Extraction

### Strategy and triggers

**Broadly discover candidates; strictly admit long-term memories.** An extraction may return zero results. A temporary candidate is not a saved inferred memory and cannot be used directly for portraits, recall, or promotion.

1. **Multiple channels:** user-specified and main-agent writes use tools; background models fill in omissions. Local rules filter and provide fallback. Processing the same user expression through different channels creates one piece of evidence.
2. **Adaptive triggers:** explicit remember or forget instructions are immediate; corrections take priority over old background work. Important decisions are prioritized in the background; ordinary conversation is batched. Execution policy is configurable.
3. **One fact per memory:** keep one independently correctable fact or decision, including time, scope, negation, and exceptions. Several facts from one message may share source references and links.
4. **Risk-based review:** check structure and sources first. Higher-risk conditions, core conflicts, and bulk changes add model validation. Offer economical, balanced, high-quality, and custom modes. Review never adds user evidence.
5. **Extract before comparing:** extract from new messages and only the authorized prior context needed to interpret them. Then find relevant old memories within the allowed scope. Old memories cannot supply fresh evidence for what the user just said.
6. **Do not keep rejection reasons:** discard unadopted candidates after processing. Do not retain original candidate text, reasons, or reason-categorized statistics, including in developer mode. Saved memories remain traceable and correctable. Explicit denial of an existing inference is a correction, not a rejected candidate. Usage, cost, and call-failure state are separate and do not carry abandoned candidate content.

**Configurable trial parameters:** an ordinary batch triggers on any of five effective turns, about 2,000 effective input tokens, 90 seconds idle, or the oldest pending content waiting ten minutes. Empty effective input does not call a model. Trial starting points are an 8,000-token context budget, background concurrency one, and at most three retries. None is performance-calibrated yet.

### Candidate output, conflicts, and quality

- Extractors propose structured candidates and never write directly. Include the full statement, category, epistemic kind, suggested layer, scope, importance, source references, conditions and optional validity, entities, and tags. Sources must refer to actual supplied messages. Default to the primary conversation language, preserving technical names and identifiers; language is adjustable.
- Trial batches have a soft limit of 20 candidates; split when exceeding it, never truncate. System-maintained primary categories: user portrait, personal preferences, habits, rules, project knowledge, important decisions, lessons, task progress, factual knowledge, and goals/plans. Models can add finer tags.
- Governance compares candidates with old memories and chooses create, update, merge, refine, supersede, invalidate, add evidence, or skip. Splits and merges retain sources and relationships. One event cannot count as duplicate evidence through splitting or replay. Local exceptions do not rewrite global preferences; unresolved conflicts are not treated as fact and may prompt the user only when the current task depends on them.
- Ordinary users can set extraction priorities; advanced users can add prompt rules. Neither those rules nor explicit writes can bypass privacy, permission, sensitive-credential, or source checks. An explicit instruction is not discarded because a model considers it low-value.
- Dreamora Bench starts with public synthetic dialogues measuring accuracy, useful-information recall, duplicates, misattribution, scope, conflicts, traceability, and cost. It does not start as a separate evaluation platform.

## 5. Local storage

**v0.1 has one default library and SQLite is the sole authoritative source.** Interfaces reserve a library identifier; databases, indexes, caches, queues, and backups are separated per library. v0.1 does not create, switch, or query across libraries in the UI and has no real-time sync.

| Concern | Design |
| --- | --- |
| Location | The system user data directory, outside project and plugin installation directories, with a custom local option. Pause writes and back up before moving; switch only after validating the destination. Uninstall retains data; separate explicit clearing is provided. |
| Scope | Stable identifiers distinguish global, workspace, and project scopes. Reads, writes, searches, portraits, and exports check scope first. If the project cannot be identified, do not guess or fall back to global. Logical isolation does not replace OS file permissions. |
| Authoritative records | Memories, evidence references, links, expiring versions, processing progress, and necessary tombstones. Full-text indexes and portraits are rebuildable derived copies. A memory change and its processing progress commit in one transaction to prevent duplicate evidence after interruption. |
| Deletion | Invalidation only disables use. Deletion clears bodies, versions, and derived data in the library, retaining only a body-free minimum marker to stop known stale tasks or sources writing back. Thorough clearing removes the marker and warns that re-importing old material may restore content. Sources, pre-existing backups, and independent exports do not disappear. |
| External files | Markdown is an editable reading copy, not a watched or automatically synchronized directory. Manual re-import may be evaluated later. v0.1 uses versioned JSON with preview of scope, duplicates, and conflicts; merge rather than overwrite or resurrect deleted content by default. Ordinary exports exclude raw full chats and credentials. |
| Backups and migrations | Keep full snapshots distinct from ordinary exports. Automatic backups are enabled by default, with adjustable frequency and retention. Back up before upgrade and roll back a failed migration. Restoring an old copy warns of earlier state and resurrection of deleted content. |
| Protection | No database encryption in v0.1. User-directory permissions are the baseline; logs do not contain chat bodies. Treat the database, backups, and exports as sensitive. Programs with file access may read them directly; logical isolation is not encryption. |

## 6. Retrieval and context injection

- **Three paths:** substantive new input triggers lightweight local recall; the main agent searches on demand; the memory center lets users browse and filter without sending results to a model. Pure continuation, tool loops, and retries do not inject the same versions again.
- **Scope before ranking:** restrict to the current library, authorized global scope, and the current workspace/project. Use a project exception only when relevant and applicable. Explicit current instructions take priority. Older versions appear for historical review, marked by time, not as standing rules. Unconfirmed inference is reserved for opted-in, high-value clarification and is not ordinary answer evidence.
- **Baseline path:** exact names, Chinese segmented full-text search, bounded short-query completion, and existing links. Return nothing when relevance is weak. Semantic retrieval and reranking are later capabilities. Trial auto-recall starts at at most five items and about 800 tokens; the local retrieval wait target is 150 ms. All await measurement. Explicit deep queries have their own budget.
- **Before delivery:** recheck authorization, current version, and invalidation. Send only necessary facts, conditions, and short references; memory is not action authorization. A timeout allows normal conversation, and late results do not leak into the next turn. Once content reaches session history, suppressing future recall does not erase it from history; corrections must explicitly identify old versions as invalid.
- **Intent and ranking:** by default analyze the current message, necessary prior context, and scope locally; the main agent can query deeper on a difficult request. v0.1 also supports tags, categories, time, and other structured filters. Trial candidate pool: 30. Relative weights: 40% relevance, 20% scope fit, 15% importance, 10% credibility, 10% recency, 5% usefulness. Do not invent reasons for past choices without evidence. Advanced cross-context associations are later work.
- **Persistence and deduplication:** core is not always-on. Only a user-specified always-included memory has that treatment within scope, with its own budget, still subject to current instructions and privacy. Cache tracks session, memory ID, and version; compaction causes a fresh decision rather than permanently skipping delivered material. Presets: light (3 memories/400 tokens), balanced (default), deep (10 memories/2,000 tokens), custom. Suggested per-item cap is 150 tokens; do not cut off conditions or negation.
- **Cross-workspace use:** off by default. Allow only explicitly designated, authorized queries or a preconfigured shared scope. Linked queries cannot escape it. Unclear authorization means no crossing.
- **Visibility:** lightweight input status; beside answers, a collapsible list with sources and correction/forget actions. Distinguish “provided to the model” from “explicitly cited by the model”; the former is not proof of adoption.

## 7. Model configuration, cost and privacy

**The first use must work without a model.** Onboarding can be skipped. Without an API key, local create/read/update/delete, rule-based capture of explicit statements, import/export, and backup/restore remain available. With no chat model, do not promise generative extraction or AI chat. If DSH already has a compatible chat model, main-agent memory tools and baseline automatic recall can work when presets and authorization permit, without configuring a separate memory model. Model configuration is not permission to send data out.

- **Onboarding:** default to local processing. Separately ask to send selected memories to a chat model and necessary fragments to background models. List providers and purposes; once granted, do not interrupt for every item. Recheck queued work when permissions change. Tool results and automatic injection obey the same boundary.
- **Model selection:** simple mode shares compatible models already configured in DSH by preference; alternatively Dreamora may configure a service endpoint, model, and credential without changing main chat settings. The background model is fixed by default; following the chat model is optional, and switching cannot expand authorization. Advanced mode specifies ordered primary/fallback models per task. The host credential service holds secrets outside the library, exports, and logs. Provider-specific compatibility needs testing.
- **Privacy:** strictly local forbids plugin transmission to remote services. Local-first permits authorized chat recall but no cloud background extraction. Hybrid mode can authorize specified remote extraction and organization. A memory can inherit a default or be local-only; all paths take the stricter rule. Do not infer sensitive personal details by default; filter sensitive content before extra model calls. Passwords, keys, and tokens are not ordinary memories.
- **Cost:** show background calls, retries, and the estimated increment injected into the main conversation separately without double-counting the full turn. Unknown price or usage is marked unknown, not free. Defaults: one concurrent background call and at most six calls per minute, retries included. An optional monetary limit warns at 80% and pauses billable background work at the limit or when cost cannot be estimated reliably. Local retrieval and editing stay available. This control is plugin-side, not a guarantee about provider billing.
- **Failures:** briefly back off on rate limits using server guidance; do not keep retrying an invalid authorization. Try an authorized peer before reducing capability. Recheck need on recovery. For large backfills, confirm scope and estimated cost first.

## 8. Interface delivery

There is no separate prototype-review stage. The developers own interaction, visual design, implementation, and self-testing. Users try an installable build. Acceptance is whether they can understand recall, locate sources, fix inaccurate memory, and verify the result in a real conversation. Unsuitable interactions may be replaced; preliminary prototype approval is not required.

## 9. Release roadmap and platform scope

The first target is the same project remembering across sessions, unrelated projects staying separate, and corrections and deletions taking effect. Progression is fixed by gates; no delivery dates or installable status are implied. Windows is the initial acceptance platform. Other platforms follow separate validation. Synthetic conversations are sufficient for early acceptance; users need not supply private histories.

| Version | Planned scope and acceptance |
| --- | --- |
| **v0.1.0-alpha.1** | Local foundation, storage, scope, migrations, new-session rule capture, local search and editing, import/export and recovery, and main-agent memory tools. Onboarding may skip model setup; local features require no extra service or model request. Validate restart persistence, project boundaries, source provenance, stale-write protection, and uninstall data retention. With an authorized compatible DSH chat model, cross-session recall uses main-agent tools without a separate background model. Subagents cannot call memory tools directly. |
| **v0.1.0-alpha.2** | Verify both reuse of a compatible DSH model and separately configured services. Automatic extraction of natural expressions, model-assisted recall, and privacy, quotas, and degradation: local-only content never enters remote requests; revoked permissions, limits, or model failures leave local features available; unknown usage never reports zero. Fallback stays authorized and the main chat settings remain unchanged. |
| **v0.1.0-beta.1** | Complete product UI and user acceptance in actual conversations on an installable build, including understanding recall, inspecting sources, correcting mistakes, and verifying the outcome. |
| **v0.1.0** | Windows regression and real-machine acceptance, including the scenarios in section 10, a clean install, restart, and uninstall retaining data. Only a validated release earns the public stable designation. |


**alpha.1 implementation snapshot (2026-12-29; unpublished, never written into the real user profile):** local storage, three exact scopes, migration rollback, rule capture, the 5 main-agent tools with subagent masking, Chinese search/correction/tombstone deletion, source revocation, data exchange (`dreamoraData` service + 6 slash commands), and fork boundaries (clean cut and open-turn cuts) are verified in Core tests and real DSH `0.4.0-rc.1` isolated composition-root smoke. Minimal Memory Center UI (`sidebar.panellist` + `main` slots + `dist/client.js`) and 10 owner-only `/api/dreamora-admin/*` endpoints (`enableAdminHttpApi` default `true`) are implemented and verified by 36 adapter tests plus the new 5th `web` smoke scenario (real `HostConnectionService` authorization/hot-attach/unload cleanup + real `ClientModuleRegistry` discovery and `fetchBundle` serving). **alpha.1 gates not yet closed:** verifying in a full `dsh-web-app` server with a real `webServer` port and a real browser that onboarding model setup can be skipped to enter Memory Center (no blocking onboarding modal or `settings.onboarding` slot), exercising real browser click-through CRUD/source/import/export downloads, and verifying migration-failure preservation of the old database through the full host composition root. Details: [adapter doc](dsh-adapter.md#7-verified-vs-unverified).

### Required later work

- **v0.2 — inference and portrait:** verification and rules-based promotion of inferences, a full timeline, and dynamic portraits. The baseline reserves layers, evidence, and versions without treating unverified inferences as facts.
- **v0.3 — semantic retrieval:** advanced semantic retrieval, reranking, and cross-scenario associations as compatible providers permit.
- **v0.4 — governance:** a dedicated edition for governance and review, building on the existing correction, conflict, version, and traceability design.
- **v0.5 — Dream Cycle, required:** after storage, evidence, and governance are stable, periodically run maintenance while idle to deduplicate, merge, check conflicts, assess promotion/demotion, clean expired content, and refresh portraits. Organization can discover evidence, but its own summaries never count as new evidence. Users can inspect results and usage and undo changes.
- **v0.6 — MCP:** connect clients through the independent core.
- **v1 — general framework:** generalize over the core capabilities with agent/client adapters and contracts, rather than requiring a specific host.

Independent libraries, synchronization, and further platforms are separate future work, not prerequisites for the first release. Export formats reserve stable IDs and version compatibility for possible future sync, deletion propagation, and conflicts. Sync is not implemented or promised in v0.1. Community adapters do not become baseline dependencies.

### Later research: Prospective Memory

Revisit this only after the core matures. It is not a prerequisite for Dream Cycle. The goal is to remember a user's explicit future intention and, when agreed conditions hold, ask whether to act. Illustrative intent: “when the baseline is stable, remind me to invite the community to contribute a local-model adapter.” The future feature would need traceability, validated time/event conditions, duplicate prevention, snooze/complete/cancel/expiry, and explicit authorization for time-based reminders. A reminder would not authorize opening issues, executing tasks, or sending notifications. Current scope does not create reminders, schedule jobs, or offer notifications.

## 10. Proposed validation scenarios

These are acceptance scenarios spanning the planned releases, including later editions. They have not been executed against a released product.

| Situation | Expected result |
| --- | --- |
| User asks to forget an item before background extraction finishes. | A queued task cannot recreate it. |
| A solution is chosen repeatedly only in Project A and becomes core memory. | Project B is unaffected by default. |
| An inference is recalled repeatedly without a new user statement. | Independent evidence stays unchanged; it does not auto-promote. |
| User denies an inference, then Dream Cycle runs. | The rejected conclusion no longer participates in recall and its portrait is invalidated. |
| The model fails and the only fallback exceeds privacy authorization. | Degrade to authorized capability or pause that task; do not send the data or block ordinary chat. |
| User chooses local export only. | No cloud upload or automatic sync is triggered. |
| Fiction: during bulk preference editing, the user says “when the same situation comes up, handle it this way.” | When writing those explicitly directed suggestions in bulk, adopt only the targeted items, not a blanket global preference. |
| The main agent and background extractor capture the same decision. | One effective memory, one independent supporting evidence item. |
| A batch contains nothing worth saving. | Zero writes are allowed; rejection reasons are not retained. Successful processing with no memory is not reported as failure. |
| User edits an exported Markdown copy and restarts. | The memory library is unchanged and no import starts. |
| Project default is pnpm, but the user says to use npm just this time. | The current answer follows npm; the next request without an exception uses pnpm again. |
| User asks whether multiple libraries were considered. | Distinguish a reserved interface from baseline scope and do not invent a reason for the decision. |

## Reading and contributing

The Chinese manuscript contains the full trial parameters and decision detail. This overview preserves the design decisions and their validation status; both are proposals rather than implementation documentation. See the [roadmap](../../ROADMAP.md), [contributing guide](../../CONTRIBUTING.md), and [security policy](../../SECURITY.md) before proposing a change. No package installation, scheduled reminders, or model calls have been authorized or produced by this document.
