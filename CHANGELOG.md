# Changelog

[English](README.md) · [简体中文](README.zh-CN.md)

Dreamora · 如我所梦 currently has **no published releases**. The independent SQLite core is in development; there is no installable product, supported plugin or provider compatibility result to announce.

## Unreleased — initial core implementation

- Started the DSH-independent Node 26 / TypeScript SQLite core. Verified scoped operations, correction/deletion guards, cross-process persistence and transaction rollback with synthetic data on Windows (Node v26.15.1): typecheck and build passed; 8 tests passed, 0 failed, and 1 POSIX-only test was skipped. This is not a plugin, alpha.1 release, compatibility claim for other platforms, or stable public API.
- The repository includes bilingual project documentation, a roadmap, contribution and security policies, issue and pull-request forms, and the project license.
- The planned progression is v0.1.0-alpha.1 (local foundation and rule-based capture with main-agent tools), v0.1.0-alpha.2 (model integration, automatic extraction and recall, cost and privacy controls), v0.1.0-beta.1 (complete UI and user acceptance), then v0.1.0 (public stable release). These are planned versions, not changelog entries.

Release notes will record verified behavior and important limitations when an installable version actually exists.
