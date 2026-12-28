# DSH host adapter (`@dreamora/dsh-plugin`)

[Development overview](development.md) · [中文](development.md) · [中文适配层文档](../zh-CN/dsh-adapter.md) · [README](../../README.md)

**Status: adapter contracts verified in synthetic host tests; not installed into any real DSH profile, and not an installable alpha.1 release.**

`packages/dsh-plugin` is the private workspace package `@dreamora/dsh-plugin` (`0.0.0-development`) connecting the independent Core (`@dreamora/core`) to official DSH host mechanisms. It declares `engines.dsh: ">=0.4.0-rc.1 <0.5.0"`, ships `cordis.patch.yml` (inserting `id: dreamora`, `name: '@dreamora/dsh-plugin'`), and exports `name = 'dreamora'`, hard `inject = ['tools']`, `Config`, and `apply`. `workspaceRegistry` and `sessionQuery` are not hard injects: official `dsh-base` provides `tools` and `sessionQuery`, whereas `workspaceRegistry` is only mounted by `dsh-web-app` / `dsh-sdk-app`. The plugin resolves both dynamically via `ctx.get(...)` at call time, failing closed without blocking activation when absent and picking them up immediately when hot-mounted later.

**Verification boundary:** tests ran only in OS temporary directories using synthetic session/workspace stand-ins and real Cordis / `ToolsService` pipelines. No `dsh plugin add` or profile installation was run, no real DSH instance loaded the plugin, no `~/.dsh` files or real session transcripts were read or written, no model was called, and no real install/restart/uninstall acceptance was performed. On this machine `~/.dsh/dsh-runtimes/dsh-primary-runtime/runtime.json` still stamps `0.3.0-rc.4` while the global npm CLI is `0.4.0-rc.1`. The adapter currently targets `0.4.0-rc.1` APIs only; real-machine testing must first confirm the loaded host version.

## 1. Reused official mechanisms

The adapter composes public host interfaces instead of building parallel registries, scanning session files on disk, or adopting conflicting community naming/path-hashing conventions:

| Capability | Official mechanism used | Explicitly avoided |
| --- | --- | --- |
| Tool definition & registration | `defineTool` from `@deepseek-ai/dsh-tools` (JSON Schema input/output validation and `render`) + `ctx.tools.register` | Mutating internal tool tables; generic `memory_*` names (all tools use `dreamora_`) |
| Subagent invisibility | `{ global: true }` listeners on `agent/created` / `agent/disposed` (following official `dsh-exec-host-policy` mask pattern) applying `agent.ctx.get('tools').restrict({ deny: TOOL_NAMES })` to agents with `origin !== undefined`, disposed via `ctx.effect` | Global tool deletion. Defense in depth: `execute` also checks `exec.agent.session.header.origin === undefined` |
| Caller workspace resolution | `ctx.workspaceRegistry.resolveBySession(SessionId)` for the current claiming `Workspace.id`; main directory via public synchronous `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)` followed by `realpathSync` | Deriving workspace/project IDs from `session.header.cwd` or path strings; hashing paths into libraries |
| Real-user message check | `event.type === 'user/message'`, `data.source.kind === 'user'`, `data.source.form === undefined`, `origin === undefined`, `seq >= session.inheritedEventCount` | Subagent messages, fork/rewind inherited prefixes, form injections, tool output, or system injections |
| Source text lookup | `await ctx.sessionQuery.readEvent({ sessionId, seq, before: 0, after: 0 })` | Scanning `~/.dsh/sessions` or JSONL files, `sessionReferenceResolver` shortcuts, or disk fallback when authorization fails |

## 2. Three exact scopes and fail-closed rules

Every tool operates on **one exact scope** selected via `scope: 'workspace' | 'project' | 'global'` (default `'workspace'`) and optional `repoDir` (for `project`). Scopes are never merged implicitly and never fall back to `global` on failure.

