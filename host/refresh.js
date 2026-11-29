// dsh-aoci — incremental refresh plan.
//
// "Will the index update itself?" No — AOCI maintenance is a model action, not a background job. But
// we can answer the useful half: since the last maintained commit, which files changed? The model
// then runs aoci_maintain and re-authors only the affected entries instead of the whole index.
// (Ported in spirit from dsh-aoci's refresh.ts / workspace.ts.)
import { execFileSync } from 'node:child_process'
import { sanitizedEnv } from './env.js'

/** Run a git command and return trimmed stdout, or '' on any failure. */
function git(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 20000, windowsHide: true, maxBuffer: 32 * 1024 * 1024, env: sanitizedEnv() }).trim()
  } catch {
    return ''
  }
}

/** Whether a path is a git work tree. */
export function isGitRepo(root) {
  const out = git(root, ['rev-parse', '--is-inside-work-tree'])
  return out === 'true'
}

/** AOCI's own generated assets: they change on every maintain, so they are not "source changed". */
function isAociAsset(file) {
  const f = String(file).replaceAll('\\', '/')
  return f === 'aoci.txt' || f === 'aoci.meta.txt' || f === 'aoci.code.txt' || f === 'AGENTS.md' || f.startsWith('.aoci/')
}

/** HEAD commit sha, or '' when detached/missing. */
export function gitHead(root) {
  return git(root, ['rev-parse', 'HEAD'])
}

/** Working-tree dirty state. */
export function gitDirty(root) {
  return git(root, ['status', '--porcelain']) !== ''
}

/**
 * Build a refresh plan: changed + untracked files since `sinceHead`, plus a model instruction to
 * maintain only the affected entries.
 * @param {{root:string, sinceHead?:string, maxFiles?:number}} input
 */
export function buildRefreshPlan(input) {
  const root = input.root
  const maxFiles = Number.isFinite(input.maxFiles) ? Math.max(1, Math.trunc(input.maxFiles)) : 60
  const head = gitHead(root)
  const base = typeof input.sinceHead === 'string' && input.sinceHead.trim() ? input.sinceHead.trim() : ''
  let changed = []
  let note = ''
  if (!isGitRepo(root)) {
    return { head, base, changed: [], untracked: [], instruction: '不是 Git 仓库：' + root + '（无法计算变更集）' }
  }
  if (base && head) {
    const diff = git(root, ['diff', '--name-only', base, 'HEAD'])
    changed = diff ? diff.split(/\r?\n/).filter(Boolean) : []
  } else if (head) {
    note = '（无基线 commit：列出最近一次提交涉及的文件）'
    const last = git(root, ['show', '--name-only', '--pretty=format:', 'HEAD'])
    changed = last ? last.split(/\r?\n/).filter(Boolean) : []
  }
  const status = git(root, ['status', '--porcelain'])
  const untracked = status
    ? status.split(/\r?\n/).filter((l) => l.startsWith('??')).map((l) => l.slice(3).trim()).filter((f) => !isAociAsset(f))
    : []
  changed = changed.filter((f) => !isAociAsset(f))
  const shownChanged = changed.slice(0, maxFiles)
  const shownUntracked = untracked.slice(0, maxFiles)
  const instruction = [
    'AOCI 增量维护建议' + (note ? ' ' + note : ''),
    `仓库: ${root}`,
    `基线: ${base || '(未记录)'}  当前 HEAD: ${(head || 'n/a').slice(0, 12)}`,
    `变更文件 ${changed.length} 个${changed.length > shownChanged.length ? `（显示前 ${shownChanged.length}）` : ''}:`,
    ...(shownChanged.length ? shownChanged.map((f) => '  - ' + f) : ['  （无）']),
    `未跟踪 ${untracked.length} 个:`,
    ...(shownUntracked.length ? shownUntracked.map((f) => '  + ' + f) : ['  （无）']),
    '',
    '收尾顺序：格式化 → Lint/测试 → aoci_maintain（无参，会为新增/变更文件生成候选）→ 分批 aoci_update_entry（先用 aoci_validate 本地预校验）→ aoci check 证明归零。',
    '只重维护上面受影响的条目，不要全量重建。',
  ].join('\n')
  return { head, base, changed, untracked, instruction }
}
