# @lidaye114/dsh-aoci 适配 0.3.0-rc.2

> 本文件由适配分析产出，不覆盖目录下已有的 `AGENTS.md`（AOCI 索引说明）。
> 分析基线：宿主 0.3.0-rc.2（Electron，Node 24.22.3）；插件源码版本 0.2.6（profile 用 `link:E:/test/dsh-aoci` 装，`E:/test/dsh-aoci` 即实际运行代码）。

## 结论

**需要适配，但只有一处硬破坏：逐会话工具隔离失效。**

`host/index.js:258` 用 `ctx.tools.register(toolDefinition(...), { when: ... })` 实现「只有绑定了该项目的会话才能看到 `mcp__<serverName>__*` 工具」。0.3.0 把 tool executor 改成 root tool registry 后，`register(tool, { when })` 被移除，`register` 变成单参函数，第二个实参被 JS 静默忽略 —— 插件不会崩、不会报错，但**所有已开启项目的 AOCI 工具会无条件出现在每一个会话里**，插件头部注释承诺的「两个会话绝不继承彼此的 AOCI 上下文」（`host/index.js:5-8`）不再成立。

其余被点名的表面（客户端 slot / React 19 / theme / 会话读取 / cordis emit）经源码与 0.3.0 宿主实物核对后**均未命中**，见「未命中的表面」一节；不要在那里做无谓改动。

严重度：**功能坏**（加载成功、面板与 8 个 host 工具正常，只有 MCP 工具可见性错）。无阻断项。

## 现状

- 安装方式与版本：`C:\Users\ldy16\.dsh\profiles\desktop\package.json` → `"@lidaye114/dsh-aoci": "link:E:/test/dsh-aoci"`；bundle 列表中位于 `@deepseek-ai/dsh-desktop-host` 之前。插件自身 `package.json` / `dsh.plugin.json` 版本均为 `0.2.6`（`0.2.6` 已包含 keeper 的压缩重锚逻辑）。
- 运行配置来自 profile 的 cordis overlay（非插件默认值）：`C:\Users\ldy16\.dsh\plugins-data\aoci\applied.json` 记录
  `projectsFile = C:/Users/ldy16/Tools/aoci/repos.json`、`exe = C:/Users/ldy16/Tools/aoci/aoci.exe`（`host/index.js:114` 写出该诊断文件）。
- engines.dsh / peer：`package.json:18` 与 `dsh.plugin.json:6` 均为 `"dsh": ">=0.2.2-rc.1"`；无 `peerDependencies`，host 半只用 `node:` 内置模块（`host/index.js:9-13`）。**0.3.0-rc.2 满足该范围，不触发拒收**（与 `dsh-union-search@0.40.0`、`dsh-plugin-bridge@0.5.2` 的拒收原因不同）。
- 0.2.2-rc.5 → 0.3.0-rc.2 下的加载结果（本机实测）：
  - 插件已加载：8 个 host 工具 `aoci_projects / aoci_toggle / aoci_panel / aoci_prompt / aoci_validate / aoci_refresh / aoci_discover / aoci_init` 全部可调用；`aoci_projects` 返回 9 个项目、`binary: ok 0.2.0-rc3`、`keeper: on · readOnly: off`。
  - HTTP 路由仍被接受：`GET http://127.0.0.1:5951/aoci/api/state` 与 `/aoci/api/token` 返回 401（插件自己的守卫未拒绝，是宿主 Web 层对裸请求的鉴权），而 `/aoci/api/nope`、`/definitely-not-a-route-xyz` 返回 404 —— 说明 `webCtx.webServer.register({ kind: 'exact', path, handler })`（`host/index.js:730`）在 0.3.0 下仍注册成功，路径已进入宿主路由表。
  - 分析时的 `plugins-data/aoci/state.json` 中多数 `sessions[*].projects` 为空（后续实际运行可能已有会话绑定，核对该文件时应按当前内容判断），不能用「看不到」反证隔离正常。

## 命中的破坏点（逐条带证据）

### 1. `ctx.tools.register(tool, { when })` 的 step-time 条件被移除 → 逐会话工具隔离失效