1. **Shared prerequisite (fail-closed):** the caller must be a main session (`exec.agent` present with `origin === undefined`; otherwise `NOT_MAIN_SESSION` / `NO_AGENT`), and `resolveBySession(sessionId)` must currently resolve a claiming workspace whose `mainDirectory(envId)` exists and is a directory. Otherwise the call fails with `SCOPE_UNAVAILABLE`. **Even `scope: 'global'` requires the caller workspace to resolve first**, so an unclaimed session cannot touch any memory.
2. **`workspace`:** uses the current `Workspace.id`. Workspace deletion, the session ceasing to be claimed by that workspace (e.g., moved elsewhere), or main-directory environment failure immediately blocks access — never inheritance by path name. Deleting and recreating a workspace yields a new `WorkspaceId`, naturally isolating old data.
3. **`project`** (requires `enableProjectScope: true` and an absolute `repoDir`):
   - `realpathSync(repoDir)` must be an existing directory (`INVALID_REPO_DIR` otherwise);
   - the canonical directory must be inside (or equal to) the canonical main directory of the current workspace, compared with case normalization on Windows (`REPO_OUTSIDE_WORKSPACE` on escape);
   - `ProjectBindings` maps `(workspaceId, canonicalRepoDir)` to a random `randomUUID()` used as the Core `project` scope ID. Mappings persist beside the SQLite file in `dreamora-project-bindings.json` (`{ version: 1, bindings: [{ workspaceId, repoDir, projectId }] }`), grouped by `workspaceId`. Writes go to a sibling temporary file (`mode: 0o600`) and commit via atomic `renameSync` before updating in-memory state. Search/correct/forget/source never create bindings (`PROJECT_NOT_BOUND` if unbound); only `dreamora_save` creates bindings. Corrupt JSON, duplicate `projectId`s, or write errors return `PROJECT_BINDINGS_UNAVAILABLE`. A corrupt binding file only disables `project`, leaving `workspace` and `global` usable.
4. **`global`:** maps to Core `{ kind: 'global', id: 'user:$local' }` only when explicitly requested.

## 3. Five main-agent tools (`dreamora_*`)

Every tool runs `requireMainSession` first (even if a subagent bypassed the mask and invoked `execute` directly) and translates Core `MemoryError`s into safe messages without host paths or stack traces. Core's body limit is **2000 UTF-16 code units** (`value.length`), not bytes.

| Tool | Key parameters | Behavior and limits |
| --- | --- | --- |
| `dreamora_search` | `query` (required), `mode: 'substring' \| 'words'`, `limit` (1..20, default 8), `scope`, `repoDir` | Searches **the single selected scope**: `substring` (default) calls `store.search` (case-sensitive trigram/short substring); `words` calls `store.searchWords` (Chinese query segmentation all-hit). `query` is 1..2000 chars. Unbound `project` returns `PROJECT_NOT_BOUND`. |
| `dreamora_save` | `body`, `tags`, `memoryId`, `revision`, `scope`, `repoDir` | Without `memoryId` creates via `store.create` (random `memoryId`/`eventId`, `body` required). With `memoryId` updates via `store.update` (integer `revision` required; `body` and/or `tags` optional). If a real user message was observed for the current session (in-memory `lastUserSeq`), its locator is attached as a source (`sources` on create, `addSources` on update, preserving existing links). |
| `dreamora_correct` | `memoryId` (required), `revision` (required), `body`, `tags`, `scope`, `repoDir` | Uses manual channel `store.correct` (`body` and/or `tags` required); stale automatic writes on the old revision then conflict. |
| `dreamora_forget` | `memoryId` (required), `revision` (required), `scope`, `repoDir` | Calls `store.remove` to write a tombstone, clearing body, tags, and source links. Replay cannot resurrect it; affects only that scope. |
| `dreamora_source` | `memoryId` (required), `sourceId` (required), `scope`, `repoDir` | Reads original user text of one `message` source linked to the memory, re-authorizing on every call (see §4). |

**Sensitive-content and format checks** (`src/security.ts`): bodies and tags are screened on save, correct, and rule capture for private-key blocks (`-----BEGIN ... PRIVATE KEY-----`), common API token shapes (GitHub/OpenAI/Anthropic/Slack/AWS etc.), JWTs, Bearer tokens, and password assignments using half/full-width `:` or `=` (e.g. `password=...`, `密码：...`) without flagging prose like “密码是什么”. Refusals return `SENSITIVE_CONTENT` with a category label only — never echoing the secret. Tags are trimmed, NFC-normalized and deduplicated (max 32 tags, each ≤64 chars). These heuristics are defense in depth, **not exhaustive secret detection**; the SQLite database is not encrypted.

## 4. Source lookup and revocation (`readAuthorizedSource`)

Message locators have the canonical form `dsh-session://<encodeURIComponent(sessionId)>/<seq>`. The parser rejects non-canonical escapes (`%2F`, `%2E`, extra slashes, query/fragment), leading zeros, and values above `Number.MAX_SAFE_INTEGER` (`INVALID_LOCATOR`).

