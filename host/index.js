// dsh-aoci — Host half: one runtime switch per AOCI project, plus the cognition helpers built on top
// of it (prompt generator, local FRAS validation, incremental refresh, discovery, one-shot onboard,
// and a turn-start drift keeper).
//
// Each project in repos.json gets its own `aoci.exe --repo <root> mcp` child. A Session binds the
// projects it wants; only those projects' 9 tools become visible for that Session's steps, so two
// Sessions never inherit each other's AOCI context. The child stays alive while any live Session is
// bound to the project, and stops when the last bound Session goes away.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createAociClient } from './mcp-client.js'
import { createHttpAuth, guarded, readJsonBody, sendJson } from './http-util.js'
import { defineTool } from './toolkit.js'
import { sanitizedEnv } from './env.js'
import { verifyBinary, installHint, resolveExecutable } from './binary.js'
import { runAoci, tail } from './aoci-cli.js'
import { validateEntryText, humanizeAociError } from './entry-validate.js'
import { bootstrapPrompt } from './prompt.js'
import { buildRefreshPlan, isGitRepo } from './refresh.js'
import { persistOversized, resultText, TOOL_RESULT_LIMIT } from './persist.js'
import { discoverWorkspaces, readProject } from './discovery.js'
import { installKeeper } from './keeper.js'
import { collectCognition } from './cognition.js'
import { readAssets, readAssetText, saveAsset, restoreAsset } from './assets.js'
import { installAociCommand } from './command.js'
import { installSystemPrompt } from './system-prompt.js'
import { GLOBAL_SESSION, normalizeBindingState, projectsOfSession, isSessionBound, bindProject, countBoundSessions, matchProjectByCwd } from './bindings.js'

const HOME = process.env.USERPROFILE || process.env.HOME || os.homedir()
const DSH_HOME = process.env.DSH_HOME && process.env.DSH_HOME.trim() ? path.resolve(process.env.DSH_HOME.trim()) : path.join(HOME, '.dsh')
const INSTALL_ROOT = path.join(DSH_HOME, 'plugins-data', 'aoci')
const STATE_FILE = process.env.DSH_AOCI_STATE_FILE || path.join(INSTALL_ROOT, 'state.json')
const TOKEN_FILE = path.join(INSTALL_ROOT, 'http.token')

const DEFAULT_CONFIG = path.join(INSTALL_ROOT, 'repos.json')
const DEFAULT_EXE = 'aoci'

/** AOCI tools that write the formal cognition; blocked when readOnly is on. */
const WRITE_TOOLS = new Set(['aoci_maintain', 'aoci_update_entry', 'aoci_remove_entry'])

const readJsonFile = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback } }

/**
 * Local AgentToolRegistry-compatible registry (register/include/get/getAll/set).
 * DSH 0.3.0+ includes it via ctx.tools.include(); profiles resolve no @deepseek-ai/* packages directly.
 */
function makeAgentToolRegistry() {
  const entries = new Map()
  const added = new WeakMap()
  const registry = {
    register(tool) {
      if (!tool || typeof tool.name !== 'string' || tool.name === '') throw new Error('tool definition needs a name')
      if (entries.has(tool.name)) throw new Error(`tool "${tool.name}" is already registered`)
      entries.set(tool.name, tool)
      return () => { if (entries.get(tool.name) === tool) entries.delete(tool.name) }
    },
    include() { return () => {} },
    get(name, scope) {
      if (scope !== undefined && added.get(scope)?.has(name) !== true) return undefined
      return entries.get(name)
    },
    getAll(scope) {
      const all = [...entries.values()]
      if (scope === undefined) return all
      const names = added.get(scope)
      return names === undefined ? [] : all.filter((tool) => names.has(tool.name))
    },
    set(agent, names) {
      const unknown = names.filter((name) => !entries.has(name))
      if (unknown.length > 0) throw new Error(`cannot add unregistered tool(s) ${unknown.map((name) => `"${name}"`).join(', ')} to an Agent`)
      added.set(agent, new Set(names))
    },
  }
  return registry
}
const writeJsonFile = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

/** repos.json is shared with the panel scripts: { port, entryPort, repos: [{root, serverName, primary}] } */
export function readProjects(file) {
  const raw = readJsonFile(file, null)
  if (!raw || !Array.isArray(raw.repos)) return { port: 9360, entryPort: 9361, repos: [] }
  return {
    port: Number(raw.port) || 9360,
    entryPort: Number(raw.entryPort) || 9361,
    repos: raw.repos
      .filter((r) => r && typeof r.root === 'string' && r.root.trim())
      .map((r) => ({ root: path.resolve(r.root), serverName: String(r.serverName || '').trim(), primary: r.primary === true }))
      .filter((r) => r.serverName),
  }
}

const portOpen = (port) => new Promise((resolve) => {
  const socket = net.connect({ host: '127.0.0.1', port })
  const done = (ok) => { socket.removeAllListeners(); socket.destroy(); resolve(ok) }
  socket.setTimeout(1200)
  socket.once('connect', () => done(true))
  socket.once('timeout', () => done(false))
  socket.once('error', () => done(false))
})

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// DSH's tool registry accepts only a JSON-schema subset: type/oneOf/properties/required/
// additionalProperties/items/enum/const plus annotations. aoci's own inputSchema uses anyOf
// (nullable) and pattern, which the registry rejects — so re-shape the schema before registering.
// Nothing here changes how a tool is called; it only drops validation detail the registry cannot carry.
const SCHEMA_KEYS = ['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description', 'title', 'default', 'examples']
export function sanitizeSchema(input) {
  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk)
    if (!node || typeof node !== 'object') return node
    let src = node
    if (Array.isArray(node.anyOf)) {
      const branches = node.anyOf.filter((branch) => !(branch && branch.type === 'null'))
      src = branches.length === 1 ? { ...node, ...branches[0] } : { ...node }
      delete src.anyOf
    }
    const out = {}
    for (const key of SCHEMA_KEYS) if (Object.hasOwn(src, key)) out[key] = src[key]
    if (out.properties && typeof out.properties === 'object') {
      const properties = {}
      for (const [key, value] of Object.entries(out.properties)) properties[key] = walk(value)
      out.properties = properties
    }
    if (out.items !== undefined) out.items = Array.isArray(out.items) ? out.items.map(walk) : walk(out.items)
    if (out.additionalProperties && typeof out.additionalProperties === 'object') out.additionalProperties = walk(out.additionalProperties)
    if (!out.type && out.properties) out.type = 'object'
    return out
  }
  const result = walk(input)
  if (!result || typeof result !== 'object' || result.type !== 'object') return { type: 'object', properties: {} }
  return result
}

