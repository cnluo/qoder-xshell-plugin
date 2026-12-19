import { readFile, readdir, stat, writeFile, rm, mkdtemp, mkdir, rename } from "node:fs/promises"
import { spawn } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"
import path from "node:path"
import os from "node:os"

const SENSITIVE_FIELD = /^(password|passphrase|capipin|pkcs11pin|passwordenc|passphraseenc)$/i
const MAX_DEPTH = 6
const MAX_COMMAND_LENGTH = 4000
const DEFAULT_COMMAND_TIMEOUT_MS = 30000
const MAX_OUTPUT_CHARS = 16000
const UNSAFE_COMMAND_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
const ANSI_SEQUENCE = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g
const LOG_BOILERPLATE = [
  /^Connecting to .*\.\.\.$/,
  /^Connection established\.$/,
  /^To escape to local shell, press Ctrl\+Alt\+\]\.$/,
  /^Connection closed\.$/,
]
const HINT_XSHELL_EXE = "请确认已安装 Xshell，或设置环境变量 XSHELL_EXE 指向 Xshell.exe 的完整路径后重试。"
const HINT_SESSIONS_DIR = "请确认 Xshell 已保存过会话，或设置环境变量 XSHELL_SESSIONS_DIR 指向 Xshell 的 Sessions 目录后重试。"
const CHECK_TIMEOUT_MS = 5000
const CACHE_VERSION = 1
const HINT_CACHE_UNWRITABLE = "不影响查看与连接会话，但扫描结果与已删除会话标记无法保存到缓存文件；请检查该路径的写入权限，或设置环境变量 XSHELL_SESSIONS_CACHE 指向其他可写文件后重试。"

const failure = (code, error, hint = "", candidates = []) => ({ ok: false, code, error, hint, candidates })

function launchFailure(error, action) {
  const systemCode = error?.code ?? ""
  if (systemCode === "ENOENT") return failure("XSHELL_NOT_FOUND", `${action}失败：未找到 Xshell 程序（Xshell.exe）。`, HINT_XSHELL_EXE)
  if (systemCode === "EACCES" || systemCode === "EPERM") {
    return failure("XSHELL_LAUNCH_DENIED", `${action}失败：没有权限启动 Xshell.exe。`, "请检查 Xshell.exe 的执行权限，或使用普通用户身份重新运行 Qoder。")
  }
  return failure("LAUNCH_FAILED", `${action}失败：${error?.message ?? error}`, "请确认 Xshell 可以正常启动后重试。")
}

function withCheckTimeout(promise, ms, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`${label}超时（${ms / 1000} 秒内无响应）`), { code: "CHECK_TIMEOUT" })), ms)
  })
  return Promise.race([promise.finally(() => clearTimeout(timer)), timeout])
}

async function isDirectory(target) {
  try {
    return (await stat(target)).isDirectory()
  } catch {
    return false
  }
}

async function isFile(target) {
  try {
    return (await stat(target)).isFile()
  } catch {
    return false
  }
}

export async function resolveSessionsDir() {
  const override = process.env.XSHELL_SESSIONS_DIR?.trim()
  if (override && (await isDirectory(override))) return { dir: override, version: "custom" }

  const roots = new Set()
  for (const base of [os.homedir(), process.env.USERPROFILE, process.env.OneDrive, process.env.OneDriveConsumer, process.env.OneDriveCommercial]) {
    if (base) roots.add(path.join(base, "Documents", "NetSarang Computer"))
  }
  for (const root of roots) {
    let versions = []
    try {
      versions = (await readdir(root, { withFileTypes: true }))
        .filter(entry => entry.isDirectory() && /^\d+$/.test(entry.name))
        .map(entry => entry.name)
    } catch {
      continue
    }
    versions.sort((a, b) => Number(b) - Number(a))
    for (const version of versions) {
      const dir = path.join(root, version, "Xshell", "Sessions")
      if (await isDirectory(dir)) return { dir, version }
    }
  }

  const legacyRoots = [process.env.APPDATA, process.env.USERPROFILE && path.join(process.env.USERPROFILE, "AppData", "Roaming")]
  for (const base of legacyRoots) {
    if (!base) continue
    const dir = path.join(base, "NetSarang", "Xshell", "Sessions")
    if (await isDirectory(dir)) return { dir, version: "legacy" }
  }
  return null
}

