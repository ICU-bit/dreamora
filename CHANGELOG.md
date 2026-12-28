# Changelog

[English](README.md) · [简体中文](README.zh-CN.md)

Dreamora · 如我所梦 currently has **no published releases**. The independent SQLite core is in development; there is no installable product, supported plugin or provider compatibility result to announce.

## Unreleased — initial core implementation

- The independent Node 26 / TypeScript SQLite library accepts explicit host-provided scopes and supports a platform user-data location or a trusted override. No plugin or stable API is implied.
- Added opaque source links, versioned manual corrections, atomic deletion and replay guards. Added case-sensitive FTS5 trigram substring search and an opt-in Chinese query-segmentation path. `pnpm run bench:search` exercises 10,000 synthetic memories.
- Added single-scope JSON v1 export, read-only preview and insert-only merge with conflict reporting and tombstones. Markdown is a one-way reading copy.
- Added full-library snapshots and restore to a new file. v1/v2/v3 databases require a verified snapshot before upgrading to v4. Tests cover writer contention, DDL rollback and recovery after a child process exits inside migration.
- Added synthetic scope-isolation tests covering cross-session reuse within one project, cross-project and cross-workspace separation, workspace delete-and-recreate id non-inheritance, and invalid-scope rejection. Source-revocation lookup remains unverified pending host authorization resolution.
- Windows (Node v26.15.1, pnpm 12.30.1): typecheck and build passed; 34 synthetic tests passed, 0 failed, and 1 POSIX-only test was skipped (35 total). Other platforms and real DSH conversations are unverified.
- The repository includes bilingual project documentation, a roadmap, contribution and security policies, issue and pull-request forms, and the project license.
- The planned progression is v0.1.0-alpha.1 (local foundation and rule-based capture with main-agent tools), v0.1.0-alpha.2 (model integration, automatic extraction and recall, cost and privacy controls), v0.1.0-beta.1 (complete UI and user acceptance), then v0.1.0 (public stable release). These are planned versions, not changelog entries.

Release notes will record verified behavior and important limitations when an installable version actually exists.
