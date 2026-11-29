// dsh-aoci — aoci binary lifecycle: locate, hash, version-check, cache the verdict.
//
// The plugin never bundles the binary (AOCI-CODE is source-available, not redistributable). It
// verifies what is already installed: an optional expected SHA-256 and an optional minimum version.
// Verification is cached by (path, mtime, size) so a large executable is not re-hashed on every turn.
// (Ported from dsh-aoci's binary-verify.ts + aoci-bin.ts.)
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { runAoci } from './aoci-cli.js'

/** SHA-256 (hex) of a text body. */
export function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** SHA-256 (hex) of a file, or undefined if it cannot be read. */
export async function sha256File(file) {
  try {
    return createHash('sha256').update(await fsp.readFile(file)).digest('hex')
  } catch {
    return undefined
  }
}

/** Parse a version like 0.2.0-rc3 out of `aoci --version` output. */
export function parseVersion(output) {
  const match = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/.exec(String(output || ''))
  return match ? match[1] : undefined
}

/** Compare two semver-ish strings (prerelease compared lexically); -1 / 0 / 1. */
export function compareVersions(a, b) {
  const norm = (v) => String(v || '').trim().replace(/^v/i, '')
  const [aMain, aPre] = norm(a).split('-')
  const [bMain, bPre] = norm(b).split('-')
  const pa = (aMain || '').split('.').map((x) => Number(x) || 0)
  const pb = (bMain || '').split('.').map((x) => Number(x) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d < 0 ? -1 : 1
  }
  if (!aPre && !bPre) return 0
  if (!aPre) return 1
  if (!bPre) return -1
  return aPre === bPre ? 0 : aPre < bPre ? -1 : 1
}

/** Resolve a bare executable name against PATH + PATHEXT (Windows), or return an absolute path as-is. */
export function resolveExecutable(file) {
  if (!file) return file
  if (path.isAbsolute(file)) return file
  const exts = String(process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean)
  const names = [file]
  for (const ext of exts) names.push(file + ext.toLowerCase(), file + ext)
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      try { if (fs.statSync(candidate).isFile()) return candidate } catch { /* next */ }
    }
  }
  return file
}

/** Existence + hash of a binary path, without running it. */
export async function inspectBinary(file) {
  const info = { path: file, exists: false, sha256: undefined }
  try {
    const stat = await fsp.stat(file)
    if (!stat.isFile()) return info
    info.exists = true
    info.sha256 = await sha256File(file)
    info.size = stat.size
    info.mtimeMs = stat.mtimeMs
  } catch { /* missing */ }
  return info
}

/**
 * Verify a binary against an expected sha256 and/or a minimum version, with an on-disk verdict cache.
 * @returns {Promise<{ok:boolean, path:string, version?:string, sha256?:string, reason?:string, cached?:boolean}>}
 */
export async function verifyBinary(file, opts = {}) {
  const stat = (() => { try { return fs.statSync(file) } catch { return null } })()
  if (!stat) return { ok: false, path: file, reason: '二进制不存在: ' + file }

  const cacheFile = opts.stateDir ? path.join(opts.stateDir, 'cache', 'binary.json') : undefined
  let cache
  if (cacheFile) { try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) } catch { cache = undefined } }
  const cacheHit = cache && cache.path === file && cache.mtimeMs === stat.mtimeMs && cache.size === stat.size && cache.sha256

  let sha256 = cacheHit ? cache.sha256 : undefined
  let version = cacheHit ? cache.version : undefined
  if (!cacheHit) {
    sha256 = await sha256File(file)
    const out = await runAoci([file, '--version'], { timeoutMs: 20000 })
    version = parseVersion(`${out.stdout}\n${out.stderr}`)
    if (cacheFile) {
      try {
        fs.mkdirSync(path.dirname(cacheFile), { recursive: true })
        fs.writeFileSync(cacheFile, JSON.stringify({ path: file, mtimeMs: stat.mtimeMs, size: stat.size, sha256, version, verifiedAt: new Date().toISOString() }, null, 2), 'utf8')
      } catch { /* cache write is best effort */ }
    }
  }

  if (opts.expectedSha256 && sha256 && sha256.toLowerCase() !== String(opts.expectedSha256).toLowerCase()) {
    return { ok: false, path: file, version, sha256, reason: `SHA-256 与配置不符（期望 ${String(opts.expectedSha256).slice(0, 12)}…，实际 ${sha256.slice(0, 12)}…）` }
  }
  if (opts.minVersion && version && compareVersions(version, opts.minVersion) < 0) {
    return { ok: false, path: file, version, sha256, reason: `aoci 版本 ${version} 低于最低要求 ${opts.minVersion}，请从官方 Release 升级` }
  }
  return { ok: true, path: file, version, sha256, cached: Boolean(cacheHit) }
}

/** Copy-paste hint for obtaining and verifying the binary from the official release. */
export function installHint(release = 'v0.2.0-rc3') {
  return [
    '未找到可用的 aoci 二进制。请从官方 Release 获取并校验后放到稳定路径：',
    '  gh release download ' + release + ' --repo aoci-spec/aoci-code --pattern \'*windows*\'',
    '  解压 -> 建议放置 C:\\Users\\<you>\\Tools\\aoci\\aoci.exe -> 运行 aoci --version 自检',
    '（插件不捆绑二进制：AOCI-CODE 采用 source-available 许可）',
  ].join('\n')
}
