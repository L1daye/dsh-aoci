// dsh-aoci — keeper: keep each enabled project's AOCI index from silently drifting, and re-anchor
// the model after a context compaction.
//
// Part 1 (drift): DSH has no configurable stop hook and AOCI maintenance is a model action, so drift
// is only paid when someone remembers. While an enabled project's index is unaligned, the keeper
// prepends ONE user-role notice with the finding count and the top finding kinds, at the start of a
// turn. `aoci check --json` runs off the critical path and is cached.
//
// Part 2 (compaction receipt): after a context compaction the model has lost whatever AOCI rules /
// overview it read. Instead of a vague "remember to maintain" nag, we inject a ~200-token receipt
// naming the project, entry count, index sha and index path, and telling the model to re-read
// `aoci_rules` + `aoci_overview` before touching that repository. It is delivered via `agent.inject`
// (next step, no wake) and deduped by `compactionId`. Detection uses the official in-process
// `session/event` bus (`compaction/end` is a real session event with `{compactionId, turn, error?}`).
import { randomUUID } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { runAoci } from './aoci-cli.js'
import { sha256Text } from './binary.js'
import { parseManifest, parseVolume } from './cognition.js'

const CODE_LABELS = {
  code_stale: 'stale',
  code_missing: 'missing',
  code_unbaselined: 'unbaselined',
  code_skipped: 'skipped',
  observed_pending: 'pending',
  code_volume_unbaselined: 'volume-unbaselined',
}

function runCheck(binary, root, config) {
  return new Promise((resolve) => {
    runAoci([binary, '--repo', root, 'check', '--json', ...(config.extraArgs || [])], { cwd: root, timeoutMs: config.timeoutMs })
      .then((out) => {
        let parsed
        try { parsed = JSON.parse(out.stdout) } catch {
          resolve({ ok: false, reason: (out.stderr || out.stdout || 'aoci check produced no JSON').trim().split('\n')[0] })
          return
        }
        const findings = Array.isArray(parsed.findings) ? parsed.findings : []
        const actionable = findings.filter((f) => f && f.code !== 'code_skipped')
        const byCode = new Map()
        for (const f of actionable) {
          const code = typeof f.code === 'string' ? f.code : 'other'
          byCode.set(code, (byCode.get(code) ?? 0) + 1)
        }
        resolve({ ok: true, aligned: parsed.governance_aligned === true && parsed.ok === true, count: actionable.length, byCode })
      })
      .catch((error) => resolve({ ok: false, reason: String(error && error.message ? error.message : error) }))
  })
}

function describeFindings(byCode) {
  return [...byCode.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([code, count]) => `${CODE_LABELS[code] ?? code} ${count}`).join(' / ')
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}

function noticeMessage(text, kind, summary) {
  return deepFreeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: deepFreeze({ kind, form: 'notice', summary: String(summary).slice(0, 120) }),
  })
}

/** Read the facts a compaction receipt needs, straight from the repository's index assets. */
async function readIndexFact(root) {
  const manifestText = await fsp.readFile(path.join(root, 'aoci.txt'), 'utf8').catch(() => null)
  if (manifestText === null) return null
  const manifest = parseManifest(manifestText)
  const project = (manifest.meta && manifest.meta.Project) ? manifest.meta.Project : path.basename(root)
  const codeVolume = (manifest.volumes || []).find((v) => v.kind === 'code' && v.path)
  const codePath = codeVolume ? codeVolume.path : 'aoci.code.txt'
  const codeText = await fsp.readFile(path.join(root, codePath), 'utf8').catch(() => '')
  const entries = codeText ? parseVolume(codeText, root).length : 0
  return { project, name: path.basename(root), entries, sha: sha256Text(codeText), indexPath: path.join(root, 'aoci.txt') }
}

/**
 * Install the keeper on `ctx`.
 * @param {object} ctx - plugin context (needs `.on`).
 * @param {{enabled:boolean, binary:string|undefined, resolveTargets:(agent?:object)=>Array<{slug:string,root:string,name:string,primary?:boolean}>, refreshIntervalMs?:number, reminderCooldownMs?:number, minFindings?:number, timeoutMs?:number, extraArgs?:string[], receiptEnabled?:boolean}} opts
 */
