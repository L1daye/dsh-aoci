// dsh-aoci — a bounded subprocess seam for the aoci CLI (init / scan / check / verify / --version).
//
// Every call is time-boxed and never throws on a non-zero exit: a missing binary or a failed check
// is a *result*, not an exception, because the diagnostics and keeper tooling must be able to
// report exactly that. The child runs with a sanitized environment (see env.js).
import { spawn } from 'node:child_process'
import { sanitizedEnv } from './env.js'

/**
 * Run the aoci CLI once.
 * @param {string[]} argv - argv[0] is the binary, the rest are args.
 * @param {{cwd?:string, timeoutMs?:number, env?:string[]}} [options]
 * @returns {Promise<{ok:boolean, exitCode:number|null, stdout:string, stderr:string, timedOut:boolean, error?:string}>}
 */
export function runAoci(argv, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 60000
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd: options.cwd || undefined,
        env: sanitizedEnv(options.env || []),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      resolve({ ok: false, exitCode: null, stdout: '', stderr: '', timedOut: false, error: String(error && error.message ? error.message : error) })
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    const done = (value) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value) } }
    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill('SIGKILL') } catch { /* gone */ }
    }, timeoutMs)
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
    child.on('error', (error) => done({ ok: false, exitCode: null, stdout, stderr, timedOut, error: String(error && error.message ? error.message : error) }))
    child.on('close', (code) => done({ ok: code === 0 && !timedOut, exitCode: code, stdout, stderr, timedOut }))
  })
}

/** Compact tail of a subprocess result for reporting. */
export function tail(result, limit = 400) {
  const text = `${result && result.stdout ? result.stdout : ''}${result && result.stderr ? result.stderr : ''}`.trim()
  if (text === '') return undefined
  return text.length <= limit ? text : `…${text.slice(-limit)}`
}
