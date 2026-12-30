# Contributing to Dreamora

Thank you for helping shape a local-first memory system. The [independent SQLite core](docs/en/development.md#current-core-verification-not-a-product-installation-guide) is in early development. Design feedback, clarifications and focused implementation proposals are welcome. No maintainer-name list or private contact is promised; public review uses this repository.

## Before opening a contribution

- Read the [English design overview](docs/en/development.md) and the [roadmap](ROADMAP.md). Check whether the proposal fits the current gate rather than assuming all planned editions are in scope.
- Keep the boundary between the DSH plugin and the independent core. Avoid designing features that make a cloud service a dependency for ordinary local use.
- Do not claim that a behavior is implemented, a provider is compatible or a threshold is calibrated without an executable check and reproducible evidence. Label examples and trials clearly.
- Never publish a memory database, complete exported library, backup, real conversation, session file, access token, API key or other private data. Live reports must use synthetic, minimal reproductions. If safe anonymization is uncertain, do not post the artifact.

## Types of contribution

**Design or feature proposal:** identify the user scenario, proposed behavior, scope and privacy consequences. Use the repository's issue forms to start the discussion.

**Provider request:** name the provider and capability (for example a compatible hosted service or a local model), explain why it matters, and list any public technical references. Do not provide credentials. A request is not a compatibility certification.

**Code, tests, documentation or adapter:** start with a small, reviewable pull request. Separate unrelated changes. Follow the repository's license, contribution terms and any files or instructions added in the future for a particular area. Preserve technical decisions or argue explicitly for a change; do not silently weaken privacy, evidence or deletion requirements to make a feature simpler.

**Bug report:** describe expected and actual behavior with the smallest safe example. For a released build, include the package version, DSH host version and OS. For unreleased repository revisions, give the commit hash; until a behavior ships in a release, label design feedback as such rather than filing it as a confirmed released-build bug.

## Review, security and conduct

- Keep review comments focused on the problem, evidence and trade-offs. Follow the [Code of Conduct](CODE_OF_CONDUCT.md).
- Every local commit during active development updates `HANDOFF.md` in the same commit (progress, environment commands, pitfalls, verification counts, boundaries, next steps), so an interrupted session can be resumed by someone else from the repository alone.
- For a vulnerability, follow the [Security Policy](SECURITY.md); do not publish exploit details or private material in an issue. There is no promised private email or private issue channel.
- Community contributions may include future adapter documentation, examples and contract tests. This prepares for collaboration; it does not create installable adapters or a dependency on third-party services today.
- Contributions are reviewed on their merits and cannot bypass privacy, credential, source-validation or host-permission rules.

By submitting a contribution for inclusion, you agree that it may be distributed under the repository's [Apache License 2.0](LICENSE). You retain copyright in your original work.
