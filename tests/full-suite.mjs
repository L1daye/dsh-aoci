// Full multi-dimensional test suite for dsh-aoci.
//   node tests/full-suite.mjs
// Covers: pure-function units, tool registration/schema, HTTP routes (auth/fence/CAS), real-repo
// integration (3 repos), i18n key parity, and manifest consistency. Uses a temp repos.json + temp
// state so the operator's real state is never touched.
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pathToFileURL, fileURLToPath } from 'node:url'
import vm from 'node:vm'

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REAL_REPOS = process.env.DSH_AOCI_PROJECTS || path.join(os.homedir(), 'Tools', 'aoci', 'repos.json')
const EXE = process.env.DSH_AOCI_EXE || path.join(os.homedir(), 'Tools', 'aoci', 'aoci.exe')

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-aoci-suite-'))
process.env.DSH_AOCI_STATE_FILE = path.join(tmpRoot, 'state.json')

let pass = 0
let fail = 0
const failures = []
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS  ${name}`) }
  else { fail += 1; failures.push(name + (detail ? ' — ' + detail : '')); console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`) }
}

// ---- modules -------------------------------------------------------------------------------
const { apply } = await import(pathToFileURL(path.join(PLUGIN, 'host/index.js')).href)
const envMod = await import(pathToFileURL(path.join(PLUGIN, 'host/env.js')).href)
const binary = await import(pathToFileURL(path.join(PLUGIN, 'host/binary.js')).href)
const ev = await import(pathToFileURL(path.join(PLUGIN, 'host/entry-validate.js')).href)
const toolkit = await import(pathToFileURL(path.join(PLUGIN, 'host/toolkit.js')).href)
const persist = await import(pathToFileURL(path.join(PLUGIN, 'host/persist.js')).href)
const refresh = await import(pathToFileURL(path.join(PLUGIN, 'host/refresh.js')).href)
const discovery = await import(pathToFileURL(path.join(PLUGIN, 'host/discovery.js')).href)
const cognition = await import(pathToFileURL(path.join(PLUGIN, 'host/cognition.js')).href)
const assets = await import(pathToFileURL(path.join(PLUGIN, 'host/assets.js')).href)
const keeperMod = await import(pathToFileURL(path.join(PLUGIN, 'host/keeper.js')).href)
const bindings = await import(pathToFileURL(path.join(PLUGIN, 'host/bindings.js')).href)

// ---- temp fixtures -------------------------------------------------------------------------
const tmpRepo = path.join(tmpRoot, 'tmp-repo')
fs.mkdirSync(path.join(tmpRepo, '.aoci'), { recursive: true })
fs.writeFileSync(path.join(tmpRepo, 'aoci.txt'), '#Project: tmp repo\n#Volume: id=meta kind=meta path=aoci.meta.txt format=meta-v1 depends=- state=enabled\n#Volume: id=code kind=code path=aoci.code.txt format=object-fras-v2 depends=meta state=enabled\n', 'utf8')
fs.writeFileSync(path.join(tmpRepo, 'aoci.meta.txt'), '#Tags: tmp\n', 'utf8')
fs.writeFileSync(path.join(tmpRepo, 'aoci.code.txt'), '===src===\na.ts[EG7T]: F:first | R:- | A:- | S:-\n', 'utf8')
fs.writeFileSync(path.join(tmpRepo, '.aoci', 'baseline.json'), '{"fixture":true}\n', 'utf8')

const real = JSON.parse(fs.readFileSync(REAL_REPOS, 'utf8'))
const tmpReposFile = path.join(tmpRoot, 'repos.json')
fs.writeFileSync(tmpReposFile, JSON.stringify({ ...real, repos: [...real.repos, { root: tmpRepo, serverName: 'aoci_tmp', primary: false }] }, null, 2))

