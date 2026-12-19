# Xshell 会话管理（xshell-sessions）

一个 Qoder 插件：读取本机 Xshell 已保存的连接会话（主机、端口、协议、用户名、登录方式、密钥文件名、分组、修改时间），区分密钥登录与账号密码登录，在对话中以表格展示，并通过 Xshell 本身打开指定会话建立连接；还可以在连接后自动执行远程命令并返回终端输出（如“连接 web-01 看下磁盘”）；同时提供一个仿 Xshell 会话对话框的交互式面板，可按文件夹或树形两种方式浏览（可切换且记住选择）、搜索并选中后一键“连接”。面板打开期间会自动扫描会话并缓存到本地文件：重启后后台静默扫描只做新增/修改同步，已从 Xshell 删除的会话会被标注“已删除”并保留在列表中，由用户点击“清理已删除”按钮手动清理。插件对异常做统一管理：每类失败返回结构化错误码与处理建议，内置只读健康检查工具，面板带启动看门狗（30 秒未启动即给出处理步骤）、请求超时提示、诊断与重试，不会静默吞错或无限卡住。插件不绕过、不代填登录凭据：未保存密码、已保存密码失效或需要选择证书时，由 Xshell 自身的弹窗提示输入密码/选择证书，验证通过后命令照常自动执行。

> 本插件基于 **Xshell 7 (Build 0144)** 构建与验证。感谢 NetSarang 带来 Xshell 这款优秀的终端软件，欢迎支持正版 Xshell。

## 组件

| 组件 | 位置 | 说明 |
| --- | --- | --- |
| Skill `xshell-sessions` | `skills/xshell-sessions/SKILL.md` | 指导 Agent 何时查询会话、如何区分登录方式、如何发起连接、如何把“连接某服务器并做某操作”转成远程命令并如实汇报结果、如何按错误码处理异常与排查“面板打不开/一直加载”，以及隐私/安全边界 |
| MCP 工具 `xshell_list_sessions` | `server.mjs` | 只读（不修改 Xshell 文件）；列出或搜索已保存会话（含 `authType`/`authLabel`/`authDetail`），扫描结果写入本地缓存文件：新增/修改自动同步，已从 Xshell 删除的会话以 `missing: true` 保留并计入 `missingCount`；附带 `warnings`（无法读取的子目录/会话文件）；模型与页面均可调用 |
| MCP 工具 `xshell_open_session` | `server.mjs` | 以会话名或唯一关键字调用 `Xshell.exe -newwin <会话.xsh>` 打开会话并连接；模型与页面均可调用 |
| MCP 工具 `xshell_run_command` | `server.mjs` | 以会话名或唯一关键字打开会话，连接后自动执行远程命令（`command`，可选 `timeoutSeconds` 5–120，默认 30）并返回捕获的输出；保留 Xshell 自身的密码/证书弹窗交互（`needsPassword` / `awaitingInput`）；模型可调用 |
| MCP 工具 `xshell_health_check` | `server.mjs` | 只读自检：Node 运行时、`Xshell.exe`、会话目录探测与读取、临时目录可写、会话缓存文件可写、页面资源完整性；逐项返回 `ok/warn/error`、错误码与处理建议 |
| MCP 工具 `xshell_prune_sessions` | `server.mjs` | 清理缓存中所有 `missing: true`（已从 Xshell 删除）的会话记录，只改插件本地缓存文件，返回 `removed` 与刷新后的会话列表；面板“清理已删除”按钮会调用 |
| 入口工具 `open_xshell_sessions` | `server.mjs` | 仅页面可见；声明 `global` 与 `thread` 入口，打开全屏会话面板 |
| MCP App 页面 | `app.html` + `app.js` | 仿 Xshell 会话对话框：表格列（名称/主机/端口/协议/用户名/登录方式/说明/修改时间）、文件夹导航与面包屑、可切换的“文件夹 / 树形”两种展示方式（树形支持逐级展开/折叠，选择记忆在本地存储）、行选中、`连接(C)`/`打开` 按钮、双击与回车/方向键、搜索、登录方式徽标、明暗主题、空/错误状态；打开期间自动扫描并缓存会话（定时轮询 + 焦点/可见性触发，未变化时不打断浏览与选中）；已删除的会话显示“已删除”标记且不可连接，顶部提供“清理已删除 (N)”按钮；异常时显示启动失败/读取失败说明、处理步骤与“重试”“重试连接”“检查服务”按钮及诊断结果列表 |
| 会话解析与启动 | `xshell-core.mjs` | 解析 `.xsh`（UTF-16/UTF-8 INI）、判定登录方式、定位会话目录与 `Xshell.exe`、启动进程、临时会话副本与命令输出采集、会话缓存读写与合并、结构化失败结果与 `healthCheck()` |