- **指南**：`v0.2.3-alpha.2/tool-registry-roots/guide.md`
  - 该条把 `@deepseek-ai/dsh-tool-executor-native/-ptc` 改名为 `-tool-registry-native/-ptc`，`setExecutor()` / `ToolExecutor{describe,execute}` 改成 `setRoot(registry)` / `ToolRegistry{register,include,get,getAll}`，并删掉 `ctx.tools` 上的 step-time 条件机制。
  - 原文列出被移除项：``register(tool, { when })``、`resolve()`、`executable()`、`definitions()`、`schemas()`、`ResolvedToolSet`、`ToolActivationContext`、`ToolActivationError`…；`TOOL_ACTIVATION_FAILED` 不再产生。
  - 迁移步骤 3 指定替代路径：改用「一个被 `ctx.tools` include 的 `AgentToolRegistry`」，在 `agent/created`、条件输入事件、`agent-preset/selected`、以及加载时对 `ctx.agents.list()` 调 `set(agent, names)`。
- **本插件用法**：`host/index.js:258`
  ```js
  slot.disposers.set(tool.name, ctx.tools.register(toolDefinition(repo, tool), {
    when: ({ agent }) => Boolean(agent && agent.id && sessionBound(agent.id, repo.root)),
  }))
  ```
  调用链：`registerAll()`（`host/index.js:254-268`）← `enableProject()`（`host/index.js:304`，以及 tools/list 变更回调 `host/index.js:295`）。隔离语义由 `sessionBound()`（`host/index.js:161`，读 `host/bindings.js`）与 `state.sessions[*].projects` 提供。
  （另注：8 个 host 工具走的是**另一条路**——`host/index.js:648` 的 `ctx.tools.register(definition)` 无第二参，这条路径 0.3.0 仍然有效，所以 `aoci_*` 工具正常。要改的只有 per-project 那一条。）
- **0.3.0 实物核对**（源码取自 `D:\DeepSeek Harness\resources\app.asar`，只读，勿改）：
  - `dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js:477` — `register(tool) {`（单参）。
  - `dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js:594-607`（`visible(scope)`）— 继承层的注册对**所有**子 scope（每个 Agent 一个 scope）可见，只被 `restrict({deny})` 过滤。所以 plugin scope 里的无条件注册会被每个会话继承。
  - `assertToolDefinition`（`dsh-tools/lib/shared-DQyaYz78.js`，`function assertToolDefinition`）只校验 `output {schema, render}`、`timeoutMs` 为正有限数、名字非保留的 `run_code` —— 本插件的 `toolDefinition()`（`host/index.js:211-252`）全部满足，**不会抛错**。
  - 结论：多传的 `{ when }` 被忽略，注册照常成功，条件是死代码。
- **后果**：**功能坏**。
  - 任意会话都能看到并调用任意已开启项目（甚至未绑定项目）的 `mcp__<serverName>__*` 工具 —— AOCI 的 9 个 MCP 工具里有写操作（`aoci_maintain` / `aoci_update_entry` / `aoci_remove_entry`，见 `host/index.js:42`），readOnly 只按插件级 `settings.readOnly` 判断，不按会话，所以跨仓库误写是有可能的。
  - `aoci_projects` 的输出会骗人：`enabled`（`host/index.js:347`）来自会话绑定，`tools.visible`（`:351`）来自注册计数，二者在 0.3.0 下不再一致。

## 未命中的表面（已核对，不要改）

这些都是任务里点名要查的，逐条给证据，避免下一个人重做一遍：

- **客户端 slot 名与注册 API**：`conversation.input.left`、`conversation.view` 在 0.3.0-rc.2 仍然存在且仍是 `list` + `scope:session`
  （`dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js` 的 `baseComposerChildren` 含 `"conversation.input.left":{kind:'list',scope:'session'}`；`conversation.session` 的注册里 `children:{"conversation.view":{kind:'list',scope:'session'}}`）。
  `ctx.slots.inject(key, callback)` 与 `ctx.slots.register(options, component)` 签名未变（`dsh-client-ui-renderer/lib/client.js` 中 `inject(key,callback)`；`dsh-client-ui-slots/lib/client.js` 中 `register(options,component)`，`options.inject` 仍是可选成员）。本插件 `client.js:572-588` 的写法继续成立。
