# Development and design overview

[English](development.md) · [简体中文原稿](../zh-CN/development.md) · [项目主页](../../README.md)

**Status: the approved design has entered initial implementation; not released and not a complete installable product.** Only a DSH-independent Node 26 / TypeScript SQLite core and synthetic tests are implemented. The DSH plugin, session integration, complete alpha.1, import/export, and UI are not implemented. The remaining sections describe proposed behavior and acceptance goals, not implemented functionality.

## 1. Architecture and execution boundaries

A native DSH plugin owns session integration, tool permissions, context delivery, and the interface. A separate Dreamora Core owns extraction, storage, retrieval, evidence, and memory evolution. The core does not depend on DSH session objects, leaving room for clients such as MCP. The baseline requires no separately installed long-running service.

The planned stack uses TypeScript, Cordis, React, and Node's built-in SQLite. The independent core currently uses Node 26's built-in SQLite without runtime services. It provides scoped create/read/list/literal-substring-search/versioned-update/delete operations and writes events transactionally. Real-file reopen, project isolation, stale revision rejection, deletion, and rollback were checked with synthetic data on Windows using Node v26.15.1; other platforms, product workloads, performance, and actual plugin loading remain unverified. Segmented Chinese FTS5, model features, and the rest of this design are not implemented.

### Current core verification (not a product installation guide)

The private `@dreamora/core` package uses pnpm 12 at the repository root and requires Node.js 26 or later. TypeScript and Node declarations are development-only dependencies; runtime does not install npm packages or external services. Run `pnpm install --frozen-lockfile`, `pnpm run typecheck`, `pnpm run build`, and `pnpm test`. Tests use synthetic data under the OS temporary directory, cleaned by the parent test. The independently rerun Windows check on Node v26.15.1 / pnpm 12.30.1 passed typecheck and build; of 9 tests, 8 passed, 0 failed, and the POSIX-only permissions test was explicitly skipped. Import `MemoryStore`, `MemoryError`, and the types from `packages/core/dist/index.js`.

`MemoryStore.open(absoluteFilename)` accepts a local `.sqlite` file in an existing parent directory: a missing filename is created exclusively, never by overwriting an existing path; an existing empty, foreign, or incompatible-version library is rejected read-only. Every API operation requires an explicit complete scope, e.g. `{ kind: "project", id: "stable-project-id" }`, `{ kind: "workspace", id: "stable-workspace-id" }`, or `{ kind: "global", id: "user:$local" }`; missing scope never falls back to global. Basic methods are `store.create(scope, { memoryId, eventId, body, tags? })`, `store.get(scope, memoryId)`, `store.list(scope)`, `store.search(scope, { query, limit? })`, `store.update(scope, memoryId, { eventId, revision, body?, tags? })`, and `store.remove(scope, memoryId, { eventId, revision })`. Updates and deletion require the current revision; a consumed event cannot resurrect a deleted ID. Call `store.close()` when done.

This is an initial core implementation, not a released stable API. SQLite is unencrypted and scopes provide application-level logical isolation only. On POSIX, group/world-accessible parent directories and database files are refused; on Windows, host file ACLs apply. Search is case-sensitive literal substring matching within the requested scope, not tokenization, FTS, or semantic search. Source resolution, version history, portraits, queues, backups, recovery, import/export, automatic extraction, and recall are not implemented.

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