运行时仅使用 Node.js 内置模块，无第三方依赖，无需 `npm install` 或构建。

## 数据来源与隐私边界

- 会话目录自动探测：`<用户目录或 OneDrive>\Documents\NetSarang Computer\<版本>\Xshell\Sessions`（从高版本到低版本查找），以及旧版 `%APPDATA%\NetSarang\Xshell\Sessions`。
- `Xshell.exe` 自动探测：`Program Files` / `Program Files (x86)` 下 `NetSarang\Xshell <版本>` 或 `Xshell*` 目录。
- 读取的字段：`[CONNECTION]` 的 `Host`、`Port`、`Protocol`、`Description`；`[CONNECTION:AUTHENTICATION]` 的 `UserName`、`UserKey`（仅取文件名），以及 Password/Passphrase 字段是否非空（仅布尔）；`[CONNECTION:PROXY]` 的 `Proxy`；文件修改时间 `updatedAt`。
- **登录方式判定**（按凭据存在情况，`AuthMethodList` 仅作 Xshell 内部列表，不用于判定）：
  | 密钥 `UserKey` | 已保存密码 | `authType` | `authLabel` | `authDetail` 示例 |
  | --- | --- | --- | --- | --- |
  | 有 | 无 | `key` | 密钥登录 | 密钥 id_ed25519 |
  | 无 | 有 | `password` | 账号密码登录 | 已保存密码 |
  | 无 | 无 | `password` | 账号密码登录 | 连接时输入密码 |
  | 有 | 有 | `key+password` | 密钥 + 密码 | 密钥 id_ed25519 · 已保存密码 |
- **不读取** `Password`、`Passphrase`、PIN 等敏感字段的值：解析时遇到即丢弃，仅派生 `hasSavedPassword` 布尔标记；密钥仅显示文件名，不读取密钥内容。
- 不修改任何原始 Xshell 会话文件与配置；插件包内不含任何凭据或机器特定配置。
- **本地会话缓存**：缓存文件默认位于 `%LOCALAPPDATA%\xshell-sessions\sessions-cache.json`（非 Windows 或未设置 `LOCALAPPDATA` 时回退到 `~/.cache/xshell-sessions/sessions-cache.json`），仅保存会话元数据（名称、分组、地址、端口、协议、用户名、密钥文件名、登录方式、是否已保存密码的布尔值、说明、代理、修改时间，以及 `missing`/`missingAt` 已删除标记），不保存任何密码、口令、证书或密钥内容，也不保存 Xshell 会话文件路径。缓存每次扫描后原子写入（先写临时文件再重命名）。
- `xshell_run_command` 的临时会话副本只存在于 `%TEMP%\xshell-sessions-*` 目录中，仅改写 `[CONNECTION:SSH] RemoteCommand` 与 `[LOGGING]` 日志采集项，其余内容（含 Xshell 自身的凭据字段）原样保留且从不输出；临时 `.xsh` 在 Xshell 读取后（检测到日志文件出现）即删除，整个临时目录在命令结束或超时后删除。命令文本与输出仅通过 MCP 结果返回给当前对话。
- 没有 `Host` 的条目（如 Xshell 的默认模板 `default`）不会列出。

### 环境变量（可选）

| 变量 | 作用 |
| --- | --- |
| `XSHELL_SESSIONS_DIR` | 指定 Xshell `Sessions` 目录的完整路径，覆盖自动探测 |
| `XSHELL_EXE` | 指定 `Xshell.exe` 的完整路径，覆盖自动探测 |
| `XSHELL_SESSIONS_CACHE` | 指定会话缓存文件的完整路径，覆盖默认缓存位置 |

## 连接与命令执行实现

