// dsh-aoci — minimal MCP stdio client for `aoci.exe mcp` (newline-delimited JSON-RPC 2.0).
//
// Owned by this plugin: the Harness does not ship @deepseek-ai/dsh-mcp-client for every profile,
// and owning the client is what lets a project be switched off at runtime — disabling disposes the
// tool registrations and stops the child, without restarting the Harness.
import { spawn } from 'node:child_process'
import { sanitizedEnv } from './env.js'

const PROTOCOL_VERSION = '2025-06-18'
const CLIENT_INFO = { name: 'dsh-aoci', version: '0.1.0' }
const INIT_TIMEOUT_MS = 30_000
const LIST_TIMEOUT_MS = 30_000
const DEFAULT_CALL_TIMEOUT_MS = 600_000

export function createAociClient(options = {}) {
  const cli = options.cli
  const argv = Array.isArray(options.argv) && options.argv.length ? options.argv.slice() : ['mcp']
  const callTimeoutMs = Number.isFinite(options.callTimeoutMs) ? options.callTimeoutMs : DEFAULT_CALL_TIMEOUT_MS
  const log = options.log || ((line) => console.error(`[dsh-aoci] ${line}`))

  let child = null
  let startedAt = null
  let serverInfo = null
  let nextId = 1
  let buffer = ''
  let stopped = false
  const pending = new Map()
  const listChanged = new Set()
  const down = new Set()

  const send = (message) => {
    if (!child || child.killed) throw new Error('aoci MCP server is not running')
    child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  const settle = (id, withEntry) => {
    const entry = pending.get(id)
    if (!entry) return
    pending.delete(id)
    if (entry.timer) clearTimeout(entry.timer)
    withEntry(entry)
  }

  const failAll = (reason) => {
    for (const id of [...pending.keys()]) settle(id, (entry) => entry.reject(new Error(reason)))
  }

  function request(method, params, timeoutMs = LIST_TIMEOUT_MS, signal) {
    const id = nextId++
    const message = { jsonrpc: '2.0', id, method }
    if (params !== undefined) message.params = params
    return new Promise((resolve, reject) => {
      if (stopped || !child) { reject(new Error('aoci MCP server is not running')); return }
      const entry = { resolve, reject, timer: null }
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => settle(id, (found) => found.reject(new Error(`${method} timed out after ${timeoutMs} ms`))), timeoutMs)
        if (entry.timer.unref) entry.timer.unref()
      }
      if (signal) {
        const onAbort = () => {
          try { send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id } }) } catch { /* gone */ }
          settle(id, (found) => found.reject(new Error(`${method} cancelled`)))
        }
        if (signal.aborted) { onAbort(); return }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      pending.set(id, entry)
      try { send(message) } catch (error) { settle(id, (found) => found.reject(error)) }
    })
  }

  function handleLine(line) {
    let message
    try { message = JSON.parse(line) } catch { return }
    if (message && message.id !== undefined && message.id !== null && (message.result !== undefined || message.error !== undefined)) {
      if (message.error) {
        const error = new Error(String(message.error.message || 'MCP error'))
        error.code = message.error.code
        settle(message.id, (entry) => entry.reject(error))
      } else {
        settle(message.id, (entry) => entry.resolve(message.result))
      }
      return
    }
    if (message && message.method === 'notifications/tools/list_changed') {
      for (const listener of listChanged) { try { listener() } catch { /* keep reader alive */ } }
    }
  }

  function attach(proc) {
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk) => {
      buffer += chunk
      let index
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        if (line.trim()) handleLine(line)
      }
    })
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (chunk) => {
      const text = String(chunk).trim()
      if (text) log(text)
    })
    proc.on('error', (error) => {
      const reason = `aoci MCP server failed: ${error && error.message ? error.message : error}`
      failAll(reason)
      for (const listener of down) { try { listener(reason) } catch { /* ignore */ } }
    })
    proc.on('exit', (code, signal) => {
      const reason = `aoci MCP server exited (code ${code}, signal ${signal === null ? 'none' : signal})`
      if (!stopped) log(reason)
      failAll(reason)
      if (!stopped) for (const listener of down) { try { listener(reason) } catch { /* ignore */ } }
    })
  }

  async function start() {
    stopped = false
    // Run the child with a whitelisted environment, never the full Harness process env (A1).
    const env = options.env && typeof options.env === 'object' && Object.keys(options.env).length
      ? options.env
      : sanitizedEnv()
    child = spawn(cli, argv, {
      cwd: options.cwd || undefined,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    startedAt = new Date().toISOString()
    buffer = ''
    attach(child)
    const init = await request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    }, INIT_TIMEOUT_MS)
    serverInfo = (init && init.serverInfo) || null
    try { send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) } catch { /* ignore */ }
    return serverInfo
  }

  async function listTools() {
    const result = await request('tools/list', {}, LIST_TIMEOUT_MS)
    const tools = result && Array.isArray(result.tools) ? result.tools : []
    return tools.filter((tool) => tool && typeof tool.name === 'string')
  }

  async function callTool(name, args, exec = {}) {
    const result = await request('tools/call', { name, arguments: args && typeof args === 'object' ? args : {} }, exec.timeoutMs || callTimeoutMs, exec.signal)
    return {
      ok: !(result && result.isError === true),
      content: result && Array.isArray(result.content) ? result.content : [],
      structuredContent: result && result.structuredContent !== undefined ? result.structuredContent : null,
    }
  }

  function stop() {
    stopped = true
    failAll('aoci MCP server stopped')
    if (!child) return
    const proc = child
    child = null
    try { proc.stdin.end() } catch { /* already closed */ }
    try { proc.kill('SIGTERM') } catch { /* gone */ }
    setTimeout(() => { try { proc.kill('SIGTERM') } catch { /* gone */ } }, 150).unref?.()
    setTimeout(() => { try { proc.kill('SIGKILL') } catch { /* gone */ } }, 1200).unref?.()
  }

  return {
    start,
    stop,
    listTools,
    callTool,
    onListChanged: (listener) => { listChanged.add(listener); return () => listChanged.delete(listener) },
    onDown: (listener) => { down.add(listener); return () => down.delete(listener) },
    get state() {
      return {
        running: Boolean(child),
        cli,
        argv,
        cwd: options.cwd || null,
        pid: child ? child.pid : null,
        startedAt,
        serverVersion: serverInfo ? serverInfo.version || null : null,
        pending: pending.size,
      }
    },
  }
}
