# dsh-aoci

**English** | [简体中文](README.zh-CN.md)

**AOCI for DeepSeek Harness — one switch per repository, a cognition panel, and no restart.**

Mounting several AOCI MCP servers the ordinary way means several always-on child processes and a large
block of tool schemas in every session, whether or not the session touches those repositories. This
plugin keeps the same tool names but makes the cost **opt-in per project**: switching a project off
disposes its tool registrations and stops its `aoci mcp` process; switching it on starts the process
and registers the tools again. Neither direction needs a Harness restart.

![AOCI view](docs/screenshots/overview.png)

## Highlights

- **Hot per-project switch** — one lamp and one switch per repository, in the composer or the full view.
- **Cognition panel** — value card (entries / coverage / S coverage / budget), change ledger from
  `git log -p -- aoci.code.txt`, constraints, directory map, and an index-asset inventory.
- **Index-file editor** — edit `aoci.txt` / `aoci.meta.txt` / `aoci.code.txt` with sha256 CAS,
  structural validation, timestamped backups under `.aoci/`, and restore.
- **Bootstrap prompt generator** — `aoci_prompt` produces a paste-ready prompt that teaches another
  session the tool prefix and the root self-check.
- **Local FRAS validation** — `aoci_validate` checks format, tags, F/R/A/S length and S quota before
  submission, so a one-rune slip does not cost a `repair_required` round-trip.
- **Incremental refresh** — `aoci_refresh` turns `git diff` since a baseline into a targeted
  maintenance instruction (only affected files, not a full rebuild).
- **Workspace discovery & one-shot onboarding** — `aoci_discover` finds repos with `aoci.txt`;
  `aoci_init` runs init/scan, registers the repo, and switches it on live.
- **Drift keeper** — one notice per turn while an index is unaligned, with finding counts.
- **Compaction receipt** — after a context compaction, a ~200-token receipt names the project,
  entry count, index sha and path, and tells the model to re-read `aoci_rules` + `aoci_overview`
  before touching that repository.
- **Security-minded defaults** — per-process Bearer token, loopback Host/Origin fence, sanitized
  child environment, binary sha256 / minimum-version verification, and a `readOnly` mode.

## Requirements

| Component | Version |
| --- | --- |
| DeepSeek Harness (desktop) | `0.2.2-rc.1` or newer (0.2.2 line tested) |
| Node.js | 20+ |
| `aoci` CLI | `0.1.0-rc21`+ (tested with `0.2.0-rc3`) |

