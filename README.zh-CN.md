# dsh-aoci

[English](README.md) | **简体中文**

**DeepSeek Harness 的 AOCI 按会话热切换与认知面板。**

按常规方式挂载多个 AOCI MCP 服务器，意味着每个会话里都有多个常驻子进程和一大块工具 schema——无论这个会话是否用得到那些仓库。这个插件保留同样的工具名，但把成本变成**按会话选择加入**：只有绑定了某个项目的会话才能看到它的工具。新会话会自动绑定其 cwd 所在的仓库；关掉一个项目只影响当前会话，且当没有任何活跃会话使用它时，`aoci mcp` 进程才会停止。两个方向都不需要重启 Harness。

![AOCI 视图](docs/screenshots/overview.png)

## 亮点

- **每会话项目开关** —— 每个会话只绑定自己需要的仓库；其它会话的工具与上下文保持干净。
- **认知面板** —— 价值卡（条目 / 覆盖率 / S 覆盖 / 预算）、来自 `git log -p -- aoci.code.txt` 的变更账本、约束、目录地图、索引资产清单。
- **索引文件编辑器** —— 编辑 `aoci.txt` / `aoci.meta.txt` / `aoci.code.txt`，带 sha256 CAS、结构校验、`.aoci/` 下的时间戳备份与恢复。
- **Bootstrap 提示词生成器** —— `aoci_prompt` 生成可直接粘贴的提示词，教另一个会话工具前缀与 root 自检。
- **本地 FRAS 预校验** —— `aoci_validate` 在提交前检查格式、标签、F/R/A/S 长度与 S 配额，避免一个字的失误换来一次 `repair_required` 往返。
- **增量刷新** —— `aoci_refresh` 把自基线以来的 `git diff` 变成针对性维护指令（只处理受影响文件，不整库重建）。
- **工作区发现与一键接入** —— `aoci_discover` 发现带 `aoci.txt` 的仓库；`aoci_init` 执行 init/scan、注册并热上板。
- **漂移 keeper** —— 索引未对齐时，每轮给一条带 findings 计数的提醒。
- **压缩重锚** —— 自动压缩后静默把 Agent 引导到 `aoci_rules` + `aoci_overview`（`refresh_reasons: ["context_compaction"]`）；手动 `/compact` 会唤醒 Agent 并输出分项掌握度报告。
- **安全默认值** —— 每进程 Bearer token、回环 Host/Origin 围栏、净化后的子进程环境、二进制 sha256 / 最低版本校验、`readOnly` 模式。

## 环境要求

| 组件 | 版本 |
| --- | --- |
| DeepSeek Harness（桌面版） | `0.2.2-rc.1` 或更新（实测 `0.2.2-rc.5` 与 `0.3.0-rc.2` 可正常使用） |
| Node.js | 20+ |
| `aoci` CLI | `0.1.0-rc21`+（实测 `0.2.0-rc3`） |

在 DSH `0.3.0`+ 中，每个项目的 MCP 工具通过被 include 的 `AgentToolRegistry`（`ctx.tools.include` + `set(agent, names)`）按 Agent 分别提供；DSH `0.2.x` 保留旧的 `register(tool, { when })` 门控，因此两代宿主都能保持逐会话隔离。