- **`theme-standard-prop`（`v0.2.3-alpha.2`）**：只影响「手写完整 `GlobalStandardProps` 的 TypeScript 代码」与「自己注入 `hooks.theme` 的插件」。本插件是纯 JS、`inject: (sessionId) => ({ sessionId })`（`client.js:578`、`:586`），组件也只解构 `{ sessionId }`（`client.js:141`、`:198`）。框架多传 `useTheme` 不会有影响。**顺带说明（既有设计，不是本次回归）**：面板配色硬编码在 `client.js` 的 CSS 里，不跟随明暗主题。
- **`responsive-standard-props`（`v0.2.3-alpha.2`）**：同上，只影响手写 props 与调用 `window.matchMedia` / `isMobileDevice()` 的插件；本插件两处都没有。
- **`react-19-client-runtime`（`v0.2.3-alpha.2`）**：本插件只用到 `React.createElement` / `useState` / `useEffect` 和一个错误边界类组件（`client.js:408-420`），没有 `ReactDOM.render`、`findDOMNode`、`unmountComponentAtNode`、`react-dom/test-utils`、字符串 ref、legacy context、函数组件上的 `defaultProps`/`propTypes`；`require('react')` 从共享 module table 取，不自带 React 副本。**不命中**。
- **`client-packages-dynamic-plugins`（`v0.2.3-alpha.2`）**：本插件没有 import `@deepseek-ai/dsh-client-ui-slots` / `-ui-primitives` / `-ui-dockkit`（`client.js` 只用注入的 `slots` 服务）。`package.json:70-77` 的 `dsh.client.inject: ["@deepseek-ai/dsh-client-ui-conversation"]` 用裸包名是 0.3.0 的常态（该包自己的 `dsh.client.inject` 也全用裸名）。`window.__ModuleLoader__.load({ id, factory })` 形式仍在用（`dsh-client-modules/lib/client.js` 的 registration 仍接收 `id` / `factory`，另有可选的 `meta`，本插件不提供 `meta` 也能加载）。**不命中**。
- **`factory-content-roots` / `list-item-roots` / `hoc-slot-children-outlet` / `slot-class-name-props`（均 `v0.2.3-alpha.2`）**：这些都是 DOM 结构变化（Factory 输出包一层、list slot 每项包 `[data-slot-item]`（`display:contents`）、hoc children 包 `[data-slot-children]`、去掉调用方 `className`），影响的是 `>` / `+` / `:first-child` 选择器与 `parentElement` 断言。本插件不用 Factory，CSS 全用自己的类名（`.dsh-aoci-*`、`.av-*`），不写 `[data-slot...]` 选择器和直接子代选择器。**不命中**（仍建议眼看一下 composer chip 的垂直对齐，见「要做的事」第 4 条的验收）。
- **会话数据读取**：插件**没有**用 `ctx.sessionQuery`、`ctx.sessionData`、`ctx.sessionProjections`、`sessionProjectionCache`（全库无这些标识符）。它只读 `agent.session.header.cwd`（`host/index.js:377`、`host/keeper.js:197`、`host/command.js:25-27`）和 `agent.id`。`v0.2.3-alpha.3/session-construction-data/guide.md` 明确写「Session files, **headers**, events, fork lineage fields, and stored data formats are unchanged」；0.3.0 的 `dsh-session/lib/index.js` 仍校验 header 的 `cwd` 字段。**不命中**。
- **`cordis-emit-error-isolation` / `cordis-listener-removal-snapshot`（`v0.2.3-alpha.3`）**：全库没有 `ctx.emit(`；只在 dispatch 之外注册/释放监听（`host/index.js:659-664`、`host/keeper.js:127`、`:242`），`ctx.on()` 返回的 disposer 语义未变。**不命中**。
- **`agent/pre-step` 与 `session/event`**：0.3.0 仍在用同一形状 —— `dsh-agent/lib/index.js` 里 `agentCtx.on("agent/pre-step", async ({agent,messages,signal,step,modelSelection}, next) => { const decision = await next(); if (decision.kind === "reject" ...`；`dsh-agent-loop/lib/index.js` 里 `ctx.on("session/event", (subject, event) => ...)`；`compaction/end` 仍是合法事件类型（`dsh-session/lib/index.js` 的事件类型表）。本插件 `host/keeper.js:127`、`:242` 的用法**不命中**。