export async function resolveXshellExe() {
  const override = process.env.XSHELL_EXE?.trim()
  if (override && (await isFile(override))) return override

  const programRoots = new Set(
    [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], "C:\\Program Files", "C:\\Program Files (x86)"].filter(Boolean),
  )
  const candidates = new Set()
  for (const root of programRoots) {
    for (const version of ["8", "7", "6", "5"]) {
      candidates.add(path.join(root, "NetSarang", `Xshell ${version}`, "Xshell.exe"))
    }
    try {
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.isDirectory() && /^xshell/i.test(entry.name)) candidates.add(path.join(root, entry.name, "Xshell.exe"))
      }
    } catch {
      // unreadable program directory: skip
    }
  }
  for (const candidate of candidates) {
    if (await isFile(candidate)) return candidate
  }
  return null
}

function decodeText(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString("utf16le")
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const body = Buffer.from(buffer.subarray(2))
    if (body.length % 2 === 0) {
      body.swap16()
      return body.toString("utf16le")
    }
  }
  return buffer.toString("utf8").replace(/^\uFEFF/, "")
}

function parseIni(text) {
  const sections = new Map()
  let current = null
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith(";") || line.startsWith("#")) continue
    if (line.startsWith("[") && line.endsWith("]")) {
      const name = line.slice(1, -1).trim().toUpperCase()
      current = sections.get(name)
      if (!current) {
        current = new Map()
        sections.set(name, current)
      }
      continue
    }
    if (!current) continue
    const separator = line.indexOf("=")
    if (separator <= 0) continue
    const key = line.slice(0, separator).trim().toLowerCase()
    if (SENSITIVE_FIELD.test(key)) {
      // Never keep secret values; only record whether Xshell stored one.
      if (key === "password" || key === "passphrase") {
        current.set(`__has_${key}`, line.slice(separator + 1).trim().length > 0 ? "1" : "0")
      }
      continue
    }
    current.set(key, line.slice(separator + 1).trim())
  }
  return sections
}

function sectionValue(sections, section, key) {
  return sections.get(section)?.get(key) ?? ""
}

function decodeSessionFile(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return { text: buffer.subarray(2).toString("utf16le"), encoding: "utf16le" }
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const body = Buffer.from(buffer.subarray(2))
    if (body.length % 2 === 0) {
      body.swap16()
      return { text: body.toString("utf16le"), encoding: "utf16be" }
    }
  }
  return { text: buffer.toString("utf8").replace(/^\uFEFF/, ""), encoding: "utf8" }
}

function encodeSessionFile(text, encoding) {
  if (encoding === "utf16le") return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")])
  if (encoding === "utf16be") {
    const body = Buffer.from(text, "utf16le")
    if (body.length % 2 === 0) body.swap16()
    return Buffer.concat([Buffer.from([0xfe, 0xff]), body])
  }
  return Buffer.from(`\uFEFF${text}`, "utf8")
}

// Rewrites only the listed keys and leaves every other line (including credential fields) untouched.
function applyIniOverrides(text, overrides) {
  const pending = new Map(
    Object.entries(overrides).map(([section, values]) => [
      section.toUpperCase(),
      new Map(Object.entries(values).map(([key, value]) => [key.toLowerCase(), { key, value: String(value), applied: false }])),
    ]),
  )
  let current = null
  const lines = text.split(/\r?\n/).map(line => {
    const trimmed = line.trim()
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      current = trimmed.slice(1, -1).trim().toUpperCase()
      return line
    }
    const section = pending.get(current)
    if (!section) return line
    const separator = line.indexOf("=")
    if (separator <= 0) return line
    const entry = section.get(line.slice(0, separator).trim().toLowerCase())
    if (!entry) return line
    entry.applied = true
    return `${entry.key}=${entry.value}`
  })
  for (const [sectionName, entries] of pending) {
    const missing = [...entries.values()].filter(entry => !entry.applied)
    if (missing.length === 0) continue
    const newLines = missing.map(entry => `${entry.key}=${entry.value}`)
    const headerIndex = lines.findIndex(
      line => line.trim().startsWith("[") && line.trim().endsWith("]") && line.trim().slice(1, -1).trim().toUpperCase() === sectionName,
    )
    if (headerIndex === -1) {
      lines.push(`[${sectionName}]`, ...newLines)
      continue
    }
    let insertAt = headerIndex + 1
    for (let index = headerIndex + 1; index < lines.length; index++) {
      const trimmed = lines[index].trim()
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) break
      if (trimmed) insertAt = index + 1
    }
    lines.splice(insertAt, 0, ...newLines)
  }
  return lines.join("\r\n")
}

function toRemoteCommand(command) {
  if (!command.includes("\n")) return command
  const encoded = Buffer.from(command, "utf8").toString("base64")
  return `printf %s '${encoded}' | base64 -d | sh`
}

