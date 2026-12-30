# Dreamora (`@dreamora/dsh-plugin`)

[简体中文](README.zh-CN.md) · [Full documentation](https://github.com/ICU-bit/dreamora/tree/main/docs/en/dsh-adapter.md) · [Repository](https://github.com/ICU-bit/dreamora)

Local-first long-term memory plugin for **DeepSeek Harness (DSH)**. It bundles `@dreamora/core` (schema v4, SQLite + `node:sqlite`) directly into the package — **no separate daemon, no MCP server process, zero runtime npm dependencies**.

![Dreamora Memory Center — runtime dashboard](assets/memory-center.png)

## What it does

- **Three exact scopes:** `workspace` (resolved by the host workspace registry), `project` (repository path bound to a random UUID inside the workspace, never derived from path hashes), and explicit-only `global`. Subagents never see the 5 `dreamora_*` model tools.
- **5 model tools:** `dreamora_search`, `dreamora_save`, `dreamora_correct`, `dreamora_forget`, and `dreamora_source` (reads back the exact source message after re-authorizing permissions, never by scanning session files on disk).
- **Provenance, revocation & correction safety:** manual corrections and deletions win over stale background writes (scope epochs + superseded-hash tombstones); revoking a source fails closed without leaking content; inline secret/password/API-key filters screen saves and rule capture.
- **Memory Center (记忆中心):** built-in three-tab glassmorphic web panel (`运行状态` dashboard with opt-in fine-grained monitoring, `记忆管理` CRUD/search/source review, `插件设置` for all 28 options with instant-save or manual-save modes).
- **Rule-prefix capture + optional automation:** human messages starting with `记住：` or `记一下：` (configurable) save locally with zero model calls. Natural-language background extraction (`autoExtract: 'off' | 'host' | 'openai'`, default `'off'`) and local auto-recall (`autoRecall`, default `false`) are **both off by default** and never send text from `localOnlyWorkspaceIds` to any model.
- **6 human-only slash commands:** `/dreamora-export-json`, `/dreamora-export-markdown`, `/dreamora-import-preview`, `/dreamora-import-confirm`, `/dreamora-backup`, `/dreamora-restore-copy` for JSON/Markdown export, two-step preview import, verified backups and restore-to-new-copy (never overwrite a live database).

## Requirements

- **DSH:** `>=0.4.0-rc.1 <0.5.0` (`engines.dsh`; verified on Desktop and CLI `0.4.0-rc.2`).
- **Node.js (plugin runtime):** `^24.22.3 || >=26.13.1`, matching DSH 0.4. Core uses built-in `node:sqlite` (FTS5 trigram) and `Intl.Segmenter`; both are verified on DSH Desktop's bundled Node `v24.22.3` as well as Node `26`.

## Install

### From the DSH plugin market (once listed)

Search **Dreamora** in **dshmarket** and click Install, or open the market's **Add plugin** dialog and paste the prebuilt release tarball URL (no repository build step needed):

```text
https://github.com/ICU-bit/dreamora/releases/latest/download/dreamora-dsh-plugin.tgz
```

### Via DSH CLI

For DSH CLI / Web profiles (use `desktop` as the profile name for a Desktop profile when running against Desktop's DSH home):

```bash
# From the published GitHub Release (after the v0.1.0 release is published)
dsh plugin --profile <profile-name> add https://github.com/ICU-bit/dreamora/releases/latest/download/dreamora-dsh-plugin.tgz

# Or from a downloaded .tgz file
dsh plugin --profile <profile-name> add /absolute/path/to/dreamora-dsh-plugin.tgz
```

Official installation runs `pnpm add` on the prebuilt `.tgz`, writes `@dreamora/dsh-plugin` into `dsh.profile.bundles`, and activates the bundle. Restart DSH if prompted.

To remove:

```bash
dsh plugin --profile <profile-name> remove @dreamora/dsh-plugin
```

Removing the plugin unregisters its tools, routes, and commands, and **keeps your SQLite memory database on disk**.

## Data location and privacy defaults

A custom `databasePath` must be an absolute `.sqlite` path (forward or native slashes) **outside both the DSH process working directory and the plugin install directory**, with no symlink/reparse-point parent components; otherwise Core refuses it with `DATABASE_LOCATION`. Paths are normalized once before opening.

When `databasePath` is left empty (default), the database lives in your OS user-data directory — outside the repository and outside `.dsh`:

- Windows: `%LOCALAPPDATA%\Dreamora\memory.sqlite`
- macOS: `~/Library/Application Support/Dreamora/memory.sqlite`
- Linux: `$XDG_DATA_HOME/Dreamora/memory.sqlite` (default `~/.local/share/Dreamora/memory.sqlite`)

Out of the box (`autoExtract: 'off'`, `autoRecall: false`), Dreamora performs **zero background model requests**. Enabling `autoExtract: 'host'` lets selected conversation text leave the local machine for the chosen model provider; read the settings hints and configure rate limits, budgets, and `localOnlyWorkspaceIds` before enabling it.

## License

Apache-2.0