## 要做的事

1. **把 per-project MCP 工具从 `ctx.tools.register(..., { when })` 换成 `AgentToolRegistry` + `ctx.tools.include()`** — 文件 `host/index.js`。
   - 在 `applyInner()` 里（`host/index.js:157` 附近，`runtime`/`liveSessions` 旁边）建一个 registry 实例，并在一个 `ctx.effect()` 里 `ctx.tools.include(registry)` 拿到 disposer；`include()` 必须放在 effect 内（它返回 disposer）。
     - 首选：`import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'`（该导出确实存在：`dsh-tools/lib/pipeline.js` 的 `export { AgentToolRegistry, NativeToolRegistry, ... }`）。
     - **保底**（因为 profile 插件能否解析 `@deepseek-ai/*` 尚未在本机验证，见「未确认」）：在 `host/` 下写一个 ~25 行的本地等价物，只要满足宿主对「被 include 的 registry」的契约即可：`register(tool)`、`include(view)`、`get(name, scope)`、`getAll(scope)`；`getAll()` 无参时必须返回全部已注册工具（`ToolsService.include()` 在 `dsh-tools/lib/index.js:531` 会用无参 `registry.getAll()` 做重名冲突检查），`getAll(agent)` / `get(name, agent)` 用 `WeakMap<agent, Set<name>>` 过滤，未 `set` 过的 agent 一律返回空。
   - 改 `registerAll()`（`host/index.js:254-268`）：把 `ctx.tools.register(toolDefinition(repo, tool), { when })` 换成把 `toolDefinition(repo, tool)` 注册进该 registry（不再传 `when`），disposer 记在 `slot.disposers` 里不变。
   - 在 `syncLiveSession(agent)`（`host/index.js:371-387`）末尾调用一次「给这个 agent 重算可见集合」：`registry.set(agent, names)`，`names` = 该会话绑定项目当前**已注册**的工具全名（`mcp__<serverName>__<tool>`）。空绑定就 `set(agent, [])`。
   - 在 `releaseLiveSession(agent)`（`host/index.js:390-395`）、`setProjectEnabled()`（`host/index.js:360-368`）、`onboard()` 的 enable 之后（`host/index.js:430`）、以及 `client.onListChanged` 的重注册回调（`host/index.js:289-297`）之后，对**所有** `ctx.agents.list()` 里的 agent 重新 `set()` 一次。
   - 顺序约束：`set()` 对未注册的名字会抛错（`AgentToolRegistry.set` 的行为），所以必须「先注册/先注销，再重算 set」；注销项目后要马上重算，否则留下过期名字。
   - 验收：项目 A（`E:\test\dsh-aoci`）绑定到会话 1、不绑定会话 2；在会话 2 的工具表里搜不到任何 `mcp__aoci_dsh_aoci__*`，会话 1 里能看到 9 个；在会话 1 用 `aoci_toggle` 关掉 A 再回来看，9 个工具当场消失（0.3.0 不需要重启 Host）；`aoci_projects` 的 `tools.visible` 仍表示「已注册的可用工具数」，会话级隔离以工具表重新生成后的结果为准。