function extractCommandOutput(logText) {
  const kept = []
  for (const rawLine of logText.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = rawLine.replace(ANSI_SEQUENCE, "").replace(/\r/g, "").replace(/\s+$/, "")
    if (/^\[BEGIN\] /.test(line) || /^\[END\] /.test(line)) continue
    if (LOG_BOILERPLATE.some(pattern => pattern.test(line.trim()))) continue
    kept.push(line)
  }
  while (kept.length > 0 && kept[0] === "") kept.shift()
  while (kept.length > 0 && kept[kept.length - 1] === "") kept.pop()
  const text = kept.join("\n")
  if (text.length <= MAX_OUTPUT_CHARS) return { output: text, truncated: false }
  return { output: text.slice(0, MAX_OUTPUT_CHARS), truncated: true, totalChars: text.length }
}

async function collectSessionFiles(root) {
  const files = []
  const warnings = []
  async function walk(dir, relative, depth) {
    if (depth > MAX_DEPTH) return
    let entries = []
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      warnings.push({
        code: depth === 0 ? "SESSIONS_DIR_UNREADABLE" : "FOLDER_UNREADABLE",
        path: dir,
        message: `无法读取目录（${error?.code ?? error?.message ?? error}）`,
      })
      return
    }
    for (const entry of entries) {
      const relativePath = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), relativePath, depth + 1)
      else if (entry.isFile() && /\.xsh$/i.test(entry.name)) files.push({ filePath: path.join(dir, entry.name), relativePath })
    }
  }
  await walk(root, "", 0)
  return { files, warnings }
}

function describeAuth(userKey, hasSavedPassword) {
  if (userKey && hasSavedPassword) {
    return { authType: "key+password", authLabel: "密钥 + 密码", authDetail: `密钥 ${userKey} · 已保存密码` }
  }
  if (userKey) return { authType: "key", authLabel: "密钥登录", authDetail: `密钥 ${userKey}` }
  return {
    authType: "password",
    authLabel: "账号密码登录",
    authDetail: hasSavedPassword ? "已保存密码" : "连接时输入密码",
  }
}

function toSession(sections, relativePath, filePath, updatedAt) {
  const host = sectionValue(sections, "CONNECTION", "host")
  if (!host) return null
  const protocol = (sectionValue(sections, "CONNECTION", "protocol") || "SSH").toUpperCase()
  const portNumber = Number.parseInt(sectionValue(sections, "CONNECTION", "port"), 10)
  const port = Number.isInteger(portNumber) && portNumber > 0 && portNumber <= 65535 ? portNumber : null
  const auth = sections.get("CONNECTION:AUTHENTICATION")
  const userKeyPath = auth?.get("userkey") ?? ""
  const userKey = userKeyPath ? userKeyPath.split(/[\\/]/).filter(Boolean).pop() ?? "" : ""
  const description = sectionValue(sections, "CONNECTION", "description")
  const proxy = sectionValue(sections, "CONNECTION:PROXY", "proxy")
  const hasSavedPassword = auth?.get("__has_password") === "1"
  const normalized = relativePath.replace(/\\/g, "/")
  const name = normalized.replace(/\.xsh$/i, "")
  const segments = name.split("/")
  const title = segments.pop()
  const folder = segments.join("/")
  const session = {
    id: normalized,
    name,
    title,
    folder,
    protocol,
    host,
    port,
    username: auth?.get("username") ?? "",
    userKey,
    hasSavedPassword,
    ...describeAuth(userKey, hasSavedPassword),
  }
  if (description) session.description = description
  if (proxy) session.proxy = proxy
  if (Number.isFinite(updatedAt)) session.updatedAt = Math.round(updatedAt)
  return { session, filePath }
}

function toPublicSession(session) {
  return { ...session }
}

async function loadAllSessions(dir) {
  const { files, warnings } = await collectSessionFiles(dir)
  const sessions = []
  for (const { filePath, relativePath } of files) {
    let buffer
    let info
    try {
      ;[buffer, info] = await Promise.all([readFile(filePath), stat(filePath)])
    } catch (error) {
      warnings.push({
        code: "SESSION_FILE_UNREADABLE",
        path: filePath,
        message: `无法读取会话文件（${error?.code ?? error?.message ?? error}）`,
      })
      continue
    }
    const parsed = toSession(parseIni(decodeText(buffer)), relativePath, filePath, info.mtimeMs)
    if (parsed) sessions.push(parsed)
  }
  sessions.sort(
    (a, b) =>
      (a.session.folder || "").localeCompare(b.session.folder || "", "zh-CN") ||
      a.session.title.localeCompare(b.session.title, "zh-CN"),
  )
  return { sessions, warnings }
}

