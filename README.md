# dsh-aoci

**English** | [简体中文](README.zh-CN.md)

**AOCI for DeepSeek Harness — one per-Session switch per repository, a cognition panel, and no restart.**

Mounting several AOCI MCP servers the ordinary way means several always-on child processes and a large
block of tool schemas in every session, whether or not the session touches those repositories. This
plugin keeps the same tool names but makes the cost **opt-in per Session**: only the Sessions bound to
a project see its tools. A new Session auto-binds the repository containing its cwd; switching a project
off removes it from that Session, and its `aoci mcp` process stops when no live Session uses it. Neither
direction needs a Harness restart.

![AOCI view](docs/screenshots/overview.png)

## Highlights

- **Per-Session project switch** — each Session binds only the repositories it needs; other Sessions keep their own tools and prompts clean.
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
- **Compaction reanchor** — after an automatic compaction the Agent is silently steered through
  `aoci_rules` and `aoci_overview` with `refresh_reasons: ["context_compaction"]`; after a manual
  `/compact` it wakes the Agent and prints a per-area mastery report.
- **Security-minded defaults** — per-process Bearer token, loopback Host/Origin fence, sanitized
  child environment, binary sha256 / minimum-version verification, and a `readOnly` mode.

## Requirements

| Component | Version |
| --- | --- |
| DeepSeek Harness (desktop) | `0.2.2-rc.1` or newer (tested with `0.2.2-rc.5` and `0.3.0-rc.2`) |
| Node.js | 20+ |
| `aoci` CLI | `0.1.0-rc21`+ (tested with `0.2.0-rc3`) |

On DSH `0.3.0`+ each project's MCP tools are offered per Agent through an included
`AgentToolRegistry` (`ctx.tools.include` + `set(agent, names)`). DSH `0.2.x` keeps the legacy
`register(tool, { when })` gate, so per-Session isolation works on both generations.

The plugin does **not** bundle the `aoci` binary. Install it from the official
[aoci-spec/aoci-code releases](https://github.com/aoci-spec/aoci-code/releases) and keep it at a stable
absolute path, or put `aoci` on `PATH`.

## Install

### Option A — npm package (recommended)

```powershell
dsh plugin --profile desktop add @lidaye114/dsh-aoci
# restart DeepSeek Harness once: the bundle list is read at startup
```

`dsh plugin add` installs the npm package into the profile and selects its bundle. Because
`projectsFile` and `exe` are machine-specific, the package leaves the host row to the profile;
add this once to `<DSH_HOME>/profiles/desktop/cordis.patch.yml` if it is not already present:

```yaml
- insert:
    - id: aoci-host
      name: '@lidaye114/dsh-aoci'
      config:
        projectsFile: 'C:/Users/you/.dsh/plugins-data/aoci/repos.json'
        exe: 'C:/Users/you/Tools/aoci/aoci.exe'
```

### Option B — `install.ps1` (Windows, local checkout)

```powershell
git clone https://github.com/L1daye/dsh-aoci.git
cd dsh-aoci
pwsh -File .\install.ps1 -ProfileName desktop -ProjectsFile "$env:DSH_HOME\plugins-data\aoci\repos.json"
# restart DeepSeek Harness once
```

`install.ps1` links this folder into the profile's `node_modules`, adds `@lidaye114/dsh-aoci` to the profile
`dependencies` and `dsh.profile.bundles`, removes legacy `mcp-aoci-*` patch rows, and seeds a
session-scoped `state.json` once when it is absent (no project is pre-bound). Use `-DryRun` to preview,
`-Uninstall` to remove.

## Quick Start

> Complete the [Install](#install) section first. This example uses the npm package option and one local repository.

1. Create `repos.json` (default `%USERPROFILE%\.dsh\plugins-data\aoci\repos.json`):

```json
{
  "port": 9360,
  "entryPort": 9361,
  "repos": [
    { "root": "C:/Users/you/projects/demo-app", "serverName": "aoci_demo", "primary": true }
  ]
}
```

2. Restart DeepSeek Harness once if you have not already done so, then open a Session whose cwd is inside `demo-app`. The Session auto-binds that repository.

3. Ask the assistant in that Session to call `aoci_projects`. Expected result:

```text
AOCI projects
  on   demo-app   9/9
binary: ok 0.2.0-rc3
keeper: on · readOnly: off
panel: http://127.0.0.1:9361/
```

4. Open the **AOCI** view tab and edit `aoci.code.txt`; each save uses sha256 CAS and writes a timestamped backup under `.aoci/`.

## Usage

### Bind a project to the current Session

Ask the assistant to call:

```text
aoci_toggle({ project: "aoci_demo", on: true })
```

The tool returns one row per project. A successful bind looks like:

```text
  on   demo-app   9/9
```

### Validate an Entry before submitting it

```text
aoci_validate({ entries: ["src/app.ts[EG7T]: F:Reads the app config | R:- | A:main | S:-"] })
```

Expected result:

```text
预校验通过：1 条 Entry 格式与长度均符合契约。
```

### Read per-Session state over HTTP

```powershell
$token = (Invoke-RestMethod 'http://127.0.0.1:9361/aoci/api/token').token
Invoke-RestMethod -Headers @{ Authorization = "Bearer $token" } `
  'http://127.0.0.1:9361/aoci/api/state?sessionId=<your-session-id>'
```

The response is JSON; the project bound to that Session has `"enabled": true`, while the same project in another Session can remain `false`.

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
| `defaultEnabled` | `false` | Bind every project to a new Session with no saved binding and no cwd match |
| `autoBindByCwd` | `true` | A new Session binds the project whose root contains its cwd |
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
| `keeper.reanchor.enabled` | `true` | Enable post-compaction AOCI reanchor |
| `keeper.reanchor.auto` | `true` | Reanchor after automatic compaction |
| `keeper.reanchor.manual` | `true` | Reanchor after manual `/compact` |
| `keeper.reanchor.reportOn` | `manual` | When to output the mastery report: `manual`, `always`, or `off` |
| `keeper.reanchor.cooldownMs` | `10000` | Minimum gap between reanchors per Session |
| `keeper.reanchor.maxPerTurn` | `1` | Maximum reanchors per turn; `0` means unlimited |

## Host tools

| Tool | Purpose |
| --- | --- |
| `aoci_projects` | List projects, this Session's switch state, tool counts, binary verification, keeper/readOnly state, panel address |
| `aoci_toggle` | `{ project, on, sessionId? }` — bind or unbind one project for the current Session |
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
| `/aoci/api/state` | GET | `?sessionId=<id>` — per-Session project/switch/binary state |
| `/aoci/api/toggle` | POST | `{ project, on, sessionId }` — bind or unbind for one Session |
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
node tests/full-suite.mjs  # 111 checks: units, schemas, HTTP auth/fence/CAS, per-Agent registry, real repos, i18n, render smoke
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
2. 按上方「方式 A」执行 `dsh plugin --profile desktop add @lidaye114/dsh-aoci`，在 `cordis.patch.yml` 添加上方 `aoci-host` 行，然后重启一次 DeepSeek Harness。
3. 编辑 `repos.json` 加入仓库：`{ "root": "E:\\path\\to\\repo", "serverName": "aoci_demo", "primary": true }`。
4. 会话里输入 `/aoci <仓库路径>`，或在 AOCI 面板里点开关；`aoci_projects` / `aoci_toggle` 也可直接调用。

## License

MIT © 2026 YG
