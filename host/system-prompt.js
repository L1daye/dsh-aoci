// dsh-aoci — optional cognition-discipline system-prompt section (D5).
//
// Off by default. When the operator turns `promptSection` on, a short section is injected so the model
// starts a session with the AOCI workflow in front of it (rules + overview first, maintain + verify at
// the end). The systemPrompt service is injected dynamically so the plugin loads without it.
export function installSystemPrompt(ctx, projects, opts = {}) {
  if (!opts.enabled) return
  const lines = [
    'AOCI 认知纪律（由 dsh-aoci 插件注入）：',
    ...((projects || []).map((p) => `- ${p.slug} (${p.root}): 开工先读 aoci_rules + 完整 aoci_overview；收尾按 aoci_maintain 纪律`) ),
    '1) 会话开始、接手任务或压缩后：先建立/恢复认知 —— 一次 aoci_rules + 一次完整 aoci_overview；',
    '2) 业务收尾顺序：格式化 → Lint/测试 → git diff → aoci_maintain（无参）→ 整批 aoci_update_entry → aoci check 证明归零；',
    '3) 提交前先用 aoci_validate 本地预校验 Entry（F≤160 / R≤360≤8项 / A≤400≤6项 / S 按重要度档）；',
    '4) 语义（F/R/A/S、标签）必须由你阅读真实源码后生成，禁止用 AST/正则/模板代写；',
    '5) 维护完成后再改动受管文件会使旧维护失效，需重新 maintain。',
  ]
  if (opts.readOnly) lines.push('6) 只读模式已开启：禁止 init/scan/maintain 等写操作。')
  const text = lines.join('\n')
  const add = (scope) => { try { if (scope && scope.systemPrompt) scope.systemPrompt.section({ name: 'aoci:cognition', order: 300, interpolate: false, text }) } catch { /* ignore */ } }
  const inject = ctx && typeof ctx.inject === 'function' ? ctx.inject.bind(ctx) : null
  if (inject) { try { inject(['systemPrompt'], (s) => add(s)); return } catch { /* fall through */ } }
  add(ctx)
}
