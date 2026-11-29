// dsh-aoci — cognition view data layer (pure Node, read-only).
//
// Answers one question the panel tab exists for: what did AOCI actually do for this repo, and what
// is it worth? Everything comes from artifacts already in the repository — this module never calls
// the aoci CLI, never writes, and never touches aoci.txt / .aoci. It parses the code volume (F/R/A/S),
// replays `git log -p -- aoci.code.txt` as a change ledger, lists verify history, and inventories the
// index assets. (Ported from dsh-aoci-panel's cognition.js.)
import { promises as fsp } from 'node:fs'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { sanitizedEnv } from './env.js'

const COMMIT_LIMIT = 8
const LEDGER_F_LIMIT = 200
const VERIFY_LIMIT = 10
const GIT_TIMEOUT_MS = 20000

const ASSET_SPEC = [
  { path: 'aoci.txt', use: '项目根卷：Header/Meta 规则与全局认知入口' },
  { path: 'aoci.code.txt', use: '代码卷：逐文件认知（F/R/A/S）' },
  { path: 'aoci.meta.txt', use: '元卷：项目级共享规则与标签字典' },
  { path: join('.aoci', 'baseline.json'), use: '基线指纹：受管源文件的内容哈希' },
  { path: join('.aoci', 'ledger.jsonl'), use: '治理账本：每次 maintain/verify 的审计记录' },
  { path: join('.aoci', 'verify_history'), use: '校验历史：最近若干次 verify 记录', dir: true },
]

const str = (v) => (v === undefined || v === null ? '' : String(v))
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
const clip = (v, n) => { const t = str(v); return t.length > n ? t.slice(0, n) + '…' : t }
const norm = (v) => str(v).replace(/\\/g, '/').replace(/\/+$/, '')
const winJoin = (dir, leaf) => str(dir).replace(/[\\/]+$/, '') + '\\' + str(leaf)

/** Parse the root manifest: `#Key: value` into meta, `#Volume: k=v ...` into volumes. */
export function parseManifest(raw) {
  const meta = {}
  const volumes = []
  for (const line of str(raw).split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    if (trimmed.indexOf('#Volume:') === 0) {
      const kv = {}
      for (const part of trimmed.slice(8).trim().split(/\s+/)) {
        const at = part.indexOf('=')
        if (at > 0) kv[part.slice(0, at)] = part.slice(at + 1)
      }
      volumes.push({ id: str(kv.id), kind: str(kv.kind), path: str(kv.path), format: str(kv.format), state: str(kv.state) })
    } else if (trimmed.charAt(0) === '#') {
      const at = trimmed.indexOf(':')
      if (at > 1) meta[trimmed.slice(1, at).trim()] = trimmed.slice(at + 1).trim()
    }
  }
  return { meta, volumes }
}

/** Parse a volume file into entries (F/R/A/S), keyed by `===<dir>===` sections. */
export function parseVolume(raw, repoRoot) {
  const entries = []
  let dir = ''
  for (const line of str(raw).split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.charAt(0) === '#') continue
    if (trimmed.indexOf('===') === 0) { dir = trimmed.replace(/^=+/, '').replace(/=+$/, '').trim(); continue }
    const head = /^(.+?)\[([^\]]*)\]:\s*(.*)$/.exec(trimmed)
    if (!head) continue
    const rest = head[3]
    let f = rest, r = '', a = '', s = ''
    const iS = rest.lastIndexOf(' | S:')
    const iA = rest.lastIndexOf(' | A:')
    const iR = rest.lastIndexOf(' | R:')
    if (iR > 2 && iA > iR && iS > iA) { f = rest.slice(2, iR); r = rest.slice(iR + 6, iA); a = rest.slice(iA + 6, iS); s = rest.slice(iS + 6) }
    else if (rest.indexOf('F:') === 0) { f = rest.slice(2) }
    const dirNorm = norm(dir)
    const rootLow = norm(repoRoot).toLowerCase()
    const rel = rootLow && dirNorm.toLowerCase().indexOf(rootLow) === 0 ? dirNorm.slice(norm(repoRoot).length).replace(/^\/+/, '') : ''
    entries.push({ id: (rel ? rel + '/' : '') + head[1].trim(), name: head[1].trim(), dir: rel, tags: head[2].trim(), f: f.trim(), r: r.trim(), a: a.trim(), s: s.trim() })
  }
  return entries
}

