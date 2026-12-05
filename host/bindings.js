// dsh-aoci — per-session project bindings.
//
// A project switch belongs to one Session, never to the whole Harness process. The durable state
// keeps one record per Session id; the plugin derives each step's tool visibility from that record,
// so two Sessions can work in different repositories without inheriting each other's AOCI tools.
import path from 'node:path'

/** Pseudo-Session used by direct tool calls and the panel when no Agent is attached. */
export const GLOBAL_SESSION = '__global__'

const normalize = (value) => path.resolve(String(value || '')).replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()

/** Whether one Session id is bound to one project root. */
export function isSessionBound(state, sessionId, root) {
  return projectsOfSession(state, sessionId).includes(root)
}

/** Project roots recorded for a Session, deduplicated and stable-ordered. */
export function projectsOfSession(state, sessionId) {
  if (!sessionId || !state || typeof state !== 'object') return []
  const records = state.sessions
  if (!records || typeof records !== 'object' || Array.isArray(records)) return []
  const record = records[sessionId]
  if (!record || !Array.isArray(record.projects)) return []
  return [...new Set(record.projects.filter((root) => typeof root === 'string' && root !== ''))]
}

/** Add or remove one project for one Session and return the updated record. */
export function bindProject(state, sessionId, root, enabled) {
  if (!state.sessions || typeof state.sessions !== 'object' || Array.isArray(state.sessions)) state.sessions = {}
  const current = new Set(projectsOfSession(state, sessionId))
  if (enabled) current.add(root)
  else current.delete(root)
  state.sessions[sessionId] = {
    ...(state.sessions[sessionId] && typeof state.sessions[sessionId] === 'object' ? state.sessions[sessionId] : {}),
    projects: [...current],
    updatedAt: new Date().toISOString(),
  }
  return state.sessions[sessionId]
}

/** Number of Sessions (including the direct-call pseudo-session) bound to one root. */
export function countBoundSessions(state, root, sessionIds = undefined) {
  const ids = Array.isArray(sessionIds) ? sessionIds : Object.keys(state?.sessions || {})
  let count = 0
  for (const sessionId of ids) if (isSessionBound(state, sessionId, root)) count += 1
  return count
}

/** Longest project root containing `cwd`, or undefined when none does. */
export function matchProjectByCwd(repos, cwd) {
  if (typeof cwd !== 'string' || cwd.trim() === '') return undefined
  const target = normalize(cwd)
  let best
  for (const repo of repos || []) {
    const root = normalize(repo.root)
    if (root === '' || (target !== root && !target.startsWith(root + '/'))) continue
    if (best === undefined || root.length > normalize(best.root).length) best = repo
  }
  return best
}

/** Upgrade any historical state object to the sessions shape without discarding old keys. */
export function normalizeBindingState(raw) {
  const state = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {}
  if (!state.sessions || typeof state.sessions !== 'object' || Array.isArray(state.sessions)) state.sessions = {}
  return state
}
