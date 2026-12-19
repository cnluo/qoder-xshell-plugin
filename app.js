// Page message boundary: accept messages only from the parent container; enable actions according to host capabilities after initialization.
const statusEl = document.querySelector("#status")
const breadcrumbEl = document.querySelector("#breadcrumb")
const searchEl = document.querySelector("#search")
const clearSearchEl = document.querySelector("#clear-search")
const refreshEl = document.querySelector("#refresh")
const pruneEl = document.querySelector("#prune")
const countEl = document.querySelector("#count")
const viewFolderEl = document.querySelector("#view-folder")
const viewTreeEl = document.querySelector("#view-tree")
const subtitleEl = document.querySelector("#subtitle")
const noticeEl = document.querySelector("#notice")
const sourceEl = document.querySelector("#source")
const cacheSourceEl = document.querySelector("#cache-source")
const tableWrapEl = document.querySelector("#table-wrap")
const sessionsTableEl = document.querySelector("#sessions-table")
const rowsEl = document.querySelector("#rows")
const placeholderEl = document.querySelector("#placeholder")
const actionEl = document.querySelector("#action")

const ICONS = {
  folder:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>',
  terminal:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M7 9.5l3 2.5-3 2.5M12.5 14.5H17"/></svg>',
  chevronRight:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>',
  chevronDown:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 9l7 7 7-7"/></svg>',
}

const pending = new Map()
let sequence = 0
let ready = false
let closed = false
let busy = false
let pruning = false
let serverTools = false
let loaded = false
let context = {}
let snapshot = null
let query = ""
let folder = ""
let selected = null
let launchingId = null
let startupTimer = null
let diagnosing = false
let fatal = null
let scanning = false
let autoScanTimer = null
let lastScanAt = null
let lastSnapshotJson = ""
const VIEW_STORAGE_KEY = "xshell-sessions:view-mode"
let viewMode = readViewMode()
const collapsedFolders = new Set()

const REQUEST_TIMEOUT_MS = 15000
const STARTUP_TIMEOUT_MS = 30000
const DIAGNOSE_TIMEOUT_MS = 20000
const AUTO_SCAN_INTERVAL_MS = 8000

function readViewMode() {
  try {
    return window.localStorage?.getItem(VIEW_STORAGE_KEY) === "tree" ? "tree" : "folder"
  } catch {
    return "folder"
  }
}

function saveViewMode(value) {
  try {
    window.localStorage?.setItem(VIEW_STORAGE_KEY, value)
  } catch {
    // 宿主禁用本地存储时仅在当前面板会话内生效
  }
}

const treeActive = () => viewMode === "tree" && !query

const send = message => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*")

const failRequest = (code, message) => Object.assign(new Error(message), { code })

function report(text, error = false) {
  statusEl.textContent = text
  statusEl.dataset.error = String(error)
}