/** Parse `git log -p` into per-commit add/del/update ops on entries. */
export function parseCommitLog(raw) {
  const commits = []
  let current = null
  let dir = ''
  const push = () => { if (current) commits.push(current) }
  for (const line of str(raw).split(/\r?\n/)) {
    if (line.indexOf('@@@') === 0) {
      push()
      const parts = line.slice(3).split('|')
      current = { hash: str(parts[0]).trim(), date: str(parts[1]).trim(), subject: str(parts.slice(2).join('|')).trim(), ops: [] }
      dir = ''
      continue
    }
    if (!current) continue
    const marker = line.charAt(0)
    if (marker !== '+' && marker !== '-' && marker !== ' ') continue
    const body = line.slice(1)
    const section = /^=+\s*(.*?)\s*=+$/.exec(body.trim())
    if (section) { dir = section[1]; continue }
    const head = /^(.+?)\[([^\]]*)\]:\s*(.*)$/.exec(body.trim())
    if (!head) continue
    const kind = marker === '+' ? 'add' : marker === '-' ? 'del' : 'ctx'
    if (kind === 'ctx') continue
    const rest = head[3]
    let f = rest
    if (rest.indexOf('F:') === 0) { const iR = rest.indexOf(' | R:'); f = iR > 2 ? rest.slice(2, iR) : rest.slice(2) }
    current.ops.push({ kind, name: head[1].trim(), tags: head[2].trim(), dir: norm(dir), f: clip(f.trim(), LEDGER_F_LIMIT) })
  }
  push()
  for (const commit of commits) {
    const seen = {}
    for (const op of commit.ops) {
      const key = op.dir + '/' + op.name
      if (op.kind === 'add' && seen[key] === 'del') { op.kind = 'update'; seen[key] = 'update' } else seen[key] = op.kind
    }
    commit.ops = commit.ops.filter((op) => op.kind !== 'del' || seen[op.dir + '/' + op.name] !== 'update')
    commit.changed = commit.ops.length
  }
  return commits
}

function runCapture(file, args, cwd) {
  return new Promise((resolve) => {
    let settled = false
    const done = (v) => { if (!settled) { settled = true; resolve(v) } }
    try { execFile(file, args, { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true, maxBuffer: 32 * 1024 * 1024, env: sanitizedEnv() }, (error, stdout) => done(error ? '' : str(stdout))) } catch { done('') }
    setTimeout(() => done(''), GIT_TIMEOUT_MS + 2000).unref?.()
  })
}

async function listDirSafe(dir) {
  try { return (await fsp.readdir(join(dir), { withFileTypes: true })).map((i) => ({ name: i.name, dir: i.isDirectory() })) } catch { return [] }
}
async function statSafe(p) {
  try { const info = await fsp.stat(p); return { size: info.size, mtime: info.mtimeMs, dir: info.isDirectory() } } catch { return null }
}
async function readVerifies(repo) {
  const dir = join(repo, '.aoci', 'verify_history')
  const files = (await listDirSafe(dir)).filter((i) => i.dir === false && /\.txt$/i.test(i.name)).map((i) => i.name).sort().reverse().slice(0, VERIFY_LIMIT)
  const out = []
  for (const name of files) {
    let text = ''
    try { text = await fsp.readFile(join(dir, name), 'utf8') } catch { continue }
    const result = clip(str(text).split(/\r?\n/)[0], 160)
    const composite = (/composite_identity:\s*([0-9a-f]{64})/i.exec(text) || [])[1] || ''
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/.exec(name)
    const ms = m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null
    out.push({ file: name, time: ms, result, composite })
  }
  return out
}

/** Aggregate entries by directory: entry count, S coverage count, C9 count. */
export function aggregateDirs(entries) {
  const map = new Map()
  for (const e of entries) {
    const key = e.dir || '.'
    const row = map.get(key) || { dir: key, count: 0, sCount: 0, c9: 0 }
    row.count += 1
    if (e.s && e.s !== '-') row.sCount += 1
    if (/C9/.test(e.tags)) row.c9 += 1
    map.set(key, row)
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.dir.localeCompare(b.dir))
}

/**
 * Collect the full cognition view for one repo.
 * @param {string} repo - absolute repo root.
 * @param {object|null} governance - `aoci check --json` facts, or null when unavailable.
 */