- **发起连接**：`Xshell.exe` 内置用法说明为：`Xshell [-newtab name | -newwin] session_path`。`xshell_open_session` 以 `spawn(Xshell.exe, ["-newwin", 会话文件绝对路径])` 直接启动，不经过 shell，不在命令行中传递任何用户名或密码；会话的密钥、已保存密码等均交由 Xshell 自身按原配置使用。必须带 `-newwin`：当已有 Xshell 实例在运行时，不带 `-newwin` 直接传会话路径会让 Xshell 把会话并入现有窗口的新标签页，且可能不再使用会话保存的登录凭据（密钥登录的会话会退回 `Password:` 提示）；带 `-newwin` 会强制在新窗口中加载完整会话配置，密钥登录可直接完成认证。
- **连接并执行命令**（`xshell_run_command`）：
  1. 读取目标会话文件，在系统临时目录生成同名临时副本，仅改写 `[CONNECTION:SSH] RemoteCommand=<命令>`（Xshell 的“连接后执行远程命令”）并开启其 `[LOGGING]` 纯文本日志（UTF-8、覆盖写入、无时间戳/提示符），保持原文件编码（UTF-16LE 等）。
  2. 以 `Xshell.exe -newwin <临时会话.xsh>` 启动新窗口，由 Xshell 使用会话自身保存的密钥/密码完成认证；认证材料不经过插件。
  3. 轮询日志文件：启动后检测到日志即删除临时 `.xsh`；日志出现 `[END]` 结束标记即视为命令执行完成（Xshell 在远程命令结束后自动断开并写入结束标记）。
  4. 解析日志：去掉 UTF-8 BOM、ANSI 转义序列、`[BEGIN]`/`[END]` 及 Xshell 自身的连接提示行（`Connecting to ...`、`Connection established.`、`To escape to local shell...`、`Connection closed.`），保留命令输出；超过 16000 字符时截断并返回 `outputTruncated` 与 `outputTotalChars`。超时（默认 30 秒，可通过 `timeoutSeconds` 设为 5–120）时返回 `timedOut: true` 与已捕获的部分输出；若超时时全程没有产生任何连接日志，则额外返回 `awaitingInput: true`（表示连接尚未建立，可能在等待人工输入）。
  5. 多行命令会编码为 `printf %s '<base64>' | base64 -d | sh` 在远程作为一个脚本执行；单行命令原样作为 `RemoteCommand`。命令最长 4000 字符，拒绝 NUL 等不支持的控制字符，不经过本地 shell 解释。
  6. **保留 Xshell 自身的账号密码/证书交互**（不绕过、不代填）：
     - 未保存凭据的账号密码会话（`authDetail` 为“连接时输入密码”）：启动后立即返回 `needsPassword: true`，Xshell 会弹窗或在窗口内提示输入密码，也可能需要用户选择证书；用户在 Xshell 窗口中完成验证、连接成功后，Xshell 会自动执行该命令（结果在 Xshell 窗口中可见）。临时日志目录保留 60 秒供采集，随后清理。
     - 已保存密码的会话若密码失效、或服务器要求选择证书/确认主机密钥：Xshell 会自行弹窗要求重新输入密码或选择证书；工具继续等待，用户在 `timeoutSeconds` 内完成验证即可正常捕获输出；若超时仍未建立连接，返回 `timedOut: true` 与 `awaitingInput: true`，并提示用户在 Xshell 窗口按提示处理、连接成功后命令自动执行。重输的密码仅作用于该 Xshell 窗口，不会写回原始会话文件；插件从不读取、传递或保存密码。
  7. 仅支持 SSH 协议会话。工具不返回命令退出码；交互式命令不会自行结束，会在超时后返回部分输出（读取 `top` 等实时状态请用 `top -bn1 | head -n 25` 这类批处理形式）。
- Agent 请求的名称会先与插件扫描到的会话列表精确匹配或唯一匹配，存在歧义时返回候选，不会拼接任意路径。

## 自动扫描与缓存