2. **顺手修 keeper 的 compaction 重锚路径**（严重度：功能坏，但不是本次指南条目驱动，属既有缺陷；列在这里因为就在同一批代码里）。
   - 文件 `host/keeper.js:250-252` 的当前逻辑是：`const agents = scope.agents; if (!agents || typeof agents.roots !== 'function') return`，随后 `agents.roots().find(...)` 找 agent。
   - 0.3.0 的 `ctx.agents`（`dsh-agent/lib/index.js` 的 AgentRegistry）只有 `register / enter / detachEntered / emitDisposed / get / list / closeInitiators / disposeInitiators / runWithInitiator …`，**没有 `roots()`**，所以这行守卫现在总是命中并静默 return，压缩后的 `[AOCI REANCHOR]` 提醒永远发不出去。
   - 改成 `agents.list()`（存在，`dsh-agent/lib/index.js` 的 `list() { return [...this.store.values()].map((entry) => entry.agent) }`）后按 `session` 匹配即可；`agent.followup / steer / inject` 三个方法在 `dsh-agent-loop/lib/index.js` 里都还在，无需改。同时保留对 `list()` 缺失时的 `roots()` 兼容分支，避免旧宿主回归。
   - 验收：手动触发一次上下文压缩，会话里应出现 `[AOCI REANCHOR]` 用户消息（来源 `aoci-reanchor`，见 `host/keeper.js:193`）。当 `aoci_overview` 的 `governance_aligned=false` 时，keeper 的 turn 首提示也应继续正常出现。

3. **保持 `dsh.plugin.json` / `package.json` 里 engines 不变**，不要动 `"dsh": ">=0.2.2-rc.1"`——它不是拒收原因，放宽或改写反而会误导后续。

4. **客户端半不改代码**，只做一次人工验收（防止我没预见到 0.3.0 的 DOM 包裹影响布局）：
   - 打开 Web 客户端 → composer 左侧出现 `AOCI  n of m` chip（`client.js:157-177`），点开有项目列表和面板链接；
   - 会话顶部视图 tab 里有 `AOCI`（`client.js:581-587`，label 走 `resolveSlotLabel`），点进去整页渲染、`中/EN` 切换可用；
   - 检查 chip 与周边控件的垂直对齐（list slot 每项现在被 `[data-slot-item]` 包一层，虽然 `display:contents` 不给盒子，但 `:last-child`/`:empty` 类规则会变）。

## 不要做的事

- 不要改 `D:\DeepSeek Harness\resources\**` 里的打包代码；那是宿主，改了不起作用还会被升级覆盖。
- 不要用 `engines` 例外/豁免（exemption）绕过任何问题——本插件本来就没有被拒收。
- 不要把「把所有 `mcp__*` 工具无条件注册」当成修复方案：那正是当前 `{ when }` 被忽略后的现状，等同于让所有会话共享所有仓库的 AOCI 写工具。
- 不要在客户端半去接 `useTheme` / `useMediaQuery` / `useDocumentPortal`：本插件没有手写 `GlobalStandardProps`，也不需要主题化；加了只是噪音。
- 不要顺手把 8 个 host 工具（`host/index.js:648`）也搬进 `AgentToolRegistry`：它们本来就该对所有会话可见，`ctx.tools.register(definition)` 这条路径在 0.3.0 有效。
- 不要改 `client.js` 的 `window.__ModuleLoader__.load({ id, factory })` 形式或 `return { inject: ['slots'], apply }`：0.3.0 的加载器仍接受这种形状。
- 不要改 `cordis.patch.yml`（现在是空数组，注释写明是为防重复挂载）与 `webServer.register({ kind: 'exact', ... })` 调用。

## 未确认

