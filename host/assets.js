// dsh-aoci — managed index file I/O: read inventory, edit with CAS + structural validation +
// timestamped backup + atomic write, and restore from a backup. (D2)
//
// The three managed files are aoci.txt / aoci.meta.txt / aoci.code.txt. Editing is deliberately
// conservative: a name whitelist, an optional sha256 compare-and-swap so a concurrent edit is not
// silently clobbered, a structural re-parse before writing (an edit that parses to nothing is
// refused), a copy under .aoci/ before every overwrite, and a temp-file replace so an interrupted
// write cannot leave a half file. It never touches .aoci/baseline.json / ledger / verify_history.
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { sha256File, sha256Text } from './binary.js'
import { parseManifest, parseVolume } from './cognition.js'

export const ASSET_NAMES = ['aoci.txt', 'aoci.meta.txt', 'aoci.code.txt']

const isAsset = (name) => ASSET_NAMES.includes(name)
const eolOf = (text) => (text.includes('\r\n') ? 'CRLF' : 'LF')
const lineCount = (text) => (text === '' ? 0 : text.split(/\r?\n/).length - (text.endsWith('\n') ? 1 : 0))
const stamp = () => { const d = new Date(); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}` }

/** Read the managed index files for a repo (inventory). */
export async function readAssets(repo) {
  const out = []
  for (const name of ASSET_NAMES) {
    const file = path.join(repo, name)
    let info
    try { info = await fsp.stat(file) } catch { out.push({ name, exists: false }); continue }
    const text = await fsp.readFile(file, 'utf8').catch(() => '')
    out.push({ name, exists: true, bytes: info.size, lines: lineCount(text), eol: eolOf(text), sha256: (await sha256File(file)) || null, mtime: info.mtimeMs })
  }
  return out
}

/** Read one managed file's full text plus its backups, for the editor. */
export async function readAssetText(repo, name) {
  if (!isAsset(name)) return { ok: false, error: 'not a managed asset: ' + name }
  const file = path.join(repo, name)
  const text = await fsp.readFile(file, 'utf8').catch(() => null)
  return {
    ok: true,
    name,
    exists: text !== null,
    text: text === null ? '' : text,
    lines: text === null ? 0 : lineCount(text),
    bytes: text === null ? 0 : Buffer.byteLength(text, 'utf8'),
    eol: text === null ? 'LF' : eolOf(text),
    sha256: text === null ? null : sha256Text(text),
    backups: await listBackups(repo, name),
  }
}

/** List timestamped backups of one managed file (newest first). */
export async function listBackups(repo, name) {
  const dir = path.join(repo, '.aoci')
  let entries
  try { entries = await fsp.readdir(dir) } catch { return [] }
  const prefix = name + '.'
  return entries.filter((f) => f.startsWith(prefix) && f.endsWith('.bak'))
    .sort().reverse()
    .map((f) => ({ file: f, at: f.slice(prefix.length, prefix.length + 15) }))
}

/** Structural check on edited text; refuse an edit that parses to nothing. */
function validateAssetText(name, text, repo) {
  if (text.includes('\u0000')) return { ok: false, errors: ['文本含 NUL 字节'] }
  if (name === 'aoci.txt') {
    const m = parseManifest(text)
    if (m.volumes.length === 0 && !(m.meta && m.meta.Project)) return { ok: false, errors: ['aoci.txt 缺少 #Volume 或 #Project'] }
  } else if (name === 'aoci.code.txt') {
    if (parseVolume(text, repo).length === 0) return { ok: false, errors: ['aoci.code.txt 未解析到任何条目'] }
  } else if (name === 'aoci.meta.txt') {
    if (text.trim() === '') return { ok: false, errors: ['aoci.meta.txt 为空'] }
  }
  return { ok: true, errors: [] }
}

async function writeAtomic(file, text) {
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`
  await fsp.writeFile(temp, text, 'utf8')
  try { await fsp.rename(temp, file) } catch { await fsp.copyFile(temp, file); await fsp.unlink(temp).catch(() => {}) }
}

async function backupAsset(repo, name) {
  const file = path.join(repo, name)
  const dir = path.join(repo, '.aoci')
  await fsp.mkdir(dir, { recursive: true })
  const target = path.join(dir, `${name}.${stamp()}.bak`)
  await fsp.copyFile(file, target)
  return path.basename(target)
}

/**
 * Save one managed file. `expectedSha256` (when supplied) must match the current file or the write is
 * refused as a conflict. `text` is LF-normalized, structurally validated, backed up, then written atomically.
 */
export async function saveAsset(repo, name, { text, expectedSha256 } = {}) {
  if (!isAsset(name)) return { ok: false, error: 'not a managed asset: ' + name }
  const file = path.join(repo, name)
  const cur = await fsp.readFile(file, 'utf8').catch(() => null)
  const curSha = cur === null ? null : sha256Text(cur)
  if (expectedSha256 && curSha && String(expectedSha256).toLowerCase() !== curSha.toLowerCase()) {
    return { ok: false, conflict: true, sha256: curSha, error: '文件已被其它操作改动（sha 不符），请刷新后重试' }
  }
  const normalized = String(text === undefined || text === null ? '' : text).replace(/\r\n?/g, '\n')
  const v = validateAssetText(name, normalized, repo)
  if (!v.ok) return { ok: false, error: '结构校验未通过：' + v.errors.join('; ') }
  let backup = null
  if (cur !== null) { try { backup = await backupAsset(repo, name) } catch (e) { return { ok: false, error: '备份失败，已取消写入：' + (e && e.message ? e.message : e) } } }
  try { await writeAtomic(file, normalized) } catch (e) { return { ok: false, error: '写入失败：' + (e && e.message ? e.message : e) } }
  return { ok: true, sha256: sha256Text(normalized), backup, lines: lineCount(normalized) }
}

/** Restore one managed file from a named backup inside .aoci (backs up the current file first). */
export async function restoreAsset(repo, name, backupName) {
  if (!isAsset(name)) return { ok: false, error: 'not a managed asset: ' + name }
  const safe = /^[A-Za-z0-9._-]+\.bak$/.test(String(backupName || '')) && String(backupName).startsWith(name + '.')
  if (!safe) return { ok: false, error: '非法的备份文件名' }
  const src = path.join(repo, '.aoci', backupName)
  let text
  try { text = await fs.promises.readFile(src, 'utf8') } catch { return { ok: false, error: '备份不存在：' + backupName } }
  return saveAsset(repo, name, { text })
}