插件**不捆绑** `aoci` 二进制。请从官方 [aoci-spec/aoci-code releases](https://github.com/aoci-spec/aoci-code/releases) 获取，放在稳定的绝对路径，或让 `aoci` 在 `PATH` 里可直接运行。

## 安装

### 方式 A —— npm 包（推荐）

```powershell
dsh plugin --profile desktop add @lidaye114/dsh-aoci
# 重启一次 DeepSeek Harness：bundle 列表在启动时读取
```

`dsh plugin add` 会把 npm 包安装进 profile 并选中它的 bundle。由于 `projectsFile` 和 `exe` 是机器相关配置，包本身把主机行留给 profile；如果 `<DSH_HOME>/profiles/desktop/cordis.patch.yml` 里还没有，加入一次：

```yaml
- insert:
    - id: aoci-host
      name: '@lidaye114/dsh-aoci'
      config:
        projectsFile: 'C:/Users/you/.dsh/plugins-data/aoci/repos.json'
        exe: 'C:/Users/you/Tools/aoci/aoci.exe'
```

### 方式 B —— `install.ps1`（Windows，本地 checkout）

```powershell
git clone https://github.com/L1daye/dsh-aoci.git
cd dsh-aoci
pwsh -File .\install.ps1 -ProfileName desktop -ProjectsFile "$env:DSH_HOME\plugins-data\aoci\repos.json"
# 重启一次 DeepSeek Harness
```

`install.ps1` 会把本目录链接进 profile 的 `node_modules`，把 `@lidaye114/dsh-aoci` 加入 profile 的 `dependencies` 与 `dsh.profile.bundles`，移除旧的 `mcp-aoci-*` patch 行；首次运行时会初始化会话级 `state.json`（不预绑定任何项目）。支持 `-DryRun` 预览、`-Uninstall` 卸载。

## 快速开始

> 先完成上方「安装」。以下示例使用 npm 包方案和一个本地仓库。

1. 创建 `repos.json`（默认 `%USERPROFILE%\.dsh\plugins-data\aoci\repos.json`）：

```json
{
  "port": 9360,
  "entryPort": 9361,
  "repos": [
    { "root": "C:/Users/you/projects/demo-app", "serverName": "aoci_demo", "primary": true }
  ]
}
```

2. 如果尚未重启，重启一次 DeepSeek Harness；然后打开一个 cwd 位于 `demo-app` 内的会话。该会话会自动绑定这个仓库。

3. 在该会话中让助手调用 `aoci_projects`，预期输出：

```text
AOCI projects
  on   demo-app   9/9
binary: ok 0.2.0-rc3
keeper: on · readOnly: off
panel: http://127.0.0.1:9361/
```

4. 打开 **AOCI** 视图标签编辑 `aoci.code.txt`；每次保存都走 sha256 CAS，并在 `.aoci/` 下生成时间戳备份。

## 使用示例

### 将项目绑定到当前会话

让助手调用：

```text
aoci_toggle({ project: "aoci_demo", on: true })
```

工具每行返回一个项目；成功绑定类似：

```text
  on   demo-app   9/9
```

### 提交前校验 Entry

```text
aoci_validate({ entries: ["src/app.ts[EG7T]: F:Reads the app config | R:- | A:main | S:-"] })
```

预期结果：

```text
预校验通过：1 条 Entry 格式与长度均符合契约。
```

### 通过 HTTP 读取当前会话状态

```powershell
$token = (Invoke-RestMethod 'http://127.0.0.1:9361/aoci/api/token').token
Invoke-RestMethod -Headers @{ Authorization = "Bearer $token" } `
  'http://127.0.0.1:9361/aoci/api/state?sessionId=<your-session-id>'
```

响应为 JSON；绑定到该会话的项目为 `"enabled": true`，同一项目在另一个会话中仍可为 `false`。

## 配置项目

`repos.json` 是唯一事实来源，默认位置：`<DSH_HOME>/plugins-data/aoci/repos.json`（可用 `projectsFile` 覆盖）。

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

`serverName` 会成为工具前缀：`mcp__aoci_demo__aoci_maintain` 等。

### 配置项

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `projectsFile` | `<DSH_HOME>/plugins-data/aoci/repos.json` | 项目清单 |
| `exe` | `aoci` | `aoci` 二进制路径（裸名字会通过 `PATH` 解析） |
| `callTimeoutMs` | `600000` | 单次工具调用超时 |
| `defaultEnabled` | `false` | 无保存绑定且 cwd 不匹配时，是否给新会话绑定全部项目 |
| `autoBindByCwd` | `true` | 新会话自动绑定其 cwd 所在的项目 |
| `trustedHosts` | `[]` | 允许访问本地 API 的额外 Host/Origin |
| `readOnly` | `false` | 禁止 `init` / `scan` / `maintain` / `update_entry` / 索引文件编辑 |
| `promptSection` | `false` | 向 system prompt 注入一段 AOCI 纪律 |
| `minAociVersion` | `0.1.0-rc21` | 拒绝更旧的 `aoci` 二进制 |
| `binarySha256` | `''` | 可选的期望二进制 SHA-256 |
| `envPassthrough` | `[]` | 额外允许传入 `aoci` 子进程的环境变量名 |
| `keeper.enabled` | `true` | 每轮开头的漂移提醒 |
| `keeper.receipt` | `true` | 压缩回执 |
| `keeper.refreshIntervalMs` | `120000` | 漂移检查缓存时长 |
| `keeper.reminderCooldownMs` | `600000` | 两次漂移提醒的最小间隔 |
| `keeper.minFindings` | `1` | 低于该 finding 数不提醒 |
| `keeper.reanchor.enabled` | `true` | 启用压缩后的 AOCI reanchor |
| `keeper.reanchor.auto` | `true` | 自动压缩后执行 reanchor |
| `keeper.reanchor.manual` | `true` | 手动 `/compact` 后执行 reanchor |
| `keeper.reanchor.reportOn` | `manual` | 何时输出掌握度报告：`manual`、`always` 或 `off` |
| `keeper.reanchor.cooldownMs` | `10000` | 同一 Session 两次 reanchor 的最小间隔 |
| `keeper.reanchor.maxPerTurn` | `1` | 每轮最多 reanchor 次数；`0` 表示不限 |

## 主机工具

| 工具 | 用途 |
| --- | --- |
| `aoci_projects` | 列出项目、当前会话的开关状态、工具数、二进制校验、keeper/readOnly 状态、面板地址 |
| `aoci_toggle` | `{ project, on, sessionId? }` —— 为当前会话绑定/解绑一个项目 |
| `aoci_panel` | 确保状态面板运行并返回稳定入口地址 |
| `aoci_prompt` | 生成给另一个会话用的 bootstrap 提示词 |
| `aoci_validate` | 本地预校验 FRAS 条目 |
| `aoci_refresh` | 自基线以来的 git 变更集 → 针对性维护指令 |
| `aoci_discover` | 发现带 `aoci.txt` 的仓库；可追加到 `repos.json` |
| `aoci_init` | init + scan + 注册 + 热上板（`readOnly` 下禁用） |

## HTTP API

所有路由仅限本地，并要求每进程 Bearer token（`/aoci/api/token` 获取）。非回环 `Host` 或 `Origin` 的请求会被拒绝。

| 路由 | 方法 | 用途 |
| --- | --- | --- |
| `/aoci/api/token` | GET | 签发 Bearer token |
| `/aoci/api/state` | GET | `?sessionId=<id>` —— 按会话返回项目/开关/二进制状态 |
| `/aoci/api/toggle` | POST | `{ project, on, sessionId }` —— 按会话绑定/解绑 |
| `/aoci/api/cognition` | GET | `?project=<serverName>` —— 价值卡、账本、约束、地图、资产 |
| `/aoci/api/assets` | GET / POST | 清单；POST `{ project, name, text, expectedSha256 }` 保存 |
| `/aoci/api/assets/file` | GET | `?project=&name=` —— 全文 + 备份列表 |
| `/aoci/api/assets/restore` | POST | `{ project, name, backup }` |

## 截图

### 索引文件编辑器

![索引文件编辑器](docs/screenshots/editor.png)

### Composer 开关

![Composer 开关](docs/screenshots/composer.png)

*截图使用虚构的 `demo-app` 工作区，不含任何真实项目名、路径或索引内容。*

## 开发

```powershell
node tests/stub.mjs        # stub 上下文冒烟：注册、热切换、真实 aoci 调用、路由
node tests/full-suite.mjs  # 111 项检查：单元、schema、HTTP 鉴权/围栏/CAS、AgentToolRegistry、真实仓库、i18n、渲染冒烟
```

`full-suite.mjs` 使用临时 `repos.json` 与临时 state 文件，不会碰你的真实开关状态。它默认在
`%USERPROFILE%\Tools\aoci\aoci.exe` 找二进制；可用 `DSH_AOCI_EXE` / `DSH_AOCI_PROJECTS` 覆盖。

## 已知限制

- Windows 优先（路径、`PATHEXT`、安装脚本）；主机模块是纯 Node，可移植。
- 压缩回执只覆盖 **root agent**；子代理内的压缩不会注入。
- 暂无跨会话写锁；避免两个会话同时编辑同一个索引。
- 完整视图是 `conversation.view` 标签页；composer 控件刻意保持很小。

## License

MIT © 2026 YG