// cordis: `ctx.tools` is only readable inside a fiber that declared the injection. Without this the
// first ctx.effect() throws "cannot get property \"tools\" without inject".
export const inject = ['tools']

export function apply(ctx, config) {
  const raw = config || {}
  const diag = (name, value) => { try { writeJsonFile(path.join(INSTALL_ROOT, name), value) } catch { /* ignore */ } }
  diag('applied.json', { at: new Date().toISOString(), version: '0.2.7', config: raw })
  try {
    return applyInner(ctx, raw, diag)
  } catch (error) {
    diag('last-error.txt', { at: new Date().toISOString(), error: String(error && error.stack ? error.stack : error) })
    throw error
  }
}

function applyInner(ctx, raw, diag) {
  const settings = {
    projectsFile: typeof raw.projectsFile === 'string' && raw.projectsFile.trim() ? raw.projectsFile : DEFAULT_CONFIG,
    exe: typeof raw.exe === 'string' && raw.exe.trim() ? raw.exe : DEFAULT_EXE,    callTimeoutMs: Number.isFinite(raw.callTimeoutMs) ? Math.max(5000, Math.trunc(raw.callTimeoutMs)) : 600_000,
    trustedHosts: Array.isArray(raw.trustedHosts) ? raw.trustedHosts : [],
    defaultEnabled: raw.defaultEnabled === true,
    autoBindByCwd: raw.autoBindByCwd !== false,
    readOnly: raw.readOnly === true,
    promptSection: raw.promptSection === true,
    minAociVersion: typeof raw.minAociVersion === 'string' ? raw.minAociVersion : '0.1.0-rc21',
    binarySha256: typeof raw.binarySha256 === 'string' ? raw.binarySha256.trim() : '',
    envPassthrough: Array.isArray(raw.envPassthrough) ? raw.envPassthrough : [],
    keeper: {
      enabled: !(raw.keeper && raw.keeper.enabled === false),
      receipt: !(raw.keeper && raw.keeper.receipt === false),
      refreshIntervalMs: raw.keeper && Number.isFinite(raw.keeper.refreshIntervalMs) ? raw.keeper.refreshIntervalMs : 120000,
      reminderCooldownMs: raw.keeper && Number.isFinite(raw.keeper.reminderCooldownMs) ? raw.keeper.reminderCooldownMs : 600000,
      minFindings: raw.keeper && Number.isFinite(raw.keeper.minFindings) ? raw.keeper.minFindings : 1,
      reanchor: {
        enabled: !(raw.keeper && raw.keeper.reanchor && raw.keeper.reanchor.enabled === false),
        auto: !(raw.keeper && raw.keeper.reanchor && raw.keeper.reanchor.auto === false),
        manual: !(raw.keeper && raw.keeper.reanchor && raw.keeper.reanchor.manual === false),
        reportOn: raw.keeper && raw.keeper.reanchor && ['manual', 'always', 'off'].includes(raw.keeper.reanchor.reportOn) ? raw.keeper.reanchor.reportOn : 'manual',
        cooldownMs: raw.keeper && raw.keeper.reanchor && Number.isFinite(raw.keeper.reanchor.cooldownMs) ? Math.max(0, raw.keeper.reanchor.cooldownMs) : 10000,
        maxPerTurn: raw.keeper && raw.keeper.reanchor && Number.isFinite(raw.keeper.reanchor.maxPerTurn) ? Math.max(0, Math.trunc(raw.keeper.reanchor.maxPerTurn)) : 1,
      },
    },
  }
  // A bare `aoci` is resolved through PATH once; every child call reuses the absolute path.
  settings.exe = resolveExecutable(settings.exe)

  let projects = readProjects(settings.projectsFile)
  const reloadProjects = () => { projects = readProjects(settings.projectsFile); return projects }
  const state = normalizeBindingState(readJsonFile(STATE_FILE, {}))
  const runtime = new Map() // root -> { client, tools, disposers, visible, total, lastError, serverVersion, busy }
  const liveSessions = new Set([GLOBAL_SESSION])
  // DSH 0.3.0+ routes tool visibility through an included AgentToolRegistry; 0.2.x keeps the
  // removed `register(tool, { when })` gate instead, so both host generations stay supported.
  const supportsScopedRegistry = Boolean(ctx.tools && typeof ctx.tools.include === 'function')
  const toolRegistry = makeAgentToolRegistry()
  if (supportsScopedRegistry) {
    try {
      ctx.tools.include(toolRegistry)
    } catch (error) {
      console.error(`[dsh-aoci] cannot include AgentToolRegistry: ${String(error?.message || error)}`)
    }
  }

  let agentsRef = null
  const captureAgents = (scope) => {
    if (scope && !agentsRef) agentsRef = scope.agents || null
  }
  const liveAgents = () => {
    const agents = agentsRef || ctx.agents || null
    try {
      if (agents && typeof agents.list === 'function') return agents.list()
      if (agents && typeof agents.roots === 'function') return agents.roots()
    } catch { /* no agents service */ }
    return []
  }
  const boundNamesFor = (sessionId) => {
    const names = []
    for (const repo of projects.repos) {
      if (!sessionBound(sessionId, repo.root)) continue
      const slot = runtime.get(repo.root)
      if (!slot || !slot.client) continue
      for (const name of slot.globalNames || []) names.push(name)
    }
    return names
  }

  const refreshToolVisibility = () => {
    if (!supportsScopedRegistry) return
    const agents = liveAgents()
    if (agents.length === 0) return
    const known = new Set(toolRegistry.getAll().map((tool) => tool.name))
    for (const agent of agents) {
      const sessionId = agent && typeof agent.id === 'string' ? agent.id : undefined
      if (!sessionId) continue
      try {
        toolRegistry.set(agent, boundNamesFor(sessionId).filter((name) => known.has(name)))
      } catch (error) {
        console.error(`[dsh-aoci] cannot set Agent tool visibility: ${String(error?.message || error)}`)
      }
    }
  }

  const sessionProjects = (sessionId) => new Set(projectsOfSession(state, sessionId))
  const sessionBound = (sessionId, root) => isSessionBound(state, sessionId, root)
  const boundSessionsOf = (root) => countBoundSessions(state, root)
  const liveBoundSessionsOf = (root) => countBoundSessions(state, root, [...liveSessions])
  const persistBinding = (sessionId, root, enabled) => {
    bindProject(state, sessionId, root, enabled)
    writeJsonFile(STATE_FILE, state)
  }

  // ---- binary verification (A2) -------------------------------------------------------------
  let binCache = { at: 0, res: null }
  const getBinary = async () => {
    if (binCache.res && Date.now() - binCache.at < 60_000) return binCache.res
    const res = await verifyBinary(settings.exe, { expectedSha256: settings.binarySha256 || undefined, minVersion: settings.minAociVersion || undefined, stateDir: INSTALL_ROOT })
      .catch((error) => ({ ok: false, path: settings.exe, reason: String(error && error.message ? error.message : error) }))
    binCache = { at: Date.now(), res }
    return res
  }

  // ---- governance snapshot (for the cognition view), cached 60s per repo -------------------
  const govCache = new Map()
  const getGovernance = async (root) => {
    const entry = govCache.get(root)
    if (entry && Date.now() - entry.at < 60_000) return entry.val
    const out = await runAoci([settings.exe, '--repo', root, 'check', '--json'], { cwd: root, timeoutMs: 30_000, env: settings.envPassthrough }).catch(() => null)
    let val = null
    try {
      const parsed = out && out.stdout ? JSON.parse(out.stdout) : null
      // `check --json` nests the governance facts under `.governance`; that object is what the
      // cognition view reads (code_source_count / budget / code_drift / …).
      val = parsed && parsed.governance ? parsed.governance : parsed
    } catch { val = null }
    govCache.set(root, { at: Date.now(), val })
    return val
  }

  const entryFor = (root) => {
    let slot = runtime.get(root)
    if (!slot) {
      slot = { client: null, tools: [], disposers: new Map(), visible: 0, total: 0, globalNames: [], lastError: null, serverVersion: null, busy: false }
      runtime.set(root, slot)
    }
    return slot
  }

  const disposeTools = (slot) => {
    for (const dispose of slot.disposers.values()) { try { dispose?.() } catch { /* keep going */ } }
    slot.disposers.clear()
    slot.visible = 0
    refreshToolVisibility()
  }

  const toolDefinition = (repo, tool) => {
    const schema = tool.inputSchema && typeof tool.inputSchema === 'object' && tool.inputSchema.type === 'object'
      ? sanitizeSchema(tool.inputSchema)
      : { type: 'object', properties: {} }
    const readOnly = tool.annotations && tool.annotations.readOnlyHint === true
    const name = `mcp__${repo.serverName}__${tool.name}`
    return {
      name,
      description: `${tool.description || tool.name}${readOnly ? ' (read-only)' : ''} [aoci: ${repo.root}]`,
      parameters: schema,
      timeoutMs: settings.callTimeoutMs,
      output: {
        schema: { type: 'object' },
        render: (_args, value) => {
          const blocks = []
          if (value && Array.isArray(value.content)) {
            for (const block of value.content) if (block && block.type === 'text' && typeof block.text === 'string') blocks.push({ type: 'text', text: block.text })
          }
          if (blocks.length === 0) blocks.push({ type: 'text', text: '(aoci returned no output)' })
          if (value && value.ok === false) blocks.unshift({ type: 'text', text: `aoci ${tool.name} failed:` })
          return blocks
        },
      },
      async execute(args, exec) {
        const slot = runtime.get(repo.root)
        if (!slot || !slot.client) throw new Error(`aoci for ${repo.root} is switched off; turn it on with aoci_toggle, then retry`)
        if (settings.readOnly && WRITE_TOOLS.has(tool.name)) {
          return { ok: false, content: [{ type: 'text', text: `只读模式：已禁止 ${tool.name}（写操作）。关闭 readOnly 后重试。` }] }
        }
        const res = await slot.client.callTool(tool.name, args && typeof args === 'object' ? args : {}, { signal: exec?.signal, timeoutMs: settings.callTimeoutMs })
        // B7: an oversized result would blow the per-call budget; persist it and hand back a pointer.
        try {
          const rawText = resultText(res)
          if (rawText.length > TOOL_RESULT_LIMIT) {
            const pointer = persistOversized(INSTALL_ROOT, repo.serverName, tool.name, rawText)
            return { ok: res.ok, content: [{ type: 'text', text: pointer }] }
          }
        } catch { /* fall through to raw result */ }
        return res
      },
    }
  }

  const registerAll = (repo, slot) => {
    let visible = 0
    const registered = []
    for (const tool of slot.tools) {
      try {
        const definition = toolDefinition(repo, tool)
        const dispose = supportsScopedRegistry
          ? toolRegistry.register(definition)
          : ctx.tools.register(definition, {
            when: ({ agent }) => Boolean(agent && agent.id && sessionBound(agent.id, repo.root)),
          })
        slot.disposers.set(tool.name, dispose)
        registered.push(`mcp__${repo.serverName}__${tool.name}`)
        visible += 1
      } catch (error) {
        console.error(`[dsh-aoci] cannot register mcp__${repo.serverName}__${tool.name}: ${String(error?.message || error)}`)
      }
    }
    slot.globalNames = registered
    slot.visible = visible
    slot.total = slot.tools.length
    refreshToolVisibility()
  }

  const enableProject = async (repo) => {
    const slot = entryFor(repo.root)
    if (slot.busy) return slot
    if (slot.client) return slot
    slot.busy = true
    try {
      const bin = await getBinary()
      if (!bin.ok) {
        slot.lastError = '二进制约验失败：' + (bin.reason || '未知原因')
        console.error(`[dsh-aoci] ${repo.serverName} not started: ${slot.lastError}`)
        return slot
      }
      const client = createAociClient({
        cli: settings.exe,
        argv: ['--repo', repo.root, 'mcp'],
        cwd: repo.root,
        callTimeoutMs: settings.callTimeoutMs,
        env: sanitizedEnv(settings.envPassthrough),
      })
      client.onListChanged(() => {
        client.listTools().then((tools) => {
          const live = runtime.get(repo.root)
          if (!live || !live.client) return
          disposeTools(live)
          live.tools = tools
          registerAll(repo, live)
        }).catch((error) => { const live = runtime.get(repo.root); if (live) live.lastError = String(error?.message || error) })
      })
      client.onDown((reason) => { const live = runtime.get(repo.root); if (live) live.lastError = reason })
      await client.start()
      slot.client = client
      slot.serverVersion = client.state.serverVersion
      slot.tools = await client.listTools()
      slot.lastError = null
      registerAll(repo, slot)
      console.error(`[dsh-aoci] ${repo.serverName} on: ${repo.root} (${slot.total} tools)`)
    } catch (error) {
      slot.lastError = String(error?.message || error)
      console.error(`[dsh-aoci] ${repo.serverName} failed to start: ${slot.lastError}`)
    } finally {
      slot.busy = false
    }
    return slot
  }

  const disableProject = (repo) => {
    const slot = runtime.get(repo.root)
    if (!slot) return
    disposeTools(slot)
    const client = slot.client
    slot.client = null
    slot.tools = []
    slot.total = 0
    if (client) { try { client.stop() } catch { /* gone */ } }
    console.error(`[dsh-aoci] ${repo.serverName} off: ${repo.root}`)
  }

  const findProject = (rootOrName) => {
    if (typeof rootOrName !== 'string' || rootOrName.trim() === '') return undefined
    const raw = rootOrName.trim()
    return projects.repos.find((r) => r.root === raw)
      || projects.repos.find((r) => r.serverName === raw)
      || projects.repos.find((r) => path.basename(r.root).toLowerCase() === raw.toLowerCase())
      || projects.repos.find((r) => r.root === path.resolve(raw))
  }

  const stateReport = async (sessionId = GLOBAL_SESSION) => {
    const bin = await getBinary()
    const active = sessionId || GLOBAL_SESSION
    return {
      ok: true,
      sessionId: active,
      binary: { path: settings.exe, ok: bin.ok, version: bin.version || null, sha256: bin.sha256 ? bin.sha256.slice(0, 16) + '…' : null, reason: bin.reason || null },
      readOnly: settings.readOnly,
      keeper: settings.keeper.enabled,
      projects: projects.repos.map((repo) => {
        const slot = runtime.get(repo.root)
        return {
          root: repo.root,
          name: path.basename(repo.root),
          serverName: repo.serverName,
          primary: repo.primary,
          enabled: sessionBound(active, repo.root),
          running: Boolean(slot && slot.client),
          boundSessions: boundSessionsOf(repo.root),
          liveSessions: liveBoundSessionsOf(repo.root),
          tools: { visible: slot ? slot.visible : 0, total: slot ? slot.total : 0 },
          lastError: slot ? slot.lastError : null,
          serverVersion: slot ? slot.serverVersion : null,
        }
      }),
      panel: { entry: `http://127.0.0.1:${projects.entryPort}/` },
    }
  }

  const setProjectEnabled = async (rootOrName, enabled, sessionId = GLOBAL_SESSION) => {
    const repo = findProject(rootOrName)
    if (!repo) throw new Error(`unknown project: ${rootOrName}`)
    const active = sessionId || GLOBAL_SESSION
    persistBinding(active, repo.root, enabled)
    if (enabled) {
      await enableProject(repo)
    } else if (liveBoundSessionsOf(repo.root) === 0) disableProject(repo)
    refreshToolVisibility()
    return stateReport(active)
  }

  /** Initialize a freshly created or resumed Session: restore its bindings or auto-bind its cwd. */
  const syncLiveSession = (agent) => {
    const sessionId = agent && typeof agent.id === 'string' ? agent.id : undefined
    if (!sessionId) return
    liveSessions.add(sessionId)
    const exists = state.sessions[sessionId] && Array.isArray(state.sessions[sessionId].projects)
    if (!exists) {
      const cwd = agent.session && agent.session.header ? agent.session.header.cwd : undefined
      const match = settings.autoBindByCwd ? matchProjectByCwd(projects.repos, cwd) : undefined
      const initial = match ? [match.root] : (settings.defaultEnabled ? projects.repos.map((r) => r.root) : [])
      state.sessions[sessionId] = { projects: initial, updatedAt: new Date().toISOString() }
      writeJsonFile(STATE_FILE, state)
    }
    for (const root of projectsOfSession(state, sessionId)) {
      const repo = projects.repos.find((r) => r.root === root)
      if (repo) enableProject(repo).catch(() => {})
    }
    const names = boundNamesFor(sessionId)
    if (supportsScopedRegistry) {
      try {
        const known = new Set(toolRegistry.getAll().map((tool) => tool.name))
        toolRegistry.set(agent, names.filter((name) => known.has(name)))
      } catch (error) {
        console.error(`[dsh-aoci] cannot set Agent tool visibility: ${String(error?.message || error)}`)
      }
    }
    refreshToolVisibility()
  }

  /** Drop one Session from the live set; stop any project no remaining live Session uses. */
  const releaseLiveSession = (agent) => {
    const sessionId = agent && typeof agent.id === 'string' ? agent.id : undefined
    if (!sessionId) return
    liveSessions.delete(sessionId)
    for (const repo of projects.repos) if (liveBoundSessionsOf(repo.root) === 0) disableProject(repo)
    refreshToolVisibility()
  }

  // ---- host tools -------------------------------------------------------------------------
  // Every registered tool must declare output { schema, render } — the registry rejects one without it.
  const textOutput = (render) => ({ schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: render(value) }] })

  /** Onboard one repository end-to-end: init/scan, register in repos.json, switch on live. */
  const onboard = async (root, opts = {}) => {
    const steps = []
    try { if (!fs.statSync(root).isDirectory()) throw new Error('not a directory') } catch { return { ok: false, error: '目录不存在：' + root, steps } }
    const bin = await getBinary()
    steps.push({ step: 'binary', ok: bin.ok, detail: bin.ok ? (bin.version || 'ok') : (bin.reason || '') })
    if (!bin.ok) return { ok: false, error: '二进制不可用', steps }
    if (!fs.existsSync(path.join(root, 'aoci.txt'))) {
      const init = await runAoci([settings.exe, '--repo', root, 'init'], { cwd: root, timeoutMs: 120000, env: settings.envPassthrough })
      steps.push({ step: 'init', ok: init.ok, detail: tail(init) })
      if (!init.ok) return { ok: false, error: humanizeAociError('init 失败: ' + (tail(init) || '')), steps }
    } else steps.push({ step: 'init', ok: true, detail: '已存在 aoci.txt' })
    const hasBaseline = fs.existsSync(path.join(root, '.aoci', 'baseline.json'))
    if (opts.scan !== false && !hasBaseline) {
      const sc = await runAoci([settings.exe, '--repo', root, 'scan'], { cwd: root, timeoutMs: 300000, env: settings.envPassthrough })
      const already = /baseline|already/i.test((sc.stderr || '') + (sc.stdout || ''))
      steps.push({ step: 'scan', ok: sc.ok || already, detail: tail(sc) })
      if (!sc.ok && !already) return { ok: false, error: humanizeAociError('scan 失败: ' + (tail(sc) || '')), steps }
    } else steps.push({ step: 'scan', ok: true, detail: hasBaseline ? '已有基线' : '已跳过' })
    let repo = projects.repos.find((r) => r.root.toLowerCase() === String(root).toLowerCase())
    if (!repo) {
      const serverName = uniqueServerName(root)
      appendRepo({ root, serverName, primary: false })
      reloadProjects()
      repo = projects.repos.find((r) => r.root.toLowerCase() === String(root).toLowerCase())
      steps.push({ step: 'register', ok: true, detail: 'serverName=' + serverName })
    } else steps.push({ step: 'register', ok: true, detail: '已在 repos.json（' + repo.serverName + '）' })
    const sessionId = opts.sessionId || GLOBAL_SESSION
    persistBinding(sessionId, repo.root, true)
    const slot = await enableProject(repo)
    refreshToolVisibility()
    steps.push({ step: 'enable', ok: Boolean(slot.client), detail: slot.client ? `${slot.visible}/${slot.total} tools` : (slot.lastError || '') })
    const tools = slot.client ? slot.tools.map((t) => t.name) : []
    const header = await readProject(path.join(root, 'aoci.txt')).catch(() => null)
    return { ok: Boolean(slot.client), path: root, title: path.basename(root), serverName: repo.serverName, steps, bootstrapPrompt: bootstrapPrompt({ title: path.basename(root), path: root, serverName: repo.serverName, tools, project: header }) }
  }

  const renderProjects = (v) => {
    const rows = (v && Array.isArray(v.projects) ? v.projects : []).map((p) => {
      const s = p.enabled ? 'on ' : 'off'
      const count = p.enabled ? `${p.tools.visible}/${p.tools.total}` : '—'
      return `  ${s}  ${p.name.padEnd(22)} ${count}${p.lastError ? `  (${p.lastError})` : ''}`
    })
    const bin = v && v.binary ? `binary: ${v.binary.ok ? 'ok' : 'FAIL'}${v.binary.version ? ' ' + v.binary.version : ''}${v.binary.reason ? ' — ' + v.binary.reason : ''}` : ''
    return ['AOCI projects', ...rows, bin, `keeper: ${v.keeper ? 'on' : 'off'} · readOnly: ${v.readOnly ? 'on' : 'off'}`, `panel: ${v && v.panel ? v.panel.entry : '?'}`].join('\n')
  }

  const projectsTool = defineTool({
    name: 'aoci_projects',
    description: 'List AOCI projects visible to this Session, their per-Session switch state, tool counts, binary verification, keeper/readOnly state, and the panel address.',
    parameters: { type: 'object', properties: {} },
    output: textOutput(renderProjects),
    async execute(_args, exec) {
      if (exec && exec.agent) syncLiveSession(exec.agent)
      return stateReport(exec && exec.agent ? exec.agent.id : GLOBAL_SESSION)
    },
  })

  const toggleTool = defineTool({
    name: 'aoci_toggle',
    description: 'Switch one AOCI project on or off for the current Session only. Off disposes its tools for this Session; the process stops when no live Session uses the project. Accepts the folder name, serverName, or absolute root.',
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project folder name, serverName, or absolute root' },
        on: { type: 'boolean', description: 'true to bind this Session to the project, false to unbind it' },
        sessionId: { type: 'string', description: 'Optional Session id when calling outside an Agent; ignored inside a Session' },
      },
      required: ['project', 'on'],
    },
    output: textOutput((v) => (v.projects || []).map((p) => `  ${p.enabled ? 'on ' : 'off'}  ${p.name.padEnd(22)} ${p.enabled ? `${p.tools.visible}/${p.tools.total}` : '—'}${p.lastError ? '  (' + p.lastError + ')' : ''}`).join('\n')),
    async execute(args, exec) {
      const sessionId = exec && exec.agent && exec.agent.id ? exec.agent.id : (typeof args.sessionId === 'string' && args.sessionId ? args.sessionId : GLOBAL_SESSION)
      if (exec && exec.agent) syncLiveSession(exec.agent)
      return setProjectEnabled(args.project, args.on === true, sessionId)
    },
  })

  const panelTool = defineTool({
    name: 'aoci_panel',
    description: 'Make sure the AOCI status panel is running and return the stable entry address to open.',
    parameters: { type: 'object', properties: {} },
    output: textOutput((v) => `AOCI panel: ${v.entry} (panel ${v.panelOpen ? 'up' : 'down'}, entry ${v.redirectOpen ? 'up' : 'down'})`),
    async execute() {
      if (!(await portOpen(projects.entryPort))) {
        if (!(await portOpen(projects.port))) {
          const args = ['--repo', (projects.repos.find((r) => r.primary) || projects.repos[0] || {}).root || '', 'ui', '--detach', '--port', String(projects.port)]
          for (const repo of projects.repos.filter((r) => !(r.primary))) args.push('--also', repo.root)
          try { spawn(settings.exe, args, { detached: true, stdio: 'ignore', windowsHide: true, env: sanitizedEnv(settings.envPassthrough) }).unref() } catch { /* reported below */ }
          for (let i = 0; i < 30 && !(await portOpen(projects.port)); i += 1) await sleep(500)
        }
      }
      return { ok: true, entry: `http://127.0.0.1:${projects.entryPort}/`, panelOpen: await portOpen(projects.port), redirectOpen: await portOpen(projects.entryPort), note: 'Open the entry address; it redirects to the current panel token.' }
    },
  })

  const promptTool = defineTool({
    name: 'aoci_prompt',
    description: 'Generate a paste-ready bootstrap prompt that teaches another session to use a project’s AOCI index (tool prefix + root self-check + entry contract). Use this to onboard a session you are about to hand off to.',
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project folder name, serverName, or absolute root' },
      },
      required: ['project'],
    },
    output: textOutput((v) => v.ok ? v.prompt : `生成失败：${v.error}`),
    async execute(args) {
      const repo = findProject(args.project) || (fs.existsSync(args.project) ? { root: path.resolve(args.project), serverName: '' } : undefined)
      if (!repo) return { ok: false, error: '未知项目: ' + args.project }
      const slot = runtime.get(repo.root)
      const tools = slot && slot.client ? slot.tools.map((t) => t.name) : []
      const serverName = repo.serverName || ('aoci_' + path.basename(repo.root).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''))
      const header = await readProject(path.join(repo.root, 'aoci.txt')).catch(() => null)
      const prompt = bootstrapPrompt({ title: path.basename(repo.root), path: repo.root, serverName, tools, project: header })
      return { ok: true, serverName, path: repo.root, prompt }
    },
  })

  const validateTool = defineTool({
    name: 'aoci_validate',
    description: 'Locally pre-check FRAS Entry lines before submitting them, so a length/tag/quota slip does not cost a repair_required round-trip. Pass the full new_entry text of each entry.',
    parameters: {
      type: 'object',
      properties: {
        entries: { type: 'array', items: { type: 'string' }, description: 'Entry texts like `src/a.ts[EG7T]: F:… | R:… | A:… | S:…`' },
      },
      required: ['entries'],
    },
    output: textOutput((v) => {
      if (!v.ok) return v.error
      if (v.bad === 0) return `预校验通过：${v.total} 条 Entry 格式与长度均符合契约。`
      const lines = v.details.map((d) => `#${d.index} ${d.text} → ${d.findings.map((f) => f.field + ': ' + f.message).join('; ')}`)
      return `预校验发现 ${v.bad}/${v.total} 条问题：\n` + lines.join('\n')
    }),
    async execute(args) {
      const entries = Array.isArray(args.entries) ? args.entries : []
      if (entries.length === 0) return { ok: false, error: 'entries 为空' }
      const details = []
      let bad = 0
      entries.forEach((text, index) => {
        const findings = validateEntryText(String(text))
        if (findings.length) { bad += 1; details.push({ index: index + 1, text: String(text).slice(0, 60), findings }) }
      })
      return { ok: true, total: entries.length, bad, details }
    },
  })

  const refreshTool = defineTool({
    name: 'aoci_refresh',
    description: 'Compute the git change-set since the last maintained commit and give a targeted maintenance instruction (which files changed), so you re-author only affected entries instead of rebuilding the whole index.',
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project folder name, serverName, or absolute root' },
        sinceHead: { type: 'string', description: 'Optional baseline commit; defaults to the most recent commit' },
        maxFiles: { type: 'number', description: 'Max files to list (default 60)' },
      },
      required: ['project'],
    },
    output: textOutput((v) => v.ok ? v.instruction : `refresh 失败：${v.error}`),
    async execute(args) {
      const repo = findProject(args.project) || (fs.existsSync(args.project) ? { root: path.resolve(args.project) } : undefined)
      if (!repo) return { ok: false, error: '未知项目: ' + args.project }
      if (!isGitRepo(repo.root)) return { ok: false, error: '不是 Git 仓库：' + repo.root }
      const plan = buildRefreshPlan({ root: repo.root, sinceHead: args.sinceHead, maxFiles: args.maxFiles })
      return { ok: true, ...plan }
    },
  })

  const discoverTool = defineTool({
    name: 'aoci_discover',
    description: 'Discover repositories that carry an AOCI index (aoci.txt) via the Host workspace registry and by probing directory children. Reports which are not yet in repos.json; with add=true it appends the indexed ones and reloads the project list.',
    parameters: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'Optional directory whose children are probed; defaults to the parents of known projects' },
        add: { type: 'boolean', description: 'Append discovered indexed repos to repos.json (default false)' },
      },
    },
    output: textOutput((v) => {
      const lines = [`AOCI 发现（registry: ${v.registryFile || '?'}）${v.registryError ? '  ⚠ ' + v.registryError : ''}`]
      for (const c of v.candidates || []) lines.push(`  ${c.hasIndex ? 'IDX' : '-- '}  ${c.title.padEnd(20)} ${c.path}${c.known ? '  [已在 repos.json]' : ''}`)
      if (v.added && v.added.length) lines.push('已加入：' + v.added.map((a) => a.serverName + '=' + a.root).join(', '))
      return lines.join('\n')
    }),
    async execute(args) {
      const scanRoots = []
      if (typeof args.root === 'string' && args.root.trim()) scanRoots.push(path.resolve(args.root.trim()))
      else for (const r of projects.repos) scanRoots.push(path.dirname(r.root))
      const disc = await discoverWorkspaces({ home: DSH_HOME, scanRoots })
      const known = new Set(projects.repos.map((r) => path.resolve(r.root).toLowerCase()))
      const candidates = disc.workspaces.map((w) => ({ title: w.title, path: w.path, hasIndex: w.hasIndex, project: w.project || null, source: w.source, known: known.has(path.resolve(w.path).toLowerCase()) }))
      const added = []
      if (args.add === true) {
        for (const c of candidates) {
          if (!c.known && c.hasIndex) { const serverName = uniqueServerName(c.path); appendRepo({ root: c.path, serverName, primary: false }); added.push({ root: c.path, serverName }) }
        }
        if (added.length) reloadProjects()
      }
      return { ok: true, registryFile: disc.registryFile, registryError: disc.registryError || null, candidates, added }
    },
  })

  const initTool = defineTool({
    name: 'aoci_init',
    description: 'Onboard a repository: run aoci init (and scan for the first baseline) when missing, register it in repos.json, and switch it on live — the tools appear without a Harness restart. Blocked in readOnly mode.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Repository absolute path (or path relative to the current directory)' },
        scan: { type: 'boolean', description: 'Run a baseline scan when the index is created (default true)' },
      },
      required: ['path'],
    },
    output: textOutput((v) => {
      if (!v.ok && v.steps && v.steps.length === 0) return `接入失败：${v.error}`
      const head = v.ok ? `已接入并启用：${v.title}（${v.path}）` : `接入未完成：${v.error || '未知错误'}`
      const steps = (v.steps || []).map((s) => `  ${s.step}: ${s.ok ? 'OK' : 'FAIL'}${s.detail ? ' — ' + s.detail : ''}`)
      const prompt = v.bootstrapPrompt ? ['', '把下面这段交给要使用该索引的会话：', '---', v.bootstrapPrompt, '---'] : []
      return [head, ...steps, ...prompt].join('\n')
    }),
    async execute(args, exec) {
      if (settings.readOnly) return { ok: false, error: '只读模式：已禁止 init/scan 写操作。', steps: [] }
      if (exec && exec.agent) syncLiveSession(exec.agent)
      return onboard(path.resolve(String(args.path || '')), { scan: args.scan !== false, sessionId: exec && exec.agent ? exec.agent.id : GLOBAL_SESSION })
    },
  })

  // ---- repos.json helpers ------------------------------------------------------------------
  function appendRepo(entry) {
    const rawFile = readJsonFile(settings.projectsFile, { port: 9360, entryPort: 9361, repos: [] })
    if (!Array.isArray(rawFile.repos)) rawFile.repos = []
    rawFile.repos.push(entry)
    writeJsonFile(settings.projectsFile, rawFile)
  }
  function uniqueServerName(root) {
    const taken = new Set(projects.repos.map((r) => r.serverName))
    const base = 'aoci_' + path.basename(root).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24)
    let name = base || 'aoci_repo'
    for (let i = 2; taken.has(name); i += 1) name = `${base}-${i}`
    return name
  }

  const definitions = [projectsTool, toggleTool, panelTool, promptTool, validateTool, refreshTool, discoverTool, initTool]
  ctx.effect(() => {
    const disposers = []
    try {
      for (const definition of definitions) disposers.push(ctx.tools.register(definition))
      return () => { while (disposers.length > 0) { try { disposers.pop()?.() } catch { /* ignore */ } } }
    } catch (error) {
      while (disposers.length > 0) { try { disposers.pop()?.() } catch { /* ignore */ } }
      throw error
    }
  }, 'dsh-aoci: host tools')

  // Runtime children start only for projects a live Session binds; a new Session auto-binds its cwd.
  ctx.effect(() => {
    const disposers = []
    if (typeof ctx.on === 'function') {
      const offCreated = ctx.on('agent/created', ({ agent }) => syncLiveSession(agent))
      const offDisposed = ctx.on('agent/disposed', ({ agent }) => releaseLiveSession(agent))
      if (typeof offCreated === 'function') disposers.push(offCreated)
      if (typeof offDisposed === 'function') disposers.push(offDisposed)
    }
    try {
      if (typeof ctx.inject === 'function') {
        ctx.inject(['agents'], (scope) => {
          captureAgents(scope)
          try {
            if (scope.agents && typeof scope.agents.list === 'function') for (const agent of scope.agents.list()) syncLiveSession(agent)
            refreshToolVisibility()
          } catch { /* no agents service */ }
        })
      } else if (ctx.agents && typeof ctx.agents.list === 'function') {
        for (const agent of ctx.agents.list()) syncLiveSession(agent)
      }
    } catch { /* no agents service */ }
    return () => {
      while (disposers.length > 0) { try { disposers.pop()?.() } catch { /* ignore */ } }
      for (const repo of projects.repos) disableProject(repo)
    }
  }, 'dsh-aoci: session bindings')

  // ---- keeper: surface drift at the start of a turn (B4) -----------------------------------
  installKeeper(ctx, {
    enabled: settings.keeper.enabled,
    binary: settings.exe,
    refreshIntervalMs: settings.keeper.refreshIntervalMs,
    reminderCooldownMs: settings.keeper.reminderCooldownMs,
    minFindings: settings.keeper.minFindings,
    receiptEnabled: settings.keeper.receipt !== false,
    reanchorEnabled: settings.keeper.reanchor.enabled,
    reanchorAuto: settings.keeper.reanchor.auto,
    reanchorManual: settings.keeper.reanchor.manual,
    reanchorReportOn: settings.keeper.reanchor.reportOn,
    reanchorCooldownMs: settings.keeper.reanchor.cooldownMs,
    reanchorMaxPerTurn: settings.keeper.reanchor.maxPerTurn,
    resolveTargets: (agent) => {
      const roots = sessionProjects(agent && agent.id ? agent.id : GLOBAL_SESSION)
      return projects.repos.filter((r) => roots.has(r.root)).map((r) => ({ slug: r.serverName, root: r.root, name: path.basename(r.root), primary: r.primary }))
    },
  })

  // ---- /aoci slash command (D4): locate → onboard → steer --------------------------------
  installAociCommand(ctx, {
    resolvePath: (p) => (path.isAbsolute(p) ? path.resolve(p) : path.resolve(process.cwd(), p)),
    locateRepo: async (cwd) => {
      const isRepo = async (p) => { try { return isGitRepo(p) } catch { return false } }
      if (cwd && await isRepo(cwd)) return cwd
      if (cwd) {
        let p = String(cwd).replace(/[\\/]+$/, '')
        for (let i = 0; i < 8; i += 1) {
          const parent = p.replace(/[\\/][^\\/]+$/, '')
          if (!parent || parent === p) break
          if (await isRepo(parent)) return parent
          p = parent
        }
      }
      const primary = projects.repos.find((r) => r.primary) || projects.repos[0]
      if (primary && await isRepo(primary.root)) return primary.root
      return undefined
    },
    onboard,
    steerText: (res) => 'AOCI 已就绪，请为仓库 ' + res.path + ' 建立/维护认知索引。先读 aoci_rules 与完整 aoci_overview；收尾按 aoci_maintain（无参）→ 分批 aoci_update_entry（先 aoci_validate）→ aoci check 归零。\n\n' + (res.bootstrapPrompt || ''),
  })

  // ---- optional cognition-discipline system-prompt section (D5) -----------------------------
  installSystemPrompt(ctx, projects.repos.map((r) => ({ slug: r.serverName, root: r.root })), { enabled: settings.promptSection, readOnly: settings.readOnly })

  // ---- management routes (the chip reads these) ---------------------------------------------
  const httpAuth = createHttpAuth(ctx, settings, TOKEN_FILE)
  ctx.inject(['webServer'], (webCtx) => {
    const route = (pathname, handler, options) => webCtx.effect(
      () => webCtx.webServer.register({ kind: 'exact', path: pathname, handler: options ? guarded(handler, httpAuth, options) : guarded(handler, httpAuth) }),
      `dsh-aoci: ${pathname} route`,
    )
    route('/aoci/api/token', (req, res) => sendJson(res, 200, { ok: true, token: httpAuth.token }), { token: false })
    route('/aoci/api/state', async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      return sendJson(res, 200, await stateReport(url.searchParams.get('sessionId') || GLOBAL_SESSION))
    })
    route('/aoci/api/toggle', async (req, res) => {
      const body = await readJsonBody(req).catch(() => ({}))
      if (!body || typeof body.project !== 'string') return sendJson(res, 400, { ok: false, error: 'project is required' })
      try {
        const report = await setProjectEnabled(body.project, body.on === true, typeof body.sessionId === 'string' && body.sessionId ? body.sessionId : GLOBAL_SESSION)
        return sendJson(res, 200, report)
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: String(error?.message || error) })
      }
    })
    route('/aoci/api/cognition', async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const key = url.searchParams.get('project') || ''
      const repo = findProject(key)
      if (!repo) return sendJson(res, 404, { ok: false, error: 'unknown project: ' + key })
      const gov = await getGovernance(repo.root)
      const data = await collectCognition(repo.root, gov)
      return sendJson(res, 200, { ok: true, project: { name: path.basename(repo.root), root: repo.root, serverName: repo.serverName }, cognition: data })
    })
    route('/aoci/api/assets', async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const isPost = req.method === 'POST'
      if (isPost && settings.readOnly) return sendJson(res, 403, { ok: false, error: '只读模式：已禁止修改索引文件。' })
      let body = {}
      if (isPost) {
        body = await readJsonBody(req, 4 * 1024 * 1024).catch(() => ({}))
        if (!body || typeof body.name !== 'string') return sendJson(res, 400, { ok: false, error: 'name is required' })
      }
      const key = isPost ? String(body.project || '') : (url.searchParams.get('project') || '')
      const repo = findProject(key)
      if (!repo) return sendJson(res, 404, { ok: false, error: 'unknown project: ' + key })
      if (isPost) {
        const result = await saveAsset(repo.root, body.name, { text: body.text, expectedSha256: body.expectedSha256 })
        return sendJson(res, result.ok ? 200 : (result.conflict ? 409 : 400), result)
      }
      return sendJson(res, 200, { ok: true, project: { name: path.basename(repo.root), root: repo.root, serverName: repo.serverName }, assets: await readAssets(repo.root) })
    })
    route('/aoci/api/assets/file', async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const repo = findProject(url.searchParams.get('project') || '')
      if (!repo) return sendJson(res, 404, { ok: false, error: 'unknown project' })
      return sendJson(res, 200, await readAssetText(repo.root, url.searchParams.get('name') || ''))
    })
    route('/aoci/api/assets/restore', async (req, res) => {
      if (settings.readOnly) return sendJson(res, 403, { ok: false, error: '只读模式：已禁止恢复索引文件。' })
      const body = await readJsonBody(req, 256 * 1024).catch(() => ({}))
      const repo = findProject(body && body.project ? String(body.project) : '')
      if (!repo) return sendJson(res, 404, { ok: false, error: 'unknown project' })
      if (typeof body.name !== 'string' || typeof body.backup !== 'string') return sendJson(res, 400, { ok: false, error: 'name and backup required' })
      const result = await restoreAsset(repo.root, body.name, body.backup)
      return sendJson(res, result.ok ? 200 : 400, result)
    })
  })
}

// Re-export installHint so packaging/tests can surface the same guidance the plugin logs.
export { installHint }