- 面板打开并完成初始化后启动自动扫描：每 8 秒轮询一次 `xshell_list_sessions`；窗口重新获得焦点、或页面从隐藏恢复可见时也会立即静默重扫。
- 每次扫描都会把结果合并写入本地缓存文件（见上节“本地会话缓存”）：
  - **新增**：Xshell 中新建保存的会话自动加入缓存并出现在列表。
  - **更新**：已有会话内容变化（如地址、登录方式、说明、修改时间变化）时自动更新。
  - **删除标注**：缓存中已有但本次扫描在 Xshell 会话目录中不存在的会话不会被丢弃，而是保留在缓存并标注 `missing: true`，列表中显示“已删除”徽标与删除线、不可连接；重启 Qoder 或重新打开面板后该标注依然保留，除非用户手动清理。
  - **手动清理**：面板顶部出现“清理已删除 (N)”按钮，点击后调用 `xshell_prune_sessions`，仅从缓存中移除已删除记录（不触碰 Xshell 文件），成功后按钮消失。也可在对话中要求清理。
  - 扫描时若会话目录读取不完整（存在不可读子目录或文件），不会把任何缓存会话标注为已删除，避免误标。
  - 会话目录变更（如切换了 `XSHELL_SESSIONS_DIR` 或 Xshell 版本目录）时会以新目录重建缓存，不把旧目录的会话标为已删除。
- 扫描结果与上次一致时只更新扫描时间，不重新渲染列表，保留当前文件夹、搜索词与选中行；页面隐藏或正在连接/执行其他请求时跳过本轮扫描。
- 状态栏显示“最近扫描 HH:MM:SS，已同步共 N 个已保存会话。”（有已删除缓存时追加“，已删除 M 个”），检测到变化时补充变化汇总（如“（检测到变化：新增 1 个、标记删除 1 个）”）；自动扫描失败保持当前列表不变且不打扰用户；手动点击“刷新”失败时仍会显示错误提示。底部依次显示操作说明、“数据来源：<会话目录>”、“缓存：<缓存文件路径>”与隐私提示。
- 面板关闭（页面卸载）后自动停止扫描；缓存文件不可写时列表仍可使用，`xshell_health_check` 的 `sessionsCache` 项会给出 `CACHE_UNWRITABLE` 提示。

## 异常管理与健康检查

设计原则：不静默吞错、不无限挂起；每类异常有明确归属（用户环境 / 参数 / 临时性故障 / 服务卡住），并给出可执行的下一步。

### 服务端（`server.mjs` + `xshell-core.mjs`）

- **统一失败结构**：所有工具失败返回 `isError: true`，文本结果附“处理建议：…”，`structuredContent` 为 `{ launched: false, error, errorCode, hint, candidates }`。
- **错误码**：`INVALID_ARGUMENTS`、`TIMEOUT`、`INTERNAL_ERROR`、`XSHELL_NOT_FOUND`、`XSHELL_LAUNCH_DENIED`、`LAUNCH_FAILED`、`SESSIONS_DIR_NOT_FOUND`、`SESSIONS_DIR_UNREADABLE`、`SESSION_NOT_FOUND`、`SESSION_AMBIGUOUS`、`SESSION_DELETED`、`EMPTY_SESSION`、`EMPTY_COMMAND`、`COMMAND_TOO_LONG`、`UNSAFE_COMMAND_CHARACTERS`、`UNSUPPORTED_PROTOCOL`、`TEMP_SESSION_FAILED`；完整含义与处理见 SKILL.md 的“错误码与处理”表。
- **超时守卫**：`xshell_list_sessions` / `xshell_open_session` / `xshell_health_check` / 入口工具 15 秒，`xshell_run_command` 为 `timeoutSeconds` + 20 秒；超时返回 `errorCode: "TIMEOUT"` 与处理建议（提示先检查服务、重载插件或重启 Qoder），请求不会永久挂起。
- **未预期异常**：`tools/call` 内部异常转为工具级 `INTERNAL_ERROR` 结果（不再只是 JSON-RPC 笼统错误）；其他方法返回带 `data.errorCode` 的 `-32603`；`uncaughtException` / `unhandledRejection` 写入 stderr（带 `xshell-sessions server` 前缀），stdout 保持只输出协议 JSON；stdout 管道被宿主关闭（EPIPE）时正常退出。
- **启动期资源保护**：`app.html` / `app.js` 读取失败时不崩溃，改为输出最小兜底页面（完成 `ui/initialize` 握手并说明“页面资源加载失败，请重新加载或重新安装插件”），同时在 stderr 记录警告，`xshell_health_check` 的 `appAssets` 项报告 `APP_ASSETS_MISSING`。
- **部分读取容错**：子目录或单个 `.xsh` 无法读取时不再静默跳过——`xshell_list_sessions` 返回 `warnings`（`FOLDER_UNREADABLE` / `SESSION_FILE_UNREADABLE` / 根目录 `SESSIONS_DIR_UNREADABLE`），面板顶部提示并可诊断；根目录本身不可读时 `available: false`，附 `reason` 与 `error {code, message, hint}`。
- **健康检查工具 `xshell_health_check`**：无参数、只读，逐项检查 `runtime`、`xshellExe`、`sessionsDir`、`sessionsReadable`、`tempDir`、`sessionsCache`（缓存文件可写，不可写时为提示级 `CACHE_UNWRITABLE`）、`appAssets`，每项 5–8 秒超时保护（`CHECK_TIMEOUT` / `CHECK_FAILED`）；返回 `{ ok, summary: {total, ok, warn, error}, checks, durationMs, serverVersion }`，单次检查失败不影响其他项。

