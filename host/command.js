// dsh-aoci — `/aoci` slash command (D4).
//
// One command that locates the repository (explicit path, else session cwd walking up, else the
// primary project), onboards it (init/scan + register + switch on live), then steers the current agent
// to start building or maintaining the index. The command service is injected dynamically so the
// plugin still loads where no command adapter exists.
import { randomUUID } from 'node:crypto'

export function installAociCommand(ctx, deps) {
  const register = (commands) => {
    try {
      commands.register({
        name: 'aoci',
        description: 'Onboard this repository into AOCI: init/scan + switch on live, then let the current AI start building the index.',
        handler: async (invocation) => {
          try {
            const rawInput = String((invocation && invocation.rawInput) || '').trim()
            const tokens = rawInput.split(/\s+/).filter(Boolean)
            let pathArg = ''
            let skipScan = false
            for (const tk of tokens) {
              if (tk === '--skip-scan' || tk === '--skipScan') skipScan = true
              else if (!tk.startsWith('--') && !pathArg) pathArg = tk
            }
            const cwd = invocation && invocation.agent && invocation.agent.session && invocation.agent.session.header
              ? invocation.agent.session.header.cwd
              : (invocation && invocation.agent && invocation.agent.session ? invocation.agent.session.cwd : undefined)
            const root = pathArg ? deps.resolvePath(pathArg) : await deps.locateRepo(cwd)
            if (!root) return { kind: 'error', text: 'No Git repository found. Use /aoci <absolute-path>, or bind a project first.' }
            const res = await deps.onboard(root, { scan: !skipScan, sessionId: invocation && invocation.agent && invocation.agent.id ? invocation.agent.id : undefined })
            const stepText = (res.steps || []).map((s) => `${s.step}: ${s.ok ? 'OK' : 'FAIL'}${s.detail ? ' — ' + s.detail : ''}`).join('\n')
            if (!res.ok) return { kind: 'error', text: 'Onboard failed: ' + (res.error || '') + '\n' + stepText }
            try {
              if (invocation && invocation.agent && typeof invocation.agent.steer === 'function') {
                invocation.agent.steer({ id: randomUUID(), role: 'user', content: [{ type: 'text', text: deps.steerText(res) }], source: { kind: 'user' } })
              }
            } catch { /* steer is best effort */ }
            return { kind: 'success', text: `AOCI ready: ${res.title || root} (serverName=${res.serverName}). The current AI has been asked to build/maintain the index.\n${stepText}` }
          } catch (error) {
            return { kind: 'error', text: '/aoci failed: ' + (error && error.message ? error.message : error) }
          }
        },
      })
    } catch { /* command service shape differs: skip silently */ }
  }
  const inject = ctx && typeof ctx.inject === 'function' ? ctx.inject.bind(ctx) : null
  if (inject) {
    try { inject(['commands'], (c) => { if (c && c.commands) register(c.commands) }); return } catch { /* fall through */ }
  }
  try { if (ctx.commands) register(ctx.commands) } catch { /* no command service */ }
}