export async function collectCognition(repo, governance) {
  const manifestRaw = await fsp.readFile(winJoin(repo, 'aoci.txt'), 'utf8').catch(() => null)
  if (manifestRaw === null) return { hasIndex: false, repo }
  const manifest = parseManifest(manifestRaw)
  const entries = []
  for (const volume of manifest.volumes) {
    if (volume.kind !== 'code' && volume.kind !== 'database') continue
    if (!volume.path) continue
    const body = await fsp.readFile(winJoin(repo, volume.path), 'utf8').catch(() => null)
    if (body === null) continue
    for (const entry of parseVolume(body, repo)) entries.push({ ...entry, domain: volume.kind })
  }
  const constraints = entries.filter((e) => e.s && e.s !== '-').map((e) => ({ id: e.id, name: e.name, dir: e.dir, tags: e.tags, s: e.s }))
  const log = await runCapture('git', ['-C', repo, 'log', '-p', '-' + String(COMMIT_LIMIT), '--date=iso-strict', '--format=@@@%h|%ad|%s', '--', 'aoci.code.txt'], repo)
  const commits = parseCommitLog(log)
  const assets = []
  for (const spec of ASSET_SPEC) {
    const info = await statSafe(winJoin(repo, spec.path))
    const volume = manifest.volumes.filter((item) => norm(item.path) === norm(spec.path))[0]
    assets.push({ path: spec.path.replace(/\\/g, '/'), use: spec.use, exists: info !== null, size: info ? (spec.dir ? null : info.size) : null, mtime: info ? info.mtime : null, missing: volume ? volume.state === 'missing' : false })
  }
  const verifies = await readVerifies(repo)
  const govAvailable = governance !== null && governance !== undefined && typeof governance === 'object' && !Array.isArray(governance) && Object.keys(governance).length > 0
  const g = govAvailable ? governance : {}
  const drift = g.code_drift || {}
  const budget = g.budget || {}
  const scope = g.managed_scope || {}
  const sCov = Array.isArray(budget.s_coverage) ? budget.s_coverage : []
  const latest = commits[0] || null
  const textEntries = entries.length
  const textS = constraints.length
  const sourceCount = govAvailable ? num(g.code_source_count) : null
  const entryCount = govAvailable ? num(g.code_entry_count) : textEntries
  const sEntries = govAvailable ? sCov.reduce((sum, row) => sum + num(row.entries), 0) : textEntries
  const sPresent = govAvailable ? sCov.reduce((sum, row) => sum + num(row.s_present), 0) : textS
  const metrics = {
    governanceAvailable: govAvailable,
    project: str(manifest.meta.Project),
    sourceCount,
    entryCount,
    coveragePct: sourceCount !== null && sourceCount > 0 ? Math.round((entryCount / sourceCount) * 100) : null,
    blindSpots: sourceCount !== null ? Math.max(sourceCount - entryCount, 0) : null,
    sEntries, sPresent,
    sPct: sEntries > 0 ? Math.round((sPresent / sEntries) * 100) : null,
    budgetTokens: govAvailable ? num(budget.whole_index_tokens) : null,
    budgetTarget: govAvailable ? num(budget.target_tokens) : null,
    budgetPct: govAvailable && num(budget.target_tokens) > 0 ? Math.round((num(budget.whole_index_tokens) / num(budget.target_tokens)) * 100) : null,
    budgetStatus: govAvailable ? str(budget.status) : null,
    aligned: govAvailable ? g.governance_aligned === true : null,
    driftCount: govAvailable ? num(drift.missing) + num(drift.orphan) + num(drift.stale) + num(drift.unbaselined) : null,
    pendingTransactions: govAvailable ? num(g.pending_transactions) : null,
    scopeIndex: govAvailable ? num(scope.index_count) : null,
    latest: latest ? { hash: latest.hash, date: latest.date, subject: latest.subject, changed: latest.changed } : null,
    changeCount: commits.reduce((sum, c) => sum + c.changed, 0),
  }
  return {
    hasIndex: true,
    repo,
    degraded: !govAvailable,
    reason: govAvailable ? null : '治理快照不可用：覆盖/预算/对齐等指标暂缺，账本、约束、地图、资产不受影响。',
    metrics, constraints, dirs: aggregateDirs(entries), commits, verifies, assets,
  }
}