### 面板（`app.js` + `app.html`）

- **启动看门狗**：发送 `ui/initialize` 后 30 秒内未完成启动，页面切换为“无法启动插件面板”状态，给出三步处理建议（等当前回复结束后重开 → 点“检查服务”/重载插件 → 重启 Qoder），并提供“重试连接”“检查服务”按钮；若之后初始化回复迟到，会自动恢复并加载列表。
- **请求超时**：每个页面请求 15 秒超时（初始化 35 秒、检查 20 秒），超时或宿主返回错误时状态栏显示可操作提示（带 `TIMEOUT` / `HOST_ERROR` / `NO_HOST` / `UNAVAILABLE` 分类），不再笼统报“请求超时”。
- **诊断**：点击“检查服务”调用 `xshell_health_check`（即使握手尚未完成也会尝试，失败则给出宿主/插件连接层面的处理指引），把逐项结果渲染为列表：徽标（正常/提示/错误）、说明、错误码与处理建议；服务正常但面板未启动时明确说明“问题在页面与宿主连接上”（常见于对话仍在生成回复）。
- **读取失败处理**：首次读取会话失败（超时、工具错误、数据格式异常）时显示“无法读取会话列表”与处理步骤，而非只改状态栏文字；服务端返回的 `errorCode`/`hint`（如 `TIMEOUT`）原样展示。
- **连接失败处理**：打开会话失败时按 `errorCode` 显示对应说明与处理建议（含 `hint` 与候选列表）。
- **自动扫描容错**：自动扫描使用静默模式，失败时不改变状态栏与列表，等下一轮或手动刷新重试；手动刷新失败仍显示错误。
- **已删除会话**：带 `missing: true` 的会话行显示“已删除”徽标与删除线，选中后“连接”按钮变为不可用的“已删除”，双击/回车只提示不连接；顶部“清理已删除 (N)”按钮在 `N > 0` 时出现，点击后调用 `xshell_prune_sessions` 并从返回结果刷新列表与选中状态。
- **与已知宿主问题配合**：Qoder 在对话回合进行中打开 MCP App 时，宿主侧线程应用目录请求可能失败（`renderer.log` 中 `[McpAppCatalog] ... phase failed, errorCode UNKNOWN`），页面会卡在“正在加载应用…”。此时插件服务本身正常，等待回复结束后重新打开即可；插件无法重启宿主进程，只能由用户重载插件或重启 Qoder。

## 使用方式

