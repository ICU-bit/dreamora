# Security policy

Dreamora is a planned memory plugin. No supported release exists yet, so there is no installed product to assess for a vulnerability. This policy sets the safety boundary for public discussion during preparation. It does not promise a response time, a private email address, or a private GitHub vulnerability report.

**Do not place vulnerability details, credentials or private data in a public issue or pull request.** Public feedback should refer only to the approved design or published repository material, with a safe, non-sensitive description. Do not post working exploits or attach memory databases, backups, exports, session transcripts, tokens, keys, screenshots containing such data, or host paths that identify a person.

If a report needs confidential details or a private artifact, do not post them publicly and do not upload the artifact to this repository for later review. No private security reporting channel is currently provided, so no private submission or acknowledgement is promised. Keep sensitive material private until the repository explicitly publishes a suitable channel. A public issue is not that channel.

## Sensitive areas in the design

- Unauthorized exposure of a saved memory, inference, portrait, query or export outside its local or user-authorized boundary; project and workspace scope bypasses.
- Authorization changes that still permit an already queued task to send data to a provider; silent fallback to a more permissive or incompatible provider.
- Credential, API key or raw conversation leakage into the database, logs, prompts, ordinary exports or backups where the design requires separation.
- Deletion or denial bypassed by a stale task, restoration or re-import; failure to clear associated history and derived data within the defined scope.
- Unauthorized memory access through a subagent or a tool call whose provenance is not from the main session.

Do not disclose real memory content to demonstrate these risks. A safe reproduction should explain the setup with synthetic material; anything that might be secret stays out of public reports.

## Ordinary bugs and privacy questions

General defects that can be discussed without sensitive information can use the public [bug form](.github/ISSUE_TEMPLATE/bug_report.yml). A privacy question that does not contain sensitive material can be framed as a feature request. Neither form is a private channel. Before reporting, read the [privacy boundary](docs/en/development.md#7-model-configuration-cost-and-privacy): SQLite is not encrypted in the baseline and ordinary file access is outside the proposed protection model.

For conduct, see the [Code of Conduct](CODE_OF_CONDUCT.md). At this preparation stage there is no separate inbox for complaints or private evidence; do not publish them in an issue.
