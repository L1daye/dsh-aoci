# dsh-aoci v0.2.3 — Release Notes

**AOCI for DeepSeek Harness: one per-Session switch per repository, a cognition panel, and no restart.**

## Highlights

- **Per-Session project switch.** Each Session binds only the repositories it needs; another Session
  keeps its own tools and prompt context clean. A new Session auto-binds the repository containing
  its cwd. The `aoci mcp` child stops when the last live Session unbinds the project.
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

- Project switches are now scoped to one Session; enabling a repository no longer exposes its tools
  to every other Session in the same Harness process.
- Drift keeper and compaction receipts only consider the current Session's bound projects.
- `install.ps1` seeds a session-scoped `state.json` with no project pre-bound.

## Compatibility

- `state.json` remains readable: legacy `enabled` keys are preserved but ignored; per-Session bindings live in `sessions`. No migration script is required.
- `/aoci/api/state` and `/aoci/api/toggle` accept optional `sessionId`; calls without it use the direct-call pseudo-session fallback.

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
- `node tests/full-suite.mjs` — 98/98 checks (units, schemas, HTTP auth/fence/CAS, session binding,
  real repos, i18n, client render smoke)

## Known limitations

- Windows-first installer; host modules are portable Node.
- Compaction receipts cover root agents only.
- No cross-session write lock for index edits.

## Previous release

- v0.2.2 — initial public release; see `CHANGELOG.md` for the full history.
