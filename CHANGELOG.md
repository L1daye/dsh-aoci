# Changelog

All notable changes to this project. The format follows [Keep a Changelog](https://keepachangelog.com/),
and the project adheres to [Semantic Versioning](https://semver.org/).

## [0.2.2] — 2026-11-29

### Added

- Full AOCI view as a `conversation.view` tab: value card, change ledger, constraints, directory map,
  index assets, managed index files, 中文/EN switch.
- Index-file editor with sha256 CAS, structural validation, timestamped backups and restore.
- `aoci_prompt`, `aoci_validate`, `aoci_refresh`, `aoci_discover`, `aoci_init`.
- `/aoci` slash command (locate → onboard → steer).
- Optional `promptSection` system-prompt discipline section (off by default).
- Drift keeper (`agent/pre-step`) and compaction receipts (`session/event` → `agent.inject`).
- Binary sha256 / minimum-version verification; sanitized child environment; `readOnly` mode.

### Fixed

- Management-route auth bypass (401/403 did not short-circuit the guarded handler).
- `POST /aoci/api/assets` read `project` from the query string instead of the request body.
- `readOnly` did not block index-file save/restore.
- Persisted oversized tool results were never cleaned up.
- Panel child and `git` calls inherited the full process environment.

## [0.2.1] — 2026-11-29

### Added

- Compaction receipt (later folded into 0.2.2 release notes).

## [0.2.0] — 2026-11-29

### Added

- Binary verification, readOnly, argument/result projection.
- Prompt generator, local FRAS validation, incremental refresh, workspace discovery, one-shot
  onboarding, oversized-result persistence.
- Cognition data layer and HTTP routes for cognition and assets.

## [0.1.0] — 2026-11-29

### Added

- Initial per-project switch: owns its stdio MCP client, hot enable/disable, composer control.