// ---- fake ctx ------------------------------------------------------------------------------
const tools = new Map()
const routes = new Map()
const commands = []
const sections = []
const preSteps = []
const cleanups = []
const includedRegistries = []
const fakeWeb = { webServer: { register: ({ path: p, handler }) => { routes.set(p, handler); return () => routes.delete(p) } }, effect: (fn) => { const c = fn(); if (typeof c === 'function') cleanups.push(c) } }
const fakeAgents = []
const fakeAgentsService = { list: () => fakeAgents, get: (id) => fakeAgents.find((a) => a.id === id), roots: () => fakeAgents, on: () => () => {} }
const ctx = {
  tools: {
    register: (d) => { tools.set(d.name, d); return () => tools.delete(d.name) },
    include: (registry) => { includedRegistries.push(registry); return () => {} },
  },
  agents: fakeAgentsService,
  effect: (fn) => { const c = fn(); if (typeof c === 'function') cleanups.push(c) },
  inject: (deps, cb) => {
    if (!Array.isArray(deps)) return
    if (deps.includes('webServer')) cb(fakeWeb)
    else if (deps.includes('commands')) cb({ commands: { register: (spec) => commands.push(spec) } })
    else if (deps.includes('agents')) cb({ agents: fakeAgentsService, on: () => () => {} })
    else if (deps.includes('systemPrompt')) cb({ systemPrompt: { section: (o) => sections.push(o) } })
  },
  on: (event, fn) => { if (event === 'agent/pre-step') preSteps.push(fn); return () => {} },
  logger: { warn: () => {}, info: () => {} },
}
apply(ctx, { projectsFile: tmpReposFile, exe: EXE, defaultEnabled: false, promptSection: true })

// ---- 1. manifest consistency ---------------------------------------------------------------
const pkg = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'package.json'), 'utf8'))
const plugin = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'dsh.plugin.json'), 'utf8'))
check('version package == dsh.plugin.json', pkg.version === plugin.version, `${pkg.version} vs ${plugin.version}`)
const hostFiles = fs.readdirSync(path.join(PLUGIN, 'host')).filter((f) => f.endsWith('.js')).map((f) => 'host/' + f)
const missingFiles = hostFiles.filter((f) => !pkg.files.includes(f))
check('package.json files lists every host module', missingFiles.length === 0, missingFiles.join(','))
const registeredNames = [...tools.keys()].filter((n) => !n.startsWith('mcp__')).sort()
check('contributes.tools matches registered host tools', JSON.stringify(plugin.contributes.tools.slice().sort()) === JSON.stringify(registeredNames), registeredNames.join(','))
check('contributes.commands declares aoci', plugin.contributes.commands.includes('aoci'))

// ---- 2. schema ---------------------------------------------------------------------------
const toolsMod = await import(pathToFileURL('D:\\DeepSeek Harness\\resources\\app\\dsh\\node_modules\\@deepseek-ai\\dsh-tools\\lib\\index.js').href)
let schemaBad = 0
for (const [, d] of tools) {
  try { toolsMod.assertSupportedJsonSchema(d.parameters ?? { type: 'object' }); toolsMod.assertSupportedJsonSchema(d.output.schema) } catch { schemaBad += 1 }
}
check('all tool schemas accepted by DSH validator', schemaBad === 0, `${schemaBad} rejected`)

// ---- 3. pure units ------------------------------------------------------------------------
const env = envMod.sanitizedEnv([], { PATH: 'p', SystemRoot: 's', SECRET: 'x', AOCI_DB_A_DSN: 'dsn' })
check('env: keeps PATH/SystemRoot/AOCI_DB_*', env.PATH === 'p' && env.SystemRoot === 's' && env.AOCI_DB_A_DSN === 'dsn')
check('env: strips unrelated secrets', env.SECRET === undefined)
check('env: extra whitelist name passes', envMod.sanitizedEnv(['MY_TOKEN'], { MY_TOKEN: 't' }).MY_TOKEN === 't')

check('binary: parseVersion', binary.parseVersion('aoci version 0.2.0-rc3 (commit x)') === '0.2.0-rc3')
check('binary: compareVersions newer rc', binary.compareVersions('0.2.0-rc3', '0.1.0-rc21') === 1)
check('binary: compareVersions release > rc', binary.compareVersions('1.0.0', '1.0.0-rc1') === 1)
const ver = await binary.verifyBinary(EXE, { stateDir: tmpRoot, minVersion: '0.1.0-rc21' })
check('binary: real verify ok with version', ver.ok === true && ver.version === '0.2.0-rc3', ver.reason || '')
const verHigh = await binary.verifyBinary(EXE, { stateDir: tmpRoot, minVersion: '9.9.9' })
check('binary: minVersion too high rejects', verHigh.ok === false && /低于最低要求/.test(verHigh.reason || ''))
const verSha = await binary.verifyBinary(EXE, { stateDir: tmpRoot, expectedSha256: 'deadbeef' })
check('binary: wrong sha rejects', verSha.ok === false && /SHA-256/.test(verSha.reason || ''))