function request(method, params, timeoutMs = REQUEST_TIMEOUT_MS) {
  if (closed || pending.size >= 8) return Promise.reject(failRequest("UNAVAILABLE", "页面不可用，请重新打开插件。"))
  const id = `xshell-${++sequence}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(
        failRequest(
          "TIMEOUT",
          `请求超时（${Math.round(timeoutMs / 1000)} 秒内未收到宿主响应）。请先确认 Xshell 窗口或列表状态，再刷新；若反复超时，请检查插件服务或重新打开面板。`,
        ),
      )
    }, timeoutMs)
    pending.set(id, { resolve, reject, timer })
    try {
      send({ id, method, params })
    } catch {
      clearTimeout(timer)
      pending.delete(id)
      reject(failRequest("NO_HOST", "无法连接宿主，请重新打开插件。"))
    }
  })
}

function clearStartupTimer() {
  if (startupTimer) {
    clearTimeout(startupTimer)
    startupTimer = null
  }
}

function describeRequestError(error, fallback) {
  const message = error?.message || ""
  if (message.includes("处理建议")) return message
  if (error?.code === "TIMEOUT") {
    return `${fallback}：插件服务在 ${REQUEST_TIMEOUT_MS / 1000} 秒内没有响应。可点击“重试”，或点击“检查服务”查看诊断。`
  }
  if (error?.code === "HOST_ERROR" || error?.code === "NO_HOST" || error?.code === "UNAVAILABLE") {
    return `${fallback}：${message}`
  }
  return message || `${fallback}，请点击刷新重试。`
}

function hostContext(value) {
  context = { ...context, ...value }
  if (["light", "dark"].includes(context.theme)) document.documentElement.dataset.theme = context.theme
}

const textOf = result => result?.content?.find(item => item?.type === "text" && typeof item.text === "string")?.text ?? ""

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function iconSpan(kind) {
  const span = el("span", `row-icon ${kind}`)
  span.setAttribute("aria-hidden", "true")
  span.innerHTML = ICONS[kind]
  return span
}

function authOf(session) {
  if (session.authLabel) {
    return { type: session.authType || "password", label: session.authLabel, detail: session.authDetail || "" }
  }
  if (session.userKey && session.hasSavedPassword) {
    return { type: "key+password", label: "密钥 + 密码", detail: `密钥 ${session.userKey} · 已保存密码` }
  }
  if (session.userKey) return { type: "key", label: "密钥登录", detail: `密钥 ${session.userKey}` }
  return { type: "password", label: "账号密码登录", detail: session.hasSavedPassword ? "已保存密码" : "连接时输入密码" }
}

function addressOf(session) {
  const user = session.username ? `${session.username}@` : ""
  const port = session.port ? `:${session.port}` : ""
  return `${user}${session.host}${port}`
}

function formatTime(ms) {
  if (!Number.isFinite(ms)) return "—"
  const date = new Date(ms)
  const pad = value => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatClock(ms) {
  if (!Number.isFinite(ms)) return "--:--:--"
  const date = new Date(ms)
  const pad = value => String(value).padStart(2, "0")
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function missingCount() {
  if (!snapshot?.available) return 0
  if (Number.isFinite(snapshot.missingCount)) return snapshot.missingCount
  return Array.isArray(snapshot.sessions) ? snapshot.sessions.filter(session => session.missing).length : 0
}

function visibleSessions() {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return snapshot.sessions
  return snapshot.sessions.filter(session => {
    const auth = authOf(session)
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
      auth.label,
      auth.detail,
      session.missing ? "已删除 deleted" : "",
    ]
      .join(" ")
      .toLowerCase()
    return tokens.every(token => haystack.includes(token))
  })
}

function childFolders(currentFolder) {
  const prefix = currentFolder ? `${currentFolder}/` : ""
  const counts = new Map()
  for (const session of snapshot.sessions) {
    const sessionFolder = session.folder || ""
    if (!sessionFolder) continue
    let child = ""
    if (!currentFolder) child = sessionFolder.split("/")[0]
    else if (sessionFolder.startsWith(prefix)) child = sessionFolder.slice(prefix.length).split("/")[0]
    if (!child) continue
    const path = currentFolder ? `${prefix}${child}` : child
    counts.set(path, (counts.get(path) || 0) + 1)
  }
  return [...counts.entries()]
    .map(([path, count]) => ({ path, name: path.split("/").pop(), count }))
    .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
}

function sessionsInFolder(currentFolder) {
  return snapshot.sessions.filter(session => (session.folder || "") === currentFolder)
}

function folderExpanded(path) {
  return !collapsedFolders.has(path)
}

function buildTreeRows() {
  const sessions = snapshot.sessions
  const byFolder = new Map()
  const folderPaths = new Set()
  for (const session of sessions) {
    const sessionFolder = session.folder || ""
    if (!byFolder.has(sessionFolder)) byFolder.set(sessionFolder, [])
    byFolder.get(sessionFolder).push(session)
    if (!sessionFolder) continue
    let acc = ""
    for (const segment of sessionFolder.split("/")) {
      acc = acc ? `${acc}/${segment}` : segment
      folderPaths.add(acc)
    }
  }
  const childPaths = prefix => {
    const names = new Map()
    const prefixWithSlash = prefix ? `${prefix}/` : ""
    for (const path of folderPaths) {
      if (prefix && !path.startsWith(prefixWithSlash)) continue
      const rest = prefix ? path.slice(prefixWithSlash.length) : path
      if (!rest) continue
      const first = rest.split("/")[0]
      names.set(first, prefix ? `${prefixWithSlash}${first}` : first)
    }
    return [...names.values()].sort((a, b) => a.split("/").pop().localeCompare(b.split("/").pop(), "zh-CN"))
  }
  const subtreeCount = prefix => {
    const prefixWithSlash = `${prefix}/`
    let count = 0
    for (const session of sessions) {
      const sessionFolder = session.folder || ""
      if (sessionFolder === prefix || sessionFolder.startsWith(prefixWithSlash)) count++
    }
    return count
  }
  const rows = []
  const walk = (prefix, depth) => {
    for (const path of childPaths(prefix)) {
      const expanded = folderExpanded(path)
      rows.push({ kind: "folder", path, name: path.split("/").pop(), depth, count: subtreeCount(path), expanded })
      if (!expanded) continue
      walk(path, depth + 1)
      for (const session of byFolder.get(path) || []) rows.push({ kind: "session", session, depth: depth + 1 })
    }
  }
  walk("", 0)
  for (const session of byFolder.get("") || []) rows.push({ kind: "session", session, depth: 0 })
  return rows
}

function toggleFolder(path) {
  if (collapsedFolders.has(path)) collapsedFolders.delete(path)
  else collapsedFolders.add(path)
  render()
  const row = [...rowsEl.querySelectorAll('tr[data-kind="folder"]')].find(item => item.dataset.key === path)
  row?.focus()
}

function setViewMode(mode) {
  const next = mode === "tree" ? "tree" : "folder"
  if (next === viewMode) return
  viewMode = next
  saveViewMode(next)
  selected = null
  render()
  updateControls()
  updateAction()
}

function renderBreadcrumb() {
  breadcrumbEl.replaceChildren()
  if (query) {
    breadcrumbEl.append(el("span", "crumb-static", "搜索结果（所有会话）"))
    return
  }
  if (viewMode === "tree") {
    breadcrumbEl.append(el("span", "crumb-static", "所有会话"))
    breadcrumbEl.append(el("span", "crumb-sep", "›"))
    const current = el("span", "crumb current", "树形视图")
    current.setAttribute("aria-current", "location")
    breadcrumbEl.append(current)
    return
  }
  const crumbs = [{ label: "所有会话", path: "" }]
  if (folder) {
    let path = ""
    for (const segment of folder.split("/")) {
      path = path ? `${path}/${segment}` : segment
      crumbs.push({ label: segment, path })
    }
  }
  crumbs.forEach((crumb, index) => {
    if (index > 0) breadcrumbEl.append(el("span", "crumb-sep", "›"))
    if (index === crumbs.length - 1) {
      const current = el("span", "crumb current", crumb.label)
      current.setAttribute("aria-current", "location")
      breadcrumbEl.append(current)
    } else {
      const button = el("button", "crumb", crumb.label)
      button.type = "button"
      button.dataset.folder = crumb.path
      breadcrumbEl.append(button)
    }
  })
}

function buildFolderRow(item, options = {}) {
  const row = el("tr")
  row.tabIndex = 0
  row.dataset.kind = "folder"
  row.dataset.key = item.path
  row.dataset.row = "true"
  const nameCell = el("td")
  const wrap = el("div", "name-wrap")
  if (options.tree) {
    row.dataset.depth = String(item.depth ?? 0)
    row.setAttribute("aria-expanded", String(Boolean(item.expanded)))
    wrap.style.paddingLeft = `${(item.depth ?? 0) * 20}px`
    const toggle = el("span", "tree-toggle")
    toggle.dataset.toggle = "folder"
    toggle.dataset.key = item.path
    toggle.setAttribute("aria-hidden", "true")
    toggle.innerHTML = item.expanded ? ICONS.chevronDown : ICONS.chevronRight
    wrap.append(toggle)
  }
  wrap.append(iconSpan("folder"))
  wrap.append(el("span", "row-name", item.name))
  wrap.append(el("span", "pill", String(item.count)))
  if (options.tree) row.title = item.path
  nameCell.append(wrap)
  row.append(nameCell)
  const kindCell = el("td", "muted", "文件夹")
  kindCell.colSpan = 7
  row.append(kindCell)
  return row
}

function buildSessionRow(session, depth = 0) {
  const row = el("tr", session.missing ? "missing" : "")
  row.tabIndex = 0
  row.dataset.kind = "session"
  row.dataset.key = session.id
  row.dataset.row = "true"
  if (session.missing) row.dataset.missing = "true"
  const nameCell = el("td")
  const wrap = el("div", "name-wrap")
  if (depth > 0) wrap.style.paddingLeft = `${depth * 20}px`
  wrap.append(iconSpan("terminal"))
  wrap.append(el("span", "row-name", query ? session.name : session.title))
  if (session.missing) {
    const badge = el("span", "deleted-badge", "已删除")
    badge.title = "该会话已从 Xshell 中删除，仅保留在本地缓存中；可点击“清理已删除”移除。"
    wrap.append(badge)
  }
  nameCell.append(wrap)
  row.append(nameCell)
  row.append(el("td", "mono", session.host))
  row.append(el("td", "num col-port", session.port ? String(session.port) : "—"))
  row.append(el("td", "col-proto", session.protocol))
  row.append(el("td", "col-user", session.username || "—"))
  const auth = authOf(session)
  const authCell = el("td")
  const authWrap = el("div", "auth-cell")
  const badgeClass = auth.type === "password" ? "password" : auth.type === "key" ? "key" : "mixed"
  authWrap.append(el("span", `auth-badge ${badgeClass}`, auth.label))
  if (auth.detail) authWrap.append(el("span", "auth-detail muted", auth.detail))
  authCell.append(authWrap)
  row.append(authCell)
  row.append(el("td", "muted col-desc", session.description || "—"))
  row.append(el("td", "muted num col-updated", formatTime(session.updatedAt)))
  return row
}

function buildEmpty(title, detail, options = {}) {
  const box = el("div", "empty")
  box.append(el("h2", "", title))
  box.append(el("p", "muted", detail))
  if (Array.isArray(options.steps) && options.steps.length > 0) {
    const steps = el("ol", "steps")
    for (const step of options.steps) steps.append(el("li", "", step))
    box.append(steps)
  }
  const actions = el("div", "empty-actions")
  if (options.clear) {
    const clear = el("button", "", "清除搜索")
    clear.type = "button"
    clear.dataset.action = "clear"
    actions.append(clear)
  }
  if (options.retry) {
    const retry = el("button", "primary", options.retryLabel || "重试")
    retry.type = "button"
    retry.dataset.action = "retry"
    actions.append(retry)
  }
  if (options.diagnose) {
    const diagnose = el("button", "", diagnosing ? "正在检查服务…" : "检查服务")
    diagnose.type = "button"
    diagnose.dataset.action = "diagnose"
    diagnose.disabled = diagnosing
    actions.append(diagnose)
  }
  if (actions.childElementCount > 0) box.append(actions)
  return box
}

function showStartupFailure(message) {
  if (closed || ready) return
  if (fatal === message) return
  fatal = message
  report(message, true)
  loaded = false
  snapshot = null
  tableWrapEl.hidden = true
  rowsEl.replaceChildren()
  countEl.textContent = ""
  subtitleEl.textContent = "插件面板未能启动"
  noticeEl.hidden = true
  placeholderEl.replaceChildren(
    buildEmpty("无法启动插件面板", message, {
      steps: [
        "如果对话正在生成回复或执行任务，请等它结束后重新打开本面板（回复期间 Qoder 可能拒绝加载应用页面）。",
        "点击“检查服务”确认插件服务是否正常；也可在「扩展 → 已安装 → Xshell 会话管理」中停用再启用或重新加载插件。",
        "仍无法打开时，重启 Qoder，再从左侧「更多 → Xshell 会话」重新打开。",
      ],
      retry: true,
      retryLabel: "重试连接",
      diagnose: true,
    }),
  )
  updateControls()
  updateAction()
}

function showListFailure(message) {
  tableWrapEl.hidden = true
  rowsEl.replaceChildren()
  countEl.textContent = ""
  placeholderEl.replaceChildren(
    buildEmpty("无法读取会话列表", message, {
      steps: [
        "点击“重试”重新读取；若提示超时，说明插件服务繁忙或卡住。",
        "点击“检查服务”查看插件服务状态与逐项处理建议；也可在「扩展 → 已安装 → Xshell 会话管理」中重新加载插件或重启 Qoder。",
      ],
      retry: true,
      diagnose: true,
    }),
  )
}

function startupNote(health) {
  if (ready) return ""
  if (health?.ok) {
    return "插件服务本身正常，问题出在页面与 Qoder 宿主的连接上：通常是当前对话仍在生成回复，或宿主加载应用页面失败。请等回复结束后重新打开面板；仍不行时在「扩展 → 已安装 → Xshell 会话管理」中重新加载插件，或重启 Qoder。"
  }
  return "请按上面错误项的处理建议修复后，再点击“重试连接”。"
}

function buildDiagnosis(health, note) {
  const box = el("div", "empty diagnosis")
  box.append(el("h2", "", "插件服务检查结果"))
  if (!health) {
    box.append(el("p", "muted", note || "无法连接插件服务。"))
  } else {
    const summary = health.summary ?? {}
    const verdict = health.ok
      ? summary.warn
        ? `服务基本正常：${summary.ok} 项正常，${summary.warn} 项提示`
        : `服务正常：${summary.ok} 项全部通过`
      : `服务存在问题：${summary.error} 项错误，${summary.ok ?? 0} 项正常`
    const meta = `${Number.isFinite(health.durationMs) ? `，耗时 ${health.durationMs} 毫秒` : ""}${health.serverVersion ? `（插件版本 ${health.serverVersion}）` : ""}`
    box.append(el("p", "muted", `${verdict}${meta}`))
    const labels = { ok: "正常", warn: "提示", error: "错误" }
    const list = el("ul", "checks")
    for (const item of health.checks) {
      const li = el("li", `check ${item.status}`)
      const line = el("div", "check-line")
      line.append(el("span", `check-badge ${item.status}`, labels[item.status] ?? String(item.status)))
      line.append(el("span", "check-msg", item.message))
      li.append(line)
      const notes = []
      if (item.code) notes.push(`错误码：${item.code}`)
      if (item.hint) notes.push(`处理建议：${item.hint}`)
      if (notes.length > 0) li.append(el("div", "check-hint muted", notes.join("；")))
      list.append(li)
    }
    box.append(list)
    const extra = note || startupNote(health)
    if (extra) box.append(el("p", "muted diag-note", extra))
  }
  const actions = el("div", "empty-actions")
  if (!ready) {
    const retry = el("button", "primary", "重试连接")
    retry.type = "button"
    retry.dataset.action = "retry"
    actions.append(retry)
  } else if (health?.ok) {
    const refreshButton = el("button", "primary", "刷新会话列表")
    refreshButton.type = "button"
    refreshButton.dataset.action = "refresh"
    actions.append(refreshButton)
  }
  const again = el("button", "", diagnosing ? "正在检查服务…" : "重新检查")
  again.type = "button"
  again.dataset.action = "diagnose"
  again.disabled = diagnosing
  actions.append(again)
  box.append(actions)
  return box
}

async function runDiagnosis() {
  if (closed || diagnosing) return
  diagnosing = true
  fatal = null
  report("正在检查插件服务…")
  tableWrapEl.hidden = true
  rowsEl.replaceChildren()
  countEl.textContent = ""
  placeholderEl.replaceChildren(el("p", "placeholder", "正在检查插件服务…"))
  const canCallTools = ready && serverTools
  try {
    const result = await request("tools/call", { name: "xshell_health_check", arguments: {} }, canCallTools ? DIAGNOSE_TIMEOUT_MS : 10000)
    if (closed) return
    const health = result?.structuredContent && Array.isArray(result.structuredContent.checks) ? result.structuredContent : null
    if (!health) {
      const message = textOf(result) || "插件服务返回了无法识别的检查结果。"
      placeholderEl.replaceChildren(buildDiagnosis(null, `健康检查失败：${message}`))
      report("健康检查未通过，请查看处理建议。", true)
    } else {
      placeholderEl.replaceChildren(buildDiagnosis(health))
      report(
        health.ok ? "插件服务检查通过。" : "插件服务检查发现问题，请查看页面中的处理建议。",
        !health.ok,
      )
    }
  } catch (error) {
    if (closed) return
    let note
    if (error?.code === "TIMEOUT") {
      note = `插件服务或宿主在限定时间内没有响应，服务可能繁忙或卡住：请在「扩展 → 已安装 → Xshell 会话管理」中停用再启用或重新加载插件，仍无效时重启 Qoder。`
    } else if (error?.code === "HOST_ERROR" || error?.code === "NO_HOST" || error?.code === "UNAVAILABLE") {
      note = "无法通过 Qoder 宿主连接插件服务：请确认「Xshell 会话管理」插件已启用，重新加载插件或重启 Qoder；若当前对话仍在生成回复，请等回复结束后再重新打开面板。"
    } else {
      note = error?.message || "无法连接插件服务。"
    }
    placeholderEl.replaceChildren(buildDiagnosis(null, note))
    report("无法连接插件服务，请查看处理建议。", true)
  } finally {
    diagnosing = false
    if (!closed) {
      for (const button of placeholderEl.querySelectorAll('button[data-action="diagnose"]')) {
        button.disabled = false
        button.textContent = "重新检查"
      }
    }
  }
}

function connectHost() {
  if (closed) return
  clearStartupTimer()
  ready = false
  fatal = null
  report("正在连接插件服务…")
  startupTimer = setTimeout(() => {
    startupTimer = null
    if (closed || ready) return
    showStartupFailure(`插件面板在 ${STARTUP_TIMEOUT_MS / 1000} 秒内没有完成启动（一直显示“正在加载应用…”）。`)
  }, STARTUP_TIMEOUT_MS)
  request(
    "ui/initialize",
    {
      protocolVersion: "2026-01-26",
      appInfo: { name: "xshell-sessions", version: "1.2.1" },
      appCapabilities: { availableDisplayModes: ["fullscreen"] },
    },
    STARTUP_TIMEOUT_MS + 5000,
  )
    .then(result => {
      if (closed) return
      clearStartupTimer()
      if (result?.protocolVersion !== "2026-01-26") throw failRequest("PROTOCOL_MISMATCH", "宿主协议版本不匹配，请更新 Qoder 后重试。")
      ready = true
      fatal = null
      serverTools = Boolean(result.hostCapabilities?.serverTools)
      hostContext(result.hostContext ?? {})
      send({ method: "ui/notifications/initialized", params: {} })
      if (!serverTools) {
        report("当前宿主不支持工具调用，只能查看已加载的会话，无法刷新或发起连接。", true)
        updateControls()
        updateAction()
        return
      }
      updateControls()
      startAutoScan()
      void refresh()
    })
    .catch(error => {
      if (closed) return
      clearStartupTimer()
      if (ready) return
      const message =
        error?.code === "TIMEOUT"
          ? `插件面板在 ${STARTUP_TIMEOUT_MS / 1000} 秒内没有完成启动（一直显示“正在加载应用…”）。`
          : error?.message || "无法连接插件服务，请重新打开面板。"
      showStartupFailure(message)
    })
}

function applySelectionToRows() {
  for (const row of rowsEl.querySelectorAll("tr[data-row]")) {
    const isSelected = Boolean(selected && selected.type === row.dataset.kind && selected.key === row.dataset.key)
    row.setAttribute("aria-selected", String(isSelected))
  }
}

function setSelection(kind, key) {
  selected = { type: kind, key }
  applySelectionToRows()
  updateAction()
}

function renderBody() {
  if (!loaded) {
    rowsEl.replaceChildren()
    tableWrapEl.hidden = true
    countEl.textContent = ""
    placeholderEl.replaceChildren(el("p", "placeholder", "正在读取已保存的会话…"))
    return
  }
  if (!snapshot.available) {
    rowsEl.replaceChildren()
    tableWrapEl.hidden = true
    countEl.textContent = ""
    const code = snapshot.error?.code ? `错误码：${snapshot.error.code}。` : ""
    const detail =
      [snapshot.error?.message, snapshot.error?.hint].filter(Boolean).join(" ") ||
      "请确认本机已安装 Xshell 并保存过会话；也可通过环境变量 XSHELL_SESSIONS_DIR 指定 Sessions 目录后重试。"
    placeholderEl.replaceChildren(
      buildEmpty(snapshot.reason || "未找到 Xshell 会话目录", `${code}${detail}`, { retry: true, diagnose: true }),
    )
    return
  }
  const missing = missingCount()
  if (snapshot.total === 0 && missing === 0) {
    rowsEl.replaceChildren()
    tableWrapEl.hidden = true
    countEl.textContent = "共 0 个会话"
    placeholderEl.replaceChildren(buildEmpty("还没有已保存的会话", "在 Xshell 中新建并保存会话后会自动出现在列表中，也可点击“刷新”立即重新扫描。"))
    return
  }
  const isTree = viewMode === "tree" && !query
  let entries = []
  if (query) {
    entries = visibleSessions().map(session => ({ kind: "session", session, depth: 0 }))
    countEl.textContent = `显示 ${entries.length} / ${snapshot.total + missing} 个`
  } else if (isTree) {
    entries = buildTreeRows()
    countEl.textContent = `共 ${snapshot.total} 个会话${missing ? ` · 已删除 ${missing}` : ""}`
  } else {
    entries = [
      ...childFolders(folder).map(item => ({ kind: "folder", ...item, depth: 0, expanded: false })),
      ...sessionsInFolder(folder).map(session => ({ kind: "session", session, depth: 0 })),
    ]
    countEl.textContent = `共 ${snapshot.total} 个会话${missing ? ` · 已删除 ${missing}` : ""}`
  }
  if (selected) {
    const stillThere = entries.some(entry =>
      selected.type === "folder"
        ? entry.kind === "folder" && entry.path === selected.key
        : entry.kind === "session" && entry.session.id === selected.key,
    )
    if (!stillThere) selected = null
  }
  if (entries.length === 0) {
    rowsEl.replaceChildren()
    tableWrapEl.hidden = true
    placeholderEl.replaceChildren(
      query
        ? buildEmpty(`没有匹配“${query}”的会话`, "换个关键字，或清除搜索查看全部会话。", { clear: true })
        : buildEmpty("此文件夹中没有会话", "返回上一级文件夹或点击“刷新”重试。", { retry: true }),
    )
    return
  }
  tableWrapEl.hidden = false
  placeholderEl.replaceChildren()
  const shownSessions = entries.filter(entry => entry.kind === "session").length
  const label = query
    ? `会话搜索结果，共 ${shownSessions} 个`
    : isTree
      ? `会话树形列表，共 ${shownSessions} 个会话`
      : folder
        ? `会话列表 · ${folder}`
        : "会话列表"
  sessionsTableEl.setAttribute("aria-label", label)
  rowsEl.replaceChildren()
  for (const entry of entries) {
    if (entry.kind === "folder") rowsEl.append(buildFolderRow(entry, { tree: isTree }))
    else rowsEl.append(buildSessionRow(entry.session, entry.depth))
  }
  applySelectionToRows()
}

function render() {
  renderBreadcrumb()
  clearSearchEl.hidden = !query
  renderBody()
  updateAction()
}

function updateSourceLine() {
  if (!snapshot) return
  if (snapshot.available) {
    sourceEl.textContent = `数据来源：${snapshot.sessionsDir}`
    if (snapshot.cachePath) {
      cacheSourceEl.textContent = `缓存：${snapshot.cachePath}`
      cacheSourceEl.hidden = false
    } else {
      cacheSourceEl.hidden = true
    }
  } else {
    sourceEl.textContent = snapshot.reason || "未找到 Xshell 会话目录"
    cacheSourceEl.hidden = true
  }
}

function applySnapshot(input) {
  const { removed: _removed, ...next } = input
  snapshot = next
  loaded = true
  lastSnapshotJson = JSON.stringify(next)
  if (folder && next.available && !next.sessions.some(session => session.folder === folder || (session.folder || "").startsWith(`${folder}/`))) {
    folder = ""
  }
  const missing = missingCount()
  subtitleEl.textContent = next.available
    ? `本机已保存的连接 · 共 ${next.total} 个${missing ? ` · 已删除 ${missing}` : ""}`
    : next.reason || "未找到已保存的连接"
  updateSourceLine()
  const notices = []
  if (!next.available) {
    notices.push([next.error?.message || next.reason || "Xshell 会话暂不可用。", next.error?.hint].filter(Boolean).join(" "))
  } else {
    if (!next.xshellExe) {
      notices.push("未检测到 Xshell 程序（Xshell.exe）：仍可浏览会话，但无法发起连接。请确认已安装 Xshell，或设置环境变量 XSHELL_EXE 指定其完整路径后刷新。")
    }
    const warnings = Array.isArray(next.warnings) ? next.warnings : []
    if (warnings.length > 0) {
      const detail = warnings
        .slice(0, 3)
        .map(warning => `${warning.path}（${warning.message}）`)
        .join("；")
      notices.push(`有 ${warnings.length} 处目录或会话文件无法读取，列表可能不完整：${detail}${warnings.length > 3 ? " 等" : ""}。可点击“检查服务”查看处理建议。`)
    }
  }
  noticeEl.textContent = notices.join(" ")
  noticeEl.hidden = notices.length === 0
  render()
  updateControls()
}

function updateControls() {
  const locked = closed || !ready || !serverTools
  const missing = locked || !loaded ? 0 : missingCount()
  const hasAny = Boolean(snapshot?.available) && (snapshot.total > 0 || missing > 0)
  searchEl.disabled = locked || !hasAny
  clearSearchEl.disabled = locked
  refreshEl.disabled = locked || busy
  pruneEl.hidden = missing === 0
  pruneEl.textContent = missing ? `清理已删除 (${missing})` : "清理已删除"
  pruneEl.disabled = locked || busy || pruning || missing === 0
  viewFolderEl.disabled = locked
  viewTreeEl.disabled = locked
  viewFolderEl.setAttribute("aria-pressed", String(viewMode === "folder"))
  viewTreeEl.setAttribute("aria-pressed", String(viewMode === "tree"))
}

function updateAction() {
  const locked = closed || !ready || !serverTools
  const isFolder = selected?.type === "folder"
  const selectedSession = selected?.type === "session" ? snapshot?.sessions?.find(item => item.id === selected.key) : null
  const isMissing = Boolean(selectedSession?.missing)
  let label = isFolder ? (treeActive() ? (folderExpanded(selected.key) ? "折叠" : "展开") : "打开") : isMissing ? "已删除" : "连接(C)"
  if (busy && launchingId) label = "正在打开…"
  const canRun =
    !locked &&
    !busy &&
    Boolean(selected) &&
    (isFolder || Boolean(snapshot?.available && snapshot?.xshellExe && !isMissing))
  actionEl.textContent = label
  actionEl.disabled = !canRun
  actionEl.title = isMissing
    ? "该会话已从 Xshell 中删除，仅保留在缓存中，无法连接；可点击“清理已删除”移除。"
    : selected?.type === "session" && snapshot && !snapshot.xshellExe
      ? "未检测到 Xshell.exe"
      : ""
}

function enterFolder(path, focusFirst = false) {
  folder = path
  selected = null
  render()
  if (focusFirst) rowsEl.querySelector("tr[data-row]")?.focus()
}

function clearSearch() {
  searchEl.value = ""
  query = ""
  selected = null
  render()
  updateControls()
  searchEl.focus()
}

function describeCounts(next) {
  const missing = Number(next.missingCount) || 0
  return `共 ${next.total} 个已保存会话${missing ? `，已删除 ${missing} 个` : ""}`
}

function syncMessage(next) {
  const time = lastScanAt ? formatClock(lastScanAt) : "--:--:--"
  const missing = Number(next.missingCount) || 0
  return `最近扫描 ${time}，已同步共 ${next.total} 个已保存会话${missing ? `，已删除 ${missing} 个` : ""}。`
}

function summarizeChanges(previous, next) {
  if (!previous?.available || !next?.available) return ""
  const before = new Map(previous.sessions.map(session => [session.id, session]))
  let added = 0
  let updated = 0
  let restored = 0
  let marked = 0
  for (const session of next.sessions) {
    const old = before.get(session.id)
    if (!old) {
      if (!session.missing) added++
      continue
    }
    if (session.missing && !old.missing) marked++
    else if (!session.missing && old.missing) restored++
    else if (!session.missing && JSON.stringify(old) !== JSON.stringify(session)) updated++
  }
  const parts = []
  if (added) parts.push(`新增 ${added} 个`)
  if (updated) parts.push(`更新 ${updated} 个`)
  if (restored) parts.push(`恢复 ${restored} 个`)
  if (marked) parts.push(`标记删除 ${marked} 个`)
  return parts.join("、")
}

async function refresh({ auto = false } = {}) {
  if (!ready || !serverTools || closed) return
  if (auto) {
    if (scanning || busy || launchingId) return
    scanning = true
  } else {
    if (busy) return
    busy = true
    updateControls()
    updateAction()
    report("正在读取已保存的会话…")
  }
  try {
    const result = await request("tools/call", { name: "xshell_list_sessions", arguments: {} })
    if (closed) return
    if (result?.isError) {
      const info = result?.structuredContent
      const text = textOf(result) || (info?.error ? `${info.error}${info.hint ? ` 处理建议：${info.hint}` : ""}` : "")
      throw failRequest(info?.errorCode || "TOOL_ERROR", text || "读取会话失败，请点击刷新重试。")
    }
    const next = result?.structuredContent
    if (!next || typeof next.available !== "boolean" || !Array.isArray(next.sessions)) {
      throw failRequest("BAD_DATA", "会话数据格式异常，请点击刷新重试。")
    }
    lastScanAt = Date.now()
    if (auto && loaded && JSON.stringify(next) === lastSnapshotJson) {
      updateSourceLine()
      if (next.available) report(syncMessage(next))
      return
    }
    const previous = snapshot
    applySnapshot(next)
    if (auto) {
      if (next.available) {
        const changes = summarizeChanges(previous, next)
        const base = syncMessage(next)
        report(changes ? `${base.slice(0, -1)}（检测到变化：${changes}）。` : base)
      } else {
        report("未找到 Xshell 会话目录。", true)
      }
    } else {
      report(next.available ? syncMessage(next) : "未找到 Xshell 会话目录。", !next.available)
    }
  } catch (error) {
    if (closed) return
    if (auto) return
    const message = describeRequestError(error, "读取会话失败")
    report(message, true)
    if (!loaded) showListFailure(message)
  } finally {
    if (auto) scanning = false
    else {
      busy = false
      if (!closed) {
        updateControls()
        updateAction()
      }
    }
  }
}

function startAutoScan() {
  if (autoScanTimer || closed) return
  autoScanTimer = setInterval(() => {
    if (!document.hidden) void refresh({ auto: true })
  }, AUTO_SCAN_INTERVAL_MS)
}

function stopAutoScan() {
  if (autoScanTimer) {
    clearInterval(autoScanTimer)
    autoScanTimer = null
  }
}

const onWindowFocus = () => void refresh({ auto: true })
const onVisibilityChange = () => {
  if (!document.hidden) void refresh({ auto: true })
}

async function pruneDeleted() {
  if (!ready || !serverTools || busy || closed || pruning) return
  const missing = missingCount()
  if (!loaded || !snapshot?.available || missing === 0) return
  busy = true
  pruning = true
  updateControls()
  updateAction()
  report(`正在清理 ${missing} 个已删除的会话缓存…`)
  try {
    const result = await request("tools/call", { name: "xshell_prune_sessions", arguments: {} })
    if (closed) return
    if (result?.isError) {
      const info = result?.structuredContent
      const text = textOf(result) || (info?.error ? `${info.error}${info.hint ? ` 处理建议：${info.hint}` : ""}` : "")
      throw failRequest(info?.errorCode || "TOOL_ERROR", text || "清理已删除会话失败，请点击“刷新”重试。")
    }
    const data = result?.structuredContent
    if (!data || typeof data.available !== "boolean" || !Array.isArray(data.sessions)) {
      throw failRequest("BAD_DATA", "清理结果格式异常，请点击“刷新”重试。")
    }
    const removed = Number(data.removed) || 0
    lastScanAt = Date.now()
    applySnapshot(data)
    report(removed > 0 ? `已清理 ${removed} 个已删除的会话缓存记录，${describeCounts(snapshot)}。` : `没有需要清理的已删除会话，${describeCounts(snapshot)}。`)
  } catch (error) {
    if (closed) return
    report(describeRequestError(error, "清理已删除会话失败"), true)
  } finally {
    busy = false
    pruning = false
    if (!closed) {
      updateControls()
      updateAction()
    }
  }
}

async function connect(id) {
  if (!ready || !serverTools || busy || closed || launchingId) return
  const session = snapshot?.sessions?.find(item => item.id === id)
  if (!session) return
  if (session.missing) {
    report(`会话「${session.name}」已从 Xshell 中删除，仅保留在缓存中，无法连接；可点击“清理已删除”移除该记录。`)
    return
  }
  busy = true
  launchingId = id
  updateControls()
  updateAction()
  report(`正在打开「${session.name}」…`)
  try {
    const result = await request("tools/call", { name: "xshell_open_session", arguments: { session: id } })
    if (closed) return
    if (result?.isError || !result?.structuredContent?.launched) {
      const info = result?.structuredContent
      const detail =
        textOf(result) ||
        (info?.error ? `${info.error}${info.hint ? ` 处理建议：${info.hint}` : ""}` : "") ||
        "无法打开该会话，请确认已安装 Xshell 后重试。"
      throw failRequest(info?.errorCode || "TOOL_ERROR", detail)
    }
    const opened = result.structuredContent.session
    report(`已在 Xshell 中打开「${opened.name}」（${addressOf(opened)}，${authOf(opened).label}）。`)
  } catch (error) {
    if (!closed) report(describeRequestError(error, "无法打开该会话"), true)
  } finally {
    busy = false
    launchingId = null
    if (!closed) {
      updateControls()
      updateAction()
    }
  }
}

function activateRow(kind, key) {
  if (closed || busy) return
  if (kind === "folder") {
    if (treeActive()) {
      setSelection("folder", key)
      toggleFolder(key)
    } else enterFolder(key, true)
  } else if (kind === "session") {
    setSelection("session", key)
    const target = snapshot?.sessions?.find(item => item.id === key)
    if (target?.missing) {
      report(`会话「${target.name}」已从 Xshell 中删除，仅保留在缓存中；可点击“清理已删除”移除该记录。`)
      return
    }
    void connect(key)
  }
}

function moveRowFocus(row, delta) {
  const rows = [...rowsEl.querySelectorAll("tr[data-row]")]
  const next = rows[rows.indexOf(row) + delta]
  if (!next) return
  next.focus()
  setSelection(next.dataset.kind, next.dataset.key)
}

function onRowsClick(event) {
  const target = event.target instanceof Element ? event.target : null
  if (!target) return
  const toggle = target.closest('[data-toggle="folder"]')
  if (toggle) {
    event.preventDefault()
    setSelection("folder", toggle.dataset.key)
    toggleFolder(toggle.dataset.key)
    return
  }
  const row = target.closest("tr[data-kind]")
  if (row) setSelection(row.dataset.kind, row.dataset.key)
}

function onRowsDoubleClick(event) {
  const row = event.target instanceof Element ? event.target.closest("tr[data-kind]") : null
  if (row) activateRow(row.dataset.kind, row.dataset.key)
}

function onRowsKeydown(event) {
  const row = event.target instanceof Element ? event.target.closest("tr[data-kind]") : null
  if (!row) return
  if (event.key === "Enter") {
    event.preventDefault()
    activateRow(row.dataset.kind, row.dataset.key)
  } else if (event.key === "ArrowDown") {
    event.preventDefault()
    moveRowFocus(row, 1)
  } else if (event.key === "ArrowUp") {
    event.preventDefault()
    moveRowFocus(row, -1)
  } else if (event.key === "ArrowRight" && row.dataset.kind === "folder" && treeActive()) {
    event.preventDefault()
    if (!folderExpanded(row.dataset.key)) {
      setSelection("folder", row.dataset.key)
      toggleFolder(row.dataset.key)
    }
  } else if (event.key === "ArrowLeft" && row.dataset.kind === "folder" && treeActive()) {
    event.preventDefault()
    if (folderExpanded(row.dataset.key)) {
      setSelection("folder", row.dataset.key)
      toggleFolder(row.dataset.key)
    }
  }
}

function onBreadcrumbClick(event) {
  const button = event.target instanceof Element ? event.target.closest("button[data-folder]") : null
  if (button) enterFolder(button.dataset.folder)
}

function onPlaceholderClick(event) {
  const target = event.target instanceof Element ? event.target.closest("button") : null
  if (!target || target.disabled) return
  const action = target.dataset.action
  if (action === "retry") {
    if (!ready) connectHost()
    else void refresh()
  } else if (action === "refresh") void refresh()
  else if (action === "diagnose") void runDiagnosis()
  else if (action === "clear") clearSearch()
}

function onSearchInput() {
  query = searchEl.value.trim()
  if (loaded) render()
}

const onRefreshClick = () => void refresh()
const onPruneClick = () => void pruneDeleted()
const onClearSearchClick = () => clearSearch()
const onViewFolderClick = () => setViewMode("folder")
const onViewTreeClick = () => setViewMode("tree")
const onActionClick = () => {
  if (!selected || busy || closed) return
  if (selected.type === "folder") {
    if (treeActive()) toggleFolder(selected.key)
    else enterFolder(selected.key, true)
  } else {
    const target = snapshot?.sessions?.find(item => item.id === selected.key)
    if (target?.missing) {
      report(`会话「${target.name}」已从 Xshell 中删除，仅保留在缓存中，无法连接；可点击“清理已删除”移除该记录。`)
      return
    }
    void connect(selected.key)
  }
}

function receive(event) {
  if (event.source !== window.parent || closed) return
  const message = event.data
  if (!message || message.jsonrpc !== "2.0" || typeof message !== "object") return
  if (!message.method && pending.has(message.id)) {
    const task = pending.get(message.id)
    if (!("error" in message) && !("result" in message)) return
    pending.delete(message.id)
    clearTimeout(task.timer)
    if (message.error) {
      const detail = message.error?.data?.message || message.error?.message || "未知错误"
      task.reject(failRequest("HOST_ERROR", `宿主返回错误：${detail}。请刷新确认当前状态。`))
    } else task.resolve(message.result)
    return
  }
  if (message.method === "ui/notifications/tool-result") {
    const result = message.params
    const next = result?.structuredContent
    if (next && typeof next.available === "boolean" && Array.isArray(next.sessions)) {
      lastScanAt = Date.now()
      applySnapshot(next)
      report(next.available ? syncMessage(next) : "未找到 Xshell 会话目录。", !next.available)
    } else if (result?.isError) {
      const info = result?.structuredContent
      const text = textOf(result) || (info?.error ? `${info.error}${info.hint ? ` 处理建议：${info.hint}` : ""}` : "")
      report(text || "读取会话失败，请点击刷新重试。", true)
    }
  } else if (message.method === "ui/notifications/host-context-changed") {
    hostContext(message.params ?? {})
  } else if (message.method === "ui/notifications/tool-cancelled") {
    report("操作已取消。")
  } else if (message.id !== undefined) {
    if (message.method === "ping") send({ id: message.id, result: {} })
    else if (message.method === "ui/resource-teardown") {
      send({ id: message.id, result: {} })
      dispose()
    } else send({ id: message.id, error: { code: -32601, message: "Method not supported" } })
  }
}

function dispose() {
  if (closed) return
  closed = true
  clearStartupTimer()
  stopAutoScan()
  for (const task of pending.values()) {
    clearTimeout(task.timer)
    task.reject(new Error("页面已关闭。"))
  }
  pending.clear()
  window.removeEventListener("message", receive)
  window.removeEventListener("pagehide", dispose)
  window.removeEventListener("focus", onWindowFocus)
  document.removeEventListener("visibilitychange", onVisibilityChange)
  rowsEl.removeEventListener("click", onRowsClick)
  rowsEl.removeEventListener("dblclick", onRowsDoubleClick)
  rowsEl.removeEventListener("keydown", onRowsKeydown)
  breadcrumbEl.removeEventListener("click", onBreadcrumbClick)
  placeholderEl.removeEventListener("click", onPlaceholderClick)
  searchEl.removeEventListener("input", onSearchInput)
  clearSearchEl.removeEventListener("click", onClearSearchClick)
  refreshEl.removeEventListener("click", onRefreshClick)
  pruneEl.removeEventListener("click", onPruneClick)
  viewFolderEl.removeEventListener("click", onViewFolderClick)
  viewTreeEl.removeEventListener("click", onViewTreeClick)
  actionEl.removeEventListener("click", onActionClick)
  updateControls()
  updateAction()
  report("页面已关闭")
}

window.addEventListener("message", receive)
window.addEventListener("pagehide", dispose)
window.addEventListener("focus", onWindowFocus)
document.addEventListener("visibilitychange", onVisibilityChange)
rowsEl.addEventListener("click", onRowsClick)
rowsEl.addEventListener("dblclick", onRowsDoubleClick)
rowsEl.addEventListener("keydown", onRowsKeydown)
breadcrumbEl.addEventListener("click", onBreadcrumbClick)
placeholderEl.addEventListener("click", onPlaceholderClick)
searchEl.addEventListener("input", onSearchInput)
clearSearchEl.addEventListener("click", onClearSearchClick)
refreshEl.addEventListener("click", onRefreshClick)
pruneEl.addEventListener("click", onPruneClick)
viewFolderEl.addEventListener("click", onViewFolderClick)
viewTreeEl.addEventListener("click", onViewTreeClick)
actionEl.addEventListener("click", onActionClick)

if (window.parent === window) {
  report("请在 Qoder 中打开此页面；直接打开 HTML 文件无法连接插件服务。", true)
} else {
  connectHost()
}