- **安装**：使用仓库 `dist/` 目录下的插件安装包 `dist/xshell-sessions-<版本>-plugin.zip`（在 Qoder 中通过「扩展 → 插件 → 导入插件」导入，或本地安装）；发布到 Qoder 公开市场时上传 `dist/xshell-sessions-<版本>-marketplace.zip`。两个包内容一致，均直接以 `.qoder-plugin/plugin.json` 为顶层。
- **对话中使用**：输入 `/xshell-sessions` 或直接说“列出我的 Xshell 会话”“连接 prod/web-01”“连接 web-01 看下磁盘使用情况”。Agent 会调用 MCP 工具并在对话中返回表格、连接结果或命令输出；会修改远程状态的操作会先与你确认命令。
- **交互式面板**：点击左侧「更多 → Xshell 会话」打开全局面板；或在会话右侧栏点击「+ → 应用」选择「Xshell 会话管理」在对话旁打开。面板仿照 Xshell 的会话对话框：
  - 根目录「所有会话」列出子文件夹及散落的会话；双击文件夹或选中后点“打开”进入，文件夹内同样先列子文件夹再列会话；顶部面包屑点击可返回任意上级。
  - 工具栏右侧可切换“文件夹 / 树形”两种展示方式，选择会保存在本机浏览器本地存储中，下次打开沿用：
    - **文件夹**（默认）：按文件夹逐级进入与返回，面包屑显示当前路径。
    - **树形**：一次性按层级展示全部文件夹与会话，默认全部展开；点击文件夹前的箭头或双击/回车/“折叠”“展开”按钮可收起或展开该文件夹，子文件夹与会话按层级缩进显示，文件夹后的数字为其下会话总数（含子文件夹）；键盘 ←/→ 可折叠或展开当前文件夹。搜索时两种方式都切换为跨全部文件夹的平铺结果列表。
  - 会话行显示 名称、主机、端口、协议、用户名、登录方式徽标（绿色系为密钥登录、蓝色系为账号密码登录、两者兼有单独标识）、说明、修改时间。
  - 单击选中行，点击“连接(C)”或双击 / 回车直接在 Xshell 中打开；↑/↓ 可在行间移动选中。
  - 搜索框跨全部文件夹按名称、主机、用户名、登录方式等筛选（如输入 `密钥`、`已保存密码`），此时会话名显示完整路径。
  - 面板打开期间自动扫描会话并缓存到本地文件（每 8 秒及窗口重新获得焦点/恢复可见时），新增/修改的会话自动同步，不变时保持当前浏览与选中；状态栏显示“最近扫描 时:分:秒，已同步共 N 个已保存会话。”，底部显示操作说明、数据来源目录、缓存文件路径与隐私提示，也可点“刷新”立即重扫。
  - 从 Xshell 删除的会话保留并标注“已删除”（不可连接）；点击顶部“清理已删除 (N)”按钮可手动移除这些缓存记录（只改缓存，不改 Xshell 文件）。
  - 面板只读取会话数据并支持一键连接，不执行命令；“连接并执行命令”在对话中使用。
  - 遇到异常时：启动超过 30 秒未完成会显示“无法启动插件面板”与处理步骤，可点“重试连接”或“检查服务”；列表读取失败时显示“无法读取会话列表”，可点“重试”或“检查服务”；诊断结果逐项列出 `[正常/提示/错误]`、错误码与处理建议。
- **排查插件问题**：在对话中说“Xshell 会话面板打不开 / 一直加载 / 检查一下插件服务”，Agent 会调用 `xshell_health_check` 并依据检查项与错误码给出处理方式。
- **管理/卸载**：在 **扩展 → 已安装 → Xshell 会话管理** 中启用/停用或删除。

## 已知限制

- 基于 Xshell 7 (Build 0144) 构建与验证；其他 Xshell 版本的会话目录位置或会话文件格式可能不同，尚未逐一验证，如遇异常可通过 `XSHELL_SESSIONS_DIR` / `XSHELL_EXE` 指定路径并运行健康检查。
- 仅支持 Windows 上安装并保存过会话的 Xshell；会话目录与 `Xshell.exe` 按默认位置自动探测，非默认安装位置需通过 `XSHELL_SESSIONS_DIR` / `XSHELL_EXE` 指定。
- 自动扫描仅在面板打开且页面可见时运行；面板关闭后停止扫描，再次打开时会立即重新读取最新会话并合并到缓存。
- 已从 Xshell 删除的会话会一直保留在列表的“已删除”状态，直到用户在面板点击“清理已删除”按钮或明确要求清理；删除前不会自动从缓存移除。
- `xshell_run_command` 仅支持 SSH 协议会话，依赖 Xshell 的“连接后执行远程命令”与日志采集，无法获取命令退出码；交互式命令不会自行结束。
- 需要人工交互的登录不会由插件自动完成，需用户在 Xshell 窗口按提示输入密码或选择证书。
- 面板打开时若对话仍在生成回复，Qoder 宿主可能无法加载应用页面（停在“正在加载应用…”），等回复结束后重开即可。

## 校验说明

发布前已对插件包执行静态与逻辑检查：

