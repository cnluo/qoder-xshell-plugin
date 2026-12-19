import { readFile } from "node:fs/promises"
import { listSessions, openSession, runSessionCommand, healthCheck, pruneMissingSessions } from "./xshell-core.mjs"

const VERSION = "1.2.1"
const resourceUri = "ui://xshell-sessions/workspace.html"

const fallbackHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{margin:0;padding:32px;font:14px/1.6 "Segoe UI","Microsoft YaHei",sans-serif;background:#f6f7f9;color:#1f2328}h1{font-size:18px;margin:0 0 8px}p{margin:6px 0;color:#57606a}@media(prefers-color-scheme:dark){body{background:#16181d;color:#e6edf3}p{color:#9aa4b2}}</style></head>
<body><main><h1>Xshell 会话面板无法加载</h1><p>插件的页面资源（app.html / app.js）读取失败，服务端已使用最小页面顶替。</p><p>处理建议：在 Qoder 的「扩展 → 已安装」中找到「Xshell 会话管理」，重新加载或删除后重新安装；也可以重新安装插件包后重启 Qoder。</p><p>若再次遇到，请在对话中让助手调用 xshell_health_check 查看具体错误。</p></main>
<script>
(() => {
  const host = window.parent
  if (host === window) return
  let next = 1
  const pending = new Map()
  window.addEventListener("message", event => {
    const message = event.data
    if (!message || message.jsonrpc !== "2.0" || message.id === undefined) return
    const waiter = pending.get(message.id)
    if (!waiter) return
    pending.delete(message.id)
    if (message.error) waiter.reject(new Error(message.error.message || "host error"))
    else waiter.resolve(message.result || {})
  })
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = next++
    pending.set(id, { resolve, reject })
    host.postMessage({ jsonrpc: "2.0", id, method, params }, "*")
  })
  request("ui/initialize", {
    protocolVersion: "2026-01-26",
    appInfo: { name: "xshell-sessions", version: "${VERSION}" },
    appCapabilities: { availableDisplayModes: ["fullscreen"] },
  }).then(() => {
    host.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized" }, "*")
  }).catch(() => {})
})()
</script></body></html>`

let html
try {
  const pageScript = (await readFile(new URL("./app.js", import.meta.url), "utf8")).replaceAll("</script", "<\\/script")
  const template = await readFile(new URL("./app.html", import.meta.url), "utf8")
  html = template.replace("/* APP_SCRIPT */", () => pageScript)
} catch (error) {
  html = fallbackHtml
  process.stderr.write(`xshell-sessions server startup warning: page assets unavailable (${error?.code ?? error?.message ?? error})\n`)
}

const tools = [
  {
    name: "xshell_list_sessions",
    title: "查询 Xshell 会话",
    description:
      "List or search saved local Xshell sessions. Returns session name, folder, protocol, host, port, username, last-modified time, and login method: authType/authLabel/authDetail distinguish key login (密钥登录), account-password login (账号密码登录), or both. Scan results are cached to a local cache file: sessions still existing in Xshell are added or updated, while sessions removed from Xshell stay cached with missing: true (counted in missingCount) until the user prunes them with xshell_prune_sessions. Password values are never read or returned. Read-only for Xshell files.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Optional keyword matching session name, host, folder, username, or protocol." } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "xshell_open_session",
    title: "连接 Xshell 会话",
    description:
      "Open a saved local Xshell session and start the connection by launching Xshell.exe with that session file. Pass an exact session name/ID (for example prod/web-01) or a unique keyword matching one session. Xshell uses its own saved credentials; this server never reads passwords. Call only when the user explicitly asks to connect. To connect and also run commands automatically, use xshell_run_command instead.",
    inputSchema: {
      type: "object",
      properties: { session: { type: "string", description: "Exact session name (for example prod/web-01) or a unique keyword." } },
      required: ["session"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "xshell_run_command",
    title: "连接并执行命令",
    description:
      "Open a saved local Xshell session in Xshell and automatically run a shell command right after connecting, returning the terminal output captured from that Xshell session. Pass an exact session name/ID (for example prod/web-01) or a unique keyword, plus a shell command. Call only when the user explicitly asks to connect to a server and perform an operation there. Waits for the command to finish (default 30 seconds, up to 120 via timeoutSeconds). Sessions without saved credentials return immediately with needsPassword: true; Xshell itself prompts the user for a password or certificate in its window and runs the command after login. If Xshell cannot connect in time (wrong saved password prompt, certificate selection, host-key confirmation or network failure) the result is timedOut: true with awaitingInput: true when no connection output was logged.",
    inputSchema: {
      type: "object",
      properties: {
        session: { type: "string", description: "Exact session name (for example prod/web-01) or a unique keyword." },
        command: { type: "string", description: "Shell command to run on the remote server after connecting (single line, or multi-line script)." },
        timeoutSeconds: { type: "integer", minimum: 5, maximum: 120, description: "Seconds to wait for the command to finish (default 30)." },
      },
      required: ["session", "command"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "xshell_health_check",
    title: "检查插件服务状态",
    description:
      "Run read-only self-diagnostics of the Xshell sessions plugin service: Node runtime, Xshell.exe discovery, sessions directory readability, temp directory writability, session cache writability and page assets. Returns per-check status (ok/warn/error), error codes and suggested fixes. Use when the panel shows a loading or error state, a tool fails, or the user asks why the plugin is not working.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "xshell_prune_sessions",
    title: "清理已删除会话缓存",
    description:
      "Remove sessions that no longer exist in Xshell but are still kept as deleted entries (missing: true) in the plugin's local session cache. Only the cache file is modified; Xshell session files are never touched. Returns the removed count and the refreshed session list. Call only when the user explicitly asks to clean up deleted sessions.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: "open_xshell_sessions",
    title: "Xshell会话",
    description: "Open the Xshell session dialog panel: browse saved local sessions by folder or in an expandable tree view (switchable, the choice is remembered), search, select a session, and connect or open it like Xshell's session dialog. While open, the panel rescans saved sessions automatically on a timer and when it regains focus; scan results are cached to a file, new or modified sessions are updated automatically, and sessions deleted from Xshell are marked as deleted until the user cleans them up manually.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    _meta: {
      ui: { resourceUri, visibility: ["app"] },
      "qoder/ui": { entrypoints: [{ type: "global" }, { type: "thread" }] },
    },
  },
]

// Static entrypoints are published only to hosts that declare MCP Apps support.
let offersApps = false

function authText(session) {
  if (session.authLabel && session.authDetail) return `${session.authLabel}（${session.authDetail}）`
  return session.authLabel ?? "未知登录方式"
}

function describeSnapshot(snapshot) {
  if (!snapshot.available) {
    const hint = snapshot.error?.hint ? ` ${snapshot.error.hint}` : ""
    return `${snapshot.reason ?? "Xshell 会话暂不可用"}。${hint}`.trim()
  }
  const missingCount = Number(snapshot.missingCount) || 0
  const deletedNote = missingCount ? `，另有 ${missingCount} 个已从 Xshell 删除的缓存会话（标记为已删除）` : ""
  if (snapshot.total === 0 && missingCount === 0) return `Xshell 会话目录中没有可读取的已保存会话：${snapshot.sessionsDir}`
  if (snapshot.sessions.length === 0) return `共 ${snapshot.total} 个已保存会话${deletedNote}，但没有匹配「${snapshot.query}」的会话。`
  const lines = snapshot.sessions.slice(0, 100).map((session, index) => {
    const target = `${session.username ? `${session.username}@` : ""}${session.host}${session.port ? `:${session.port}` : ""}`
    const description = session.description ? ` | ${session.description}` : ""
    const deleted = session.missing ? " | 已从 Xshell 删除（仅缓存，无法连接）" : ""
    return `${index + 1}. ${session.name} | ${session.protocol} | ${target} | ${authText(session)}${description}${deleted}`
  })
  const head = snapshot.query
    ? `共 ${snapshot.total} 个已保存会话${deletedNote}，匹配「${snapshot.query}」的有 ${snapshot.matched} 个：`
    : `共 ${snapshot.total} 个已保存的 Xshell 会话${deletedNote}：`
  const tail = snapshot.matched > 100 ? `\n…另有 ${snapshot.matched - 100} 个未列出` : ""
  const warnings = snapshot.warnings?.length
    ? `\n注意：有 ${snapshot.warnings.length} 处目录或会话文件无法读取（${snapshot.warnings.map(warning => warning.path).slice(0, 3).join("；")}${snapshot.warnings.length > 3 ? " 等" : ""}），结果可能不完整。`
    : ""
  return `${head}\n${lines.join("\n")}${tail}${warnings}`
}

const snapshotResult = snapshot => ({
  content: [{ type: "text", text: describeSnapshot(snapshot) }],
  structuredContent: snapshot,
})

const reply = message => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)

const hasOnlyKeys = (object, allowed) => Object.keys(object).every(key => allowed.includes(key))

const HINT_RETRY = "请稍后重试；若反复出现，请在 Qoder 的「扩展 → 已安装」中找到「Xshell 会话管理」，重新加载插件或重启 Qoder。"

class ToolTimeoutError extends Error {
  constructor(label, ms) {
    super(`${label}超时（${ms / 1000} 秒内无响应）`)
    this.label = label
    this.ms = ms
  }
}

function withToolTimeout(promise, ms, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new ToolTimeoutError(label, ms)), ms)
  })
  return Promise.race([promise.finally(() => clearTimeout(timer)), timeout])
}

const errorResult = outcome => {
  const hint = outcome.hint ?? ""
  return {
    isError: true,
    content: [{ type: "text", text: hint ? `${outcome.error}\n处理建议：${hint}` : outcome.error }],
    structuredContent: {
      launched: false,
      error: outcome.error,
      errorCode: outcome.code ?? "ERROR",
      hint,
      candidates: outcome.candidates ?? [],
    },
  }
}

const timeoutResult = (label, ms) =>
  errorResult({
    code: "TIMEOUT",
    error: `${label}在 ${ms / 1000} 秒内没有响应，已中止等待。`,
    hint: `插件服务可能繁忙或卡住：${HINT_RETRY}`,
  })

function describeHealth(health) {
  const label = { ok: "正常", warn: "提示", error: "错误" }
  const head = health.ok
    ? `插件服务状态${health.summary.warn ? "基本正常" : "正常"}：${health.summary.ok} 项正常${health.summary.warn ? `，${health.summary.warn} 项提示` : ""}，耗时 ${health.durationMs} 毫秒。`
    : `插件服务存在问题：${health.summary.error} 项错误，${health.summary.ok} 项正常，耗时 ${health.durationMs} 毫秒。`
  const lines = health.checks.map(item => {
    const notes = []
    if (item.code) notes.push(`错误码：${item.code}`)
    if (item.hint) notes.push(`处理建议：${item.hint}`)
    return `- [${label[item.status] ?? item.status}] ${item.message}${notes.length ? `（${notes.join("；")}）` : ""}`
  })
  return `${head}\n${lines.join("\n")}`
}

const healthResult = health => ({
  isError: !health.ok,
  content: [{ type: "text", text: describeHealth(health) }],
  structuredContent: health,
})

async function handle(request) {
  if (!request || request.jsonrpc !== "2.0" || typeof request.method !== "string") {
    reply({ id: null, error: { code: -32600, message: "Invalid request" } })
    return
  }
  if (request.id === undefined) return
  if (typeof request.id !== "string" && typeof request.id !== "number") {
    reply({ id: null, error: { code: -32600, message: "Invalid request identifier" } })
    return
  }
  const { id, method, params = {} } = request
  const fail = (code, message) => reply({ id, error: { code, message } })
  if (!params || typeof params !== "object" || Array.isArray(params)) return fail(-32602, "Parameters must be an object")

  switch (method) {
    case "initialize": {
      const mimeTypes = params.capabilities?.extensions?.["io.modelcontextprotocol/ui"]?.mimeTypes
      offersApps = Array.isArray(mimeTypes) && mimeTypes.includes("text/html;profile=mcp-app")
      return reply({
        id,
        result: {
          protocolVersion: ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].includes(params.protocolVersion)
            ? params.protocolVersion
            : "2025-11-25",
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "xshell-sessions", version: VERSION },
        },
      })
    }
    case "ping":
      return reply({ id, result: {} })
    case "tools/list":
      return reply({ id, result: { tools: offersApps ? tools : tools.filter(tool => !tool._meta?.["qoder/ui"]?.entrypoints) } })
    case "resources/list":
      return reply({
        id,
        result: { resources: [{ uri: resourceUri, name: "Xshell 会话面板", mimeType: "text/html;profile=mcp-app" }] },
      })
    case "resources/read": {
      if (params.uri !== resourceUri) return fail(-32602, "Resource not found")
      return reply({
        id,
        result: {
          contents: [
            {
              uri: params.uri,
              mimeType: "text/html;profile=mcp-app",
              text: html,
              _meta: { "qoder/ui": { availableDisplayModes: ["fullscreen"], preferredDisplayMode: "fullscreen" } },
            },
          ],
        },
      })
    }
    case "tools/call": {
      const args = params.arguments ?? {}
      if (!args || typeof args !== "object" || Array.isArray(args)) return fail(-32602, "Tool arguments must be an object")
      const invalid = detail =>
        reply({
          id,
          result: errorResult({
            code: "INVALID_ARGUMENTS",
            error: detail ? `参数无效：${detail}` : "未知的工具名称或参数无效。",
            hint: "请按工具 inputSchema 修正参数后重试。",
          }),
        })

      try {
        if (params.name === "xshell_list_sessions") {
          if (!hasOnlyKeys(args, ["query"])) return invalid("仅支持可选参数 query")
          const query = args.query ?? ""
          if (typeof query !== "string" || query.length > 200) return invalid("query 必须是不超过 200 个字符的字符串")
          const snapshot = await withToolTimeout(listSessions({ query: query.trim() }), 15000, "查询会话")
          return reply({ id, result: snapshotResult(snapshot) })
        }

        if (params.name === "xshell_open_session") {
          if (!hasOnlyKeys(args, ["session"]) || typeof args.session !== "string" || !args.session.trim() || args.session.length > 200) {
            return invalid("需要 session 参数（会话名称或唯一关键字）")
          }
          const outcome = await withToolTimeout(openSession(args.session.trim()), 15000, "打开会话")
          if (!outcome.ok) return reply({ id, result: errorResult(outcome) })
          const session = outcome.session
          const target = `${session.username ? `${session.username}@` : ""}${session.host}${session.port ? `:${session.port}` : ""}`
          const auth = session.authLabel ? `，${session.authLabel}` : ""
          return reply({
            id,
            result: {
              content: [{ type: "text", text: `已在 Xshell 中打开会话「${session.name}」（${session.protocol} ${target}${auth}）。` }],
              structuredContent: { launched: true, session },
            },
          })
        }

        if (params.name === "xshell_run_command") {
          if (!hasOnlyKeys(args, ["session", "command", "timeoutSeconds"])) return invalid("仅支持 session、command、timeoutSeconds")
          if (typeof args.session !== "string" || !args.session.trim() || args.session.length > 200) return invalid("需要 session 参数（会话名称或唯一关键字）")
          if (typeof args.command !== "string" || !args.command.trim() || args.command.length > 4000) return invalid("需要不超过 4000 个字符的非空 command")
          let timeoutSeconds = 30
          if (args.timeoutSeconds !== undefined) {
            if (!Number.isInteger(args.timeoutSeconds) || args.timeoutSeconds < 5 || args.timeoutSeconds > 120) return invalid("timeoutSeconds 需为 5–120 的整数")
            timeoutSeconds = args.timeoutSeconds
          }
          const guardMs = timeoutSeconds * 1000 + 20000
          const outcome = await withToolTimeout(
            runSessionCommand({ session: args.session.trim(), command: args.command, timeoutMs: timeoutSeconds * 1000 }),
            guardMs,
            "执行远程命令",
          )
          if (!outcome.ok) return reply({ id, result: errorResult(outcome) })
          const session = outcome.session
          const target = `${session.username ? `${session.username}@` : ""}${session.host}${session.port ? `:${session.port}` : ""}`
          const auth = session.authLabel ? `，${session.authLabel}` : ""
          let text
          if (outcome.needsPassword) {
            text = `已在 Xshell 中打开会话「${session.name}」（${session.protocol} ${target}${auth}）。该会话未保存登录凭据，Xshell 会弹窗或在窗口内提示输入密码，也可能需要选择证书；请在 Xshell 窗口中按提示完成验证，连接成功后会自动执行命令：\n${outcome.command}`
          } else if (outcome.timedOut && outcome.awaitingInput) {
            text = `已在 Xshell 中打开会话「${session.name}」（${session.protocol} ${target}${auth}）并提交命令，但在 ${timeoutSeconds} 秒内尚未建立连接。Xshell 窗口可能正在等待你输入密码、重新输入已失效的密码或选择证书/确认主机密钥，也可能是网络或认证失败。请在 Xshell 窗口中按提示处理：连接成功后该命令会自动执行，结果可在 Xshell 窗口查看；届时也可重新运行本命令获取输出（在 Xshell 窗口中输入的密码只作用于该窗口，不会写回会话；如需免提示，可在 Xshell 的会话属性中保存密码）。`
          } else if (outcome.timedOut) {
            const partial = outcome.output ? `\n\n已捕获的输出：\n${outcome.output}` : ""
            text = `已在 Xshell 中打开会话「${session.name}」并提交命令，但在 ${timeoutSeconds} 秒内未检测到执行完成（连接较慢或命令需要交互输入）。可在 Xshell 窗口查看结果。${partial}`
          } else {
            const output = outcome.output || "(无输出)"
            const truncated = outcome.outputTruncated
              ? `\n（输出较长，已截断为前 ${16000} 个字符，共 ${outcome.outputTotalChars} 个字符；完整内容见 Xshell 窗口）`
              : ""
            text = `已在 Xshell 中打开会话「${session.name}」（${session.protocol} ${target}${auth}）并自动执行命令：\n${outcome.command}\n\n输出：\n${output}${truncated}`
          }
          return reply({
            id,
            result: {
              content: [{ type: "text", text }],
              structuredContent: {
                launched: true,
                completed: outcome.completed,
                ...(outcome.needsPassword ? { needsPassword: true } : {}),
                ...(outcome.timedOut ? { timedOut: true } : {}),
                ...(outcome.awaitingInput ? { awaitingInput: true } : {}),
                session,
                command: outcome.command,
                output: outcome.output ?? null,
                ...(outcome.outputTruncated ? { outputTruncated: true, outputTotalChars: outcome.outputTotalChars } : {}),
              },
            },
          })
        }

        if (params.name === "xshell_health_check") {
          if (Object.keys(args).length > 0) return invalid("xshell_health_check 不接受参数")
          const health = await withToolTimeout(healthCheck(), 15000, "插件服务健康检查")
          return reply({ id, result: healthResult({ ...health, serverVersion: VERSION }) })
        }

        if (params.name === "xshell_prune_sessions") {
          if (Object.keys(args).length > 0) return invalid("xshell_prune_sessions 不接受参数")
          const { removed, snapshot } = await withToolTimeout(pruneMissingSessions(), 15000, "清理已删除会话")
          const lead = removed > 0 ? `已清理 ${removed} 个已删除的会话缓存记录。` : "没有需要清理的已删除会话缓存记录。"
          return reply({
            id,
            result: {
              content: [{ type: "text", text: `${lead}\n${describeSnapshot(snapshot)}` }],
              structuredContent: { ...snapshot, removed },
            },
          })
        }

        if (params.name === "open_xshell_sessions" && offersApps && Object.keys(args).length === 0) {
          const snapshot = await withToolTimeout(listSessions({}), 15000, "加载会话列表")
          return reply({ id, result: snapshotResult(snapshot) })
        }

        return invalid()
      } catch (error) {
        if (error instanceof ToolTimeoutError) return reply({ id, result: timeoutResult(error.label, error.ms) })
        throw error
      }
    }
    default:
      return fail(-32601, "Method not supported")
  }
}

const logError = (label, error) => {
  try {
    process.stderr.write(`xshell-sessions server ${label}: ${error?.stack ?? error}\n`)
  } catch {
    // stderr unavailable: nothing else to do
  }
}

process.on("uncaughtException", error => logError("uncaughtException", error))
process.on("unhandledRejection", reason => logError("unhandledRejection", reason))
process.stdout.on("error", error => {
  if (error?.code === "EPIPE") process.exit(0)
  logError("stdout", error)
})

// stdio carries line-delimited JSON; bound the input buffer and reserve stdout for protocol output.
const maxLineBytes = 64 * 1024
let buffer = Buffer.alloc(0)
function dispatch(line) {
  let request
  try {
    request = JSON.parse(line)
  } catch {
    reply({ id: null, error: { code: -32700, message: "Invalid JSON" } })
    return
  }
  handle(request).catch(error => {
    logError("request " + (request?.method ?? "unknown"), error)
    if (request?.id === undefined) return
    const message = error?.message ?? String(error)
    if (request.method === "tools/call") {
      reply({
        id: request.id,
        result: errorResult({
          code: "INTERNAL_ERROR",
          error: `插件服务内部错误：${message}`,
          hint: `已在插件服务中记录该错误。${HINT_RETRY}`,
        }),
      })
    } else {
      reply({ id: request.id, error: { code: -32603, message: "Internal error", data: { errorCode: "INTERNAL_ERROR", message } } })
    }
  })
}
process.stdin.on("data", chunk => {
  buffer = Buffer.concat([buffer, chunk])
  let end
  while ((end = buffer.indexOf(10)) !== -1) {
    const line = buffer.subarray(0, end)
    buffer = buffer.subarray(end + 1)
    if (line.length > maxLineBytes) {
      process.stderr.write("Request exceeds the server budget\n")
      process.exit(1)
    }
    if (!line.toString("utf8").trim()) continue
    dispatch(line.toString("utf8"))
  }
  if (buffer.length > maxLineBytes) {
    process.stderr.write("Request exceeds the server budget\n")
    process.exit(1)
  }
})