function matchesTokens(session, tokens) {
  if (tokens.length === 0) return true
  const haystack = [
    session.name,
    session.title,
    session.folder,
    session.host,
    session.protocol,
    session.username,
    session.userKey,
    String(session.port ?? ""),
    session.description ?? "",
    session.proxy ?? "",
    session.authType ?? "",
    session.authLabel ?? "",
    session.authDetail ?? "",
    session.missing ? "已删除 deleted" : "",
  ]
    .join(" ")
    .toLowerCase()
  return tokens.every(token => haystack.includes(token))
}

export function resolveCacheFile() {
  const override = process.env.XSHELL_SESSIONS_CACHE?.trim()
  if (override) return override
  const base = process.env.LOCALAPPDATA?.trim() || process.env.XDG_CACHE_HOME?.trim() || path.join(os.homedir(), ".cache")
  return path.join(base, "xshell-sessions", "sessions-cache.json")
}

const normalizeDir = dir => String(dir ?? "").replace(/[\\/]+$/, "").toLowerCase()

let cacheLock = Promise.resolve()
function withCacheLock(task) {
  const run = cacheLock.then(task, task)
  cacheLock = run.catch(() => {})
  return run
}

async function readCache(cacheFile) {
  const empty = { sessionsDir: null, updatedAt: null, entries: new Map() }
  try {
    const parsed = JSON.parse(await readFile(cacheFile, "utf8"))
    if (!parsed || parsed.version !== CACHE_VERSION || !parsed.sessions || typeof parsed.sessions !== "object") return empty
    const entries = new Map()
    for (const [id, entry] of Object.entries(parsed.sessions)) {
      if (entry && typeof entry === "object" && entry.id === id && typeof entry.name === "string" && typeof entry.host === "string") {
        entries.set(id, entry)
      }
    }
    return {
      sessionsDir: typeof parsed.sessionsDir === "string" ? parsed.sessionsDir : null,
      updatedAt: Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : null,
      entries,
    }
  } catch {
    return empty
  }
}

async function writeCache(cacheFile, sessionsDir, entries) {
  try {
    await mkdir(path.dirname(cacheFile), { recursive: true })
    const payload = {
      version: CACHE_VERSION,
      updatedAt: Date.now(),
      sessionsDir,
      sessions: Object.fromEntries([...entries.entries()].sort(([a], [b]) => a.localeCompare(b))),
    }
    const temp = `${cacheFile}.${process.pid}.tmp`
    await writeFile(temp, JSON.stringify(payload, null, 2), "utf8")
    await rename(temp, cacheFile)
    return true
  } catch {
    return false
  }
}

// Adds/updates sessions found on disk; sessions that disappeared from Xshell stay cached and are marked deleted until pruned by the user.
async function syncSessionCache({ sessionsDir, fresh, warnings, cacheFile }) {
  return withCacheLock(async () => {
    const cache = await readCache(cacheFile)
    const sameDir = cache.sessionsDir !== null && normalizeDir(cache.sessionsDir) === normalizeDir(sessionsDir)
    const previous = sameDir ? cache.entries : new Map()
    // Partial reads (unreadable folder/file) cannot prove a session was deleted, so keep previous entries untouched.
    const canMarkDeleted = warnings.length === 0
    const merged = new Map()
    const freshIds = new Set()
    for (const { session } of fresh) {
      freshIds.add(session.id)
      merged.set(session.id, { ...toPublicSession(session), missing: false })
    }
    for (const [id, entry] of previous) {
      if (freshIds.has(id)) continue
      if (!canMarkDeleted) {
        merged.set(id, entry)
        continue
      }
      merged.set(id, { ...entry, missing: true, missingAt: entry.missing && Number.isFinite(entry.missingAt) ? entry.missingAt : Date.now() })
    }
    const saved = await writeCache(cacheFile, sessionsDir, merged)
    return { entries: [...merged.values()], saved }
  })
}

const sortSessionEntries = (list, deleted) =>
  list
    .filter(entry => Boolean(entry.missing) === deleted)
    .sort(
      (a, b) =>
        (a.folder || "").localeCompare(b.folder || "", "zh-CN") ||
        a.title.localeCompare(b.title, "zh-CN") ||
        a.id.localeCompare(b.id),
    )