Each `dreamora_source` call checks, in order, returning no `text` on any failure:

1. Main-session check (`NOT_MAIN_SESSION`) and strict locator parse (`INVALID_LOCATOR`).
2. Resolve the exact requested scope, then `store.get(scope, memoryId)` inside that scope: missing or cross-scope memory returns `NOT_FOUND` (no `readEvent` is issued).
3. Require a `kind === 'message'` entry with `id === sourceId` in `memory.sources`; otherwise `SOURCE_NOT_LINKED` (still no `readEvent`).
4. Check `exec.signal` (`ABORTED` if cancelled), then call `sessionQuery.readEvent`. Host read errors, deleted sessions, or access refusals map to `SOURCE_REVOKED`. The returned window must satisfy: `window.session.origin === undefined`, `seq >= window.inheritedEventCount`, `target` is a `user/message` event with `source.kind === 'user'` and no `form`, and the source session is currently claimed by the **same workspace ID as the caller**. Deleted source workspaces, migrated source sessions, or subagent/fork/non-user sources all return `SOURCE_REVOKED`.
5. **Post-`await` recheck (TOCTOU defense):** after `await readEvent` resolves, cancellation, caller workspace ownership, source session workspace ownership, and the window's `origin`/`inheritedEventCount` are checked again. Tests simulate a workspace reassignment inside `readEvent` and confirm a single `readEvent` call with zero text leakage.

Revoking a source blocks `dreamora_source` (`SOURCE_REVOKED`), while **the saved memory body itself remains** unless explicitly forgotten via `dreamora_forget` (current contract choice to avoid cascaded loss of explicit user memories; policy may be revisited for product releases). Error messages never disclose host filesystem paths.

## 5. Rule-prefix capture

A lightweight synchronous `session/event` (`{ global: true }`) listener:

- Accepts only main-session (`origin === undefined`), non-inherited (`seq >= session.inheritedEventCount`) `user/message` events with `source.kind === 'user'` and no `form`, concatenating text blocks.
- Trims text and matches any prefix in `config.capturePrefixes` (default `['记住：', '记一下：']`; at most 32 prefixes, each 1–32 trimmed chars, deduplicated). Remaining body must be non-blank and at most `maxBodyChars` (default `1000`, integer 1..2000), and pass the sensitive-content screen.
- Writes into the current session's **`workspace` scope** (never automatically into `project` or `global`; skipped silently if the session has no current workspace).
- Uses deterministic UUIDs (`memoryId` and `eventId` derived via SHA-256 with fixed salts and UUID v5/variant bits from `(sessionId, seq, workspaceScopeId)`). Replayed session events hit Core's replay receipt path; `EVENT_CONFLICT`, tombstone, or `DATABASE_BUSY` failures are caught best-effort and never interrupt host event dispatch.
- Never persists rejection reasons or rejected candidate text and never backfills old history. `lastUserSeq` keeps at most 2000 session entries for tool provenance attachment and is cleared on disposal before `store.close()`.

## 6. Configuration (`Config` schema)

| Field | Default | Contract |
| --- | --- | --- |
| `databasePath` | `''` | `''` uses `MemoryStore.openDefault()` (platform user-data `Dreamora/memory.sqlite`). Non-empty must be an absolute `.sqlite` path without surrounding whitespace or NUL; parent directory is created recursively. Binding JSON lives in the same directory. |
| `capturePrefixes` | `['记住：', '记一下：']` | Rule prefixes, ≤32 items, each 1–32 chars after trim. |
| `maxBodyChars` | `1000` | Maximum captured body length in UTF-16 code units (integer 1..2000). Tool writes still follow Core's 2000 limit. |
| `enableProjectScope` | `true` | When `false`, all `project` requests fail with `PROJECT_SCOPE_DISABLED` without reading or modifying bindings. |

## 7. Verified vs. unverified

### Verified (Windows, Node v26.15.1)