- `npm run check`（`node --check server.mjs / xshell-core.mjs / app.js`）语法检查通过。
- `.qoder-plugin/plugin.json`、`.mcp.json`、`package.json` 均为合法 JSON；各文件版本号一致为 `1.2.1`。
- Skill `SKILL.md` frontmatter 含 `name` 与 `description`，`name` 与目录名一致。
- `app.js` 引用的 18 个元素 id 均存在于 `app.html`；页面资源内联脚本正常。
- 插件目录不含凭据、用户配置文件、缓存、绝对本机路径或真实会话/主机信息。
- 使用 Node DOM 桩与模拟宿主验证页面逻辑，覆盖初始加载、自动扫描轮询与焦点/可见性触发、未变化时不重渲染、新增/更新/恢复/标记删除的变化汇总、自动扫描失败静默、手动刷新报错、“已删除”标注与不可连接、“清理已删除”按钮调用的清理流程、页面卸载后停止扫描，以及“文件夹 / 树形”切换与本地存储记忆、树形多级缩进与计数、箭头/双击/回车/按钮/方向键展开折叠、折叠后隐藏子项并清理选中、树形下搜索平铺结果、已删除会话在树形中的展示等场景。
- 使用临时会话目录与临时缓存文件验证服务端缓存逻辑：新增/修改自动同步、删除后标注 `missing` 且重启（重新加载）后仍保留、手动清理只移除已删除记录、会话恢复后取消删除标注、对已删除会话发起连接返回 `SESSION_DELETED`、缓存文件内容不含任何密码/口令字段；会话目录读取不完整时跳过删除标注（代码保护，未构造不可读目录做端到端验证）。
- 通过假 `Xshell.exe` 与合成会话验证启动参数（`-newwin`）、会话解析、登录方式判定、健康检查与错误码路径；真实 Xshell 客户端的连接与命令输出表现取决于用户本机环境，请在安装后以实际会话确认。
- 发布包已构建到 `dist/`：`xshell-sessions-1.2.1-plugin.zip`（插件安装包）与 `xshell-sessions-1.2.1-marketplace.zip`（市场发布包），顶层直接包含 `.qoder-plugin/plugin.json`，单个约 58 KB（≤ 20 MB），不含 `.env`、凭据、缓存或临时文件。

## 致谢

- 感谢 NetSarang 的 Xshell：本插件的会话读取、连接与远程命令执行均建立在 Xshell 7 (Build 0144) 自身的能力之上。如果它对你的工作有帮助，请支持正版 Xshell。

## 开发与打包

仓库根目录即插件根目录，源码结构：

| 路径 | 说明 |
| --- | --- |
| `.qoder-plugin/plugin.json` | 插件清单（名称、版本、描述、关键词） |
| `.mcp.json` | MCP 服务声明（使用宿主内置 Node 运行 `server.mjs`） |
| `package.json` | 脚本：`npm run check` 语法检查、`npm start` 本地启动 MCP 服务 |
| `server.mjs` | MCP stdio 服务、工具定义与页面资源内联 |
| `xshell-core.mjs` | 会话解析、登录方式判定、启动连接、远程命令、会话缓存与健康检查 |
| `app.html` / `app.js` | 会话面板页面与逻辑（仅用 Node.js 内置模块，无第三方依赖、无构建步骤） |
| `skills/xshell-sessions/SKILL.md` | Skill 说明 |
| `README.md` | 使用、实现与发布说明 |
| `dist/` | 构建产物：插件安装包 `xshell-sessions-<版本>-plugin.zip`、市场发布包 `xshell-sessions-<版本>-marketplace.zip` |

- 语法检查：`npm run check`。
- 本地调试：`npm start`（以 MCP stdio 方式启动服务）。
- 构建发布包：在仓库根目录执行（ZIP 根目录直接包含 `.qoder-plugin/plugin.json`，不包含压缩包本身；两个包内容一致，分别用于本地导入安装与 Qoder 开放平台发布中心上传）：

  ```bash
  mkdir -p dist
  tar -a -c -f dist/xshell-sessions-<版本>-plugin.zip .qoder-plugin .mcp.json package.json server.mjs xshell-core.mjs app.html app.js skills README.md
  tar -a -c -f dist/xshell-sessions-<版本>-marketplace.zip .qoder-plugin .mcp.json package.json server.mjs xshell-core.mjs app.html app.js skills README.md
  ```

- 校验发布包：`tar -tf dist/xshell-sessions-<版本>-marketplace.zip` 确认顶层直接出现 `.qoder-plugin/plugin.json`、无外层多余目录，且不含 `.env`、凭据、缓存或临时文件；单个 ZIP 不超过 20 MB（发布中心限制）。`.gitignore` 通过 `!dist/*.zip` 保留 `dist/` 下的发布包，其余位置的 ZIP 仍被忽略。

## 来源

全部代码与文案为本次新建，未从外部复制第三方代码或模板。