check('entry: valid entry has no findings', ev.validateEntryText('src/a.ts[EG7T]: F:x | R:- | A:- | S:-').length === 0)
check('entry: F over 160 flagged', ev.validateEntryText('a.ts[EG7T]: F:' + 'x'.repeat(161) + ' | R:- | A:- | S:-').some((f) => f.field === 'F'))
check('entry: R over 8 items flagged', ev.validateEntryText('a.ts[EG7T]: F:x | R:' + Array.from({ length: 9 }, (_, i) => 'p' + i).join(',') + ' | A:- | S:-').some((f) => f.field === 'R'))
check('entry: S quota C3 is 50', ev.validateEntryText('a.ts[CA3T]: F:x | R:- | A:- | S:' + 's'.repeat(160)).some((f) => f.field === 'S'))
check('entry: bad tag flagged', ev.validateEntryText('a.ts[bad]: F:x | R:- | A:- | S:-').some((f) => f.field === 'tag'))
check('entry: humanize repair_required', /提示/.test(ev.humanizeAociError('repair_required')))

check('toolkit: missing required flagged', toolkit.validateArgs({ type: 'object', required: ['a'], properties: { a: { type: 'string' } } }, {}).length === 1)
check('toolkit: additionalProperties false flags extra', toolkit.validateArgs({ type: 'object', additionalProperties: false, properties: {} }, { x: 1 }).length === 1)
check('toolkit: enum rejects', toolkit.validateArgs({ type: 'object', properties: { a: { type: 'string', enum: ['x'] } } }, { a: 'y' }).length === 1)
check('toolkit: projectToSchema drops undeclared', JSON.stringify(toolkit.projectToSchema({ a: 1, b: 2 }, { type: 'object', properties: { a: { type: 'number' } } })) === '{"a":1}')

check('persist: compact keeps small text', persist.compactToolResult('abc', 10) === 'abc')
check('persist: compact truncates large', /truncated/.test(persist.compactToolResult('x'.repeat(50), 10)))
const large = 'y'.repeat(7000)
const pointer = persist.persistOversized(tmpRoot, 'aoci_tmp', 'aoci_overview', large)
check('persist: oversized writes pointer with sha', /body_file=/.test(pointer) && /body_sha256=/.test(pointer))
const bodyFile = /body_file=([^\n]+)/.exec(pointer)[1]
check('persist: body file exists and matches', fs.existsSync(bodyFile) && fs.readFileSync(bodyFile, 'utf8') === large)
const oldDir = path.join(tmpRoot, 'tmp', 'old')
fs.mkdirSync(oldDir, { recursive: true })
const oldFile = path.join(oldDir, 'old.txt')
fs.writeFileSync(oldFile, 'old', 'utf8')
const old = new Date(Date.now() - 8 * 24 * 3600 * 1000)
fs.utimesSync(oldFile, old, old)
const sweep = persist.sweepTmp(tmpRoot, { maxAgeMs: 7 * 24 * 3600 * 1000 })
check('persist: sweeps expired bodies', sweep.removed >= 1 && !fs.existsSync(oldFile))

const nonGit = path.join(tmpRoot, 'nongit'); fs.mkdirSync(nonGit)
check('refresh: non-git returns error plan', /不是 Git 仓库/.test(refresh.buildRefreshPlan({ root: nonGit }).instruction))
const plan = refresh.buildRefreshPlan({ root: real.repos[0].root })
check('refresh: real repo returns head/instruction', typeof plan.head === 'string' && plan.instruction.includes('AOCI 增量维护建议'))
check('refresh: filters AOCI own assets', !plan.changed.some((f) => f.startsWith('.aoci/') || f === 'aoci.code.txt'))

check('discovery: normalizePath slash/case', discovery.normalizePath('E:\\Test\\X\\') === discovery.normalizePath('e:/test/x'))
check('discovery: slugOf', discovery.slugOf('My Repo!!') === 'my-repo')
check('bindings: matchProjectByCwd picks the longest root', bindings.matchProjectByCwd([{ root: 'E:/a' }, { root: 'E:/a/b' }], 'E:/a/b/c').root === 'E:/a/b')
const bindingState = {}
bindings.bindProject(bindingState, 's1', 'E:/a', true)
check('bindings: per-session bind/unbind isolation', bindings.isSessionBound(bindingState, 's1', 'E:/a') === true && bindings.isSessionBound(bindingState, 's2', 'E:/a') === false)
const disc = await discovery.discoverWorkspaces({ home: path.join(os.homedir(), '.dsh'), scanRoots: ['E:\\test'] })
check('discovery: finds the configured indexed repos', disc.workspaces.filter((w) => w.hasIndex).length >= real.repos.length)

