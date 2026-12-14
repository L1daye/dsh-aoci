# Changelog

All notable changes to this project. The format follows [Keep a Changelog](https://keepachangelog.com/),
and the project adheres to [Semantic Versioning](https://semver.org/).

## [0.2.7] — 2026-12-15

### Fixed

- DeepSeek Harness `0.3.0` compatibility: per-project MCP tools are now offered per Agent through an included `AgentToolRegistry` (`ctx.tools.include` + `set(agent, names)`), restoring per-Session tool isolation. DSH `0.2.x` keeps the legacy `register(tool, { when })` gate.
- Compaction reanchor on DSH `0.3.0`: resolve the Agent through `ctx.agents.list()` (falling back to `roots()` on older hosts), so the `[AOCI REANCHOR]` message is delivered again.

### Changed

- `applied.json` diagnostics record the `0.2.7` version.
- README records DeepSeek Harness `0.3.0-rc.2` as tested and documents the two registry paths.

## [0.2.6] — 2026-12-07

### Changed

- README installation now recommends the npm package via `dsh plugin add`, with `install.ps1` retained for local checkouts.
- Requirements record DeepSeek Harness `0.2.2-rc.5` as tested.

## [0.2.5] — 2026-12-07

### Added

- Post-compaction AOCI reanchor: automatic compaction silently steers the Agent through `aoci_rules` and `aoci_overview` with a `context_compaction` refresh; manual `/compact` wakes the Agent and prints a mastery report.

### Changed

- README documents the `keeper.reanchor` settings.

## [0.2.4] — 2026-12-06

### Changed

- README now records DeepSeek Harness `0.2.2-rc.5` as tested and working.
- Published package scope corrected to `@lidaye114/dsh-aoci`.

## [0.2.3] — 2026-12-06

### Fixed

- Project switches are now scoped to one Session: enabling a repository no longer exposes its tools
  to every other Session in the same Harness process.
- New Sessions auto-bind the repository containing their cwd; `defaultEnabled` now opts a new
  Session into all projects instead of acting as a process-global switch.
- Drift keeper and compaction receipts only consider the current Session's bound projects.
- `state.json` remains backward-compatible: legacy `enabled` keys are kept but ignored; bindings are read from `sessions`.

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
