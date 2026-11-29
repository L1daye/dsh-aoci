# dsh-aoci v0.2.2 — Release Notes

First public release.

**AOCI for DeepSeek Harness: one hot switch per repository, a cognition panel, and no restart.**

## Highlights

- **Hot per-project switch.** Each project owns an `aoci --repo <root> mcp` child. Switching off
  disposes its tools and stops the child; switching on starts it and registers the tools again.
  No Harness restart.
- **Cognition panel** (`conversation.view`): value card, change ledger from `git log -p`, constraints,
  directory map, index assets, and managed index files.
- **Index-file editor** for `aoci.txt` / `aoci.meta.txt` / `aoci.code.txt` with sha256 CAS,
  structural validation, timestamped backups and restore.
- **Cognition helpers**: `aoci_prompt`, `aoci_validate`, `aoci_refresh`, `aoci_discover`, `aoci_init`.
- **Drift keeper** and **compaction receipts**: after a context compaction the model gets a small
  receipt naming the project, entry count, index sha and path, and is told to re-read the index.
- **Security**: per-process Bearer token, loopback Host/Origin fence, sanitized child environment,
  binary SHA-256 / minimum-version checks, `readOnly` mode.

## Fixes in this release

- Fixed a management-route auth bypass where `rejectRequest` returned `undefined` and the guarded
  handler continued after sending 401/403.
- Fixed `POST /aoci/api/assets` resolving the project from the query string instead of the body.
- `readOnly` now also blocks index-file save and restore.
- Persisted oversized tool results are swept after 7 days (max 200 files).
- Panel child and `git` calls now use the sanitized environment.

## Install

```powershell
git clone https://github.com/L1daye/dsh-aoci.git
cd dsh-aoci
pwsh -File .\install.ps1 -ProfileName desktop -ProjectsFile "$env:DSH_HOME\plugins-data\aoci\repos.json"
# restart DeepSeek Harness once
```

Requires DeepSeek Harness `0.2.2-rc.1`+, Node 20+, and the `aoci` CLI (`0.1.0-rc21`+, tested
`0.2.0-rc3`). The plugin does not bundle the binary.

## Verification

- `node tests/stub.mjs` — ALL PASS
- `node tests/full-suite.mjs` — 80/80 checks (units, schemas, HTTP auth/fence/CAS, real repos, i18n,
  client render smoke)

## Known limitations

- Windows-first installer; host modules are portable Node.
- Compaction receipts cover root agents only.
- No cross-session write lock for index edits.