- **profile 插件能否 `import` `@deepseek-ai/dsh-tools/pipeline`**：`host/toolkit.js:3` 的注释断言「profile plugin 由普通 Node 解析加载，import 不到 `@deepseek-ai/dsh-tools`」，这是普通 Node `createRequire` 的结果；但 0.3.0 的 dsh-app-boot 会给 profile 插件安装模块解析拦截层，且宿主文档允许 profile 包引用 `@deepseek-ai/*`（例如 `dsh-plan-mode`/`dsh-tool-web` 都直接 import `AgentToolRegistry`）。因此实现时优先尝试动态 import 宿主 `AgentToolRegistry`，失败再回退到本地等价物（见第 1 条）。验证方式是装载日志中 `v0.3.0` 下 `aoci_projects` 仍正常、`tools.include()` 生效，或直接运行 `node -e "import('@deepseek-ai/dsh-tools/pipeline')"` 在宿主解析器下不可行时以运行时日志为准。
- **`host/http-util.js` 那套 401 是不是 0.3.0 新增的宿主鉴权**：本机 `/aoci/api/token`（插件里登记为免 token，`host/index.js:733` 传 `{ token: false }`）仍回 401，且响应体为空——说明 401 出在宿主的 Web 层、在插件 handler 之前。升级指南里没有任何 webServer 鉴权条目（只有范围外更早的 `v0.2.1-rc.2/webserver-index-peer`），所以判为「既有行为，未确认是否变过」。**判断依据**：浏览器里 chip 能读到数据（带同源 cookie）即视为正常；如果 chip 报 `token route HTTP 401`，就把这一条升级为破坏点。
- **`agents.roots()` 在 0.2.2-rc.5 是否存在**：本机没有 0.2.2 的宿主源码，无法证明它是这次升级被删的，还是从来就没配对（旧代码守卫 `typeof agents.roots !== 'function'` 可能一直为真）。所以第 2 条按「附带发现」处理，没算进本次升级破坏点；但 0.3.0 的 AgentRegistry 确实只提供 `list()` / `get()`。
- **`ctx.slots.register` 的 `order` 在 list slot 里是否仍按数值排序**：0.3.0 只加了 item 包裹，没找到 order 语义变化的证据；`client.js:576` / `:584` 的 `order: 87` / `30` 沿用即可，实测顺序不对再查。
- **样式隔离（package style isolation）是否会把 `client.js` 注入的 `<style>` 作用域限制**：`slot-class-name-props` 提到隔离对 Factory 内容生效；本插件把样式插到 `document.head`（`client.js:566-570`），不用 Factory，理论上不受影响，但没实测过隔离开启的组合。

## 参考

指南（本机已抽出，纯文本）：

- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\tool-registry-roots\guide.md` ← **唯一命中项**
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\client-packages-dynamic-plugins\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\react-19-client-runtime\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\theme-standard-prop\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\responsive-standard-props\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\factory-content-roots\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\list-item-roots\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\hoc-slot-children-outlet\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\slot-class-name-props\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\conversation-focus-kinds\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.3\session-construction-data\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.3\session-data-package\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.3\cordis-emit-error-isolation\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.3\cordis-listener-removal-snapshot\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.3\session-panel-indicator-removed\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.4\session-state-map\guide.md`

宿主实物（只读核对用；`app.asar` 是单文件归档，普通 Node 需自行解头部才能读到内部路径）：

- `D:\DeepSeek Harness\resources\app.asar` → `dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js`（`register(tool)` 在 477 行；`include()` 在 527 行；`visible()` 在 594 行）
- 同上 → `dsh-tools/lib/shared-DQyaYz78.js`（`assertToolDefinition`、`AgentToolRegistry` 在 `lib/types/agent-tools.js` 区段）
- 同上 → `dsh-tools/lib/pipeline.js`（`export { AgentToolRegistry, NativeToolRegistry, ... }`）
- 同上 → `dsh-client-ui-conversation/lib/client.js`（`conversation.input.left` / `conversation.view` 声明；`viewTabs()`）
- 同上 → `dsh-client-ui-renderer/lib/client.js`（`slots.inject(key, callback)`）
- 同上 → `dsh-client-ui-slots/lib/client.js`（`register(options, component)`）
- 同上 → `dsh-agent/lib/index.js`（`agent/pre-step` 监听形状；AgentService 方法表无 `roots()`）
- 同上 → `dsh-agent-loop/lib/index.js`（`followup` / `steer` / `inject`；`session/event`）
- 同上 → `dsh-session/lib/index.js`（header `cwd` 校验；`compaction/end` 事件类型）

本机运行证据：

- `C:\Users\ldy16\.dsh\plugins-data\aoci\applied.json`（生效的 config）
- `C:\Users\ldy16\.dsh\plugins-data\aoci\state.json`（会话绑定表；分析时多数 `sessions[*].projects` 为空，后续可能变化）
- `C:\Users\ldy16\Tools\aoci\repos.json`（9 个项目 + port/entryPort）
- `C:\Users\ldy16\.dsh\profiles\desktop\package.json`（`link:` 装法 + bundle 列表）