export async function listSessions({ query = "" } = {}) {
  const resolved = await resolveSessionsDir()
  const xshellExe = await resolveXshellExe()
  const cacheFile = resolveCacheFile()
  const normalizedQuery = String(query ?? "").trim()
  const unavailable = (reason, error, warnings = []) => ({
    available: false,
    sessionsDir: resolved?.dir ?? null,
    xshellExe,
    cachePath: cacheFile,
    total: 0,
    missingCount: 0,
    matched: 0,
    query: normalizedQuery,
    sessions: [],
    warnings,
    reason,
    error,
  })
  if (!resolved) {
    return unavailable("未找到 Xshell 会话目录", {
      code: "SESSIONS_DIR_NOT_FOUND",
      message: "未找到 Xshell 会话目录。",
      hint: HINT_SESSIONS_DIR,
    })
  }
  let loaded
  try {
    loaded = await loadAllSessions(resolved.dir)
  } catch (error) {
    return unavailable(`无法读取 Xshell 会话目录（${error?.code ?? error?.message ?? error}）`, {
      code: "SESSIONS_DIR_UNREADABLE",
      message: `无法读取会话目录：${error?.code ?? error?.message ?? error}`,
      hint: "请确认当前用户对会话目录有读取权限后重试。",
    })
  }
  const { sessions: fresh, warnings } = loaded
  const rootWarning = warnings.find(warning => warning.code === "SESSIONS_DIR_UNREADABLE")
  if (rootWarning) {
    return unavailable("Xshell 会话目录无法读取", {
      code: "SESSIONS_DIR_UNREADABLE",
      message: rootWarning.message,
      hint: "请确认当前用户对会话目录有读取权限，或目录未被其他程序独占；修复后重试。",
    }, warnings)
  }
  const synced = await syncSessionCache({ sessionsDir: resolved.dir, fresh, warnings, cacheFile })
  const active = sortSessionEntries(synced.entries, false)
  const missing = sortSessionEntries(synced.entries, true)
  const ordered = [...active, ...missing]
  const tokens = normalizedQuery.toLowerCase().split(/\s+/).filter(Boolean)
  const matched = ordered.filter(session => matchesTokens(session, tokens))
  return {
    available: true,
    sessionsDir: resolved.dir,
    xshellExe,
    cachePath: cacheFile,
    cacheSaved: synced.saved,
    total: active.length,
    missingCount: missing.length,
    matched: matched.length,
    query: normalizedQuery,
    sessions: matched.map(session => toPublicSession(session)),
    warnings,
  }
}

export async function pruneMissingSessions() {
  const cacheFile = resolveCacheFile()
  const removed = await withCacheLock(async () => {
    const cache = await readCache(cacheFile)
    let count = 0
    for (const [id, entry] of cache.entries) {
      if (!entry.missing) continue
      cache.entries.delete(id)
      count++
    }
    if (count > 0 && cache.sessionsDir) await writeCache(cacheFile, cache.sessionsDir, cache.entries)
    return count
  })
  const snapshot = await listSessions({})
  return { removed, snapshot }
}

function launchXshell(exe, args) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(exe, args, { detached: true, stdio: "ignore" })
    } catch (error) {
      reject(error)
      return
    }
    child.once("error", reject)
    child.once("spawn", () => {
      child.unref()
      resolve()
    })
  })
}

async function locateSession(ref) {
  const needle = String(ref ?? "").trim()
  if (!needle) return failure("EMPTY_SESSION", "请提供要连接的会话名称。", "请传入会话名称（如 prod/web-01）或唯一关键字。")

  const exe = await resolveXshellExe()
  if (!exe) {
    return failure(
      "XSHELL_NOT_FOUND",
      "未找到 Xshell 程序（Xshell.exe）。请确认已安装 Xshell，或通过环境变量 XSHELL_EXE 指定 Xshell.exe 的完整路径。",
      HINT_XSHELL_EXE,
    )
  }
  const resolved = await resolveSessionsDir()
  if (!resolved) {
    return failure(
      "SESSIONS_DIR_NOT_FOUND",
      "未找到 Xshell 会话目录。请确认 Xshell 已保存过会话，或通过环境变量 XSHELL_SESSIONS_DIR 指定 Sessions 目录。",
      HINT_SESSIONS_DIR,
    )
  }

  const { sessions: all, warnings } = await loadAllSessions(resolved.dir)
  const rootWarning = warnings.find(warning => warning.code === "SESSIONS_DIR_UNREADABLE")
  if (rootWarning) {
    return failure("SESSIONS_DIR_UNREADABLE", `无法读取 Xshell 会话目录：${rootWarning.message}。`, "请确认当前用户对会话目录有读取权限后重试。")
  }
  const lower = needle.toLowerCase()
  let matches = all.filter(({ session }) => session.id.toLowerCase() === lower || session.name.toLowerCase() === lower)
  if (matches.length === 0) {
    matches = all.filter(
      ({ session }) =>
        session.name.toLowerCase().includes(lower) ||
        session.host.toLowerCase().includes(lower) ||
        session.description?.toLowerCase().includes(lower),
    )
  }
  if (matches.length > 1) {
    const exactTitle = matches.filter(({ session }) => session.title.toLowerCase() === lower)
    if (exactTitle.length === 1) matches = exactTitle
  }
  if (matches.length > 1) {
    const exactHost = matches.filter(({ session }) => session.host.toLowerCase() === lower)
    if (exactHost.length === 1) matches = exactHost
  }
  if (matches.length === 0) {
    const cache = await readCache(resolveCacheFile())
    const deleted = [...cache.entries.values()].find(
      entry =>
        entry.missing &&
        (entry.id.toLowerCase() === lower ||
          entry.name.toLowerCase() === lower ||
          entry.title?.toLowerCase() === lower ||
          entry.name.toLowerCase().includes(lower) ||
          entry.host.toLowerCase().includes(lower)),
    )
    if (deleted) {
      return failure(
        "SESSION_DELETED",
        `会话「${deleted.name}」已从 Xshell 中删除，仅保留在会话缓存中，无法连接。`,
        "请在会话面板中点击“清理已删除”移除该缓存记录，或在 Xshell 中重新保存该会话后再试。",
      )
    }
    return failure("SESSION_NOT_FOUND", `未找到匹配「${needle}」的已保存会话。可先查询可用会话列表。`, "请先调用 xshell_list_sessions 查看可用会话名称。")
  }
  if (matches.length > 1) {
    const names = matches.map(({ session }) => session.name)
    return failure("SESSION_AMBIGUOUS", `「${needle}」匹配到多个会话，请指定完整名称：${names.join("、")}`, "请从候选中选择完整会话名称后重试。", names)
  }
  const { session, filePath } = matches[0]
  return { ok: true, exe, session, filePath }
}