The plugin does **not** bundle the `aoci` binary. Install it from the official
[aoci-spec/aoci-code releases](https://github.com/aoci-spec/aoci-code/releases) and keep it at a stable
absolute path, or put `aoci` on `PATH`.

## Install

### Option A — `install.ps1` (Windows, recommended)

```powershell
git clone https://github.com/L1daye/dsh-aoci.git
cd dsh-aoci
pwsh -File .\install.ps1 -ProfileName desktop -ProjectsFile "$env:DSH_HOME\plugins-data\aoci\repos.json"
# restart DeepSeek Harness once: the bundle list is read at startup
```

`install.ps1` links this folder into the profile's `node_modules`, adds `dsh-aoci` to the profile
`dependencies` and `dsh.profile.bundles`, removes legacy `mcp-aoci-*` patch rows, and seeds
`state.json` once. Use `-DryRun` to preview, `-Uninstall` to remove.

### Option B — manual

1. Link the package into the profile:
   ```json
   // <DSH_HOME>/profiles/desktop/package.json
   "dependencies": { "dsh-aoci": "link:C:/path/to/dsh-aoci" },
   "dsh": { "profile": { "bundles": ["dsh-aoci"] } }
   ```
2. Mount the host row in `<DSH_HOME>/profiles/desktop/cordis.patch.yml`:
   ```yaml
   - insert:
       - id: aoci-host
         name: dsh-aoci
         config:
           projectsFile: 'C:/Users/you/.dsh/plugins-data/aoci/repos.json'
           exe: 'C:/Users/you/Tools/aoci/aoci.exe'
   ```
3. Restart the Harness once.

## Configure projects

`repos.json` is the single source of truth. Default location:
`<DSH_HOME>/plugins-data/aoci/repos.json` (override with `projectsFile`).

```json
{
  "port": 9360,
  "entryPort": 9361,
  "repos": [
    { "root": "/home/dev/projects/demo-app", "serverName": "aoci_demo", "primary": true },
    { "root": "/home/dev/projects/notes-service", "serverName": "aoci_notes" }
  ]
}
```

`serverName` becomes the tool prefix: `mcp__aoci_demo__aoci_maintain`, etc.

### Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `projectsFile` | `<DSH_HOME>/plugins-data/aoci/repos.json` | Project list |
| `exe` | `aoci` | Path to the `aoci` binary (bare name is resolved through `PATH`) |
| `callTimeoutMs` | `600000` | Per-tool-call timeout |
| `defaultEnabled` | `false` | Initial switch state for projects with no saved state |
| `trustedHosts` | `[]` | Extra Host/Origin authorities allowed on the local API |
| `readOnly` | `false` | Block `init` / `scan` / `maintain` / `update_entry` / index-file edits |
| `promptSection` | `false` | Inject a short AOCI discipline section into the system prompt |
| `minAociVersion` | `0.1.0-rc21` | Reject an older `aoci` binary |
| `binarySha256` | `''` | Optional expected binary SHA-256 |
| `envPassthrough` | `[]` | Extra env names allowed into `aoci` children |
| `keeper.enabled` | `true` | Turn-start drift notices |
| `keeper.receipt` | `true` | Compaction receipts |
| `keeper.refreshIntervalMs` | `120000` | Drift-check cache age |
| `keeper.reminderCooldownMs` | `600000` | Minimum gap between drift notices |
| `keeper.minFindings` | `1` | Skip notices below this finding count |

## Host tools

| Tool | Purpose |
| --- | --- |
| `aoci_projects` | List projects, switch state, tool counts, binary verification, keeper/readOnly state, panel address |
| `aoci_toggle` | `{ project, on }` — switch one project on or off |
| `aoci_panel` | Ensure the status panel is running and return the stable entry address |
| `aoci_prompt` | Generate a paste-ready bootstrap prompt for another session |
| `aoci_validate` | Locally pre-check FRAS entry lines |
| `aoci_refresh` | git change-set since a baseline → targeted maintenance instruction |
| `aoci_discover` | Find repos with `aoci.txt`; optionally append them to `repos.json` |
| `aoci_init` | init + scan + register + switch on live (blocked in `readOnly`) |

## HTTP API

All routes are local-only and require the per-process Bearer token (available at `/aoci/api/token`).
Requests with a non-loopback `Host` or `Origin` are rejected.

| Route | Method | Purpose |
| --- | --- | --- |
| `/aoci/api/token` | GET | Issue the Bearer token |
| `/aoci/api/state` | GET | Project/switch/binary state |
| `/aoci/api/toggle` | POST | `{ project, on }` |
| `/aoci/api/cognition` | GET | `?project=<serverName>` — value card, ledger, constraints, map, assets |
| `/aoci/api/assets` | GET / POST | Inventory; POST `{ project, name, text, expectedSha256 }` saves |
| `/aoci/api/assets/file` | GET | `?project=&name=` — full text + backups |
| `/aoci/api/assets/restore` | POST | `{ project, name, backup }` |

## Screenshots

### Index-file editor

![Index-file editor](docs/screenshots/editor.png)

### Composer switch

![Composer switch](docs/screenshots/composer.png)

*Screenshots use a synthetic `demo-app` workspace; no real project names, paths or index content.*

## Development

```powershell
node tests/stub.mjs        # stub-context smoke: registration, hot switch, real aoci call, routes
node tests/full-suite.mjs  # 80 checks: units, schemas, HTTP auth/fence/CAS, real repos, i18n, render smoke
```

`full-suite.mjs` uses a temporary `repos.json` and a temporary state file, so it never touches your
real switch state. It expects the `aoci` binary at `%USERPROFILE%\Tools\aoci\aoci.exe`; override with
`DSH_AOCI_EXE` and `DSH_AOCI_PROJECTS`.

## Known limitations

- Windows-first (paths, `PATHEXT`, the installer); the host modules are plain Node and portable.
- Compaction receipts cover **root agents**; a compaction inside a subagent is not injected.
- No cross-session write lock yet; avoid editing the same index from two sessions at once.
- The full view is a `conversation.view` tab; the composer control is intentionally tiny.

## 中文快速开始

1. 安装 `aoci` 二进制并记下绝对路径（或在 PATH 里能直接运行 `aoci`）。
2. `pwsh -File .\install.ps1 -ProfileName desktop -ProjectsFile "<DSH_HOME>\plugins-data\aoci\repos.json"`，然后重启一次 DeepSeek Harness。
3. 编辑 `repos.json` 加入仓库：`{ "root": "E:\\path\\to\\repo", "serverName": "aoci_demo", "primary": true }`。
4. 会话里输入 `/aoci <仓库路径>`，或在 AOCI 面板里点开关；`aoci_projects` / `aoci_toggle` 也可直接调用。

## License

MIT © 2026 YG
