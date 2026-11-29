// dsh-aoci — child-process env whitelist.
//
// The aoci child is spawned with a *sanitized* environment: only the OS essentials it needs to
// run, plus AOCI_DB_* (database credential references the user deliberately set) and any names the
// operator explicitly whitelists. Everything else in the Harness process env — other agents' API
// keys, DSH_* facts, unrelated tokens — never reaches the child. (Ported from dsh-aoci's
// sanitizedEnv.)
const ALWAYS = new Set([
  'PATH', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'ComSpec', 'COMSPEC', 'PATHEXT', 'windir', 'WINDIR', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_ARCHITEW6432', 'OS', 'HOMEDRIVE', 'HOMEPATH', 'PROGRAMDATA', 'PROGRAMFILES',
  'PROGRAMFILES(X86)', 'PROGRAMW6432',
])

/** Build the environment a child aoci process is allowed to see. */
export function sanitizedEnv(extra = [], source = process.env) {
  const keep = new Set(ALWAYS)
  for (const name of extra || []) {
    if (typeof name === 'string' && name.trim()) keep.add(name.trim().toUpperCase())
  }
  const env = {}
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (keep.has(upper) || key.startsWith('AOCI_DB_')) env[key] = value
  }
  return env
}