const manifest = cognition.parseManifest(fs.readFileSync(path.join(tmpRepo, 'aoci.txt'), 'utf8'))
check('cognition: parses volumes', manifest.volumes.length === 2)
check('cognition: parses entry', cognition.parseVolume(fs.readFileSync(path.join(tmpRepo, 'aoci.code.txt'), 'utf8'), tmpRepo).length === 1)
const cogTmp = await cognition.collectCognition(tmpRepo, null)
check('cognition: collect degraded without governance', cogTmp.hasIndex === true && cogTmp.degraded === true && cogTmp.metrics.entryCount === 1)
const cogReal = await cognition.collectCognition(real.repos[0].root, null)
check('cognition: real repo has ledger/constraints/assets', cogReal.commits.length > 0 && cogReal.constraints.length > 0 && cogReal.assets.length === 6)

const assetList = await assets.readAssets(tmpRepo)
check('assets: reads 3 managed files', assetList.length === 3 && assetList.every((a) => a.exists))
let rejected = await assets.saveAsset(tmpRepo, '../evil.txt', { text: 'x' })
check('assets: rejects non-managed name', rejected.ok === false)
let traversal = await assets.restoreAsset(tmpRepo, 'aoci.code.txt', '../evil.bak')
check('assets: rejects backup traversal', traversal.ok === false)
const codeBefore = fs.readFileSync(path.join(tmpRepo, 'aoci.code.txt'), 'utf8')
const fileInfo = await assets.readAssetText(tmpRepo, 'aoci.code.txt')
const saved = await assets.saveAsset(tmpRepo, 'aoci.code.txt', { text: codeBefore + 'b.ts[CG7T]: F:second | R:- | A:- | S:-\n', expectedSha256: fileInfo.sha256 })
check('assets: save creates backup + new sha', saved.ok === true && Boolean(saved.backup) && saved.sha256 !== fileInfo.sha256)
const conflict = await assets.saveAsset(tmpRepo, 'aoci.code.txt', { text: codeBefore, expectedSha256: fileInfo.sha256 })
check('assets: stale expectedSha is a conflict', conflict.ok === false && conflict.conflict === true)
const backups = await assets.listBackups(tmpRepo, 'aoci.code.txt')
const restored = await assets.restoreAsset(tmpRepo, 'aoci.code.txt', backups[0].file)
check('assets: restore round-trips', restored.ok === true && fs.readFileSync(path.join(tmpRepo, 'aoci.code.txt'), 'utf8') === codeBefore)

check('keeper: receipt disabled skips install', (() => { try { keeperMod.installKeeper({ on: () => {} }, { enabled: true, receiptEnabled: false, resolveTargets: () => [] }); return true } catch { return false } })())

// ---- 3b. keeper reanchor (manual vs automatic compaction) -----------------------------------
const reanchorEvents = []
const keeperAgent = {
  id: 'keeper-session',
  session: { id: 'keeper-session', header: { cwd: tmpRepo } },
  inject: (message) => reanchorEvents.push({ kind: 'inject', text: message.content[0].text }),
  steer: (message) => reanchorEvents.push({ kind: 'steer', text: message.content[0].text }),
  followup: (message) => reanchorEvents.push({ kind: 'followup', text: message.content[0].text }),
}
let sessionEventHandler = null
const keeperScope = {
  on: (event, fn) => { if (event === 'session/event') sessionEventHandler = fn; return () => {} },
  agents: { list: () => [keeperAgent] },
}
const keeperCtx = {
  on: () => () => {},
  inject: (deps, cb) => { if (deps.includes('agents')) cb(keeperScope) },
}
keeperMod.installKeeper(keeperCtx, {
  enabled: true,
  binary: EXE,
  receiptEnabled: true,
  reanchorEnabled: true,
  reanchorAuto: true,
  reanchorManual: true,
  reanchorReportOn: 'manual',
  reanchorCooldownMs: 0,
  reanchorMaxPerTurn: 1,
  resolveTargets: () => [{ slug: 'aoci_tmp', root: tmpRepo, name: 'tmp-repo', primary: true }],
})
const flushReanchor = () => new Promise((resolve) => setTimeout(resolve, 10))
sessionEventHandler(keeperAgent.session, { type: 'compaction/end', data: { compactionId: 'manual-1', sourceCommandId: 'command-1', turn: null } })
await flushReanchor()
check('keeper reanchor: manual compaction wakes with followup', reanchorEvents.length === 1 && reanchorEvents[0].kind === 'followup' && reanchorEvents[0].text.includes('aoci_overview') && reanchorEvents[0].text.includes('refresh_reasons') && reanchorEvents[0].text.includes('AOCI 掌握度报告'))
reanchorEvents.length = 0
sessionEventHandler(keeperAgent.session, { type: 'compaction/end', data: { compactionId: 'auto-1', turn: 1 } })
await flushReanchor()
check('keeper reanchor: automatic compaction steers without report', reanchorEvents.length === 1 && reanchorEvents[0].kind === 'steer' && reanchorEvents[0].text.includes('aoci_overview') && !reanchorEvents[0].text.includes('AOCI 掌握度报告'))
reanchorEvents.length = 0
sessionEventHandler(keeperAgent.session, { type: 'compaction/end', data: { compactionId: 'manual-1', sourceCommandId: 'command-1', turn: null } })
await flushReanchor()
check('keeper reanchor: dedupes compactionId', reanchorEvents.length === 0)

