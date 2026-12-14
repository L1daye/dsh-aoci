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
 * @param {{enabled:boolean, binary:string|undefined, resolveTargets:(agent?:object)=>Array<{slug:string,root:string,name:string,primary?:boolean}>, refreshIntervalMs?:number, reminderCooldownMs?:number, minFindings?:number, timeoutMs?:number, extraArgs?:string[], receiptEnabled?:boolean, reanchorEnabled?:boolean, reanchorAuto?:boolean, reanchorManual?:boolean, reanchorReportOn?:'manual'|'always'|'off', reanchorCooldownMs?:number, reanchorMaxPerTurn?:number}} opts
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
    reanchorEnabled: opts.reanchorEnabled !== false,
    reanchorAuto: opts.reanchorAuto !== false,
    reanchorManual: opts.reanchorManual !== false,
    reanchorReportOn: ['manual', 'always', 'off'].includes(opts.reanchorReportOn) ? opts.reanchorReportOn : 'manual',
    reanchorCooldownMs: Number.isFinite(opts.reanchorCooldownMs) ? Math.max(0, opts.reanchorCooldownMs) : 10000,
    reanchorMaxPerTurn: Number.isFinite(opts.reanchorMaxPerTurn) ? Math.max(0, Math.trunc(opts.reanchorMaxPerTurn)) : 1,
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

  // ---- compaction reanchor (Part 2) ---------------------------------------------------------
  if (opts.receiptEnabled === false) return
  const seenCompactions = new Set()
  const lastReanchor = new Map() // session id -> { at, turn, count }

  function reanchorMessage(target, fact, { manual, report, compactionId }) {
    const serverName = target.slug || target.name
    const prefix = `mcp__${serverName}__`
    const lines = [
      '[AOCI REANCHOR]',
      '上下文已压缩，本会话的 AOCI 认知需要重建。',
      `- 项目: ${fact.name} (${fact.project || fact.name})`,
      `- 索引: ${fact.indexPath}`,
      `- 条目: ${fact.entries}  index_sha: ${fact.sha.slice(0, 12)}…`,
      '',
      '在继续任何业务操作前，必须按顺序执行：',
      `1. 调用 ${prefix}aoci_rules；`,
      `2. 调用 ${prefix}aoci_overview({ refresh_reasons: ["context_compaction"], refresh_event_id: "compaction:${compactionId}" })；`,
      '3. 完整处理 next_cursor / host_delivery_confirmation / model_cognition_attestation，Challenge 通过前不要开始业务操作。',
    ]
    if (report) {
      lines.push(
        '',
        '完成 Attestation 后，输出「AOCI 掌握度报告」：',
        '- 项目：<name>',
        '- 索引：<entry_count>/<source_count> entries，coverage <coverage_percent>%，S coverage <s_coverage>%，governance_aligned <true/false>',
        '- 各项掌握度：按 AOCI 索引的目录/Tag 分组逐项列出 0-100%，每项附一句依据',
        '- 整体 system-framework mastery：<system_mastery_percent>%',
        '- 是否可接手开发：是/否（并列出阻塞项）',
      )
    } else {
      lines.push('', '完成 Attestation 后继续原任务，不要额外输出掌握度报告。')
    }
    return noticeMessage(lines.join('\n'), 'aoci-reanchor', `AOCI reanchor · ${fact.name}`)
  }

  async function pickTarget(agent, targets) {
    const cwd = agent && agent.session && agent.session.header ? agent.session.header.cwd : undefined
    const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    const ordered = [...targets].sort((a, b) => {
      const ac = cwd && norm(a.root) === norm(cwd) ? 0 : 1
      const bc = cwd && norm(b.root) === norm(cwd) ? 0 : 1
      if (ac !== bc) return ac - bc
      return (a.primary ? 0 : 1) - (b.primary ? 0 : 1)
    })
    for (const target of ordered) {
      const fact = await readIndexFact(target.root)
      if (fact) return { target, fact }
    }
    return undefined
  }

  async function deliverReanchor(agent, targets, event) {
    if (!config.reanchorEnabled) return
    try {
      const data = event && event.data && typeof event.data === 'object' ? event.data : {}
      const manual = typeof data.sourceCommandId === 'string' || data.turn === null
      if (manual ? !config.reanchorManual : !config.reanchorAuto) return
      const sessionId = String((agent && agent.id) || (agent && agent.session && agent.session.id) || '__unknown__')
      const now = Date.now()
      const mark = lastReanchor.get(sessionId)
      if (mark && now - mark.at < config.reanchorCooldownMs) return
      if (config.reanchorMaxPerTurn > 0 && data.turn !== null && mark && mark.turn === data.turn && mark.count >= config.reanchorMaxPerTurn) return
      const picked = await pickTarget(agent, targets)
      if (!picked) return
      lastReanchor.set(sessionId, {
        at: now,
        turn: data.turn ?? null,
        count: (mark && mark.turn === (data.turn ?? null) ? mark.count : 0) + 1,
      })
      const report = config.reanchorReportOn === 'always' || (config.reanchorReportOn === 'manual' && manual)
      const message = reanchorMessage(picked.target, picked.fact, { manual, report, compactionId: String(data.compactionId ?? '') })
      if (manual) {
        if (typeof agent.followup === 'function') agent.followup(message)
        else if (typeof agent.inject === 'function') agent.inject(message)
      } else if (typeof agent.steer === 'function') agent.steer(message)
      else if (typeof agent.inject === 'function') agent.inject(message)
    } catch { /* reanchor is best effort */ }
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
        if (!agents) return
        const roots = typeof agents.list === 'function' ? agents.list() : (typeof agents.roots === 'function' ? agents.roots() : null)
        if (!roots) return
        const agent = roots.find((a) => a && (a.session === session || (a.session && session && a.session.id === session.id)))
        if (!agent || (typeof agent.followup !== 'function' && typeof agent.steer !== 'function' && typeof agent.inject !== 'function')) return
        let targets = []
        try { targets = opts.resolveTargets(agent) || [] } catch { targets = [] }
        if (targets.length === 0) return
        void deliverReanchor(agent, targets, event)
      } catch { /* never break the session bus */ }
    })
  }

  const injectAgents = typeof ctx.inject === 'function' ? ctx.inject.bind(ctx) : null
  if (injectAgents) {
    try { injectAgents(['agents'], (scope) => registerReceiptBus(scope)); return } catch { /* fall through */ }
  }
  try { if (ctx.agents) registerReceiptBus(ctx) } catch { /* no agents service */ }
}