export async function openSession(ref) {
  const located = await locateSession(ref)
  if (!located.ok) return located
  try {
    // Plain `Xshell.exe <session>` reuses a running instance and can drop the session's saved key (falls back to a password prompt); -newwin always loads the profile in a fresh window.
    await launchXshell(located.exe, ["-newwin", located.filePath])
  } catch (error) {
    return launchFailure(error, "启动 Xshell")
  }
  return { ok: true, session: toPublicSession(located.session) }
}

export async function runSessionCommand({ session: ref, command, timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS } = {}) {
  const rawCommand = String(command ?? "").replace(/\r\n?/g, "\n").trim()
  if (!rawCommand) return failure("EMPTY_COMMAND", "请提供要执行的命令。", "请在 command 中传入要执行的 shell 命令。")
  if (rawCommand.length > MAX_COMMAND_LENGTH) {
    return failure("COMMAND_TOO_LONG", `命令过长（上限 ${MAX_COMMAND_LENGTH} 个字符）。`, "请缩短命令（例如写到远程脚本后再执行）后重试。")
  }
  if (UNSAFE_COMMAND_CHARS.test(rawCommand)) {
    return failure("UNSAFE_COMMAND_CHARACTERS", "命令包含不支持的控制字符。", "请移除命令中的 NUL 等控制字符后重试。")
  }

  const located = await locateSession(ref)
  if (!located.ok) return located
  const { exe, session, filePath } = located
  if (session.protocol !== "SSH") {
    return failure(
      "UNSUPPORTED_PROTOCOL",
      `会话「${session.name}」的协议是 ${session.protocol}，仅 SSH 会话支持自动执行命令。`,
      "请改用 SSH 协议的会话，或只用 xshell_open_session 手动打开该会话。",
    )
  }

  let tempDir = null
  let tempSessionPath = null
  let logPath = null
  const cleanup = async () => {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }

  try {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "xshell-sessions-"))
    const safeTitle = (session.title || "session").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/[. ]+$/, "").slice(0, 60) || "session"
    tempSessionPath = path.join(tempDir, `${safeTitle}.xsh`)
    logPath = path.join(tempDir, "output.log")
    const { text, encoding } = decodeSessionFile(await readFile(filePath))
    const modified = applyIniOverrides(text, {
      "CONNECTION:SSH": { RemoteCommand: toRemoteCommand(rawCommand) },
      LOGGING: {
        AutoStart: "1",
        FilePath: logPath,
        Overwrite: "1",
        Encoding: "1",
        WriteFileTimestamp: "0",
        WriteTermTimestamp: "0",
        Prompt: "0",
        TermCode: "0",
      },
    })
    await writeFile(tempSessionPath, encodeSessionFile(modified, encoding))
  } catch (error) {
    await cleanup()
    return failure("TEMP_SESSION_FAILED", `准备临时会话副本失败：${error?.code ?? error?.message ?? error}`, "请确认系统临时目录可写、磁盘空间充足后重试。")
  }
  try {
    await launchXshell(exe, ["-newwin", tempSessionPath])
  } catch (error) {
    await cleanup()
    return launchFailure(error, "启动 Xshell 执行命令")
  }

  const publicSession = toPublicSession(session)
  let sessionCopyRemoved = false
  const removeTempSession = async () => {
    if (sessionCopyRemoved) return
    sessionCopyRemoved = true
    await rm(tempSessionPath, { force: true }).catch(() => {})
  }

  // Without saved credentials Xshell prompts in its own window (password, re-entered password or certificate selection); the command runs right after login.
  if (session.authType === "password" && !session.hasSavedPassword) {
    const start = Date.now()
    while (Date.now() - start < 3000) {
      await delay(100)
      if (await isFile(logPath)) break
    }
    await removeTempSession()
    if (await isFile(logPath)) await cleanup()
    else setTimeout(() => void cleanup(), 60000).unref()
    return { ok: true, session: publicSession, command: rawCommand, launched: true, completed: false, needsPassword: true, output: null }
  }

  const deadline = Date.now() + timeoutMs
  let logText = null
  let timedOut = false
  while (Date.now() < deadline) {
    await delay(150)
    let content = null
    try {
      content = await readFile(logPath, "utf8")
    } catch {
      content = null
    }
    if (content === null) continue
    await removeTempSession()
    if (/^\[END\] \d{4}\//m.test(content)) {
      await delay(80)
      logText = await readFile(logPath, "utf8").catch(() => content)
      break
    }
  }
  if (logText === null) {
    timedOut = true
    logText = await readFile(logPath, "utf8").catch(() => null)
  }
  // No log at all means the connection never completed: Xshell is probably waiting for the user (wrong saved password, certificate choice, host-key confirmation) or auth failed.
  const awaitingInput = timedOut && (!logText || logText.trim() === "")
  await removeTempSession()
  await cleanup()
  const extracted = logText ? extractCommandOutput(logText) : { output: "", truncated: false }
  return {
    ok: true,
    session: publicSession,
    command: rawCommand,
    launched: true,
    completed: !timedOut,
    ...(timedOut ? { timedOut: true } : {}),
    ...(awaitingInput ? { awaitingInput: true } : {}),
    output: extracted.output,
    ...(extracted.truncated ? { outputTruncated: true, outputTotalChars: extracted.totalChars } : {}),
  }
}