// ---- 4. HTTP routes -----------------------------------------------------------------------
function callRouteOn(map, routePath, { method = 'GET', url, headers = {}, body } = {}) {
  return new Promise(async (resolve) => {
    const handler = map.get(routePath)
    if (!handler) return resolve({ status: 0, json: null, raw: 'NO ROUTE' })
    const req = Readable.from(body !== undefined ? [Buffer.from(JSON.stringify(body))] : [])
    req.method = method
    req.url = url || routePath
    req.headers = { host: '127.0.0.1:9999', ...headers }
    const res = { status: 0, headers: {}, raw: '', writeHead(s, h) { this.status = s; this.headers = h }, end(b) { this.raw = b || '' } }
    try { await handler(req, res) } catch (e) { res.status = 500; res.raw = String(e && e.message ? e.message : e) }
    let json = null
    try { json = JSON.parse(res.raw) } catch { /* not json */ }
    resolve({ status: res.status, json, raw: res.raw })
  })
}
const callRoute = (routePath, options) => callRouteOn(routes, routePath, options)
const tokenRes = await callRoute('/aoci/api/token', { url: '/aoci/api/token' })
check('route: token issues a token', tokenRes.status === 200 && typeof tokenRes.json.token === 'string' && tokenRes.json.token.length >= 32)
const TOKEN = tokenRes.json.token
const AUTH = { authorization: 'Bearer ' + TOKEN }
const stateNoAuth = await callRoute('/aoci/api/state', { url: '/aoci/api/state' })
check('route: state requires token (401)', stateNoAuth.status === 401, `status=${stateNoAuth.status} raw=${String(stateNoAuth.raw).slice(0, 100)}`)
const stateBadHost = await callRoute('/aoci/api/state', { url: '/aoci/api/state', headers: { ...AUTH, host: 'evil.example.com' } })
check('route: non-loopback Host rejected (403)', stateBadHost.status === 403, `status=${stateBadHost.status} raw=${String(stateBadHost.raw).slice(0, 100)}`)
const stateBadOrigin = await callRoute('/aoci/api/state', { url: '/aoci/api/state', headers: { ...AUTH, origin: 'https://evil.example.com' } })
check('route: non-loopback Origin rejected (403)', stateBadOrigin.status === 403, `status=${stateBadOrigin.status} raw=${String(stateBadOrigin.raw).slice(0, 100)}`)
const stateOk = await callRoute('/aoci/api/state', { url: '/aoci/api/state', headers: AUTH })
check('route: state returns every project + binary', stateOk.status === 200 && stateOk.json.projects.length === real.repos.length + 1 && Boolean(stateOk.json.binary))
const toggleBad = await callRoute('/aoci/api/toggle', { method: 'POST', url: '/aoci/api/toggle', headers: AUTH, body: {} })
check('route: toggle without project is 400', toggleBad.status === 400)
const toggleUnknown = await callRoute('/aoci/api/toggle', { method: 'POST', url: '/aoci/api/toggle', headers: AUTH, body: { project: 'nope', on: true } })
check('route: toggle unknown project is 400', toggleUnknown.status === 400)
const agentOne = { id: 'session-one', session: { id: 'session-one', header: { cwd: tmpRepo } } }
const agentTwo = { id: 'session-two', session: { id: 'session-two', header: { cwd: path.join(tmpRoot, 'other') } } }
fakeAgents.push(agentOne, agentTwo)
await callRoute('/aoci/api/toggle', { method: 'POST', url: '/aoci/api/toggle', headers: AUTH, body: { project: 'aoci_tmp', on: true, sessionId: 'session-one' } })
const tempOn = await callRoute('/aoci/api/toggle', { method: 'POST', url: '/aoci/api/toggle', headers: AUTH, body: { project: 'aoci_tmp', on: true } })
await new Promise((r) => setTimeout(r, 500))
check('route: toggle on temp project returns enabled + tools', tempOn.status === 200 && tempOn.json.projects.find((p) => p.serverName === 'aoci_tmp').enabled === true)
const registry = includedRegistries[0]
check('registry: AgentToolRegistry included', registry && typeof registry.set === 'function')
const agentOneTools = registry ? registry.getAll(agentOne).filter((d) => d.name.startsWith('mcp__aoci_tmp__')) : []
const agentTwoTools = registry ? registry.getAll(agentTwo).filter((d) => d.name.startsWith('mcp__aoci_tmp__')) : []
check('registry: bound session sees 9 temp tools', agentOneTools.length === 9, 'agents=' + fakeAgents.map((a) => a.id).join(',') + ' all=' + (registry ? registry.getAll().length : -1) + ' one=' + agentOneTools.length)
check('registry: unbound session sees no temp tools', agentTwoTools.length === 0, agentTwoTools.map((d) => d.name).join(','))
const tempTools = (registry ? registry.getAll() : []).filter((d) => d.name.startsWith('mcp__aoci_tmp__'))
check('route: toggled temp project registers 9 tools', tempTools.length === 9, tempTools.join(','))
await callRoute('/aoci/api/toggle', { method: 'POST', url: '/aoci/api/toggle', headers: AUTH, body: { project: 'aoci_tmp', on: false } })
await callRoute('/aoci/api/toggle', { method: 'POST', url: '/aoci/api/toggle', headers: AUTH, body: { project: 'aoci_tmp', on: false, sessionId: 'session-one' } })
const stateS1 = await callRoute('/aoci/api/state', { url: '/aoci/api/state?sessionId=session-one', headers: AUTH })
check('route: state filters by session', stateS1.status === 200 && stateS1.json.projects.every((p) => p.enabled === false))
const sessionOn = await callRoute('/aoci/api/toggle', { method: 'POST', url: '/aoci/api/toggle', headers: AUTH, body: { project: 'aoci_tmp', on: true, sessionId: 'session-one' } })
check('route: session toggle binds only that session', sessionOn.status === 200 && sessionOn.json.projects.find((p) => p.serverName === 'aoci_tmp').enabled === true)
const stateS2 = await callRoute('/aoci/api/state', { url: '/aoci/api/state?sessionId=session-two', headers: AUTH })
check('route: second session stays unbound', stateS2.status === 200 && stateS2.json.projects.find((p) => p.serverName === 'aoci_tmp').enabled === false)
const stateS1b = await callRoute('/aoci/api/state', { url: '/aoci/api/state?sessionId=session-one', headers: AUTH })
check('route: first session keeps its binding', stateS1b.status === 200 && stateS1b.json.projects.find((p) => p.serverName === 'aoci_tmp').enabled === true)
await callRoute('/aoci/api/toggle', { method: 'POST', url: '/aoci/api/toggle', headers: AUTH, body: { project: 'aoci_tmp', on: false, sessionId: 'session-one' } })
const cogRoute = await callRoute('/aoci/api/cognition', { url: `/aoci/api/cognition?project=${encodeURIComponent(real.repos[0].serverName)}`, headers: AUTH })
check('route: cognition returns metrics', cogRoute.status === 200 && cogRoute.json.ok === true && cogRoute.json.cognition.metrics.entryCount > 0)
const assetsRoute = await callRoute('/aoci/api/assets', { url: `/aoci/api/assets?project=${encodeURIComponent(real.repos[0].serverName)}`, headers: AUTH })
check('route: assets inventory returns 3 files', assetsRoute.status === 200 && assetsRoute.json.assets.length === 3)
const fileRoute = await callRoute('/aoci/api/assets/file', { url: `/aoci/api/assets/file?project=${encodeURIComponent(real.repos[0].serverName)}&name=aoci.txt`, headers: AUTH })
check('route: asset file returns text', fileRoute.status === 200 && fileRoute.json.ok === true && /#Project:/.test(fileRoute.json.text))
const before = await callRoute('/aoci/api/assets/file', { url: '/aoci/api/assets/file?project=aoci_tmp&name=aoci.code.txt', headers: AUTH })
const saveRoute = await callRoute('/aoci/api/assets', { method: 'POST', url: '/aoci/api/assets', headers: AUTH, body: { project: 'aoci_tmp', name: 'aoci.code.txt', text: before.json.text + 'c.ts[CG7T]: F:third | R:- | A:- | S:-\n', expectedSha256: before.json.sha256 } })
check('route: asset save ok', saveRoute.status === 200 && saveRoute.json.ok === true && Boolean(saveRoute.json.backup), `status=${saveRoute.status} raw=${String(saveRoute.raw).slice(0, 200)}`)
const conflictRoute = await callRoute('/aoci/api/assets', { method: 'POST', url: '/aoci/api/assets', headers: AUTH, body: { project: 'aoci_tmp', name: 'aoci.code.txt', text: 'x', expectedSha256: before.json.sha256 } })
check('route: asset save stale sha is 409', conflictRoute.status === 409 && conflictRoute.json.conflict === true, `status=${conflictRoute.status} raw=${String(conflictRoute.raw).slice(0, 200)}`)

// ---- 5. tool-level checks ------------------------------------------------------------------
const promptTool = tools.get('aoci_prompt')
const promptReal = await promptTool.execute({ project: real.repos[0].serverName })
check('tool: aoci_prompt real project', promptReal.ok === true && promptReal.prompt.includes(real.repos[0].root) && promptReal.prompt.includes(`mcp__${real.repos[0].serverName}__`))
const promptBad = await promptTool.execute({ project: 'no-such-project' })
check('tool: aoci_prompt unknown project fails cleanly', promptBad.ok === false)
const validateTool = tools.get('aoci_validate')
const valBad = await validateTool.execute({ entries: ['nope'] })
check('tool: aoci_validate flags malformed', valBad.bad === 1)
const refreshTool = tools.get('aoci_refresh')
const refreshReal = await refreshTool.execute({ project: 'aoci_aura' })
check('tool: aoci_refresh real repo', refreshReal.ok === true && typeof refreshReal.instruction === 'string')
const discoverTool = tools.get('aoci_discover')
const discoverRes = await discoverTool.execute({ root: 'E:\\test' })
check('tool: aoci_discover lists indexed repos', discoverRes.ok === true && discoverRes.candidates.filter((c) => c.hasIndex).length >= 3)

// ---- 6. readOnly instance ------------------------------------------------------------------
const roTools = new Map()
const roRoutes = new Map()
const roCtx = {
  tools: { register: (d) => { roTools.set(d.name, d); return () => {} } },
  effect: (fn) => { fn() },
  inject: (deps, cb) => {
    if (!Array.isArray(deps)) return
    if (deps.includes('webServer')) cb({ webServer: { register: ({ path: p, handler }) => { roRoutes.set(p, handler); return () => {} } }, effect: (fn) => { fn() } })
  },
  on: () => {},
  logger: { warn: () => {}, info: () => {} },
}
apply(roCtx, { projectsFile: tmpReposFile, exe: EXE, defaultEnabled: false, readOnly: true })
const roInit = await roTools.get('aoci_init').execute({ path: tmpRepo })
check('readOnly: aoci_init blocked', roInit.ok === false && /只读模式/.test(roInit.error || ''))
const roToken = await callRouteOn(roRoutes, '/aoci/api/token', { url: '/aoci/api/token' })
const roAuth = { authorization: 'Bearer ' + roToken.json.token }
const roSave = await callRouteOn(roRoutes, '/aoci/api/assets', { method: 'POST', url: '/aoci/api/assets', headers: roAuth, body: { project: 'aoci_tmp', name: 'aoci.code.txt', text: 'x' } })
check('readOnly: asset save blocked (403)', roSave.status === 403 && /只读模式/.test(roSave.json.error || ''))
const roRestore = await callRouteOn(roRoutes, '/aoci/api/assets/restore', { method: 'POST', url: '/aoci/api/assets/restore', headers: roAuth, body: { project: 'aoci_tmp', name: 'aoci.code.txt', backup: 'aoci.code.txt.20260101-000000.bak' } })
check('readOnly: asset restore blocked (403)', roRestore.status === 403 && /只读模式/.test(roRestore.json.error || ''))

// ---- 7. i18n parity ------------------------------------------------------------------------
const clientSrc = fs.readFileSync(path.join(PLUGIN, 'client.js'), 'utf8')
const zhBlock = /zh:\s*\{([\s\S]*?)\n      \},/.exec(clientSrc)
const enBlock = /en:\s*\{([\s\S]*?)\n      \},/.exec(clientSrc)
const keysOf = (block) => new Set([...block[1].matchAll(/(?:^|[,{])\s*([a-zA-Z][a-zA-Z0-9]*):/gm)].map((m) => m[1]))
const zhKeys = keysOf(zhBlock)
const enKeys = keysOf(enBlock)
const missingEn = [...zhKeys].filter((k) => !enKeys.has(k))
const missingZh = [...enKeys].filter((k) => !zhKeys.has(k))
check('i18n: zh/en key sets match', missingEn.length === 0 && missingZh.length === 0, `missingEn=${missingEn} missingZh=${missingZh}`)
const usedKeys = new Set([...clientSrc.matchAll(/\bt\('([a-zA-Z][a-zA-Z0-9]*)'/g)].map((m) => m[1]))
const undefinedKeys = [...usedKeys].filter((k) => !zhKeys.has(k))
check('i18n: every t(...) key defined', undefinedKeys.length === 0, undefinedKeys.join(','))

// ---- 8. real-repo integration --------------------------------------------------------------
for (const repo of real.repos) {
  const integrationAgent = { id: `integration-${repo.serverName}`, session: { id: `integration-${repo.serverName}`, header: { cwd: repo.root } } }
  fakeAgents.push(integrationAgent)
  const on = await tools.get('aoci_toggle').execute({ project: repo.serverName, on: true }, { agent: integrationAgent })
  await new Promise((r) => setTimeout(r, 500))
  const count = (registry ? registry.getAll(integrationAgent) : []).filter((d) => d.name.startsWith(`mcp__${repo.serverName}__`)).length
  check(`integration: ${repo.serverName} on registers 9 tools`, count === 9 && on.projects.find((p) => p.serverName === repo.serverName).enabled === true)
  const headerTool = registry ? registry.get(`mcp__${repo.serverName}__aoci_header`, integrationAgent) : undefined
  const header = headerTool ? await headerTool.execute({}) : { ok: false, content: [] }
  const text = (header.content || []).map((b) => b.text || '').join('')
  check(`integration: ${repo.serverName} aoci_header responds`, header.ok === true && text.length > 0)
  await tools.get('aoci_toggle').execute({ project: repo.serverName, on: false }, { agent: integrationAgent })
  check(`integration: ${repo.serverName} off disposes tools`, !registry || registry.getAll(integrationAgent).filter((d) => d.name.startsWith(`mcp__${repo.serverName}__`)).length === 0)
}

// ---- 9. client render smoke (fake React) ---------------------------------------------------
let viewComp = null
let stateCalls = 0
const forcedEdit = { name: 'aoci.code.txt', text: '===src===\na.ts[EG7T]: F:x | R:- | A:- | S:-\n', sha256: 'abc', bytes: 10, backups: [], busy: false, status: '' }
class FakeComponent { constructor(props) { this.props = props } }
FakeComponent.prototype.isReactComponent = true
const fakeReact = {
  createElement(type, props, ...children) {
    const p = props || {}
    const withChildren = { ...p, children: children.length <= 1 ? children[0] : children }
    if (typeof type === 'function') {
      if (type.prototype && type.prototype.isReactComponent) return new type(withChildren).render()
      return type(withChildren)
    }
    return { type, props: p, children }
  },
  useState(init) {
    stateCalls += 1
    if (stateCalls === 8) return [forcedEdit, () => {}]
    return [typeof init === 'function' ? init() : init, () => {}]
  },
  useEffect() {},
  useRef() { return { current: null } },
  Component: FakeComponent,
}
let clientModule = null
let clientModuleId = null
const sandbox = {
  window: { __ModuleLoader__: { load: (spec) => { clientModuleId = spec.id; clientModule = spec.factory((name) => (name === 'react' ? fakeReact : undefined)) } } },
  require: (name) => (name === 'react' ? fakeReact : undefined),
  console,
  localStorage: { getItem: () => null, setItem: () => {} },
  setTimeout,
  clearTimeout,
}
try {
  vm.runInNewContext(clientSrc, sandbox)
  const packageName = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'package.json'), 'utf8')).name
  check('client: module id matches package name', clientModuleId === packageName, `id=${clientModuleId} package=${packageName}`)
  const fakeSlots = {
    inject: (name, cb) => { try { cb() } catch { /* ignore */ } },
    register: (spec, comp) => { if (spec && spec.name === 'conversation.view') viewComp = comp },
  }
  clientModule.apply({ slots: fakeSlots })
  const tree = viewComp()
  check('client: module loads and view renders in edit state', Boolean(tree) && stateCalls >= 8, `stateCalls=${stateCalls}`)
} catch (error) {
  check('client: module loads and view renders in edit state', false, String(error && error.message ? error.message : error))
}

// ---- cleanup -------------------------------------------------------------------------------
await callRoute('/aoci/api/toggle', { method: 'POST', url: '/aoci/api/toggle', headers: AUTH, body: { project: 'aoci_tmp', on: false } }).catch(() => {})
for (const cleanup of cleanups.reverse()) { try { cleanup() } catch { /* ignore */ } }
try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }

console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) { console.log('FAILURES:\n' + failures.map((f) => ' - ' + f).join('\n')); process.exit(1) }
process.exit(0)