export function installKeeper(ctx, opts) {
  if (!ctx || typeof ctx.on !== 'function') return
  if (!opts.enabled) return
  const config = {
    refreshIntervalMs: Number.isFinite(opts.refreshIntervalMs) ? opts.refreshIntervalMs : 120000,
    reminderCooldownMs: Number.isFinite(opts.reminderCooldownMs) ? opts.reminderCooldownMs : 600000,
    minFindings: Number.isFinite(opts.minFindings) ? opts.minFindings : 1,
    timeoutMs: Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 20000,
    extraArgs: Array.isArray(opts.extraArgs) ? opts.extraArgs : [],
  }
  const cache = new Map() // root -> { at, pending, summary }
  const lastReminder = new Map() // root -> { at, turn }

  function refresh(root) {
    const entry = cache.get(root)
    const now = Date.now()
    if (entry) {
      if (entry.pending) return entry.pending
      if (now - entry.at < config.refreshIntervalMs) return Promise.resolve()
    }
    const binary = opts.binary
    if (!binary) return Promise.resolve()
    const pending = runCheck(binary, root, config)
      .then((summary) => cache.set(root, { at: Date.now(), pending: null, summary }))
      .catch(() => cache.set(root, { at: Date.now(), pending: null, summary: { ok: false } }))
    cache.set(root, { at: entry?.at ?? 0, pending, summary: entry?.summary ?? { ok: false } })
    return pending
  }

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (!decision || decision.kind !== 'enter') return decision
    let targets = []
    try { targets = opts.resolveTargets(payload && payload.agent) || [] } catch { targets = [] }
    if (targets.length === 0) return decision
    const turn = payload && (payload.turn ?? payload.position?.turn) !== undefined ? (payload.turn ?? payload.position?.turn) : null

    const lines = []
    let changed = 0
    for (const target of targets) {
      const entry = cache.get(target.root)
      if (!entry || Date.now() - entry.at >= config.refreshIntervalMs) void refresh(target.root)
      const summary = entry?.summary
      if (!summary || !summary.ok || summary.aligned) continue
      if ((summary.count ?? 0) < config.minFindings) continue
      const mark = lastReminder.get(target.root)
      if (mark && turn !== null && mark.turn === turn) continue
      if (mark && Date.now() - mark.at < config.reminderCooldownMs) continue
      lastReminder.set(target.root, { at: Date.now(), turn })
      const kinds = describeFindings(summary.byCode || new Map())
      lines.push(`- ${target.name}: ${summary.count} findings${kinds ? `（${kinds}）` : ''}`)
      changed += 1
    }
    if (changed === 0) return decision

    const text = 'AOCI 认知索引未对齐（governance_aligned=false）：\n'
      + lines.join('\n') + '\n'
      + '本轮改动完成后：先 `aoci_maintain` 领取批次并提交，再 `aoci check` 确认归零'
    const messages = Array.isArray(decision.messages) ? decision.messages : []
    return { ...decision, messages: [noticeMessage(text, 'aoci-keeper', text.split('\n')[0]), ...messages] }
  })

  // ---- compaction receipt (Part 2) ---------------------------------------------------------
  if (opts.receiptEnabled === false) return
  const seenCompactions = new Set()

  async function deliverReceipt(agent, targets) {
    try {
      const cwd = agent && agent.session && agent.session.header ? agent.session.header.cwd : undefined
      const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
      const target = (cwd && targets.find((t) => norm(t.root) === norm(cwd)))
        || targets.find((t) => t.primary)
        || targets[0]
      if (!target) return
      const fact = await readIndexFact(target.root)
      if (!fact) return
      const text = [
        '[AOCI] 上下文已压缩，认知可能已丢失。',
        `- 项目: ${fact.name}  条目: ${fact.entries}  index_sha: ${fact.sha.slice(0, 12)}…`,
        `- 索引: ${fact.indexPath}`,
        '- 接下来要动这个仓库前：先 aoci_rules + aoci_overview，再改代码；不要凭记忆。',
      ].join('\n')
      agent.inject(noticeMessage(text, 'aoci-receipt', `AOCI compaction receipt · ${fact.name}`))
    } catch { /* receipt is best effort */ }
  }

  function registerReceiptBus(scope) {
    if (!scope || typeof scope.on !== 'function') return
    scope.on('session/event', (session, event) => {
      try {
        if (!event || event.type !== 'compaction/end') return
        if (event.data && event.data.error !== undefined) return
        const id = event.data && event.data.compactionId !== undefined ? String(event.data.compactionId) : String(event.seq ?? '')
        if (seenCompactions.has(id)) return
        seenCompactions.add(id)
        if (seenCompactions.size > 200) seenCompactions.clear()
        const agents = scope.agents
        if (!agents || typeof agents.roots !== 'function') return
        const agent = agents.roots().find((a) => a && (a.session === session || (a.session && session && a.session.id === session.id)))
        if (!agent || typeof agent.inject !== 'function') return
        let targets = []
        try { targets = opts.resolveTargets(agent) || [] } catch { targets = [] }
        if (targets.length === 0) return
        void deliverReceipt(agent, targets)
      } catch { /* never break the session bus */ }
    })
  }

  const injectAgents = typeof ctx.inject === 'function' ? ctx.inject.bind(ctx) : null
  if (injectAgents) {
    try { injectAgents(['agents'], (scope) => registerReceiptBus(scope)); return } catch { /* fall through */ }
  }
  try { if (ctx.agents) registerReceiptBus(ctx) } catch { /* no agents service */ }
}