const check = (id, status, message, extra = {}) => ({ id, status, message, ...extra })

async function timedCheck(id, label, task, ms = CHECK_TIMEOUT_MS) {
  const started = Date.now()
  try {
    const result = await withCheckTimeout(task(), ms, label)
    return { result, durationMs: Date.now() - started }
  } catch (error) {
    const timedOut = error?.code === "CHECK_TIMEOUT"
    return {
      error: check(id, "error", timedOut ? `${label}超时` : `${label}失败：${error?.code ?? error?.message ?? error}`, {
        code: timedOut ? "CHECK_TIMEOUT" : "CHECK_FAILED",
        hint: timedOut ? "服务响应过慢或卡住，请在 扩展 → 已安装 中停用再启用「Xshell 会话管理」，或重启 Qoder 后重试。" : "请稍后重试；若反复失败，请在 扩展 → 已安装 中重新加载插件或重启 Qoder。",
      }),
      durationMs: Date.now() - started,
    }
  }
}

export async function healthCheck() {
  const started = Date.now()
  const checks = []

  const nodeMajor = Number(process.versions.node.split(".")[0])
  checks.push(
    nodeMajor >= 18
      ? check("runtime", "ok", `Node.js ${process.version}，插件服务已运行 ${Math.round(process.uptime())} 秒`)
      : check("runtime", "error", `Node.js ${process.version} 版本过低（需要 18 及以上）`, {
          code: "RUNTIME_UNSUPPORTED",
          hint: "请升级 Qoder 至内置 Node.js 18+ 的版本。",
        }),
  )

  const exeProbe = await timedCheck("xshellExe", "查找 Xshell.exe", () => resolveXshellExe())
  if (exeProbe.error) checks.push(exeProbe.error)
  else if (!exeProbe.result) {
    checks.push(
      check("xshellExe", "error", "未找到 Xshell 程序（Xshell.exe）", {
        code: "XSHELL_NOT_FOUND",
        hint: HINT_XSHELL_EXE,
      }),
    )
  } else checks.push(check("xshellExe", "ok", `已找到 Xshell.exe：${exeProbe.result}`))

  const dirProbe = await timedCheck("sessionsDir", "探测 Xshell 会话目录", () => resolveSessionsDir())
  let sessionsDir = null
  if (dirProbe.error) checks.push(dirProbe.error)
  else if (!dirProbe.result) {
    checks.push(
      check("sessionsDir", "error", "未找到 Xshell 会话目录", {
        code: "SESSIONS_DIR_NOT_FOUND",
        hint: HINT_SESSIONS_DIR,
      }),
    )
  } else {
    sessionsDir = dirProbe.result.dir
    checks.push(check("sessionsDir", "ok", `会话目录：${sessionsDir}`))
  }

  if (sessionsDir) {
    const readProbe = await timedCheck("sessionsReadable", "读取会话目录", () => loadAllSessions(sessionsDir), 8000)
    if (readProbe.error) checks.push(readProbe.error)
    else {
      const { sessions, warnings } = readProbe.result
      const rootWarning = warnings.find(warning => warning.code === "SESSIONS_DIR_UNREADABLE")
      if (rootWarning) {
        checks.push(
          check("sessionsReadable", "error", `会话目录无法读取：${rootWarning.message}`, {
            code: "SESSIONS_DIR_UNREADABLE",
            hint: "请确认当前用户对会话目录有读取权限，或目录未被其他程序独占；修复后点击重试。",
          }),
        )
      } else if (warnings.length > 0) {
        const paths = warnings.slice(0, 3).map(warning => warning.path).join("；")
        checks.push(
          check("sessionsReadable", "warn", `已读取 ${sessions.length} 个会话，但有 ${warnings.length} 处无法读取：${paths}${warnings.length > 3 ? " 等" : ""}`, {
            code: "SESSIONS_PARTIAL",
            hint: "这些子目录或会话文件被占用/无权限，不影响其余会话；可检查对应路径的权限后重试。",
            warnings: warnings.map(({ code, path: warningPath, message }) => ({ code, path: warningPath, message })),
          }),
        )
      } else {
        checks.push(check("sessionsReadable", "ok", `已读取 ${sessions.length} 个已保存会话`))
      }
    }
  }

  try {
    const probeDir = await withCheckTimeout(mkdtemp(path.join(os.tmpdir(), "xshell-sessions-health-")), CHECK_TIMEOUT_MS, "检查临时目录")
    await rm(probeDir, { recursive: true, force: true })
    checks.push(check("tempDir", "ok", "系统临时目录可写（执行远程命令时用于采集输出的临时文件）"))
  } catch (error) {
    const timedOut = error?.code === "CHECK_TIMEOUT"
    checks.push(
      check("tempDir", "error", timedOut ? "检查临时目录超时" : `系统临时目录不可写（${error?.code ?? error?.message ?? error}）`, {
        code: timedOut ? "CHECK_TIMEOUT" : "TEMP_DIR_UNWRITABLE",
        hint: "请清理系统临时目录（%TEMP%）或检查磁盘空间；临时目录不可写时 xshell_run_command 无法工作，但查看与打开会话不受影响。",
      }),
    )
  }

  const cacheFile = resolveCacheFile()
  try {
    await withCheckTimeout(
      (async () => {
        await mkdir(path.dirname(cacheFile), { recursive: true })
        const probe = `${cacheFile}.probe-${process.pid}-${Date.now()}`
        await writeFile(probe, "ok")
        await rm(probe, { force: true })
      })(),
      CHECK_TIMEOUT_MS,
      "检查会话缓存目录",
    )
    checks.push(check("sessionsCache", "ok", `会话缓存文件可写：${cacheFile}`))
  } catch (error) {
    const timedOut = error?.code === "CHECK_TIMEOUT"
    checks.push(
      check("sessionsCache", "warn", timedOut ? "检查会话缓存目录超时" : `会话缓存文件不可写（${error?.code ?? error?.message ?? error}）`, {
        code: timedOut ? "CHECK_TIMEOUT" : "CACHE_UNWRITABLE",
        hint: HINT_CACHE_UNWRITABLE,
      }),
    )
  }

  const assetProblems = []
  for (const asset of ["server.mjs", "app.html", "app.js"]) {
    if (!(await isFile(new URL(`./${asset}`, import.meta.url)))) assetProblems.push(asset)
  }
  if (assetProblems.length > 0) {
    checks.push(
      check("appAssets", "error", `插件文件缺失：${assetProblems.join("、")}`, {
        code: "APP_ASSETS_MISSING",
        hint: "插件安装不完整，请在 扩展 → 已安装 中删除「Xshell 会话管理」后重新安装。",
      }),
    )
  } else checks.push(check("appAssets", "ok", "插件页面资源完整（app.html、app.js）"))

  const summary = {
    total: checks.length,
    ok: checks.filter(item => item.status === "ok").length,
    warn: checks.filter(item => item.status === "warn").length,
    error: checks.filter(item => item.status === "error").length,
  }
  return {
    ok: summary.error === 0,
    summary,
    checks,
    durationMs: Date.now() - started,
    generatedAt: new Date().toISOString(),
  }
}