- Repository `pnpm run typecheck` passes (Core source and `.mjs` tests with `checkJs`, adapter source and `.mjs` tests with `checkJs`). Third-party declaration internals are skipped via `skipLibCheck: true` in the plugin tsconfigs because `dsh-llm@0.4.0-rc.1` itself double-exports `MessageSourceMap` in its shipped `.d.ts`.
- Core's original 35 tests: **34 passed, 0 failed, 1 skipped** (POSIX file-mode test skipped on Windows as expected).
- Adapter's 14 tests: **14 passed, 0 failed, 0 skipped**:
  - `security-locator.test.mjs` (6): secret patterns (half/full-width separators, false-positive avoidance), Core length/tag limits, strict locators, real-user capture filtering, deterministic UUIDs, config validation.
  - `scope-bindings.test.mjs` (2): workspace ownership strictly via `resolveBySession` and delete/recreate non-inheritance, explicit global requiring caller workspace; project UUID bindings, escape rejection, cross-workspace separation at both adapter and Core levels, corrupt bindings affecting only `project`.
  - `source-revocation.test.mjs` (4): baseline read and no `readEvent` on unlinked sources; workspace deletion, global cross-workspace read, session migration, deleted session, and caller workspace removal all failing closed without leaking a `secret-host-path` marker; subagent/fork/`form`/non-user rejections; TOCTOU revocation during `await readEvent`.
  - `host-integration.test.mjs` (3): the first two run on **real `new Context()` + real `ToolsService` + real `@deepseek-ai/dsh-tool-registry-native` root + real `createScope` and `ctx.tools.execute` pipeline + real temporary SQLite files**. Verifies all 5 tools visible to main agent and hidden from `origin`-bearing subagents via real `restrict` (and blocked in `execute`) while an unrelated plugin tool (`other_plugin_echo`) stays visible to both; rule capture, idempotency and skip rules; same-workspace cross-session visibility and cross-workspace isolation; source lookup and `SOURCE_REVOKED` after source session deletion; full project save/search/correct/forget flow including `REVISION_CONFLICT`, `REPO_OUTSIDE_WORKSPACE`, `SENSITIVE_CONTENT`, invalid tool arguments (`isError: true`), and `SCOPE_UNAVAILABLE` after unbinding the caller session. The third verifies that with neither `workspaceRegistry` nor `sessionQuery` mounted the plugin still activates, scope calls fail closed with `SCOPE_UNAVAILABLE`, and rule capture skips safely; after hot-mounting `workspaceRegistry` and then `sessionQuery`, workspace CRUD/search and source lookup recover immediately without backfilling messages missed during absence.

### Not yet verified (do not treat as shipped product capability)

- No installation or loading into a real DSH `profile`, and no `dsh plugin add` run; `cordis.patch.yml` has not been exercised by the real profile installer.
- Real `0.4.0-rc.1` profile composition mounting is not yet run inside a booted profile process. Source-level checks against `0.4.0-rc.1` confirmed `agent/created` (serial mode, `{ agent, source, signal? }`), `agent/disposed` (`{ agent }`), global `session/event` listeners with `{ global: true }` (same as official `dsh-api-session-controller`), and `sessionQuery.readEvent` result shape (`session` is the Session header with `id`/`origin`, plus `inheritedEventCount` and `target`).
- Host version split unresolved: `~/.dsh` runtime stamp `0.3.0-rc.4` vs. global CLI `0.4.0-rc.1`. `0.3.0-rc.4`'s `workspaceRegistry` surface differs from `resolveBySession`, so **loading this adapter into a `0.3.0-rc.4` host will fail injection or calls** (`engines.dsh` restricts to `>=0.4.0-rc.1 <0.5.0`).
- No real model calls, automatic model extraction, automatic context-injection recall, UI (memory center / source drawer), tool/UI JSON import-export, cross-device sync, or real-machine uninstall data-retention acceptance.
- Neither SQLite nor binding JSON is encrypted; scope and source checks are logical authorization, not OS ACLs.

### Local package-manager note

The root `packageManager` field remains `pnpm@12.30.1` (unchanged). On this Windows machine, pnpm 12 (both pinned `12.30.1` and globally fetched `12.31.0`) failed `pnpm install` with directory symlink `os error 2` and left broken junctions. Installation and final verification therefore used pure-JS `pnpm@10.34.10`:

- Pass `--config.manage-package-manager-versions=false --config.package-manager-strict=false` so pnpm 10 does not self-switch to pnpm 12 from `packageManager`;
- Pass `--config.auto-install-peers=false` (recorded in the lockfile as `settings.autoInstallPeers: false`); required peers are listed explicitly at exact `0.4.0-rc.1` versions in `packages/dsh-plugin/package.json`, producing zero peer warnings;
- Running stock `pnpm install` (or a pnpm 12 script run with `verifyDepsBeforeRun` triggering an install) on this machine may still re-trigger the pnpm 12 symlink failure. This is a local toolchain limitation, not a Core or adapter test failure.
