// dsh-aoci — oversized tool-result persistence.
//
// A full aoci_overview can be far larger than the model's comfortable per-call budget. Instead of
// truncating (which can make attestation impossible because bytes/sha no longer describe the real
// body), we write the full text to disk and return a pointer plus the body sha256/bytes so the model
// can page it back with the read tool. (Ported from dsh-aoci's persist.ts.)
import fs from 'node:fs'
import path from 'node:path'
import { sha256Text } from './binary.js'

export const TOOL_RESULT_LIMIT = 6000
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const MAX_FILES = 200
let lastSweep = 0

/** Delete persisted bodies older than maxAgeMs, then trim to maxFiles (oldest first). */
export function sweepTmp(stateDir, options = {}) {
  const maxAgeMs = Number.isFinite(options.maxAgeMs) ? options.maxAgeMs : MAX_AGE_MS
  const maxFiles = Number.isFinite(options.maxFiles) ? options.maxFiles : MAX_FILES
  const root = path.join(stateDir, 'tmp')
  const files = []
  const walk = (dir) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (entry.isFile()) files.push(p)
    }
  }
  walk(root)
  const now = Date.now()
  let removed = 0
  for (const file of files) {
    try { if (now - fs.statSync(file).mtimeMs > maxAgeMs) { fs.unlinkSync(file); removed += 1 } } catch { /* ignore */ }
  }
  const remain = files.filter((file) => { try { return fs.existsSync(file) } catch { return false } })
  if (remain.length > maxFiles) {
    remain.sort((a, b) => { try { return fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs } catch { return 0 } })
    for (let i = 0; i < remain.length - maxFiles; i += 1) { try { fs.unlinkSync(remain[i]); removed += 1 } catch { /* ignore */ } }
  }
  return { removed }
}

/** Turn an MCP tool result's content blocks into raw text. */
export function resultText(result) {
  const content = result && Array.isArray(result.content) ? result.content : []
  const text = content.map((c) => (c && typeof c.text === 'string' ? c.text : '')).join('')
  if (text) return text
  try { return JSON.stringify(result) } catch { return String(result) }
}

/** Compact a text result to a char budget with a receipt (for results that are large but not persisted). */
export function compactToolResult(raw, maxChars = TOOL_RESULT_LIMIT) {
  const text = String(raw || '')
  if (text.length <= maxChars) return text
  return text.slice(0, maxChars) + `\n…[truncated ${text.length - maxChars} chars; full result remains in the session log]`
}

/**
 * Persist an oversized body and return the pointer text. Small bodies are returned unchanged.
 * @param {string|undefined} stateDir
 */
export function persistOversized(stateDir, slug, tool, text, limit = TOOL_RESULT_LIMIT) {
  const body = String(text || '')
  if (!stateDir || body.length <= limit) return body
  try {
    const dir = path.join(stateDir, 'tmp', slug)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${slug}-${tool}-${Date.now()}.txt`)
    fs.writeFileSync(file, body, 'utf8')
    const now = Date.now()
    if (now - lastSweep > 10 * 60 * 1000) {
      lastSweep = now
      try { sweepTmp(stateDir) } catch { /* cleanup is best effort */ }
    }
    const sha = sha256Text(body)
    return '[aoci] ' + tool + ' 结果过大（' + body.length + ' chars > ' + limit + '），完整正文已保存：\n'
      + 'body_file=' + file + '\n'
      + 'body_sha256=' + sha + '\n'
      + 'body_bytes=' + Buffer.byteLength(body, 'utf8') + '\n'
      + '请用 read 工具分段读取 body_file 获取完整正文（offset/limit）。\n\n[HEAD 预览]\n' + body.slice(0, 4000)
  } catch {
    return compactToolResult(body, limit)
  }
}
