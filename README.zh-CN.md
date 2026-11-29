# dsh-aoci

[English](README.md) | **简体中文**

**DeepSeek Harness 的 AOCI 多仓库热切换与认知面板。**

按常规方式挂载多个 AOCI MCP 服务器，意味着每个会话里都有多个常驻子进程和一大块工具 schema——无论这个会话是否用得到那些仓库。这个插件保留同样的工具名，但把成本变成**按项目选择加入**：关掉一个项目就注销它的工具注册并停止它的 `aoci mcp` 进程；打开就重新启动并注册。两个方向都不需要重启 Harness。

![AOCI 视图](docs/screenshots/overview.png)

## 亮点

- **每仓库热开关** —— composer 或完整视图里，每个仓库一个灯、一个开关。
- **认知面板** —— 价值卡（条目 / 覆盖率 / S 覆盖 / 预算）、来自 `git log -p -- aoci.code.txt` 的变更账本、约束、目录地图、索引资产清单。
- **索引文件编辑器** —— 编辑 `aoci.txt` / `aoci.meta.txt` / `aoci.code.txt`，带 sha256 CAS、结构校验、`.aoci/` 下的时间戳备份与恢复。
- **Bootstrap 提示词生成器** —— `aoci_prompt` 生成可直接粘贴的提示词，教另一个会话工具前缀与 root 自检。
- **本地 FRAS 预校验** —— `aoci_validate` 在提交前检查格式、标签、F/R/A/S 长度与 S 配额，避免一个字的失误换来一次 `repair_required` 往返。
- **增量刷新** —— `aoci_refresh` 把自基线以来的 `git diff` 变成针对性维护指令（只处理受影响文件，不整库重建）。
- **工作区发现与一键接入** —— `aoci_discover` 发现带 `aoci.txt` 的仓库；`aoci_init` 执行 init/scan、注册并热上板。
- **漂移 keeper** —— 索引未对齐时，每轮给一条带 findings 计数的提醒。
- **压缩回执** —— 上下文压缩后，注入约 200 token 的回执：项目、条目数、index sha、索引路径，并提示模型动这个仓库前先重读 `aoci_rules` + `aoci_overview`。
- **安全默认值** —— 每进程 Bearer token、回环 Host/Origin 围栏、净化后的子进程环境、二进制 sha256 / 最低版本校验、`readOnly` 模式。

## 环境要求

| 组件 | 版本 |
| --- | --- |
| DeepSeek Harness（桌面版） | `0.2.2-rc.1` 或更新（实测 0.2.2 线） |
| Node.js | 20+ |
| `aoci` CLI | `0.1.0-rc21`+（实测 `0.2.0-rc3`） |

插件**不捆绑** `aoci` 二进制。请从官方 [aoci-spec/aoci-code releases](https://github.com/aoci-spec/aoci-code/releases) 获取，放在稳定的绝对路径，或让 `aoci` 在 `PATH` 里可直接运行。

## 安装

### 方式 A —— `install.ps1`（Windows，推荐）

```powershell
git clone https://github.com/L1daye/dsh-aoci.git
cd dsh-aoci
pwsh -File .\install.ps1 -ProfileName desktop -ProjectsFile "$env:DSH_HOME\plugins-data\aoci\repos.json"
# 重启一次 DeepSeek Harness：bundle 列表在启动时读取
```

`install.ps1` 会把本目录链接进 profile 的 `node_modules`，把 `dsh-aoci` 加入 profile 的 `dependencies` 与 `dsh.profile.bundles`，移除旧的 `mcp-aoci-*` patch 行，并在首次运行时初始化 `state.json`。支持 `-DryRun` 预览、`-Uninstall` 卸载。

### 方式 B —— 手动

1. 把包链接进 profile：
   ```json
   // <DSH_HOME>/profiles/desktop/package.json
   "dependencies": { "dsh-aoci": "link:C:/path/to/dsh-aoci" },
   "dsh": { "profile": { "bundles": ["dsh-aoci"] } }
   ```
2. 在 `<DSH_HOME>/profiles/desktop/cordis.patch.yml` 挂载主机行：
   ```yaml
   - insert:
       - id: aoci-host
         name: dsh-aoci
         config:
           projectsFile: 'C:/Users/you/.dsh/plugins-data/aoci/repos.json'
           exe: 'C:/Users/you/Tools/aoci/aoci.exe'
   ```
3. 重启 Harness 一次。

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
| `defaultEnabled` | `false` | 无保存状态时的初始开关 |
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

## 主机工具

| 工具 | 用途 |
| --- | --- |
| `aoci_projects` | 列出项目、开关状态、工具数、二进制校验、keeper/readOnly 状态、面板地址 |
| `aoci_toggle` | `{ project, on }` —— 打开/关闭一个项目 |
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
| `/aoci/api/state` | GET | 项目/开关/二进制状态 |
| `/aoci/api/toggle` | POST | `{ project, on }` |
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
node tests/full-suite.mjs  # 80 项检查：单元、schema、HTTP 鉴权/围栏/CAS、真实仓库、i18n、渲染冒烟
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
