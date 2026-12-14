// Stub-context test: mounts the plugin without a Harness and exercises the switch + the cognition
// helper tools.  node tests/stub.mjs
// Proves: the 8 host tools register; a project starts on demand and its 9 aoci tools appear with the
// mcp__<serverName>__ prefix; switching off disposes them and stops the child; the panel routes
// answer; and the pure helpers (validate / prompt / refresh / discover) return sane shapes.
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
process.env.DSH_AOCI_STATE_FILE = path.join(os.tmpdir(), 'dsh-aoci-stub-' + process.pid + '.json')
// Dynamic import, so the env above is set before host/index.js reads it (static imports hoist).
const { apply, readProjects } = await import('../host/index.js')

const tools = new Map()
const includedRegistries = []
const stubAgents = []
const routes = new Map()
let failures = 0
const check = (label, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

const ctx = {
  tools: {
    register: (definition) => { tools.set(definition.name, definition); return () => tools.delete(definition.name) },
    include: (registry) => { includedRegistries.push(registry); return () => {} },
  },
  agents: { list: () => stubAgents, on: () => () => {} },
  effect: (fn) => { const cleanup = fn(); if (typeof cleanup === 'function') ctx.cleanups.push(cleanup) },
  cleanups: [],
  inject: (deps, cb) => {
    if (!Array.isArray(deps)) return
    if (deps.includes('webServer')) {
      cb({
        webServer: { register: ({ path: p, handler }) => { routes.set(p, handler); return () => routes.delete(p) } },
        effect: (fn) => { const cleanup = fn(); if (typeof cleanup === 'function') ctx.cleanups.push(cleanup) },
      })
    }
  },
  logger: { warn: (message) => console.log('warn:', message) },
}

apply(ctx, {
  defaultEnabled: false,
  projectsFile: process.env.DSH_AOCI_PROJECTS || path.join(os.homedir(), 'Tools', 'aoci', 'repos.json'),
  exe: process.env.DSH_AOCI_EXE || path.join(os.homedir(), 'Tools', 'aoci', 'aoci.exe'),
})

const HOST_TOOLS = ['aoci_projects', 'aoci_toggle', 'aoci_panel', 'aoci_prompt', 'aoci_validate', 'aoci_refresh', 'aoci_discover', 'aoci_init']
const hostTools = [...tools.keys()].filter((n) => !n.startsWith('mcp__'))
check('eight host tools registered', hostTools.length === 8, hostTools.join(', '))
check('all expected host tools present', HOST_TOOLS.every((n) => tools.has(n)), HOST_TOOLS.filter((n) => !tools.has(n)).join(',') || 'none missing')
check('no project tools before a switch', (includedRegistries[0] ? includedRegistries[0].getAll() : []).filter((n) => n.name.startsWith('mcp__')).length === 0)

const projects = await tools.get('aoci_projects').execute()
const expectedProjects = readProjects(process.env.DSH_AOCI_PROJECTS || path.join(os.homedir(), 'Tools', 'aoci', 'repos.json')).repos.length
check('aoci_projects lists the repos.json entries', Array.isArray(projects.projects) && projects.projects.length === expectedProjects, `${projects.projects.map((p) => `${p.name}:${p.enabled}`).join(' ')}`)
check('binary verification reports a version', Boolean(projects.binary && projects.binary.version), JSON.stringify(projects.binary))

// A3: argument validation rejects a bad call before any side effect.
let rejected = false
try { await tools.get('aoci_toggle').execute({ project: 123, on: 'yes' }) } catch { rejected = true }
check('aoci_toggle rejects wrong argument types (A3)', rejected)

// B2: local FRAS validation.
const valid = await tools.get('aoci_validate').execute({ entries: ['src/a.ts[EG7T]: F:does a thing | R:- | A:- | S:-'] })
check('aoci_validate passes a well-formed entry', valid.ok === true && valid.bad === 0)
const invalid = await tools.get('aoci_validate').execute({ entries: ['bad entry without brackets'] })
check('aoci_validate flags a malformed entry', invalid.ok === true && invalid.bad === 1)

// B1: prompt generator (works even when the project is off).
const project0 = projects.projects[0]
const prompt = await tools.get('aoci_prompt').execute({ project: project0.serverName })
check('aoci_prompt returns a bootstrap prompt', prompt.ok === true && /mcp__aoci/.test(prompt.prompt) && prompt.prompt.includes(project0.root))

// Switch on the first project and confirm its tools register + call the real server.
const first = projects.projects.find((p) => p.serverName === 'aoci_aura') || projects.projects[0]
const stubAgent = { id: 'stub-session', session: { id: 'stub-session', header: { cwd: first.root } } }
stubAgents.push(stubAgent)
const registry = includedRegistries[0]

const on = await tools.get('aoci_toggle').execute({ project: first.serverName, on: true }, { agent: stubAgent })
await new Promise((r) => setTimeout(r, 500))
const after = registry ? registry.getAll(stubAgent).map((d) => d.name).filter((n) => n.startsWith(`mcp__${first.serverName}__`)) : []
check(`switching ${first.serverName} on registers its tools`, after.length === 9, after.join(', '))
check('aoci_toggle reports it enabled', (on.projects.find((p) => p.serverName === first.serverName) || {}).enabled === true)

const sample = registry && registry.get(`mcp__${first.serverName}__aoci_rules`, stubAgent)
const rules = await sample.execute({})
const text = (rules.content || []).map((b) => b.text || '').join('')
check('a registered tool calls the real aoci server', rules.ok === true && /AOCI/.test(text), `${text.slice(0, 40)}…`)

const off = await tools.get('aoci_toggle').execute({ project: first.serverName, on: false }, { agent: stubAgent })
check('switching off disposes the tools', !registry || registry.getAll(stubAgent).filter((d) => d.name.startsWith(`mcp__${first.serverName}__`)).length === 0)
check('aoci_toggle reports it disabled', (off.projects.find((p) => p.serverName === first.serverName) || {}).enabled === false)

check('state route registered', routes.has('/aoci/api/state'))
check('toggle route registered', routes.has('/aoci/api/toggle'))
check('token route registered', routes.has('/aoci/api/token'))
check('cognition route registered', routes.has('/aoci/api/cognition'))
check('assets route registered', routes.has('/aoci/api/assets'))

// Legacy host (DSH 0.2.x): no ctx.tools.include; project tools fall back to register(tool, { when }).
const legacyTools = new Map()
const legacyGates = new Map()
const legacyCleanups = []
const legacyCtx = {
  tools: {
    register: (definition, options) => {
      legacyTools.set(definition.name, definition)
      if (options) legacyGates.set(definition.name, options)
      return () => { legacyTools.delete(definition.name); legacyGates.delete(definition.name) }
    },
  },
  effect: (fn) => { const c = fn(); if (typeof c === 'function') legacyCleanups.push(c) },
  inject: () => {},
  logger: { warn: () => {} },
}
apply(legacyCtx, {
  defaultEnabled: false,
  projectsFile: process.env.DSH_AOCI_PROJECTS || path.join(os.homedir(), 'Tools', 'aoci', 'repos.json'),
  exe: process.env.DSH_AOCI_EXE || path.join(os.homedir(), 'Tools', 'aoci', 'aoci.exe'),
})
const legacyAgent = { id: 'legacy-session', session: { id: 'legacy-session', header: { cwd: first.root } } }
await legacyTools.get('aoci_toggle').execute({ project: first.serverName, on: true }, { agent: legacyAgent })
await new Promise((r) => setTimeout(r, 500))
const legacyNames = [...legacyTools.keys()].filter((n) => n.startsWith(`mcp__${first.serverName}__`))
const legacyGate = legacyNames.length === 9 ? legacyGates.get(legacyNames[0]) : undefined
check('legacy host: project tools fall back to register(tool, { when })', legacyNames.length === 9 && typeof legacyGate?.when === 'function' && legacyGate.when({ agent: legacyAgent }) === true && legacyGate.when({ agent: { id: 'other-session' } }) === false)
await legacyTools.get('aoci_toggle').execute({ project: first.serverName, on: false }, { agent: legacyAgent })
check('legacy host: switching off disposes the tools', [...legacyTools.keys()].filter((n) => n.startsWith(`mcp__${first.serverName}__`)).length === 0)
for (const cleanup of legacyCleanups.reverse()) { try { cleanup() } catch { /* ignore */ } }

for (const cleanup of ctx.cleanups.reverse()) { try { cleanup() } catch { /* ignore */ } }
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
